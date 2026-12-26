# 構成

## 全体

```
ブラウザ(public/) ─ /api/* ─→ サーバー(server.mjs + lib/) ─→ LLM(Ollama / Anthropic / Gemini)
  聞き取り・声・目線・                                      ├→ 天気(Open-Meteo)、地名(国土地理院)
  年代の推定は、ここで動く                                  ├→ ニュース見出し(RSS)
                  ─ /speech/* → 中継 ────────────→ speech.cpp(任意)
                                                          └→ Laya(任意。辞書の文脈判断)
```

- サーバーは外部パッケージを使わない Node.js のプログラムで、手元でも Firebase でも同じものが動く。
- 画面側はビルドなしの ES モジュール。`index.html` が `style.css` と `app.js` を読む。
- Firebase では `public/` を Hosting に、サーバーを Cloud Functions(`functions/index.js`)に載せる。デプロイの直前に `scripts/firebase-prepare.mjs` が `server.mjs`・`lib/`・`dialects/` を `functions/` へ写す。

## サーバー

`server.mjs` は入口(道案内と待ち受け)だけ。中身は `lib/` にある。取り込みの向きは一方向で、循環はない。

| ファイル | 役割 |
| --- | --- |
| `config.mjs` | 環境変数、置き場所 |
| `util.mjs` | JSON の応答、本文の読み取り、外部の取得、短い間の覚え置き |
| `access.mjs` | 合言葉、開放日、1日の回数の上限 |
| `today.mjs` | 日付・天気・ニュース、地名から緯度経度 |
| `dialect.mjs` | 方言の指示文と言い回しの表(`dialects/*.json`) |
| `persona.mjs` | 人格の指示文 |
| `llm.mjs` | Ollama / Anthropic / Gemini を同じ形で呼ぶ |
| `chat.mjs` / `digest.mjs` / `topics.mjs` | 返事 / 要約と次のネタ / 話題の候補 |
| `dict.mjs` / `dict-import.mjs` | 辞書による修正 / CSV・XLSX の取り込み |
| `speech.mjs` | speech.cpp への中継(HTTP と WebSocket) |
| `nano.mjs` / `nano-worker.mjs` | Fun-ASR-Nano(手元専用)の窓口 / 実際に文字にする別プロセス |

## 画面

`public/app.js` は起動の手順だけ。中身は `public/js/` にある。

| まとまり | ファイル |
| --- | --- |
| 土台 | `core.js`(設定 `cfg`、状態 `S`、記録)、`view.js`(顔・字幕・札)、`status.js`、`settings.js`、`pass.js` |
| 会話 | `session.js`(開始と終了)、`turn.js`(1ターン)、`prompts.js`、`name.js`、`aizuchi.js` |
| 声 | `voice.js`(方式選びと合成)、`audio.js`(再生と割り込み) |
| 聞き取り | `mic.js` → `asr-sherpa.js`(`asr-nano.js` を選ぶと、文字にする部分だけ手元のサーバーへ)または `asr-speech.js` → `asr-events.js` |
| モード | `topics.js`(話し相手の話題の候補)、`listen.js`(聞き役の要約) |
| カメラ | `gaze-read.js`(値を読む)→ `gaze-point.js`(見ている位置)→ `gaze.js`(在席の判定)、`calibrate.js`、`demog.js` |
| そのほか | `weather.js`、`dict.js`、`dict-select.js`、`demo.js` |

- `core.js` はほかを取り込まない。通信の差し替え(合言葉を添える)がここにあり、最初に実行される。
- 会話のファイル(`turn`・`topics`・`listen`・`session` など)は互いに呼び合う。関数の中から呼ぶぶんには問題ないが、**ファイルの読み込み時(関数の外)に、互いに取り込み合うファイルの `const` / `let` を使わない**こと。まだ実行されておらず、エラーになる。
- 目線と年代の推定は、隠した iframe(`gaze-frame.html`)の中で動かす。MediaPipe と sherpa-onnx が同じ名前(`window.Module`)を使ってぶつかるため。
- `mic-worklet.js` はマイクの音を100msごとに切り出す。
- 試験用の口: `window.__gazeDetect`(目線の値)、`window.__demogRead`(年代の値)を置くと、カメラの代わりに使われる。

## 情報の扱い

| 情報 | 行き先 |
| --- | --- |
| カメラの映像 | 端末の中だけ。保存しない |
| マイクの音 | sherpa-onnx では端末の中だけ。Fun-ASR-Nano では手元のサーバーへ送る(同じPCの中。保存しない)。speech.cpp を選ぶと、そのプログラム(既定は手元のPC)へ送る |
| 文字になった発言、直近の会話、呼び名、世代、辞書 | サーバーを通って LLM へ。サーバーには保存しない |
| 年代・性別の推定の結果(設定でオンのとき) | 「50代」のような手がかりだけを、サーバーを通って LLM へ。映像は送らない |
| 天気の場所(地名、または約1km単位に丸めた現在地) | サーバーを通って天気と地名のサービスへ |
| 設定、呼び名、辞書、合言葉、目線の位置合わせ | そのブラウザの中(localStorage) |
| 会話の記録 | 開いているページの中だけ。閉じると消える |
| 接続元のアドレス(回数の上限を設けたとき) | サーバーのメモリの中で、その日の回数を数えるのに使う。保存しない |

## 確かめ方

`npm run lint` で、未定義の名前(エラー)と使われていない名前(警告)を調べる。
