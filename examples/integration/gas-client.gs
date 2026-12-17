// ACCESS_TOKEN must be a user OAuth token with all MailBridge scopes; see docs.
function callMailBridge(deploymentId, accessToken, functionName, parameters) {
  var response = UrlFetchApp.fetch('https://script.googleapis.com/v1/scripts/' + encodeURIComponent(deploymentId) + ':run', {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + accessToken },
    payload: JSON.stringify({ function: functionName, parameters: parameters }),
    muteHttpExceptions: true
  });
  var data = JSON.parse(response.getContentText());
  if (data.error) throw new Error(data.error.message || 'MailBridge request failed');
  return data.response.result;
}
