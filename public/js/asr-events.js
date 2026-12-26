// 聞き取りの出来事(話しはじめ・途中・確定)への対応。3つの方式で共通
import { S, cfg, log, note, waitSpeech } from './core.js';
import { caption, faceOn, nod, setState } from './view.js';
import { player } from './audio.js';
import { out } from './voice.js';
import { interrupt, resumeAi, startTurn } from './turn.js';
import { hear } from './listen.js';
import { applyDict } from './dict.js';
import { AIZUCHI, aiAizuchi } from './aizuchi.js';

function onUserSpeechStart() {
  if (faceOn()) nod(true);
  if (waitSpeech()) return;
  S.userSpeaking = true;
  clearTimeout(S.nudgeTimer); clearTimeout(S.commitTimer); clearTimeout(S.resumeTimer);
  if (S.state === 'listening' && S.aiDoneAt && S.latency == null) S.latency = Math.round((performance.now() - S.aiDoneAt) / 100) / 10;
  if (S.turn && out.busy()) { // まず声を下げ、話し続けたら止めて待つ
    player?.duck(0.25);
    S.holdTimer = setTimeout(() => { if (S.userSpeaking && S.turn) { out.pause(); S.held = true; setState('held'); } }, 600);
  }
  if (cfg.aizuchi && !S.turn && cfg.mode === 'talk') S.aizuchiTimer = setTimeout(aiAizuchi, 3500);
}
function onUserSpeechStop() {
  S.userSpeaking = false;
  nod(false);
  clearTimeout(S.holdTimer); clearTimeout(S.aizuchiTimer);
  if (waitSpeech()) return;
  if (S.turn) S.resumeTimer = setTimeout(() => { if (!S.asrBusy) resumeAi(); }, 5000); // 文字起こしが届かなければ続きを話す
  if (S.pending.length) S.commitTimer = setTimeout(commitPending, 1500);
}
function onUserPartial(delta) { if (waitSpeech()) return; S.partial += delta; caption('you', S.partial, true); }
function onUserUtterance(raw) {
  const text = (raw || '').trim(); S.partial = '';
  if (cfg.mode === 'listen') {
    if (text) applyDict(text).then((fixed) => { if (cfg.mode === 'listen') hear(fixed); });
    return;
  }
  if (waitSpeech()) return;
  if (!text) { resumeAi(); if (S.pending.length) S.commitTimer = setTimeout(commitPending, 500); return; }
  if (S.turn && AIZUCHI.test(text.replace(/[\u3001\u3002\uFF01\uFF1F!?\s]/g, ''))) { note('相づち「' + text + '」'); resumeAi(); return; }
  if (S.turn) { interrupt(); S.interrupts++; S.justInterrupted = true; }
  S.nudges = 0; S.pending.push(text);
  caption('you', S.pending.join(' '));
  clearTimeout(S.commitTimer);
  S.commitTimer = setTimeout(commitPending, 500); // 息継ぎで区切れた発話をまとめる
}
async function commitPending() {
  if (S.userSpeaking || S.asrBusy || !S.pending.length) return; // 文字にしている途中の発話があれば、それを待ってまとめる
  const raw = S.pending.splice(0).join(' ');
  const text = await applyDict(raw);
  if (waitSpeech()) return;
  caption('you', text);
  log('you', text);
  startTurn(text);
}

export { onUserPartial, onUserSpeechStart, onUserSpeechStop, onUserUtterance };
