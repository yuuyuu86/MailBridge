// TemplateService: ARCHITECTURE.md §8, SPEC §26-29/§77/§88.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./helpers/gas-mock.js');

function allVars(ctx) {
  const vars = {};
  ctx.TemplateService.VARIABLES.forEach((v) => { vars[v.name] = v.sample; });
  return vars;
}

test('TemplateService.VARIABLES exposes documented variables', () => {
  const { ctx } = loadGas();
  const names = ctx.TemplateService.VARIABLES.map((v) => v.name).sort();
  const expected = [
    'ruleName', 'from', 'fromName', 'fromEmail', 'to', 'subject', 'body',
    'receivedAt', 'gmailLabel', 'attachmentCount', 'attachmentNames', 'gmailUrl'
  ].sort();
  assert.deepEqual(names, expected);
});

test('render() expands all 11 variables', () => {
  const { ctx } = loadGas();
  const vars = allVars(ctx);
  const template = ctx.TemplateService.VARIABLES.map((v) => '{{' + v.name + '}}').join('|');
  const result = ctx.TemplateService.render(template, vars, { bodyMaxLength: 500 });
  assert.equal(result.warnings.length, 0);
  // Every sample value (after Slack-escaping where applicable) must appear.
  ctx.TemplateService.VARIABLES.forEach((v) => {
    if (v.name === 'body') return; // body goes through normalize/truncate separately below
    const expected = String(vars[v.name]).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    assert.ok(result.text.indexOf(expected) !== -1, 'missing expansion for ' + v.name);
  });
});

test('{{ name }} syntax allows surrounding whitespace', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('{{ ruleName }} / {{  subject  }}', { ruleName: 'R1', subject: 'S1' }, {});
  assert.equal(result.text, 'R1 / S1');
});

test('unknown variable becomes empty string and is reported in warnings', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('X{{nope}}Y', {}, {});
  assert.equal(result.text, 'XY');
  assert.deepEqual(result.warnings, ['nope']);
});

test('single-pass substitution: a value containing {{subject}} is not re-expanded (SPEC §88)', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('{{subject}}', { subject: '{{subject}} injected' }, {});
  assert.equal(result.text, '{{subject}} injected');
});

test('single-pass substitution across two variables: value of one does not trigger the other', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('{{a}}{{b}}', { a: '{{b}}', b: 'REAL' }, {});
  assert.equal(result.text, '{{b}}REAL');
});

test('Slack escaping neutralizes mail-sourced <!channel> and & and < >', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('{{subject}}', { subject: 'Hello <!channel> & <b>bold</b>' }, {});
  assert.equal(result.text, 'Hello &lt;!channel&gt; &amp; &lt;b&gt;bold&lt;/b&gt;');
  assert.ok(result.text.indexOf('<!channel>') === -1);
});

test('template-authored link syntax <{{gmailUrl}}|Open> stays a live Slack link', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('<{{gmailUrl}}|Open in Gmail>', { gmailUrl: 'https://mail.google.com/mail/u/0/#all/abc' }, {});
  assert.equal(result.text, '<https://mail.google.com/mail/u/0/#all/abc|Open in Gmail>');
});

test('bodyMaxLength truncates and appends an ellipsis', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('{{body}}', { body: 'abcdefghij' }, { bodyMaxLength: 5 });
  assert.equal(result.text, 'abcde…');
});

test('bodyMaxLength longer than the body leaves it untouched (no ellipsis)', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('{{body}}', { body: 'short' }, { bodyMaxLength: 500 });
  assert.equal(result.text, 'short');
});

test('bodyMaxLength = 0 yields an empty body', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('{{body}}', { body: 'abcdefghij' }, { bodyMaxLength: 0 });
  assert.equal(result.text, '');
});

test('body normalizes CRLF/CR to LF and trims surrounding whitespace', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.render('[{{body}}]', { body: '  Line1\r\nLine2\r\n  ' }, { bodyMaxLength: 500 });
  assert.equal(result.text, '[Line1\nLine2]');
});

test('validate(): valid template with only known variables', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.validate(ctx.TemplateService.DEFAULT_TEMPLATE);
  assert.equal(result.valid, true);
  assert.deepEqual(result.unknownVariables, []);
  assert.deepEqual(result.errors, []);
});

test('validate(): unknown variable makes it invalid and is listed once even if repeated', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.validate('{{nope}} and {{nope}} again, also {{alsoNope}}');
  assert.equal(result.valid, false);
  assert.deepEqual(result.unknownVariables, ['nope', 'alsoNope']);
});

test('validate(): empty template is invalid', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.validate('');
  assert.equal(result.valid, false);
  assert.ok(result.errors.length > 0);
});

test('validate(): template over 3000 chars is invalid', () => {
  const { ctx } = loadGas();
  const result = ctx.TemplateService.validate('x'.repeat(3001));
  assert.equal(result.valid, false);
});

test('sampleVars(): uses the given rule name and provides every variable', () => {
  const { ctx } = loadGas();
  const vars = ctx.TemplateService.sampleVars('My Rule');
  assert.equal(vars.ruleName, 'My Rule');
  ctx.TemplateService.VARIABLES.forEach((v) => {
    assert.ok(Object.prototype.hasOwnProperty.call(vars, v.name), 'missing sample for ' + v.name);
  });
  assert.ok(vars.from.indexOf(vars.fromName) !== -1);
  assert.ok(vars.from.indexOf(vars.fromEmail) !== -1);
});

test('DEFAULT_TEMPLATE matches ARCHITECTURE.md §8 / SPEC §107', () => {
  const { ctx } = loadGas();
  assert.equal(
    ctx.TemplateService.DEFAULT_TEMPLATE,
    '📩 *{{ruleName}}*\n\n*From*\n{{from}}\n\n*Subject*\n{{subject}}\n\n{{body}}\n\n<{{gmailUrl}}|Open in Gmail>'
  );
});
