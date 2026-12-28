// shellGate (src/plugin.js): off under Hermes' redesigned interface, on under
// the classic one, and across a live switch. Runs the real source, cut out at
// its markers, against a page of stubs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

const source = fs.readFileSync(new URL('../src/plugin.js', import.meta.url), 'utf8')
const code = source.split('// @shell-gate {')[1].split('// } @shell-gate')[0]

function page(shell, store = {}) {
  const env = { log: [], notices: [], live: new Set(), dispose: [], observing: false }
  const root = { dataset: shell ? { shell } : {} }
  let changed = null
  const sdk = { host: { notify: notice => env.notices.push(notice), navigate: () => {} } }

  class MutationObserver {
    constructor(fn) { changed = fn }
    observe() { env.observing = true }
    disconnect() { env.observing = false }
  }

  const gate = new Function(
    'sdk', 'document', 'MutationObserver', 'STYLE_ID', 'VERSION', 'unpaint', 'console',
    `${code}\nreturn shellGate`
  )(sdk, { documentElement: root, getElementById: () => null }, MutationObserver, 'mg-css', 'v', () => env.log.push('unpaint'), console)

  const ctx = {
    onDispose: fn => env.dispose.push(fn),
    register: item => (env.live.add(item), () => env.live.delete(item)),
    storage: { get: (key, fallback) => store[key] ?? fallback, set: (key, value) => { store[key] = value } }
  }

  gate(ctx, look => {
    env.log.push('start')
    look.register('button')
    look.onDispose(() => env.log.push('stop'))
  })

  return { ...env, env, root, store, turn: next => { next ? (root.dataset.shell = next) : delete root.dataset.shell; changed() } }
}

test('classic: starts at once and says nothing', () => {
  const p = page()

  assert.deepEqual(p.log, ['start'])
  assert.deepEqual([...p.live], ['button'])
  assert.equal(p.notices.length, 0)
})

test('redesigned: stays off, lifts the veil, says why once', () => {
  const p = page('portal')

  p.turn('portal')
  assert.deepEqual(p.log, [])
  assert.equal(p.live.size, 0)
  assert.equal(p.root.dataset.mgReady, 'v')
  assert.equal(p.notices.length, 1)
})

test('live switch: on, then off again with nothing left registered', () => {
  const p = page('portal')

  p.turn(null)
  assert.deepEqual(p.log, ['start'])
  assert.equal(p.notices.at(-1).kind, 'success')
  assert.equal(p.notices.at(-1).id, p.notices[0].id)

  p.turn('portal')
  assert.deepEqual(p.log, ['start', 'stop', 'unpaint'])
  assert.equal(p.live.size, 0)
  assert.equal(p.root.dataset.mgReady, 'v')
})

test('a dismissed notice stays dismissed', () => {
  const p = page('portal')

  p.notices[0].onDismiss()
  assert.equal(page('portal', p.store).notices.length, 0)
})

test('unload: stops the look and the watching', () => {
  const p = page()

  p.dispose.forEach(fn => fn())
  assert.deepEqual(p.log, ['start', 'stop'])
  assert.equal(p.live.size, 0)
  assert.equal(p.env.observing, false)
})
