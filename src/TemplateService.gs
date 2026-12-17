// TemplateService: template variable rendering/validation.
// (ARCHITECTURE.md §8) Everything here is pure JS — no GAS globals — so it
// is directly unit-testable under Node's vm.

var TEMPLATE_VAR_PATTERN_ = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

// Pure: Slack mrkdwn escaping, applied to variable VALUES only (never to the
// template's own literal syntax) so `<{{gmailUrl}}|Open>` keeps working
// while mail-sourced content like `<!channel>` is neutralized (SPEC §88).
function escapeSlackValue_(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Pure: normalize line endings and trim.
function normalizeBody_(rawBody) {
  return String(rawBody || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

// Pure: normalize + truncate to maxLength, appending "…" when cut.
// maxLength <= 0 (or not a number) means "no body at all".
function truncateBody_(rawBody, maxLength) {
  if (typeof maxLength !== 'number' || maxLength <= 0) return '';
  var normalized = normalizeBody_(rawBody);
  if (normalized.length <= maxLength) return normalized;
  return normalized.slice(0, maxLength) + '…';
}

// Pure: applies body length handling to vars.body before substitution.
function prepareTemplateVars_(vars, opts) {
  var result = {};
  for (var k in vars) result[k] = vars[k];
  if (Object.prototype.hasOwnProperty.call(result, 'body')) {
    var hasMax = opts && typeof opts.bodyMaxLength === 'number';
    result.body = hasMax ? truncateBody_(result.body, opts.bodyMaxLength) : normalizeBody_(result.body);
  }
  return result;
}

// Pure: single-pass replace. Unknown variables become '' and are reported
// in `warnings`; replacement output is never re-scanned (SPEC §88 injection
// guard — a value containing "{{x}}" is not expanded again).
function renderTemplate_(template, vars, opts) {
  var prepared = prepareTemplateVars_(vars || {}, opts || {});
  var warnings = [];
  var text = String(template || '').replace(TEMPLATE_VAR_PATTERN_, function (match, name) {
    if (Object.prototype.hasOwnProperty.call(prepared, name)) {
      var value = prepared[name];
      return escapeSlackValue_(value === null || value === undefined ? '' : value);
    }
    warnings.push(name);
    return '';
  });
  return { text: text, warnings: warnings };
}

// Pure: validates template length and unknown variables.
// Unlike render()'s silent-empty behavior, unknown variables here make the
// template invalid — used at Rule save time (ARCHITECTURE.md §3).
function validateTemplate_(template, knownVariables) {
  var errors = [];
  if (typeof template !== 'string' || template.length < 1) {
    errors.push('Template is required.');
  } else if (template.length > 3000) {
    errors.push('Template must be 3000 characters or fewer.');
  }

  var knownNames = {};
  (knownVariables || []).forEach(function (v) { knownNames[v.name] = true; });

  var unknownVariables = [];
  var seen = {};
  var re = new RegExp(TEMPLATE_VAR_PATTERN_.source, 'g');
  var match;
  while ((match = re.exec(String(template || ''))) !== null) {
    var name = match[1];
    if (!knownNames[name] && !seen[name]) {
      unknownVariables.push(name);
      seen[name] = true;
    }
  }
  if (unknownVariables.length > 0) {
    errors.push('Unknown variables: ' + unknownVariables.join(', ') + '.');
  }

  return { valid: errors.length === 0, unknownVariables: unknownVariables, errors: errors };
}

// Pure: fixed, organization-neutral sample data for Preview.
function buildSampleVars_(ruleName) {
  return {
    ruleName: ruleName || 'Sample Rule',
    from: 'Jane Doe <jane@example.com>',
    fromName: 'Jane Doe',
    fromEmail: 'jane@example.com',
    to: 'support@example.com',
    subject: 'Question about your product',
    body: 'Hi, I have a question about your product.\nCould you tell me more about pricing?',
    receivedAt: '2026/10/09 12:00',
    gmailLabel: 'Support',
    attachmentCount: '0',
    attachmentNames: 'document.pdf',
    gmailUrl: 'https://mail.google.com/mail/u/0/#all/sample123'
  };
}

var TemplateService = {
  VARIABLES: [
    { name: 'ruleName', description: 'The rule name', sample: 'Support' },
    { name: 'from', description: 'Full From header', sample: 'Jane Doe <jane@example.com>' },
    { name: 'fromName', description: 'Sender display name (falls back to the email address)', sample: 'Jane Doe' },
    { name: 'fromEmail', description: 'Sender email address', sample: 'jane@example.com' },
    { name: 'to', description: 'To header', sample: 'support@example.com' },
    { name: 'subject', description: 'Email subject', sample: 'Question about your product' },
    { name: 'body', description: 'Plain-text body, trimmed to Body Max Length', sample: 'Hi, I have a question about your product.' },
    { name: 'receivedAt', description: 'Date received, formatted in the project timezone', sample: '2026/10/09 12:00' },
    { name: 'gmailLabel', description: 'Gmail label that matched this rule', sample: 'Support' },
    { name: 'attachmentCount', description: 'Number of attachments', sample: '0' },
    { name: 'attachmentNames', description: 'Attachment file names', sample: 'document.pdf' },
    { name: 'gmailUrl', description: 'Link to open the mail in Gmail', sample: 'https://mail.google.com/mail/u/0/#all/sample123' }
  ],

  DEFAULT_TEMPLATE: '📩 *{{ruleName}}*\n\n*From*\n{{from}}\n\n*Subject*\n{{subject}}\n\n{{body}}\n\n<{{gmailUrl}}|Open in Gmail>',

  render: function (template, vars, opts) {
    return renderTemplate_(template, vars, opts);
  },

  validate: function (template) {
    return validateTemplate_(template, TemplateService.VARIABLES);
  },

  sampleVars: function (ruleName) {
    return buildSampleVars_(ruleName);
  }
};
