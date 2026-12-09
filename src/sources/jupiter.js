// Jupiter Swap API quotes: what a sell would actually return right now, routed across Solana DEXes.
// Docs: https://dev.jup.ag/docs/swap/index.md  (GET /swap/v1/quote)
import { fetchJson, getLimiter } from '../lib/http.js';
import { toNum } from '../lib/util.js';
import { USDC } from './solana.js';

export const USDC_DECIMALS = 6;

/** Jupiter's swap page with the pair filled in. The user enters the amount and signs in their own wallet. */
export const jupiterSwapUrl = (sellMint, buyMint) => `https://jup.ag/swap?sell=${sellMint}&buy=${buyMint}`;

// After a pair needed the unrestricted search, go straight to it for this long instead of asking twice.
const UNRESTRICTED_MEMORY_MS = 10 * 60_000;

export function createJupiter({ apiKey, baseUrl, rps = 1, fetchImpl, now = () => Date.now() } = {}) {
  const limiter = getLimiter('jupiter', rps);
  const host = new URL(baseUrl).host;
  const basePath = new URL(baseUrl).pathname.replace(/\/$/, '');
  const needsUnrestricted = new Map(); // "in>out" -> when an unrestricted route last worked

  async function once({ inputMint, outputMint, amount, slippageBps, restrict }) {
    const params = new URLSearchParams({
      inputMint,
      outputMint,
      amount: String(amount),
      slippageBps: String(slippageBps),
      restrictIntermediateTokens: String(restrict),
    });
    const endpoint = `GET ${host}${basePath}/quote?${params}`;
    const fetchedAt = new Date().toISOString();
    try {
      const json = await fetchJson(`${baseUrl.replace(/\/$/, '')}/quote?${params}`, {
        headers: apiKey ? { 'x-api-key': apiKey } : {},
        limiter,
        retries: 3,
        fetchImpl,
      });
      return parseQuote(json, { endpoint, fetchedAt }, { inputMint, outputMint });
    } catch (err) {
      // 400 = no route / token not tradable. That's a real answer ("you can't sell this"), not a crash.
      if (err.status === 400 || err.status === 404 || err.status === 422) {
        const reason = err.body?.errorCode ?? err.body?.error ?? err.message;
        return { routed: false, reason: String(reason), endpoint, fetchedAt };
      }
      throw err;
    }
  }

  return {
    baseUrl,

    /**
     * Quote selling `amount` (raw base units, string) of inputMint for USDC.
     * First asks for routes through well-traded tokens only (restrictIntermediateTokens), which avoids
     * quotes that lean on thin pools in the middle of a route. Some tokens only trade against a less
     * common token (GP trades against GLDx, tokenized gold); for those, ask again without the
     * restriction and mark the quote `unrestricted` with the tokens it passes through (`via`).
     * Returns { routed: false, reason } only when neither search finds a route.
     */
    async quote({ inputMint, outputMint = USDC, amount, slippageBps = 100 }) {
      const req = { inputMint, outputMint, amount, slippageBps };
      const pair = `${inputMint}>${outputMint}`;
      const remembered = needsUnrestricted.get(pair);
      if (remembered != null && now() - remembered < UNRESTRICTED_MEMORY_MS) {
        const u = await once({ ...req, restrict: false });
        return u.routed ? { ...u, unrestricted: true } : u;
      }
      const r = await once({ ...req, restrict: true });
      if (r.routed) return r;
      const u = await once({ ...req, restrict: false });
      if (!u.routed) return r;
      needsUnrestricted.set(pair, now());
      return { ...u, unrestricted: true };
    },
  };
}

export function parseQuote(json, meta = {}, { inputMint, outputMint } = {}) {
  if (!json?.outAmount) return { routed: false, reason: json?.error ?? 'empty quote', ...meta };
  // tokens the route passes through on the way from inputMint to outputMint
  const via = [...new Set((json.routePlan ?? []).flatMap((r) => [r?.swapInfo?.inputMint, r?.swapInfo?.outputMint]))]
    .filter((m) => m && m !== inputMint && m !== outputMint);
  return {
    via,
    routed: true,
    inAmount: json.inAmount,
    outAmount: json.outAmount,
    outUsd: Number(json.outAmount) / 10 ** USDC_DECIMALS,
    priceImpactPct: toNum(json.priceImpactPct),
    route: (json.routePlan ?? []).map((r) => r?.swapInfo?.label).filter(Boolean),
    contextSlot: json.contextSlot ?? null,
    ...meta,
  };
}
