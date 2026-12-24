'use strict';
// Optional phone alerts through a Telegram bot or a Discord webhook.

const TELEGRAM_TOKEN = /^\d{5,}:[A-Za-z0-9_-]{20,}$/;
const DISCORD_WEBHOOK = /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/;

const validTelegram = (token, chatId) => TELEGRAM_TOKEN.test(String(token || '')) && /^-?\d+$|^@\w{4,}$/.test(String(chatId || ''));
const validDiscord = (url) => DISCORD_WEBHOOK.test(String(url || ''));

async function post(url, body, fetchImpl) {
  const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`answered ${res.status}`);
}

// Sends text to every configured channel. Returns [{ channel, ok, error }]; never throws,
// and never includes a secret in an error message.
async function sendAll(text, { telegramToken, telegramChatId, discordWebhook }, fetchImpl = fetch) {
  const jobs = [];
  if (telegramToken && telegramChatId) {
    jobs.push(['Telegram', () => post(`https://api.telegram.org/bot${telegramToken}/sendMessage`,
      { chat_id: telegramChatId, text, disable_web_page_preview: true }, fetchImpl)]);
  }
  if (discordWebhook) jobs.push(['Discord', () => post(discordWebhook, { content: text.slice(0, 1900) }, fetchImpl)]);
  return Promise.all(jobs.map(async ([channel, run]) => {
    try { await run(); return { channel, ok: true }; } catch (e) {
      const msg = e && e.message && /^answered \d+$/.test(e.message) ? e.message : 'network error';
      return { channel, ok: false, error: `${channel} ${msg}` };
    }
  }));
}

// Encrypts and decrypts secrets with Electron's safeStorage (DPAPI on Windows).
function secretBox(safeStorage) {
  return {
    available: () => !!(safeStorage && safeStorage.isEncryptionAvailable()),
    seal(text) {
      if (!text) return null;
      if (!this.available()) throw new Error('Secure storage is not available on this computer.');
      return safeStorage.encryptString(String(text)).toString('base64');
    },
    open(sealed) {
      if (!sealed || !this.available()) return null;
      try { return safeStorage.decryptString(Buffer.from(sealed, 'base64')); } catch { return null; }
    },
  };
}

module.exports = { validTelegram, validDiscord, sendAll, secretBox };
