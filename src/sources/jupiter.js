// Jupiter Swap API quotes: what a sell would actually return right now, routed across Solana DEXes.
// Docs: https://dev.jup.ag/docs/swap/index.md  (GET /swap/v1/quote)
import { fetchJson, getLimiter } from '../lib/http.js';
import { toNum } from '../lib/util.js';
import { USDC } from './solana.js';

export const USDC_DECIMALS = 6;

export function createJupiter({ apiKey, baseUrl, rps = 1, fetchImpl } = {}) {
  const limiter = getLimiter('jupiter', rps);
  const host = new URL(baseUrl).host;
  const basePath = new URL(baseUrl).pathname.replace(/\/$/, '');

  return {
    baseUrl,

    /**
     * Quote selling `amount` (raw base units, string) of inputMint for USDC.
     * Returns { routed: false, reason } when Jupiter finds no route.
     */
    async quote({ inputMint, outputMint = USDC, amount, slippageBps = 100 }) {
      const params = new URLSearchParams({
        inputMint,
        outputMint,
        amount: String(amount),
        slippageBps: String(slippageBps),
        restrictIntermediateTokens: 'true',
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
        return parseQuote(json, { endpoint, fetchedAt });
      } catch (err) {
        // 400 = no route / token not tradable. That's a real answer ("you can't sell this"), not a crash.
        if (err.status === 400 || err.status === 404 || err.status === 422) {
          const reason = err.body?.errorCode ?? err.body?.error ?? err.message;
          return { routed: false, reason: String(reason), endpoint, fetchedAt };
        }
        throw err;
      }
    },
  };
}

export function parseQuote(json, meta = {}) {
  if (!json?.outAmount) return { routed: false, reason: json?.error ?? 'empty quote', ...meta };
  return {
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
