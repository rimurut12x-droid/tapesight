// Phone-side page inside the Even app WebView: mirrors the glasses, shows the
// desk link, and offers a demo-call button for testing without a channel.
import type { DeskState } from './view'

type Opts = {
  api: string
  onSetApi: (url: string) => void
  onInput: (input: 'up' | 'down' | 'tap' | 'double') => void
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

export function mountCompanion({ api, onSetApi, onInput }: Opts) {
  const root = document.querySelector<HTMLDivElement>('#app')!
  root.innerHTML = `
    <main class="wrap">
      <header>
        <h1>CallSight</h1>
        <p class="dim">Trade calls from your Telegram channel, on your G2. Paper trading only.</p>
      </header>
      <section class="card">
        <div class="label">ON YOUR GLASSES</div>
        <pre id="g2" class="g2"></pre>
        <div class="pad">
          <button data-in="up">▲</button><button data-in="tap">TAP</button><button data-in="down">▼</button><button data-in="double">2×TAP</button>
        </div>
      </section>
      <section class="card">
        <div class="label">DESK</div>
        <div id="stats" class="dim">connecting…</div>
        <button id="demo" class="accent">Send a demo call</button>
        <p id="demo-out" class="dim small"></p>
      </section>
      <section class="card">
        <div class="label">CALLER SCORECARD</div>
        <div id="callers" class="dim small">Forward old calls from any channel to your bot. Each one is replayed on Hyperliquid candles.</div>
      </section>
      <section class="card">
        <div class="label">DESK URL</div>
        <input id="api" value="${esc(api)}" spellcheck="false" />
        <button id="save">Save</button>
      </section>
    </main>`

  root.querySelectorAll<HTMLButtonElement>('[data-in]').forEach((b) =>
    b.addEventListener('click', () => onInput(b.dataset.in as 'up' | 'down' | 'tap' | 'double')))
  root.querySelector('#save')!.addEventListener('click', () => onSetApi(root.querySelector<HTMLInputElement>('#api')!.value.trim()))
  root.querySelector('#demo')!.addEventListener('click', async () => {
    const out = root.querySelector('#demo-out')!
    try {
      const r = await fetch(`${api}/api/demo/signal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      const body = await r.json()
      out.textContent = r.ok ? (body.posted ? 'Posted to your Telegram channel.' : 'Demo call queued.') : body.error
    } catch { out.textContent = 'Desk unreachable.' }
  })

  return {
    mirror(view: { head: string; body: string; foot: string }, s: DeskState | null) {
      root.querySelector('#g2')!.textContent = `${view.head}\n\n${view.body}\n\n${view.foot}`
      if (s) {
        root.querySelector('#stats')!.textContent =
          `${s.positions.length} open · ${s.pendingCount} waiting · ${s.wins}/${s.trades} wins · realized $${s.realizedPnl.toFixed(2)}`
        if (s.callers?.length) {
          root.querySelector('#callers')!.innerHTML = s.callers
            .map((c) => `<div><b>${esc(c.source)}</b> <span class="dim">${esc(c.line)}</span></div>`).join('')
        }
      }
    },
  }
}
