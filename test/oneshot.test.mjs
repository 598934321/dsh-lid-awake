import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createOneShotService } from '../lib/oneshot.js'

function tempStateFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-awake-test-'))
  return { file: path.join(dir, 'state.json'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

function fakePower(options = {}) {
  let sleepDisabled = options.sleepDisabled ?? false
  let lidClosed = options.lidClosed ?? false
  let ruleInstalled = options.ruleInstalled ?? false
  let failRestore = false
  let brightness = options.brightness ?? 0.48
  const calls = []
  return {
    supported: options.supported ?? true,
    calls,
    get sleepDisabled() { return sleepDisabled },
    get lidClosed() { return lidClosed },
    setLid(next) { lidClosed = next },
    setSleepSilently(next) { sleepDisabled = next },
    setRuleInstalled(next) { ruleInstalled = next },
    failNextRestore(next = true) { failRestore = next },
    async readSleepDisabled() { calls.push(['readSleepDisabled']); return sleepDisabled },
    async readLidClosed() { calls.push(['readLidClosed']); return lidClosed },
    get brightness() { return brightness },
    async readBrightness() { calls.push(['readBrightness']); return brightness },
    async setBrightness(value) { calls.push(['setBrightness', value]); brightness = value },
    async setSleepDisabledWithSudo(armed) {
      calls.push(['setSleep', armed])
      if (!ruleInstalled) throw new Error('sudo: a password is required')
      if (armed === false && failRestore) { failRestore = false; throw new Error('restore failed') }
      sleepDisabled = armed
      return armed
    },
    async installSudoersWithAdminPrompt() {
      calls.push(['installPrompt'])
      ruleInstalled = true
    },
  }
}

function makeService(power, stateFile, watchers) {
  return createOneShotService({
    power,
    stateFile,
    now: () => 123456789,
    pollMs: 123,
    setInterval(fn, ms) { watchers.push({ fn, ms, cleared: false }); return watchers.length },
    clearInterval(id) { if (watchers[id - 1]) watchers[id - 1].cleared = true },
  })
}

test('arm installs the rule on first use, then waits for lid close; reopen auto-restores', async () => {
  const { file, cleanup } = tempStateFile()
  const power = fakePower()
  const watchers = []
  const svc = makeService(power, file, watchers)
  try {
    const armed = await svc.arm()
    assert.equal(armed.phase, 'armed')
    assert.equal(armed.armedAt, 123456789)
    assert.deepEqual(power.calls.filter(([name]) => name === 'installPrompt'), [['installPrompt']])
    assert.deepEqual(power.calls.filter(([name]) => name === 'setSleep'), [['setSleep', true], ['setSleep', true]])
    assert.equal(power.sleepDisabled, true)
    assert.equal(watchers.length, 1)
    assert.equal(watchers[0].ms, 123)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).phase, 'armed')

    await svc.tick()
    assert.equal(svc.snapshot().phase, 'armed', 'open lid must not close the shot')

    power.setLid(true)
    await svc.tick()
    assert.equal(svc.snapshot().phase, 'closed')
    assert.equal(power.sleepDisabled, true)
    assert.equal(power.calls.filter(([name]) => name === 'setBrightness').length, 1, 'closing the lid dims the backlight')
    assert.deepEqual(power.calls.filter(([name]) => name === 'setBrightness')[0], ['setBrightness', 0])
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).savedBrightness, 0.48)
    await svc.tick()
    assert.equal(power.calls.filter(([name]) => name === 'setBrightness').length, 1, 'does not repeat while already dark')

    power.setLid(false)
    await svc.tick()
    const after = svc.snapshot()
    assert.equal(after.phase, 'idle')
    assert.equal(after.lastResetReason, 'lid-opened')
    assert.equal(after.lastResetAt, 123456789)
    assert.equal(power.sleepDisabled, false)
    assert.equal(power.brightness, 0.48, 'reopening restores the saved brightness')
    assert.equal(watchers[0].cleared, true)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).phase, 'idle')
  } finally { cleanup() }
})

test('a second arm (rule already installed) does not ask for admin again', async () => {
  const { file, cleanup } = tempStateFile()
  const power = fakePower({ ruleInstalled: true })
  const watchers = []
  try {
    const svc = makeService(power, file, watchers)
    await svc.arm()
    assert.equal(power.calls.filter(([name]) => name === 'installPrompt').length, 0)
    assert.deepEqual(power.calls.filter(([name]) => name === 'setSleep'), [['setSleep', true]])
    svc.dispose()
  } finally { cleanup() }
})

test('cancel before closing restores SleepDisabled=0 and marks the manual reason', async () => {
  const { file, cleanup } = tempStateFile()
  const power = fakePower({ ruleInstalled: true })
  const watchers = []
  try {
    const svc = makeService(power, file, watchers)
    await svc.arm()
    const out = await svc.cancel()
    assert.equal(out.phase, 'idle')
    assert.equal(out.lastResetReason, 'cancelled')
    assert.equal(power.sleepDisabled, false)
    assert.equal(watchers[0].cleared, true)
  } finally { cleanup() }
})

test('a failed automatic restore leaves the shot closed and retries on the next tick', async () => {
  const { file, cleanup } = tempStateFile()
  const power = fakePower({ ruleInstalled: true })
  const watchers = []
  try {
    const svc = makeService(power, file, watchers)
    await svc.arm()
    power.setLid(true)
    await svc.tick()
    power.setLid(false)
    power.failNextRestore(true)
    await svc.tick()
    assert.equal(svc.snapshot().phase, 'closed')
    assert.match(svc.snapshot().lastError, /restore failed/)
    assert.equal(watchers[0].cleared, false)

    await svc.tick()
    assert.equal(svc.snapshot().phase, 'idle')
    assert.equal(svc.snapshot().lastResetReason, 'lid-opened')
    assert.equal(power.sleepDisabled, false)
  } finally { cleanup() }
})

test('resume restores immediately when the saved phase is closed and the lid is now open', async () => {
  const { file, cleanup } = tempStateFile()
  fs.writeFileSync(file, JSON.stringify({ phase: 'closed', armedAt: 1, lastResetAt: null, lastResetReason: null, lastError: null }))
  const power = fakePower({ ruleInstalled: true, sleepDisabled: true, lidClosed: false })
  const watchers = []
  try {
    const svc = makeService(power, file, watchers)
    const out = await svc.resume()
    assert.equal(out.phase, 'idle')
    assert.equal(out.lastResetReason, 'lid-opened')
    assert.equal(power.sleepDisabled, false)
    assert.ok(power.calls.some(([name, value]) => name === 'setSleep' && value === false))
  } finally { cleanup() }
})

test('resume discards stale armed state when SleepDisabled is already false', async () => {
  const { file, cleanup } = tempStateFile()
  fs.writeFileSync(file, JSON.stringify({ phase: 'armed', armedAt: 1 }))
  const power = fakePower({ ruleInstalled: true, sleepDisabled: false })
  try {
    const svc = makeService(power, file, [])
    const out = await svc.resume()
    assert.equal(out.phase, 'idle')
    assert.equal(power.calls.filter(([name]) => name === 'setSleep').length, 0)
  } finally { cleanup() }
})

test('dispose stops the watcher', async () => {
  const { file, cleanup } = tempStateFile()
  const power = fakePower({ ruleInstalled: true })
  const watchers = []
  try {
    const svc = makeService(power, file, watchers)
    await svc.arm()
    assert.equal(watchers[0].cleared, false)
    svc.dispose()
    assert.equal(watchers[0].cleared, true)
  } finally { cleanup() }
})

test('non-macOS arm is rejected as unsupported', async () => {
  const { file, cleanup } = tempStateFile()
  try {
    const svc = makeService(fakePower({ supported: false, ruleInstalled: true }), file, [])
    await assert.rejects(() => svc.arm(), (error) => error.code === 'unsupported')
  } finally { cleanup() }
})
test('status reconciles an orphan SleepDisabled=1 while idle into armed and starts watching', async () => {
  const { file, cleanup } = tempStateFile()
  const power = fakePower({ ruleInstalled: true, sleepDisabled: true, lidClosed: false })
  const watchers = []
  try {
    const svc = makeService(power, file, watchers)
    const out = await svc.status()
    assert.equal(out.phase, 'armed')
    assert.equal(out.sleepDisabled, true)
    assert.equal(watchers.length, 1)
    await svc.tick()
    assert.equal(svc.snapshot().phase, 'armed')
  } finally { cleanup() }
})

test('status reconciles an armed shot when SleepDisabled was cleared externally', async () => {
  const { file, cleanup } = tempStateFile()
  const power = fakePower({ ruleInstalled: true })
  const watchers = []
  try {
    const svc = makeService(power, file, watchers)
    await svc.arm()
    assert.equal(svc.snapshot().phase, 'armed')
    power.setSleepSilently(false)
    const out = await svc.status()
    assert.equal(out.phase, 'idle')
    assert.equal(out.lastResetReason, 'external')
    assert.equal(watchers[0].cleared, true)
  } finally { cleanup() }
})