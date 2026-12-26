// 会話の開始と終了、文字での入力
import { $, S, cfg, note, waitSpeech } from './core.js';
import { chip, setState } from './view.js';
import { ensurePlayer, player } from './audio.js';
import { asrEngine, engine, loadZen } from './voice.js';
import { interrupt, startTurn } from './turn.js';
import { startMic, stopMic } from './mic.js';
import { connectAsr } from './asr-speech.js';
import { startSherpa } from './asr-sherpa.js';
import { startNano } from './asr-nano.js';
import { hear, runDigest } from './listen.js';
import { sendUserText, updateTopicsHint } from './topics.js';
import { loadClips } from './aizuchi.js';
import { refreshStatus } from './status.js';
import { gaze } from './gaze-read.js';

async function start() {
  ensurePlayer(); await player.ctx.resume();
  await refreshStatus();
  S.on = true; $('#toggle').textContent = '終わる';
  if (engine() === 'zen' && cfg.mode === 'talk') loadZen();
  if (cfg.asr !== 'speech' && !S.caps.sherpa) note((asrEngine() === 'speech' ? 'sherpa-onnx が未取得のため、speech.cpp で聞き取ります。' : '') + 'sherpa-onnx がまだ取得されていません。ターミナルで `npm run vendor:sherpa` を実行してから、ページを再読み込みしてください。');
  else if (cfg.asr === 'nano' && !S.caps.nano) note('Fun-ASR-Nano がまだ取得されていないため、ReazonSpeech で聞き取ります。ターミナルで `npm run vendor:nano` を実行してから、ページを再読み込みしてください。');
  try { const ae = asrEngine(); if (!S.demo) await startMic(); if (ae === 'sherpa' || ae === 'nano') await startSherpa(); else connectAsr(); if (ae === 'nano') await startNano(); } // デモ収録中はマイクを開かず、合成した声を聞き取りに直接流す
  catch (e) { chip('#c-asr', false, '聞き取り: 使えません(文字入力のみ)'); note('聞き取りを始められません: ' + (e.message || e)); }
  if (cfg.aizuchi) loadClips();
  gaze.armed = false; gaze.autoListen = false;
  if (cfg.mode === 'talk') startTurn(null, { greet: true }); else setState('listening');
}
function stop() {
  S.on = false; $('#toggle').textContent = cfg.mode === 'listen' ? '聞きはじめる' : '話しはじめる';
  for (const t of ['nudgeTimer', 'commitTimer', 'resumeTimer', 'holdTimer', 'aizuchiTimer']) clearTimeout(S[t]);
  if (cfg.mode === 'listen' && S.heard.length > S.digested) runDigest();
  S.queuedTopic = null; updateTopicsHint();
  $('#topics-leaves').querySelectorAll('.leaf.queued').forEach((n) => n.classList.remove('queued'));
  interrupt(); S.asrMode = 'off'; S.ws?.close(); S.pending = []; S.userSpeaking = false;
  stopMic();
  gaze.armed = false; gaze.lookSince = 0; // 手で終えた直後に、目線だけでまた始まらないようにする(いったん目を離すと再び有効)
  setState('idle'); refreshStatus();
}
$('#toggle').onclick = () => (S.on ? stop() : start());
$('#textform').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('#text').value.trim(); if (!text) return;
  $('#text').value = '';
  if (cfg.mode === 'listen') return hear(text);
  if (waitSpeech()) {
    S.queuedTopic = { label: text.slice(0, 14), prompt: text };
    $('#topics-leaves').querySelectorAll('.leaf.queued').forEach((n) => n.classList.remove('queued'));
    updateTopicsHint();
    note('いまの話が終わってから伝えます: ' + text);
    return;
  }
  sendUserText(text);
};

export { start, stop };
