# Devin CLI プラグイン(仮称)設計メモ

最終更新: 2026-12-24 / 設計と事前検証の記録。現在の進捗は ../PROJECT_CONTEXT.md を参照。

## 確定要件(ユーザー指示)
- Devin CLI を前提にする。CLI がなければプラグインから取得できる。
- 配置先の既定は CLI の公式標準位置。
- NEXT と無印を選択できる。DAB、paseo-sidebar-enhanced も同様。
- Desktop 同梱版には触れない。参照も予備利用もしない。
- 更新時は直前の版を残し、いつでも戻せる。
- 必要な時に明示的にログインできる。
- SWE-check を専用プロバイダにし、モデル一覧には SWE-check だけを出す。
- edynasty/paseo-plugin-devin(MIT、506c793)の機能を取り込む。

## 公式の配置(setup.ps1 で確認)
| | NEXT | 無印 |
|---|---|---|
| ルート | `%LOCALAPPDATA%\devin\cli-next` | `%LOCALAPPDATA%\devin\cli` |
| 入口 | `bin\devin-next.exe` | `bin\devin.exe` |
| 版の実体 | `_versions\<版>\bin\devin.exe` | 同左 |
| 版情報 | `https://static.devin.ai/cli-next/current/manifest.json` | `https://static.devin.ai/cli/current/manifest.json` |

- 入口は版の実体のコピー。`libexec\` と `distribution`(値 `irm-iex`)も置かれる。
- 公式スクリプトはユーザー PATH に `bin` を追加し、最後に対話式の `setup` を起動する。
- 認証と会話: NEXT は `%APPDATA%\devin\cli-next`。無印は `%APPDATA%\devin\cli` の見込み(認証ファイルは未確認)。

## 検証結果(2026-12-24、NEXT 3000.18.1002、隔離フォルダーで実行)
- ZIP 98,201,041 バイト。SHA-256 は公式の値と一致。`devin.exe` の署名は Valid(Exafunction, Inc.)。
- 追加のログインなしで認証済み(既存の `cli-next\credentials.toml` を使用)。
- `acp --agent-type review --model swe-check`: 現在モデルは `swe-check`、1 ターン応答。一覧 223 件に swe-check は含まれない。思考レベルと速度の設定項目はない。
- 単体 CLI で作った会話を、同じ版の Desktop 同梱版で読み込み、文脈を保って再開できた。
- 試験はすべて `--process-model in-process`。

## 設計方針
- Paseo は入口ではなく `_versions\<版>\bin\devin.exe` を直接起動する。Windows では実行中の exe を上書きできないため。
- 取得・更新: 版情報 → ZIP → SHA-256 → 署名 → 展開 → 起動確認 → 使用版の切り替え。どこかで失敗したら旧版のまま。
- 入口の `bin` も更新する。使用中なら改名してから置き換える。
- 現行版と直前の版を保持する。それより古い版は、使用中でないことを確かめて削除する。
- 戻した後は、同じ版への更新を再度促さない。
- 戻せるかは会話 DB の変更履歴(`refinery_schema_history`)で判定する。各版を空の一時 DB で一度起動して「その版が知っている変更」を取り出し、実際の DB と照合する。DB に未知の変更があるか、確認できない時は戻せない。
- 戻せるのはプログラムだけ。会話 DB(数 GB になり得る)はバックアップしない。
- 使用中のチャンネル・版・パスは共有の状態ファイル 1 つに記録し、他のプラグインが読む。各プラグインで個別のチャンネル指定もできる。
- ログインは設定画面のボタンから `auth login` を起動し、ブラウザーで本人が行う。状態は `auth status` で表示する。トークンは扱わない。
- 起動には `--process-model in-process` を付ける案。更新後に旧版の常駐プロセスへつながるのを避けるため。
- プロバイダ ID は既存の `devin-acp` と別にする。
- SWE-check の一覧は、ACP の `discover` と `config` の両方で 1 件に置き換える。

## 取り込み時の修正点
- LICENSE 全文と著作権表示(Copyright (c) 2026 edynasty)を THIRD_PARTY_NOTICES.md に載せる。
- `server/cost.ts` は `~/.local/share/devin/cli/sessions.db` 固定。チャンネルごとの場所に直し、大きな DB での速度を確認する。

## 既存プラグインの変更点
- DAB: exe とハッシュの固定、更新検知を共有状態に合わせる。再認定に合格するまで旧版を使う。`devin-dab-review` も一覧を 1 件にする。
- paseo-sidebar-enhanced: `server/devin-command.ts` の Desktop 固定パス、`devin-quota.ts` の認証ファイル、`devin-shells.ts` のログ場所をチャンネル対応にする。`devin-usage.ts` は Desktop のデータを読んでいる可能性があり、要確認。
- paseo-bottom-terminal: 変更なし。

## 未確認
- 版をまたいだ会話の再開と、新版で開いた後に旧版へ戻した場合の会話。
- 無印での認証、SWE-check、ACP の動作。
- プラグインからのブラウザーログインの動作。

