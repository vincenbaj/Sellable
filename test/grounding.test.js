import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractFigures, validateNarrative } from '../src/agent/grounding.js';

const facts = [
  { id: 'F1', label: 'Slippage cap used for “sellable”', display: '5%' },
  { id: 'F2', label: 'Wallet mark value', display: '$8,412' },
  { id: 'F3', label: 'Wallet value sellable now', display: '$2,104' },
  { id: 'F4', label: 'Haircut', display: '75%' },
  { id: 'F5', label: 'THIN time to exit selling no more than 10% of daily volume', display: '4.2 days' },
  { id: 'F6', label: 'THIN mint authority', display: 'enabled (7xKX…sAsU)' },
  { id: 'F7', label: 'THIN liquidity', display: '$1.23M' },
];

test('extracts figures but ignores digits glued to letters', () => {
  assert.deepEqual(extractFigures('Sold $1.23M and 75% via 7xKX…sAsU on 24h data for PEPE2'), ['$1.23M', '75%']);
});

test('accepts a grounded brief', () => {
  const text = 'Your wallet shows $8,412 but only $2,104 is sellable within 5% [F2, F3, F1]. That is a 75% haircut [F4]. Exiting THIN at 10% of daily volume takes 4.2 days [F5]. Its mint authority is still enabled [F6].';
  const r = validateNarrative(text, facts);
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.figuresChecked, 6);
});

test('accepts a citation placed after the period', () => {
  const r = validateNarrative('Liquidity is $1.23M. [F7]', facts);
  assert.equal(r.ok, true, JSON.stringify(r.problems));
});

test('rejects an invented figure', () => {
  const r = validateNarrative('Only $2,500 is sellable [F3].', facts);
  assert.equal(r.ok, false);
  assert.match(r.problems[0].issue, /not in the cited facts/);
});

test('rejects a figure taken from a fact that the sentence does not cite', () => {
  const r = validateNarrative('Only $2,104 is sellable [F2].', facts);
  assert.equal(r.ok, false);
});

test('rejects uncited figures and unknown fact IDs', () => {
  assert.equal(validateNarrative('You could lose 75% of it.', facts).ok, false);
  assert.equal(validateNarrative('You could lose 75% [F99].', facts).ok, false);
});

test('rounded or converted figures do not pass', () => {
  assert.equal(validateNarrative('Liquidity is about $1.2M [F7].', facts).ok, false);
  assert.equal(validateNarrative('Liquidity is $1,230,000 [F7].', facts).ok, false);
});
