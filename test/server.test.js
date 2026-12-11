// The web server's limits for a public deployment, against synthetic clients (no network).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startServer } from '../src/server.js';
import { fakeClients, MINTS, testConfig, WALLET } from './helpers.js';

async function withServer(serverOpts, fn, { llm = null, dataDir = null, telegram = null } = {}) {
  const cfg = {
    ...testConfig(),
    coingecko: { apiKey: 'x', tier: 'pro' },
    llm: { dailyLimit: serverOpts.llmDailyLimit ?? 0 },
    server: { port: 0, host: '127.0.0.1', publicDemo: false, jobsPerIpPer10Min: 0, maxQueue: 0, trustProxy: false, ...serverOpts },
    dataDir: dataDir ?? mkdtempSync(path.join(tmpdir(), 'sellable-srv-')),
  };
  const log = console.log;
  console.log = () => {}; // keep "Sellable is running at…" out of the test output
  const server = startServer({ cfg, clients: fakeClients(), llm, telegram });
  await new Promise((r) => server.once('listening', r));
  console.log = log;
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('public demo: each visitor gets a limited number of new checks; cached results are free', async () => {
  await withServer({ publicDemo: true, jobsPerIpPer10Min: 2 }, async (base) => {
    const check = (usd) => fetch(`${base}/api/check?mint=${MINTS.THIN}&usd=${usd}`);
    assert.equal((await check(100)).status, 200);
    assert.equal((await check(200)).status, 200);
    assert.equal((await check(100)).status, 200, 'the same check again comes from the cache and does not count');
    const third = await check(300);
    assert.equal(third.status, 429);
    assert.match((await third.json()).error, /2 new checks per visitor every 10 minutes/);
  });
});

test('public demo: watching is refused with a reason, and the page is told it is a public demo', async () => {
  await withServer({ publicDemo: true }, async (base) => {
    const res = await fetch(`${base}/api/watch?wallet=${WALLET}`, { method: 'POST' });
    assert.equal(res.status, 403);
    assert.match((await res.json()).error, /run Sellable yourself/i);
    assert.equal((await (await fetch(`${base}/api/config`)).json()).publicDemo, true);
  });
});

test('own install: no limits and watching works', async () => {
  await withServer({}, async (base) => {
    for (const usd of [100, 200, 300, 400]) assert.equal((await fetch(`${base}/api/check?mint=${MINTS.THIN}&usd=${usd}`)).status, 200);
    const res = await fetch(`${base}/api/watch?wallet=${WALLET}`, { method: 'POST' });
    assert.equal(res.status, 200);
    await fetch(`${base}/api/watch?wallet=${WALLET}`, { method: 'DELETE' });
  });
});

test('LLM daily limit: past the cap, briefs come from the template instead', async () => {
  let calls = 0;
  const llm = { model: 'fake', complete: async () => { calls++; return 'Not a grounded brief.'; } };
  await withServer({ llmDailyLimit: 1 }, async (base) => {
    await (await fetch(`${base}/api/scan?wallet=${WALLET}`)).json();
    const callsAfterFirst = calls;
    assert.ok(callsAfterFirst >= 1, 'the first scan asked the LLM');
    const second = await (await fetch(`${base}/api/scan?wallet=${WALLET}&refresh=1`)).json();
    assert.equal(calls, callsAfterFirst, 'the second scan made no LLM call');
    assert.equal(second.narrative.author, 'template');
  }, { llm });
});

test('public demo: the wallets in PUBLIC_WATCH_WALLETS can still be watched; anyone else gets the reason', async () => {
  const OTHER = MINTS.THIN; // any other valid address
  await withServer({ publicDemo: true, publicWatchWallets: [WALLET] }, async (base) => {
    const mine = await fetch(`${base}/api/watch?wallet=${WALLET}`, { method: 'POST' });
    assert.equal(mine.status, 200);
    const a = await (await fetch(`${base}/api/alerts?wallet=${WALLET}`)).json();
    assert.equal(a.watchable, true);
    assert.equal(a.watching, true);

    const other = await fetch(`${base}/api/watch?wallet=${OTHER}`, { method: 'POST' });
    assert.equal(other.status, 403);
    assert.match((await other.json()).error, /run Sellable yourself/i);
    const b = await (await fetch(`${base}/api/alerts?wallet=${OTHER}`)).json();
    assert.equal(b.watchable, false);
    assert.equal((await fetch(`${base}/api/watch?wallet=${OTHER}`, { method: 'DELETE' })).status, 403, "a visitor can't stop the owner's watch either");
    assert.equal((await fetch(`${base}/api/watch?wallet=${WALLET}`, { method: 'DELETE' })).status, 200);
  });
});

test('a watched wallet is still watched after a restart (a redeploy)', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'sellable-srv-'));
  await withServer({}, async (base) => {
    assert.equal((await fetch(`${base}/api/watch?wallet=${WALLET}&interval=120`, { method: 'POST' })).status, 200);
  }, { dataDir });
  await withServer({}, async (base) => {
    let a;
    for (let i = 0; i < 50; i++) {
      a = await (await fetch(`${base}/api/alerts?wallet=${WALLET}`)).json();
      if (a.watching) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(a.watching, true);
    assert.equal(a.intervalSec, 120);
    await fetch(`${base}/api/watch?wallet=${WALLET}`, { method: 'DELETE' });
  }, { dataDir });
  // stopped watches stay stopped
  await withServer({}, async (base) => {
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await (await fetch(`${base}/api/alerts?wallet=${WALLET}`)).json()).watching, false);
  }, { dataDir });
});

test('Start watching says so on Telegram once; a restart that restores the watch stays quiet', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'sellable-srv-'));
  const sent = [];
  const telegram = { send: async (html) => sent.push(html) };
  const waitForCheck = async (base) => {
    for (let i = 0; i < 100; i++) {
      const a = await (await fetch(`${base}/api/alerts?wallet=${WALLET}`)).json();
      if (a.lastRun) return a;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('the first check never finished');
  };
  await withServer({}, async (base) => {
    assert.equal((await fetch(`${base}/api/watch?wallet=${WALLET}`, { method: 'POST' })).status, 200);
    await waitForCheck(base);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /Sellable is watching <code>/);
    assert.match(sent[0], /Sellable now: \$/);
  }, { dataDir, telegram });
  await withServer({}, async (base) => {
    await waitForCheck(base);
    assert.equal(sent.length, 1, 'no second "watching" message after a restart');
    await fetch(`${base}/api/watch?wallet=${WALLET}`, { method: 'DELETE' });
  }, { dataDir, telegram });
});
