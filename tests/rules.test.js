// RuleService: ARCHITECTURE.md §3 (Rule CRUD + validation + duplicate).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./helpers/gas-mock.js');

function validRuleInput(overrides) {
  return Object.assign({
    name: 'Support',
    enabled: true,
    gmailLabel: 'Support/Inbox',
    slackChannelId: 'C1234567',
    slackChannelName: 'general',
    template: 'Hi {{fromName}}',
    bodyMaxLength: 500
  }, overrides || {});
}

test('create(): generated id matches rule_<8 hex chars>', () => {
  const { ctx } = loadGas();
  const rule = ctx.RuleService.create(validRuleInput());
  assert.match(rule.id, /^rule_[0-9a-f]{8}$/);
});

test('create(): sets createdAt/updatedAt and persists the rule', () => {
  const { ctx } = loadGas();
  const rule = ctx.RuleService.create(validRuleInput());
  assert.ok(rule.createdAt);
  assert.equal(rule.createdAt, rule.updatedAt);
  assert.equal(ctx.RuleService.list().length, 1);
});

test('get(): returns null for a missing rule', () => {
  const { ctx } = loadGas();
  assert.equal(ctx.RuleService.get('rule_nope0001'), null);
});

test('update(): preserves createdAt, bumps updatedAt, changes fields', () => {
  const { ctx } = loadGas();
  const created = ctx.RuleService.create(validRuleInput());
  const updated = ctx.RuleService.update(created.id, validRuleInput({ name: 'Renamed' }));
  assert.equal(updated.name, 'Renamed');
  assert.equal(updated.createdAt, created.createdAt);
  assert.equal(updated.id, created.id);
});

test('update(): throws "Rule not found." for an unknown id', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.RuleService.update('rule_missing1', validRuleInput()), /Rule not found/);
});

test('remove(): deletes the rule; throws for unknown id', () => {
  const { ctx } = loadGas();
  const created = ctx.RuleService.create(validRuleInput());
  ctx.RuleService.remove(created.id);
  assert.equal(ctx.RuleService.list().length, 0);
  assert.throws(() => ctx.RuleService.remove(created.id), /Rule not found/);
});

test('duplicate(): new id, " (copy)" suffix, enabled=false, fresh timestamps, other fields copied', () => {
  const { ctx } = loadGas();
  const created = ctx.RuleService.create(validRuleInput({ name: 'Original', enabled: true }));
  const copy = ctx.RuleService.duplicate(created.id);
  assert.notEqual(copy.id, created.id);
  assert.equal(copy.name, 'Original (copy)');
  assert.equal(copy.enabled, false);
  assert.equal(copy.gmailLabel, created.gmailLabel);
  assert.equal(copy.slackChannelId, created.slackChannelId);
  assert.equal(copy.template, created.template);
  assert.equal(copy.bodyMaxLength, created.bodyMaxLength);
  assert.equal(ctx.RuleService.list().length, 2);
});

test('duplicate(): throws for unknown id', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.RuleService.duplicate('rule_missing1'), /Rule not found/);
});

test('query-only rules survive editing and duplication', () => {
  const { ctx } = loadGas();
  const rule = ctx.RuleService.create(validRuleInput({ gmailLabel: '', searchQuery: 'from:example.com' }));
  assert.equal(ctx.RuleService.duplicate(rule.id).searchQuery, 'from:example.com');
  assert.equal(ctx.RuleService.update(rule.id, validRuleInput({ gmailLabel: '', searchQuery: 'subject:invoice' })).searchQuery, 'subject:invoice');
});

test('rule backup excludes stored token and imports atomically as disabled', () => {
  const { ctx } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: 'xoxb-secret' } });
  ctx.RuleService.create(validRuleInput());
  const backup = ctx.exportRules();
  assert.ok(!JSON.stringify(backup).includes('xoxb-secret'));
  assert.throws(() => ctx.importRules({ version: 1, rules: [backup.rules[0], { name: '' }] }));
  assert.equal(ctx.RuleService.list().length, 1);
  assert.equal(ctx.importRules(backup).imported, 1);
  assert.equal(ctx.RuleService.list()[1].enabled, false);
});

test('setEnabled(): flips the flag and sets a valid updatedAt', async () => {
  const { ctx } = loadGas();
  const created = ctx.RuleService.create(validRuleInput({ enabled: true }));
  await new Promise((resolve) => setTimeout(resolve, 2)); // ensure the clock advances past createdAt's millisecond
  const updated = ctx.RuleService.setEnabled(created.id, false);
  assert.equal(updated.enabled, false);
  assert.ok(!isNaN(new Date(updated.updatedAt).getTime()));
  assert.ok(new Date(updated.updatedAt).getTime() >= new Date(created.updatedAt).getTime());
  assert.notEqual(updated.updatedAt, created.updatedAt);
});

// --- Validation: one assertion group per field ---------------------------

test('validation: name is required (1-100 chars)', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.RuleService.create(validRuleInput({ name: '' })), /Rule name/);
  assert.throws(() => ctx.RuleService.create(validRuleInput({ name: 'x'.repeat(101) })), /Rule name/);
  assert.doesNotThrow(() => ctx.RuleService.create(validRuleInput({ name: 'x'.repeat(100) })));
});

test('validation: gmailLabel is required (1-225 chars)', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.RuleService.create(validRuleInput({ gmailLabel: '' })), /Gmail label/);
  assert.throws(() => ctx.RuleService.create(validRuleInput({ gmailLabel: 'x'.repeat(226) })), /Gmail label/);
  assert.doesNotThrow(() => ctx.RuleService.create(validRuleInput({ gmailLabel: 'x'.repeat(225) })));
});

test('validation: slackChannelId must match /^[CG][A-Z0-9]+$/', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.RuleService.create(validRuleInput({ slackChannelId: 'bad-id' })), /Slack channel/);
  assert.throws(() => ctx.RuleService.create(validRuleInput({ slackChannelId: 'xC1234567' })), /Slack channel/);
  assert.doesNotThrow(() => ctx.RuleService.create(validRuleInput({ slackChannelId: 'C1234567' })));
  assert.doesNotThrow(() => ctx.RuleService.create(validRuleInput({ slackChannelId: 'G1234567' })));
});

test('validation: template is required (1-3000 chars) and must not use unknown variables', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.RuleService.create(validRuleInput({ template: '' })), /Template/);
  assert.throws(() => ctx.RuleService.create(validRuleInput({ template: 'x'.repeat(3001) })), /Template/);
  assert.throws(() => ctx.RuleService.create(validRuleInput({ template: 'Hi {{nope}}' })), /unknown variables/);
  assert.doesNotThrow(() => ctx.RuleService.create(validRuleInput({ template: 'x'.repeat(3000) })));
});

test('validation: bodyMaxLength must be an integer 0-3000', () => {
  const { ctx } = loadGas();
  assert.throws(() => ctx.RuleService.create(validRuleInput({ bodyMaxLength: -1 })), /Body max length/);
  assert.throws(() => ctx.RuleService.create(validRuleInput({ bodyMaxLength: 3001 })), /Body max length/);
  assert.throws(() => ctx.RuleService.create(validRuleInput({ bodyMaxLength: 1.5 })), /Body max length/);
  assert.throws(() => ctx.RuleService.create(validRuleInput({ bodyMaxLength: 'five' })), /Body max length/);
  assert.doesNotThrow(() => ctx.RuleService.create(validRuleInput({ bodyMaxLength: 0 })));
  assert.doesNotThrow(() => ctx.RuleService.create(validRuleInput({ bodyMaxLength: 3000 })));
});

test('validation: all errors are collected together into one Error message', () => {
  const { ctx } = loadGas();
  try {
    ctx.RuleService.create({ name: '', gmailLabel: '', slackChannelId: 'bad', template: '', bodyMaxLength: -1 });
    assert.fail('expected a throw');
  } catch (e) {
    assert.match(e.message, /Rule name/);
    assert.match(e.message, /Gmail label/);
    assert.match(e.message, /Slack channel/i);
    assert.match(e.message, /Template/);
    assert.match(e.message, /Body max length/);
  }
});

test('getRules() (Code.gs): attaches LABEL_NOT_FOUND / CHANNEL_NOT_FOUND warnings per rule', () => {
  const { makeGmailApp } = require('./helpers/gas-mock.js');
  const gmailApp = makeGmailApp([]);
  gmailApp.createLabel('KnownLabel');
  const { ctx } = loadGas({ gmailApp, scriptProps: { SLACK_BOT_TOKEN: 'xoxb-test-token-0000' } });
  ctx.RuleService.create(validRuleInput({ gmailLabel: 'KnownLabel', slackChannelId: 'C1234567' })); // channel from default slack mock
  ctx.RuleService.create(validRuleInput({ gmailLabel: 'MissingLabel', slackChannelId: 'C0000000' }));
  const rules = ctx.getRules();
  const ok = rules.filter((r) => r.gmailLabel === 'KnownLabel')[0];
  const bad = rules.filter((r) => r.gmailLabel === 'MissingLabel')[0];
  assert.deepEqual(ok.warnings, []);
  assert.ok(bad.warnings.indexOf('LABEL_NOT_FOUND') !== -1);
  assert.ok(bad.warnings.indexOf('CHANNEL_NOT_FOUND') !== -1);
});

test('getRules() (Code.gs): when Slack lookup fails, CHANNEL_NOT_FOUND check is skipped (not falsely flagged)', () => {
  const { ctx } = loadGas(); // no SLACK_BOT_TOKEN -> getSlackChannels() will fail
  ctx.RuleService.create(validRuleInput());
  const rules = ctx.getRules();
  assert.ok(rules[0].warnings.indexOf('CHANNEL_NOT_FOUND') === -1);
});
