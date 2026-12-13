# Siki / Haiagaru 連携（試験中）

Siki PC版の標準バックアップZIPから閲覧履歴を抽出するPC側ツールです。Windows、macOS、Linuxで共通のPython標準ライブラリを使用します。試験版の対象は実物で形式を確認したSiki 0.43系のバックアップです。

## 閲覧履歴を書き出す

Sikiの「設定のバックアップ」で作ったZIPと、既存の出力フォルダを指定します。Python 3.10以降が必要です。

```text
python siki_export.py Siki-backup.zip exchange-folder
```

出力先には `siki-reading-history.v1.json` を作成します。同じ内容なら再書き込みしません。MEGAを使う場合は、MEGAデスクトップアプリで同期しているフォルダの中に専用の交換先を作り、指定します。

## 交換ファイル

バージョン1は `format`、`version`、`entries` を持ちます。各行は公開スレッドのHTTP(S) URL、タイトル、Siki側の更新時刻をミリ秒で保持します。URLに含まれる認証情報、クエリ、フラグメントは引き継ぎません。Cookie、MEGA認証情報、投稿本文、添付ファイル、バックアップ全体は交換ファイルに含めません。

Siki側のデータ形式に変更があった場合は、読み取り側のアダプターを更新します。交換ファイルの形式はSikiの内部形式と独立しており、対応外の版や壊れたバックアップを検出した場合は既存の出力を維持します。常駐プロセスやネットワーク通信はありません。

対応するHaiagaru開発版では、バックアップ・復元の「Siki PC版の閲覧履歴を開く（試験中）」を選び、Androidのファイル選択画面で交換ファイルを開きます。履歴は更新日時順に表示され、項目を選ぶとChMateでスレを開けます。同期フォルダの変更を見るときはファイルを開き直してください。お気に入り・既読位置の同期とSikiへの書き戻しは未実装です。SikiArc標準のGoogle Drive同期とは別の方式です。

- [Sikiのバックアップとファイル構成](https://sikiapp.net/settings/)
- [Sikiプラグイン公開仕様](https://sikiapp.net/plugin-development/)
