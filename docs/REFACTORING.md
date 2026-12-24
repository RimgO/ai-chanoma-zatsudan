# リファクタリングの計画と引き継ぎ

2026-12-25 時点。作業ブランチは `refactor`(`main` は公開中のものと同じで、触っていない)。

## 目的と守ること

- **動きは一切変えない。** ファイルの分け方と文書の構成だけを整える。
- **Firebase への再デプロイは不要。** 公開中のものはそのまま。この作業は `main` に入れるまで公開先に影響しない。
- 公開リポジトリに出してはいけないもの: 以前試した聞き取りエンジン(M で始まる名前のもの)の名前・コード。いま残っているのは古い設定を読み替える2行(`public/app.js` の `cfg.asr === '…'`)と `scripts/vendor.mjs` の掃除1行だけ。掃除の段階で、名前を出さない形に直すか外す。
- ZEN-TTS は改変・再配布しない。クレジット行(`音声合成：ZEN-TTS(https://zenryokukikai.com )`)は残す。
- コミットの作者は `RimgO <kurorin31@gmail.com>`。本文の末尾に `Co-Authored-By:` を付ける。

## 進み具合

| 段階 | 内容 | 状態 |
|---|---|---|
| 1 | 基準の記録(サーバーの応答、画面の流れ) | 済み |
| 2 | サーバーを `lib/` に分ける | 済み(基準と完全一致) |
| 3 | 画面側(`public/app.js`、`index.html`)を分ける | **未着手** |
| 4 | 不要なコードの掃除、`npm run lint` | lint の仕組みだけ済み。掃除は未着手 |
| 5 | 文書の整理 | 未着手 |
| 6 | 全体の照合、`main` への取り込み | 未着手 |

## 段階2で済んだこと(サーバー)

`server.mjs`(1,007行)を、入口(道案内と待ち受け、約60行)と `lib/` の13ファイルに分けた。取り込みの向きは一方向で、循環はない。

```
config → util → today → dict → persona → llm → dialect → chat → digest → topics → speech → dict-import → access → server.mjs
```

| ファイル | 役割 |
|---|---|
| `lib/config.mjs` | 環境変数、`ROOT`・`PUBLIC` |
| `lib/util.mjs` | JSON 応答、本文の読み取り、外部取得、cache |
| `lib/today.mjs` | 日付・天気・ニュース、地名から緯度経度 |
| `lib/dialect.mjs` | 方言(都道府県の判定、指示文、言い回しの表) |
| `lib/persona.mjs` | 人格の指示文、年代・性別の手がかり |
| `lib/llm.mjs` | Ollama / Anthropic / Gemini |
| `lib/chat.mjs` `digest.mjs` `topics.mjs` | 返事 / 要約と次のネタ / 話題の候補 |
| `lib/speech.mjs` | speech.cpp への中継 |
| `lib/dict.mjs` `dict-import.mjs` | 辞書による修正 / CSV・XLSX の取り込み |
| `lib/access.mjs` | 合言葉、開放日、回数の上限 |

あわせて直した点:

- 置き場所の基準を `ROOT`(`lib/` の1つ上)にした。`PUBLIC` と `dialects/` はここから求める。
- `scripts/firebase-prepare.mjs` が `lib/` も `functions/` へ写すようにした(`.gitignore` に `functions/lib/`)。
- `eslint.config.mjs` と `npm run lint`(未定義の名前はエラー、未使用は警告)。

## 確かめ方(道具は `tools/refactor/`)

初回だけ `cd tools/refactor && npm install`。画面の確認には Python の playwright と Chromium が要る。

```sh
# サーバー: 12通りの設定で起動し、決まった要求の応答と LLM への要求を記録して、基準と比べる
node tools/refactor/snap.mjs . /tmp/snap && diff -r tools/refactor/baseline/server /tmp/snap && echo 一致

# 画面: 主要な流れ(話す・聞き役・設定・目線・古い設定の読み替え・合言葉)を通して記録し、基準と比べる(約3分)
python3 tools/refactor/ui.py . /tmp/ui.json && python3 tools/refactor/uidiff.py tools/refactor/baseline/ui.json /tmp/ui.json

# 未定義・未使用の検査
npm run lint
```

- `stub.mjs` が時刻を 2026-12-25 10:00(日本時間)に固定し、外へ出る通信(天気・地名・ニュース・Gemini・Anthropic・Ollama・Laya)を決まった応答に差し替える。だから記録は毎回同じになる(2回ずつ取って確認済み)。
- `baseline/server/` はリファクタリング前の `server.mjs` の記録。`baseline/ui.json` は画面側を分ける前の記録。
- `baseline/server.orig.mjs` は分ける前の `server.mjs`。

### 道具では確かめられていないこと

- 本物の聞き取り(sherpa-onnx)、本物の声(ZEN-TTS のモデル)、本物の目線(MediaPipe のモデルはこの環境に無い)、年代の推定(face-api)。
- デモ収録(`?demo`)の通し。以前は `/tmp/demo.py` で通していたが、この道具には入れていない。
- 辞書の「文字起こしをマウスで選んで登録」、CSV/XLSX の取り込みボタン、位置合わせ(13点)。

これらは lint の「未定義の名前なし」と、手元での実機確認に頼る。**画面側を分けたあとは、手元の Chrome で一通り触って確かめてから `main` に入れること。**

## 段階3の進め方(画面側)

### 分け方の案

`public/app.js`(1,675行、文は184個)を `public/js/` の役割ごとのファイルにし、`index.html` の `<style>`(7〜303行)を `public/style.css` に出す。区切りはいまの見出しコメントの行に沿う。

| 行 | いまの見出し | 分け先の案 |
|---|---|---|
| 1〜50 | 合言葉つき fetch、設定の読み込み、状態 `S` | `core.js` |
| 51〜90 | 表示 | `core.js`(`$`・`log`・`note`・`err` はどこからも使うので、他を取り込まない葉にする) |
| 91〜204 | 再生 | `audio.js` |
| 205〜331 | 1ターン | `turn.js` |
| 332〜621 | 聞き取り(イベント、マイク、realtime、sherpa、HTTP) | `asr.js`(大きければ方式ごとに分ける) |
| 622〜679 | 聞き役 | `listen.js` |
| 680〜750 | 話題の候補 | `topics.js` |
| 751〜988 | 辞書、マウス選択での登録 | `dict.js` |
| 989〜1131 | 起動・設定(天気の背景もここ) | `settings.js`、`weather.js` |
| 1132〜1244 | 目線と在席 | `gaze.js` |
| 1245〜1257 | 合言葉 | `pass.js` |
| 1258〜1309 | 年代・性別の推定 | `demog.js` |
| 1310〜1505 | 位置合わせ | `calibrate.js` |
| 1506〜1651 | デモ収録 | `demo.js` |
| 1652〜1675 | 起動の手順 | `main.js`(入口。最後に実行されるようにする) |

### 道具: `tools/refactor/split.mjs`

1つのモジュールを、行の対応表(`plan-*.json`)に従って機械的に分ける。構文解析で「どの名前がどのファイルで定義され、どこで使われるか」を求め、`import` と `export` を自動で書く。文の本文は1文字も変えない。サーバーはこれで分けた(`plan-server.json` が見本)。

```sh
node tools/refactor/ls.mjs public/app.js                                 # 最上位の文と行番号の一覧
node tools/refactor/split.mjs public/app.js plan-client.json --deps      # 試し(書き出さない)。問題点と依存を表示
node tools/refactor/split.mjs public/app.js plan-client.json --write     # 書き出す
```

試しの出力で見るもの:

- **「書き込みの問題」** — 別のファイルで定義した `let` への代入。`import` した名前には代入できないので、その変数を使う側へ移すか、設定用の関数を足す。
- **「読み込み時に未評価の相手を読む箇所」** — ファイルを読み込んだ瞬間に(関数の外で)相手の `const` / `let` を使っていて、しかも相手がまだ実行されていない箇所。循環があると起きる。該当の文を後ろのファイル(`main.js`)へ移す。

### 画面側で気をつける点(調べて分かっていること)

1. **相対パスが変わる。** `app.js` は `public/` にあるが、分けた先は `public/js/`。次の箇所は、ファイルの場所からではなく `import()` を書いたファイルの場所から解決される。
   - 145行・1512行: `import('./vendor/zen-tts/dist/index.js')` → `../vendor/…` にする(または `/vendor/…`)。
   - 画面の確認用の差し替え(`ui.py` の `**/vendor/zen-tts/dist/index.js`)は、どちらの書き方でも当たる。
   - `'vendor/zen-tts/models'`、`'vendor/sherpa-ja/'`、`addModule('mic-worklet.js')`、`el.src = src` はページ(`index.html`)から解決されるので、そのままでよい。
2. **実行の順番。** いまは上から順に実行される。分けると、取り込みの深いものから先に実行される。関数の外にある文(イベントの登録、36〜40行の古い設定の読み替え、1108行の設定欄のつなぎ込み、1652〜1675行の起動)は順番に意味があるものがある。とくに1652行以降は `main.js` に置き、最後に動くようにする。
3. **`window.fetch` の差し替え(4行目)** は、ほかのどの通信よりも先に実行されなければならない。`core.js` の先頭に置く。
4. **試験用の口。** `window.__gazeDetect`、`window.__demogRead` は確認の道具が使う。消さない。
5. **`index.html` の読み込み。** `<script type="module" src="app.js">` を入口のファイルに向け直す。`app.js` という名前を入口として残してもよい(公開先のキャッシュや利用者のブックマークに影響しない)。

### 手順

1. `plan-client.json` を作り、`--deps` で問題が0になるまで分け方を直す。
2. `--write` で書き出し、相対パス(上の1)を直す。
3. `npm run lint` を通す(`eslint.config.mjs` は `public/**/*.js` をブラウザ向けに検査する設定済み。`vendor/` と `tools/` は対象外)。
4. `ui.py` と `uidiff.py` で基準と一致することを確かめる。
5. `index.html` の CSS を `style.css` へ移し(中身は変えない)、もう一度 4 を通す。
6. コミット。

## 段階4(掃除)で見るもの

- 古い設定の読み替え(`public/app.js` 36〜40行)。名前を出さない書き方にする。例: 知らない値なら `auto` に戻す。
- `scripts/vendor.mjs` 65行の、以前の版の置き場所を消す処理。
- `lib/dialect.mjs` の `level: 'strong'` と `area`。画面からは「少し混ぜる」しか送らなくなったが、サーバーは受け付ける。基準の記録(`chat-dialect-strong`)がこれを通しているので、外すなら基準も取り直す。**外すかどうかは持ち主に確認する。**
- lint の警告(未使用の変数)。
- 掃除で動きが変わる場合は、変わる点を書き出してから行う。基準と違いが出るのはその点だけであることを確かめる。

## 段階5(文書)の案

いまは `README.md`(205行)に、使い方・機能の説明・Firebase・デモ収録・環境変数が積み重なっている。`docs/SPEC.md`(198行)は最初の仕様のままで、目線・呼び名・方言・Firebase が入っていない。

| ファイル | 中身 |
|---|---|
| `README.md` | 何であるか、すぐ試す手順、主な機能の一覧、文書への目次、クレジット、作者。短く |
| `docs/SETUP.md` | 手元で動かす(部品の用意、LLM の選び方、環境変数の一覧、部品が欠けたときの動き) |
| `docs/FEATURES.md` | 2つのモード、目線と在席、呼び名、方言と言い回しの表、天気の背景、辞書と Laya、設定項目 |
| `docs/DEPLOY.md` | Firebase(合言葉、開放日、回数の上限、費用の注意) |
| `docs/DEMO.md` | デモ収録と台本の書き方 |
| `docs/ARCHITECTURE.md` | ファイルの構成、データの流れ、情報の扱い(何が端末の外に出るか) |
| `docs/SPEC.md` | いまの姿に合わせて直す。当初の仕様との違いが分かるようにする |

- いま README にある内容は、消さずに移す。古くなった記述(10秒→5秒、方言の設定が3段階→チェック1つ、など)は直す。
- ライセンスのファイルはまだ無い。入れるかどうか、どれにするかは持ち主が決める。
- この `docs/REFACTORING.md` と `tools/refactor/` は作業用。`main` に入れる前に外すか、残すかを持ち主に確認する。

## 段階6(取り込み)

1. 上の3つの確認をすべて通す。
2. 持ち主が手元の Chrome で確かめる(聞き取り、声、目線、位置合わせ、デモ収録、辞書)。
3. `main` へ取り込む。公開先へ反映するのは、持ち主が `npm run deploy` をしたときだけ。
