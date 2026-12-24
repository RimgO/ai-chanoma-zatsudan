// 表示: 状態の文字、顔、うなずき、字幕、上部の札(chip)
import { $, S, cfg } from './core.js';

const LABEL = { idle: 'お休み中', listening: '聞いています', thinking: '考え中', speaking: '話しています', held: 'どうぞ' };
function setState(s) {
  S.state = s;
  $('#orb').dataset.s = s;
  $('#state').textContent = cfg.mode === 'listen' && s === 'listening' ? '傾聴中' : LABEL[s];
  $('#faceState').textContent = cfg.mode === 'listen' && s !== 'idle' ? '傾聴中' : LABEL[s];
  $('#listener').dataset.s = s;
  $('#listener').classList.toggle('off', s === 'idle');
  if (s === 'idle') nod(false);
}
// 聞き役の顔: 声が聞こえている間うなずく。声が止んでも少しのあいだ続ける
const faceOn = () => cfg.mode === 'listen' || cfg.face;
function showFace() { // 聞き役では常に顔。話し相手では設定しだい
  $('#listener').hidden = !faceOn();
  document.body.classList.toggle('faced', faceOn());
}
function nod(on, lingerMs = 1500) {
  clearTimeout(S.nodTimer);
  if (on) $('#fHead').classList.add('nod');
  else S.nodTimer = setTimeout(() => $('#fHead').classList.remove('nod'), S.state === 'idle' ? 0 : lingerMs);
}
function caption(who, text, partial) {
  const el = $('#caption');
  el.className = 'caption ' + who;
  el.innerHTML = '';
  const w = document.createElement('span'); w.className = 'who'; w.textContent = who === 'you' ? 'あなた' : '茶の間';
  const t = document.createElement('span'); if (partial) t.className = 'partial'; t.textContent = text.slice(-140);
  el.append(w, t);
}
function chip(id, ok, text) { const c = $(id); c.className = 'chip ' + (ok ? 'ok' : 'ng'); c.textContent = text; }

export { caption, chip, faceOn, nod, setState, showFace };
