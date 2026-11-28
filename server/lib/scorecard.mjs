// Caller scorecard: every call a channel posts (live, or forwarded from its
// history) is replayed against Hyperliquid candles to see what actually
// happened. The result is a track record per caller, shown on the glasses
// before you copy anything.

const HL_INFO = 'https://api.hyperliquid.xyz/info';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// Without a stated stop, risk is assumed to be 2% so R stays comparable.
const ASSUMED_RISK = 0.02;

// Replays one call over candles (oldest first). Conservative on purpose:
// when a candle touches both stop and target, the stop counts.
export function resolveCall(call, candles, { horizonMs = 72 * HOUR, now = Date.now() } = {}) {
  const dir = call.side === 'long' ? 1 : -1;
  const end = call.at + horizonMs;
  const window = candles.filter((c) => c.t + 1 > call.at - 5 * 60_000 && c.t < end);
  if (!window.length) return { outcome: now < end ? 'live' : 'nodata' };

  let i = 0;
  let ref = call.entry;
  if (ref == null) ref = window[0].o;
  else {
    while (i < window.length && !(window[i].l <= ref && ref <= window[i].h)) i++;
    if (i === window.length) return { outcome: now < end ? 'live' : 'unfilled' };
  }

  const risk = call.sl != null ? Math.abs(ref - call.sl) : ref * ASSUMED_RISK;
  const tp = call.tp?.[0] ?? null;
  for (let k = i; k < window.length; k++) {
    const c = window[k];
    const stopHit = call.sl != null && (dir > 0 ? c.l <= call.sl : c.h >= call.sl);
    if (stopHit) return { outcome: 'loss', r: -1, ref, exitPx: call.sl, exitAt: c.t };
    // The fill candle can only stop out: intrabar order is unknown.
    const targetHit = k > i && tp != null && (dir > 0 ? c.h >= tp : c.l <= tp);
    if (targetHit) return { outcome: 'win', r: Math.abs(tp - ref) / risk, ref, exitPx: tp, exitAt: c.t };
  }
  if (now < end) return { outcome: 'live', ref };
  const last = window.at(-1);
  const r = ((last.c - ref) * dir) / risk;
  return { outcome: 'timeout', r, ref, exitPx: last.c, exitAt: last.t };
}

// Picks the finest candle interval Hyperliquid still keeps for that age
// (it serves the latest 5000 candles per interval).
export function intervalFor(ageMs) {
  if (ageMs < 16 * DAY) return { interval: '5m', ms: 5 * 60_000 };
  if (ageMs < 50 * DAY) return { interval: '15m', ms: 15 * 60_000 };
  return { interval: '1h', ms: HOUR };
}

export function hyperliquidCandles({ fetchImpl = fetch, now = Date.now } = {}) {
  return async (coin, start, end) => {
    const { interval } = intervalFor(now() - start);
    const res = await fetchImpl(HL_INFO, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval, startTime: start - 5 * 60_000, endTime: Math.min(end, now()) } }),
    });
    if (!res.ok) throw new Error(`hyperliquid candles ${res.status}`);
    const rows = await res.json();
    return rows.map((c) => ({ t: c.t, o: +c.o, h: +c.h, l: +c.l, c: +c.c }));
  };
}

export function statsFor(source, records) {
  const mine = records.filter((r) => r.source === source);
  const done = mine.filter((r) => r.outcome === 'win' || r.outcome === 'loss' || r.outcome === 'timeout');
  const wins = done.filter((r) => r.r > 0).length;
  const sumR = done.reduce((a, r) => a + r.r, 0);
  return {
    source,
    calls: mine.length,
    resolved: done.length,
    wins,
    losses: done.length - wins,
    live: mine.filter((r) => r.outcome === 'live' || r.outcome === 'pending').length,
    unfilled: mine.filter((r) => r.outcome === 'unfilled').length,
    noStop: mine.filter((r) => r.sl == null).length,
    winRate: done.length ? wins / done.length : null,
    sumR,
    avgR: done.length ? sumR / done.length : null,
    verdict: verdictOf(done.length, sumR),
  };
}

// Five resolved calls is the least that says anything.
export function verdictOf(resolved, sumR) {
  if (resolved < 5) return 'unproven';
  if (sumR > 0) return 'profitable';
  return 'losing';
}

export function createScorecard({ candles, now = Date.now, horizonMs = 72 * HOUR, initial = [], onChange = () => {}, log = console }) {
  const records = [...initial];
  const keys = new Set(records.map((r) => r.key));
  let busy = Promise.resolve();

  async function settle(rec) {
    try {
      const data = await candles(rec.coin, rec.at, rec.at + horizonMs);
      Object.assign(rec, resolveCall(rec, data, { horizonMs, now: now() }));
    } catch (err) {
      log.error('scorecard:', err.message);
    }
  }

  // Adds a call; resolves it against history right away.
  function add({ source, signal, at, key }) {
    if (keys.has(key)) return null;
    keys.add(key);
    const rec = { key, source, coin: signal.coin, side: signal.side, entry: signal.entry ?? null, sl: signal.sl ?? null, tp: signal.tp ?? [], at, outcome: 'pending' };
    records.push(rec);
    const job = busy.then(() => settle(rec)).then(() => { onChange(records); return rec; });
    busy = job;
    return job;
  }

  // Re-checks calls that were still running.
  async function refresh() {
    for (const rec of records) if (rec.outcome === 'live' || rec.outcome === 'pending') await settle(rec);
    onChange(records);
  }

  const sources = () => [...new Set(records.map((r) => r.source))];
  return {
    add,
    refresh,
    stats: (source) => statsFor(source, records),
    all: () => sources().map((s) => statsFor(s, records)).sort((a, b) => b.sumR - a.sumR),
    records: () => records,
    idle: () => busy,
  };
}
