// 設定欄と cfg をつなぐ
import { $, S, cfg, note } from './core.js';
import { setState, showFace } from './view.js';
import { resumeAi } from './turn.js';
import { refreshTopics } from './topics.js';
import { gazeDebugDraw, startGaze, stopGaze } from './gaze.js';
import { demogSync } from './demog.js';
import { loadClips } from './aizuchi.js';
import { refreshStatus, warmLlm } from './status.js';
import { drawWeather, refreshToday } from './weather.js';
import { gaze } from './gaze-read.js';

for (const [id, key] of [['#f-scene', 'scene'], ['#f-humor', 'humor'], ['#f-wx', 'wxScene'], ['#f-gaze', 'gaze'], ['#f-gazedbg', 'gazeDebug'], ['#f-lipgate', 'lipGate'], ['#f-gazehi', 'gazeHi'], ['#f-ageest', 'ageEst'], ['#f-genderest', 'genderEst'], ['#f-geo', 'useGeo'], ['#f-face', 'face'], ['#f-asr', 'asr'], ['#f-tts', 'tts'], ['#f-zen', 'zenVoice'], ['#f-name', 'name'], ['#f-gen', 'gen'], ['#f-place', 'place'], ['#f-dialect', 'dialect'], ['#f-voice', 'voice'], ['#f-model', 'model'], ['#f-wait', 'waitEnd'], ['#f-nudge', 'nudge'], ['#f-aizuchi', 'aizuchi']]) {
  const el = $(id), isCheck = el.type === 'checkbox';
  if (isCheck) el.checked = cfg[key]; else if (key !== 'model') el.value = cfg[key];
  el.onchange = () => {
    cfg[key] = isCheck ? el.checked : el.value.trim();
    localStorage.setItem('chanoma', JSON.stringify(cfg));
    if (key === 'place') { refreshToday(); refreshTopics(); }
    if (key === 'wxScene') drawWeather(S.wxNow);
    if (key === 'gaze') { if (cfg.gaze) startGaze(); else stopGaze(); }
    if (key === 'lipGate' && cfg.lipGate && !cfg.gaze) note('口の動きを見るには、「カメラで目線と在席を見る」もオンにしてください。');
    if (key === 'ageEst' || key === 'genderEst') { if (cfg[key] && !cfg.gaze) note('推定には、「カメラで目線と在席を見る」もオンにしてください。'); demogSync(); }
    if (key === 'gazeHi' && gaze.on) { stopGaze(); startGaze(); }
    if (key === 'gazeDebug') { if (cfg.gazeDebug && !cfg.gaze) note('目線の位置を表示するには、「カメラで目線と在席を見る」もオンにしてください。'); gazeDebugDraw(); }
    if (key === 'useGeo') { if (cfg.useGeo) cfg.geo = null; refreshToday().then(refreshTopics); }
    if (key === 'gen') refreshTopics();
    if (key === 'waitEnd' && cfg.waitEnd && S.held) resumeAi();
    if (key === 'model' || key === 'tts' || key === 'zenVoice') refreshStatus();
    if (key === 'model') warmLlm();
    if (key === 'face') { showFace(); setState(S.state); }
    if (key === 'scene') document.body.dataset.scene = cfg.scene;
    if (key === 'asr') { if (S.on) note('聞き取りの方式は、いったん「終わる」を押してから始め直すと切り替わります。'); else refreshStatus(); }
    if (key === 'aizuchi' && cfg.aizuchi && S.on) loadClips();
  };
}
