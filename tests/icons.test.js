// web/Icons.html: every icon the views ask for must exist in the inlined Lucide set.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const WEB = path.join(__dirname, '..', 'web');

function loadIcons() {
  const html = fs.readFileSync(path.join(WEB, 'Icons.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const ctx = {};
  vm.runInNewContext(script + '\nthis.MailBridgeIcons = MailBridgeIcons;', ctx);
  return ctx.MailBridgeIcons;
}

test('every icon referenced from web/*.html is defined', () => {
  const Icons = loadIcons();
  const used = new Set();
  fs.readdirSync(WEB).forEach((file) => {
    const content = fs.readFileSync(path.join(WEB, file), 'utf8');
    for (const m of content.matchAll(/(?:App|MailBridgeIcons)\.icon\('([a-z-]+)'\)/g)) used.add(m[1]);
  });
  assert.ok(used.size > 0);
  used.forEach((name) => assert.doesNotThrow(() => Icons.icon(name), 'missing icon: ' + name));
});

test('icon() returns decorative inline SVG and rejects unknown names', () => {
  const Icons = loadIcons();
  const svg = Icons.icon('mail');
  assert.match(svg, /^<svg class="icon icon-mail"[^>]*aria-hidden="true"/);
  assert.throws(() => Icons.icon('no-such-icon'), /Unknown icon/);
});
