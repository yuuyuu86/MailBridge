// GmailService: label listing, message search, From-header parsing.
// (ARCHITECTURE.md §10)

// Pure: parses a raw "From" header into { fromName, fromEmail }.
// Handles: `"Jane Doe" <a@b>`, `Jane Doe <a@b>`, and bare `a@b`.
function parseFromHeader_(raw) {
  var str = String(raw || '').trim();
  if (!str) return { fromName: '', fromEmail: '' };
  var match = str.match(/^(.*)<([^>]+)>\s*$/);
  if (!match) return { fromName: '', fromEmail: str };
  var name = match[1].trim().replace(/^"(.*)"$/, '$1').trim();
  var email = match[2].trim();
  return { fromName: name, fromEmail: email };
}

// Pure: builds the Gmail search query for a rule.
// `in:anywhere` includes archived mail; the label's own quotes are escaped.
function buildGmailSearchQuery_(label, sinceDate, searchQuery) {
  var escapedLabel = String(label || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  var epochSeconds = Math.floor(sinceDate.getTime() / 1000);
  return (label ? 'label:"' + escapedLabel + '" ' : '') +
    (searchQuery ? '(' + searchQuery + ') ' : '') + 'after:' + epochSeconds + ' in:anywhere';
}

function gmailMessageToMailInfo_(message) {
  var parsed = parseFromHeader_(message.getFrom());
  var attachments = message.getAttachments({ includeInlineImages: false, includeAttachments: true });
  return {
    id: message.getId(),
    threadId: message.getThread().getId(),
    from: message.getFrom(),
    fromName: parsed.fromName,
    fromEmail: parsed.fromEmail,
    to: message.getTo(),
    subject: message.getSubject(),
    plainBody: message.getPlainBody(),
    date: message.getDate(),
    attachmentCount: attachments.length,
    attachmentNames: attachments.map(function (attachment) { return attachment.getName(); }).join(', '),
    attachmentNameList: attachments.map(function (attachment) { return attachment.getName(); })
  };
}

var GMAIL_SEARCH_PAGE_SIZE_ = 100;
var GMAIL_SEARCH_MAX_THREADS_ = 2000; // safety ceiling only; the query itself is already date-bounded

// Review fix: GmailApp.search(query, start, max) returns threads
// newest-first. A single capped call (e.g. max=500) would silently DROP
// the older threads inside the window whenever more than `max` threads
// match — exactly backwards from what the Worker needs (oldest-first,
// nothing missed). Paginating collects every thread inside the
// already-date-bounded query instead of truncating by recency.
function searchAllGmailThreads_(query, statsOut) {
  var threads = [];
  var start = 0;
  while (threads.length < GMAIL_SEARCH_MAX_THREADS_) {
    var page = GmailApp.search(query, start, GMAIL_SEARCH_PAGE_SIZE_);
    if (!page || page.length === 0) break;
    threads = threads.concat(page);
    if (page.length < GMAIL_SEARCH_PAGE_SIZE_) break;
    start += GMAIL_SEARCH_PAGE_SIZE_;
  }
  if (statsOut) statsOut.threadLimitReached = threads.length >= GMAIL_SEARCH_MAX_THREADS_;
  return threads;
}

var GmailService = {
  listLabels: function () {
    var names = GmailApp.getUserLabels().map(function (l) { return l.getName(); });
    names.sort();
    return names;
  },

  labelExists: function (name) {
    return GmailApp.getUserLabelByName(name) !== null;
  },

  // Returns up to `limit` MailInfo, oldest first, excluding any message for
  // which isProcessedFn(messageId) returns true.
  //
  // Review fix: the exclusion MUST happen before `limit` is applied. The
  // previous implementation sorted+capped first and checked "already
  // processed" afterwards, so once a label accumulated more already-
  // processed mail than `limit` within the search window, new mail could
  // never reach the front of the capped batch and would never be sent.
  //
  // `statsOut`, if given, receives { skippedCount } — how many candidates
  // in the window were excluded — purely for Worker stats reporting.
  findMessages: function (label, sinceDate, limit, isProcessedFn, statsOut, searchQuery) {
    var query = buildGmailSearchQuery_(label, sinceDate, searchQuery);
    var threads = searchAllGmailThreads_(query, statsOut);

    var candidates = [];
    threads.forEach(function (thread) {
      thread.getMessages().forEach(function (message) {
        if (message.getDate().getTime() >= sinceDate.getTime()) {
          candidates.push(message);
        }
      });
    });
    candidates.sort(function (a, b) { return a.getDate().getTime() - b.getDate().getTime(); });

    var results = [];
    var skippedCount = 0;
    for (var i = 0; i < candidates.length; i++) {
      var message = candidates[i];
      if (typeof isProcessedFn === 'function' && isProcessedFn(message.getId())) {
        skippedCount++;
        continue;
      }
      if (limit && results.length >= limit) break;
      results.push(gmailMessageToMailInfo_(message));
    }
    if (statsOut) statsOut.skippedCount = skippedCount;
    return results;
  },

  ensureLabel: function (name) {
    var label = GmailApp.getUserLabelByName(name);
    if (!label) label = GmailApp.createLabel(name);
    return label;
  },

  addLabelToThread: function (threadId, labelName) {
    var label = GmailService.ensureLabel(labelName);
    var thread = GmailApp.getThreadById(threadId);
    if (thread) thread.addLabel(label);
  },

  getProfileEmail: function () {
    return Session.getEffectiveUser().getEmail();
  }
};
