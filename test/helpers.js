// SYNTHETIC test fixtures. They mimic the response shapes in the CoinGecko, Solana RPC and Jupiter docs
// so the parsers and the pipeline can be tested offline. They are never used by the app itself.
import { cpmmOutUsd } from '../src/core/sellable.js';
import { parsePools, parseToken, parseTokenInfo, parseTopHolders } from '../src/sources/coingecko.js';
import { USDC, WSOL } from '../src/sources/solana.js';

export const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
export const T0 = '2026-12-08T05:00:00.000Z';
export const NOW = Date.parse('2026-12-08T05:00:00.000Z');

export const MINTS = {
  DEEP: 'DeepTok3n111111111111111111111111111111111',
  THIN: 'ThinTok3n111111111111111111111111111111111',
  DEAD: 'DeadTok3n111111111111111111111111111111111',
  DUST: 'DustTok3n111111111111111111111111111111111',
  NOPRICE: 'NoPrice11111111111111111111111111111111111',
  FEE: 'FeeTok3n1111111111111111111111111111111111', // only used by check tests
};

/** Synthetic constant-product market used as a fake Jupiter. */
export function cpmmQuoter({ priceUsd, decimals, depthUsd, feePct = 0.3, routed = true }) {
  let calls = 0;
  const fn = async (amountRaw) => {
    calls++;
    if (!routed) return { routed: false, reason: 'COULD_NOT_FIND_ANY_ROUTE', endpoint: 'GET test/quote', fetchedAt: T0 };
    const inUsd = (Number(amountRaw) / 10 ** decimals) * priceUsd;
    const outUsd = cpmmOutUsd(inUsd * (1 - feePct / 100), depthUsd);
    return { routed: true, outUsd, outAmount: String(Math.floor(outUsd * 1e6)), route: ['TestAMM'], contextSlot: 1, endpoint: 'GET test/quote', fetchedAt: T0 };
  };
  fn.calls = () => calls;
  return fn;
}

export function tokenJson(mint, { symbol, priceUsd, reserveUsd, volumeUsd, poolAddress, poolCreatedAt, coingeckoCoinId = null }) {
  return {
    data: {
      id: `solana_${mint}`,
      type: 'token',
      attributes: {
        address: mint,
        name: `${symbol} Token`,
        symbol,
        decimals: 6,
        image_url: null,
        coingecko_coin_id: coingeckoCoinId,
        total_supply: '1000000000000000.0',
        normalized_total_supply: '1000000000.0',
        price_usd: String(priceUsd),
        fdv_usd: String(priceUsd * 1e9),
        total_reserve_in_usd: String(reserveUsd),
        volume_usd: { h24: String(volumeUsd) },
        market_cap_usd: null,
      },
      relationships: { top_pools: { data: [{ id: `solana_${poolAddress}`, type: 'pool' }] } },
    },
    included: [
      {
        id: `solana_${poolAddress}`,
        type: 'pool',
        attributes: {
          address: poolAddress,
          name: `${symbol} / SOL`,
          pool_created_at: poolCreatedAt,
          token_price_usd: String(priceUsd),
          reserve_in_usd: String(reserveUsd * 2),
          base_token_balance: '1000',
          base_token_liquidity_usd: String(reserveUsd),
          quote_token_balance: '10',
          quote_token_liquidity_usd: String(reserveUsd),
          volume_usd: { h24: String(volumeUsd) },
          price_change_percentage: { h1: '-1.2', h24: '-4.5' },
          transactions: { h24: { buys: 10, sells: 12, buyers: 8, sellers: 9 } },
        },
        relationships: {
          base_token: { data: { id: `solana_${mint}`, type: 'token' } },
          quote_token: { data: { id: `solana_${WSOL}`, type: 'token' } },
          dex: { data: { id: 'raydium', type: 'dex' } },
        },
      },
    ],
  };
}

export function poolsJson(mint, tj) {
  return { data: tj.included };
}

export function infoJson({ symbol, gtScore, top10, holders = 1234, mintAuthority = 'no', freezeAuthority = 'no', honeypot = false }) {
  return {
    data: {
      id: 'x',
      type: 'token',
      attributes: {
        name: `${symbol} Token`,
        symbol,
        gt_score: gtScore,
        gt_verified: false,
        holders: { count: holders, distribution_percentage: { top_10: String(top10), '11_30': '10', '31_50': '5', rest: String(85 - top10) }, last_updated: T0 },
        mint_authority: mintAuthority,
        freeze_authority: freezeAuthority,
        is_honeypot: honeypot,
      },
    },
  };
}

export function holdersJson(list, updatedAt = T0) {
  return {
    data: {
      id: 'solana_x',
      type: 'top_holder',
      attributes: {
        last_updated_at: updatedAt,
        holders: list.map((h, i) => ({
          rank: i + 1,
          address: h.address,
          label: h.label ?? null,
          amount: String(h.amount),
          percentage: String(h.percentage),
          value: '0',
          explorer_url: `https://solscan.io/account/${h.address}`,
        })),
      },
    },
  };
}

const MARKET = {
  [WSOL]: { symbol: 'SOL', priceUsd: 200, depthUsd: 50_000_000, decimals: 9 },
  [USDC]: { symbol: 'USDC', priceUsd: 1, depthUsd: null, decimals: 6 },
  [MINTS.DEEP]: { symbol: 'DEEP', priceUsd: 0.5, depthUsd: 5_000_000, decimals: 6, volume: 2_000_000, top10: 22, gt: 80, age: '2025-01-01T00:00:00Z' },
  [MINTS.THIN]: { symbol: 'THIN', priceUsd: 0.002, depthUsd: 8_000, decimals: 6, volume: 3_000, top10: 71, gt: 25, age: '2026-12-05T00:00:00Z' },
  [MINTS.DEAD]: { symbol: 'DEAD', priceUsd: 0.01, depthUsd: 500, decimals: 6, volume: 0, top10: 90, gt: 10, age: '2026-11-01T00:00:00Z', noRoute: true },
  [MINTS.FEE]: { symbol: 'FEE', priceUsd: 0.01, depthUsd: 50_000, decimals: 6, volume: 20_000, top10: 30, gt: 60, age: '2026-06-01T00:00:00Z', feePct: 7 },
  [MINTS.DUST]: { symbol: 'DUST', priceUsd: 0.0001, depthUsd: 100_000, decimals: 6, volume: 5_000, top10: 30, gt: 60, age: '2026-01-01T00:00:00Z' },
};

const raw = (ui, decimals) => String(BigInt(Math.round(ui * 10 ** Math.min(decimals, 6))) * 10n ** BigInt(Math.max(0, decimals - 6)));

/** A fake set of clients with a realistic mix of positions. */
export function fakeClients({ thinLiquidity = 8_000, holderAmount = 5_000_000, holdersUpdatedAt = T0, quoteError = false, listed = [], drop = [], scale = {} } = {}) {
  MARKET[MINTS.THIN].depthUsd = thinLiquidity;
  const holdings = [
    { mint: WSOL, ui: 2, native: true },
    { mint: USDC, ui: 150 },
    { mint: MINTS.DEEP, ui: 4_000 },
    { mint: MINTS.THIN, ui: 2_000_000 },
    { mint: MINTS.DEAD, ui: 30_000 },
    { mint: MINTS.DUST, ui: 10_000 },
    { mint: MINTS.NOPRICE, ui: 42 },
  ]
    .filter((h) => !drop.includes(h.mint))
    .map((h) => ({ ...h, ui: h.ui * (scale[h.mint] ?? 1) }))
    .map((h) => {
    const d = MARKET[h.mint]?.decimals ?? 6;
    return { mint: h.mint, decimals: d, program: h.native ? 'native' : 'spl-token', accounts: 1, native: Boolean(h.native), rawAmount: raw(h.ui, d), uiAmount: h.ui };
  });

  const quoters = Object.fromEntries(
    Object.entries(MARKET).map(([mint, m]) => [mint, cpmmQuoter({ priceUsd: m.priceUsd, decimals: m.decimals, depthUsd: m.depthUsd, routed: !m.noRoute, feePct: m.feePct ?? 0.3 })]),
  );
  const res = (data, endpoint) => ({ data, endpoint, fetchedAt: T0 });

  return {
    solana: {
      async getHoldings() {
        return { slot: 100, fetchedAt: T0, holdings };
      },
      async getMintInfo(mints) {
        const m = new Map();
        for (const mint of mints) {
          m.set(mint, {
            program: 'spl-token',
            decimals: 6,
            supply: '1',
            mintAuthority: mint === MINTS.THIN ? '7giR9WxQCsKUH3dBRLwmAUsJA5qALiGvsMfxBCxx5QYV' : mint === USDC ? 'Circle11111111111111111111111111111111111' : null,
            freezeAuthority: mint === USDC ? 'Circle11111111111111111111111111111111111' : null,
            permanentDelegate: null,
            transferFeeBps: null,
          });
        }
        return { mints: m, slot: 101, fetchedAt: T0 };
      },
    },
    coingecko: {
      supportsHolders: true,
      async tokenPrices(mints) {
        const out = new Map();
        for (const mint of mints) {
          const m = MARKET[mint];
          if (!m) continue;
          out.set(mint, { priceUsd: m.priceUsd, volume24hUsd: m.volume ?? null, change24hPct: -2, totalReserveUsd: m.depthUsd, endpoint: 'GET /api/v3/onchain/simple/networks/solana/token_price/...', fetchedAt: T0 });
        }
        return out;
      },
      async token(mint) {
        const m = MARKET[mint];
        const tj = tokenJson(mint, { symbol: m.symbol, priceUsd: m.priceUsd, reserveUsd: m.depthUsd ?? 1e9, volumeUsd: m.volume ?? 1e9, poolAddress: `Pool${m.symbol}111111111111111111111111111111`.slice(0, 44), poolCreatedAt: m.age ?? '2021-01-01T00:00:00Z', coingeckoCoinId: listed.includes(mint) ? m.symbol.toLowerCase() : null });
        return res(parseToken(tj, mint), `GET /api/v3/onchain/networks/solana/tokens/${mint}?include=top_pools&include_composition=true`);
      },
      async pools(mint) {
        const m = MARKET[mint];
        const tj = tokenJson(mint, { symbol: m.symbol, priceUsd: m.priceUsd, reserveUsd: m.depthUsd ?? 1e9, volumeUsd: m.volume ?? 1e9, poolAddress: `Pool${m.symbol}111111111111111111111111111111`.slice(0, 44), poolCreatedAt: m.age ?? '2021-01-01T00:00:00Z' });
        return res(parsePools(poolsJson(mint, tj), mint), `GET /api/v3/onchain/networks/solana/tokens/${mint}/pools?include=dex`);
      },
      async tokenInfo(mint) {
        const m = MARKET[mint];
        return res(parseTokenInfo(infoJson({ symbol: m.symbol, gtScore: m.gt ?? 90, top10: m.top10 ?? 20, mintAuthority: mint === MINTS.THIN ? 'yes' : 'no' })), `GET /api/v3/onchain/networks/solana/tokens/${mint}/info`);
      },
      async topHolders(mint) {
        const list = [
          { address: 'Whale1111111111111111111111111111111111111', amount: mint === MINTS.THIN ? holderAmount : 1000, percentage: 12 },
          { address: 'RaydiumVau1t11111111111111111111111111111', amount: 9_000_000, percentage: 30, label: 'Raydium Vault' },
          { address: 'Whale2222222222222222222222222222222222222', amount: 800, percentage: 3 },
        ];
        return res(parseTopHolders(holdersJson(list, holdersUpdatedAt)), `GET /api/v3/onchain/networks/solana/tokens/${mint}/top_holders?holders=20`);
      },
    },
    jupiter: {
      async quote({ inputMint, outputMint, amount }) {
        if (inputMint === USDC) {
          const m = MARKET[outputMint];
          if (!m || m.noRoute) return { routed: false, reason: 'COULD_NOT_FIND_ANY_ROUTE', endpoint: 'GET test/quote', fetchedAt: T0 };
          const inUsd = Number(amount) / 1e6;
          const gotUsd = cpmmOutUsd(inUsd * 0.997, m.depthUsd);
          const outAmount = String(Math.floor((gotUsd / m.priceUsd) * 10 ** m.decimals));
          return { routed: true, outAmount, outUsd: Number(outAmount) / 1e6, route: ['TestAMM'], contextSlot: 2, endpoint: 'GET test/quote(buy)', fetchedAt: T0 };
        }
        if (quoteError && inputMint === MINTS.DEEP) {
          const e = new Error('HTTP 429 from lite-api.jup.ag');
          e.status = 429;
          throw e;
        }
        return quoters[inputMint](BigInt(amount));
      },
    },
  };
}

export const testConfig = (overrides = {}) => ({
  analysis: { slippageCapPct: 5, minPositionUsd: 5, maxTokens: 12, topHolders: 20, maxQuotesPerToken: 6, ...overrides },
  watch: { intervalSec: 60, sellableDropPct: 20, liquidityDropPct: 30, holderSellPct: 10 },
});
