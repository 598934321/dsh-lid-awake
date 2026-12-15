/**
 * macOS power primitives for the one-shot "keep running with lid closed" switch.
 *
 * The only reliable lid-close sleep override is pmset's SleepDisabled flag
 * (`pmset -a disablesleep 1`), which needs root. On first use we install a
 * narrow sudoers rule (two exact pmset commands only) after one administrator
 * prompt, so the host can later restore SleepDisabled=0 without another prompt
 * when the lid opens.
 */
import { execFile } from 'node:child_process'
import os from 'node:os'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const PMSET = '/usr/bin/pmset'
export const IOREG = '/usr/sbin/ioreg'
export const SUDO = '/usr/bin/sudo'
export const OSASCRIPT = '/usr/bin/osascript'
export const SUDOERS_PATH = '/etc/sudoers.d/dsh-lid-awake'
export const PYTHON = '/usr/bin/python3'
export const BRIGHTNESS_SCRIPT = fileURLToPath(new URL('./brightness.py', import.meta.url))
export const SUDOERS_COMMANDS = Object.freeze([
  '/usr/bin/pmset -a disablesleep 0',
  '/usr/bin/pmset -a disablesleep 1',
])

export const INSTALL_PROMPT = 'DSH 需要一次管理员授权：安装一条只允许切换 pmset SleepDisabled 的本机规则，让“合盖继续运行”能在你再次开盖时自动恢复合盖睡眠。'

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

/** Parse AppleClamshellState from `ioreg -r -k AppleClamshellState -d 1`. */
export function parseClamshellClosed(stdout) {
  const match = /"AppleClamshellState"\s*=\s*(Yes|No)/.exec(String(stdout ?? ''))
  if (match === null) return null
  return match[1] === 'Yes'
}

/** Quote a literal for an AppleScript string. */
export function quoteAppleScript(text) {
  return '"' + String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

/** Quote a literal for /bin/sh. */
export function shellSingleQuote(text) {
  return "'" + String(text).replace(/'/g, "'\"'\"'") + "'"
}

/** The exact sudoers rule: current login user may only run these two commands. */
export function sudoersRule(username) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9._-]+$/.test(username)) {
    throw new Error('invalid username for sudoers rule')
  }
  return `${username} ALL=(root) NOPASSWD: ${SUDOERS_COMMANDS.join(', ')}`
}

/**
 * Shell script installed with administrator privileges. It writes the rule to
 * a temp file, validates it with visudo, then installs it root-owned 0440.
 */
export function buildSudoersInstallScript(username) {
  const rule = shellSingleQuote(sudoersRule(username))
  return [
    'set -e',
    'TEMP=$(/usr/bin/mktemp /tmp/dsh-lid-awake-sudoers.XXXXXX)',
    'trap \'/bin/rm -f "$TEMP"\' EXIT',
    `printf '%s\\n' ${rule} > "$TEMP"`,
    '/usr/sbin/visudo -cf "$TEMP" >/dev/null',
    `/usr/bin/install -m 0440 -o root -g wheel "$TEMP" ${shellSingleQuote(SUDOERS_PATH)}`,
  ].join('; ')
}

/** AppleScript that asks for administrator authorization to install the rule. */
export function buildSudoersInstallAppleScript(username) {
  return `do shell script ${quoteAppleScript(buildSudoersInstallScript(username))} with prompt ${quoteAppleScript(INSTALL_PROMPT)} with administrator privileges`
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

/** True when sudo -n refused because our sudoers rule is not installed yet. */
export function isSudoSetupRequired(error) {
  const text = error instanceof Error ? error.message : String(error)
  return /a password is required|a terminal is required|no tty present/i.test(text)
}

/** The osascript error when the user dismissed the administrator prompt. */
export function isAdminCancelled(error) {
  const text = error instanceof Error ? error.message : String(error)
  return /User canceled|用户已取消|\(-128\)/i.test(text)
}

/**
 * Low-level macOS operations with injectable run() for tests.
 * @param {{ platform?: string, run?: typeof runProgram, username?: string }} [options]
 */
export function createSystemPower(options = {}) {
  const platform = options.platform ?? process.platform
  const run = options.run ?? runProgram
  const username = options.username ?? os.userInfo().username

  async function readSleepDisabled() {
    if (platform !== 'darwin') return false
    let out
    try {
      out = await run(PMSET, ['-g'])
    } catch (error) {
      throw codedError('read-failed', `无法读取系统睡眠设置：${error instanceof Error ? error.message : String(error)}`)
    }
    const armed = parseSleepDisabled(out.stdout)
    if (armed === null) throw codedError('read-failed', 'pmset -g 的输出里没有 SleepDisabled。')
    return armed
  }

  async function readLidClosed() {
    if (platform !== 'darwin') return false
    let out
    try {
      out = await run(IOREG, ['-r', '-k', 'AppleClamshellState', '-d', '1'])
    } catch (error) {
      throw codedError('lid-read-failed', `无法读取盖子状态：${error instanceof Error ? error.message : String(error)}`)
    }
    const closed = parseClamshellClosed(out.stdout)
    if (closed === null) throw codedError('lid-read-failed', 'ioreg 的输出里没有 AppleClamshellState。')
    return closed
  }

  /** Read the built-in display backlight (0..1) via DisplayServices. */
  async function readBrightness() {
    if (platform !== 'darwin') return 0
    const out = await run(PYTHON, [BRIGHTNESS_SCRIPT, 'get'])
    const value = Number.parseFloat(String(out.stdout).trim())
    if (!Number.isFinite(value)) throw codedError('brightness-failed', '无法读取屏幕亮度。')
    return value
  }

  /** Set only the built-in backlight; display stays logically awake (no lock). */
  async function setBrightness(value) {
    if (platform !== 'darwin') return
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw codedError('brightness-failed', '屏幕亮度必须在 0..1。')
    }
    await run(PYTHON, [BRIGHTNESS_SCRIPT, 'set', String(value)])
  }

  /** Use the installed sudoers rule; never prompts. Verifies the result. */
  async function setSleepDisabledWithSudo(armed) {
    await run(SUDO, ['-n', PMSET, '-a', 'disablesleep', armed ? '1' : '0'])
    const after = await readSleepDisabled()
    if (after !== armed) {
      throw codedError('not-applied', `pmset 已返回，但 SleepDisabled 仍是 ${after ? 1 : 0}（期望 ${armed ? 1 : 0}）。`)
    }
    return armed
  }

  /** Show the single macOS administrator prompt that installs the narrow rule. */
  async function installSudoersWithAdminPrompt() {
    try {
      await run(OSASCRIPT, ['-e', buildSudoersInstallAppleScript(username)])
    } catch (error) {
      if (isAdminCancelled(error)) throw codedError('cancelled', '已取消管理员验证。')
      throw codedError('install-failed', `无法安装管理员规则：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    supported: platform === 'darwin',
    username,
    readSleepDisabled,
    readLidClosed,
    readBrightness,
    setBrightness,
    setSleepDisabledWithSudo,
    installSudoersWithAdminPrompt,
  }
}