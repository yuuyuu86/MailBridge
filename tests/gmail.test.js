// GmailService: ARCHITECTURE.md §4, §10.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas, makeGmailApp } = require('./helpers/gas-mock.js');

test('parseFromHeader_: "Name" <email> with quotes', () => {
  const { ctx } = loadGas();
  const parsed = ctx.parseFromHeader_('"山田太郎" <example@example.com>');
  assert.deepEqual(parsed, { fromName: '山田太郎', fromEmail: 'example@example.com' });
});

test('parseFromHeader_: Name <email> without quotes', () => {
  const { ctx } = loadGas();
  const parsed = ctx.parseFromHeader_('山田太郎 <example@example.com>');
  assert.deepEqual(parsed, { fromName: '山田太郎', fromEmail: 'example@example.com' });
});

test('parseFromHeader_: bare email address, no display name', () => {
  const { ctx } = loadGas();
  const parsed = ctx.parseFromHeader_('example@example.com');
  assert.deepEqual(parsed, { fromName: '', fromEmail: 'example@example.com' });
});

test('parseFromHeader_: empty/missing header', () => {
  const { ctx } = loadGas();
  assert.deepEqual(ctx.parseFromHeader_(''), { fromName: '', fromEmail: '' });
  assert.deepEqual(ctx.parseFromHeader_(null), { fromName: '', fromEmail: '' });
});

test('buildGmailSearchQuery_: escapes embedded double quotes in the label', () => {
  const { ctx } = loadGas();
  const since = new Date('2026-01-01T00:00:00Z');
  const query = ctx.buildGmailSearchQuery_('Weird"Label', since);
  assert.equal(query, 'label:"Weird\\"Label" after:' + Math.floor(since.getTime() / 1000) + ' in:anywhere');
});

test('buildGmailSearchQuery_: includes in:anywhere so archived mail is searched', () => {
  const { ctx } = loadGas();
  const query = ctx.buildGmailSearchQuery_('Support', new Date());
  assert.ok(query.indexOf('in:anywhere') !== -1);
});

test('search conditions are grouped with the optional label and date bound', () => {
  const { ctx } = loadGas();
  const date = new Date('2026-01-01T00:00:00Z');
  assert.equal(ctx.buildGmailSearchQuery_('', date, 'from:a OR from:b'), '(from:a OR from:b) after:1767225600 in:anywhere');
  assert.match(ctx.buildGmailSearchQuery_('Support', date, 'subject:invoice'), /^label:"Support" \(subject:invoice\) after:/);
});

test('findMessages(): returns MailInfo oldest-first with the full shape', () => {
  const now = new Date();
  const older = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const newer = new Date(now.getTime() - 1 * 60 * 60 * 1000);
  const gmailApp = makeGmailApp([
    {
      id: 'thread-1', labels: ['Support'],
      messages: [
        { id: 'm-new', threadId: 'thread-1', from: 'A <a@example.com>', to: 'me@example.com', subject: 'New', body: 'body-new', date: newer, attachments: [{ getName: () => 'a.pdf' }, { getName: () => 'b.txt' }] },
        { id: 'm-old', threadId: 'thread-1', from: 'B <b@example.com>', to: 'me@example.com', subject: 'Old', body: 'body-old', date: older, attachments: [] }
      ]
    }
  ]);
  const { ctx } = loadGas({ gmailApp });
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const results = ctx.GmailService.findMessages('Support', since, 30, () => false, {});
  assert.equal(results.length, 2);
  assert.equal(results[0].id, 'm-old');
  assert.equal(results[1].id, 'm-new');
  assert.deepEqual(Object.keys(results[0]).sort(), [
    'attachmentCount', 'attachmentNames', 'attachmentNameList', 'date', 'from', 'fromEmail', 'fromName', 'id', 'plainBody', 'subject', 'threadId', 'to'
  ].sort());
  assert.equal(results[1].attachmentCount, 2);
  assert.equal(results[1].attachmentNames, 'a.pdf, b.txt');
});

test('findMessages(): already-processed exclusion happens BEFORE the limit is applied', () => {
  // 40 already-processed messages + 1 new one; limit=30 must still surface the new one.
  const now = new Date();
  const messages = [];
  for (let i = 0; i < 40; i++) {
    messages.push({
      id: 'old-' + i, threadId: 'thread-1', from: 'A <a@example.com>', to: 'me@example.com',
      subject: 'Old ' + i, body: 'b', attachments: [],
      date: new Date(now.getTime() - (40 - i) * 60 * 60 * 1000) // oldest first
    });
  }
  messages.push({
    id: 'new-1', threadId: 'thread-1', from: 'A <a@example.com>', to: 'me@example.com',
    subject: 'New', body: 'b', attachments: [], date: now
  });
  const gmailApp = makeGmailApp([{ id: 'thread-1', labels: ['Support'], messages }]);
  const { ctx } = loadGas({ gmailApp });
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const processed = {};
  for (let i = 0; i < 40; i++) processed['old-' + i] = true;
  const stats = {};
  const results = ctx.GmailService.findMessages('Support', since, 30, (id) => !!processed[id], stats);
  assert.equal(results.length, 1);
  assert.equal(results[0].id, 'new-1');
  assert.equal(stats.skippedCount, 40);
});

test('findMessages(): disabled-rule label mismatch returns nothing', () => {
  const gmailApp = makeGmailApp([
    { id: 'thread-1', labels: ['Other'], messages: [{ id: 'm1', threadId: 'thread-1', from: 'a@example.com', subject: 's', body: 'b', date: new Date(), attachments: [] }] }
  ]);
  const { ctx } = loadGas({ gmailApp });
  const results = ctx.GmailService.findMessages('Support', new Date(0), 30, () => false, {});
  assert.equal(results.length, 0);
});

test('findMessages(): respects limit when nothing is excluded', () => {
  const now = new Date();
  const messages = [];
  for (let i = 0; i < 5; i++) {
    messages.push({ id: 'm' + i, threadId: 't', from: 'a@example.com', subject: 's' + i, body: 'b', attachments: [], date: new Date(now.getTime() - i * 1000) });
  }
  const gmailApp = makeGmailApp([{ id: 't', labels: ['L'], messages }]);
  const { ctx } = loadGas({ gmailApp });
  const results = ctx.GmailService.findMessages('L', new Date(0), 3, () => false, {});
  assert.equal(results.length, 3);
});

test('ensureLabel(): creates the label if missing, returns existing one otherwise', () => {
  const { ctx } = loadGas();
  const created = ctx.GmailService.ensureLabel('New/Label');
  assert.equal(created.getName(), 'New/Label');
  const again = ctx.GmailService.ensureLabel('New/Label');
  assert.equal(again.getName(), 'New/Label');
  assert.deepEqual(ctx.GmailService.listLabels(), ['New/Label']);
});

test('listLabels(): returns sorted user label names', () => {
  const gmailApp = makeGmailApp([]);
  const { ctx } = loadGas({ gmailApp });
  ctx.GmailService.ensureLabel('Zeta');
  ctx.GmailService.ensureLabel('Alpha');
  assert.deepEqual(ctx.GmailService.listLabels(), ['Alpha', 'Zeta']);
});

test('getProfileEmail(): delegates to Session.getEffectiveUser().getEmail()', () => {
  const { ctx } = loadGas({ userEmail: 'someone@example.com' });
  assert.equal(ctx.GmailService.getProfileEmail(), 'someone@example.com');
});
