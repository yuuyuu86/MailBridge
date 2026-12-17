// Static checks (QA task item 4): .claspignore push surface, .gitignore
// secrets, no organization-specific names (SPEC §129, ARCHITECTURE §0), and
// no real-looking xoxb- token anywhere in the repo.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function walk(dir, exclude) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (exclude.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, exclude));
    else out.push(full);
  }
  return out;
}

const EXCLUDE_DIRS = new Set(['.git', 'node_modules']);

test('.claspignore: push surface resolves to exactly appsscript.json, src/**, web/** (ignore-all + explicit un-ignore)', () => {
  const content = fs.readFileSync(path.join(ROOT, '.claspignore'), 'utf8');
  const lines = content.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  assert.ok(lines.indexOf('**/**') !== -1, 'expected a blanket ignore-everything rule as the base');
  const unignored = lines.filter((l) => l.startsWith('!'));
  assert.deepEqual(unignored.sort(), ['!appsscript.json', '!src/**', '!web/**'].sort());
});

test('.claspignore: explicitly excludes repo-only directories even under the ignore-all default (defense in depth)', () => {
  const content = fs.readFileSync(path.join(ROOT, '.claspignore'), 'utf8');
  ['docs/**', 'examples/**', 'tests/**', '*.md'].forEach((pattern) => {
    assert.ok(content.indexOf(pattern) !== -1, '.claspignore missing expected exclusion: ' + pattern);
  });
});

test('.gitignore: .clasp.json (contains the real Script ID) is ignored', () => {
  const content = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  const lines = content.split('\n').map((l) => l.trim());
  assert.ok(lines.indexOf('.clasp.json') !== -1, '.gitignore must list .clasp.json exactly');
});

test('.gitignore: also covers common secret-shaped files (.env, secrets.json)', () => {
  const content = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  ['.env', 'secrets.json'].forEach((pattern) => {
    assert.ok(content.indexOf(pattern) !== -1, '.gitignore missing: ' + pattern);
  });
});

// MailBridge is organization-agnostic (ARCHITECTURE.md §0, SPEC §129). The
// only place an organization name may appear is the original spec, docs/SPEC.md.
test('no organization-specific name outside docs/SPEC.md', () => {
  const ORG_NAME = /hanabi/i;
  const files = [path.join(ROOT, 'README.md'), path.join(ROOT, 'CONTRIBUTING.md')];
  ['src', 'web', 'examples', 'tests'].forEach((dirName) => {
    walk(path.join(ROOT, dirName), EXCLUDE_DIRS).forEach((file) => files.push(file));
  });
  const offenders = [];
  files.filter((file) => file !== __filename).forEach((file) => {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, idx) => {
      if (ORG_NAME.test(line)) offenders.push(path.relative(ROOT, file) + ':' + (idx + 1));
    });
  });
  assert.deepEqual(offenders, [], 'organization-specific references found: ' + offenders.join(', '));
});

test('no real-looking Slack bot token (xoxb-<11+ digits>-<11+ digits>-<24 alnum>) anywhere in the repo, outside node_modules/.git/tests', () => {
  // A REAL xoxb- token has the shape xoxb-<numeric>-<numeric>-<24 alphanumeric>.
  // Short placeholders like "xoxb-...", "xoxb-fake", "xoxb-…abcd" used in
  // docs/mocks/placeholders do not match this and are intentionally allowed.
  // tests/** is QA's own scratch area and legitimately contains dummy
  // token-shaped fixtures for exercising the masking logic — excluded here
  // per the task's own instruction ("テスト用ダミーは除く").
  const REAL_TOKEN_SHAPE = /xoxb-\d{10,}-\d{10,}-[A-Za-z0-9]{20,}/;
  const offenders = [];
  walk(ROOT, new Set([...EXCLUDE_DIRS, 'tests'])).forEach((file) => {
    let content;
    try { content = fs.readFileSync(file, 'utf8'); } catch (e) { return; } // skip binaries
    const m = content.match(REAL_TOKEN_SHAPE);
    if (m) offenders.push(path.relative(ROOT, file) + ': ' + m[0]);
  });
  assert.deepEqual(offenders, [], 'found a real-looking Slack token shape: ' + offenders.join(', '));
});

test('package.json: "test" script matches `node --test tests/`', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.test, 'node --test tests/');
});

test('tests/ introduces no external npm dependency (no package.json/node_modules of its own, no require() of a non-builtin)', () => {
  const testsDir = path.join(ROOT, 'tests');
  const files = walk(testsDir, EXCLUDE_DIRS).filter((f) => f.endsWith('.js'));
  const BUILTINS = new Set(['node:test', 'node:assert', 'node:fs', 'node:path', 'node:vm', 'vm', 'fs', 'path', 'assert']);
  const offenders = [];
  files.forEach((file) => {
    const content = fs.readFileSync(file, 'utf8');
    const re = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(content)) !== null) {
      const dep = m[1];
      const isBuiltin = BUILTINS.has(dep) || dep.startsWith('node:') || dep.startsWith('.') || dep.startsWith('/');
      if (!isBuiltin) offenders.push(path.relative(ROOT, file) + ' -> ' + dep);
    }
  });
  assert.deepEqual(offenders, []);
});
