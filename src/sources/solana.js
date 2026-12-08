// Solana JSON-RPC, called with plain fetch (no web3.js needed for reads).
import { fetchJson, getLimiter } from '../lib/http.js';
import { chunk } from '../lib/util.js';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const WSOL = 'So11111111111111111111111111111111111111112';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export const solscanAccount = (a) => `https://solscan.io/account/${a}`;
export const solscanToken = (m) => `https://solscan.io/token/${m}`;

export function createSolana({ rpcUrl, rps = 5, fetchImpl } = {}) {
  let id = 0;
  const limiter = getLimiter(`solana:${rpcUrl}`, rps);

  async function rpc(method, params) {
    const json = await fetchJson(rpcUrl, {
      method: 'POST',
      body: { jsonrpc: '2.0', id: ++id, method, params },
      limiter,
      fetchImpl,
    });
    if (json?.error) throw new Error(`Solana RPC ${method} failed: ${json.error.message ?? JSON.stringify(json.error)}`);
    return json?.result;
  }

  return {
    rpcUrl,
    rpc,

    async getSlot() {
      return rpc('getSlot', [{ commitment: 'confirmed' }]);
    },

    /** SOL + every SPL / Token-2022 balance the wallet holds, merged per mint. */
    async getHoldings(owner) {
      const cfg = { encoding: 'jsonParsed', commitment: 'confirmed' };
      const [balance, legacy, token2022] = await Promise.all([
        rpc('getBalance', [owner, { commitment: 'confirmed' }]),
        rpc('getTokenAccountsByOwner', [owner, { programId: TOKEN_PROGRAM }, cfg]),
        rpc('getTokenAccountsByOwner', [owner, { programId: TOKEN_2022_PROGRAM }, cfg]),
      ]);
      return {
        slot: legacy?.context?.slot ?? null,
        fetchedAt: new Date().toISOString(),
        holdings: parseHoldings({
          lamports: balance?.value ?? 0,
          legacy: legacy?.value ?? [],
          token2022: token2022?.value ?? [],
        }),
      };
    },

    /** Onchain mint state: mint/freeze authority and risky Token-2022 extensions. */
    async getMintInfo(mints) {
      const out = new Map();
      let slot = null;
      for (const group of chunk(mints, 100)) {
        const res = await rpc('getMultipleAccounts', [group, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
        slot = res?.context?.slot ?? slot;
        (res?.value ?? []).forEach((acc, i) => {
          const parsed = parseMintAccount(acc);
          if (parsed) out.set(group[i], { ...parsed, slot });
        });
      }
      return { mints: out, slot, fetchedAt: new Date().toISOString() };
    },
  };
}

// ---------- parsers (exported for tests) ----------

export function parseHoldings({ lamports = 0, legacy = [], token2022 = [] }) {
  const byMint = new Map();
  const add = (acc, program) => {
    const info = acc?.account?.data?.parsed?.info;
    const amount = info?.tokenAmount?.amount;
    if (!info?.mint || amount == null) return;
    const raw = BigInt(amount);
    if (raw === 0n) return;
    const cur = byMint.get(info.mint) ?? { mint: info.mint, raw: 0n, decimals: info.tokenAmount.decimals, program, accounts: 0, native: false };
    cur.raw += raw;
    cur.accounts += 1;
    byMint.set(info.mint, cur);
  };
  legacy.forEach((a) => add(a, 'spl-token'));
  token2022.forEach((a) => add(a, 'spl-token-2022'));

  if (lamports > 0) {
    const wsol = byMint.get(WSOL);
    if (wsol) {
      wsol.raw += BigInt(lamports);
      wsol.native = true;
    } else {
      byMint.set(WSOL, { mint: WSOL, raw: BigInt(lamports), decimals: 9, program: 'native', accounts: 1, native: true });
    }
  }

  // BigInt never leaves this module: it can't be JSON-serialised.
  return [...byMint.values()].map(({ raw, ...h }) => ({
    ...h,
    rawAmount: raw.toString(),
    uiAmount: Number(raw) / 10 ** h.decimals,
  }));
}

export function parseMintAccount(acc) {
  const parsed = acc?.data?.parsed;
  if (!parsed || parsed.type !== 'mint') return null;
  const info = parsed.info ?? {};
  const ext = Array.isArray(info.extensions) ? info.extensions : [];
  const find = (name) => ext.find((e) => e?.extension === name)?.state ?? null;
  const fee = find('transferFeeConfig');
  const delegate = find('permanentDelegate');
  return {
    program: acc?.data?.program ?? null,
    decimals: info.decimals ?? null,
    supply: info.supply ?? null,
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    permanentDelegate: delegate?.delegate ?? null,
    transferFeeBps: fee ? fee.newerTransferFee?.transferFeeBasisPoints ?? fee.olderTransferFee?.transferFeeBasisPoints ?? null : null,
  };
}
