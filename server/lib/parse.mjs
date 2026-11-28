// Turns a free-text trading call (as posted in Telegram channels) into a
// structured signal. Returns null for anything that is not a usable call.

const DEFAULT_KNOWN = new Set(['BTC', 'ETH', 'SOL', 'HYPE', 'XRP', 'DOGE', 'BNB', 'AVAX', 'LINK', 'SUI', 'TON', 'ARB', 'OP', 'PEPE', 'WIF']);
const NOT_COINS = new Set(['SL', 'TP', 'LONG', 'SHORT', 'BUY', 'SELL', 'NOW', 'HERE', 'ENTRY', 'STOP', 'GM', 'USD', 'USDT', 'USDC', 'PNL', 'RR']);

const NUM = String.raw`(\d+(?:[.,]\d+)*(?:\.\d+)?)\s*([kK])?`;

function toNumber(raw, k) {
  const n = Number(raw.replace(/,/g, ''));
  return k ? n * 1000 : n;
}

function grab(text, labels) {
  const re = new RegExp(String.raw`\b(?:${labels})\b\s*[:=@-]?\s*\$?` + NUM, 'i');
  const m = text.match(re);
  return m ? toNumber(m[1], m[2]) : null;
}

function grabTargets(text) {
  const m = text.match(/\b(?:tp\d?|targets?|take profit)\b\s*[:=@-]?\s*([^\n]*)/i);
  if (!m) return [];
  const out = [];
  for (const part of m[1].matchAll(new RegExp(NUM, 'g'))) out.push(toNumber(part[1], part[2]));
  // A second "TP2: x" line in the message adds a further target.
  for (const extra of text.matchAll(new RegExp(String.raw`\btp[2-9]\b\s*[:=@-]?\s*\$?` + NUM, 'gi'))) {
    const v = toNumber(extra[1], extra[2]);
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

export function parseSignal(text, { known = DEFAULT_KNOWN } = {}) {
  if (!text) return null;
  const side = /\b(long|buy|buying|bullish entry)\b/i.test(text) ? 'long'
    : /\b(short|sell|selling)\b/i.test(text) ? 'short' : null;
  if (!side) return null;

  let coin = null;
  for (const m of text.matchAll(/\$?\b([A-Za-z]{2,6})\b/g)) {
    const c = m[1].toUpperCase();
    if (NOT_COINS.has(c)) continue;
    if (known.has(c)) { coin = c; break; }
  }
  if (!coin) return null;

  const entry = grab(text, 'entry|enter|@');
  const sl = grab(text, 'sl|stop|stop loss|stoploss|invalidation');
  const tp = grabTargets(text);

  const ref = entry ?? null;
  if (ref != null && sl != null) {
    if (side === 'long' && sl >= ref) return null;
    if (side === 'short' && sl <= ref) return null;
  }
  return { coin, side, entry, sl, tp };
}
