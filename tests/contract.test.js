// Contract check (QA task item 3): every App.api('xxx', ...) / api('xxx', ...)
// call name found in web/*.html must exist as a top-level function in
// src/Code.gs (ARCHITECTURE.md §11's public API surface, called via
// google.script.run).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const CODE_GS = path.join(ROOT, 'src', 'Code.gs');

function listHtmlFiles() {
  return fs.readdirSync(WEB_DIR).filter((f) => f.endsWith('.html')).map((f) => path.join(WEB_DIR, f));
}

function extractApiCalls() {
  const calls = new Set();
  // Matches App.api('name', ...) and api('name', ...) — the latter is used
  // inside App.html's own IIFE where `api` is a local function, and from
  // other views via the `App.api` alias.
  const re = /\bApp\.api\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
  const re2 = /(?<!\.)\bapi\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
  listHtmlFiles().forEach((file) => {
    const content = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = re.exec(content)) !== null) calls.add(m[1]);
    while ((m = re2.exec(content)) !== null) calls.add(m[1]);
  });
  return calls;
}

// ARCHITECTURE.md §1: "private 関数は末尾に `_` を付ける" — a trailing
// underscore means it's an internal helper, NOT callable via
// google.script.run, so it is excluded from the public API surface here.
function extractTopLevelFunctionNames() {
  const content = fs.readFileSync(CODE_GS, 'utf8');
  const names = new Set();
  const re = /^function\s+([a-zA-Z0-9_]+)\s*\(/gm;
  let m;
  while ((m = re.exec(content)) !== null) {
    if (!m[1].endsWith('_')) names.add(m[1]);
  }
  return names;
}

test('every App.api(...)/api(...) call name used in web/*.html exists as a top-level function in src/Code.gs', () => {
  const calls = extractApiCalls();
  const topLevelFns = extractTopLevelFunctionNames();
  assert.ok(calls.size > 10, 'sanity check: expected to find a healthy number of api() call sites, found ' + calls.size);

  const missing = [...calls].filter((name) => !topLevelFns.has(name));
  assert.deepEqual(missing, [], 'these api() call names used in web/*.html have no matching top-level function in src/Code.gs: ' + missing.join(', '));
});

test('MockApi (web/App.html) implements a handler for every API name used elsewhere in web/*.html', () => {
  const content = fs.readFileSync(path.join(WEB_DIR, 'App.html'), 'utf8');
  const handlersBlock = content.slice(content.indexOf('var handlers = {'), content.indexOf('\n    function call('));
  const handlerNames = new Set();
  const re = /^\s*([a-zA-Z0-9_]+):\s*function/gm;
  let m;
  while ((m = re.exec(handlersBlock)) !== null) handlerNames.add(m[1]);

  const calls = extractApiCalls();
  const missing = [...calls].filter((name) => !handlerNames.has(name));
  assert.deepEqual(missing, [], 'MockApi has no handler for: ' + missing.join(', ') + ' (the local-browser preview would throw "unknown function" for these)');
});

test('every top-level public function in src/Code.gs intended for google.script.run is actually called from somewhere in web/*.html (dead-API check)', () => {
  // doGet/include are framework entry points, not called via google.script.run.
  const FRAMEWORK_ENTRY_POINTS = new Set(['doGet', 'include', 'getIntegrationMessages', 'startIntegrationSnapshot', 'getIntegrationSnapshotPage', 'acknowledgeIntegrationMessages', 'getIntegrationConsumerStatus', 'getIntegrationAttachment', 'getIntegrationMessage', 'createIntegrationDraft', 'createIntegrationReplyDraft', 'getIntegrationDraft', 'sendIntegrationDraft', 'saveIntegrationConsumerSettings', 'getIntegrationConsumerSettings', 'checkWebhookHealth']);
  const topLevelFns = extractTopLevelFunctionNames();
  const calls = extractApiCalls();
  const unused = [...topLevelFns].filter((name) => !FRAMEWORK_ENTRY_POINTS.has(name) && name !== 'runWorker' && !calls.has(name));
  // runWorker (no "Now" suffix) is the trigger-invoked entry point per
  // ARCHITECTURE.md §11 and is intentionally never called from the UI.
  assert.deepEqual(unused, [], 'these public Code.gs functions are never called from web/*.html — dead API surface or a naming drift to double check: ' + unused.join(', '));
});

// --- Field-name checks on representative payloads (spot checks beyond the
// pure name-matching above — these catch a renamed nested field that the
// generic scan can't see). ---------------------------------------------

test('Dashboard.html reads fields that getDashboardData() (Code.gs) actually returns', () => {
  const dashboardHtml = fs.readFileSync(path.join(WEB_DIR, 'Dashboard.html'), 'utf8');
  const codeGs = fs.readFileSync(CODE_GS, 'utf8');
  const expectedFields = [
    'data.gmail', 'data.slack', 'data.worker', 'data.rules', 'data.status',
    'status.lastRunAt', 'status.lastSuccessAt', 'status.lastError', 'status.lastRunSummary',
    'worker.installed', 'worker.pollIntervalMinutes', 'rules.total', 'rules.enabled'
  ];
  expectedFields.forEach((field) => {
    assert.ok(dashboardHtml.indexOf(field) !== -1, 'Dashboard.html no longer reads ' + field + ' — contract drift?');
  });
  // And the backend actually produces that shape.
  ['status:', 'worker:', 'rules:', 'gmail:', 'slack:'].forEach((key) => {
    assert.ok(codeGs.indexOf(key) !== -1, 'Code.gs getDashboardData() no longer returns ' + key);
  });
});

test('Connections.html reads slack.tokenMasked, matching getConnectionStatus()\'s documented shape', () => {
  const html = fs.readFileSync(path.join(WEB_DIR, 'Connections.html'), 'utf8');
  assert.ok(html.indexOf('slack.tokenMasked') !== -1);
  const codeGs = fs.readFileSync(CODE_GS, 'utf8');
  assert.ok(codeGs.indexOf('tokenMasked:') !== -1);
});

test('RuleEditor.html reads rule.warnings style fields consistent with getRules()/getRule() shape', () => {
  const rulesHtml = fs.readFileSync(path.join(WEB_DIR, 'Rules.html'), 'utf8');
  assert.ok(rulesHtml.indexOf('rule.warnings') !== -1);
  const codeGs = fs.readFileSync(CODE_GS, 'utf8');
  assert.ok(codeGs.indexOf('copy.warnings') !== -1);
});

test('previewTemplate(template, bodyMaxLength, ruleName) argument order matches RuleEditor.html\'s call site', () => {
  const html = fs.readFileSync(path.join(WEB_DIR, 'RuleEditor.html'), 'utf8');
  assert.match(html, /api\('previewTemplate',\s*textarea\.value,\s*Number\(bodyMaxEl\.value\),\s*nameEl\.value\)/);
  const codeGs = fs.readFileSync(CODE_GS, 'utf8');
  assert.match(codeGs, /function previewTemplate\(template, bodyMaxLength, ruleName\)/);
});
