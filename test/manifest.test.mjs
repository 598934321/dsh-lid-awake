import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import * as host from '../index.js'

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8')

test('manifest points at present runtime and locale resources', () => {
  const pkg = JSON.parse(read('../package.json'))
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  for (const inject of ['@deepseek-ai/dsh-client-ui-conversation', '@deepseek-ai/dsh-client-locale']) {
    assert.ok(pkg.dsh.client.inject.includes(inject), inject)
  }
  for (const relative of ['../index.js', '../client.js', '../cordis.patch.yml', '../icon.svg', '../locale/en.json', '../locale/zh.json']) {
    assert.ok(existsSync(new URL(relative, import.meta.url)), relative)
  }
  const en = JSON.parse(read('../locale/en.json'))
  const zh = JSON.parse(read('../locale/zh.json'))
  assert.equal(en.meta.title, 'Lid-closed awake')
  assert.equal(zh.meta.title, '合盖继续运行')
  assert.ok(en.meta.description.length > 30 && zh.meta.description.length > 30)
  assert.ok(read('../icon.svg').includes('viewBox="0 0 36 36"'))
  assert.equal(pkg.name, '@hystudio/dsh-lid-awake')
  assert.equal(pkg.private, false)
  assert.equal(pkg.license, 'MIT')
  assert.ok(pkg.files.includes('docs') && pkg.files.includes('lib') && pkg.files.includes('LICENSE'))
  assert.ok(!pkg.files.includes('test'), 'tests stay out of the published tarball')
  assert.ok(!read('../client.js').includes("from '@deepseek-ai/"), 'client must not import Harness client packages')
  assert.ok(!read('../index.js').includes('caffeinate'), 'we must not present caffeinate as a lid-sleep fix')
})

test('host entry exports the route helpers and apply', () => {
  assert.equal(typeof host.apply, 'function')
  assert.equal(typeof host.createRouteHandlers, 'function')
  assert.equal(typeof host.registerRoutes, 'function')
  assert.equal(host.ROUTE_BASE, '/api/dsh-lid-awake')
})
