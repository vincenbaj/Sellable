// Exit plan and Jupiter links: what each kind of position gets, and every figure traced to a fact.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkToken } from '../src/agent/check.js';
import { validateNarrative } from '../src/agent/grounding.js';
import { scanWallet } from '../src/agent/scan.js';
import { formatCheckReply } from '../src/notify/checkbot.js';
import { renderMarkdown } from '../src/render.js';
import { USDC } from '../src/sources/solana.js';
import { fakeClients, MINTS, NOW, testConfig, WALLET } from './helpers.js';

const scan = () => scanWallet(WALLET, { clients: fakeClients(), cfg: testConfig(), now: NOW });
const bySymbol = (r) => Object.fromEntries(r.tokens.map((t) => [t.symbol, t]));
// a plan step is a sentence with its citations; the same checker that guards the AI brief must pass it
const asCitedText = (steps) => steps.map((s) => (s.factIds.length ? `${s.text.replace(/\.$/, '')} [${s.factIds.join(', ')}].` : s.text)).join(' ');

test('a thin position gets a staged plan: what sells now, how long the rest takes, every figure cited', async () => {
  const r = await scan();
  const thin = bySymbol(r).THIN;
  assert.equal(thin.exitPlan.kind, 'staged');
  const [now, rest, recheck] = thin.exitPlan.steps;
  const fact = (id) => r.facts.find((f) => f.id === id);
  assert.ok(now.text.startsWith(`Sell about ${fact(thin.factIds.sellable).display} now`));
  assert.ok(rest.text.includes(fact(thin.factIds.volume24h).display) && rest.text.includes(fact(thin.factIds.daysToExit).display));
  assert.match(recheck.text, /Check again before each sale/);
  const g = validateNarrative(asCitedText(thin.exitPlan.steps), r.facts);
  assert.ok(g.ok, JSON.stringify(g.problems));
});

test('liquid positions need one sale, dead ones get no Jupiter button, USDC gets no plan', async () => {
  const t = bySymbol(await scan());
  assert.equal(t.DEEP.exitPlan.kind, 'one-go');
  assert.equal(t.SOL.exitPlan.kind, 'one-go');
  assert.equal(t.DEAD.exitPlan.kind, 'no-route');
  assert.equal(t.USDC.exitPlan, null);
  assert.equal(t.USDC.links.jupiter, null);
  assert.equal(t.THIN.links.jupiter, `https://jup.ag/swap?sell=${MINTS.THIN}&buy=${USDC}`, 'a held position links to selling it');
});

test('before-you-buy: the plan says "straight away", and the link opens the same buy on Jupiter', async () => {
  const r = await checkToken(MINTS.THIN, { usd: 500, clients: fakeClients(), cfg: testConfig(), now: NOW });
  assert.match(r.tokens[0].exitPlan.steps[0].text, /^Sell about \$[\d,.]+ straight away/);
  assert.equal(r.links.jupiter, `https://jup.ag/swap?sell=${USDC}&buy=${MINTS.THIN}`);
  assert.ok(formatCheckReply(r, null).includes('Compare on Jupiter'));
  const md = renderMarkdown(r);
  assert.ok(md.includes('**If you buy, the way out**'));
  assert.ok(md.includes(`[compare on Jupiter](https://jup.ag/swap?sell=${USDC}&buy=${MINTS.THIN})`));
});

test('the wallet report lists the plan under each position, with a sell link where one makes sense', async () => {
  const md = renderMarkdown(await scan());
  assert.ok(md.includes('**Exit plan**'));
  assert.ok(md.includes(`[sell on Jupiter](https://jup.ag/swap?sell=${MINTS.THIN}&buy=${USDC})`));
  assert.ok(!md.includes(`sell=${MINTS.DEAD}`), 'no Jupiter link for a token with no route');
});
