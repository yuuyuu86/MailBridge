// ConfigService + PropertyStore (ARCHITECTURE.md §2, §3)
//
// PropertyStore handles the 9KB-per-value Script Properties limit by
// chunking large JSON strings across "<key>__0", "<key>__1", ... plus a
// "<key>__count" marker. All chunking/joining logic below is pure (no GAS
// globals) so it can be unit tested directly; only the thin wrappers at the
// bottom touch PropertiesService / LockService.

// Review fix (QA bug #1): the GAS Script Properties 9KB/value limit is a
// UTF-8 BYTE limit, not a character count. This is a byte target, not a
// character count — CJK and other non-ASCII text averages 2–4 bytes/char, so a
// char-length-based chunk could be ~3x over budget. Chosen comfortably
// below 9216 bytes (9KB) to leave headroom for future per-chunk overhead.
var PROPERTY_STORE_CHUNK_SIZE_ = 2000;

// Pure: UTF-8 byte length of a single UTF-16 code unit that is NOT the
// first half of a surrogate pair (i.e. a real BMP codepoint on its own).
function utf8ByteLengthOfUnit_(code) {
  if (code <= 0x7F) return 1;
  if (code <= 0x7FF) return 2;
  return 3;
}

// Pure: UTF-8 byte length of a whole string. No Buffer (unavailable in
// GAS) and no Utilities.newBlob(...).getBytes() (keeps this plain,
// GAS-independent JS so it stays unit-testable). Surrogate pairs (a
// "high" 0xD800-0xDBFF unit followed by a "low" 0xDC00-0xDFFF unit) encode
// a single codepoint outside the BMP, which is 4 bytes in UTF-8 — counted
// as one unit here, not two 3-byte units.
function utf8ByteLength_(str) {
  var text = String(str || '');
  var bytes = 0;
  var i = 0;
  var len = text.length;
  while (i < len) {
    var code = text.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < len) {
      var next = text.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4;
        i += 2;
        continue;
      }
    }
    bytes += utf8ByteLengthOfUnit_(code);
    i += 1;
  }
  return bytes;
}

// Pure: split a string into pieces whose UTF-8 byte length is <= maxBytes,
// never cutting a surrogate pair in half. Always returns at least one
// chunk (even for an empty string) so callers can rely on count >= 1.
// Walks by UTF-16 code unit (treating a surrogate pair as one atomic
// 4-byte unit) rather than by byte, since GAS has no byte-level string
// API — this is the "pure function, no Buffer / no Utilities.newBlob"
// approach the review asked for.
function splitIntoChunks_(str, maxBytes) {
  var limit = maxBytes || PROPERTY_STORE_CHUNK_SIZE_;
  var text = String(str || '');
  var chunks = [];
  var current = '';
  var currentBytes = 0;
  var i = 0;
  var len = text.length;

  while (i < len) {
    var code = text.charCodeAt(i);
    var unit, unitBytes;
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < len) {
      var next = text.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        unit = text.substring(i, i + 2); // surrogate pair, kept intact
        unitBytes = 4;
        i += 2;
      } else {
        unit = text.charAt(i);
        unitBytes = utf8ByteLengthOfUnit_(code);
        i += 1;
      }
    } else {
      unit = text.charAt(i);
      unitBytes = utf8ByteLengthOfUnit_(code);
      i += 1;
    }

    if (current.length > 0 && currentBytes + unitBytes > limit) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
    current += unit;
    currentBytes += unitBytes;
  }

  chunks.push(current);
  return chunks;
}

// Pure: join chunks back into the original string.
function joinChunks_(chunks) {
  return (chunks || []).join('');
}

// ---------------------------------------------------------------------
// Script lock helper
//
// Review fix: the lock protecting Script Properties writes must be held
// only for the brief read-modify-write itself, never for a whole Worker
// run — otherwise a UI save can be stuck waiting behind a 5-minute Worker
// execution and time out. Worker-vs-Worker mutual exclusion is handled by
// a *separate* lock (LockService.getUserLock(), see Code.gs runWorkerCore_)
// so it never contends with this one.
//
// scriptLockDepth_ makes nested calls within the SAME execution a no-op
// re-entry instead of a second real acquisition (whose behavior across
// nested Lock objects is not documented) — defensive, since the current
// call graph does not nest, but cheap to guarantee.
// ---------------------------------------------------------------------

var scriptLockDepth_ = 0;
var SCRIPT_LOCK_WAIT_MS_ = 5000;

function withScriptLock_(fn, waitMs) {
  if (scriptLockDepth_ > 0) {
    scriptLockDepth_++;
    try {
      return fn();
    } finally {
      scriptLockDepth_--;
    }
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(waitMs || SCRIPT_LOCK_WAIT_MS_);
  scriptLockDepth_ = 1;
  try {
    return fn();
  } finally {
    scriptLockDepth_ = 0;
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------
// Low-level read/write (no locking) — only ever called from inside a
// withScriptLock_ block (directly or via PropertyStore.update/setJson).
// ---------------------------------------------------------------------

function readJsonUnlocked_(key, defaultValue) {
  var props = PropertiesService.getScriptProperties();
  var countStr = props.getProperty(key + '__count');
  var raw;
  if (countStr === null) {
    raw = props.getProperty(key); // legacy non-chunked value, if any
    if (raw === null) return defaultValue;
  } else {
    var count = parseInt(countStr, 10) || 0;
    var parts = [];
    for (var i = 0; i < count; i++) {
      parts.push(props.getProperty(key + '__' + i) || '');
    }
    raw = joinChunks_(parts);
  }
  if (raw === '' || raw === null || raw === undefined) return defaultValue;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return defaultValue;
  }
}

function writeJsonChunksUnlocked_(key, value) {
  var props = PropertiesService.getScriptProperties();
  var str = JSON.stringify(value);
  var chunks = splitIntoChunks_(str, PROPERTY_STORE_CHUNK_SIZE_);
  var oldCountStr = props.getProperty(key + '__count');
  var oldCount = oldCountStr === null ? 0 : (parseInt(oldCountStr, 10) || 0);

  var toSet = {};
  for (var i = 0; i < chunks.length; i++) {
    toSet[key + '__' + i] = chunks[i];
  }
  toSet[key + '__count'] = String(chunks.length);
  props.setProperties(toSet);

  for (var j = chunks.length; j < oldCount; j++) {
    props.deleteProperty(key + '__' + j);
  }
  props.deleteProperty(key); // drop legacy non-chunked value, if any
}

var PropertyStore = {
  // Reads a chunked JSON value. Falls back to defaultValue if absent or
  // unparsable. No lock: a plain read racing a write is an accepted,
  // pre-existing tradeoff (ARCHITECTURE.md §2 only requires writes to be
  // locked); read-modify-write call sites must use PropertyStore.update().
  getJson: function (key, defaultValue) {
    return readJsonUnlocked_(key, defaultValue);
  },

  // Unconditional overwrite, lock-protected. Only safe for callers that are
  // NOT basing `value` on a previously-read copy of the same key (e.g.
  // "clear the log") — anything that reads-then-writes must use update().
  setJson: function (key, value) {
    withScriptLock_(function () {
      writeJsonChunksUnlocked_(key, value);
    });
  },

  remove: function (key) {
    withScriptLock_(function () {
      var props = PropertiesService.getScriptProperties();
      var countStr = props.getProperty(key + '__count');
      var count = countStr === null ? 0 : (parseInt(countStr, 10) || 0);
      for (var i = 0; i < count; i++) {
        props.deleteProperty(key + '__' + i);
      }
      props.deleteProperty(key + '__count');
      props.deleteProperty(key);
    });
  },

  // Atomic read-modify-write: reads the freshest stored value, applies
  // mutatorFn(current) -> next, and writes `next`, all inside ONE lock
  // acquisition. This is the fix for the Worker/UI lost-update race: the
  // read can never go stale between being read and being written, because
  // nothing else can enter this critical section while it's in progress.
  // mutatorFn may throw (e.g. "Rule not found.") — the lock is still
  // released and nothing is written.
  update: function (key, defaultValue, mutatorFn) {
    return withScriptLock_(function () {
      var current = readJsonUnlocked_(key, defaultValue);
      var next = mutatorFn(current);
      writeJsonChunksUnlocked_(key, next);
      return next;
    });
  }
};

// ConfigService: load/save MAILBRIDGE_CONFIG (ARCHITECTURE.md §3).

var CONFIG_KEY_ = 'MAILBRIDGE_CONFIG';
var CONFIG_CURRENT_VERSION_ = 1;

function defaultConfigSettings_() {
  return {
    pollIntervalMinutes: 5,
    processedLabel: 'MailBridge/Processed',
    defaultBodyMaxLength: 500,
    timezone: Session.getScriptTimeZone(),
    logRetention: 200,
    debugMode: false
  };
}

function defaultConfig_() {
  return {
    version: CONFIG_CURRENT_VERSION_,
    setupCompleted: false,
    settings: defaultConfigSettings_(),
    rules: []
  };
}

// Normalizes a stored config to the current shape/version. Only v1 exists
// today; future versions would branch on config.version here.
function migrateConfig_(config, defaults) {
  if (!config || typeof config !== 'object') return null;
  config.version = CONFIG_CURRENT_VERSION_;
  if (!config.settings || typeof config.settings !== 'object') config.settings = {};
  for (var key in defaults) {
    if (!(key in config.settings)) config.settings[key] = defaults[key];
  }
  if (!Array.isArray(config.rules)) config.rules = [];
  if (typeof config.setupCompleted !== 'boolean') config.setupCompleted = false;
  return config;
}

function normalizeConfig_(stored) {
  if (!stored) return defaultConfig_();
  return migrateConfig_(stored, defaultConfigSettings_()) || defaultConfig_();
}

var ConfigService = {
  load: function () {
    return normalizeConfig_(PropertyStore.getJson(CONFIG_KEY_, null));
  },

  save: function (config) {
    PropertyStore.setJson(CONFIG_KEY_, config);
    return config;
  },

  // Atomic read-modify-write for Rule CRUD / Settings saves (review fix):
  // mutatorFn receives the freshest config and must return the config to
  // persist (or mutate it in place and return it / return undefined to
  // keep the mutated object). Guards against the Worker and the UI
  // clobbering each other's writes to MAILBRIDGE_CONFIG.
  update: function (mutatorFn) {
    return PropertyStore.update(CONFIG_KEY_, null, function (stored) {
      var config = normalizeConfig_(stored);
      return mutatorFn(config) || config;
    });
  }
};
