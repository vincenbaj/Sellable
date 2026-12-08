// CoinGecko API (onchain / GeckoTerminal endpoints) for Solana tokens.
// Docs: https://docs.coingecko.com/reference/endpoint-overview
import { fetchJson, getLimiter } from '../lib/http.js';
import { chunk, toNum } from '../lib/util.js';

export const NETWORK = 'solana';
export const gtTokenUrl = (mint) => `https://www.geckoterminal.com/${NETWORK}/tokens/${mint}`;
export const gtPoolUrl = (pool) => `https://www.geckoterminal.com/${NETWORK}/pools/${pool}`;

export const ATTRIBUTION = {
  coingecko: { text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com' },
  geckoterminal: { text: 'On-chain data provided by GeckoTerminal', url: 'https://www.geckoterminal.com' },
  api: { text: 'Powered by CoinGecko API', url: 'https://www.coingecko.com/en/api/' },
};

export function createCoinGecko({ apiKey, tier = 'pro', fetchImpl } = {}) {
  const demo = tier === 'demo';
  const base = demo ? 'https://api.coingecko.com/api/v3' : 'https://pro-api.coingecko.com/api/v3';
  const headerName = demo ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key';
  // Analyst plan: 500 calls/min. Stay a little under it. Demo keys are much tighter.
  const limiter = getLimiter('coingecko', demo ? 0.4 : 7);
  const cache = new Map();
  const TTL_MS = 30_000; // CoinGecko caches onchain data ~30s on paid plans; no point asking faster.

  async function get(pathname, params = {}) {
    const qs = new URLSearchParams(
      Object.entries(params)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => [k, String(v)]),
    ).toString();
    const endpoint = qs ? `${pathname}?${qs}` : pathname;
    const hit = cache.get(endpoint);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    const json = await fetchJson(base + endpoint, {
      headers: apiKey ? { [headerName]: apiKey } : {},
      limiter,
      fetchImpl,
    });
    const value = { json, endpoint: `GET /api/v3${endpoint}`, fetchedAt: new Date().toISOString() };
    cache.set(endpoint, { at: Date.now(), value });
    return value;
  }

  return {
    tier,
    supportsHolders: !demo, // top_holders needs Analyst plan or above

    async ping() {
      return (await get('/ping')).json;
    },

    /** Batch USD prices (+ 24h volume, 24h change, token-side reserve) for many mints. */
    async tokenPrices(mints) {
      const out = new Map();
      for (const group of chunk([...new Set(mints)], demo ? 30 : 100)) {
        const r = await get(`/onchain/simple/networks/${NETWORK}/token_price/${group.join(',')}`, {
          include_24hr_vol: true,
          include_24hr_price_change: true,
          include_total_reserve_in_usd: true,
        });
        for (const [mint, v] of parseTokenPrices(r.json, group)) {
          out.set(mint, { ...v, endpoint: r.endpoint, fetchedAt: r.fetchedAt });
        }
      }
      return out;
    },

    /** Token market data plus its top pools with pool composition (token-side vs other-side liquidity). */
    async token(mint) {
      const r = await get(`/onchain/networks/${NETWORK}/tokens/${mint}`, { include: 'top_pools', include_composition: true });
      return { data: parseToken(r.json, mint), endpoint: r.endpoint, fetchedAt: r.fetchedAt };
    },

    /** Up to 20 pools that trade this token. */
    async pools(mint) {
      const r = await get(`/onchain/networks/${NETWORK}/tokens/${mint}/pools`, { include: 'dex' });
      return { data: parsePools(r.json, mint), endpoint: r.endpoint, fetchedAt: r.fetchedAt };
    },

    /** GT score, holder distribution, mint/freeze authority, honeypot flag. */
    async tokenInfo(mint) {
      const r = await get(`/onchain/networks/${NETWORK}/tokens/${mint}/info`);
      return { data: parseTokenInfo(r.json), endpoint: r.endpoint, fetchedAt: r.fetchedAt };
    },

    /** Top holders (Solana max 40). */
    async topHolders(mint, holders = 20) {
      if (demo) throw new Error('top_holders needs a CoinGecko Analyst plan or above');
      const r = await get(`/onchain/networks/${NETWORK}/tokens/${mint}/top_holders`, { holders: Math.min(40, holders) });
      return { data: parseTopHolders(r.json), endpoint: r.endpoint, fetchedAt: r.fetchedAt };
    },
  };
}

// ---------- parsers (exported for tests) ----------

const pickByAddress = (obj, address) => (obj ? obj[address] ?? obj[address.toLowerCase()] : undefined);

export function parseTokenPrices(json, mints) {
  const a = json?.data?.attributes ?? {};
  const out = new Map();
  for (const mint of mints) {
    const priceUsd = toNum(pickByAddress(a.token_prices, mint));
    if (priceUsd == null) continue;
    out.set(mint, {
      priceUsd,
      volume24hUsd: toNum(pickByAddress(a.h24_volume_usd, mint)),
      change24hPct: toNum(pickByAddress(a.h24_price_change_percentage, mint)),
      totalReserveUsd: toNum(pickByAddress(a.total_reserve_in_usd, mint)),
    });
  }
  return out;
}

export function parsePool(p, mint) {
  const a = p?.attributes ?? {};
  const rel = p?.relationships ?? {};
  const self = `${NETWORK}_${mint}`;
  const baseId = rel.base_token?.data?.id;
  const quoteId = rel.quote_token?.data?.id;
  const side = quoteId === self && baseId !== self ? 'quote' : 'base';
  const other = side === 'base' ? 'quote' : 'base';
  const reserveUsd = toNum(a.reserve_in_usd);
  const tokenLiq = toNum(a[`${side}_token_liquidity_usd`]);
  const otherLiq = toNum(a[`${other}_token_liquidity_usd`]);
  const compositionReported = tokenLiq != null && otherLiq != null;
  return {
    address: a.address ?? String(p?.id ?? '').replace(`${NETWORK}_`, ''),
    name: a.name ?? null,
    dex: rel.dex?.data?.id ?? null,
    createdAt: a.pool_created_at ?? null,
    reserveUsd,
    tokenSide: side,
    tokenLiquidityUsd: compositionReported ? tokenLiq : reserveUsd != null ? reserveUsd / 2 : null,
    otherLiquidityUsd: compositionReported ? otherLiq : reserveUsd != null ? reserveUsd / 2 : null,
    compositionReported,
    volume24hUsd: toNum(a.volume_usd?.h24),
    priceChange1hPct: toNum(a.price_change_percentage?.h1),
    priceChange24hPct: toNum(a.price_change_percentage?.h24),
    txns24h: a.transactions?.h24 ?? null,
  };
}

export function parsePools(json, mint) {
  const pools = (json?.data ?? []).map((p) => parsePool(p, mint));
  pools.sort((x, y) => (y.reserveUsd ?? 0) - (x.reserveUsd ?? 0));
  return pools;
}

export function parseToken(json, mint) {
  const a = json?.data?.attributes ?? {};
  const pools = (json?.included ?? []).filter((x) => x?.type === 'pool').map((p) => parsePool(p, mint));
  pools.sort((x, y) => (y.reserveUsd ?? 0) - (x.reserveUsd ?? 0));
  return {
    mint,
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    decimals: a.decimals ?? null,
    imageUrl: a.image_url ?? null,
    coingeckoCoinId: a.coingecko_coin_id ?? null,
    priceUsd: toNum(a.price_usd),
    totalReserveUsd: toNum(a.total_reserve_in_usd), // requested token's side only, across all its pools
    volume24hUsd: toNum(a.volume_usd?.h24),
    marketCapUsd: toNum(a.market_cap_usd),
    fdvUsd: toNum(a.fdv_usd),
    launchpad: a.launchpad_details ?? null,
    topPools: pools,
  };
}

export function parseTokenInfo(json) {
  const a = json?.data?.attributes ?? {};
  const dist = a.holders?.distribution_percentage ?? {};
  return {
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    imageUrl: a.image_url ?? null,
    gtScore: toNum(a.gt_score),
    gtScoreDetails: a.gt_score_details ?? null,
    gtVerified: a.gt_verified ?? null,
    holdersCount: toNum(a.holders?.count),
    top10Pct: toNum(dist.top_10),
    holdersUpdatedAt: a.holders?.last_updated ?? null,
    mintAuthority: a.mint_authority ?? null, // "yes" | "no" | null
    freezeAuthority: a.freeze_authority ?? null,
    isHoneypot: a.is_honeypot ?? null, // true | false | "yes" | "no" | "unknown" | null
    categories: a.categories ?? [],
  };
}

export function parseTopHolders(json) {
  const a = json?.data?.attributes ?? {};
  return {
    lastUpdatedAt: a.last_updated_at ?? null,
    holders: (a.holders ?? []).map((h) => ({
      rank: h.rank ?? null,
      address: h.address,
      label: h.label ?? null,
      amount: toNum(h.amount),
      percentage: toNum(h.percentage),
      valueUsd: toNum(h.value),
      explorerUrl: h.explorer_url ?? `https://solscan.io/account/${h.address}`,
    })),
  };
}
