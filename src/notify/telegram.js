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

/** The message sent when a watch starts, so you know alerts will reach this chat. */
export function watchingStartedHtml(wallet, report) {
  const fact = (id) => report?.facts?.find((f) => f.id === id)?.display;
  const sellable = fact(report?.walletFactIds?.sellable);
  const mark = fact(report?.walletFactIds?.mark);
  return `👀 Sellable is watching <code>${escapeHtml(wallet)}</code>${sellable ? `\nSellable now: ${escapeHtml(sellable)} of ${escapeHtml(mark ?? '?')}` : ''}`;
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
