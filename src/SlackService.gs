// SlackService: the Notification Adapter's Slack implementation.
// (ARCHITECTURE.md §9) Core (Code.gs) only talks to this through Notifier,
// keeping the door open for future adapters (Discord, Teams, ...).

var SLACK_API_BASE_ = 'https://slack.com/api/';

function getSlackToken_() {
  return PropertiesService.getScriptProperties().getProperty('SLACK_BOT_TOKEN');
}

function slackRequest_(method, httpMethod, params, token) {
  var effectiveToken = token || getSlackToken_();
  if (!effectiveToken) return { ok: false, error: 'missing_token' };

  var url = SLACK_API_BASE_ + method;
  var options = {
    method: httpMethod,
    headers: { Authorization: 'Bearer ' + effectiveToken },
    muteHttpExceptions: true
  };

  if (httpMethod === 'get') {
    var query = Object.keys(params || {}).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
    }).join('&');
    if (query) url += '?' + query;
  } else {
    options.contentType = 'application/json; charset=utf-8';
    options.payload = JSON.stringify(params || {});
  }

  var response = UrlFetchApp.fetch(url, options);
  if (response.getResponseCode() === 429) {
    return { ok: false, error: 'rate_limited' };
  }
  try {
    return JSON.parse(response.getContentText());
  } catch (e) {
    return { ok: false, error: 'invalid_response' };
  }
}

// 'not_in_channel' gets a human-readable hint; other codes pass through as-is.
function buildSlackErrorMessage_(errorCode) {
  if (errorCode === 'not_in_channel') {
    return 'not_in_channel: Please invite the bot to the channel (/invite @bot).';
  }
  return errorCode || 'unknown_error';
}

var SlackService = {
  // token is optional; when omitted, the saved SLACK_BOT_TOKEN is used.
  // Used both for the stored-token health check and for validating a new
  // token before it is saved.
  testConnection: function (token) {
    var result = slackRequest_('auth.test', 'get', {}, token);
    if (!result.ok) {
      return { ok: false, error: result.error || 'unknown_error' };
    }
    return {
      ok: true,
      team: result.team,
      teamId: result.team_id,
      botName: result.user,
      botUserId: result.user_id
    };
  },

  // Fetch public channels separately so existing installations without the
  // optional groups:read scope continue to work.
  listChannels: function () {
    var channels = [];
    ['public_channel', 'private_channel'].forEach(function (type) {
      var cursor = '';
      do {
        var params = { types: type, exclude_archived: 'true', limit: '200' };
        if (cursor) params.cursor = cursor;
        var result = slackRequest_('conversations.list', 'get', params);
        if (!result.ok) {
          if (type === 'private_channel' && result.error === 'missing_scope') return;
          throw new Error(result.error || 'unknown_error');
        }
        (result.channels || []).forEach(function (c) {
          if (!channels.some(function (existing) { return existing.id === c.id; })) {
            channels.push({ id: c.id, name: c.name, isMember: !!c.is_member });
          }
        });
        cursor = result.response_metadata && result.response_metadata.next_cursor;
      } while (cursor);
    });
    return channels;
  },

  postMessage: function (channelId, text) {
    var result = slackRequest_('chat.postMessage', 'post', {
      channel: channelId,
      text: text,
      unfurl_links: false
    });
    if (!result.ok) {
      return { ok: false, error: buildSlackErrorMessage_(result.error) };
    }
    return { ok: true, ts: result.ts };
  }
};
