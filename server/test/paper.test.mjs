import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDesk } from '../lib/desk.mjs';

const sig = (over = {}) => ({ coin: 'BTC', side: 'long', entry: 100000, sl: 98000, tp: [104000], ...over });

function deskAt(px, opts = {}) {
  const prices = { BTC: px, ETH: 3000 };
  let t = Date.parse('2026-11-28T10:00:00Z');
  const desk = createDesk({ notionalUsd: 1000, now: () => t, price: (c) => prices[c], ...opts });
  return { desk, prices, tick: (ms) => { t += ms; } };
}

test('incoming signals queue up and the oldest pending one is shown first', () => {
  const { desk } = deskAt(100000);
  desk.addSignal(sig(), { source: 'Alpha Calls', messageId: 1 });
  desk.addSignal(sig({ coin: 'ETH', entry: 3000, sl: 2900, tp: [3200] }), { source: 'Alpha Calls', messageId: 2 });
  const s = desk.state();
  assert.equal(s.pending.coin, 'BTC');
  assert.equal(s.pendingCount, 2);
});

test('copy opens a paper position at the live price with the chosen size', () => {
  const { desk } = deskAt(100500);
  const id = desk.addSignal(sig(), { source: 'A', messageId: 1 }).id;
  const pos = desk.copy(id, 0.5);
  assert.equal(pos.entry, 100500);
  assert.equal(pos.notional, 500);
  assert.ok(Math.abs(pos.size - 500 / 100500) < 1e-12);
  assert.equal(desk.state().pendingCount, 0);
  assert.equal(desk.state().positions.length, 1);
});

test('copying twice is refused', () => {
  const { desk } = deskAt(100000);
  const id = desk.addSignal(sig(), { source: 'A', messageId: 1 }).id;
  desk.copy(id, 1);
  assert.throws(() => desk.copy(id, 1), /not pending/);
});

test('skip removes the signal without a position', () => {
  const { desk } = deskAt(100000);
  const id = desk.addSignal(sig(), { source: 'A', messageId: 1 }).id;
  desk.skip(id);
  assert.equal(desk.state().pending, null);
  assert.equal(desk.state().positions.length, 0);
});

test('live PnL follows the price for longs and shorts', () => {
  const { desk, prices } = deskAt(100000);
  desk.copy(desk.addSignal(sig(), { source: 'A', messageId: 1 }).id, 1);
  desk.copy(desk.addSignal(sig({ coin: 'ETH', side: 'short', entry: 3000, sl: 3100, tp: [2800] }), { source: 'A', messageId: 2 }).id, 1);
  prices.BTC = 101000; prices.ETH = 2970;
  const [btc, eth] = desk.state().positions;
  assert.ok(Math.abs(btc.pnl - 10) < 1e-9);
  assert.ok(Math.abs(eth.pnl - 10) < 1e-9);
  assert.ok(Math.abs(desk.state().openPnl - 20) < 1e-9);
});

test('mark() closes a position at its stop or first target', () => {
  const { desk, prices } = deskAt(100000);
  desk.copy(desk.addSignal(sig(), { source: 'A', messageId: 1 }).id, 1);
  prices.BTC = 97900;
  const closed = desk.mark();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].reason, 'stop');
  assert.equal(desk.state().positions.length, 0);
  assert.ok(desk.state().realizedPnl < 0);
});

test('manual close realizes PnL', () => {
  const { desk, prices } = deskAt(100000);
  const pos = desk.copy(desk.addSignal(sig(), { source: 'A', messageId: 1 }).id, 1);
  prices.BTC = 102000;
  const done = desk.close(pos.id);
  assert.equal(done.reason, 'manual');
  assert.ok(Math.abs(desk.state().realizedPnl - 20) < 1e-9);
});

test('pending signals expire after the TTL', () => {
  const { desk, tick } = deskAt(100000, { signalTtlMs: 60_000 });
  desk.addSignal(sig(), { source: 'A', messageId: 1 });
  tick(61_000);
  assert.equal(desk.state().pending, null);
});

test('the same channel message is only queued once', () => {
  const { desk } = deskAt(100000);
  desk.addSignal(sig(), { source: 'A', messageId: 7, chatId: 5 });
  assert.equal(desk.addSignal(sig(), { source: 'A', messageId: 7, chatId: 5 }), null);
  assert.equal(desk.state().pendingCount, 1);
});

test('copy is refused when there is no live price', () => {
  const { desk } = deskAt(undefined);
  const id = desk.addSignal(sig(), { source: 'A', messageId: 1 }).id;
  assert.throws(() => desk.copy(id, 1), /no live price/);
});

test('an alert has no side: the trader picks one and gets a default stop and target', () => {
  const { desk } = deskAt(100000);
  const alert = { coin: 'BTC', side: null, entry: null, sl: null, tp: [], alert: { kind: 'move', title: 'BTC -2.0% in 5m' } };
  const id = desk.addSignal(alert, { source: 'TapeSight', messageId: 'a1', chatId: 'alert', ttlMs: 60_000 }).id;
  assert.throws(() => desk.copy(id, 1), /pick long or short/);
  const p = desk.copy(id, 1, 'short');
  assert.equal(p.side, 'short');
  assert.ok(Math.abs(p.sl - 101500) < 1e-6);
  assert.ok(Math.abs(p.tp - 97000) < 1e-6);
});

test('an alert expires on its own shorter TTL', () => {
  const { desk, tick } = deskAt(100000);
  desk.addSignal({ coin: 'BTC', side: null, entry: null, sl: null, tp: [], alert: {} }, { source: 'T', messageId: 'a2', chatId: 'alert', ttlMs: 60_000 });
  tick(61_000);
  assert.equal(desk.state().pending, null);
});
