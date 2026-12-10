// Turns raw data for one position into Facts (with sources) and risk Flags (that cite those facts).
import { derived } from './facts.js';
import { addressKind } from '../lib/curve.js';
import { daysSince, fmtAmount, fmtDays, fmtPct, fmtSharePct, fmtUsd, shortAddr } from '../lib/util.js';
import { gtPoolUrl, gtTokenUrl } from '../sources/coingecko.js';
import { jupiterSwapUrl } from '../sources/jupiter.js';
import { solscanAccount, solscanToken, USDC } from '../sources/solana.js';

export const THRESHOLDS = {
  illiquidSharePct: 50, // sellable < 50% of mark → ILLIQUID
  thinLiquidityUsd: 25_000,
  largePositionPct: 10, // your position ≥ 10% of the token-side liquidity
  slowExitDays: 3, // > 3 days to exit at 10% of daily volume
  exitVolumeShare: 0.1,
  whaleTop10Pct: 50,
  whaleTop10HighPct: 80,
  youngPoolDays: 7,
  lowGtScore: 30,
  depthMismatchRatio: 0.3, // routing behaves like < 30% of the liquidity CoinGecko reports
  depthCheckMinSlippagePct: 2,
  depthCheckMinPositionShare: 0.01, // position must be ≥ 1% of reported depth for impact to be measurable
  establishedLiquidityUsd: 1_000_000,
};

// Regulated stablecoins legitimately keep mint/freeze authority; report it but don't raise an alarm.
export const KNOWN_ISSUER_MINTS = new Set([
  USDC,
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
]);

export const SEVERITY_RANK = { high: 3, medium: 2, info: 1 };

const cgSource = (res, url) =>
  res ? { provider: 'CoinGecko API', endpoint: res.endpoint, url, fetchedAt: res.fetchedAt } : { provider: 'CoinGecko API', url };

const jupSource = (q) => ({
  provider: 'Jupiter',
  endpoint: q.endpoint,
  fetchedAt: q.fetchedAt,
  slot: q.contextSlot,
  note: [q.route?.length ? `Route: ${q.route.join(' → ')}` : null, q.router ? `Jupiter router: ${q.router}` : null].filter(Boolean).join('. ') || undefined,
});

const isYes = (v) => v === true || v === 'yes';

export function analyzeToken(ctx) {
  const { wallet, holding, price, token, pools, info, holders, mintState, sell, facts, capFact, cfg, errors = [], now = Date.now(), balanceSpec = null } = ctx;
  const mint = holding.mint;
  const t = token?.data ?? null;
  const i = info?.data ?? null;
  const symbol = holding.native ? 'SOL' : t?.symbol || i?.symbol || shortAddr(mint);
  const name = holding.native ? 'Solana' : t?.name || i?.name || symbol;
  const cap = cfg.analysis.slippageCapPct;
  const knownIssuer = KNOWN_ISSUER_MINTS.has(mint);

  const f = {};
  const add = (short, spec) => (f[short] = facts.add({ key: `${mint}:${short}`, mint, ...spec }));
  const flags = [];
  const flag = (code, severity, title, detail, refs) =>
    flags.push({ code, severity, title, detail, factIds: refs.filter(Boolean).map((x) => x.id) });

  // --- position ---
  add('balance', {
    label: balanceSpec ? balanceSpec.label(symbol) : `${symbol} balance in wallet`,
    value: holding.uiAmount,
    display: `${fmtAmount(holding.uiAmount)} ${symbol}`,
    unit: symbol,
    inputs: balanceSpec?.inputs ?? [],
    source: balanceSpec
      ? balanceSpec.source
      : {
          provider: 'Solana RPC',
          endpoint: holding.native ? 'getBalance + getTokenAccountsByOwner (jsonParsed)' : 'getTokenAccountsByOwner (jsonParsed)',
          url: solscanAccount(wallet),
          fetchedAt: holding.fetchedAt,
          slot: holding.slot,
        },
  });
  add('price', {
    label: `${symbol} price (CoinGecko onchain)`,
    value: price.priceUsd,
    display: fmtUsd(price.priceUsd),
    unit: 'USD',
    source: cgSource(price, gtTokenUrl(mint)),
  });
  add('mark', {
    label: `${symbol} mark value (balance × price)`,
    value: sell.markUsd,
    display: fmtUsd(sell.markUsd),
    unit: 'USD',
    source: derived('balance × CoinGecko price'),
    inputs: [f.balance.id, f.price.id],
  });

  // --- what you can actually get out ---
  if (sell.method === 'par') {
    add('sellable', {
      label: `${symbol} sellable within the slippage cap`,
      value: sell.sellableUsd,
      display: fmtUsd(sell.sellableUsd),
      unit: 'USD',
      source: derived('USDC is the settlement asset, so it counts at par'),
      inputs: [f.mark.id],
    });
  } else if (sell.method === 'jupiter') {
    const q = sell.sellableQuote;
    add('sellable', {
      label: `${symbol} sellable now within the slippage cap`,
      value: sell.sellableUsd,
      display: fmtUsd(sell.sellableUsd),
      unit: 'USD',
      source: q ? jupSource(q) : derived('no quoted size stayed within the slippage cap'),
      inputs: [f.mark.id, capFact?.id].filter(Boolean),
    });
    add('fullExit', {
      label: `${symbol} USDC received selling the whole balance at once`,
      value: sell.fullExitUsd,
      display: fmtUsd(sell.fullExitUsd),
      unit: 'USD',
      source: sell.fullQuote?.routed ? jupSource(sell.fullQuote) : derived('Jupiter found no route for the whole balance'),
    });
    if (sell.sellableUsd === 0 && sell.probeQuote?.routed && sell.probeQuote.slippagePct > cap) {
      add('smallSaleLoss', {
        label: `${symbol} loss on a small test sale`,
        value: sell.probeQuote.slippagePct,
        display: fmtPct(sell.probeQuote.slippagePct),
        unit: '%',
        source: jupSource(sell.probeQuote),
      });
    }
    if (sell.fullExitSlippagePct != null) {
      add('fullExitLoss', {
        label: `${symbol} loss vs mark selling the whole balance at once`,
        value: sell.fullExitSlippagePct,
        display: fmtPct(sell.fullExitSlippagePct),
        unit: '%',
        source: derived('1 − full-exit USDC ÷ mark value'),
        inputs: [f.fullExit.id, f.mark.id],
      });
    }
  } else if (sell.method === 'unavailable') {
    add('sellable', {
      label: `${symbol} sellable now within the slippage cap`,
      value: null,
      display: 'not quoted',
      source: { provider: 'Jupiter', note: `Quote request failed: ${sell.noRouteReason}` },
    });
  } else {
    const q0 = sell.quotes[0];
    add('sellable', {
      label: `${symbol} sellable now within the slippage cap`,
      value: 0,
      display: '$0',
      unit: 'USD',
      source: { provider: 'Jupiter', endpoint: q0?.endpoint, fetchedAt: q0?.fetchedAt, note: `No route: ${sell.noRouteReason}` },
    });
  }
  const sharePct = sell.sellableUsd == null ? null : sell.markUsd > 0 ? (sell.sellableUsd / sell.markUsd) * 100 : 0;
  if (sharePct != null) {
    add('sellableShare', {
      label: `${symbol} share of mark value that is sellable`,
      value: sharePct,
      display: fmtSharePct(sharePct),
      unit: '%',
      source: derived('sellable ÷ mark'),
      inputs: [f.sellable.id, f.mark.id],
    });
  }

  // --- liquidity & volume (CoinGecko) ---
  const liquidityUsd = t?.totalReserveUsd ?? price.totalReserveUsd ?? null;
  const tokenRes = t ? token : price;
  if (liquidityUsd != null) {
    add('liquidity', {
      label: `${symbol} liquidity on the token's side across all pools`,
      value: liquidityUsd,
      display: fmtUsd(liquidityUsd),
      unit: 'USD',
      source: cgSource(tokenRes, gtTokenUrl(mint)),
    });
  }
  const volume24hUsd = t?.volume24hUsd ?? price.volume24hUsd ?? null;
  if (volume24hUsd != null) {
    add('volume24h', {
      label: `${symbol} 24h DEX volume`,
      value: volume24hUsd,
      display: fmtUsd(volume24hUsd),
      unit: 'USD',
      source: cgSource(tokenRes, gtTokenUrl(mint)),
    });
  }
  let positionSharePct = null;
  if (liquidityUsd > 0 && sell.method !== 'par') {
    positionSharePct = (sell.markUsd / liquidityUsd) * 100;
    add('positionShare', {
      label: `Your ${symbol} position as share of that liquidity`,
      value: positionSharePct,
      display: fmtPct(positionSharePct),
      unit: '%',
      source: derived('mark value ÷ token-side liquidity'),
      inputs: [f.mark.id, f.liquidity.id],
    });
  }
  let daysToExit = null;
  if (volume24hUsd > 0 && sell.method !== 'par') {
    daysToExit = sell.markUsd / (volume24hUsd * THRESHOLDS.exitVolumeShare);
    add('daysToExit', {
      label: `${symbol} time to exit selling no more than 10% of daily volume`,
      value: daysToExit,
      display: fmtDays(daysToExit),
      unit: 'days',
      source: derived('mark value ÷ (10% × 24h volume)'),
      inputs: [f.mark.id, f.volume24h.id],
    });
  }

  // --- pools ---
  const poolList = pools?.data?.length ? pools.data : t?.topPools ?? [];
  const poolRes = pools?.data?.length ? pools : token;
  const top = poolList[0] ?? null;
  let topPoolAgeDays = null;
  if (top && !holding.native) {
    add('topPool', {
      label: `${symbol} deepest pool`,
      value: top.address,
      display: `${top.name ?? shortAddr(top.address)}${top.dex ? ` on ${top.dex}` : ''}`,
      source: cgSource(poolRes, gtPoolUrl(top.address)),
    });
    topPoolAgeDays = daysSince(top.createdAt, now);
    if (topPoolAgeDays != null) {
      add('topPoolAge', {
        label: `${symbol} deepest pool age`,
        value: topPoolAgeDays,
        display: fmtDays(topPoolAgeDays),
        unit: 'days',
        source: { ...cgSource(poolRes, gtPoolUrl(top.address)), note: `pool_created_at ${top.createdAt}` },
      });
    }
  }

  // --- holders & token health (CoinGecko token info) ---
  if (i?.top10Pct != null && !holding.native) {
    add('top10', {
      label: `${symbol} supply held by the top 10 wallets`,
      value: i.top10Pct,
      display: fmtPct(i.top10Pct),
      unit: '%',
      source: cgSource(info, gtTokenUrl(mint)),
    });
  }
  if (i?.holdersCount != null && !holding.native) {
    add('holderCount', {
      label: `${symbol} holder count`,
      value: i.holdersCount,
      display: i.holdersCount.toLocaleString('en-US'),
      source: cgSource(info, gtTokenUrl(mint)),
    });
  }
  if (i?.gtScore != null && !holding.native) {
    add('gtScore', {
      label: `${symbol} GeckoTerminal score (0–100)`,
      value: i.gtScore,
      display: i.gtScore.toFixed(0),
      source: cgSource(info, gtTokenUrl(mint)),
    });
  }
  // Listed on CoinGecko or verified on GeckoTerminal: issuer controls (bridges, wrapped assets,
  // tokenized stocks) are expected, so they are reported as info rather than alarms.
  const listed = Boolean(t?.coingeckoCoinId) || i?.gtVerified === true;
  if (listed && !holding.native) {
    add('listing', {
      label: `${symbol} CoinGecko listing`,
      value: t?.coingeckoCoinId ?? 'gt_verified',
      display: t?.coingeckoCoinId ? `listed as ${t.coingeckoCoinId}` : 'verified on GeckoTerminal',
      source: cgSource(t ? token : info, gtTokenUrl(mint)),
    });
  }
  const established = listed && liquidityUsd >= THRESHOLDS.establishedLiquidityUsd;
  const honeypot = isYes(i?.isHoneypot);
  if (honeypot) {
    add('honeypot', {
      label: `${symbol} honeypot check`,
      value: true,
      display: 'flagged as a possible honeypot',
      source: cgSource(info, gtTokenUrl(mint)),
    });
  }

  // --- mint state: onchain truth from Solana RPC, GeckoTerminal as fallback ---
  let mintAuthority = null;
  let freezeAuthority = null;
  if (!holding.native) {
    const rpcSource = mintState
      ? { provider: 'Solana RPC', endpoint: 'getMultipleAccounts (jsonParsed mint)', url: solscanToken(mint), fetchedAt: mintState.fetchedAt, slot: mintState.slot }
      : null;
    if (mintState) {
      mintAuthority = mintState.mintAuthority;
      freezeAuthority = mintState.freezeAuthority;
    } else if (i) {
      mintAuthority = isYes(i.mintAuthority) ? 'unknown' : null;
      freezeAuthority = isYes(i.freezeAuthority) ? 'unknown' : null;
    }
    const src = rpcSource ?? cgSource(info, gtTokenUrl(mint));
    // Who holds the power: a program address (bridge, multisig, protocol) or a regular wallet (a person)?
    const describe = (addr) => {
      if (!addr) return 'none';
      if (addr === 'unknown') return 'set (per GeckoTerminal)';
      const kind = addressKind(addr);
      return `${shortAddr(addr)}${kind === 'program' ? ', a program address' : kind === 'wallet' ? ', a regular wallet' : ''}`;
    };
    if (mintState || i) {
      add('mintAuthority', {
        label: `${symbol} mint authority`,
        value: mintAuthority,
        display: describe(mintAuthority),
        source: { ...src, note: mintAuthority && mintAuthority !== 'unknown' ? 'wallet vs program: ed25519 on-curve check of the address' : undefined },
      });
      add('freezeAuthority', {
        label: `${symbol} freeze authority`,
        value: freezeAuthority,
        display: describe(freezeAuthority),
        source: { ...src, note: freezeAuthority && freezeAuthority !== 'unknown' ? 'wallet vs program: ed25519 on-curve check of the address' : undefined },
      });
    }
    if (mintState?.permanentDelegate) {
      add('permanentDelegate', {
        label: `${symbol} Token-2022 permanent delegate`,
        value: mintState.permanentDelegate,
        display: describe(mintState.permanentDelegate),
        source: rpcSource,
      });
    }
    if (mintState?.transferFeeBps > 0) {
      add('transferFee', {
        label: `${symbol} Token-2022 transfer fee`,
        value: mintState.transferFeeBps / 100,
        display: fmtPct(mintState.transferFeeBps / 100, 2),
        unit: '%',
        source: rpcSource,
      });
    }
  }

  // --- does routing match the liquidity CoinGecko reports? ---
  // Only meaningful when price impact dominates fees (small sells lose ~0.3% to fees alone).
  if (
    sell.observedDepthUsd != null &&
    sell.fullExitSlippagePct >= THRESHOLDS.depthCheckMinSlippagePct &&
    sell.modelDepthUsd > 0 &&
    sell.markUsd >= sell.modelDepthUsd * THRESHOLDS.depthCheckMinPositionShare &&
    sell.observedDepthUsd < sell.modelDepthUsd * THRESHOLDS.depthMismatchRatio
  ) {
    add('observedDepth', {
      label: `${symbol} usable depth implied by the full-exit quote`,
      value: sell.observedDepthUsd,
      display: fmtUsd(sell.observedDepthUsd),
      unit: 'USD',
      source: derived('fit slippage = v ÷ (D + v) to the full-exit quote and solve for D'),
      inputs: [f.fullExit?.id, f.mark.id].filter(Boolean),
    });
  }

  // --- flags ---
  const minor = (sell.quotes ?? []).filter((q) => q.routed && q.unrestricted);
  if (minor.length) {
    const via = [...new Set(minor.flatMap((q) => q.via ?? []))].map(shortAddr);
    flag(
      'MINOR_ROUTE',
      'info',
      'Sells through a less common token',
      `Jupiter's route for ${symbol} passes through ${via.length ? via.join(', ') : 'another token'} on the way to USDC, not just SOL, USDC or USDT. These are real quotes, but they also depend on that token's pools.`,
      [f.sellable],
    );
  }
  if (sell.method === 'none') {
    flag('NO_ROUTE', 'high', 'No sell route', `Jupiter found no route to sell ${symbol} for USDC, not even through less common tokens.`, [f.sellable]);
  } else if (sell.method === 'jupiter' && f.smallSaleLoss) {
    flag(
      'ILLIQUID',
      'high',
      'Unsellable within the cap',
      `Even a small test sale of ${symbol} loses ${f.smallSaleLoss.display} to fees and slippage, more than the ${capFact?.display ?? `${cap}%`} cap.`,
      [f.smallSaleLoss, capFact, f.sellable],
    );
  } else if (sell.method === 'jupiter' && sharePct < THRESHOLDS.illiquidSharePct) {
    flag(
      'ILLIQUID',
      'high',
      'Mostly unsellable',
      `Only ${f.sellable.display} of ${f.mark.display} can be sold within the ${capFact?.display ?? `${cap}%`} slippage cap (${f.sellableShare.display}).`,
      [f.sellable, f.mark, f.sellableShare, capFact],
    );
  }
  if (liquidityUsd != null && liquidityUsd < THRESHOLDS.thinLiquidityUsd && !knownIssuer && !holding.native) {
    flag('THIN_LIQUIDITY', 'medium', 'Thin liquidity', `${symbol} has only ${f.liquidity.display} of liquidity on its side across all pools.`, [f.liquidity]);
  }
  if (positionSharePct != null && positionSharePct >= THRESHOLDS.largePositionPct) {
    flag('LARGE_POSITION', 'medium', 'You are a big part of the pool', `Your position equals ${f.positionShare.display} of ${symbol}'s liquidity.`, [f.positionShare]);
  }
  if (daysToExit != null && daysToExit > THRESHOLDS.slowExitDays) {
    flag('SLOW_EXIT', 'medium', 'Slow exit', `Selling no more than 10% of daily volume, exiting ${symbol} would take ${f.daysToExit.display}.`, [f.daysToExit]);
  }
  if (i?.top10Pct != null && i.top10Pct >= THRESHOLDS.whaleTop10Pct && !knownIssuer && !holding.native) {
    if (established) {
      flag(
        'WHALE_CONCENTRATION',
        'info',
        'Concentrated holders',
        `The top 10 wallets hold ${f.top10.display} of ${symbol} supply, typical for an established token where exchanges, bridges and treasuries hold large balances.`,
        [f.top10, f.listing, f.liquidity],
      );
    } else {
      flag(
        'WHALE_CONCENTRATION',
        i.top10Pct >= THRESHOLDS.whaleTop10HighPct ? 'high' : 'medium',
        'Concentrated holders',
        `The top 10 wallets hold ${f.top10.display} of ${symbol} supply.`,
        [f.top10],
      );
    }
  }
  // Severity depends on who holds the power:
  //   listed on CoinGecko / verified  → info   (bridges, wrapped assets, tokenized stocks)
  //   a program address (PDA)         → medium (bridge, multisig or protocol decides, not one person)
  //   a regular wallet, or unknown    → high   (one key can mint / freeze / seize at will)
  const issuerNote = 'expected for bridged, wrapped and issuer-backed tokens listed on CoinGecko';
  const programNote = 'which is typical for bridged tokens and multisigs';
  const power = (code, addr, fact, texts) => {
    if (!addr || knownIssuer) return;
    const kind = addr === 'unknown' ? null : addressKind(addr);
    if (listed) flag(code, 'info', texts.infoTitle, `${texts.subject} (${fact.display}), ${issuerNote}.`, [fact, f.listing]);
    else if (kind === 'program') flag(code, 'medium', texts.programTitle, `${texts.subject} (${fact.display}), ${programNote}.`, [fact]);
    else flag(code, 'high', texts.walletTitle, `${texts.subject} (${fact.display}), ${texts.walletRisk}.`, [fact]);
  };
  power('MINT_AUTHORITY', mintAuthority, f.mintAuthority, {
    subject: `${symbol} still has a mint authority`,
    infoTitle: 'Issuer can mint',
    programTitle: 'A program can mint',
    walletTitle: 'A wallet can mint',
    walletRisk: 'so whoever holds that key can create more supply at any time',
  });
  power('FREEZE_AUTHORITY', freezeAuthority, f.freezeAuthority, {
    subject: `${symbol} still has a freeze authority`,
    infoTitle: 'Issuer can freeze',
    programTitle: 'A program can freeze',
    walletTitle: 'A wallet can freeze',
    walletRisk: 'so whoever holds that key can freeze token accounts, including yours',
  });
  power('PERMANENT_DELEGATE', mintState?.permanentDelegate, f.permanentDelegate, {
    subject: `${symbol} has a Token-2022 permanent delegate that can move or burn tokens from any account`,
    infoTitle: 'Issuer has a permanent delegate',
    programTitle: 'A program has a permanent delegate',
    walletTitle: 'A wallet has a permanent delegate',
    walletRisk: 'so whoever holds that key can take tokens from your account',
  });
  if (f.transferFee) {
    flag('TRANSFER_FEE', 'medium', 'Transfer fee', `${symbol} charges a ${f.transferFee.display} fee on every transfer.`, [f.transferFee]);
  }
  if (honeypot) {
    flag('HONEYPOT', 'high', 'Possible honeypot', `GeckoTerminal marks ${symbol} as a possible honeypot.`, [f.honeypot]);
  }
  if (topPoolAgeDays != null && topPoolAgeDays < THRESHOLDS.youngPoolDays && !holding.native) {
    flag('YOUNG_POOL', 'medium', 'New pool', `${symbol}'s deepest pool is only ${f.topPoolAge.display} old.`, [f.topPoolAge]);
  }
  if (i?.gtScore != null && i.gtScore < THRESHOLDS.lowGtScore && !holding.native) {
    flag('LOW_GT_SCORE', 'medium', 'Low GeckoTerminal score', `GeckoTerminal scores ${symbol} at ${f.gtScore.display} on a 0–100 scale.`, [f.gtScore]);
  }
  if (f.observedDepth) {
    flag(
      'DEPTH_MISMATCH',
      'medium',
      'Shallower than reported',
      `Pools report ${f.liquidity?.display ?? 'more'} on ${symbol}'s side, but Jupiter's full-exit quote behaves like ${f.observedDepth.display} of usable depth.`,
      [f.liquidity, f.observedDepth],
    );
  }
  flags.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);

  // --- exit plan: what to do about this position, worded only from the facts above ---
  let exitPlan = null;
  const capText = capFact?.display ?? `${cap}%`;
  const ids = (...xs) => xs.filter(Boolean).map((x) => x.id);
  if (sell.method === 'none') {
    exitPlan = {
      kind: 'no-route',
      steps: [{ text: `Jupiter has no route from ${symbol} to USDC right now, so there is nothing to sell into. Check again later in case liquidity comes back.`, factIds: ids(f.sellable) }],
    };
  } else if (sell.method !== 'par' && f.sellable) {
    if ((sharePct ?? 0) >= 95) {
      exitPlan = { kind: 'one-go', steps: [{ text: `One sale is enough: selling all of it stays within the ${capText} slippage cap.`, factIds: ids(f.sellable, capFact) }] };
    } else {
      const steps = [{ text: `Sell about ${f.sellable.display} ${balanceSpec ? 'straight away' : 'now'}: that much stays within the ${capText} slippage cap.`, factIds: ids(f.sellable, capFact) }];
      if (f.daysToExit && f.volume24h) {
        const about = f.daysToExit.value >= 1 ? 'about ' : '';
        steps.push({
          text: `Spread the rest out. Selling no more than 10% of the ${f.volume24h.display} traded per day, a full exit takes ${about}${f.daysToExit.display}.`,
          factIds: ids(f.volume24h, f.daysToExit),
        });
      } else {
        steps.push({ text: 'Spread the rest over several smaller sales.', factIds: [] });
      }
      steps.push({ text: 'Check again before each sale: pools and prices move.', factIds: [] });
      exitPlan = { kind: 'staged', steps };
    }
  }

  const holderList = holders?.data?.holders ?? [];
  return {
    mint,
    symbol,
    name,
    imageUrl: t?.imageUrl ?? i?.imageUrl ?? null,
    native: Boolean(holding.native),
    program: holding.program,
    balance: holding.uiAmount,
    priceUsd: price.priceUsd,
    change24hPct: price.change24hPct ?? null,
    markUsd: sell.markUsd,
    sellableUsd: sell.sellableUsd,
    sellableSharePct: sharePct,
    fullExitUsd: sell.fullExitUsd,
    fullExitSlippagePct: sell.fullExitSlippagePct,
    method: sell.method,
    noRouteReason: sell.noRouteReason,
    liquidityUsd,
    volume24hUsd,
    positionSharePct,
    daysToExit,
    observedDepthUsd: sell.observedDepthUsd,
    modelDepthUsd: sell.modelDepthUsd,
    modelSellableUsd: sell.modelSellableUsd,
    top10Pct: i?.top10Pct ?? null,
    holdersCount: i?.holdersCount ?? null,
    gtScore: i?.gtScore ?? null,
    mintAuthority,
    freezeAuthority,
    topPool: top ? { address: top.address, name: top.name, dex: top.dex, reserveUsd: top.reserveUsd, createdAt: top.createdAt, ageDays: topPoolAgeDays } : null,
    poolCount: poolList.length,
    holders: holderList.map(({ address, label, amount, percentage, rank, explorerUrl }) => ({ rank, address, label, amount, percentage, explorerUrl })),
    holdersUpdatedAt: holders?.data?.lastUpdatedAt ?? null,
    quotes: sell.quotes.map(({ fraction, inUsd, outUsd, routed, slippagePct, route, router, contextSlot }) => ({ fraction, inUsd, outUsd, routed, slippagePct, route, router, contextSlot })),
    flags,
    exitPlan,
    factIds: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.id])),
    links: {
      geckoterminal: gtTokenUrl(mint),
      solscan: solscanToken(mint),
      topPool: top ? gtPoolUrl(top.address) : null,
      jupiter: mint === USDC ? null : jupiterSwapUrl(mint, USDC), // sell this token for USDC
    },
    errors,
  };
}
