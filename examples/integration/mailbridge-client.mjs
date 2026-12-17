// Node.js 18+. Supply an OAuth access token from your Google OAuth flow.
export class MailBridgeClient {
  constructor(deploymentId, accessToken) {
    this.endpoint = `https://script.googleapis.com/v1/scripts/${encodeURIComponent(deploymentId)}:run`;
    this.accessToken = accessToken;
  }
  async call(name, ...parameters) {
    const response = await fetch(this.endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${this.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ function: name, parameters })
    });
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error?.message || `HTTP ${response.status}`);
    if (!data.response || !Object.hasOwn(data.response, 'result')) throw new Error('No script result');
    return data.response.result;
  }
  start(consumerId, options) { return this.call('startIntegrationSnapshot', consumerId, options); }
  listLabels() { return this.call('getGmailLabels'); }
  getSettings(consumerId) { return this.call('getIntegrationConsumerSettings', consumerId); }
  saveSettings(consumerId, options) { return this.call('saveIntegrationConsumerSettings', consumerId, options); }
  page(consumerId, snapshotId, options = {}) { return this.call('getIntegrationSnapshotPage', consumerId, snapshotId, options); }
  acknowledge(consumerId, snapshotId, ids) { return this.call('acknowledgeIntegrationMessages', consumerId, snapshotId, ids); }
  attachment(messageId, index) { return this.call('getIntegrationAttachment', messageId, index); }
  getMessage(messageId) { return this.call('getIntegrationMessage', messageId); }
  createDraft(input) { return this.call('createIntegrationDraft', input); }
  createReply(messageId, input) { return this.call('createIntegrationReplyDraft', messageId, input); }
  getDraft(draftId) { return this.call('getIntegrationDraft', draftId); }
  sendDraft(draftId) { return this.call('sendIntegrationDraft', draftId, true); }
}
