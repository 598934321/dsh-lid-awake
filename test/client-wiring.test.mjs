import test from 'node:test'
import assert from 'node:assert/strict'

test('client registers the composer dock toggle and both locale dictionaries', async () => {
  let loaded
  globalThis.window = { __ModuleLoader__: { load(entry) { loaded = entry } } }
  await import('../client.js')
  assert.equal(loaded.id, '@local/dsh-lid-awake')

  const fakeReact = {
    createElement: (...args) => args,
    useState: (value) => [value, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
  }
  const mod = loaded.factory((name) => {
    assert.equal(name, 'react')
    return fakeReact
  })

  let registered
  let dicts
  const injectedSlots = []
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: (ns, value) => { dicts = { ns, value }; return () => {} } },
    slots: {
      inject: (name, cb) => { injectedSlots.push(name); return cb() },
      register: (options, component) => { registered = { options, component }; return () => {} },
    },
  }

  mod.apply(ctx)
  assert.deepEqual(mod.inject, ['slots', 'locale'])
  assert.deepEqual(injectedSlots, ['conversation.composer.dock'])
  assert.equal(registered.options.name, 'conversation.composer.dock')
  assert.equal(registered.options.id, 'lid-awake')
  assert.equal(registered.options.locale, 'dsh-lid-awake')
  assert.equal(dicts.ns, 'dsh-lid-awake')
  assert.equal(dicts.value.zh.action, '合盖继续运行')
  assert.equal(dicts.value.zh.armed, '已开启 · 请合盖')
  assert.equal(dicts.value.zh.closed, '合盖运行中')
  assert.equal(dicts.value.en.action, 'Lid awake (one shot)')
  assert.deepEqual(Object.keys(dicts.value.zh).sort(), Object.keys(dicts.value.en).sort())
  assert.equal(typeof registered.component, 'function')

  // First render is the loading state (armed === null); this also catches undefined locals.
  const t = (key, params) => {
    let value = dicts.value.zh[key] ?? key
    if (params?.message !== undefined) value = value.replace('{message}', params.message)
    return value
  }
  const rendered = registered.component({ t })
  assert.ok(JSON.stringify(rendered).includes('读取状态…'))
  assert.ok(JSON.stringify(rendered).includes('aria-busy') === false)

  delete globalThis.window
})