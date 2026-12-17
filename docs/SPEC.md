# MailBridge

# MailBridge 仕様書

## 1. プロジェクト概要

### 1.1 プロジェクト名

**MailBridge**

### 1.2 一文で表すと

> Gmailのラベルをトリガーに、任意のSlackチャンネルへ、自由なフォーマットでメール内容を自動通知できるGoogle Apps Script製Webアプリ。

---

# 2. 目的

MailBridgeは、メールで届く重要な情報をSlackへ自動転送し、チームで確認しやすくすることを目的とする。

例えば以下の用途を想定する。

- イベントへの出展依頼
- スポンサー・協賛依頼
- 取材依頼
- 採用応募
- カスタマーサポート
- 営業問い合わせ
- 重要顧客からのメール
- 学校・団体への問い合わせ
- 個人開発サービスへの問い合わせ

特定の組織やイベントには依存しない。

HanabiではMailBridgeの1利用例として使用する。

---

# 3. 基本コンセプト

MailBridgeの中心概念は、

```
Gmail Label
↓
Rule
↓
Slack Channel
↓
Message Template
```

である。

固定された「出展」「協賛」「広報」などのカテゴリ概念は持たない。

すべてユーザー自身が **Rule** として設定する。

---

# 4. 設計思想

MailBridgeでは以下を重視する。

1. 無料で運用できる
2. Google Apps Scriptだけで動作する
3. 外部サーバー不要
4. データベース不要
5. AI API不要
6. GitHubで公開可能
7. プログラミング知識が少なくても設定可能
8. Web UIから設定変更可能
9. Gmailラベル名を自由に変更可能
10. Slack送信先を自由に変更可能
11. Slackへの投稿内容を自由に変更可能
12. Ruleを複数登録可能
13. 将来的にSlack以外にも対応できる構造にする

---

# 5. システム全体像

```
```mermaid
flowchart LR
    Gmail["📩 Gmail"]
    Labels["🏷️ Gmail Labels"]
    Worker["⚙️ MailBridge Worker"]
    Rules["📋 Rules"]
    Template["📝 Template Engine"]
    SlackAPI["🔗 Slack API"]
    Slack["💬 Slack"]

    Gmail --> Labels
    Labels --> Worker

    Rules --> Worker
    Worker --> Template
    Template --> SlackAPI
    SlackAPI --> Slack
```
```

設定はGAS Web Appから行う。

```
```mermaid
flowchart TD
    User["👤 User"]
    WebApp["🌐 MailBridge Web App"]
    Config["⚙️ Configuration"]
    Store["Google Apps Script Properties"]

    User --> WebApp
    WebApp --> Config
    Config --> Store
```
```

---

# 6. 技術構成

## Backend

Google Apps Script

## Frontend

HTML Service

使用技術：

```
HTML
CSS
Vanilla JavaScript
Google Apps Script HTMLService
```

初期版ではReact等のフレームワークは使用しない。

理由：

- ビルド環境不要
- claspだけで管理可能
- GASへそのままデプロイ可能
- OSS利用者が導入しやすい

---

# 7. 外部サービス

使用するサービス：

```
Gmail
Google Apps Script
Slack
```

MVPでは使用しないもの：

```
Firebase
Supabase
Cloud Run
AWS
OpenAI API
Gemini API
外部DB
```

---

# 8. 利用料金

MailBridge本体として有料APIは使用しない。

基本構成：

```
```mermaid
flowchart LR
    Gmail["Gmail"]
    --> GAS["Google Apps Script"]
    --> Slack["Slack"]

    GAS --> Cost["追加API費用 0円"]
```
```

ただし、

- Google Apps Scriptの利用上限
- Gmail API関連の制限
- Slackプランによる制限

についてはユーザーの利用環境によって異なるため **要確認**。

---

# 9. Rule

MailBridgeにおける最重要データ。

1つのRuleは、

```
どのGmailラベルのメールを
↓
どのSlackチャンネルへ
↓
どのような文章で送るか
```

を表す。

---

# 10. Ruleデータ構造

例：

```
{
  "id": "rule_01",
  "name": "出展依頼",
  "enabled": true,

  "gmailLabel": "Hanabi/出展依頼",

  "slackChannelId": "C0123456789",
  "slackChannelName": "external-inquiry",

  "template": "📩 *{{ruleName}}*\n\n*From*\n{{from}}\n\n*Subject*\n{{subject}}\n\n{{body}}\n\n<{{gmailUrl}}|Gmailで開く>",

  "bodyMaxLength": 500
}
```

---

# 11. Rule設定項目

各Ruleは以下を持つ。


| 項目            | 内容          |
| ------------- | ----------- |
| ID            | Rule固有ID    |
| Rule名         | 管理画面上の名称    |
| 有効/無効         | Ruleを一時停止可能 |
| Gmail Label   | 監視対象        |
| Slack Channel | 送信先         |
| Template      | Slack投稿内容   |
| 本文最大文字数       | 本文の切り取り     |
| 作成日時          | Rule作成日時    |
| 更新日時          | 最終更新日時      |


---

# 12. Rule追加

ユーザーはWeb UIから自由にRuleを追加できる。

```
＋ Add Rule
```

追加後、

```
Rule name
Gmail Label
Slack Channel
Template
Body Length
```

を設定する。

---

# 13. Rule複製

既存Ruleをコピーできる。

用途：

```
出展依頼 → #event
協賛依頼 → #sponsor
```

のような類似設定を簡単に作成する。

---

# 14. Rule削除

Ruleを削除できる。

削除時は確認ダイアログを表示する。

```
このRuleを削除しますか？
```

---

# 15. Rule ON / OFF

Ruleごとに有効・無効を切り替えられる。

```
Enabled
ON / OFF
```

OFF状態のRuleはメール検索対象から除外する。

---

# 16. Rule一覧画面

イメージ：

```
┌───────────────────────────────────────────────┐
│ MailBridge                                    │
├───────────────────────────────────────────────┤
│ Rules                              [+ Add Rule]│
│                                               │
│ ● 出展依頼                                    │
│ Gmail: Hanabi/出展依頼                        │
│ Slack: #external-inquiry                      │
│                              [Edit] [Duplicate]│
│                                               │
│ ● 協賛                                        │
│ Gmail: Hanabi/協賛                            │
│ Slack: #sponsor                               │
│                              [Edit] [Duplicate]│
│                                               │
│ ○ Media [Disabled]                            │
│ Gmail: Hanabi/Media                           │
│ Slack: #pr                                    │
│                              [Edit] [Duplicate]│
└───────────────────────────────────────────────┘
```

---

# 17. Rule編集画面

```
┌───────────────────────────────────────────────┐
│ Edit Rule                                     │
├───────────────────────────────────────────────┤
│                                               │
│ Rule Name                                     │
│ [ 出展依頼                                  ] │
│                                               │
│ Enabled                                       │
│ [ ON ]                                        │
│                                               │
│ Gmail Label                                   │
│ [ Hanabi/出展依頼                         ▼ ] │
│                                               │
│ Slack Channel                                 │
│ [ #external-inquiry                       ▼ ] │
│                                               │
│ Body Max Length                               │
│ [ 500                                       ] │
│                                               │
│ Message Template                              │
│ ┌───────────────────────────────────────────┐ │
│ │ 📩 *{{ruleName}}*                        │ │
│ │                                           │ │
│ │ {{from}}                                  │ │
│ │ {{subject}}                               │ │
│ │ {{body}}                                  │ │
│ │                                           │ │
│ │ <{{gmailUrl}}|Open Gmail>                 │ │
│ └───────────────────────────────────────────┘ │
│                                               │
│ [Preview] [Test Send]              [Save]     │
└───────────────────────────────────────────────┘
```

---

# 18. Gmail Label選択

ユーザーにラベル名を手入力させるだけではなく、

Gmailから現在存在しているLabel一覧を取得する。

```
```mermaid
flowchart LR
    UI["Web UI"]
    --> GAS["GAS"]

    GAS --> Gmail["Gmail"]
    Gmail --> Labels["Label List"]

    Labels --> UI
```
```

Web UIではプルダウン表示する。

例：

```
Hanabi/出展依頼
Hanabi/協賛
Hanabi/広報
Important
Support
Sales
```

---

# 19. Label手入力

一覧に存在しないLabel名を指定したいケースも考慮する。

そのため、

```
Select Existing Label
```

に加えて、

```
Custom Label
```

を選択可能にする。

**要確認**

MVPでCustom Labelを入れるか、既存Label選択だけにするかは実装時に決定する。

推奨は両対応。

---

# 20. Slack接続

MailBridgeではSlack Incoming Webhookではなく、

**Slack App / Bot Token**

を使用する。

理由：

ユーザーがWeb UIからSlack Channelを自由に変更できるようにするため。

---

# 21. Slack Bot Token

Slack Bot Tokenは公開設定とは分離する。

保存先：

```
Apps Script Script Properties
```

キー：

```
SLACK_BOT_TOKEN
```

GitHubには絶対に保存しない。

---

# 22. Slack Channel一覧

Slack APIからChannel一覧を取得する。

Web UIではプルダウン表示する。

例：

```
#general
#support
#sales
#external-inquiry
#pr
```

内部ではChannel Nameではなく、

```
Slack Channel ID
```

を保存する。

例：

```
C0123456789
```

理由：

チャンネル名が変更されても送信先を維持できるため。

---

# 23. Slack Channel情報

Ruleでは以下を保存する。

```
{
  "slackChannelId": "C0123456789",
  "slackChannelName": "external-inquiry"
}
```

Channel IDが実際の送信先。

Channel NameはWeb UI表示用。

---

# 24. Slack権限

必要なSlack App権限については導入時のSlack API仕様を確認する。

想定：

```
メッセージ投稿
チャンネル一覧取得
```

プライベートチャンネルを対象とする場合は追加権限が必要になる可能性がある。

**要確認**

---

# 25. Message Template

Slackへ送る文章はRuleごとに自由に設定できる。

例：

```
📩 *{{ruleName}}*

*From*
{{from}}

*Subject*
{{subject}}

{{body}}

<{{gmailUrl}}|Open Gmail>
```

---

# 26. Template Variables

MVPで以下を利用可能とする。

```
{{ruleName}}

{{from}}
{{fromName}}
{{fromEmail}}

{{to}}

{{subject}}

{{body}}

{{receivedAt}}

{{gmailLabel}}

{{attachmentCount}}

{{gmailUrl}}
```

---

# 27. Variable詳細

## {{ruleName}}

Rule名。

```
出展依頼
```

---

## {{from}}

メールFrom全体。

```
山田太郎 <example@example.com>
```

---

## {{fromName}}

```
山田太郎
```

---

## {{fromEmail}}

```
example@example.com
```

---

## {{subject}}

メール件名。

---

## {{body}}

メール本文。

bodyMaxLengthに従って切り取る。

---

## {{receivedAt}}

受信日時。

---

## {{gmailLabel}}

対象となったGmail Label。

---

## {{attachmentCount}}

添付ファイル数。

---

## {{gmailUrl}}

Gmailでメールを開くためのURL。

---

# 28. Template Preview

テンプレート編集画面に、

```
Preview
```

ボタンを配置する。

サンプルデータを使用して実際のSlack投稿イメージを表示する。

```
📩 出展依頼

From
山田太郎 <example@example.com>

Subject
イベント出展について

イベントへの出展を検討しています。
詳細について教えてください。

Open Gmail
```

---

# 29. Test Send

Rule設定画面から、

```
Test Send
```

を実行できる。

指定されたSlack Channelへテストメッセージを送信する。

例：

```
🧪 MailBridge Test

Rule
出展依頼

MailBridge connection test successful.
```

---

# 30. メール検出

Google Apps ScriptのTime-driven Triggerを使用する。

デフォルト：

```
5分間隔
```

---

# 31. 実行フロー

```
```mermaid
flowchart TD
    Start["Worker Start"]

    Start --> Rules["Load Enabled Rules"]

    Rules --> Loop["Each Rule"]

    Loop --> Gmail["Search Gmail Label"]

    Gmail --> Messages["Find Unprocessed Messages"]

    Messages --> Render["Render Template"]

    Render --> Send["Send Slack"]

    Send --> Result{"Success?"}

    Result -->|Yes| Mark["Mark Processed"]
    Result -->|No| Error["Log Error"]

    Mark --> Next["Next Mail"]
    Error --> Next
```
```

---

# 32. メール検索

各Ruleについて、

```
指定Gmail Label
+
未処理
```

のメールを取得する。

---

# 33. Processed管理

Slackへ送信済みであることを管理する必要がある。

MVPでは専用Gmail Labelを利用する。

デフォルト：

```
MailBridge/Processed
```

---

# 34. Processed Label変更

Processed Label名もWeb UIから変更可能にする。

設定例：

```
MailBridge/Processed
```

Hanabiの場合：

```
Hanabi/Slack送信済
```

---

# 35. Processed処理

```
```mermaid
flowchart TD
    Mail["Mail"]

    Mail --> Check{"Processed?"}

    Check -->|Yes| Skip["Skip"]

    Check -->|No| Slack["Send Slack"]

    Slack --> Result{"Success?"}

    Result -->|Yes| Processed["Add Processed Label"]

    Result -->|No| Retry["Do not mark"]
```
```

---

# 36. Retry

Slack送信失敗時はProcessedにしない。

そのため次回Worker実行時に再送される。

専用QueueはMVPでは作らない。

---

# 37. 重複送信防止

Processed Labelにより、

同じメールが何度もSlackへ投稿されることを防止する。

---

# 38. Rule競合

1つのメールが複数Labelを持っている場合、

複数Ruleに一致する可能性がある。

例：

```
Hanabi/出展依頼
Hanabi/重要
```

この場合の仕様：

**各Ruleごとに通知する。**

つまり、

```
出展依頼 Rule → #event
重要 Rule → #management
```

の両方へ送信可能。

---

# 39. RuleごとのProcessed管理

ここは重要。

単一の

```
MailBridge/Processed
```

だけでは、

Rule Aで送信後、

Rule Bへ送信する前にProcessedとなってしまう可能性がある。

そのためMailBridgeでは、

**Rule単位で処理済み状態を管理する。**

---

# 40. Processed State

推奨方式：

Apps Script Propertiesに、

```
Message ID + Rule ID
```

を保存する。

例：

```
gmailMessageId123:rule_01
gmailMessageId123:rule_02
```

これにより、

```
同じメール
+
異なるRule
```

を別処理として扱える。

---

# 41. Gmail Processed Label

Gmail上の

```
MailBridge/Processed
```

は視覚的な補助として使用する。

内部の正確な状態管理は、

```
Message ID × Rule ID
```

で行う。

---

# 42. State構造

概念：

```
{
  "gmailMessageId123": [
    "rule_01",
    "rule_02"
  ]
}
```

---

# 43. 本文取得

Slackへ送る本文はPlain Textを使用する。

HTMLメールであっても、可能な限りプレーンテキストとして取得する。

---

# 44. 本文長制限

Ruleごとに設定可能。

デフォルト：

```
500文字
```

設定：

```
Body Max Length
```

---

# 45. 本文非表示

以下を設定可能にする。

```
Body Max Length = 0
```

または、

```
{{body}}
```

をTemplateに含めない。

これにより本文をSlackへ送らない運用も可能。

---

# 46. 添付ファイル

MVPではSlackへ添付ファイル自体はアップロードしない。

利用可能情報：

```
{{attachmentCount}}
```

例：

```
Attachments: 2
```

---

# 47. Gmail Link

Slack通知から元メールを確認できるようにする。

```
{{gmailUrl}}
```

を提供する。

---

# 48. Web App

Google Apps Scriptの

```
doGet()
```

で管理画面を提供する。

---

# 49. Web App画面構成

```
```mermaid
flowchart TD
    Dashboard["Dashboard"]

    Dashboard --> Rules["Rules"]
    Dashboard --> Settings["Settings"]
    Dashboard --> Connection["Connections"]
    Dashboard --> Logs["Logs"]

    Rules --> Editor["Rule Editor"]
```
```

---

# 50. Dashboard

トップ画面。

表示：

```
MailBridge

Status: Running

Rules: 4

Last Run:
2026/10/05 15:00

Last Success:
2026/10/05 15:00

Last Error:
None
```

---

# 51. Dashboardカード

### Gmail

```
Gmail
Connected
```

### Slack

```
Slack
Connected
```

### Worker

```
Worker
Running every 5 minutes
```

### Rules

```
4 Rules
3 Enabled
```

---

# 52. Settings

全体設定。

設定項目：

```
Polling Interval

Processed Label

Default Body Length

Timezone

Log Retention

Debug Mode
```

---

# 53. Polling Interval

選択肢例：

```
1 minute
5 minutes
10 minutes
15 minutes
30 minutes
1 hour
```

Google Apps Scriptで利用可能なTrigger設定に合わせる。

**要確認**

---

# 54. Timezone

デフォルトはApps Script Project Timezone。

必要に応じて設定変更可能。

---

# 55. Connections

接続設定画面。

```
Gmail
✓ Connected

Slack
✓ Connected

Bot
MailBridge

Workspace
Example Workspace

[Test Connection]
```

---

# 56. Slack Token設定

Bot Token入力欄を設ける。

```
Slack Bot Token
[••••••••••••••••••]
```

保存後は全文を再表示しない。

---

# 57. Secrets

Secretsと一般Configを分離する。

## Secrets

```
SLACK_BOT_TOKEN
```

## Config

```
Rules
Polling Interval
Processed Label
Timezone
UI Settings
```

---

# 58. Config保存

Apps Script Propertiesを使用する。

例：

```
MAILBRIDGE_CONFIG
```

値：

JSON。

---

# 59. Config構造

例：

```
{
  "version": 1,

  "settings": {
    "pollIntervalMinutes": 5,
    "processedLabel": "MailBridge/Processed",
    "defaultBodyMaxLength": 500
  },

  "rules": [
    {
      "id": "rule_01",
      "name": "Support",
      "enabled": true,
      "gmailLabel": "Support",
      "slackChannelId": "C012345678",
      "slackChannelName": "support",
      "template": "..."
    }
  ]
}
```

---

# 60. 設定バージョン

Configには必ず、

```
version
```

を持たせる。

将来的なMigrationに使用する。

---

# 61. 初回セットアップ

初めてWeb Appを開いた場合、

Setup Wizardを表示する。

---

# 62. Setup Wizard

```
```mermaid
flowchart LR
    Start["Welcome"]

    Start --> Gmail["Gmail Check"]

    Gmail --> Slack["Slack Setup"]

    Slack --> Rule["Create First Rule"]

    Rule --> Test["Test"]

    Test --> Trigger["Enable Worker"]

    Trigger --> Finish["Ready"]
```
```

---

# 63. Step 1

Welcome

```
Welcome to MailBridge

Connect Gmail labels to Slack channels.
```

---

# 64. Step 2

Gmail接続確認。

Apps Script実行権限を確認する。

---

# 65. Step 3

Slack Bot Token設定。

---

# 66. Step 4

Slack接続テスト。

Workspace情報等を取得する。

---

# 67. Step 5

最初のRule作成。

---

# 68. Step 6

Slack Test Send。

---

# 69. Step 7

Worker Trigger作成。

---

# 70. セットアップ完了

```
MailBridge is Ready 🎉
```

---

# 71. Logs

管理画面から最近の処理履歴を確認できるようにする。

表示：

```
15:05
SUCCESS
Rule: Exhibitor
Subject: Event Booth Request
Channel: #event

15:04
ERROR
Rule: Sponsor
Slack API Error
```

---

# 72. Log保存項目

```
timestamp
ruleId
ruleName
messageId
subject
channelId
result
error
```

---

# 73. ログへ保存しないもの

セキュリティのため以下は保存しない。

```
本文全文
Slack Bot Token
メール認証情報
添付ファイル
```

---

# 74. Error Handling

メール1通単位でエラー処理を行う。

```
```mermaid
flowchart TD
    Mail["Mail"]

    Mail --> Process["Process"]

    Process --> Error{"Error?"}

    Error -->|No| Next["Next"]

    Error -->|Yes| Log["Log Error"]

    Log --> Next
```
```

1通の失敗でWorker全体を停止させない。

---

# 75. Slack APIエラー

Slack API送信失敗時：

```
StateをProcessedにしない
↓
ログに保存
↓
次回再送
```

---

# 76. Gmail取得エラー

そのRuleをスキップして他のRule処理を継続する。

---

# 77. Template Error

存在しないVariableが含まれる場合、

例えば、

```
{{unknownVariable}}
```

MVPではその部分を空文字にする。

ログにWarningを残す。

---

# 78. Template Validation

保存前にテンプレートチェックを行う。

---

# 79. Config Validation

Rule保存時に以下を確認する。

```
Rule Name

Gmail Label

Slack Channel

Template

Body Max Length
```

---

# 80. Slack接続失敗

Slack Channel一覧が取得できない場合：

```
Slack connection failed
Check Bot Token and permissions.
```

と表示する。

---

# 81. Gmail Label不存在

保存済みLabelが削除された場合：

```
Label Not Found
```

とRule一覧に警告表示する。

Ruleは自動削除しない。

---

# 82. Slack Channel不存在

Slack Channelが削除された場合：

```
Channel Not Found
```

を表示する。

Ruleは自動削除しない。

---

# 83. Security

MailBridgeでは以下を厳守する。

---

# 84. SecretsをGitに保存しない

禁止：

```
Slack Bot Token
API Keys
OAuth Token
個人情報
```

---

# 85. `.gitignore`

例：

```
.clasp.json
.env
.env.*
secrets.json
config.local.json
.DS_Store
```

---

# 86. Web Appアクセス

MailBridgeの管理画面は設定変更ができるため、

誰でもアクセス可能な状態にはしない。

Google Apps Script Web Appのアクセス設定を適切に制限する。

**要確認**

具体的な推奨設定は実装時の最新GAS仕様を確認する。

---

# 87. HTML Escape

メール本文や件名をUIへ表示する場合、

必ずEscape処理を行う。

---

# 88. Slack Injection

Slack投稿時も、メール本文をそのままTemplate構造として評価しない。

Template Variableの内容は単なる文字列として扱う。

---

# 89. OSS構成

GitHub Repository：

```
mailbridge
```

---

# 90. Repository構成

```
mailbridge/
│
├── src/
│   ├── Code.gs
│   ├── Config.gs
│   ├── GmailService.gs
│   ├── SlackService.gs
│   ├── RuleService.gs
│   ├── TemplateService.gs
│   ├── StateService.gs
│   ├── TriggerService.gs
│   └── LogService.gs
│
├── web/
│   ├── Index.html
│   ├── Styles.html
│   ├── App.html
│   ├── Dashboard.html
│   ├── Rules.html
│   ├── RuleEditor.html
│   ├── Settings.html
│   ├── Connections.html
│   └── Logs.html
│
├── examples/
│   ├── hanabi.json
│   ├── support.json
│   └── recruitment.json
│
├── appsscript.json
├── .clasp.json.example
├── .gitignore
├── LICENSE
├── CONTRIBUTING.md
└── README.md
```

---

# 91. Backend責務

## [Code.gs](http://Code.gs)

Web App Entry Point。

```
doGet()
runWorker()
```

---

# 92. [Config.gs](http://Config.gs)

Configの読み書き。

---

# 93. [GmailService.gs](http://GmailService.gs)

Gmail Label取得。

メール検索。

メール情報取得。

---

# 94. [SlackService.gs](http://SlackService.gs)

Slack接続。

Channel一覧。

メッセージ送信。

---

# 95. [RuleService.gs](http://RuleService.gs)

Rule CRUD。

```
Create
Read
Update
Delete
Duplicate
```

---

# 96. [TemplateService.gs](http://TemplateService.gs)

Template Variable展開。

---

# 97. [StateService.gs](http://StateService.gs)

Processed State管理。

---

# 98. [TriggerService.gs](http://TriggerService.gs)

Worker Trigger管理。

---

# 99. [LogService.gs](http://LogService.gs)

Logs管理。

---

# 100. Web API

Frontendから、

```
google.script.run
```

を利用してGAS Backendを呼ぶ。

---

# 101. 主要Backend関数

```
getDashboardData()

getRules()

getRule(id)

createRule(data)

updateRule(id, data)

deleteRule(id)

duplicateRule(id)

getGmailLabels()

getSlackChannels()

saveSettings()

getSettings()

saveSlackToken()

testSlackConnection()

sendTestMessage()

runWorker()

getLogs()
```

---

# 102. Worker

メイン処理：

```
runWorker()
```

---

# 103. Worker疑似処理

```
Load Config

Get Enabled Rules

for each Rule

    Search Gmail Messages

    for each Message

        Check Rule State

        if already processed
            skip

        Render Template

        Send Slack

        if success
            Mark Message + Rule processed

        else
            Log Error
```

---

# 104. Scalability

MailBridgeは小〜中規模のメール処理を想定する。

想定：

```
数件 / 日
〜
数百件 / 日
```

大量メール処理についてはGoogle Apps ScriptのQuotaに依存するため **要確認**。

---

# 105. Rate Limit

Slack API Rate Limitを考慮する。

大量送信時は必要に応じて、

```
Batch Processing
Queue
Sleep
```

を追加する。

MVPでは実装しない。

---

# 106. Privacy

メールには個人情報が含まれる可能性がある。

MailBridgeではユーザーが、

```
Subjectのみ
Senderのみ
本文なし
本文100文字
本文500文字
```

のように自由に制御できる。

---

# 107. Default Template

初期テンプレート：

```
📩 *{{ruleName}}*

*From*
{{from}}

*Subject*
{{subject}}

{{body}}

<{{gmailUrl}}|Open in Gmail>
```

---

# 108. Hanabi Config

Hanabiでは例えば以下のRuleを作成する。

```
```mermaid
flowchart LR
    A["Hanabi/出展依頼"]
    --> A2["#external-inquiry"]

    B["Hanabi/協賛"]
    --> B2["#external-inquiry"]

    C["Hanabi/広報"]
    --> C2["#pr"]

    D["Hanabi/重要"]
    --> D2["#management"]
```
```

ただしこれはMailBridge Coreには含めない。

examplesとしてのみ提供する。

---

# 109. Hanabi例

```
{
  "name": "出展依頼",
  "gmailLabel": "Hanabi/出展依頼",
  "slackChannelName": "external-inquiry",
  "template": "🏪 *新しい出展依頼*\n\n*From*\n{{from}}\n\n*Subject*\n{{subject}}\n\n{{body}}\n\n<{{gmailUrl}}|Gmailで確認>"
}
```

---

# 110. Notification Adapter

将来的な拡張を考えて、

Slack処理はCoreから分離する。

```
```mermaid
flowchart LR
    Core["MailBridge Core"]

    Core --> Adapter["Notification Adapter"]

    Adapter --> Slack["Slack"]

    Adapter -.-> Discord["Discord"]

    Adapter -.-> Teams["Teams"]

    Adapter -.-> Webhook["Generic Webhook"]
```
```

---

# 111. Gmail Adapter

同様に将来的には、

```
```mermaid
flowchart LR
    Core["MailBridge Core"]

    Gmail["Gmail"] --> Core

    Outlook["Outlook"] -.-> Core
```
```

も可能な設計とする。

ただしv1はGmailのみ。

---

# 112. AI分類

v1では実装しない。

将来的には、

```
```mermaid
flowchart TD
    Email["Email"]

    Email --> GmailRule["Gmail Label"]

    GmailRule --> MailBridge["MailBridge"]

    MailBridge --> Slack["Slack"]

    Email -. Future .-> AI["AI Classifier"]

    AI -.-> MailBridge
```
```

---

# 113. AIをCore必須にしない

AI分類は完全Optionalとする。

理由：

- API料金
- プライバシー
- セットアップ難易度
- 外部依存

を増やさないため。

---

# 114. MVP

MailBridge v1で実装する。

### Web UI

- Dashboard
- Rule一覧
- Rule追加
- Rule編集
- Rule削除
- Rule複製
- Rule ON/OFF
- Settings
- Connections
- Logs

### Gmail

- Label一覧
- Label指定
- メール取得
- Gmailリンク
- 添付ファイル数

### Slack

- Bot Token
- 接続確認
- Channel一覧
- Channel選択
- Test Send
- Message送信

### Rule

- Gmail Label
- Slack Channel
- Template
- Body Length
- ON/OFF

### Worker

- 定期実行
- 重複防止
- Retry
- Error Log

---

# 115. v1では実装しない

```
AI分類
AI要約

Discord

Teams

Slack Thread同期

Gmail返信

Slackからメール返信

添付ファイル転送

複数Slack Workspace

ユーザー権限管理

外部DB

独自サーバー
```

---

# 116. v1.1候補

```
Rule並び替え

Config Export

Config Import

Template Presets

Dark Mode

より詳細なLogs
```

---

# 117. v1.2候補

```
Slack Block Kit

Slack Thread対応

複数送信先

Rule Conditions
```

---

# 118. v2候補

RuleをLabelだけでなく、

```
From

Subject

Keyword

Domain
```

などでも判定可能にする。

```
```mermaid
flowchart TD
    Mail["Email"]

    Mail --> Conditions["Conditions"]

    Conditions --> Label["Label"]
    Conditions --> Sender["Sender"]
    Conditions --> Subject["Subject"]
    Conditions --> Keyword["Keyword"]

    Label --> Rule["Rule"]
    Sender --> Rule
    Subject --> Rule
    Keyword --> Rule

    Rule --> Slack["Slack"]
```
```

---

# 119. v2 AI

Optional AI Classifier。

例：

```
Support
Sales
Spam
Urgent
Media
Other
```

---

# 120. Configuration Export

将来的にはConfigをJSONとしてExport可能にする。

Secretsは含めない。

---

# 121. Configuration Import

JSONからRuleをImportできる。

これによりGitHub上で、

```
examples/
```

を共有できる。

---

# 122. README

README構成：

```
MailBridge

Overview

Features

Screenshots

Architecture

Requirements

Quick Start

Slack App Setup

Google Apps Script Setup

Deploy Web App

Create First Rule

Template Variables

Security

Troubleshooting

Examples

Development

Roadmap

Contributing

License
```

---

# 123. Quick Start

理想的な導入手順：

```
```mermaid
flowchart LR
    Clone["Clone"]

    Clone --> GAS["Create GAS Project"]

    GAS --> Deploy["Deploy"]

    Deploy --> Open["Open MailBridge"]

    Open --> Slack["Connect Slack"]

    Slack --> Rule["Create Rule"]

    Rule --> Test["Test"]

    Test --> Done["Done"]
```
```

---

# 124. clasp

GitHub開発ではclaspを使用する。

想定：

```
GitHub
↓
Local
↓
clasp
↓
Google Apps Script
```

具体的な最新導入方法はREADME作成時に **要確認**。

---

# 125. LICENSE

OSSとして公開する。

候補：

```
MIT License
```

採用Licenseは公開前に確定する。

---

# 126. Naming

正式名称：

# MailBridge

キャッチコピー候補：

> Bridge your inbox to your team.

または

> Gmail labels in. Slack messages out.

---

# 127. プロジェクト思想

MailBridgeは、

```
メール転送ツール
```

ではなく、

```
メールとチームコミュニケーションを接続するBridge
```

として設計する。

---

# 128. 最終アーキテクチャ

```
```mermaid
flowchart TB

    User["👤 User"]

    subgraph UI["MailBridge Web App"]
        Dashboard["Dashboard"]
        RulesUI["Rules"]
        Settings["Settings"]
        Connections["Connections"]
        Logs["Logs"]
    end

    subgraph GAS["MailBridge Core"]
        Worker["Worker"]
        RuleEngine["Rule Engine"]
        Template["Template Engine"]
        State["State Manager"]
        Logger["Logger"]
    end

    Gmail["📩 Gmail"]
    Slack["💬 Slack"]

    User --> UI

    RulesUI --> RuleEngine
    Settings --> Worker
    Connections --> Slack

    Gmail --> Worker

    Worker --> RuleEngine
    RuleEngine --> Template

    Template --> Slack

    Worker --> State
    Worker --> Logger

    Logger --> Logs
```
```

---

# 129. MVP完成条件

以下ができればMailBridge v1完成とする。

- Web Appを開ける
- Slack Bot Tokenを登録できる
- Slack接続確認ができる
- Gmail Label一覧を取得できる
- Slack Channel一覧を取得できる
- Ruleを追加できる
- Ruleを編集できる
- Ruleを削除できる
- Ruleを複製できる
- Gmail Labelを自由に指定できる
- Slack Channelを自由に選択できる
- Message Templateを自由に編集できる
- Template Previewができる
- Test Sendできる
- RuleをON/OFFできる
- Gmailを定期監視できる
- Slackへ自動投稿できる
- 同一メールを重複投稿しない
- 複数Ruleに同一メールを送信できる
- Slack送信失敗時に再試行できる
- Logsを確認できる
- 秘密情報がGitHubに入らない
- Hanabi固有コードがCoreに存在しない

---

# 130. 最終方針

作るものは、

```
Gmail
+
Rule
+
Slack Channel
+
Custom Template
```

を自由に組み合わせられる、

**汎用メール通知プラットフォーム**

である。

HanabiはMailBridgeを利用する最初の実運用環境とする。

```
```mermaid
flowchart LR
    MailBridge["MailBridge Core"]

    MailBridge --> Hanabi["Hanabi"]
    MailBridge --> Company["Company"]
    MailBridge --> Event["Event"]
    MailBridge --> Support["Support Team"]
    MailBridge --> Personal["Personal Project"]
```
```

この構造を維持し、特定組織に依存しないOSSとして開発する。