// Telegram Bot API, plain fetch.
import { fetchJson } from '../lib/http.js';

export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function createTelegram({ botToken, chatId } = {}) {
  if (!botToken || !chatId) return null;
  return {
    async send(html) {
      return fetchJson(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        body: { chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true },
        retries: 2,
      });
    },
  };
}

export function alertToTelegramHtml(alert) {
  const icon = alert.severity === 'high' ? '🚨' : alert.severity === 'medium' ? '⚠️' : 'ℹ️';
  const links = (alert.links ?? []).map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`).join(' · ');
  return [
    `${icon} <b>${escapeHtml(alert.title)}</b>`,
    escapeHtml(alert.message),
    links,
    '<i>Data: CoinGecko / GeckoTerminal · Quotes: Jupiter</i>',
  ]
    .filter(Boolean)
    .join('\n');
}
