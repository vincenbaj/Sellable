# 3-minute demo script

Goal: one specific user (a Solana holder of long-tail tokens), one painful number, and an agent that does real work on live data, with every figure traceable.

## Before recording

- `npm run doctor` is all green (CoinGecko, Solana RPC, Jupiter, LLM, Telegram).
- `npm start`, then open http://127.0.0.1:8787. Run each check once beforehand so the results are cached and appear instantly on camera:
  - `/?mint=<thin token>&usd=500` (the "bad" check, e.g. ACAT `7uvLyn87LSxW2GdwdEeiwmSJwQLVrcVyo7SRVcLbbtGc`)
  - `/?mint=<deep token>&usd=500` (the "good" check, e.g. KLED `1zJX5gRnjLgmTpq5sVwkq69mNDQkCemqoasyjaPW6jm`)
  - `/?wallet=<demo wallet>`
- Have Telegram open next to the browser, and a second wallet ready to receive a transfer.
- Set `WATCH_INTERVAL_SEC=60` in `.env` so the alert arrives within a minute.

## Script

**0:00–0:20 The problem.** "Wallets show balance × last price. For long-tail Solana tokens, that number often isn't what you can actually get. Sellable is an agent that checks."

**0:20–1:00 Check before you buy.** Open the *Check before you buy* tab with the thin token at $500. "Spend $500, lose X% on the way in, get $Y back if I sell it all straight away, and only $Z of it sells within 5% slippage." Open the position: one dot per live Jupiter quote, and flags for thin liquidity, holder concentration and transfer fee, each with a fact ID. Then the deep token at $500: about 1% round trip. "Same tool, same $500, very different exits."

**1:00–1:20 Proof it's real.** Show the same $500 trade in Jupiter's own swap screen: the numbers match within a fraction of a percent. Click a fact chip in Sellable: it jumps to the exact CoinGecko endpoint, Jupiter request or Solscan link behind that number.

**1:20–1:50 The AI can't make up numbers.** Scan the demo wallet. Point at the brief: "Claude Haiku wrote this. Every figure carries the ID of the fact it came from, and code checks each one before it's shown. If the model invents a number, the draft is rejected." Point at the "Grounding check passed, N figures traced" line.

**1:50–2:40 It acts on its own.** Click *Start watching* (or run `npm run watch`). Send a position to your second wallet. Within a minute Telegram buzzes: "Sellable value down 32%: tokens moved out. Why: AVA left the wallet (−$11.75). Nothing changed in the market for the positions you still hold." "It noticed, explained why, and told my own transfer apart from a market problem. A liquidity pull or a whale selling would come through as a red alert."

**2:40–3:00 Wrap.** Built on CoinGecko onchain data (prices, liquidity, pools, holders, GT score), Solana (RPC balances, Token-2022 mint checks, wallet-vs-program authorities, Jupiter routing), and Claude for the grounded brief. End on the attribution line.

## Screenshots for the README (2–4)

1. `docs/screenshots/verdict.png`: the check tab for the thin token, with the two big numbers ("You'd spend" vs "Back in USDC")
2. `docs/screenshots/position.png`: an opened position with flags and the quote plot
3. `docs/screenshots/alerts.png`: the explained Telegram alert (or the web page's watch section)
