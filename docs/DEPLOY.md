# Firebase に載せる

Hosting(画面と部品)と Cloud Functions(`/api/*`)に載せる。Cloud Functions を使うので、プロジェクトは従量課金の Blaze プランにする。

```sh
npm install -g firebase-tools           # 初回だけ
firebase login
firebase use --add                      # 作ったプロジェクトを選ぶ(.firebaserc ができる)
firebase functions:secrets:set GEMINI_API_KEY   # Google AI Studio で作った鍵
firebase functions:secrets:set CHANOMA_PASS     # 合言葉(知っている人だけが使える)
npm run vendor && npm run vendor:sherpa  # 載せる部品を public/vendor/ にそろえる
(cd functions && npm install)
npm run deploy
```

- 返事を作る LLM は Gemini API(既定は `gemini-3.7-flash`。変えるときは `functions/index.js` で `GEMINI_MODEL` を設定)。手元では `GEMINI_API_KEY=… npm start` でも試せる。
- 合言葉(`CHANOMA_PASS`)を設定すると、`/api/*` は合言葉を入れた人だけに応える。最初に合言葉の画面が出る。手元でも `CHANOMA_PASS=… npm start` で同じ動きになる。
- 合言葉なしで開放する日は `CHANOMA_OPEN_DATES`(日本時間の `YYYY-MM-DD`、カンマ区切り)で決める。`functions/index.js` の既定は `2026-12-25`。その日だけ合言葉の画面が出ず、日付が変わると元に戻る。
- 費用の暴走を防ぐ回数の上限は `CHANOMA_DAILY_MAX`(全体、既定4000)と `CHANOMA_IP_DAILY_MAX`(同じ接続元、既定300)。LLM を呼ぶ回数を日本時間の1日単位で数え、超えると断りの文を返す。数は関数の1台ごとに持つ目安で、再起動すると0に戻る。確実な上限は Google Cloud の予算アラートで設ける。
- 聞き取り・声・目線・年代の推定は、手元と同じくブラウザの中で動く。speech.cpp と Laya(辞書の文脈判断)は公開先では使えない。
- `firebase.json` で全ページに `Cross-Origin-Opener-Policy` と `Cross-Origin-Embedder-Policy` を付けている。
- Hosting 経由の応答は60秒で打ち切られる。
- 聞き取りのモデルは約170MBあり、初めて開く人ごとにその分の転送が発生する。Hosting の無料枠の転送量は1日360MB、超えた分は1GBあたり0.15ドル([料金ページ](https://firebase.google.com/pricing)、2026年12月に確認)。新しい利用者が1日に2人ほどで無料枠を使い切る。
