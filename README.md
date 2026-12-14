# Siki・ChMate 同期プラグイン（試験中）

PC版SikiとAndroid版ChMateの間で、スレの**お気に入り・閲覧履歴・既読位置**をMEGA経由で自動同期します。PCとスマートフォンの両方で同期設定を有効にしてください。

同期する情報はスレURL、タイトル、最終閲覧時刻、お気に入りの★段階、既読レス数です。レス本文、投稿内容、Cookie、認証情報、設定は同期しません。

## 1. Sikiプラグインを適用する

定期同期を使う場合は、最初にPC版Sikiへプラグインを入れます。Siki 0.43.14を対象にしています。Sikiの汎用プラグインAPIには正式な互換性保証がないため、Siki更新後に動かなくなった場合はプラグインも更新してください。[Siki公式のプラグイン配置・有効化方法](https://sikiapp.net/plugin-development/)・[Home Pathとファイル構成](https://sikiapp.net/settings/)

### セットアップツールを使う

1. [Windows用セットアップ（64ビット）](https://github.com/areteruhiro/siki-haiagaru-sync/releases/latest/download/Siki-Haiagaru-Setup.exe) をダウンロードします。Sikiを終了してから、ダウンロードしたファイルを起動します。同期用のPythonとNode.jsライブラリは同梱されています。
2. 自動表示されたSikiのプロファイルを確認します。Sikiで保存先を変更している場合は **Tools → Home Path** と同じフォルダを選択します。**Plugin Directory** を変更している場合は、そのフォルダも指定します。
3. 同期間隔を選んで **セットアップ** を押します。初期値は10分です。プラグインを配置し、MEGA同期用の設定を作成します。更新時は保存済みのログイン状態を引き継ぎ、変更前のプラグインをバックアップします。
4. Sikiを起動し、**設定 → プラグイン** で **siki-haiagaru-sync** を有効にして再起動します。MEGAログイン画面が開いたら、スマートフォンと同じアカウントでログインします。

macOS・Linuxでは、Python 3.10以降とTk、Node.jsを用意して、展開したソースフォルダ内で `python3 setup_sync.py` を実行できます。

セットアップツールをソースからビルドするには、Python環境に `pyinstaller==6.19.0` をインストールし、Node.jsを利用できる状態で `python build_setup.py --output dist` を実行します。実行ファイルはビルドを実行したOS・アーキテクチャ向けに生成されます。

### 手動でプラグインを配置する

1. GitHubリポジトリの **Code → Download ZIP** からZIPをダウンロードして展開します。
2. Sikiの **Tools → Home Path** を開き、その中の `plugins` フォルダを開きます。なければ作成します。
3. `plugins` の中に `siki-haiagaru-sync` フォルダを作り、ZIP内のファイルをその中へコピーします。`index.js` と `package.json` が直接見える配置にしてください。
4. プラグインからMEGAへ直接ログインするため、[Node.js](https://nodejs.org/)をインストールし、プラグインフォルダで依存ライブラリをインストールします。

```sh
npm ci --omit=dev --ignore-scripts
```

### 同期設定を作る

1. `sync-config.example.json` を複製して同じフォルダに `sync-config.json` として保存します。
2. `exchangeDirectory` に、事前に作成したローカル作業フォルダを指定します。
3. `profileDirectory` を省略すると、通常の配置ではプラグインフォルダからSikiのプロファイルを自動判定します。Sikiで独自のHome PathやPlugin Directoryを使っている場合は、実際のSikiプロファイルのパスを明示してください。プロファイルに `pastlog.sqlite` があることを確認します。
4. `pythonExecutable` と `pythonArgs` を環境に合わせます。Windowsの例は `py` と `["-3", "-I"]`、macOS/Linuxは `python3` と `["-I"]` です。
5. `intervalMinutes` はPC側の同期確認間隔です。5〜1440分を指定できます。例では10分です。
6. `megaDirect` は `true` にします。MEGA保存先は `Haiagaru/SikiSync` に固定されます。

設定例です。`<...>` を実在するフォルダへ置き換えてください。

```json
{
  "profileDirectory": "<Sikiのプロファイルフォルダ>",
  "exchangeDirectory": "<プラグインのローカル作業フォルダ>",
  "pythonExecutable": "py",
  "pythonArgs": ["-3", "-I"],
  "intervalMinutes": 10,
  "megaDirect": true
}
```

ローカルフォルダで旧形式の閲覧履歴を交換する場合は、[手動交換の手順](docs/manual-exchange.md)を参照してください。MEGAデスクトップアプリで同じ `SikiSync` フォルダを同時に同期しないでください。

### Sikiで有効にする

1. Sikiの **設定 → プラグイン** で **siki-haiagaru-sync** を有効にします。
2. Sikiを再起動します。未ログインならプラグインがMEGAログイン画面を開きます。ChMate側と同じMEGAアカウントを入力してください。
3. Sikiを起動している間、指定間隔でMEGAを確認し、Sikiの履歴・既読位置へ反映します。PCがオフ、スリープ中、Siki終了中はPC側の同期は動きません。

## 2. Android側を設定する

1. ChMateの **Haiagaru設定 → バックアップ・機種変更 → Siki PC版とのMEGA同期（試験中）** を開きます。
2. MEGAバックアップ・同期の追加パッチを適用し、PC側と同じMEGAアカウントへログインします。
3. **今すぐ同期**を一度実行します。Androidの定期同期は15〜1440分の間で指定できます。Androidの省電力機能が実行時刻を調整するため、指定時刻どおりの実行は保証されません。
4. PC側の同期間隔は `sync-config.json` の `intervalMinutes` で別に指定します。

## 同期の扱い

- 同じスレの閲覧時刻は新しい方を採用します。
- ChMateへの反映では、既読レス数を減らさず現在位置を保護します。Sikiの既読情報は更新時刻を比較し、同時刻なら既読レス数の大きい方を使います。
- お気に入りは追加型です。ChMateでは★段階の大きい方を使います。Sikiではすでに登録済みの★とフォルダ配置を保持します。お気に入りの削除や★段階を下げる操作は他端末へ伝えません。
- 旧版の閲覧履歴JSONは初回同期時に読み込み、新しい統合形式へ移行します。旧ファイルは移行後もMEGA上に残ります。
- 交換ファイルは `Haiagaru/SikiSync` に統合できた版から整理し、直近のファイルは保持します。

お気に入りの削除や既読位置の巻き戻しまで同期するには、削除記録・変更履歴の同期方式が必要です。この試験版では他端末の既存データを誤って消さないよう、削除は伝播させません。

## セキュリティと互換性

- MEGA直接接続には、バージョンを固定した非公式Node.jsライブラリ [`megajs`](https://mega.js.org/docs/1.0/api) を使います。
- MEGAログイン画面の「メールアドレスとパスワードを保存する（自己責任）」は初期オフです。オンにしてログインに成功すると、このPCのOSの暗号化機能で保存し、次のログイン画面で入力欄に復元します。2段階認証コードはその都度入力してください。
- 保存を解除するにはログイン画面でチェックを外すか、「保存済みのログイン情報を削除」を押します。Sikiを終了してプラグインフォルダ内の `.siki-haiagaru-mega-credentials.v1.enc` を削除することもできます。MEGAセッションは別に保存され、`.siki-haiagaru-mega-session.v1.enc` を削除すると次回起動時にログイン画面を開けます。
- OSの暗号化ストレージが利用できない環境では、ログイン情報の保存ボタンが無効になり、Siki再起動後に再ログインが必要です。
- Sikiのお気に入りはSiki本体の追加コマンド経由で登録し、`bookmark.db` を直接編集しません。Sikiの内部イベント仕様に依存するため、Siki更新時に互換性が変わる可能性があります。既存のお気に入りフォルダは移動しません。
- Sikiの `pastlog.sqlite` と `threadread.sqlite` へ同期データを反映します。SQLiteのトランザクションとロック待ちを使い、Sikiの稼働中に書き込みます。
- 同期ファイルにはURL・タイトル・時刻・★段階・既読レス数が含まれます。MEGAアカウントとPCのログイン状態を保護してください。

## 困ったとき

| 症状 | 確認すること |
| --- | --- |
| プラグインが一覧に出ない | `plugins/siki-haiagaru-sync/` 直下に `index.js` と `package.json` があることを確認し、Sikiを再起動します。 |
| MEGAログイン画面が出ない | `megaDirect` が `true` か、`npm ci --omit=dev --ignore-scripts` が成功したか確認します。 |
| PC側で履歴や位置が反映されない | `profileDirectory` に現在利用中のSikiプロファイルを指定し、その中に `pastlog.sqlite` と `threadread.sqlite` があることを確認します。 |
| Androidで同期できない | MEGA追加パッチが適用済みで、MEGAバックアップ設定とSiki同期設定が同じアカウントを使うことを確認します。 |
| 10分間隔でPC同期されない | Sikiが起動中であることを確認します。Sikiを終了した状態やPCスリープ中には同期されません。 |

## 手動交換・Sync2ch

手動交換とSync2chの説明は[こちら](docs/manual-exchange.md)です。

## 依存ライブラリ

`megajs` とその依存ライブラリは、それぞれのnpmパッケージに記載されたライセンスに従います。
