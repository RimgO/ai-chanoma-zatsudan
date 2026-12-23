# 茶の間 — 雑談スペシャリスト(MVP)

声で雑談できるローカルアプリです。聞き取り・声は [speech.cpp](https://github.com/nyosegawa/speech.cpp)、
言葉の中身は LLM(Ollama または Anthropic API)が担当します。
マイクは常時開いていて、AIが話している途中でも割り込めます。短い相づち(「うん」「へえ」)では話を止めません。

## 2つのモード

- **話し相手**: AIが声で雑談に応じる。途中で割り込める(設定で「AIの話を最後まで聞く」に切り替え可)。会話の流れや今日の情報から枝葉状に話題の候補を4件表示し、押して話しかけられる。
- **聞き役**: AIは声を出さず、その場の会話を聞き取るだけ。画面に「ここまでの話」(要約)と「次のネタ」3件を出す。新しい発言が4件か120字たまったとき(前回から20秒以上あけて)、または話が途切れて45秒後に更新。「いま更新」で即時更新。話している人の区別はしない。

画面左上で切り替える。聞き役から話し相手に戻すと、聞いていた内容を踏まえてAIが会話に加わる。

聞き役の間は、画面に「うなずいて聞いてくれる人」の顔を出す。形は ai-nervous-trainer(あがり症対策アプリ)の目線トレーニングの顔と同じ。声が聞こえている間うなずき、声が止んで1.5秒で止まる。ときどきまばたきする。話し相手のときも同じ顔を出す(設定でオフにすると元の丸い表示に戻る)。考え中は目線を上へ、話している間は口を動かし、相手の声が聞こえている間はうなずく。

## 聞き取りと声の方式

設定画面で、聞き取りと声をそれぞれ切り替えられる。

| 役割     | 方式                                                                     | 動く場所                  | 向き                                         |
| -------- | ------------------------------------------------------------------------ | ------------------------- | -------------------------------------------- |
| 聞き取り | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) + ReazonSpeech(既定) | ブラウザ内(WASM)          | 音声が端末の外に出ない。オンライン公開にも使える |
| 聞き取り | speech.cpp                                                               | 手元のPC(別プロセス)      | ローカル利用。話している途中の文字も出る     |
| 声       | speech.cpp                                                               | 手元のPC(別プロセス)      | ローカル利用                                 |
| 声       | [ZEN-TTS](https://github.com/zenryokukikai/zen-tts)                       | ブラウザ内(WebGPU / WASM) | オンライン公開。日本語専用、感情を混ぜられる |
| 声       | ブラウザ内蔵                                                             | ブラウザ                  | 上が使えないときの代替                       |

- 聞き取りの「自動」は sherpa-onnx を使う。まだ取得していないときだけ speech.cpp に回る。speech.cpp を使いたいときは設定で「speech.cpp」を選ぶ。
- 声の「自動」は speech.cpp → ZEN-TTS → ブラウザ内蔵の順。
- ZEN-TTS は `npm install` と `npm start` で用意される(`public/vendor/` に実行ファイルが置かれる。モデルは初回利用時に配布元から取得)。取り直すときは `npm run vendor`。
- ZEN-TTS は npm の依存にしていない(npm 12 は git 依存を既定で拒否するため)。`scripts/vendor.mjs` が配布元のタグを `git clone` してビルドする。`git` が必要。
- `node server.mjs` だけでも起動できる(その場合、ブラウザ内の方式は用意済みのものだけ使われる)。
- ZEN-TTS のときは、AIが返事の先頭に付ける声の調子(明るく / 穏やかに / しんみり / すまなそうに)を感情の配合に変えて読み上げる。
- `server.mjs` は全応答に `Cross-Origin-Opener-Policy: same-origin` と `Cross-Origin-Embedder-Policy: require-corp` を付けている(ブラウザ内の WASM がマルチスレッドで動けるようにするため)。

ライセンス: sherpa-onnx と ReazonSpeech の日本語モデルは Apache 2.0。ZEN-TTS は改変・再配布・学習利用が禁止で、クレジット表示が必須。このリポジトリには同梱せず、画面右下にクレジットを表示している。詳細は [ZEN-TTS License](https://github.com/zenryokukikai/zen-tts/blob/main/LICENSE.md)。

音声合成：ZEN-TTS(https://zenryokukikai.com )

### sherpa-onnx + ReazonSpeech の用意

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

## 会話の性格・記憶・背景

- **背景**: 設定の「背景」で 茶室 / リビング / バス停 / なし を選べる。絵は SVG で、画面の明暗に合わせて色が変わる。
- **天気を背景に映す**: [utsuroi](https://github.com/RimgO/utsuroi) と同じ方式で、Open-Meteo の現在の天気を10分ごとに取得し、空模様を7種(快晴 / 晴れ時々くもり / くもり / 霧 / 雨 / 雪 / 雷雨)に分けて背景に映す。茶室は丸窓、リビングは窓、バス停は空に、雲・雨・雪・霧・稲光を描き、風が強いほど雨と雪が斜めに流れる。日の出・日の入りの前後40分は朝焼け・夕焼け、夜は夜空の色になる。場所は設定の「天気の場所」(地名)か「現在地の天気を使う」(ブラウザの位置情報。約1km単位に丸め、天気の取得だけに使う)。設定の「天気と時間帯を背景に映す」でオフにできる。
- **ツッコミ**: 設定の「ツッコミを入れる」がオンのとき、相手のボケや大げさな話に短くツッコみ、返事に緩急をつける。落ち込んでいる・困っているときはしない。
- **記憶**: LLM へ送るやり取りは直近12件だけ。それより前は、相手の発言を1件48字までに縮めたメモ(最大16件)にして渡す。追加の LLM 呼び出しはしない。
- **実用的な答え**: 所要時間の目安や地域の定番などは「だいたい」と添えて具体的に答える。運行状況や営業時間など変わりやすいものは、確かめるよう一言添える。
- **聞き間違い**: 話の流れから元の言葉が明らかなら読み替えて進め、見当がつかないときだけ聞き返す。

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
npm install                          # ビルド用の typescript を入れる
npm run vendor:sherpa                # 初回だけ。聞き取り(sherpa-onnx + ReazonSpeech)を取得する
npm start                            # 初回は ZEN-TTS を取得・ビルドしてから起動 → http://127.0.0.1:5173 を Chrome で開く
```

イヤホン推奨です。スピーカーの音をマイクが拾うと、AIが自分の声で話を止めてしまいます。

## デモの収録

`http://127.0.0.1:5173/?demo` を Chrome で開くと「デモを収録する」ボタンが出る。押すと、共有するタブを選ぶ画面が出るので「このタブ」を選ぶ。話し相手の雑談、背景と空模様の切り替え、聞き役の要約までを自動で進め、終わると `chanoma-demo.webm`(画面と音)と `chanoma-demo.json`(場面の開始時刻)が保存される。

- 台本は `public/demo-script.json`。相手役のセリフ、聞き役の場面のつぶやきと間(`pauseAfter`、ミリ秒)、声を書き換えられる。
- 相手役の声も ZEN-TTS で合成する(既定は `kai`、聞き役の場面のもう一人は `hashiro`)。`?demo&me=hashiro&friend=kai` のように変えられる。AIの声は設定の「声(ZEN-TTS)」のまま。
- 合成した相手役の声は、マイクを通さずに聞き取りへ直接流す。聞き取り・返事・読み上げは本番と同じ処理を通る。聞き取れなかった行だけ文字で渡し、JSON に `fallback` と記録する。
- 話し相手の場面は実際の天気で進める。背景を切り替えて見せる場面だけ、天気を仮の値にしている。
- 収録中はマイクを開かない。設定は収録後に元へ戻る。

## 環境変数

| 変数                                        | 既定                                  | 用途                                   |
| ------------------------------------------- | ------------------------------------- | -------------------------------------- |
| `PORT`                                    | 5173                                  | アプリのポート                         |
| `SPEECH_URL`                              | http://127.0.0.1:8080                 | speech.cpp のアドレス                  |
| `OLLAMA_URL` / `OLLAMA_MODEL`           | http://127.0.0.1:11434 / 先頭のモデル | Ollama                                 |
| `LAYA_URL` / `LAYA_MODEL` / `LAYA_THRESHOLD` | http://127.0.0.1:8000 / `laya-multilingual` / 0.65 | [Laya](https://github.com/NandhaKishorM/laya)(辞書修正の文脈判定・任意) |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | なし / claude-haiku-5-5               | Anthropic API                          |
| `PLACE`                                   | 東京                                  | 天気の既定の場所(画面の設定でも変更可) |
| `NEWS_RSS`                                | Google ニュース(日本)                 | 見出しを取る RSS                       |

## 部品が欠けたときの動き

- speech.cpp なし → 文字入力+ブラウザ内蔵の読み上げで会話できる
- 発話検出モデルなし、または realtime の設定が通らない → ブラウザ側で発話を切り出し、発話ごとに認識する方式へ自動で切り替え
- 天気・ニュースが取れない → AIは「いま確認できない」と答える

## よく使う言葉(辞書)と Laya 連携

画面右側の「よく使う言葉(辞書)」に、正しい表記と読み・誤変換パターンを登録すると、音声の文字起こしを自動で修正します。登録した言葉は AI のプロンプトにも共有されます。

- **即時置換(既定)**: 登録した読み・誤変換パターンに一致すると 0ms で置換します(ひらがな・カタカナの違いや英字の大文字小文字も吸収)。
- **文脈で判断(Laya・任意)**: 同音異義語など単純置換で誤爆しやすい語は「文脈で判断(Laya)」をオンにします。[Laya](https://github.com/NandhaKishorM/laya) の `laya-serve` が起動しているときだけ、`POST /v1/systemone` の `noul` / `choice` で数十msの文脈判定を行って適宜置換します(未起動時は安全のため未置換のまま LLM へ渡します)。
- **一括取込・選択登録**: CSV(UTF-8 / Shift_JIS)や XLSX ファイルからのインポート、CSV 書き出しに対応しています。また、会話の記録や字幕の自分の発話から誤変換された箇所をマウスでドラッグ選択すると、その場から正しい表記を辞書登録できます。

```sh
# Laya を使う場合(任意・別ターミナル)
pip install "laya[serve]"
LAYA_PRELOAD=1 laya-serve
```

## 構成

- `server.mjs` — 画面の配信、話題候補の生成(`POST /api/topics`)、辞書修正と Laya 連携(`POST /api/fix-transcript`)、要約とネタの生成(`POST /api/digest`)、speech.cpp への中継(HTTP と WebSocket)、LLM 呼び出し、天気・見出しの取得、人格プロンプト
- `public/app.js` — マイク、聞き取り、割り込み制御、文ごとの逐次合成と再生
- `public/mic-worklet.js` — マイク音声を100msごとに切り出す

仕様書は [docs/SPEC.md](docs/SPEC.md) にあります。
