// Is a Solana address a normal wallet key (on the ed25519 curve) or a program-derived address (off-curve)?
// Program-derived addresses (PDAs) have no private key: only a program can sign for them (bridges, multisigs,
// protocols). A mint authority held by a regular wallet means one person can mint more supply at will.

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const P = 2n ** 255n - 19n;
const mod = (a) => ((a % P) + P) % P;

function powMod(base, exp) {
  let result = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

const D = mod(-121665n * powMod(121666n, P - 2n));

export function base58Decode(str) {
  let n = 0n;
  for (const ch of str) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error(`invalid base58 character "${ch}"`);
    n = n * 58n + BigInt(i);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of str) {
    if (ch !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

/** True if the 32-byte public key decompresses to a valid ed25519 point (i.e. it can have a private key). */
export function isOnCurve(address) {
  let bytes;
  try {
    bytes = base58Decode(address);
  } catch {
    return null;
  }
  if (bytes.length !== 32) return null;
  // little-endian y with the top bit (x sign) cleared
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const x2 = (u * powMod(v, P - 2n)) % P;
  if (x2 === 0n) return (bytes[31] & 0x80) === 0;
  // Euler's criterion: x² has a square root mod p iff x2^((p-1)/2) == 1
  return powMod(x2, (P - 1n) / 2n) === 1n;
}

/** "wallet" | "program" | null (unknown) */
export function addressKind(address) {
  const on = isOnCurve(address);
  return on == null ? null : on ? 'wallet' : 'program';
}
