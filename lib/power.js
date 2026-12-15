/**
 * Lid-closed awake support for macOS.
 *
 * caffeinate only blocks idle sleep; closing the lid is a separate sleep path.
 * The switch that actually keeps a MacBook running with the lid closed is
 * pmset's SleepDisabled flag: `pmset -a disablesleep 1`. Changing it requires
 * root, so we ask for one administrator authorization through osascript and
 * verify the resulting state with `pmset -g`.
 */
import { execFile } from 'node:child_process'
import process from 'node:process'

export const PMSET = '/usr/bin/pmset'
export const OSASCRIPT = '/usr/bin/osascript'

export const ADMIN_PROMPTS = Object.freeze({
  on: '允许 DSH 关闭合盖睡眠：合上 MacBook 盖子后继续运行。',
  off: '允许 DSH 恢复正常合盖睡眠。',
})

/** @param {string} code @param {string} message */
export function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/** Parse the SleepDisabled line from `pmset -g` output. */
export function parseSleepDisabled(stdout) {
  const match = /^\s*SleepDisabled\s+(\d+)\s*$/m.exec(String(stdout ?? ''))
  if (match === null) return null
  if (match[1] === '1') return true
  if (match[1] === '0') return false
  return null
}

/** Quote a literal for an AppleScript string. */
export function quoteAppleScript(text) {
  return '"' + String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

/** The AppleScript that asks macOS for administrator authorization and runs pmset. */
export function buildAdminScript(armed, prompt = armed ? ADMIN_PROMPTS.on : ADMIN_PROMPTS.off) {
  const value = armed ? 1 : 0
  const shellCommand = `${PMSET} -a disablesleep ${value}`
  return `do shell script ${quoteAppleScript(shellCommand)} with prompt ${quoteAppleScript(prompt)} with administrator privileges`
}

/** Promisified execFile that keeps stderr in the Error message. */
export function runProgram(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr ?? '').trim() || error.message
        const failure = new Error(detail)
        failure.cause = error
        failure.exitCode = error.code
        reject(failure)
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

/**
 * Reads the real SleepDisabled state and changes it with one admin prompt.
 * @param {{ platform?: string, run?: typeof runProgram, prompt?: (armed: boolean) => string }} [options]
 */
export function createLidAwakeController(options = {}) {
  const platform = options.platform ?? process.platform
  const run = options.run ?? runProgram
  const prompt = options.prompt ?? ((armed) => armed ? ADMIN_PROMPTS.on : ADMIN_PROMPTS.off)

  async function readState() {
    if (platform !== 'darwin') return { supported: false, armed: false }
    let out
    try {
      out = await run(PMSET, ['-g'])
    } catch (error) {
      throw codedError('read-failed', `无法读取系统睡眠设置：${error instanceof Error ? error.message : String(error)}`)
    }
    const armed = parseSleepDisabled(out.stdout)
    if (armed === null) throw codedError('read-failed', 'pmset -g 的输出里没有 SleepDisabled。')
    return { supported: true, armed }
  }

  /** @param {boolean} armed */
  async function setArmed(armed) {
    if (typeof armed !== 'boolean') throw codedError('bad-request', 'armed 必须是 true 或 false。')
    if (platform !== 'darwin') throw codedError('unsupported', '合盖继续运行只支持 macOS。')

    const before = await readState()
    if (before.armed === armed) return { supported: true, armed, changed: false }

    const script = buildAdminScript(armed, prompt(armed))
    try {
      await run(OSASCRIPT, ['-e', script])
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      if (/User canceled|用户已取消|\(-128\)|canceled/i.test(detail)) {
        throw codedError('cancelled', '已取消管理员验证。')
      }
      throw codedError('auth-failed', `无法完成管理员验证：${detail}`)
    }

    const after = await readState()
    if (after.armed !== armed) {
      throw codedError(
        'not-applied',
        `pmset 已返回，但 SleepDisabled 仍是 ${after.armed ? 1 : 0}（期望 ${armed ? 1 : 0}）。`,
      )
    }
    return { supported: true, armed: after.armed, changed: true }
  }

  return { platform, readState, setArmed }
}
