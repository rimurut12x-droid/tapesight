// Prints the real history line for a few coins and move sizes.
import { createHistory } from '../server/lib/history.mjs';
import { hyperliquidCandles } from '../server/lib/scorecard.mjs';

const h = createHistory({ candles: hyperliquidCandles() });
for (const coin of ['BTC', 'ETH', 'SOL', 'HYPE', 'ZEC']) {
  for (const [dir, movePct] of [[-1, -1.5], [1, 1.5], [-1, -3]]) {
    const r = await h.forMove({ kind: 'move', coin, dir, movePct, windowMin: 5 });
    console.log(coin.padEnd(5), String(movePct).padStart(5), r?.line);
  }
}
