import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtSharePct } from '../src/lib/util.js';
import { extractFigures } from '../src/agent/grounding.js';

test('shares below 1% keep two significant digits instead of rounding to 0%', () => {
  assert.equal(fmtSharePct(0.186), '0.19%');
  assert.equal(fmtSharePct(0.0041), '0.0041%');
  assert.equal(fmtSharePct(0), '0%');
  assert.equal(fmtSharePct(12.45), '12%');
  assert.equal(fmtSharePct(99.7), '100%');
  assert.equal(fmtSharePct(null), 'n/a');
});

test('a small share is still checkable by the grounding validator', () => {
  assert.ok(extractFigures('Only $19,681 can be sold (0.19%).').some((f) => String(f).includes('0.19')));
});
