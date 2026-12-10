# 3-minute demo script

One user (someone holding long-tail Solana tokens), one painful gap (what the wallet says vs what actually comes out), and proof that every number is real. Each scene notes the judging criterion it serves.

Numbers below are from live runs on 8 Dec and will have moved. On camera, read what's on screen, never these.

## Before recording

Everything is recorded on the public site, http://129.226.192.241, the same address judges get.

1. On the server, `~/Sellable/.env` has `PUBLIC_WATCH_WALLETS=` your demo wallet, `WATCH_INTERVAL_SEC=60` (so the alert arrives within a minute), and the alerts bot's `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Then `cd ~/Sellable && git pull && bash deploy/setup.sh`: the doctor in it should be all green.
2. Stop any `npm run watch` or `npm start` on your Mac, so the alert doesn't arrive twice.
3. Open each page in **its own browser tab** and let it finish loading. Results stay on the page, so switching tabs on camera is instant. (The server only caches for 60 seconds, so don't rely on re-running. The public site also allows 10 new checks per visitor every 10 minutes; these tabs use 4.)
   - Tab 1, big wallet: `http://129.226.192.241/?wallet=4GELppbfrevo3eQ8nAywmN2irRrCeGTSmQ19vwzyTS8P`
   - Tab 2, thin token: `http://129.226.192.241/?mint=7uvLyn87LSxW2GdwdEeiwmSJwQLVrcVyo7SRVcLbbtGc&usd=500` (ACAT)
   - Tab 3, deep token: `http://129.226.192.241/?mint=1zJX5gRnjLgmTpq5sVwkq69mNDQkCemqoasyjaPW6jm&usd=500` (KLED)
   - Tab 4, Jupiter: in tab 2, click **Compare this buy on Jupiter**, type 500 in the USDC box and let the quote load
   - Tab 5, your demo wallet: `http://129.226.192.241/?wallet=DCUkLEpMciXZXTpsSDUZ637woz2KoJsfrQ3iaBrBYFkv`
4. Telegram open beside the browser. Phantom (or your wallet) ready to send some KLED from the demo wallet to your other wallet.
5. Browser zoom about 110–125% so text is readable in the video. Close unrelated tabs and hide the bookmarks bar (Cmd+Shift+B).
6. Record with Cmd+Shift+5 → "Record Selected Portion", microphone on (Options). Do one timed practice run first.

The big wallet in tab 1 is a public address found onchain. Talk about the numbers only, nothing about who owns it.

## Script

About 380 spoken words: roughly 2½ minutes of talking at a calm pace, leaving time for clicks and pauses. Figures in [brackets] are from the 8 Dec runs. Say whatever is on screen instead. If you run long, shorten scene 2 first.

### 1 · The gap (0:00–0:15) · Usefulness
**Screen:** tab 1, big wallet, top of the page.

> Hi, I'm Vincent, and this is Sellable. This Solana wallet says it's worth [$434,000]. But sell it, and only [$161,000] comes out without losing more than 5% to slippage. That gap is what Sellable measures.

### 2 · What it is (0:15–0:30) · CoinGecko at work
**Screen:** scroll down slowly to the wallet bar; point at the big striped block.

> Sellable is an AI agent for people holding long-tail tokens, like pump.fun launches. CoinGecko's onchain data says what each token is worth and how risky it is. Jupiter's live quotes say what you'd actually get.

### 3 · Check before you buy (0:30–1:15) · Usefulness, CoinGecko, Solana
**Screen:** tab 2 (ACAT at $500).

> The best time to check is before you buy. Say I put $500 into ACAT. I'd lose [19%] on the way in, and selling straight back returns just [$349], a [30%] round trip.

**Screen:** scroll down to the ACAT position (it opens by itself); point at *If you buy, the way out*.

> So Sellable plans the way out: only about [$91] sells straight away within the 5% limit. The rest needs about [87] days of small sales.

**Screen:** point at the dots, then the flags.

> Each dot is a live Jupiter quote. Why so bad? Thin liquidity, and the top ten wallets hold [63%]: all CoinGecko data. The [1%] transfer fee comes straight from the token's mint onchain.

**Screen:** tab 3 (KLED at $500).

> Same $500 into KLED: about a [1%] round trip. Very different exits.

### 4 · Proof (1:15–1:40) · Execution
**Screen:** back in tab 2, point at *Compare this buy on Jupiter*, then switch to tab 4 (the Jupiter page it opened, with $500 entered); point at the amount of ACAT it would give you.

> Are these numbers real? This button opens the same trade on Jupiter, and it gives the same amount of ACAT, within a fraction of a percent.

Point at the token amount, not Jupiter's percentage: Jupiter values the token at its own price, while Sellable's entry loss is measured against CoinGecko's price, so those percentages can differ even when the trade matches.

> Jupiter prices the one trade you type. Sellable works out the exit for every position, and keeps watching.

**Screen:** back to Sellable, click a fact chip such as F12.

> And every number links to its source: CoinGecko, Jupiter or Solscan.

### 5 · An AI that can't make up numbers (1:40–2:00) · Agent
**Screen:** tab 5 (your demo wallet), the brief; point at the grounding line.

> This is my own wallet. Claude wrote this summary, but it can't make up numbers: every figure cites a fact, and code checks each one before it's shown. An invented number gets the draft rejected.

### 6 · It keeps watching (2:00–2:35) · Agent, Solana
**Screen:** click *Start watching*, then send the KLED to your other wallet in your wallet app.

> Sellable can also keep watching. I'll start watching, then send my KLED to another wallet.

**Edit:** cut the wait. **Screen:** Telegram with the alert.

> A minute later, on Telegram: [read the alert's first line]. It worked out why my sellable value dropped: the tokens left my wallet, not the market. A pulled pool or a top holder selling would be a red alert.

### 7 · Wrap (2:35–3:00)
**Screen:** back to Sellable, scroll to the attribution line at the bottom.

> Under the hood: five CoinGecko onchain endpoints, balances from both Solana token programs, Token-2022 fees and mint authorities read onchain, and Jupiter routing. Sellable never signs anything; its Jupiter buttons hand the trade to your own wallet. Try it live, or run it with one CoinGecko key. Your wallet shows what your tokens are worth. Sellable shows what you could actually sell them for.

## Screenshots for the README (2–4)

Retake these in the same session as the recording, so the README matches what judges see:

1. `docs/screenshots/verdict.png`: tab 2, from the tabs and input down to the "Back in USDC / Lost on the round trip" legend
2. `docs/screenshots/position.png`: the opened ACAT position with the way-out plan, the Jupiter button, flags, chart and the caption under it
3. `docs/screenshots/alerts.png`: the explained Telegram alert
