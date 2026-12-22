// Per-coin move thresholds from each coin's own recent volatility.
// A 1.5% move in 5 minutes is huge for BTC and routine for a small cap, so
// a fixed number either spams or misses. Here the threshold is the 99th
// percentile of 5-minute moves over the last 15 days of Hyperliquid candles:
// an alert means "a top-1% move for this coin".

export const PCTL = 0.99;
export const MIN_PCT = 0.5;
export const MAX_PCT = 6;

// Largest distance each 5m bar travelled from the previous close, in percent.
export function barMoves(candles) {
  const out = [];
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1].c;
    out.push(Math.max(Math.abs(candles[i].h - prev), Math.abs(candles[i].l - prev)) / prev * 100);
  }
  return out;
}

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

// Rounded to 0.05% and kept inside sane bounds.
export function thresholdFrom(candles, { p = PCTL, min = MIN_PCT, max = MAX_PCT } = {}) {
  const v = percentile(barMoves(candles), p);
  if (v == null) return null;
  return Math.min(max, Math.max(min, Math.round(v * 20) / 20));
}

export function createVolatility({ candles, now = Date.now, days = 15, ttlMs = 6 * 3_600_000, log = console }) {
  const cache = new Map(); // coin -> { pct, at }
  const pending = new Set();

  async function refresh(coin) {
    if (pending.has(coin)) return;
    pending.add(coin);
    try {
      const end = now();
      const rows = await candles(coin, end - days * 86_400_000, end);
      if (rows.length >= 500) cache.set(coin, { pct: thresholdFrom(rows), at: now() });
    } catch (err) {
      log.error('volatility:', coin, err.message);
    } finally {
      pending.delete(coin);
    }
  }

  // Synchronous for the alert loop: returns the cached threshold, or null
  // (caller falls back to the fixed rule) while it is computed in the background.
  function get(coin) {
    const hit = cache.get(coin);
    if (!hit || now() - hit.at > ttlMs) refresh(coin).catch(() => {});
    return hit?.pct ?? null;
  }

  return { get, refresh, peek: (coin) => cache.get(coin)?.pct ?? null };
}
