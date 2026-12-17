# Integration API

A custom application can retrieve matching Gmail messages as JSON using the
[Apps Script API](https://developers.google.com/apps-script/api/how-tos/execute).
This is a read-only query: it does not post to Slack, change Gmail labels, or
mark messages as processed. A Slack token or rule is not required when using
an explicit label or query.

## Setup

1. Associate the Apps Script project and your calling application with the
   same **standard Google Cloud project**; the Apps Script default project is
   not sufficient. Enable the Apps Script API in that project and configure
   an OAuth consent screen and OAuth client.
2. Deploy the script separately as an **API executable**, with access set to
   **Only myself**. The web app deployment and its access setting are separate.
   The manifest defaults both to `MYSELF`.
3. Sign in as the deploying Google account and obtain an OAuth access token
   for **all scopes listed in `appsscript.json`**. Service accounts are not
   supported by Apps Script's `scripts.run` API. The OAuth client and script
   must use the same Cloud project. Treat the OAuth token as a credential.
4. Use the API executable deployment ID in the following request. The exact
   response from Apps Script wraps the value in `response.result`; errors may
   instead appear in the API's `error` field.

See Google's [execution guide](https://developers.google.com/apps-script/api/how-tos/execute)
for the current deployment and OAuth setup instructions.

```bash
curl -sS -X POST \
  "https://script.googleapis.com/v1/scripts/${MAILBRIDGE_DEPLOYMENT_ID}:run" \
  -H "Authorization: Bearer ${GOOGLE_OAUTH_ACCESS_TOKEN}" \
  -H 'Content-Type: application/json' \
  -d '{
    "function": "getIntegrationMessages",
    "parameters": [null, {
      "gmailLabel": "Support",
      "searchQuery": "from:example.com",
      "since": "2026-12-01T00:00:00Z",
      "limit": 20,
      "offset": 0,
      "includeBody": true,
      "bodyMaxLength": 500
    }]
  }'
```

To use an existing MailBridge rule, replace the first parameter (`null`) with
its rule ID and omit `gmailLabel` and `searchQuery`. The saved rule determines
the search conditions, including for a disabled rule. Rule IDs can be read
from the app's rule export in Settings. In direct-query mode provide a
nonempty `gmailLabel`, `searchQuery`, or both. Both conditions are combined.

## Parameters

- `since`: ISO date/time; if omitted, the later of rule creation or seven days
  ago. Without a rule, the default is seven days ago. Fix `since` across pages.
- `limit`: 1–100; default 20.
- `offset`: 0–1000; default 0. Increase by the number of returned messages.
- `includeBody`: `true` to include plain text; default `false` (`body` is null).
- `bodyMaxLength`: 0–3000 characters. Defaults to the rule's setting, or 500
  in direct-query mode. Truncated text ends in an ellipsis.

## Response

`response.result` is an object with `version`, `rule`, `since`, `offset`,
`hasMore`, `threadLimitReached`, and `messages`. Each message includes `id`,
`threadId`, `from`, `fromName`, `fromEmail`, `to`, `subject`, `body`,
`receivedAt` (ISO 8601), `attachmentCount`, `attachmentNames` (an array), and
`gmailUrl`. Attachments themselves are not returned.

Searches use Gmail's **conversation** matching: all messages in a matching
thread after `since` can be returned, including messages that do not individually
match every search term. Results are oldest first. Pagination is offset-based,
not a snapshot; changes to the mailbox between calls can shift results. Deduplicate
using message IDs. Search scans at most 2,000 matching threads; when
`threadLimitReached` is true, results may be incomplete. Split the date range or
narrow the query. `hasMore` refers only to the scanned result set, and offset is
capped at 1,000; this API does not provide a durable event queue or guarantee
capture of every message. GAS execution and storage quotas also apply.

## Independent consumers and stable snapshot pages

For recurring processing, use these API executable functions instead of offset
search. Each consumer ID has its own acknowledged IDs and saved search settings.
IDs consist of 1–48 ASCII letters, digits, hyphens or underscores. All callers
still authenticate as the deploying account; consumer IDs are **not credentials**
or access-control boundaries.

1. Call `startIntegrationSnapshot(consumerId, options)` with a fixed `since`
   ISO timestamp and `gmailLabel`, `searchQuery`, or both. The search settings
   can also be saved and changed using the API below. Gmail query syntax supports e.g.
   `from:example.com subject:invoice has:attachment before:2027/01/01`.
2. Call `getIntegrationSnapshotPage(consumerId, snapshotId, options)` using the
   returned snapshot ID. Set `offset` (default 0), `limit` (1–100), optional
   `fields`, and `bodyMaxLength` (0–100000). Results contain `id` plus only the
   selected fields. The default fields are `from`, `subject`, and `receivedAt`.
   Available fields are `id`, `threadId`, `from`, `fromName`, `fromEmail`, `to`,
   `subject`, `body`, `receivedAt`, `attachmentCount`, `attachmentNames`, and
   `gmailUrl`. Follow `nextOffset` while `hasMore` is true.
3. After your tool has successfully processed each message, call
   `acknowledgeIntegrationMessages(consumerId, snapshotId, messageIds)` with up
   to 100 IDs from that snapshot. Acknowledging the same ID again is a no-op.
4. Once the snapshot has been processed, start another one with the **same**
   saved search settings. Acknowledged messages are excluded; failed/unacknowledged
   messages can be picked up again. Separate tools should use different IDs.

A snapshot fixes the message ID list for one hour, so new arrivals cannot move
items between its pages. Starting a new snapshot for the same consumer replaces
the previous one. A deleted message appears as `{id, missing: true}` and may be
acknowledged after the client decides how to handle it. Message contents are
retrieved when a page is read, so the snapshot is not an immutable copy of the
mailbox. Gmail search matches **conversations**, and messages in a matched thread
may not individually match the query. The search results are oldest first.

The snapshot fails rather than silently truncating when it reaches 2,000 matching
threads or more than 1,000 unacknowledged messages. Consumer acknowledgement
history is capped at 3,000 IDs; use a new consumer with a later fixed start date
when full, taking care to handle late-arriving or newly labelled older messages.
All consumer state shares the Apps Script properties quota. This design does not
provide an unlimited durable queue or a transactional guarantee with a client's
own database: a client must make its own processing idempotent when a crash
occurs between processing and acknowledging a message.

### Configure labels from your app

Use `getGmailLabels()` to list available user labels. Call
`saveIntegrationConsumerSettings(consumerId, { gmailLabel, searchQuery, since })`
to create or change a consumer's conditions, and
`getIntegrationConsumerSettings(consumerId)` to read them back. At least one
of `gmailLabel` and `searchQuery` is required. Then call
`startIntegrationSnapshot(consumerId, null)` to use the saved settings.

Changing settings invalidates any active snapshot. Previously acknowledged
message IDs remain acknowledged even if they match the new label. Use a new
consumer ID if you want independent processing history. A label must already
exist in Gmail to match messages; saving settings does not create or apply it.

```js
const labels = await client.listLabels();
// Show labels in your app, then save the user's selection.
await client.saveSettings('my_app', {
  gmailLabel: labels[0], searchQuery: '', since: '2026-01-01T00:00:00Z'
});
const { snapshotId } = await client.start('my_app');
```

### Attachments

`getIntegrationAttachment(messageId, index)` returns `name`, `contentType`,
`size`, and `base64`, with a 10 MiB per-file MailBridge limit. The zero-based index refers to
`attachmentNames`; inline images are excluded. The caller can decode `base64`
and must handle the content safely. Attachments larger than the limit must be
opened in Gmail.

### Retrieve message bodies

`getIntegrationMessage(messageId)` returns plain text and HTML, each capped at
1,000,000 UTF-16 code units. `plainBodyTruncated` and `htmlBodyTruncated` report
whether either was cut. Treat HTML as untrusted content before displaying it.
Webhook bodies remain limited to 3,000 characters; use the message ID to fetch
more. Attachment bytes are available separately using `getIntegrationAttachment`.
The real Apps Script execution API's payload limits should be checked for your
account; large requests and responses have not been verified against a deployment.

### Webhook notifications

Settings can configure one HTTPS webhook with a Gmail label and fixed start date.
The worker sends `{ "version": 1, "event": "mail.available", "messageIds": [...] }`
when mail is available. The endpoint must respond with HTTP 2xx; failures are
retried at the next worker run. By default a webhook sends only IDs. In Settings, enable “Include sender, subject,
and attachment information” to add a `messages` array with metadata; optionally
enable “Include email body” to include up to 3,000 characters of plain text.
Attachment content is not included. Webhook delivery uses its own acknowledgement
state; a separate API consumer can retrieve mail.
The endpoint URL may itself contain a secret and is stored in script properties;
it is not returned to the UI. Webhook delivery is at least once: if the worker
stops after the receiver accepts a request but before acknowledgement is saved,
the same IDs may be sent again. Deduplicate by message ID. The webhook observes
the same snapshot and 3,000-acknowledgement limits; reconfigure it with an
appropriate later date when full. Updating the URL or payload options while keeping
the same label and start date preserves the webhook delivery history; changing
the filter starts a new history and may send matching mail again. Worker logs
show failures. A signing secret can be configured as described below; existing webhook
configurations without one remain unsigned until a secret is set.

Example payload with details enabled (body is optional):

```json
{"version":1,"event":"mail.available","messageIds":["message-id"],
 "messages":[{"id":"message-id","threadId":"thread-id",
 "from":"Alice <alice@example.com>","fromName":"Alice",
 "fromEmail":"alice@example.com","to":"support@example.com",
 "subject":"Question","receivedAt":"2026-12-17T00:00:00.000Z",
 "attachmentCount":0,"attachmentNames":[],
 "gmailUrl":"https://mail.google.com/mail/u/0/#all/message-id",
 "body":"Hello"}]}
```

### Webhook signature and health

In Settings, set a 32–256 character signing secret and share it securely with
the receiver. Once set, leaving the field blank preserves it. To remove the
secret, remove and recreate the webhook configuration. Existing installations
are unsigned until configured. Each signed request includes
`X-MailBridge-Timestamp` (Unix seconds) and `X-MailBridge-Signature` (the string
`sha256=` followed by lowercase hexadecimal HMAC-SHA256). The signed bytes are
UTF-8 `timestamp + "." + raw_request_body`. Verify the exact raw bytes before
parsing JSON, compare signatures in constant time, reject stale timestamps,
and deduplicate message IDs: a valid signature alone does not prevent replay.
Each retry receives a fresh timestamp/signature.

```js
import crypto from 'node:crypto';
function verify(rawBody, timestamp, signature, secret) {
  if (!/^\d+$/.test(timestamp || '') || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  if (!/^sha256=[0-9a-f]{64}$/.test(signature || '')) return false;
  const expected = crypto.createHmac('sha256', secret).update(timestamp + '.').update(rawBody).digest();
  const received = Buffer.from(signature.slice(7), 'hex');
  return crypto.timingSafeEqual(expected, received);
}
```

Settings and `getIntegrationWebhookStatus()` display the last scan attempt,
last successful scan, and last error; a successful scan can mean no messages
were pending and is not proof that the receiver processed messages. Check that
Worker is enabled and that these timestamps are recent. The webhook still has a
1,000-message snapshot ceiling, a 2,000-thread scan ceiling, a 3,000-ID history
limit and at-least-once retries. It is not yet proven sufficient for Base's
production volume; monitor these limits and test with a real receiver.

### Stalled-sync email alerts

Settings → Webhook monitoring can enable a separate 15-minute Apps Script
trigger and specify one recipient and a stale threshold of 15–1440 minutes.
If no webhook scan has succeeded since the threshold, or acknowledgement
history reaches 80% capacity, the trigger emails the recipient, at most once
every six hours. It checks independently of the main
worker, but it cannot alert if the monitor trigger itself is removed, disabled,
or prevented from running by authorization/quota errors. Gmail sending quotas
apply. Alert content does not include mail bodies or the webhook URL. The webhook
status also reports the acknowledged count and its limit; this is not a live
pending-message count. Configure an external uptime monitor for independent
monitoring of the monitor itself.

### Clients and monitoring

Examples are available in `examples/integration/` for Node.js, Python and Apps
Script. Obtain and refresh Google OAuth credentials separately, as described in
Setup. `getIntegrationConsumerStatus()` and Settings → API consumers show the
last snapshot and acknowledgement time, acknowledged count, last captured
snapshot count and last recorded error. Snapshot count is not a live pending
count. Monitoring data may contain the consumer ID and error details.

```js
import { MailBridgeClient } from './mailbridge-client.mjs';
const client = new MailBridgeClient(deploymentId, oauthAccessToken);
const consumer = 'my_tool';
const { snapshotId } = await client.start(consumer, {
  gmailLabel: 'Support', since: '2026-01-01T00:00:00Z'
});
let offset = 0;
do {
  const page = await client.page(consumer, snapshotId, { offset, fields: ['subject', 'receivedAt'] });
  for (const message of page.messages) {
    if (message.missing) continue; // Decide how your application handles deletions.
    await processMessage(message); // Make this idempotent before acknowledging.
    await client.acknowledge(consumer, snapshotId, [message.id]);
  }
  offset = page.nextOffset;
  if (!page.hasMore) break;
} while (true);
```

## Compose and reply

The API can create Gmail drafts and send them in a separate explicit call.
These calls use the deploying account's Gmail and the existing
`https://mail.google.com/` scope. OAuth credentials for this API can access
mail and send it on the account's behalf; treat them accordingly. The app's
API executable access is restricted to the deploying user by default.

- `createIntegrationDraft(input)` creates a new draft. Required fields are
  `to` (a Gmail-compatible comma-separated recipient string), `subject`, and
  `body` (plain text). Optional fields are `cc`, `bcc`, `replyTo`, `from` (an
  alias configured in Gmail), and `htmlBody` (HTML alternative).
- `createIntegrationReplyDraft(messageId, input)` creates a reply draft in the
  original conversation. It uses the original message's reply-to address; set
  `replyAll: true` to reply to all recipients. `body` is required and the same
  optional fields are available except `to`. The reply subject is set by Gmail.
- `getIntegrationDraft(draftId)` returns the current recipients, subject and
  plain-text body so the client can present them for review. Drafts can also
  be reviewed or edited in Gmail.
- `sendIntegrationDraft(draftId, true)` sends the existing draft. The second
  parameter must be the boolean `true`. The sender application should obtain
  user confirmation before making this call. The response includes the sent
  `messageId` and `threadId`.

The compose and reply calls return `draftId`, `messageId`, `threadId`, `to`,
`cc`, `bcc`, and `subject`; they do not send mail. Header fields cannot contain
newlines; subject is limited to 250 characters and bodies to 100,000 characters.
Gmail's own recipient and sending limits also apply. Editing a draft through
this API is not currently implemented.

New and reply drafts accept an optional `attachments` array. Each element has
`name`, `contentType` (MIME type), and standard padded `base64` (without a data
URL prefix). Up to 10 files and 5 MiB total decoded bytes are accepted per
draft. These are MailBridge limits; Google account quotas may also apply.
`getIntegrationDraft` returns attachment names, MIME types, and sizes for
review, but not attachment contents. No attachments are written to MailBridge
properties or logs.

```js
import { readFile } from 'node:fs/promises';
const bytes = await readFile('./document.pdf');
const draft = await client.createDraft({
  to: 'person@example.com', subject: 'Document', body: 'Please see attached.',
  attachments: [{ name: 'document.pdf', contentType: 'application/pdf', base64: bytes.toString('base64') }]
});
const review = await client.getDraft(draft.draftId);
// Display review, including review.attachments, and obtain confirmation.
// await client.sendDraft(draft.draftId);
```

For a reply, pass the same `attachments` array to `client.createReply`.
Gmail stores the draft and attachments; API request size and Apps Script quotas
also apply. Avoid logging request payloads because base64 contains the file.


For example, with the JavaScript client:

```js
const draft = await client.createReply(messageId, {
  body: 'お問い合わせありがとうございます。確認してご連絡します。',
  replyAll: false
});
const review = await client.getDraft(draft.draftId);
// Display review and obtain the user's explicit confirmation here.
const sent = await client.sendDraft(draft.draftId);
```

A response timeout does not establish whether Gmail sent the message. Check
Gmail's Sent folder and the original thread before retrying; a remote call and
Gmail delivery cannot be made an exactly-once transaction. The API does not
log draft bodies, but the drafts and sent messages are stored in Gmail.
