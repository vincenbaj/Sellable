// Before-you-buy check against synthetic clients (no network).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkToken } from '../src/agent/check.js';
import { validateNarrative } from '../src/agent/grounding.js';
import { writeNarrative } from '../src/agent/narrative.js';
import { renderMarkdown, renderTerminal } from '../src/render.js';
import { USDC } from '../src/sources/solana.js';
import { fakeClients, MINTS, NOW, testConfig } from './helpers.js';

const check = (mint, usd, opts = {}) => checkToken(mint, { usd, clients: fakeClients(opts), cfg: testConfig(), now: NOW });

test('thin token: real round trip, losses add up, every figure grounded', async () => {
  const r = await check(MINTS.THIN, 500);
  assert.equal(r.kind, 'check');
  assert.equal(r.check.boughtVia, 'jupiter');
  const t = r.tokens[0];
  assert.equal(t.symbol, 'THIN');
  // buying into an $8k pool costs something on entry, and selling back costs more
  assert.ok(r.check.entryLossPct > 1, `entry loss ${r.check.entryLossPct}`);
  assert.ok(r.check.roundTripLossPct > r.check.entryLossPct, 'round trip loses more than entry alone');
  assert.ok(t.fullExitUsd < 500);
  assert.ok(t.sellableUsd <= t.fullExitUsd);
  assert.ok(t.flags.some((f) => f.code === 'THIN_LIQUIDITY'));

  // the "balance" here is what the buy quote returns, cited to Jupiter, with the spend as input
  const bal = r.facts.find((f) => f.id === t.factIds.balance);
  assert.equal(bal.source.provider, 'Jupiter');
  assert.deepEqual(bal.inputs, [r.check.factIds.spend]);

  const n = await writeNarrative(r);
  assert.equal(n.grounding.ok, true, JSON.stringify(n.grounding.problems));
  assert.match(n.text, /round-trip loss/);
  assert.match(n.text, /nothing was bought/);
  for (const f of t.flags) {
    const v = validateNarrative(`${f.detail.replace(/\.$/, '')} [${f.factIds.join(', ')}].`, r.facts);
    assert.equal(v.ok, true, `${f.code}: ${JSON.stringify(v.problems)}`);
  }
  assert.doesNotThrow(() => JSON.stringify(r));
});

test('deep token: small round-trip loss reads as an easy exit', async () => {
  const r = await check(MINTS.DEEP, 100);
  assert.ok(r.check.roundTripLossPct < 2, `round trip ${r.check.roundTripLossPct}`);
  const n = await writeNarrative(r);
  assert.equal(n.grounding.ok, true, JSON.stringify(n.grounding.problems));
  assert.match(n.text, /looks easy/);
});

test('no route: falls back to the CoinGecko price for sizing and says you cannot get out', async () => {
  const r = await check(MINTS.DEAD, 50);
  assert.equal(r.check.boughtVia, 'coingecko-price');
  assert.equal(r.tokens[0].method, 'none');
  assert.ok(r.errors.some((e) => /no route to buy/.test(e)));
  const n = await writeNarrative(r);
  assert.equal(n.grounding.ok, true, JSON.stringify(n.grounding.problems));
  assert.match(n.text, /could not get out/);
});

test('bad input is refused with a clear message', async () => {
  await assert.rejects(check(USDC, 100), /USDC/);
  await assert.rejects(check(MINTS.THIN, 0), /between/);
  await assert.rejects(check('not-an-address', 100), /valid Solana token address/);
  await assert.rejects(check(MINTS.NOPRICE, 100), /no onchain price/);
});

test('renderers handle a check report', async () => {
  const r = await check(MINTS.THIN, 500);
  r.narrative = await writeNarrative(r);
  const term = renderTerminal(r, { showFacts: true });
  assert.match(term, /exit check before you buy/);
  assert.match(term, /Sell it all straight back/);
  assert.match(term, /Data provided by CoinGecko/);
  const md = renderMarkdown(r);
  assert.match(md, /# Sellable exit check: THIN/);
  assert.match(md, /Round-trip loss/);
});

test('fees above the cap: flag and brief say a small test sale already loses too much, grounded', async () => {
  const r = await check(MINTS.FEE, 200);
  const t = r.tokens[0];
  assert.equal(t.sellableUsd, 0);
  assert.ok(t.factIds.smallSaleLoss, 'small test sale fact exists');
  const flag = t.flags.find((f) => f.code === 'ILLIQUID');
  assert.match(flag.title, /Unsellable within the cap/);
  const v = validateNarrative(`${flag.detail.replace(/\.$/, '')} [${flag.factIds.join(', ')}].`, r.facts);
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  const n = await writeNarrative(r);
  assert.equal(n.grounding.ok, true, JSON.stringify(n.grounding.problems));
  assert.match(n.text, /Even a small test sale loses/);
});
