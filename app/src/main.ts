import {
  waitForEvenAppBridge,
  TextContainerProperty,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerUpgrade,
  OsEventTypeList,
} from '@evenrealities/even_hub_sdk'
import { render, reconcile, onInput, type DeskState, type Ui } from './view'
import { mountCompanion } from './companion'

const API = (localStorage.getItem('tapesight.api') || import.meta.env.VITE_API_URL || 'http://localhost:8790').replace(/\/$/, '')

let desk: (DeskState & { feeds?: { paired?: boolean } }) | null = null
let ui: Ui = { mode: 'book', cursor: 0, confirmId: null, toast: null, offline: false }
let toastTimer: ReturnType<typeof setTimeout> | undefined

const companion = mountCompanion({
  api: API,
  onSetApi: (url) => { localStorage.setItem('tapesight.api', url); location.reload() },
  onInput: (input) => handleInput(input),
})

const bridge = await waitForEvenAppBridge()

const box = (id: number, name: string, y: number, h: number, capture: 0 | 1, content: string) =>
  new TextContainerProperty({
    xPosition: 0, yPosition: y, width: 576, height: h, borderWidth: 0, borderColor: 5,
    paddingLength: 4, containerID: id, containerName: name, content, isEventCapture: capture,
  })

const first = render(null, ui)
const layout = () => ({
  containerTotalNum: 3,
  textObject: [
    box(1, 'head', 0, 36, 0, first.head),
    box(2, 'body', 40, 188, 1, first.body),
    box(3, 'foot', 236, 52, 0, first.foot),
  ],
})
const created = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(layout()))
// The startup page can only be created once per launch. After a WebView
// reload it already exists, so rebuild it instead of drawing into nothing.
if (created !== 0) {
  const rebuilt = await bridge.rebuildPageContainer(new RebuildPageContainer(layout()))
  if (!rebuilt) console.error('page setup failed', created)
}

// Only changed blocks are sent, one bridge call at a time, each with a timeout,
// so a slow BLE hop never stacks up writes.
const shown: Record<string, string> = { head: first.head, body: first.body, foot: first.foot }
const ids: Record<string, number> = { head: 1, body: 2, foot: 3 }
let chain: Promise<unknown> = Promise.resolve()
const withTimeout = <T>(p: Promise<T>, ms = 4000) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('bridge timeout')), ms))])

function paint() {
  const next = render(desk, ui)
  companion.mirror(next, desk)
  chain = chain.then(async () => {
    for (const key of ['head', 'body', 'foot'] as const) {
      if (shown[key] === next[key]) continue
      try {
        await withTimeout(bridge.textContainerUpgrade(new TextContainerUpgrade({
          containerID: ids[key], containerName: key, content: next[key] || ' ',
        })))
        shown[key] = next[key]
      } catch (err) { console.warn('paint', key, err) }
    }
  })
}

function toast(text: string, ms = 1600) {
  clearTimeout(toastTimer)
  ui = { ...ui, toast: text }
  paint()
  toastTimer = setTimeout(() => { ui = { ...ui, toast: null }; paint() }, ms)
}

async function poll() {
  try {
    const r = await fetch(`${API}/api/state`, { cache: 'no-store' })
    if (!r.ok) throw new Error(String(r.status))
    desk = await r.json()
    ui = reconcile(desk, { ...ui, offline: false })
  } catch {
    ui = { ...ui, offline: true }
  }
  paint()
}

async function act(type: string, id: string, mult?: number, side?: string) {
  try {
    const r = await fetch(`${API}/api/act`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type, id, mult, side }),
    })
    const body = await r.json()
    if (!r.ok) return toast(`× ${body.error ?? 'failed'}`)
    const p = body.result
    if (type === 'copy') toast(`● PAPER TRADE OPEN\n${p.coin} ${p.side.toUpperCase()} $${p.notional.toFixed(0)}\n@ $${p.entry.toLocaleString('en-US')}${desk?.feeds?.paired ? '\nreceipt sent to Telegram' : ''}`)
    else if (type === 'close') toast(`● CLOSED ${p.coin}\n${p.pnl >= 0 ? '+' : '-'}$${Math.abs(p.pnl).toFixed(2)}`)
    else if (type === 'mute') toast(`${p.coin} muted for 1h`, 1200)
    else toast('dismissed', 800)
  } catch {
    toast('× desk unreachable')
  }
  void poll()
}

function handleInput(input: 'up' | 'down' | 'tap' | 'double') {
  const [nextUi, intent] = onInput(desk, ui, input)
  ui = nextUi
  if (intent.kind === 'exit') { bridge.shutDownPageContainer(1); return }
  if (intent.kind === 'act') { act(intent.type, intent.id, intent.mult, intent.side); return }
  paint()
}

// CLICK_EVENT is 0 and protobuf drops zero values, so a bare envelope is a tap.
function eventTypeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

bridge.onEvenHubEvent((event) => {
  const sys = eventTypeOf(event.sysEvent)
  const text = eventTypeOf(event.textEvent)
  const is = (t: OsEventTypeList) => sys === t || text === t
  if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) return handleInput('double')
  if (text === OsEventTypeList.SCROLL_TOP_EVENT) return handleInput('up')
  if (text === OsEventTypeList.SCROLL_BOTTOM_EVENT) return handleInput('down')
  if (is(OsEventTypeList.CLICK_EVENT)) return handleInput('tap')
})

void poll()
setInterval(() => void poll(), 1000)
