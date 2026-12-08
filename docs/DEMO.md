# 3-minute demo script

Goal: show one specific user, one painful number, and the agent doing real work on live data, with every figure traceable.

## Before recording

- `npm run doctor` shows all green (CoinGecko, Solana RPC, Jupiter, optionally LLM and Telegram).
- Pick the demo wallet. Best: **your own wallet** holding a few long-tail tokens (a handful of small buys in young pools makes the gap obvious). Avoid showing a stranger's wallet.
- Run one scan beforehand so the CoinGecko cache is warm, then restart `npm start`.
- For the alert segment, set `WATCH_INTERVAL_SEC=60` in `.env` and have a second wallet ready.

## Script

**0:00–0:20 The problem.** "My wallet says this bag is worth $X. Is it? Wallets multiply balance × last price. For long-tail Solana tokens, that number often can't be sold."

**0:20–0:50 Run it.** Paste the wallet into the web UI and click *Check wallet*. While it runs, point at the progress lines: Solana RPC balances, CoinGecko onchain prices, then Jupiter quotes per position.

**0:50–1:30 The verdict.** "Wallet says $A. You could get $B, a C% haircut." Point at the hatched part of the bar. Open the worst position:
- the loss-vs-size plot is one dot per live Jupiter quote, with the 5% cap line,
- the flags (thin liquidity, whale concentration, mint authority still set, young pool) each cite a fact,
- click a fact chip: it jumps to the Facts table with the exact CoinGecko endpoint or Solscan link.

**1:30–2:00 Grounded brief.** Show the brief and the "Grounding check passed" line. If you use an LLM, say: "The model can't invent numbers. Any figure not in a cited fact gets the draft rejected." Optionally show `npm test` running the grounding tests.

**2:00–2:40 The agent acts on its own.** Click *Start watching*. To trigger a real alert, move part of one position to your second wallet. On the next check the "Your sellable value dropped" alert appears in the UI and on Telegram, with before/after values and links. (Or watch a volatile young token for a real liquidity or holder change.)

**2:40–3:00 Wrap.** Who it's for (holders of long-tail Solana tokens), what's built on CoinGecko (prices, liquidity, pools, holders, GT score), what's built on Solana (RPC balances, Token-2022 mint checks, Jupiter routing). End on the attribution line.

## Screenshots for the README (2–4)

1. `docs/screenshots/verdict.png`: the two big numbers and the wallet bar
2. `docs/screenshots/position.png`: an open position with flags and the quote plot
3. `docs/screenshots/alerts.png`: the watch section with an alert (or the Telegram message)
