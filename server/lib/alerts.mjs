// The alert engine. Watches live prices and market context and fires a short
// alert when something unusual happens on a coin you care about:
//   move     price moved hard over a short window
//   funding  funding is extreme, one side of the market is crowded
//   oi       open interest jumped, new money is piling in
//   level    a price level you set was crossed
// Each coin+kind has a cooldown so the glasses stay quiet between alerts.

const MIN = 60_000;
const HOUR = 60 * MIN;

export const DEFAULT_WATCH = ['BTC', 'ETH', 'SOL', 'HYPE'];

// Coins you watch get tighter thresholds than the automatic "hot" layer.
export const RULES = {
  watch: { movePct: 1.5, moveWindowMs: 5 * MIN, fundingHourly: 0.0001, oiPct: 8, oiWindowMs: 15 * MIN },
  hot: { movePct: 3, moveWindowMs: 5 * MIN, fundingHourly: 0.0003, oiPct: 15, oiWindowMs: 15 * MIN },
};
export const COOLDOWN = { move: 15 * MIN, funding: 4 * HOUR, oi: 30 * MIN, level: 0 };
const HISTORY_MS = 20 * MIN;
const MIN_OI_USD = 1e6;

// Prices are US dollars; the $ makes that explicit everywhere they show.
const fmtPx = (n) => `$${n >= 1000 ? Math.round(n).toLocaleString('en-US') : n >= 1 ? n.toFixed(2) : n.toPrecision(4)}`;
const fmtPct = (p) => `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;
const fmtUsdShort = (n) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(0)}M` : `$${Math.round(n / 1e3)}K`);

// Reads who is behind a move from price vs open interest, in trader terms.
export function tapeRead(pricePct, oiPct) {
  if (oiPct == null) return null;
  const oi = `OI ${fmtPct(oiPct)}`;
  if (Math.abs(oiPct) < 0.3) return `Spot-led move, no new leverage · ${oi}`;
  if (pricePct >= 0) return oiPct > 0 ? `Fresh longs piling in · ${oi}` : `Shorts getting squeezed · ${oi}`;
  return oiPct > 0 ? `Fresh shorts piling in · ${oi}` : `Longs getting liquidated · ${oi}`;
}

// Funding quoted per 8h like most venues; Hyperliquid pays it hourly.
export function fundingRead(hourly) {
  const per8h = hourly * 8 * 100;
  const who = hourly >= 0 ? 'longs pay shorts' : 'shorts pay longs';
  const crowded = Math.abs(per8h) >= 0.05 ? ` · ${hourly >= 0 ? 'longs' : 'shorts'} crowded` : '';
  return `Funding ${per8h >= 0 ? '+' : ''}${per8h.toFixed(4)}%/8h · ${who}${crowded}`;
}

// The hot layer asks for a bit more than a coin's own top-1% move.
export const HOT_VOL_MULT = 1.25;

export function createAlerts({ now = Date.now, price, market, rules = RULES, volatility = null, onAlert = () => {}, onChange = () => {}, initial = {} } = {}) {
  // Move threshold for a coin: its own volatility when known, else the fixed rule.
  const moveThreshold = (coin, tier) => {
    const v = volatility?.get(coin);
    if (v == null) return { pct: rules[tier].movePct, adaptive: false };
    return { pct: tier === 'hot' ? v * HOT_VOL_MULT : v, adaptive: true };
  };

  const watch = new Set(initial.watch ?? DEFAULT_WATCH);
  let hot = Boolean(initial.hot);
  let levels = [...(initial.levels ?? [])];
  let seq = initial.seq ?? 0;
  const mutes = new Map(Object.entries(initial.mutes ?? {}));
  const cooldowns = new Map();
  const pxHist = new Map();
  const oiHist = new Map();

  const save = () => onChange({ watch: [...watch], hot, levels, seq, mutes: Object.fromEntries(mutes) });

  function tiers() {
    const out = new Map();
    if (hot) for (const c of market.top()) out.set(c, 'hot');
    for (const c of watch) out.set(c, 'watch');
    return out;
  }

  function push(map, coin, v, t) {
    const h = map.get(coin) ?? [];
    h.push({ t, v });
    while (h.length && h[0].t < t - HISTORY_MS) h.shift();
    map.set(coin, h);
  }

  // Value at the start of the window, or null if history is too short.
  function ago(map, coin, windowMs, t) {
    const h = map.get(coin);
    if (!h?.length || h[0].t > t - windowMs * 0.9) return null;
    for (const s of h) if (s.t >= t - windowMs) return s.v;
    return null;
  }

  function fire(kind, coin, fields) {
    const t = now();
    const key = `${coin}:${kind}`;
    if ((mutes.get(coin) ?? 0) > t) return null;
    if ((cooldowns.get(key) ?? 0) > t) return null;
    cooldowns.set(key, t + COOLDOWN[kind]);
    const alert = { id: `a${++seq}`, kind, coin, at: t, ...fields };
    onAlert(alert);
    return alert;
  }

  function check() {
    const t = now();
    const fired = [];
    for (const [coin, tier] of tiers()) {
      const px = price(coin);
      if (!(px > 0)) continue;
      const rule = rules[tier];
      // Asked every tick so a coin's threshold is computed as soon as it is watched.
      const thr = moveThreshold(coin, tier);
      const ctx = market.ctx(coin);
      push(pxHist, coin, px, t);
      if (ctx) push(oiHist, coin, ctx.oiUsd, t);
      const day = ctx?.prevDayPx ? ((px - ctx.prevDayPx) / ctx.prevDayPx) * 100 : null;
      const dayTxt = day != null ? ` · 24h ${fmtPct(day)}` : '';

      const old = ago(pxHist, coin, rule.moveWindowMs, t);
      if (old) {
        const pct = ((px - old) / old) * 100;
        if (Math.abs(pct) >= thr.pct) {
          const oiOld = ago(oiHist, coin, rule.moveWindowMs, t);
          const oiPct = ctx && oiOld ? ((ctx.oiUsd - oiOld) / oiOld) * 100 : null;
          fired.push(fire('move', coin, {
            tier, px, dir: Math.sign(pct), movePct: pct, windowMin: rule.moveWindowMs / MIN, thresholdPct: thr.pct, adaptive: thr.adaptive,
            title: `${coin} ${fmtPct(pct)} in ${rule.moveWindowMs / MIN}m`, detail: `Now ${fmtPx(px)}${dayTxt}`,
            read: tapeRead(pct, oiPct),
          }));
        }
      }

      if (ctx && Math.abs(ctx.funding) >= rule.fundingHourly) {
        const longsPay = ctx.funding > 0;
        fired.push(fire('funding', coin, {
          tier, px, dir: longsPay ? -1 : 1,
          title: `${coin} funding ${ctx.funding >= 0 ? '+' : ''}${(ctx.funding * 800).toFixed(3)}%/8h`,
          detail: `${longsPay ? 'Longs' : 'Shorts'} crowded, ${longsPay ? 'longs pay shorts' : 'shorts pay longs'} · ${Math.round(ctx.funding * 24 * 365 * 100)}% APR`,
          read: `Squeeze risk: ${longsPay ? 'a dip can flush longs' : 'a pop can squeeze shorts'}`,
        }));
      }

      const oiOld = ago(oiHist, coin, rule.oiWindowMs, t);
      if (ctx && oiOld && ctx.oiUsd >= MIN_OI_USD) {
        const pct = ((ctx.oiUsd - oiOld) / oiOld) * 100;
        const pxOld = ago(pxHist, coin, rule.oiWindowMs, t);
        const pxMove = pxOld ? ((px - pxOld) / pxOld) * 100 : 0;
        if (pct >= rule.oiPct) {
          fired.push(fire('oi', coin, { tier, px, dir: Math.sign(pxMove), title: `${coin} open interest ${fmtPct(pct)} in ${rule.oiWindowMs / MIN}m`, detail: `OI ${fmtUsdShort(ctx.oiUsd)} · price ${fmtPct(pxMove)}`, read: tapeRead(pxMove, pct) }));
        }
      }
    }

    // Price levels fire once for any coin, watched or not.
    const keep = [];
    for (const lv of levels) {
      const px = price(lv.coin);
      const crossed = px > 0 && (lv.dir === 'above' ? px >= lv.px : px <= lv.px);
      if (!crossed) { keep.push(lv); continue; }
      fired.push(fire('level', lv.coin, { tier: 'level', px, dir: lv.dir === 'above' ? 1 : -1, title: `${lv.coin} crossed ${lv.dir} ${fmtPx(lv.px)}`, detail: `Now ${fmtPx(px)}` }));
    }
    if (keep.length !== levels.length) { levels = keep; save(); }
    return fired.filter(Boolean);
  }

  const norm = (coin) => String(coin ?? '').trim().replace(/^\$/, '');
  const known = (coin) => price(coin) > 0 || Boolean(market.ctx(coin));
  // Hyperliquid tickers are upper case except the k-prefixed ones (kPEPE).
  const resolve = (raw) => {
    const c = norm(raw);
    for (const cand of [c, c.toUpperCase(), `k${c.toUpperCase().replace(/^K/, '')}`]) if (known(cand)) return cand;
    return null;
  };

  return {
    check,
    resolve,
    watch(raw) {
      const coin = resolve(raw);
      if (!coin) throw new Error(price("BTC") > 0 ? `unknown coin ${norm(raw)}` : "market data is not loaded yet, try again in a minute");
      watch.add(coin); save(); return coin;
    },
    unwatch(raw) {
      const coin = resolve(raw) ?? norm(raw).toUpperCase();
      const had = watch.delete(coin); save(); return had ? coin : null;
    },
    setHot(on) { hot = Boolean(on); save(); return hot; },
    addLevel(raw, dir, px) {
      const coin = resolve(raw);
      if (!coin) throw new Error(price("BTC") > 0 ? `unknown coin ${norm(raw)}` : "market data is not loaded yet, try again in a minute");
      if (dir !== 'above' && dir !== 'below') throw new Error('direction must be above or below');
      if (!(px > 0)) throw new Error('price must be a positive number');
      const lv = { id: `l${++seq}`, coin, dir, px };
      levels.push(lv); save(); return lv;
    },
    removeLevel(id) {
      const before = levels.length;
      levels = levels.filter((l) => l.id !== id); save();
      return levels.length < before;
    },
    mute(coin, ms = HOUR) { mutes.set(coin, now() + ms); save(); },
    state: () => ({
      watch: [...watch],
      hot,
      hotCoins: hot ? market.top().filter((c) => !watch.has(c)) : [],
      levels: [...levels],
      muted: [...mutes].filter(([, until]) => until > now()).map(([coin, until]) => ({ coin, until })),
      thresholds: Object.fromEntries([...watch].map((c) => [c, volatility?.peek?.(c) ?? null])),
    }),
  };
}
