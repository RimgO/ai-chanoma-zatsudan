# 手元で動かす

## 起動

Node.js 20 以降が必要です。speech.cpp だけで使うなら `node server.mjs` で動き、追加パッケージは要りません。

```sh
# 1) speech.cpp(任意。声・聞き取り・発話検出の3モデルを載せる。なくても 3 の部品で話せる)
curl -fsSL https://raw.githubusercontent.com/nyosegawa/speech.cpp/main/install.sh | sh
speech serve qwen3-tts-0.6b reazonspeech-v2 silero-vad

# 2) LLM(どれか一つ)
ollama serve                         # 既定。入っているモデルの先頭を使う。OLLAMA_MODEL で指定可
export ANTHROPIC_API_KEY=...         # Anthropic API を使う(既定 claude-haiku-5-5)
export GEMINI_API_KEY=...            # Gemini API を使う(既定 gemini-3.7-flash)

# 3) アプリ
npm install                          # ビルド用の typescript を入れる
npm run vendor:sherpa                # 初回だけ。聞き取り(sherpa-onnx + ReazonSpeech)を取得する
npm start                            # 初回は ZEN-TTS を取得・ビルドしてから起動 → http://127.0.0.1:5173 を Chrome で開く
```

イヤホン推奨です。スピーカーの音をマイクが拾うと、AIが自分の声で話を止めてしまいます。

## sherpa-onnx + ReazonSpeech の用意

[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) の WASM 版と、ReazonSpeech の日本語 Zipformer モデルを使う。モデルが大きいので `npm start` では取得しない。最初に一度だけ次を実行する。

```sh
npm run vendor:sherpa     # 実行ファイルとモデルを取得して public/vendor/sherpa-ja/ に組み立てる
npm start
```

- 取得元は GitHub の sherpa-onnx 公式リリース(ログイン不要)。WASM の実行ファイル一式(約52MB)と、ReazonSpeech の日本語モデル(tar.bz2 で約713MB)を `.cache/sherpa/` に落とし、実行ファイルに同梱の英語モデルを日本語モデル(int8、約170MB)に入れ替える。展開に1〜2分かかる。
- ブラウザが読み込むのは約185MB(モデル170MB+WASM 15MB)。
- 発話検出つき。話し終えてから文字が確定する(途中経過は出ない)。割り込みは発話検出で反応する。
- 発話検出は話し始めを0.4秒ほど取りこぼすため、検出区間の手前0.6秒を足してから認識している。
- 認識はページと同じスレッドで動く。認識にかかった時間はブラウザのコンソールに出る(`[sherpa] …秒の発話を …ms で認識`)。
- `.cache/sherpa/` は取得後に消してよい(約1GB)。

## Fun-ASR-Nano の用意(任意、手元専用)

句読点つきで文字にする方式。sherpa-onnx + ReazonSpeech を用意したあとに、次を実行する。

```sh
npm run vendor:nano       # 実行部品とモデルを models/nano/ に取得する(取得 約842MB、展開後 約1.0GB)
npm start
```

- 設定の「聞き取りの方式」で「Fun-ASR-Nano」を選ぶ。「自動」では使わない。
- 発話の区切りはブラウザ内の sherpa-onnx が見つけ、文字にする部分だけを `server.mjs` が立ち上げる別プロセス(`lib/nano-worker.mjs`)で行う。
- メモリを約1.8GB使う。30分使わないと、そのプロセスは終わる(次に使うときに読み込み直す)。
- 認識は ReazonSpeech より遅い。かかった時間はブラウザのコンソールに出る(`[nano] …`)。
- 使えないときは、自動で ReazonSpeech に切り替わる。
- `models/` は `public/` の外にあり、Git にも Firebase にも載らない。
- やめるときは、設定を戻して `models/nano/` を消す。
- 使ってみた結果と、`main` に採用しなかった理由は [NANO.md](NANO.md) にある。

## 環境変数

| 変数 | 既定 | 用途 |
| --- | --- | --- |
| `PORT` | 5173 | アプリのポート |
| `SPEECH_URL` | http://127.0.0.1:8080 | speech.cpp のアドレス |
| `LLM_PROVIDER` | なし | `gemini` / `anthropic` / `ollama`。空なら、鍵のあるもの(Anthropic → Gemini)、なければ Ollama |
| `OLLAMA_URL` / `OLLAMA_MODEL` | http://127.0.0.1:11434 / 先頭のモデル | Ollama |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | なし / `claude-haiku-5-5` | Anthropic API |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | なし / `gemini-3.7-flash` | Gemini API |
| `GEMINI_THINKING` | `low` | Gemini の考える深さ(`minimal` / `low` / `medium` / `high`)。空にすると指定しない |
| `GEMINI_URL` | Google の公式アドレス | Gemini API の接続先(試験用) |
| `LAYA_URL` / `LAYA_MODEL` / `LAYA_THRESHOLD` | http://127.0.0.1:8000 / `laya-multilingual` / 0.65 | [Laya](https://github.com/NandhaKishorM/laya)(辞書修正の文脈判定・任意) |
| `PLACE` | 東京 | 天気の既定の場所(画面の設定でも変更可) |
| `NEWS_RSS` | Google ニュース(日本) | 見出しを取る RSS |
| `CHANOMA_PASS` | なし | 合言葉。設定すると、知っている人だけが使える |
| `CHANOMA_OPEN_DATES` | なし(Firebase では `2026-12-25`) | 合言葉なしで開放する日 |
| `CHANOMA_DAILY_MAX` / `CHANOMA_IP_DAILY_MAX` | 0 = 無制限(Firebase では 4000 / 300) | LLM を呼ぶ回数の1日の上限(全体 / 同じ接続元) |
| `CHANOMA_CLOUD` | なし(Firebase では `1`) | 公開先で動かす印。手元の speech.cpp・Ollama・Laya を探さない |

## 部品が欠けたときの動き

- speech.cpp なし → 文字入力+ブラウザ内蔵の読み上げで会話できる
- 発話検出モデルなし、または realtime の設定が通らない → ブラウザ側で発話を切り出し、発話ごとに認識する方式へ自動で切り替え
- 天気・ニュースが取れない → AIは「いま確認できない」と答える
- sherpa-onnx が未取得 → speech.cpp で聞き取る。それも無ければ文字入力だけになる
- 目線・年代の推定の部品が未取得 → 設定にその旨を表示し、ほかの機能はそのまま使える
