// 聞き役モード: 要約と次のネタ。モードの切り替え
import { $, S, cfg, err, log, note } from './core.js';
import { caption, nod, setState, showFace } from './view.js';
import { armNudge, interrupt, startTurn } from './turn.js';
import { refreshTopics } from './topics.js';
import { JOIN } from './prompts.js';
import { placeParam } from './weather.js';

function hear(text) {
  S.heard.push(text); log('you', text); caption('you', text);
  if (!S.userSpeaking) { nod(true); nod(false, 2800); } // 文字で入れたときも、受け止めた合図に2回うなずく
  clearTimeout(S.digestTimer);
  const fresh = S.heard.slice(S.digested), chars = fresh.join('').length;
  const due = (fresh.length >= 4 || chars >= 120) && Date.now() - S.digestAt > 20000;
  S.digestTimer = setTimeout(runDigest, due ? 0 : 45000); // たまったらすぐ、そうでなければ話が途切れて45秒後
}
async function runDigest() {
  clearTimeout(S.digestTimer);
  if (S.digesting) return;
  const upTo = S.heard.length, lines = S.heard.slice(S.digested, upTo);
  if (!lines.length && !S.summary) return;
  S.digesting = true; $('#dg-refresh').disabled = true; $('#dg-time').textContent = 'まとめています…';
  try {
    const r = await fetch('/api/digest', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines, prevSummary: S.summary, profile: { gen: cfg.gen, place: placeParam(), dict: cfg.dict }, model: cfg.model }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || '要約の取得に失敗 ' + r.status);
    S.summary = d.summary || S.summary; S.digested = upTo; S.digestAt = Date.now();
    const sum = $('#dg-summary'); sum.textContent = S.summary; sum.classList.toggle('dg-empty', !S.summary);
    $('#dg-topics').replaceChildren(...d.topics.map((t) => {
      const li = document.createElement('li'), b = document.createElement('b'), sp = document.createElement('span');
      b.textContent = t.title; sp.textContent = t.hook; li.append(b, sp); return li;
    }));
    $('#dg-time').textContent = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) + ' 更新';
  } catch (e) { err(e.message || e); $('#dg-time').textContent = '更新できませんでした'; }
  S.digesting = false; $('#dg-refresh').disabled = false;
  if (S.heard.length > S.digested) S.digestTimer = setTimeout(runDigest, 45000);
}
function setMode(mode, initial) {
  const was = cfg.mode; cfg.mode = mode;
  localStorage.setItem('chanoma', JSON.stringify(cfg));
  document.body.classList.toggle('listen', mode === 'listen');
  $('#m-talk').setAttribute('aria-checked', mode === 'talk'); $('#m-listen').setAttribute('aria-checked', mode === 'listen');
  $('#digest').hidden = mode !== 'listen';
  showFace();
  if (!S.on) { $('#toggle').textContent = mode === 'listen' ? '聞きはじめる' : '話しはじめる'; $('#caption').className = 'caption'; $('#caption').textContent = mode === 'listen' ? '「聞きはじめる」を押すと、声を出さずに会話を聞き取ります。' : '「話しはじめる」を押すと、こちらから声をかけます。'; }
  $('#text').placeholder = mode === 'listen' ? '聞き取りの代わりに文字で入れる' : '文字で話しかける(マイクなしでも使えます)';
  if (initial || was === mode) return;
  if (mode === 'listen') { // 話の途中でも黙る
    for (const t of ['nudgeTimer', 'commitTimer', 'resumeTimer', 'holdTimer', 'aizuchiTimer']) clearTimeout(S[t]);
    interrupt(); S.pending = []; setState(S.on ? 'listening' : 'idle');
    if (S.on) { $('#caption').className = 'caption'; $('#caption').textContent = ''; } // 直前のAIの返事を残さない(聞き役なのに応答しているように見えるため)
    note('聞き役に切り替えました。声は出しません。');
  } else {
    clearTimeout(S.digestTimer); setState(S.state);
    note('話し相手に切り替えました。');
    const recent = S.heard.slice(S.digested).slice(-6).join(' / ');
    if (S.on && (S.summary || recent)) startTurn(null, { hidden: JOIN(S.summary, recent) }); // 聞いていた内容を踏まえて会話に加わる
    else { armNudge(); if (!S.topics.length) refreshTopics(); }
  }
}
$('#m-talk').onclick = () => setMode('talk');
$('#m-listen').onclick = () => setMode('listen');
$('#dg-refresh').onclick = runDigest;

export { hear, runDigest, setMode };
