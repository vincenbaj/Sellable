// End-to-end agent run against synthetic clients (no network).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateNarrative } from '../src/agent/grounding.js';
import { writeNarrative } from '../src/agent/narrative.js';
import { scanWallet } from '../src/agent/scan.js';
import { diffSnapshots, toSnapshot } from '../src/agent/watch.js';
import { renderMarkdown, renderTerminal } from '../src/render.js';
import { USDC, WSOL } from '../src/sources/solana.js';
import { fakeClients, MINTS, NOW, testConfig, WALLET } from './helpers.js';

const scan = (clientOpts, cfgOpts) => scanWallet(WALLET, { clients: fakeClients(clientOpts), cfg: testConfig(cfgOpts), now: NOW });

test('scan: totals, positions, exclusions', async () => {
  const r = await scan();
  const sym = (s) => r.tokens.find((t) => t.symbol === s);

  // DUST ($1) is below the $5 minimum, NOPRICE has no CoinGecko price.
  assert.deepEqual(r.tokens.map((t) => t.symbol).sort(), ['DEAD', 'DEEP', 'SOL', 'THIN', 'USDC']);
  assert.equal(r.notAnalyzed.length, 1);
  assert.equal(r.unpriced.length, 1);

  assert.equal(sym('USDC').method, 'par');
  assert.equal(sym('USDC').sellableUsd, 150);
  assert.ok(sym('SOL').sellableSharePct > 99);
  assert.ok(sym('DEEP').sellableSharePct > 99);
  assert.ok(sym('THIN').sellableSharePct < 50, `THIN share ${sym('THIN').sellableSharePct}`);
  assert.equal(sym('DEAD').method, 'none');
  assert.equal(sym('DEAD').sellableUsd, 0);

  const sum = r.tokens.reduce((s, t) => s + t.markUsd, 0);
  assert.ok(Math.abs(r.totals.markUsd - sum) < 1e-6);
  assert.ok(r.totals.sellableUsd < r.totals.markUsd);
  assert.ok(r.totals.haircutPct > 0);
  assert.doesNotThrow(() => JSON.stringify(r));
});

test('scan: risk flags cite facts that exist', async () => {
  const r = await scan();
  const codes = (s) => r.tokens.find((t) => t.symbol === s).flags.map((f) => f.code);
  assert.ok(codes('THIN').includes('ILLIQUID'));
  assert.ok(codes('THIN').includes('MINT_AUTHORITY'));
  const thinMint = r.tokens.find((t) => t.symbol === 'THIN').flags.find((f) => f.code === 'MINT_AUTHORITY');
  assert.match(thinMint.detail, /a regular wallet/);
  assert.equal(thinMint.severity, 'high');
  assert.ok(codes('THIN').includes('WHALE_CONCENTRATION'));
  assert.ok(codes('THIN').includes('YOUNG_POOL'));
  assert.ok(codes('THIN').includes('LOW_GT_SCORE'));
  assert.ok(codes('DEAD').includes('NO_ROUTE'));
  assert.deepEqual(codes('USDC'), [], 'USDC authorities are known-issuer, not alarms');
  assert.deepEqual(codes('DEEP'), []);

  const ids = new Set(r.facts.map((f) => f.id));
  for (const t of r.tokens) for (const f of t.flags) for (const id of f.factIds) assert.ok(ids.has(id), `${t.symbol} ${f.code} cites ${id}`);
  for (const f of r.facts) assert.ok(f.source?.provider, `${f.id} has a source`);
  for (const f of r.facts) for (const id of f.inputs ?? []) assert.ok(ids.has(id), `${f.id} input ${id} exists`);
});

test('flag details only use figures from the facts they cite', async () => {
  const r = await scan();
  for (const t of r.tokens) {
    for (const f of t.flags) {
      const check = validateNarrative(`${f.detail.replace(/\.$/, '')} [${f.factIds.join(', ')}].`, r.facts);
      assert.equal(check.ok, true, `${t.symbol} ${f.code}: ${JSON.stringify(check.problems)}`);
    }
  }
});

test('template brief passes the grounding check', async () => {
  const r = await scan();
  const n = await writeNarrative(r);
  assert.equal(n.author, 'template');
  assert.equal(n.grounding.ok, true, JSON.stringify(n.grounding.problems));
  assert.ok(n.grounding.figuresChecked >= 6);
  assert.match(n.text, /THIN/);
});

test('LLM brief: accepted when grounded, retried and replaced when not', async () => {
  const r = await scan();
  const fid = r.walletFactIds;
  const fact = (id) => r.facts.find((f) => f.id === id);

  const good = { model: 'fake', complete: async () => `Your wallet shows ${fact(fid.mark).display} but only ${fact(fid.sellable).display} is sellable [${fid.mark}, ${fid.sellable}].` };
  const ok = await writeNarrative(r, { llm: good });
  assert.equal(ok.author, 'llm:fake');

  let calls = 0;
  const bad = { model: 'fake', complete: async () => (calls++, 'You could get $999,999 out of it [F2].') };
  const fallback = await writeNarrative(r, { llm: bad });
  assert.equal(calls, 2, 'retried once with feedback');
  assert.equal(fallback.author, 'template');
  assert.ok(fallback.rejectedLlmProblems.length > 0);

  const broken = { model: 'fake', complete: async () => { throw new Error('boom'); } };
  assert.equal((await writeNarrative(r, { llm: broken })).author, 'template');
});

test('quote outage: position is "not quoted", never guessed', async () => {
  const r = await scan({ quoteError: true });
  const deep = r.tokens.find((t) => t.symbol === 'DEEP');
  assert.equal(deep.method, 'unavailable');
  assert.equal(deep.sellableUsd, null);
  assert.equal(r.totals.unquotedCount, 1);
  assert.ok(deep.errors.some((e) => /Jupiter/.test(e)));
  const n = await writeNarrative(r);
  assert.equal(n.grounding.ok, true, JSON.stringify(n.grounding.problems));
});

test('renderers produce output with attribution', async () => {
  const r = await scan();
  r.narrative = await writeNarrative(r);
  const term = renderTerminal(r, { showFacts: true });
  assert.match(term, /Data provided by CoinGecko/);
  assert.match(term, /GeckoTerminal/);
  const md = renderMarkdown(r);
  assert.match(md, /\| F1 \|/);
  assert.match(md, /\[CoinGecko\]\(https:\/\/www\.coingecko\.com\)/);
});

test('watch: liquidity pull, whale sell and new risk trigger alerts', async () => {
  const before = toSnapshot(await scan());
  const afterReport = await scan({ thinLiquidity: 2_000, holderAmount: 1_000_000, holdersUpdatedAt: '2026-12-08T06:00:00.000Z' });
  const after = toSnapshot(afterReport);
  const alerts = diffSnapshots(before, after, testConfig().watch);
  const types = alerts.map((a) => a.type);
  assert.ok(types.includes('LIQUIDITY_DROP'), types.join(','));
  assert.ok(types.includes('WHALE_SELL'), types.join(','));
  assert.ok(!alerts.some((a) => /Raydium/i.test(a.message)), 'pool vaults are not whales');

  // Nothing changed → no alerts
  assert.deepEqual(diffSnapshots(before, before, testConfig().watch), []);
  // First run → no alerts
  assert.deepEqual(diffSnapshots(null, before, testConfig().watch), []);
});

test('tokens are sorted worst-first and SOL/USDC are recognised', async () => {
  const r = await scan();
  assert.ok(['THIN', 'DEAD'].includes(r.tokens[0].symbol));
  assert.ok(r.tokens.some((t) => t.mint === WSOL && t.symbol === 'SOL'));
  assert.ok(r.tokens.some((t) => t.mint === USDC));
  assert.equal(r.worst[0].mint, MINTS.THIN);
});

test('empty wallet brief explains why and stays grounded', async () => {
  const r = await scan({}, { minPositionUsd: 1_000_000 });
  assert.equal(r.tokens.length, 0);
  const n = await writeNarrative(r);
  assert.equal(n.grounding.ok, true, JSON.stringify(n.grounding.problems));
  assert.match(n.text, /Smaller positions not analysed: 6 worth/);
  assert.match(n.text, /no price for, often spam airdrops: 1/);
});

test('listed tokens: issuer controls are info notes, not alarms', async () => {
  const r = await scan({ listed: [MINTS.THIN] });
  const thin = r.tokens.find((t) => t.symbol === 'THIN');
  const mint = thin.flags.find((f) => f.code === 'MINT_AUTHORITY');
  assert.equal(mint.severity, 'info');
  assert.match(mint.detail, /listed on CoinGecko/);
  // still thin and illiquid: those stay serious
  assert.equal(thin.flags.find((f) => f.code === 'ILLIQUID').severity, 'high');
  // not established (liquidity < $1M), so holder concentration stays a warning
  assert.notEqual(thin.flags.find((f) => f.code === 'WHALE_CONCENTRATION').severity, 'info');
  for (const f of thin.flags) {
    const check = validateNarrative(`${f.detail.replace(/\.$/, '')} [${f.factIds.join(', ')}].`, r.facts);
    assert.equal(check.ok, true, `${f.code}: ${JSON.stringify(check.problems)}`);
  }
});

test('liquid wallet brief: no "haircut" wording, still grounded, mentions risks', async () => {
  // THIN made deep, DEAD and USDC excluded by size: every analysed position is liquid
  const r = await scan({ thinLiquidity: 1e9 }, { minPositionUsd: 350 });
  assert.ok(r.totals.haircutPct < 2, `haircut ${r.totals.haircutPct}`);
  const n = await writeNarrative(r);
  assert.equal(n.grounding.ok, true, JSON.stringify(n.grounding.problems));
  assert.doesNotMatch(n.text, /haircut/);
  assert.match(n.text, /liquid at their current size/);
  assert.match(n.text, /Risks to know about/);
});

test('depth check skips positions too small to move the price', async () => {
  const r = await scan();
  // DEAD has no route; DEEP is tiny vs its depth: neither should get DEPTH_MISMATCH
  for (const t of r.tokens) {
    if (t.markUsd < (t.modelDepthUsd ?? Infinity) * 0.01) assert.ok(!t.flags.some((f) => f.code === 'DEPTH_MISMATCH'), t.symbol);
  }
});

test('native SOL carries no holder, score or pool-age facts (those describe wrapped SOL)', async () => {
  const r = await scan();
  const sol = r.tokens.find((t) => t.symbol === 'SOL');
  for (const k of ['top10', 'holderCount', 'gtScore', 'topPool', 'topPoolAge']) assert.equal(sol.factIds[k], undefined, k);
  assert.ok(sol.factIds.liquidity, 'liquidity is still reported');
  assert.deepEqual(sol.errors, [], 'skipped lookups are not errors');
});

test('watch: a drop you caused (tokens moved out) is explained and kept calm', async () => {
  const { explainChanges } = await import('../src/agent/watch.js');
  const before = toSnapshot(await scan());
  const after = toSnapshot(await scan({ drop: [MINTS.DEEP] })); // DEEP (~$2,000 sellable) moved to another wallet
  const alerts = diffSnapshots(before, after, testConfig().watch);
  const w = alerts.find((a) => a.type === 'WALLET_SELLABLE_DROP');
  assert.ok(w, 'wallet drop alert fires');
  assert.equal(w.severity, 'info');
  assert.match(w.title, /tokens moved out/);
  assert.match(w.message, /DEEP left the wallet \(−\$1,99\d\)/);
  assert.match(w.message, /Nothing changed in the market/);
  const ch = explainChanges(before, after);
  assert.equal(ch[0].cause, 'balance');
});

test('watch: selling half a position is not reported as a market drop for that token', async () => {
  const before = toSnapshot(await scan());
  const after = toSnapshot(await scan({ scale: { [MINTS.DEEP]: 0.5 } }));
  const alerts = diffSnapshots(before, after, testConfig().watch);
  assert.ok(!alerts.some((a) => a.type === 'TOKEN_SELLABLE_DROP' && a.mint === MINTS.DEEP), JSON.stringify(alerts.map((a) => a.type)));
});

test('watch: a liquidity pull stays a high-severity alarm and names the cause', async () => {
  const before = toSnapshot(await scan());
  const after = toSnapshot(await scan({ thinLiquidity: 500 }));
  const alerts = diffSnapshots(before, after, { ...testConfig().watch, sellableDropPct: 5 });
  const w = alerts.find((a) => a.type === 'WALLET_SELLABLE_DROP');
  assert.ok(w);
  assert.equal(w.severity, 'high');
  assert.match(w.message, /less THIN is sellable at the same price/);
});

test('scan: a wallet with too many different tokens stops early with a reason, before any pricing call', async () => {
  const clients = fakeClients();
  let priceCalls = 0;
  const tokenPrices = clients.coingecko.tokenPrices.bind(clients.coingecko);
  clients.coingecko.tokenPrices = (...a) => { priceCalls++; return tokenPrices(...a); };
  await assert.rejects(
    scanWallet(WALLET, { clients, cfg: testConfig({ maxBalances: 2 }), now: NOW }),
    /holds \d+ different tokens.*up to 2 tokens per scan/s,
  );
  assert.equal(priceCalls, 0);
});
