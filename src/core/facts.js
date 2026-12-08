/**
 * Every figure Sellable shows is a Fact with an ID (F1, F2, ...) and a source:
 *   - provider: CoinGecko API | Solana RPC | Jupiter | Derived | Config
 *   - endpoint: the exact API request (no keys), so anyone can re-run it
 *   - url: a human page to check the figure (GeckoTerminal, Solscan)
 *   - fetchedAt: when we read it
 * Derived facts list their formula and the fact IDs they were computed from.
 * The narrative (template or LLM) may only use numbers that appear in these facts.
 */
export class FactRegistry {
  constructor() {
    this.facts = [];
    this.byKey = new Map();
  }

  add({ key, label, value, display, unit = null, source, inputs = [], formula = null, mint = null }) {
    if (this.byKey.has(key)) return this.byKey.get(key);
    const fact = {
      id: `F${this.facts.length + 1}`,
      key,
      label,
      value,
      display: display ?? String(value),
      unit,
      mint,
      source,
      inputs,
      formula,
    };
    this.facts.push(fact);
    this.byKey.set(key, fact);
    return fact;
  }

  get(key) {
    return this.byKey.get(key) ?? null;
  }

  id(key) {
    return this.byKey.get(key)?.id ?? null;
  }

  list() {
    return this.facts;
  }
}

export const derived = (formula) => ({ provider: 'Derived', formula });
