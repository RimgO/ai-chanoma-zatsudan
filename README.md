# 茶の間 — 雑談スペシャリスト(MVP)

声で雑談できるローカルアプリです。聞き取り・声は [speech.cpp](https://github.com/nyosegawa/speech.cpp)、
言葉の中身は LLM(Ollama または Anthropic API)が担当します。
マイクは常時開いていて、AIが話している途中でも割り込めます。短い相づち(「うん」「へえ」)では話を止めません。

## 2つのモード

- **話し相手**: AIが声で雑談に応じる。途中で割り込める。
- **聞き役**: AIは声を出さず、その場の会話を聞き取るだけ。画面に「ここまでの話」(要約)と「次のネタ」3件を出す。新しい発言が4件か120字たまったとき(前回から20秒以上あけて)、または話が途切れて45秒後に更新。「いま更新」で即時更新。話している人の区別はしない。

画面左上で切り替える。聞き役から話し相手に戻すと、聞いていた内容を踏まえてAIが会話に加わる。

## 聞き取りと声の方式

設定画面で、聞き取りと声をそれぞれ切り替えられる。

| 役割 | 方式 | 動く場所 | 向き |
| --- | --- | --- | --- |
| 聞き取り | speech.cpp | 手元のPC(別プロセス) | ローカル利用 |
| 聞き取り | [Moonshine](https://github.com/moonshine-ai/moonshine) | ブラウザ内(WASM) | オンライン公開。音声が端末の外に出ない |
| 声 | speech.cpp | 手元のPC(別プロセス) | ローカル利用 |
| 声 | [ZEN-TTS](https://github.com/zenryokukikai/zen-tts) | ブラウザ内(WebGPU / WASM) | オンライン公開。日本語専用、感情を混ぜられる |
| 声 | Moonshine | ブラウザ内(WASM) | オンライン公開。多言語対応 |
| 声 | ブラウザ内蔵 | ブラウザ | 上が使えないときの代替 |

- 「自動」は、聞き取りが speech.cpp → Moonshine、声が speech.cpp → ZEN-TTS → Moonshine → ブラウザ内蔵の順。
- ブラウザ内の方式は `npm install` と `npm start` で用意される(`public/vendor/` に実行ファイルが置かれる。モデルは初回利用時に各配布元から取得)。取り直すときは `npm run vendor`。
- ZEN-TTS は npm の依存にしていない(npm 12 は git 依存を既定で拒否するため)。`scripts/vendor.mjs` が配布元のタグを `git clone` してビルドする。`git` が必要。
- `node server.mjs` だけでも起動できる(その場合、ブラウザ内の方式は用意済みのものだけ使われる)。
- ZEN-TTS のときは、AIが返事の先頭に付ける声の調子(明るく / 穏やかに / しんみり / すまなそうに)を感情の配合に変えて読み上げる。
- Moonshine の声は Moonshine 側が再生するため、割り込み時の一時停止と打ち切りは効くが、音量を下げる動作は効かない。
- Moonshine はマルチスレッドの WASM で、ページに `Cross-Origin-Opener-Policy: same-origin` と `Cross-Origin-Embedder-Policy: require-corp` が必要。`server.mjs` は全応答に付けている。Firebase Hosting などに置くときも同じヘッダーを設定する。
- npm 配布版の Moonshine(0.1.6)の WASM は古く、日本語ストリーミング(Small / Tiny)を読み込めない(モデル一覧になく、直接指定しても `Invalid argument` になる)。現状ブラウザで動く日本語モデルは旧 Base(非ストリーミング)だけで、設定の「Moonshine の大きさ」で選べる。**旧 Base は非商用の Moonshine Community License**なので、商用の公開には使えない。Small / Tiny は、新しい WASM が配布されるか、ソースからビルドすれば使える見込み。

ライセンス: Moonshine はコードとストリーミングモデルが MIT。日本語の旧 Base / Tiny は非商用。ZEN-TTS は改変・再配布・学習利用が禁止で、クレジット表示が必須。このリポジトリには同梱せず、画面右下にクレジットを表示している。詳細は [ZEN-TTS License](https://github.com/zenryokukikai/zen-tts/blob/main/LICENSE.md)。

音声合成：ZEN-TTS(https://zenryokukikai.com )

## 起動

Node.js 20 以降が必要です。speech.cpp だけで使うなら `node server.mjs` で動き、追加パッケージは要りません。

```sh
# 1) speech.cpp(声・聞き取り・発話検出の3モデルを載せる)
curl -fsSL https://raw.githubusercontent.com/nyosegawa/speech.cpp/main/install.sh | sh
speech serve qwen3-tts-0.6b reazonspeech-v2 silero-vad

# 2) LLM(どちらか)
ollama serve                         # 既定。入っているモデルの先頭を使う。OLLAMA_MODEL で指定可
export ANTHROPIC_API_KEY=...         # 設定すると Anthropic API を優先(既定 claude-haiku-5-5)

# 3) アプリ
npm install                          # Moonshine とビルド用の typescript を入れる
npm start                            # 初回は ZEN-TTS を取得・ビルドしてから起動 → http://127.0.0.1:5173 を Chrome で開く
```

イヤホン推奨です。スピーカーの音をマイクが拾うと、AIが自分の声で話を止めてしまいます。

## 環境変数

| 変数 | 既定 | 用途 |
| --- | --- | --- |
| `PORT` | 5173 | アプリのポート |
| `SPEECH_URL` | http://127.0.0.1:8080 | speech.cpp のアドレス |
| `OLLAMA_URL` / `OLLAMA_MODEL` | http://127.0.0.1:11434 / 先頭のモデル | Ollama |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | なし / claude-haiku-5-5 | Anthropic API |
| `PLACE` | 東京 | 天気の既定の場所(画面の設定でも変更可) |
| `NEWS_RSS` | Google ニュース(日本) | 見出しを取る RSS |

## 部品が欠けたときの動き

- speech.cpp なし → 文字入力+ブラウザ内蔵の読み上げで会話できる
- 発話検出モデルなし、または realtime の設定が通らない → ブラウザ側で発話を切り出し、発話ごとに認識する方式へ自動で切り替え
- 天気・ニュースが取れない → AIは「いま確認できない」と答える

## 構成

- `server.mjs` — 画面の配信、要約とネタの生成(`POST /api/digest`)、speech.cpp への中継(HTTP と WebSocket)、LLM 呼び出し、天気・見出しの取得、人格プロンプト
- `public/app.js` — マイク、聞き取り、割り込み制御、文ごとの逐次合成と再生
- `public/mic-worklet.js` — マイク音声を100msごとに切り出す

仕様書は [docs/SPEC.md](docs/SPEC.md) にあります。
