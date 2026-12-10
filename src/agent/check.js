// "Check before you buy": if I spend $X on this token, how much could I get back out right now?
// Round trip from live data: Jupiter buy quote (USDC → token), then the same sell-back measurement,
// CoinGecko onchain data and risk flags as a wallet scan. Read-only: nothing is bought or signed.
import { analyzeToken } from '../core/analyze.js';
import { derived, FactRegistry } from '../core/facts.js';
import { fmtPct, fmtUsd, isSolanaAddress } from '../lib/util.js';
import { ATTRIBUTION, gtTokenUrl } from '../sources/coingecko.js';
import { jupiterSwapUrl, USDC_DECIMALS } from '../sources/jupiter.js';
import { USDC, WSOL } from '../sources/solana.js';
import { gatherPosition } from './scan.js';

export const CHECK_LIMITS = { minUsd: 1, maxUsd: 1_000_000 };

function toRaw(uiAmount, decimals) {
  // keep 6 significant decimal places in floating point, scale the rest with BigInt
  const keep = Math.min(decimals, 6);
  return (BigInt(Math.round(uiAmount * 10 ** keep)) * 10n ** BigInt(decimals - keep)).toString();
}

export async function checkToken(mint, { usd, clients, cfg, log = () => {}, now = Date.now() }) {
  if (!isSolanaAddress(mint)) throw new Error(`Not a valid Solana token address: ${mint}`);
  if (mint === USDC) throw new Error('USDC is what Sellable sells into. Pick another token to check.');
  if (!(usd >= CHECK_LIMITS.minUsd && usd <= CHECK_LIMITS.maxUsd)) {
    throw new Error(`Pass an amount between $${CHECK_LIMITS.minUsd} and $${CHECK_LIMITS.maxUsd.toLocaleString('en-US')}.`);
  }
  const { coingecko, solana, jupiter } = clients;
  const cap = cfg.analysis.slippageCapPct;
  const errors = [];

  log('Pricing the token with CoinGecko');
  const price = (await coingecko.tokenPrices([mint])).get(mint);
  if (!(price?.priceUsd > 0)) throw new Error('CoinGecko has no onchain price for this token, so there is nothing to measure against.');

  log('Reading the mint onchain');
  let mintState = null;
  let decimals = null;
  let program = 'spl-token';
  try {
    const r = await solana.getMintInfo([mint]);
    const m = r.mints.get(mint);
    if (m) {
      mintState = { ...m, slot: r.slot, fetchedAt: r.fetchedAt };
      decimals = m.decimals;
      program = m.program ?? program;
    }
  } catch (err) {
    errors.push(`Solana mint lookup failed: ${err.message}`);
  }

  log(`Quoting a ${fmtUsd(usd)} buy on Jupiter`);
  let buy = null;
  try {
    buy = await jupiter.quote({ inputMint: USDC, outputMint: mint, amount: String(Math.round(usd * 10 ** USDC_DECIMALS)) });
    if (!buy.routed) errors.push(`Jupiter found no route to buy this token (${buy.reason}); sizing the check at the CoinGecko price instead.`);
  } catch (err) {
    errors.push(`Jupiter buy quote failed: ${err.message}; sizing the check at the CoinGecko price instead.`);
  }
  if (decimals == null) {
    const t = await coingecko.token(mint).catch(() => null);
    decimals = t?.data?.decimals ?? null;
  }
  if (decimals == null) throw new Error('Could not read how many decimals this token uses.');

  const rawAmount = buy?.routed ? String(buy.outAmount) : toRaw(usd / price.priceUsd, decimals);
  const uiAmount = Number(BigInt(rawAmount)) / 10 ** decimals;
  if (!(uiAmount > 0)) throw new Error('That amount buys zero tokens.');
  const holding = {
    mint,
    decimals,
    program,
    native: mint === WSOL,
    rawAmount,
    uiAmount,
    hypothetical: true,
    fetchedAt: buy?.fetchedAt ?? price.fetchedAt,
    slot: buy?.contextSlot ?? null,
  };

  log('Measuring how much you could sell back');
  const g = await gatherPosition({ s: { holding, price }, clients, cfg, log });

  const facts = new FactRegistry();
  const capFact = facts.add({
    key: 'config:cap',
    label: 'Slippage cap used for “sellable”',
    value: cap,
    display: `${cap}%`,
    unit: '%',
    source: { provider: 'Config', note: 'SLIPPAGE_CAP_PCT' },
  });
  const spendFact = facts.add({
    key: 'check:spend',
    label: 'Amount you plan to spend',
    value: usd,
    display: fmtUsd(usd),
    unit: 'USD',
    source: { provider: 'Input', note: 'the amount you entered' },
  });
  // reserved now so the headline facts come first; filled in after the analysis
  const entryLossFact = facts.add({ key: 'check:entryLoss', label: 'Lost on entry vs the CoinGecko price', value: 0, display: '', unit: '%', source: derived('1 − value received at the CoinGecko price ÷ amount spent') });
  const roundTripFact = facts.add({ key: 'check:roundTripLoss', label: 'Round-trip loss if you sold it all straight back', value: 0, display: '', unit: '%', source: derived('1 − USDC from selling it all ÷ amount spent') });

  const t = analyzeToken({
    wallet: null,
    holding,
    price,
    token: g.token,
    pools: g.pools,
    info: g.info,
    holders: g.holders,
    mintState,
    sell: g.sell,
    facts,
    capFact,
    cfg,
    errors: [...errors, ...g.tokenErrors],
    now,
    balanceSpec: {
      label: (symbol) => `${symbol} you would receive for that amount`,
      inputs: [spendFact.id],
      source: buy?.routed
        ? { provider: 'Jupiter', endpoint: buy.endpoint, fetchedAt: buy.fetchedAt, slot: buy.contextSlot, note: [buy.route?.length ? `Buy route: ${buy.route.join(' → ')}` : null, buy.router ? `Jupiter router: ${buy.router}` : null].filter(Boolean).join('. ') || undefined }
        : derived('amount spent ÷ CoinGecko price (no buy route)'),
    },
  });

  const entryLossPct = (1 - t.markUsd / usd) * 100;
  Object.assign(entryLossFact, { value: entryLossPct, display: fmtPct(entryLossPct), inputs: [t.factIds.mark, spendFact.id] });
  const roundTripLossPct = t.fullExitUsd == null ? null : (1 - t.fullExitUsd / usd) * 100;
  if (roundTripLossPct != null) {
    Object.assign(roundTripFact, { value: roundTripLossPct, display: fmtPct(roundTripLossPct), inputs: [t.factIds.fullExit ?? t.factIds.sellable, spendFact.id].filter(Boolean) });
  } else {
    Object.assign(roundTripFact, { value: null, display: 'not quoted', inputs: [spendFact.id] });
  }

  return {
    version: 1,
    kind: 'check',
    mint,
    wallet: null,
    generatedAt: new Date().toISOString(),
    slot: buy?.contextSlot ?? mintState?.slot ?? null,
    settings: { slippageCapPct: cap },
    check: {
      spendUsd: usd,
      boughtVia: buy?.routed ? 'jupiter' : 'coingecko-price',
      entryLossPct,
      roundTripLossPct,
      factIds: { spend: spendFact.id, entryLoss: entryLossFact.id, roundTripLoss: roundTripFact.id },
    },
    totals: {
      markUsd: t.markUsd,
      sellableUsd: t.sellableUsd ?? 0,
      fullExitUsd: t.fullExitUsd ?? 0,
      haircutPct: t.sellableSharePct == null ? 0 : 100 - t.sellableSharePct,
      analyzedCount: 1,
      unquotedCount: t.sellableUsd == null ? 1 : 0,
      notAnalyzedCount: 0,
      unpricedCount: 0,
    },
    walletFactIds: { cap: capFact.id, mark: t.factIds.mark, sellable: t.factIds.sellable, fullExit: t.factIds.fullExit ?? null },
    worst: [],
    tokens: [t],
    notAnalyzed: [],
    unpriced: [],
    facts: facts.list(),
    errors,
    links: { geckoterminal: gtTokenUrl(mint), jupiter: jupiterSwapUrl(USDC, mint) }, // the same buy, on Jupiter
    attribution: ATTRIBUTION,
  };
}
