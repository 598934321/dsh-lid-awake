import test from 'node:test'
import assert from 'node:assert/strict'
import {
  IOREG, INSTALL_PROMPT, OSASCRIPT, PMSET, PYTHON, SUDO, SUDOERS_COMMANDS, SUDOERS_PATH,
  buildSudoersInstallAppleScript, buildSudoersInstallScript, createSystemPower,
  isAdminCancelled, isSudoSetupRequired, parseClamshellClosed, parseSleepDisabled,
  quoteAppleScript, shellSingleQuote, sudoersRule,
} from '../lib/power.js'

const pmsetOutput = (value) => [
  'System-wide power settings:',
  'Currently in use:',
  ' standby              1',
  ` SleepDisabled\t\t${value}`,
  ' displaysleep         10',
  ' sleep                0',
  '',
].join('\n')

const lidOutput = (closed) => [
  '+-o IOPMrootDomain',
  '  | {',
  `  |   "AppleClamshellState" = ${closed ? 'Yes' : 'No'}`,
  `  |   "SleepDisabled" = ${closed ? 'Yes' : 'No'}`,
  '  | }',
].join('\n')

test('parseSleepDisabled reads the pmset SleepDisabled line', () => {
  assert.equal(parseSleepDisabled(pmsetOutput(0)), false)
  assert.equal(parseSleepDisabled(pmsetOutput(1)), true)
  assert.equal(parseSleepDisabled('Currently in use: sleep 0'), null)
  assert.equal(parseSleepDisabled(undefined), null)
})

test('parseClamshellClosed reads AppleClamshellState Yes/No', () => {
  assert.equal(parseClamshellClosed(lidOutput(true)), true)
  assert.equal(parseClamshellClosed(lidOutput(false)), false)
  assert.equal(parseClamshellClosed('no such property'), null)
})

test('quoting and the narrow sudoers rule stay exact', () => {
  assert.equal(quoteAppleScript('a "b" \\ c'), '"a \\"b\\" \\\\ c"')
  assert.equal(shellSingleQuote("it's"), "'it'\"'\"'s'")
  const rule = sudoersRule('hongyang')
  assert.equal(rule, 'hongyang ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1')
  assert.deepEqual(SUDOERS_COMMANDS, ['/usr/bin/pmset -a disablesleep 0', '/usr/bin/pmset -a disablesleep 1'])
  assert.throws(() => sudoersRule('bad user'))
  assert.throws(() => sudoersRule('bad\nuser'))
})

test('the sudoers install script validates with visudo before installing root-owned 0440', () => {
  const script = buildSudoersInstallScript('hongyang')
  assert.ok(script.startsWith('set -e; TEMP=$(/usr/bin/mktemp '))
  assert.ok(script.includes('trap '))
  assert.ok(script.includes('/usr/sbin/visudo -cf "$TEMP" >/dev/null'))
  assert.ok(script.includes('/usr/bin/install -m 0440 -o root -g wheel "$TEMP"'))
  assert.ok(script.includes(SUDOERS_PATH))
  assert.ok(script.includes('hongyang ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1'))
  assert.ok(!script.includes('ALL ALL=') && !script.includes('NOPASSWD: ALL'))
})

test('the install AppleScript asks for admin privileges with a clear prompt', () => {
  const script = buildSudoersInstallAppleScript('hongyang')
  assert.match(script, /^do shell script /)
  assert.ok(script.endsWith('with administrator privileges'))
  assert.ok(script.includes('with prompt '))
  assert.ok(script.includes(INSTALL_PROMPT.slice(0, 20)))
})

test('error classifiers recognize sudo setup needed and user cancellation', () => {
  assert.equal(isSudoSetupRequired(new Error('sudo: a password is required')), true)
  assert.equal(isSudoSetupRequired(new Error('sudo: no tty present')), true)
  assert.equal(isSudoSetupRequired(new Error('permission denied')), false)
  assert.equal(isAdminCancelled(new Error('execution error: User canceled. (-128)')), true)
  assert.equal(isAdminCancelled(new Error('something else')), false)
})

test('createSystemPower reads SleepDisabled and lid state through the exact commands', async () => {
  const calls = []
  const run = async (file, args) => {
    calls.push([file, args])
    if (file === PMSET) return { stdout: pmsetOutput(0), stderr: '' }
    if (file === IOREG) return { stdout: lidOutput(false), stderr: '' }
    throw new Error('unexpected executable ' + file)
  }
  const power = createSystemPower({ platform: 'darwin', run, username: 'hongyang' })
  assert.equal(await power.readSleepDisabled(), false)
  assert.equal(await power.readLidClosed(), false)
  assert.deepEqual(calls, [
    [PMSET, ['-g']],
    [IOREG, ['-r', '-k', 'AppleClamshellState', '-d', '1']],
  ])
})

test('readBrightness/setBrightness use the DisplayServices helper instead of display sleep', async () => {
  const calls = []
  const run = async (file, args) => {
    calls.push([file, args])
    return { stdout: '0.483815134\n', stderr: '' }
  }
  const power = createSystemPower({ platform: 'darwin', run, username: 'hongyang' })
  assert.equal(await power.readBrightness(), 0.483815134)
  await power.setBrightness(0)
  await power.setBrightness(0.48)
  assert.equal(calls.length, 3)
  for (const [file, args] of calls) {
    assert.equal(file, PYTHON)
    assert.ok(args[0].endsWith('/lib/brightness.py'))
  }
  assert.deepEqual(calls[0][1].slice(1), ['get'])
  assert.deepEqual(calls[1][1].slice(1), ['set', '0'])
  assert.deepEqual(calls[2][1].slice(1), ['set', '0.48'])
})

test('setSleepDisabledWithSudo uses sudo -n + exact pmset args and verifies the state', async () => {
  let sleep = false
  const calls = []
  const run = async (file, args) => {
    calls.push([file, args])
    if (file === SUDO) {
      assert.deepEqual(args, ['-n', PMSET, '-a', 'disablesleep', '1'])
      sleep = true
      return { stdout: '', stderr: '' }
    }
    if (file === PMSET) return { stdout: pmsetOutput(sleep ? 1 : 0), stderr: '' }
    throw new Error('unexpected')
  }
  const power = createSystemPower({ platform: 'darwin', run, username: 'hongyang' })
  assert.equal(await power.setSleepDisabledWithSudo(true), true)
  assert.equal(sleep, true)
  assert.deepEqual(calls.map(([file]) => file), [SUDO, PMSET])
})

test('setSleepDisabledWithSudo rejects a silent no-op', async () => {
  const run = async (file) => {
    if (file === SUDO) return { stdout: '', stderr: '' }
    if (file === PMSET) return { stdout: pmsetOutput(0), stderr: '' }
    throw new Error('unexpected')
  }
  const power = createSystemPower({ platform: 'darwin', run, username: 'hongyang' })
  await assert.rejects(() => power.setSleepDisabledWithSudo(true), (error) => error.code === 'not-applied')
})

test('installSudoersWithAdminPrompt runs osascript and maps cancellation', async () => {
  const seen = []
  const ok = createSystemPower({
    platform: 'darwin',
    username: 'hongyang',
    run: async (file, args) => { seen.push([file, args]); return { stdout: '', stderr: '' } },
  })
  await ok.installSudoersWithAdminPrompt()
  assert.equal(seen.length, 1)
  assert.equal(seen[0][0], OSASCRIPT)
  assert.equal(seen[0][1][0], '-e')
  assert.ok(seen[0][1][1].includes('with administrator privileges'))

  const cancelled = createSystemPower({
    platform: 'darwin', username: 'hongyang',
    run: async () => { throw new Error('execution error: User canceled. (-128)') },
  })
  await assert.rejects(() => cancelled.installSudoersWithAdminPrompt(), (error) => error.code === 'cancelled')

  const failed = createSystemPower({
    platform: 'darwin', username: 'hongyang',
    run: async () => { throw new Error('visudo: syntax error') },
  })
  await assert.rejects(() => failed.installSudoersWithAdminPrompt(), (error) => error.code === 'install-failed')
})

test('non-macOS reports supported:false and never shells out', async () => {
  let called = 0
  const power = createSystemPower({ platform: 'linux', username: 'hongyang', run: async () => { called += 1; return { stdout: '' } } })
  assert.equal(power.supported, false)
  assert.equal(await power.readSleepDisabled(), false)
  assert.equal(await power.readLidClosed(), false)
  assert.equal(called, 0)
})