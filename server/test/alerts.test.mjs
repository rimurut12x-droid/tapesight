import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAlerts } from '../lib/alerts.mjs';

const MIN = 60_000;

function rig({ initial, ctx = {} } = {}) {
  let t = Date.parse('2026-11-28T10:00:00Z');
  const px = { BTC: 100000, ETH: 3000, SOL: 200, HYPE: 40, ZEC: 500, kPEPE: 0.01 };
  const ctxs = { ...ctx };
  const market = {
    ctx: (c) => ctxs[c] ?? null,
    top: () => ['ZEC', 'BTC'],
  };
  const fired = [];
  let saved = null;
  const alerts = createAlerts({ now: () => t, price: (c) => px[c], market, onAlert: (a) => fired.push(a), onChange: (s) => { saved = s; }, initial });
  // Steps the clock, checking every 30s like the server loop.
  const run = (ms) => { for (let s = 0; s < ms; s += 30_000) { t += 30_000; alerts.check(); } };
  return { alerts, px, ctxs, fired, run, saved: () => saved };
}

test('a sharp move on a watched coin fires once, then cools down', () => {
  const { px, fired, run } = rig();
  run(6 * MIN);
  assert.equal(fired.length, 0);
  px.BTC = 98000; // -2% over the window
  run(30_000);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].kind, 'move');
  assert.match(fired[0].title, /^BTC -2\.0% in 5m$/);
  assert.equal(fired[0].dir, -1);
  px.BTC = 95000;
  run(2 * MIN);
  assert.equal(fired.length, 1, 'cooldown holds');
});

test('a small move stays quiet', () => {
  const { px, fired, run } = rig();
  run(6 * MIN);
  px.BTC = 99000; // -1%
  run(MIN);
  assert.equal(fired.length, 0);
});

test('unwatched coins are ignored unless the hot layer is on, which needs bigger moves', () => {
  const { alerts, px, fired, run } = rig();
  run(6 * MIN);
  px.ZEC = 485; // -3%, but ZEC is not watched
  run(MIN);
  assert.equal(fired.length, 0);
  alerts.setHot(true);
  run(6 * MIN);
  px.ZEC = 475; // -2.1% on the hot layer: below 3%
  run(MIN);
  assert.equal(fired.length, 0);
  px.ZEC = 455; // -4.2%
  run(30_000);
  assert.equal(fired.at(-1).coin, 'ZEC');
  assert.equal(fired.at(-1).tier, 'hot');
});

test('extreme funding says which side is crowded', () => {
  const { fired, run } = rig({ ctx: { ETH: { funding: 0.0002, oiUsd: 5e8, prevDayPx: 3000 } } });
  run(30_000);
  assert.equal(fired.length, 1);
  assert.match(fired[0].title, /ETH funding \+0\.160%\/8h/);
  assert.match(fired[0].detail, /Longs crowded, longs pay shorts/);
  assert.match(fired[0].read, /dip can flush longs/);
});

test('an open interest jump fires', () => {
  const { ctxs, fired, run } = rig({ ctx: { SOL: { funding: 0, oiUsd: 1e8, prevDayPx: 200 } } });
  run(16 * MIN);
  ctxs.SOL = { ...ctxs.SOL, oiUsd: 1.1e8 }; // +10%
  run(30_000);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].kind, 'oi');
  assert.match(fired[0].title, /SOL open interest \+10\.0% in 15m/);
});

test('a price level fires once and is removed', () => {
  const { alerts, px, fired, run, saved } = rig();
  alerts.addLevel('btc', 'above', 101000);
  run(30_000);
  assert.equal(fired.length, 0);
  px.BTC = 101200;
  run(30_000);
  assert.equal(fired.length, 1);
  assert.match(fired[0].title, /BTC crossed above \$101,000/);
  assert.equal(saved().levels.length, 0);
  run(MIN);
  assert.equal(fired.length, 1);
});

test('muting a coin silences it for the hour', () => {
  const { alerts, px, fired, run } = rig();
  alerts.mute('BTC', 60 * MIN);
  run(6 * MIN);
  px.BTC = 97000;
  run(MIN);
  assert.equal(fired.length, 0);
});

test('watch resolves tickers, rejects unknown ones, and persists', () => {
  const { alerts, saved } = rig();
  assert.equal(alerts.watch('$zec'), 'ZEC');
  assert.equal(alerts.watch('pepe'), 'kPEPE');
  assert.throws(() => alerts.watch('NOPECOIN'), /unknown coin/);
  assert.equal(alerts.unwatch('SOL'), 'SOL');
  assert.deepEqual(saved().watch, ['BTC', 'ETH', 'HYPE', 'ZEC', 'kPEPE']);
  assert.throws(() => alerts.addLevel('BTC', 'sideways', 1), /above or below/);
});

test('tape read names who is behind the move', async () => {
  const { tapeRead, fundingRead } = await import('../lib/alerts.mjs');
  assert.equal(tapeRead(2, 3), 'Fresh longs piling in · OI +3.0%');
  assert.equal(tapeRead(2, -3), 'Shorts getting squeezed · OI -3.0%');
  assert.equal(tapeRead(-2, 3), 'Fresh shorts piling in · OI +3.0%');
  assert.equal(tapeRead(-2, -4.2), 'Longs getting liquidated · OI -4.2%');
  assert.equal(tapeRead(-2, 0.1), 'Spot-led move, no new leverage · OI +0.1%');
  assert.equal(tapeRead(-2, null), null);
  assert.equal(fundingRead(-0.0000125), 'Funding -0.0100%/8h · shorts pay longs');
  assert.equal(fundingRead(0.0001), 'Funding +0.0800%/8h · longs pay shorts · longs crowded');
});

test('a move alert carries the tape read from open interest over the same window', () => {
  const { px, ctxs, fired, run } = rig({ ctx: { BTC: { funding: 0, oiUsd: 2e9, prevDayPx: 100000 } } });
  run(6 * MIN);
  px.BTC = 98000;
  ctxs.BTC = { ...ctxs.BTC, oiUsd: 1.9e9 };
  run(30_000);
  assert.equal(fired[0].read, 'Longs getting liquidated · OI -5.0%');
});
