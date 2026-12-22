// Phone-side page inside the Even app WebView: mirrors the glasses, manages
// the watchlist and price levels, and offers demo buttons for testing.
import type { DeskState } from './view'

type Opts = {
  api: string
  onSetApi: (url: string) => void
  onInput: (input: 'up' | 'down' | 'tap' | 'double') => void
}

type AlertsState = {
  watch: string[]; hot: boolean; hotCoins: string[]
  levels: { id: string; coin: string; dir: string; px: number }[]
  coins?: { coin: string; volUsd: number }[]
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
const vol = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : `$${Math.round(n / 1e6)}M`)

export function mountCompanion({ api, onSetApi, onInput }: Opts) {
  const root = document.querySelector<HTMLDivElement>('#app') as HTMLDivElement
  root.innerHTML = `
    <main class="wrap">
      <header>
        <h1>TapeSight</h1>
        <p class="dim">The market tape, at a glance on your G2. Alerts for the coins you pick. Paper trading only.</p>
      </header>
      <section class="card">
        <div class="label">ON YOUR GLASSES</div>
        <pre id="g2" class="g2"></pre>
        <div class="pad">
          <button data-in="up">▲</button><button data-in="tap">TAP</button><button data-in="down">▼</button><button data-in="double">2×TAP</button>
        </div>
      </section>
      <section class="card">
        <div class="label">WATCHLIST</div>
        <div id="chips" class="chips"></div>
        <input id="coin-q" placeholder="Add a coin: ZEC, DOGE, PEPE…" spellcheck="false" autocomplete="off" />
        <div id="coin-hits" class="hits"></div>
        <label class="row"><input type="checkbox" id="hot" /> Also scan the 30 most traded coins (bigger moves only)</label>
      </section>
      <section class="card">
        <div class="label">PRICE LEVELS</div>
        <div id="levels" class="dim small">None set.</div>
        <div class="pad">
          <input id="lv-coin" placeholder="BTC" spellcheck="false" />
          <select id="lv-dir"><option value="above">above</option><option value="below">below</option></select>
          <input id="lv-px" placeholder="100000" inputmode="decimal" />
        </div>
        <button id="lv-add">Add level</button>
      </section>
      <section class="card">
        <div class="label">DESK</div>
        <div id="stats" class="dim">connecting…</div>
        <button id="demo-alert" class="accent">Send a demo alert</button>
        <button id="demo">Send a demo trade call</button>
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

  const $ = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T
  let coins: { coin: string; volUsd: number }[] = []

  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${api}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const out = await r.json()
    if (!r.ok) throw new Error(out.error ?? 'failed')
    return out
  }

  function paintAlerts(st: AlertsState) {
    if (st.coins?.length) coins = st.coins
    const chips = $('#chips')
    chips.innerHTML = ''
    for (const c of st.watch) {
      const btn = document.createElement('button')
      btn.className = 'chip'
      btn.textContent = `${c} ×`
      btn.setAttribute('data-unwatch', c)
      chips.appendChild(btn)
    }
    if (st.hot && st.hotCoins.length) {
      const span = document.createElement('span')
      span.className = 'dim small'
      span.textContent = ` + ${st.hotCoins.length} hot`
      chips.appendChild(span)
    }
    $<HTMLInputElement>('#hot').checked = st.hot
    const levels = $('#levels')
    levels.innerHTML = ''
    if (st.levels.length) {
      for (const l of st.levels) {
        const div = document.createElement('div')
        div.textContent = `${l.coin} ${l.dir} ${l.px} `
        const btn = document.createElement('button')
        btn.className = 'link'
        btn.textContent = 'remove'
        btn.setAttribute('data-level', l.id)
        div.appendChild(btn)
        levels.appendChild(div)
      }
    } else {
      levels.textContent = 'None set.'
    }
  }

  async function loadAlerts() {
    try {
      const r = await fetch(`${api}/api/alerts`)
      if (r.ok) paintAlerts(await r.json())
    } catch { /* desk offline: the glasses mirror says so */ }
  }

  root.addEventListener('click', async (e) => {
    const el = e.target as HTMLElement
    try {
      if (el.dataset.in) return onInput(el.dataset.in as 'up' | 'down' | 'tap' | 'double')
      if (el.dataset.unwatch) return paintAlerts(await post('/api/watch', { coin: el.dataset.unwatch, on: false }))
      if (el.dataset.watch) {
        $<HTMLInputElement>('#coin-q').value = ''
        $('#coin-hits').innerHTML = ''
        return paintAlerts(await post('/api/watch', { coin: el.dataset.watch, on: true }))
      }
      if (el.dataset.level) return paintAlerts(await post('/api/levels', { removeId: el.dataset.level }))
    } catch (err) { $('#demo-out').textContent = (err as Error).message }
  })

  $('#coin-q').addEventListener('input', () => {
    const q = $<HTMLInputElement>('#coin-q').value.trim().toUpperCase().replace(/^\$/, '')
    const hits = q ? coins.filter((c) => c.coin.toUpperCase().includes(q)).slice(0, 8) : []
    $('#coin-hits').innerHTML = hits.map((c) => `<button class="hit" data-watch="${esc(c.coin)}">${esc(c.coin)} <span class="dim">${vol(c.volUsd)} 24h</span></button>`).join('')
  })
  $('#hot').addEventListener('change', async () => paintAlerts(await post('/api/hot', { on: $<HTMLInputElement>('#hot').checked })))
  $('#lv-add').addEventListener('click', async () => {
    try {
      paintAlerts(await post('/api/levels', {
        coin: $<HTMLInputElement>('#lv-coin').value, dir: $<HTMLSelectElement>('#lv-dir').value, px: $<HTMLInputElement>('#lv-px').value,
      }))
      $<HTMLInputElement>('#lv-px').value = ''
    } catch (err) { $('#demo-out').textContent = (err as Error).message }
  })
  $('#save').addEventListener('click', () => onSetApi($<HTMLInputElement>('#api').value.trim()))
  $('#demo-alert').addEventListener('click', async () => {
    try { await post('/api/demo/alert', {}); $('#demo-out').textContent = 'Demo alert sent.' } catch (err) { $('#demo-out').textContent = (err as Error).message }
  })
  $('#demo').addEventListener('click', async () => {
    try {
      const body = await post('/api/demo/signal', {})
      $('#demo-out').textContent = body.posted ? 'Posted to your Telegram channel.' : 'Demo call queued.'
    } catch (err) { $('#demo-out').textContent = (err as Error).message }
  })

  loadAlerts()

  return {
    mirror(view: { head: string; body: string; foot: string }, s: DeskState | null) {
      $('#g2').textContent = `${view.head}\n\n${view.body}\n\n${view.foot}`
      if (!s) return
      $('#stats').textContent =
        `${s.positions.length} open · ${s.pendingCount} waiting · ${s.wins}/${s.trades} wins · realized $${s.realizedPnl.toFixed(2)}`
      if (s.watch) paintAlerts(s.watch)
      if (s.callers?.length) {
        $('#callers').innerHTML = s.callers
          .map((c) => `<div><b>${esc(c.source)}</b> <span class="dim">${esc(c.line)}</span></div>`).join('')
      }
    },
  }
}
