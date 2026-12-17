'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas, makeGmailApp } = require('./helpers/gas-mock.js');

test('integration API reads pages without Slack or processed-state side effects', () => {
  const now = Date.now();
  const messages = [0, 1, 2].map((n) => ({
    id: 'm' + n, threadId: 't1', from: 'Jane <jane@example.com>',
    to: 'team@example.com', subject: 'Mail ' + n, body: 'abcdef',
    date: new Date(now - (3 - n) * 1000),
    attachments: [{ getName: () => 'invoice, revised.pdf' }]
  }));
  const gmailApp = makeGmailApp([{ id: 't1', labels: ['Inbox'], messages }]);
  const { ctx, fetchLog } = loadGas({ gmailApp });
  const options = { gmailLabel: 'Inbox', since: new Date(now - 60000).toISOString(), limit: 2, includeBody: true, bodyMaxLength: 3 };
  const first = ctx.getIntegrationMessages(null, options);
  assert.equal(first.messages.length, 2);
  assert.equal(first.hasMore, true);
  assert.equal(first.messages[0].body, 'abc…');
  assert.deepEqual(first.messages[0].attachmentNames, ['invoice, revised.pdf']);
  assert.equal(typeof first.messages[0].receivedAt, 'string');
  const second = ctx.getIntegrationMessages(null, { ...options, offset: 2 });
  assert.equal(second.messages.length, 1);
  assert.equal(second.hasMore, false);
  assert.equal(fetchLog.length, 0);
  assert.deepEqual(ctx.StateService.loadSnapshot(), {});
  assert.equal(ctx.getIntegrationMessages(null, { ...options, includeBody: false }).messages[0].body, null);
});

test('integration API validates search and paging parameters', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.getIntegrationMessages(null, {}), /label or search query/);
  assert.throws(() => ctx.getIntegrationMessages(null, { gmailLabel: 'x', limit: 101 }), /Limit/);
  assert.throws(() => ctx.getIntegrationMessages(null, { gmailLabel: 'x', offset: -1 }), /Offset/);
  assert.throws(() => ctx.getIntegrationMessages(null, { gmailLabel: 'x', since: 'invalid' }), /Since/);
  assert.throws(() => ctx.getIntegrationMessages('missing', {}), /Rule not found/);
});

test('consumer snapshots stay stable and acknowledgements are isolated per consumer', () => {
  const now = Date.now();
  const messages = [0, 1, 2].map((n) => ({ id: 'm' + n, threadId: 't1', from: 'a@example.com',
    subject: 'Mail ' + n, body: 'body', date: new Date(now - (4 - n) * 1000), attachments: [] }));
  const threads = [{ id: 't1', labels: ['Inbox'], messages }];
  const { ctx } = loadGas({ gmailApp: makeGmailApp(threads) });
  const options = { gmailLabel: 'Inbox', since: new Date(now - 60000).toISOString() };
  const first = ctx.startIntegrationSnapshot('app_a', options).snapshotId;
  const page = ctx.getIntegrationSnapshotPage('app_a', first, { limit: 2 });
  assert.deepEqual(page.messages.map((m) => m.id), ['m0', 'm1']);
  messages.push({ id: 'm3', threadId: 't1', from: 'a@example.com', subject: 'New', body: '', date: new Date(now), attachments: [] });
  assert.deepEqual(ctx.getIntegrationSnapshotPage('app_a', first, { offset: 2 }).messages.map((m) => m.id), ['m2']);
  assert.equal(ctx.acknowledgeIntegrationMessages('app_a', first, ['m0']).acknowledged, 1);
  assert.equal(ctx.acknowledgeIntegrationMessages('app_a', first, ['m0']).acknowledged, 0);
  assert.throws(() => ctx.acknowledgeIntegrationMessages('app_a', first, ['m3']), /not in this snapshot/);
  const next = ctx.startIntegrationSnapshot('app_a', options).snapshotId;
  assert.deepEqual(ctx.getIntegrationSnapshotPage('app_a', next, {}).messages.map((m) => m.id), ['m1', 'm2', 'm3']);
  const other = ctx.startIntegrationSnapshot('app_b', options).snapshotId;
  assert.equal(ctx.getIntegrationSnapshotPage('app_b', other, {}).total, 4);
  assert.throws(() => ctx.getIntegrationSnapshotPage('app_a', first, {}), /expired or replaced/);
  assert.throws(() => ctx.startIntegrationSnapshot('app_a', { ...options, gmailLabel: 'Other' }), /cannot change/);
});

test('snapshot field selection only returns requested data plus id', () => {
  const now = Date.now();
  const gmailApp = makeGmailApp([{ id: 't', labels: ['L'], messages: [{ id: 'm', threadId: 't', from: 'a', subject: 's', body: 'secret', date: new Date(now), attachments: [] }] }]);
  const { ctx } = loadGas({ gmailApp });
  const id = ctx.startIntegrationSnapshot('client', { gmailLabel: 'L', since: new Date(now - 10000).toISOString() }).snapshotId;
  const result = ctx.getIntegrationSnapshotPage('client', id, { fields: ['subject'] });
  assert.deepEqual(Object.keys(result.messages[0]).sort(), ['id', 'subject']);
  assert.throws(() => ctx.getIntegrationSnapshotPage('client', id, { fields: ['bogus'] }), /Unknown field/);
  assert.ok(ctx.getIntegrationConsumerStatus()[0].lastError);
});

test('consumer settings can be changed by an app while preserving acknowledged IDs', () => {
  const now = Date.now();
  const messages = [{ id: 'm', threadId: 't', from: 'a', subject: 's', body: '', date: new Date(now), attachments: [] }];
  const gmailApp = makeGmailApp([{ id: 't', labels: ['One', 'Two'], messages }]);
  gmailApp.createLabel('One');
  gmailApp.createLabel('Two');
  const { ctx } = loadGas({ gmailApp });
  assert.deepEqual(ctx.getGmailLabels(), ['One', 'Two']);
  const since = new Date(now - 60000).toISOString();
  ctx.saveIntegrationConsumerSettings('app', { gmailLabel: 'One', since });
  const snapshot = ctx.startIntegrationSnapshot('app', null).snapshotId;
  ctx.acknowledgeIntegrationMessages('app', snapshot, ['m']);
  ctx.saveIntegrationConsumerSettings('app', { gmailLabel: 'Two', since });
  assert.equal(ctx.getIntegrationConsumerSettings('app').gmailLabel, 'Two');
  assert.throws(() => ctx.getIntegrationSnapshotPage('app', snapshot, {}), /expired or replaced/);
  const next = ctx.startIntegrationSnapshot('app', null).snapshotId;
  assert.equal(ctx.getIntegrationSnapshotPage('app', next, {}).total, 0);
  assert.throws(() => ctx.saveIntegrationConsumerSettings('app', { gmailLabel: '', since }), /label or search query/);
  assert.equal(ctx.getIntegrationConsumerSettings('app').gmailLabel, 'Two');
});

test('attachment API returns base64 with an explicit size limit', () => {
  const now = new Date();
  const file = { getName: () => 'hello.txt', getSize: () => 2, getContentType: () => 'text/plain', getBytes: () => [104, 105] };
  const big = { ...file, getSize: () => 10 * 1024 * 1024 + 1 };
  const gmailApp = makeGmailApp([{ id: 't', labels: [], messages: [{ id: 'm', threadId: 't', from: 'a', subject: 's', body: '', date: now, attachments: [file, big] }] }]);
  const { ctx } = loadGas({ gmailApp });
  assert.equal(ctx.getIntegrationAttachment('m', 0).base64, 'aGk=');
  assert.throws(() => ctx.getIntegrationAttachment('m', 1), /10 MiB/);
});

test('webhook sends IDs after a successful worker run and never returns its URL', () => {
  const now = Date.now();
  const gmailApp = makeGmailApp([{ id: 't', labels: ['Inbox'], messages: [{ id: 'm', threadId: 't', from: 'a', subject: 's', body: 'secret', date: new Date(now), attachments: [] }] }]);
  const { ctx, fetchLog } = loadGas({ gmailApp, slackHandler: () => ({ code: 204, body: '' }) });
  const url = 'https://example.com/hook?key=secret-value';
  const status = ctx.saveIntegrationWebhook({ url, gmailLabel: 'Inbox', since: new Date(now - 60000).toISOString() });
  assert.ok(!JSON.stringify(status).includes('secret-value'));
  ctx.runWorkerNow();
  ctx.runWorkerNow();
  const calls = fetchLog.filter((call) => call.url === url);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].options.payload), { version: 1, event: 'mail.available', messageIds: ['m'] });
  assert.ok(!JSON.stringify(ctx.getIntegrationConsumerStatus()).includes('secret-value'));
});

test('failed webhook leaves message eligible for retry', () => {
  const now = Date.now();
  let statusCode = 500;
  const gmailApp = makeGmailApp([{ id: 't', labels: ['L'], messages: [{ id: 'm', threadId: 't', from: 'a', subject: 's', body: '', date: new Date(now), attachments: [] }] }]);
  const { ctx, fetchLog } = loadGas({ gmailApp, slackHandler: () => ({ code: statusCode, body: '' }) });
  ctx.saveIntegrationWebhook({ url: 'https://example.com/hook', gmailLabel: 'L', since: new Date(now - 60000).toISOString() });
  assert.equal(ctx.runWorkerNow().failed, 1);
  statusCode = 204;
  ctx.runWorkerNow();
  assert.equal(fetchLog.length, 2);
});

test('webhook can include message details and optional body without resending after reconfiguration', () => {
  const now = Date.now();
  const gmailApp = makeGmailApp([{ id: 't', labels: ['L'], messages: [{ id: 'm', threadId: 't', from: 'Sender <a@example.com>', subject: 'Subject', body: 'Body text', date: new Date(now), attachments: [] }] }]);
  const { ctx, fetchLog } = loadGas({ gmailApp, slackHandler: () => ({ code: 204, body: '' }) });
  const settings = { url: 'https://example.com/hook', gmailLabel: 'L', since: new Date(now - 60000).toISOString(), includeDetails: true, includeBody: true };
  ctx.saveIntegrationWebhook(settings);
  ctx.runWorkerNow();
  const payload = JSON.parse(fetchLog[0].options.payload);
  assert.deepEqual(payload.messageIds, ['m']);
  assert.equal(payload.messages[0].subject, 'Subject');
  assert.equal(payload.messages[0].body, 'Body text');
  assert.equal(payload.messages[0].fromEmail, 'a@example.com');
  ctx.saveIntegrationWebhook({ ...settings, includeBody: false });
  ctx.runWorkerNow();
  assert.equal(fetchLog.length, 1, 'same filter must retain delivery state');
});

test('webhook details omit body unless explicitly enabled', () => {
  const now = Date.now();
  const gmailApp = makeGmailApp([{ id: 't', labels: ['L'], messages: [{ id: 'm', threadId: 't', from: 'a', subject: 's', body: 'private', date: new Date(now), attachments: [] }] }]);
  const { ctx, fetchLog } = loadGas({ gmailApp, slackHandler: () => ({ code: 204, body: '' }) });
  ctx.saveIntegrationWebhook({ url: 'https://example.com/hook', gmailLabel: 'L', since: new Date(now - 60000).toISOString(), includeDetails: true });
  ctx.runWorkerNow();
  const payload = JSON.parse(fetchLog[0].options.payload);
  assert.ok(!('body' in payload.messages[0]));
});

test('signed webhook uses HMAC of timestamp and exact JSON and never returns its secret', () => {
  const now = Date.now();
  const gmailApp = makeGmailApp([{ id: 't', labels: ['L'], messages: [{ id: 'm', threadId: 't', from: 'a', subject: 's', body: '', date: new Date(now), attachments: [] }] }]);
  const { ctx, fetchLog } = loadGas({ gmailApp, slackHandler: () => ({ code: 204, body: '' }) });
  const secret = 'test-signing-secret-0123456789-abcdef';
  ctx.saveIntegrationWebhook({ url: 'https://example.com/hook', gmailLabel: 'L', since: new Date(now - 60000).toISOString(), signingSecret: secret });
  ctx.runWorkerNow();
  const request = fetchLog[0].options;
  const timestamp = request.headers['X-MailBridge-Timestamp'];
  const signature = require('node:crypto').createHmac('sha256', secret).update(timestamp + '.' + request.payload).digest('hex');
  assert.equal(request.headers['X-MailBridge-Signature'], 'sha256=' + signature);
  const status = ctx.getIntegrationWebhookStatus();
  assert.equal(status.signed, true);
  assert.ok(status.sync.lastSuccessAt);
  assert.ok(!JSON.stringify(status).includes(secret));
});

test('detailed message returns full bodies up to limit with truncation indicator', () => {
  const now = new Date();
  const gmailApp = makeGmailApp([{ id: 't', labels: ['L'], messages: [{ id: 'm', threadId: 't', from: 'a', subject: 's', body: 'x'.repeat(1000001), htmlBody: '<p>hello</p>', date: now, attachments: [] }] }]);
  const { ctx } = loadGas({ gmailApp });
  const message = ctx.getIntegrationMessage('m');
  assert.equal(message.plainBody.length, 1000000);
  assert.equal(message.plainBodyTruncated, true);
  assert.equal(message.htmlBody, '<p>hello</p>');
  assert.equal(message.htmlBodyTruncated, false);
});

test('independent webhook monitor alerts on stalled worker and throttles repeats', () => {
  const gmailApp = makeGmailApp([]);
  const sent = [];
  gmailApp.sendEmail = (...args) => sent.push(args);
  const { ctx, env } = loadGas({ gmailApp });
  ctx.saveIntegrationWebhook({ url: 'https://example.com/hook', gmailLabel: 'L', since: '2026-01-01T00:00:00Z' });
  ctx.configureWebhookMonitor({ enabled: true, email: 'owner@example.com', staleMinutes: 30 });
  assert.equal(env.triggers.filter((t) => t.getHandlerFunction() === 'checkWebhookHealth').length, 1);
  ctx.PropertyStore.update('MAILBRIDGE_WEBHOOK_MONITOR', {}, (v) => { v.enabledAt = new Date(Date.now() - 3600000).toISOString(); return v; });
  ctx.checkWebhookHealth();
  ctx.checkWebhookHealth();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'owner@example.com');
  ctx.configureWebhookMonitor({ enabled: false });
  assert.equal(env.triggers.filter((t) => t.getHandlerFunction() === 'checkWebhookHealth').length, 0);
});

test('webhook monitor alerts before acknowledgement storage is exhausted', () => {
  const gmailApp = makeGmailApp([]); const sent = [];
  gmailApp.sendEmail = (...args) => sent.push(args);
  const { ctx } = loadGas({ gmailApp });
  ctx.saveIntegrationWebhook({ url: 'https://example.com/hook', gmailLabel: 'L', since: '2026-01-01T00:00:00Z' });
  ctx.configureWebhookMonitor({ enabled: true, email: 'owner@example.com', staleMinutes: 30 });
  ctx.runWorkerNow();
  const config = ctx.PropertyStore.getJson('MAILBRIDGE_WEBHOOK', null);
  ctx.PropertyStore.update('MAILBRIDGE_CONSUMERS', {}, (state) => {
    for (let i = 0; i < 2400; i++) state[config.consumerId].ack['message' + i] = true;
    return state;
  });
  ctx.checkWebhookHealth();
  assert.equal(sent.length, 1);
  assert.match(sent[0][2], /2400 \/ 3000/);
});
