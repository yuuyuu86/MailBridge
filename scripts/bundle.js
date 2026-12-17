#!/usr/bin/env node
// Builds a 3-file bundle in dist/ for deploying without clasp, by pasting into
// the Apps Script editor: Code.gs (all of src/), Index.html (web/ with includes
// expanded) and appsscript.json.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

// Files are concatenated in this order; Code.gs (entry points) goes last.
const SRC_ORDER = [
  'Config.gs', 'LogService.gs', 'StateService.gs', 'TemplateService.gs',
  'GmailService.gs', 'IntegrationService.gs', 'SlackService.gs', 'RuleService.gs', 'TriggerService.gs', 'Code.gs'
];

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function buildCode() {
  const srcFiles = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.gs'));
  const missing = srcFiles.filter((f) => SRC_ORDER.indexOf(f) === -1);
  if (missing.length) throw new Error('Add to SRC_ORDER in scripts/bundle.js: ' + missing.join(', '));

  const entry = "HtmlService.createTemplateFromFile('web/Index')";
  let code = SRC_ORDER.map((f) => '// ===== src/' + f + ' =====\n' + read('src/' + f)).join('\n\n');
  if (code.indexOf(entry) === -1) throw new Error('doGet entry point not found: ' + entry);
  // In the editor the page is a single file named "Index".
  return code.replace(entry, "HtmlService.createTemplateFromFile('Index')");
}

function buildIndex() {
  const index = read('web/Index.html');
  return index.replace(/<\?!=\s*include\('web\/([A-Za-z]+)'\)\s*\?>/g, (m, name) => {
    const content = read('web/' + name + '.html');
    // Inlined files become part of the template, so they must not contain scriptlets.
    if (content.indexOf('<?') !== -1) throw new Error('web/' + name + '.html contains "<?" and cannot be inlined');
    return content;
  });
}

function main() {
  const index = buildIndex();
  if (index.indexOf('<?') !== -1) throw new Error('Unexpanded scriptlet left in Index.html');
  fs.mkdirSync(DIST, { recursive: true });
  fs.writeFileSync(path.join(DIST, 'Code.gs'), buildCode());
  fs.writeFileSync(path.join(DIST, 'Index.html'), index);
  fs.copyFileSync(path.join(ROOT, 'appsscript.json'), path.join(DIST, 'appsscript.json'));
  console.log('Wrote dist/Code.gs, dist/Index.html, dist/appsscript.json');
}

module.exports = { buildCode, buildIndex };

if (require.main === module) main();
