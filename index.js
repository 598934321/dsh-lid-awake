/**
 * Host half of @local/dsh-lid-awake.
 *
 * Exposes two authenticated same-origin routes used by the composer toggle:
 *   POST /api/dsh-lid-awake/status -> {supported, armed}
 *   POST /api/dsh-lid-awake/set    -> {supported, armed, changed}
 * Changing SleepDisabled needs one macOS administrator authorization.
 */
import { createLidAwakeController } from './lib/power.js'

export const ROUTE_BASE = '/api/dsh-lid-awake'

/** @param {unknown} payload @param {number} [status] */
function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/** @param {unknown} error */
function errorResponse(error) {
  const code = /** @type {any} */ (error)?.code
  const message = error instanceof Error ? error.message : String(error)
  const status = code === 'bad-request' || code === 'unsupported' ? 400 : code === 'cancelled' ? 409 : 500
  return json({ ok: false, error: { code: typeof code === 'string' ? code : 'internal', message } }, status)
}

/** @param {Request} request */
async function readJson(request) {
  try {
    const text = await request.text()
    if (text.trim().length === 0) return {}
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Build the two route handlers. Exported separately so unit tests can drive
 * them without a running webserver.
 * @param {ReturnType<typeof createLidAwakeController>} controller
 */
export function createRouteHandlers(controller) {
  let queue = Promise.resolve()
  /** @param {() => Promise<any>} task */
  const enqueue = (task) => {
    const next = queue.then(task, task)
    queue = next.then(() => undefined, () => undefined)
    return next
  }

  /** @param {Request} request */
  async function handleStatus(request) {
    await readJson(request)
    try {
      return json({ ok: true, value: await controller.readState() })
    } catch (error) {
      return errorResponse(error)
    }
  }

  /** @param {Request} request */
  async function handleSet(request) {
    const body = await readJson(request)
    if (typeof body.armed !== 'boolean') {
      return json({ ok: false, error: { code: 'bad-request', message: 'armed 必须是 true 或 false。' } }, 400)
    }
    try {
      const value = await enqueue(() => controller.setArmed(body.armed))
      return json({ ok: true, value })
    } catch (error) {
      return errorResponse(error)
    }
  }

  return { handleStatus, handleSet }
}

/**
 * Register both routes on the Host Connection fetch registry (same-origin
 * requests carry the page credential). Returns a combined disposer.
 * @param {any} connection
 * @param {ReturnType<typeof createLidAwakeController>} controller
 */
export function registerRoutes(connection, controller) {
  const { handleStatus, handleSet } = createRouteHandlers(controller)
  const disposeStatus = connection.fetch.register({
    path: ROUTE_BASE + '/status',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: handleStatus,
  })
  const disposeSet = connection.fetch.register({
    path: ROUTE_BASE + '/set',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: handleSet,
  })
  return () => {
    try { disposeStatus() } catch { /* already disposed */ }
    try { disposeSet() } catch { /* already disposed */ }
  }
}

/** @param {any} ctx */
export function apply(ctx) {
  const controller = createLidAwakeController()
  let disposeRoutes = () => {}

  ctx.inject(['connection'], (scope) => {
    try {
      const connection = scope.get?.('connection') ?? scope.connection
      if (connection === undefined || typeof connection.fetch?.register !== 'function') {
        ctx.logger?.warn?.('dsh-lid-awake: connection.fetch is unavailable; routes not registered')
        return
      }
      try { disposeRoutes() } catch { /* previous injection was already disposed */ }
      disposeRoutes = registerRoutes(connection, controller)
      ctx.logger?.info?.('dsh-lid-awake: routes registered')
    } catch (error) {
      ctx.logger?.warn?.(`dsh-lid-awake: route registration failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  ctx.effect(() => () => {
    const dispose = disposeRoutes
    disposeRoutes = () => {}
    try { dispose() } catch { /* best-effort unload */ }
  }, 'dsh-lid-awake lifecycle')
}
