# 3-minute demo script

One user (someone holding long-tail Solana tokens), one painful gap (what the wallet says vs what actually comes out), and proof that every number is real. Each scene notes the judging criterion it serves.

Numbers below are from live runs on 8 Dec and will have moved. On camera, read what's on screen, never these.

## Before recording

1. `npm run doctor`: everything green (CoinGecko, Solana RPC, Jupiter, LLM, Telegram).
2. In `.env`, set `WATCH_INTERVAL_SEC=60` so the alert arrives within a minute. Restart with `npm start`.
3. Open each page in **its own browser tab** and let it finish loading. Results stay on the page, so switching tabs on camera is instant. (The server only caches for 60 seconds, so don't rely on re-running.)
   - Tab 1, big wallet: `http://127.0.0.1:8787/?wallet=4GELppbfrevo3eQ8nAywmN2irRrCeGTSmQ19vwzyTS8P`
   - Tab 2, thin token: `http://127.0.0.1:8787/?mint=7uvLyn87LSxW2GdwdEeiwmSJwQLVrcVyo7SRVcLbbtGc&usd=500` (ACAT)
   - Tab 3, deep token: `http://127.0.0.1:8787/?mint=1zJX5gRnjLgmTpq5sVwkq69mNDQkCemqoasyjaPW6jm&usd=500` (KLED)
   - Tab 4, Jupiter's own swap page with $500 USDC → ACAT entered
   - Tab 5, your demo wallet: `http://127.0.0.1:8787/?wallet=DCUkLEpMciXZXTpsSDUZ637woz2KoJsfrQ3iaBrBYFkv`
4. Telegram open beside the browser. Phantom (or your wallet) ready to send some KLED from the demo wallet to your other wallet.
5. Browser zoom about 110–125% so text is readable in the video. Close unrelated tabs and hide the bookmarks bar (Cmd+Shift+B).
6. Record with Cmd+Shift+5 → "Record Selected Portion", microphone on (Options). Do one timed practice run first.

The big wallet in tab 1 is a public address found onchain. Talk about the numbers only, nothing about who owns it.

## Script

About 420 spoken words: roughly 2½ minutes of talking, leaving time for clicks and pauses. Figures in [brackets] are from the 8 Dec runs. Say whatever is on screen instead. If you run long, shorten scene 2 first.

### 1 · The gap (0:00–0:15) · Usefulness
**Screen:** tab 1, big wallet, top of the page.

> Hi, I'm Vincent, and this is Sellable. This Solana wallet says it's worth [$434,000]. But if you actually tried to sell, only [$161,000] comes out without losing more than 5% to slippage. That gap is what Sellable measures.

### 2 · What it is (0:15–0:30) · CoinGecko at work
**Screen:** scroll down slowly to the wallet bar; point at the big striped block.

> Sellable is an AI agent for people holding long-tail tokens, like new pump.fun launches. CoinGecko's onchain data tells it what each token is worth and why it's risky. Jupiter's live quotes tell it what you'd actually get.

### 3 · Check before you buy (0:30–1:05) · Usefulness, CoinGecko, Solana
**Screen:** tab 2 (ACAT at $500).

> The best time to check is before you buy. Say I'm about to put $500 into ACAT. I'd lose [19%] on the way in. Selling it straight back returns [$349], a [30%] round trip. And if I wanted out cheaply, losing no more than 5%, only about [$91] of it could be sold. The rest I'd be stuck with, or I'd have to take a much bigger loss.

**Screen:** open the ACAT position; point at the dots, then the flags.

> Each dot is a live Jupiter quote at a different size. And here's why it's so bad: thin liquidity, [87] days to exit, and the top ten wallets hold [63%]. That's all CoinGecko data. The [1%] transfer fee is read straight from the token's mint onchain.

**Screen:** tab 3 (KLED at $500).

> Same $500 into KLED: about a [1%] round trip. Same tool, very different exits.

### 4 · Proof (1:05–1:25) · Execution
**Screen:** tab 4 (Jupiter's swap page with the same $500 → ACAT trade); point at the amount of ACAT it would give you.

> Are these numbers real? Here's the same trade in Jupiter's own app. It gives the same amount of ACAT as Sellable's quote, within a fraction of a percent. And the round trip, $500 in and [$349] back, is real quotes from start to finish.

Point at the token amount, not Jupiter's percentage: Jupiter values the token at its own price, while Sellable's entry loss is measured against CoinGecko's price, so those percentages can differ even when the trade matches.

**Screen:** still on Jupiter's page.

> Jupiter tells you the price impact of the trade you type. Sellable works out how much you can get out of every position before the losses hit, and keeps watching for you.

**Screen:** back to Sellable, click a fact chip such as F12.

> And every number in Sellable links to its source: the CoinGecko endpoint, the Jupiter request, or the Solscan page.

### 5 · An AI that can't make up numbers (1:25–1:50) · Agent
**Screen:** tab 5 (your demo wallet), the brief; point at the grounding line.

> This is my own wallet. Claude wrote this summary, but it can't make up numbers. Every figure carries the ID of the fact it came from, and code checks each one before it's shown. If the model invents a number, the draft is rejected. Here, every figure is traced.

### 6 · It keeps watching (1:50–2:35) · Agent, Solana
**Screen:** click *Start watching*, then send the KLED to your other wallet in your wallet app.

> Sellable can also keep watching. I'll start watching, and now I'll send my KLED to another wallet.

**Edit:** cut the wait. **Screen:** Telegram with the alert.

> A minute later, Telegram: [read the alert's first line]. It saw my sellable value drop and worked out why: the tokens left my wallet, and nothing changed in the market for what I still hold. If a pool's liquidity got pulled, or a top holder started selling, this would be a red alert.

### 7 · Wrap (2:35–3:00)
**Screen:** back to Sellable, scroll to the attribution line at the bottom.

> Under the hood: five CoinGecko onchain endpoints for prices, liquidity, pools, holders and token scores. On Solana: balances from both token programs, Token-2022 fees and mint authorities read onchain, and Jupiter routing. It's read-only, nothing gets signed, and it runs from the README with one CoinGecko key. Your wallet shows what your tokens are worth. Sellable shows what you could actually sell them for.

## Screenshots for the README (2–4)

Retake these in the same session as the recording, so the README matches what judges see:

1. `docs/screenshots/verdict.png`: tab 2, from the tabs and input down to the "Back in USDC / Lost on the round trip" legend
2. `docs/screenshots/position.png`: the opened ACAT position with flags, chart and the caption under it
3. `docs/screenshots/alerts.png`: the explained Telegram alert
