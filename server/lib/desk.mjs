// The paper trading desk: a queue of incoming signals and the paper
// positions copied from them, marked to live prices.

export function createDesk({ notionalUsd = 1000, signalTtlMs = 15 * 60_000, now = Date.now, price, onEvent = () => {} } = {}) {
  let seq = 0;
  const signals = [];
  const positions = [];
  const seen = new Set();
  let realizedPnl = 0;

  const pnlOf = (p, px) => (px - p.entry) * p.size * (p.side === 'long' ? 1 : -1);

  function expire() {
    const t = now();
    for (const s of signals) {
      if (s.status === 'pending' && t - s.receivedAt > (s.ttlMs ?? signalTtlMs)) s.status = 'expired';
    }
  }

  // Alerts arrive without a side; the trader picks long or short on the glasses.
  function addSignal(signal, { source, messageId, chatId = 0, text = '', ttlMs }) {
    const key = `${chatId}:${messageId}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const s = { id: `s${++seq}`, ...signal, source, text, receivedAt: now(), status: 'pending', ...(ttlMs ? { ttlMs } : {}) };
    signals.push(s);
    onEvent({ type: 'signal', signal: s });
    return s;
  }

  function pendingSignal(id) {
    expire();
    const s = signals.find((x) => x.id === id);
    if (!s || s.status !== 'pending') throw new Error(`signal ${id} is not pending`);
    return s;
  }

  function copy(id, mult = 1, pickSide = null) {
    const s = pendingSignal(id);
    const side = s.side ?? pickSide;
    if (side !== 'long' && side !== 'short') throw new Error('pick long or short');
    const px = price(s.coin);
    if (!(px > 0)) throw new Error(`no live price for ${s.coin}`);
    const notional = notionalUsd * mult;
    // An alert has no plan of its own: default to a 1.5% stop and 3% target.
    const dir = side === 'long' ? 1 : -1;
    const sl = s.sl ?? (s.alert ? px * (1 - dir * 0.015) : null);
    const tp = s.tp?.[0] ?? (s.alert ? px * (1 + dir * 0.03) : null);
    const p = {
      id: `p${++seq}`, signalId: s.id, coin: s.coin, side, entry: px, size: notional / px, notional,
      sl, tp, source: s.source, openedAt: now(), status: 'open',
    };
    s.status = 'copied';
    positions.push(p);
    onEvent({ type: 'open', position: p });
    return p;
  }

  function skip(id) {
    const s = pendingSignal(id);
    s.status = 'skipped';
    onEvent({ type: 'skip', signal: s });
    return s;
  }

  function finish(p, px, reason) {
    p.status = 'closed';
    p.closePx = px;
    p.closedAt = now();
    p.pnl = pnlOf(p, px);
    p.reason = reason;
    realizedPnl += p.pnl;
    onEvent({ type: 'close', position: p });
    return p;
  }

  function close(id) {
    const p = positions.find((x) => x.id === id && x.status === 'open');
    if (!p) throw new Error(`position ${id} is not open`);
    const px = price(p.coin);
    if (!(px > 0)) throw new Error(`no live price for ${p.coin}`);
    return finish(p, px, 'manual');
  }

  // Closes positions whose stop or first target has been crossed.
  function mark() {
    const closed = [];
    for (const p of positions) {
      if (p.status !== 'open') continue;
      const px = price(p.coin);
      if (!(px > 0)) continue;
      const long = p.side === 'long';
      if (p.sl != null && (long ? px <= p.sl : px >= p.sl)) closed.push(finish(p, px, 'stop'));
      else if (p.tp != null && (long ? px >= p.tp : px <= p.tp)) closed.push(finish(p, px, 'target'));
    }
    return closed;
  }

  function state() {
    expire();
    const pending = signals.filter((s) => s.status === 'pending');
    const open = positions.filter((p) => p.status === 'open').map((p) => {
      const px = price(p.coin);
      return { ...p, mark: px ?? null, pnl: px > 0 ? pnlOf(p, px) : 0 };
    });
    const closed = positions.filter((p) => p.status === 'closed');
    return {
      now: now(),
      pending: pending[0] ? { ...pending[0], mark: price(pending[0].coin) ?? null } : null,
      pendingCount: pending.length,
      positions: open,
      openPnl: open.reduce((a, p) => a + p.pnl, 0),
      realizedPnl,
      lastClosed: closed.at(-1) ?? null,
      trades: closed.length,
      wins: closed.filter((p) => p.pnl > 0).length,
    };
  }

  return { addSignal, copy, skip, close, mark, state };
}
