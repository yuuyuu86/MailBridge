'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./helpers/gas-mock.js');

function mailbox() {
  let sequence = 0;
  const drafts = new Map();
  const calls = [];
  function createDraft(to, subject, body, options, threadId) {
    const id = 'draft' + (++sequence);
    const message = {
      getId: () => 'draft-message-' + id, getThread: () => ({ getId: () => threadId || 'new-thread' }),
      getTo: () => to, getCc: () => options.cc || '', getBcc: () => options.bcc || '',
      getSubject: () => subject, getPlainBody: () => body, getAttachments: () => options.attachments || []
    };
    const draft = {
      getId: () => id, getMessage: () => message,
      send: () => { calls.push({ action: 'send', id }); drafts.delete(id); return { getId: () => 'sent-' + id, getThread: () => ({ getId: () => threadId || 'new-thread' }) }; }
    };
    drafts.set(id, draft);
    return draft;
  }
  const original = {
    createDraftReply: (body, options) => { calls.push({ action: 'reply', body, options }); return createDraft('reply-to@example.com', 'Re: subject', body, options, 'original-thread'); },
    createDraftReplyAll: (body, options) => { calls.push({ action: 'replyAll', body, options }); return createDraft('reply-all@example.com', 'Re: subject', body, options, 'original-thread'); }
  };
  return {
    calls,
    gmailApp: {
      createDraft: (to, subject, body, options) => { calls.push({ action: 'create', to, subject, body, options }); return createDraft(to, subject, body, options); },
      getDraft: (id) => drafts.get(id) || null,
      getMessageById: (id) => id === 'original' ? original : null
    }
  };
}

test('compose: create and inspect a draft; send only after explicit confirmation', () => {
  const box = mailbox();
  const { ctx } = loadGas({ gmailApp: box.gmailApp });
  const draft = ctx.createIntegrationDraft({ to: 'user@example.com', subject: 'Hello', body: 'Hello there', cc: 'team@example.com' });
  assert.equal(draft.to, 'user@example.com');
  assert.equal(ctx.getIntegrationDraft(draft.draftId).body, 'Hello there');
  assert.throws(() => ctx.sendIntegrationDraft(draft.draftId, false), /confirmation/);
  assert.equal(box.calls.filter((call) => call.action === 'send').length, 0);
  assert.equal(ctx.sendIntegrationDraft(draft.draftId, true).messageId, 'sent-' + draft.draftId);
  assert.throws(() => ctx.sendIntegrationDraft(draft.draftId, true), /not found/);
});

test('reply and reply-all create drafts in original thread', () => {
  const box = mailbox();
  const { ctx } = loadGas({ gmailApp: box.gmailApp });
  const reply = ctx.createIntegrationReplyDraft('original', { body: 'Thank you' });
  const replyAll = ctx.createIntegrationReplyDraft('original', { body: 'Thanks all', replyAll: true });
  assert.equal(reply.to, 'reply-to@example.com');
  assert.equal(replyAll.threadId, 'original-thread');
  assert.deepEqual(box.calls.map((call) => call.action), ['reply', 'replyAll']);
  assert.throws(() => ctx.createIntegrationReplyDraft('missing', { body: 'x' }), /not found/);
});

test('rejects invalid draft input without creating or sending', () => {
  const box = mailbox();
  const { ctx } = loadGas({ gmailApp: box.gmailApp });
  assert.throws(() => ctx.createIntegrationDraft({ to: '', subject: 'a', body: 'b' }), /Recipient/);
  assert.throws(() => ctx.createIntegrationDraft({ to: 'a@example.com\nBcc: b@example.com', subject: 'a', body: 'b' }), /Invalid to/);
  assert.throws(() => ctx.createIntegrationReplyDraft('original', { body: 'x', replyAll: 'true' }), /boolean/);
  assert.equal(box.calls.length, 0);
});

test('compose and reply drafts include attachment data and review metadata', () => {
  const box = mailbox();
  const { ctx } = loadGas({ gmailApp: box.gmailApp });
  const file = { name: 'hello.txt', contentType: 'text/plain', base64: 'aGk=' };
  const draft = ctx.createIntegrationDraft({ to: 'a@example.com', subject: 'Hello', body: 'Hi', attachments: [file] });
  const attachment = box.calls[0].options.attachments[0];
  assert.deepEqual(attachment.getBytes(), [104, 105]);
  assert.equal(attachment.getContentType(), 'text/plain');
  assert.deepEqual(ctx.getIntegrationDraft(draft.draftId).attachments, [{ name: 'hello.txt', contentType: 'text/plain', size: 2 }]);
  ctx.createIntegrationReplyDraft('original', { body: 'Thanks', attachments: [file] });
  assert.equal(box.calls[1].options.attachments[0].getName(), 'hello.txt');
});

test('invalid and oversized attachments are rejected before creating a draft', () => {
  const box = mailbox();
  const { ctx } = loadGas({ gmailApp: box.gmailApp });
  const input = { to: 'a@example.com', subject: 's', body: 'b' };
  assert.throws(() => ctx.createIntegrationDraft({ ...input, attachments: [{ name: 'x', contentType: 'text/plain', base64: 'bad!' }] }), /base64/);
  assert.throws(() => ctx.createIntegrationDraft({ ...input, attachments: [{ name: 'x\nY', contentType: 'text/plain', base64: '' }] }), /name/);
  assert.throws(() => ctx.createIntegrationDraft({ ...input, attachments: Array(11).fill({}) }), /at most 10/);
  const large = { name: 'x', contentType: 'application/octet-stream', base64: Buffer.alloc(3 * 1024 * 1024).toString('base64') };
  assert.throws(() => ctx.createIntegrationDraft({ ...input, attachments: [large, large] }), /5 MiB/);
  assert.equal(box.calls.length, 0);
});
