// Watch mode: rescan on an interval, compare with the last snapshot, alert on what changed.
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { SEVERITY_RANK } from '../core/analyze.js';
import { fmtPct, fmtUsd, pctDrop, shortAddr, fmtAmount } from '../lib/util.js';
import { gtPoolUrl, gtTokenUrl } from '../sources/coingecko.js';
import { solscanAccount } from '../sources/solana.js';

// Top-holder entries that are pools, exchanges or programs, not people selling.
const NON_PERSON_LABEL = /pool|amm|raydium|orca|meteora|pump|vault|lp\b|exchange|binance|okx|bybit|coinbase|kraken|bonding|program|treasury|burn/i;

/** The minimal state we keep between scans. */
export function toSnapshot(report) {
  return {
    at: report.generatedAt,
    wallet: report.wallet,
    totals: { markUsd: report.totals.markUsd, sellableUsd: report.totals.sellableUsd },
    tokens: Object.fromEntries(
      report.tokens.map((t) => [
        t.mint,
        {
          symbol: t.symbol,
          balance: t.balance,
          markUsd: t.markUsd,
          sellableUsd: t.sellableUsd,
          liquidityUsd: t.liquidityUsd,
          topPool: t.topPool?.address ?? null,
          flags: t.flags.filter((f) => f.severity === 'high').map((f) => f.code),
          holdersUpdatedAt: t.holdersUpdatedAt,
          holders: t.holders
            .filter((h) => h.address !== report.wallet)
            .map((h) => ({ address: h.address, amount: h.amount, percentage: h.percentage, label: h.label, rank: h.rank })),
        },
      ]),
    ),
  };
}

const hhmm = (iso) => (iso ? `${iso.slice(11, 16)} UTC` : 'earlier');
const money = (d) => `${d < 0 ? '−' : '+'}${fmtUsd(Math.abs(d))}`;

/**
 * Why did the sellable value move? Per position, between two snapshots:
 *   balance   – tokens left or arrived (you moved, sold or bought them)
 *   price     – the CoinGecko price fell
 *   liquidity – same balance, same price, but less of it is sellable (pool got thinner)
 */
export function explainChanges(prev, curr) {
  const mints = new Set([...Object.keys(prev.tokens), ...Object.keys(curr.tokens)]);
  const out = [];
  for (const mint of mints) {
    const p = prev.tokens[mint];
    const c = curr.tokens[mint];
    const delta = (c?.sellableUsd ?? 0) - (p?.sellableUsd ?? 0);
    if (Math.abs(delta) < 0.01) continue;
    const symbol = (c ?? p).symbol;
    let cause;
    let reason;
    if (p && !c) {
      cause = 'balance';
      reason = `${symbol} left the wallet`;
    } else if (!p && c) {
      cause = 'balance';
      reason = `${symbol} arrived in the wallet`;
    } else {
      const balDrop = p.balance > 0 && c.balance != null ? pctDrop(p.balance, c.balance) : 0;
      const markDrop = pctDrop(p.markUsd / (p.balance || 1), c.markUsd / (c.balance || 1));
      if (Math.abs(balDrop) >= 5) {
        cause = 'balance';
        reason = balDrop > 0 ? `${symbol} balance down ${fmtPct(balDrop, 0)}` : `${symbol} balance up ${fmtPct(-balDrop, 0)}`;
      } else if (markDrop >= 5) {
        cause = 'price';
        reason = `${symbol} price down ${fmtPct(markDrop, 0)}`;
      } else {
        cause = 'liquidity';
        reason = delta < 0 ? `less ${symbol} is sellable at the same price` : `more ${symbol} is sellable`;
      }
    }
    out.push({ mint, symbol, delta, cause, reason });
  }
  return out.sort((a, b) => a.delta - b.delta);
}

export function diffSnapshots(prev, curr, th) {
  const alerts = [];
  if (!prev) return alerts;
  const push = (a) => alerts.push({ wallet: curr.wallet, at: curr.at, ...a });
  const was = `${hhmm(prev.at)}`;

  // Whole wallet: sellable value dropped. Say why, position by position.
  const changes = explainChanges(prev, curr);
  const wDrop = pctDrop(prev.totals.sellableUsd, curr.totals.sellableUsd);
  if (prev.totals.sellableUsd >= 10 && wDrop >= th.sellableDropPct) {
    const losses = changes.filter((x) => x.delta < 0);
    const selfInflicted = losses.length > 0 && losses.every((x) => x.cause === 'balance');
    const why = losses
      .slice(0, 3)
      .map((x) => `${x.reason} (${money(x.delta)})`)
      .join('; ');
    push({
      type: 'WALLET_SELLABLE_DROP',
      severity: selfInflicted ? 'info' : 'high',
      cause: selfInflicted ? 'balance' : losses[0]?.cause ?? 'unknown',
      title: selfInflicted ? `Sellable value down ${fmtPct(wDrop, 0)}: tokens moved out` : 'Your sellable value dropped',
      message:
        `Sellable now: ${fmtUsd(curr.totals.sellableUsd)} (was ${fmtUsd(prev.totals.sellableUsd)} at ${was}), down ${fmtPct(wDrop, 0)}.` +
        (why ? ` Why: ${why}.` : '') +
        (selfInflicted ? ' Nothing changed in the market for the positions you still hold.' : ''),
      changes: losses.slice(0, 5),
      before: prev.totals.sellableUsd,
      after: curr.totals.sellableUsd,
      links: [{ label: 'Wallet on Solscan', url: solscanAccount(curr.wallet) }],
    });
  }

  for (const [mint, c] of Object.entries(curr.tokens)) {
    const p = prev.tokens[mint];
    if (!p) continue;
    const tokenLinks = [
      { label: 'GeckoTerminal', url: c.topPool ? gtPoolUrl(c.topPool) : gtTokenUrl(mint) },
    ];

    // Liquidity pulled.
    const lDrop = pctDrop(p.liquidityUsd, c.liquidityUsd);
    if (p.liquidityUsd > 0 && c.liquidityUsd != null && lDrop >= th.liquidityDropPct) {
      push({
        type: 'LIQUIDITY_DROP',
        severity: 'high',
        mint,
        symbol: c.symbol,
        title: `Liquidity pulled: ${c.symbol}`,
        message: `${c.symbol} liquidity on its side is ${fmtUsd(c.liquidityUsd)} (was ${fmtUsd(p.liquidityUsd)} at ${was}), down ${fmtPct(lDrop, 0)}. Your sellable value: ${fmtUsd(p.sellableUsd)} → ${fmtUsd(c.sellableUsd)}.`,
        before: p.liquidityUsd,
        after: c.liquidityUsd,
        links: tokenLinks,
      });
    }

    // Position's sellable value dropped (and the liquidity alert didn't already explain it).
    // Measured per token held, so moving or selling part of a position doesn't count as a market drop.
    const perUnit = (x) => (x.balance > 0 && x.sellableUsd != null ? x.sellableUsd / x.balance : x.sellableUsd);
    const sDrop = p.balance > 0 && c.balance > 0 ? pctDrop(perUnit(p), perUnit(c)) : pctDrop(p.sellableUsd, c.sellableUsd);
    if (p.sellableUsd >= 10 && c.sellableUsd != null && sDrop >= th.sellableDropPct && !alerts.some((a) => a.mint === mint)) {
      push({
        type: 'TOKEN_SELLABLE_DROP',
        severity: 'medium',
        mint,
        symbol: c.symbol,
        title: `Less of your ${c.symbol} is sellable`,
        message: `Sellable ${c.symbol}: ${fmtUsd(c.sellableUsd)} (was ${fmtUsd(p.sellableUsd)} at ${was}), down ${fmtPct(sDrop, 0)}. Mark value: ${fmtUsd(c.markUsd)}.`,
        before: p.sellableUsd,
        after: c.sellableUsd,
        links: tokenLinks,
      });
    }

    // A top holder sold. Only compare when CoinGecko's holder data actually refreshed.
    if (c.holders?.length && p.holders?.length && c.holdersUpdatedAt !== p.holdersUpdatedAt) {
      const now = new Map(c.holders.map((h) => [h.address, h]));
      const smallestListed = Math.min(...c.holders.map((h) => h.amount ?? Infinity));
      for (const h of p.holders) {
        if (h.label && NON_PERSON_LABEL.test(h.label)) continue;
        if (!(h.amount > 0) || (h.percentage ?? 0) < 0.5) continue;
        const cur = now.get(h.address);
        const after = cur ? cur.amount : null;
        const drop = cur ? pctDrop(h.amount, cur.amount) : null;
        if (cur && drop >= th.holderSellPct) {
          push({
            type: 'WHALE_SELL',
            severity: drop >= 50 ? 'high' : 'medium',
            mint,
            symbol: c.symbol,
            title: `Top holder selling ${c.symbol}`,
            message: `Holder #${h.rank ?? '?'} (${shortAddr(h.address)}) now has ${fmtAmount(after)} ${c.symbol} (was ${fmtAmount(h.amount)} at ${was}), down ${fmtPct(drop, 0)}. They held ${fmtPct(h.percentage, 2)} of supply.`,
            before: h.amount,
            after,
            links: [{ label: 'Holder on Solscan', url: solscanAccount(h.address) }, ...tokenLinks],
          });
        } else if (!cur && (h.rank ?? 99) <= 10 && smallestListed > 0 && smallestListed < h.amount * (1 - th.holderSellPct / 100)) {
          push({
            type: 'WHALE_EXIT',
            severity: 'medium',
            mint,
            symbol: c.symbol,
            title: `Top-10 holder left the list: ${c.symbol}`,
            message: `Holder #${h.rank} (${shortAddr(h.address)}) held ${fmtAmount(h.amount)} ${c.symbol} (${fmtPct(h.percentage, 2)} of supply) at ${was} and is no longer among the top holders.`,
            before: h.amount,
            after: null,
            links: [{ label: 'Holder on Solscan', url: solscanAccount(h.address) }, ...tokenLinks],
          });
        }
      }
    }

    // New high-severity risk (e.g. a freeze authority appeared, a route disappeared).
    for (const code of c.flags) {
      if (!p.flags.includes(code)) {
        push({
          type: 'NEW_RISK',
          severity: 'high',
          mint,
          symbol: c.symbol,
          title: `New risk on ${c.symbol}: ${code.replace(/_/g, ' ').toLowerCase()}`,
          message: `Sellable now flags ${c.symbol} with ${code}. It was not flagged at ${was}.`,
          links: tokenLinks,
        });
      }
    }
  }
  return alerts.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
}

// ---------- persistence ----------

export function stateStore(dataDir) {
  const stateDir = path.join(dataDir, 'state');
  const alertsFile = path.join(dataDir, 'alerts.jsonl');
  return {
    async load(wallet) {
      try {
        return JSON.parse(await readFile(path.join(stateDir, `${wallet}.json`), 'utf8'));
      } catch {
        return null;
      }
    },
    async save(snapshot) {
      await mkdir(stateDir, { recursive: true });
      await writeFile(path.join(stateDir, `${snapshot.wallet}.json`), JSON.stringify(snapshot, null, 2));
    },
    async appendAlerts(alerts) {
      if (!alerts.length) return;
      await mkdir(dataDir, { recursive: true });
      await appendFile(alertsFile, alerts.map((a) => JSON.stringify(a)).join('\n') + '\n');
    },
    async recentAlerts(wallet, limit = 50) {
      try {
        const lines = (await readFile(alertsFile, 'utf8')).trim().split('\n').filter(Boolean);
        return lines
          .map((l) => JSON.parse(l))
          .filter((a) => !wallet || a.wallet === wallet)
          .slice(-limit)
          .reverse();
      } catch {
        return [];
      }
    },
  };
}

/** One watch cycle: scan → diff vs saved snapshot → persist → return alerts. */
export async function watchOnce({ wallet, runScan, store, thresholds }) {
  const report = await runScan(wallet);
  const prev = await store.load(wallet);
  const curr = toSnapshot(report);
  const alerts = diffSnapshots(prev, curr, thresholds);
  await store.save(curr);
  await store.appendAlerts(alerts);
  return { report, alerts, first: !prev };
}
