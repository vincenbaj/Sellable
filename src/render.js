// Text renderings of a report (wallet scan or before-you-buy check): terminal and a Markdown memo.
import { fmtPct, fmtSharePct, fmtUsd, shortAddr } from './lib/util.js';

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const c = { bold: paint(1), dim: paint(2), red: paint(31), green: paint(32), yellow: paint(33), cyan: paint(36) };

const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

function wrap(text, width = 96, indent = '  ') {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > width) {
      lines.push(indent + line.trim());
      line = w;
    } else line += ' ' + w;
  }
  if (line.trim()) lines.push(indent + line.trim());
  return lines.join('\n');
}

const sevColor = (sev) => (sev === 'high' ? c.red : sev === 'medium' ? c.yellow : c.dim);
const lossColor = (pct) => (pct == null ? c.dim : pct >= 20 ? c.red : pct >= 5 ? c.yellow : c.green);

export function attributionLine() {
  return 'Data provided by CoinGecko (https://www.coingecko.com) · On-chain data provided by GeckoTerminal (https://www.geckoterminal.com) · Sell quotes by Jupiter · Balances from Solana RPC';
}

// Shared lower half: why, brief, facts, warnings, attribution.
function tailLines(report, { showFacts }) {
  const out = [];
  const flagged = report.tokens.filter((t) => t.flags.some((f) => f.severity !== 'info'));
  if (flagged.length) {
    out.push(c.bold('  Why'));
    for (const t of flagged) {
      for (const f of t.flags.filter((x) => x.severity !== 'info')) {
        out.push(`  ${sevColor(f.severity)('●')} ${c.bold(t.symbol)} ${f.title}: ${f.detail} ${c.dim(`[${f.factIds.join(', ')}]`)}`);
      }
    }
    out.push('');
  }
  // what to do about it: staged exits and dead ends (positions that sell in one go need no plan)
  const isCheck = report.kind === 'check';
  const planned = report.tokens.filter((t) => t.exitPlan && (isCheck || t.exitPlan.kind !== 'one-go'));
  if (planned.length) {
    out.push(c.bold(isCheck ? '  If you buy, the way out' : '  Exit plan'));
    for (const t of planned) {
      if (!isCheck) out.push(`  ${c.bold(t.symbol)}`);
      t.exitPlan.steps.forEach((st, i) => {
        const cite = st.factIds.length ? ` ${c.dim(`[${st.factIds.join(', ')}]`)}` : '';
        out.push(`${isCheck ? '  ' : '    '}${i + 1}. ${st.text}${cite}`);
      });
    }
    out.push('');
  }
  const n = report.narrative;
  if (n) {
    const badge = n.grounding?.ok ? c.green(`grounding ✓ ${n.grounding.figuresChecked} figures traced to cited facts`) : c.red('grounding check failed');
    out.push(`${c.bold('  Brief')} ${c.dim(`(${n.author})`)} ${badge}`);
    out.push(wrap(n.text));
    out.push('');
  }
  if (showFacts) {
    out.push(c.bold('  Facts'));
    for (const f of report.facts) {
      const src =
        f.source?.provider === 'Derived'
          ? `Derived: ${f.source.formula}${f.inputs?.length ? ` from ${f.inputs.join(', ')}` : ''}`
          : `${f.source?.provider ?? ''} ${f.source?.endpoint ?? ''} ${f.source?.url ?? ''}`.trim();
      out.push(`  ${c.cyan(pad(f.id, 5))} ${pad(f.label, 58)} ${pad(f.display, 22)} ${c.dim(src)}`);
    }
    out.push('');
  }
  if (report.errors?.length || report.tokens.some((t) => t.errors?.length)) {
    out.push(c.yellow('  Data warnings'));
    const seen = new Set();
    for (const e of report.errors ?? []) if (!seen.has(e)) seen.add(e) && out.push(c.dim(`  - ${e}`));
    for (const t of report.tokens) for (const e of t.errors ?? []) if (!seen.has(e)) seen.add(e) && out.push(c.dim(`  - ${t.symbol}: ${e}`));
    out.push('');
  }
  out.push(c.dim(`  ${attributionLine()}`));
  return out;
}

function renderCheckTerminal(report, opts) {
  const fact = (id) => report.facts.find((f) => f.id === id);
  const t = report.tokens[0];
  const ids = t.factIds;
  const cf = report.check.factIds;
  const when = report.generatedAt.slice(0, 16).replace('T', ' ');
  const rt = report.check.roundTripLossPct;
  const out = [];
  out.push(`${c.bold('SELLABLE')}  exit check before you buy  ${c.bold(t.symbol)} ${c.dim(t.mint)}  ${c.dim(`${when} UTC`)}`);
  out.push('');
  out.push(`  You'd spend               ${c.bold(lpad(fact(cf.spend).display, 14))}  ${c.dim(`[${cf.spend}]`)}`);
  out.push(`  You'd receive             ${lpad(fact(ids.balance).display, 14)}  ${c.dim(`[${ids.balance}] worth ${fact(ids.mark).display} at the CoinGecko price [${ids.mark}]`)}`);
  out.push(`  Lost on entry             ${lossColor(report.check.entryLossPct)(lpad(fact(cf.entryLoss).display, 14))}  ${c.dim(`[${cf.entryLoss}] vs the CoinGecko price; Jupiter's own price can differ`)}`);
  if (t.method === 'none') {
    out.push(`  Sell it all straight back ${c.red(lpad('no route', 14))}  ${c.dim(`[${ids.sellable}] Jupiter can't sell it back for USDC`)}`);
  } else if (ids.fullExit) {
    out.push(`  Sell it all straight back ${c.bold(lossColor(rt)(lpad(fact(ids.fullExit).display, 14)))}  ${c.dim(`[${ids.fullExit}] round-trip loss ${fact(cf.roundTripLoss).display} [${cf.roundTripLoss}]`)}`);
    out.push(`  Sellable within the cap   ${lpad(fact(ids.sellable).display, 14)}  ${c.dim(`[${ids.sellable}] without losing more than ${fact(report.walletFactIds.cap).display} [${report.walletFactIds.cap}]`)}`);
  }
  out.push('');
  return [...out, ...tailLines(report, opts)].join('\n');
}

export function renderTerminal(report, { showFacts = false } = {}) {
  if (report.kind === 'check') return renderCheckTerminal(report, { showFacts });
  const fact = (id) => report.facts.find((f) => f.id === id);
  const w = report.walletFactIds;
  const out = [];
  const when = report.generatedAt.slice(0, 16).replace('T', ' ');
  out.push(`${c.bold('SELLABLE')}  wallet ${report.wallet}  ${c.dim(`${when} UTC · slot ${report.slot ?? 'n/a'}`)}`);
  out.push('');
  if (!report.tokens.length) {
    out.push(wrap(report.narrative?.text ?? 'No priced positions found.'));
    out.push('');
    out.push(c.dim(`  ${attributionLine()}`));
    return out.join('\n');
  }
  const haircut = report.totals.haircutPct;
  const sellColor = haircut >= 50 ? c.red : haircut >= 20 ? c.yellow : c.green;
  out.push(`  Wallet shows        ${c.bold(lpad(fact(w.mark).display, 12))}  ${c.dim(`[${w.mark}] balance × CoinGecko price`)}`);
  out.push(`  Sellable now        ${c.bold(sellColor(lpad(fact(w.sellable).display, 12)))}  ${c.dim(`[${w.sellable}] within ${fact(w.cap).display} slippage, real Jupiter quotes`)}`);
  out.push(`  Haircut             ${lpad(fact(w.haircut).display, 12)}  ${c.dim(`[${w.haircut}]`)}`);
  out.push(`  Dump it all at once ${lpad(fact(w.fullExit).display, 12)}  ${c.dim(`[${w.fullExit}]`)}`);
  out.push('');

  out.push(c.dim(`  ${pad('TOKEN', 10)} ${lpad('MARK', 11)} ${lpad('SELLABLE', 11)} ${lpad('SHARE', 6)} ${lpad('FULL EXIT', 11)} ${lpad('LIQUIDITY', 11)}  FLAGS`));
  for (const t of report.tokens) {
    const share = t.sellableSharePct == null ? '—' : fmtSharePct(t.sellableSharePct);
    const shareCol = t.sellableSharePct == null ? c.dim : t.sellableSharePct < 50 ? c.red : t.sellableSharePct < 90 ? c.yellow : c.green;
    const flags = t.flags.map((f) => sevColor(f.severity)(f.code)).join(' ');
    out.push(
      `  ${pad(t.symbol.slice(0, 10), 10)} ${lpad(fmtUsd(t.markUsd), 11)} ${lpad(t.sellableUsd == null ? 'not quoted' : fmtUsd(t.sellableUsd), 11)} ${shareCol(lpad(share, 6))} ${lpad(t.method === 'par' ? '—' : fmtUsd(t.fullExitUsd), 11)} ${lpad(t.liquidityUsd == null ? 'n/a' : fmtUsd(t.liquidityUsd), 11)}  ${flags || c.dim('—')}`,
    );
  }
  out.push('');
  return [...out, ...tailLines(report, { showFacts })].join('\n');
}

const md = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderMarkdown(report) {
  const fact = (id) => report.facts.find((f) => f.id === id);
  const w = report.walletFactIds;
  const when = report.generatedAt.slice(0, 16).replace('T', ' ');
  const out = [];
  if (report.kind === 'check') {
    const t = report.tokens[0];
    const cf = report.check.factIds;
    out.push(`# Sellable exit check: ${t.symbol}`);
    out.push('');
    out.push(`Token \`${t.mint}\` · generated ${when} UTC · slippage cap ${report.settings.slippageCapPct}% · read-only, nothing was bought`);
    out.push('');
    out.push('| | Value | Fact |');
    out.push('|---|---:|---|');
    out.push(`| You'd spend | ${fact(cf.spend).display} | ${cf.spend} |`);
    out.push(`| You'd receive | ${fact(t.factIds.balance).display} | ${t.factIds.balance} |`);
    out.push(`| Worth at the CoinGecko price | ${fact(t.factIds.mark).display} | ${t.factIds.mark} |`);
    out.push(`| Lost on entry (vs the CoinGecko price) | ${fact(cf.entryLoss).display} | ${cf.entryLoss} |`);
    if (t.factIds.fullExit) out.push(`| Selling it all straight back | **${fact(t.factIds.fullExit).display}** | ${t.factIds.fullExit} |`);
    out.push(`| Round-trip loss | ${fact(cf.roundTripLoss).display} | ${cf.roundTripLoss} |`);
    out.push(`| Sellable within the slippage cap | ${fact(t.factIds.sellable).display} | ${t.factIds.sellable} |`);
    out.push('');
  } else {
    out.push(`# Sellable report: ${shortAddr(report.wallet)}`);
    out.push('');
    out.push(`Wallet \`${report.wallet}\` · generated ${when} UTC · slot ${report.slot ?? 'n/a'} · slippage cap ${report.settings.slippageCapPct}%`);
    out.push('');
    if (report.tokens.length) {
      out.push('| | Value | Fact |');
      out.push('|---|---:|---|');
      out.push(`| Wallet shows (balance × CoinGecko price) | ${fact(w.mark).display} | ${w.mark} |`);
      out.push(`| Sellable now within the slippage cap | **${fact(w.sellable).display}** | ${w.sellable} |`);
      out.push(`| Haircut | ${fact(w.haircut).display} | ${w.haircut} |`);
      out.push(`| Selling everything at once | ${fact(w.fullExit).display} | ${w.fullExit} |`);
      out.push('');
    }
  }
  if (report.narrative) {
    out.push('## Brief');
    out.push('');
    out.push(report.narrative.text);
    out.push('');
    const g = report.narrative.grounding;
    out.push(`_Written by ${report.narrative.author}. Grounding check: ${g?.ok ? `passed, ${g.figuresChecked} figures traced to the facts they cite` : 'failed'}._`);
    out.push('');
  }
  if (report.tokens.length) {
    out.push(report.kind === 'check' ? '## Risk flags' : '## Positions');
    out.push('');
    for (const t of report.tokens) {
      if (report.kind !== 'check') {
        const share = t.sellableSharePct == null ? 'not quoted' : `${fmtSharePct(t.sellableSharePct)} sellable`;
        out.push(`### ${t.symbol}: ${t.sellableUsd == null ? 'not quoted' : fmtUsd(t.sellableUsd)} of ${fmtUsd(t.markUsd)} (${share})`);
        out.push('');
      }
      if (t.flags.length) {
        for (const f of t.flags) out.push(`- **${f.title}** (${f.severity}): ${f.detail} [${f.factIds.join(', ')}]`);
      } else out.push('- No risk flags.');
      if (t.exitPlan) {
        out.push('', report.kind === 'check' ? '**If you buy, the way out**' : '**Exit plan**', '');
        t.exitPlan.steps.forEach((st, i) => out.push(`${i + 1}. ${st.text}${st.factIds.length ? ` [${st.factIds.join(', ')}]` : ''}`));
        out.push('');
      }
      const links = [`[GeckoTerminal](${t.links.geckoterminal})`, `[Solscan](${t.links.solscan})`];
      if (t.links.topPool) links.push(`[deepest pool](${t.links.topPool})`);
      const jup = report.kind === 'check' ? report.links?.jupiter : t.links.jupiter;
      if (jup && t.exitPlan?.kind !== 'no-route') links.push(`[${report.kind === 'check' ? 'compare on Jupiter' : 'sell on Jupiter'}](${jup})`);
      out.push(`- Links: ${links.join(' · ')}`);
      out.push('');
    }
  }
  out.push('## Facts');
  out.push('');
  out.push('Every figure above comes from one of these. Derived figures show their formula and inputs.');
  out.push('');
  out.push('| ID | Figure | Value | Source |');
  out.push('|---|---|---|---|');
  for (const f of report.facts) {
    let src;
    if (f.source?.provider === 'Derived') src = `Derived: ${f.source.formula}${f.inputs?.length ? ` (from ${f.inputs.join(', ')})` : ''}`;
    else {
      src = f.source?.url ? `[${f.source.provider}](${f.source.url})` : f.source?.provider ?? '';
      if (f.source?.endpoint) src += ` \`${f.source.endpoint}\``;
      if (f.source?.slot) src += ` slot ${f.source.slot}`;
      if (f.source?.note) src += ` ${f.source.note}`;
    }
    out.push(`| ${f.id} | ${md(f.label)} | ${md(f.display)} | ${md(src)} |`);
  }
  out.push('');
  out.push('---');
  out.push('Data provided by [CoinGecko](https://www.coingecko.com) · On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com) · Sell quotes by [Jupiter](https://jup.ag) · Balances from Solana RPC');
  out.push('');
  return out.join('\n');
}
