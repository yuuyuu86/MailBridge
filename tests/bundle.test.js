// scripts/bundle.js: the 3-file bundle used for deploying without clasp.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadGas } = require('./helpers/gas-mock.js');
const { buildCode, buildIndex } = require('../scripts/bundle.js');

test('bundled Code.gs loads and serves the single-file "Index" page', () => {
  const { ctx } = loadGas({ code: buildCode() });
  const requested = [];
  const original = ctx.HtmlService.createTemplateFromFile;
  ctx.HtmlService.createTemplateFromFile = (name) => { requested.push(name); return original(name); };
  ctx.doGet({});
  assert.deepEqual(requested, ['Index']);
});

test('bundled Code.gs exposes the same public API as src/', () => {
  const fromSrc = loadGas().ctx;
  const fromBundle = loadGas({ code: buildCode() }).ctx;
  const publicNames = (ctx) => Object.keys(ctx).filter((k) => typeof ctx[k] === 'function' && !k.endsWith('_')).sort();
  assert.deepEqual(publicNames(fromBundle), publicNames(fromSrc));
  const rule = fromBundle.createRule({
    name: 'Support', enabled: true, gmailLabel: 'Support', slackChannelId: 'C1234567',
    slackChannelName: 'support', template: '{{subject}}', bodyMaxLength: 100
  });
  assert.equal(fromBundle.getRule(rule.id).name, 'Support');
});

test('bundled Index.html inlines every view and leaves no scriptlets', () => {
  const html = buildIndex();
  assert.equal(html.indexOf('<?'), -1);
  const views = fs.readdirSync(path.join(__dirname, '..', 'web')).filter((f) => f !== 'Index.html');
  views.forEach((file) => {
    const content = fs.readFileSync(path.join(__dirname, '..', 'web', file), 'utf8');
    assert.ok(html.indexOf(content) !== -1, file + ' is not inlined');
  });
});
