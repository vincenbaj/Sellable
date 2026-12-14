# 3-minute demo script

One user (someone holding long-tail Solana tokens), one painful gap (what the wallet says vs what actually comes out), and proof that every number is real. Each scene notes the judging criterion it serves.

Numbers below are from live runs on 8 and 14 Dec and will have moved. On camera, read what's on screen, never these.

## Before recording

Everything is recorded on the public site, http://129.226.192.241, the same address judges get.

1. On the server, `~/Sellable/.env` has `PUBLIC_WATCH_WALLETS=DCUkLEpMciXZXTpsSDUZ637woz2KoJsfrQ3iaBrBYFkv` (your own demo wallet), `WATCH_INTERVAL_SEC=60` (so the alert arrives within a minute), `ALERT_SELLABLE_DROP_PCT=20`, and the alerts bot's `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Then `cd ~/Sellable && git pull && bash deploy/setup.sh`: the doctor in it should be all green.
2. Stop any `npm run watch` or `npm start` on your Mac, so the alert doesn't arrive twice.
3. Open each page in **its own browser tab** and let it finish loading. Results stay on the page, so switching tabs on camera is instant. (The server only caches for 60 seconds, so don't rely on re-running. The public site also allows 10 new checks per visitor every 10 minutes; these tabs use 4.)
   - Tab 1, big wallet: `http://129.226.192.241/?wallet=4GELppbfrevo3eQ8nAywmN2irRrCeGTSmQ19vwzyTS8P`
   - Tab 2, $500 of TWO: `http://129.226.192.241/?mint=7jHGjfwer6d7eMjvPuHJdxpRxsQk7TDZ7BxVyHEFpump&usd=500`
   - Tab 3, one of TWO's top holders (someone else's wallet), with the TWO position opened: `http://129.226.192.241/?wallet=6K6BvEW131wbkhvssFp8PsMXVXUEw8JiCDn9sGLqmePL`
   - Tab 4, Jupiter: in tab 2, click **Compare this buy on Jupiter**, type 500 in the USDC box and let the quote load
   - Tab 5, your own demo wallet: `http://129.226.192.241/?wallet=DCUkLEpMciXZXTpsSDUZ637woz2KoJsfrQ3iaBrBYFkv`
4. Telegram open beside the browser with two chats: **Sellable Alerts** (where scene 6's alert lands) and **@SellableCheck_bot**. In the bot chat, clear the history, then send `/check 7jHGjfwer6d7eMjvPuHJdxpRxsQk7TDZ7BxVyHEFpump 500` and let it reply. Don't `/watch` your demo wallet in the bot chat, or scene 6's alert arrives twice. Phantom (or your wallet) ready to send the demo wallet's KLED to your other wallet.
5. Browser zoom about 110–125% so text is readable in the video. Close unrelated tabs and hide the bookmarks bar (Cmd+Shift+B).
6. Record with Cmd+Shift+5 → "Record Selected Portion", microphone on (Options). Do one timed practice run first.

The wallets in tabs 1 and 3 are public addresses found onchain. Talk about their numbers only, nothing about who owns them.

## Script

About 400 spoken words: roughly 2½ minutes of talking at a calm pace, leaving time for clicks and pauses. Figures in [brackets] are from the 8 and 14 Dec runs. Say whatever is on screen instead. If you run long, shorten scene 2 first.

### 1 · The gap (0:00–0:15) · Usefulness
**Screen:** tab 1, big wallet. The page scrolls to the results by itself once they load.

> Hi, I'm Vincent, and this is Sellable. This Solana wallet says it's worth [$434,000]. But sell it, and only [$161,000] comes out without losing more than 5% to slippage. That gap is what Sellable measures.

### 2 · What it is (0:15–0:30) · CoinGecko at work
**Screen:** scroll down slowly to the wallet bar; point at the big striped block.

> Sellable is an AI agent for long-tail token holders. CoinGecko's onchain data shows each token's worth and risk; Jupiter's live quotes show what you'd actually get.

### 3 · Check before you buy (0:30–1:15) · Usefulness, CoinGecko, Solana
**Screen:** tab 2 (TWO at $500).

> The best time to check is before you buy. Say I put $500 into TWO, a new pump.fun token. Selling straight back returns [$486], just a [3%] round trip.

**Screen:** scroll down to the TWO position (it opens by itself); point at *If you buy, the way out*, then the liquidity and volume rows. There's no chart here: one quote was enough.

> One live Jupiter quote shows I could sell it all in one go. CoinGecko's data shows why: [$73,000] of liquidity on its side and [$2 million] of daily volume. And the mint, read onchain, shows no one can create more or freeze it.

**Screen:** tab 3 (the top holder's wallet, TWO position open); point at the dots on the chart, then *[19%] sellable* and the *You are a big part of the pool* flag.

> But that's $500. One of TWO's top holders has [$67,000] of it, [80%] of its liquidity. Each dot here is a live Jupiter quote, and only [19%] sells within 5%. Same token, very different exit.

### 4 · Proof (1:15–1:40) · Execution
**Screen:** back in tab 2, point at *Compare this buy on Jupiter*, then switch to tab 4 (the Jupiter page it opened, with $500 entered); point at the amount of TWO it would give you.

> Are these numbers real? This button opens the same trade on Jupiter, and it gives the same amount of TWO, within a fraction of a percent.

Point at the token amount, not Jupiter's percentage: Jupiter values the token at its own price, while Sellable's entry loss is measured against CoinGecko's price, so those percentages can differ even when the trade matches.

> Jupiter prices the one trade you type. Sellable works out the exit for every position, and keeps watching.

**Screen:** back to Sellable, click a fact chip such as F12.

> And every number links to its source: CoinGecko, Jupiter or Solscan.

### 5 · An AI that can't make up numbers (1:40–2:05) · Agent
**Screen:** back to tab 3, scroll down to the brief; point at each part of it as you say it, then the grounding line.

> Claude sums it up in plain English: TWO is most of the gap, a full exit takes [6.5] hours of small sales, and the pool is just [five] days old. It can't make up numbers: every figure cites a fact, and code checks each one. An invented number gets the draft rejected.

### 6 · It keeps watching (2:05–2:32) · Agent, Solana
**Screen:** tab 5 (your own demo wallet). Click *Start watching*, then send the KLED to your other wallet in your wallet app.

> Sellable can also keep watching. This one's my own wallet: I'll start watching, then send my KLED to another wallet.

**Edit:** cut the wait. **Screen:** Telegram, the Sellable Alerts chat with the alert.

> A minute later, on Telegram: [read the alert's first line]. It worked out why my sellable value dropped: my KLED left the wallet, not the market. A pulled pool or a top holder selling would be a red alert.

### 7 · Anyone can use it (2:32–2:44) · Usefulness
**Screen:** Telegram, the @SellableCheck_bot chat with the `/check` reply.

> And anyone can use it from Telegram. Message the Sellable bot: /check answers before you buy, and /watch sends alerts to your own chat.

### 8 · Wrap (2:44–3:00)
**Screen:** back to Sellable, scroll to the attribution line at the bottom.

> Under the hood: CoinGecko onchain data, Solana token programs and Token-2022 fees read onchain, and Jupiter's live routing. Sellable never signs anything. Try it at the link below. Your wallet shows what your tokens are worth. Sellable shows what you could actually sell them for.

## Screenshots for the README (2–4)

Retake these in the same session as the recording, so the README matches what judges see:

1. `docs/screenshots/verdict.png`: tab 2, from the tabs and input down to the "Back in USDC / Lost on the round trip" legend
2. `docs/screenshots/position.png`: tab 3, the top holder's opened TWO position with its flags, chart and the caption under it
3. `docs/screenshots/alerts.png`: the explained Telegram alert

Then update the caption under the screenshots in the README (it still describes ACAT), and on the server set `WATCH_INTERVAL_SEC` back to 300.
