// 茶の間 — ブラウザ側。常時聞き取り + 割り込み + 逐次合成で全二重のふるまいを作る。
// 合言葉つきで公開しているとき、/api/* の呼び出しに合言葉を添える(日本語も通るように符号化する)
const PASS_KEY = 'chanoma-pass', rawFetch = window.fetch.bind(window);
window.fetch = (u, o = {}) => (typeof u === 'string' && u.startsWith('/api/')
  ? rawFetch(u, { ...o, headers: { ...(o.headers || {}), 'x-chanoma-pass': encodeURIComponent(localStorage.getItem(PASS_KEY) || '') } }) : rawFetch(u, o));
const $ = (s) => document.querySelector(s);
const RATE = 24000; // speech.cpp の realtime が受け付けるサンプルレート
const GREET = '(会話が始まりました。時間帯に合ったあいさつから、短く声をかけてください)';
const BACK = '(相手が席に戻ってきました。「おかえりなさい」と短く迎えてください。呼び名が分かっていれば、呼び名で呼びかけてください)';
// 名乗ったら覚える: 「私のことは○○と呼んで」「名前は○○です」。覚えた呼び名は設定(このブラウザの中)に残り、次からも呼びかけに使う
const NAME_RES = [
  /(?:私|わたし|わたくし|僕|ぼく|俺|おれ|うち)(?:のこと)?[はを]?[、\s]*([^、。\s]{1,12}?)(?:と|って)[、\s]*(?:呼んで|よんで|呼ばれて)/,
  /(?:名前|なまえ)は[、\s]*([^、。\s]{1,12}?)[、\s]*(?:です|と(?:いい|言い|申し)ます|って(?:いい|言い)ます|だよ|。|$)/,
  /(?:^|[、。\s])([^、。\sはをがにで]{1,10}?)(?:と|って)(?:呼んで|よんで)(?:ください|くれ|ほしい|もらえ|ね|よ|$)/,
];
function learnName(text) {
  for (const re of NAME_RES) {
    const m = re.exec(String(text || '')); if (!m) continue;
    const name = m[1].replace(/^[「『"']+|[」』"']+$/g, '').trim();
    if (!name || /^(何|なん|なに|どう|そう|こう|ああ|それ|これ|あれ|名前|自分)/.test(name)) continue;
    if (name === cfg.name) return name;
    cfg.name = name; localStorage.setItem('chanoma', JSON.stringify(cfg));
    const f = $('#f-name'); if (f) f.value = name;
    note(`呼び名を「${name}」と覚えました(設定でいつでも変えられます)。`);
    return name;
  }
  return null;
}
const NUDGE = '(しばらく沈黙が続いています。押しつけにならないよう、軽い話題を一つだけ振ってください)';
const AIZUCHI = /^((うん|はい|ええ|へえ|へ|ほう|ほ|ふーん|ふうん|ふ|そう|そうか|そっか|そうなんだ|そうですね|そうですか|なるほど|あ|ああ|お|おお|まじ|たしかに|確かに|ですね|ね)[ー〜っん]*)+$/;

const JOIN = (sum, recent) => `(あなたはここまで声を出さずに場の会話を聞いていました。要約: ${sum || 'なし'} / 直近の発言: ${recent || 'なし'} / これを踏まえて、会話に加わる一言を短くかけてください)`;
const EMO = { 明るく: { happy: 60, neutral: 40 }, 穏やかに: { neutral: 100 }, しんみり: { sad: 50, neutral: 50 }, すまなそうに: { apologetic: 60, neutral: 40 } };
const cfg = Object.assign({ scene: 'chashitsu', gaze: false, gazeDebug: false, gazeCal: null, lipGate: false, ageEst: false, genderEst: false, gazeHi: false, wxScene: true, useGeo: false, geo: null, humor: true, face: true, mode: 'talk', asr: 'auto', tts: 'auto', zenVoice: 'marine', dialect: false, name: '', gen: '', place: '', voice: 'ono_anna', model: '', waitEnd: false, nudge: true, aizuchi: false, dict: [] },
  JSON.parse(localStorage.getItem('chanoma') || '{}'));
if (cfg.asr === 'moonshine') cfg.asr = 'auto';
cfg.dialect = !!cfg.dialect; delete cfg.dialectArea;
if (cfg.tts === 'moonshine') cfg.tts = 'auto';
delete cfg.moonArch;
if (!Array.isArray(cfg.dict)) cfg.dict = [];
const S = {
  on: false, state: 'idle', caps: { asr: null, tts: null, vad: null, zen: false, sherpa: false, laya: false }, asrMode: 'off',
  history: [], turn: null, userSpeaking: false, held: false, pending: [], partial: '',
  heard: [], digested: 0, summary: '', digestAt: 0, digesting: false,
  topics: [], topicsAbort: null, queuedTopic: null,
  nudges: 0, interrupts: 0, justInterrupted: false, latency: null, aiDoneAt: 0, wsRetry: 0,
};
const waitSpeech = () => cfg.mode === 'talk' && cfg.waitEnd && !!S.turn;
let player = null, mic = null, clips = [];

// ---------- 表示 ----------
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
function log(cls, text) {
  const el = document.createElement('div');
  el.className = 'msg ' + cls; el.textContent = text;
  $('#log').append(el); $('#log').scrollTop = 1e9;
  return el;
}
const note = (t) => log('note', t);
const err = (t) => { console.error(t); log('err', String(t)); };
function chip(id, ok, text) { const c = $(id); c.className = 'chip ' + (ok ? 'ok' : 'ng'); c.textContent = text; }

// ---------- 再生(割り込みで止める・待つ・小さくする) ----------
class Player {
  constructor() {
    this.ctx = new AudioContext();
    this.gain = this.ctx.createGain(); this.gain.connect(this.ctx.destination);
    this.side = this.ctx.createGain(); this.side.gain.value = 0.45; this.side.connect(this.ctx.destination);
    this.t = 0; this.live = new Set(); this.waiters = [];
  }
  tap() { const d = this.ctx.createMediaStreamDestination(); this.gain.connect(d); this.side.connect(d); return d.stream; } // 収録用に、出ている音をそのまま取り出す
  push(f32, rate) {
    const b = this.ctx.createBuffer(1, f32.length, rate); b.copyToChannel(f32, 0);
    const src = this.ctx.createBufferSource(); src.buffer = b; src.connect(this.gain);
    const at = Math.max(this.ctx.currentTime + 0.04, this.t);
    src.start(at); this.t = at + b.duration; this.live.add(src);
    src.onended = () => { this.live.delete(src); if (!this.live.size) this.flush(); };
    return at;
  }
  flush() { this.waiters.splice(0).forEach((r) => r()); }
  drained() { return this.live.size ? new Promise((r) => this.waiters.push(r)) : Promise.resolve(); }
  get busy() { return this.live.size > 0; }
  stop() {
    for (const s of this.live) { s.onended = null; try { s.stop(); } catch {} }
    this.live.clear(); this.t = 0; this.duck(1); this.ctx.resume(); this.flush();
  }
  pause() { this.ctx.suspend(); }
  resume() { this.ctx.resume(); }
  duck(v) { this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }
  playClip(buf) { const s = this.ctx.createBufferSource(); s.buffer = buf; s.connect(this.side); s.start(); }
}
const pcmToF32 = (u8) => {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = new Float32Array(u8.byteLength >> 1);
  for (let i = 0; i < out.length; i++) out[i] = dv.getInt16(i * 2, true) / 32768;
  return out;
};
const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

// 声の方式: speech.cpp(手元のPC) / ZEN-TTS(ブラウザ内。オンライン向け) / ブラウザ内蔵
function engine() {
  if (cfg.tts === 'speech') return S.caps.tts ? 'speech' : 'browser';
  if (cfg.tts === 'zen') return S.caps.zen ? 'zen' : 'browser';
  if (cfg.tts === 'browser') return 'browser';
  return S.caps.tts ? 'speech' : S.caps.zen ? 'zen' : 'browser';
}
function asrEngine() {
  if (cfg.asr === 'speech') return S.caps.asr ? 'speech' : 'off';
  if (cfg.asr === 'sherpa') return S.caps.sherpa ? 'sherpa' : 'off';
  return S.caps.sherpa ? 'sherpa' : S.caps.asr ? 'speech' : 'off'; // 自動: sherpa-onnx を優先し、無ければ speech.cpp
}
let zen = null; // { voice, ready: Promise<ZenTts> }
function loadZen() {
  if (zen?.voice === cfg.zenVoice) return zen.ready;
  zen?.ready.then((t) => t.destroy()).catch(() => {});
  const voice = cfg.zenVoice;
  note('ZEN-TTS の声(' + voice + ')を読み込んでいます。初回は40MBほど受け取ります。');
  const ready = import('./vendor/zen-tts/dist/index.js').then((m) =>
    m.ZenTts.load({ modelsUrl: 'vendor/zen-tts/models', cpuWasmUrl: 'vendor/zen-tts/cpu/tts-cpu.wasm', model: m.ztmUrl(voice) }));
  ready.then((t) => note('ZEN-TTS の準備ができました(' + t.backend + ')'), (e) => { err('ZEN-TTS を読み込めません: ' + (e.message || e)); if (zen?.ready === ready) zen = null; S.caps.zen = false; chip('#c-tts', false, '声: ブラウザ内蔵で代替'); $('#credit').hidden = true; });
  zen = { voice, ready };
  return ready;
}
async function zenSentence(turn, s) {
  const tts = await loadZen();
  const r = await tts.speak(s.text, { emotion: turn.emotion || EMO.穏やかに });
  if (turn.abort.signal.aborted) return;
  s.startAt = player.push(r.audio, r.sampleRate || 44100);
  if (!S.held && !S.userSpeaking) setState('speaking');
}
function ttsRequest(text, signal) {
  const body = { input: text, voice: cfg.voice || 'ono_anna', response_format: 'pcm' };
  if (S.caps.tts) body.model = S.caps.tts;
  return fetch('/speech/v1/audio/speech', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
}
async function ttsSentence(turn, s) {
  const sig = turn.abort.signal;
  if (sig.aborted) return;
  const eng = engine();
  if (eng === 'zen') return zenSentence(turn, s).catch((e) => { if (!sig.aborted) return browserSpeak(turn, s); });
  if (eng === 'browser') return browserSpeak(turn, s);
  const r = await ttsRequest(s.text, sig);
  if (!r.ok) throw new Error(`音声合成に失敗 (${r.status}): ${(await r.text()).slice(0, 200)}`);
  const rate = Number(r.headers.get('x-sample-rate')) || RATE, min = Math.round(rate * 0.2) * 2;
  const rd = r.body.getReader();
  let buf = new Uint8Array(0);
  const emit = (final) => {
    const n = final ? buf.length & ~1 : buf.length >= min ? buf.length & ~1 : 0;
    if (!n || sig.aborted) return;
    const at = player.push(pcmToF32(buf.subarray(0, n)), rate);
    buf = buf.slice(n);
    if (s.startAt == null) { s.startAt = at; if (!S.held && !S.userSpeaking) setState('speaking'); }
  };
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf = concat(buf, value); emit(false);
  }
  emit(true);
}
function browserSpeak(turn, s) { // speech.cpp がないときの代替(ブラウザ内蔵の読み上げ)
  return new Promise((ok) => {
    if (!('speechSynthesis' in window)) return ok();
    const u = new SpeechSynthesisUtterance(s.text); u.lang = 'ja-JP';
    u.onstart = () => { s.startAt = 0; s.started = true; setState('speaking'); };
    u.onend = u.onerror = () => ok();
    turn.abort.signal.addEventListener('abort', () => ok());
    speechSynthesis.speak(u);
  });
}
const out = {
  busy: () => player?.busy || window.speechSynthesis?.speaking,
  pause: () => { player?.pause(); window.speechSynthesis?.pause(); },
  resume: () => { player?.resume(); window.speechSynthesis?.resume(); },
  stop: () => { player?.stop(); window.speechSynthesis?.cancel(); },
};

// ---------- 1ターン(考える → 文ごとに話す) ----------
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

// ---------- 聞き取りイベント(realtime / HTTP 共通) ----------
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
  if (S.turn) S.resumeTimer = setTimeout(resumeAi, 5000); // 文字起こしが届かなければ続きを話す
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
  if (S.userSpeaking || !S.pending.length) return;
  const raw = S.pending.splice(0).join(' ');
  const text = await applyDict(raw);
  if (waitSpeech()) return;
  caption('you', text);
  log('you', text);
  startTurn(text);
}
function aiAizuchi() {
  if (!S.userSpeaking || S.turn || !clips.length) return;
  player.playClip(clips[Math.floor(Math.random() * clips.length)]);
  S.aizuchiTimer = setTimeout(aiAizuchi, 5000);
}
async function loadClips() {
  if (!S.caps.tts || clips.length) return;
  for (const w of ['うん', 'へえ', 'なるほど', 'うんうん']) {
    try {
      const r = await ttsRequest(w); if (!r.ok) continue;
      const f = pcmToF32(new Uint8Array(await r.arrayBuffer())), rate = Number(r.headers.get('x-sample-rate')) || RATE;
      const b = player.ctx.createBuffer(1, f.length, rate); b.copyToChannel(f, 0); clips.push(b);
    } catch {}
  }
}

// ---------- マイク ----------
async function startMic() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const ctx = new AudioContext({ sampleRate: RATE });
  await ctx.audioWorklet.addModule('mic-worklet.js');
  const node = new AudioWorkletNode(ctx, 'mic'), mute = ctx.createGain(); mute.gain.value = 0;
  ctx.createMediaStreamSource(stream).connect(node); node.connect(mute); mute.connect(ctx.destination);
  node.port.onmessage = (e) => { for (const f of lipGate(ctx.sampleRate === RATE ? e.data : resample(e.data, ctx.sampleRate))) onMicFrame(f); };
  mic = { stream, ctx };
}
function resample(f, from, to = RATE) {
  if (from === to) return f;
  const n = Math.round(f.length * to / from), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = i * from / to, a = Math.floor(p), b = Math.min(a + 1, f.length - 1); o[i] = f[a] + (f[b] - f[a]) * (p - a); }
  return o;
}
// 口が動いていないあいだは聞き取らない(設定でオンのとき)。カメラで顔が見えていて口が止まっていれば、マイクの音の代わりに無音を渡す。
// 口が動き出したら、直前の0.5秒ぶんの音を先に渡して、話し始めが欠けないようにする。顔が見えないときは判断できないので、そのまま聞き取る。
function lipGate(f) {
  if (!cfg.lipGate || !gaze.on || !gaze.present || S.demo) { gaze.pre = []; gaze.muted = false; return [f]; }
  if (gaze.mouthMoving) { const out = [...(gaze.pre || []), f]; gaze.pre = []; gaze.muted = false; return out; }
  (gaze.pre ||= []).push(f); if (gaze.pre.length > 5) gaze.pre.shift();
  gaze.muted = true;
  return [new Float32Array(f.length)];
}
function onMicFrame(f32) {
  let sum = 0; for (let i = 0; i < f32.length; i++) sum += f32[i] * f32[i];
  const rms = Math.sqrt(sum / f32.length);
  $('#orb').style.setProperty('--lv', Math.min(1, rms * 12).toFixed(2));
  const i16 = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) i16[i] = Math.max(-1, Math.min(1, f32[i])) * 32767;
  if (S.asrMode === 'realtime' && S.ws?.readyState === 1) {
    S.ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: btoa(String.fromCharCode(...new Uint8Array(i16.buffer))) }));
  } else if (S.asrMode === 'http') clientVad(i16, rms);
  else if (S.asrMode === 'sherpa') sherpaFeed(f32);
}

// ---------- 聞き取り A: realtime(WebSocket + サーバー側の発話検出) ----------
function connectAsr() {
  if (!S.caps.asr) { S.asrMode = 'off'; chip('#c-asr', false, '聞き取り: モデルなし(文字入力のみ)'); return; }
  if (!S.caps.vad) return useHttpAsr('発話検出モデルなし');
  const ws = S.ws = new WebSocket(`ws://${location.host}/speech/v1/realtime?model=${encodeURIComponent(S.caps.asr)}`);
  let ready = false;
  ws.onopen = () => ws.send(JSON.stringify({ type: 'session.update', session: { type: 'transcription', audio: { input: {
    format: { type: 'audio/pcm', rate: RATE }, transcription: { model: S.caps.asr }, turn_detection: { type: 'server_vad' } } } } }));
  ws.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    switch (ev.type) {
      case 'session.updated': ready = true; S.wsRetry = 0; S.asrMode = 'realtime'; chip('#c-asr', true, '聞き取り: ' + S.caps.asr + ' (常時)'); break;
      case 'input_audio_buffer.speech_started': onUserSpeechStart(); break;
      case 'input_audio_buffer.speech_stopped': onUserSpeechStop(); break;
      case 'conversation.item.input_audio_transcription.delta': onUserPartial(ev.delta || ''); break;
      case 'conversation.item.input_audio_transcription.completed': onUserUtterance(ev.transcript); break;
      case 'conversation.item.input_audio_transcription.failed': onUserUtterance(''); break;
      case 'error':
        err('聞き取り(realtime): ' + (ev.error?.message || JSON.stringify(ev)));
        if (!ready) { S.asrMode = 'http'; ws.close(); useHttpAsr('realtime の設定が通らない'); }
    }
  };
  ws.onclose = () => {
    if (!S.on || S.asrMode === 'http') return;
    if (ready && S.wsRetry++ < 5) setTimeout(connectAsr, 1500);
    else useHttpAsr('realtime に接続できない');
  };
}

// ---------- 聞き取り C: sherpa-onnx + ReazonSpeech(ブラウザ内の WASM。発話検出つき、話し終えてから確定) ----------
// 配布物の JS は時期によって API が違うため、新旧どちらでも動くようにしている。
const SH_RATE = 16000;
let sherpa = null; // { vad, vadStream?, buffer?, win?, recognizer, detected }
function loadScript(src) {
  return new Promise((ok, ng) => { const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = () => ng(new Error(src + ' を読み込めません')); document.head.append(el); });
}
function sherpaModule() {
  if (sherpaModule.ready) return sherpaModule.ready;
  const dir = 'vendor/sherpa-ja/';
  return (sherpaModule.ready = new Promise((ok, ng) => {
    let last = 0;
    window.Module = {
      locateFile: (p) => dir + p,
      setStatus: (t) => { // 例: "Downloading data... (12345/171000000)"
        const m = /\((\d+(?:\.\d+)?)\s*(MB)?\s*\/\s*(\d+(?:\.\d+)?)/.exec(t || '');
        if (!m) return;
        const pct = Math.floor(Number(m[1]) / Number(m[3]) * 10) * 10;
        if (pct > last && pct < 100) { last = pct; note(`sherpa-onnx のモデルを読み込み中 ${pct}%`); }
      },
      onRuntimeInitialized: () => ok(window.Module),
      onAbort: (e) => ng(new Error('sherpa-onnx を初期化できません: ' + e)),
    };
    (async () => {
      if (S.caps.sherpa?.onlineStream) await loadScript(dir + 'sherpa-onnx-online-stream.js');
      await loadScript(dir + 'sherpa-onnx-asr.js');
      await loadScript(dir + 'sherpa-onnx-vad.js');
      await loadScript(dir + 'sherpa-onnx-wasm-main-vad-asr.js');
    })().catch(ng);
  }));
}
async function startSherpa() {
  note('sherpa-onnx + ReazonSpeech を読み込んでいます。初回は約170MBを読み込みます。');
  const M = await sherpaModule();
  if (!sherpa) {
    const has = (f) => { const n = M.lengthBytesUTF8(f) + 1, b = M._malloc(n); M.stringToUTF8(f, b, n); const r = M._SherpaOnnxFileExists(b); M._free(b); return r == 1; };
    const g = (name, legacy) => globalThis[Symbol.for('sherpaOnnx.' + name)] || legacy;
    // 認識器: 同梱されているモデルの種類をファイル名で見分ける
    const modelConfig = { debug: 0, tokens: './tokens.txt' };
    if (has('transducer-encoder.onnx')) { modelConfig.transducer = { encoder: './transducer-encoder.onnx', decoder: './transducer-decoder.onnx', joiner: './transducer-joiner.onnx' }; modelConfig.modelType = 'transducer'; }
    else if (has('nemo-transducer-encoder.onnx')) { modelConfig.transducer = { encoder: './nemo-transducer-encoder.onnx', decoder: './nemo-transducer-decoder.onnx', joiner: './nemo-transducer-joiner.onnx' }; modelConfig.modelType = 'nemo_transducer'; }
    else if (has('sense-voice.onnx')) modelConfig.senseVoice = { model: './sense-voice.onnx', useInverseTextNormalization: 1 };
    else if (has('zipformer-ctc.onnx')) modelConfig.zipformerCtc = { model: './zipformer-ctc.onnx' };
    else throw new Error('sherpa-onnx の配布物に対応するモデルが見つかりません');
    const Rec = g('OfflineRecognizer', typeof OfflineRecognizer !== 'undefined' ? OfflineRecognizer : null);
    const mkVad = g('createVad', typeof createVad !== 'undefined' ? createVad : null);
    if (!Rec || !mkVad) throw new Error('sherpa-onnx の JS が想定と違います(OfflineRecognizer / createVad がありません)');
    const recognizer = new Rec({ modelConfig }, M);
    const vadCfg = { sileroVad: { model: has('silero_vad.onnx') ? 'silero_vad.onnx' : '', minSilenceDuration: 0.5 }, tenVad: { model: !has('silero_vad.onnx') && has('ten-vad.onnx') ? 'ten-vad.onnx' : '', minSilenceDuration: 0.5 },
      fireRedVad: { model: '', minSilenceDuration: 0.5 }, numThreads: 1, provider: 'cpu', bufferSizeInSeconds: 30 };
    let vad; try { vad = mkVad(M, vadCfg); } catch { vad = mkVad(M); } // 旧版は設定を受け取らないものがある
    sherpa = { recognizer, vad, detected: false };
    if (typeof vad.createStream === 'function') sherpa.vadStream = vad.createStream(); // 新しい API
    else { // 旧 API: 自前のバッファから決まった長さずつ渡す
      const CB = typeof CircularBuffer !== 'undefined' ? CircularBuffer : null;
      if (!CB) throw new Error('sherpa-onnx の JS が想定と違います(CircularBuffer がありません)');
      sherpa.buffer = new CB(30 * SH_RATE, M);
      sherpa.win = vad.config?.sileroVad?.windowSize || 512;
    }
  }
  S.asrMode = 'sherpa';
  chip('#c-asr', true, '聞き取り: sherpa-onnx ReazonSpeech (常時)');
  note('sherpa-onnx の準備ができました');
}
function sherpaFeed(f24) {
  const sh = sherpa; if (!sh) return;
  const s = resample(f24, RATE, SH_RATE);
  sherpaKeep(s);
  const mark = (d) => { if (d === sh.detected) return; sh.detected = d; if (d) onUserSpeechStart(); else onUserSpeechStop(); };
  const drain = (empty, front, pop) => { while (!empty()) { const seg = front(); pop(); sherpaDecode(sherpaWithLeadIn(seg)); } };
  try {
    if (sh.vadStream) {
      const v = sh.vad, st = sh.vadStream;
      st.acceptWaveform(SH_RATE, s);
      while (v.isReady(st)) { v.process(st); mark(!!v.isDetected(st)); drain(() => v.isEmpty(st), () => v.front(st), () => v.pop(st)); }
      drain(() => v.isEmpty(st), () => v.front(st), () => v.pop(st));
    } else {
      const v = sh.vad, b = sh.buffer;
      b.push(s);
      while (b.size() > sh.win) { v.acceptWaveform(b.get(b.head(), sh.win)); b.pop(sh.win); mark(!!v.isDetected()); drain(() => v.isEmpty(), () => v.front(), () => v.pop()); }
    }
  } catch (e) { err('聞き取り(sherpa-onnx): ' + (e.message || e)); S.asrMode = 'off'; }
}
// 発話検出は話し始めを0.4秒ほど取りこぼす(「はやくおじいさんに」が「いさんに」になる)。
// 直近の音声を自前で持っておき、検出された区間の手前0.6秒を足してから認識にかける。
const SH_KEEP = SH_RATE * 40, SH_LEAD = Math.round(SH_RATE * 0.6);
const shHist = { buf: new Float32Array(SH_KEEP), total: 0, lastEnd: 0 };
function sherpaKeep(s) {
  const h = shHist;
  for (let i = 0; i < s.length; i++) h.buf[(h.total + i) % SH_KEEP] = s[i];
  h.total += s.length;
}
function sherpaWithLeadIn(seg) {
  const h = shHist, start = Number(seg.start), n = seg.samples.length;
  if (!Number.isFinite(start) || start < 0 || start + n > h.total || h.total - start > SH_KEEP - SH_LEAD) return seg.samples;
  const from = Math.max(start - SH_LEAD, h.lastEnd, h.total - SH_KEEP, 0);
  h.lastEnd = start + n;
  if (from >= start) return seg.samples;
  const out = new Float32Array(start - from + n);
  for (let i = from; i < start; i++) out[i - from] = h.buf[i % SH_KEEP];
  out.set(seg.samples, start - from);
  return out;
}
function sherpaDecode(samples) {
  if (samples.length < SH_RATE * 0.25) return onUserUtterance(''); // 0.25秒未満は物音として捨てる
  const copy = new Float32Array(samples);
  setTimeout(() => { // 認識は画面を一瞬止めるので、表示の更新を先に通す
    if (!sherpa) return;
    try {
      const t0 = performance.now(), stream = sherpa.recognizer.createStream();
      stream.acceptWaveform(SH_RATE, copy);
      sherpa.recognizer.decode(stream);
      const text = sherpa.recognizer.getResult(stream).text || '';
      stream.free();
      console.debug(`[sherpa] ${(copy.length / SH_RATE).toFixed(1)}秒の発話を ${Math.round(performance.now() - t0)}ms で認識`);
      onUserUtterance(text);
    } catch (e) { err('聞き取り(sherpa-onnx): ' + (e.message || e)); onUserUtterance(''); }
  }, 0);
}

// ---------- 聞き取り B: ブラウザ側で発話を切り出して HTTP で認識(代替経路) ----------
const vad = { floor: 0.004, on: false, hot: 0, cold: 0, pre: [], chunks: [], voiced: 0 };
function useHttpAsr(why) {
  S.asrMode = 'http';
  chip('#c-asr', true, '聞き取り: ' + S.caps.asr + ' (発話ごと)');
  note(`聞き取りを発話ごとの方式に切り替えました(${why})`);
}
function clientVad(i16, rms) {
  if (waitSpeech()) { vad.on = false; vad.hot = 0; vad.chunks = []; return; }
  const th = Math.max(0.012, vad.floor * 3.5);
  if (!vad.on) {
    vad.floor = vad.floor * 0.95 + Math.min(rms, 0.05) * 0.05;
    vad.pre.push(i16); if (vad.pre.length > 4) vad.pre.shift();
    vad.hot = rms > th ? vad.hot + 1 : 0;
    if (vad.hot >= 2) { vad.on = true; vad.chunks = vad.pre.splice(0); vad.voiced = 2; vad.cold = 0; onUserSpeechStart(); }
    return;
  }
  vad.chunks.push(i16);
  if (rms > th) { vad.voiced++; vad.cold = 0; } else vad.cold++;
  if (vad.cold >= 7 || vad.chunks.length > 300) {
    const chunks = vad.chunks, voiced = vad.voiced;
    vad.on = false; vad.hot = 0; vad.chunks = [];
    onUserSpeechStop();
    if (voiced >= 3) transcribe(chunks); else onUserUtterance('');
  }
}
async function transcribe(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0), wav = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((c, i) => wav.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); wav.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true); wav.setUint32(24, RATE, true); wav.setUint32(28, RATE * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
  str(36, 'data'); wav.setUint32(40, n * 2, true);
  let o = 44; for (const c of chunks) for (const v of c) { wav.setInt16(o, v, true); o += 2; }
  const fd = new FormData();
  fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav'); fd.append('model', S.caps.asr);
  try {
    const r = await fetch('/speech/v1/audio/transcriptions', { method: 'POST', body: fd });
    if (!r.ok) throw new Error(`聞き取りに失敗 (${r.status}): ${(await r.text()).slice(0, 200)}`);
    onUserUtterance((await r.json()).text);
  } catch (e) { err(e.message || e); onUserUtterance(''); }
}

// ---------- 聞き役モード(声を出さず、要約と次のネタを画面に出す) ----------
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

// ---------- 話し相手モード: 話題の候補(枝葉) ----------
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
  player ??= new Player(); await player.ctx.resume();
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

// ---------- 辞書による文字起こし修正(即時置換 + Laya 文脈判定) ----------
const normKey = (s) => String(s).replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[A-Z]/g, (c) => c.toLowerCase());
function findLocalSpans(text, dict) {
  const byKey = new Map();
  for (const e of dict) {
    for (const a of e.aliases || []) {
      const k = normKey(a);
      if (!k) continue;
      const list = byKey.get(k) || [];
      if (!list.some((x) => x.word === e.word)) list.push(e);
      byKey.set(k, list);
    }
  }
  const keys = [...byKey.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return [];
  const norm = normKey(text), spans = [];
  for (let i = 0; i < norm.length;) {
    let hit = null;
    for (const k of keys) { if (norm.startsWith(k, i)) { hit = k; break; } }
    if (!hit) { i++; continue; }
    const matched = text.slice(i, i + hit.length), candidates = byKey.get(hit);
    if (!(candidates.length === 1 && matched === candidates[0].word)) spans.push({ start: i, end: i + hit.length, matched, candidates });
    i += hit.length;
  }
  return spans;
}
function applyLocalRules(text, spans) {
  let out = '', cur = 0;
  const changes = [];
  for (const sp of spans) {
    out += text.slice(cur, sp.start);
    if (sp.candidates.length === 1 && !sp.candidates[0].context && sp.candidates[0].word !== sp.matched) {
      out += sp.candidates[0].word;
      changes.push({ from: sp.matched, to: sp.candidates[0].word, method: 'rule' });
    } else out += sp.matched;
    cur = sp.end;
  }
  out += text.slice(cur);
  return { text: out, changes };
}
async function applyDict(raw) {
  if (!raw || !cfg.dict.length) return raw;
  const spans = findLocalSpans(raw, cfg.dict);
  if (!spans.length) return raw;
  const needsLaya = spans.some((sp) => sp.candidates.length > 1 || sp.candidates[0].context);
  let res;
  if (needsLaya && S.caps.laya) {
    try {
      const r = await fetch('/api/fix-transcript', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: raw, dict: cfg.dict, history: S.history.slice(-4) }),
      });
      if (r.ok) res = await r.json();
    } catch {}
  }
  res ??= applyLocalRules(raw, spans);
  if (res.changes?.length) {
    note('辞書で修正: ' + res.changes.map((c) => `「${c.from}」→「${c.to}」${c.method === 'laya' ? '(Laya)' : ''}`).join('、'));
  }
  return res.text || raw;
}
function saveDict() {
  localStorage.setItem('chanoma', JSON.stringify(cfg));
  renderDict();
  updateLayaBadge();
}
function updateLayaBadge() {
  const b = $('#laya-badge');
  if (!b) return;
  const n = cfg.dict.length ? cfg.dict.length + '語・' : '';
  b.className = 'sum-badge' + (S.caps.laya ? ' ok' : '');
  b.textContent = n + (S.caps.laya ? 'Laya連携中' : 'Laya未起動');
}
function renderDict() {
  const ul = $('#dict-list');
  if (!cfg.dict.length) { ul.innerHTML = '<li class="dict-empty">まだ登録がありません</li>'; return; }
  ul.replaceChildren(...cfg.dict.map((e, i) => {
    const li = document.createElement('li'); li.className = 'dict-item';
    const head = document.createElement('div'); head.className = 'dict-item-head';
    const b = document.createElement('b'); b.textContent = e.word;
    const mode = document.createElement('button');
    mode.type = 'button'; mode.className = 'dict-mode' + (e.context ? ' ctx' : '');
    mode.textContent = e.context ? '文脈(Laya)' : '即時置換';
    mode.title = 'クリックで即時置換 / 文脈で判断(Laya)を切り替え';
    mode.onclick = () => { cfg.dict[i].context = !cfg.dict[i].context; saveDict(); };
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'dict-del'; del.textContent = '×'; del.title = '削除';
    del.onclick = () => { cfg.dict.splice(i, 1); saveDict(); };
    head.append(b, mode, del);
    li.append(head);
    const meta = [];
    if (e.aliases?.length) meta.push(e.aliases.join('、'));
    if (e.note) meta.push(e.note);
    if (meta.length) { const m = document.createElement('div'); m.className = 'dict-meta'; m.textContent = meta.join(' ／ '); li.append(m); }
    return li;
  }));
}
function upsertDictEntry({ word, aliases = [], note: noteText = '', context = false }, { append = false } = {}) {
  const cleanWord = String(word || '').trim().slice(0, 40);
  if (!cleanWord) return null;
  const cleanAliases = [...new Set(aliases.map((s) => String(s).trim().slice(0, 40)).filter(Boolean))];
  const idx = cfg.dict.findIndex((x) => x.word === cleanWord);
  if (idx >= 0) {
    cfg.dict[idx] = {
      word: cleanWord,
      aliases: [...new Set([...(cfg.dict[idx].aliases || []), ...cleanAliases])],
      note: noteText || cfg.dict[idx].note || '',
      context: context || !!cfg.dict[idx].context,
    };
    return 'updated';
  }
  const entry = { word: cleanWord, aliases: cleanAliases, note: noteText, context: !!context };
  if (append) cfg.dict.push(entry); else cfg.dict.unshift(entry);
  return 'added';
}
$('#dict-form').onsubmit = (e) => {
  e.preventDefault();
  const word = $('#d-word').value.trim(); if (!word) return;
  const aliases = $('#d-aliases').value.split(/[,、，;\n|｜]+/);
  upsertDictEntry({ word, aliases, note: $('#d-note').value.trim(), context: $('#d-ctx').checked });
  $('#d-word').value = ''; $('#d-aliases').value = ''; $('#d-note').value = ''; $('#d-ctx').checked = false;
  saveDict();
};
$('#dict-import').onclick = () => $('#dict-file').click();
$('#dict-file').onchange = async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const r = await fetch('/api/dict/import?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || '取り込みに失敗しました');
    let added = 0, updated = 0;
    for (const entry of d.entries || []) {
      const st = upsertDictEntry(entry, { append: true });
      if (st === 'added') added++; else if (st === 'updated') updated++;
    }
    saveDict();
    note(`辞書を取り込みました(${(d.format || '').toUpperCase()}): 新規 ${added}件` + (updated ? `、更新 ${updated}件` : ''));
  } catch (ex) { err(ex.message || ex); }
};
$('#dict-export').onclick = () => {
  const esc = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = [['正しい表記', '読み・誤変換', '文脈メモ', '文脈で判断'],
    ...cfg.dict.map((e) => [e.word, (e.aliases || []).join('、'), e.note || '', e.context ? '1' : ''])];
  const csv = '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'chanoma-dict.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

// ---------- 文字起こしからマウス選択で辞書登録 ----------
let selState = null;
function closeSelPop() {
  selState = null;
  $('#sel-pop').hidden = true;
  $('#sel-form').hidden = true;
  $('#sel-trigger').hidden = false;
}
function placeSelPop(rect) {
  const pop = $('#sel-pop');
  pop.hidden = false;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.left + rect.width / 2 - w / 2));
  const above = rect.top - h - 8;
  const top = above >= 8 ? above : Math.min(window.innerHeight - h - 8, rect.bottom + 8);
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(top) + 'px';
}
function findTranscriptSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString().trim();
  if (!text || text.length > 40 || /[\r\n]/.test(text)) return null;
  const hostOf = (node) => {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;
    const msg = el.closest('#log .msg.you');
    if (msg) return msg;
    const cap = el.closest('#caption.you');
    if (cap && !el.closest('.who')) return cap.querySelector('span:not(.who)') || cap;
    return null;
  };
  const a = hostOf(sel.anchorNode), b = hostOf(sel.focusNode);
  if (!a || a !== b) return null;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (!rect.width && !rect.height) return null;
  return { text, el: a, rect };
}
document.addEventListener('mouseup', (e) => {
  if ($('#sel-pop').contains(e.target)) return;
  setTimeout(() => {
    const hit = findTranscriptSelection();
    if (!hit) { if ($('#sel-form').hidden) closeSelPop(); return; }
    selState = hit;
    $('#sel-trigger').textContent = `「${hit.text}」を辞書登録`;
    $('#sel-trigger').hidden = false;
    $('#sel-form').hidden = true;
    placeSelPop(hit.rect);
  }, 0);
});
document.addEventListener('mousedown', (e) => { if (!$('#sel-pop').hidden && !$('#sel-pop').contains(e.target)) closeSelPop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sel-pop').hidden) closeSelPop(); });
$('#sel-close').onclick = closeSelPop;
$('#sel-trigger').onclick = () => {
  if (!selState) return;
  $('#sel-trigger').hidden = true;
  $('#sel-form').hidden = false;
  $('#sel-from').textContent = selState.text;
  $('#sel-word').value = '';
  $('#sel-note').value = '';
  $('#sel-ctx').checked = false;
  placeSelPop(selState.rect);
  $('#sel-word').focus();
};
$('#sel-form').onsubmit = (e) => {
  e.preventDefault();
  if (!selState) return;
  const from = selState.text, word = $('#sel-word').value.trim();
  if (!word) return;
  upsertDictEntry({ word, aliases: [from], note: $('#sel-note').value.trim(), context: $('#sel-ctx').checked });
  saveDict();
  if (selState.el?.textContent?.includes(from) && from !== word) {
    selState.el.textContent = selState.el.textContent.replaceAll(from, word);
    for (let i = S.history.length - 1; i >= 0; i--) {
      if (S.history[i].role === 'user' && S.history[i].content.includes(from)) { S.history[i].content = S.history[i].content.replaceAll(from, word); break; }
    }
    for (let i = S.heard.length - 1; i >= 0; i--) {
      if (S.heard[i].includes(from)) { S.heard[i] = S.heard[i].replaceAll(from, word); break; }
    }
  }
  note(`辞書に登録しました: 「${from}」→「${word}」`);
  window.getSelection()?.removeAllRanges();
  closeSelPop();
};

// ---------- 起動・設定 ----------
async function refreshStatus() {
  try {
    const st = await (await fetch('/api/status')).json();
    askPass(st);
    if (!S.dialectsShown) { S.dialectsShown = true; fetch('/api/dialects').then((r) => r.json()).then((d) => { const n = $('#dialect-note'); if (n && d.tables?.length) n.textContent += '。言い回しの表がある地域: ' + d.tables.map((t) => t.name).join('、'); }).catch(() => { S.dialectsShown = false; }); }
    S.caps = { asr: st.speech.asr, tts: st.speech.tts, vad: st.speech.vad, zen: !!st.zen, sherpa: st.sherpa || false, gaze: !!st.gaze, demog: !!st.demog, laya: !!st.laya?.ok };
    $('#gaze-note').textContent = S.caps.gaze ? '映像は端末の中だけで処理し、保存も送信もしません。10秒こちらを見ると話しはじめます。30秒いない、または1分ほどよそ見か口を閉じたままだと、聞き役に切り替えます。話題の葉を1秒見つめると、その話題を選びます' : '検出モデルがまだ取得されていません。ターミナルで npm install → npm start をやり直してください';
    updateLayaBadge();
    const ae = asrEngine();
    if (!S.on) chip('#c-asr', ae !== 'off', ae === 'speech' ? '聞き取り: ' + st.speech.asr : ae === 'sherpa' ? '聞き取り: sherpa-onnx ReazonSpeech' : cfg.asr !== 'speech' ? '聞き取り: sherpa-onnx 未取得(npm run vendor:sherpa)' : '聞き取り: なし(文字入力のみ)');
    const eng = engine();
    chip('#c-tts', eng !== 'browser', eng === 'speech' ? '声: ' + st.speech.tts : eng === 'zen' ? '声: ZEN-TTS (' + cfg.zenVoice + ')' : '声: ブラウザ内蔵で代替');
    $('#credit').hidden = eng !== 'zen';
    if (eng === 'zen' && S.on) loadZen();
    chip('#c-llm', !!st.llm.model, st.llm.model ? '頭脳: ' + (st.llm.models.includes(cfg.model) ? cfg.model : st.llm.model) : '頭脳: 未設定');
    if (st.llm.hint) note(st.llm.hint);
    $('#f-place').placeholder = st.defaultPlace;
    $('#f-model').replaceChildren(...st.llm.models.map((m) => new Option(m, m, false, m === cfg.model)));
  } catch (e) { err('サーバーに接続できません: ' + e.message); }
}
function warmLlm() { // モデルを先にメモリへ載せる
  fetch('/api/warmup?model=' + encodeURIComponent(cfg.model)).then((r) => r.json()).then((d) => { if (d.ok && d.ms > 3000) note(`頭脳(${d.model})の読み込みに ${(d.ms / 1000).toFixed(0)}秒かかりました`); }).catch(() => {});
}
// 天気の場所: 現在地を使う設定なら "geo:緯度,経度"(約1km単位に丸める)、そうでなければ地名
function placeParam() { return cfg.useGeo && cfg.geo ? `geo:${cfg.geo.lat},${cfg.geo.lon}` : cfg.place; }
function locate() {
  return new Promise((ok, ng) => navigator.geolocation.getCurrentPosition(
    (p) => { cfg.geo = { lat: p.coords.latitude.toFixed(2), lon: p.coords.longitude.toFixed(2) }; localStorage.setItem('chanoma', JSON.stringify(cfg)); ok(); },
    (e) => ng(new Error(e.code === 1 ? '位置情報の利用が許可されていません。ブラウザのサイト設定で位置情報を「許可」にしてください。'
      : e.code === 3 ? '時間内に現在地を取得できませんでした。' : '現在地を特定できませんでした。')),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 }));
}
// 空模様を背景に映す。雨・雪・雲・霧は各情景の窓(バス停は空)の中に描く
const SKY = { clear: 'fair', partly: 'fair', cloudy: 'gray', fog: 'gray', snow: 'gray', rain: 'wet', storm: 'wet' };
const SVGNS = 'http://www.w3.org/2000/svg';
function drawWeather(now) {
  const b = document.body.dataset, on = cfg.wxScene && now?.kind;
  const key = on ? now.kind + ':' + Math.round(now.wind || 0) : '';
  if (on) { b.wx = now.kind; b.sky = SKY[now.kind]; b.phase = now.phase || 'day'; } else { delete b.wx; delete b.sky; delete b.phase; }
  if (S.wxKey === key) return;
  S.wxKey = key;
  const el = (g, tag, attrs, cls) => { const n = document.createElementNS(SVGNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); n.setAttribute('class', cls); g.appendChild(n); return n; };
  const wind = Math.min(Math.max(now?.wind || 0, 0), 15);
  for (const g of document.querySelectorAll('.wx-fx')) {
    g.replaceChildren();
    if (!on) continue;
    const [x, y, w, h] = g.dataset.box.split(' ').map(Number), rnd = (a, c) => a + Math.random() * c, k = now.kind, area = (w * h) / 16e4;
    const clouds = k === 'partly' ? 2 : k === 'clear' ? 0 : k === 'fog' ? 0 : 5;
    for (let i = 0; i < clouds; i++) {
      const cx = x + w * (i + 0.5) / clouds + rnd(-w * 0.06, w * 0.12), cy = y + h * rnd(0.08, k === 'partly' ? 0.2 : 0.35), r = Math.max(w * 0.13, 60);
      const c = el(g, 'path', { d: `M${cx - r} ${cy}a${r * 0.45} ${r * 0.34} 0 0 1 ${r * 0.5}-${r * 0.3}a${r * 0.55} ${r * 0.42} 0 0 1 ${r}-${r * 0.05}a${r * 0.4} ${r * 0.3} 0 0 1 ${r * 0.5} ${r * 0.35}z` }, 'wx-cloud');
      c.style.animationDelay = `-${rnd(0, 90).toFixed(0)}s`; c.style.animationDuration = `${(110 - wind * 5).toFixed(0)}s`;
    }
    if (k === 'fog') for (let i = 0; i < 3; i++) el(g, 'rect', { x: x - 60, y: y + h * (0.2 + i * 0.27), width: w + 120, height: h * 0.16, rx: h * 0.08 }, 'wx-fogband').style.animationDelay = `-${i * 37}s`;
    if (k === 'rain' || k === 'storm') {
      const dx = wind * 14, n = Math.round((k === 'storm' ? 34 : 22) * Math.max(area, 1));
      for (let i = 0; i < n; i++) {
        const px = rnd(x - dx, w + dx), py = rnd(y - h, h), r = el(g, 'path', { d: `M${px} ${py}l${(dx * 26 / h).toFixed(1)} 26` }, 'wx-rain');
        r.style.cssText = `--wx-dx:${dx}px;--wx-dy:${h}px;--wx-dur:${(k === 'storm' ? 0.6 : 0.9)}s;animation-delay:-${rnd(0, 1).toFixed(2)}s`;
      }
      if (k === 'storm') el(g, 'rect', { x, y, width: w, height: h }, 'wx-flash');
    }
    if (k === 'snow') {
      const dx = wind * 20 + 20, n = Math.round(26 * Math.max(area, 1));
      for (let i = 0; i < n; i++) {
        const f = el(g, 'circle', { cx: rnd(x - dx, w + dx), cy: rnd(y - h, h), r: rnd(2, 3.5).toFixed(1) }, 'wx-snow');
        f.style.cssText = `--wx-dx:${rnd(dx - 30, 60).toFixed(0)}px;--wx-dy:${h}px;--wx-dur:${rnd(6, 5).toFixed(1)}s;animation-delay:-${rnd(0, 11).toFixed(1)}s`;
      }
    }
  }
}
async function refreshToday() {
  try {
    if (cfg.useGeo && !cfg.geo) await locate().catch((e) => { note(e.message + ' 設定の「天気の場所」を使います。'); cfg.useGeo = false; $('#f-geo').checked = false; });
    const c = await (await fetch('/api/context?place=' + encodeURIComponent(placeParam()))).json();
    const w = c.weather;
    $('#today').textContent = `${c.date}(${c.wareki})` + (w ? ` ・ ${w.place} ${w.now.sky} ${w.now.temp}℃` : '');
    S.wxNow = w?.now || null; drawWeather(S.demoWx || S.wxNow);
  } catch {}
}
async function start() {
  player ??= new Player(); await player.ctx.resume();
  await refreshStatus();
  S.on = true; $('#toggle').textContent = '終わる';
  if (engine() === 'zen' && cfg.mode === 'talk') loadZen();
  if (cfg.asr !== 'speech' && !S.caps.sherpa) note((asrEngine() === 'speech' ? 'sherpa-onnx が未取得のため、speech.cpp で聞き取ります。' : '') + 'sherpa-onnx がまだ取得されていません。ターミナルで `npm run vendor:sherpa` を実行してから、ページを再読み込みしてください。');
  try { const ae = asrEngine(); if (!S.demo) await startMic(); if (ae === 'sherpa') await startSherpa(); else connectAsr(); } // デモ収録中はマイクを開かず、合成した声を聞き取りに直接流す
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
  mic?.stream.getTracks().forEach((t) => t.stop()); mic?.ctx.close(); mic = null;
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
// ---------- 目線と在席(「つづり」と同じ方式: ブラウザ内の MediaPipe Face Landmarker と内蔵カメラ) ----------
// 映像は端末の中だけで処理し、保存も送信もしない。顔が30秒見つからなければ、話し相手から聞き役へ切り替える。
const GAZE_AWAY_MS = 30000, GAZE_START_MS = 10000, GAZE_QUIET_MS = 60000; // よそ見、または口が閉じたままが1分つづいたら聞き役へ // 30秒いなければ聞き役へ。10秒こちらを見ていれば話しはじめる
const gaze = { on: false, win: null, timer: null, lastSeen: 0, present: false, looking: false, lookSince: 0, armed: true, autoListen: false };
// MediaPipe は別の枠(gaze-frame.html)で動かす。聞き取りの sherpa-onnx と同じ window に置くと、どちらも window.Module を使って互いを壊すため
let gazeFrameP = null;
function gazeFrame() {
  return gazeFrameP ??= new Promise((ok, ng) => {
    const f = Object.assign(document.createElement('iframe'), { src: 'gaze-frame.html', title: '目線の検出', allow: 'camera' });
    f.setAttribute('aria-hidden', 'true'); f.style.cssText = 'position:fixed;left:-10px;top:-10px;width:4px;height:4px;border:0;opacity:0;pointer-events:none';
    f.onerror = () => ng(new Error('目線の検出の枠を開けません'));
    document.body.appendChild(f);
    const t0 = performance.now(), wait = setInterval(() => {
      if (f.contentWindow?.gazeReady) { clearInterval(wait); ok(f.contentWindow); }
      else if (performance.now() - t0 > 20000) { clearInterval(wait); f.remove(); ng(new Error('目線の検出の部品を読み込めません')); }
    }, 100);
  }).catch((e) => { gazeFrameP = null; throw e; });
}
// 検出結果を「いるか・画面を見ているか・どこにいるか」に直す(テストから差し替えられるよう window.__gazeDetect を優先)
function gazeRead(res) {
  const lm = res?.faceLandmarks?.[0];
  if (!lm) return { present: false };
  const m = res.facialTransformationMatrixes?.[0]?.data, deg = 180 / Math.PI;
  const yaw = m ? Math.atan2(m[8], m[10]) * deg : 0, pitch = m ? Math.asin(Math.max(-1, Math.min(1, -m[9]))) * deg : 0;
  const bs = Object.fromEntries((res.faceBlendshapes?.[0]?.categories || []).map((c) => [c.categoryName, c.score]));
  const side = Math.max(bs.eyeLookOutLeft || 0, bs.eyeLookOutRight || 0), down = Math.max(bs.eyeLookDownLeft || 0, bs.eyeLookDownRight || 0);
  // 見ているおおよその位置(0〜1)。顔の向きは鼻先が顔の中心からどれだけずれているか、目の動きは表情の係数から出す。位置合わせはしていない
  const cx = (lm[234].x + lm[454].x) / 2, w = Math.abs(lm[454].x - lm[234].x) || 1e-6, eyeY = (lm[33].y + lm[263].y) / 2, h = Math.abs(lm[13].y - eyeY) || 1e-6;
  const headX = (lm[1].x - cx) / w, headY = (lm[1].y - (eyeY + lm[13].y) / 2) / h; // 映像は左右が逆。鼻が映像の左へ寄る=画面の右を向いている
  const eyeL = ((bs.eyeLookOutLeft || 0) + (bs.eyeLookInRight || 0) - (bs.eyeLookInLeft || 0) - (bs.eyeLookOutRight || 0)) / 2; // 正=本人の左(画面の左)を見ている
  const eyeU = ((bs.eyeLookUpLeft || 0) + (bs.eyeLookUpRight || 0) - (bs.eyeLookDownLeft || 0) - (bs.eyeLookDownRight || 0)) / 2;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  // 黒目の位置: 目頭と目尻のあいだのどこに黒目の中心があるか(映像上の右目=33/133/468、左目=362/263/473)。上下は目の幅で割って、まばたきの影響を減らす
  let ix = null, iy = null;
  if (lm.length > 473) {
    const eye = (a, b, c) => { const wd = (lm[b].x - lm[a].x) || 1e-6; return [(lm[c].x - lm[a].x) / wd, (lm[c].y - (lm[a].y + lm[b].y) / 2) / Math.abs(wd)]; };
    const R = eye(33, 133, 468), L = eye(362, 263, 473); ix = (R[0] + L[0]) / 2; iy = (R[1] + L[1]) / 2;
  }
  const blink = Math.max(bs.eyeBlinkLeft || 0, bs.eyeBlinkRight || 0) > 0.5;
  const mouth = Math.max(bs.jawOpen || 0, Math.abs(lm[14].y - lm[13].y) / h); // 口の開き(あごの開きの係数と、上下の唇のすき間の大きいほう)
  return { present: true, mouth, x: lm[1].x, y: lm[1].y, looking: Math.abs(yaw) < 25 && Math.abs(pitch) < 22 && side < 0.6 && down < 0.75,
    px: clamp(0.5 - headX * 2.6 - (ix != null ? (ix - 0.5) * 3 : eyeL * 0.9)), py: clamp(0.5 + (headY - 0.12) * 2.2 + (iy != null ? iy * 5 : -eyeU * 0.9)), ix, iy, blink, fcx: cx, fcy: (eyeY + lm[13].y) / 2, fw: w, yaw, pitch, headX, headY, eyeL, eyeU };
}
// One Euro フィルター: 動きが小さいときは強くならしてふらつきを消し、大きく動いたときは弱めて遅れを減らす
function oneEuro(minCut = 0.8, beta = 3, dCut = 1) {
  let x = null, dx = 0, t = 0; const alpha = (cut, dt) => 1 / (1 + 1 / (2 * Math.PI * cut * dt));
  return (v, now) => {
    if (x == null || now - t > 500) { x = v; dx = 0; t = now; return x; }
    const dt = Math.max(1e-3, (now - t) / 1000), d = (v - x) / dt; t = now;
    dx += alpha(dCut, dt) * (d - dx); x += alpha(minCut + beta * Math.abs(dx), dt) * (v - x);
    return x;
  };
}
// 見ている位置の印を動かし、話題の葉に1秒とどまったら、その葉を選ぶ
const GAZE_DWELL_MS = 1000, GAZE_SLOW_TAU = 800, GAZE_DEAD_PX = 14, GAZE_STICK_PX = 44;
// 話題の木の近くでは狙いを定めやすくする: 追いかけ方を遅くする(時定数0.8秒)、小さな揺れ(14px以内)では印を動かさない、いったん乗った葉からは44px離れるまで外れない、印を葉の中心へ寄せて見せる
function gazePoint(r) {
  const dot = $('#gaze-dot'), now = performance.now();
  const ok = r?.present && Number.isFinite(r.headX) && !r.blink; // まばたきの最中は黒目が読めないので、位置を更新しない
  if (ok) {
    if (gaze.cal?.until) { gaze.cal.buf.push(gazeFeat(r)); if (Number.isFinite(r.fcx)) gaze.cal.hbuf.push([r.fcx, r.fcy, r.fw]); } // 位置合わせの計測中
    gazeDrift(r, now);
    if (cfg.gazeCal && !gaze.sim) { const c = cfg.gazeCal, f = gazeFeat(r), dot = (w) => w.reduce((a, v, i) => a + v * f[i], 0); r.px = Math.max(0, Math.min(1, dot(c.wx))); r.py = Math.max(0, Math.min(1, dot(c.wy))); }
    if (Number.isFinite(r.px)) { gaze.fx ||= oneEuro(); gaze.fy ||= oneEuro(); gaze.sx = gaze.fx(r.px, now); gaze.sy = gaze.fy(r.py, now); }
  }
  if (gaze.cal?.until && now >= gaze.cal.until) calTake();
  const has = r?.present && gaze.sx != null;
  let x = -1, y = -1;
  if (has) {
    const fx = gaze.sx * innerWidth, fy = gaze.sy * innerHeight, pb0 = $('#topics-branch').getBoundingClientRect();
    const inTree = cfg.mode === 'talk' && !gaze.cal && fx > pb0.left - 60 && fx < pb0.right + 60 && fy > pb0.top - 60 && fy < pb0.bottom + 60;
    if (inTree && gaze.vx != null) {
      const a = 1 - Math.exp(-Math.min(200, now - (gaze.vt || now)) / GAZE_SLOW_TAU), d = Math.hypot(fx - gaze.vx, fy - gaze.vy);
      if (d > GAZE_DEAD_PX) { const k = a * (d - GAZE_DEAD_PX) / d; gaze.vx += k * (fx - gaze.vx); gaze.vy += k * (fy - gaze.vy); } // 揺れの範囲を超えたぶんだけ、ゆっくり追う
    }
    else { gaze.vx = fx; gaze.vy = fy; } // 木の外では、そのまま速く追いかける
    gaze.vt = now; x = gaze.vx; y = gaze.vy;
  }
  // 葉は少し広めに当たりを取る。重なったら中心が近いほうを選ぶ
  let hit = null, best = 1e9, near = false;
  if (has && cfg.mode === 'talk' && !(S.demo && !gaze.sim) && !gaze.cal) {
    const pb = $('#topics-branch').getBoundingClientRect();
    near = x > pb.left - 60 && x < pb.right + 60 && y > pb.top - 60 && y < pb.bottom + 60;
    for (const el of [...$('#topics-leaves').querySelectorAll('.leaf'), $('#topics-refresh')]) {
      if (el.disabled) continue;
      const b = el.getBoundingClientRect(), pad = 16;
      if (x < b.left - pad || x > b.right + pad || y < b.top - pad || y > b.bottom + pad) continue;
      const d = Math.hypot(x - (b.left + b.width / 2), y - (b.top + b.height / 2));
      if (d < best) { best = d; hit = el; }
    }
    // いま乗っている葉からは、十分に離れるまで外れない(隣の葉との境目で行ったり来たりしないように)
    const cur = gaze.dwellEl;
    if (cur && cur !== hit && cur.isConnected && !cur.disabled) {
      const b = cur.getBoundingClientRect(), p = GAZE_STICK_PX;
      if (x > b.left - p && x < b.right + p && y > b.top - p && y < b.bottom + p) hit = cur;
    }
  }
  if (hit !== gaze.dwellEl) { gaze.dwellEl?.classList.remove('dwell'); gaze.dwellEl?.style.removeProperty('--dwell'); gaze.dwellEl = hit; gaze.dwellSince = now; }
  if (hit && now > (gaze.dwellHold || 0)) {
    const k = Math.min(1, (now - gaze.dwellSince) / GAZE_DWELL_MS);
    hit.classList.add('dwell'); hit.style.setProperty('--dwell', k.toFixed(2));
    if (k >= 1) { // 選んだ直後は、同じ葉を続けて選ばないよう少し休む
      hit.classList.remove('dwell'); hit.style.removeProperty('--dwell'); gaze.dwellEl = null; gaze.dwellHold = now + 2500;
      note(hit.id === 'topics-refresh' ? '目線で「別の話題」を選びました。' : '目線で話題を選びました: ' + hit.textContent.trim()); hit.click();
    }
  } else if (hit) gaze.dwellSince = now;
  dot.hidden = !(gaze.on && !gaze.cal && (cfg.gazeDebug || near));
  if (has) { // 葉に乗っているあいだは、印を葉の高さの中心に寄せて見せる
    const hb = hit?.getBoundingClientRect(), sy = hb ? hb.top + hb.height / 2 : y, sx = hb ? Math.max(hb.left + 17, Math.min(hb.right - 17, x)) : x;
    dot.style.transform = `translate(${sx.toFixed(0)}px, ${sy.toFixed(0)}px)`;
  }
  dot.classList.toggle('lost', !r?.present);
}
// ---------- 合言葉(公開先で CHANOMA_PASS を設定しているとき) ----------
function askPass(st) {
  const box = $('#pass'), need = !!st.needPass && !st.passOk;
  if (!need) { box.hidden = true; return; }
  if (box.hidden) { box.hidden = false; $('#pass-msg').textContent = localStorage.getItem(PASS_KEY) ? '合言葉が違います。もう一度入れてください。' : ''; $('#pass-input').focus(); }
}
$('#pass-form').onsubmit = async (e) => {
  e.preventDefault();
  localStorage.setItem(PASS_KEY, $('#pass-input').value.trim()); $('#pass').hidden = true; $('#pass-input').value = '';
  await refreshStatus(); if (!$('#pass').hidden) return;
  refreshToday(); refreshTopics();
};

// ---------- 年代・性別の推定(設定でオンのときだけ) ----------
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

// 位置合わせのときから頭の位置が大きく変わったままなら、やり直しを一度だけ勧める
function gazeDrift(r, now) {
  const h = cfg.gazeCal?.head; if (!h || gaze.cal || !Number.isFinite(r.fcx)) return;
  const off = Math.hypot(r.fcx - h[0], r.fcy - h[1]) > CAL_SHIFT * 1.6 || Math.abs(r.fw / h[2] - 1) > CAL_SCALE * 1.5;
  gaze.drifted = off;
  if (!off) { gaze.driftAt = 0; gaze.driftTold = false; return; }
  gaze.driftAt ||= now;
  if (now - gaze.driftAt > 8000 && !gaze.driftTold) { gaze.driftTold = true; note('座る位置が位置合わせのときから変わったようです。目線がずれるときは、設定の「位置合わせをする」をやり直してください。'); }
}
// ---------- 目線の位置合わせ(マウス) ----------
// 画面の9か所に順に印を出す。印を見ながらクリックしてもらい、そのときの顔の向きと目の動きを集めて、
// 「向き・目の動き → 画面上の位置」の一次式を最小二乗で求める。結果は端末に保存する。
const gazeFeat = (r) => (r.ix != null ? [1, r.headX, r.headY, r.ix, r.iy] : [1, r.headX, r.headY, -r.eyeL / 3 + 0.5, -r.eyeU / 5]); // 顔の向きと黒目の位置
const CAL_V = 2, CAL_MS = 1500; // 1点につき1.5秒ぶん集める
const CAL_SHIFT = 0.05, CAL_SCALE = 0.12; // 位置合わせの最初の点から、顔の位置が映像の幅の5%以上、または顔の大きさ(カメラとの距離)が12%以上変わったら、最初からやり直す
const CAL_MOVE_EYE = 0.012, CAL_MOVE_HEAD = 0.015; // 見つめているあいだに、黒目の位置・顔の向きがこれ以上動いたら、その点をやり直す
const CAL_POINTS = [[.5, .5], [.1, .1], [.9, .1], [.9, .9], [.1, .9], [.5, .1], [.9, .5], [.5, .9], [.1, .5], [.3, .3], [.7, .3], [.7, .7], [.3, .7]];
function solveRidge(X, y, lam = 1e-4) { // (XᵀX + λI) w = Xᵀy を消去法で解く
  const n = X[0].length, A = Array.from({ length: n }, (_, i) => Array.from({ length: n + 1 }, (_, j) => j === n ? X.reduce((a, row, k) => a + row[i] * y[k], 0) : X.reduce((a, row) => a + row[i] * row[j], 0) + (i === j && i > 0 ? lam : 0)));
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) if (r !== c) { const k = A[r][c] / A[c][c]; for (let j = c; j <= n; j++) A[r][j] -= k * A[c][j]; }
  }
  return A.map((row, i) => row[n] / row[i]);
}
function calNote() {
  const c = cfg.gazeCal;
  $('#cal-note').textContent = c ? `位置合わせ済み(${c.at}、${c.n}点)。ずれの目安: 当てはめ 約${c.err}% / 未知の点 約${c.loo ?? '-'}% / ふらつき 約${c.jit ?? '-'}%(画面の大きさに対する割合)。座る位置や画面の大きさを変えたら、やり直してください` : 'まだ位置合わせをしていません。印はおおよその位置に出ます';
  $('#cal-clear').disabled = !c;
}
function calShow() {
  const [x, y] = CAL_POINTS[gaze.cal.i], t = $('#cal-target');
  t.style.left = x * 100 + '%'; t.style.top = y * 100 + '%';
  t.classList.remove('busy');
  const head = gaze.cal.notice || '赤い印を見ながら、印をクリックしてください'; gaze.cal.notice = '';
  $('#cal-msg').innerHTML = `${head}<small>${gaze.cal.i + 1} / ${CAL_POINTS.length} ・ クリックしたあと1.5秒、目を動かさずに見つづけます ・ 頭の位置は最後まで変えないでください ・ Esc でやめる</small>`;
}
function calEnd(msg) { gaze.cal = null; $('#cal').hidden = true; if (msg) note(msg); calNote(); gazeDebugDraw(); }
async function calStart() {
  if (!cfg.gaze) { cfg.gaze = true; $('#f-gaze').checked = true; localStorage.setItem('chanoma', JSON.stringify(cfg)); }
  if (!gaze.on) await startGaze();
  if (!gaze.on) return note('位置合わせを始められません。目線の検出が動いていません。');
  gaze.cal = { i: 0, X: [], S: [], tx: [], ty: [], buf: [], hbuf: [], head: null, until: 0 }; $('#cal').hidden = false; calShow(); $('#cal-target').focus();
}
$('#cal-target').onclick = () => { // クリックから1秒、印を見ているあいだの値を集める
  const c = gaze.cal; if (!c || c.until) return;
  c.buf = []; c.hbuf = []; c.until = performance.now() + CAL_MS; $('#cal-target').classList.add('busy');
  $('#cal-msg').innerHTML = `そのまま印を見つづけてください<small>${c.i + 1} / ${CAL_POINTS.length}</small>`;
};
function calTake() { // 集めた値の中央値を使う。見つめているあいだに目や顔が動いていたら、その点をやり直す
  const c = gaze.cal, buf = c.buf; c.until = 0; $('#cal-target').classList.remove('busy');
  const retry = (m) => { $('#cal-msg').innerHTML = `${m}<small>${c.i + 1} / ${CAL_POINTS.length} ・ もう一度、印を見ながらクリックしてください</small>`; };
  if (buf.length < 9) return retry('顔か目が見えていませんでした');
  const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1], col = (rows, k) => rows.map((f) => f[k]);
  const med = buf[0].map((_, k) => median(col(buf, k)));
  // 動いたかどうか: 1.5秒を3つに分け、それぞれの中央値のずれを見る(一瞬の目移りも、ゆっくりした流れも拾う)。細かいふらつきは中央値で消えるので引っかからない
  const n3 = Math.floor(buf.length / 3), parts = [buf.slice(0, n3), buf.slice(n3, 2 * n3), buf.slice(2 * n3)];
  const move = (k) => { const m = parts.map((p) => median(col(p, k))); return Math.max(...m) - Math.min(...m); };
  const eyeMove = Math.max(move(3), move(4)), headMove = Math.max(move(1), move(2));
  if (eyeMove > CAL_MOVE_EYE) return retry(`途中で目線が動きました(動き ${eyeMove.toFixed(3)})`);
  if (headMove > CAL_MOVE_HEAD) return retry(`途中で顔が動きました(動き ${headMove.toFixed(3)})`);
  // 頭の位置: 最初の点を基準にして、そこから大きく動いていたら、それまでの点は使えないので最初からやり直す
  if (c.hbuf.length >= 5) {
    const h = [0, 1, 2].map((k) => median(col(c.hbuf, k)));
    if (!c.head) c.head = h;
    else {
      const shift = Math.hypot(h[0] - c.head[0], h[1] - c.head[1]), scale = Math.abs(h[2] / c.head[2] - 1);
      if (shift > CAL_SHIFT || scale > CAL_SCALE) {
        const why = scale > CAL_SCALE ? `カメラとの距離が変わりました(${Math.round(scale * 100)}%)` : `頭の位置が動きました(映像の幅の${Math.round(shift * 100)}%)`;
        Object.assign(c, { i: 0, X: [], S: [], tx: [], ty: [], head: null, notice: `${why}。最初からやり直します` });
        return calShow();
      }
    }
  }
  const [x, y] = CAL_POINTS[c.i];
  c.X.push(med); c.S.push(buf); c.tx.push(x); c.ty.push(y); c.i++;
  if (c.i < CAL_POINTS.length) return calShow();
  const wx = solveRidge(c.X, c.tx), wy = solveRidge(c.X, c.ty);
  if (!wx || !wy) return calEnd('位置合わせに失敗しました。もう一度お試しください。');
  const dot = (w, f) => w.reduce((a, v, i) => a + v * f[i], 0), rms = (e) => Math.sqrt(e.reduce((a, v) => a + v, 0) / e.length), pct = (v) => Math.round(v * 100);
  // ずれの目安を3つ出す。当てはめ=合わせた点でのずれ / 未知の点=1点を抜いて合わせ、その点を当てたときのずれ(実際の使い心地に近い) / ふらつき=見つめているあいだの印の揺れ
  const fit = rms(c.X.map((f, k) => (dot(wx, f) - c.tx[k]) ** 2 + (dot(wy, f) - c.ty[k]) ** 2));
  const loo = rms(c.X.map((f, k) => { const X = c.X.filter((_, q) => q !== k), ax = solveRidge(X, c.tx.filter((_, q) => q !== k)), ay = solveRidge(X, c.ty.filter((_, q) => q !== k)); return ax && ay ? (dot(ax, f) - c.tx[k]) ** 2 + (dot(ay, f) - c.ty[k]) ** 2 : 0; }));
  const sd = (v) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };
  const jit = median(c.S.map((rows) => Math.hypot(sd(rows.map((f) => dot(wx, f))), sd(rows.map((f) => dot(wy, f))))));
  const d = new Date(), at = `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  cfg.gazeCal = { v: CAL_V, wx, wy, head: c.head, n: c.X.length, err: pct(fit), loo: pct(loo), jit: pct(jit), at }; localStorage.setItem('chanoma', JSON.stringify(cfg)); gaze.sx = gaze.sy = null; gaze.fx = gaze.fy = null;
  calEnd(`目線の位置合わせが済みました(当てはめ 約${pct(fit)}% / 未知の点 約${pct(loo)}% / ふらつき 約${pct(jit)}%)。`);
}
$('#cal-start').onclick = () => calStart();
$('#cal-clear').onclick = () => { cfg.gazeCal = null; localStorage.setItem('chanoma', JSON.stringify(cfg)); gaze.sx = gaze.sy = null; calEnd('目線の位置合わせを消しました。'); };
addEventListener('keydown', (e) => { if (e.key === 'Escape' && gaze.cal) calEnd('位置合わせをやめました。'); });

// 確認用の表示: 検出の状態
function gazeDebugDraw(r) {
  const dot = $('#gaze-dot'), box = $('#gaze-debug'), show = cfg.gazeDebug;
  box.hidden = !show; if (!gaze.on) dot.hidden = true;
  if (!show) return;
  const f = (v, n = 2) => (Number.isFinite(v) ? v.toFixed(n) : '-');
  if ((gaze.dbgN = (gaze.dbgN || 0) + 1) % 5 && r) return; // 文字の更新は5回に1回
  box.textContent = [
    '目線の確認',
    '設定    : ' + (cfg.gaze ? 'オン' : 'オフ(「カメラで目線と在席を見る」をオンにしてください)'),
    'モデル  : ' + (!S.caps.gaze ? '未取得(npm install → npm start)' : gaze.win || window.__gazeDetect ? '読み込み済み' : gaze.error ? '失敗' : '読み込み中/未開始'),
    'カメラ  : ' + (gaze.on ? `動作中 ${(gaze.win?.gazeSize() || []).join('x') || '-'} / ${f(gaze.fps, 1)}回毎秒` : gaze.error ? '使えません' : '停止'),
    gaze.error ? 'エラー  : ' + gaze.error : null,
    '顔      : ' + (!gaze.on ? '-' : r?.present ? (r.looking ? 'あり(こちらを見ている)' : 'あり(よそを見ている)') : 'なし'),
    r?.present ? `顔の向き: 左右 ${f(r.yaw, 0)}° 上下 ${f(r.pitch, 0)}° / ずれ ${f(r.headX)} ${f(r.headY)}` : null,
    r?.present ? `黒目    : 左右 ${f(r.ix, 3)} 上下 ${f(r.iy, 3)}` + (r.blink ? '(まばたき)' : '') : null,
    r?.present ? `印の位置: 横 ${f(r.px * 100, 0)}% 縦 ${f(r.py * 100, 0)}%` : null,
    r?.present && Number.isFinite(r.mouth) ? `口      : ${gaze.mouthMoving ? '動いている' : '止まっている'}(開き ${f(r.mouth)})` + (cfg.lipGate ? (gaze.muted ? ' → 聞き取りを止めています' : ' → 聞き取り中') : '') : null,
    cfg.gazeCal?.head && r?.present ? '頭の位置: ' + (gaze.drifted ? '位置合わせのときから変わっています' : '位置合わせのときと同じ') : null,
    '位置合わせ: ' + (cfg.gazeCal ? `済み(${cfg.gazeCal.at}、${cfg.gazeCal.n}点) 当てはめ${cfg.gazeCal.err}% 未知の点${cfg.gazeCal.loo ?? '-'}% ふらつき${cfg.gazeCal.jit ?? '-'}%` : 'なし'),
  ].filter(Boolean).join('\n');
}
function gazeChip() {
  const mc = $('#c-mouth'); mc.hidden = !gaze.on;
  if (gaze.on) { // 口の動き。聞き取りを止めているときは、それも示す
    const gated = cfg.lipGate && gaze.present && !gaze.mouthMoving;
    const ml = gaze.mouthLeft != null && gaze.mouthLeft < 30000 && gaze.mouthLeft > 0 ? `(あと${Math.ceil(gaze.mouthLeft / 1000)}秒で聞き役へ)` : gated ? '(聞き取りを休止)' : '';
    mc.textContent = !gaze.present || gaze.mouth == null ? '口: 見えません' : gaze.mouthMoving ? '口: 動いています' : '口: 止まっています' + ml;
    mc.classList.toggle('ok', gaze.present && gaze.mouthMoving); mc.classList.toggle('ng', gated);
  }
  const c = $('#c-gaze'); c.hidden = !gaze.on; if (!gaze.on) return;
  const now = performance.now(), away = now - gaze.lastSeen, left = Math.ceil((GAZE_AWAY_MS - away) / 1000);
  const wait = gaze.lookSince && gaze.armed && (!S.on || (gaze.autoListen && gaze.autoListen !== 'mouth')) ? Math.ceil((GAZE_START_MS - (now - gaze.lookSince)) / 1000) : 0;
  const lk = gaze.lookLeft != null && gaze.lookLeft < 30000 && gaze.lookLeft > 0 ? `(あと${Math.ceil(gaze.lookLeft / 1000)}秒で聞き役へ)` : '';
  c.textContent = gaze.present ? (gaze.looking ? (wait > 0 ? `目線: こちらを見ています(あと${wait}秒で話しはじめます)` : '目線: こちらを見ています') : '目線: よそを見ています' + lk)
    : cfg.mode === 'talk' && S.on && left > 0 && away > 5000 ? `目線: 姿が見えません(あと${left}秒で聞き役へ)` : '目線: 姿が見えません';
  c.classList.toggle('ok', gaze.present && gaze.looking); c.classList.toggle('ng', !gaze.present);
}
function gazeTick() {
  if (!gaze.on) return;
  let r = { present: false };
  try { if (gaze.sim) r = gaze.sim(); else if (window.__gazeDetect) r = window.__gazeDetect(); else { const res = gaze.win.gazeDetect(); r = res ? gazeRead(res) : { present: gaze.present, x: 0.5, y: 0.5, looking: gaze.looking }; } }
  catch (e) { if (gaze.error !== String(e.message || e)) { gaze.error = String(e.message || e); note('目線の検出でエラー: ' + gaze.error); } }
  gaze.present = !!r.present; gaze.looking = !!r.looking;
  { // 口の動き: 開きが変わったか、大きく開いていれば「動いている」。止まってから1.2秒は動いている扱いにして、言葉の切れ目で途切れないようにする
    const now = performance.now(), m = r.present && Number.isFinite(r.mouth) ? r.mouth : null;
    if (m != null && gaze.mouthPrev != null && (Math.abs(m - gaze.mouthPrev) > 0.02 || m > 0.18)) gaze.mouthAt = now;
    gaze.mouthPrev = m == null ? null : gaze.mouthPrev == null ? m : gaze.mouthPrev * 0.85 + m * 0.15; gaze.mouth = m; // 少し前の開きのならした値と比べる
    gaze.mouthMoving = now - (gaze.mouthAt || -1e9) < 1200;
  }
  const tn = performance.now(); gaze.fps = gaze.tPrev ? 0.8 * (gaze.fps || 4) + 0.2 * (1000 / (tn - gaze.tPrev)) : 4; gaze.tPrev = tn;
  gazePoint(r); gazeDebugDraw(r);
  const st = $('#listener').style;
  if (r.present) { // 相手のいる方へ目を向ける(カメラの映像は左右が逆なので反転する)
    gaze.lastSeen = performance.now();
    st.setProperty('--gx', (-(r.x - 0.5) * 12).toFixed(1) + 'px'); st.setProperty('--gy', ((r.y - 0.5) * 8).toFixed(1) + 'px');
  } else { st.removeProperty('--gx'); st.removeProperty('--gy'); }
  const now = performance.now();
  if (S.demo && !gaze.sim) return gazeChip();
  if (cfg.mode === 'talk') gaze.autoListen = false;
  // 話し相手のあいだだけ数える。AIが話しているあいだは、口が閉じていて当然なので数え直す
  const talking = S.on && cfg.mode === 'talk';
  if (!talking) gaze.talkAt = now;
  if (r.present && r.looking) gaze.lookAt = now;
  if (S.turn || out.busy()) gaze.aiAt = now;
  const since = (...t) => now - Math.max(gaze.talkAt || 0, ...t.map((v) => v || 0));
  gaze.lookLeft = talking ? GAZE_QUIET_MS - since(gaze.lookAt) : null;
  gaze.mouthLeft = talking && r.present ? GAZE_QUIET_MS - since(gaze.mouthAt, gaze.aiAt) : null;
  const toListen = (why, msg) => { setMode('listen'); gaze.autoListen = why; note(msg); };
  if (talking && !r.present && now - gaze.lastSeen > GAZE_AWAY_MS) toListen('away', 'カメラの前に30秒いなかったので、聞き役に切り替えました。');
  else if (talking && gaze.lookLeft <= 0) toListen('look', '1分ほどこちらを見ていなかったので、聞き役に切り替えました。');
  else if (talking && gaze.mouthLeft != null && gaze.mouthLeft <= 0) toListen('mouth', '1分ほど口が閉じたままだったので、聞き役に切り替えました。');
  // 口が閉じたままで聞き役になった場合は、また話しはじめたら話し相手に戻す
  if (S.on && cfg.mode === 'listen' && gaze.autoListen === 'mouth') {
    gaze.mouthRun = gaze.mouthMoving ? (gaze.mouthRun || now) : 0;
    if (gaze.mouthRun && now - gaze.mouthRun > 1000) { gaze.autoListen = false; gaze.mouthRun = 0; setMode('talk'); note('話しはじめたので、話し相手に戻りました。'); }
  }
  // こちらを10秒見つづけたら話しはじめる。止まっているときは開始、不在で聞き役になっていたときは話し相手に戻す
  if (r.present && r.looking) gaze.lookSince ||= now; else { gaze.lookSince = 0; gaze.armed = true; }
  if (gaze.lookSince && gaze.armed && now - gaze.lookSince >= GAZE_START_MS && !gaze.starting) {
    if (!S.on) {
      gaze.starting = true; note('こちらを10秒見ていたので、話しはじめます。');
      if (cfg.mode !== 'talk') setMode('talk');
      Promise.resolve(start()).catch((e) => err(e.message || e)).finally(() => { gaze.starting = false; });
    } else if (gaze.autoListen && gaze.autoListen !== 'mouth' && cfg.mode === 'listen') {
      gaze.autoListen = false; setMode('talk'); note('戻ってきたので、話し相手に戻りました。'); if (!S.turn) startTurn(null, { greet: true, hidden: BACK });
    }
  }
  gazeChip();
}
async function startGaze() {
  if (gaze.on || (S.demo && !gaze.sim)) return;
  gaze.error = '';
  try {
    if (!S.caps.gaze && !window.__gazeDetect && !gaze.sim) throw new Error('検出モデルがまだ取得されていません(npm install → npm start をやり直してください)');
    if (!window.__gazeDetect && !gaze.sim) { const w = await gazeFrame(); await (cfg.gazeHi ? w.gazeInit(640, 480) : w.gazeInit(320, 240)); gaze.win = w; }
    if (!cfg.gaze) { gaze.win?.gazeStop(); return; }
    gaze.sx = gaze.sy = null; gaze.on = true; gaze.armed = true; gaze.lookSince = 0; gaze.lastSeen = performance.now(); gaze.timer = setInterval(gazeTick, 40); // 毎秒25回
    demogSync();
  } catch (e) {
    try { gazeFrameP?.then((w) => w.gazeStop()).catch(() => {}); } catch {}
    gaze.error = e.name === 'NotAllowedError' ? 'カメラの利用が許可されていません(ブラウザのサイト設定でカメラを許可してください)' : e.name === 'NotFoundError' ? 'カメラが見つかりません' : String(e.message || e).split('\n')[0].slice(0, 160);
    note('目線の検出を始められません: ' + gaze.error); gazeDebugDraw();
  }
}
function stopGaze() {
  clearInterval(gaze.timer); gaze.on = false; gaze.present = false;
  gaze.win?.gazeStop(); demogSync();
  $('#listener').style.removeProperty('--gx'); $('#listener').style.removeProperty('--gy'); gazeChip(); gazeDebugDraw();
}

// ---------- デモ収録(アドレスに ?demo を付けたときだけ出る) ----------
// 相手役の声も ZEN-TTS で合成し、その音を聞き取りへ直接流す。聞き取り・返事・読み上げは本番と同じ処理を通る。
// 画面(このタブ)と出ている音を1本の動画に収め、場面の開始時刻を JSON で添える。
const DEMO = new URLSearchParams(location.search);
const demoVoices = {};
function demoVoice(voice) {
  return demoVoices[voice] ??= import('./vendor/zen-tts/dist/index.js').then((m) =>
    m.ZenTts.load({ modelsUrl: 'vendor/zen-tts/models', cpuWasmUrl: 'vendor/zen-tts/cpu/tts-cpu.wasm', model: m.ztmUrl(voice) }));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms) { const t0 = performance.now(); while (!cond()) { if (performance.now() - t0 > ms) return false; await sleep(100); } return true; }
async function demoSay(voice, text) { // 合成した声をスピーカーに出しながら、同じ音を100msずつ聞き取りへ流す
  const tts = await demoVoice(voice), r = await tts.speak(text, { emotion: EMO.穏やかに });
  const pcm = resample(r.audio, r.sampleRate || 44100), step = RATE / 10;
  player.push(r.audio, r.sampleRate || 44100);
  demoSay.onStart?.(pcm.length / RATE);
  const t0 = performance.now() + 40, n = Math.ceil(pcm.length / step) + 14; // 終わりに1.4秒の無音を足して、発話の終わりを検出させる
  for (let i = 0; i < n; i++) {
    const f = new Float32Array(step); f.set(pcm.subarray(i * step, (i + 1) * step));
    await sleep(Math.max(0, t0 + i * 100 - performance.now()));
    onMicFrame(f);
  }
}
async function demoTalk(mark, voice, text) { // 相手役が話し、AIの返事が終わるまで待つ
  mark('user', text);
  const before = S.history.length;
  await demoSay(voice, text);
  if (!await waitFor(() => S.turn || S.history.length > before, 6000)) { note('デモ: 聞き取れなかったため、文字で渡しました'); mark('fallback', text); sendUserText(text); }
  mark('ai', '');
  await waitFor(() => !S.turn && !out.busy() && !S.pending.length, 120000);
  await sleep(900);
}
async function runDemo() {
  const btn = $('#demo-btn'), saved = localStorage.getItem('chanoma'), keep = { ...cfg };
  const script = await fetch('demo-script.json').then((r) => r.json()); // 台本。相手役のセリフと声はここで変えられる
  const me = DEMO.get('me') || script.voices?.me || 'kai', friend = DEMO.get('friend') || script.voices?.friend || 'hashiro';
  let rec = null, screen = null; const marks = [], chunks = [];
  const mark = (kind, text) => { marks.push({ t: rec ? Math.round(performance.now() - rec.t0) / 1000 : 0, kind, text }); };
  try {
    if (S.on) stop();
    await refreshStatus();
    if (!S.caps.zen) throw new Error('ZEN-TTS が用意されていません(npm start で取得されます)');
    btn.disabled = true; btn.textContent = '準備中…';
    Object.assign(cfg, { mode: 'talk', scene: 'chashitsu', tts: 'zen', face: true, wxScene: true, nudge: false, waitEnd: false, aizuchi: false,
      gaze: true, gazeDebug: false, gazeCal: null, lipGate: false, ageEst: !!script.gaze?.age, genderEst: false, dialect: false });
    stopGaze();
    document.body.dataset.scene = cfg.scene; setMode('talk'); S.demo = true; S.history = []; cfg.name = ''; // 呼び名は、デモの中で名乗って覚えてもらう
    player ??= new Player(); await player.ctx.resume();
    note('デモ: 声を読み込んでいます(' + me + ' / ' + friend + ' / ' + cfg.zenVoice + ')');
    await Promise.all([demoVoice(me), demoVoice(friend), loadZen()]);
    screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include' });
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    rec = new MediaRecorder(new MediaStream([...screen.getVideoTracks(), ...player.tap().getAudioTracks()]), { mimeType: mime, videoBitsPerSecond: 8e6, audioBitsPerSecond: 192e3 });
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    document.body.classList.add('demo-rec'); await sleep(600);
    rec.start(1000); rec.t0 = performance.now(); btn.textContent = '収録中…';

    // 1) 話し相手: 実際の天気の茶室で雑談する
    // 目線・在席・年代は、カメラを使わずに台本どおりの値で再現する(動画には「再現」と明記すること)。判定や切り替えは本番と同じ処理を通る
    const sim = { present: true, looking: true, tx: 0.5, ty: 0.42, x: 0.5, y: 0.42, mouth: false };
    gaze.sim = () => {
      if (!sim.present) return { present: false };
      sim.x += (sim.tx - sim.x) * 0.1; sim.y += (sim.ty - sim.y) * 0.1; // 目を移すときは、なめらかに動かす
      const j = () => (Math.random() - 0.5) * 0.012;
      return { present: true, looking: sim.looking, x: 0.5, y: 0.5, px: sim.x + j(), py: sim.y + j(), headX: 0, headY: 0, eyeL: 0, eyeU: 0, ix: 0.5, iy: 0, blink: false, yaw: 0, pitch: 0,
        mouth: sim.mouth ? 0.1 + 0.08 * Math.sin(performance.now() / 90) : 0.03 };
    };
    gaze.simAge = script.gaze?.age || 0;
    demoSay.onStart = (sec) => { mark('voice', sec.toFixed(2)); sim.mouth = true; setTimeout(() => { sim.mouth = false; }, sec * 1000); };
    const turnDone = async () => { await waitFor(() => S.turn, 15000); await waitFor(() => !S.turn && !out.busy(), 120000); await sleep(800); };

    // 1) こちらを10秒見ると、自動で話しはじめる
    mark('scene', 'talk'); mark('gaze-look', '');
    await startGaze();
    if (!await waitFor(() => S.on, 16000)) { mark('fallback', 'auto-start'); await start(); }
    mark('auto-start', ''); await turnDone();
    // 台本の {あいさつ} は、収録する時刻に合わせる
    const hr = new Date().getHours(), hello = hr >= 5 && hr < 10 ? 'おはようございます' : hr < 17 ? 'こんにちは' : 'こんばんは';
    const fill = (t) => String(t).replaceAll('{あいさつ}', hello);
    // 名乗って呼び名を覚えてもらい、そのまま雑談する
    for (const line of script.talk || []) await demoTalk(mark, me, fill(line));

    // 2) 話題の葉を見つめて選ぶ
    // 話題の候補は LLM が作るので、遅い機械では出るまで時間がかかる。出そろうのを待ってから選ぶ
    const leaves = () => $('#topics-leaves').querySelectorAll('.leaf');
    if (!await waitFor(() => leaves().length > 0, 90000)) mark('fallback', 'no-topics');
    const leaf = leaves()[script.gaze?.pickLeaf ?? 0] || leaves()[0];
    if (leaf) {
      const b = leaf.getBoundingClientRect(), n = S.history.length;
      mark('gaze-pick', leaf.textContent.trim());
      sim.tx = (b.left + b.width / 2) / innerWidth; sim.ty = (b.top + b.height / 2) / innerHeight;
      if (await waitFor(() => S.turn || S.history.length > n, 9000)) { mark('picked', ''); sim.tx = 0.5; sim.ty = 0.42; await waitFor(() => !S.turn && !out.busy() && !S.pending.length, 120000); await sleep(900); }
      else { mark('fallback', 'pick'); sim.tx = 0.5; sim.ty = 0.42; }
    }
    for (const line of script.afterPick || []) await demoTalk(mark, me, fill(line));

    // 3) 席を外すと聞き役になり、戻ってこちらを見ると話し相手に戻る
    interrupt(); mark('away', ''); sim.present = false;
    if (await waitFor(() => cfg.mode === 'listen', 40000)) { mark('auto-listen', ''); await sleep(3500); } else mark('fallback', 'away');
    sim.present = true; sim.looking = true; mark('back', '');
    if (await waitFor(() => cfg.mode === 'talk', 16000)) { mark('auto-talk', ''); await turnDone(); } else { mark('fallback', 'back'); setMode('talk'); }

    // 4) 現在地の方言に合わせる: 場所を台本の土地にして、設定を入れた状態で1往復する
    if (script.dialect?.place && script.dialect?.line) {
      interrupt(); Object.assign(cfg, { useGeo: false, place: script.dialect.place, dialect: true });
      mark('dialect', script.dialect.place); await refreshToday().catch(() => {}); await sleep(1200);
      await demoTalk(mark, me, fill(script.dialect.line));
      cfg.dialect = false;
    }

    // 5) 背景: 情景と空模様を切り替えて見せる(ここだけ天気を仮の値にする)
    interrupt();
    for (const [scene, kind, phase, wind] of [['living', 'rain', 'day', 5], ['busstop', 'snow', 'night', 2], ['chashitsu', 'clear', 'dusk', 1], ['busstop', 'storm', 'night', 9]]) {
      mark('wx', scene + ' ' + kind + ' ' + phase);
      document.body.dataset.scene = scene; S.demoWx = { kind, phase, wind }; drawWeather(S.demoWx); await sleep(4500);
    }
    S.demoWx = null; document.body.dataset.scene = 'living'; drawWeather(S.wxNow);

    // 6) 聞き役: つぶやきを声を出さずに聞き、要約と次のネタを出す
    mark('scene', 'listen');
    setMode('listen'); S.heard = []; S.digested = 0; S.summary = ''; await sleep(1500);
    for (const line of script.listen) {
      const v = line.who === 'friend' ? friend : me, t = line.text;
      mark(line.who === 'friend' ? 'friend' : 'user', t); const n = S.heard.length;
      await demoSay(v, t);
      if (!await waitFor(() => S.heard.length > n, 5000)) { mark('fallback', t); hear(t); }
      await sleep(line.pauseAfter || 500); // 間をあけても、AIは口をはさまない
    }
    mark('digest', ''); await runDigest(); await waitFor(() => !S.digesting, 90000);
    mark('digest-shown', ''); await sleep(8000);
    mark('end', '');
  } catch (e) { err('デモ収録: ' + (e.message || e)); }
  // 後片付け: 収録を止めて保存し、設定を元に戻す
  gaze.sim = null; gaze.simAge = 0; demoSay.onStart = null; stopGaze();
  S.demo = false; S.demoWx = null; if (S.on) stop();
  document.body.classList.remove('demo-rec');
  if (rec && rec.state !== 'inactive') { await new Promise((r) => { rec.onstop = r; rec.stop(); }); }
  screen?.getTracks().forEach((t) => t.stop());
  const save = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); };
  if (chunks.length) { save(new Blob(chunks, { type: 'video/webm' }), 'chanoma-demo.webm'); save(new Blob([JSON.stringify({ voices: { me, friend, ai: keep.zenVoice }, marks }, null, 2)], { type: 'application/json' }), 'chanoma-demo.json'); note('デモ: chanoma-demo.webm と chanoma-demo.json を保存しました'); }
  for (const k in cfg) delete cfg[k]; Object.assign(cfg, keep);
  if (saved == null) localStorage.removeItem('chanoma'); else localStorage.setItem('chanoma', saved);
  document.body.dataset.scene = cfg.scene; setMode(cfg.mode); drawWeather(S.wxNow);
  if (cfg.gaze) startGaze(); // ふだんの目線の検出に戻す
  btn.disabled = false; btn.textContent = 'デモを収録する';
}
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
  if (asrEngine() === 'sherpa') jobs.push(sherpaModule());
  if (engine() === 'zen') jobs.push(loadZen());
  if (cfg.gaze) jobs.push(startGaze());
  if (!jobs.length) return;
  note('モデルを先に読み込んでいます…');
  const r = await Promise.allSettled(jobs);
  note(r.every((x) => x.status === 'fulfilled') ? 'モデルの読み込みが済みました。' : '一部のモデルは「話しはじめる」を押したときに読み込みます。');
}
if (cfg.gazeCal && cfg.gazeCal.v !== CAL_V) { cfg.gazeCal = null; localStorage.setItem('chanoma', JSON.stringify(cfg)); } // 以前の方式の位置合わせは使えないので消す
calNote();
setTimeout(() => preload().then(() => gazeDebugDraw()), 800);
