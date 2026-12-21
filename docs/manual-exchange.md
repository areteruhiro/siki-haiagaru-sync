# 手動交換とSync2ch

このページでは、Sikiプラグインを使わずに閲覧履歴のファイルを手動で渡す方法と、お気に入りをSync2chで同期する方法を説明します。定期同期プラグインの導入手順は[メインREADME](../README.md)を参照してください。

## 手動交換に必要なもの

- Windows、macOS、LinuxのいずれかのPC
- Python 3.10以降
- Siki 0.43.14で作成した標準バックアップZIP
- Haiagaruで「Siki PC版の閲覧履歴をChMate標準履歴に追加」を使える版
- このリポジトリのファイル

閲覧履歴ファイルには公開スレURL、タイトル、最後に開いた時刻が入ります。自分だけがアクセスできる場所で扱ってください。レス本文、既読位置、Cookie、ログイン情報は含みません。

## PCのSikiからスマホへ渡す

### 1. Sikiバックアップを用意する

1. PCのSikiで、スマホからも開きたいスレを一度開きます。
2. Sikiのメインメニューから **設定のバックアップ** を実行します。自動バックアップを使う場合は、対象スレを開いた後に作られたファイルを選びます。
3. 保存先が分からない場合は、Sikiの **Tools → Home Path** を開き、`backup` フォルダを確認します。バックアップ先を変更している場合は設定したフォルダを開いてください。
4. 最新バックアップZIPのコピーを、リポジトリを展開した `siki_export.py` と同じフォルダに置き、`Siki-backup.zip` に名前を変更します。元のZIPはそのまま残してください。

手動バックアップは通常 `backup_日付.zip`、自動バックアップは `日付.zip` という名前です。[Siki公式バックアップ説明](https://sikiapp.net/settings/)

### 2. 履歴ファイルを作る

リポジトリを展開したフォルダに `exchange` という空のフォルダを作ります。

```text
siki_export.py
Siki-backup.zip
exchange/
```

**Windows**では、エクスプローラーでこのフォルダを開き、アドレス欄に `powershell` と入力してEnterを押します。次を順番に実行します。

```powershell
py -3 --version
py -3 siki_export.py "Siki-backup.zip" "exchange"
```

**macOS/Linux**ではターミナルを開き、`cd` と半角スペースの後にリポジトリフォルダをドラッグしてEnterを押します。次を順番に実行します。

```sh
python3 --version
python3 siki_export.py "Siki-backup.zip" "exchange"
```

`exchange` フォルダに **siki-reading-history.v1.json** ができれば成功です。「変更なし」と表示された場合も正常です。

### 3. Androidへ渡してChMateで開く

1. USBを使う場合はスマホをPCにつないで「ファイル転送」を選び、JSONをスマホの「ダウンロード」にコピーします。MEGAを使う場合は、JSONを自分のMEGA同期フォルダへコピーし、スマホへダウンロードします。
2. ChMateの **Haiagaru設定 → バックアップ・機種変更 → Siki PC版の閲覧履歴をChMate標準履歴に追加** をタップします。
3. Androidのファイル選択画面で「ダウンロード」から `siki-reading-history.v1.json` を選びます。
4. 読み込んだスレがChMateの標準閲覧履歴へ追加されます。追加件数は完了メッセージで確認できます。

## スマホで読んだスレをPCへ渡す

1. ChMateの **Haiagaru設定 → バックアップ・機種変更 → ChMate閲覧履歴をSiki PC標準履歴用に書き出す** をタップします。
2. 初期名 `chmate-reading-history-<時刻>.v1.json` のファイルを、PC版プラグインが接続するMEGA共有フォルダへ保存します。端末からそのフォルダを選べない場合は、ダウンロードへ保存してからMEGAへアップロードしてください。
3. PC側に [Siki/ChMate同期プラグイン](https://github.com/areteruhiro/siki-haiagaru-sync) を導入し、MEGA接続と「Sikiの標準履歴・既読位置にも反映する」を有効にします。次回同期でSiki標準の「最近読んだスレッド」へ追加されます。

JSONファイルを `siki_open.py` に渡す従来手順は、選択したURLを開くだけで標準履歴へ登録しません。標準一覧への反映にはPC側プラグインと上記の同期手順を使ってください。

従来のURL起動手順を使う場合は、WindowsではPowerShell、macOS/Linuxではターミナルで次を実行します。

```powershell
py -3 siki_open.py "chmate-reading-history-1730000000000.v1.json"
```

実行時は例の日時部分を、書き出したファイルの実際の13桁の数字に置き換えてください。macOS/Linuxでは `python3 siki_open.py "chmate-reading-history-1730000000000.v1.json"` を実行します。スレ名の一部を入力してEnterを押し、開きたいスレの番号を選びます。空のままEnterを押すと全件を表示します。選択したURLはSikiのURL欄に貼り付けて開けます。

Sikiを直接起動する場合は、コマンド末尾に `--siki "Siki実行ファイルのパス"` を追加します。Windowsでは `Siki.exe`、macOSでは例として `/Applications/Siki.app/Contents/MacOS/Siki`、Linuxでは使用中の実行ファイルを指定します。[Siki公式の起動オプション](https://sikiapp.net/startup/)

## Sync2chでお気に入りを同期する

SikiとChMateの標準Sync2ch連携では、お気に入りを同期できます。通常の閲覧履歴ファイル交換とは別の機能です。ChMateでは★0のスレはSync2chの対象外です。[ChMate公式の同期対象](https://chmate.airfront.co.jp/docs/sync2ch/)・[Siki公式のお気に入り同期](https://sikiapp.net/bookmarks/)

1. [Sync2ch利用案内](https://sync2ch.com/node/1)を確認し、アカウントIDとAPI接続用パスワードを用意します。
2. ChMate本体のSync2ch設定に入力し、同期したいスレに★を付けてHOMEで巡回します。通常のSync2chサービスを使う場合、「API」欄は空欄にします。
3. SikiのSync2ch設定に同じアカウントを入力します。お気に入りパネルで対象の同期を有効にし、メニューから同期を実行します。同期後にお気に入りのフォルダ構成が★別に変わる場合があります。[ChMateの設定方法とフォルダの扱い](https://chmate.airfront.co.jp/docs/sync2ch/)

## 制約と困ったとき

- Sikiのバックアップから読み取れる履歴だけを書き出します。バックアップ作成後に読んだスレは、新しいバックアップで再度変換してください。
- ChMate側は端末に残っていて、閲覧時刻と公開スレURLを取得できる履歴を書き出します。削除済みの履歴やPCだけに残る履歴をスマホへ復元することはできません。
- バックアップの上限は128 MiB、履歴DBは16 MiB、出力は8 MiB、最大行数は1万件です。対応する履歴が0件なら出力を中止します。
- `py` や `python3` が見つからない場合はPython 3.10以降をインストールして、ターミナルを開き直してください。
- `siki_export.py` が見つからない場合は、ZIPを展開して、そのフォルダでターミナルを開いているか確認してください。
- 新しいスレが一覧にない場合は、対象スレを開いた後のSikiバックアップを使って再変換してください。

この手動交換用Pythonツールは実行時にネットワークやアカウントへのログインを行いません。Sikiのバックアップは読み取り専用で扱い、交換形式が対応外の場合は既存の出力を維持します。
