import { parseSignal } from './parse.mjs';
import { fundingRead } from './alerts.mjs';

const fmtUsd = (n) => `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
// Prices are US dollars; the $ makes that explicit everywhere they show.
const fmtPx = (n) => `$${n >= 1000 ? Math.round(n).toLocaleString('en-US') : n >= 1 ? n.toFixed(2) : n.toPrecision(4)}`;

export function receiptFor(ev) {
  if (ev.type === 'open') {
    const p = ev.position;
    return `👓 Paper trade opened from glasses\n${p.coin} ${p.side.toUpperCase()} $${p.notional.toFixed(0)} @ ${fmtPx(p.entry)}\nSL ${p.sl != null ? fmtPx(p.sl) : '-'} · TP ${p.tp != null ? fmtPx(p.tp) : '-'}\nfrom ${p.source}`;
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

export const ALERT_TTL_MS = 5 * 60_000;

const usdShort = (n) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(0)}M` : `$${Math.round(n / 1e3)}K`);

// The channel post: what happened, who is behind it, what usually follows.
export function alertText(a) {
  const lines = [`⚡ ${a.title}`];
  if (a.read) lines.push(a.read);
  if (a.history) lines.push(a.history);
  if (a.fundingLine) lines.push(a.fundingLine);
  lines.push(`${a.detail}${a.oiUsd ? ` · OI ${usdShort(a.oiUsd)}` : ''}`);
  return lines.join('\n');
}

export const HELP = [
  'TapeSight: market alerts on your G2. Paper trading only.',
  '/watch BTC ETH — add coins',
  '/unwatch ETH — remove a coin',
  '/list — watchlist, levels, mutes',
  '/alert BTC above 100000 — one-time price level',
  '/unalert l3 — remove a level',
  '/hot on|off — also scan the 30 most traded coins',
  '/mute BTC 2 — silence a coin for N hours',
  '/pnl — paper positions · /callers — caller scorecard',
  'Forward old calls from any channel to score that caller.',
].join('\n');

export function createHandler({ desk, prices, scorecard = null, alerts = null, market = null, history = null, telegram = null, getOwner, setOwner, demoChannelId = null, alertChannelId = null, log = console, batchMs = 2500 }) {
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
    const job = await replay(f);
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

  // Every alert goes to the glasses queue and out to Telegram: the public
  // alert channel if one is set, otherwise the owner's DM.
  // The alert shows on the glasses at once; history and funding fill in as
  // they arrive (the glasses read the same object), then it is posted.
  async function onAlert(a) {
    const ctx = market?.ctx(a.coin);
    if (ctx) { a.fundingLine = fundingRead(ctx.funding); a.oiUsd = ctx.oiUsd; }
    if (history && a.kind === 'move') a.history = 'History: checking 15d of candles…';
    desk.addSignal({ coin: a.coin, side: null, entry: null, sl: null, tp: [], alert: a }, { source: 'TapeSight', chatId: 'alert', messageId: a.id, text: a.title, ttlMs: ALERT_TTL_MS });
    if (history && a.kind === 'move') {
      const h = await Promise.race([history.forMove(a), new Promise((r) => setTimeout(() => r(null), 6000))]);
      a.history = h?.line ?? null;
    }
    if (!telegram) return;
    const to = alertChannelId || getOwner();
    if (!to) return;
    try { await telegram.send(to, alertText(a)); } catch (err) { log.error('alert post failed:', err.message); }
  }

  function listText() {
    if (!alerts) return 'Alerts not configured.';
    const st = alerts.state();
    // Each coin shows its own move threshold once its volatility is known.
    const th = st.thresholds ?? {};
    const coins = st.watch.map((c) => (th[c] != null ? `${c} ±${th[c]}%` : c));
    const lines = [`Watching: ${coins.join(', ') || 'nothing'}`];
    if (Object.values(th).some((v) => v != null)) lines.push('(±x% = move in 5m that fires an alert: a top-1% move for that coin over 15 days)');
    lines.push(`Hot layer: ${st.hot ? `on (${st.hotCoins.length} more coins)` : 'off'}`);
    lines.push(st.levels.length ? `Levels:\n${st.levels.map((l) => `  ${l.id}: ${l.coin} ${l.dir} ${fmtPx(l.px)}`).join('\n')}` : 'Levels: none');
    if (st.muted.length) lines.push(`Muted: ${st.muted.map((m) => `${m.coin} until ${new Date(m.until).toISOString().slice(11, 16)} UTC`).join(', ')}`);
    return lines.join('\n');
  }

  function alertCommand(cmd, args) {
    if (cmd === '/watch') {
      if (!args.length) return 'Usage: /watch BTC ETH';
      const out = args.map((c) => { try { return `+${alerts.watch(c)}`; } catch (err) { return err.message; } });
      return `${out.join(' · ')}\n\n${listText()}`;
    }
    if (cmd === '/unwatch') {
      if (!args.length) return 'Usage: /unwatch ETH';
      return `${args.map((c) => alerts.unwatch(c) ? `-${c.toUpperCase()}` : `${c} was not watched`).join(' · ')}\n\n${listText()}`;
    }
    if (cmd === '/list' || cmd === '/watchlist') return listText();
    if (cmd === '/alert') {
      const [coin, dir, raw] = args;
      const px = Number(String(raw ?? '').replace(/,/g, '').replace(/k$/i, '000'));
      if (!coin || !dir || !raw) return 'Usage: /alert BTC above 100000';
      try { const lv = alerts.addLevel(coin, dir.toLowerCase(), px); return `Set ${lv.id}: ${lv.coin} ${lv.dir} ${fmtPx(lv.px)}. Fires once.`; } catch (err) { return err.message; }
    }
    if (cmd === '/unalert') return alerts.removeLevel(args[0]) ? `Removed ${args[0]}.` : 'No such level. /list shows ids.';
    if (cmd === '/hot') {
      const on = alerts.setHot(args[0] !== 'off');
      return on ? `Hot layer on: also scanning the 30 most traded coins (bigger moves only).` : 'Hot layer off.';
    }
    if (cmd === '/mute') {
      const coin = alerts.resolve(args[0]);
      if (!coin) return 'Usage: /mute BTC 2';
      const hours = Math.min(48, Math.max(0.25, Number(args[1]) || 1));
      alerts.mute(coin, hours * 3_600_000);
      return `${coin} muted for ${hours}h.`;
    }
    return null;
  }

  async function onCommand({ chatId, text }) {
    if (!telegram) return;
    const [head, ...args] = text.trim().split(/\s+/);
    const cmd = head.split('@')[0].toLowerCase();
    if (cmd === '/start') {
      if (!getOwner()) setOwner(chatId);
      if (getOwner() !== chatId) return telegram.send(chatId, 'This desk is already paired with another account.');
      return telegram.send(chatId, `Paired. Alerts show up on your G2; paper fills and closes land here.\n\n${HELP}`);
    }
    if (getOwner() !== chatId) return;
    if (cmd === '/help') return telegram.send(chatId, HELP);
    if (cmd === '/pnl' || cmd === '/positions') return telegram.send(chatId, summaryText(desk.state()));
    if (cmd === '/callers' && scorecard) return telegram.send(chatId, callersText(scorecard.all()));
    if (alerts) {
      const reply = alertCommand(cmd, args);
      if (reply) return telegram.send(chatId, reply);
    }
  }

  // A real alert built from live data, marked as a demo, for testing the flow.
  let demoAlertSeq = 0;
  function demoAlert(coin = 'BTC') {
    const c = prices.price(coin) > 0 ? coin : 'BTC';
    const px = prices.price(c);
    if (!(px > 0)) throw new Error('no live prices yet');
    const ctx = market?.ctx(c);
    const day = ctx?.prevDayPx ? ((px - ctx.prevDayPx) / ctx.prevDayPx) * 100 : 0;
    const a = {
      id: `demo${++demoAlertSeq}`, kind: 'move', coin: c, tier: 'watch', px, dir: -1, movePct: -1.8, windowMin: 5, at: Date.now(),
      title: `${c} -1.8% in 5m (demo)`, detail: `Now ${fmtPx(px)} · 24h ${day >= 0 ? '+' : ''}${day.toFixed(1)}%`,
      read: 'Demo: tape read needs a live move',
    };
    void onAlert(a);
    return a;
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
        const { type, id, mult, side } = await readBody(req);
        let out;
        if (type === 'copy') out = desk.copy(id, [0.5, 1, 2].includes(mult) ? mult : 1, side === 'long' || side === 'short' ? side : null);
        else if (type === 'skip') out = desk.skip(id);
        else if (type === 'mute') {
          out = desk.skip(id);
          alerts?.mute(out.coin, 3_600_000);
        }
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
      if (req.method === 'POST' && url.pathname === '/api/demo/alert') {
        const { coin } = await readBody(req);
        return json(res, 200, { alert: demoAlert(coin) });
      }
      if (alerts && req.method === 'GET' && url.pathname === '/api/alerts') {
        const coins = market ? market.all().map((c) => ({ coin: c.coin, volUsd: c.volUsd })) : [];
        return json(res, 200, { ...alerts.state(), coins });
      }
      if (alerts && req.method === 'POST' && url.pathname === '/api/watch') {
        const { coin, on } = await readBody(req);
        const done = on === false ? alerts.unwatch(coin) : alerts.watch(coin);
        return json(res, 200, { ok: true, coin: done, ...alerts.state() });
      }
      if (alerts && req.method === 'POST' && url.pathname === '/api/hot') {
        const { on } = await readBody(req);
        alerts.setHot(on);
        return json(res, 200, { ok: true, ...alerts.state() });
      }
      if (alerts && req.method === 'POST' && url.pathname === '/api/levels') {
        const { coin, dir, px, removeId } = await readBody(req);
        if (removeId) alerts.removeLevel(removeId);
        else alerts.addLevel(coin, dir, Number(px));
        return json(res, 200, { ok: true, ...alerts.state() });
      }
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
      return json(res, 404, { error: 'not found' });
    } catch (err) {
      return json(res, 409, { error: err.message });
    }
  }

  // Desk state plus context for what is on screen: market numbers for an
  // alert, the caller's track record for a call.
  function stateView() {
    const s = desk.state();
    const withLine = (st) => ({ ...st, line: scoreLine(st) });
    if (s.pending?.alert && market) {
      const c = market.ctx(s.pending.coin);
      if (c) s.pending.ctx = { funding: c.funding, oiUsd: c.oiUsd, prevDayPx: c.prevDayPx, fundingLine: fundingRead(c.funding) };
    } else if (s.pending && scorecard) s.pending.caller = withLine(scorecard.stats(s.pending.source));
    if (scorecard) s.callers = scorecard.all().slice(0, 5).map(withLine);
    if (alerts) s.watch = alerts.state();
    return s;
  }

  return { handle, ingest, onCommand, onForward, onAlert, replay, notify, demoSignal, demoAlert, stateView };
}
