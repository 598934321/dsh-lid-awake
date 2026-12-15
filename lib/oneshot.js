/**
 * One-shot state machine for "keep running with the lid closed".
 *
 *   idle --arm()--> armed --lid closes--> closed --lid opens--> idle
 *                      \--cancel()--/           \--restore fails: retry next tick
 *
 * The expiry is driven by the real AppleClamshellState probe, not a timer.
 * State is persisted so a Host reload can resume watching an armed shot.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { codedError, isSudoSetupRequired } from './power.js'

export const PHASES = Object.freeze(['idle', 'armed', 'closed'])

export function defaultStatePath() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'lid-awake', 'state.json')
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function freshState() {
  return { phase: 'idle', armedAt: null, lastResetAt: null, lastResetReason: null, lastError: null, savedBrightness: null }
}

function loadStateFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || !PHASES.includes(parsed.phase)) return freshState()
    return {
      phase: parsed.phase,
      armedAt: typeof parsed.armedAt === 'number' ? parsed.armedAt : null,
      lastResetAt: typeof parsed.lastResetAt === 'number' ? parsed.lastResetAt : null,
      lastResetReason: typeof parsed.lastResetReason === 'string' ? parsed.lastResetReason : null,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      savedBrightness: typeof parsed.savedBrightness === 'number' ? parsed.savedBrightness : null,
    }
  } catch {
    return freshState()
  }
}

/**
 * @param {{
 *   power: ReturnType<typeof import('./power.js').createSystemPower>,
 *   stateFile?: string,
 *   pollMs?: number,
 *   now?: () => number,
 *   setInterval?: typeof setInterval,
 *   clearInterval?: typeof clearInterval,
 *   logger?: { warn?: (message: string) => void },
 * }} options
 */
export function createOneShotService(options) {
  const power = options.power
  const stateFile = options.stateFile ?? defaultStatePath()
  const pollMs = options.pollMs ?? 750
  const now = options.now ?? Date.now
  const setIntervalImpl = options.setInterval ?? setInterval
  const clearIntervalImpl = options.clearInterval ?? clearInterval
  const logger = options.logger

  let state = loadStateFile(stateFile)
  let timer = null
  let disposed = false
  let ticking = false
  let displayOffRequested = false

  function snapshot() {
    return {
      supported: power.supported !== false,
      phase: state.phase,
      armedAt: state.armedAt,
      lastResetAt: state.lastResetAt,
      lastResetReason: state.lastResetReason,
      lastError: state.lastError,
    }
  }

  function persist() {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true })
      fs.writeFileSync(stateFile, JSON.stringify(state) + '\n', 'utf8')
    } catch (error) {
      state.lastError = `写状态文件失败：${messageOf(error)}`
      logger?.warn?.(`lid-awake: ${state.lastError}`)
    }
  }

  function ensureWatcher() {
    if (timer !== null || disposed) return
    timer = setIntervalImpl(() => { void tick() }, pollMs)
  }

  function stopWatcher() {
    if (timer === null) return
    clearIntervalImpl(timer)
    timer = null
  }

  /** Darken only the backlight via DisplayServices so the macOS session stays unlocked. */
  async function requestDisplayDim() {
    if (displayOffRequested) return
    try {
      if (state.savedBrightness === null) {
        state.savedBrightness = await power.readBrightness()
        persist()
      }
      await power.setBrightness(0)
      displayOffRequested = true
      state.lastError = null
      persist()
    } catch (error) {
      state.lastError = `熄屏失败：${messageOf(error)}`
      persist()
    }
  }

  /** Restore normal lid sleep after the lid was reopened. Retries next tick on failure. */
  async function restoreFromOpenedLid() {
    try {
      await power.setSleepDisabledWithSudo(false)
      if (state.savedBrightness !== null) {
        await power.setBrightness(state.savedBrightness)
        state.savedBrightness = null
      }
      state.phase = 'idle'
      state.lastResetAt = now()
      state.lastResetReason = 'lid-opened'
      state.lastError = null
      persist()
      stopWatcher()
    } catch (error) {
      state.lastError = `开盖后自动恢复合盖睡眠失败：${messageOf(error)}`
      persist()
    }
  }

  async function tick() {
    if (disposed || ticking) return
    if (state.phase !== 'armed' && state.phase !== 'closed') {
      stopWatcher()
      return
    }
    ticking = true
    try {
      const lidClosed = await power.readLidClosed()
      if (disposed) return
      if (state.phase === 'armed' && lidClosed) {
        state.phase = 'closed'
        state.lastError = null
        persist()
        await requestDisplayDim()
      } else if (state.phase === 'closed' && lidClosed) {
        await requestDisplayDim()
      } else if (state.phase === 'closed' && !lidClosed) {
        displayOffRequested = false
        await restoreFromOpenedLid()
      }
    } catch (error) {
      state.lastError = `读取盖子状态失败：${messageOf(error)}`
      persist()
    } finally {
      ticking = false
    }
  }

  /** Arm one shot. May show the one-time administrator prompt to install the narrow sudoers rule. */
  async function arm() {
    if (state.phase !== 'idle') return snapshot()
    if (power.supported === false) throw codedError('unsupported', '合盖继续运行只支持 macOS。')
    try {
      try {
        await power.setSleepDisabledWithSudo(true)
      } catch (error) {
        if (!isSudoSetupRequired(error)) throw error
        await power.installSudoersWithAdminPrompt()
        await power.setSleepDisabledWithSudo(true)
      }
    } catch (error) {
      state.lastError = messageOf(error)
      persist()
      throw error
    }
    state.phase = 'armed'
    state.armedAt = now()
    displayOffRequested = false
    state.savedBrightness = null
    state.lastResetAt = null
    state.lastResetReason = null
    state.lastError = null
    persist()
    ensureWatcher()
    void tick()
    return snapshot()
  }

  /** Cancel an armed shot before the lid was closed (or while the lid is open). */
  async function cancel() {
    if (state.phase === 'idle') return snapshot()
    try {
      await power.setSleepDisabledWithSudo(false)
      if (state.savedBrightness !== null) {
        await power.setBrightness(state.savedBrightness)
        state.savedBrightness = null
      }
    } catch (error) {
      state.lastError = messageOf(error)
      persist()
      throw error
    }
    state.phase = 'idle'
    displayOffRequested = false
    state.lastResetAt = now()
    state.lastResetReason = 'cancelled'
    state.lastError = null
    persist()
    stopWatcher()
    return snapshot()
  }

  /**
   * Reconcile the in-memory phase with the real SleepDisabled value. Called by
   * the status route so a missing/old state file or an external pmset change
   * cannot leave the UI claiming the opposite state.
   */
  async function status() {
    const sleepDisabled = await power.readSleepDisabled()
    if (sleepDisabled && state.phase === 'idle') {
      state.phase = 'armed'
      state.armedAt = state.armedAt ?? now()
      displayOffRequested = false
      state.lastError = null
      persist()
      ensureWatcher()
      void tick()
    } else if (!sleepDisabled && (state.phase === 'armed' || state.phase === 'closed')) {
      if (state.savedBrightness !== null) {
        try {
          await power.setBrightness(state.savedBrightness)
          state.savedBrightness = null
        } catch (error) {
          state.lastError = `恢复屏幕亮度失败：${messageOf(error)}`
          persist()
          return { ...snapshot(), sleepDisabled }
        }
      }
      state.phase = 'idle'
      displayOffRequested = false
      state.lastResetAt = now()
      state.lastResetReason = 'external'
      state.lastError = null
      persist()
      stopWatcher()
    }
    return { ...snapshot(), sleepDisabled }
  }

  /** Called once after plugin activation: resume watching a persisted shot. */
  async function resume() {
    if (disposed) return snapshot()
    try {
      await status()
    } catch (error) {
      state.lastError = messageOf(error)
      persist()
    }
    if (state.phase !== 'idle') {
      ensureWatcher()
      await tick()
    }
    return snapshot()
  }

  function dispose() {
    disposed = true
    stopWatcher()
  }

  return { snapshot, status, arm, cancel, resume, tick, dispose }
}