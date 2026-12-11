// Small HTTP server: JSON API + the single-page UI in /web. No framework.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { ROOT } from './config.js';
import { CHECK_LIMITS } from './agent/check.js';
import { runAgent, runCheck } from './agent/index.js';
import { stateStore, watchOnce } from './agent/watch.js';
import { isSolanaAddress, pLimit, shortAddr } from './lib/util.js';
import { createCheckBot, formatCheckReply, formatWalletReply } from './notify/checkbot.js';
import { alertToTelegramHtml, watchingStartedHtml } from './notify/telegram.js';
import { renderMarkdown } from './render.js';

const CACHE_MS = 60_000;

export function startServer({ cfg, clients, llm, telegram, checkBotFetch }) {
  const store = stateStore(cfg.dataDir);
  const cache = new Map(); // wallet -> { at, report }
  const inflight = new Map(); // wallet -> Promise<report>
  const progress = new Map(); // wallet -> string[]
  const watchers = new Map(); // wallet -> { timer, intervalSec, lastRun, lastError }
  const queue = pLimit(1); // one scan at a time keeps us inside API rate limits
  let running = null; // key of the job holding the queue, so a waiting job can say what it waits for
  const describe = (key) =>
    key.startsWith('check:') ? `a check of ${shortAddr(key.split(':')[1])}`
      : key.startsWith('watch:') ? `a watch scan of ${shortAddr(key.slice(6))}`
      : `a scan of wallet ${shortAddr(key)}`;

  // One cached, de-duplicated, queued job per key (a wallet address, or "check:<mint>:<usd>").
  function runCached(key, job, { refresh = false } = {}) {
    const hit = cache.get(key);
    if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit.report);
    if (inflight.has(key)) return inflight.get(key);
    progress.set(key, [running ? `Queued: waiting for ${describe(running)} to finish` : 'Queued']);
    const log = (line) => progress.get(key)?.push(String(line).trim());
    const p = queue(async () => {
      running = key;
      try {
        return await job(log);
      } finally {
        running = null;
      }
    })
      .then((report) => {
        cache.set(key, { at: Date.now(), report });
        return report;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }
  // --- limits for a public deployment (all off by default) ---
  const LIMIT_WINDOW_MS = 10 * 60_000;
  const jobsByIp = new Map(); // ip -> start times of new jobs in the last window
  const clientIp = (req) => {
    const fwd = cfg.server.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
    return fwd || req.socket.remoteAddress || 'unknown';
  };
  /** Null when this request may go ahead; { status, error } when it would start a job over a limit. Cached or
   *  already-running results never count: only a request that would start new API calls does. */
  function admit(who, key, refresh = false) {
    const hit = cache.get(key);
    if ((!refresh && hit && Date.now() - hit.at < CACHE_MS) || inflight.has(key)) return null;
    const { maxQueue, jobsPerIpPer10Min: perIp } = cfg.server;
    if (maxQueue > 0 && inflight.size >= maxQueue) {
      return { status: 503, error: 'Sellable is busy with other checks right now. Try again in a minute.' };
    }
    if (perIp > 0) {
      const now = Date.now();
      const recent = (jobsByIp.get(who) ?? []).filter((t) => now - t < LIMIT_WINDOW_MS);
      if (recent.length >= perIp) {
        return {
          status: 429,
          error: `This public demo allows ${perIp} new checks per visitor every 10 minutes. Try again in a few minutes, or run Sellable yourself from the README.`,
        };
      }
      recent.push(now);
      jobsByIp.set(who, recent);
      if (jobsByIp.size > 5000) for (const [k, v] of jobsByIp) if (!v.some((t) => now - t < LIMIT_WINDOW_MS)) jobsByIp.delete(k);
    }
    return null;
  }
  // LLM briefs per UTC day (LLM_DAILY_LIMIT); past the cap the template writes the brief, which is always grounded.
  const llmDay = { day: '', used: 0 };
  function llmForJob() {
    const limit = cfg.llm?.dailyLimit ?? 0;
    if (!llm || !(limit > 0)) return llm;
    const day = new Date().toISOString().slice(0, 10);
    if (llmDay.day !== day) Object.assign(llmDay, { day, used: 0 });
    if (llmDay.used >= limit) return null;
    llmDay.used++;
    return llm;
  }

  const scan = (wallet, opts) => runCached(wallet, (log) => runAgent(wallet, { cfg, clients, llm: llmForJob(), log }), opts);
  const checkKey = (mint, usd) => `check:${mint}:${usd}`;
  const check = (mint, usd, opts) => runCached(checkKey(mint, usd), (log) => runCheck(mint, { usd, cfg, clients, log }), opts);

  // Watching. One watcher per wallet, however many want alerts for it, so each wallet is rescanned once per
  // interval. A watcher has subscribers: the website ("owner": alerts to the owner's TELEGRAM_BOT_TOKEN chat) and
  // Telegram chats that sent /watch to the check bot (alerts to that chat).
  // On the public demo, the website can only watch PUBLIC_WATCH_WALLETS (the owner's demo wallet), so visitors
  // can't make the server rescan any wallet around the clock or send alerts to the owner's Telegram. Anyone can
  // still /watch one wallet through the bot, within CHECK_BOT_MAX_WATCHES and at most once per interval.
  const watchAllowed = (w) => !cfg.server.publicDemo || (cfg.server.publicWatchWallets ?? []).includes(w);
  const watchFile = path.join(cfg.dataDir, 'watching.json');
  // at least 5 minutes in real use; minWatchIntervalSec exists only so tests can run ticks quickly
  const botWatchIntervalSec = Math.max(cfg.checkBot?.minWatchIntervalSec ?? 300, cfg.checkBot?.watchIntervalSec ?? 600);
  const botMaxWatches = cfg.checkBot?.maxWatches ?? 10;
  let botName = null; // the check bot's @username, once it has started

  const hasSubscribers = (wt) => wt.owner || wt.chats.size > 0;
  const intervalOf = (wt) => Math.min(wt.owner ? wt.ownerIntervalSec : Infinity, wt.chats.size ? botWatchIntervalSec : Infinity);
  const watcherOf = (wallet) => {
    if (!watchers.has(wallet)) {
      watchers.set(wallet, { owner: false, ownerIntervalSec: cfg.watch.intervalSec, chats: new Map(), intervalSec: null, timer: null, lastRun: null, lastError: null, announce: false });
    }
    return watchers.get(wallet);
  };
  /** Start, retime or stop a wallet's timer after its subscribers changed. A new watcher checks right away. */
  function reschedule(wallet) {
    const wt = watchers.get(wallet);
    if (!wt) return;
    if (!hasSubscribers(wt)) {
      clearInterval(wt.timer);
      watchers.delete(wallet);
      return;
    }
    const sec = intervalOf(wt);
    if (wt.timer && wt.intervalSec === sec) return;
    const isNew = !wt.timer;
    clearInterval(wt.timer);
    wt.intervalSec = sec;
    wt.timer = setInterval(() => watchTick(wallet), sec * 1000);
    if (isNew) watchTick(wallet); // baseline now
  }
  const chatWatch = (chatId) => [...watchers].find(([, wt]) => wt.chats.has(chatId))?.[0] ?? null;
  const botWatchCount = () => [...watchers.values()].reduce((n, wt) => n + wt.chats.size, 0);

  // Watches survive a restart (a redeploy on the server), so a watched wallet keeps being watched.
  async function saveWatches() {
    const list = [...watchers].map(([wallet, wt]) => ({
      wallet,
      owner: wt.owner,
      intervalSec: wt.ownerIntervalSec,
      chats: [...wt.chats].map(([chatId, c]) => ({ chatId, userId: c.userId })),
    }));
    try {
      await mkdir(cfg.dataDir, { recursive: true });
      await writeFile(watchFile, JSON.stringify(list, null, 2));
    } catch (err) {
      console.error(`Couldn't save the watch list: ${err.message}`);
    }
  }
  async function restoreWatches() {
    let list;
    try {
      list = JSON.parse(await readFile(watchFile, 'utf8'));
    } catch {
      return; // no saved watches yet
    }
    for (const w of list) {
      if (!isSolanaAddress(w.wallet)) continue;
      const wt = watcherOf(w.wallet);
      // files from before bot watches have no "owner" field: those were all website watches
      if ((w.owner ?? true) && watchAllowed(w.wallet)) {
        wt.owner = true;
        wt.ownerIntervalSec = Math.max(30, Number(w.intervalSec) || cfg.watch.intervalSec);
      }
      if (bot) for (const c of w.chats ?? []) if (botWatchCount() < botMaxWatches) wt.chats.set(c.chatId, { userId: c.userId });
      reschedule(w.wallet);
    }
  }

  const botAlertHtml = (wallet, html) => {
    const link = pageLink(`wallet=${wallet}`);
    return `${html}\n${link ? `<a href="${link}">Full breakdown</a> · ` : ''}/unwatch to stop`;
  };
  // A chat that blocked the bot (403) or no longer exists (400 chat not found) stops being watched.
  async function sendToChat(wallet, chatId, html) {
    try {
      await bot.sendTo(chatId, html);
    } catch (err) {
      if (err.status === 403 || (err.status === 400 && /chat not found/i.test(err.message))) {
        watchers.get(wallet)?.chats.delete(chatId);
        reschedule(wallet);
        await saveWatches();
      } else {
        console.error(`Check bot: ${err.message}`);
      }
    }
  }

  async function watchTick(wallet) {
    const wt = watchers.get(wallet);
    if (!wt) return;
    try {
      const { report, alerts } = await watchOnce({
        wallet,
        // background rescans skip the LLM brief: alerts come from snapshot diffs, not prose
        runScan: (w) => runCached(`watch:${w}`, (log) => runAgent(w, { cfg, clients, llm: null, log }), { refresh: true }),
        store,
        thresholds: cfg.watch,
      });
      wt.lastRun = new Date().toISOString();
      wt.lastError = null;
      if (telegram && wt.owner && wt.announce) {
        wt.announce = false;
        await telegram.send(watchingStartedHtml(wallet, report)).catch((err) => console.error(`Telegram: ${err.message}`));
      }
      for (const a of alerts) {
        const html = alertToTelegramHtml(a);
        if (telegram && wt.owner) await telegram.send(html).catch((err) => console.error(`Telegram: ${err.message}`));
        if (bot) for (const chatId of [...wt.chats.keys()]) await sendToChat(wallet, chatId, botAlertHtml(wallet, html));
      }
    } catch (err) {
      wt.lastError = err.message;
    }
  }

  const send = (res, status, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const wallet = url.searchParams.get('wallet')?.trim();
    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        return send(res, 200, await readFile(path.join(ROOT, 'web', 'index.html'), 'utf8'), 'text/html; charset=utf-8');
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204);
        return res.end();
      }
      if (url.pathname === '/api/health') return send(res, 200, { ok: true });
      if (url.pathname === '/api/config') {
        return send(res, 200, {
          slippageCapPct: cfg.analysis.slippageCapPct,
          maxTokens: cfg.analysis.maxTokens,
          coingeckoTier: cfg.coingecko.tier,
          hasCoingeckoKey: Boolean(cfg.coingecko.apiKey),
          llm: llm ? llm.model : null,
          checkLimits: CHECK_LIMITS,
          telegram: Boolean(telegram),
          watchIntervalSec: cfg.watch.intervalSec,
          publicDemo: Boolean(cfg.server.publicDemo),
        });
      }

      // --- before-you-buy check ---
      const mint = url.searchParams.get('mint')?.trim();
      const usd = Number(url.searchParams.get('usd'));
      const isCheck = url.pathname === '/api/check' || (mint && (url.pathname === '/api/progress' || url.pathname === '/api/report.md'));
      if (isCheck) {
        if (!isSolanaAddress(mint)) return send(res, 400, { error: 'Pass ?mint=<token address>' });
        if (!(usd >= CHECK_LIMITS.minUsd && usd <= CHECK_LIMITS.maxUsd)) {
          return send(res, 400, { error: `Pass ?usd= between ${CHECK_LIMITS.minUsd} and ${CHECK_LIMITS.maxUsd}` });
        }
        const key = checkKey(mint, usd);
        if (url.pathname === '/api/progress') return send(res, 200, { running: inflight.has(key), lines: progress.get(key) ?? [] });
        const refresh = url.pathname === '/api/check' && url.searchParams.get('refresh') === '1';
        const cached = url.pathname === '/api/report.md' ? cache.get(key)?.report : null;
        if (!cached) {
          const blocked = admit(clientIp(req), key, refresh);
          if (blocked) return send(res, blocked.status, { error: blocked.error });
        }
        if (url.pathname === '/api/check') return send(res, 200, await check(mint, usd, { refresh }));
        const report = cached ?? (await check(mint, usd));
        res.setHeader('content-disposition', `attachment; filename="sellable-check-${mint.slice(0, 8)}.md"`);
        return send(res, 200, renderMarkdown(report), 'text/markdown; charset=utf-8');
      }

      if (url.pathname.startsWith('/api/') && !isSolanaAddress(wallet)) {
        return send(res, 400, { error: 'Pass ?wallet=<Solana address>' });
      }

      if (url.pathname === '/api/scan') {
        const refresh = url.searchParams.get('refresh') === '1';
        const blocked = admit(clientIp(req), wallet, refresh);
        if (blocked) return send(res, blocked.status, { error: blocked.error });
        return send(res, 200, await scan(wallet, { refresh }));
      }
      if (url.pathname === '/api/progress') {
        return send(res, 200, { running: inflight.has(wallet), lines: progress.get(wallet) ?? [] });
      }
      if (url.pathname === '/api/report.md') {
        const cached = cache.get(wallet)?.report;
        if (!cached) {
          const blocked = admit(clientIp(req), wallet);
          if (blocked) return send(res, blocked.status, { error: blocked.error });
        }
        const report = cached ?? (await scan(wallet));
        res.setHeader('content-disposition', `attachment; filename="sellable-${wallet.slice(0, 8)}.md"`);
        return send(res, 200, renderMarkdown(report), 'text/markdown; charset=utf-8');
      }
      if (url.pathname === '/api/alerts') {
        // "watching" means the website's own watch; Telegram subscribers don't show here
        const wt = watchers.get(wallet);
        const mine = Boolean(wt?.owner);
        return send(res, 200, {
          watching: mine,
          intervalSec: mine ? wt.intervalSec : null,
          lastRun: mine ? wt.lastRun : null,
          lastError: mine ? wt.lastError : null,
          alerts: watchAllowed(wallet) ? await store.recentAlerts(wallet, 50) : [],
          watchable: watchAllowed(wallet),
          // where the page can't watch, anyone can still get this wallet's alerts from the check bot
          telegramWatchUrl: bot && botName ? `https://t.me/${botName}?start=watch_${wallet}` : null,
        });
      }
      if (url.pathname === '/api/watch' && !watchAllowed(wallet)) {
        return send(res, 403, { error: 'Watching is turned off on the public demo, since it would rescan wallets around the clock. Run Sellable yourself (see the README) to watch a wallet and get Telegram alerts.' });
      }
      if (url.pathname === '/api/watch' && req.method === 'POST') {
        const wt = watcherOf(wallet);
        if (!wt.owner) {
          wt.owner = true;
          wt.announce = true;
          wt.ownerIntervalSec = Math.max(30, Number(url.searchParams.get('interval')) || cfg.watch.intervalSec);
          // already running for Telegram subscribers: the next check is the owner's first, so say so now
          if (wt.timer && wt.lastRun && telegram) {
            wt.announce = false;
            const cached = cache.get(`watch:${wallet}`)?.report;
            telegram.send(watchingStartedHtml(wallet, cached)).catch((err) => console.error(`Telegram: ${err.message}`));
          }
        }
        reschedule(wallet);
        await saveWatches();
        return send(res, 200, { watching: true, intervalSec: wt.intervalSec });
      }
      if (url.pathname === '/api/watch' && req.method === 'DELETE') {
        const wt = watchers.get(wallet);
        if (wt) {
          wt.owner = false;
          reschedule(wallet);
        }
        await saveWatches();
        return send(res, 200, { watching: false });
      }
      return send(res, 404, { error: 'Not found' });
    } catch (err) {
      return send(res, 500, { error: err.message });
    }
  });

  // Telegram check bot: same queue, cache and limits as the website (one budget of API calls).
  const pageLink = (query) => (cfg.checkBot?.publicUrl ? `${cfg.checkBot.publicUrl}/?${query}` : null);
  const bot = createCheckBot({
    token: cfg.checkBot?.token,
    fetchImpl: checkBotFetch,
    handle: async (c, from, chatId) => {
      const who = `tg:${from.id ?? 'unknown'}`;
      if (c.cmd === 'unwatch' || c.cmd === 'watching') {
        const current = chatWatch(chatId);
        if (c.cmd === 'watching') {
          return current
            ? `You're watching <code>${current}</code>. I'll message you here when something changes. /unwatch to stop.`
            : 'You\'re not watching a wallet. Send <code>/watch &lt;wallet address&gt;</code> to get alerts here.';
        }
        if (!current) return 'You weren\'t watching a wallet.';
        watchers.get(current).chats.delete(chatId);
        reschedule(current);
        await saveWatches();
        return `Stopped watching <code>${current}</code>.`;
      }
      if (!isSolanaAddress(c.address)) throw new Error("that doesn't look like a Solana address.");
      if (c.cmd === 'watch') {
        const previous = chatWatch(chatId);
        if (previous !== c.address && botWatchCount() - (previous ? 1 : 0) >= botMaxWatches) {
          throw new Error(`this demo is already watching ${botMaxWatches} wallets for people, which is all it has room for. Run Sellable yourself (see the README) to watch any wallet.`);
        }
        const blocked = admit(who, `watch:${c.address}`);
        if (blocked) throw new Error(blocked.error);
        if (previous && previous !== c.address) {
          watchers.get(previous).chats.delete(chatId); // one wallet per person: the new one replaces it
          reschedule(previous);
        }
        const wt = watcherOf(c.address);
        wt.chats.set(chatId, { userId: from.id ?? null });
        reschedule(c.address);
        let report;
        try {
          report = await runCached(`watch:${c.address}`, (log) => runAgent(c.address, { cfg, clients, llm: null, log }));
        } catch (err) {
          wt.chats.delete(chatId); // a wallet that can't be scanned can't be watched
          reschedule(c.address);
          await saveWatches();
          throw err;
        }
        await saveWatches();
        const every = Math.round((watchers.get(c.address)?.intervalSec ?? botWatchIntervalSec) / 60);
        return [
          watchingStartedHtml(c.address, report),
          '',
          `I'll check it every ${every <= 1 ? 'minute' : `${every} minutes`} and message you here if liquidity is pulled, a top holder sells, the sellable value drops ${cfg.watch.sellableDropPct}% or more, or a new high-risk flag appears.`,
          previous && previous !== c.address ? `(That replaces <code>${previous}</code>: one wallet per person.)` : null,
          '/unwatch to stop.',
        ].filter((x) => x !== null).join('\n');
      }
      if (c.cmd === 'check') {
        if (!(c.usd >= CHECK_LIMITS.minUsd && c.usd <= CHECK_LIMITS.maxUsd)) {
          throw new Error(`pick an amount between $${CHECK_LIMITS.minUsd} and $${CHECK_LIMITS.maxUsd.toLocaleString('en-US')}.`);
        }
        const blocked = admit(who, checkKey(c.address, c.usd));
        if (blocked) throw new Error(blocked.error);
        return formatCheckReply(await check(c.address, c.usd), pageLink(`mint=${c.address}&usd=${c.usd}`));
      }
      const blocked = admit(who, c.address);
      if (blocked) throw new Error(blocked.error);
      return formatWalletReply(await scan(c.address), pageLink(`wallet=${c.address}`));
    },
  });
  if (bot) {
    bot.start().then((name) => {
      botName = name;
      console.log(`Check bot is answering${name ? ` as @${name}` : ''} on Telegram`);
    });
  }
  restoreWatches();
  server.on('close', () => {
    bot?.stop();
    for (const wt of watchers.values()) clearInterval(wt.timer);
  });

  server.listen(cfg.server.port, cfg.server.host, () => {
    console.log(`Sellable is running at http://${cfg.server.host === '0.0.0.0' ? 'localhost' : cfg.server.host}:${cfg.server.port}`);
  });
  return server;
}
