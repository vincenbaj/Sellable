// Loads settings from .env (no dotenv dependency: Node >= 20.12 has process.loadEnvFile).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envPath = path.join(ROOT, '.env');
if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

function str(key, fallback = '') {
  const v = process.env[key];
  return v == null || v.trim() === '' ? fallback : v.trim();
}

function bool(key) {
  return ['1', 'true', 'yes', 'on'].includes(str(key).toLowerCase());
}

function num(key, fallback) {
  const v = process.env[key];
  if (v == null || v.trim() === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig() {
  const jupiterKey = str('JUPITER_API_KEY');
  const llmKey = str('LLM_API_KEY');
  const llmProvider = str('LLM_PROVIDER', llmKey ? 'anthropic' : 'none').toLowerCase();
  const publicDemo = bool('PUBLIC_DEMO');

  return {
    coingecko: {
      apiKey: str('COINGECKO_API_KEY'),
      // "pro" covers the Analyst / Lite / Pro plans (pro-api.coingecko.com). "demo" is the free Demo key.
      tier: str('COINGECKO_API_TIER', 'pro').toLowerCase(),
    },
    solana: {
      rpcUrl: str('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com'),
      rps: num('SOLANA_RPC_RPS', 5),
    },
    jupiter: {
      apiKey: jupiterKey,
      baseUrl: str('JUPITER_BASE_URL', jupiterKey ? 'https://api.jup.ag/swap/v1' : 'https://lite-api.jup.ag/swap/v1'),
      // Swap API V2 /order: the jup.ag app's engine (on-chain routes plus market makers). Needs a key; 'off' disables it.
      orderUrl: (() => {
        const v = str('JUPITER_ORDER_URL', jupiterKey ? 'https://api.jup.ag/swap/v2' : '');
        return v.toLowerCase() === 'off' ? '' : v;
      })(),
      // Free key: 1 request/s. Keyless: 0.5 request/s (per Jupiter's rate-limit docs).
      rps: num('JUPITER_RPS', jupiterKey ? 1 : 0.5),
    },
    analysis: {
      slippageCapPct: num('SLIPPAGE_CAP_PCT', 5),
      minPositionUsd: num('MIN_POSITION_USD', 5),
      maxTokens: num('MAX_TOKENS', 12),
      maxBalances: num('MAX_BALANCES', 3000), // wallets with more distinct tokens are refused (exchanges, programs, airdrop spam)
      topHolders: num('TOP_HOLDERS', 20),
      maxQuotesPerToken: num('MAX_QUOTES_PER_TOKEN', 5),
    },
    llm: {
      provider: llmProvider, // anthropic | openai | none
      apiKey: llmKey,
      model: str('LLM_MODEL', llmProvider === 'openai' ? 'gpt-4o-mini' : 'claude-haiku-5-5'),
      baseUrl: str('LLM_BASE_URL', llmProvider === 'openai' ? 'https://api.openai.com/v1' : 'https://api.anthropic.com/v1'),
      dailyLimit: num('LLM_DAILY_LIMIT', 0), // briefs written by the LLM per UTC day; 0 = no limit; after that the template writes them
    },
    // Bot people message for quick checks (/check <token> [usd], /wallet <address>). Separate from the alerts
    // bot above; run it on one machine only. PUBLIC_URL makes replies link to the full page on the website.
    checkBot: {
      token: str('TELEGRAM_CHECK_BOT_TOKEN'),
      publicUrl: str('PUBLIC_URL').replace(/\/+$/, ''),
      // /watch through the bot: how many wallets it watches for people in total, and how often (at least 5 min)
      maxWatches: num('CHECK_BOT_MAX_WATCHES', 10),
      watchIntervalSec: num('CHECK_BOT_WATCH_INTERVAL_SEC', 600),
    },
    telegram: {
      botToken: str('TELEGRAM_BOT_TOKEN'),
      chatId: str('TELEGRAM_CHAT_ID'),
    },
    watch: {
      intervalSec: num('WATCH_INTERVAL_SEC', 300),
      sellableDropPct: num('ALERT_SELLABLE_DROP_PCT', 20),
      liquidityDropPct: num('ALERT_LIQUIDITY_DROP_PCT', 30),
      holderSellPct: num('ALERT_HOLDER_SELL_PCT', 10),
    },
    server: {
      port: num('PORT', 8787),
      host: str('HOST', '127.0.0.1'),
      // Public demo: watching is off (it would rescan strangers' wallets and alert your Telegram),
      // and each visitor gets a limited number of new scans/checks. 0 = no limit.
      publicDemo,
      // wallets that can still be watched on the public demo (yours), comma-separated
      publicWatchWallets: str('PUBLIC_WATCH_WALLETS').split(',').map((w) => w.trim()).filter(Boolean),
      jobsPerIpPer10Min: num('JOBS_PER_IP_PER_10_MIN', publicDemo ? 10 : 0),
      maxQueue: num('MAX_QUEUE', publicDemo ? 6 : 0),
      trustProxy: bool('TRUST_PROXY'), // read the visitor's IP from X-Forwarded-For (set when behind Caddy/nginx)
    },
    dataDir: path.resolve(ROOT, str('DATA_DIR', 'data')),
  };
}
