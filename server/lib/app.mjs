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

const fmtR = (r) => `${r >= 0 ? '+' : ''}${r.toFixed(1)}R`;
const fmtWhen = (ms) => new Date(ms).toISOString().slice(5, 16).replace('T', ' ') + ' UTC';

// One line on a caller's track record, short enough for the glasses.
export function scoreLine(st) {
  if (!st || !st.resolved) return st?.live ? `new caller · ${st.live} call(s) running` : 'new caller · no record yet';
  const base = `${st.wins}/${st.resolved} won · ${fmtR(st.sumR)}`;
  if (st.verdict === 'unproven') return `${base} · unproven`;
  return `${base} · ${st.verdict === 'losing' ? 'LOSING record' : 'profitable'}`;
}

const OUTCOME = { win: 'target', loss: 'stop', timeout: 'expired', unfilled: 'never filled', live: 'still running', nodata: 'no data', pending: 'checking' };
export function replayLine(rec) {
  const r = rec.r != null && rec.outcome !== 'live' ? ` ${fmtR(rec.r)}` : '';
  return `${rec.coin} ${rec.side.toUpperCase()} ${fmtWhen(rec.at)} → ${OUTCOME[rec.outcome] ?? rec.outcome}${r}`;
}

export function callersText(all) {
  if (!all.length) return 'No callers scored yet. Forward old calls from any channel to me and I will replay them against Hyperliquid history.';
  return ['Caller scorecard (replayed on Hyperliquid candles, paper):', ...all.map((st) => `${st.source}: ${scoreLine(st)} · ${st.calls} calls`)].join('\n');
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

export function createHandler({ desk, prices, scorecard = null, telegram = null, getOwner, setOwner, demoChannelId = null, log = console, batchMs = 2500 }) {
  const parse = (text) => {
    const known = prices.coins();
    return parseSignal(text, known.size ? { known } : undefined);
  };

  async function ingest({ chatId, source, messageId, text, date }) {
    const parsed = parse(text);
    if (!parsed) return null;
    const s = desk.addSignal(parsed, { chatId, source, messageId, text });
    if (s && scorecard) scorecard.add({ source, signal: parsed, at: date ? date * 1000 : Date.now(), key: `${chatId}:${messageId}` });
    return s;
  }

  // Old calls replayed against history. Forwards arrive one update each, so
  // replies are batched per caller.
  const batches = new Map();
  async function replay({ source, originId = source, messageId, at, text }) {
    const parsed = parse(text);
    if (!parsed || !scorecard || !Number.isFinite(at) || at > Date.now()) return null;
    return scorecard.add({ source, signal: parsed, at, key: `${originId}:${messageId}` });
  }

  async function onForward(f) {
    if (!telegram || getOwner() !== f.chatId) return;
    const job = replay(f);
    if (!job) return;
    const b = batches.get(f.source) ?? { jobs: [], timer: null };
    b.jobs.push(job);
    clearTimeout(b.timer);
    b.timer = setTimeout(async () => {
      batches.delete(f.source);
      const recs = (await Promise.all(b.jobs)).sort((x, y) => x.at - y.at);
      const lines = recs.slice(-12).map(replayLine);
      if (recs.length > 12) lines.unshift(`…${recs.length - 12} earlier`);
      await telegram.send(f.chatId, `📊 Replayed ${recs.length} call(s) from ${f.source}\n${lines.join('\n')}\n\n${f.source}: ${scoreLine(scorecard.stats(f.source))}`);
    }, batchMs);
    batches.set(f.source, b);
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
      return telegram.send(chatId, 'Paired. Calls from your channel show up on your G2. Fill and close receipts land here.\nForward old calls from any channel to score that caller.\n/pnl summary · /callers scorecard');
    }
    if (getOwner() !== chatId) return;
    if (cmd === '/pnl' || cmd === '/positions') return telegram.send(chatId, summaryText(desk.state()));
    if (cmd === '/callers' && scorecard) return telegram.send(chatId, callersText(scorecard.all()));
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
        return json(res, 200, { ...stateView(), feeds: { prices: prices.status(), telegram: telegram ? telegram.status() : null, paired: Boolean(getOwner()) } });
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
      if (req.method === 'GET' && url.pathname === '/api/callers') return json(res, 200, { callers: scorecard ? scorecard.all() : [], records: scorecard ? scorecard.records() : [] });
      if (req.method === 'POST' && url.pathname === '/api/replay') {
        // Paste-in alternative to forwarding: [{ text, at }] from one caller.
        const { source, calls } = await readBody(req);
        if (!scorecard) return json(res, 400, { error: 'scorecard off' });
        if (!source || !Array.isArray(calls) || calls.length > 100) return json(res, 400, { error: 'need source and up to 100 calls' });
        const recs = (await Promise.all(calls.map((c, i) => replay({ source, messageId: `paste:${c.at}:${i}`, at: Date.parse(c.at), text: String(c.text ?? '') })))).filter(Boolean);
        return json(res, 200, { replayed: recs.length, lines: recs.map(replayLine), score: scoreLine(scorecard.stats(source)) });
      }
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
      return json(res, 404, { error: 'not found' });
    } catch (err) {
      return json(res, 409, { error: err.message });
    }
  }

  // Desk state plus the track record of whoever sent the call on screen.
  function stateView() {
    const s = desk.state();
    if (!scorecard) return s;
    const withLine = (st) => ({ ...st, line: scoreLine(st) });
    if (s.pending) s.pending.caller = withLine(scorecard.stats(s.pending.source));
    s.callers = scorecard.all().slice(0, 5).map(withLine);
    return s;
  }

  return { handle, ingest, onCommand, onForward, replay, notify, demoSignal, stateView };
}
