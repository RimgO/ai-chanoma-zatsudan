# 茶の間 — 雑談スペシャリスト(MVP)

声で雑談できるローカルアプリです。聞き取り・声は [speech.cpp](https://github.com/nyosegawa/speech.cpp)、
言葉の中身は LLM(Ollama または Anthropic API)が担当します。
マイクは常時開いていて、AIが話している途中でも割り込めます。短い相づち(「うん」「へえ」)では話を止めません。

## 2つのモード

- **話し相手**: AIが声で雑談に応じる。途中で割り込める。
- **聞き役**: AIは声を出さず、その場の会話を聞き取るだけ。画面に「ここまでの話」(要約)と「次のネタ」3件を出す。新しい発言が4件か120字たまったとき(前回から20秒以上あけて)、または話が途切れて45秒後に更新。「いま更新」で即時更新。話している人の区別はしない。

画面左上で切り替える。聞き役から話し相手に戻すと、聞いていた内容を踏まえてAIが会話に加わる。

## 起動

Node.js 20 以降が必要です。追加パッケージはありません。

```sh
# 1) speech.cpp(声・聞き取り・発話検出の3モデルを載せる)
curl -fsSL https://raw.githubusercontent.com/nyosegawa/speech.cpp/main/install.sh | sh
speech serve qwen3-tts-0.6b reazonspeech-v2 silero-vad

# 2) LLM(どちらか)
ollama serve                         # 既定。入っているモデルの先頭を使う。OLLAMA_MODEL で指定可
export ANTHROPIC_API_KEY=...         # 設定すると Anthropic API を優先(既定 claude-haiku-5-5)

# 3) アプリ
node server.mjs                      # → http://127.0.0.1:5173 を Chrome で開く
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
