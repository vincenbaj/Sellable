// Telegram bot for quick answers: "/check <token> [usd]" before you buy, "/wallet <address>" for a whole wallet,
// "/watch <wallet>" for alerts in this chat when the wallet's sellable value or risks change.
// Long-polls the Bot API (no webhook, no open port). The server runs the checks through its own queue,
// cache and rate limits, so the bot and the website share one budget of API calls.
import { fetchJson } from '../lib/http.js';
import { fmtPct, fmtSharePct, fmtUsd, isSolanaAddress, shortAddr } from '../lib/util.js';
import { escapeHtml as esc } from './telegram.js';

export const DEFAULT_CHECK_USD = 100;

const COMMANDS = [
  { command: 'check', description: 'Before you buy: /check <token> [usd]' },
  { command: 'wallet', description: 'What a wallet could sell for: /wallet <address>' },
  { command: 'watch', description: 'Alerts here when a wallet gets harder to sell: /watch <address>' },
  { command: 'unwatch', description: 'Stop alerts' },
  { command: 'help', description: 'How to use this bot' },
];

export const HELP_HTML = [
  '<b>Sellable</b> shows what a Solana token is really worth if you sell it, using live Jupiter quotes and CoinGecko onchain data.',
  '',
  '<b>/check</b> &lt;token address&gt; [usd]: before you buy, what that many dollars of it would get you back (default $100)',
  '<b>/wallet</b> &lt;wallet address&gt;: what a whole wallet could actually be sold for',
  '<b>/watch</b> &lt;wallet address&gt;: alerts here when liquidity is pulled, a top holder sells or the sellable value drops (one wallet per person; /unwatch to stop)',
  'Or just paste a token address.',
  '',
  '<i>Read-only: nothing is bought or signed. Not financial advice.</i>',
].join('\n');

/** Text of a message → { cmd: 'check' | 'wallet' | 'watch' | 'watching' | 'unwatch' | 'help' | 'usage' | 'unknown', ... }
 *  or null to ignore. "/start watch_<wallet>" is what a t.me/<bot>?start=watch_<wallet> link sends. */
export function parseCommand(text) {
  const parts = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const [first, ...rest] = parts;
  if (!first.startsWith('/')) {
    // a pasted address on its own (or with an amount) is a check; anything else gets the help text
    return isSolanaAddress(first) ? withUsd({ cmd: 'check', address: first }, rest[0]) : { cmd: 'help' };
  }
  const cmd = first.slice(1).split('@')[0].toLowerCase(); // "/check@SellableBot" in groups
  if (cmd === 'start' && /^watch_/.test(rest[0] ?? '')) return { cmd: 'watch', address: rest[0].slice('watch_'.length) };
  if (cmd === 'start' || cmd === 'help') return { cmd: 'help' };
  if (cmd === 'watch') return rest[0] ? { cmd: 'watch', address: rest[0] } : { cmd: 'watching' };
  if (cmd === 'unwatch') return { cmd: 'unwatch' };
  if (cmd === 'check') return rest[0] ? withUsd({ cmd: 'check', address: rest[0] }, rest[1]) : { cmd: 'usage', of: 'check' };
  if (cmd === 'wallet') return rest[0] ? { cmd: 'wallet', address: rest[0] } : { cmd: 'usage', of: 'wallet' };
  return { cmd: 'unknown' };
}

function withUsd(c, arg) {
  if (arg === undefined) return { ...c, usd: DEFAULT_CHECK_USD };
  const usd = Number(String(arg).replace(/[$,]/g, ''));
  return { ...c, usd };
}

export const USAGE_HTML = {
  check: 'Send a token address, optionally with an amount in dollars:\n<code>/check 7uvLyn87LSxW2GdwdEeiwmSJwQLVrcVyo7SRVcLbbtGc 500</code>',
  wallet: 'Send a wallet address:\n<code>/wallet DCUkLEpMciXZXTpsSDUZ637woz2KoJsfrQ3iaBrBYFkv</code>',
};

const FOOTER = '<i>Live Jupiter quotes, CoinGecko onchain data. Read-only. Not financial advice.</i>';
const warnings = (flags) => (flags ?? []).filter((f) => f.severity === 'high' || f.severity === 'medium');

/** One check report → a short Telegram message. */
export function formatCheckReply(r, link) {
  const t = r.tokens[0];
  const c = r.check;
  const cap = r.settings.slippageCapPct;
  const lines = [`<b>${esc(t.symbol)}</b>: what ${fmtUsd(c.spendUsd)} would get you back`, ''];
  if (t.sellableUsd == null || !(r.totals.fullExitUsd > 0)) {
    lines.push('Jupiter found <b>no route to sell it back</b> for USDC.');
  } else {
    lines.push(`Back if you sold straight away: <b>${fmtUsd(r.totals.fullExitUsd)}</b> (${fmtPct(c.roundTripLossPct, 1)} round-trip loss)`);
    if (c.entryLossPct != null) lines.push(`Lost on the way in (vs the CoinGecko price): ${fmtPct(c.entryLossPct, 1)}`);
    lines.push(`Sells back within ${cap}% slippage: <b>${fmtUsd(r.totals.sellableUsd)}</b>`);
  }
  const w = warnings(t.flags);
  if (w.length) {
    lines.push('', `Warnings: ${w.slice(0, 4).map((f) => esc(f.title)).join(', ')}`);
    lines.push(esc(w[0].detail));
  } else {
    lines.push('', 'No major warnings at this size.');
  }
  const more = [];
  if (link) more.push(`<a href="${esc(link)}">Full breakdown with every source</a>`);
  if (r.links?.jupiter && t.exitPlan?.kind !== 'no-route') more.push(`<a href="${esc(r.links.jupiter)}">Compare on Jupiter</a>`);
  if (more.length) lines.push('', more.join(' · '));
  lines.push(FOOTER);
  return lines.join('\n');
}

/** One wallet report → a short Telegram message. */
export function formatWalletReply(r, link) {
  const cap = r.settings.slippageCapPct;
  const tot = r.totals;
  const lines = [`<b>Wallet ${esc(shortAddr(r.wallet))}</b>`, ''];
  if (!r.tokens.length) {
    lines.push('No positions large enough to measure.');
  } else {
    lines.push(`Your wallet says: ${fmtUsd(tot.markUsd)}`);
    lines.push(`Sellable within ${cap}% slippage: <b>${fmtUsd(tot.sellableUsd)}</b>${tot.haircutPct >= 2 ? ` (${fmtPct(tot.haircutPct, 0)} less)` : ''}`);
    lines.push(`Selling everything at once: ${fmtUsd(tot.fullExitUsd)}`);
    const worst = r.tokens.filter((t) => t.markUsd > 0 && (t.sellableUsd ?? 0) < t.markUsd * 0.95).slice(0, 3);
    if (worst.length) {
      lines.push('', 'Hardest to sell:');
      for (const t of worst) {
        const noRoute = t.sellableSharePct == null || (t.flags ?? []).some((f) => f.code === 'NO_ROUTE');
        const share = noRoute ? 'no sell route' : `${fmtSharePct(t.sellableSharePct)} sellable`;
        lines.push(`• ${esc(t.symbol)}: ${fmtUsd(t.sellableUsd ?? 0)} of ${fmtUsd(t.markUsd)} (${share})`);
      }
    }
  }
  if (link) lines.push('', `<a href="${esc(link)}">Full breakdown with every source</a>`);
  lines.push(FOOTER);
  return lines.join('\n');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Long-polling bot. `handle({ cmd, address, usd }, from)` runs a check or scan and returns the reply HTML
 * (it may throw an Error whose message is shown to the user).
 */
export function createCheckBot({ token, handle, fetchImpl, log = console.log, pollTimeoutSec = 50 }) {
  if (!token) return null;
  const api = (method, body, timeoutMs = 20_000) =>
    fetchJson(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', body, retries: 1, timeoutMs, fetchImpl });
  let offset = 0;
  let stopped = false;

  const send = (chatId, html, replyTo) =>
    api('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true, ...(replyTo ? { reply_to_message_id: replyTo } : {}) });
  const edit = (chatId, messageId, html) =>
    api('editMessageText', { chat_id: chatId, message_id: messageId, text: html, parse_mode: 'HTML', disable_web_page_preview: true });

  async function onMessage(msg) {
    const parsed = parseCommand(msg.text);
    if (!parsed) return;
    const chatId = msg.chat.id;
    if (parsed.cmd === 'help') return send(chatId, HELP_HTML);
    if (parsed.cmd === 'usage') return send(chatId, USAGE_HTML[parsed.of], msg.message_id);
    if (parsed.cmd === 'unknown') return send(chatId, `I don't know that command.\n\n${HELP_HTML}`, msg.message_id);
    if (parsed.cmd === 'watching' || parsed.cmd === 'unwatch') {
      // quick answers: no scan, no placeholder
      const html = await handle(parsed, msg.from ?? {}, chatId).catch((err) => `Couldn't do that: ${esc(err.message)}`);
      return send(chatId, html, msg.message_id);
    }

    const what = parsed.cmd === 'check' ? `${esc(shortAddr(parsed.address))} at ${fmtUsd(parsed.usd)}` : `wallet ${esc(shortAddr(parsed.address))}`;
    const wait = parsed.cmd === 'check' ? '10–30 seconds' : 'up to a minute';
    const doing = parsed.cmd === 'watch' ? `Starting to watch ${what}: first, a live check` : `Checking ${what} with live quotes`;
    const placeholder = await send(chatId, `${doing}. This takes ${wait}…`, msg.message_id);
    const placeholderId = placeholder?.result?.message_id;
    let html;
    try {
      html = await handle(parsed, msg.from ?? {}, chatId);
    } catch (err) {
      html = `Couldn't ${parsed.cmd === 'watch' ? 'watch' : 'check'} that: ${esc(err.message)}`;
    }
    if (placeholderId) await edit(chatId, placeholderId, html).catch(() => send(chatId, html, msg.message_id));
    else await send(chatId, html, msg.message_id);
  }

  async function loop() {
    let warnedConflict = false;
    while (!stopped) {
      let updates;
      try {
        const res = await api('getUpdates', { offset, timeout: pollTimeoutSec, allowed_updates: ['message'] }, (pollTimeoutSec + 15) * 1000);
        updates = res?.result ?? [];
      } catch (err) {
        if (stopped) break;
        if (err.status === 409 && !warnedConflict) {
          // another copy of Sellable is polling the same bot (for example on your laptop and on the server)
          log('Check bot: another program is already reading this bot. Use TELEGRAM_CHECK_BOT_TOKEN on one machine only.');
          warnedConflict = true;
        } else if (err.status !== 409) {
          log(`Check bot: ${err.message}`);
        }
        await sleep(err.status === 409 ? 30_000 : 5_000);
        continue;
      }
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message?.text) onMessage(u.message).catch((err) => log(`Check bot: ${err.message}`));
      }
    }
  }

  return {
    async start() {
      const me = await api('getMe', {}).catch(() => null);
      await api('setMyCommands', { commands: COMMANDS }).catch(() => {});
      loop();
      return me?.result?.username ?? null;
    },
    stop() {
      stopped = true;
    },
    /** Message any chat that has talked to the bot (alerts for /watch). Throws on 403 when the user blocked it. */
    sendTo(chatId, html) {
      return send(chatId, html);
    },
  };
}
