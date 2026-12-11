import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeConversation } from '../hooks/calc-chat-cost.mjs';

test('calc-chat-cost: analyzes current conversation without throwing', async () => {
  const res = await analyzeConversation('b5730104-6e3f-4108-b3c0-b1b057979033');
  assert.ok(res && typeof res === 'object');
  assert.equal(typeof res.ownCost, 'number');
  assert.equal(typeof res.compactCount, 'number');
  assert.equal(typeof res.compactSavingsUsd, 'number');
  assert.equal(typeof res.totalSavingsUsd, 'number');
  assert.ok(Array.isArray(res.timeline));
});
