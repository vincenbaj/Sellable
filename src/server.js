// Small HTTP server: JSON API + the single-page UI in /web. No framework.
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { ROOT } from './config.js';
import { runAgent } from './agent/index.js';
import { stateStore, watchOnce } from './agent/watch.js';
import { isSolanaAddress, pLimit } from './lib/util.js';
import { alertToTelegramHtml } from './notify/telegram.js';
import { renderMarkdown } from './render.js';

const CACHE_MS = 60_000;

export function startServer({ cfg, clients, llm, telegram }) {
  const store = stateStore(cfg.dataDir);
  const cache = new Map(); // wallet -> { at, report }
  const inflight = new Map(); // wallet -> Promise<report>
  const progress = new Map(); // wallet -> string[]
  const watchers = new Map(); // wallet -> { timer, intervalSec, lastRun, lastError }
  const queue = pLimit(1); // one scan at a time keeps us inside API rate limits

  function scan(wallet, { refresh = false } = {}) {
    const hit = cache.get(wallet);
    if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit.report);
    if (inflight.has(wallet)) return inflight.get(wallet);
    progress.set(wallet, ['Queued']);
    const log = (line) => progress.get(wallet)?.push(String(line).trim());
    const p = queue(() => runAgent(wallet, { cfg, clients, llm, log }))
      .then((report) => {
        cache.set(wallet, { at: Date.now(), report });
        return report;
      })
      .finally(() => inflight.delete(wallet));
    inflight.set(wallet, p);
    return p;
  }

  async function watchTick(wallet) {
    const wt = watchers.get(wallet);
    if (!wt) return;
    try {
      const { alerts } = await watchOnce({
        wallet,
        runScan: (w) => scan(w, { refresh: true }),
        store,
        thresholds: cfg.watch,
      });
      wt.lastRun = new Date().toISOString();
      wt.lastError = null;
      if (telegram) for (const a of alerts) await telegram.send(alertToTelegramHtml(a)).catch(() => {});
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
          telegram: Boolean(telegram),
          watchIntervalSec: cfg.watch.intervalSec,
        });
      }

      if (url.pathname.startsWith('/api/') && !isSolanaAddress(wallet)) {
        return send(res, 400, { error: 'Pass ?wallet=<Solana address>' });
      }

      if (url.pathname === '/api/scan') {
        const report = await scan(wallet, { refresh: url.searchParams.get('refresh') === '1' });
        return send(res, 200, report);
      }
      if (url.pathname === '/api/progress') {
        return send(res, 200, { running: inflight.has(wallet), lines: progress.get(wallet) ?? [] });
      }
      if (url.pathname === '/api/report.md') {
        const report = cache.get(wallet)?.report ?? (await scan(wallet));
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
          alerts: await store.recentAlerts(wallet, 50),
        });
      }
      if (url.pathname === '/api/watch' && req.method === 'POST') {
        if (!watchers.has(wallet)) {
          const intervalSec = Math.max(30, Number(url.searchParams.get('interval')) || cfg.watch.intervalSec);
          const wt = { intervalSec, lastRun: null, lastError: null, timer: null };
          watchers.set(wallet, wt);
          wt.timer = setInterval(() => watchTick(wallet), intervalSec * 1000);
          watchTick(wallet); // baseline now
        }
        return send(res, 200, { watching: true, intervalSec: watchers.get(wallet).intervalSec });
      }
      if (url.pathname === '/api/watch' && req.method === 'DELETE') {
        const wt = watchers.get(wallet);
        if (wt) clearInterval(wt.timer);
        watchers.delete(wallet);
        return send(res, 200, { watching: false });
      }
      return send(res, 404, { error: 'Not found' });
    } catch (err) {
      return send(res, 500, { error: err.message });
    }
  });

  server.listen(cfg.server.port, cfg.server.host, () => {
    console.log(`Sellable is running at http://${cfg.server.host === '0.0.0.0' ? 'localhost' : cfg.server.host}:${cfg.server.port}`);
  });
  return server;
}
