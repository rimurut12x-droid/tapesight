// Per-coin market context from Hyperliquid's public info API (read-only):
// funding, open interest, 24h volume and change.
const HL_INFO = 'https://api.hyperliquid.xyz/info';

export function createMarket({ fetchImpl = fetch, intervalMs = 30_000, url = HL_INFO } = {}) {
  const ctx = new Map();
  let updatedAt = 0;
  let lastError = null;
  let timer = null;

  async function refresh() {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
      });
      if (!res.ok) throw new Error(`hyperliquid ${res.status}`);
      const [meta, rows] = await res.json();
      meta.universe.forEach((u, i) => {
        const r = rows[i];
        if (!r || u.isDelisted) return ctx.delete(u.name);
        const mark = Number(r.markPx);
        ctx.set(u.name, {
          coin: u.name,
          mark,
          funding: Number(r.funding),
          oiUsd: Number(r.openInterest) * mark,
          volUsd: Number(r.dayNtlVlm),
          prevDayPx: Number(r.prevDayPx),
        });
      });
      updatedAt = Date.now();
      lastError = null;
    } catch (err) {
      lastError = err.message;
    }
  }

  return {
    refresh,
    start() { refresh().catch(err => console.error('Refresh error:', err)); timer = setInterval(refresh, intervalMs); timer.unref?.(); },
    stop() { clearInterval(timer); },
    ctx: (coin) => ctx.get(coin) ?? null,
    // Most traded coins above a volume floor, for the optional "hot" layer.
    top: (n = 30, minVolUsd = 5e6) => [...ctx.values()].filter((c) => c.volUsd >= minVolUsd).sort((a, b) => b.volUsd - a.volUsd).slice(0, n).map((c) => c.coin),
    all: () => [...ctx.values()].sort((a, b) => b.volUsd - a.volUsd),
    status: () => ({ updatedAt, lastError, coins: ctx.size }),
  };
}
