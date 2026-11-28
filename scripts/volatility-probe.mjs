// Prints each coin's adaptive move threshold from real Hyperliquid candles.
import { thresholdFrom } from '../server/lib/volatility.mjs';
import { hyperliquidCandles } from '../server/lib/scorecard.mjs';

const candles = hyperliquidCandles();
const end = Date.now();
for (const coin of process.argv.slice(2).length ? process.argv.slice(2) : ['BTC', 'ETH', 'SOL', 'HYPE', 'ZEC', 'DOGE', 'XMR']) {
  const rows = await candles(coin, end - 15 * 86_400_000, end);
  console.log(coin.padEnd(5), `±${thresholdFrom(rows)}% in 5m`, `(${rows.length} bars)`);
}
