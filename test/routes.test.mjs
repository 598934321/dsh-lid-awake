import test from 'node:test'
import assert from 'node:assert/strict'
import { ROUTE_BASE, apply, createRouteHandlers, registerRoutes } from '../index.js'

const req = (path, body) => new Request('http://localhost' + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body ?? {}),
})

const tick = () => new Promise((resolve) => setImmediate(resolve))

function fakeService(overrides = {}) {
  const calls = []
  const base = {
    snapshot() { return { supported: true, phase: 'idle', armedAt: null, lastResetAt: null, lastResetReason: null, lastError: null } },
    async arm() { calls.push('arm'); return { ...base.snapshot(), phase: 'armed', armedAt: 10 } },
    async cancel() { calls.push('cancel'); return { ...base.snapshot(), lastResetAt: 20, lastResetReason: 'cancelled' } },
  }
  const service = Object.assign(base, overrides, { calls })
  if (typeof overrides.status !== 'function') service.status = async () => service.snapshot()
  return service
}

test('status returns the one-shot snapshot from the service', async () => {
  const service = fakeService({
    snapshot() { return { supported: true, phase: 'armed', armedAt: 1, lastResetAt: null, lastResetReason: null, lastError: null } },
  })
  const handlers = createRouteHandlers(service)
  const res = await handlers.handleStatus(req(ROUTE_BASE + '/status', {}))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, value: { supported: true, phase: 'armed', armedAt: 1, lastResetAt: null, lastResetReason: null, lastError: null } })
})

test('set armed:true calls arm once and returns its snapshot', async () => {
  const service = fakeService()
  const handlers = createRouteHandlers(service)
  const res = await handlers.handleSet(req(ROUTE_BASE + '/set', { armed: true }))
  assert.equal(res.status, 200)
  assert.equal((await res.json()).value.phase, 'armed')
  assert.deepEqual(service.calls, ['arm'])
})

test('set armed:false calls cancel once and returns its snapshot', async () => {
  const service = fakeService()
  const handlers = createRouteHandlers(service)
  const res = await handlers.handleSet(req(ROUTE_BASE + '/set', { armed: false }))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.value.phase, 'idle')
  assert.equal(body.value.lastResetReason, 'cancelled')
  assert.deepEqual(service.calls, ['cancel'])
})

test('set route validates armed and maps a cancelled admin prompt to 409', async () => {
  const service = fakeService({
    async arm() { throw Object.assign(new Error('已取消管理员验证。'), { code: 'cancelled' }) },
  })
  const handlers = createRouteHandlers(service)
  const bad = await handlers.handleSet(req(ROUTE_BASE + '/set', { armed: 'yes' }))
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).error.code, 'bad-request')

  const res = await handlers.handleSet(req(ROUTE_BASE + '/set', { armed: true }))
  assert.equal(res.status, 409)
  const body = await res.json()
  assert.equal(body.ok, false)
  assert.equal(body.error.code, 'cancelled')
})

test('concurrent set requests are serialized (no two admin prompts at once)', async () => {
  let releaseFirst
  const gate = new Promise((resolve) => { releaseFirst = resolve })
  const order = []
  const service = fakeService({
    async arm() { order.push('arm-start'); await gate; order.push('arm-end'); return { ...fakeService().snapshot(), phase: 'armed' } },
    async cancel() { order.push('cancel'); return { ...fakeService().snapshot() } },
  })
  const handlers = createRouteHandlers(service)
  const first = handlers.handleSet(req(ROUTE_BASE + '/set', { armed: true }))
  await tick()
  const second = handlers.handleSet(req(ROUTE_BASE + '/set', { armed: false }))
  await tick()
  assert.deepEqual(order, ['arm-start'])
  releaseFirst()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.deepEqual(order, ['arm-start', 'arm-end', 'cancel'])
})

test('registerRoutes registers both POST routes and its disposer removes both', () => {
  const registrations = []
  const connection = {
    fetch: {
      register(config) {
        registrations.push(config)
        return () => { config.disposed = true }
      },
    },
  }
  const dispose = registerRoutes(connection, fakeService())
  assert.deepEqual(registrations.map((r) => r.path), [ROUTE_BASE + '/status', ROUTE_BASE + '/set'])
  for (const route of registrations) {
    assert.deepEqual(route.methods, ['POST'])
    assert.equal(route.requestBody, 'buffered')
    assert.equal(typeof route.fetch, 'function')
  }
  dispose()
  assert.ok(registrations.every((r) => r.disposed === true))
})

test('apply injects connection and registers both routes; lifecycle disposes them', () => {
  const registrations = []
  const connection = {
    fetch: { register(config) { registrations.push(config); return () => {} } },
  }
  let injected
  const cleanups = []
  const ctx = {
    inject(deps, callback) { injected = deps; callback({ get: (name) => name === 'connection' ? connection : undefined }) },
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup) },
    logger: { warn() {}, info() {} },
  }
  apply(ctx)
  assert.deepEqual(injected, ['connection'])
  assert.equal(registrations.length, 2)
  assert.equal(cleanups.length, 1)
  assert.equal(typeof cleanups[0], 'function')
  cleanups[0]()
})