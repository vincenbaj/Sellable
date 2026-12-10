// Jupiter quotes: what a sell would actually return right now.
// With an API key, quotes come from Swap API V2 `GET /order` without a wallet (`taker`), which returns a quote and
// no transaction. That's the engine behind the jup.ag app: on-chain routing (Metis) competes with market makers
// (JupiterZ) and other routers, so a large sale gets the price the app would show. Nothing is ever signed.
// Docs: https://developers.jup.ag/docs/api-reference/swap/order.md
// Fallback: the classic `GET /swap/v1/quote` (on-chain routing only), used without a key, when /order is not
// available to the key, or when /order finds no route.
import { fetchJson, getLimiter } from '../lib/http.js';
import { toNum } from '../lib/util.js';
import { USDC, WSOL } from './solana.js';

export const USDC_DECIMALS = 6;

/** Jupiter's swap page with the pair filled in. The user enters the amount and signs in their own wallet. */
export const jupiterSwapUrl = (sellMint, buyMint) => `https://jup.ag/swap?sell=${sellMint}&buy=${buyMint}`;

// After a pair needed the unrestricted search, go straight to it for this long instead of asking twice.
const UNRESTRICTED_MEMORY_MS = 10 * 60_000;

// Tokens a route can pass through without comment. A route through anything else gets the
// "Sells through a less common token" note.
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const COMMON_INTERMEDIATES = new Set([
  WSOL,
  USDC,
  USDT,
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', // JupSOL
]);

// /order answers that mean "this key can't use this endpoint", as opposed to "no route for this token"
const ORDER_UNAVAILABLE = new Set([401, 403, 404, 405, 410]);

export function createJupiter({ apiKey, baseUrl, orderUrl = null, rps = 1, fetchImpl, now = () => Date.now() } = {}) {
  const limiter = getLimiter('jupiter', rps);
  const host = new URL(baseUrl).host;
  const basePath = new URL(baseUrl).pathname.replace(/\/$/, '');
  const needsUnrestricted = new Map(); // "in>out" -> when an unrestricted route last worked
  const orderBase = orderUrl ? orderUrl.replace(/\/$/, '') : null;
  let orderOff = null; // why /order was switched off for this run, if it was
  let orderPausedUntil = 0; // after an outage on /order, use the classic API for a minute

  // Swap API V2 quote, no wallet: returns null when the endpoint isn't available to this key.
  async function order({ inputMint, outputMint, amount }) {
    const params = new URLSearchParams({ inputMint, outputMint, amount: String(amount) });
    const u = new URL(orderBase);
    const endpoint = `GET ${u.host}${u.pathname.replace(/\/$/, '')}/order?${params}`;
    const fetchedAt = new Date().toISOString();
    try {
      const json = await fetchJson(`${orderBase}/order?${params}`, {
        headers: apiKey ? { 'x-api-key': apiKey } : {},
        limiter,
        retries: 3,
        fetchImpl,
      });
      const q = parseQuote(json, { endpoint, fetchedAt }, { inputMint, outputMint });
      if (q.routed) q.unrestricted = q.via.some((m) => !COMMON_INTERMEDIATES.has(m));
      return q;
    } catch (err) {
      if (ORDER_UNAVAILABLE.has(err.status)) {
        orderOff = `HTTP ${err.status}${err.body?.error ? `: ${err.body.error}` : ''}`;
        return null;
      }
      if (err.status === 400 || err.status === 422) {
        const reason = err.body?.errorCode ?? err.body?.error ?? err.message;
        return { routed: false, reason: String(reason), endpoint, fetchedAt };
      }
      throw err;
    }
  }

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

  // The classic quote API (on-chain routing only).
  async function classicQuote({ inputMint, outputMint = USDC, amount, slippageBps = 100 }) {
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
  }

  return {
    baseUrl,

    /**
     * Quote selling `amount` (raw base units, string) of inputMint for USDC (or buying, with USDC as input).
     * With /order: the same quote the jup.ag app shows, from all of Jupiter's routers. If /order finds no route
     * or is down, the classic quote API is asked too.
     * Classic quote API: first routes through well-traded tokens only (restrictIntermediateTokens), which avoids
     * quotes that lean on thin pools in the middle of a route. Some tokens only trade against a less
     * common token (GP trades against GLDx, tokenized gold); for those, ask again without the
     * restriction and mark the quote `unrestricted` with the tokens it passes through (`via`).
     * Either way, a route through a less common token is marked `unrestricted`.
     * Returns { routed: false, reason } only when no search finds a route.
     */
    async quote({ inputMint, outputMint = USDC, amount, slippageBps = 100 }) {
      if (orderBase && !orderOff && now() >= orderPausedUntil) {
        let o = null;
        try {
          o = await order({ inputMint, outputMint, amount });
        } catch {
          // rate limit or outage on /order: the classic quote below answers, and gets the next minute too
          orderPausedUntil = now() + 60_000;
          o = null;
        }
        if (o?.routed) return o;
        const classic = await classicQuote({ inputMint, outputMint, amount, slippageBps });
        return classic.routed || !o ? classic : o;
      }
      return classicQuote({ inputMint, outputMint, amount, slippageBps });
    },

    /** Which Jupiter API answers quotes right now, and why /order was switched off if it was. */
    status() {
      return { order: Boolean(orderBase && !orderOff), orderOff, orderUrl: orderBase, quoteUrl: baseUrl };
    },

    classicQuote,
  };
}

export function parseQuote(json, meta = {}, { inputMint, outputMint } = {}) {
  if (!(Number(json?.outAmount) > 0)) return { routed: false, reason: json?.errorCode ?? json?.error ?? 'empty quote', ...meta };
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
    router: json.router ?? null, // Swap API V2: which engine won (metis/iris, jupiterz, dflow, okx)
    contextSlot: json.contextSlot ?? null,
    ...meta,
  };
}
