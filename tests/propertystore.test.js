// PropertyStore / ConfigService: ARCHITECTURE.md §2, §3.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas, PER_VALUE_LIMIT_BYTES } = require('./helpers/gas-mock.js');

test('splitIntoChunks_/joinChunks_ round-trip for a value under the chunk size', () => {
  const { ctx } = loadGas();
  const chunks = ctx.splitIntoChunks_('hello world', 8000);
  assert.deepEqual(chunks, ['hello world']);
  assert.equal(ctx.joinChunks_(chunks), 'hello world');
});

test('PropertyStore.setJson/getJson: large value is split into multiple 8000-char chunks and round-trips', () => {
  const { ctx, env } = loadGas();
  const bigArray = [];
  for (let i = 0; i < 2000; i++) bigArray.push('item-' + i);
  const serialized = JSON.stringify(bigArray);
  ctx.PropertyStore.setJson('TEST_BIG', bigArray);

  const count = parseInt(env.scriptProps['TEST_BIG__count'], 10);
  assert.ok(count > 1, 'expected more than one chunk for a ' + serialized.length + '-char value');
  // Each stored chunk property itself must respect the per-value limit this
  // chunking exists to avoid (sanity check on the mock + the production code).
  for (let i = 0; i < count; i++) {
    assert.ok(Buffer.byteLength(env.scriptProps['TEST_BIG__' + i], 'utf8') <= PER_VALUE_LIMIT_BYTES);
  }

  const roundTripped = ctx.PropertyStore.getJson('TEST_BIG', null);
  assert.deepEqual(roundTripped, bigArray);
});

test('PropertyStore.setJson: shrinking a value deletes now-unused old chunks', () => {
  const { ctx, env } = loadGas();
  const big = 'x'.repeat(30000); // several chunks at 8000/chunk
  ctx.PropertyStore.setJson('SHRINK', big);
  const oldCount = parseInt(env.scriptProps['SHRINK__count'], 10);
  assert.ok(oldCount >= 4);

  ctx.PropertyStore.setJson('SHRINK', 'small');
  const newCount = parseInt(env.scriptProps['SHRINK__count'], 10);
  assert.equal(newCount, 1);
  // Chunks beyond the new count must be gone, not left behind as garbage.
  for (let i = newCount; i < oldCount; i++) {
    assert.equal(env.scriptProps['SHRINK__' + i], undefined);
  }
  assert.deepEqual(ctx.PropertyStore.getJson('SHRINK', null), 'small');
});

test('PropertyStore.remove: clears all chunks and the count marker', () => {
  const { ctx, env } = loadGas();
  ctx.PropertyStore.setJson('GONE', 'x'.repeat(20000));
  ctx.PropertyStore.remove('GONE');
  assert.equal(ctx.PropertyStore.getJson('GONE', 'DEFAULT'), 'DEFAULT');
  assert.equal(env.scriptProps['GONE__count'], undefined);
  assert.equal(env.scriptProps['GONE__0'], undefined);
});

test('PropertyStore.getJson: returns defaultValue when key is absent', () => {
  const { ctx } = loadGas();
  assert.deepEqual(ctx.PropertyStore.getJson('NOPE', { a: 1 }), { a: 1 });
});

test('PropertyStore.update: atomic read-modify-write — mutator sees freshest value and result is persisted', () => {
  const { ctx } = loadGas();
  ctx.PropertyStore.setJson('COUNTER', { n: 1 });
  const result = ctx.PropertyStore.update('COUNTER', { n: 0 }, (current) => ({ n: current.n + 1 }));
  assert.deepEqual(result, { n: 2 });
  assert.deepEqual(ctx.PropertyStore.getJson('COUNTER', null), { n: 2 });
});

test('PropertyStore.update: if the mutator throws, nothing is written and the lock is still released', () => {
  const { ctx } = loadGas();
  ctx.PropertyStore.setJson('SAFE', { n: 1 });
  assert.throws(() => {
    ctx.PropertyStore.update('SAFE', { n: 0 }, () => { throw new Error('boom'); });
  }, /boom/);
  assert.deepEqual(ctx.PropertyStore.getJson('SAFE', null), { n: 1 });
  // Lock must have been released — a subsequent operation must not hang/throw a lock error.
  assert.doesNotThrow(() => ctx.PropertyStore.setJson('SAFE', { n: 2 }));
});

test('ConfigService.load(): returns default config shape when nothing is stored', () => {
  const { ctx } = loadGas();
  const config = ctx.ConfigService.load();
  assert.equal(config.version, 1);
  assert.equal(config.setupCompleted, false);
  assert.deepEqual(config.rules, []);
  assert.equal(config.settings.pollIntervalMinutes, 5);
  assert.equal(config.settings.processedLabel, 'MailBridge/Processed');
  assert.equal(config.settings.defaultBodyMaxLength, 500);
  assert.equal(config.settings.logRetention, 200);
  assert.equal(config.settings.debugMode, false);
});

test('ConfigService: a stored config missing newer settings keys is migrated with defaults filled in', () => {
  const { ctx } = loadGas();
  ctx.PropertyStore.setJson('MAILBRIDGE_CONFIG', { version: 1, rules: [], settings: { pollIntervalMinutes: 10 } });
  const config = ctx.ConfigService.load();
  assert.equal(config.settings.pollIntervalMinutes, 10); // preserved
  assert.equal(config.settings.processedLabel, 'MailBridge/Processed'); // filled in
  assert.equal(config.settings.logRetention, 200); // filled in
});

test('ConfigService.update(): persists the mutator\'s return value', () => {
  const { ctx } = loadGas();
  ctx.ConfigService.update((config) => {
    config.setupCompleted = true;
    return config;
  });
  assert.equal(ctx.ConfigService.load().setupCompleted, true);
});

test('PropertiesService mock: throws when a single value exceeds the 9KB limit', () => {
  const { ctx } = loadGas();
  const tooBig = 'x'.repeat(10 * 1024);
  assert.throws(() => {
    ctx.PropertiesService.getScriptProperties().setProperty('K', tooBig);
  }, /9KB|too large/i);
});

test('PropertyStore chunking stays comfortably under the 9KB-per-value limit (sanity bound on PROPERTY_STORE_CHUNK_SIZE_)', () => {
  const { ctx } = loadGas();
  assert.ok(ctx.PROPERTY_STORE_CHUNK_SIZE_ * 4 <= PER_VALUE_LIMIT_BYTES, // worst case UTF-8 expansion margin
    'PROPERTY_STORE_CHUNK_SIZE_ (' + ctx.PROPERTY_STORE_CHUNK_SIZE_ + ') leaves enough headroom under 9KB for multi-byte UTF-8 content');
});

// Regression for the former char-based chunking bug: the 9KB/value limit is
// in UTF-8 bytes, so multi-byte text must still produce chunks under it.
test('multi-byte content (CJK + emoji) is chunked under the 9KB/value limit and round-trips', () => {
  const { ctx, env } = loadGas();
  const value = {
    rules: Array.from({ length: 40 }, (_, i) => ({
      name: '日本語のルール名 ' + i + ' 🎉',
      template: '📩 *{{ruleName}}*\n' + '漢字かなカナ😀'.repeat(200)
    }))
  };
  assert.doesNotThrow(() => ctx.PropertyStore.setJson('MB_CONFIG', value));
  const stored = env.scriptProps;
  Object.keys(stored).filter((k) => k.indexOf('MB_CONFIG__') === 0).forEach((k) => {
    assert.ok(Buffer.byteLength(stored[k], 'utf8') <= PER_VALUE_LIMIT_BYTES, k + ' exceeds 9KB');
  });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.PropertyStore.getJson('MB_CONFIG', null))), value);
});

test('splitIntoChunks_ never splits a surrogate pair across chunks', () => {
  const { ctx } = loadGas();
  const text = 'a' + '😀'.repeat(500);
  const chunks = ctx.splitIntoChunks_(text, 7);
  chunks.forEach((c) => {
    assert.ok(!/^[\uDC00-\uDFFF]/.test(c) && !/[\uD800-\uDBFF]$/.test(c), 'chunk boundary splits a surrogate pair');
    assert.ok(Buffer.byteLength(c, 'utf8') <= 7);
  });
  assert.equal(ctx.joinChunks_(chunks), text);
});
