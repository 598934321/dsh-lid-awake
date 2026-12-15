import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADMIN_PROMPTS,
  OSASCRIPT,
  PMSET,
  buildAdminScript,
  createLidAwakeController,
  parseSleepDisabled,
  quoteAppleScript,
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

/** A fake machine: pmset -g reads state, osascript changes it. */
function fakeMachine(initial) {
  let value = initial
  const calls = []
  async function run(file, args) {
    calls.push([file, [...args]])
    if (file === PMSET) return { stdout: pmsetOutput(value ? 1 : 0), stderr: '' }
    if (file === OSASCRIPT) {
      const script = args.join(' ')
      const match = /disablesleep ([01])/.exec(script)
      if (match === null) throw new Error('unexpected osascript')
      value = match[1] === '1'
      return { stdout: '', stderr: '' }
    }
    throw new Error('unexpected executable ' + file)
  }
  return {
    run,
    calls,
    get value() { return value },
    set value(next) { value = next },
  }
}

test('parseSleepDisabled reads the SleepDisabled line and rejects garbage', () => {
  assert.equal(parseSleepDisabled(pmsetOutput(0)), false)
  assert.equal(parseSleepDisabled(pmsetOutput(1)), true)
  assert.equal(parseSleepDisabled('Currently in use: sleep 0'), null)
  assert.equal(parseSleepDisabled(undefined), null)
})

test('quoteAppleScript and buildAdminScript target only pmset disablesleep', () => {
  assert.equal(quoteAppleScript('a "b" \\ c'), '"a \\"b\\" \\\\ c"')
  const on = buildAdminScript(true)
  assert.match(on, /^do shell script "\/usr\/bin\/pmset -a disablesleep 1" with prompt /)
  assert.match(on, /with administrator privileges$/)
  assert.ok(on.includes(ADMIN_PROMPTS.on))
  const off = buildAdminScript(false, 'custom')
  assert.ok(off.includes('/usr/bin/pmset -a disablesleep 0'))
  assert.ok(off.includes('with prompt "custom"'))
})

test('readState returns supported/armed from pmset -g', async () => {
  const machine = fakeMachine(false)
  const controller = createLidAwakeController({ platform: 'darwin', run: machine.run })
  assert.deepEqual(await controller.readState(), { supported: true, armed: false })
  assert.deepEqual(machine.calls, [[PMSET, ['-g']]])
  machine.value = true
  assert.deepEqual(await controller.readState(), { supported: true, armed: true })
})

test('setArmed returns changed:false without osascript when already in the desired state', async () => {
  const machine = fakeMachine(false)
  const controller = createLidAwakeController({ platform: 'darwin', run: machine.run })
  assert.deepEqual(await controller.setArmed(false), { supported: true, armed: false, changed: false })
  assert.equal(machine.calls.filter(([file]) => file === OSASCRIPT).length, 0)
})

test('setArmed runs pmset through osascript, then verifies SleepDisabled with pmset -g', async () => {
  const machine = fakeMachine(false)
  const controller = createLidAwakeController({ platform: 'darwin', run: machine.run })

  assert.deepEqual(await controller.setArmed(true), { supported: true, armed: true, changed: true })
  assert.equal(machine.value, true)
  assert.deepEqual(machine.calls.map(([file]) => file), [PMSET, OSASCRIPT, PMSET])
  const script = machine.calls[1][1][1]
  assert.ok(script.includes('/usr/bin/pmset -a disablesleep 1'))
  assert.ok(script.includes('with administrator privileges'))
  assert.ok(script.includes('with prompt'))

  assert.deepEqual(await controller.setArmed(false), { supported: true, armed: false, changed: true })
  assert.equal(machine.value, false)
})

test('a cancelled admin prompt is reported with code cancelled', async () => {
  const run = async (file) => {
    if (file === PMSET) return { stdout: pmsetOutput(0), stderr: '' }
    throw new Error('execution error: User canceled. (-128)')
  }
  const controller = createLidAwakeController({ platform: 'darwin', run })
  await assert.rejects(() => controller.setArmed(true), (error) => error.code === 'cancelled')
})

test('a silent no-op from pmset is rejected as not-applied', async () => {
  const run = async (file) => {
    if (file === PMSET) return { stdout: pmsetOutput(0), stderr: '' }
    return { stdout: '', stderr: '' } // osascript exits 0 but state stays 0
  }
  const controller = createLidAwakeController({ platform: 'darwin', run })
  await assert.rejects(() => controller.setArmed(true), (error) => error.code === 'not-applied')
})

test('non-macOS is reported as unsupported', async () => {
  const controller = createLidAwakeController({
    platform: 'linux',
    run: async () => { throw new Error('must not run') },
  })
  assert.deepEqual(await controller.readState(), { supported: false, armed: false })
  await assert.rejects(() => controller.setArmed(true), (error) => error.code === 'unsupported')
})

test('invalid setArmed input is rejected', async () => {
  const controller = createLidAwakeController({ platform: 'darwin', run: fakeMachine(false).run })
  await assert.rejects(() => controller.setArmed('yes'), (error) => error.code === 'bad-request')
})
