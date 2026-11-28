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
  assert.match(receipt.text, /Copied from glasses/);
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
