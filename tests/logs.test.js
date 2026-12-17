// LogService + StatusService: ARCHITECTURE.md §6, §7. SPEC §73 (no body/token in logs).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./helpers/gas-mock.js');

test('append(): SUCCESS entries are recorded and newest-first', () => {
  const { ctx } = loadGas();
  ctx.LogService.append('SUCCESS', { ruleId: 'r1', ruleName: 'R1', messageId: 'm1', subject: 'first', result: 'sent' }, false, 200);
  ctx.LogService.append('SUCCESS', { ruleId: 'r1', ruleName: 'R1', messageId: 'm2', subject: 'second', result: 'sent' }, false, 200);
  const logs = ctx.LogService.list();
  assert.equal(logs.length, 2);
  assert.equal(logs[0].subject, 'second'); // newest first
});

test('append(): INFO is recorded only when debugMode is true', () => {
  const { ctx } = loadGas();
  ctx.LogService.append('INFO', { ruleId: 'r1', ruleName: 'R1', result: 'info' }, false, 200);
  assert.equal(ctx.LogService.list().length, 0);
  ctx.LogService.append('INFO', { ruleId: 'r1', ruleName: 'R1', result: 'info' }, true, 200);
  assert.equal(ctx.LogService.list().length, 1);
});

test('append(): non-INFO levels are always recorded regardless of debugMode', () => {
  const { ctx } = loadGas();
  ['SUCCESS', 'ERROR', 'WARNING'].forEach((level) => {
    ctx.LogService.append(level, { ruleId: 'r', ruleName: 'R', result: level.toLowerCase() }, false, 200);
  });
  assert.equal(ctx.LogService.list().length, 3);
});

test('append(): subject is truncated to 200 characters', () => {
  const { ctx } = loadGas();
  ctx.LogService.append('SUCCESS', { ruleId: 'r1', ruleName: 'R1', subject: 'x'.repeat(250), result: 'sent' }, false, 200);
  assert.equal(ctx.LogService.list()[0].subject.length, 200);
});

test('append(): never stores the mail body, even if passed in (SPEC §73) — buildLogEntry_ has no body field', () => {
  const { ctx } = loadGas();
  const fields = { ruleId: 'r1', ruleName: 'R1', subject: 's', result: 'sent', body: 'THE SECRET BODY TEXT' };
  ctx.LogService.append('SUCCESS', fields, false, 200);
  const stored = ctx.LogService.list()[0];
  assert.equal(JSON.stringify(stored).indexOf('THE SECRET BODY TEXT'), -1);
  assert.equal(stored.body, undefined);
});

test('append(): masks xoxb-/xoxp- token-shaped substrings inside the error field', () => {
  const { ctx } = loadGas();
  ctx.LogService.append('ERROR', { ruleId: 'r1', ruleName: 'R1', result: 'failed', error: 'Slack rejected xoxb-1234567890-abcdefg token' }, false, 200);
  const entry = ctx.LogService.list()[0];
  assert.equal(entry.error.indexOf('xoxb-'), -1);
  assert.ok(entry.error.indexOf('[REDACTED]') !== -1);
});

test('list(limit): returns at most `limit` entries, newest-first', () => {
  const { ctx } = loadGas();
  for (let i = 0; i < 5; i++) {
    ctx.LogService.append('SUCCESS', { ruleId: 'r', ruleName: 'R', subject: 'm' + i, result: 'sent' }, false, 200);
  }
  const logs = ctx.LogService.list(2);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].subject, 'm4');
});

test('append(): logRetention truncates older entries immediately on append', () => {
  const { ctx } = loadGas();
  for (let i = 0; i < 5; i++) {
    ctx.LogService.append('SUCCESS', { ruleId: 'r', ruleName: 'R', subject: 'm' + i, result: 'sent' }, false, 3);
  }
  const logs = ctx.LogService.list();
  assert.equal(logs.length, 3);
  assert.equal(logs[0].subject, 'm4');
  assert.equal(logs[2].subject, 'm2');
});

test('prune(retention): truncates stored logs to the retention count', () => {
  const { ctx } = loadGas();
  const many = [];
  for (let i = 0; i < 10; i++) many.push({ timestamp: new Date().toISOString(), level: 'SUCCESS', subject: 'm' + i });
  ctx.PropertyStore.setJson('MAILBRIDGE_LOGS', many);
  ctx.LogService.prune(4);
  assert.equal(ctx.LogService.list().length, 4);
});

test('clear(): empties the log list', () => {
  const { ctx } = loadGas();
  ctx.LogService.append('SUCCESS', { ruleId: 'r', ruleName: 'R', subject: 'm', result: 'sent' }, false, 200);
  ctx.LogService.clear();
  assert.equal(ctx.LogService.list().length, 0);
});

// --- StatusService --------------------------------------------------------

test('StatusService.get(): default shape when nothing recorded yet', () => {
  const { ctx } = loadGas();
  const status = ctx.StatusService.get();
  assert.equal(status.lastRunAt, null);
  assert.equal(status.lastSuccessAt, null);
  assert.equal(status.lastErrorAt, null);
  assert.equal(status.lastError, null);
  assert.deepEqual(status.lastRunSummary, { sent: 0, failed: 0, skipped: 0 });
});

test('StatusService.recordRun(): a clean run sets lastSuccessAt, leaves lastError untouched', () => {
  const { ctx } = loadGas();
  ctx.StatusService.recordRun({ sent: 2, failed: 0, skipped: 1 }, null);
  const status = ctx.StatusService.get();
  assert.ok(status.lastSuccessAt);
  assert.equal(status.lastErrorAt, null);
  assert.deepEqual(status.lastRunSummary, { sent: 2, failed: 0, skipped: 1 });
});

test('StatusService.recordRun(): a run with failed>0 sets lastErrorAt/lastError', () => {
  const { ctx } = loadGas();
  ctx.StatusService.recordRun({ sent: 1, failed: 1, skipped: 0 }, null);
  const status = ctx.StatusService.get();
  assert.ok(status.lastErrorAt);
  assert.ok(status.lastError);
});

test('StatusService.recordRun(): a fatal error message is masked for secrets too', () => {
  const { ctx } = loadGas();
  ctx.StatusService.recordRun({ sent: 0, failed: 0, skipped: 0 }, 'boom xoxb-leaked-token-123456');
  const status = ctx.StatusService.get();
  assert.equal(status.lastError.indexOf('xoxb-'), -1);
});
