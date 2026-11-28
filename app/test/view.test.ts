import { test } from 'node:test'
import assert from 'node:assert/strict'
import { render, reconcile, onInput, type DeskState, type Ui } from '../src/view.ts'

const base = (over: Partial<DeskState> = {}): DeskState => ({
  now: 1_000_000, pending: null, pendingCount: 0, positions: [], openPnl: 0, realizedPnl: 0,
  lastClosed: null, trades: 0, wins: 0, ...over,
})
const call = { id: 's1', coin: 'BTC', side: 'long' as const, entry: 100000, sl: 98000, tp: [104000], source: 'Alpha', receivedAt: 990_000, mark: 100100 }
const pos = { id: 'p1', coin: 'ETH', side: 'short' as const, entry: 3000, size: 1 / 3, notional: 1000, sl: 3100, tp: 2800, mark: 2970, pnl: 10, source: 'Alpha' }
const ui0: Ui = { mode: 'book', cursor: 0, confirmId: null, toast: null, offline: false }

test('a new call takes over the screen with copy as the default action', () => {
  const s = base({ pending: call, pendingCount: 1 })
  const ui = reconcile(s, ui0)
  assert.equal(ui.mode, 'call')
  const v = render(s, ui)
  assert.match(v.body, /BTC {2}LONG/)
  assert.match(v.body, /R:R 2\.0/)
  assert.match(v.foot, /▶ COPY 1x/)
})

test('tap on the default action copies the call at 1x', () => {
  const s = base({ pending: call, pendingCount: 1 })
  const [, intent] = onInput(s, reconcile(s, ui0), 'tap')
  assert.deepEqual(intent, { kind: 'act', type: 'copy', id: 's1', mult: 1 })
})

test('scrolling down twice then tapping skips', () => {
  const s = base({ pending: call, pendingCount: 1 })
  let ui = reconcile(s, ui0)
  ;[ui] = onInput(s, ui, 'down')
  ;[ui] = onInput(s, ui, 'down')
  const [, intent] = onInput(s, ui, 'tap')
  assert.deepEqual(intent, { kind: 'act', type: 'skip', id: 's1', mult: 0 })
})

test('closing a position needs a second confirm, and KEEP is the default', () => {
  const s = base({ positions: [pos] })
  let [ui, intent] = onInput(s, reconcile(s, ui0), 'tap')
  assert.equal(ui.mode, 'confirm')
  assert.match(render(s, ui).foot, /▶ KEEP/)
  ;[ui, intent] = onInput(s, ui, 'tap')
  assert.deepEqual(intent, { kind: 'ui' })
  ;[ui] = onInput(s, ui, 'tap')
  ;[ui] = onInput(s, ui, 'up')
  ;[, intent] = onInput(s, ui, 'tap')
  assert.deepEqual(intent, { kind: 'act', type: 'close', id: 'p1' })
})

test('double-tap backs out of the confirm, and exits from the book', () => {
  const s = base({ positions: [pos] })
  let [ui] = onInput(s, reconcile(s, ui0), 'tap')
  let intent
  ;[ui, intent] = onInput(s, ui, 'double')
  assert.equal(ui.mode, 'book')
  ;[, intent] = onInput(s, ui, 'double')
  assert.deepEqual(intent, { kind: 'exit' })
})

test('header shows total PnL and offline state', () => {
  assert.match(render(base({ positions: [pos], openPnl: 10, realizedPnl: -2.5 }), ui0).head, /1 open {4}PnL \+\$7\.50/)
  assert.match(render(null, { ...ui0, offline: true }).head, /offline/)
})

test('every line fits the font: no glyphs outside the G2 set used in templates', () => {
  const v = render(base({ pending: call, pendingCount: 2 }), reconcile(base({ pending: call }), ui0))
  assert.doesNotMatch(v.body + v.foot + v.head, /[✓✕]/)
})

test('the call shows its caller record, and a losing caller starts on SKIP', () => {
  const losing = { source: 'Pump Kings', resolved: 8, wins: 2, sumR: -3.5, verdict: 'losing' as const, line: '2/8 won · -3.5R · LOSING record' }
  const s = base({ pending: { ...call, source: 'Pump Kings', caller: losing }, pendingCount: 1 })
  const ui = reconcile(s, ui0)
  const v = render(s, ui)
  assert.match(v.body, /record: 2\/8 won · -3\.5R · LOSING record/)
  assert.match(v.foot, /▶ SKIP/)
})

test('after acting on a call the next call is reconciled fresh', () => {
  const s = base({ pending: call, pendingCount: 2 })
  const [ui] = onInput(s, reconcile(s, ui0), 'tap')
  const losing = { source: 'X', resolved: 6, wins: 1, sumR: -4, verdict: 'losing' as const, line: 'x' }
  const next = base({ pending: { ...call, id: 's2', caller: losing }, pendingCount: 1 })
  assert.equal(reconcile(next, ui).cursor, 2)
})

test('the idle screen lists the top callers', () => {
  const s = base({ callers: [{ source: 'Alpha', resolved: 6, wins: 5, sumR: 7.2, verdict: 'profitable', line: '5/6 won · +7.2R · profitable' }] })
  assert.match(render(s, reconcile(s, ui0)).body, /CALLERS\nAlpha: 5\/6 won/)
})
