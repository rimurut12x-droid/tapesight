<img src="docs/logo/tapesight-mark.png" alt="TapeSight" width="120" align="right" />

# TapeSight

**Read the tape at a glance.** Crypto market alerts on Even Realities G2 glasses that tell you what happened, who is behind it, and what usually comes next. Paper trading only.

![TapeSight alert on the G2](docs/glasses-alert.png)

Built for **Heads Up: Even Realities** (DoraHacks). Tracks: **Crypto** and **Messaging** (Telegram).

**Demo video (1:13):** https://youtu.be/OfH7cXbM6_w · **Live alert channel:** https://t.me/tapesight_alerts

---

## The problem

A price alert that only says "BTC -1.8% in 5m" leaves the real question open. Is this a flush that bounces, or fresh selling that keeps going? A trader answers that by pulling up a chart, open interest, funding and recent history. That takes a phone, a minute, and both hands.

Exchange and charting apps already send price alerts. None of them answer that question in one glance.

## What TapeSight does

On the coins you choose, TapeSight watches Hyperliquid's public market data. When something unusual happens, it puts one short card on your glasses:

```
BTC -2.1% in 5m   · 4s
Longs getting liquidated · OI -4.2%
15d: 9 dumps 2%+ · bounced 6/9 · avg +0.4% 1h later
Funding -0.0048%/8h · shorts pay longs
Now $59,716 · 24h -3.5% · OI $2.1B

   LONG     SHORT     MUTE 1h   ▶ DISMISS
```

Line by line:

1. **What happened.** A sharp move, extreme funding, an open interest jump, or a price level you set.
2. **Who is behind it.** The tape read: price change against the change in open interest over the same window.

   | Price | Open interest | Tape read |
   |---|---|---|
   | up | up | Fresh longs piling in |
   | up | down | Shorts getting squeezed |
   | down | up | Fresh shorts piling in |
   | down | down | Longs getting liquidated |
   | any | flat | Spot-led move, no new leverage |

3. **What usually follows.** TapeSight replays the last 15 days of 5-minute candles for the same coin. It finds moves of the same size and direction, then reports how many reversed within an hour and the average return. This is computed when the alert fires; nothing is precomputed or made up.
4. **Positioning.** Funding quoted per 8h, the way most venues show it, and who pays whom.
5. **Context.** Price, 24h change, and total open interest.

Then you act with the temple touchpad:

- **DISMISS** is the default, so a stray tap never opens a trade.
- **MUTE 1h** silences that coin.
- **LONG / SHORT** opens a paper position at the live price with a 1.5% stop and a 3% target. It is marked to market on the glasses, closes itself at the stop or target, and sends a receipt to your Telegram.

![Paper positions on the G2](docs/glasses-book.png)

## Telegram: read and write

Telegram is where you control TapeSight and where its alerts go out.

| Command | What it does |
|---|---|
| `/start` | Pairs your account (first one wins, everyone else is refused) |
| `/watch ZEC DOGE` | Add coins to the watchlist (any of ~180 Hyperliquid perps) |
| `/unwatch ETH` | Remove a coin |
| `/list` | Watchlist, price levels, mutes |
| `/alert BTC above 100000` | One-time price level (`105k` works too) |
| `/unalert l3` | Remove a level |
| `/hot on` | Also scan the 30 most traded coins, with bigger thresholds |
| `/mute BTC 2` | Silence a coin for N hours |
| `/pnl` | Paper positions and PnL |

Every alert is also posted to a public Telegram channel (`ALERT_CHANNEL_ID`), so a community can follow the same feed. Without a channel set, alerts go to your DM. Paper fills and closes are sent to your DM as receipts.

The phone page inside the Even app mirrors the glasses. It also lets you search and add coins, toggle the hot layer, and set price levels.

### Bonus: caller scorecard

Trade-call channels are everywhere, and most never show a track record. Forward old calls from any channel to the bot. Each call is replayed on Hyperliquid candles: stop hit, target hit, never filled, or expired, scored in R. You get that caller's record. Calls from a channel the bot administers also show up live on the glasses with the caller's record, and a caller with a losing record starts on SKIP.

## Alert rules

**Sharp moves are measured against each coin's own volatility.** A fixed 1.5% is huge for BTC and routine for a small cap, so it either spams or misses. TapeSight computes every watched coin's 99th percentile 5-minute move over the last 15 days of Hyperliquid candles, refreshed every 6 hours. An alert therefore means "a top-1% move for this coin". `/list` shows each coin's threshold.

| Coin | Fires at (5m), from 15d of candles on Nov 28 |
|---|---|
| BTC | ±0.95% |
| SOL | ±1.15% |
| ETH | ±1.25% |
| HYPE | ±1.3% |
| ZEC | ±1.85% |

| Alert | Watchlist | Hot layer | Cooldown |
|---|---|---|---|
| Sharp move | the coin's top-1% 5m move (0.5–6%; 1.5% until computed) | 1.25× that (3% until computed) | 15 min |
| Extreme funding | ≥0.08%/8h | ≥0.24%/8h | 4 h |
| Open interest jump | ≥+8% in 15m | ≥+15% in 15m | 30 min |
| Price level | crosses your level, fires once | | |

Coins under $5M daily volume are left out of the hot layer, because they are easy to push around.

## Safety

- **Paper trading only.** There are no exchange keys, no wallet, and no order placement. User funds are never held.
- **Read-only market data.** The only market source is Hyperliquid's public info API (`allMids`, `metaAndAssetCtxs`, `candleSnapshot`). No key is needed.
- **Owner-only control.** Only the paired Telegram account can change settings or see positions.
- **Safe defaults.** DISMISS is the default on every alert, and closing a position needs a second confirm that defaults to KEEP.
- **Secrets stay local.** The bot token lives in `.env`, which is git-ignored.

## How it works

```
Hyperliquid public API ──► desk (Node, zero dependencies) ◄──► Telegram Bot API
  prices every 2s            alert engine + tape read            commands, alerts, receipts
  OI/funding every 30s       15d candle history
  5m candles on demand       paper desk (marks, stops, targets)
                                      │ HTTP /api/state, /api/act
                                      ▼
                     Even app WebView (Vite + Even Hub SDK)
                     3 text containers on the 576×288 display
                     touchpad: scroll = move, tap = act, double tap = exit
```

- `server/lib/alerts.mjs`: the alert engine, tape read, and funding read.
- `server/lib/history.mjs`: similar-move history from 5m candles.
- `server/lib/volatility.mjs`: per-coin move thresholds (top-1% 5m move over 15 days).
- `server/lib/market.mjs`, `prices.mjs`: Hyperliquid market data.
- `server/lib/desk.mjs`: the paper desk.
- `server/lib/scorecard.mjs`: caller scorecard replays.
- `server/lib/telegram.mjs`, `app.mjs`: Telegram client, HTTP API, commands.
- `app/src/view.ts`: pure rendering and input handling for the glasses, unit tested.
- `app/src/main.ts`: Even Hub bridge. It sends only the text blocks that changed, one write at a time, each with a timeout.
- `app/src/companion.ts`: the phone page.

## Run it

Needs Node 23.6 or newer (the tests run TypeScript natively).

```bash
cp .env.example .env        # then paste your bot token from @BotFather
npm run desk                # desk on :8790
cd app && npm install
npx vite --port 5180        # glasses app
npx evenhub-simulator http://localhost:5180   # or scan a QR with: npx evenhub qr --url http://<lan-ip>:5180
```

Send `/start` to your bot to pair. To see alerts fire quickly on small real moves while testing, start the desk with `ALERT_MOVE_PCT=0.3 npm run desk`. The phone page also has a **Send a demo alert** button. A demo alert is clearly labelled as a demo: its move is synthetic, while its history and funding are real.

```bash
npm test                    # 72 tests: alerts, tape read, history, desk, scorecard, glasses view
```

## What existed before the hackathon (Nov 23, 2026)

Third-party tools and services we build on:

- Even Hub SDK `@evenrealities/even_hub_sdk`, CLI, and simulator, plus the Even Hub minimal Vite starter the `app/` folder began from.
- Vite and TypeScript.
- Hyperliquid's public info API and the Telegram Bot API.

Everything else in this repo was written during the hackathon on Nov 28, 2026 (UTC). That covers the desk, alert engine, tape read, candle history, Telegram bot, paper desk, caller scorecard, glasses UI, and phone page. The git history shows how it evolved: it started as a call-copying tool and became TapeSight.

## License

MIT
