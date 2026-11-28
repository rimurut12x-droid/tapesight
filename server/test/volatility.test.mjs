import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barMoves, percentile, thresholdFrom, createVolatility } from '../lib/volatility.mjs';
import { createAlerts } from '../lib/alerts.mjs';

const bar = (c, h = c, l = c) => ({ t: 0, o: c, h, l, c });

test('bar moves measure the wick from the previous close', () => {
  const m = barMoves([bar(100), bar(100, 102, 99), bar(100, 100, 97)]);
  assert.deepEqual(m, [2, 3]);
});

test('threshold is the 99th percentile, rounded and clamped', () => {
  const calm = [bar(100), ...Array.from({ length: 999 }, (_, i) => bar(100, i % 100 === 0 ? 100.9 : 100.1, 99.9))];
  assert.equal(thresholdFrom(calm), 0.9);
  const dead = Array.from({ length: 600 }, () => bar(100, 100.01, 99.99));
  assert.equal(thresholdFrom(dead), 0.5);
  const wild = Array.from({ length: 600 }, (_, i) => bar(100, 100 + (i % 2 ? 20 : 0), 100));
  assert.equal(thresholdFrom(wild), 6);
  assert.equal(percentile([], 0.99), null);
});

test('get() returns null until computed, then the cached value', async () => {
  let calls = 0;
  const rows = Array.from({ length: 600 }, (_, i) => bar(100, i % 50 === 0 ? 101.2 : 100.2, 99.8));
  const v = createVolatility({ candles: async () => { calls++; return rows; } });
  assert.equal(v.get('BTC'), null);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(v.get('BTC'), 1.2);
  assert.equal(calls, 1);
});

test('alerts use the coin\'s own threshold when known', () => {
  let t = Date.parse('2026-11-28T10:00:00Z');
  const px = { BTC: 100000, ZEC: 500 };
  const fired = [];
  const volatility = { get: (c) => ({ BTC: 0.8, ZEC: 2.5 })[c], peek: (c) => ({ BTC: 0.8, ZEC: 2.5 })[c] };
  const alerts = createAlerts({ now: () => t, price: (c) => px[c], market: { ctx: () => null, top: () => [] }, volatility, onAlert: (a) => fired.push(a), initial: { watch: ['BTC', 'ZEC'] } });
  const run = (ms) => { for (let s = 0; s < ms; s += 30_000) { t += 30_000; alerts.check(); } };
  run(6 * 60_000);
  px.BTC = 99000; // -1.0%: above BTC's 0.8%
  px.ZEC = 490; // -2.0%: below ZEC's 2.5%
  run(30_000);
  assert.deepEqual(fired.map((a) => a.coin), ['BTC']);
  assert.equal(fired[0].thresholdPct, 0.8);
  assert.equal(fired[0].adaptive, true);
  assert.deepEqual(alerts.state().thresholds, { BTC: 0.8, ZEC: 2.5 });
});
