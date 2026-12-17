// tests/helpers/gas-mock.js
//
// Loads src/*.gs into a fresh node:vm context per test, with mocked GAS
// globals (GmailApp, PropertiesService, UrlFetchApp, Utilities, LockService,
// CacheService, ScriptApp, Session, HtmlService, Logger).
//
// Design notes:
//  - `loadGas(opts)` creates ONE vm context (= one simulated GAS execution).
//    Call it once per test for full isolation (module-level vars like
//    `scriptLockDepth_` reset every time).
//  - To simulate two *concurrent* executions sharing the same backing
//    Script Properties / locks (e.g. Worker-vs-UI race tests), pass the same
//    `env` object (from a previous loadGas() call's return value) as
//    `opts.env` to a second loadGas() call. Each context still gets its own
//    vm (own module state), matching real GAS where two executions never
//    share JS globals, only the external Properties/Lock/Cache services.
//  - GmailApp defaults to an empty mailbox; pass `opts.gmailApp` to fully
//    override it (tests that need fine control over search() pagination or
//    thread/message shape should do this directly, see makeGmailApp() below
//    for a simple thread-based builder covering the common cases).
//  - PropertiesService enforces the real GAS limits: throws on set when a
//    single property value exceeds 9KB (UTF-8 bytes), and when the total
//    stored size would exceed 500KB.
'use strict';

const vm = require('vm');
const fs = require('fs');
const path = require('path');

const SRC_DIR = path.join(__dirname, '..', '..', 'src');
const SRC_FILES = [
  'Config.gs',
  'GmailService.gs',
  'IntegrationService.gs',
  'SlackService.gs',
  'TemplateService.gs',
  'StateService.gs',
  'RuleService.gs',
  'LogService.gs',
  'TriggerService.gs',
  'Code.gs'
];

const PER_VALUE_LIMIT_BYTES = 9 * 1024; // 9KB
const TOTAL_LIMIT_BYTES = 500 * 1024; // 500KB

const BUNDLE = SRC_FILES.map((f) => fs.readFileSync(path.join(SRC_DIR, f), 'utf8')).join('\n');

function byteLength(str) {
  return Buffer.byteLength(String(str), 'utf8');
}

// ---------------------------------------------------------------------
// PropertiesService — enforces 9KB/value and 500KB/total, like real GAS.
// ---------------------------------------------------------------------
function makePropertiesService(store) {
  function totalBytes(extraKey, extraValue) {
    let total = 0;
    for (const k of Object.keys(store)) {
      if (k === extraKey) continue;
      total += byteLength(k) + byteLength(store[k]);
    }
    if (extraKey !== undefined) total += byteLength(extraKey) + byteLength(extraValue);
    return total;
  }

  function checkOne(key, value) {
    const bytes = byteLength(value);
    if (bytes > PER_VALUE_LIMIT_BYTES) {
      throw new Error(
        'Argument too large: value (' + bytes + ' bytes). Script property values are limited to 9KB.'
      );
    }
  }

  function setProperty(key, value) {
    const strValue = String(value);
    checkOne(key, strValue);
    if (totalBytes(key, strValue) > TOTAL_LIMIT_BYTES) {
      throw new Error('Script properties storage limit exceeded (500KB total).');
    }
    store[key] = strValue;
  }

  function setProperties(obj) {
    const keys = Object.keys(obj);
    for (const k of keys) checkOne(k, String(obj[k]));
    // Approximate total check across the whole batch at once.
    let projectedTotal = totalBytes();
    for (const k of keys) {
      projectedTotal -= Object.prototype.hasOwnProperty.call(store, k) ? byteLength(k) + byteLength(store[k]) : 0;
      projectedTotal += byteLength(k) + byteLength(String(obj[k]));
    }
    if (projectedTotal > TOTAL_LIMIT_BYTES) {
      throw new Error('Script properties storage limit exceeded (500KB total).');
    }
    for (const k of keys) store[k] = String(obj[k]);
  }

  const scriptProperties = {
    getProperty: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setProperty: (k, v) => { setProperty(k, v); },
    setProperties: (obj) => { setProperties(obj); },
    deleteProperty: (k) => { delete store[k]; },
    deleteAllProperties: () => { for (const k of Object.keys(store)) delete store[k]; },
    getProperties: () => Object.assign({}, store),
    getKeys: () => Object.keys(store)
  };

  return { getScriptProperties: () => scriptProperties };
}

// ---------------------------------------------------------------------
// LockService — tryLock/waitLock/releaseLock backed by shared holder state
// so two loadGas() calls sharing `env` genuinely contend with each other.
// ---------------------------------------------------------------------
function makeLock(env, holderKey, ownerLabel) {
  return {
    tryLock: function () {
      if (env[holderKey] && env[holderKey] !== ownerLabel) return false;
      env[holderKey] = ownerLabel;
      return true;
    },
    waitLock: function () {
      if (env[holderKey] && env[holderKey] !== ownerLabel) {
        throw new Error('LockTimeout: ' + holderKey + ' held by ' + env[holderKey]);
      }
      env[holderKey] = ownerLabel;
    },
    releaseLock: function () {
      if (env[holderKey] === ownerLabel) env[holderKey] = null;
    }
  };
}

// ---------------------------------------------------------------------
// ScriptApp / Trigger mock — tracks installed triggers in shared env.
// ---------------------------------------------------------------------
function makeScriptApp(env) {
  let seq = 0;
  return {
    getProjectTriggers: () => env.triggers.slice(),
    // Mirrors the real ClockTriggerBuilder: .timeBased() returns ONE builder
    // object whose .everyMinutes()/.everyHours() mutate its own pending
    // interval and return `this` (so TriggerService.gs's pattern of calling
    // builder.everyHours(1) and THEN builder.create() as two separate
    // statements on the same builder — rather than chaining — works, same
    // as it does against the real GAS API).
    newTrigger: (handlerName) => ({
      timeBased: () => {
        const pending = { kind: null, n: null };
        const builder = {
          everyMinutes: (n) => { pending.kind = 'minutes'; pending.n = n; return builder; },
          everyHours: (n) => { pending.kind = 'hours'; pending.n = n; return builder; },
          create: () => {
            seq++;
            env.triggers.push({
              getHandlerFunction: () => handlerName,
              getUniqueId: () => 'trigger-' + seq,
              __kind: pending.kind, __n: pending.n
            });
          }
        };
        return builder;
      }
    }),
    deleteTrigger: (trigger) => {
      const idx = env.triggers.indexOf(trigger);
      if (idx !== -1) env.triggers.splice(idx, 1);
    }
  };
}

// ---------------------------------------------------------------------
// GmailApp — simple thread-based builder. `threads` is mutable so tests can
// add labels/messages after construction (e.g. simulate new mail arriving).
// ---------------------------------------------------------------------
function makeGmailApp(threads) {
  threads = threads || [];
  let labelSeq = 0;
  const userLabels = {}; // name -> label object

  function labelObj(name) {
    if (!userLabels[name]) {
      userLabels[name] = { getName: () => name, __id: 'label-' + (++labelSeq) };
    }
    return userLabels[name];
  }

  function parseQuery(query) {
    const labelMatch = query.match(/label:"((?:[^"\\]|\\.)*)"/);
    const label = labelMatch ? labelMatch[1].replace(/\\"/g, '"') : null;
    const afterMatch = query.match(/after:(\d+)/);
    const afterEpochSeconds = afterMatch ? parseInt(afterMatch[1], 10) : 0;
    return { label, afterEpochSeconds };
  }

  function threadToGas(thread) {
    return {
      getId: () => thread.id,
      getMessages: () => thread.messages.map(messageToGas),
      addLabel: (labelObject) => {
        if (thread.labels.indexOf(labelObject.getName()) === -1) thread.labels.push(labelObject.getName());
      }
    };
  }

  function messageToGas(message) {
    return {
      getId: () => message.id,
      getThread: () => threadToGas(threads.filter((t) => t.id === message.threadId)[0]),
      getFrom: () => message.from,
      getTo: () => message.to || 'me@example.com',
      getSubject: () => message.subject,
      getPlainBody: () => message.body,
      getBody: () => message.htmlBody || message.body,
      getDate: () => message.date,
      getAttachments: () => message.attachments || []
    };
  }

  return {
    getUserLabels: () => Object.keys(userLabels).sort().map((n) => userLabels[n]),
    getUserLabelByName: (name) => (userLabels[name] ? labelObj(name) : null),
    createLabel: (name) => labelObj(name),
    search: (query, start, max) => {
      const { label, afterEpochSeconds } = parseQuery(query);
      const matching = threads.filter((t) => {
        if (label !== null && t.labels.indexOf(label) === -1) return false;
        return t.messages.some((m) => Math.floor(m.date.getTime() / 1000) >= afterEpochSeconds);
      });
      const s = typeof start === 'number' ? start : 0;
      const m = typeof max === 'number' ? max : matching.length;
      return matching.slice(s, s + m).map(threadToGas);
    },
    getThreadById: (id) => {
      const t = threads.filter((th) => th.id === id)[0];
      return t ? threadToGas(t) : null;
    },
    getMessageById: (id) => {
      for (const thread of threads) {
        const message = thread.messages.find((m) => m.id === id);
        if (message) return messageToGas(message);
      }
      return null;
    },
    // test helper, not part of the real GmailApp surface
    __addLabelToThread: (threadId, labelName) => {
      const t = threads.filter((th) => th.id === threadId)[0];
      if (t && t.labels.indexOf(labelName) === -1) t.labels.push(labelName);
    }
  };
}

// ---------------------------------------------------------------------
// UrlFetchApp — default Slack API responder; override via opts.slackHandler.
// ---------------------------------------------------------------------
function defaultSlackHandler(url) {
  if (url.indexOf('auth.test') !== -1) {
    return { code: 200, body: { ok: true, team: 'Test Team', team_id: 'T1', user: 'MailBridge', user_id: 'U1' } };
  }
  if (url.indexOf('conversations.list') !== -1) {
    return { code: 200, body: { ok: true, channels: [{ id: 'C1234567', name: 'general', is_member: true }] } };
  }
  if (url.indexOf('chat.postMessage') !== -1) {
    return { code: 200, body: { ok: true, ts: '123.456' } };
  }
  return { code: 200, body: { ok: false, error: 'unknown_method' } };
}

function makeUrlFetchApp(handler, fetchLog) {
  return {
    fetch: (url, options) => {
      fetchLog.push({ url, options });
      const result = handler(url, options);
      return {
        getResponseCode: () => result.code,
        getContentText: () => (typeof result.body === 'string' ? result.body : JSON.stringify(result.body))
      };
    }
  };
}

// ---------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------
function freshEnv() {
  return {
    scriptProps: {},
    scriptLockHolder: null,
    userLockHolder: null,
    triggers: [],
    cacheStore: {}
  };
}

let ownerSeq = 0;

function loadGas(opts) {
  opts = opts || {};
  const env = opts.env || freshEnv();
  const ownerLabel = opts.ownerLabel || ('ctx-' + (++ownerSeq));

  if (opts.scriptProps) Object.assign(env.scriptProps, opts.scriptProps);

  const fetchLog = [];
  const PropertiesService = makePropertiesService(env.scriptProps);
  const LockService = {
    getScriptLock: () => makeLock(env, 'scriptLockHolder', ownerLabel),
    getUserLock: () => makeLock(env, 'userLockHolder', ownerLabel)
  };
  const ScriptApp = makeScriptApp(env);
  const Utilities = {
    computeHmacSha256Signature: (value, key) => Array.from(require('node:crypto').createHmac('sha256', key).update(value).digest()),
    base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
    base64Decode: (value) => Array.from(Buffer.from(value, 'base64')),
    newBlob: (bytes, contentType, name) => ({ getBytes: () => bytes, getContentType: () => contentType, getName: () => name, getSize: () => bytes.length }),
    getUuid: opts.getUuid || (() => {
      // RFC4122-ish random hex groups — must vary across the FULL string
      // (generateRuleId_ in RuleService.gs takes the first 8 hex chars
      // after stripping dashes, so a fixed literal prefix here would make
      // every "random" id collide).
      const hex = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
      return hex() + '-' + hex().slice(0, 4) + '-' + hex().slice(0, 4) + '-' + hex().slice(0, 4) + '-' + hex() + hex().slice(0, 4);
    }),
    formatDate: opts.formatDate || ((date, tz, fmt) => {
      // Minimal yyyy/MM/dd HH:mm formatter sufficient for tests (UTC-based,
      // timezone argument is accepted but ignored by this mock).
      const d = date instanceof Date ? date : new Date(date);
      const pad = (n) => String(n).padStart(2, '0');
      return d.getUTCFullYear() + '/' + pad(d.getUTCMonth() + 1) + '/' + pad(d.getUTCDate()) +
        ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
    })
  };
  const Session = {
    getScriptTimeZone: () => 'Asia/Tokyo',
    getEffectiveUser: () => ({ getEmail: () => (opts.userEmail || 'you@example.com') })
  };
  const CacheService = {
    getScriptCache: () => ({
      get: (k) => (Object.prototype.hasOwnProperty.call(env.cacheStore, k) ? env.cacheStore[k] : null),
      put: (k, v) => { env.cacheStore[k] = v; },
      remove: (k) => { delete env.cacheStore[k]; }
    })
  };
  const GmailApp = opts.gmailApp || makeGmailApp([]);
  const UrlFetchApp = makeUrlFetchApp(opts.slackHandler || defaultSlackHandler, fetchLog);
  const HtmlService = {
    createTemplateFromFile: () => ({
      evaluate: () => ({
        setTitle: () => ({
          addMetaTag: () => ({
            setXFrameOptionsMode: () => 'HTML_OUTPUT'
          })
        })
      })
    }),
    createHtmlOutputFromFile: (name) => ({ getContent: () => '<!-- ' + name + ' -->' }),
    XFrameOptionsMode: { DEFAULT: 'DEFAULT' }
  };
  const Logger = { log: () => {} };

  const sandbox = {
    console,
    PropertiesService, LockService, Utilities, Session, CacheService,
    ScriptApp, GmailApp, UrlFetchApp, HtmlService, Logger,
    Date, JSON, Object, Array, RegExp, String, Number, Boolean, Math, Promise, Error
  };
  vm.createContext(sandbox);
  vm.runInContext(opts.code || BUNDLE, sandbox, { filename: 'mailbridge-bundle-' + ownerLabel + '.js' });

  return { ctx: sandbox, env, fetchLog, ownerLabel };
}

module.exports = { loadGas, freshEnv, makeGmailApp, defaultSlackHandler, PER_VALUE_LIMIT_BYTES, TOTAL_LIMIT_BYTES };
