import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { addressKind, base58Decode, isOnCurve } from '../src/lib/curve.js';

const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const enc = (buf) => {
  let n = BigInt('0x' + Buffer.from(buf).toString('hex'));
  let s = '';
  while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; s = '1' + s; }
  return s;
};

test('real ed25519 public keys are on the curve (regular wallets)', () => {
  for (let i = 0; i < 50; i++) {
    const raw = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
    const addr = enc(raw);
    assert.equal(base58Decode(addr).length, 32);
    assert.equal(addressKind(addr), 'wallet', addr);
  }
});

test("Wormhole's token bridge mint authority is a program address", () => {
  assert.equal(addressKind('BCD75RNBHrJJpW4dXVagL5mPjzRLnVZq4YirJdjEYMV7'), 'program');
});

test('invalid input is unknown, not a guess', () => {
  assert.equal(isOnCurve('not-base58-0OIl'), null);
  assert.equal(isOnCurve('abc'), null);
  assert.equal(addressKind('unknown'), null);
});
