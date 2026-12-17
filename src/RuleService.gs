// RuleService: Rule CRUD (ARCHITECTURE.md §3). Validation is pure (no GAS
// globals except Utilities.getUuid() for id generation, isolated below) so
// it can be exercised directly in tests.
//
// Review fix: every mutation now goes through ConfigService.update(), an
// atomic read-modify-write — the "not found" check and the mutation both
// happen against the freshest config inside one lock acquisition, so two
// concurrent writers (Worker + UI, or two UI tabs) can no longer clobber
// each other.

function generateRuleId_() {
  return 'rule_' + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
}

function findRuleIndex_(rules, id) {
  for (var i = 0; i < rules.length; i++) {
    if (rules[i].id === id) return i;
  }
  return -1;
}

// Pure: throws Error with a UI-displayable English message on failure.
function validateRuleInput_(data) {
  var errors = [];

  if (!data || typeof data.name !== 'string' || data.name.length < 1 || data.name.length > 100) {
    errors.push('Rule name is required and must be 1-100 characters.');
  }
  if (!data || typeof data.gmailLabel !== 'string' || data.gmailLabel.length > 225 || (!data.gmailLabel.trim() && !(typeof data.searchQuery === 'string' && data.searchQuery.trim()))) {
    errors.push('Gmail label or search query is required; label must be at most 225 characters.');
  }
  if (data && data.searchQuery != null && (typeof data.searchQuery !== 'string' || data.searchQuery.length > 1000)) {
    errors.push('Search query must be at most 1000 characters.');
  }
  if (!data || typeof data.slackChannelId !== 'string' || !/^[CG][A-Z0-9]+$/.test(data.slackChannelId)) {
    errors.push('A valid Slack channel is required.');
  }
  if (!data || typeof data.template !== 'string' || data.template.length < 1 || data.template.length > 3000) {
    errors.push('Template is required and must be 1-3000 characters.');
  } else {
    var validation = TemplateService.validate(data.template);
    if (!validation.valid) {
      errors.push('Template contains unknown variables: ' + validation.unknownVariables.join(', ') + '.');
    }
  }
  var bodyMaxLength = data ? data.bodyMaxLength : undefined;
  if (typeof bodyMaxLength !== 'number' || isNaN(bodyMaxLength) || bodyMaxLength < 0 || bodyMaxLength > 3000 || Math.floor(bodyMaxLength) !== bodyMaxLength) {
    errors.push('Body max length must be an integer between 0 and 3000.');
  }

  if (errors.length > 0) throw new Error(errors.join(' '));
}

function buildRuleFromInput_(id, data, existing) {
  var now = new Date().toISOString();
  return {
    id: id,
    name: data.name,
    enabled: typeof data.enabled === 'boolean' ? data.enabled : (existing ? existing.enabled : true),
    gmailLabel: data.gmailLabel,
    searchQuery: data.searchQuery || '',
    slackChannelId: data.slackChannelId,
    slackChannelName: data.slackChannelName || '',
    template: data.template,
    bodyMaxLength: data.bodyMaxLength,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now
  };
}

var RuleService = {
  list: function () {
    return ConfigService.load().rules;
  },

  get: function (id) {
    var rules = RuleService.list();
    var index = findRuleIndex_(rules, id);
    return index === -1 ? null : rules[index];
  },

  create: function (data) {
    validateRuleInput_(data);
    var created = null;
    ConfigService.update(function (config) {
      created = buildRuleFromInput_(generateRuleId_(), data, null);
      config.rules.push(created);
      return config;
    });
    return created;
  },

  update: function (id, data) {
    validateRuleInput_(data);
    var updated = null;
    ConfigService.update(function (config) {
      var index = findRuleIndex_(config.rules, id);
      if (index === -1) throw new Error('Rule not found.');
      updated = buildRuleFromInput_(id, data, config.rules[index]);
      config.rules[index] = updated;
      return config;
    });
    return updated;
  },

  remove: function (id) {
    ConfigService.update(function (config) {
      var index = findRuleIndex_(config.rules, id);
      if (index === -1) throw new Error('Rule not found.');
      config.rules.splice(index, 1);
      return config;
    });
  },

  duplicate: function (id) {
    var copy = null;
    ConfigService.update(function (config) {
      var index = findRuleIndex_(config.rules, id);
      if (index === -1) throw new Error('Rule not found.');
      var original = config.rules[index];
      var now = new Date().toISOString();
      copy = {
        id: generateRuleId_(),
        name: original.name + ' (copy)',
        enabled: false,
        gmailLabel: original.gmailLabel,
        searchQuery: original.searchQuery || '',
        slackChannelId: original.slackChannelId,
        slackChannelName: original.slackChannelName,
        template: original.template,
        bodyMaxLength: original.bodyMaxLength,
        createdAt: now,
        updatedAt: now
      };
      config.rules.push(copy);
      return config;
    });
    return copy;
  },

  setEnabled: function (id, enabled) {
    var updated = null;
    ConfigService.update(function (config) {
      var index = findRuleIndex_(config.rules, id);
      if (index === -1) throw new Error('Rule not found.');
      config.rules[index].enabled = !!enabled;
      config.rules[index].updatedAt = new Date().toISOString();
      updated = config.rules[index];
      return config;
    });
    return updated;
  }
};
