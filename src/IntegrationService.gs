// Independent pull consumers. Snapshots and acknowledgements contain message
// IDs only, never bodies or attachments. Limits are explicit and fail closed.
var INTEGRATION_KEY_ = 'MAILBRIDGE_CONSUMERS';
var INTEGRATION_SNAPSHOT_MAX_ = 1000;
var INTEGRATION_ACK_MAX_ = 3000;
var INTEGRATION_TTL_MS_ = 60 * 60 * 1000;

function integrationRecordError_(consumerId, err) {
  try {
    integrationConsumerId_(consumerId);
    PropertyStore.update(INTEGRATION_KEY_, {}, function (state) {
      if (Object.prototype.hasOwnProperty.call(state, consumerId)) {
        state[consumerId].lastError = maskSecrets_(err && err.message || 'Unknown error');
        state[consumerId].lastErrorAt = new Date().toISOString();
      }
      return state;
    });
  } catch (ignored) {}
}

function integrationConsumerId_(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/.test(id) || ['__proto__', 'constructor', 'prototype'].indexOf(id) !== -1) throw new Error('Consumer ID must be 1-48 letters, digits, underscores or hyphens.');
  return id;
}

function integrationSelectFields_(mail, fields, bodyLength) {
  var all = {
    id: mail.id, threadId: mail.threadId, from: mail.from, fromName: mail.fromName,
    fromEmail: mail.fromEmail, to: mail.to, subject: mail.subject,
    receivedAt: mail.date.toISOString(), attachmentCount: mail.attachmentCount,
    attachmentNames: mail.attachmentNameList,
    gmailUrl: 'https://mail.google.com/mail/u/0/#all/' + mail.id,
    body: truncateBody_(mail.plainBody, bodyLength)
  };
  var output = { id: all.id };
  fields.forEach(function (field) {
    if (!Object.prototype.hasOwnProperty.call(all, field)) throw new Error('Unknown field: ' + field);
    output[field] = all[field];
  });
  return output;
}

function integrationNormalizeSettings_(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Options must be an object.');
  var label = options.gmailLabel || '', query = options.searchQuery || '';
  if (typeof label !== 'string' || typeof query !== 'string' || label.length > 225 || query.length > 1000 || (!label.trim() && !query.trim())) throw new Error('Provide a Gmail label or search query.');
  var since = new Date(options.since);
  if (!options.since || isNaN(since.getTime())) throw new Error('A fixed ISO since date is required.');
  return { label: label, query: query, since: since.toISOString() };
}

function integrationSaveSettings_(consumerId, options) {
  integrationConsumerId_(consumerId);
  var config = JSON.stringify(integrationNormalizeSettings_(options));
  PropertyStore.update(INTEGRATION_KEY_, {}, function (state) {
    var consumer = state[consumerId] || { ack: {} };
    if (consumer.config !== config) delete consumer.snapshot;
    consumer.config = config;
    state[consumerId] = consumer;
    return state;
  });
  return integrationGetSettings_(consumerId);
}

function integrationGetSettings_(consumerId) {
  integrationConsumerId_(consumerId);
  var state = PropertyStore.getJson(INTEGRATION_KEY_, {});
  if (!Object.prototype.hasOwnProperty.call(state, consumerId)) throw new Error('Consumer not found.');
  var config = JSON.parse(state[consumerId].config);
  return { consumerId: consumerId, gmailLabel: config.label, searchQuery: config.query, since: config.since };
}

function integrationSnapshot_(consumerId, options) {
  integrationConsumerId_(consumerId);
  if (options == null) options = integrationGetSettings_(consumerId);
  var normalized = integrationNormalizeSettings_(options);
  var label = normalized.label, query = normalized.query, since = new Date(normalized.since);
  var config = JSON.stringify(normalized);
  var consumers = PropertyStore.getJson(INTEGRATION_KEY_, {});
  var current = consumers[consumerId];
  if (current && current.config !== config) throw new Error('Consumer search settings cannot change. Use a new consumer ID.');
  var ack = current ? current.ack || {} : {};
  var stats = {};
  var matches = GmailService.findMessages(label, since, INTEGRATION_SNAPSHOT_MAX_ + 1, function (id) { return !!ack[id]; }, stats, query);
  if (stats.threadLimitReached || matches.length > INTEGRATION_SNAPSHOT_MAX_) throw new Error('Search exceeds snapshot capacity; narrow the query or date range.');
  var snapshotId = Utilities.getUuid();
  var ids = matches.map(function (mail) { return mail.id; });
  PropertyStore.update(INTEGRATION_KEY_, {}, function (state) {
    var existing = state[consumerId];
    if (existing && existing.config !== config) throw new Error('Consumer search settings cannot change. Use a new consumer ID.');
    if (!existing) existing = { config: config, ack: {} };
    existing.snapshot = { id: snapshotId, ids: ids.filter(function (id) { return !existing.ack[id]; }), createdAt: Date.now() };
    existing.lastPollAt = new Date().toISOString();
    existing.lastError = null;
    state[consumerId] = existing;
    return state;
  });
  return snapshotId;
}

function integrationSnapshotPage_(consumerId, snapshotId, offset, limit, fields, bodyLength) {
  integrationConsumerId_(consumerId);
  var state = PropertyStore.getJson(INTEGRATION_KEY_, {});
  var consumer = state[consumerId];
  var snapshot = consumer && consumer.snapshot;
  if (!snapshot || snapshot.id !== snapshotId || Date.now() - snapshot.createdAt > INTEGRATION_TTL_MS_) throw new Error('Snapshot expired or replaced; start a new snapshot.');
  if (!isFinite(offset) || Math.floor(offset) !== offset || offset < 0 || offset > snapshot.ids.length) throw new Error('Invalid snapshot offset.');
  if (!isFinite(limit) || Math.floor(limit) !== limit || limit < 1 || limit > 100) throw new Error('Limit must be 1-100.');
  if (!Array.isArray(fields) || fields.length > 20) throw new Error('Fields must be an array.');
  if (!isFinite(bodyLength) || Math.floor(bodyLength) !== bodyLength || bodyLength < 0 || bodyLength > 100000) throw new Error('Body length must be 0-100000.');
  var ids = snapshot.ids.slice(offset, offset + limit);
  var messages = ids.map(function (id) {
    var message = GmailApp.getMessageById(id);
    if (!message) return { id: id, missing: true };
    return integrationSelectFields_(gmailMessageToMailInfo_(message), fields, bodyLength);
  });
  return { version: 1, snapshotId: snapshotId, offset: offset, nextOffset: offset + ids.length,
    hasMore: offset + ids.length < snapshot.ids.length, total: snapshot.ids.length, messages: messages };
}

function integrationAcknowledge_(consumerId, snapshotId, ids) {
  integrationConsumerId_(consumerId);
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some(function (id) { return typeof id !== 'string'; })) throw new Error('Provide 1-100 message IDs.');
  var result = 0;
  PropertyStore.update(INTEGRATION_KEY_, {}, function (state) {
    var consumer = state[consumerId], snapshot = consumer && consumer.snapshot;
    if (!snapshot || snapshot.id !== snapshotId || Date.now() - snapshot.createdAt > INTEGRATION_TTL_MS_) throw new Error('Snapshot expired or replaced.');
    ids.forEach(function (id) { if (snapshot.ids.indexOf(id) === -1) throw new Error('Message is not in this snapshot.'); });
    var pending = Object.keys(consumer.ack).length;
    ids.forEach(function (id) { if (!consumer.ack[id]) { consumer.ack[id] = true; pending++; result++; } });
    if (pending > INTEGRATION_ACK_MAX_) throw new Error('Consumer acknowledgement capacity reached. Create a new consumer with a later start date.');
    consumer.lastAckAt = new Date().toISOString();
    return state;
  });
  return { acknowledged: result };
}

var INTEGRATION_WEBHOOK_KEY_ = 'MAILBRIDGE_WEBHOOK';

function saveIntegrationWebhook_(input) {
  if (!input || typeof input.url !== 'string' || !/^https:\/\/[A-Za-z0-9.-]+(?::443)?(?:[/?#]|$)/.test(input.url) || input.url.length > 2048) throw new Error('A valid HTTPS webhook URL is required.');
  var host = input.url.match(/^https:\/\/([^/:?#]+)/i)[1].toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) throw new Error('Webhook must use a public hostname.');
  var since = new Date(input.since);
  if (!input.since || isNaN(since.getTime()) || typeof input.gmailLabel !== 'string' || !input.gmailLabel.trim() || input.gmailLabel.length > 225) throw new Error('A label and start date are required.');
  var previous = PropertyStore.getJson(INTEGRATION_WEBHOOK_KEY_, null);
  var secret = input.signingSecret || (previous && previous.signingSecret) || '';
  if (secret && (typeof secret !== 'string' || secret.length < 32 || secret.length > 256)) throw new Error('Signing secret must be 32-256 characters.');
  var sameFilter = previous && previous.gmailLabel === input.gmailLabel.trim() && previous.since === since.toISOString();
  var config = { url: input.url, gmailLabel: input.gmailLabel.trim(), since: since.toISOString(),
    consumerId: sameFilter ? previous.consumerId : 'webhook_' + Utilities.getUuid().replace(/-/g, '').slice(0, 24),
    includeDetails: input.includeDetails === true, includeBody: input.includeDetails === true && input.includeBody === true, signingSecret: secret };
  PropertyStore.setJson(INTEGRATION_WEBHOOK_KEY_, config);
  return { configured: true, gmailLabel: config.gmailLabel, since: config.since };
}

function integrationWebhookStatus_() {
  var config = PropertyStore.getJson(INTEGRATION_WEBHOOK_KEY_, null);
  var status = PropertyStore.getJson('MAILBRIDGE_WEBHOOK_STATUS', {});
  var consumer = config && PropertyStore.getJson(INTEGRATION_KEY_, {})[config.consumerId];
  var acknowledged = consumer ? Object.keys(consumer.ack || {}).length : 0;
  return config ? { configured: true, gmailLabel: config.gmailLabel, since: config.since, includeDetails: !!config.includeDetails, includeBody: !!config.includeBody, signed: !!config.signingSecret, sync: status,
    acknowledged: acknowledged, acknowledgementLimit: INTEGRATION_ACK_MAX_ } : { configured: false };
}

// Sends a notification containing only IDs. A separate pull consumer can
// retrieve and acknowledge full mail data independently.
function runIntegrationWebhook_() {
  var config = PropertyStore.getJson(INTEGRATION_WEBHOOK_KEY_, null);
  if (!config) return;
  var snapshotId = integrationSnapshot_(config.consumerId, { gmailLabel: config.gmailLabel, since: config.since });
  var fields = config.includeDetails ? ['threadId', 'from', 'fromName', 'fromEmail', 'to', 'subject', 'receivedAt', 'attachmentCount', 'attachmentNames', 'gmailUrl'] : [];
  if (config.includeBody) fields.push('body');
  var page = integrationSnapshotPage_(config.consumerId, snapshotId, 0, 100, fields, config.includeBody ? 3000 : 0);
  var ids = page.messages.filter(function (mail) { return !mail.missing; }).map(function (mail) { return mail.id; });
  if (!ids.length) return;
  var state = PropertyStore.getJson(INTEGRATION_KEY_, {});
  if (Object.keys(state[config.consumerId].ack).length + ids.length > INTEGRATION_ACK_MAX_) throw new Error('Webhook acknowledgement capacity reached; configure a later start date.');
  var response;
  try {
    var payload = { version: 1, event: 'mail.available', messageIds: ids };
    if (config.includeDetails) payload.messages = page.messages.filter(function (mail) { return !mail.missing; });
    var json = JSON.stringify(payload);
    var headers = {};
    if (config.signingSecret) {
      var timestamp = String(Math.floor(Date.now() / 1000));
      var digest = Utilities.computeHmacSha256Signature(timestamp + '.' + json, config.signingSecret);
      headers['X-MailBridge-Timestamp'] = timestamp;
      headers['X-MailBridge-Signature'] = 'sha256=' + digest.map(function (byte) { return ('0' + (byte & 255).toString(16)).slice(-2); }).join('');
    }
    response = UrlFetchApp.fetch(config.url, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      followRedirects: false, headers: headers, payload: json });
  } catch (err) { throw new Error('Webhook request failed.'); }
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) throw new Error('Webhook returned HTTP ' + response.getResponseCode() + '.');
  integrationAcknowledge_(config.consumerId, snapshotId, ids);
}
