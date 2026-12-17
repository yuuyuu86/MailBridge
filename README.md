# MailBridge

> Gmailのラベルをトリガーに、任意のSlackチャンネルへ、自由なフォーマットでメール内容を自動通知できるGoogle Apps Script製Webアプリ。

**Gmail labels in. Slack messages out.**

MailBridge is a free, serverless bridge between Gmail and Slack. Label an
email in Gmail, and MailBridge posts it to the Slack channel of your
choice — in whatever format you define. No external server, no database,
no paid API. It runs entirely on Google Apps Script.

## Overview

The core idea is a simple pipeline, fully configurable from a web UI:

```
Gmail Label → Rule → Slack Channel → Message Template
```

There's no fixed notion of "inquiry," "sponsorship," or "support" built
into MailBridge — every category is something *you* define as a **Rule**.
A Rule says: "when a message has this Gmail label, post it to this Slack
channel, formatted like this." You can create as many Rules as you want,
enable/disable them individually, and edit everything (label, channel,
template, body length) at any time from the Web App.

MailBridge is organization-agnostic: support desks, sales teams, recruiters,
event organizers, schools, and side projects can all use it the same way —
see `examples/` for starting points.

## Features

- **Rule-based routing** — map any Gmail label to a public or accessible private Slack channel.
- **Free-form message templates** with variables like `{{from}}`,
  `{{subject}}`, `{{body}}`, and a direct Gmail link (see
  [Template Variables](#template-variables)).
- **Gmail search conditions** can be combined with a label or used alone.
  Search results are conversations, so other eligible messages in a matching
  conversation may also be forwarded.
- **Real-mail preview** shows the rendered message without posting it. It
  searches the last seven days and requires a valid rule and destination.
- **Retry from Logs** sends a failed message using the current rule after
  checking its delivery state. Retrying is limited to retained error logs.
- **Rule backup** in Settings exports JSON without the stored Slack token or
  delivery history. Imported rules are added disabled and use new IDs; check
  their destinations before enabling them.
- **Pick an existing Gmail label from a dropdown, or type a custom one.**
- **Per-rule control over how much of the email body is sent** — from 0
  (subject/sender only) up to 3000 characters.
- **Duplicate detection** — each email is tracked per-rule, with automatic retry if a Slack post fails.
  A crash after Slack accepts a post but before state is saved can cause a duplicate.
- **Dashboard, Logs, and Connections screens** for monitoring Gmail/Slack
  connectivity and recent activity, without ever logging email bodies or
  secrets.
- **No external services** beyond Gmail, Google Apps Script, and Slack —
  nothing to host, no database to run.

## Screenshots

_Screenshots are not available yet. This section is a placeholder and will
be filled in with images of the Dashboard, Rule editor, and Setup Wizard
once the Web UI is stable._

The worker searches a rolling seven-day window and up to 2,000 matching threads per rule. Messages outside those limits can be missed; monitor failures and capacity for high-volume mailboxes.

## Integration API

A custom application can read matching messages as JSON and create or send Gmail drafts and replies with attachments using the authenticated Apps Script API, without configuring Slack. See [Integration API](docs/INTEGRATION_API.md) for setup, examples, and search limits.

### Configure Gmail labels from your app

Your application can list the account's existing Gmail labels, let the user
choose one, and save or change its own retrieval settings through the API:

```js
import { MailBridgeClient } from './mailbridge-client.mjs';

const client = new MailBridgeClient(deploymentId, oauthAccessToken);
const labels = await client.listLabels(); // Show these in your app's UI.

await client.saveSettings('my_app', {
  gmailLabel: 'Support',
  searchQuery: '', // Optional Gmail search conditions.
  since: '2026-01-01T00:00:00Z'
});

const settings = await client.getSettings('my_app');
const { snapshotId } = await client.start('my_app');
```

`my_app` is a consumer ID: use a different ID for each application that needs
its own processed-message history. Changing settings invalidates the current
snapshot but keeps previously acknowledged message IDs. Use a new consumer ID
if the new settings need a separate history. Saving settings does not create or
apply Gmail labels; manage those in Gmail first.

The sample client is in [examples/integration](examples/integration/). API
execution requires a separate Apps Script API executable deployment and Google
OAuth; follow the [setup and paging guide](docs/INTEGRATION_API.md) before use.
Gmail search matches conversations, so a matching thread can include messages
that do not individually match the selected label or search conditions.

### Create and send a message with attachments

Create a draft, review its recipients and attachments, and send it after the
user confirms. Replies use `client.createReply(messageId, input)` with the same
attachment format; set `replyAll: true` to reply to everyone.

```js
import { readFile } from 'node:fs/promises';

const file = await readFile('./document.pdf');
const draft = await client.createDraft({
  to: 'person@example.com',
  subject: 'Document',
  body: 'Please see the attached document.',
  attachments: [{
    name: 'document.pdf',
    contentType: 'application/pdf',
    base64: file.toString('base64')
  }]
});

const review = await client.getDraft(draft.draftId);
// Display review and obtain explicit user confirmation before sending.
// await client.sendDraft(draft.draftId);
```

MailBridge accepts up to 10 attachments with a combined decoded size of 5 MiB.
Gmail and Apps Script quotas also apply. `sendDraft` sends the message; creating
or reading a draft does not. Do not log the base64 payload or OAuth token.

### Webhook delivery

In **Settings → Webhook notification**, enter your HTTPS endpoint, Gmail label,
and start date, then enable the Worker. Messages are delivered as JSON; by
default only IDs are included. Enable details and optionally the body when the
receiving application needs them. Delivery is at least once, so deduplicate by
message ID. Configure a signing secret so receivers can verify HMAC-SHA256
signatures; Settings also shows the last scan and error and can enable a separate
stalled-sync email alert. See
[webhook setup and payload](docs/INTEGRATION_API.md#webhook-notifications) and
[signature verification](docs/INTEGRATION_API.md#webhook-signature-and-health).

## Architecture

```
┌─────────┐   label   ┌──────────────────┐   HTTP   ┌───────────┐
│  Gmail   │ ───────▶ │ MailBridge Worker │ ───────▶ │ Slack API │
└─────────┘            │ (Apps Script)     │          └───────────┘
                        │  Rules + Template │
                        │  Engine            │
                        └──────────┬────────┘
                                   │ Script Properties
                                   ▼
                        Config / State / Logs / Status
```

- **Backend**: Google Apps Script (V8 runtime), no frameworks.
- **Frontend**: `HtmlService` + vanilla HTML/CSS/JS, no external CDN, no
  build step.
- **Storage**: Script Properties only (chunked for larger values) — no
  external database.
- A scheduled trigger (the "Worker") periodically scans each enabled
  Rule's Gmail label, renders the template, and posts to Slack.

For the full implementation contract (data shapes, module boundaries,
function signatures), see **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.
For the original product spec, see **[docs/SPEC.md](docs/SPEC.md)**.

## Requirements

- A Google account with Gmail (personal `@gmail.com` or Google Workspace).
- Permission to create/deploy an Apps Script project on that account.
- A Slack workspace where you can install a Slack App (or ask an admin to
  install one for you) and invite its bot into the channels you want to
  post to.
- Node.js and npm, if you want to use `clasp` from the command line
  (recommended). You can also manage the Apps Script project entirely from
  [script.google.com](https://script.google.com) without Node.js, by
  copy-pasting files, but `clasp` is much less error-prone.

## Quick Start

```
Clone → Create GAS Project → Deploy → Open MailBridge → Connect Slack → Create Rule → Test → Done
```

1. Clone this repository.
2. Create a Google Apps Script project and connect it with `clasp`
   ([Google Apps Script Setup](#google-apps-script-setup)).
3. Push the code and deploy it as a Web App
   ([Deploy Web App](#deploy-web-app)).
4. Open the deployed Web App URL — the Setup Wizard walks you through
   connecting Slack and creating your first Rule.
5. Use **Test Send** to confirm the Slack message looks right, then
   enable the Worker.

## Slack App Setup

MailBridge uses a **Slack App with a Bot Token**, not an Incoming Webhook —
this is what lets you change the destination channel freely from the Web
UI instead of baking a single channel into a webhook URL.

Private channels are supported when the app has `groups:read` and the bot has been invited to the channel. Existing installations without that scope continue to list public channels.

### 1. Create a Slack App

Go to <https://api.slack.com/apps> → **Create New App** → **From a
manifest** (recommended) or **From scratch**.

### 2. Bot Token Scopes

Add these OAuth scopes under **OAuth & Permissions → Scopes → Bot Token
Scopes**:

| Scope | Why |
| --- | --- |
| `chat:write` | Post messages to a channel |
| `channels:read` | List public channels for the Rule editor's channel dropdown |
| `groups:read` | Optional: list private channels accessible to the bot |

Optionally, also add:

| Scope | Why |
| --- | --- |
| `chat:write.public` | Lets the bot post to public channels **without being invited first**. Without this scope, you must invite the bot to each target channel manually (`/invite @MailBridge`). |

### 3. Install the app and invite the bot

Install the app to your workspace, then copy the **Bot User OAuth Token**
(starts with `xoxb-`). You'll paste this into MailBridge's Connections
screen — never into a file in this repository.

Invite the bot into every private channel, and into each public channel unless you added `chat:write.public`:

```
/invite @MailBridge
```

(See [Troubleshooting](#troubleshooting) for the `not_in_channel` error
if you forget this step.)

### App manifest example

You can paste this into **Create New App → From a manifest** (YAML). It
creates a Bot Token-only app with exactly the scopes MailBridge needs:

```yaml
display_information:
  name: MailBridge
  description: Forwards labeled Gmail messages to Slack channels.
features:
  bot_user:
    display_name: MailBridge
    always_online: false
oauth_config:
  scopes:
    bot:
      - chat:write
      - channels:read
      # Uncomment to list private channels after inviting the bot:
      # - groups:read
      # Uncomment if you don't want to manually /invite the bot to
      # every destination channel:
      # - chat:write.public
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

Equivalent JSON, if you prefer:

```json
{
  "display_information": {
    "name": "MailBridge",
    "description": "Forwards labeled Gmail messages to Slack channels."
  },
  "features": {
    "bot_user": {
      "display_name": "MailBridge",
      "always_online": false
    }
  },
  "oauth_config": {
    "scopes": {
      "bot": ["chat:write", "channels:read"]
    }
  },
  "settings": {
    "org_deploy_enabled": false,
    "socket_mode_enabled": false,
    "token_rotation_enabled": false
  }
}
```

## Google Apps Script Setup

MailBridge is deployed with [`clasp`](https://github.com/google/clasp)
v3, Google's official CLI for Apps Script. The commands below were
confirmed against `@google/clasp@3.4.1` (`npx --yes @google/clasp@3.4.1
--help` and each subcommand's `--help`).

> **Note on clasp versions:** clasp v3 renamed several commands from the
> long-lived v2 CLI — most importantly `create` → `create-script`
> (`create` still works as an alias) and the old `open --web` flag is now
> the standalone command `open-web-app`. If you have clasp v2 installed
> instead, run `clasp --help` to see which command names apply to your
> version.

### 1. Enable the Apps Script API

clasp needs the Apps Script API enabled on your Google account (this is a
per-account setting, separate from any individual project):

1. Go to <https://script.google.com/home/usersettings>.
2. Turn **Google Apps Script API** to **On**.

### 2. Install clasp

```bash
npm install -g @google/clasp
# or, without a global install:
npx @google/clasp --version
```

### 3. Log in

```bash
clasp login
```

This opens a browser window to authorize clasp against your Google
account (the same account you'll run MailBridge on).

### 4. Create (or connect) the Apps Script project

**Option A — create a brand-new project** with clasp v3's
`create-script` command (alias: `create`):

```bash
clasp create-script --type webapp --title "MailBridge" --rootDir .
```

This generates a `.clasp.json` with your new project's `scriptId`. Do
**not** commit this file — it's already covered by `.gitignore`. Use
`.clasp.json.example` as a template if you need to recreate it by hand:

```json
{
  "scriptId": "YOUR_SCRIPT_ID",
  "rootDir": "."
}
```

**Option B — connect to an existing Apps Script project**: copy
`.clasp.json.example` to `.clasp.json` and fill in the `scriptId` of the
project you created manually at <https://script.google.com>.

### 5. Push the code

```bash
clasp push
```

Only `appsscript.json`, `src/**`, and `web/**` are pushed — see
`.claspignore`. Everything else in this repository (docs, examples,
tests, README, etc.) stays local/on GitHub only. Run `clasp show-file-status`
(alias: `clasp status`) any time to see exactly which files would be
pushed.

### Alternative: set up without clasp

If you can't use clasp (for example, a Google Workspace for Education
account whose admin blocks third-party apps), build a 3-file bundle and
paste it into the Apps Script editor:

```bash
npm run bundle   # writes dist/Code.gs, dist/Index.html, dist/appsscript.json
```

1. Open <https://script.google.com> and create a **New project**.
2. Replace the contents of the default `Code.gs` with `dist/Code.gs`.
3. Add an HTML file named **`Index`** (**+ → HTML**) and replace its contents
   with `dist/Index.html`.
4. **Project Settings → Show "appsscript.json" manifest file in editor**,
   then replace `appsscript.json` with `dist/appsscript.json`.
5. Save, then continue with [Deploy Web App](#deploy-web-app) using
   **Deploy → New deployment** in the editor.

To update later, re-run `npm run bundle`, paste the files again, and use
**Deploy → Manage deployments → Edit → New version** so the URL stays the same.

## Deploy Web App

1. Create a deployment with clasp v3's `create-deployment` command
   (alias: `deploy`):
   ```bash
   clasp create-deployment
   ```
   If you'd rather use the browser, run `clasp open-script` to open the
   project in the Apps Script editor, then use **Deploy → New deployment
   → Web app** there instead. `clasp open-web-app` opens an already
   deployed Web App URL directly.
2. In the Apps Script editor (**Deploy → New deployment → Web app**),
   confirm:
   - **Execute as:** `Me` (matches `executeAs: USER_DEPLOYING` in this
     project's `appsscript.json`). MailBridge reads *your* Gmail and uses
     the Slack token stored in the project, so it must run as the
     deploying user.
   - **Who has access:** see the access-control note below — **this is
     the single most important setting to get right.**
3. Open the resulting Web App URL. On first visit, MailBridge shows the
   Setup Wizard (Welcome → Gmail check → Slack setup → first Rule →
   test → enable Worker → done).

### Web App access: read this before you deploy

MailBridge's Web App lets anyone who can open it view and change your
configuration — including your Slack destinations and (indirectly) your
Slack Bot Token. **It must never be reachable by "Anyone."**

- The default `webapp.access` is `MYSELF`, so only the deploying account
  can open the app. This works for both personal and Workspace accounts.
- Workspace administrators may choose `DOMAIN` if every account in the
  domain should have full control of this app, its Gmail access and Slack
  configuration. Domain access is not limited to a particular team.

- **Never set `access` to `"ANYONE"` or `"ANYONE_ANONYMOUS"`.** Doing so
  would let anyone on the internet view and edit your Rules and Slack
  configuration. MailBridge has no login screen of its own — Apps
  Script's access control *is* the access control.

## Create First Rule

Once the Setup Wizard confirms Gmail and Slack are connected:

1. Go to **Rules → + Add Rule**.
2. **Rule Name** — a label for your own reference (e.g. "Support
   inquiries"). Shown in the `{{ruleName}}` template variable.
3. **Gmail Label** — pick an existing label from the dropdown, or choose
   **Custom Label** and type one that doesn't exist yet (e.g.
   `Support/Inquiry`). MailBridge only looks at mail that already has this
   label — it does not apply labels for you except for marking messages as
   processed.
4. **Slack Channel** — pick a channel from the dropdown. Public channels require
   `channels:read`; private channels require `groups:read` and a bot invitation.
   Reinstall the Slack app after changing its scopes.
5. **Message Template** — edit the Slack message format using
   `{{variables}}` (see below). Use **Preview** to see a rendered sample,
   and **Test Send** to post a real test message to the selected channel
   (`🧪 MailBridge Test` with your rule name) before saving.
6. **Body Max Length** — how much of the email body to include (0 = don't
   send the body at all, up to 3000 characters). Longer bodies are
   truncated with a trailing `…`.
7. **Save**. The Rule starts enabled by default; toggle it off any time
   from the Rules list without deleting it.

Gmail searches and labels operate on conversations: when a conversation matches a label, eligible messages in that conversation can be forwarded.

MailBridge never sends mail that was received *before* the Rule was
created, and only looks back up to 7 days — so creating a Rule on a label
with years of old mail won't flood the channel.

## Template Variables

| Variable | Description |
| --- | --- |
| `{{ruleName}}` | The Rule's display name |
| `{{from}}` | Full sender header, e.g. `Jane Doe <jane@example.com>` |
| `{{fromName}}` | Sender's display name only (falls back to the email address if the sender has no display name) |
| `{{fromEmail}}` | Sender's email address only |
| `{{to}}` | Recipient header |
| `{{subject}}` | Email subject |
| `{{body}}` | Plain-text body, trimmed and truncated to the Rule's **Body Max Length** |
| `{{receivedAt}}` | Date received, formatted `yyyy/MM/dd HH:mm` in your configured timezone |
| `{{gmailLabel}}` | The Gmail label that matched this Rule |
| `{{attachmentCount}}` | Number of attachments on the message |
| `{{attachmentNames}}` | Comma-separated attachment file names |
| `{{gmailUrl}}` | Direct link to the message in Gmail — typically used as `<{{gmailUrl}}|Open in Gmail>` |

Unknown variables (e.g. a typo like `{{boddy}}`) are replaced with an
empty string, and a warning is recorded in the Logs screen rather than
failing the send.

**Slack escaping:** only the *value substituted in* for a variable is
HTML-escaped (`&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`) before being sent
to Slack. The Slack `mrkdwn` syntax you write in the template itself (like
`*bold*` or `<{{gmailUrl}}|Open in Gmail>`) is left intact — only email
content such as a sender name containing `<!channel>` gets neutralized, so
a malicious or careless email can't inject Slack mentions, links, or
formatting it didn't legitimately contain.

## Security

- **Slack Bot Token is stored only in Apps Script Script Properties**
  (`SLACK_BOT_TOKEN`), set via the Connections screen after it's verified
  with Slack's `auth.test`. It is never written to a file in this
  repository, never returned in full by any API call (the UI only ever
  shows a masked `xoxb-…` + last 4 characters), and never logged.
- **Nothing in this repository should ever contain real secrets.**
  `.gitignore` excludes `.clasp.json`, `.env*`, and other local-only files
  — double check `git status` before committing if you've been
  experimenting with tokens locally.
- **Logs never contain email bodies, attachments, tokens, or other
  credentials** — only metadata (timestamp, rule, message id, truncated
  subject, channel, result). If an error message happens to contain
  something that looks like a token (e.g. `xoxb-...`), it is masked before
  being logged.
- **The Web App's access control is your primary security boundary** —
  see [Web App access](#web-app-access-read-this-before-you-deploy) above.
  Treat Web App access the same way you'd treat admin access to your Slack
  workspace.
- All user-supplied and email-derived text rendered in the Web UI goes
  through explicit HTML-escaping (`textContent` / escape helpers) rather
  than raw `innerHTML`, to prevent a crafted email subject or body from
  injecting markup into the dashboard.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| Slack error `not_in_channel` | The bot hasn't been added to the destination channel and you haven't granted `chat:write.public`. Run `/invite @MailBridge` in that channel, or add the `chat:write.public` scope and reinstall the app. |
| Rule shows **Label Not Found** | The Gmail label the Rule points to was renamed or deleted. The Rule is not auto-deleted — edit it and pick (or re-create) the correct label. |
| Rule shows **Channel Not Found** | The Slack channel was renamed, archived, or deleted (MailBridge stores the Slack **channel ID**, not the name, so a rename alone shouldn't break this — but deletion/archival will). Edit the Rule and choose a new channel. |
| "Slack connection failed. Check Bot Token and permissions." | The stored token is invalid/revoked, or missing `channels:read`. Re-enter the token on the Connections screen. |
| Slack channel dropdown is empty or stale | Channel list is cached for 5 minutes. Use the Connections screen's refresh/force-reload option, or wait for the cache to expire. |
| Messages aren't being sent even though the Worker is "enabled" | Confirm a trigger actually exists (Apps Script editor → **Triggers**) — MailBridge keeps at most one `runWorker` time trigger and re-creates it when you change the polling interval, but if it was removed manually outside the app it won't come back on its own. Also check the Logs screen for ERROR entries, and remember the Worker only looks at mail received after the Rule's creation date, within the last 7 days. |
| Nothing happens after creating a Rule on a label with lots of old mail | By design — MailBridge ignores mail older than the Rule's creation time to avoid flooding Slack on first use. Send yourself a fresh test email with the label instead. |
| Hitting Apps Script or Slack rate limits / quotas on high mail volume | MailBridge is designed for small-to-medium volume (roughly a few to a few hundred emails/day per the spec). Very high volume may hit Google Apps Script's execution-time or trigger quotas, or Slack's API rate limits — exact current limits depend on your account type and should be checked against Google's and Slack's current documentation, as they change over time. |

## Examples

The `examples/` directory contains ready-to-read Rule sets in the shape
`{ "version": 1, "rules": [...] }`. They are examples rather than ready-to-import backups: they omit the
workspace-specific Slack channel IDs. Use them as references when creating
rules in the Web UI. Settings can import rule backups exported by MailBridge.

- **`examples/support.json`** — customer support routing.
- **`examples/sales.json`** — sales leads and key-account mail.
- **`examples/recruitment.json`** — recruiting/applicant routing.
- **`examples/event-inquiries.json`** — event organizers: exhibitor
  applications, sponsorship, press, and priority mail (body omitted).

Each rule includes a human-readable `description` field and a
`slackChannelName` (rather than a channel ID), since channel IDs are
environment-specific — you'll pick the actual destination channel when
you recreate the rule in your own Web UI.

## Development

```
src/        Apps Script backend (.gs) — see docs/ARCHITECTURE.md for module boundaries
web/        HtmlService frontend (.html)
examples/   Example rule sets (see Examples, above)
docs/       SPEC.md (product spec) and ARCHITECTURE.md (implementation contract)
tests/      node --test unit tests
```

```bash
npm run push     # clasp push — sync src/ and web/ to your Apps Script project
npm run deploy   # clasp push && clasp create-deployment — push and create a new deployment
npm test         # node --test tests/
```

See **[CONTRIBUTING.md](CONTRIBUTING.md)** for the full workflow, module
conventions, and PR expectations.

## Roadmap

Already decided to be **out of scope for v1**: AI-based classification or
summarization, Discord/Teams support, Slack-thread sync, replying to mail
from Slack, attachment forwarding, multiple Slack workspaces.

Candidates for later versions (not committed, see
[docs/SPEC.md](docs/SPEC.md) §116–§119 for the full list):

- Rule reordering
- Import example rules with interactive channel mapping
- Dark mode
- More detailed Logs
- Optional AI-assisted classification, as an opt-in add-on — never a
  required dependency

## Contributing

Contributions are welcome — see **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## License

MIT — see **[LICENSE](LICENSE)**.

Icons are from [Lucide](https://lucide.dev) (ISC License), inlined in
`web/Icons.html` with their license notice.
