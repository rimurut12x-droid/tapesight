import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createDesk } from '../lib/desk.mjs';
import { createHandler, receiptFor } from '../lib/app.mjs';

function setup({ withTelegram = false } = {}) {
  const px = { BTC: 100000, ETH: 3000 };
  const prices = { price: (c) => px[c], coins: () => new Set(Object.keys(px)), status: () => ({ coins: 2 }) };
  const sent = [];
  const telegram = withTelegram ? { send: async (chatId, text) => { sent.push({ chatId, text }); return { ok: true }; }, status: () => ({}) } : null;
  let owner = null;
  let h;
  const desk = createDesk({ price: prices.price, onEvent: (ev) => h?.notify(receiptFor(ev)) });
  h = createHandler({ desk, prices, telegram, getOwner: () => owner, setOwner: (id) => { owner = id; } });
  const server = createServer(h.handle);
  return new Promise((resolve) => server.listen(0, () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, path, body) => {
      const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    resolve({ h, call, px, sent, close: () => server.close() });
  }));
}

test('a channel post becomes a pending call, copy opens a position', async () => {
  const { h, call, close } = await setup();
  await h.ingest({ chatId: -1, source: 'Alpha', messageId: 1, text: 'BTC long entry 100000 sl 98000 tp 104000' });
  let s = (await call('GET', '/api/state')).body;
  assert.equal(s.pending.coin, 'BTC');
  const r = await call('POST', '/api/act', { type: 'copy', id: s.pending.id, mult: 1 });
  assert.equal(r.status, 200);
  s = (await call('GET', '/api/state')).body;
  assert.equal(s.positions.length, 1);
  close();
});

test('chatter is ignored', async () => {
  const { h, call, close } = await setup();
  assert.equal(await h.ingest({ chatId: -1, source: 'A', messageId: 2, text: 'gm, big day today' }), null);
  assert.equal((await call('GET', '/api/state')).body.pending, null);
  close();
});

test('bad actions return 409 with a reason', async () => {
  const { call, close } = await setup();
  const r = await call('POST', '/api/act', { type: 'copy', id: 'nope' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /not pending/);
  close();
});

test('first /start pairs the owner; receipts go only to them', async () => {
  const { h, call, sent, close } = await setup({ withTelegram: true });
  await h.onCommand({ chatId: 42, text: '/start' });
  await h.onCommand({ chatId: 99, text: '/start' });
  assert.match(sent.at(-1).text, /already paired/);
  await h.ingest({ chatId: -1, source: 'Alpha', messageId: 3, text: 'ETH short entry 3000 sl 3100 tp 2800' });
  const s = (await call('GET', '/api/state')).body;
  await call('POST', '/api/act', { type: 'copy', id: s.pending.id, mult: 0.5 });
  await new Promise((r) => setTimeout(r, 10));
  const receipt = sent.at(-1);
  assert.equal(receipt.chatId, 42);
  assert.match(receipt.text, /Paper trade opened from glasses/);
  assert.match(receipt.text, /ETH SHORT \$500/);
  close();
});

test('/pnl from a stranger is ignored', async () => {
  const { h, sent, close } = await setup({ withTelegram: true });
  await h.onCommand({ chatId: 42, text: '/start' });
  const before = sent.length;
  await h.onCommand({ chatId: 7, text: '/pnl' });
  assert.equal(sent.length, before);
  close();
});

test('demo signal without a channel goes straight into the queue', async () => {
  const { call, close } = await setup();
  const r = await call('POST', '/api/demo/signal', { coin: 'ETH' });
  assert.equal(r.body.posted, false);
  assert.equal(r.body.signal.coin, 'ETH');
  close();
});

test('forwarded old calls are replayed into a caller scorecard and summarised once', async () => {
  const { createScorecard } = await import('../lib/scorecard.mjs');
  const T0 = Date.parse('2026-11-20T12:00:00Z');
  const M5 = 5 * 60_000;
  const candles = async () => [[99, 101], [100, 105], [104, 111]].map(([l, h], i) => ({ t: T0 + i * M5, o: (l + h) / 2, h, l, c: (l + h) / 2 }));
  const scorecard = createScorecard({ candles, now: () => T0 + 10 * 86_400_000 });
  const px = { BTC: 100 };
  const prices = { price: (c) => px[c], coins: () => new Set(['BTC']), status: () => ({}) };
  const sent = [];
  const telegram = { send: async (chatId, text) => { sent.push({ chatId, text }); return { ok: true }; }, status: () => ({}) };
  const desk = createDesk({ price: prices.price });
  let owner = 42;
  const h = createHandler({ desk, prices, scorecard, telegram, getOwner: () => owner, setOwner: () => {}, batchMs: 5 });
  const fwd = (id) => ({ chatId: 42, source: 'Alpha', originId: -100, messageId: id, at: T0, text: 'BTC long entry 100 sl 95 tp 110' });
  await h.onForward(fwd(1));
  await h.onForward(fwd(2));
  await h.onForward({ ...fwd(3), chatId: 7 }); // not the owner
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Replayed 2 call/);
  assert.match(sent[0].text, /2\/2 won · \+4\.0R · unproven/);
  // The call on the glasses carries that caller's record.
  await h.ingest({ chatId: -100, source: 'Alpha', messageId: 9, text: 'BTC long entry 100 sl 95 tp 110' });
  const st = h.stateView();
  assert.equal(st.pending.caller.wins, 2);
});

test('an alert lands on the glasses queue and in the alert channel; mute silences the coin', async () => {
  const { createAlerts } = await import('../lib/alerts.mjs');
  const { ALERT_TTL_MS } = await import('../lib/app.mjs');
  const px = { BTC: 100000 };
  const prices = { price: (c) => px[c], coins: () => new Set(['BTC']), status: () => ({}) };
  const market = { ctx: () => ({ funding: 0.00001, oiUsd: 2e9, prevDayPx: 101000 }), top: () => [], all: () => [] };
  const sent = [];
  const telegram = { send: async (chatId, text) => { sent.push({ chatId, text }); return { ok: true }; }, status: () => ({}) };
  let h;
  const alerts = createAlerts({ price: prices.price, market, onAlert: (a) => h.onAlert(a) });
  const desk = createDesk({ price: prices.price });
  h = createHandler({ desk, prices, alerts, market, telegram, getOwner: () => 42, setOwner: () => {}, alertChannelId: '@tape' });
  h.demoAlert('BTC');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent[0].chatId, '@tape');
  assert.match(sent[0].text, /⚡ BTC -1\.8% in 5m \(demo\)/);
  const st = h.stateView();
  assert.equal(st.pending.alert.coin, 'BTC');
  assert.equal(st.pending.ctx.oiUsd, 2e9);
  assert.ok(ALERT_TTL_MS <= 10 * 60_000);
});

test('watchlist commands work from Telegram for the owner only', async () => {
  const { createAlerts } = await import('../lib/alerts.mjs');
  const px = { BTC: 100000, ETH: 3000, SOL: 200, HYPE: 40, ZEC: 500 };
  const prices = { price: (c) => px[c], coins: () => new Set(Object.keys(px)), status: () => ({}) };
  const market = { ctx: () => null, top: () => [], all: () => [] };
  const sent = [];
  const telegram = { send: async (chatId, text) => { sent.push({ chatId, text }); return { ok: true }; }, status: () => ({}) };
  const alerts = createAlerts({ price: prices.price, market });
  const h = createHandler({ desk: createDesk({ price: prices.price }), prices, alerts, market, telegram, getOwner: () => 42, setOwner: () => {} });
  await h.onCommand({ chatId: 42, text: '/watch zec' });
  assert.match(sent.at(-1).text, /\+ZEC/);
  assert.match(sent.at(-1).text, /Watching: BTC, ETH, SOL, HYPE, ZEC/);
  await h.onCommand({ chatId: 42, text: '/alert BTC above 105k' });
  assert.match(sent.at(-1).text, /BTC above \$105,000/);
  await h.onCommand({ chatId: 42, text: '/unwatch SOL' });
  assert.match(sent.at(-1).text, /Watching: BTC, ETH, HYPE, ZEC/);
  const before = sent.length;
  await h.onCommand({ chatId: 7, text: '/watch BTC' });
  assert.equal(sent.length, before);
});
