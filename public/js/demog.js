// 年代・性別の推定(設定でオンのときだけ)。話題選びの手がかりにする
import { $, S, cfg, note } from './core.js';
import { gaze } from './gaze-read.js';

// 4秒ごとに1回推定し、直近の結果をまとめて使う。年代は中央値を10歳きざみに、性別は結果がそろったときだけ採る。推定は保存しない。
const demog = { ages: [], g: [], timer: null, loaded: false, age: '', gender: '' };
function demogEst() { // サーバーへ渡す分。オフの項目は渡さない
  const e = {}; if (cfg.ageEst && demog.age) e.age = demog.age; if (cfg.genderEst && demog.gender) e.gender = demog.gender;
  return e.age || e.gender ? e : undefined;
}
function demogChip() {
  const c = $('#c-age'), show = gaze.on && cfg.ageEst;
  c.hidden = !show; if (show) c.textContent = demog.age ? `推定: ${demog.age}くらい` : '推定: 年代を見ています…';
}
async function demogTick() {
  if (!gaze.on || !gaze.present || demog.busy) return;
  demog.busy = true;
  try {
    const r = gaze.simAge ? { age: gaze.simAge + (Math.random() - 0.5) * 4, gender: 'male', p: 0.5 } : window.__demogRead ? await window.__demogRead() : await gaze.win.demogRead();
    if (r && Number.isFinite(r.age)) {
      demog.ages.push(r.age); if (demog.ages.length > 15) demog.ages.shift();
      demog.g.push((r.gender === 'male' ? 1 : -1) * (r.p ?? 1)); if (demog.g.length > 15) demog.g.shift();
      if (demog.ages.length >= 3) {
        const a = [...demog.ages].sort((x, y) => x - y)[demog.ages.length >> 1];
        demog.age = a < 20 ? '10代以下' : a >= 80 ? '80代以上' : Math.floor(a / 10) * 10 + '代';
        const m = demog.g.reduce((x, y) => x + y, 0) / demog.g.length;
        demog.gender = m > 0.4 ? '男性' : m < -0.4 ? '女性' : ''; // 結果が割れているときは使わない
      }
    }
  } catch (e) { if (!demog.err) { demog.err = true; note('年代・性別の推定でエラー: ' + String(e.message || e).slice(0, 120)); } }
  demog.busy = false; demogChip();
}
async function demogSync() { // 設定と目線の検出の状態に合わせて、推定を始める・止める
  const want = gaze.on && (cfg.ageEst || cfg.genderEst);
  clearInterval(demog.timer); demog.timer = null;
  if (!want) { demog.ages = []; demog.g = []; demog.age = demog.gender = ''; return demogChip(); }
  try {
    if (!window.__demogRead && !gaze.simAge) {
      if (!S.caps.demog) throw new Error('推定のモデルがまだ取得されていません(npm install → npm start をやり直してください)');
      if (!demog.loaded) { await gaze.win.demogInit(); demog.loaded = true; }
    }
    demog.timer = setInterval(demogTick, 4000); demogTick();
  } catch (e) { note('年代・性別の推定を始められません: ' + String(e.message || e).slice(0, 120)); }
  demogChip();
}

export { demogEst, demogSync };
