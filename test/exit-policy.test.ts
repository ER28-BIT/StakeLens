import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateExit, parseMaxExitBps } from '../src/exit-policy.js';

test('exit policy compares verified quote proceeds against the requested position and threshold', () => {
  assert.deepEqual(evaluateExit(10_000, 9980, 20), { outcome: 'within_limit', estimatedExitCostBps: 20 });
  assert.deepEqual(evaluateExit(10_000, 9970, 20), { outcome: 'hold_for_review', estimatedExitCostBps: 30 });
  assert.equal(evaluateExit(10_000, 10001, 0).outcome, 'within_limit');
  assert.throws(() => evaluateExit(10_000, NaN, 20), /usable quote/);
  assert.throws(() => evaluateExit(10_000, -1, 20), /usable quote/);
});

test('policy limit is checked before a purchase', () => {
  assert.equal(parseMaxExitBps('0'), 0);
  assert.equal(parseMaxExitBps('20.5'), 20.5);
  for (const value of ['', '-1', 'Infinity', '10000.1', '20bps']) {
    assert.throws(() => parseMaxExitBps(value), /max-exit-bps/);
  }
});
