// Shared-bot Telegram helpers. One bot (token in env) serves all buyers. Each
// buyer connects via a deep link t.me/<bot>?start=<code>; pressing Start sends
// "/start <code>" to the bot, which lets us capture their chat id.

const TOKEN = () => process.env.TELEGRAM_BOT_TOKEN || '';
const USERNAME = () => process.env.TELEGRAM_BOT_USERNAME || '';
const api = (method) => `https://api.telegram.org/bot${TOKEN()}/${method}`;

export function botConfigured() { return Boolean(TOKEN() && USERNAME()); }
export function deepLink(code) { return `https://t.me/${USERNAME()}?start=${code}`; }

export async function sendTelegram(chatId, text) {
  const r = await fetch(api('sendMessage'), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description || 'Telegram rejected the request');
  return j;
}

// Find a buyer's chat id from recent updates — either by the deep-link start
// code ("/start <code>") OR by matching their Telegram @username. The username
// path lets a plain /start (or any message) connect.
export async function findChat({ code, username }) {
  const r = await fetch(api('getUpdates'));
  const j = await r.json();
  if (!j.ok) throw new Error(j.description || 'getUpdates failed');
  const uname = (username || '').replace(/^@/, '').toLowerCase();
  for (const u of (j.result || []).slice().reverse()) {
    const msg = u.message || u.edited_message;
    if (!msg) continue;
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    const fromName = (msg.from?.username || '').toLowerCase();
    if (code && (text === `/start ${code}` || text === `/start${code}`)) return String(msg.chat.id);
    if (uname && fromName === uname) return String(msg.chat.id);
  }
  return null;
}
