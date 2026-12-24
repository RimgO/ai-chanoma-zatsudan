// 話し相手モード: 話題の候補(枝葉)
import { $, S, cfg, log, waitSpeech } from './core.js';
import { caption } from './view.js';
import { ensurePlayer, player } from './audio.js';
import { startTurn } from './turn.js';
import { demogEst } from './demog.js';
import { placeParam } from './weather.js';

function updateTopicsHint(preview = '') {
  const el = $('#topics-hint');
  if (preview) el.textContent = '「' + preview + '」';
  else if (S.queuedTopic) el.textContent = '話し終えてから「' + (S.queuedTopic.label || S.queuedTopic.prompt) + '」へ進みます';
  else el.textContent = '';
}
function renderTopics(list) {
  const wrap = $('#topics-leaves');
  wrap.querySelectorAll('.leaf').forEach((n) => n.remove());
  for (const t of list.slice(0, 4)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'leaf' + (S.queuedTopic?.prompt === t.prompt ? ' queued' : '');
    btn.title = t.prompt;
    const sp = document.createElement('span');
    sp.textContent = t.label;
    btn.append(sp);
    btn.onmouseenter = btn.onfocus = () => updateTopicsHint(t.prompt);
    btn.onmouseleave = btn.onblur = () => updateTopicsHint();
    btn.onclick = () => pickTopic(t, btn);
    wrap.append(btn);
  }
}
async function sendUserText(text) {
  ensurePlayer(); await player.ctx.resume();
  if (S.turn) { S.interrupts++; S.justInterrupted = true; }
  S.nudges = 0; log('you', text); caption('you', text);
  startTurn(text);
}
function pickTopic(t, btn) {
  if (waitSpeech()) {
    if (S.queuedTopic?.prompt === t.prompt) { S.queuedTopic = null; btn.classList.remove('queued'); updateTopicsHint(); return; }
    S.queuedTopic = t;
    $('#topics-leaves').querySelectorAll('.leaf').forEach((n) => n.classList.toggle('queued', n === btn));
    updateTopicsHint();
    return;
  }
  sendUserText(t.prompt);
}
async function refreshTopics({ fresh = false } = {}) {
  if (cfg.mode !== 'talk' || S.turn) return;
  S.topicsAbort?.abort();
  const ac = S.topicsAbort = new AbortController();
  const btn = $('#topics-refresh');
  btn.disabled = true;
  if (!S.topics.length) $('#topics-hint').textContent = '話題の芽を育てています…';
  try {
    const r = await fetch('/api/topics', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal,
      body: JSON.stringify({
        messages: S.history.slice(-8),
        profile: { gen: cfg.gen, est: demogEst(), place: placeParam() },
        model: cfg.model,
        exclude: fresh ? S.topics.map((t) => t.label) : [],
      }),
    });
    if (!r.ok) return;
    const d = await r.json();
    if (ac.signal.aborted) return;
    if (Array.isArray(d.topics) && d.topics.length) { S.topics = d.topics; renderTopics(S.topics); }
  } catch {} finally {
    if (!S.topicsAbort || S.topicsAbort === ac) {
      if (S.topicsAbort === ac) S.topicsAbort = null;
      btn.disabled = false;
      updateTopicsHint();
    }
  }
}
$('#topics-refresh').onclick = () => refreshTopics({ fresh: true });

export { refreshTopics, sendUserText, updateTopicsHint };
