// Live mid prices from Hyperliquid's public info API (read-only, no key).
const HL_INFO = 'https://api.hyperliquid.xyz/info';

export function createPriceFeed({ fetchImpl = fetch, intervalMs = 2000, url = HL_INFO } = {}) {
  const mids = new Map();
  let updatedAt = 0;
  let timer = null;
  let lastError = null;

  async function refresh() {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'allMids' }),
      });
      if (!res.ok) throw new Error(`hyperliquid ${res.status}`);
      const body = await res.json();
      for (const [k, v] of Object.entries(body)) if (!k.startsWith('@') && !k.startsWith('#')) mids.set(k, Number(v));
      updatedAt = Date.now();
      lastError = null;
    } catch (err) {
      lastError = err.message;
    }
  }

  return {
    refresh,
    start() { refresh().catch(() => {}); timer = setInterval(refresh, intervalMs); timer.unref?.(); },
    stop() { clearInterval(timer); },
    price: (coin) => mids.get(coin),
    coins: () => new Set(mids.keys()),
    status: () => ({ updatedAt, lastError, coins: mids.size }),
  };
}
