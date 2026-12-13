# SikiとChMateで閲覧履歴を相互に渡す（試験中）

PC版SikiとChMateの閲覧履歴を、選択したフォルダ内のファイルで交換するツールです。手動交換と、両端末で間隔を設定する定期交換に対応します。PC側のプラグインはSiki起動中に動きます。

**同期するデータ**　スレURL、タイトル、最後に開いた時刻です。既読レス番号、レス本文、お気に入り、Cookie、ログイン情報は交換しません。お気に入りは既存のSync2chに対応しています。

## ★を付けたお気に入りも同期したい場合

SikiとChMateには標準でSync2ch連携があります。両アプリで共通して扱えるのはお気に入りです。ChMateの同期対象にはその未読数も含まれますが、★0のスレは対象外です。Sikiが公式に案内している対象はお気に入りで、★の段階をフォルダに対応させます。通常の閲覧履歴を渡す場合は、この下のJSON手順を使います。[ChMate公式の同期対象](https://chmate.airfront.co.jp/docs/sync2ch/)・[Siki公式のお気に入り同期](https://sikiapp.net/bookmarks/)

1. Sync2chを利用する場合は、アカウントのIDとAPI接続用パスワードを用意します。[Sync2ch利用案内](https://sync2ch.com/node/1)
2. ChMate本体のSync2ch設定に入力し、同期したいスレに★を付けて、HOMEで巡回します。通常のSync2chサービスを使う場合、「API」欄は空欄です。
3. SikiのSync2ch設定で同じアカウントを設定します。お気に入りパネルで対象の同期を有効にし、メニューから同期を実行します。ChMateとの同期ではフォルダ構造が★別に変わる場合があります。[設定方法とフォルダの扱い](https://chmate.airfront.co.jp/docs/sync2ch/)

閲覧履歴の交換ツールはSync2chへの送受信やXML変換を行いません。スマホからの書き出し対象はChMateが端末に保持していて、閲覧時刻と公開スレURLを取得できた履歴です。削除済みの履歴やPC側だけに残っているデータをスマホで復元する機能はありません。

## 1. 必要なものをそろえる

- **PC**　Windows、macOS、Linuxのいずれか。Siki 0.43.14の標準バックアップで確認しています。
- **Python 3.10以降**　PCで変換ツールを動かすために使います。インストール済みなら入れ直す必要はありません。[Python公式ダウンロード](https://www.python.org/downloads/)
- **Androidスマホ**　「Siki PC版の閲覧履歴を開く（試験中）」を含むHaiagaru開発版が必要です。今回の変更を含む一般向けAPK・パッチはまだ配布していません。
- **このツール**　このページ上部の緑色の **Code → Download ZIP** を押し、ダウンロードしたZIPを展開します。手動利用では siki_export.py と siki_open.py を使います。定期同期ではリポジトリ全体をSikiのプラグインフォルダへコピーします。

## 2. Sikiで履歴の入ったバックアップを用意する

1. PCのSikiでスマホからも開きたいスレを一度開きます。
2. Sikiのメインメニューから **設定のバックアップ** を実行します。自動バックアップを使う場合は、そのスレを開いた後に作成されたものを選びます。
3. 保存先が分からないときは、Sikiの **Tools → Home Path** からホームフォルダを開き、`backup` フォルダを確認します。保存先を変更している場合は指定先を開きます。
4. 最新のバックアップZIPの**コピー**を、手順1で展開した `siki_export.py` と同じフォルダに置きます。コピーの名前を `Siki-backup.zip` にします。拡張子を非表示にしている環境では、名前の末尾が `.zip.zip` にならないようにしてください。

手動バックアップは通常 `backup_日付.zip`、自動バックアップは `日付.zip` という名前です。変換にはZIPのまま使います。[Siki公式のバックアップ説明](https://sikiapp.net/settings/)

## 3. スマホに渡すファイルを作る

先ほどのフォルダの中に `exchange` という空のフォルダを作ります。次の配置になれば準備完了です。

```text
siki_export.py
Siki-backup.zip
exchange/
```

**Windows**　この3つが見えるエクスプローラーのアドレス欄に `powershell` と入力してEnterを押します。開いた画面で次の2行を順番に実行してください。

```powershell
py -3 --version
py -3 siki_export.py "Siki-backup.zip" "exchange"
```

**macOS・Linux**　ターミナルを開き、`cd` と半角スペースを入力し、`siki_export.py` があるフォルダをターミナルにドラッグしてEnterを押します。続いて次の2行を実行してください。

```sh
python3 --version
python3 siki_export.py "Siki-backup.zip" "exchange"
```

1行目でPythonのバージョン、2行目で **書き出し完了（○件）** と表示されます。`exchange` を開き、**siki-reading-history.v1.json** ができていれば成功です。中身が同じ場合の **変更なし（○件）** も正常です。

## 4. スマホに渡してHaiagaruで開く

1. **USBで渡す場合**　スマホをPCにつないで「ファイル転送」を選び、できたJSONファイルをスマホの「ダウンロード」にコピーします。
2. **MEGAで渡す場合**　JSONファイルを自分のMEGA同期フォルダにコピーします。アップロード後、スマホのMEGAからファイルをダウンロードします。転送するのはこのJSONファイル1個です。中には閲覧したスレのタイトルとURLがあるため、自分だけがアクセスできる場所を選んでください。
3. ChMateの **Haiagaru設定 → バックアップ・機種変更 → Siki PC版の閲覧履歴を開く（試験中）** をタップします。標準UIで設定項目が直接並ぶ場合は、同名のボタンを探してください。HaiagaruのMEGAバックアップ設定や自動同期の有効化は不要です。
4. Androidのファイル選択画面で **ダウンロード → siki-reading-history.v1.json** を選びます。「Sikiの閲覧履歴（試験中）」にスレ名とサイト名が並びます。読みたいスレを選ぶとChMateで開きます。

## スマホで読んだスレをPCで開く

1. スマホの **Haiagaru設定 → バックアップ・機種変更 → Siki PC版へ閲覧履歴を書き出す（試験中）** をタップします。
2. 保存画面で「ダウンロード」を選び、初期の名前 **chmate-reading-history.v1.json** で保存します。書き出し完了の表示を確認してください。
3. USBまたは自分のMEGAを使い、そのファイルをPCの `siki_open.py` があるフォルダにコピーします。
4. 手順3と同じ方法でターミナルを開き、Windowsは `py -3 siki_open.py "chmate-reading-history.v1.json"`、macOS・Linuxは `python3 siki_open.py "chmate-reading-history.v1.json"` を実行します。
5. スレ名の一部を入力してEnterを押します。全件表示するには空のままEnterを押します。開きたいスレの番号を入力するとURLが出るので、SikiのURL欄に貼り付けてEnterを押してください。

直接Sikiを起動したい場合は、上のコマンド末尾に `--siki "Siki本体の実行ファイルのパス"` を追加します。Windowsはインストール先の `Siki.exe`、macOSはアプリ内の実行ファイル（例 `/Applications/Siki.app/Contents/MacOS/Siki`）、Linuxは使用中のSiki実行ファイルを指定します。選んだスレ1件をSikiの起動オプションで渡します。[Siki公式の起動オプション](https://sikiapp.net/startup/)

PCから渡すファイルは **siki-reading-history.v1.json**、スマホから渡すファイルは **chmate-reading-history.v1.json** です。どちらも反対側の履歴を一覧で参照する方式です。閲覧履歴データベース全体の統合や、バックグラウンドの常時同期は行いません。

## 定期同期を有効にする

スマホ側の設定で共有フォルダを選び、Androidの定期ジョブを設定できます。PC側は、Siki起動中に動く公式のstartupプラグインを使います。SikiのプラグインAPIは互換性保証がないため、このプラグインはネットワークを使わず、ファイル交換の実行だけを担当します。プラグインは指定したPythonだけを起動し、引数は配列で渡します。シェルは使いません。[Siki公式プラグイン仕様](https://sikiapp.net/plugin-development/)

1. Sikiで **Tools → Home Path** を開きます。そのプロファイルの `plugins` フォルダに、このリポジトリのファイルを `siki-haiagaru-sync` というフォルダ名で展開します。Windowsでは、ZIP内のフォルダではなく、その中にあるファイル一式をコピーします。
2. `sync-config.example.json` をコピーし、同じ場所に `sync-config.json` として保存します。配布済みツールを直接更新するときに自分の設定が消えないよう、この名前はGitで管理していません。
3. `backupDirectory` をSikiの設定バックアップZIPの保存先、`exchangeDirectory` をPCとスマホで共有するフォルダ、`receivedDirectory` をPCでスマホから受け取るファイルの保存先に変更します。MEGAを使う場合、`exchangeDirectory` にはMEGAデスクトップの同期フォルダ内に作った専用フォルダを指定します。スマホのHaiagaru設定でも**同じ場所**を選びます。PC側の `receivedDirectory` は共有フォルダ外に置くと、スマホへ再送する履歴とPCで受け取った履歴を分けられます。
4. Pythonが見つからない環境では `pythonExecutable` にPython実行ファイルを指定します。Windowsは `py` と `["-3", "-I"]`、macOS/Linuxは `python3` と `["-I"]` が標準例です。
5. `intervalMinutes` を15～1440分に設定します。Sikiの **設定 → プラグイン** で siki-haiagaru-sync を有効化して再起動します。Sikiが起動している間、指定間隔で交換フォルダを確認します。スマホ側は**Siki PC版との定期同期（試験中）**から1・6・24時間を選びます。
6. PC → スマホは siki-reading-history.v1.json、スマホ → PCは chmate-reading-history-日時.v1.json が交換フォルダに置かれます。プラグインはスマホから受け取った最新ファイルを receivedDirectory の chmate-received.v1.json に保存します。同期設定と同じフォルダにある siki_open.py を実行すると、受信済みの履歴一覧を表示します。

初回にフォルダへのアクセス権を許可し、両側の定期処理が実行されてからファイルが揃います。AndroidはOSの省電力制御により実行時刻が前後します。PC側のプラグインはSikiが終了している間は動作しません。Sikiの更新でプラグインAPIに変更があれば、プラグインの更新後に再起動してください。

## 次回、新しく読んだスレを反映するには

新しいSikiバックアップで手順2～4を繰り返します。毎回MEGAを使う場合は、変換コマンド最後の `"exchange"` を、自分のMEGA同期フォルダ内に作った交換用フォルダのパスに置き換えられます。PC上の出力先を固定すると、変換後のコピーを省けます。

## 困ったとき

| 表示や症状 | 確認すること |
| --- | --- |
| GitHubで404になる | 招待を受けたアカウントでログインして、このリポジトリを開いてください。 |
| `py` や `python3` が見つからない | Pythonをインストールし、ターミナルを開き直してください。Windowsで `python --version` が3.10以上を示す場合は `py -3` を `python` に置き換えられます。 |
| `siki_export.py` が見つからない | ツールを展開したフォルダでターミナルを開いてください。ZIPの中を直接表示している場合は、先に展開します。 |
| 「書き出せませんでした」 | Sikiが作ったZIPを選んだか、名前と出力フォルダが合っているかを確認してください。対象上限はバックアップ128 MiB、履歴DB 16 MiB、出力8 MiB、最新1万行です。対応する履歴が0件の場合も保存を中止します。 |
| Haiagaruのボタンがない | 対応する開発版が必要です。PCツールの導入だけではスマホの設定項目は増えません。 |
| ファイル選択で一覧が開かない | ファイル名を確認してください。スマホで選ぶのは変換後のJSONです。MEGAを使った場合はスマホへのダウンロード完了を確認してください。 |
| 新しいスレが一覧にない | 該当スレを開いた後のバックアップから再度変換し、スマホ側でも最新のJSONを選び直してください。 |

PCツールは実行時だけ動作し、通信やアカウントへのログインを行いません。Sikiのバックアップは読み取り専用で扱います。交換形式が対応外の場合は既存の出力を維持します。
