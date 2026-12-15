import test from 'node:test'
import assert from 'node:assert/strict'
import { ROUTE_BASE, apply, createRouteHandlers, registerRoutes } from '../index.js'

const req = (path, body) => new Request('http://localhost' + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body ?? {}),
})

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('status route returns the controller state and maps read errors', async () => {
  const handlers = createRouteHandlers({
    async readState() { return { supported: true, armed: false } },
    async setArmed() { throw new Error('not used') },
  })
  const ok = await handlers.handleStatus(req(ROUTE_BASE + '/status', {}))
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { ok: true, value: { supported: true, armed: false } })

  const failing = createRouteHandlers({
    async readState() { throw Object.assign(new Error('no pmset'), { code: 'read-failed' }) },
    async setArmed() { throw new Error('not used') },
  })
  const res = await failing.handleStatus(req(ROUTE_BASE + '/status', {}))
  assert.equal(res.status, 500)
  assert.deepEqual(await res.json(), { ok: false, error: { code: 'read-failed', message: 'no pmset' } })
})

test('set route validates armed and returns the controller result', async () => {
  const calls = []
  const handlers = createRouteHandlers({
    async readState() { return { supported: true, armed: false } },
    async setArmed(armed) { calls.push(armed); return { supported: true, armed, changed: true } },
  })

  const bad = await handlers.handleSet(req(ROUTE_BASE + '/set', { armed: 'yes' }))
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).error.code, 'bad-request')
  assert.deepEqual(calls, [])

  const good = await handlers.handleSet(req(ROUTE_BASE + '/set', { armed: true }))
  assert.equal(good.status, 200)
  assert.deepEqual(await good.json(), { ok: true, value: { supported: true, armed: true, changed: true } })
  assert.deepEqual(calls, [true])
})

test('set route maps a cancelled admin prompt to 409 with code cancelled', async () => {
  const handlers = createRouteHandlers({
    async readState() { return { supported: true, armed: false } },
    async setArmed() { throw Object.assign(new Error('已取消管理员验证。'), { code: 'cancelled' }) },
  })
  const res = await handlers.handleSet(req(ROUTE_BASE + '/set', { armed: true }))
  assert.equal(res.status, 409)
  const body = await res.json()
  assert.equal(body.ok, false)
  assert.equal(body.error.code, 'cancelled')
})

test('concurrent set requests are serialized (one admin prompt at a time)', async () => {
  let releaseFirst
  const gate = new Promise((resolve) => { releaseFirst = resolve })
  let active = 0
  let max = 0
  const order = []
  const handlers = createRouteHandlers({
    async readState() { return { supported: true, armed: false } },
    async setArmed(armed) {
      active += 1
      max = Math.max(max, active)
      if (armed === true) await gate
      order.push(armed)
      active -= 1
      return { supported: true, armed, changed: true }
    },
  })

  const first = handlers.handleSet(req(ROUTE_BASE + '/set', { armed: true }))
  await tick()
  const second = handlers.handleSet(req(ROUTE_BASE + '/set', { armed: false }))
  await tick()
  assert.deepEqual(order, [])
  releaseFirst()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.deepEqual(order, [true, false])
  assert.equal(max, 1)
})

test('registerRoutes registers two POST routes and its disposer removes both', () => {
  const registrations = []
  const connection = {
    fetch: {
      register(config) {
        registrations.push(config)
        return () => { config.disposed = true }
      },
    },
  }
  const dispose = registerRoutes(connection, {
    async readState() { return { supported: true, armed: false } },
    async setArmed() { return { supported: true, armed: true, changed: true } },
  })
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
