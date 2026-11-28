import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveCall, createScorecard, verdictOf, intervalFor } from '../lib/scorecard.mjs';

const T0 = Date.parse('2026-11-20T12:00:00Z');
const M5 = 5 * 60_000;
// Builds 5m candles from [low, high] pairs; open/close sit mid-range.
const bars = (pairs, start = T0) => pairs.map(([l, h], i) => ({ t: start + i * M5, o: (l + h) / 2, h, l, c: (l + h) / 2 }));
const long = { coin: 'BTC', side: 'long', entry: 100, sl: 95, tp: [110], at: T0 };
const late = { now: T0 + 10 * 86_400_000 };

test('a long that reaches its target is a win in R', () => {
  const r = resolveCall(long, bars([[99, 101], [100, 105], [104, 111]]), late);
  assert.equal(r.outcome, 'win');
  assert.equal(r.r, 2);
});

test('a long that hits the stop first is -1R', () => {
  const r = resolveCall(long, bars([[99, 101], [94, 100], [100, 120]]), late);
  assert.equal(r.outcome, 'loss');
  assert.equal(r.r, -1);
});

test('a candle touching both stop and target counts as a stop', () => {
  const r = resolveCall(long, bars([[99, 101], [90, 120]]), late);
  assert.equal(r.outcome, 'loss');
});

test('a short wins when price falls to target', () => {
  const short = { ...long, side: 'short', sl: 105, tp: [90] };
  const r = resolveCall(short, bars([[99, 101], [95, 100], [89, 96]]), late);
  assert.equal(r.outcome, 'win');
  assert.equal(r.r, 2);
});

test('a limit entry that never fills is unfilled, not a loss', () => {
  const r = resolveCall({ ...long, entry: 80, sl: 75 }, bars([[99, 101], [100, 105]]), late);
  assert.equal(r.outcome, 'unfilled');
});

test('a call still inside its window is live', () => {
  const r = resolveCall(long, bars([[99, 101], [100, 104]]), { now: T0 + 3_600_000 });
  assert.equal(r.outcome, 'live');
});

test('after the window, an open call is marked to the last close', () => {
  const r = resolveCall(long, bars([[99, 101], [102, 104]]), { horizonMs: 2 * M5, ...late });
  assert.equal(r.outcome, 'timeout');
  assert.equal(r.r, 0.6);
});

test('a market call without a stop uses 2% assumed risk', () => {
  const r = resolveCall({ ...long, entry: null, sl: null, tp: [104] }, bars([[99, 101], [100, 105]]), late);
  assert.equal(r.outcome, 'win');
  assert.equal(r.r, 2);
});

test('verdict needs five resolved calls', () => {
  assert.equal(verdictOf(4, 10), 'unproven');
  assert.equal(verdictOf(5, 1), 'profitable');
  assert.equal(verdictOf(5, -0.5), 'losing');
});

test('interval gets coarser for older calls', () => {
  assert.equal(intervalFor(86_400_000).interval, '5m');
  assert.equal(intervalFor(30 * 86_400_000).interval, '15m');
  assert.equal(intervalFor(90 * 86_400_000).interval, '1h');
});

test('the scorecard keeps a track record per caller and dedupes', async () => {
  const data = { BTC: bars([[99, 101], [100, 105], [104, 111]]), ETH: bars([[99, 101], [94, 100]]) };
  const sc = createScorecard({ candles: async (coin) => data[coin], now: () => late.now });
  await sc.add({ source: 'Alpha', key: 'a1', at: T0, signal: long });
  await sc.add({ source: 'Alpha', key: 'a2', at: T0, signal: { ...long, coin: 'ETH' } });
  assert.equal(sc.add({ source: 'Alpha', key: 'a1', at: T0, signal: long }), null);
  await sc.add({ source: 'Beta', key: 'b1', at: T0, signal: { ...long, coin: 'ETH' } });
  const a = sc.stats('Alpha');
  assert.deepEqual([a.calls, a.resolved, a.wins, a.losses, a.sumR], [2, 2, 1, 1, 1]);
  assert.deepEqual(sc.all().map((s) => s.source), ['Alpha', 'Beta']);
});
