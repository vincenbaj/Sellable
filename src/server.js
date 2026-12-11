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

  // On the public demo, only the wallets in PUBLIC_WATCH_WALLETS can be watched (the owner's demo wallet), so
  // visitors can't make the server rescan any wallet around the clock or send alerts to the owner's Telegram.
  const watchAllowed = (w) => !cfg.server.publicDemo || (cfg.server.publicWatchWallets ?? []).includes(w);
  const watchFile = path.join(cfg.dataDir, 'watching.json');

  // `announce`: say on Telegram that watching started (a click on Start watching; not a restart restoring it)
  function startWatch(wallet, intervalSec, { announce = false } = {}) {
    if (watchers.has(wallet)) return watchers.get(wallet);
    const wt = { intervalSec, lastRun: null, lastError: null, timer: null, announce };
    watchers.set(wallet, wt);
    wt.timer = setInterval(() => watchTick(wallet), intervalSec * 1000);
    watchTick(wallet); // baseline now
    return wt;
  }

  // Watches survive a restart (a redeploy on the server), so a watched wallet keeps being watched.
  async function saveWatches() {
    const list = [...watchers].map(([wallet, wt]) => ({ wallet, intervalSec: wt.intervalSec }));
    try {
      await mkdir(cfg.dataDir, { recursive: true });
      await writeFile(watchFile, JSON.stringify(list, null, 2));
    } catch (err) {
      console.error(`Couldn't save the watch list: ${err.message}`);
    }
  }
  readFile(watchFile, 'utf8')
    .then((text) => {
      for (const { wallet, intervalSec } of JSON.parse(text)) {
        if (isSolanaAddress(wallet) && watchAllowed(wallet)) startWatch(wallet, Math.max(30, Number(intervalSec) || cfg.watch.intervalSec));
      }
    })
    .catch(() => {}); // no saved watches yet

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
      if (telegram && wt.announce) {
        wt.announce = false;
        await telegram.send(watchingStartedHtml(wallet, report)).catch((err) => console.error(`Telegram: ${err.message}`));
      }
      if (telegram) for (const a of alerts) await telegram.send(alertToTelegramHtml(a)).catch((err) => console.error(`Telegram: ${err.message}`));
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
        const wt = watchers.get(wallet);
        return send(res, 200, {
          watching: Boolean(wt),
          intervalSec: wt?.intervalSec ?? null,
          lastRun: wt?.lastRun ?? null,
          lastError: wt?.lastError ?? null,
          alerts: watchAllowed(wallet) ? await store.recentAlerts(wallet, 50) : [],
          watchable: watchAllowed(wallet),
        });
      }
      if (url.pathname === '/api/watch' && !watchAllowed(wallet)) {
        return send(res, 403, { error: 'Watching is turned off on the public demo, since it would rescan wallets around the clock. Run Sellable yourself (see the README) to watch a wallet and get Telegram alerts.' });
      }
      if (url.pathname === '/api/watch' && req.method === 'POST') {
        const wt = startWatch(wallet, Math.max(30, Number(url.searchParams.get('interval')) || cfg.watch.intervalSec), { announce: true });
        await saveWatches();
        return send(res, 200, { watching: true, intervalSec: wt.intervalSec });
      }
      if (url.pathname === '/api/watch' && req.method === 'DELETE') {
        const wt = watchers.get(wallet);
        if (wt) clearInterval(wt.timer);
        watchers.delete(wallet);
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
    handle: async (c, from) => {
      if (!isSolanaAddress(c.address)) throw new Error("that doesn't look like a Solana address.");
      const who = `tg:${from.id ?? 'unknown'}`;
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
  if (bot) bot.start().then((name) => console.log(`Check bot is answering${name ? ` as @${name}` : ''} on Telegram`));
  server.on('close', () => {
    bot?.stop();
    for (const wt of watchers.values()) clearInterval(wt.timer);
  });

  server.listen(cfg.server.port, cfg.server.host, () => {
    console.log(`Sellable is running at http://${cfg.server.host === '0.0.0.0' ? 'localhost' : cfg.server.host}:${cfg.server.port}`);
  });
  return server;
}
