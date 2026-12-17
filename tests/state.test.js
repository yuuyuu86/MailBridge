// StateService: ARCHITECTURE.md §5 (Processed State, per-rule, 14-day prune).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./helpers/gas-mock.js');

test('isProcessed(): false initially, true after markProcessed, per-rule isolation holds', () => {
  const { ctx } = loadGas();
  assert.equal(ctx.StateService.isProcessed('m1', 'rule_a'), false);
  ctx.StateService.markProcessed('m1', 'rule_a');
  assert.equal(ctx.StateService.isProcessed('m1', 'rule_a'), true);
  assert.equal(ctx.StateService.isProcessed('m1', 'rule_b'), false, 'same message, different rule, must be independent (SPEC §38/39)');
});

test('markProcessed(): same (messageId, ruleId) pair twice does not duplicate the rule id in state', () => {
  const { ctx } = loadGas();
  ctx.StateService.markProcessed('m1', 'rule_a');
  ctx.StateService.markProcessed('m1', 'rule_a');
  const state = ctx.PropertyStore.getJson('MAILBRIDGE_STATE', {});
  assert.deepEqual(state.m1.r, ['rule_a']);
});

test('markProcessed(): one message can be independently marked for two different rules', () => {
  const { ctx } = loadGas();
  ctx.StateService.markProcessed('m1', 'rule_a');
  ctx.StateService.markProcessed('m1', 'rule_b');
  assert.equal(ctx.StateService.isProcessed('m1', 'rule_a'), true);
  assert.equal(ctx.StateService.isProcessed('m1', 'rule_b'), true);
});

test('pure isProcessed_/markProcessed_/pruneState_ helpers behave correctly in isolation', () => {
  const { ctx } = loadGas();
  let state = {};
  assert.equal(ctx.isProcessed_(state, 'm1', 'r1'), false);
  state = ctx.markProcessed_(state, 'm1', 'r1', 1000);
  assert.equal(ctx.isProcessed_(state, 'm1', 'r1'), true);
  assert.equal(state.m1.t, 1000);
});

test('pruneState_: removes entries older than 14 days, keeps the rest', () => {
  const { ctx } = loadGas();
  const DAY = 24 * 60 * 60 * 1000;
  const now = 100 * DAY;
  const state = {
    old: { r: ['r1'], t: now - 15 * DAY },
    boundary: { r: ['r1'], t: now - 14 * DAY },
    fresh: { r: ['r1'], t: now - 1 * DAY }
  };
  const pruned = ctx.pruneState_(state, now, 14 * DAY);
  assert.equal(pruned.old, undefined);
  assert.ok(pruned.boundary);
  assert.ok(pruned.fresh);
});

test('StateService.prune(): removes state older than 14 days via PropertyStore', () => {
  const { ctx } = loadGas();
  const DAY = 24 * 60 * 60 * 1000;
  ctx.PropertyStore.setJson('MAILBRIDGE_STATE', {
    stale: { r: ['r1'], t: Date.now() - 20 * DAY },
    recent: { r: ['r1'], t: Date.now() - 1 * DAY }
  });
  ctx.StateService.prune();
  const state = ctx.PropertyStore.getJson('MAILBRIDGE_STATE', {});
  assert.equal(state.stale, undefined);
  assert.ok(state.recent);
});

test('loadSnapshot(): returns a plain object usable with isProcessed_ for in-memory lookups', () => {
  const { ctx } = loadGas();
  ctx.StateService.markProcessed('m1', 'rule_a');
  const snapshot = ctx.StateService.loadSnapshot();
  assert.equal(ctx.isProcessed_(snapshot, 'm1', 'rule_a'), true);
});
