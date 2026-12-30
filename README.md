# Devin CLI for Paseo

Devin CLI の取得・更新・復元・ログインを Paseo の画面から行い、Paseo のプロバイダとして登録する非公式プラグインです。Windows 専用で、Paseo 0.22 系または 0.23 系が必要です。

## 機能
- **CLI の管理:** NEXT 版と安定版を選び、公式配布の CLI を公式の標準位置に取得・更新します。ハッシュと電子署名を確認し、直前の版を残します。会話 DB の形式が変わっていなければ、その版へ戻せます。
- **Devin (CLI):** 通常のプロバイダ。モデル選択画面と、費用(定価からの概算)・トークンの表示が付きます。会話は、作成した時の NEXT / 安定版で再開します。
- **Devin SWE-check:** レビュー専用のプロバイダ。モデルは SWE-check だけです。
- **Devin Codemap:** コードの処理の流れを説明する専用のプロバイダ。モデルは Devin が選びます。
- **システムプロンプトの警告:** Devin CLI はプロファイルの指示(システムプロンプト)を受け取りません。指示が最初のメッセージに入っていない新しい会話では、警告を表示します。

## 導入
```powershell
$cli = Join-Path $env:ProgramFiles 'Paseo\resources\bin\paseo.cmd'
& $cli plugin install git:akatuki0000/PaseoDevinCli
```
導入後、設定の「Devin CLI」画面で CLI を取得し、必要ならログインします。

## 扱うデータ
- 通信: 取得と更新の確認で `static.devin.ai` に接続します。Devin 自体の通信は Devin CLI が行います。
- 会話 DB は読み取り専用で開き、費用の計算と、旧版へ戻せるかの判定に使います。
- 認証情報は扱いません。ログインは CLI がブラウザーで行います。

## ライセンス
MIT License。[LICENSE](LICENSE) を参照してください。

## 第三者ソフトウェア
[paseo-plugin-devin](https://github.com/edynasty/paseo-plugin-devin)(MIT)のコードを含みます。詳細は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。
