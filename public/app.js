// 茶の間 — ブラウザ側の入口。常時聞き取り + 割り込み + 逐次合成で全二重のふるまいを作る。
// ここは起動の手順だけ。中身は js/ の役割ごとのファイルにある。
import { $, S, cfg, note, saveCfg } from './js/core.js';
import { asrEngine, engine, loadZen } from './js/voice.js';
import { sherpaModule } from './js/asr-sherpa.js';
import { loadNano } from './js/asr-nano.js';
import { setMode } from './js/listen.js';
import { refreshTopics } from './js/topics.js';
import { renderDict, updateLayaBadge } from './js/dict.js';
import { gazeDebugDraw, startGaze } from './js/gaze.js';
import { CAL_V, calNote } from './js/calibrate.js';
import { DEMO, runDemo } from './js/demo.js';
import { refreshStatus, warmLlm } from './js/status.js';
import { refreshToday } from './js/weather.js';
// 取り込むだけで働くもの(ボタンや入力欄に処理を結びつける)
import './js/session.js';
import './js/dict-select.js';
import './js/settings.js';

if (DEMO.has('demo')) { $('#demo-btn').hidden = false; $('#demo-btn').onclick = runDemo; }

document.body.dataset.scene = cfg.scene;
setMode(cfg.mode, true);
renderDict(); updateLayaBadge();
if (navigator.geolocation) $('#geo-row').hidden = false;
refreshStatus().then(warmLlm); refreshToday(); refreshTopics();
setInterval(refreshToday, 600e3); // 天気は10分ごとに取り直す
// 起動後に、使う予定のモデルを先に読み込んでおく(「話しはじめる」を押してからの待ち時間を減らす)
async function preload() {
  await refreshStatus();
  if (S.demo || S.on) return;
  const jobs = [];
  if (['sherpa', 'nano'].includes(asrEngine())) jobs.push(sherpaModule());
  if (asrEngine() === 'nano') jobs.push(loadNano());
  if (engine() === 'zen') jobs.push(loadZen());
  if (cfg.gaze) jobs.push(startGaze());
  if (!jobs.length) return;
  note('モデルを先に読み込んでいます…');
  const r = await Promise.allSettled(jobs);
  note(r.every((x) => x.status === 'fulfilled') ? 'モデルの読み込みが済みました。' : '一部のモデルは「話しはじめる」を押したときに読み込みます。');
}
if (cfg.gazeCal && cfg.gazeCal.v !== CAL_V) { cfg.gazeCal = null; saveCfg(); } // 以前の方式の位置合わせは使えないので消す
calNote();
setTimeout(() => preload().then(() => gazeDebugDraw()), 800);
