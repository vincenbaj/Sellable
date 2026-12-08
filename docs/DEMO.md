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

**0:00–0:15 · The gap (Usefulness).** Tab 1, top of the page.
"This Solana wallet says it's worth about $434,000. Sellable says about $161,000 of it comes out within 5% slippage. The rest only comes out at heavy losses. Most of the gap is one token." Point at the big striped block (CLAUDIA).

**0:15–0:30 · What it is (CoinGecko at work).**
"Sellable is an agent for people holding long-tail tokens. CoinGecko's onchain data says what each token is worth and why it's risky. Jupiter's live quotes say what you'd actually get. The gap between them is the product."

**0:30–1:05 · Check before you buy (Usefulness, CoinGecko, Solana).** Tab 2.
"Before buying $500 of ACAT: I'd lose about 19% on the way in, and selling it straight back returns about $349, a 30% round trip. Only about $91 of it sells back within 5%." Open the ACAT position: "Each dot is a live Jupiter quote at a different size; it stays under the 5% line up to here." Point at the flags: "Thin liquidity, 87 days to exit at 10% of daily volume, top 10 wallets hold 63%: all CoinGecko data. The 1% transfer fee is read from the token's Token-2022 mint onchain."
Tab 3: "Same $500 into KLED: about 1% round trip. Same tool, very different exits."

**1:05–1:25 · It's real (Execution).** Tab 4.
"Here's the same $500 trade in Jupiter's own app. It matches within a fraction of a percent." Back in Sellable, click a fact chip (for example F12): "Every number links to its source: the CoinGecko endpoint, the Jupiter request or the Solscan page."

**1:25–1:50 · The AI can't make up numbers (agent).** Tab 5, the brief.
"Claude wrote this brief. Every figure carries the ID of the fact it came from, and code checks each one before it's shown. If the model invents a number, the draft is rejected." Point at "Grounding check passed, N figures traced".

**1:50–2:35 · It watches for you (agent, Solana).** Still tab 5.
Click *Start watching*. In your wallet app, send the KLED to your other wallet. Cut the wait in editing ("a minute later…"). Telegram buzzes: read the alert.
"It noticed the drop, worked out the cause, and told my own transfer apart from a market problem. A liquidity pull or a top holder selling arrives as a red alert."

**2:35–3:00 · Wrap.**
"Five CoinGecko onchain endpoints: prices, liquidity, pools, holders and token scores. Solana: balances from both token programs, Token-2022 transfer fees and mint authorities read onchain, and Jupiter routing. Read-only: nothing is signed. It runs from the README with one CoinGecko key." End on the attribution line at the bottom of the page.

## Screenshots for the README (2–4)

Retake these in the same session as the recording, so the README matches what judges see:

1. `docs/screenshots/verdict.png`: tab 2, from the tabs and input down to the "Back in USDC / Lost on the round trip" legend
2. `docs/screenshots/position.png`: the opened ACAT position with flags, chart and the caption under it
3. `docs/screenshots/alerts.png`: the explained Telegram alert
