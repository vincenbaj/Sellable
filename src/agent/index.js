import { createCoinGecko } from '../sources/coingecko.js';
import { createJupiter } from '../sources/jupiter.js';
import { createSolana } from '../sources/solana.js';
import { createLlm } from './llm.js';
import { writeNarrative } from './narrative.js';
import { checkToken } from './check.js';
import { scanWallet } from './scan.js';

export function createClients(cfg) {
  return {
    coingecko: createCoinGecko(cfg.coingecko),
    solana: createSolana(cfg.solana),
    jupiter: createJupiter(cfg.jupiter),
  };
}

export { createLlm };

/** Scan + grounded written brief. */
export async function runAgent(wallet, { cfg, clients, llm = null, log = () => {} }) {
  const report = await scanWallet(wallet, { clients, cfg, log });
  report.narrative = await writeNarrative(report, { llm, log });
  return report;
}

/** Before-you-buy check + grounded brief. */
export async function runCheck(mint, { usd, cfg, clients, log = () => {} }) {
  const report = await checkToken(mint, { usd, clients, cfg, log });
  report.narrative = await writeNarrative(report, { log });
  return report;
}
