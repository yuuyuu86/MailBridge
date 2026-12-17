// Worker (runWorkerNow / runWorkerCore_): ARCHITECTURE.md §4, SPEC §36-42/§74-76.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas, makeGmailApp } = require('./helpers/gas-mock.js');

// All of these tests exercise the Slack send path, which requires a stored
// SLACK_BOT_TOKEN (SlackService.slackRequest_ short-circuits to
// {ok:false, error:'missing_token'} otherwise) — every loadGas() call below
// passes this.
const WITH_TOKEN = { SLACK_BOT_TOKEN: 'xoxb-test-token-0000' };

function msg(id, threadId, overrides) {
  return Object.assign({
    id, threadId, from: 'Sender <sender@example.com>', to: 'me@example.com',
    subject: 'Subject ' + id, body: 'Body of ' + id, attachments: [], date: new Date()
  }, overrides || {});
}

// NOTE: RuleService.create()/update() deliberately IGNORE any caller-
// supplied `createdAt` (buildRuleFromInput_ in src/RuleService.gs always
// stamps `new Date().toISOString()` for a new rule) — correctly so, since
// the public API letting a caller backdate a rule would defeat the
// initial-flood guard in ARCHITECTURE.md §4. To test that guard we still
// need rules with a specific createdAt, so we create normally through the
// public API and then patch createdAt directly via ConfigService.update()
// — bypassing the public API on purpose, only for test setup.
function createRule(ctx, overrides) {
  const createdAt = overrides && overrides.createdAt;
  const rest = Object.assign({}, overrides);
  delete rest.createdAt;
  const rule = ctx.RuleService.create(Object.assign({
    name: 'Rule', enabled: true, gmailLabel: 'TestLabel', slackChannelId: 'C1234567',
    slackChannelName: 'general', template: 'Hi {{fromName}}: {{subject}}', bodyMaxLength: 500
  }, rest));
  if (createdAt) {
    ctx.ConfigService.update((config) => {
      const r = config.rules.filter((x) => x.id === rule.id)[0];
      r.createdAt = createdAt;
      return config;
    });
    rule.createdAt = createdAt;
  }
  return rule;
}

test('successful send: marks State processed, adds the Processed Label to the thread, logs SUCCESS', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  const rule = createRule(ctx, { createdAt: new Date(now.getTime() - 60000).toISOString() });

  const result = ctx.runWorkerNow();
  assert.deepEqual(result, { sent: 1, failed: 0, skipped: 0 });
  assert.equal(ctx.StateService.isProcessed('m1', rule.id), true);
  assert.ok(gmailApp.getUserLabelByName('MailBridge/Processed'));

  const logs = ctx.LogService.list();
  const successLog = logs.filter((l) => l.level === 'SUCCESS')[0];
  assert.ok(successLog);
  assert.equal(successLog.messageId, 'm1');
  assert.equal(successLog.result, 'sent');
});

test('Slack send failure: State is NOT marked processed, so the same mail is retried next run', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx } = loadGas({
    gmailApp,
    scriptProps: WITH_TOKEN,
    slackHandler: (url) => (url.indexOf('chat.postMessage') !== -1
      ? { code: 200, body: { ok: false, error: 'channel_not_found' } }
      : { code: 200, body: { ok: true, team: 'T', user: 'MailBridge' } })
  });
  const rule = createRule(ctx, { createdAt: new Date(now.getTime() - 60000).toISOString() });

  let result = ctx.runWorkerNow();
  assert.deepEqual(result, { sent: 0, failed: 1, skipped: 0 });
  assert.equal(ctx.StateService.isProcessed('m1', rule.id), false);

  const errorLog = ctx.LogService.list().filter((l) => l.level === 'ERROR')[0];
  assert.ok(errorLog);
  assert.equal(errorLog.messageId, 'm1');

  // Next run: still not processed, so it is retried (and fails again here).
  result = ctx.runWorkerNow();
  assert.deepEqual(result, { sent: 0, failed: 1, skipped: 0 });
});

test('duplicate prevention: once sent successfully, the same mail is skipped on the next run', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  createRule(ctx, { createdAt: new Date(now.getTime() - 60000).toISOString() });

  const first = ctx.runWorkerNow();
  assert.deepEqual(first, { sent: 1, failed: 0, skipped: 0 });

  const second = ctx.runWorkerNow();
  assert.equal(second.sent, 0, 'the already-processed mail must not be sent again');
});

test('SPEC §38: one mail matching two rules (two labels) is sent to BOTH', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([
    { id: 'thread-1', labels: ['LabelA', 'LabelB'], messages: [msg('m1', 'thread-1', { date: now })] }
  ]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  const ruleA = createRule(ctx, { gmailLabel: 'LabelA', slackChannelId: 'C0000001', createdAt: new Date(now.getTime() - 60000).toISOString() });
  const ruleB = createRule(ctx, { gmailLabel: 'LabelB', slackChannelId: 'C0000002', createdAt: new Date(now.getTime() - 60000).toISOString() });

  const result = ctx.runWorkerNow();
  assert.equal(result.sent, 2);
  assert.equal(ctx.StateService.isProcessed('m1', ruleA.id), true);
  assert.equal(ctx.StateService.isProcessed('m1', ruleB.id), true);

  const sentLogs = ctx.LogService.list().filter((l) => l.level === 'SUCCESS');
  assert.equal(sentLogs.length, 2);
});

test('disabled rules are excluded from processing entirely', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  const rule = createRule(ctx, { enabled: false, createdAt: new Date(now.getTime() - 60000).toISOString() });

  const result = ctx.runWorkerNow();
  assert.deepEqual(result, { sent: 0, failed: 0, skipped: 0 });
  assert.equal(ctx.StateService.isProcessed('m1', rule.id), false);
});

test('mail received before rule.createdAt is never sent (initial-flood guard, ARCHITECTURE §4)', () => {
  const now = new Date();
  const oldMail = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000); // 3 days ago
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: oldMail })] }]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  // Rule created AFTER the mail arrived.
  createRule(ctx, { createdAt: now.toISOString() });

  const result = ctx.runWorkerNow();
  assert.equal(result.sent, 0);
});

test('mail received after rule.createdAt (within the 7-day window) IS sent', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  createRule(ctx, { createdAt: new Date(now.getTime() - 60000).toISOString() });

  const result = ctx.runWorkerNow();
  assert.equal(result.sent, 1);
});

test('backlog of 40 processed mails + 1 new one: the new one is still sent (end-to-end via runWorkerNow)', () => {
  const now = new Date();
  const messages = [];
  for (let i = 0; i < 40; i++) {
    messages.push(msg('old-' + i, 'thread-1', { date: new Date(now.getTime() - (40 - i) * 60 * 60 * 1000) }));
  }
  messages.push(msg('new-1', 'thread-1', { date: now }));
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages }]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  const rule = createRule(ctx, { createdAt: new Date(now.getTime() - 50 * 60 * 60 * 1000).toISOString() });
  // Pre-mark the 40 backlog messages processed, as if sent in earlier runs.
  for (let i = 0; i < 40; i++) ctx.StateService.markProcessed('old-' + i, rule.id);

  const result = ctx.runWorkerNow();
  assert.equal(result.sent, 1);
  assert.equal(ctx.StateService.isProcessed('new-1', rule.id), true);
});

test('one message throwing mid-loop does not stop other messages/rules from being processed (SPEC §74)', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([
    { id: 'thread-1', labels: ['TestLabel'], messages: [msg('m-bad', 'thread-1', { date: now }), msg('m-good', 'thread-1', { date: new Date(now.getTime() + 1000) })] }
  ]);
  let calls = 0;
  const { ctx } = loadGas({
    gmailApp,
    scriptProps: WITH_TOKEN,
    slackHandler: (url, opts) => {
      if (url.indexOf('chat.postMessage') !== -1) {
        calls++;
        const payload = JSON.parse(opts.payload);
        if (payload.text.indexOf('m-bad') !== -1) throw new Error('simulated network failure');
        return { code: 200, body: { ok: true, ts: '1.1' } };
      }
      return { code: 200, body: { ok: true, team: 'T', user: 'MailBridge' } };
    }
  });
  const rule = createRule(ctx, { template: '{{subject}}', createdAt: new Date(now.getTime() - 60000).toISOString() });

  const result = ctx.runWorkerNow();
  assert.equal(result.failed, 1);
  assert.equal(result.sent, 1);
  assert.equal(ctx.StateService.isProcessed('m-good', rule.id), true);
  assert.equal(ctx.StateService.isProcessed('m-bad', rule.id), false);
});

test('Gmail search error on one rule is skipped (logged ERROR); other rules still run (SPEC §76)', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['GoodLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const originalSearch = gmailApp.search;
  gmailApp.search = (query) => {
    if (query.indexOf('BadLabel') !== -1) throw new Error('Gmail quota exceeded');
    return originalSearch(query);
  };
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  createRule(ctx, { name: 'Bad Rule', gmailLabel: 'BadLabel', slackChannelId: 'C0000001', createdAt: new Date(now.getTime() - 60000).toISOString() });
  createRule(ctx, { name: 'Good Rule', gmailLabel: 'GoodLabel', slackChannelId: 'C0000002', createdAt: new Date(now.getTime() - 60000).toISOString() });

  const result = ctx.runWorkerNow();
  assert.equal(result.sent, 1, 'the good rule must still be processed');
  assert.equal(result.failed, 1);
  assert.ok(ctx.StatusService.get().lastErrorAt);
  const errorLog = ctx.LogService.list().filter((l) => l.level === 'ERROR' && l.ruleName === 'Bad Rule')[0];
  assert.ok(errorLog, 'expected an ERROR log entry for the failing rule');
  assert.match(errorLog.error, /Gmail search failed/);
});

test('retry sends a failed message once and refuses an unrecorded message', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 't1', labels: ['TestLabel'], messages: [msg('m1', 't1', { date: now })] }]);
  const { ctx, fetchLog } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  const rule = createRule(ctx, { gmailLabel: 'TestLabel', createdAt: new Date(now.getTime() - 60000).toISOString() });
  ctx.LogService.append('ERROR', { ruleId: rule.id, messageId: 'm1', result: 'failed' }, false, 200);
  assert.throws(() => ctx.retryFailedMessage(rule.id, 'other'), /not found/);
  assert.equal(ctx.retryFailedMessage(rule.id, 'm1').alreadySent, false);
  assert.equal(ctx.retryFailedMessage(rule.id, 'm1').alreadySent, true);
  assert.equal(fetchLog.filter((entry) => entry.url.includes('chat.postMessage')).length, 1);
});

test('real-mail preview renders matching mail without sending or marking it', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 't1', labels: ['TestLabel'], messages: [msg('m1', 't1', { date: now, subject: 'Real preview' })] }]);
  const { ctx, fetchLog } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  const rule = createRule(ctx, { gmailLabel: 'TestLabel', template: '{{subject}}', createdAt: new Date(now.getTime() - 60000).toISOString() });
  const preview = ctx.previewMatchingMail(rule);
  assert.equal(preview.found, true);
  assert.equal(preview.text, 'Real preview');
  assert.equal(ctx.StateService.isProcessed('m1', rule.id), false);
  assert.equal(fetchLog.filter((entry) => entry.url.includes('chat.postMessage')).length, 0);
});

test('unknown template variable: message still sends, a WARNING log is recorded', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  // RuleService.create()/update() reject unknown template variables up
  // front (validateRuleInput_), so a rule with one can only exist if it
  // predates that validation (e.g. a legacy/hand-edited config). Inject it
  // directly, bypassing the public API, to reach the Worker's warning path.
  createRule(ctx, { createdAt: new Date(now.getTime() - 60000).toISOString() });
  ctx.ConfigService.update((config) => {
    config.rules[0].template = 'Hi {{nope}}';
    return config;
  });

  const result = ctx.runWorkerNow();
  assert.equal(result.sent, 1);
  const warn = ctx.LogService.list().filter((l) => l.level === 'WARNING')[0];
  assert.ok(warn);
  assert.match(warn.error, /nope/);
});

test('runWorkerNow(): updates StatusService (lastRunAt/lastSuccessAt/lastRunSummary)', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  createRule(ctx, { createdAt: new Date(now.getTime() - 60000).toISOString() });

  ctx.runWorkerNow();
  const status = ctx.StatusService.get();
  assert.ok(status.lastRunAt);
  assert.ok(status.lastSuccessAt);
  assert.deepEqual(status.lastRunSummary, { sent: 1, failed: 0, skipped: 0 });
});

test('runWorkerNow(): a Slack failure on a labeled rule leads to lastErrorAt being set', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx } = loadGas({
    gmailApp,
    scriptProps: WITH_TOKEN,
    slackHandler: (url) => (url.indexOf('chat.postMessage') !== -1 ? { code: 200, body: { ok: false, error: 'boom' } } : { code: 200, body: { ok: true, team: 'T', user: 'MailBridge' } })
  });
  createRule(ctx, { createdAt: new Date(now.getTime() - 60000).toISOString() });

  ctx.runWorkerNow();
  const status = ctx.StatusService.get();
  assert.ok(status.lastErrorAt);
});

test('worker lock: a second concurrent run is a no-op ({sent:0,failed:0,skipped:0}), not an error', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['TestLabel'], messages: [msg('m1', 'thread-1', { date: now })] }]);
  const { ctx, env } = loadGas({ gmailApp, scriptProps: WITH_TOKEN });
  createRule(ctx, { createdAt: new Date(now.getTime() - 60000).toISOString() });

  // Simulate an already-in-progress run by pre-holding the User Lock under a
  // different owner label, the same mechanism runWorkerCore_ itself uses.
  env.userLockHolder = 'some-other-run';
  const result = ctx.runWorkerNow();
  assert.deepEqual(result, { sent: 0, failed: 0, skipped: 0 });
});
