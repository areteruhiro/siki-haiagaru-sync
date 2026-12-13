# SikiとChMateの閲覧履歴を同期（試験中）

PC版SikiとChMateの閲覧履歴を、利用者が指定したフォルダに置くファイルで交換します。定期同期は、PCではSikiプラグイン、AndroidではHaiagaruの定期ジョブを使います。

同期するのはスレURL、タイトル、最後に開いた時刻です。レス本文、既読位置、お気に入り、Cookie、ログイン情報は交換しません。相手側の閲覧履歴データベースへ直接書き込まず、受け取った履歴からスレを開く方式です。

## 1. Sikiプラグインを適用する

定期同期を使う場合は、最初にPC版Sikiへプラグインを入れてください。Siki 0.43.14で確認しています。Sikiの汎用プラグインAPIは互換性を保証していないため、Sikiの更新後に動かなくなった場合は、このプラグインも更新が必要になることがあります。[Siki公式のプラグイン配置・有効化方法](https://sikiapp.net/plugin-development/)・[Home Pathとpluginsフォルダ](https://sikiapp.net/settings/)

### プラグインを配置する

1. GitHubリポジトリの **Code → Download ZIP** からZIPをダウンロードして展開します。
2. Sikiの **Tools → Home Path** を開き、その中の `plugins` フォルダを開きます。`plugins` がなければ作成します。
3. `plugins` の中に `siki-haiagaru-sync` フォルダを作り、ZIP内のファイルをその中へコピーします。`index.js` と `package.json` が直接見える配置にしてください。フォルダが二重にならないようにします。

```text
Siki Home Path/
└─ plugins/
   └─ siki-haiagaru-sync/
      ├─ index.js
      ├─ package.json
      ├─ siki_periodic.py
      ├─ siki_export.py
      ├─ siki_open.py
      └─ sync-config.example.json
```

### 同期設定を作る

1. `sync-config.example.json` を複製し、同じフォルダに `sync-config.json` という名前で保存します。この設定ファイルは配布ZIPに含まれないため、プラグインを更新しても残ります。
2. `backupDirectory` にSikiのバックアップZIP保存先、`exchangeDirectory` にPCとスマホで共用するフォルダ、`receivedDirectory` にスマホから受け取った履歴をPC内に保存するフォルダを指定します。3つのフォルダは先に作成してください。
3. **PC側でMEGAを使う場合**は、PC版MEGAデスクトップアプリでローカルフォルダとMEGAクラウド上のフォルダを同期する設定を作ります。同期対象にしたローカルフォルダを `exchangeDirectory` に指定してください。プラグインはそのローカルフォルダへファイルを書き、MEGAデスクトップアプリがクラウドへ同期します。プラグイン自身はMEGAのアカウントやAPIに接続しません。PC側の同期が動いている間はMEGAデスクトップアプリも起動しておきます。`receivedDirectory` は交換フォルダの外に置いてください。
4. Python 3.10以降をインストールします。Windowsは `pythonExecutable` を `py`、`pythonArgs` を `["-3", "-I"]` にします。macOS/Linuxは `python3` と `["-I"]` を使います。
5. `intervalMinutes` にPC側の確認間隔を分単位で指定します。15～1440分の範囲で、初期値は60分です。

設定例です。`<...>` の部分を自分の環境の実際のフォルダパスへ置き換えてください。

```json
{
  "backupDirectory": "<SikiのバックアップZIPフォルダ>",
  "exchangeDirectory": "<PCとスマホで共用するフォルダ>",
  "receivedDirectory": "<PC内の受取フォルダ>",
  "pythonExecutable": "py",
  "pythonArgs": ["-3", "-I"],
  "intervalMinutes": 60
}
```

### Sikiで有効にする

1. Sikiの **設定 → プラグイン** を開き、**siki-haiagaru-sync** を有効にします。
2. Sikiを再起動します。プラグインは起動時に設定を読み込むため、設定ファイルを変更した後も再起動してください。
3. 交換フォルダに、PCからスマホへ渡す `siki-reading-history.v1.json` と、スマホからPCへ渡す `chmate-reading-history-日時.v1.json` が作られます。スマホから受け取った最新ファイルは `receivedDirectory/chmate-received.v1.json` に保存されます。

## 2. Android側の定期同期を設定する

1. ChMateの **Haiagaru設定 → バックアップ・機種変更 → Siki PC版との定期同期（試験中）** を開きます。
2. 1・6・24時間から間隔を選び、Androidのフォルダ選択画面でPCと共用する交換フォルダを選び、アクセスを許可します。MEGAのフォルダが選択肢に表示されない端末では、Android側の定期同期からMEGAへ直接アクセスできません。その場合はAndroidのローカルフォルダを選び、MEGAアプリを使ったファイルの手動受け渡しを利用してください。
3. 両側の定期処理が動くと履歴ファイルが交換されます。AndroidはOSの省電力制御で実行時刻が前後することがあります。PC側はSikiを終了している間は動作しません。

同期を止めるときは、Android側で定期同期をオフにし、Sikiの **設定 → プラグイン** でもプラグインを無効にします。

## 手動交換・Sync2chを使う場合

プラグインを使わず手動で履歴を交換する方法、Sync2chでお気に入りを同期する方法は、[手動交換とSync2chの説明](docs/manual-exchange.md)を参照してください。

## プラグインの安全性と制約

- プラグインはネットワーク接続をせず、設定したPython実行ファイルをシェル経由ではなく引数配列で起動します。
- 交換ファイルにはスレURLとタイトルが入るため、自分だけがアクセスできるフォルダを使ってください。
- SikiのプラグインAPIには互換性保証がありません。Siki更新後にプラグイン一覧へ表示されない場合は、フォルダ配置、`package.json`、Sikiのログを確認してください。
- PCツールはSikiのバックアップを読み取り専用で扱います。Siki・ChMateの履歴データベースを直接書き換えません。

## 困ったとき

| 症状 | 確認すること |
| --- | --- |
| プラグインが一覧にない | `plugins/siki-haiagaru-sync/` の直下に `index.js` と `package.json` があることを確認してSikiを再起動してください。 |
| 定期処理が始まらない | `sync-config.json` のJSON形式と3つの既存フォルダ、Pythonの実行名を確認してください。Android側でも交換フォルダを選び、アクセスを許可する必要があります。 |
| `py` や `python3` が見つからない | Python 3.10以降をインストールしてください。Windowsで `python --version` が3.10以上なら、`py` を `python` に置き換えられます。 |
| GitHubで404になる | 公開リポジトリ名 `areteruhiro/siki-haiagaru-sync` とURLを確認してください。閲覧に招待は不要です。 |
| 交換フォルダにファイルがない | PC側はSiki起動中に、Android側はOSの定期ジョブ実行時に更新されます。両方の間隔が経過するまで待ってください。 |

更新時に履歴が一致しない場合や手動で使う場合は、[手動交換とSync2chの説明](docs/manual-exchange.md)を参照してください。
