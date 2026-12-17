// web/App.html: extracts MailBridgeApp.escapeHtml / renderMrkdwnPreview into
// a node:vm context (with a minimal DOM-less `window`) and exercises them
// directly — XSS checks per SPEC §87/§88 and ARCHITECTURE.md §12.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP_HTML = fs.readFileSync(path.join(__dirname, '..', 'web', 'App.html'), 'utf8');

function extractScriptBlock(html, marker) {
  const start = html.indexOf(marker);
  if (start === -1) throw new Error('marker not found: ' + marker);
  const scriptStart = html.lastIndexOf('<script>', start);
  const scriptEnd = html.indexOf('</script>', start);
  return html.slice(scriptStart + '<script>'.length, scriptEnd);
}

function loadMailBridgeApp() {
  const code = extractScriptBlock(APP_HTML, 'window.MailBridgeApp = (function');
  const sandbox = {
    window: {},
    document: {
      getElementById: () => null,
      querySelectorAll: () => []
    },
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'App-escaping.js' });
  return sandbox.window.MailBridgeApp;
}

test('escapeHtml(): escapes & < > " \' (full HTML-attribute-safe set)', () => {
  const App = loadMailBridgeApp();
  const out = App.escapeHtml(`& < > " '`);
  assert.equal(out, '&amp; &lt; &gt; &quot; &#39;');
});

test('escapeHtml(): null/undefined become empty string, not "null"/"undefined"', () => {
  const App = loadMailBridgeApp();
  assert.equal(App.escapeHtml(null), '');
  assert.equal(App.escapeHtml(undefined), '');
});

test('renderMrkdwnPreview(): a mail-sourced <img onerror=...> never becomes a live tag', () => {
  const App = loadMailBridgeApp();
  const payload = '<img src=x onerror="alert(1)">';
  const out = App.renderMrkdwnPreview(payload);
  assert.equal(out.indexOf('<img'), -1, 'raw <img> tag must not survive into the rendered HTML: ' + out);
  assert.ok(out.indexOf('&lt;img') !== -1);
});

test('renderMrkdwnPreview(): a javascript: URL inside Slack link syntax is NOT turned into a clickable <a href>', () => {
  const App = loadMailBridgeApp();
  const payload = '<javascript:alert(1)|Click me>';
  const out = App.renderMrkdwnPreview(payload);
  assert.equal(out.indexOf('<a '), -1, 'only http(s) links should become <a> tags: ' + out);
});

test('renderMrkdwnPreview(): an http(s) <url|text> pair DOES become a live, safe <a> link', () => {
  const App = loadMailBridgeApp();
  const out = App.renderMrkdwnPreview('<https://example.com/path|Open in Gmail>');
  assert.match(out, /<a href="https:\/\/example\.com\/path" target="_blank" rel="noopener noreferrer">Open in Gmail<\/a>/);
});

test('renderMrkdwnPreview(): bold/italic/strike/code formatting renders as real tags on plain text', () => {
  const App = loadMailBridgeApp();
  const out = App.renderMrkdwnPreview('*bold* _italic_ ~strike~ `code`');
  assert.equal(out, '<strong>bold</strong> <em>italic</em> <del>strike</del> <code>code</code>');
});

test('renderMrkdwnPreview(): mail-sourced *, _, ~ characters INSIDE a link URL do not corrupt the href', () => {
  const App = loadMailBridgeApp();
  const out = App.renderMrkdwnPreview('<https://example.com/a_b_c|Open>');
  assert.ok(out.indexOf('href="https://example.com/a_b_c"') !== -1, 'url must survive untouched: ' + out);
  assert.equal(out.indexOf('<em>'), -1, 'the "_b_" inside the URL must NOT be turned into <em>: ' + out);
});

test('renderMrkdwnPreview(): newline becomes <br>, and the whole string was HTML-escaped first (no stray tags from raw input)', () => {
  const App = loadMailBridgeApp();
  const out = App.renderMrkdwnPreview('line1\nline2 <script>alert(1)</script>');
  assert.ok(out.indexOf('<br>') !== -1);
  assert.equal(out.indexOf('<script>'), -1);
});

test('renderMrkdwnPreview(): a bare <https://url> (no pipe/text) also becomes a live link, using the URL as its own text', () => {
  const App = loadMailBridgeApp();
  const out = App.renderMrkdwnPreview('<https://example.com/bare>');
  assert.match(out, /<a href="https:\/\/example\.com\/bare" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/bare<\/a>/);
});
