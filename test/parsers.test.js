import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePools, parseToken, parseTokenInfo, parseTokenPrices, parseTopHolders } from '../src/sources/coingecko.js';
import { parseQuote } from '../src/sources/jupiter.js';
import { parseHoldings, parseMintAccount, TOKEN_2022_PROGRAM, USDC, WSOL } from '../src/sources/solana.js';
import { holdersJson, infoJson, poolsJson, tokenJson } from './helpers.js';

const MINT = 'DeepTok3n111111111111111111111111111111111';

test('CoinGecko token price batch', () => {
  const json = {
    data: {
      id: 'x',
      type: 'simple_token_price',
      attributes: {
        token_prices: { [MINT]: '0.5', [WSOL]: '200.1' },
        h24_volume_usd: { [MINT]: '1000' },
        h24_price_change_percentage: { [MINT]: '-3.5' },
        total_reserve_in_usd: { [MINT]: '250000.5' },
      },
    },
  };
  const m = parseTokenPrices(json, [MINT, WSOL, 'Missing1111111111111111111111111111111111']);
  assert.equal(m.size, 2);
  assert.deepEqual(m.get(MINT), { priceUsd: 0.5, volume24hUsd: 1000, change24hPct: -3.5, totalReserveUsd: 250000.5 });
  assert.equal(m.get(WSOL).volume24hUsd, null);
});

test('CoinGecko token data with composition: token side detected', () => {
  const tj = tokenJson(MINT, { symbol: 'DEEP', priceUsd: 0.5, reserveUsd: 1000, volumeUsd: 50, poolAddress: 'PoolDEEP', poolCreatedAt: '2026-01-01T00:00:00Z' });
  const t = parseToken(tj, MINT);
  assert.equal(t.symbol, 'DEEP');
  assert.equal(t.totalReserveUsd, 1000);
  assert.equal(t.topPools.length, 1);
  assert.equal(t.topPools[0].tokenSide, 'base');
  assert.equal(t.topPools[0].compositionReported, true);
  assert.equal(t.topPools[0].dex, 'raydium');

  // Same pool seen from the quote token's side
  const p = parsePools(poolsJson(WSOL, tj), WSOL)[0];
  assert.equal(p.tokenSide, 'quote');
});

test('CoinGecko pool without composition falls back to half the reserve', () => {
  const p = parsePools({ data: [{ id: 'solana_P', type: 'pool', attributes: { address: 'P', reserve_in_usd: '200' }, relationships: { base_token: { data: { id: `solana_${MINT}` } } } }] }, MINT)[0];
  assert.equal(p.compositionReported, false);
  assert.equal(p.tokenLiquidityUsd, 100);
});

test('CoinGecko token info and top holders', () => {
  const i = parseTokenInfo(infoJson({ symbol: 'X', gtScore: 42.5, top10: 61.2, mintAuthority: 'yes' }));
  assert.equal(i.gtScore, 42.5);
  assert.equal(i.top10Pct, 61.2);
  assert.equal(i.mintAuthority, 'yes');
  const h = parseTopHolders(holdersJson([{ address: 'A', amount: 10, percentage: 1.5, label: 'Raydium' }]));
  assert.equal(h.holders[0].amount, 10);
  assert.equal(h.holders[0].label, 'Raydium');
  assert.match(h.holders[0].explorerUrl, /solscan/);
});

test('Solana holdings: merges accounts per mint, adds native SOL, drops zero balances', () => {
  const acc = (mint, amount, decimals = 6) => ({ pubkey: 'x', account: { data: { program: 'spl-token', parsed: { type: 'account', info: { mint, tokenAmount: { amount, decimals, uiAmount: 0 } } } } } });
  const h = parseHoldings({
    lamports: 1_500_000_000,
    legacy: [acc(USDC, '1000000'), acc(USDC, '2500000'), acc(MINT, '0')],
    token2022: [acc('T22Mint11111111111111111111111111111111111', '42000000')],
  });
  const usdc = h.find((x) => x.mint === USDC);
  assert.equal(usdc.rawAmount, '3500000');
  assert.equal(usdc.uiAmount, 3.5);
  assert.equal(usdc.accounts, 2);
  assert.equal(h.find((x) => x.mint === WSOL).uiAmount, 1.5);
  assert.equal(h.find((x) => x.mint === MINT), undefined);
  assert.equal(h.find((x) => x.program === 'spl-token-2022').uiAmount, 42);
  assert.doesNotThrow(() => JSON.stringify(h));
  assert.ok(TOKEN_2022_PROGRAM.startsWith('Tokenz'));
});

test('Solana mint account: authorities and Token-2022 extensions', () => {
  const m = parseMintAccount({
    data: {
      program: 'spl-token-2022',
      parsed: {
        type: 'mint',
        info: {
          decimals: 6,
          supply: '1000',
          mintAuthority: null,
          freezeAuthority: 'Frz1111111111111111111111111111111111111111',
          extensions: [
            { extension: 'transferFeeConfig', state: { newerTransferFee: { epoch: 1, maximumFee: 1, transferFeeBasisPoints: 250 } } },
            { extension: 'permanentDelegate', state: { delegate: 'Del1111111111111111111111111111111111111111' } },
          ],
        },
      },
    },
  });
  assert.equal(m.mintAuthority, null);
  assert.ok(m.freezeAuthority);
  assert.equal(m.transferFeeBps, 250);
  assert.ok(m.permanentDelegate);
  assert.equal(parseMintAccount(null), null);
});

test('Jupiter quote parsing', () => {
  const q = parseQuote({ inAmount: '100000000', outAmount: '20123456', priceImpactPct: '0.001', routePlan: [{ swapInfo: { label: 'Raydium' } }, { swapInfo: { label: 'Orca' } }], contextSlot: 5 });
  assert.equal(q.routed, true);
  assert.equal(q.outUsd, 20.123456);
  assert.deepEqual(q.route, ['Raydium', 'Orca']);
  assert.equal(parseQuote({}).routed, false);
});
