import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSignal } from '../lib/parse.mjs';

test('parses a classic long call with entry, SL and TP', () => {
  const s = parseSignal('🚀 BTC LONG\nEntry: 97,100\nSL: 95000\nTP: 101000');
  assert.deepEqual(s, { coin: 'BTC', side: 'long', entry: 97100, sl: 95000, tp: [101000] });
});

test('parses short calls with $ ticker, several targets and k suffix', () => {
  const s = parseSignal('$ETH short now. entry 3.45k, stop 3.6k, targets 3.3k / 3.2k');
  assert.deepEqual(s, { coin: 'ETH', side: 'short', entry: 3450, sl: 3600, tp: [3300, 3200] });
});

test('buy/sell words and market entry', () => {
  const s = parseSignal('Buying SOL here, sl 180 tp 210');
  assert.deepEqual(s, { coin: 'SOL', side: 'long', entry: null, sl: 180, tp: [210] });
});

test('returns null for chatter without a side', () => {
  assert.equal(parseSignal('gm everyone, market looks spicy today'), null);
});

test('returns null when no coin is known', () => {
  assert.equal(parseSignal('long here sl 1 tp 2', { known: new Set(['BTC']) }), null);
});

test('only accepts coins in the known set when given', () => {
  const s = parseSignal('HYPE long sl 30 tp 40', { known: new Set(['HYPE', 'BTC']) });
  assert.equal(s.coin, 'HYPE');
});

test('rejects a stop on the wrong side of entry', () => {
  assert.equal(parseSignal('BTC long entry 100000 sl 105000 tp 110000'), null);
});
