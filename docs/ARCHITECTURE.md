# MailBridge 実装契約 (Architecture & Interface Contract)

仕様の正は `docs/SPEC.md`。本書は実装チーム間のインターフェース契約であり、SPECに書かれていない実装判断を確定させる。
本書と SPEC が矛盾する場合は本書を優先する。本書にも無い判断が必要になったら、推測せず上司に質問すること。

## 0. 確定済みの判断（ユーザー確認済み）

**最重要方針: MailBridge は特定の組織・用途に依存しない汎用ツールとして作る。**
`src/`, `web/`, README, examples, tests のいずれにも特定組織名（Hanabi 等）や特定用途に偏ったサンプルを入れない。
サンプルデータは誰にでも当てはまる汎用的な英語の例（例: `Jane Doe <jane@example.com>`, `Support`, `Question about your product`）を使う。
`docs/SPEC.md` はユーザーの原典仕様書なので編集しない（Hanabi の記述は歴史的な利用例として残る）。


| 項目 | 決定 |
| --- | --- |
| 仕様書 | `docs/SPEC.md` に移動。ルート `README.md` は OSS 利用者向けに新規作成 |
| Gmail Label 指定 (§19) | 既存 Label のプルダウン選択 + Custom Label 手入力の**両対応** |
| Slack チャンネル (§24) | 公開チャンネルに加え、`groups:read` と Bot の参加がある非公開チャンネルにも対応。必要スコープ: `chat:write`, `channels:read` |
| Web App アクセス (§86) | `appsscript.json` の webapp: `executeAs: USER_DEPLOYING`, `access: MYSELF`。組織全体に管理権限を与える場合のみ `DOMAIN` を選択 |
| License | MIT |

## 1. ランタイム / ファイル構成

- V8 ランタイム。すべての `.gs` はグローバル名前空間を共有する。
- clasp の `rootDir` はリポジトリルート。`.claspignore` で `docs/`, `examples/`, `tests/`, `README.md` 等を除外し、`appsscript.json`, `src/**`, `web/**` のみ push する。
- `web/` 配下の HTML は GAS 上で `web/Index` のような名前になる。インクルードは `include('web/Styles')`（`Code.gs` で定義）。
- 各サービスは **オブジェクト名前空間** で定義する（例: `var ConfigService = { load: function() {...} }`）。`google.script.run` から呼ばれる公開 API だけを**トップレベル関数**として `Code.gs` に置く。
- private 関数は末尾に `_` を付ける（GAS では `google.script.run` から呼べなくなる）。

## 2. 永続化 (Script Properties)

Script Properties は **1値 9KB / 全体 500KB** の上限がある。大きくなり得る値は `PropertyStore`（`src/Config.gs` 内）で自動チャンク分割して保存する。

| キー | 内容 | 保存方法 |
| --- | --- | --- |
| `SLACK_BOT_TOKEN` | Slack Bot Token（Secret） | 生値。UI/ログ/戻り値に全文を絶対に出さない |
| `MAILBRIDGE_CONFIG` | Config JSON（§3） | PropertyStore（チャンク） |
| `MAILBRIDGE_STATE` | Processed State（§5） | PropertyStore（チャンク） |
| `MAILBRIDGE_LOGS` | Logs（§6） | PropertyStore（チャンク） |
| `MAILBRIDGE_STATUS` | Worker の実行状況（§7） | 生 JSON |

`PropertyStore` API:
```js
PropertyStore.getJson(key, defaultValue)   // チャンクを結合して JSON.parse
PropertyStore.setJson(key, value)          // JSON.stringify → UTF-8 バイト数基準（1チャンク 9KB 未満）で key__0, key__1 ... に分割、key__count を保存、余った古いチャンクは削除
PropertyStore.remove(key)
```
書き込みは `LockService.getScriptLock()` で保護する（Worker と UI の同時書き込み対策）。

## 3. Config

```json
{
  "version": 1,
  "setupCompleted": false,
  "settings": {
    "pollIntervalMinutes": 5,
    "processedLabel": "MailBridge/Processed",
    "defaultBodyMaxLength": 500,
    "timezone": "<Session.getScriptTimeZone()>",
    "logRetention": 200,
    "debugMode": false
  },
  "rules": [Rule]
}
```

- `pollIntervalMinutes` ∈ `[1, 5, 10, 15, 30, 60]`（GAS の `everyMinutes` は 1/5/10/15/30、60 は `everyHours(1)`）。
- `logRetention` = 保持するログ件数（10〜500）。
- `ConfigService.load()` は未保存なら既定値を返し、`version` を見て `migrate_()` を通す（現状 v1 のみ）。

### Rule

```json
{
  "id": "rule_xxxxxxxx",
  "name": "Support",
  "enabled": true,
  "gmailLabel": "Support",
  "slackChannelId": "C0123456789",
  "slackChannelName": "support",
  "template": "📩 *{{ruleName}}* ...",
  "bodyMaxLength": 500,
  "createdAt": "2026-10-09T06:00:00.000Z",
  "updatedAt": "2026-10-09T06:00:00.000Z"
}
```

- `id` = `"rule_" + Utilities.getUuid().replace(/-/g,'').slice(0,8)`
- 複製時: 新 id、`name` に ` (copy)` を付与、`enabled: false`、created/updatedAt は現在時刻。
- バリデーション（作成・更新時、失敗時は `Error` を throw、メッセージは UI にそのまま出せる英語文）:
  - `name`: 必須、1〜100 文字
  - `gmailLabel`: 必須、1〜225 文字
  - `slackChannelId`: 必須、`/^[CG][A-Z0-9]+$/`
  - `template`: 必須、1〜3000 文字、`TemplateService.validate()` で未知変数があればエラー
  - `bodyMaxLength`: 整数 0〜3000（0 = 本文を送らない）

## 4. Worker の処理仕様

```
runWorker():
  tryLock (ScriptLock, 待ち 0〜数秒。取れなければ "already running" で即 return)
  config = load; rules = enabled のみ
  for rule:
    try:
      messages = GmailService.findMessages(rule.gmailLabel, since)   // since = max(rule.createdAt, now - 7日)
    catch → ログ ERROR, 次の rule へ (§76)
    for message (古い順、1 rule あたり最大 30 通/回):
      if StateService.isProcessed(message.id, rule.id) → skip
      try:
        text = TemplateService.render(rule.template, vars, {bodyMaxLength})
        result = Notifier.send(rule.slackChannelId, text)
        if ok: StateService.markProcessed(message.id, rule.id); GmailService.addLabel(threadId, processedLabel); ログ SUCCESS
        else: ログ ERROR（State は更新しない → 次回再送 §75）
      catch → ログ ERROR, 次へ (§74)
    実行時間が 5 分を超えたら残りは次回に回す
  StateService.prune(); LogService.prune(); StatusService 更新
```

- **初回洪水対策**: ルール作成日時より前に受信したメールは送らない（`createdAt` 以降のみ）。加えて検索窓は直近 7 日。
- Gmail 検索クエリ: `label:"<label>" after:<epochSeconds>`（ラベル内の `"` はエスケープ）。`in:anywhere` を付けアーカイブ済みも対象。
- Processed Label は**スレッド単位**の視覚補助（GmailApp の仕様）。正確な状態は State で管理する。Label が無ければ作成する。

## 5. Processed State

コンパクト形式: `{ "<messageId>": { "r": ["rule_a","rule_b"], "t": <epochMs 最初に記録した時刻> } }`
- `StateService.isProcessed(messageId, ruleId)`, `markProcessed(messageId, ruleId)`, `prune()`（`t` が 14 日より古いものを削除）
- Worker 1 回の中ではメモリ上で更新し、最後（または一定件数ごと）にまとめて保存してもよい。ただし Slack 送信成功後に保存前にクラッシュすると重複送信になるので、**送信成功ごとに保存**を基本とする。

## 6. Logs

```json
{ "timestamp": "ISO", "level": "SUCCESS|ERROR|WARNING|INFO", "ruleId": "", "ruleName": "",
  "messageId": "", "subject": "", "channelId": "", "channelName": "", "result": "sent|failed|skipped|...", "error": "" }
```
- 新しい順で保持し `logRetention` 件で切り捨て。`subject` は 200 文字に切り詰め。
- **本文・Token・認証情報・添付は絶対に保存しない**（§73）。エラーメッセージ中に `xoxb-` 等が含まれたらマスクする。
- `debugMode: true` のときのみ INFO を記録する。

## 7. Status (`MAILBRIDGE_STATUS`)

```json
{ "lastRunAt": "ISO|null", "lastSuccessAt": "ISO|null", "lastErrorAt": "ISO|null", "lastError": "string|null",
  "lastRunSummary": { "sent": 0, "failed": 0, "skipped": 0 } }
```

- 実行中に致命的例外が起きた、または `failed > 0` の回は `lastErrorAt` / `lastError` を更新する。それ以外の回は `lastSuccessAt` を更新する。`lastRunAt` は毎回更新。
- 他の実行が Worker ロックを保持中で何もしなかった回は Status を更新しない。

## 8. Template

- 変数: `ruleName, from, fromName, fromEmail, to, subject, body, receivedAt, gmailLabel, attachmentCount, gmailUrl`
- 構文: `{{ name }}`（前後空白許容）。正規表現 `/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g` で**1パス置換**（置換結果を再評価しない＝§88 injection 対策）。
- 未知変数 → 空文字に置換、`render` の戻り値 `warnings` に変数名を入れる（Worker が WARNING ログを残す）。
- **Slack エスケープ**: 変数の値にだけ `&`→`&amp;`, `<`→`&lt;`, `>`→`&gt;` を適用する（テンプレート作者が書いた `<{{gmailUrl}}|Open>` のリンク構文は生かし、メール由来の `<!channel>` 等は無効化）。
- `body`: `getPlainBody()`、改行正規化、前後 trim、`bodyMaxLength` 超過分は切り捨てて末尾に `…`。`bodyMaxLength = 0` なら空文字。
- `receivedAt`: `Utilities.formatDate(date, settings.timezone, 'yyyy/MM/dd HH:mm')`
- `gmailUrl`: `https://mail.google.com/mail/u/0/#all/<messageId>`
- `fromName` が無い場合は `fromEmail` を入れる。
- Default Template（SPEC §107）:
  ```
  📩 *{{ruleName}}*\n\n*From*\n{{from}}\n\n*Subject*\n{{subject}}\n\n{{body}}\n\n<{{gmailUrl}}|Open in Gmail>
  ```

```js
TemplateService.VARIABLES                         // [{name, description, sample}]
TemplateService.render(template, vars, opts)      // → { text, warnings: [unknownVarName] }   ※ vars の値は render 内で Slack エスケープ
TemplateService.validate(template)                // → { valid, unknownVariables: [], errors: [] }
TemplateService.sampleVars(ruleName)              // Preview 用の汎用サンプル（Jane Doe / Support 等の英語例）
TemplateService.DEFAULT_TEMPLATE
```

## 9. Notification Adapter (§110)

```js
// src/SlackService.gs
var SlackService = {
  testConnection: function(token?) {...},   // auth.test → { ok, team, teamId, botName, botUserId, error }
  listChannels: function() {...},           // conversations.list types=public_channel / private_channel, exclude_archived, ページング対応 → [{id, name, isMember}]
  postMessage: function(channelId, text) {} // chat.postMessage (unfurl_links:false) → { ok, ts, error }
};
// src/Code.gs など Core 側
var Notifier = { send: function(channelId, text) { return SlackService.postMessage(channelId, text); } };
```
- `UrlFetchApp.fetch` は `muteHttpExceptions: true`。HTTP 429 は `{ok:false, error:'rate_limited'}` で返す（Worker は再送に任せる）。
- Channel 一覧は `CacheService.getScriptCache()` に 5 分キャッシュ（`getSlackChannels(forceRefresh)` で無効化可）。
- Slack エラーコード `not_in_channel` の場合、エラー文に「Bot をチャンネルに招待してください（/invite @bot）」のヒントを付ける。

## 10. GmailService

```js
GmailService.listLabels()                         // → string[]（ユーザーラベル名、ソート済み）
GmailService.labelExists(name)
GmailService.findMessages(label, sinceDate, limit) // → MailInfo[]（古い順）
GmailService.ensureLabel(name)                    // 無ければ作成して返す
GmailService.addLabelToThread(threadId, labelName)
GmailService.getProfileEmail()                    // Session.getEffectiveUser().getEmail()
```
`MailInfo = { id, threadId, from, fromName, fromEmail, to, subject, plainBody, date (Date), attachmentCount }`
- `from` のパース: `"山田太郎" <a@b>` / `山田太郎 <a@b>` / `a@b` に対応。

## 11. 公開 API（`google.script.run` から呼ぶトップレベル関数, `src/Code.gs`）

すべて JSON シリアライズ可能な値を返す（`Date` は ISO 文字列に変換して返す）。失敗時は `throw new Error(<UI表示用メッセージ>)`。フロントは `withFailureHandler(err => err.message)` で表示する。

| 関数 | 戻り値 |
| --- | --- |
| `doGet(e)` | `HtmlService.createTemplateFromFile('web/Index').evaluate()`、title `MailBridge`、viewport meta、`XFrameOptionsMode.DEFAULT` |
| `include(name)` | HTML 文字列 |
| `getBootstrapData()` | `{ setupCompleted, hasSlackToken, settings, userEmail, templateVariables: TemplateService.VARIABLES, defaultTemplate, pollIntervalOptions: [1,5,10,15,30,60] }` |
| `getDashboardData()` | `{ status: Status, worker: { installed, pollIntervalMinutes }, rules: { total, enabled }, gmail: { connected, email }, slack: { hasToken, connected, team, botName, error } }` |
| `getRules()` | `Rule[]` に `warnings: string[]`（`'LABEL_NOT_FOUND'`, `'CHANNEL_NOT_FOUND'`）を付与。Slack 取得失敗時は CHANNEL 判定をスキップ |
| `getRule(id)` | `Rule`（無ければ throw） |
| `createRule(data)` | 作成された `Rule` |
| `updateRule(id, data)` | 更新後の `Rule` |
| `deleteRule(id)` | `{ ok: true }` |
| `duplicateRule(id)` | 新しい `Rule` |
| `setRuleEnabled(id, enabled)` | 更新後の `Rule` |
| `getGmailLabels()` | `string[]` |
| `getSlackChannels(forceRefresh)` | `[{ id, name, isMember }]`（失敗時 throw `"Slack connection failed. Check Bot Token and permissions."`） |
| `getSettings()` | `settings` |
| `saveSettings(settings)` | 保存後の `settings`。`pollIntervalMinutes` 変更時、Worker が有効なら Trigger を張り直す |
| `getConnectionStatus()` | `{ gmail: { connected, email }, slack: { hasToken, tokenMasked, connected, team, botName, error } }`。`tokenMasked` は `xoxb-…` + 末尾4文字 |
| `saveSlackToken(token)` | 保存前に `auth.test` で検証し、成功時のみ保存 → `getConnectionStatus().slack` |
| `deleteSlackToken()` | `{ ok: true }` |
| `testSlackConnection()` | `{ ok, team, botName, error }` |
| `previewTemplate(template, bodyMaxLength, ruleName)` | `{ text, warnings }`（サンプルデータで render。text は Slack mrkdwn 生文字列、表示変換はフロント側） |
| `validateTemplate(template)` | `{ valid, unknownVariables, errors }` |
| `sendTestMessage(payload)` | `payload = { ruleName, slackChannelId }`（未保存ルールでも可）。SPEC §29 の文面を送る → `{ ok, error }` |
| `runWorkerNow()` | `{ sent, failed, skipped }`（UI から手動実行） |
| `runWorker()` | Trigger から呼ばれる本体（UI からは `runWorkerNow` を使う） |
| `getWorkerStatus()` | `{ installed, pollIntervalMinutes }` |
| `enableWorker()` / `disableWorker()` | `getWorkerStatus()` |
| `getLogs(limit)` | `Log[]`（新しい順） |
| `clearLogs()` | `{ ok: true }` |
| `completeSetup()` | `{ ok: true }` |

TriggerService は `runWorker` を handler とする trigger を常に最大 1 個に保つ（張り直し時は既存を削除）。

## 12. フロントエンド

- `web/Index.html` が唯一のエントリ。`<?!= include('web/Styles') ?>`, `<?!= include('web/App') ?>`, 各 View を include する。
- 素の JS、ハッシュルーティング（`#/dashboard`, `#/rules`, `#/rules/new`, `#/rules/<id>`, `#/settings`, `#/connections`, `#/logs`, `#/setup`）。`setupCompleted=false` なら `#/setup` に誘導。
- `google.script.run` は Promise ラッパー `api(name, ...args)` を `App.html` に置いて全 View が使う。
- メール由来・ユーザー入力由来の文字列は必ず `textContent` かエスケープ関数経由で描画（§87）。`innerHTML` に未エスケープ値を入れない。
- Preview は Slack mrkdwn の簡易レンダリング（`*bold*`, `_italic_`, `~strike~`, `` `code` ``, `<url|text>` リンク, 改行, `&lt;` 等の実体参照を戻す）を、エスケープ済み文字列に対して行う。
- 外部 CDN は使わない（オフラインでも崩れないよう CSS は自前、システムフォント）。

## 13. ファイル担当（衝突防止。担当外のファイルは編集しない）

| 担当 | ファイル |
| --- | --- |
| Backend | `src/*.gs`, `appsscript.json` |
| Frontend | `web/*.html` |
| Docs/Packaging | `README.md`, `CONTRIBUTING.md`, `LICENSE`, `.gitignore`, `.claspignore`, `.clasp.json.example`, `examples/*.json`, `package.json`（あれば） |
| QA（後工程） | `tests/**` |
| 上司 | `docs/ARCHITECTURE.md`（本書）。変更が必要なら上司に依頼する |
