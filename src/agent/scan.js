// The agent's main job: read a wallet, measure what is really sellable, and return a fully sourced report.
import { analyzeToken, SEVERITY_RANK } from '../core/analyze.js';
import { derived, FactRegistry } from '../core/facts.js';
import { measureSellability, parSellability, unavailableSellability } from '../core/sellable.js';
import { fmtPct, fmtUsd, isSolanaAddress, pLimit, shortAddr } from '../lib/util.js';
import { ATTRIBUTION } from '../sources/coingecko.js';
import { solscanAccount, USDC } from '../sources/solana.js';

const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));

export async function scanWallet(wallet, { clients, cfg, log = () => {}, now = Date.now() }) {
  if (!isSolanaAddress(wallet)) throw new Error(`Not a valid Solana address: ${wallet}`);
  const { coingecko, solana, jupiter } = clients;
  const { slippageCapPct: cap, minPositionUsd, maxTokens, maxBalances = 3000 } = cfg.analysis;
  const errors = [];
  const startedAt = new Date(now).toISOString();

  // 1. Wallet balances straight from the chain.
  log('Reading balances from Solana RPC');
  const { holdings, slot, fetchedAt: holdingsAt } = await solana.getHoldings(wallet);
  if (holdings.length > maxBalances) {
    // Pricing goes 100 tokens per CoinGecko call, one call after another: 180,000 tokens would take
    // ~1,800 calls and many minutes before a single sell quote. Stop early and say why.
    const n = holdings.length.toLocaleString('en-US');
    throw new Error(
      `This wallet holds ${n} different tokens, which usually means an exchange, a program or a wallet flooded with airdrop spam. ` +
        `Sellable is built for personal wallets and prices up to ${maxBalances.toLocaleString('en-US')} tokens per scan (MAX_BALANCES), ` +
        `so it stopped instead of making about ${Math.ceil(holdings.length / 100).toLocaleString('en-US')} CoinGecko calls.`,
    );
  }

  // 2. One batched CoinGecko call prices everything.
  log(`Pricing ${holdings.length} balances with CoinGecko`);
  const prices = holdings.length ? await coingecko.tokenPrices(holdings.map((h) => h.mint)) : new Map();
  const priced = [];
  const unpriced = [];
  for (const h of holdings) {
    const holding = { ...h, slot, fetchedAt: holdingsAt };
    const price = prices.get(h.mint);
    if (price?.priceUsd > 0) priced.push({ holding, price, markUsd: h.uiAmount * price.priceUsd });
    else unpriced.push(holding);
  }
  priced.sort((a, b) => b.markUsd - a.markUsd);
  const selected = priced.filter((p) => p.markUsd >= minPositionUsd).slice(0, maxTokens);
  const notAnalyzed = priced.filter((p) => !selected.includes(p));

  // 3. Onchain mint state (authorities, Token-2022 extensions) in one RPC call.
  let mintStates = new Map();
  let mintMeta = {};
  const mintsToCheck = selected.filter((s) => !s.holding.native).map((s) => s.holding.mint);
  if (mintsToCheck.length) {
    try {
      const r = await solana.getMintInfo(mintsToCheck);
      mintStates = r.mints;
      mintMeta = { slot: r.slot, fetchedAt: r.fetchedAt };
    } catch (err) {
      errors.push(`Solana mint lookup failed: ${err.message}`);
    }
  }

  // 4. Per position: CoinGecko onchain data + Jupiter quotes.
  log(`Analysing ${selected.length} positions`);
  const limit = pLimit(3);
  const gathered = await Promise.all(selected.map((s) => limit(() => gatherPosition({ s, clients, cfg, log }))));

  // 5. Facts in a stable order: wallet totals first, then positions by mark value.
  const facts = new FactRegistry();
  const capFact = facts.add({
    key: 'config:cap',
    label: 'Slippage cap used for “sellable”',
    value: cap,
    display: `${cap}%`,
    unit: '%',
    source: { provider: 'Config', note: 'SLIPPAGE_CAP_PCT' },
  });
  const w = {
    mark: facts.add({ key: 'wallet:mark', label: 'Wallet mark value of analysed positions (CoinGecko prices)', value: 0, display: '', unit: 'USD', source: derived('sum of position mark values') }),
    sellable: facts.add({ key: 'wallet:sellable', label: 'Wallet value sellable now within the slippage cap', value: 0, display: '', unit: 'USD', source: derived('sum of position sellable values (Jupiter quotes)') }),
    haircut: facts.add({ key: 'wallet:haircut', label: 'Haircut: share of mark value you could not get out right now', value: 0, display: '', unit: '%', source: derived('1 − sellable ÷ mark (quoted positions)') }),
    fullExit: facts.add({ key: 'wallet:fullExit', label: 'USDC from dumping every analysed position at once', value: 0, display: '', unit: 'USD', source: derived('sum of full-exit quotes') }),
  };

  const tokens = gathered.map((g) => {
    const mint = g.s.holding.mint;
    return analyzeToken({
      wallet,
      holding: g.s.holding,
      price: g.s.price,
      token: g.token,
      pools: g.pools,
      info: g.info,
      holders: g.holders,
      mintState: mintStates.has(mint) ? { ...mintStates.get(mint), ...mintMeta } : null,
      sell: g.sell,
      facts,
      capFact,
      cfg,
      errors: g.tokenErrors,
      now,
    });
  });

  // 6. Totals.
  const quoted = tokens.filter((t) => t.sellableUsd != null);
  const markUsd = tokens.reduce((s, t) => s + t.markUsd, 0);
  const quotedMarkUsd = quoted.reduce((s, t) => s + t.markUsd, 0);
  const sellableUsd = quoted.reduce((s, t) => s + t.sellableUsd, 0);
  const fullExitUsd = quoted.reduce((s, t) => s + (t.fullExitUsd ?? 0), 0);
  // Quotes can come in a hair above the CoinGecko price (SOL often does); that's no haircut, not a negative one ("-0%").
  const haircutPct = quotedMarkUsd > 0 ? Math.max(0, (1 - sellableUsd / quotedMarkUsd) * 100) : 0;

  Object.assign(w.mark, { value: markUsd, display: fmtUsd(markUsd), inputs: tokens.map((t) => t.factIds.mark) });
  Object.assign(w.sellable, { value: sellableUsd, display: fmtUsd(sellableUsd), inputs: quoted.map((t) => t.factIds.sellable) });
  Object.assign(w.haircut, { value: haircutPct, display: fmtPct(haircutPct, 0), inputs: [w.sellable.id, w.mark.id] });
  Object.assign(w.fullExit, { value: fullExitUsd, display: fmtUsd(fullExitUsd), inputs: quoted.map((t) => t.factIds.fullExit).filter(Boolean) });

  const notAnalyzedMarkUsd = notAnalyzed.reduce((s, p) => s + p.markUsd, 0);
  const wNotAnalyzed = notAnalyzed.length
    ? facts.add({
        key: 'wallet:notAnalyzed',
        label: `Positions not analysed (under $${minPositionUsd} or beyond the top ${maxTokens})`,
        value: notAnalyzed.length,
        display: `${notAnalyzed.length} worth ${fmtUsd(notAnalyzedMarkUsd)}`,
        source: derived('priced balances outside the analysis set'),
      })
    : null;
  const wUnpriced = unpriced.length
    ? facts.add({
        key: 'wallet:unpriced',
        label: 'Balances CoinGecko has no price for',
        value: unpriced.length,
        display: String(unpriced.length),
        source: { provider: 'CoinGecko API', note: 'not returned by the onchain token price endpoint' },
      })
    : null;

  // Worst offenders: where the gap between what the wallet shows and what you can get is biggest.
  const worst = [...quoted]
    .map((t) => ({ mint: t.mint, symbol: t.symbol, gapUsd: t.markUsd - t.sellableUsd }))
    // ignore fee-sized gaps: only count positions losing at least 5% (and $1) of their mark value
    .filter((x) => x.gapUsd >= Math.max(1, 0.05 * (quoted.find((t) => t.mint === x.mint)?.markUsd ?? 0)))
    .sort((a, b) => b.gapUsd - a.gapUsd);

  const flagCount = tokens.reduce(
    (acc, t) => {
      for (const fl of t.flags) acc[fl.severity] = (acc[fl.severity] ?? 0) + 1;
      return acc;
    },
    { high: 0, medium: 0, info: 0 },
  );

  return {
    version: 1,
    wallet,
    generatedAt: new Date().toISOString(),
    startedAt,
    slot,
    settings: { slippageCapPct: cap, minPositionUsd, maxTokens },
    totals: {
      markUsd,
      sellableUsd,
      haircutPct,
      fullExitUsd,
      quotedMarkUsd,
      analyzedCount: tokens.length,
      unquotedCount: tokens.length - quoted.length,
      notAnalyzedCount: notAnalyzed.length,
      notAnalyzedMarkUsd,
      unpricedCount: unpriced.length,
      flagCount,
    },
    walletFactIds: {
      cap: capFact.id,
      mark: w.mark.id,
      sellable: w.sellable.id,
      haircut: w.haircut.id,
      fullExit: w.fullExit.id,
      notAnalyzed: wNotAnalyzed?.id ?? null,
      unpriced: wUnpriced?.id ?? null,
    },
    worst,
    tokens: tokens.sort((a, b) => worstFirst(a, b)),
    notAnalyzed: notAnalyzed.map((p) => ({ mint: p.holding.mint, balance: p.holding.uiAmount, markUsd: p.markUsd })),
    unpriced: unpriced.map((h) => ({ mint: h.mint, balance: h.uiAmount })),
    facts: facts.list(),
    errors,
    links: { solscan: solscanAccount(wallet) },
    attribution: ATTRIBUTION,
  };
}

/**
 * Everything Sellable needs for one position: CoinGecko token data, pools, info and holders,
 * plus Jupiter sell quotes. Used by wallet scans and by the before-you-buy check.
 * `s` is { holding, price } where holding has mint, rawAmount, decimals.
 */
export async function gatherPosition({ s, clients, cfg, log = () => {} }) {
  const { coingecko, jupiter } = clients;
  const mint = s.holding.mint;
  const tokenErrors = [];
  // Native SOL: holder and score data would describe wrapped SOL, not SOL, so we don't fetch it.
  const skip = (why) => Promise.resolve({ ok: false, skipped: true, e: new Error(why) });
  const native = Boolean(s.holding.native);
  const [token, pools, info, holders] = await Promise.all([
    settle(coingecko.token(mint)),
    settle(coingecko.pools(mint)),
    native ? skip('not applicable to native SOL') : settle(coingecko.tokenInfo(mint)),
    native
      ? skip('not applicable to native SOL')
      : coingecko.supportsHolders
        ? settle(coingecko.topHolders(mint, cfg.analysis.topHolders))
        : skip('top holders need a CoinGecko Analyst key'),
  ]);
  for (const [name, r] of Object.entries({ token, pools, info, holders })) {
    if (!r.ok && !(native && r.skipped)) tokenErrors.push(`CoinGecko ${name}: ${r.e.message}`);
  }
  const base = { rawAmount: s.holding.rawAmount, decimals: s.holding.decimals, priceUsd: s.price.priceUsd, capPct: cfg.analysis.slippageCapPct };
  let sell;
  if (mint === USDC) {
    sell = parSellability(base);
  } else {
    try {
      sell = await measureSellability({
        ...base,
        maxQuotes: cfg.analysis.maxQuotesPerToken,
        modelDepthUsd: (token.ok ? token.v.data.totalReserveUsd : null) ?? s.price.totalReserveUsd ?? null,
        quoteFn: (amount) => jupiter.quote({ inputMint: mint, amount: amount.toString() }),
      });
    } catch (err) {
      tokenErrors.push(`Jupiter: ${err.message}`);
      sell = unavailableSellability({ ...base, reason: err.message });
    }
  }
  const sym = s.holding.native ? 'SOL' : token.ok ? token.v.data.symbol : shortAddr(mint);
  log(`  ${sym}: mark ${fmtUsd(sell.markUsd)}, sellable ${sell.sellableUsd == null ? 'not quoted' : fmtUsd(sell.sellableUsd)}`);
  return {
    s,
    token: token.ok ? token.v : null,
    pools: pools.ok ? pools.v : null,
    info: info.ok ? info.v : null,
    holders: holders.ok ? holders.v : null,
    sell,
    tokenErrors,
  };
}

// Highest-severity problems first, then biggest dollar gap.
function worstFirst(a, b) {
  const sa = Math.max(0, ...a.flags.map((f) => SEVERITY_RANK[f.severity]));
  const sb = Math.max(0, ...b.flags.map((f) => SEVERITY_RANK[f.severity]));
  if (sb !== sa) return sb - sa;
  return b.markUsd - (b.sellableUsd ?? 0) - (a.markUsd - (a.sellableUsd ?? 0));
}
