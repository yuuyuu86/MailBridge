// Code.gs: Web App entry point + all public API functions called via
// google.script.run (ARCHITECTURE.md §11), plus the Worker orchestration
// (§4) and the Notifier adapter (§9/§110).
//
// Every public function below: returns JSON-serializable values (Dates as
// ISO strings), and on failure throws new Error(<UI-displayable message>).
// Internal errors are routed through uiError_() so a raw token can never
// leak into a thrown message.

// ---------------------------------------------------------------------
// Web App entry points
// ---------------------------------------------------------------------

function doGet(e) {
  return HtmlService.createTemplateFromFile('web/Index')
    .evaluate()
    .setTitle('MailBridge')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

// ---------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------

// Wraps a caught error into a safe, UI-displayable Error (never leaks a
// Slack token even if one ended up in err.message).
function uiError_(err, fallbackMessage) {
  var message = (err && err.message) ? err.message : (fallbackMessage || 'Unexpected error.');
  return new Error(maskSecrets_(message));
}

function shallowCopyRule_(rule) {
  var copy = {};
  for (var k in rule) copy[k] = rule[k];
  return copy;
}

function maskToken_(token) {
  if (!token) return null;
  var prefixMatch = token.match(/^(xoxb-)/);
  var prefix = prefixMatch ? prefixMatch[1] : '';
  var last4 = token.length >= 4 ? token.slice(-4) : token;
  return prefix + '…' + last4;
}

// ---------------------------------------------------------------------
// Notifier adapter (ARCHITECTURE.md §9) — Core only talks to Slack through
// this indirection, so a future Discord/Teams/Webhook adapter can be
// swapped in without touching Worker logic.
// ---------------------------------------------------------------------

var Notifier = {
  send: function (channelId, text) {
    return SlackService.postMessage(channelId, text);
  }
};

// ---------------------------------------------------------------------
// Bootstrap / Dashboard
// ---------------------------------------------------------------------

function getBootstrapData() {
  try {
    var config = ConfigService.load();
    var hasToken = !!PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN');
    return {
      setupCompleted: !!config.setupCompleted,
      hasSlackToken: hasToken,
      settings: config.settings,
      userEmail: GmailService.getProfileEmail(),
      templateVariables: TemplateService.VARIABLES,
      defaultTemplate: TemplateService.DEFAULT_TEMPLATE,
      pollIntervalOptions: [1, 5, 10, 15, 30, 60]
    };
  } catch (err) {
    throw uiError_(err, 'Failed to load initial data.');
  }
}

function getDashboardData() {
  try {
    var config = ConfigService.load();
    var enabledCount = config.rules.filter(function (r) { return r.enabled; }).length;

    var gmail = { connected: false, email: null };
    try {
      gmail.email = GmailService.getProfileEmail();
      gmail.connected = true;
    } catch (e) {
      gmail.connected = false;
    }

    var slack = { hasToken: false, connected: false, team: null, botName: null, error: null };
    var token = PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN');
    slack.hasToken = !!token;
    if (token) {
      var test = SlackService.testConnection();
      if (test.ok) {
        slack.connected = true;
        slack.team = test.team;
        slack.botName = test.botName;
      } else {
        slack.error = maskSecrets_(test.error || 'unknown_error');
      }
    }

    return {
      status: StatusService.get(),
      worker: getWorkerStatus(),
      rules: { total: config.rules.length, enabled: enabledCount },
      gmail: gmail,
      slack: slack
    };
  } catch (err) {
    throw uiError_(err, 'Failed to load dashboard data.');
  }
}

// ---------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------

function getRules() {
  try {
    var config = ConfigService.load();

    var labels = null;
    try { labels = GmailService.listLabels(); } catch (e) { labels = null; }

    var channels = null;
    try { channels = getSlackChannels(false); } catch (e) { channels = null; }

    return config.rules.map(function (rule) {
      var warnings = [];
      if (rule.gmailLabel && labels !== null && labels.indexOf(rule.gmailLabel) === -1) {
        warnings.push('LABEL_NOT_FOUND');
      }
      if (channels !== null) {
        var found = channels.some(function (c) { return c.id === rule.slackChannelId; });
        if (!found) warnings.push('CHANNEL_NOT_FOUND');
      }
      var copy = shallowCopyRule_(rule);
      copy.warnings = warnings;
      return copy;
    });
  } catch (err) {
    throw uiError_(err, 'Failed to load rules.');
  }
}

function getRule(id) {
  try {
    var rule = RuleService.get(id);
    if (!rule) throw new Error('Rule not found.');
    return rule;
  } catch (err) {
    throw uiError_(err, 'Failed to load rule.');
  }
}

function createRule(data) {
  try {
    return RuleService.create(data);
  } catch (err) {
    throw uiError_(err);
  }
}

function updateRule(id, data) {
  try {
    return RuleService.update(id, data);
  } catch (err) {
    throw uiError_(err);
  }
}

function deleteRule(id) {
  try {
    RuleService.remove(id);
    return { ok: true };
  } catch (err) {
    throw uiError_(err);
  }
}

function duplicateRule(id) {
  try {
    return RuleService.duplicate(id);
  } catch (err) {
    throw uiError_(err);
  }
}

// Exports an explicit allowlist only; authentication and delivery state are
// never included. Imported rules are new and disabled to prevent a flood.
function exportRules() {
  return { version: 1, rules: RuleService.list().map(function (rule) {
    return { name: rule.name, gmailLabel: rule.gmailLabel, searchQuery: rule.searchQuery || '',
      slackChannelId: rule.slackChannelId, slackChannelName: rule.slackChannelName,
      template: rule.template, bodyMaxLength: rule.bodyMaxLength };
  }) };
}

function importRules(data) {
  try {
    if (!data || data.version !== 1 || !Array.isArray(data.rules) || data.rules.length > 100) {
      throw new Error('Expected version 1 and up to 100 rules.');
    }
    data.rules.forEach(validateRuleInput_);
    var count = data.rules.length;
    ConfigService.update(function (config) {
      data.rules.forEach(function (item) {
        var rule = buildRuleFromInput_(generateRuleId_(), item, null);
        rule.enabled = false;
        config.rules.push(rule);
      });
      return config;
    });
    return { imported: count };
  } catch (err) { throw uiError_(err, 'Failed to import rules.'); }
}

function setRuleEnabled(id, enabled) {
  try {
    return RuleService.setEnabled(id, enabled);
  } catch (err) {
    throw uiError_(err);
  }
}

// ---------------------------------------------------------------------
// Gmail / Slack lookups
// ---------------------------------------------------------------------

function getGmailLabels() {
  try {
    return GmailService.listLabels();
  } catch (err) {
    throw uiError_(err, 'Failed to load Gmail labels.');
  }
}

var SLACK_CHANNELS_CACHE_KEY_ = 'mailbridge_slack_channels';
var SLACK_CHANNELS_CACHE_TTL_SECONDS_ = 300;

function invalidateSlackChannelsCache_() {
  try {
    CacheService.getScriptCache().remove(SLACK_CHANNELS_CACHE_KEY_);
  } catch (e) {
    // cache is best-effort; ignore failures
  }
}

function getSlackChannels(forceRefresh) {
  try {
    var cache = CacheService.getScriptCache();
    if (!forceRefresh) {
      var cached = cache.get(SLACK_CHANNELS_CACHE_KEY_);
      if (cached) {
        try { return JSON.parse(cached); } catch (e) { /* fall through to refetch */ }
      }
    }
    var channels = SlackService.listChannels();
    try { cache.put(SLACK_CHANNELS_CACHE_KEY_, JSON.stringify(channels), SLACK_CHANNELS_CACHE_TTL_SECONDS_); } catch (e) { /* ignore */ }
    return channels;
  } catch (err) {
    throw new Error('Slack connection failed. Check Bot Token and permissions.');
  }
}

// ---------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------

var ALLOWED_POLL_INTERVALS_ = [1, 5, 10, 15, 30, 60];

function validateSettingsInput_(settings) {
  var errors = [];
  if (!settings || ALLOWED_POLL_INTERVALS_.indexOf(settings.pollIntervalMinutes) === -1) {
    errors.push('Poll interval must be one of: ' + ALLOWED_POLL_INTERVALS_.join(', ') + '.');
  }
  if (!settings || typeof settings.processedLabel !== 'string' || settings.processedLabel.length < 1 || settings.processedLabel.length > 225) {
    errors.push('Processed label is required and must be 1-225 characters.');
  }
  if (!settings || typeof settings.defaultBodyMaxLength !== 'number' || settings.defaultBodyMaxLength < 0 || settings.defaultBodyMaxLength > 3000) {
    errors.push('Default body max length must be between 0 and 3000.');
  }
  if (!settings || typeof settings.logRetention !== 'number' || settings.logRetention < 10 || settings.logRetention > 500) {
    errors.push('Log retention must be between 10 and 500.');
  }
  if (errors.length > 0) throw new Error(errors.join(' '));
}

function getSettings() {
  try {
    return ConfigService.load().settings;
  } catch (err) {
    throw uiError_(err, 'Failed to load settings.');
  }
}

// Review fix: read-modify-write through ConfigService.update() (one lock
// acquisition) instead of separate load()+save(), so this can't silently
// discard a concurrent Rule CRUD write (or vice versa).
function saveSettings(settings) {
  try {
    validateSettingsInput_(settings);
    var previousInterval = null;
    var savedSettings = null;

    ConfigService.update(function (config) {
      previousInterval = config.settings.pollIntervalMinutes;
      config.settings = {
        pollIntervalMinutes: settings.pollIntervalMinutes,
        processedLabel: settings.processedLabel,
        defaultBodyMaxLength: settings.defaultBodyMaxLength,
        timezone: settings.timezone || config.settings.timezone,
        logRetention: settings.logRetention,
        debugMode: !!settings.debugMode
      };
      savedSettings = config.settings;
      return config;
    });

    if (previousInterval !== savedSettings.pollIntervalMinutes && TriggerService.isInstalled()) {
      TriggerService.install(savedSettings.pollIntervalMinutes);
    }
    return savedSettings;
  } catch (err) {
    throw uiError_(err, 'Failed to save settings.');
  }
}

// ---------------------------------------------------------------------
// Connections (Slack token, connection health)
// ---------------------------------------------------------------------

function getConnectionStatus() {
  try {
    var gmail = { connected: false, email: null };
    try {
      gmail.email = GmailService.getProfileEmail();
      gmail.connected = true;
    } catch (e) {
      gmail.connected = false;
    }

    var token = PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN');
    var slack = { hasToken: !!token, tokenMasked: maskToken_(token), connected: false, team: null, botName: null, error: null };
    if (token) {
      var test = SlackService.testConnection();
      if (test.ok) {
        slack.connected = true;
        slack.team = test.team;
        slack.botName = test.botName;
      } else {
        slack.error = maskSecrets_(test.error || 'unknown_error');
      }
    }
    return { gmail: gmail, slack: slack };
  } catch (err) {
    throw uiError_(err, 'Failed to load connection status.');
  }
}

function saveSlackToken(token) {
  try {
    if (!token || typeof token !== 'string' || token.trim().length === 0) {
      throw new Error('Slack Bot Token is required.');
    }
    var trimmed = token.trim();
    var test = SlackService.testConnection(trimmed);
    if (!test.ok) {
      throw new Error('Slack connection failed. Check Bot Token and permissions.');
    }
    withScriptLock_(function () {
      PropertiesService.getScriptProperties().setProperty('SLACK_BOT_TOKEN', trimmed);
    });
    invalidateSlackChannelsCache_();
    return getConnectionStatus().slack;
  } catch (err) {
    throw uiError_(err, 'Failed to save Slack token.');
  }
}

function deleteSlackToken() {
  try {
    withScriptLock_(function () {
      PropertiesService.getScriptProperties().deleteProperty('SLACK_BOT_TOKEN');
    });
    invalidateSlackChannelsCache_();
    return { ok: true };
  } catch (err) {
    throw uiError_(err, 'Failed to delete Slack token.');
  }
}

function testSlackConnection() {
  try {
    var test = SlackService.testConnection();
    if (!test.ok) {
      return { ok: false, team: null, botName: null, error: maskSecrets_(test.error || 'unknown_error') };
    }
    return { ok: true, team: test.team, botName: test.botName, error: null };
  } catch (err) {
    return { ok: false, team: null, botName: null, error: 'Unexpected error testing Slack connection.' };
  }
}

// ---------------------------------------------------------------------
// Template preview / validation / test send
// ---------------------------------------------------------------------

function previewTemplate(template, bodyMaxLength, ruleName) {
  try {
    var vars = TemplateService.sampleVars(ruleName);
    return TemplateService.render(template, vars, { bodyMaxLength: bodyMaxLength });
  } catch (err) {
    throw uiError_(err, 'Failed to render preview.');
  }
}

// Read-only: render one matching message without modifying delivery state.
function previewMatchingMail(input) {
  try {
    validateRuleInput_(input);
    var since = new Date(Date.now() - INITIAL_FLOOD_WINDOW_MS_);
    var messages = GmailService.findMessages(input.gmailLabel, since, 1, null, null, input.searchQuery);
    if (!messages.length) return { found: false };
    var mail = messages[0];
    var rendered = TemplateService.render(input.template, buildTemplateVars_(mail, input, ConfigService.load().settings), { bodyMaxLength: input.bodyMaxLength });
    return { found: true, subject: mail.subject, text: rendered.text, warnings: rendered.warnings };
  } catch (err) { throw uiError_(err, 'Failed to preview matching mail.'); }
}

// Read-only integration entry point for the Apps Script Execution API.
// The caller must be authorized by the API executable deployment.
function getIntegrationMessages(ruleId, options) {
  try {
    options = options || {};
    if (typeof options !== 'object' || Array.isArray(options)) throw new Error('Options must be an object.');
    var rule;
    if (ruleId) {
      rule = RuleService.get(ruleId);
      if (!rule) throw new Error('Rule not found.');
    } else {
      var label = options.gmailLabel || '';
      var query = options.searchQuery || '';
      if (typeof label !== 'string' || typeof query !== 'string' || label.length > 225 || query.length > 1000 || (!label.trim() && !query.trim())) {
        throw new Error('Provide a Gmail label or search query.');
      }
      rule = { id: null, name: null, gmailLabel: label, searchQuery: query, bodyMaxLength: 500 };
    }
    var bodyLimit = options.bodyMaxLength == null ? rule.bodyMaxLength : Number(options.bodyMaxLength);
    if (!isFinite(bodyLimit) || Math.floor(bodyLimit) !== bodyLimit || bodyLimit < 0 || bodyLimit > 3000) {
      throw new Error('Body length must be an integer between 0 and 3000.');
    }
    var count = options.limit == null ? 20 : Number(options.limit);
    var offset = options.offset == null ? 0 : Number(options.offset);
    if (!isFinite(count) || Math.floor(count) !== count || count < 1 || count > 100) {
      throw new Error('Limit must be an integer between 1 and 100.');
    }
    if (!isFinite(offset) || Math.floor(offset) !== offset || offset < 0 || offset > 1000) {
      throw new Error('Offset must be an integer between 0 and 1000.');
    }
    var since = options.since ? new Date(options.since) : computeSinceDate_(rule.createdAt, new Date());
    if (isNaN(since.getTime())) throw new Error('Since must be an ISO date.');
    var stats = {};
    var results = GmailService.findMessages(rule.gmailLabel, since, offset + count + 1, null, stats, rule.searchQuery);
    var messages = results.slice(offset, offset + count);
    return {
      version: 1,
      rule: { id: rule.id, name: rule.name, gmailLabel: rule.gmailLabel, searchQuery: rule.searchQuery || '' },
      since: since.toISOString(),
      offset: offset,
      hasMore: results.length > offset + count,
      threadLimitReached: !!stats.threadLimitReached,
      messages: messages.map(function (mail) {
        return {
          id: mail.id, threadId: mail.threadId, from: mail.from,
          fromName: mail.fromName, fromEmail: mail.fromEmail, to: mail.to,
          subject: mail.subject, body: options.includeBody === true ? truncateBody_(mail.plainBody, bodyLimit) : null,
          receivedAt: mail.date.toISOString(), attachmentCount: mail.attachmentCount,
          attachmentNames: mail.attachmentNameList,
          gmailUrl: 'https://mail.google.com/mail/u/0/#all/' + mail.id
        };
      })
    };
  } catch (err) { throw uiError_(err, 'Failed to retrieve messages.'); }
}

// API executable entry points. Starting a snapshot replaces the consumer's
// previous snapshot; clients should finish paging and acknowledgement first.
function startIntegrationSnapshot(consumerId, options) {
  try { return { snapshotId: integrationSnapshot_(consumerId, options) }; }
  catch (err) { integrationRecordError_(consumerId, err); throw uiError_(err, 'Failed to start snapshot.'); }
}

function saveIntegrationConsumerSettings(consumerId, options) {
  try { return integrationSaveSettings_(consumerId, options); }
  catch (err) { throw uiError_(err, 'Failed to save consumer settings.'); }
}

function getIntegrationConsumerSettings(consumerId) {
  try { return integrationGetSettings_(consumerId); }
  catch (err) { throw uiError_(err, 'Failed to load consumer settings.'); }
}

function getIntegrationSnapshotPage(consumerId, snapshotId, options) {
  try {
    options = options || {};
    return integrationSnapshotPage_(consumerId, snapshotId, options.offset == null ? 0 : Number(options.offset),
      options.limit == null ? 20 : Number(options.limit), options.fields || ['from', 'subject', 'receivedAt'],
      options.bodyMaxLength == null ? 500 : Number(options.bodyMaxLength));
  } catch (err) { integrationRecordError_(consumerId, err); throw uiError_(err, 'Failed to read snapshot.'); }
}

function acknowledgeIntegrationMessages(consumerId, snapshotId, messageIds) {
  try { return integrationAcknowledge_(consumerId, snapshotId, messageIds); }
  catch (err) { integrationRecordError_(consumerId, err); throw uiError_(err, 'Failed to acknowledge messages.'); }
}

function getIntegrationConsumerStatus() {
  var state = PropertyStore.getJson(INTEGRATION_KEY_, {});
  return Object.keys(state).map(function (id) {
    var consumer = state[id], snapshot = consumer.snapshot;
    return { id: id, lastPollAt: consumer.lastPollAt || null, lastAckAt: consumer.lastAckAt || null,
      acknowledged: Object.keys(consumer.ack || {}).length, snapshotCount: snapshot ? snapshot.ids.length : 0,
      snapshotCreatedAt: snapshot ? new Date(snapshot.createdAt).toISOString() : null, lastError: consumer.lastError || null,
      lastErrorAt: consumer.lastErrorAt || null };
  });
}

function getIntegrationAttachment(messageId, attachmentIndex) {
  try {
    var index = Number(attachmentIndex);
    if (typeof messageId !== 'string' || !messageId || !isFinite(index) || Math.floor(index) !== index || index < 0) throw new Error('Invalid message ID or attachment index.');
    var message = GmailApp.getMessageById(messageId);
    if (!message) throw new Error('Message not found.');
    var attachments = message.getAttachments({ includeInlineImages: false, includeAttachments: true });
    var attachment = attachments[index];
    if (!attachment) throw new Error('Attachment not found.');
    if (attachment.getSize() > 10 * 1024 * 1024) throw new Error('Attachment exceeds the 10 MiB API limit.');
    return { messageId: messageId, index: index, name: attachment.getName(), contentType: attachment.getContentType(),
      size: attachment.getSize(), base64: Utilities.base64Encode(attachment.getBytes()) };
  } catch (err) { throw uiError_(err, 'Failed to retrieve attachment.'); }
}

// Detailed pull endpoint: larger bodies are explicitly marked as truncated.
function getIntegrationMessage(messageId) {
  try {
    if (typeof messageId !== 'string' || !messageId) throw new Error('Message ID is required.');
    var message = GmailApp.getMessageById(messageId);
    if (!message) throw new Error('Message not found.');
    var mail = gmailMessageToMailInfo_(message);
    var plain = String(mail.plainBody || ''), html = String(message.getBody() || '');
    var limit = 1000000;
    return { id: mail.id, threadId: mail.threadId, from: mail.from, to: mail.to, subject: mail.subject,
      receivedAt: mail.date.toISOString(), plainBody: plain.slice(0, limit), htmlBody: html.slice(0, limit),
      plainBodyTruncated: plain.length > limit, htmlBodyTruncated: html.length > limit,
      attachmentNames: mail.attachmentNameList };
  } catch (err) { throw uiError_(err, 'Failed to retrieve message.'); }
}

function validateMailDraftInput_(input, isReply) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Draft input must be an object.');
  if (typeof input.body !== 'string' || !input.body.trim() || input.body.length > 100000) throw new Error('Body is required and must be at most 100000 characters.');
  if (!isReply && (typeof input.to !== 'string' || !input.to.trim())) throw new Error('Recipient is required.');
  if (!isReply && (typeof input.subject !== 'string' || !input.subject.trim() || input.subject.length > 250)) throw new Error('Subject is required and must be at most 250 characters.');
  ['to', 'cc', 'bcc', 'replyTo', 'from', 'subject'].forEach(function (key) {
    if (input[key] != null && (typeof input[key] !== 'string' || /[\r\n]/.test(input[key]) || input[key].length > 2000)) throw new Error('Invalid ' + key + '.');
  });
  if (input.htmlBody != null && (typeof input.htmlBody !== 'string' || input.htmlBody.length > 100000)) throw new Error('HTML body must be at most 100000 characters.');
  if (isReply && input.replyAll != null && typeof input.replyAll !== 'boolean') throw new Error('replyAll must be a boolean.');
}

function mailDraftOptions_(input) {
  var options = {};
  ['cc', 'bcc', 'replyTo', 'from', 'htmlBody'].forEach(function (key) {
    if (input[key]) options[key] = input[key];
  });
  if (input.attachments != null) {
    if (!Array.isArray(input.attachments) || input.attachments.length > 10) throw new Error('Attachments must be an array of at most 10 files.');
    var totalBytes = 0;
    options.attachments = input.attachments.map(function (file) {
      if (!file || typeof file.name !== 'string' || !file.name.trim() || file.name.length > 255 || /[\r\n\x00]/.test(file.name)) throw new Error('Invalid attachment name.');
      if (typeof file.contentType !== 'string' || !/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(file.contentType) || file.contentType.length > 255) throw new Error('Invalid attachment content type.');
      var encoded = file.base64;
      if (typeof encoded !== 'string' || encoded.length > 6990508 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error('Invalid attachment base64.');
      var size = encoded.length / 4 * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
      totalBytes += size;
      if (totalBytes > 5 * 1024 * 1024) throw new Error('Total attachments exceed 5 MiB.');
      return Utilities.newBlob(Utilities.base64Decode(encoded), file.contentType, file.name);
    });
  }
  return options;
}

function integrationDraftInfo_(draft, includeBody) {
  var message = draft.getMessage();
  var result = { draftId: draft.getId(), messageId: message.getId(), threadId: message.getThread().getId(),
    to: message.getTo(), cc: message.getCc(), bcc: message.getBcc(), subject: message.getSubject() };
  if (includeBody) {
    result.body = message.getPlainBody();
    result.attachments = message.getAttachments({ includeInlineImages: false, includeAttachments: true }).map(function (file) {
      return { name: file.getName(), contentType: file.getContentType(), size: file.getSize() };
    });
  }
  return result;
}

// Execution API: writing creates Gmail drafts. Sending is a separate action.
function createIntegrationDraft(input) {
  try {
    validateMailDraftInput_(input, false);
    var draft = GmailApp.createDraft(input.to.trim(), input.subject, input.body, mailDraftOptions_(input));
    return integrationDraftInfo_(draft, false);
  } catch (err) { throw uiError_(err, 'Failed to create draft.'); }
}

function createIntegrationReplyDraft(messageId, input) {
  try {
    if (typeof messageId !== 'string' || !messageId) throw new Error('Message ID is required.');
    validateMailDraftInput_(input, true);
    var original = GmailApp.getMessageById(messageId);
    if (!original) throw new Error('Message not found.');
    var draft = input.replyAll === true ? original.createDraftReplyAll(input.body, mailDraftOptions_(input)) : original.createDraftReply(input.body, mailDraftOptions_(input));
    return integrationDraftInfo_(draft, false);
  } catch (err) { throw uiError_(err, 'Failed to create reply draft.'); }
}

function getIntegrationDraft(draftId) {
  try {
    if (typeof draftId !== 'string' || !draftId) throw new Error('Draft ID is required.');
    var draft = GmailApp.getDraft(draftId);
    if (!draft) throw new Error('Draft not found.');
    return integrationDraftInfo_(draft, true);
  } catch (err) { throw uiError_(err, 'Failed to retrieve draft.'); }
}

function sendIntegrationDraft(draftId, confirmed) {
  if (confirmed !== true) throw new Error('Explicit confirmation is required to send the draft.');
  if (typeof draftId !== 'string' || !draftId) throw new Error('Draft ID is required.');
  try {
    return withScriptLock_(function () {
      var draft = GmailApp.getDraft(draftId);
      if (!draft) throw new Error('Draft not found or already sent.');
      var sent = draft.send();
      return { messageId: sent.getId(), threadId: sent.getThread().getId() };
    });
  } catch (err) { throw uiError_(err, 'Failed to send draft.'); }
}

function getIntegrationWebhookStatus() { return integrationWebhookStatus_(); }

function saveIntegrationWebhook(input) {
  try { return saveIntegrationWebhook_(input); }
  catch (err) { throw uiError_(err, 'Failed to save webhook.'); }
}

function deleteIntegrationWebhook() {
  PropertyStore.remove(INTEGRATION_WEBHOOK_KEY_);
  return { configured: false };
}

// Separate trigger: this can detect a stopped or failing worker.
function configureWebhookMonitor(input) {
  try {
    if (!input || typeof input.enabled !== 'boolean') throw new Error('Monitoring enabled must be a boolean.');
    if (input.enabled && (typeof input.email !== 'string' || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(input.email) || /[\r\n]/.test(input.email))) throw new Error('A single alert email address is required.');
    var minutes = input.staleMinutes == null ? 30 : Number(input.staleMinutes);
    if (!isFinite(minutes) || Math.floor(minutes) !== minutes || minutes < 15 || minutes > 1440) throw new Error('Alert threshold must be 15–1440 minutes.');
    var triggers = ScriptApp.getProjectTriggers().filter(function (trigger) { return trigger.getHandlerFunction() === 'checkWebhookHealth'; });
    if (input.enabled && !triggers.length) ScriptApp.newTrigger('checkWebhookHealth').timeBased().everyMinutes(15).create();
    if (!input.enabled) triggers.forEach(function (trigger) { ScriptApp.deleteTrigger(trigger); });
    var config = { enabled: input.enabled, email: input.enabled ? input.email : '', staleMinutes: minutes, enabledAt: new Date().toISOString() };
    PropertyStore.setJson('MAILBRIDGE_WEBHOOK_MONITOR', config);
    return config;
  } catch (err) { throw uiError_(err, 'Failed to configure monitoring.'); }
}

function getWebhookMonitor() {
  return PropertyStore.getJson('MAILBRIDGE_WEBHOOK_MONITOR', { enabled: false, email: '', staleMinutes: 30 });
}

function checkWebhookHealth() {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(3000)) return;
  try {
    var config = getWebhookMonitor();
    var webhook = integrationWebhookStatus_();
    if (!config.enabled || !webhook.configured) return;
    var status = PropertyStore.getJson('MAILBRIDGE_WEBHOOK_STATUS', {});
    var last = status.lastSuccessAt && status.lastSuccessAt > config.enabledAt ? status.lastSuccessAt : config.enabledAt;
    var age = Date.now() - new Date(last).getTime();
    var stale = !isFinite(age) || age >= config.staleMinutes * 60000;
    var nearCapacity = webhook.acknowledged >= Math.floor(webhook.acknowledgementLimit * 0.8);
    if (!stale && !nearCapacity) return;
    var alert = PropertyStore.getJson('MAILBRIDGE_WEBHOOK_ALERT', {});
    if (alert.lastSentAt && Date.now() - new Date(alert.lastSentAt).getTime() < 6 * 60 * 60 * 1000) return;
    var reasons = [];
    if (stale) reasons.push('No successful webhook check within ' + config.staleMinutes + ' minutes.');
    if (nearCapacity) reasons.push('Webhook acknowledgement history: ' + webhook.acknowledged + ' / ' + webhook.acknowledgementLimit + '.');
    GmailApp.sendEmail(config.email, 'MailBridge webhook sync needs attention', reasons.join('\n') + '\nCheck the worker and webhook status in MailBridge.');
    PropertyStore.setJson('MAILBRIDGE_WEBHOOK_ALERT', { lastSentAt: new Date().toISOString() });
  } finally { lock.releaseLock(); }
}

function validateTemplate(template) {
  try {
    return TemplateService.validate(template);
  } catch (err) {
    throw uiError_(err, 'Failed to validate template.');
  }
}

function sendTestMessage(payload) {
  try {
    if (!payload || typeof payload.slackChannelId !== 'string' || !/^[CG][A-Z0-9]+$/.test(payload.slackChannelId)) {
      throw new Error('A valid Slack channel is required.');
    }
    var ruleName = payload.ruleName || 'Untitled Rule';
    var text = '🧪 *MailBridge Test*\n\n*Rule*\n' + escapeSlackValue_(ruleName) +
      '\n\nMailBridge connection test successful.';
    var result = Notifier.send(payload.slackChannelId, text);
    if (!result.ok) {
      return { ok: false, error: maskSecrets_(result.error || 'unknown_error') };
    }
    return { ok: true, error: null };
  } catch (err) {
    throw uiError_(err, 'Failed to send test message.');
  }
}

// ---------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------

var WORKER_LOCK_WAIT_MS_ = 3000;
var WORKER_MAX_RUNTIME_MS_ = 5 * 60 * 1000; // 5 minutes
var WORKER_MAX_MESSAGES_PER_RULE_ = 30;
var INITIAL_FLOOD_WINDOW_MS_ = 7 * 24 * 60 * 60 * 1000; // 7 days

// Pure: the "since" date is the later of (rule.createdAt, now - 7 days) —
// prevents a flood of old mail from being sent the first time a rule runs
// (ARCHITECTURE.md §4).
function computeSinceDate_(ruleCreatedAt, now) {
  var floodWindowStart = new Date(now.getTime() - INITIAL_FLOOD_WINDOW_MS_);
  var createdAt = ruleCreatedAt ? new Date(ruleCreatedAt) : floodWindowStart;
  return createdAt.getTime() > floodWindowStart.getTime() ? createdAt : floodWindowStart;
}

function buildTemplateVars_(mail, rule, settings) {
  return {
    ruleName: rule.name,
    from: mail.from,
    fromName: mail.fromName || mail.fromEmail, // §8: fall back to email when no display name
    fromEmail: mail.fromEmail,
    to: mail.to,
    subject: mail.subject,
    body: mail.plainBody, // normalized/truncated inside TemplateService.render()
    receivedAt: Utilities.formatDate(mail.date, settings.timezone, 'yyyy/MM/dd HH:mm'),
    gmailLabel: rule.gmailLabel,
    attachmentCount: String(mail.attachmentCount),
    attachmentNames: mail.attachmentNames || '',
    gmailUrl: 'https://mail.google.com/mail/u/0/#all/' + mail.id
  };
}

function safeMessage_(err) {
  var message = (err && err.message) ? err.message : String(err);
  return maskSecrets_(message);
}

// Core Worker loop (ARCHITECTURE.md §4). Never lets one message/rule
// failure stop the run; Slack failures leave State untouched so the
// message is retried on the next run.
//
// Review fix (lock design): multi-run prevention uses getUserLock(), a
// DIFFERENT lock from the one PropertyStore uses for Script Properties
// read-modify-writes (LockService.getScriptLock(), see Config.gs). The
// webapp runs executeAs: USER_DEPLOYING and the trigger runs as the same
// user that installed it (enableWorker()), so both resolve to the same
// user lock — this still fully serializes Worker runs against each other
// — while leaving the short-lived Script Lock free for UI writes
// (saveSettings, createRule, ...) to acquire immediately instead of
// queueing behind a run that can take up to 5 minutes.
function runWorkerCore_() {
  var lock = LockService.getUserLock();
  var acquired = lock.tryLock(WORKER_LOCK_WAIT_MS_);
  if (!acquired) {
    return { sent: 0, failed: 0, skipped: 0 };
  }

  var startTime = Date.now();
  var sent = 0, failed = 0, skipped = 0;
  var fatalError = null;
  var settings = null;

  try {
    var config = ConfigService.load();
    settings = config.settings;
    var enabledRules = config.rules.filter(function (r) { return r.enabled; });

    // Loaded once per run for cheap in-memory lookups (review fix: avoids
    // re-reading/parsing Script Properties once per candidate message).
    // Safe because within one run a given (messageId, ruleId) pair is only
    // ever decided once — different rules never share a ruleId, and a
    // rule's own messages are fetched exactly once, before being marked.
    var stateSnapshot = StateService.loadSnapshot();

    for (var i = 0; i < enabledRules.length; i++) {
      if (Date.now() - startTime > WORKER_MAX_RUNTIME_MS_) break;
      var rule = enabledRules[i];
      var since = computeSinceDate_(rule.createdAt, new Date(startTime));

      var messages;
      var findStats = {};
      try {
        // Review fix: the exclusion of already-processed mail must happen
        // BEFORE the 30-per-rule limit is applied — otherwise a backlog of
        // processed mail within the search window permanently crowds out
        // new, unprocessed mail. See GmailService.findMessages.
        messages = GmailService.findMessages(
          rule.gmailLabel, since, WORKER_MAX_MESSAGES_PER_RULE_,
          function (messageId) { return isProcessed_(stateSnapshot, messageId, rule.id); },
          findStats, rule.searchQuery
        );
      } catch (ruleErr) {
        failed++;
        LogService.append('ERROR', {
          ruleId: rule.id, ruleName: rule.name, result: 'failed',
          error: 'Gmail search failed: ' + safeMessage_(ruleErr)
        }, settings.debugMode, settings.logRetention);
        continue;
      }
      skipped += findStats.skippedCount || 0;

      for (var j = 0; j < messages.length; j++) {
        if (Date.now() - startTime > WORKER_MAX_RUNTIME_MS_) break;
        var mail = messages[j];

        // Defensive only: GmailService.findMessages already excluded
        // processed messages above (in-memory snapshot check, no extra IO).
        if (isProcessed_(stateSnapshot, mail.id, rule.id)) {
          skipped++;
          continue;
        }

        try {
          var vars = buildTemplateVars_(mail, rule, settings);
          var rendered = TemplateService.render(rule.template, vars, { bodyMaxLength: rule.bodyMaxLength });

          if (rendered.warnings.length > 0) {
            LogService.append('WARNING', {
              ruleId: rule.id, ruleName: rule.name, messageId: mail.id, subject: mail.subject,
              channelId: rule.slackChannelId, channelName: rule.slackChannelName,
              result: 'warning', error: 'Unknown template variables: ' + rendered.warnings.join(', ')
            }, settings.debugMode, settings.logRetention);
          }

          var result = Notifier.send(rule.slackChannelId, rendered.text);
          if (result.ok) {
            StateService.markProcessed(mail.id, rule.id);
            try {
              GmailService.addLabelToThread(mail.threadId, settings.processedLabel);
            } catch (labelErr) {
              // Processed Label is a visual aid only; State is authoritative (§4).
            }
            sent++;
            LogService.append('SUCCESS', {
              ruleId: rule.id, ruleName: rule.name, messageId: mail.id, subject: mail.subject,
              channelId: rule.slackChannelId, channelName: rule.slackChannelName, result: 'sent'
            }, settings.debugMode, settings.logRetention);
          } else {
            failed++;
            LogService.append('ERROR', {
              ruleId: rule.id, ruleName: rule.name, messageId: mail.id, subject: mail.subject,
              channelId: rule.slackChannelId, channelName: rule.slackChannelName,
              result: 'failed', error: result.error
            }, settings.debugMode, settings.logRetention);
          }
        } catch (msgErr) {
          failed++;
          LogService.append('ERROR', {
            ruleId: rule.id, ruleName: rule.name, messageId: mail.id, subject: mail.subject,
            channelId: rule.slackChannelId, channelName: rule.slackChannelName,
            result: 'failed', error: safeMessage_(msgErr)
          }, settings.debugMode, settings.logRetention);
        }
      }
    }

    try {
      runIntegrationWebhook_();
      if (integrationWebhookStatus_().configured) PropertyStore.setJson('MAILBRIDGE_WEBHOOK_STATUS', { lastAttemptAt: new Date().toISOString(), lastSuccessAt: new Date().toISOString(), lastError: null });
    }
    catch (webhookErr) {
      failed++;
      var previousWebhookStatus = PropertyStore.getJson('MAILBRIDGE_WEBHOOK_STATUS', {});
      previousWebhookStatus.lastAttemptAt = new Date().toISOString();
      previousWebhookStatus.lastError = safeMessage_(webhookErr);
      PropertyStore.setJson('MAILBRIDGE_WEBHOOK_STATUS', previousWebhookStatus);
      LogService.append('ERROR', { ruleName: 'Integration webhook', result: 'failed', error: safeMessage_(webhookErr) }, settings.debugMode, settings.logRetention);
    }
    StateService.prune();
    LogService.prune(settings.logRetention);
  } catch (err) {
    fatalError = safeMessage_(err);
  } finally {
    lock.releaseLock();
  }

  StatusService.recordRun({ sent: sent, failed: failed, skipped: skipped }, fatalError);

  if (fatalError) throw new Error(fatalError);
  return { sent: sent, failed: failed, skipped: skipped };
}

// UI-invoked manual run.
function runWorkerNow() {
  try {
    return runWorkerCore_();
  } catch (err) {
    throw uiError_(err, 'Failed to run worker.');
  }
}

// Retry only a recorded failure, using the current rule. Share the worker lock
// so a scheduled run cannot send the same message concurrently.
function retryFailedMessage(ruleId, messageId) {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(WORKER_LOCK_WAIT_MS_)) throw new Error('Worker is busy. Try again later.');
  try {
    var failure = LogService.list().filter(function (entry) {
      return entry.level === 'ERROR' && entry.ruleId === ruleId && entry.messageId === messageId;
    })[0];
    if (!failure) throw new Error('Failed notification not found in retained logs.');
    if (!failure.timestamp || Date.now() - new Date(failure.timestamp).getTime() >= STATE_MAX_AGE_MS_) {
      throw new Error('This failure is older than the delivery-state retention period; verify Slack manually.');
    }
    var rule = RuleService.get(ruleId);
    if (!rule) throw new Error('Rule no longer exists.');
    if (StateService.isProcessed(messageId, ruleId)) return { alreadySent: true };
    var message = GmailApp.getMessageById(messageId);
    if (!message) throw new Error('Gmail message no longer exists.');
    var mail = gmailMessageToMailInfo_(message);
    var settings = ConfigService.load().settings;
    var rendered = TemplateService.render(rule.template, buildTemplateVars_(mail, rule, settings), { bodyMaxLength: rule.bodyMaxLength });
    var result = Notifier.send(rule.slackChannelId, rendered.text);
    if (!result.ok) throw new Error(maskSecrets_(result.error));
    StateService.markProcessed(messageId, ruleId);
    try { GmailService.addLabelToThread(mail.threadId, settings.processedLabel); } catch (ignored) {}
    LogService.append('SUCCESS', { ruleId: rule.id, ruleName: rule.name, messageId: mail.id, subject: mail.subject,
      channelId: rule.slackChannelId, channelName: rule.slackChannelName, result: 'retried' }, settings.debugMode, settings.logRetention);
    return { alreadySent: false };
  } catch (err) { throw uiError_(err, 'Retry failed.'); }
  finally { lock.releaseLock(); }
}

// Trigger-invoked entry point (ARCHITECTURE.md §11: "Trigger から呼ばれる本体").
function runWorker() {
  runWorkerCore_();
}

function getWorkerStatus() {
  try {
    var config = ConfigService.load();
    return {
      installed: TriggerService.isInstalled(),
      pollIntervalMinutes: config.settings.pollIntervalMinutes
    };
  } catch (err) {
    throw uiError_(err, 'Failed to load worker status.');
  }
}

function enableWorker() {
  try {
    var config = ConfigService.load();
    TriggerService.install(config.settings.pollIntervalMinutes);
    return getWorkerStatus();
  } catch (err) {
    throw uiError_(err, 'Failed to enable worker.');
  }
}

function disableWorker() {
  try {
    TriggerService.uninstall();
    return getWorkerStatus();
  } catch (err) {
    throw uiError_(err, 'Failed to disable worker.');
  }
}

// ---------------------------------------------------------------------
// Logs / Setup
// ---------------------------------------------------------------------

function getLogs(limit) {
  try {
    return LogService.list(limit);
  } catch (err) {
    throw uiError_(err, 'Failed to load logs.');
  }
}

function clearLogs() {
  try {
    LogService.clear();
    return { ok: true };
  } catch (err) {
    throw uiError_(err, 'Failed to clear logs.');
  }
}

function completeSetup() {
  try {
    ConfigService.update(function (config) {
      config.setupCompleted = true;
      return config;
    });
    return { ok: true };
  } catch (err) {
    throw uiError_(err, 'Failed to complete setup.');
  }
}
