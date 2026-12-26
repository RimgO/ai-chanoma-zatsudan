// 目線の位置: BullsEye(https://github.com/bigspinai/bullseye)で、画面のどこを見ているかを求める。
// カメラは gaze-frame.html が開いたものを借りる(口の動き・在席・年代の推定と同じ1台を使う)。計算は Web Worker の中で動く
import { S, cfg, note } from './core.js';
import { gaze } from './gaze-read.js';

const bull = { tracker: null, fit: null, state: 'off', error: '', p: null, hz: 0, opening: null, gen: 0 }; // state: off | loading | ready | error
const FRESH_MS = 600; // これより古い値は使わない

async function openBull() { // カメラが動き出したあとに呼ぶ
  if (bull.tracker || bull.opening || document.hidden) return bull.opening;
  const stream = gaze.win?.gazeStream?.(); if (!stream || !S.caps.bullseye) return;
  const gen = ++bull.gen;
  bull.state = 'loading'; bull.error = '';
  return bull.opening = (async () => {
    try {
      const { openTracker } = await import('../vendor/bullseye/sdk/index.js');
      const t = await openTracker({ assets: new URL('vendor/bullseye/model/', document.baseURI).pathname, camera: { ownership: 'host', stream }, execution: 'worker', profiles: 'local-opt-in',
        // 6点の確認の合否: 画面の中央をずっと答える場合より、ずれが小さいこと
        accept: (c) => c.centerErrorCssPx != null && c.accuracy.cssPx.median < c.centerErrorCssPx });
      if (gen !== bull.gen) { await t.dispose(); return; } // 読み込んでいるあいだに止められた
      bull.tracker = t; bull.state = 'ready';
      t.onFrame((f) => { // 位置合わせの前は provisional(だれにでも使うおおよその値)、確認まで済むと calibrated
        if (f.state !== 'provisional' && f.state !== 'calibrated') return; // まばたきなどで測れなかった
        const now = performance.now(); if (bull.p) bull.hz = 0.85 * bull.hz + 0.15 * (1000 / Math.max(1, now - bull.p.at));
        bull.p = { x: f.x / innerWidth, y: f.y / innerHeight, at: now, exact: f.state === 'calibrated' };
      });
      t.closed.then(({ reason, error }) => {
        if (bull.tracker !== t) return;
        Object.assign(bull, { tracker: null, fit: null, p: null, state: reason === 'failed' ? 'error' : 'off', error: error ? String(error.message || error) : '' });
        if (reason === 'failed') note('目線の位置の検出が止まりました: ' + bull.error);
        else if (reason === 'hidden') bull.wasHidden = true; // 別のタブに移ると BullsEye は止まる。戻ったら開き直す
        dispatchEvent(new Event('bull-change'));
      });
    } catch (e) { if (gen === bull.gen) { bull.state = 'error'; bull.error = String(e.message || e).split('\n')[0].slice(0, 160); note('BullsEye を始められないため、目線の位置はおおよその値になります: ' + bull.error); } }
    finally { if (gen === bull.gen) bull.opening = null; dispatchEvent(new Event('bull-change')); }
  })();
}
function closeBull() {
  bull.gen++; const t = bull.tracker;
  Object.assign(bull, { tracker: null, fit: null, p: null, state: 'off', opening: null, wasHidden: false });
  t?.dispose().catch(() => {}); dispatchEvent(new Event('bull-change'));
}
// いまの目線の位置(画面に対する割合。画面の外なら 0〜1 を外れる)。測れていなければ null
const bullPoint = () => (bull.p && performance.now() - bull.p.at < FRESH_MS ? bull.p : null);
// ウィンドウの大きさ・位置・拡大率が変わると、BullsEye は位置合わせを無効にする
function bullCheck() {
  if (!bull.fit || gaze.cal || bull.tracker?.fit === bull.fit) return;
  bull.fit = null; note('ウィンドウの大きさか位置が変わったため、目線の位置合わせが無効になりました。設定の「位置合わせをする」をやり直してください。');
  dispatchEvent(new Event('bull-change'));
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !bull.wasHidden || !gaze.on) return;
  bull.wasHidden = false; openBull().then(() => { if (cfg.gazeCal) note('別のタブから戻ったので、目線の位置を合わせるには、設定の「前回の位置合わせを使う」で6点の確認をしてください。'); });
});

export { bull, bullCheck, bullPoint, closeBull, openBull };
