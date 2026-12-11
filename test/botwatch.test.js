// /watch through the Telegram check bot: anyone can get alerts for one wallet in their own chat, within limits.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseCommand } from '../src/notify/checkbot.js';
import { startServer } from '../src/server.js';
import { USDC, WSOL } from '../src/sources/solana.js';
import { fakeClients, MINTS, testConfig, WALLET } from './helpers.js';

const OTHER = MINTS.THIN; // any other valid address works as a "wallet" for the fakes
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ALERT = /Full breakdown<\/a> · \/unwatch to stop/;

// A fake Bot API that hands the bot one message per poll, so commands run in the order a person sends them.
function liveTelegram({ blockedChats = [] } = {}) {
  const sent = [];
  const queue = [];
  let id = 0;
  let sends = 0;
  const ok = (result) => new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init) => {
    const method = String(url).split('/').pop();
    const body = init?.body ? JSON.parse(init.body) : {};
    if (method === 'getUpdates') {
      const batch = queue.splice(0, 1);
      if (!batch.length) await sleep(15);
      return ok(batch);
    }
    if (method === 'getMe') return ok({ username: 'SellableTestBot' });
    if (method === 'setMyCommands') return ok(true);
    if (method === 'sendMessage' && blockedChats.includes(body.chat_id) && ALERT.test(body.text)) {
      return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    sent.push({ method, ...body });
    return ok(method === 'sendMessage' ? { message_id: 900 + ++sends } : true);
  };
  const push = (text, chatId = 42) => queue.push({ update_id: ++id, message: { message_id: id, chat: { id: chatId }, from: { id: chatId }, text } });
  /** Wait for a message sent after `from` (an index into `sent`) that matches. */
  const waitFor = async (pred, what, from = 0) => {
    for (let i = 0; i < 400; i++) {
      const hit = sent.slice(from).find(pred);
      if (hit) return hit;
      await sleep(15);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  return { fetchImpl, sent, push, waitFor };
}

// Holdings switch from the full wallet to one with most of it moved out, to set off an alert on the next check.
function switchableClients() {
  const before = fakeClients();
  const after = fakeClients({ drop: [MINTS.DEEP, USDC, WSOL] });
  let current = before;
  const clients = { ...before, solana: { ...before.solana, getHoldings: (...a) => current.solana.getHoldings(...a) } };
  return { clients, moveFundsOut: () => (current = after) };
}

async function withWatchBot({ maxWatches = 10, blockedChats = [], dataDir = null, publicDemo = true } = {}, fn) {
  const tg = liveTelegram({ blockedChats });
  const sw = switchableClients();
  const cfg = {
    ...testConfig(),
    coingecko: { apiKey: 'x', tier: 'pro' },
    llm: { dailyLimit: 0 },
    checkBot: { token: '123:TEST', publicUrl: 'http://demo.example', maxWatches, watchIntervalSec: 0.2, minWatchIntervalSec: 0.2 },
    server: { port: 0, host: '127.0.0.1', publicDemo, publicWatchWallets: [], jobsPerIpPer10Min: 0, maxQueue: 0, trustProxy: false },
    dataDir: dataDir ?? mkdtempSync(path.join(tmpdir(), 'sellable-botwatch-')),
  };
  const log = console.log;
  console.log = () => {};
  const server = startServer({ cfg, clients: sw.clients, llm: null, telegram: null, checkBotFetch: tg.fetchImpl });
  await new Promise((r) => server.once('listening', r));
  try {
    await fn({ tg, base: `http://127.0.0.1:${server.address().port}`, moveFundsOut: sw.moveFundsOut });
  } finally {
    await new Promise((r) => server.close(r));
    console.log = log;
  }
}

const text = (re) => (m) => re.test(m.text ?? '');
const inChat = (chatId, re) => (m) => m.chat_id === chatId && re.test(m.text ?? '');

test('parse: /watch <wallet>, /watch alone, /unwatch, and the t.me start link', () => {
  assert.deepEqual(parseCommand(`/watch ${WALLET}`), { cmd: 'watch', address: WALLET });
  assert.deepEqual(parseCommand('/watch'), { cmd: 'watching' });
  assert.deepEqual(parseCommand('/unwatch'), { cmd: 'unwatch' });
  assert.deepEqual(parseCommand(`/start watch_${WALLET}`), { cmd: 'watch', address: WALLET });
  assert.deepEqual(parseCommand('/start'), { cmd: 'help' });
});

test('/watch: a confirmation with the sellable value, alerts in that chat, then /unwatch', async () => {
  await withWatchBot({}, async ({ tg, moveFundsOut }) => {
    tg.push(`/watch ${WALLET}`);
    await tg.waitFor(text(/Starting to watch/), 'the placeholder');
    const confirmed = await tg.waitFor((m) => m.method === 'editMessageText' && /Sellable is watching/.test(m.text), 'the confirmation');
    assert.match(confirmed.text, /Sellable now: \$/);
    assert.match(confirmed.text, /I'll check it every (minute|\d+ minutes)/);
    assert.match(confirmed.text, /\/unwatch to stop/);

    let mark = tg.sent.length;
    tg.push('/watch');
    await tg.waitFor(text(new RegExp(`You're watching <code>${WALLET}</code>`)), 'the status', mark);

    mark = tg.sent.length;
    moveFundsOut();
    const alert = await tg.waitFor(inChat(42, ALERT), 'an alert in the chat', mark);
    assert.match(alert.text, /http:\/\/demo\.example\/\?wallet=/);

    mark = tg.sent.length;
    tg.push('/unwatch');
    await tg.waitFor(text(/Stopped watching/), 'the stop', mark);
    mark = tg.sent.length;
    tg.push('/watch');
    await tg.waitFor(text(/You're not watching a wallet/), 'the empty status', mark);
  });
});

test('/watch limits: one wallet per person (a new one replaces it), and a total cap for the server', async () => {
  await withWatchBot({ maxWatches: 1 }, async ({ tg }) => {
    tg.push(`/watch ${WALLET}`, 42);
    await tg.waitFor(inChat(42, /Sellable is watching/), 'first watch');
    let mark = tg.sent.length;
    tg.push(`/watch ${OTHER}`, 43);
    const full = await tg.waitFor(inChat(43, /Couldn't watch that/), 'the refusal', mark);
    assert.match(full.text, /already watching 1 wallets/);
    mark = tg.sent.length;
    tg.push(`/watch ${OTHER}`, 42);
    const replaced = await tg.waitFor(inChat(42, /Sellable is watching/), 'the replacement', mark);
    assert.match(replaced.text, new RegExp(`That replaces <code>${WALLET}</code>`));
  });
});

test('someone who blocks the bot stops being watched', async () => {
  await withWatchBot({ blockedChats: [43] }, async ({ tg, moveFundsOut }) => {
    tg.push(`/watch ${WALLET}`, 43);
    await tg.waitFor(inChat(43, /Sellable is watching/), 'the watch');
    moveFundsOut();
    let mark = tg.sent.length;
    for (let i = 0; i < 50; i++) {
      tg.push('/watch', 43);
      const reply = await tg.waitFor(inChat(43, /You're (not )?watching/), 'a status', mark);
      mark = tg.sent.length;
      if (/not watching/.test(reply.text)) return; // dropped after the 403
      await sleep(40);
    }
    assert.fail('the blocked chat was never dropped');
  });
});

test('bot watches survive a restart', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'sellable-botwatch-'));
  await withWatchBot({ dataDir }, async ({ tg }) => {
    tg.push(`/watch ${WALLET}`, 42);
    await tg.waitFor(inChat(42, /Sellable is watching/), 'the watch');
  });
  await withWatchBot({ dataDir }, async ({ tg }) => {
    tg.push('/watch', 42);
    await tg.waitFor(inChat(42, new RegExp(`You're watching <code>${WALLET}</code>`)), 'the restored watch');
  });
});

test('public demo page: where it cannot watch a wallet, it links to the bot instead', async () => {
  await withWatchBot({}, async ({ base }) => {
    let a;
    for (let i = 0; i < 100; i++) {
      a = await (await fetch(`${base}/api/alerts?wallet=${OTHER}`)).json();
      if (a.telegramWatchUrl) break; // the bot's name arrives once it has started
      await sleep(15);
    }
    assert.equal(a.watchable, false);
    assert.equal(a.telegramWatchUrl, `https://t.me/SellableTestBot?start=watch_${OTHER}`);
    assert.equal(a.watching, false);
  });
});
