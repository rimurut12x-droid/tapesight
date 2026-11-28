import { parseSignal } from './parse.mjs';

const fmtUsd = (n) => `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
const fmtPx = (n) => (n >= 1000 ? Math.round(n).toLocaleString('en-US') : n >= 1 ? n.toFixed(2) : n.toPrecision(4));

export function receiptFor(ev) {
  if (ev.type === 'open') {
    const p = ev.position;
    return `👓 Copied from glasses (paper)\n${p.coin} ${p.side.toUpperCase()} $${p.notional.toFixed(0)} @ ${fmtPx(p.entry)}\nSL ${p.sl != null ? fmtPx(p.sl) : '-'} · TP ${p.tp != null ? fmtPx(p.tp) : '-'}\nfrom ${p.source}`;
  }
  if (ev.type === 'close') {
    const p = ev.position;
    const why = { stop: 'stop hit', target: 'target hit', manual: 'closed from glasses' }[p.reason];
    return `${p.pnl >= 0 ? '✅' : '🔻'} ${p.coin} ${p.side.toUpperCase()} ${why}\n${fmtPx(p.entry)} → ${fmtPx(p.closePx)}  ${fmtUsd(p.pnl)} (paper)`;
  }
  return null;
}

export function summaryText(s) {
  const lines = [`Open PnL ${fmtUsd(s.openPnl)} · Realized ${fmtUsd(s.realizedPnl)} · ${s.wins}/${s.trades} wins`];
  for (const p of s.positions) lines.push(`${p.coin} ${p.side.toUpperCase()} @ ${fmtPx(p.entry)} → ${p.mark ? fmtPx(p.mark) : '?'}  ${fmtUsd(p.pnl)}`);
  if (s.pendingCount) lines.push(`${s.pendingCount} call(s) waiting on the glasses`);
  return lines.join('\n');
}

// Builds a realistic call around the live price, for demos without a channel.
export function demoCall(coin, px, side = Math.random() < 0.5 ? 'long' : 'short') {
  const r = (x) => (px >= 1000 ? Math.round(x) : Number(x.toPrecision(4)));
  const sl = side === 'long' ? px * 0.985 : px * 1.015;
  const tp = side === 'long' ? px * 1.03 : px * 0.97;
  return `${side === 'long' ? '🟢' : '🔴'} ${coin} ${side.toUpperCase()}\nEntry: ${r(px)}\nSL: ${r(sl)}\nTP: ${r(tp)}`;
}

export function createHandler({ desk, prices, telegram = null, getOwner, setOwner, demoChannelId = null, log = console }) {
  async function ingest({ chatId, source, messageId, text }) {
    const known = prices.coins();
    const parsed = parseSignal(text, known.size ? { known } : undefined);
    if (!parsed) return null;
    return desk.addSignal(parsed, { chatId, source, messageId, text });
  }

  async function notify(text) {
    const owner = getOwner();
    if (telegram && owner && text) {
      try { await telegram.send(owner, text); } catch (err) { log.error('receipt failed:', err.message); }
    }
  }

  async function onCommand({ chatId, text }) {
    if (!telegram) return;
    const cmd = text.split(/[\s@]/)[0];
    if (cmd === '/start') {
      if (!getOwner()) setOwner(chatId);
      if (getOwner() !== chatId) return telegram.send(chatId, 'This desk is already paired with another account.');
      return telegram.send(chatId, 'Paired. Calls from your channel show up on your G2. Fill and close receipts land here.\n/pnl for a summary.');
    }
    if (getOwner() !== chatId) return;
    if (cmd === '/pnl' || cmd === '/positions') return telegram.send(chatId, summaryText(desk.state()));
  }

  let demoSeq = 1_000_000;
  async function demoSignal(coin) {
    const choices = ['BTC', 'ETH', 'SOL', 'HYPE'].filter((c) => prices.price(c) > 0);
    const c = coin && prices.price(coin) > 0 ? coin : choices[Math.floor(Math.random() * choices.length)];
    if (!c) throw new Error('no live prices yet');
    const text = demoCall(c, prices.price(c));
    if (telegram && demoChannelId) {
      const res = await telegram.send(demoChannelId, text);
      if (!res.ok) throw new Error(res.description || 'post to channel failed');
      return { posted: true, text };
    }
    return { posted: false, signal: await ingest({ chatId: 0, source: 'Demo feed', messageId: ++demoSeq, text }) };
  }

  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  async function readBody(req) {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 10_000) throw new Error('body too large'); }
    return raw ? JSON.parse(raw) : {};
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'OPTIONS') return json(res, 204, {});
      if (req.method === 'GET' && url.pathname === '/api/state') {
        desk.mark();
        return json(res, 200, { ...desk.state(), feeds: { prices: prices.status(), telegram: telegram ? telegram.status() : null, paired: Boolean(getOwner()) } });
      }
      if (req.method === 'POST' && url.pathname === '/api/act') {
        const { type, id, mult } = await readBody(req);
        let out;
        if (type === 'copy') out = desk.copy(id, [0.5, 1, 2].includes(mult) ? mult : 1);
        else if (type === 'skip') out = desk.skip(id);
        else if (type === 'close') out = desk.close(id);
        else return json(res, 400, { error: 'unknown action' });
        return json(res, 200, { ok: true, result: out });
      }
      if (req.method === 'POST' && url.pathname === '/api/demo/signal') {
        const { coin } = await readBody(req);
        return json(res, 200, await demoSignal(coin));
      }
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
      return json(res, 404, { error: 'not found' });
    } catch (err) {
      return json(res, 409, { error: err.message });
    }
  }

  return { handle, ingest, onCommand, notify, demoSignal };
}
