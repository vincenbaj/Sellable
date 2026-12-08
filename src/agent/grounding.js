/**
 * Grounding check for any text the agent shows (template or LLM):
 *  - every sentence that contains a figure must cite at least one fact, like [F3] or [F3, F7]
 *  - every cited ID must exist
 *  - every figure in the sentence must appear in the display value or label of a fact cited in that sentence
 * Text that fails is rejected; the agent retries the LLM once with the problems, then falls back to the template.
 */

// A figure: optional sign/$, digits with commas/decimals, optional k/M/B suffix, optional %.
// Digits glued to letters (addresses, "24h", "PEPE2") are not treated as figures.
const NUM_RE = /(?<![A-Za-z0-9_.])[-−]?\$?\d[\d,]*(?:\.\d+)?(?:\s?[kKmMbB])?%?(?![A-Za-z0-9_])/g;
const CITE_RE = /\[(F\d+(?:\s*,\s*F\d+)*)\]/g;

export function normalizeFigure(token) {
  return token.toLowerCase().replace(/[$%,\s−-]/g, '');
}

export function extractFigures(text) {
  return (String(text).match(NUM_RE) ?? []).map((t) => t.trim()).filter((t) => /\d/.test(t));
}

export function splitSentences(text) {
  return String(text)
    // "...haircut. [F4]" → "...haircut [F4]." so the citation stays with its sentence
    .replace(/([.!?])\s*(\[F\d+(?:\s*,\s*F\d+)*\])/g, ' $2$1')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function validateNarrative(text, facts) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const figuresOf = (f) => new Set(extractFigures(`${f.display} ${f.label}`).map(normalizeFigure));
  const problems = [];
  let figuresChecked = 0;
  const citedIds = new Set();

  for (const sentence of splitSentences(text)) {
    const ids = [...sentence.matchAll(CITE_RE)].flatMap((m) => m[1].split(/\s*,\s*/));
    const body = sentence.replace(CITE_RE, ' ');
    const figures = extractFigures(body);
    ids.forEach((id) => citedIds.add(id));

    for (const id of ids) {
      if (!byId.has(id)) problems.push({ sentence, issue: `cites unknown fact ${id}` });
    }
    if (figures.length && ids.length === 0) {
      problems.push({ sentence, issue: `has figures (${figures.join(', ')}) but no [F#] citation` });
      continue;
    }
    const allowed = new Set();
    for (const id of ids) if (byId.has(id)) for (const n of figuresOf(byId.get(id))) allowed.add(n);
    for (const fig of figures) {
      figuresChecked++;
      if (!allowed.has(normalizeFigure(fig))) {
        problems.push({ sentence, issue: `figure ${fig} is not in the cited facts (${ids.join(', ')})` });
      }
    }
  }
  return { ok: problems.length === 0, figuresChecked, citations: citedIds.size, problems };
}
