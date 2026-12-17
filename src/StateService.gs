// StateService: Processed State (ARCHITECTURE.md §5).
// Compact shape: { "<messageId>": { "r": ["rule_a", ...], "t": <epochMs> } }
// The `r` array lets the same message be processed independently per Rule
// (SPEC §38/§39); `t` is the first-seen time, used only for pruning.

// Pure state mutations, separated from PropertyStore/GAS so they can be
// unit tested directly.

function isProcessed_(state, messageId, ruleId) {
  var entry = state && state[messageId];
  if (!entry || !entry.r) return false;
  return entry.r.indexOf(ruleId) !== -1;
}

function markProcessed_(state, messageId, ruleId, nowMs) {
  var entry = state[messageId];
  if (!entry) {
    entry = { r: [], t: nowMs };
    state[messageId] = entry;
  }
  entry.t = nowMs;
  if (entry.r.indexOf(ruleId) === -1) entry.r.push(ruleId);
  return state;
}

function pruneState_(state, nowMs, maxAgeMs) {
  var result = {};
  Object.keys(state || {}).forEach(function (messageId) {
    var entry = state[messageId];
    if (entry && typeof entry.t === 'number' && (nowMs - entry.t) <= maxAgeMs) {
      result[messageId] = entry;
    }
  });
  return result;
}

var STATE_KEY_ = 'MAILBRIDGE_STATE';
var STATE_MAX_AGE_MS_ = 14 * 24 * 60 * 60 * 1000; // 14 days

var StateService = {
  isProcessed: function (messageId, ruleId) {
    var state = PropertyStore.getJson(STATE_KEY_, {});
    return isProcessed_(state, messageId, ruleId);
  },

  // Read-only snapshot for cheap, repeated in-memory lookups within a
  // single Worker run (avoids re-reading/parsing Script Properties once
  // per candidate message). Safe because within one run, a given
  // (messageId, ruleId) pair is only ever decided once — Worker review.
  loadSnapshot: function () {
    return PropertyStore.getJson(STATE_KEY_, {});
  },

  // Atomic read-modify-write (review fix): always mutates the freshest
  // persisted state, so a concurrent writer can't be clobbered. Persists
  // immediately (one Slack success => one save), so a crash right after a
  // successful send is normally recorded before the next retry. A crash between
  // the Slack response and this write can still produce a duplicate.
  markProcessed: function (messageId, ruleId) {
    PropertyStore.update(STATE_KEY_, {}, function (state) {
      return markProcessed_(state, messageId, ruleId, Date.now());
    });
  },

  prune: function () {
    PropertyStore.update(STATE_KEY_, {}, function (state) {
      return pruneState_(state, Date.now(), STATE_MAX_AGE_MS_);
    });
  }
};
