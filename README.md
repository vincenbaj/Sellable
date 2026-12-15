# Sellable

[![Tests](https://github.com/vincenbaj/Sellable/actions/workflows/test.yml/badge.svg)](https://github.com/vincenbaj/Sellable/actions/workflows/test.yml)

**Your wallet shows what your tokens are worth. Sellable shows what you could actually sell them for.**

Sellable is an AI agent for Solana holders of long-tail tokens. Give it a wallet and it:

1. reads every SPL and Token-2022 balance from Solana RPC,
2. prices them with **CoinGecko's onchain (GeckoTerminal) data**,
3. asks **Jupiter** for real sell quotes at several sizes to find how much you can sell before losing more than 5% to slippage,
4. checks liquidity, 24h volume, holder concentration, pool age, GeckoTerminal score, and the token's mint/freeze authority onchain,
5. writes a short brief where **every figure cites the fact it came from**, and rejects any text (including LLM output) that uses a number it can't trace,
6. turns that into an **exit plan** per position: what sells now within the cap, and how long the rest takes at no more than 10% of daily volume, with a button that opens the sale on Jupiter (Sellable itself never signs or trades),
7. keeps watching and alerts you (console, web UI, Telegram) when liquidity is pulled, a top holder sells, or your sellable value drops.

It also checks **before you buy**: give it a token and an amount ("$500 of this") and it quotes the buy on Jupiter, then measures how much of what you'd receive you could sell straight back. That shows the round-trip loss and the same risk flags before you spend anything.

The same checks work from **Telegram**: message the bot `/check <token> 500` (or just paste a token address) and it replies in seconds with the round trip, how much sells back within 5%, the top warning, and a link to the full breakdown. `/wallet <address>` does a whole wallet. `/watch <wallet>` keeps watching one wallet and messages you in that chat when it gets harder to sell (`/unwatch` to stop); on the website, **Get alerts on Telegram** does the same in one tap.

> A brief reads like: *Your wallet shows $X at CoinGecko prices, but only $Y can be sold right now within the 5% slippage cap, a Z% haircut [F2, F3, F1, F4].* Each [F#] links to the figure's source.

- **Demo video (3 min):** [youtu.be/HcFaIsUu4NA](https://youtu.be/HcFaIsUu4NA)
- **Live demo:** [http://129.226.192.241](http://129.226.192.241) (public demo mode: 10 new checks per visitor every 10 minutes; to watch a wallet there, use **Get alerts on Telegram**, which watches one wallet per person through the bot)

| Check before you buy | Position detail | Explained alert |
|---|---|---|
| ![verdict](docs/screenshots/verdict.png) | ![position](docs/screenshots/position.png) | ![alerts](docs/screenshots/alerts.png) |

_All three are real runs on live data, taken from the demo video: a before-you-buy check of $500 of TWO, the TWO position of one of its top holders (a public wallet), and the alert after KLED was moved out of a small demo wallet._

---

## Who it's for

People holding tokens from pump.fun, new Raydium/Meteora pools and other long-tail launches. Wallets and portfolio trackers multiply balance × last price. For a thin token that number can't be sold: dumping a $4,000 position into a pool with $8,000 on the token's side loses about a third of it to price impact. Sellable answers "how much could I actually get out, right now, and why not more?"

## Quick start

Requires **Node.js 20.12+**. No npm dependencies to install.

```bash
git clone https://github.com/vincenbaj/Sellable.git
cd Sellable
cp .env.example .env        # add COINGECKO_API_KEY (and optionally JUPITER_API_KEY, SOLANA_RPC_URL)
npm run doctor              # checks every key and API connection
npm run scan -- <WALLET>    # one-off analysis in the terminal (+ Markdown report in data/reports/)
npm start                   # web UI at http://127.0.0.1:8787
```

Other commands:

```bash
npm run scan -- <WALLET> --facts    # also list every figure with its source
npm run scan -- <WALLET> --json     # full machine-readable report
npm run check -- <TOKEN> --usd 500  # before you buy: round trip on $500 of a token
npm run watch -- <WALLET>           # rescan every 5 min and alert on changes
npm test                            # 93 offline tests (parsers, sellable search, grounding, alerts, checks, pipeline)
```

GitHub runs the same tests on Node 20, 22 and 24 after every push, from a fresh clone with no keys, and also starts the web app to check it loads. The badge at the top shows the latest result.

Keys:

| Key | Needed? | Where |
|---|---|---|
| `COINGECKO_API_KEY` | yes | Hackathon Analyst key via the access form, or any CoinGecko API key |
| `JUPITER_API_KEY` | recommended | Free at [portal.jup.ag](https://portal.jup.ag). With it, quotes come from the same engine as the jup.ag app, market makers included. Without it the rate-limited `lite-api.jup.ag` is used, with on-chain routes only |
| `SOLANA_RPC_URL` | recommended | Any mainnet RPC (public endpoint works, but is rate-limited) |
| `LLM_API_KEY` | optional | Anthropic or any OpenAI-compatible API. Without it the brief is written from a template that always passes the grounding check |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | optional | Alerts to Telegram |
| `TELEGRAM_CHECK_BOT_TOKEN`, `PUBLIC_URL` | optional | A bot people message for `/check`, `/wallet` and `/watch` (create it with @BotFather; run it on one machine only). `PUBLIC_URL` makes replies link to the full page. `CHECK_BOT_MAX_WATCHES` (default 10) and `CHECK_BOT_WATCH_INTERVAL_SEC` (default 600, at least 300) limit `/watch` |

## How CoinGecko API is used

CoinGecko is the source of every price, liquidity, volume, holder and pool figure. All calls are made with the Pro/Analyst base URL (`pro-api.coingecko.com/api/v3`).

| Endpoint | What Sellable uses it for |
|---|---|
| `GET /onchain/simple/networks/solana/token_price/{addresses}` with `include_24hr_vol`, `include_24hr_price_change`, `include_total_reserve_in_usd` | One batched call prices every token in the wallet (up to 100 per call). This is the **mark price**: the benchmark every sell quote is measured against. Tokens CoinGecko can't price are listed separately, never guessed. |
| `GET /onchain/networks/solana/tokens/{address}?include=top_pools&include_composition=true` | `total_reserve_in_usd` (the token's own side of liquidity across all pools) is the **depth model**. It seeds the search for the largest sellable size and is compared with what routing actually delivers (`DEPTH_MISMATCH` flag). Also 24h volume (used for "days to exit at 10% of volume"). |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Deepest pool, its DEX and age (`YOUNG_POOL` flag), and links to GeckoTerminal. |
| `GET /onchain/networks/solana/tokens/{address}/info` | GeckoTerminal score (`LOW_GT_SCORE`), top-10 holder share (`WHALE_CONCENTRATION`), honeypot flag, mint/freeze authority (cross-checked onchain). |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | Top holders, stored each watch cycle so the agent can detect **a top holder selling** (`WHALE_SELL` alert). Pool vaults and exchanges are filtered out by label. |
| `GET /ping` | `npm run doctor` connectivity check. |

Requests are rate-limited to stay under the Analyst plan's 500 calls/min and cached for 30s (CoinGecko's paid-plan cache interval). Every figure keeps the exact endpoint it came from (never the key), so you can re-run it. CoinGecko and GeckoTerminal are credited wherever their data appears, as the [attribution guide](https://brand.coingecko.com/resources/attribution-guide) asks.

## How Solana is used

- **Wallet reads from Solana RPC**: `getBalance` and `getTokenAccountsByOwner` (jsonParsed) for both the SPL Token program and **Token-2022**, merged per mint.
- **Onchain mint checks**: `getMultipleAccounts` (jsonParsed) reads each mint's **mint authority**, **freeze authority**, and the risky Token-2022 extensions **permanent delegate** and **transfer fee**. The chain is the source of truth for these. GeckoTerminal's values are only a fallback.
- **Wallet or program?** Sellable checks whether each authority address lies on the ed25519 curve. A regular wallet (on-curve) means one private key can mint, freeze or seize at will: a **high** risk. A program-derived address (off-curve) means a bridge, multisig or protocol controls it: **medium**. Tokens listed on CoinGecko get an **info** note instead.
- **Jupiter quotes**: selling the token into USDC at several sizes. With a key, Sellable asks Swap API V2 `GET /swap/v2/order` without a wallet, which returns a quote and no transaction. That's the engine behind the jup.ag app: on-chain routes compete with market makers (JupiterZ) and other routers, so what Sellable shows matches what the "Sell on Jupiter" button opens. This matters for big sales: for a $2.8M STONK position the app's engine returned $521k for selling it all, where on-chain routes alone returned $19k. Each quote records which router won. If `/order` finds no route, isn't available to the key, or is down, Sellable asks the classic `GET /swap/v1/quote` (on-chain routes, well-traded intermediate tokens first via `restrictIntermediateTokens=true`, then any token, as GP needs to trade through GLDx). A route through a less common token is flagged with that token. "No sell route" means no search found one. The "sellable" number is always a real routed quote.
- **Solscan links** for the wallet, each mint and each top holder, so every onchain figure can be checked in an explorer.

Sellable is read-only. It never asks for keys or signs anything.

## How the agent works

```
wallet ──► Solana RPC: balances + mint state
       ──► CoinGecko: batch prices ──► pick positions ≥ $5 (top 12 by value)
       ──► per position: CoinGecko token/pools/info/holders + Jupiter quotes
       ──► facts (F1…Fn, each with a source) + risk flags (each citing facts)
       ──► brief (LLM or template) ──► grounding check ──► report / UI / alerts
```

**Finding the sellable amount with few quotes.** Quote the full balance first. If the loss vs the CoinGecko mark is within the cap (default 5%), the whole position is sellable. Otherwise quote a small test sale (about $10) to measure fixed costs: pool fees, Token-2022 transfer fees, and any gap between the CoinGecko price and the pool. If even that loses more than the cap, nothing is sellable within it, and Sellable says so with the measured loss. If not, it models the rest as price impact (`loss = floor + v / (D + v)`), fits depth `D` to the failing quote, jumps to the size that should hit the cap, then brackets and refines (log-space bisection) until the bracket is within 20%. A sell-all quote can take a much worse route than smaller sales (a sale too big for pools that hold liquidity in a price range gets pushed through small ones), so if a passing quote loses far less than that fit predicted, Sellable refits to the passing quote instead. Liquid tokens need one quote; thin ones use up to `MAX_QUOTES_PER_TOKEN` (default 5). The reported number is the best *passing* quote, so it is a lower bound and never an extrapolation.

**Grounding.** Every number is a Fact with an ID, value, display string and source (`CoinGecko API` + endpoint + GeckoTerminal link, `Solana RPC` + slot + Solscan link, `Jupiter` + request + slot, or `Derived` + formula + input fact IDs). Before any text is shown, `validateNarrative` checks every sentence: each figure must appear in a fact *that sentence cites*. An LLM draft that fails is sent back once with the problems listed, then replaced by the template brief. If a quote request fails, that position is shown as "not quoted" and left out of the totals.

**Check before you buy.** A Jupiter quote from USDC into the token (same API as above) gives the exact amount you'd receive for your spend (falls back to the CoinGecko price if there's no buy route). That amount then goes through the same sell-back search, CoinGecko analysis and onchain mint checks as a wallet position. Reported as facts: spend, tokens received (Jupiter), value at the CoinGecko price, loss on entry, USDC back from selling it all, round-trip loss, and the sellable amount within the cap. Nothing is bought or signed.

**Watch mode.** Each cycle saves a snapshot in `data/state/`. Changes since the last snapshot raise alerts:

| Alert | Fires when (defaults, all configurable) |
|---|---|
| `WALLET_SELLABLE_DROP` | wallet sellable value down ≥ 20% |
| `LIQUIDITY_DROP` | a token's liquidity down ≥ 30% |
| `TOKEN_SELLABLE_DROP` | a position's sellable value down ≥ 20% |
| `WHALE_SELL` / `WHALE_EXIT` | a top holder's balance down ≥ 10%, or a top-10 holder drops off the list |
| `NEW_RISK` | a new high-severity flag (e.g. a route disappears, freeze authority appears) |

Every wallet-level alert explains **why** the value moved, position by position: a token **left the wallet** or its **balance changed** (you moved or sold it), its **price fell**, or **less is sellable at the same price** (the pool got thinner). Drops you caused yourself are reported as calm info notes; market and liquidity drops stay high severity. Per-token drops are measured per token held, so selling part of a position doesn't count as a market drop.

Alerts go to the console, `data/alerts.jsonl`, the web UI, and Telegram if configured.

### Risk flags

`ILLIQUID` (< 50% sellable), `NO_ROUTE`, `THIN_LIQUIDITY` (< $25k), `LARGE_POSITION` (≥ 10% of liquidity), `SLOW_EXIT` (> 3 days at 10% of daily volume), `WHALE_CONCENTRATION` (top 10 ≥ 50%), `MINT_AUTHORITY`, `FREEZE_AUTHORITY`, `PERMANENT_DELEGATE`, `TRANSFER_FEE`, `HONEYPOT`, `YOUNG_POOL` (< 7 days), `LOW_GT_SCORE` (< 30), `DEPTH_MISMATCH` (routing behaves like < 30% of reported liquidity). USDC, USDT and PYUSD keep their issuer authorities without raising alarms. Mint/freeze authority and permanent delegates are graded by who holds them: info for tokens listed on CoinGecko or verified on GeckoTerminal (bridged, wrapped and tokenized assets), medium when a program address holds them, high when a regular wallet does. Holder concentration is also info for established tokens (listed, with ≥ $1M liquidity), where exchanges and treasuries hold large balances. `DEPTH_MISMATCH` is only checked when a position is at least 1% of the reported depth, since smaller sales mostly measure fees.

## Project structure

```
src/
  cli.js              doctor | scan | watch | serve
  server.js           JSON API + web UI (node:http, no framework)
  config.js           .env loading (process.loadEnvFile)
  sources/            coingecko.js, solana.js, jupiter.js (plain fetch + parsers)
  core/               sellable.js (quote search), analyze.js (facts + flags), facts.js
  agent/              scan.js, check.js, narrative.js, grounding.js, llm.js, watch.js
  notify/telegram.js
  render.js           terminal + Markdown report
web/index.html        single-page UI
test/                 offline tests with synthetic fixtures
docs/DEMO.md          3-minute demo script
deploy/               setup script, systemd unit and Caddyfile for a public demo
```

## Running a public demo

Sellable is built to run on your own machine. To put it on a server for others to try, set `PUBLIC_DEMO=1` in that server's `.env`:

- **Watching is off, except for your own wallets.** Background rescans of strangers' wallets would run around the clock and send alerts to your Telegram, so the page explains how to run Sellable yourself instead. List your own wallets in `PUBLIC_WATCH_WALLETS` to keep watching them on the server, with alerts to your Telegram bot; watches resume after a restart. Visitors can still watch through the check bot: `/watch` takes one wallet per person, alerts go to that person's own chat, the server watches at most `CHECK_BOT_MAX_WATCHES` wallets this way (10), and checks each at most every `CHECK_BOT_WATCH_INTERVAL_SEC` (10 minutes). Each wallet is scanned once per check however many people watch it, and someone who blocks the bot stops being watched.
- **Each visitor gets 10 new scans or checks every 10 minutes** (`JOBS_PER_IP_PER_10_MIN`), and at most 6 jobs wait at once (`MAX_QUEUE`). Repeating a recent result is free.
- **`LLM_DAILY_LIMIT`** caps LLM-written briefs per day; after that the template writes them.
- **`TRUST_PROXY=1`** behind Caddy or nginx, so limits apply per visitor.
- **The systemd unit sandboxes Sellable**: it sees an empty `/home` apart from its own folder (and Node.js, read-only), so other programs and keys on the same server stay out of its reach.

On Ubuntu, `bash deploy/setup.sh [domain]` does the rest: it checks `.env`, runs the doctor and tests, installs the systemd unit (`deploy/sellable.service`) and Caddy as a reverse proxy (automatic HTTPS with a domain), and opens ports 80/443 in ufw. Keep `HOST=127.0.0.1` so only the proxy can reach the app, and keep the server's `.env` off GitHub.

## Limits

- Sellable values use quotes into USDC at scan time. Markets move, and a quote is not a fill.
- Only the top 12 positions worth $5 or more are analysed by default (`MAX_TOKENS`, `MIN_POSITION_USD`).
- Wallets holding more than 3,000 different tokens (exchanges, programs, airdrop-spam wallets) are refused with an explanation instead of spending minutes on pricing calls (`MAX_BALANCES`).
- CoinGecko's holder data is in beta. Whale alerts only compare snapshots when CoinGecko has refreshed it.
- Not financial advice. Sellable describes liquidity risk. It doesn't tell you what to buy or sell.

## Built for Long Tail (Superteam Earn × CoinGecko)

New project, built during the hackathon build window (from 1 Dec 2026). No code predates it.

## Attribution

Data provided by [CoinGecko](https://www.coingecko.com) · On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com) · Sell quotes by [Jupiter](https://jup.ag) · Balances from Solana RPC

## License

MIT
