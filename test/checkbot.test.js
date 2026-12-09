// Telegram check bot: parsing, reply formats, and a full round trip through the server with a fake Telegram.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkToken } from '../src/agent/check.js';
import { scanWallet } from '../src/agent/scan.js';
import { redact } from '../src/lib/http.js';
import { DEFAULT_CHECK_USD, formatCheckReply, formatWalletReply, parseCommand } from '../src/notify/checkbot.js';
import { startServer } from '../src/server.js';
import { fakeClients, MINTS, NOW, testConfig, WALLET } from './helpers.js';

test('parse: commands, a pasted address, amounts, and everything else', () => {
  assert.deepEqual(parseCommand(`/check ${MINTS.THIN} 500`), { cmd: 'check', address: MINTS.THIN, usd: 500 });
  assert.deepEqual(parseCommand(`/check@SellableBot ${MINTS.THIN} $1,500`), { cmd: 'check', address: MINTS.THIN, usd: 1500 });
  assert.deepEqual(parseCommand(`/check ${MINTS.THIN}`), { cmd: 'check', address: MINTS.THIN, usd: DEFAULT_CHECK_USD });
  assert.deepEqual(parseCommand(`  ${MINTS.THIN}  250 `), { cmd: 'check', address: MINTS.THIN, usd: 250 });
  assert.deepEqual(parseCommand(`/wallet ${WALLET}`), { cmd: 'wallet', address: WALLET });
  assert.deepEqual(parseCommand('/check'), { cmd: 'usage', of: 'check' });
  assert.deepEqual(parseCommand('/start'), { cmd: 'help' });
  assert.deepEqual(parseCommand('hello there'), { cmd: 'help' });
  assert.deepEqual(parseCommand('/price SOL'), { cmd: 'unknown' });
  assert.equal(parseCommand('   '), null);
  assert.ok(Number.isNaN(parseCommand(`/check ${MINTS.THIN} lots`).usd), 'a non-number amount is caught by the range check later');
});

test('check reply: round trip, sellable, warnings and the link, with the same numbers as the report', async () => {
  const r = await checkToken(MINTS.THIN, { usd: 500, clients: fakeClients(), cfg: testConfig(), now: NOW });
  const html = formatCheckReply(r, `http://demo.example/?mint=${MINTS.THIN}&usd=500`);
  assert.match(html, /<b>THIN<\/b>: what \$500\.00 would get you back/);
  assert.ok(html.includes(`round-trip loss`));
  assert.ok(html.includes(`Sells back within 5% slippage`));
  assert.match(html, /Warnings: .*Thin liquidity/);
  assert.ok(html.includes(`href="http://demo.example/?mint=${MINTS.THIN}&amp;usd=500"`), 'link is HTML-escaped');
  assert.ok(html.length < 4096, 'fits in one Telegram message');
});

test('wallet reply: totals and the hardest positions to sell', async () => {
  const r = await scanWallet(WALLET, { clients: fakeClients(), cfg: testConfig(), now: NOW });
  const html = formatWalletReply(r, null);
  assert.match(html, /Your wallet says: \$/);
  assert.match(html, /Sellable within 5% slippage: <b>\$/);
  assert.match(html, /Hardest to sell:\n• /);
  assert.ok(html.includes('• THIN: '));
  assert.ok(!html.includes('Full breakdown'), 'no link without PUBLIC_URL');
});

test('the bot token never appears in error messages', () => {
  assert.equal(redact('https://api.telegram.org/bot123456:AAE-secret_x/sendMessage'), 'https://api.telegram.org/bot***/sendMessage');
});

// --- full round trip: fake Telegram API -> server -> check -> edited reply ---
function fakeTelegram(messages) {
  const sent = [];
  let sends = 0;
  let pending = messages.map((m, i) => ({ update_id: i + 1, message: { message_id: 100 + i, chat: { id: 42 }, from: { id: 7 }, ...m } }));
  const reply = (body) => new Response(JSON.stringify({ ok: true, result: body }), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init) => {
    const method = String(url).split('/').pop();
    const body = init?.body ? JSON.parse(init.body) : {};
    if (method === 'getUpdates') {
      const batch = pending;
      pending = [];
      if (!batch.length) await new Promise((r) => setTimeout(r, 30));
      return reply(batch);
    }
    const entry = { method, ...body };
    sent.push(entry);
    if (method === 'sendMessage') {
      entry.returnedId = 900 + ++sends;
      return reply({ message_id: entry.returnedId });
    }
    if (method === 'getMe') return reply({ username: 'SellableTestBot' });
    return reply(true);
  };
  return { fetchImpl, sent };
}

async function withBotServer(serverOpts, messages, fn) {
  const tg = fakeTelegram(messages);
  const cfg = {
    ...testConfig(),
    coingecko: { apiKey: 'x', tier: 'pro' },
    llm: { dailyLimit: 0 },
    checkBot: { token: '123:TEST', publicUrl: 'http://demo.example' },
    server: { port: 0, host: '127.0.0.1', publicDemo: false, jobsPerIpPer10Min: 0, maxQueue: 0, trustProxy: false, ...serverOpts },
    dataDir: mkdtempSync(path.join(tmpdir(), 'sellable-bot-')),
  };
  const log = console.log;
  console.log = () => {};
  const server = startServer({ cfg, clients: fakeClients(), llm: null, telegram: null, checkBotFetch: tg.fetchImpl });
  await new Promise((r) => server.once('listening', r));
  try {
    await fn(tg.sent);
  } finally {
    await new Promise((r) => server.close(r));
    console.log = log;
  }
}

const waitFor = async (pred, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timed out waiting for the bot');
};

test('bot round trip: /check gets a "checking…" reply that is then replaced by the result with a link', async () => {
  await withBotServer({}, [{ text: `/check ${MINTS.THIN} 500` }], async (sent) => {
    await waitFor(() => sent.some((m) => m.method === 'editMessageText'));
    const placeholder = sent.find((m) => m.method === 'sendMessage');
    assert.match(placeholder.text, /^Checking .* at \$500\.00 with live quotes/);
    assert.equal(placeholder.reply_to_message_id, 100);
    const result = sent.find((m) => m.method === 'editMessageText');
    assert.equal(result.message_id, placeholder.returnedId, 'the "checking…" message is the one replaced');
    assert.match(result.text, /round-trip loss/);
    assert.ok(result.text.includes(`http://demo.example/?mint=${MINTS.THIN}&amp;usd=500`));
    assert.ok(sent.some((m) => m.method === 'setMyCommands'), 'the command menu is registered');
  });
});

test('bot round trip: limits apply per Telegram user, and bad input gets a plain answer', async () => {
  const msgs = [
    { text: `/check ${MINTS.THIN} 100` },
    { text: `/check ${MINTS.THIN} 200` },
    { text: '/check not-an-address 50' },
  ];
  await withBotServer({ publicDemo: true, jobsPerIpPer10Min: 1 }, msgs, async (sent) => {
    await waitFor(() => sent.filter((m) => m.method === 'editMessageText').length === 3);
    const results = sent.filter((m) => m.method === 'editMessageText').map((m) => m.text);
    assert.equal(results.filter((t) => /round-trip loss/.test(t)).length, 1, 'one check ran');
    assert.ok(results.some((t) => /allows 1 new checks per visitor every 10 minutes/.test(t)), 'the second was limited');
    assert.ok(results.some((t) => /doesn't look like a Solana address/.test(t)));
  });
});
