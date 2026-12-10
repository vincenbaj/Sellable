import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cpmmMaxSellUsd, cpmmOutUsd, depthFromQuote, measureSellability, scaleRaw } from '../src/core/sellable.js';
import { cpmmQuoter } from './helpers.js';

const DEC = 6;
const rawFor = (ui) => String(BigInt(Math.round(ui * 10 ** DEC)));

test('model helpers are consistent', () => {
  const D = 100_000;
  const v = cpmmMaxSellUsd(5, D);
  const slip = (1 - cpmmOutUsd(v, D) / v) * 100;
  assert.ok(Math.abs(slip - 5) < 1e-9);
  assert.ok(Math.abs(depthFromQuote(v, slip) - D) < 1e-6);
  assert.equal(scaleRaw(1_000_000n, 0.5), 500_000n);
  assert.equal(scaleRaw(1_000_000n, 1), 1_000_000n);
  assert.equal(scaleRaw(1_000_000n, 0), 0n);
});

test('deep liquidity: the whole balance is sellable after one quote', async () => {
  const quoteFn = cpmmQuoter({ priceUsd: 1, decimals: DEC, depthUsd: 10_000_000 });
  const r = await measureSellability({ rawAmount: rawFor(1000), decimals: DEC, priceUsd: 1, capPct: 5, quoteFn });
  assert.equal(quoteFn.calls(), 1);
  assert.equal(r.sellableFraction, 1);
  assert.ok(r.sellableUsd > 990 && r.sellableUsd < 1000);
  assert.equal(r.method, 'jupiter');
});

test('thin liquidity: finds a size within the cap and close to the true maximum', async () => {
  const depth = 20_000;
  const quoteFn = cpmmQuoter({ priceUsd: 1, decimals: DEC, depthUsd: depth, feePct: 0.3 });
  const r = await measureSellability({ rawAmount: rawFor(10_000), decimals: DEC, priceUsd: 1, capPct: 5, quoteFn, maxQuotes: 5, modelDepthUsd: depth });
  assert.ok(quoteFn.calls() <= 5, `used ${quoteFn.calls()} quotes`);
  assert.ok(r.sellableQuote, 'found a passing quote');
  assert.ok(r.sellableQuote.slippagePct <= 5);
  // True max sale (with 0.3% fee): solve 1 - (1-f)·D/(D + v(1-f)) = 5%
  const f = 0.003;
  const trueMax = (depth * ((1 - f) / 0.95 - 1)) / (1 - f);
  assert.ok(r.sellableQuote.inUsd <= trueMax * 1.0001, 'never above the true maximum');
  assert.ok(r.sellableQuote.inUsd >= trueMax * 0.8, `within 20% of the max (got ${r.sellableQuote.inUsd}, max ${trueMax})`);
  assert.ok(r.fullExitUsd < r.markUsd * 0.7);
  assert.ok(r.fullExitSlippagePct > 5);
});

test('no route: sellable is zero and the reason is kept', async () => {
  const quoteFn = cpmmQuoter({ priceUsd: 1, decimals: DEC, depthUsd: 1000, routed: false });
  const r = await measureSellability({ rawAmount: rawFor(500), decimals: DEC, priceUsd: 1, capPct: 5, quoteFn, maxQuotes: 3 });
  assert.equal(r.method, 'none');
  assert.equal(r.sellableUsd, 0);
  assert.equal(r.noRouteReason, 'COULD_NOT_FIND_ANY_ROUTE');
  assert.ok(quoteFn.calls() <= 3);
});

test('cap below the fee floor: nothing passes, sellable is zero (not invented)', async () => {
  const quoteFn = cpmmQuoter({ priceUsd: 1, decimals: DEC, depthUsd: 1e9, feePct: 1 });
  const r = await measureSellability({ rawAmount: rawFor(100), decimals: DEC, priceUsd: 1, capPct: 0.5, quoteFn, maxQuotes: 4 });
  assert.equal(r.sellableUsd, 0);
  assert.equal(r.method, 'jupiter');
});

test('high fixed costs (3% fees, like a transfer-fee token): still finds the sellable size', async () => {
  const depth = 2_000;
  const fee = 3;
  const quoteFn = cpmmQuoter({ priceUsd: 1, decimals: DEC, depthUsd: depth, feePct: fee });
  const r = await measureSellability({ rawAmount: rawFor(400), decimals: DEC, priceUsd: 1, capPct: 5, quoteFn, maxQuotes: 5, modelDepthUsd: depth });
  assert.ok(quoteFn.calls() <= 5);
  assert.ok(r.feeFloorPct > 2.9 && r.feeFloorPct < 3.5, `fee floor ${r.feeFloorPct}`);
  // true max: 1 - (1-f)·D/(D + v(1-f)) = 5%
  const f = fee / 100;
  const trueMax = (depth * ((1 - f) / 0.95 - 1)) / (1 - f);
  assert.ok(r.sellableQuote, 'found a passing size');
  assert.ok(r.sellableQuote.slippagePct <= 5);
  assert.ok(r.sellableQuote.inUsd <= trueMax * 1.0001 && r.sellableQuote.inUsd >= trueMax * 0.75, `got ${r.sellableQuote.inUsd}, max ${trueMax}`);
});

test('fees above the cap: the small test sale fails, so nothing is sellable and we say why', async () => {
  const quoteFn = cpmmQuoter({ priceUsd: 1, decimals: DEC, depthUsd: 5_000, feePct: 7 });
  const r = await measureSellability({ rawAmount: rawFor(400), decimals: DEC, priceUsd: 1, capPct: 5, quoteFn, maxQuotes: 5 });
  assert.equal(r.sellableUsd, 0);
  assert.ok(r.probeQuote.routed && r.probeQuote.slippagePct > 5);
  assert.equal(quoteFn.calls(), 2, 'full + test sale, no wasted quotes');
});

test('loss that grows steadily with size (seen on CLAUDIA): still finds a real passing size near the cap', async () => {
  // Loss ≈ 0.2% + 93 × share sold for small sales, flattening out to about 35% for a full exit,
  // as in a live run. The old search kept aiming at exactly 5%, landed just above it three times,
  // and reported only the $31 test sale.
  const price = 0.01, balance = 31_000_000, mark = balance * price;
  let calls = 0;
  const quoteFn = async (amount) => {
    calls++;
    const inUsd = (Number(amount) / 10 ** DEC) * price;
    const share = inUsd / mark;
    const lossPct = 0.2 + 35.3 * (1 - Math.exp(-share * 93 / 35.3));
    return { routed: true, outUsd: inUsd * (1 - lossPct / 100) };
  };
  const r = await measureSellability({ rawAmount: rawFor(balance), decimals: DEC, priceUsd: price, capPct: 5, quoteFn, maxQuotes: 5 });
  assert.ok(calls <= 5, `used ${calls} quotes`);
  assert.ok(r.sellableQuote.slippagePct <= 5, 'the reported size is a quote that passed');
  // the true limit is about 5.4% of the position; anything above 4% is a useful answer, 0.01% is not
  assert.ok(r.sellableFraction > 0.04, `found ${(r.sellableFraction * 100).toFixed(2)}% of the position`);
});

// Seen on STONK: pools that hold liquidity in a price range absorb normal sales with little loss, but a sale
// too big for them gets routed through small pools instead. Selling 1.8% lost 1.4%; selling everything
// returned less than selling 1.8% did (a 99.3% loss). Fitting the pool depth to that sell-all quote made the
// market look about 200 times thinner than it is.
function rangedPoolQuoter({ price, mark, deepUsd, rangeShare, thinUsd, floorPct = 0.05 }) {
  let calls = 0;
  const quoteFn = async (amount) => {
    calls++;
    const inUsd = (Number(amount) / 10 ** DEC) * price;
    const depth = inUsd / mark <= rangeShare ? deepUsd : thinUsd;
    const out = (inUsd * (1 - floorPct / 100) * depth) / (depth + inUsd);
    return { routed: true, outUsd: out };
  };
  quoteFn.calls = () => calls;
  return quoteFn;
}

test('a sell-all quote routed through small pools does not hide the real depth (seen on STONK)', async () => {
  const price = 0.001, balance = 2_850_000_000, mark = balance * price;
  const quoteFn = rangedPoolQuoter({ price, mark, deepUsd: 3_750_000, rangeShare: 0.3, thinUsd: 18_800 });
  const r = await measureSellability({ rawAmount: rawFor(balance), decimals: DEC, priceUsd: price, capPct: 5, quoteFn, maxQuotes: 5 });
  assert.ok(quoteFn.calls() <= 5, `used ${quoteFn.calls()} quotes`);
  assert.ok(r.fullExitSlippagePct > 99, 'selling everything at once really is that bad');
  assert.ok(r.sellableQuote.slippagePct <= 5, 'the reported size is a quote that passed');
  // in the deep pools, 5% total loss is reached at about $195,000 (6.8% of the position)
  const trueMaxShare = ((5 - 0.05) / 100) * 3_750_000 / (1 - (5 - 0.05) / 100) / mark;
  assert.ok(r.sellableFraction <= trueMaxShare * 1.01, 'never above the true maximum');
  assert.ok(r.sellableFraction >= trueMaxShare * 0.8, `found ${(r.sellableFraction * 100).toFixed(2)}% of the position, the limit is ${(trueMaxShare * 100).toFixed(2)}%`);
});
