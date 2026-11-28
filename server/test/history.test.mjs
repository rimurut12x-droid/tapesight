import { test } from 'node:test';
import assert from 'node:assert/strict';
import { similarMoves, thresholdFor, historyLine, createHistory } from '../lib/history.mjs';

// Builds 5m closes; each entry is a close price.
const bars = (closes) => closes.map((c, i) => ({ t: i * 300_000, o: c, h: c, l: c, c }));
const flat = (n, px = 100) => Array(n).fill(px);

test('finds dumps of the same size and what happened an hour later', () => {
  // dump 100 -> 97 (-3%), then 1h later 98 (bounce); second dump 100 -> 97, then 95 (kept dumping)
  const closes = [...flat(5), 97, ...flat(11, 97), 99, ...flat(20, 100), 97, ...flat(11, 97), 95, ...flat(5, 95)];
  const s = similarMoves(bars(closes), { dir: -1, movePct: 2 });
  assert.equal(s.n, 2);
  assert.equal(s.reversed, 1);
  assert.equal(s.continued, 1);
});

test('a wick that reaches the trigger counts even if the bar closes back', () => {
  const rows = bars([...flat(5), 100, ...flat(13)]);
  rows[5].l = 97.5; // -2.5% wick, close back at 100
  const s = similarMoves(rows, { dir: -1, movePct: 2 });
  assert.equal(s.n, 1);
  assert.equal(s.reversed, 1); // 98 trigger -> 100 an hour later
});

test('pumps are counted separately from dumps', () => {
  const closes = [...flat(5), 103, ...flat(11, 103), 101, ...flat(5, 101)];
  assert.equal(similarMoves(bars(closes), { dir: -1, movePct: 2 }).n, 0);
  const up = similarMoves(bars(closes), { dir: 1, movePct: 2 });
  assert.equal(up.n, 1);
  assert.equal(up.reversed, 1);
});

test('threshold rounds down to a quarter percent, never below 0.25%', () => {
  assert.equal(thresholdFor(-2.14), 2);
  assert.equal(thresholdFor(1.74), 1.5);
  assert.equal(thresholdFor(0.6), 0.5);
  assert.equal(thresholdFor(0.31), 0.25);
  assert.equal(thresholdFor(0.1), 0.25);
});

test('history line reads like a trader would say it', () => {
  assert.equal(
    historyLine({ dir: -1, threshold: 2, days: 15, stats: { n: 9, reversed: 6, avg: 0.42 } }),
    '15d: 9 dumps 2%+ · bounced 6/9 · avg +0.4% 1h later',
  );
  assert.equal(
    historyLine({ dir: 1, threshold: 1.5, days: 15, stats: { n: 2, reversed: 1, avg: -0.2 } }),
    '15d: 2 pumps 1.5%+ · pulled back 1/2 · avg -0.2% 1h later (small sample)',
  );
  assert.match(historyLine({ dir: -1, threshold: 3, days: 15, stats: { n: 0 } }), /Rare move/);
});

test('history is cached per coin', async () => {
  let calls = 0;
  const closes = [...flat(100), 97, ...flat(20, 98)];
  const h = createHistory({ candles: async () => { calls++; return bars(closes); } });
  const a = await h.forMove({ kind: 'move', coin: 'BTC', dir: -1, movePct: -3, windowMin: 5 });
  await h.forMove({ kind: 'move', coin: 'BTC', dir: -1, movePct: -3, windowMin: 5 });
  assert.equal(calls, 1);
  assert.equal(a.n, 1);
  assert.match(a.line, /bounced 1\/1/);
  assert.equal(await h.forMove({ kind: 'level', coin: 'BTC' }), null);
});
