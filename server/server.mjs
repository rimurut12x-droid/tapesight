import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createDesk } from './lib/desk.mjs';
import { createPriceFeed } from './lib/prices.mjs';
import { createTelegram } from './lib/telegram.mjs';
import { createHandler, receiptFor } from './lib/app.mjs';

const PORT = Number(process.env.PORT || 8790);
const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const DEMO_CHANNEL = process.env.DEMO_CHANNEL_ID || null; // e.g. @your_channel, used by "post demo call"
const DATA_DIR = new URL('./data/', import.meta.url);
const OWNER_FILE = new URL('owner.json', DATA_DIR);

mkdirSync(DATA_DIR, { recursive: true });
let owner = process.env.TELEGRAM_OWNER_CHAT_ID ? Number(process.env.TELEGRAM_OWNER_CHAT_ID)
  : existsSync(OWNER_FILE) ? JSON.parse(readFileSync(OWNER_FILE, 'utf8')).chatId : null;

const prices = createPriceFeed();
prices.start();

let handler;
const desk = createDesk({
  notionalUsd: Number(process.env.PAPER_NOTIONAL_USD || 1000),
  price: prices.price,
  onEvent: (ev) => { const text = receiptFor(ev); if (text && handler) handler.notify(text); },
});

const telegram = TOKEN ? createTelegram({
  token: TOKEN,
  onChannelPost: (post) => handler.ingest(post),
  onCommand: (cmd) => handler.onCommand(cmd),
}) : null;

handler = createHandler({
  desk, prices, telegram, demoChannelId: DEMO_CHANNEL,
  getOwner: () => owner,
  setOwner: (id) => { owner = id; writeFileSync(OWNER_FILE, JSON.stringify({ chatId: id })); },
});

// Stops and targets are checked even while no client is polling.
setInterval(() => desk.mark(), 2000).unref();

telegram?.start();
createServer(handler.handle).listen(PORT, () => {
  console.log(`CallSight desk on :${PORT} · telegram ${telegram ? 'on' : 'off (set TELEGRAM_BOT_TOKEN)'} · paper only`);
});
