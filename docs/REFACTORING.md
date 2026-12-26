# リファクタリングの記録

2026-12-25。作業ブランチは `refactor`。動きは変えず、ファイルの分け方と文書の構成を整えた。構成の説明は [ARCHITECTURE.md](ARCHITECTURE.md) にある。

| 段階 | 内容 | 前 | 後 |
| --- | --- | --- | --- |
| サーバー | 役割ごとに分割 | `server.mjs` 1,007行 | 入口 + `lib/` 13ファイル |
| 画面 | 役割ごとに分割 | `app.js` 1,675行 | 入口 + `js/` 27ファイル |
| 見た目 | CSS を分離 | `index.html` 内 | `style.css` |
| 掃除 | 設定の保存の重複、古い設定の読み替え、古いコメント | — | `saveCfg()` にまとめる など |
| 文書 | 役割ごとに分割し、現状に合わせる | `README.md` 205行 + `SPEC.md` | 短い README + `docs/` |

## 確かめ方(`tools/refactor/`)

初回だけ `cd tools/refactor && npm install`。画面の確認には Python の playwright と Chromium が要る。

```sh
# サーバー: 12通りの設定で、決まった要求の応答と LLM への要求を記録し、分ける前の記録と比べる
node tools/refactor/snap.mjs . /tmp/snap && diff -r tools/refactor/baseline/server /tmp/snap && echo 一致

# 画面: 話す・聞き役・設定・目線・古い設定の読み替え・合言葉を通し、分ける前の記録と比べる(約3分)
python3 tools/refactor/ui.py . /tmp/ui.json && python3 tools/refactor/uidiff.py tools/refactor/baseline/ui.json /tmp/ui.json
```

- `stub.mjs` が時刻を固定し、外への通信を決まった応答に差し替えるので、記録は毎回同じになる。まれに、読み込みの時間のずれで `tts` の回数だけが違うことがある。そのときは、もう一度通す。
- `baseline/` は分ける前の記録。機能を変えたときは、変わる点を確かめたうえで取り直す。
- `split.mjs` は、行の対応表(`plan-*.json`)に従って1つのファイルを機械的に分ける道具。今回の分割に使った。

## 分けたあとに変えたこと

- サーバーから、方言の「しっかり使う」(`level: 'strong'`)と地域の直接指定(`area`)を外した。画面からは使っていなかった。基準の記録 `chat-dialect-strong` は、方言を使わない応答に取り直した。
- 設定「口が動いていないときは聞き取らない」(`lipGate`)の既定をオンにした。基準の記録 `ui.json` を取り直した。
- 目線の位置の検出を MediaPipe から BullsEye に変えた(口・在席は MediaPipe のまま。統計を送らない 0.10.35 に固定)。位置合わせの操作、設定の項目、上部の札が変わったので、基準の記録を取り直した。記録は、目線の部品を用意した状態のもの。
