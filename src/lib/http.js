import { sleep } from './util.js';

export class HttpError extends Error {
  constructor(message, { status = null, url = null, body = null } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

/** Remove secrets from URLs before they reach logs, errors or reports. */
export function redact(url) {
  return String(url)
    .replace(/([?&](?:x_cg_pro_api_key|x_cg_demo_api_key|api-key|api_key|key)=)[^&]+/gi, '$1***')
    .replace(/(\/bot)[^/]+/g, '$1***'); // Telegram puts the bot token in the path: /bot<token>/sendMessage
}

const limiters = new Map();

/** Shared per-host pacing so we stay under each API's rate limit. */
export function getLimiter(key, rps) {
  if (!rps || rps <= 0) return null;
  if (!limiters.has(key)) {
    const gapMs = 1000 / rps;
    let nextAt = 0;
    limiters.set(key, async () => {
      const now = Date.now();
      const at = Math.max(now, nextAt);
      nextAt = at + gapMs;
      if (at > now) await sleep(at - now);
    });
  }
  return limiters.get(key);
}

/** Pull the human-readable reason out of an API error body (Anthropic, OpenAI, CoinGecko, Jupiter, Telegram). */
export function errorReason(body) {
  if (!body) return '';
  if (typeof body === 'string') return body.slice(0, 200);
  const r =
    body.error?.message ?? // Anthropic, OpenAI
    (typeof body.error === 'string' ? body.error : null) ?? // Jupiter
    body.status?.error_message ?? // CoinGecko
    body.description ?? // Telegram
    body.message ??
    '';
  return String(r).slice(0, 300);
}

const backoff = (attempt) => Math.min(8000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);

/**
 * fetch + JSON with timeout, retries on 429/5xx (honouring Retry-After) and optional rate limiter.
 * Throws HttpError for non-2xx responses after retries.
 */
export async function fetchJson(url, { method = 'GET', headers = {}, body, timeoutMs = 20_000, retries = 3, limiter = null, fetchImpl = globalThis.fetch } = {}) {
  for (let attempt = 0; ; attempt++) {
    if (limiter) await limiter();
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: {
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (attempt < retries) {
        await sleep(backoff(attempt));
        continue;
      }
      // fetch only says "fetch failed"; the cause says why (ENETUNREACH on IPv6, ETIMEDOUT, ECONNRESET…)
      const why = [err.cause?.code, err.cause?.message].filter(Boolean).join(' ');
      throw new HttpError(`Network error calling ${redact(url)}: ${err.message}${why ? ` (${redact(why)})` : ''}`, { url: redact(url) });
    }

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.ok) return json;

    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const retryAfter = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
      continue;
    }
    const reason = errorReason(json ?? text);
    throw new HttpError(`HTTP ${res.status} from ${redact(url)}${reason ? `: ${reason}` : ''}`, {
      status: res.status,
      url: redact(url),
      body: json ?? text.slice(0, 500),
    });
  }
}
