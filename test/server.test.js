// The web server's limits for a public deployment, against synthetic clients (no network).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startServer } from '../src/server.js';
import { fakeClients, MINTS, testConfig, WALLET } from './helpers.js';

async function withServer(serverOpts, fn, { llm = null } = {}) {
  const cfg = {
    ...testConfig(),
    coingecko: { apiKey: 'x', tier: 'pro' },
    llm: { dailyLimit: serverOpts.llmDailyLimit ?? 0 },
    server: { port: 0, host: '127.0.0.1', publicDemo: false, jobsPerIpPer10Min: 0, maxQueue: 0, trustProxy: false, ...serverOpts },
    dataDir: mkdtempSync(path.join(tmpdir(), 'sellable-srv-')),
  };
  const log = console.log;
  console.log = () => {}; // keep "Sellable is running at…" out of the test output
  const server = startServer({ cfg, clients: fakeClients(), llm, telegram: null });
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
