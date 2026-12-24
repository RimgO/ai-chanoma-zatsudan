// 1ターン: 考える → 文ごとに話す。割り込み、再開、沈黙への声かけ
import { $, S, cfg, err, log, note } from './core.js';
import { caption, setState } from './view.js';
import { player } from './audio.js';
import { EMO, engine, out, ttsSentence } from './voice.js';
import { refreshTopics, sendUserText, updateTopicsHint } from './topics.js';
import { demogEst } from './demog.js';
import { GREET, NUDGE } from './prompts.js';
import { learnName } from './name.js';
import { placeParam } from './weather.js';

async function* sse(r) {
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (line.startsWith('data:')) yield JSON.parse(line.slice(5));
    }
  }
}
const speakable = (t) => t.replace(/[*#`_>~\[\]()\uFF08\uFF09\u300C\u300D]/g, '').replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim();
function queueSentence(turn, text) {
  const clean = speakable(text);
  if (!/[\p{L}\p{N}]/u.test(clean)) return;
  const s = { text: clean, startAt: null };
  turn.sentences.push(s);
  turn.chain = turn.chain.then(() => ttsSentence(turn, s)).catch((e) => { if (!turn.abort.signal.aborted) err(e.message || e); });
}
function splitSentences(turn, buf, final) {
  for (;;) {
    const m = buf.match(/^[\s\S]*?[\u3002\uFF01\uFF1F!?\n]+/);
    const cut = m ? m[0].length : buf.length > 70 ? buf.lastIndexOf('、') + 1 : 0;
    if (!cut) break;
    queueSentence(turn, buf.slice(0, cut)); buf = buf.slice(cut);
  }
  if (final && buf.trim()) { queueSentence(turn, buf); buf = ''; }
  return buf;
}

async function startTurn(userText, opt = {}) {
  if (S.turn) interrupt();
  S.topicsAbort?.abort(); S.topicsAbort = null;
  clearTimeout(S.nudgeTimer);
  const mood = { latencySec: S.latency, lastChars: userText ? userText.length : null, interrupts: S.interrupts,
    justInterrupted: S.justInterrupted, silent: !!opt.nudge };
  S.justInterrupted = false; S.latency = null;
  if (userText) learnName(userText);
  S.history.push({ role: 'user', content: userText || opt.hidden || (opt.greet ? GREET : NUDGE) });
  const turn = S.turn = { abort: new AbortController(), sentences: [], text: '', chain: Promise.resolve(), el: null };
  const wantTag = engine() === 'zen'; // ZEN-TTS のときは返事の先頭に声の調子の印を付けてもらう
  let head = wantTag ? '' : null;
  setState('thinking');
  const t0 = performance.now(); let first = 0;
  try {
    const r = await fetch('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: turn.abort.signal,
      body: JSON.stringify({ messages: S.history, profile: { name: cfg.name, gen: cfg.gen, est: demogEst(), place: placeParam(), dict: cfg.dict, humor: cfg.humor, dialect: { level: cfg.dialect ? 'light' : '' } }, mood, model: cfg.model, emotionTag: wantTag }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || '応答の取得に失敗 ' + r.status);
    let buf = '';
    for await (const ev of sse(r)) {
      if (ev.error) throw new Error(ev.error);
      if (!ev.t) continue;
      first ||= performance.now() - t0;
      let piece = ev.t;
      if (head != null) { // 先頭の [明るく] などを取り出し、読み上げと表示からは外す
        head += piece;
        const m = head.match(/^\s*[\[\uFF3B\u3010]([^\]\uFF3D\u3011]{1,8})[\]\uFF3D\u3011]\s*/);
        if (m) { turn.emotion = EMO[m[1]]; piece = head.slice(m[0].length); head = null; }
        else if (/^\s*[\[\uFF3B\u3010]/.test(head) && head.length < 14) continue;
        else { piece = head; head = null; }
        if (!piece) continue;
      }
      turn.text += piece; buf += piece;
      turn.el ??= log('ai', ''); turn.el.textContent = turn.text; $('#log').scrollTop = 1e9;
      caption('ai', turn.text);
      buf = splitSentences(turn, buf, false);
    }
    if (head) { turn.text += head; buf += head; }
    splitSentences(turn, buf, true);
    await turn.chain;
    await player?.drained();
    if (S.turn !== turn) return;
    if (turn.text.trim()) { S.history.push({ role: 'assistant', content: turn.text.trim() }); note(`返事が出るまで ${(first / 1000).toFixed(1)}秒`); }
    else err('返事が空でした。設定の「頭脳」を別のモデルに変えてみてください。');
    S.turn = null; S.held = false;
    setState(S.on ? 'listening' : 'idle');
    S.aiDoneAt = performance.now();
    if (S.queuedTopic) {
      const next = S.queuedTopic; S.queuedTopic = null;
      $('#topics-leaves').querySelectorAll('.leaf.queued').forEach((n) => n.classList.remove('queued'));
      updateTopicsHint();
      sendUserText(next.prompt);
      return;
    }
    armNudge();
    refreshTopics();
  } catch (e) {
    if (turn.abort.signal.aborted) return;
    err(e.message || e);
    if (S.turn === turn) { S.turn = null; setState(S.on ? 'listening' : 'idle'); }
  }
}

// 相手が話し始めたら、話し終えたところまでを履歴に残して譲る
function interrupt() {
  const t = S.turn; if (!t) return;
  const now = player ? player.ctx.currentTime : 0;
  const spoken = t.sentences.filter((s) => s.started || (s.startAt != null && s.startAt <= now)).map((s) => s.text).join('');
  t.abort.abort(); out.stop();
  S.turn = null; S.held = false;
  setState(S.on ? 'listening' : 'idle');
  if (spoken) {
    S.history.push({ role: 'assistant', content: spoken + '…(ここで相手が話し始めたので中断)' });
    if (t.el) { t.el.textContent = spoken; t.el.classList.add('cut'); }
  } else t.el?.remove();
}
function resumeAi() {
  clearTimeout(S.resumeTimer);
  if (!S.turn) return;
  player?.duck(1);
  if (S.held) { out.resume(); S.held = false; }
  setState(out.busy() ? 'speaking' : 'thinking');
}
function armNudge() {
  clearTimeout(S.nudgeTimer);
  if (!S.on || !cfg.nudge || S.nudges >= 2 || cfg.mode === 'listen') return;
  S.nudgeTimer = setTimeout(() => {
    if (S.on && S.state === 'listening' && !S.userSpeaking && !S.pending.length) { S.nudges++; startTurn(null, { nudge: true }); }
  }, 18000);
}

export { armNudge, interrupt, resumeAi, startTurn };
