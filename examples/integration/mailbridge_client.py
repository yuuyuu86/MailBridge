"""Standard-library client. Obtain an OAuth access token separately."""
import json
from urllib.parse import quote
from urllib.request import Request, urlopen


class MailBridgeClient:
    def __init__(self, deployment_id, access_token):
        self.endpoint = 'https://script.googleapis.com/v1/scripts/' + quote(deployment_id, safe='') + ':run'
        self.access_token = access_token

    def call(self, function, *parameters):
        body = json.dumps({'function': function, 'parameters': parameters}).encode('utf-8')
        request = Request(self.endpoint, data=body, headers={
            'Authorization': 'Bearer ' + self.access_token,
            'Content-Type': 'application/json',
        }, method='POST')
        with urlopen(request, timeout=360) as response:
            payload = json.load(response)
        if 'error' in payload:
            raise RuntimeError(payload['error'].get('message', 'Script error'))
        return payload['response']['result']

    def start(self, consumer_id, options=None):
        return self.call('startIntegrationSnapshot', consumer_id, options)

    def list_labels(self):
        return self.call('getGmailLabels')

    def get_settings(self, consumer_id):
        return self.call('getIntegrationConsumerSettings', consumer_id)

    def save_settings(self, consumer_id, options):
        return self.call('saveIntegrationConsumerSettings', consumer_id, options)

    def page(self, consumer_id, snapshot_id, options=None):
        return self.call('getIntegrationSnapshotPage', consumer_id, snapshot_id, options or {})

    def acknowledge(self, consumer_id, snapshot_id, ids):
        return self.call('acknowledgeIntegrationMessages', consumer_id, snapshot_id, ids)

    def attachment(self, message_id, index):
        return self.call('getIntegrationAttachment', message_id, index)

    def get_message(self, message_id):
        return self.call('getIntegrationMessage', message_id)

    def create_draft(self, data):
        return self.call('createIntegrationDraft', data)

    def create_reply(self, message_id, data):
        return self.call('createIntegrationReplyDraft', message_id, data)

    def get_draft(self, draft_id):
        return self.call('getIntegrationDraft', draft_id)

    def send_draft(self, draft_id):
        return self.call('sendIntegrationDraft', draft_id, True)
