---
name: form-rewind
description: form-rewind (フォームの入力を「すべてのフィールドを保存」で保存し、オートロードで入れる Chrome 拡張 MV3) を直すとき・機能を足すときに使う。自動保存を持たない理由、欄の列挙と保存キー、オートロード・編集画面・エクスポートの設計、暗号化しない理由、E2E の回し方、ハマった点。
---

# form-rewind の実装メモ

「AutoFormer+」の「すべてのフィールドを保存」+オートロードを作り直したもの。
コードは参考にしただけで写していない(ライセンス不明)。機能一覧は README.md。

## 自動保存を持たない理由

「フォームキーパー」(入力自動保存の拡張。開発元のリポジトリが無く、自動更新で中身が変わるのが不安)にあった
自動保存・復元バナー・履歴・差分・固定は持たない。

- **「今の入力を『すべてのフィールドを保存』で明示的に保存する」だけで要件が足りる。**
  押し忘れたときの救済(タブを閉じた・クラッシュ・送信失敗)が無いことは承知のうえ
- 自動保存は、ページごとの「自動で保存しています」の通知が煩わしい
- 履歴(復元・差分・固定・削除)は、リンクを押すと何が起きるのか分かりにくく、自動保存が無ければほとんどのサイトで空になる

自動保存の類を足す話が出たら、これを踏まえて相談する。

## ファイル構成

```
manifest.json      MV3。permissions は storage / unlimitedStorage のみ。CSP で connect-src 'none'
src/settings.js    設定の既定値。モジュールにせず globalThis に置く(content script・SW・画面の全部から読むため)
src/fields.js      欄の列挙・値の読み書き。DOM を触るのはここだけ
src/page-ui.js     ページ右下の通知(shadow root)
src/content.js     各フレームの本体。すべてのフィールドを保存/読み込み/消去・オートロード
src/background.js  service worker。fieldSets の読み書き・送り主の検証・インポート検査・バッジ・ショートカット・2.0 からの片付け
src/db.js          IndexedDB(fieldSets)
src/popup.*        ポップアップ(保存・読み込み・消去・オートロードの切り替え)
src/options.*      設定画面
src/saved-fields.* 「すべてのフィールドを保存」の中身を表で見せて編集する画面
src/export-file.js エクスポートの書き出し先(選んだフォルダのハンドルとファイル名)の記憶と上書き
test/e2e.js        E2E。test/fixture.js がテスト用サーバ(8766)
icons/icon.svg     アイコンのソース。PNG は rsvg-convert で書き出す
```

## データ

| 置き場所 | 中身 |
| --- | --- |
| IndexedDB `form-rewind` / `fieldSets` | すべてのフィールドを保存の中身。キーは origin、`entries` は「フォーム名@タグ:type@name」→ 値 |
| `chrome.storage.local` `settings` | `autoload` だけ |

### 2.0 からの片付け

DB は版 2。`onupgradeneeded` で版 1 の `snapshots`(自動保存の履歴)を消し、`fieldSets` は無ければ作る。
使わなくなった設定キー(`OBSOLETE_SETTINGS`)は background.js が**起動のたびに**消す(あれば)。
`onInstalled` にしなかったのは、ブラウザの再起動で読み込み直したときなどに来ないため。

**注意点:** Playwright で古い版を入れたプロフィールのまま新しいファイルで起動し直すと、
service worker は古いコードのまま動く(manifest の version だけ新しい)。`chrome.runtime.reload()` を
呼ぶと `--load-extension` で入れた拡張は無効になる。なので更新の通しの E2E は無く、版上げは
db.js を普通のページで読み込んで確かめる。

## 暗号化しない理由

フォームキーパーは AES-GCM で暗号化しているが、**マスターパスワード未設定時は鍵を
`chrome.storage.local` に平文で置く**。暗号文と同じプロフィールのフォルダにあるので、
ディスクを読める相手には鍵ごと読まれる。他サイトや他の拡張は元から拡張の IndexedDB を読めない。
つまりパスワードなしの暗号化は難読化にしかならない。パスワード必須にすると、ブラウザを
再起動するたびにロック解除が要り、オートロードが使えなくなる。
そのため **暗号化しない・ディスクは OS(FileVault)に任せる**。

保存しないものは**パスワード欄だけ**。カード番号・ワンタイムコードなどは
保存する(使う人の判断に任せる)。hidden・file・ボタンは値を入れられないので対象外。
検索ボックスは安全のためではなく、オートロードで前の検索語が入るのを防ぐために外している。

## 欄の列挙と書き込み(fields.js)

- shadow root の中の欄も拾う。位置は `tag[n]/tag[n]/...` の自前のパスで、shadow root をまたぐ所に `#shadow` を挟む。
  パスは name も id もラベルも無い欄の保存キーにだけ使う。
- 「パス → id → name → ラベル」の順に欄を突き合わせる仕組みは持たない。保存キーで引くので要らない。
- 値の書き込みは React 対策でプロトタイプの `value` setter を呼んでから input/change を送る。
- **チェックボックス・ラジオは `click()` で切り替える。** `checked` を書いてから click を送ると
  React 側で二重に反転する。
- contenteditable は innerHTML で保存し、書き戻すときは script/iframe/on* 属性などを落としてから入れる。

### 初期値から変わったか(isChanged)

オートロード・Shift 読み込みで、選択式の欄を入力済みとみなすかに使う。**`selected` 属性が1つもない `<select>` は
`defaultSelected` が全部 false**になるので、素直に `selected !== defaultSelected` を比べると
「先頭が選ばれているだけ」で変更あり扱いになる(オートロードがセレクトを入力済みとみなして
飛ばしてしまう)。default が無いときは「単一選択なら先頭」を初期値として比べる。

## 送り主の検証

ページ(content script)から受けるのは `CONTENT_MESSAGES` の4種類だけ。GET/SAVE/CLEAR_FIELD_SET は
**送り主のオリジンと、メッセージ中の origin が一致するか**を見る。
これがないと、あるサイトのページが他サイトの保存したフィールドを読めてしまう。
ページの情報・統計・編集画面の保存・エクスポート/インポートは拡張機能のページからだけ受ける。

## iframe

- content script は `all_frames: true`。ポップアップの保存・読み込み・消去はタブの全フレームへ送り、
  各フレームが自分のオリジンの分を扱う。通知は最上位のフレームだけが出す。

## すべてのフィールドを保存 / オートロード

AutoFormer+ を読んだうえでの仕様:

- **サイト(オリジン)ごとに1組・欄ごとに上書き。** キーは `フォーム名@タグ:type@name`。
  URL を含めないので、同じ name なら同じサイトの別ページでも入る。name も id も無い欄は
  ラベル、それも無ければ「ページ+パス」をキーにする(AutoFormer+ は全部 `unknown` に潰れる)。
- ラジオはチェックされたものだけ保存し、同じグループの古い記録は消す(残すと読み込みで勝ち負けが決まらない)。
- **オートロードは初期値オン、ただし空欄にだけ・1つの欄に1回だけ入れる。** AutoFormer+ は
  フォームが足されるたびに全欄を上書きするので、打った内容が後から消える。
  後から描かれる欄は MutationObserver で拾う(入力欄を含むノードが足されたら 300ms 後に読み込み)。
- 手動の「すべて読み込む」は入力済みの欄も上書きする。Shift を押しながらだと空欄だけ。
- 右クリックの「この欄だけ保存/読み込み」は入れない(不要)。
- ショートカットは3つ登録してあるがキーは割り当てない。名前の先頭の `01_` などは
  `chrome://extensions/shortcuts` の並び順をそろえるため。

### 編集画面(saved-fields.*)

Lightning AutoFill の Form Fields 画面(ルールを表で並べ、行ごとに直接編集・保存/元に戻す)に倣っている
(ポップアップだけでは、何が保存されていて自動で入るのか分からないため)。

- 列は 種類・項目・値・自動・削除。項目名はラベル、無ければキーの name。
  **ラジオだけは name を項目名にする**(ラジオのラベルは選択肢の名前で、設問が分からないため)。
  ラジオの「どれを選ぶか」は選択肢の一覧を保存していないので編集できない。ページで選び直して保存し直してもらう。
- セレクトは表示名で編集し、`value` と `text` の両方に入れる。読み込み側は value → 表示名の順に選択肢を探すので当たる。
- **「自動」を外すと `entry.auto = false`。** オートロードは飛ばし、手動の読み込みでは入れる。
  ページで「すべてのフィールドを保存」し直すと entries が丸ごと差し替わるので、SW の saveFieldSet で
  **既存の `auto: false` を引き継ぐ**(引き継がないと保存し直すたびに外した設定が消える)。
- 編集は draft に溜めて「保存」でまとめて書く。**開いた時点の updatedAt を送り、DB と違えば書かない**
  (`PUT_FIELD_SET` が CONFLICT を返す)。開いている間にページ側で保存された分を黙って消さないため。
  「元に戻す」は DB から読み直すので、競合のあとに最新を取り直す操作も兼ねる。
- `db.updateFieldSet` の更新関数が null を返したら put しない(競合時用)。
- 未保存のままサイトを切り替えさせない(`confirm()` は使わない)。閉じるときは beforeunload で止める。
- ルールの新規追加は入れていない。キーは「フォーム名@タグ:type@name」の完全一致なので、
  手で書かせると form 名や type の違いで当たらないものができやすい。

### エクスポート / インポート

- 形式は `{ format: "form-rewind-fields", version: 1, sites: [{ origin, updatedAt, entries }] }`。全サイトを1ファイルにする。
- **書き出し先は「選んだフォルダ/欄で決めたファイル名」に上書きする。** 書き出したファイルを git(個人設定用の
  プライベートリポジトリ)で管理して差分を見るため。~/projects の設定を書き出す拡張機能(bookmark-set-opener など)と同じ形にそろえている。
  `showSaveFilePicker` でファイルを選ぶ形は使わない。ファイルのハンドルからは**ファイル名しか分からず**、画面に場所を出せず、
  ファイル名を拡張機能側で持てないため。
  `src/export-file.js`(settings.js と同じくモジュールにせず `globalThis.FORM_REWIND_EXPORT_FILE`):初回は
  `showDirectoryPicker`(id `form-rewind-export`、`mode: "readwrite"`)でフォルダを選び、IndexedDB `form-rewind-export`/`handles` に
  `exportDir`(フォルダのハンドル)と `fileName` を入れる(保存したフィールドの DB `form-rewind` とは分けた。版上げの
  `onupgradeneeded` に巻き込まないため)。`fileName` が無ければ、古い版が残した `exportFile`(ファイルのハンドル)の名前 → `form-rewind-fields.json`。
  書き出すたびに `queryPermission` → 許可が切れていれば `requestPermission` → 断られたら選び直し、`dir.getFileHandle(name, { create: true })`。
  フォルダのハンドルもフォルダ名しか持たない(フルパスは見えない)。
- ファイル名の欄は `change`(離れたとき・Enter)で保存する。`/ \ :` を含む・先頭が `.`・空は受け付けず元に戻す。`.json` が無ければ足す。
  エクスポートを押したときにも欄の値を先に保存する(欄を書き換えたまま押すと、`change` の保存と書き出しが前後しうるため)。
- 差分にならないよう、`exportedAt` を消し、ファイル名から日付を外し、**サイトはオリジン順・`entries` はキー順**に並べ直す
  (`entries` は保存し直すたびに挿入順が変わりうる)。項目の中身のキーも `sortKeys()` で再帰的に名前順にする
  (content script と編集画面で項目を作る経路が別で、キーの並びが違うと差分が出るため)。インポートは統合なので並びは関係ない。末尾に改行。
- **Brave には `showDirectoryPicker` も `showSaveFilePicker` も無い**ので、`a[download]`(`downloads` 権限は要らない)で欄のファイル名で
  ダウンロードし、「フォルダを変更」を隠す。E2E は Brave で回るのでこちらの経路を見ている。フォルダの経路はスクラッチのスクリプトで
  `showDirectoryPicker` を OPFS の中のフォルダを返すものに差し替えて確かめてある(古い `exportFile` からのファイル名の引き継ぎ・「フォルダ名/ファイル名」の
  表示・中身・2回目は選ばない・使えない名前は戻す・フォルダの変更・未保存の編集中は欄も無効)。
  **未確認:** 本物のフォルダ選択ダイアログと、再起動後の許可の確認(Chrome で手で確かめる)
- インポートはサイトごとに **統合**(同じキーはファイル側で上書き、無いキーは残す)。丸ごと置き換えにしないのは、
  別の端末から持ってきたファイルで、こちらにしかない分を消さないため。
- ファイルは手で書き換えられうるので、SW の `cleanImport` で検査し直す。format / version が違う、
  origin が http(s) のオリジンそのものでない、項目の tag が大文字のタグ名でない、値が1つも無い、
  のどれかがあれば**全体を読み込まない**(一部だけ入るのは分かりにくい)。項目は知っている属性だけを拾い直す。
- 未保存の編集があるあいだは両方のボタンと「フォルダを変更」・ファイル名の欄を無効にする(エクスポートに編集が入らない・インポートと競合する)。

### バッジ

- 読み込んだ項目数を出すのは AutoFormer+ の仕様に合わせている。色は青(`#1a73e8`。AutoFormer+ の赤ではない)。
- content 側は「このページを開いてから読み込んだ欄」を WeakSet で持ち、**同じ欄は1回だけ数えた累計**を
  `FIELDS_LOADED` で送る。手動の読み込みとオートロードの後追いで同じ欄を二重に数えないため。
- SW は `chrome.storage.session` に `loaded:<tabId>:<frameId>` で**フレームごとに別キー**で置き、表示時に足す。
  1つのキーに足し込むと、同時に報告してくる iframe と本体で読み書きが競合する(下の fieldSets の競合と同じ形)。
  SW が止まっても消えないよう、メモリではなく session ストレージにしている。
- `tabs.onUpdated` の `status: "loading"` でそのタブの分を消す(=ページを開き直したら数え直し)。

**AutoFormer+ との違いで大事な点:** AutoFormer+ は保存先がそのサイト自身の `localStorage` で、
パスワード欄も除外していない。そのサイトの JS(広告・解析タグも)から読める。
こちらは拡張の IndexedDB に置くのでサイトからは読めない。

### ハマった点: 同じオリジンの iframe と本体が同時に保存する

ポップアップの保存ボタンはタブの全フレームへ送るので、同じオリジンの iframe と本体が
ほぼ同時に `SAVE_FIELD_SET` を投げる。「読む → 混ぜる → 書く」を別々のトランザクションで
やると、後から書いた方が先の分を消す(iframe の欄しか残らない)。
そのため `db.updateFieldSet` で読みから書きまでを1つの readwrite トランザクションにしている。

## ポップアップ・設定画面

- 設定画面はオートロードの切り替えと保存したフィールドの一覧だけ。切り替えはその場で保存する。
- `display` を指定した要素に `hidden` 属性を付けても消えない。`common.css` で
  `[hidden] { display: none !important; }` にしている。
- 消す操作(フィールドの消去など)は `confirm()` を使わず、2回押させる。

## E2E

```sh
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
npm test
```

- Brave Browser Nightly を `--load-extension` で起動する(通常の Chrome は無視する)。
- ポップアップは Playwright から開けないので、`popup.html` を普通のタブで開き、
  `chrome.tabs.query` だけ差し替えて対象タブで開いたことにする(`sendMessage` は本物を使う)。
  `window.close` も差し替える。
- IndexedDB は service worker から直接読む。**バージョン付き(今は 2)で開き、`onupgradeneeded` なら
  abort する**こと。拡張より先にテストが空の DB を作ると、拡張側の `onupgradeneeded` が二度と走らない。
- テストデータは架空の値だけを使う(実在の名前・メールを書かない)。
