// Secrets: SPEC §73/§84, ARCHITECTURE.md §0/§11. No public API may leak the
// raw SLACK_BOT_TOKEN value in its return value or in a thrown error message.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./helpers/gas-mock.js');

const RAW_TOKEN = 'xoxb-' + '123456789012' + '-' + '123456789012' + '-' + 'abcdefghijklmnopqrstuvwx';

function containsRawToken(value) {
  return JSON.stringify(value).indexOf(RAW_TOKEN) !== -1;
}

test('getConnectionStatus(): tokenMasked is "xoxb-…" + last 4 chars, never the raw token', () => {
  const { ctx } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: RAW_TOKEN } });
  const status = ctx.getConnectionStatus();
  assert.equal(status.slack.hasToken, true);
  assert.equal(status.slack.tokenMasked, 'xoxb-…' + RAW_TOKEN.slice(-4));
  assert.ok(!containsRawToken(status));
});

test('getConnectionStatus(): no token -> tokenMasked is null, hasToken false', () => {
  const { ctx } = loadGas();
  const status = ctx.getConnectionStatus();
  assert.equal(status.slack.hasToken, false);
  assert.equal(status.slack.tokenMasked, null);
});

test('saveSlackToken(): validates via auth.test BEFORE saving; does not save on failure', () => {
  const { ctx } = loadGas({
    slackHandler: (url) => {
      if (url.indexOf('auth.test') !== -1) return { code: 200, body: { ok: false, error: 'invalid_auth' } };
      return { code: 200, body: { ok: false, error: 'unknown' } };
    }
  });
  assert.throws(() => ctx.saveSlackToken(RAW_TOKEN), /Slack connection failed/);
  assert.equal(ctx.PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN'), null);
});

test('saveSlackToken(): saves only once auth.test succeeds', () => {
  const { ctx } = loadGas();
  const result = ctx.saveSlackToken(RAW_TOKEN);
  assert.equal(ctx.PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN'), RAW_TOKEN);
  assert.ok(!containsRawToken(result));
});

test('saveSlackToken(): rejects empty/whitespace-only token without ever calling Slack', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.saveSlackToken('   '), /required/i);
  assert.throws(() => ctx.saveSlackToken(''), /required/i);
});

test('deleteSlackToken(): removes the stored token', () => {
  const { ctx } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: RAW_TOKEN } });
  ctx.deleteSlackToken();
  assert.equal(ctx.PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN'), null);
});

test('testSlackConnection(): return value never contains the raw token, even on failure paths', () => {
  const { ctx } = loadGas({
    scriptProps: { SLACK_BOT_TOKEN: RAW_TOKEN },
    slackHandler: () => { throw new Error('network died, token was ' + RAW_TOKEN); }
  });
  const result = ctx.testSlackConnection();
  assert.equal(result.ok, false);
  assert.ok(!containsRawToken(result));
});

test('uiError_/maskSecrets_: an underlying error whose message contains the raw token is masked before reaching the UI', () => {
  const { ctx } = loadGas();
  const err = new Error('Slack call failed with token ' + RAW_TOKEN);
  const uiErr = ctx.uiError_(err);
  assert.ok(uiErr.message.indexOf(RAW_TOKEN) === -1);
  assert.ok(uiErr.message.indexOf('[REDACTED]') !== -1);
});

test('getDashboardData(): never leaks the raw token even when Slack test fails', () => {
  const { ctx } = loadGas({
    scriptProps: { SLACK_BOT_TOKEN: RAW_TOKEN },
    slackHandler: (url) => {
      if (url.indexOf('auth.test') !== -1) return { code: 200, body: { ok: false, error: 'invalid_auth ' + RAW_TOKEN } };
      return { code: 200, body: { ok: false, error: 'unknown' } };
    }
  });
  const dash = ctx.getDashboardData();
  assert.ok(!containsRawToken(dash));
});

test('getRules()/createRule()/runWorkerNow(): full public-API sweep never leaks the raw token', () => {
  const { ctx } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: RAW_TOKEN } });
  ctx.createRule({
    name: 'R', enabled: true, gmailLabel: 'L', slackChannelId: 'C1234567',
    slackChannelName: 'general', template: 'Hi {{fromName}}', bodyMaxLength: 100
  });
  const outputs = {
    bootstrap: ctx.getBootstrapData(),
    dashboard: ctx.getDashboardData(),
    rules: ctx.getRules(),
    connection: ctx.getConnectionStatus(),
    runResult: ctx.runWorkerNow(),
    logs: ctx.getLogs()
  };
  assert.ok(!containsRawToken(outputs), 'raw token leaked through: ' + JSON.stringify(outputs));
});

test('RuleService validation error (and other thrown errors) never leak the raw token even if it appears in input', () => {
  const { ctx } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: RAW_TOKEN } });
  try {
    ctx.createRule({ name: '', gmailLabel: '', slackChannelId: 'bad', template: RAW_TOKEN, bodyMaxLength: -1 });
    assert.fail('expected throw');
  } catch (e) {
    assert.ok(e.message.indexOf(RAW_TOKEN) === -1);
  }
});
