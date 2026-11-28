// "What usually happens next": finds past moves like the one that just fired
// on the same coin (Hyperliquid 5m candles, about 16 days back) and reports
// what price did an hour later. A past move counts when a 5m bar's wick
// reached the same distance from the previous close, the way the live alert
// fires the moment price crosses it; the hour is measured from that price.

const fmtPct = (p) => `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;

export function similarMoves(candles, { dir, movePct, windowBars = 1, aheadBars = 12, gapBars = 12 }) {
  const rets = [];
  for (let i = windowBars; i + aheadBars < candles.length; i++) {
    const from = candles[i - windowBars].c;
    const trigger = from * (1 + (dir * movePct) / 100);
    const hit = dir < 0 ? candles[i].l <= trigger : candles[i].h >= trigger;
    if (!hit) continue;
    const later = candles[i + aheadBars].c;
    rets.push(((later - trigger) / trigger) * 100);
    i += gapBars; // one event per cluster
  }
  const n = rets.length;
  const reversed = rets.filter((r) => r * dir < 0).length;
  const sorted = [...rets].sort((a, b) => a - b);
  return {
    n,
    reversed,
    continued: n - reversed,
    avg: n ? rets.reduce((a, r) => a + r, 0) / n : null,
    median: n ? sorted[Math.floor(n / 2)] : null,
  };
}

// The threshold rounds the move down to the nearest quarter percent.
export function thresholdFor(movePct) {
  return Math.max(0.25, Math.floor(Math.abs(movePct) * 4) / 4);
}

export function historyLine({ dir, threshold, days, stats }) {
  const kind = `${dir < 0 ? "dump" : "pump"}${stats.n === 1 ? "" : "s"}`;
  const back = dir < 0 ? 'bounced' : 'pulled back';
  if (!stats.n) return `${days}d: no ${dir < 0 ? "dumps" : "pumps"} of ${threshold}%+ like this. Rare move.`;
  const tail = stats.n < 4 ? ' (small sample)' : '';
  return `${days}d: ${stats.n} ${kind} ${threshold}%+ · ${back} ${stats.reversed}/${stats.n} · avg ${fmtPct(stats.avg)} 1h later${tail}`;
}

export function createHistory({ candles, now = Date.now, days = 15, cacheMs = 10 * 60_000, log = console }) {
  const cache = new Map();

  async function series(coin) {
    const hit = cache.get(coin);
    if (hit && now() - hit.at < cacheMs) return hit.rows;
    const end = now();
    const rows = await candles(coin, end - days * 86_400_000, end);
    cache.set(coin, { at: now(), rows });
    return rows;
  }

  // Returns a one-line history for a move alert, or null when unavailable.
  async function forMove(alert) {
    if (alert.kind !== 'move' || !alert.dir) return null;
    try {
      const rows = await series(alert.coin);
      if (rows.length < 100) return null;
      const threshold = thresholdFor(alert.movePct ?? 1.5);
      const windowBars = Math.max(1, Math.round((alert.windowMin ?? 5) / 5));
      const stats = similarMoves(rows, { dir: alert.dir, movePct: threshold, windowBars });
      return { line: historyLine({ dir: alert.dir, threshold, days, stats }), ...stats, threshold };
    } catch (err) {
      log.error('history:', err.message);
      return null;
    }
  }

  return { forMove };
}
