// SlackService: ARCHITECTURE.md §9 (Notification Adapter).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./helpers/gas-mock.js');

test('testConnection(): ok shape from auth.test', () => {
  const { ctx } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' } });
  const result = ctx.SlackService.testConnection();
  assert.equal(result.ok, true);
  assert.equal(result.team, 'Test Team');
  assert.equal(result.botName, 'MailBridge');
});

test('testConnection(token): validates an EXPLICIT token without touching the saved one', () => {
  const { ctx } = loadGas();
  const result = ctx.SlackService.testConnection('xoxb-explicit');
  assert.equal(result.ok, true);
});

test('testConnection(): missing token (no saved token, none passed) fails without calling the network', () => {
  const { ctx } = loadGas();
  const result = ctx.SlackService.testConnection();
  assert.equal(result.ok, false);
  assert.equal(result.error, 'missing_token');
});

test('listChannels(): parses conversations.list into {id, name, isMember}', () => {
  const { ctx } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' } });
  const channels = ctx.SlackService.listChannels();
  assert.deepEqual(channels, [{ id: 'C1234567', name: 'general', isMember: true }]);
});

test('listChannels(): paginates through response_metadata.next_cursor', () => {
  let call = 0;
  const { ctx } = loadGas({
    scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' },
    slackHandler: (url) => {
      if (url.indexOf('conversations.list') === -1) return { code: 200, body: { ok: false } };
      call++;
      if (call === 1) {
        return { code: 200, body: { ok: true, channels: [{ id: 'C1', name: 'first', is_member: true }], response_metadata: { next_cursor: 'abc' } } };
      }
      return { code: 200, body: { ok: true, channels: [{ id: 'C2', name: 'second', is_member: false }], response_metadata: { next_cursor: '' } } };
    }
  });
  const channels = ctx.SlackService.listChannels();
  assert.equal(channels.length, 2);
  assert.equal(channels[1].name, 'second');
  assert.equal(channels[1].isMember, false);
});

test('listChannels(): throws the raw Slack error code on failure (caller wraps the message)', () => {
  const { ctx } = loadGas({
    scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' },
    slackHandler: () => ({ code: 200, body: { ok: false, error: 'invalid_auth' } })
  });
  assert.throws(() => ctx.SlackService.listChannels(), /invalid_auth/);
});

test('listChannels(): includes private channels and preserves public-only installations', () => {
  for (const privateAllowed of [true, false]) {
    const { ctx } = loadGas({
      scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' },
      slackHandler: (url) => {
        const type = new URL(url).searchParams.get('types');
        if (type === 'private_channel') return privateAllowed
          ? { code: 200, body: { ok: true, channels: [{ id: 'G123', name: 'private', is_member: true }] } }
          : { code: 200, body: { ok: false, error: 'missing_scope' } };
        return { code: 200, body: { ok: true, channels: [{ id: 'C123', name: 'public', is_member: true }] } };
      }
    });
    const channels = ctx.SlackService.listChannels();
    assert.equal(channels.length, privateAllowed ? 2 : 1);
    if (privateAllowed) assert.equal(channels[1].id, 'G123');
  }
});

test('postMessage(): ok shape from chat.postMessage', () => {
  const { ctx } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' } });
  const result = ctx.SlackService.postMessage('C1234567', 'hello');
  assert.equal(result.ok, true);
  assert.equal(result.ts, '123.456');
});

test('postMessage(): not_in_channel gets the /invite hint appended', () => {
  const { ctx } = loadGas({
    scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' },
    slackHandler: (url) => (url.indexOf('chat.postMessage') !== -1 ? { code: 200, body: { ok: false, error: 'not_in_channel' } } : { code: 200, body: { ok: false } })
  });
  const result = ctx.SlackService.postMessage('C1234567', 'hello');
  assert.equal(result.ok, false);
  assert.match(result.error, /not_in_channel/);
  assert.match(result.error, /invite/i);
});

test('postMessage(): HTTP 429 maps to {ok:false, error: "rate_limited"}', () => {
  const { ctx } = loadGas({
    scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' },
    slackHandler: () => ({ code: 429, body: {} })
  });
  const result = ctx.SlackService.postMessage('C1234567', 'hello');
  assert.deepEqual(result, { ok: false, error: 'rate_limited' });
});

test('slackRequest_/UrlFetchApp: muteHttpExceptions is set so a non-2xx response is read, not thrown', () => {
  const { ctx } = loadGas({
    scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake' },
    slackHandler: () => ({ code: 500, body: { ok: false, error: 'server_error' } })
  });
  assert.doesNotThrow(() => ctx.SlackService.postMessage('C1234567', 'hi'));
});

test('requests carry Authorization: Bearer <token>', () => {
  const { ctx, fetchLog } = loadGas({ scriptProps: { SLACK_BOT_TOKEN: 'xoxb-fake-123' } });
  ctx.SlackService.testConnection();
  const last = fetchLog[fetchLog.length - 1];
  assert.equal(last.options.headers.Authorization, 'Bearer xoxb-fake-123');
});
