/**
 * How much of a position can you actually sell?
 *
 * "Mark value" = balance × CoinGecko price. That's what wallets show.
 * "Sellable value" = USDC you'd receive for the largest chunk you can sell right now while
 *   losing no more than `capPct` versus the CoinGecko mark price (fees + price impact).
 * "Full-exit value" = USDC you'd receive selling everything in one go.
 *
 * Search strategy (few quotes, because routing APIs are rate-limited):
 *  1. Quote the full balance. If the loss is within the cap, done.
 *  2. Quote a small test sale (~$10) to measure fixed costs: pool and transfer fees, and any gap
 *     between the CoinGecko price and the pool. If even that loses more than the cap, nothing is sellable.
 *  3. Model the remaining loss as price impact, loss(v) = floor + v / (D + v), fit the depth D to the
 *     smallest failing quote and quote the size the model says loses 85% of the cap. Aiming under the
 *     cap matters: real loss curves are often steeper than the model, and a guess aimed at exactly the
 *     cap can land just above it again and again, leaving no passing quote at all.
 *  4. Once a real size passes, aim at 95% of the cap inside the bracket, falling back to log-space
 *     bisection when the model would barely move. Stop when the bracket is within 20% or quotes run out.
 *  5. If a passing quote lost far less than the model predicted (a sell-all quote routed through small
 *     pools makes the market look much thinner than it is), fit the depth to that passing quote instead,
 *     or bisect when its loss is too small to fit.
 * The sellable figure is always a real Jupiter quote that passed the cap (a lower bound).
 * CoinGecko's reported token-side liquidity gives the starting guess and a model estimate
 * we compare against what routing actually delivers.
 */

export function scaleRaw(raw, fraction) {
  if (fraction >= 1) return raw;
  if (!(fraction > 0)) return 0n;
  return (raw * BigInt(Math.round(fraction * 1e9))) / 1_000_000_000n;
}

/** Constant-product model: USD received for selling `sellUsd` into depth `depthUsd` (token-side liquidity). */
export function cpmmOutUsd(sellUsd, depthUsd) {
  if (!(depthUsd > 0) || !(sellUsd > 0)) return 0;
  return (sellUsd * depthUsd) / (depthUsd + sellUsd);
}

/** Constant-product model: largest sale (in USD of mark value) whose slippage stays <= capPct. */
export function cpmmMaxSellUsd(capPct, depthUsd) {
  const c = capPct / 100;
  if (!(depthUsd > 0) || !(c > 0) || c >= 1) return 0;
  return (c * depthUsd) / (1 - c);
}

/** Invert the model: depth implied by a quote that lost `slippagePct` on a sale worth `inUsd`. */
export function depthFromQuote(inUsd, slippagePct) {
  const s = slippagePct / 100;
  if (!(s > 0) || s >= 1 || !(inUsd > 0)) return null;
  return (inUsd * (1 - s)) / s;
}

export async function measureSellability({ rawAmount, decimals, priceUsd, capPct, quoteFn, maxQuotes = 5, modelDepthUsd = null }) {
  const raw = BigInt(rawAmount);
  const uiAmount = Number(raw) / 10 ** decimals;
  const markUsd = uiAmount * priceUsd;
  const quotes = [];

  const run = async (fraction) => {
    const amount = scaleRaw(raw, fraction);
    if (amount <= 0n) return null;
    const inUsd = (Number(amount) / 10 ** decimals) * priceUsd;
    const q = await quoteFn(amount);
    const outUsd = q?.routed ? q.outUsd : 0;
    const rec = {
      fraction: Number(amount) / Number(raw),
      amountRaw: amount.toString(),
      inUsd,
      outUsd,
      routed: Boolean(q?.routed),
      slippagePct: inUsd > 0 ? (1 - outUsd / inUsd) * 100 : 0,
      route: q?.route ?? [],
      router: q?.router ?? null,
      via: q?.via ?? [],
      unrestricted: Boolean(q?.unrestricted),
      reason: q?.reason ?? null,
      contextSlot: q?.contextSlot ?? null,
      endpoint: q?.endpoint ?? null,
      fetchedAt: q?.fetchedAt ?? null,
    };
    quotes.push(rec);
    return rec;
  };

  const passes = (r) => r && r.routed && r.slippagePct <= capPct;

  const full = await run(1);
  let lo = passes(full) ? full : null; // largest size known to pass
  let hi = lo ? null : full; // smallest size known to fail
  let probe = null;
  let feeFloorPct = null;

  if (!lo && full) {
    // 1. A small test sale (about $10, at most 2% of the position) measures the fixed costs:
    //    pool fees, transfer fees, and any gap between the CoinGecko price and the pool price.
    const probeFraction = Math.min(0.02, Math.max(1e-4, 10 / markUsd));
    probe = await run(probeFraction);
    if (probe?.routed) feeFloorPct = Math.max(0, probe.slippagePct);
    if (passes(probe)) lo = probe;
    else if (probe && probe.fraction < hi.fraction) hi = probe;

    // 2. Only if the small sale passes is there anything to search for. Model the rest as price impact:
    //    loss(v) = floor + v / (D + v); fit D to the failing quote, solve for loss = cap.
    const fitDepth = (r) => {
      const impact = r.slippagePct - (feeFloorPct ?? 0);
      return r.routed ? depthFromQuote(r.inUsd, impact) : null;
    };
    const room = capPct - (feeFloorPct ?? 0);
    const guess = (r, aim) => {
      const d = fitDepth(r) || modelDepthUsd;
      return d && room > 0 ? cpmmMaxSellUsd(room * aim, d) / markUsd : NaN;
    };
    // aim under the cap until something bigger than the test sale has passed, then close in
    const aim = () => (lo === probe ? 0.85 : 0.95);
    // The failing quote is usually the best evidence, but a sell-all quote can take a much worse route than
    // smaller sales: a sale too big for pools that hold liquidity in a price range gets pushed through small
    // pools instead. Fitted to that quote, the market looks far thinner than it is and every guess lands at a
    // tiny size. So once a guess has passed, check it against the model: if it lost under a quarter of what the
    // model predicted, the passing quote takes over (or, if its loss is too small to fit, we bisect). A narrower
    // miss is normal curvature and keeps the usual guess.
    const impactOf = (r) => r.slippagePct - (feeFloorPct ?? 0);
    const measurable = (r) => impactOf(r) >= Math.max(0.1, room * 0.05);
    const nextGuess = () => {
      const dHi = fitDepth(hi);
      if (lo && lo !== probe && dHi) {
        const predictedPct = (100 * lo.inUsd) / (dHi + lo.inUsd);
        if (impactOf(lo) < predictedPct / 4) {
          if (!measurable(lo)) return NaN; // → log-space bisection
          const dLo = fitDepth(lo);
          if (dLo) return cpmmMaxSellUsd(room * aim(), dLo) / markUsd;
        }
      }
      return guess(hi, aim());
    };
    let f = nextGuess();

    for (let i = quotes.length; lo && i < maxQuotes; i++) {
      const upper = hi.fraction;
      const lower = lo.fraction;
      if (upper / lower < 1.2) break;
      // a guess must cut the bracket by at least 10% on each side, or we bisect in log space
      if (!(f > lower * 1.1 && f < upper * 0.9)) f = Math.sqrt(lower * upper);
      const r = await run(f);
      if (!r) break;
      if (passes(r)) lo = r;
      else hi = r;
      f = nextGuess();
    }
  }

  const routedAny = quotes.some((q) => q.routed);
  const observedDepthUsd = full?.routed ? depthFromQuote(full.inUsd, full.slippagePct) : null;
  const modelSellUsd = modelDepthUsd ? Math.min(markUsd, cpmmMaxSellUsd(capPct, modelDepthUsd)) : null;

  return {
    uiAmount,
    markUsd,
    capPct,
    method: routedAny ? 'jupiter' : 'none',
    sellableUsd: lo ? lo.outUsd : 0,
    sellableFraction: lo ? lo.fraction : 0,
    sellableQuote: lo,
    fullExitUsd: full?.routed ? full.outUsd : 0,
    fullExitSlippagePct: full?.routed ? full.slippagePct : null,
    fullQuote: full,
    smallestFailingFraction: hi ? hi.fraction : null,
    probeQuote: probe,
    feeFloorPct,
    observedDepthUsd,
    modelDepthUsd,
    modelSellableUsd: modelSellUsd != null ? cpmmOutUsd(modelSellUsd, modelDepthUsd) : null,
    modelFullExitUsd: modelDepthUsd ? cpmmOutUsd(markUsd, modelDepthUsd) : null,
    noRouteReason: routedAny ? null : quotes[0]?.reason ?? 'no quote',
    quotes,
  };
}

/** Used when the routing API errored (rate limit, outage): we report "not quoted" instead of guessing. */
export function unavailableSellability({ rawAmount, decimals, priceUsd, capPct, reason }) {
  const uiAmount = Number(BigInt(rawAmount)) / 10 ** decimals;
  return {
    uiAmount,
    markUsd: uiAmount * priceUsd,
    capPct,
    method: 'unavailable',
    sellableUsd: null,
    sellableFraction: null,
    sellableQuote: null,
    fullExitUsd: null,
    fullExitSlippagePct: null,
    fullQuote: null,
    smallestFailingFraction: null,
    probeQuote: null,
    feeFloorPct: null,
    observedDepthUsd: null,
    modelDepthUsd: null,
    modelSellableUsd: null,
    modelFullExitUsd: null,
    noRouteReason: reason ?? 'quote failed',
    quotes: [],
  };
}

/** USDC needs no quote: it's what we sell into. */
export function parSellability({ rawAmount, decimals, priceUsd, capPct }) {
  const uiAmount = Number(BigInt(rawAmount)) / 10 ** decimals;
  const markUsd = uiAmount * priceUsd;
  return {
    uiAmount,
    markUsd,
    capPct,
    method: 'par',
    sellableUsd: markUsd,
    sellableFraction: 1,
    sellableQuote: null,
    fullExitUsd: markUsd,
    fullExitSlippagePct: 0,
    fullQuote: null,
    smallestFailingFraction: null,
    probeQuote: null,
    feeFloorPct: null,
    observedDepthUsd: null,
    modelDepthUsd: null,
    modelSellableUsd: null,
    modelFullExitUsd: null,
    noRouteReason: null,
    quotes: [],
  };
}
