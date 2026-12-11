// HTTP clients against a mocked fetch: right URLs, headers, no leaked keys, sane error handling.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchJson, redact } from '../src/lib/http.js';
import { createCoinGecko } from '../src/sources/coingecko.js';
import { createJupiter } from '../src/sources/jupiter.js';
import { createSolana, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC, WSOL } from '../src/sources/solana.js';

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const { status = 200, body = {}, headers = {} } = await handler(String(url), init, calls.length);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => headers[k.toLowerCase()] ?? null },
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
  };
  fn.calls = calls;
  return fn;
}

test('CoinGecko pro key: pro base URL, header auth, key never in endpoint strings', async () => {
  const f = mockFetch(() => ({ body: { data: { attributes: { token_prices: { [WSOL]: '200' } } } } }));
  const cg = createCoinGecko({ apiKey: 'SECRET', tier: 'pro', fetchImpl: f });
  const prices = await cg.tokenPrices([WSOL, WSOL]);
  assert.equal(prices.get(WSOL).priceUsd, 200);
  assert.equal(f.calls.length, 1, 'deduplicated mints, one call');
  const { url, init } = f.calls[0];
  assert.ok(url.startsWith('https://pro-api.coingecko.com/api/v3/onchain/simple/networks/solana/token_price/'));
  assert.match(url, /include_total_reserve_in_usd=true/);
  assert.equal(init.headers['x-cg-pro-api-key'], 'SECRET');
  assert.ok(!prices.get(WSOL).endpoint.includes('SECRET'));
});

test('CoinGecko: batches 100 addresses per call and caches repeats', async () => {
  const f = mockFetch(() => ({ body: { data: { attributes: { token_prices: {} } } } }));
  const cg = createCoinGecko({ apiKey: 'k', fetchImpl: f });
  const mints = Array.from({ length: 150 }, (_, i) => `Mint${String(i).padStart(3, '0')}${'1'.repeat(36)}`);
  await cg.tokenPrices(mints);
  assert.equal(f.calls.length, 2);
  await cg.tokenPrices(mints);
  assert.equal(f.calls.length, 2, 'second run served from the 30s cache');
});

test('CoinGecko demo key: demo base URL, demo header, holders disabled', async () => {
  const f = mockFetch(() => ({ body: { gecko_says: '(V3) To the Moon!' } }));
  const cg = createCoinGecko({ apiKey: 'D', tier: 'demo', fetchImpl: f });
  await cg.ping();
  assert.ok(f.calls[0].url.startsWith('https://api.coingecko.com/api/v3/ping'));
  assert.equal(f.calls[0].init.headers['x-cg-demo-api-key'], 'D');
  assert.equal(cg.supportsHolders, false);
  await assert.rejects(cg.topHolders(WSOL), /Analyst/);
});

test('CoinGecko token data request asks for top pools with composition', async () => {
  const f = mockFetch(() => ({ body: { data: { attributes: { symbol: 'X', total_reserve_in_usd: '10' } }, included: [] } }));
  const cg = createCoinGecko({ apiKey: 'k', fetchImpl: f });
  const t = await cg.token('TokenAAA1111111111111111111111111111111111');
  assert.match(f.calls[0].url, /\/onchain\/networks\/solana\/tokens\/TokenAAA1+\?include=top_pools&include_composition=true$/);
  assert.equal(t.data.totalReserveUsd, 10);
});

test('fetchJson retries 429 then succeeds; 4xx throws with status and body', async () => {
  const f = mockFetch((url, init, n) => (n === 1 ? { status: 429, body: 'slow down', headers: { 'retry-after': '0' } } : { body: { ok: true } }));
  assert.deepEqual(await fetchJson('https://x.test/a', { fetchImpl: f }), { ok: true });
  assert.equal(f.calls.length, 2);

  const g = mockFetch(() => ({ status: 401, body: { error: 'bad key' } }));
  await assert.rejects(fetchJson('https://x.test/b?x_cg_pro_api_key=SECRET', { fetchImpl: g }), (err) => {
    assert.equal(err.status, 401);
    assert.deepEqual(err.body, { error: 'bad key' });
    assert.ok(!err.message.includes('SECRET'));
    return true;
  });
  assert.equal(redact('https://a.b/c?x_cg_pro_api_key=abc&z=1'), 'https://a.b/c?x_cg_pro_api_key=***&z=1');
});

test('Jupiter: key header on api.jup.ag, no-route 400 becomes a real "not sellable" answer', async () => {
  const f = mockFetch((url) =>
    url.includes('amount=1000')
      ? { status: 400, body: { error: 'No routes found', errorCode: 'COULD_NOT_FIND_ANY_ROUTE' } }
      : { body: { inAmount: '5', outAmount: '2500000', routePlan: [{ swapInfo: { label: 'Meteora DLMM' } }], contextSlot: 9 } },
  );
  const jup = createJupiter({ apiKey: 'JK', baseUrl: 'https://api.jup.ag/swap/v1', rps: 100, fetchImpl: f });
  const ok = await jup.quote({ inputMint: WSOL, amount: '5' });
  assert.equal(ok.routed, true);
  assert.equal(ok.outUsd, 2.5);
  assert.equal(f.calls[0].init.headers['x-api-key'], 'JK');
  assert.match(f.calls[0].url, /^https:\/\/api\.jup\.ag\/swap\/v1\/quote\?inputMint=So1+2&outputMint=EPjF/);
  assert.match(f.calls[0].url, /restrictIntermediateTokens=true/);
  const none = await jup.quote({ inputMint: WSOL, amount: '1000' });
  assert.equal(none.routed, false);
  assert.equal(none.reason, 'COULD_NOT_FIND_ANY_ROUTE');
  assert.ok(!none.endpoint.includes('JK'));
});

test('Jupiter: server errors are thrown (so the position shows "not quoted", not $0)', async () => {
  const f = mockFetch(() => ({ status: 503, body: 'down' }));
  const jup = createJupiter({ baseUrl: 'https://lite-api.jup.ag/swap/v1', rps: 100, fetchImpl: f });
  await assert.rejects(jup.quote({ inputMint: WSOL, amount: '1' }), /503/);
});

test('Solana RPC: holdings use both token programs with jsonParsed; RPC errors throw', async () => {
  const f = mockFetch((url, init) => {
    const req = JSON.parse(init.body);
    if (req.method === 'getBalance') return { body: { jsonrpc: '2.0', id: req.id, result: { context: { slot: 7 }, value: 2_000_000_000 } } };
    if (req.method === 'getTokenAccountsByOwner') {
      const isLegacy = req.params[1].programId === TOKEN_PROGRAM;
      const value = isLegacy
        ? [{ pubkey: 'a', account: { data: { program: 'spl-token', parsed: { type: 'account', info: { mint: USDC, tokenAmount: { amount: '1500000', decimals: 6 } } } } } }]
        : [];
      return { body: { jsonrpc: '2.0', id: req.id, result: { context: { slot: 7 }, value } } };
    }
    return { body: { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found' } } };
  });
  const sol = createSolana({ rpcUrl: 'https://rpc.test', rps: 100, fetchImpl: f });
  const { holdings, slot } = await sol.getHoldings('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  assert.equal(slot, 7);
  assert.equal(holdings.find((h) => h.mint === USDC).uiAmount, 1.5);
  assert.equal(holdings.find((h) => h.mint === WSOL).uiAmount, 2);
  const programs = f.calls.map((c) => JSON.parse(c.init.body)).filter((b) => b.method === 'getTokenAccountsByOwner').map((b) => b.params[1].programId);
  assert.deepEqual(programs.sort(), [TOKEN_PROGRAM, TOKEN_2022_PROGRAM].sort());
  for (const c of f.calls) assert.equal(JSON.parse(c.init.body).params.at(-1).encoding ?? 'jsonParsed', 'jsonParsed');
  await assert.rejects(sol.getSlot(), /Method not found/);
});

test("API errors carry the provider's own reason", async () => {
  const { errorReason } = await import('../src/lib/http.js');
  assert.equal(errorReason({ type: 'error', error: { type: 'invalid_request_error', message: 'model: not supported' } }), 'model: not supported');
  assert.equal(errorReason({ error: 'No routes found', errorCode: 'X' }), 'No routes found');
  assert.equal(errorReason({ status: { error_code: 10002, error_message: 'API Key Missing' } }), 'API Key Missing');
  const f = mockFetch(() => ({ status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } } }));
  await assert.rejects(fetchJson('https://x.test/c', { fetchImpl: f, retries: 0 }), /400 .*: Your credit balance is too low/);
});

test('Jupiter: a token that only trades against a minor token is quoted through it, and marked', async () => {
  const GP = 'HTmQz7My6MehV7bjhJ6jde8nDND1yvsz68d24LP7YgUQ', GLDX = 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re';
  const f = mockFetch((url) =>
    url.includes('restrictIntermediateTokens=true')
      ? { status: 400, body: { error: 'No routes found', errorCode: 'COULD_NOT_FIND_ANY_ROUTE' } }
      : { body: { inAmount: '211', outAmount: '130000', contextSlot: 9, routePlan: [
          { swapInfo: { label: 'Raydium', inputMint: GP, outputMint: GLDX } },
          { swapInfo: { label: 'Raydium CLMM', inputMint: GLDX, outputMint: USDC } },
        ] } },
  );
  let t = 0;
  const jup = createJupiter({ baseUrl: 'https://lite-api.jup.ag/swap/v1', rps: 100, fetchImpl: f, now: () => t });
  const q = await jup.quote({ inputMint: GP, amount: '211' });
  assert.equal(q.routed, true);
  assert.equal(q.unrestricted, true);
  assert.deepEqual(q.via, [GLDX]);
  assert.equal(f.calls.length, 2, 'asked once restricted, once without');
  assert.match(f.calls[1].url, /restrictIntermediateTokens=false/);

  // the next quote for the same pair skips the restricted search that just failed
  await jup.quote({ inputMint: GP, amount: '100' });
  assert.equal(f.calls.length, 3);
  // ...but only for a while
  t += 11 * 60_000;
  await jup.quote({ inputMint: GP, amount: '100' });
  assert.equal(f.calls.length, 5);
});

test('Jupiter: when neither search finds a route, the answer is "no route" with the original reason', async () => {
  const f = mockFetch(() => ({ status: 400, body: { error: 'No routes found', errorCode: 'COULD_NOT_FIND_ANY_ROUTE' } }));
  const jup = createJupiter({ baseUrl: 'https://lite-api.jup.ag/swap/v1', rps: 100, fetchImpl: f });
  const q = await jup.quote({ inputMint: WSOL, amount: '5' });
  assert.equal(q.routed, false);
  assert.equal(q.reason, 'COULD_NOT_FIND_ANY_ROUTE');
  assert.equal(f.calls.length, 2);
});

// Swap API V2 /order: the jup.ag app's engine. On STONK, the app's quote for the whole bag ($521k, part of it
// from a market maker) was 27 times the classic quote API's ($19k), so with a key Sellable asks /order first.
const ORDER = 'https://api.jup.ag/swap/v2';
const STONK = '6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx';
const GLDX = 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re';

test('Jupiter /order: with a key, quotes come from the app engine, with no wallet sent', async () => {
  const f = mockFetch((url) =>
    url.startsWith(`${ORDER}/order?`)
      ? { body: { mode: 'ultra', router: 'jupiterz', inAmount: '44551483000000', outAmount: '521358889191', transaction: null,
          routePlan: [{ swapInfo: { label: 'JupiterZ', inputMint: STONK, outputMint: USDC }, percent: 100 }] } }
      : { status: 500, body: 'classic API should not be called' },
  );
  const jup = createJupiter({ apiKey: 'JK', baseUrl: 'https://api.jup.ag/swap/v1', orderUrl: ORDER, rps: 100, fetchImpl: f });
  const q = await jup.quote({ inputMint: STONK, amount: '44551483000000' });
  assert.equal(q.routed, true);
  assert.equal(q.outUsd, 521358.889191);
  assert.equal(q.router, 'jupiterz');
  assert.equal(q.unrestricted, false);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].url, /^https:\/\/api\.jup\.ag\/swap\/v2\/order\?inputMint=6GmA.*&outputMint=EPjF.*&amount=44551483000000$/);
  assert.ok(!f.calls[0].url.includes('taker'), 'no wallet is sent, so no transaction is built');
  assert.equal(f.calls[0].init.headers['x-api-key'], 'JK');
  assert.ok(q.endpoint.startsWith('GET api.jup.ag/swap/v2/order?') && !q.endpoint.includes('JK'));
  assert.equal(jup.status().order, true);
});

test('Jupiter /order: a key without access falls back to the classic API for the rest of the run, and says why', async () => {
  const f = mockFetch((url) =>
    url.startsWith(`${ORDER}/order?`)
      ? { status: 401, body: { error: 'Unauthorized' } }
      : { body: { inAmount: '5', outAmount: '2500000', routePlan: [{ swapInfo: { label: 'Meteora DLMM' } }] } },
  );
  const jup = createJupiter({ apiKey: 'JK', baseUrl: 'https://api.jup.ag/swap/v1', orderUrl: ORDER, rps: 100, fetchImpl: f });
  const a = await jup.quote({ inputMint: WSOL, amount: '5' });
  assert.equal(a.routed, true);
  assert.equal(a.outUsd, 2.5);
  assert.equal(f.calls.length, 2, '/order once, then the classic quote');
  await jup.quote({ inputMint: WSOL, amount: '6' });
  assert.equal(f.calls.length, 3, '/order is not asked again');
  assert.match(f.calls[2].url, /\/swap\/v1\/quote\?/);
  const st = jup.status();
  assert.equal(st.order, false);
  assert.match(st.orderOff, /401/);
});

test('Jupiter /order: no route there means the classic API is asked too (it also tries less common tokens)', async () => {
  const GP = 'HTmQz7My6MehV7bjhJ6jde8nDND1yvsz68d24LP7YgUQ';
  const f = mockFetch((url) => {
    if (url.startsWith(`${ORDER}/order?`)) return { status: 400, body: { error: 'No routes found', errorCode: 'NO_ROUTES_FOUND' } };
    if (url.includes('restrictIntermediateTokens=true')) return { status: 400, body: { error: 'No routes found', errorCode: 'COULD_NOT_FIND_ANY_ROUTE' } };
    return { body: { inAmount: '211', outAmount: '130000', routePlan: [
      { swapInfo: { label: 'Raydium', inputMint: GP, outputMint: GLDX } },
      { swapInfo: { label: 'Raydium CLMM', inputMint: GLDX, outputMint: USDC } },
    ] } };
  });
  const jup = createJupiter({ apiKey: 'JK', baseUrl: 'https://api.jup.ag/swap/v1', orderUrl: ORDER, rps: 100, fetchImpl: f });
  const q = await jup.quote({ inputMint: GP, amount: '211' });
  assert.equal(q.routed, true);
  assert.equal(q.unrestricted, true);
  assert.deepEqual(q.via, [GLDX]);
  assert.equal(jup.status().order, true, 'a missing route is not a reason to stop using /order');

  const none = mockFetch((url) => ({ status: 400, body: { error: 'No routes found', errorCode: url.includes('/v2/') ? 'NO_ROUTES_FOUND' : 'COULD_NOT_FIND_ANY_ROUTE' } }));
  const jup2 = createJupiter({ apiKey: 'JK', baseUrl: 'https://api.jup.ag/swap/v1', orderUrl: ORDER, rps: 100, fetchImpl: none });
  const n = await jup2.quote({ inputMint: GP, amount: '211' });
  assert.equal(n.routed, false);
  assert.equal(n.reason, 'NO_ROUTES_FOUND');
});

test('Jupiter /order: a route through a less common token is marked; through SOL it is not', async () => {
  // amount 1 routes through GLDx, amount 2 through SOL
  const f = mockFetch((url) => {
    const mid = new URL(url).searchParams.get('amount') === '1' ? GLDX : WSOL;
    return { body: { router: 'metis', inAmount: '1', outAmount: '1000000', routePlan: [
      { swapInfo: { label: 'A', inputMint: STONK, outputMint: mid } },
      { swapInfo: { label: 'B', inputMint: mid, outputMint: USDC } },
    ] } };
  });
  const jup = createJupiter({ apiKey: 'JK', baseUrl: 'https://api.jup.ag/swap/v1', orderUrl: ORDER, rps: 100, fetchImpl: f });
  const odd = await jup.quote({ inputMint: STONK, amount: '1' });
  assert.equal(odd.unrestricted, true);
  assert.deepEqual(odd.via, [GLDX]);
  const viaSol = await jup.quote({ inputMint: STONK, amount: '2' });
  assert.equal(viaSol.unrestricted, false);
});

test('Jupiter /order: during an outage the classic API answers, and /order is retried a minute later', async () => {
  let t = 0;
  const f = mockFetch((url) =>
    url.startsWith(`${ORDER}/order?`)
      ? { status: 503, body: 'down', headers: { 'retry-after': '0.001' } }
      : { body: { inAmount: '5', outAmount: '2500000', routePlan: [] } },
  );
  const jup = createJupiter({ apiKey: 'JK', baseUrl: 'https://api.jup.ag/swap/v1', orderUrl: ORDER, rps: 100, fetchImpl: f, now: () => t });
  const a = await jup.quote({ inputMint: WSOL, amount: '5' });
  assert.equal(a.routed, true);
  const orderCalls = () => f.calls.filter((c) => c.url.includes('/v2/')).length;
  const before = orderCalls();
  await jup.quote({ inputMint: WSOL, amount: '5' });
  assert.equal(orderCalls(), before, 'paused right after the outage');
  t += 61_000;
  await jup.quote({ inputMint: WSOL, amount: '5' });
  assert.ok(orderCalls() > before, 'asked again after a minute');
  assert.equal(jup.status().orderOff, null, 'an outage does not switch /order off for good');
});

test('a network failure says why, not just "fetch failed", and never shows a bot token', async () => {
  const failing = async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ENETUNREACH 2001:67c:4e8:f004::9:443'), { code: 'ENETUNREACH' }) });
  };
  await assert.rejects(
    fetchJson('https://api.telegram.org/bot123456:SECRET/sendMessage', { fetchImpl: failing, retries: 0 }),
    (err) => {
      assert.match(err.message, /fetch failed \(ENETUNREACH connect ENETUNREACH 2001:67c:4e8:f004::9:443\)/);
      assert.ok(!err.message.includes('SECRET'));
      return true;
    },
  );
});
