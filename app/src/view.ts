// Pure rendering: desk state + UI state -> the three text blocks on G2.
// Kept free of SDK calls so it can be unit-tested and mirrored on the phone.

export type Caller = { source: string; resolved: number; wins: number; sumR: number; verdict: 'unproven' | 'profitable' | 'losing'; line: string }
export type Alert = { id: string; kind: 'move' | 'funding' | 'oi' | 'level'; coin: string; tier: string; px: number; dir: number; title: string; detail: string; read?: string | null; history?: string | null }
export type Signal = {
  id: string; coin: string; side: 'long' | 'short' | null; entry: number | null; sl: number | null; tp: number[]
  source: string; receivedAt: number; mark: number | null; caller?: Caller
  alert?: Alert; ctx?: { funding: number; oiUsd: number; prevDayPx: number; fundingLine?: string }
}
export type Watch = { watch: string[]; hot: boolean; hotCoins: string[]; levels: { id: string; coin: string; dir: string; px: number }[] }
export type Position = {
  id: string; coin: string; side: 'long' | 'short'; entry: number; size: number; notional: number
  sl: number | null; tp: number | null; mark: number | null; pnl: number; source: string
}
export type Closed = Position & { closePx: number; reason: 'stop' | 'target' | 'manual'; closedAt: number }
export type DeskState = {
  now: number; pending: Signal | null; pendingCount: number; positions: Position[]
  openPnl: number; realizedPnl: number; lastClosed: Closed | null; trades: number; wins: number
  callers?: Caller[]; watch?: Watch
}

export type Mode = 'call' | 'book' | 'confirm'
export type Ui = { mode: Mode; cursor: number; confirmId: string | null; toast: string | null; offline: boolean }

type Action = { label: string; type: 'copy' | 'skip' | 'mute'; mult: number; side?: 'long' | 'short' }
export const CALL_ACTIONS: readonly Action[] = [
  { label: 'COPY 1x', type: 'copy', mult: 1 },
  { label: 'COPY ½x', type: 'copy', mult: 0.5 },
  { label: 'SKIP', type: 'skip', mult: 0 },
]
// Dismiss is the default on an alert: trading one takes a deliberate scroll.
export const ALERT_ACTIONS: readonly Action[] = [
  { label: 'LONG', type: 'copy', mult: 1, side: 'long' },
  { label: 'SHORT', type: 'copy', mult: 1, side: 'short' },
  { label: 'MUTE 1h', type: 'mute', mult: 0 },
  { label: 'DISMISS', type: 'skip', mult: 0 },
]
export const actionsFor = (sig: Signal | null) => (sig?.alert ? ALERT_ACTIONS : CALL_ACTIONS)
const usdShort = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(0)}M` : `$${Math.round(n / 1e3)}K`)
export const CONFIRM_ACTIONS = ['CLOSE', 'KEEP'] as const

export const usd = (n: number) => `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`
export const px = (n: number | null | undefined) =>
  n == null ? '-' : `$${n >= 1000 ? Math.round(n).toLocaleString('en-US') : n >= 1 ? n.toFixed(2) : n.toPrecision(4)}`
const pct = (from: number, to: number) => `${to >= from ? '+' : ''}${(((to - from) / from) * 100).toFixed(1)}%`
const ago = (ms: number) => (ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)}m`)

function row(items: readonly string[], cursor: number) {
  return items.map((t, i) => (i === cursor ? `▶ ${t}` : `   ${t}`)).join('     ')
}

export function render(s: DeskState | null, ui: Ui): { head: string; body: string; foot: string } {
  const pnl = s ? s.openPnl + s.realizedPnl : 0
  const head = ui.offline || !s
    ? 'TAPESIGHT · paper        desk offline, retrying'
    : `TAPESIGHT · paper    ${s.positions.length} open    PnL ${usd(pnl)}`

  if (ui.toast) return { head, body: ui.toast, foot: '' }
  if (!s) return { head, body: 'Connecting to your desk…', foot: '' }

  if (ui.mode === 'call' && s.pending?.alert) {
    const c = s.pending
    const a = c.alert as Alert
    const more = s.pendingCount > 1 ? `   +${s.pendingCount - 1} more` : ''
    // What happened, who is behind it, what usually follows, then context.
    const lines = [`${a.title}   · ${ago(s.now - c.receivedAt)}${more}`]
    if (a.read) lines.push(a.read)
    if (a.history) lines.push(a.history)
    if (c.ctx?.fundingLine) lines.push(c.ctx.fundingLine)
    const now = a.kind === 'move' || a.kind === 'level' ? a.detail : `${a.detail} · now ${px(c.mark)}`
    lines.push(c.ctx ? `${now} · OI ${usdShort(c.ctx.oiUsd)}` : now)
    return { head, body: lines.join('\n'), foot: row(ALERT_ACTIONS.map((x) => x.label), ui.cursor) }
  }

  if (ui.mode === 'call' && s.pending) {
    const c = s.pending
    const ref = c.entry ?? c.mark ?? 0
    const tp = c.tp[0] ?? null
    const rr = c.sl != null && tp != null && ref ? Math.abs(tp - ref) / Math.abs(ref - c.sl) : null
    const lines = [
      `${c.coin}  ${(c.side ?? "").toUpperCase()}   ${c.source} · ${ago(s.now - c.receivedAt)}${s.pendingCount > 1 ? `   +${s.pendingCount - 1} more` : ''}`,
      `record: ${c.caller?.line ?? 'not scored'}`,
      `entry ${c.entry != null ? px(c.entry) : 'market'}    now ${px(c.mark)}`,
      `SL ${px(c.sl)}${c.sl != null && ref ? ` (${pct(ref, c.sl)})` : ''}    TP ${px(tp)}${tp != null && ref ? ` (${pct(ref, tp)})` : ''}`,
      rr != null ? `R:R ${rr.toFixed(1)}` : 'no stop given: careful',
    ]
    return { head, body: lines.join('\n'), foot: row(CALL_ACTIONS.map((a) => a.label), ui.cursor) }
  }

  if (ui.mode === 'confirm') {
    const p = s.positions.find((x) => x.id === ui.confirmId)
    if (p) {
      return {
        head,
        body: `Close ${p.coin} ${p.side.toUpperCase()}?\n${px(p.entry)} → ${px(p.mark)}\n${usd(p.pnl)}`,
        foot: row(CONFIRM_ACTIONS, ui.cursor),
      }
    }
  }

  if (!s.positions.length) {
    const last = s.lastClosed
    const tail = last ? `\nlast: ${last.coin} ${last.reason} ${usd(last.pnl)}` : ''
    const board = s.callers?.length ? `\n\nCALLERS\n${s.callers.slice(0, 3).map((c) => `${c.source}: ${c.line}`).join('\n')}` : ''
    const watching = s.watch ? `Watching ${s.watch.watch.join(' ')}${s.watch.hot ? ` +${s.watch.hotCoins.length} hot` : ''}\nQuiet. Alerts appear here.` : 'Waiting for the next call…'
    return { head, body: `${watching}${tail}${board}`, foot: `${s.wins}/${s.trades} wins · double-tap exits` }
  }
  const lines = s.positions.slice(0, 5).map((p, i) =>
    `${i === ui.cursor ? '▶' : '  '} ${p.coin} ${p.side === 'long' ? 'L' : 'S'}  ${px(p.entry)} → ${px(p.mark)}   ${usd(p.pnl)}`)
  return { head, body: lines.join('\n'), foot: 'tap: close selected · scroll: move' }
}

// Moves the UI into the right mode for the newest state.
export function reconcile(s: DeskState | null, ui: Ui): Ui {
  if (!s) return ui
  if (ui.mode === 'confirm' && s.positions.some((p) => p.id === ui.confirmId)) return ui
  // A caller with a losing record starts on SKIP.
  if (s.pending) {
    if (ui.mode === 'call') return ui
    const start = s.pending.alert ? ALERT_ACTIONS.length - 1 : s.pending.caller?.verdict === 'losing' ? 2 : 0
    return { ...ui, mode: 'call', cursor: start, confirmId: null }
  }
  const cursor = Math.min(ui.mode === 'book' ? ui.cursor : 0, Math.max(0, s.positions.length - 1))
  return { ...ui, mode: 'book', cursor, confirmId: null }
}

export type Intent =
  | { kind: 'act'; type: 'copy' | 'skip' | 'close' | 'mute'; id: string; mult?: number; side?: 'long' | 'short' }
  | { kind: 'ui' }
  | { kind: 'exit' }

export function onInput(s: DeskState | null, ui: Ui, input: 'up' | 'down' | 'tap' | 'double'): [Ui, Intent] {
  if (!s) return [ui, input === 'double' ? { kind: 'exit' } : { kind: 'ui' }]
  const size = ui.mode === 'call' ? actionsFor(s.pending).length : ui.mode === 'confirm' ? CONFIRM_ACTIONS.length : Math.max(1, s.positions.length)
  if (input === 'up') return [{ ...ui, cursor: (ui.cursor - 1 + size) % size }, { kind: 'ui' }]
  if (input === 'down') return [{ ...ui, cursor: (ui.cursor + 1) % size }, { kind: 'ui' }]
  if (input === 'double') {
    if (ui.mode === 'confirm') return [{ ...ui, mode: 'book', confirmId: null, cursor: 0 }, { kind: 'ui' }]
    return [ui, { kind: 'exit' }]
  }
  // tap
  if (ui.mode === 'call' && s.pending) {
    const a = actionsFor(s.pending)[ui.cursor]
    // Back to book so the next call gets its own default cursor.
    const intent: Intent = { kind: 'act', type: a.type, id: s.pending.id, mult: a.mult }
    if (a.side) intent.side = a.side
    return [{ ...ui, mode: 'book', cursor: 0 }, intent]
  }
  if (ui.mode === 'confirm' && ui.confirmId) {
    if (ui.cursor === 0) return [{ ...ui, mode: 'book', cursor: 0, confirmId: null }, { kind: 'act', type: 'close', id: ui.confirmId }]
    return [{ ...ui, mode: 'book', cursor: 0, confirmId: null }, { kind: 'ui' }]
  }
  if (ui.mode === 'book' && s.positions[ui.cursor]) {
    return [{ ...ui, mode: 'confirm', confirmId: s.positions[ui.cursor].id, cursor: 1 }, { kind: 'ui' }]
  }
  return [ui, { kind: 'ui' }]
}
