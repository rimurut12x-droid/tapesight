// Minimal Telegram Bot API client: long-polls channel posts, sends receipts.
// A forwarded post keeps its original channel and date, so a caller's old
// calls can be replayed against history.
export function forwardOf(m) {
  const o = m.forward_origin;
  const date = o?.date ?? m.forward_date;
  if (!date) return null;
  const chat = o?.chat ?? o?.sender_chat ?? m.forward_from_chat;
  const user = o?.sender_user ?? m.forward_from;
  const source = chat?.title || chat?.username || (user && [user.first_name, user.last_name].filter(Boolean).join(' ')) || o?.sender_user_name || m.forward_sender_name || 'forwarded';
  const originId = chat?.id ?? user?.id ?? source;
  const messageId = o?.message_id ?? m.forward_from_message_id ?? `${m.chat.id}:${m.message_id}`;
  return { chatId: m.chat.id, source, originId, messageId, at: date * 1000, text: m.text ?? m.caption ?? '' };
}

export function createTelegram({ token, fetchImpl = fetch, onChannelPost, onCommand, onForward = async () => {}, log = console }) {
  const api = (method, body) => fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
  }).then((r) => r.json());

  let offset = 0;
  let running = false;
  let lastError = null;
  let lastPollAt = 0;

  async function pollOnce(timeout = 25) {
    const res = await api('getUpdates', { offset, timeout, allowed_updates: ['channel_post', 'message'] });
    if (!res.ok) throw new Error(res.description || 'getUpdates failed');
    lastPollAt = Date.now();
    for (const u of res.result) {
      offset = u.update_id + 1;
      if (u.channel_post?.text || u.channel_post?.caption) {
        const p = u.channel_post;
        await onChannelPost({ chatId: p.chat.id, source: p.chat.title || p.chat.username || 'channel', messageId: p.message_id, text: p.text ?? p.caption, date: p.date });
      } else if (u.message && forwardOf(u.message)) {
        await onForward(forwardOf(u.message));
      } else if (u.message?.text?.startsWith('/')) {
        await onCommand({ chatId: u.message.chat.id, from: u.message.from, text: u.message.text });
      }
    }
  }

  async function loop() {
    while (running) {
      try { await pollOnce(); lastError = null; } catch (err) {
        lastError = err.message; log.error('telegram:', err.message);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  return {
    start() { running = true; void loop(); },
    stop() { running = false; },
    pollOnce,
    send: (chatId, text) => api('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true }),
    status: () => ({ lastPollAt, lastError }),
  };
}
