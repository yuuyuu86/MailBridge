// LogService + StatusService (ARCHITECTURE.md §6, §7).
// Never store: mail body, tokens, credentials, attachments (SPEC §73).

// Pure: Slack bot/user tokens look like "xoxb-..."/"xoxp-...". Defense in
// depth — masks any token-shaped substring that slips into an error
// message before it is logged or thrown to the UI.
var SECRET_PATTERNS_ = [/xoxb-[A-Za-z0-9-]+/g, /xoxp-[A-Za-z0-9-]+/g];

function maskSecrets_(message) {
  var result = String(message === null || message === undefined ? '' : message);
  SECRET_PATTERNS_.forEach(function (pattern) {
    result = result.replace(pattern, '[REDACTED]');
  });
  return result;
}

function truncateSubject_(subject) {
  var s = String(subject || '');
  return s.length > 200 ? s.slice(0, 200) : s;
}

// Pure: builds one normalized log entry.
function buildLogEntry_(fields) {
  return {
    timestamp: fields.timestamp,
    level: fields.level,
    ruleId: fields.ruleId || '',
    ruleName: fields.ruleName || '',
    messageId: fields.messageId || '',
    subject: truncateSubject_(fields.subject),
    channelId: fields.channelId || '',
    channelName: fields.channelName || '',
    result: fields.result || '',
    error: maskSecrets_(fields.error || '')
  };
}

// Pure: prepend newest-first and trim to retention.
function prependAndTrimLogs_(logs, entry, retention) {
  var updated = [entry].concat(logs || []);
  if (retention && updated.length > retention) updated = updated.slice(0, retention);
  return updated;
}

var LOG_KEY_ = 'MAILBRIDGE_LOGS';

var LogService = {
  // INFO entries are only recorded when debugMode is on (ARCHITECTURE.md §6).
  // Review fix: append is now an atomic read-modify-write (PropertyStore.
  // update) so a Worker append can never be lost under a concurrent
  // clearLogs()/another append from the UI.
  append: function (level, fields, debugMode, retention) {
    if (level === 'INFO' && !debugMode) return;
    var entry = buildLogEntry_({
      timestamp: new Date().toISOString(),
      level: level,
      ruleId: fields.ruleId,
      ruleName: fields.ruleName,
      messageId: fields.messageId,
      subject: fields.subject,
      channelId: fields.channelId,
      channelName: fields.channelName,
      result: fields.result,
      error: fields.error
    });
    PropertyStore.update(LOG_KEY_, [], function (logs) {
      return prependAndTrimLogs_(logs, entry, retention || 200);
    });
  },

  list: function (limit) {
    var logs = PropertyStore.getJson(LOG_KEY_, []);
    return limit ? logs.slice(0, limit) : logs;
  },

  clear: function () {
    PropertyStore.setJson(LOG_KEY_, []);
  },

  prune: function (retention) {
    PropertyStore.update(LOG_KEY_, [], function (logs) {
      return (retention && logs.length > retention) ? logs.slice(0, retention) : logs;
    });
  }
};

// StatusService: MAILBRIDGE_STATUS (ARCHITECTURE.md §7). Stored as a plain
// (non-chunked) JSON value — it is always small. Reuses withScriptLock_
// from Config.gs for the same brief-lock-only-around-the-write discipline.

var STATUS_KEY_ = 'MAILBRIDGE_STATUS';

function defaultStatus_() {
  return {
    lastRunAt: null,
    lastSuccessAt: null,
    lastErrorAt: null,
    lastError: null,
    lastRunSummary: { sent: 0, failed: 0, skipped: 0 }
  };
}

// Pure: merges a parsed status object onto the defaults so missing/legacy
// fields don't break callers.
function mergeStatus_(defaults, parsed) {
  var merged = defaults;
  for (var k in parsed) merged[k] = parsed[k];
  if (!merged.lastRunSummary) merged.lastRunSummary = defaults.lastRunSummary;
  return merged;
}

function readStatusUnlocked_() {
  var raw = PropertiesService.getScriptProperties().getProperty(STATUS_KEY_);
  if (!raw) return defaultStatus_();
  try {
    return mergeStatus_(defaultStatus_(), JSON.parse(raw));
  } catch (e) {
    return defaultStatus_();
  }
}

var StatusService = {
  get: function () {
    return readStatusUnlocked_();
  },

  save: function (status) {
    withScriptLock_(function () {
      PropertiesService.getScriptProperties().setProperty(STATUS_KEY_, JSON.stringify(status));
    });
    return status;
  },

  // Records one Worker run as a single locked read-modify-write (review
  // fix — previously get() and save() were separate, unlocked-between-them
  // calls). `fatalErrorMessage` is set only when the run itself threw
  // (lock/config corruption, etc). Per-rule/per-message failures are
  // reflected only through `summary.failed` — if any message failed to
  // send, the run is still considered an "error" run for the dashboard
  // (lastErrorAt/lastError), otherwise lastSuccessAt advances. (This split
  // is a judgment call — not specified by ARCHITECTURE.md §7.)
  recordRun: function (summary, fatalErrorMessage) {
    return withScriptLock_(function () {
      var status = readStatusUnlocked_();
      var nowIso = new Date().toISOString();
      status.lastRunAt = nowIso;
      status.lastRunSummary = summary;

      var hasFailure = !!fatalErrorMessage || (summary && summary.failed > 0);
      if (hasFailure) {
        status.lastErrorAt = nowIso;
        status.lastError = maskSecrets_(fatalErrorMessage || (summary.failed + ' message(s) failed to send. Check Logs for details.'));
      } else {
        status.lastSuccessAt = nowIso;
      }
      PropertiesService.getScriptProperties().setProperty(STATUS_KEY_, JSON.stringify(status));
      return status;
    });
  }
};
