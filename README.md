# 茶の間 — 雑談スペシャリスト

**全ての人に雑談を。** 声で雑談ができる相手です。話しかければ相づちを打って話を広げ、疲れたら黙って聞き役に回ります。

- **話し相手**: 昭和から令和までの話題、今日の天気、ニュースを交えて、声で返事をする。話の途中でも割り込め、短い相づちでは話を止めない。
- **聞き役**: AIは声を出さず、うなずいて聞くだけ。画面に要約と次のネタを出す。
- **目線で操作**: 5秒見つめると話しはじめ、1秒見つめると話題を選べる。席を外すと聞き役に切り替わる(カメラを使う設定のとき)。
- **呼び名を覚える**、**いまの天気と時間帯を背景に映す**、**現在地の方言に合わせる**(設定)。

聞き取り(sherpa-onnx + ReazonSpeech)、声(ZEN-TTS)、目線(MediaPipe)はブラウザの中で動きます。カメラの映像は端末の外に出ません。マイクの音も、この既定の方式では端末の外に出ません。返事を作る LLM には、文字になった言葉を渡します。

## すぐ試す

Node.js 20 以降、`git`、Chrome と、LLM が一つ必要です(Ollama、または Gemini / Anthropic の API キー)。

```sh
npm install
npm run vendor:sherpa            # 初回だけ。聞き取りの部品とモデルを取得する(約770MB)
GEMINI_API_KEY=... npm start     # 鍵なしなら、手元の Ollama を使う
```

http://127.0.0.1:5173 を Chrome で開き、「話しはじめる」を押します。イヤホン推奨です(スピーカーの音をマイクが拾うと、AIが自分の声で話を止めてしまいます)。

## 文書

| 文書 | 中身 |
| --- | --- |
| [docs/SETUP.md](docs/SETUP.md) | 手元で動かす手順、部品の用意、環境変数 |
| [docs/FEATURES.md](docs/FEATURES.md) | 機能と設定の詳しい説明 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Firebase に載せる(合言葉、開放日、回数の上限、費用) |
| [docs/DEMO.md](docs/DEMO.md) | デモ動画の収録と台本 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | ファイルの構成、データの流れ、情報の扱い |
| [docs/SPEC.md](docs/SPEC.md) | 仕様書(会話の設計、要件、API) |

## ライセンス

このリポジトリのコードは [MIT License](LICENSE) です(Copyright (c) 2026 RimgO)。自由に使い、直し、広めてください。

下の部品には、それぞれのライセンスが適用されます。とくに ZEN-TTS は MIT ではなく、改変や再配布が禁じられています。

| 役割 | 部品 | ライセンス |
| --- | --- | --- |
| 聞き取り | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)、ReazonSpeech の日本語モデル | Apache 2.0 |
| 聞き取り(任意、手元専用) | [Fun-ASR-Nano-2512](https://huggingface.co/FunAudioLLM/Fun-ASR-Nano-2512) と sherpa-onnx-node | Apache 2.0 |
| 声 | [ZEN-TTS](https://github.com/zenryokukikai/zen-tts) | [独自](https://github.com/zenryokukikai/zen-tts/blob/main/LICENSE.md)。改変・再配布・学習利用は禁止、クレジット表示が必須 |
| 目線 | [MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) | Apache 2.0 |
| 年代・性別の推定 | [face-api](https://github.com/vladmandic/face-api) | MIT |
| 声・聞き取り(任意) | [speech.cpp](https://github.com/nyosegawa/speech.cpp) | MIT(モデルは各作者のライセンス) |

どれもこのリポジトリには同梱せず、用意するときに配布元から取得します。

音声合成：ZEN-TTS(https://zenryokukikai.com )

---

Created by RinK
