#!/usr/bin/env node
import dns from 'node:dns';
import net from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from './config.js';
import { createClients, createLlm, runAgent, runCheck } from './agent/index.js';
import { stateStore, watchOnce } from './agent/watch.js';
import { isSolanaAddress, sleep } from './lib/util.js';
import { fetchJson } from './lib/http.js';
import { alertToTelegramHtml, createTelegram, watchingStartedHtml } from './notify/telegram.js';
import { renderMarkdown, renderTerminal } from './render.js';
import { startServer } from './server.js';
import { USDC, WSOL } from './sources/solana.js';

// Networking defaults for servers far from an API. Node gives each address only 250 ms to connect before trying
// the next one, then fails with ETIMEDOUT; from the Singapore demo server, Telegram often takes longer, so alerts
// failed while curl got through. Prefer IPv4 (every API Sellable calls has it; many servers have a broken IPv6
// route) and give each attempt 2.5 s.
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamilyAttemptTimeout(2500);

const HELP = `
Sellable: what your Solana tokens are really worth if you sell.

Usage
  node src/cli.js doctor                 Check keys and connectivity
  node src/cli.js scan <wallet>          Analyse a wallet once
      --facts                            Also list every figure with its source
      --json                             Print the full JSON report
      --no-llm                           Skip the LLM; use the template brief
      --cap <pct>                        Slippage cap (default from .env, 5)
      --min <usd>                        Smallest position to analyse (default from .env, 5)
  node src/cli.js check <token> --usd 500
                                         Before you buy: what you'd get back selling straight away
  node src/cli.js watch <wallet>         Rescan on an interval and alert on changes
      --interval <sec>                   Default from .env (300)
  node src/cli.js serve                  Web UI + JSON API (http://127.0.0.1:8787)
      --port <n>

Reports are saved to data/reports/ as Markdown and JSON.
`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    facts: { type: 'boolean' },
    json: { type: 'boolean' },
    'no-llm': { type: 'boolean' },
    cap: { type: 'string' },
    min: { type: 'string' },
    usd: { type: 'string' },
    interval: { type: 'string' },
    port: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});

const [cmd, wallet] = positionals;
const cfg = loadConfig();
if (values.cap) cfg.analysis.slippageCapPct = Number(values.cap);
if (values.min) cfg.analysis.minPositionUsd = Number(values.min);
if (values.port) cfg.server.port = Number(values.port);
if (values.interval) cfg.watch.intervalSec = Number(values.interval);

const log = (line) => process.stderr.write(`\x1b[2m${line}\x1b[0m\n`);

function requireSetup({ needWallet = true } = {}) {
  if (!cfg.coingecko.apiKey) {
    console.error('Missing COINGECKO_API_KEY. Copy .env.example to .env and add your key (see README).');
    process.exit(1);
  }
  if (needWallet && !isSolanaAddress(wallet)) {
    console.error(`Pass a Solana wallet address, e.g. node src/cli.js ${cmd} <wallet>`);
    process.exit(1);
  }
}

async function saveReport(report) {
  const dir = path.join(cfg.dataDir, 'reports');
  await mkdir(dir, { recursive: true });
  const stamp = report.generatedAt.replace(/[:.]/g, '-');
  const name = report.kind === 'check' ? `check-${report.mint.slice(0, 8)}-${report.check.spendUsd}usd` : report.wallet.slice(0, 8);
  const base = path.join(dir, `${name}-${stamp}`);
  await writeFile(`${base}.md`, renderMarkdown(report));
  await writeFile(`${base}.json`, JSON.stringify(report, null, 2));
  return `${base}.md`;
}

async function doctor() {
  const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
  const bad = (m) => {
    process.exitCode = 1; // so scripts (deploy/setup.sh) can stop on a failed check
    console.log(`  \x1b[31m✗\x1b[0m ${m}`);
  };
  const info = (m) => console.log(`  \x1b[2m•\x1b[0m ${m}`);
  console.log('Sellable doctor\n');
  const [major, minor] = process.versions.node.split('.').map(Number);
  major > 20 || (major === 20 && minor >= 12) ? ok(`Node ${process.versions.node}`) : bad(`Node ${process.versions.node}: need 20.12 or newer`);

  const clients = createClients(cfg);
  if (!cfg.coingecko.apiKey) bad('COINGECKO_API_KEY is not set');
  else {
    try {
      await clients.coingecko.ping();
      const prices = await clients.coingecko.tokenPrices([WSOL]);
      ok(`CoinGecko ${cfg.coingecko.tier} key works (SOL onchain price $${prices.get(WSOL)?.priceUsd?.toFixed(2) ?? '?'})`);
      if (cfg.coingecko.tier === 'demo') info('Demo key: top holders are disabled. Use the free hackathon Analyst key for full features.');
    } catch (err) {
      bad(`CoinGecko: ${err.message}`);
    }
  }
  try {
    ok(`Solana RPC ${new URL(cfg.solana.rpcUrl).host} (slot ${await clients.solana.getSlot()})`);
  } catch (err) {
    bad(`Solana RPC: ${err.message}`);
  }
  try {
    const q = await clients.jupiter.quote({ inputMint: WSOL, outputMint: USDC, amount: '100000000' });
    const st = clients.jupiter.status();
    const via = q.endpoint ? q.endpoint.replace(/^GET /, '').split('?')[0] : new URL(cfg.jupiter.baseUrl).host;
    q.routed ? ok(`Jupiter quote 0.1 SOL → ${q.outUsd.toFixed(2)} USDC via ${via}${q.router ? ` (router: ${q.router})` : ''}`) : bad(`Jupiter: no route (${q.reason})`);
    if (st.orderOff) info(`Jupiter Swap API V2 (/order) isn't available to this key (${st.orderOff}), so quotes use /swap/v1/quote: on-chain routes only, which can undercount very large sales.`);
    if (!cfg.jupiter.apiKey) info('No JUPITER_API_KEY: using the rate-limited lite endpoint with on-chain routes only. A free key from portal.jup.ag also turns on the jup.ag app\'s engine (market makers included).');
  } catch (err) {
    bad(`Jupiter: ${err.message}`);
  }
  const llm = createLlm(cfg);
  if (llm) {
    try {
      const t = await llm.complete({ system: 'Reply with the single word OK.', user: 'ping', maxTokens: 1000 });
      ok(`LLM ${cfg.llm.provider}/${llm.model} responded (${t.slice(0, 20) || 'empty reply'})`);
    } catch (err) {
      bad(`LLM: ${err.message}`);
    }
  } else info('No LLM key: briefs use the built-in template (still fully grounded).');
  const tg = createTelegram(cfg.telegram);
  if (tg) {
    try {
      await tg.send('✅ Sellable test message: alerts will arrive here.');
      ok('Telegram test message sent');
    } catch (err) {
      bad(`Telegram: ${err.message}`);
    }
  } else info('No Telegram bot configured: alerts print to the console and data/alerts.jsonl.');

  if (cfg.checkBot.token) {
    try {
      const me = await fetchJson(`https://api.telegram.org/bot${cfg.checkBot.token}/getMe`, { retries: 1 });
      ok(`Check bot @${me?.result?.username} ready: it answers while \`npm start\` runs`);
      if (!cfg.checkBot.publicUrl) info('Set PUBLIC_URL (for example http://your-server-ip) so bot replies link to the full page.');
    } catch (err) {
      bad(`Check bot (TELEGRAM_CHECK_BOT_TOKEN): ${err.message}`);
    }
  }
}

async function main() {
  if (values.help || !cmd) {
    console.log(HELP);
    return;
  }
  if (cmd === 'doctor') return doctor();

  const llm = values['no-llm'] ? null : createLlm(cfg);

  if (cmd === 'scan') {
    requireSetup();
    const clients = createClients(cfg);
    const report = await runAgent(wallet, { cfg, clients, llm, log });
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(renderTerminal(report, { showFacts: values.facts }));
    const file = await saveReport(report);
    console.log(`\n  Report with every fact and source: ${path.relative(process.cwd(), file)}`);
    return;
  }

  if (cmd === 'check') {
    if (!cfg.coingecko.apiKey) {
      console.error('Missing COINGECKO_API_KEY. Copy .env.example to .env and add your key (see README).');
      process.exit(1);
    }
    const mint = wallet; // first positional: the token address
    const usd = Number(values.usd ?? 100);
    if (!isSolanaAddress(mint)) {
      console.error('Pass a token address, e.g. node src/cli.js check <token> --usd 500');
      process.exit(1);
    }
    const report = await runCheck(mint, { usd, cfg, clients: createClients(cfg), log });
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(renderTerminal(report, { showFacts: values.facts }));
    const file = await saveReport(report);
    console.log(`\n  Report with every fact and source: ${path.relative(process.cwd(), file)}`);
    return;
  }

  if (cmd === 'watch') {
    requireSetup();
    const clients = createClients(cfg);
    const store = stateStore(cfg.dataDir);
    const telegram = createTelegram(cfg.telegram);
    const every = Math.max(30, cfg.watch.intervalSec);
    let stop = false;
    process.on('SIGINT', () => {
      stop = true;
      console.log('\nStopping after this cycle.');
      process.exit(0);
    });
    console.log(`Watching ${wallet} every ${every}s. Ctrl+C to stop.`);
    while (!stop) {
      try {
        const { report, alerts, first } = await watchOnce({
          wallet,
          runScan: (w) => runAgent(w, { cfg, clients, llm: null, log }),
          store,
          thresholds: cfg.watch,
        });
        const t = new Date().toISOString().slice(11, 19);
        if (first) {
          console.log(renderTerminal(report));
          console.log(`\n[${t}] Baseline saved. Alerts fire on: sellable value −${cfg.watch.sellableDropPct}%, liquidity −${cfg.watch.liquidityDropPct}%, a top holder selling ≥${cfg.watch.holderSellPct}%, new high-risk flags.`);
          if (telegram) {
            await telegram
              .send(watchingStartedHtml(wallet, report))
              .catch((e) => log(`Telegram: ${e.message}`));
          }
        } else if (!alerts.length) {
          console.log(`[${t}] No changes worth an alert. Sellable ${report.totals.sellableUsd.toFixed(2)} USD.`);
        }
        for (const a of alerts) {
          console.log(`[${t}] ${a.severity.toUpperCase()} ${a.title}\n         ${a.message}`);
          if (telegram) await telegram.send(alertToTelegramHtml(a)).catch((e) => log(`Telegram: ${e.message}`));
        }
      } catch (err) {
        console.error(`Watch cycle failed: ${err.message}`);
      }
      await sleep(every * 1000);
    }
    return;
  }

  if (cmd === 'serve') {
    if (!cfg.coingecko.apiKey) console.warn('Warning: COINGECKO_API_KEY is not set; scans will fail until you add it to .env.');
    startServer({ cfg, clients: createClients(cfg), llm, telegram: createTelegram(cfg.telegram) });
    return;
  }

  console.log(HELP);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
