// The written brief. The template version is always produced and always passes the grounding check;
// the LLM version is used only if it passes too.
import { validateNarrative } from './grounding.js';

const cite = (...ids) => {
  const list = ids.flat().filter(Boolean);
  return list.length ? ` [${[...new Set(list)].join(', ')}]` : '';
};

/** "a 58% haircut" but "an 11.6% loss", "an 8% haircut", "an 80% haircut" */
const aOrAn = (display) => (/^(8|1[18](\D|$))/.test(String(display).replace(/^[$-]/, '')) ? 'an' : 'a');

/** "Some sentence." + [F1] → "Some sentence [F1]." */
const withCite = (sentence, ...ids) => `${sentence.replace(/[.!?]\s*$/, '')}${cite(...ids)}.`;

export function templateNarrative(report) {
  const fact = (id) => report.facts.find((f) => f.id === id);
  const w = report.walletFactIds;
  if (!report.tokens.length) {
    const out = ['No position in this wallet is large enough to analyse.'];
    if (w.notAnalyzed) out.push(withCite(`Smaller positions not analysed: ${fact(w.notAnalyzed).display}`, w.notAnalyzed));
    if (w.unpriced) out.push(withCite(`Balances CoinGecko has no price for, often spam airdrops: ${fact(w.unpriced).display}`, w.unpriced));
    if (w.notAnalyzed) out.push('Use the --min option (or MIN_POSITION_USD) to include smaller positions.');
    return out.join(' ');
  }
  const out = [];
  if (report.totals.haircutPct >= 2) {
    out.push(
      withCite(
        `Your wallet shows ${fact(w.mark).display} at CoinGecko prices, but only ${fact(w.sellable).display} can be sold right now within the ${fact(w.cap).display} slippage cap, ${aOrAn(fact(w.haircut).display)} ${fact(w.haircut).display} haircut`,
        w.mark,
        w.sellable,
        w.cap,
        w.haircut,
      ),
    );
  } else {
    out.push(
      withCite(
        `Your wallet shows ${fact(w.mark).display} at CoinGecko prices, and ${fact(w.sellable).display} of it can be sold right now within the ${fact(w.cap).display} slippage cap, so these positions are liquid at their current size`,
        w.mark,
        w.sellable,
        w.cap,
      ),
    );
  }
  if (report.totals.unquotedCount > 0) {
    out.push('Some positions could not be quoted and are left out of the sellable total.');
  }

  const byMint = new Map(report.tokens.map((t) => [t.mint, t]));
  for (const g of report.worst.slice(0, 3)) {
    const t = byMint.get(g.mint);
    if (!t || !t.factIds.sellable || !t.factIds.mark) continue;
    const s = fact(t.factIds.sellable);
    const m = fact(t.factIds.mark);
    out.push(withCite(`${t.symbol}: ${s.display} of ${m.display} is sellable`, t.factIds.sellable, t.factIds.mark));
    const reason = t.flags.find((fl) => fl.code !== 'ILLIQUID');
    if (reason) out.push(withCite(reason.detail, reason.factIds));
  }

  // Risks that don't show up as a gap yet (thin pools, holder concentration, live authorities).
  const mentioned = new Set(report.worst.slice(0, 3).map((g) => g.mint));
  const risks = report.tokens
    .filter((t) => !mentioned.has(t.mint))
    .flatMap((t) => t.flags.filter((fl) => fl.severity !== 'info').map((fl) => ({ t, fl })))
    .sort((a, b) => (b.fl.severity === 'high') - (a.fl.severity === 'high'))
    .slice(0, 2);
  if (risks.length) {
    out.push('Risks to know about even where nothing is lost yet:');
    for (const { fl } of risks) out.push(withCite(fl.detail, fl.factIds));
  }

  if (report.totals.fullExitUsd > 0) {
    out.push(withCite(`Selling every analysed position at once would return ${fact(w.fullExit).display}`, w.fullExit));
  }
  if (w.notAnalyzed) {
    out.push(withCite(`Smaller positions not analysed: ${fact(w.notAnalyzed).display}`, w.notAnalyzed));
  }
  out.push('Watch mode keeps checking these positions and alerts you when liquidity is pulled, a top holder sells, or the sellable value drops.');
  return out.join(' ');
}

/** Brief for a before-you-buy check. Every figure comes from a cited fact. */
export function templateCheckNarrative(report) {
  const fact = (id) => report.facts.find((f) => f.id === id);
  const t = report.tokens[0];
  const ids = t.factIds;
  const c = report.check.factIds;
  const capId = report.walletFactIds.cap;
  const out = [];
  if (report.check.entryLossPct >= 0.5) {
    out.push(withCite(`Spending ${fact(c.spend).display} on ${t.symbol} gets you ${fact(ids.balance).display}, worth ${fact(ids.mark).display} at the CoinGecko price, so ${fact(c.entryLoss).display} is lost on entry`, c.spend, ids.balance, ids.mark, c.entryLoss));
  } else {
    out.push(withCite(`Spending ${fact(c.spend).display} on ${t.symbol} gets you ${fact(ids.balance).display}, worth ${fact(ids.mark).display} at the CoinGecko price`, c.spend, ids.balance, ids.mark));
  }
  if (t.method === 'none') {
    out.push(withCite(`Jupiter found no route to sell ${t.symbol} back for USDC, so right now you could not get out at all`, ids.sellable));
  } else if (t.method === 'unavailable') {
    out.push('The sell-back quote failed, so the exit could not be measured this time. Try again in a minute.');
  } else {
    const rt = report.check.roundTripLossPct;
    if (rt != null && rt >= 2) {
      out.push(withCite(`Selling it all straight back would return ${fact(ids.fullExit).display}, ${aOrAn(fact(c.roundTripLoss).display)} ${fact(c.roundTripLoss).display} round-trip loss`, ids.fullExit, c.roundTripLoss));
    } else {
      out.push(withCite(`Selling it all straight back would return ${fact(ids.fullExit).display}, so getting out at this size looks easy`, ids.fullExit));
    }
    if (ids.smallSaleLoss) {
      out.push(withCite(`Even a small test sale loses ${fact(ids.smallSaleLoss).display}, more than the ${fact(capId).display} cap, so none of it sells back within it`, ids.smallSaleLoss, capId));
    } else if (t.sellableSharePct != null && t.sellableSharePct < 95) {
      out.push(withCite(`Without losing more than ${fact(capId).display} to slippage, you could sell back only ${fact(ids.sellable).display} of it`, capId, ids.sellable));
    }
  }
  const risks = t.flags.filter((fl) => fl.severity !== 'info' && fl.code !== 'ILLIQUID' && fl.code !== 'NO_ROUTE').slice(0, 3);
  for (const fl of risks) out.push(withCite(fl.detail, fl.factIds));
  out.push('This was a read-only check: nothing was bought or signed.');
  return out.join(' ');
}

const SYSTEM = `You are Sellable, an agent that tells a Solana wallet owner how much of their portfolio they could actually sell right now.
Rules:
- Use ONLY the facts provided. If something is not in the facts, do not say it.
- Copy every figure exactly as written in a fact's value (for example "$2,104" or "12.5%"). Never round, convert, add up or compute new numbers.
- Every sentence that contains a figure must end with the IDs of the facts it uses, like [F3] or [F3, F9]. Cite every fact whose figure you use in that sentence.
- Describe risk plainly. Do not tell the user to buy, sell or hold anything.
- If the haircut is under 2%, say the positions are liquid at their current size instead of quoting the haircut.
- Only mention positions or risks that matter; skip positions whose loss is under 1% unless they carry a risk flag.
- Plain text, no markdown, no lists. 90 to 170 words. Start with one sentence comparing what the wallet shows with what is sellable, then the two or three positions with the biggest gap and why, then one sentence on what to watch.`;

function buildPrompt(report) {
  const byId = new Map(report.facts.map((f) => [f.id, f]));
  const pick = new Set(Object.values(report.walletFactIds).filter(Boolean));
  const focus = report.tokens.slice(0, 5);
  const keys = ['mark', 'sellable', 'sellableShare', 'fullExit', 'fullExitLoss', 'liquidity', 'positionShare', 'daysToExit', 'top10', 'gtScore', 'mintAuthority', 'freezeAuthority', 'topPoolAge', 'observedDepth', 'transferFee', 'permanentDelegate', 'honeypot'];
  for (const t of focus) {
    for (const k of keys) if (t.factIds[k]) pick.add(t.factIds[k]);
    for (const fl of t.flags) fl.factIds.forEach((id) => pick.add(id));
  }
  const factLines = [...pick]
    .map((id) => byId.get(id))
    .filter(Boolean)
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .map((f) => `${f.id} | ${f.label} | ${f.display}`)
    .join('\n');
  const flagLines = focus
    .flatMap((t) => t.flags.map((fl) => `${t.symbol} | ${fl.severity} | ${fl.title}: ${fl.detail} [${fl.factIds.join(', ')}]`))
    .join('\n');
  return `FACTS (id | what | value):\n${factLines}\n\nRISK FLAGS (token | severity | detail [facts]):\n${flagLines || 'none'}\n\nWrite the brief now.`;
}

export async function writeNarrative(report, { llm = null, log = () => {} } = {}) {
  if (report.kind === 'check') {
    const text = templateCheckNarrative(report);
    return { text, author: 'template', grounding: validateNarrative(text, report.facts) };
  }
  const template = templateNarrative(report);
  const templateCheck = validateNarrative(template, report.facts);
  if (!llm || !report.tokens.length) return { text: template, author: 'template', grounding: templateCheck };

  const prompt = buildPrompt(report);
  let feedback = '';
  let lastProblems = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      log(attempt === 1 ? `Writing brief with ${llm.model}` : 'Brief failed the grounding check; asking the model to fix it');
      const text = (await llm.complete({ system: SYSTEM, user: prompt + feedback })).replace(/\s+\n/g, '\n').trim();
      const check = validateNarrative(text, report.facts);
      if (check.ok && check.figuresChecked > 0) return { text, author: `llm:${llm.model}`, grounding: check, attempts: attempt };
      lastProblems = check.ok ? [{ issue: 'no figures cited' }] : check.problems;
      feedback = `\n\nYour previous draft failed the grounding check:\n${lastProblems
        .slice(0, 8)
        .map((p) => `- ${p.issue}`)
        .join('\n')}\nRewrite it following the rules exactly.`;
    } catch (err) {
      log(`LLM error: ${err.message}. Using the template brief.`);
      return { text: template, author: 'template', grounding: templateCheck, llmError: err.message };
    }
  }
  log('LLM brief rejected twice by the grounding check. Using the template brief.');
  return { text: template, author: 'template', grounding: templateCheck, rejectedLlmProblems: lastProblems };
}
