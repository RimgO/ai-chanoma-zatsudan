// 茶の間 — ブラウザ側。常時聞き取り + 割り込み + 逐次合成で全二重のふるまいを作る。
const $ = (s) => document.querySelector(s);
const RATE = 24000; // speech.cpp の realtime が受け付けるサンプルレート
const GREET = '(会話が始まりました。時間帯に合ったあいさつから、短く声をかけてください)';
const NUDGE = '(しばらく沈黙が続いています。押しつけにならないよう、軽い話題を一つだけ振ってください)';
const AIZUCHI = /^((うん|はい|ええ|へえ|へ|ほう|ほ|ふーん|ふうん|ふ|そう|そうか|そっか|そうなんだ|そうですね|そうですか|なるほど|あ|ああ|お|おお|まじ|たしかに|確かに|ですね|ね)[ー〜っん]*)+$/;

const JOIN = (sum, recent) => `(あなたはここまで声を出さずに場の会話を聞いていました。要約: ${sum || 'なし'} / 直近の発言: ${recent || 'なし'} / これを踏まえて、会話に加わる一言を短くかけてください)`;
const EMO = { 明るく: { happy: 60, neutral: 40 }, 穏やかに: { neutral: 100 }, しんみり: { sad: 50, neutral: 50 }, すまなそうに: { apologetic: 60, neutral: 40 } };
const cfg = Object.assign({ mode: 'talk', asr: 'auto', moonArch: 'small', tts: 'auto', zenVoice: 'marine', name: '', gen: '', place: '', voice: 'ono_anna', model: '', nudge: true, aizuchi: false },
  JSON.parse(localStorage.getItem('chanoma') || '{}'));
const S = {
  on: false, state: 'idle', caps: { asr: null, tts: null, vad: null, zen: false, moon: false }, asrMode: 'off',
  history: [], turn: null, userSpeaking: false, held: false, pending: [], partial: '',
  heard: [], digested: 0, summary: '', digestAt: 0, digesting: false,
  nudges: 0, interrupts: 0, justInterrupted: false, latency: null, aiDoneAt: 0, wsRetry: 0,
};
let player = null, mic = null, clips = [];

// ---------- 表示 ----------
const LABEL = { idle: 'お休み中', listening: '聞いています', thinking: '考え中', speaking: '話しています', held: 'どうぞ' };
function setState(s) {
  S.state = s;
  $('#orb').dataset.s = s;
  $('#state').textContent = cfg.mode === 'listen' && s === 'listening' ? '傾聴中' : LABEL[s];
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
  if (cfg.tts === 'moonshine') return S.caps.moon ? 'moonshine' : 'browser';
  if (cfg.tts === 'browser') return 'browser';
  return S.caps.tts ? 'speech' : S.caps.zen ? 'zen' : S.caps.moon ? 'moonshine' : 'browser';
}
function asrEngine() {
  if (cfg.asr === 'speech') return S.caps.asr ? 'speech' : 'off';
  if (cfg.asr === 'moonshine') return S.caps.moon ? 'moonshine' : 'off';
  return S.caps.asr ? 'speech' : S.caps.moon ? 'moonshine' : 'off';
}
const moonModule = () => import('./vendor/moonshine/dist/index.js');

// Moonshine の声: 再生は Moonshine 側が行う(一時停止と打ち切りは効く。音量を下げる操作は効かない)
let moonTts = null, moonTtsInst = null;
function loadMoonTts() {
  if (moonTts) return moonTts;
  note('Moonshine の声を読み込んでいます。初回はモデルを受け取ります。');
  const ready = moonModule().then(async (m) => { const t = new m.TextToSpeech().language('ja_jp').audioContext(player.ctx); await t.load(); return t; });
  ready.then((t) => { moonTtsInst = t; note('Moonshine の声の準備ができました'); },
    (e) => { err('Moonshine の声を読み込めません: ' + (e.message || e)); moonTts = null; S.caps.moonTtsFailed = true; refreshStatus(); });
  return (moonTts = ready);
}
async function moonSentence(turn, s) {
  const sig = turn.abort.signal, tts = await loadMoonTts();
  if (sig.aborted) return;
  s.started = true; s.startAt = 0;
  if (!S.held && !S.userSpeaking) setState('speaking');
  await Promise.race([tts.say(s.text), new Promise((ok) => sig.addEventListener('abort', () => { tts.stop(); ok(); }, { once: true }))]);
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
  if (eng === 'moonshine') return moonSentence(turn, s).catch((e) => { if (!sig.aborted) return browserSpeak(turn, s); });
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
  busy: () => player?.busy || window.speechSynthesis?.speaking || !!moonTtsInst?.isTalking,
  pause: () => { player?.pause(); window.speechSynthesis?.pause(); },
  resume: () => { player?.resume(); window.speechSynthesis?.resume(); },
  stop: () => { player?.stop(); window.speechSynthesis?.cancel(); try { moonTtsInst?.stop(); } catch {} },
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
  clearTimeout(S.nudgeTimer);
  const mood = { latencySec: S.latency, lastChars: userText ? userText.length : null, interrupts: S.interrupts,
    justInterrupted: S.justInterrupted, silent: !!opt.nudge };
  S.justInterrupted = false; S.latency = null;
  S.history.push({ role: 'user', content: userText || opt.hidden || (opt.greet ? GREET : NUDGE) });
  const turn = S.turn = { abort: new AbortController(), sentences: [], text: '', chain: Promise.resolve(), el: null };
  const wantTag = engine() === 'zen'; // ZEN-TTS のときは返事の先頭に声の調子の印を付けてもらう
  let head = wantTag ? '' : null;
  setState('thinking');
  const t0 = performance.now(); let first = 0;
  try {
    const r = await fetch('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: turn.abort.signal,
      body: JSON.stringify({ messages: S.history, profile: { name: cfg.name, gen: cfg.gen, place: cfg.place }, mood, model: cfg.model, emotionTag: wantTag }),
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
    armNudge();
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
  clearTimeout(S.holdTimer); clearTimeout(S.aizuchiTimer);
  if (S.turn) S.resumeTimer = setTimeout(resumeAi, 5000); // 文字起こしが届かなければ続きを話す
  if (S.pending.length) S.commitTimer = setTimeout(commitPending, 1500);
}
function onUserPartial(delta) { S.partial += delta; caption('you', S.partial, true); }
function onUserUtterance(raw) {
  const text = (raw || '').trim(); S.partial = '';
  if (cfg.mode === 'listen') { if (text) hear(text); return; }
  if (!text) { resumeAi(); if (S.pending.length) S.commitTimer = setTimeout(commitPending, 500); return; }
  if (S.turn && AIZUCHI.test(text.replace(/[\u3001\u3002\uFF01\uFF1F!?\s]/g, ''))) { note('相づち「' + text + '」'); resumeAi(); return; }
  if (S.turn) { interrupt(); S.interrupts++; S.justInterrupted = true; }
  S.nudges = 0; S.pending.push(text);
  caption('you', S.pending.join(' '));
  clearTimeout(S.commitTimer);
  S.commitTimer = setTimeout(commitPending, 500); // 息継ぎで区切れた発話をまとめる
}
function commitPending() {
  if (S.userSpeaking || !S.pending.length) return;
  const text = S.pending.splice(0).join(' ');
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
  node.port.onmessage = (e) => onMicFrame(ctx.sampleRate === RATE ? e.data : resample(e.data, ctx.sampleRate));
  mic = { stream, ctx };
}
function resample(f, from) {
  const n = Math.round(f.length * RATE / from), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = i * from / RATE, a = Math.floor(p), b = Math.min(a + 1, f.length - 1); o[i] = f[a] + (f[b] - f[a]) * (p - a); }
  return o;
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

// ---------- 聞き取り C: Moonshine(ブラウザ内。マイクの取り込みと発話の区切りも Moonshine が行う) ----------
async function startMoonshine() {
  note('Moonshine(' + cfg.moonArch + ')を読み込んでいます。初回はモデルを受け取ります。');
  const m = await moonModule();
  const legacy = cfg.moonArch === 'base'; // 旧モデル(非ストリーミング・非商用ライセンス)
  const arch = legacy ? m.ModelArch.Base : cfg.moonArch === 'tiny' ? m.ModelArch.TinyStreaming : m.ModelArch.SmallStreaming;
  const make = () => new m.MicTranscriber().language('ja').modelArch(arch)
    .audioConstraints({ echoCancellation: true, noiseSuppression: true, autoGainControl: true })
    .addListener({
      onLineStarted: () => onUserSpeechStart(),
      onLineTextChanged: (e) => { S.partial = e.line.text || ''; if (S.partial) caption('you', S.partial, true); },
      onLineCompleted: (e) => { onUserSpeechStop(); onUserUtterance(e.line.text); },
      onError: (e) => err('聞き取り(Moonshine): ' + (e.error?.message || e.error || e)),
    });
  let mic = make();
  try { await mic.load(); } catch (e) {
    if (legacy) throw e;
    // npm 配布版(0.1.6)の WASM は日本語ストリーミングをモデル一覧に持たない。配布元のモデル置き場を直接指定して読み込む。
    note('Moonshine のモデル一覧に日本語ストリーミングがないため、配布元から直接読み込みます。');
    try { mic.close(); } catch {}
    const base = `https://download.moonshine.ai/model/${cfg.moonArch === 'tiny' ? 'tiny' : 'small'}-streaming-ja/quantized_26_08_23/`;
    const single = await fetch(base + 'frontend.ort', { method: 'HEAD' }).then((r) => r.ok, () => false);
    const names = ['encoder.ort', 'adapter.ort', 'cross_kv.ort', 'decoder_kv.ort', 'streaming_config.json', 'tokenizer.bin',
      ...(single ? ['frontend.ort'] : ['frontend.model.ort', 'frontend.weights.ort'])];
    let t;
    try {
      t = await m.Transcriber.loadFromUrls(Object.fromEntries(names.map((n) => [n, base + n])),
        { modelArch: arch, options: { max_tokens_per_second: '13' } });
    } catch (e2) {
      throw new Error('配布版の Moonshine(npm 0.1.6)は日本語ストリーミングモデルを読み込めません(' + (e2.message || e2) + '、frontend は' + (single ? '単一' : '分割') +
        '形式)。設定の「Moonshine の大きさ」で Base(旧モデル)を選ぶと動く見込みです。旧モデルは非商用ライセンスです。');
    }
    mic = make().useTranscriber(t);
  }
  await mic.start();
  if (!S.on) { await mic.stop(); mic.close(); return; }
  S.moonMic = mic; S.asrMode = 'moonshine';
  chip('#c-asr', true, '聞き取り: Moonshine ' + cfg.moonArch + ' (常時)');
  note('Moonshine の準備ができました');
}

// ---------- 聞き取り B: ブラウザ側で発話を切り出して HTTP で認識(代替経路) ----------
const vad = { floor: 0.004, on: false, hot: 0, cold: 0, pre: [], chunks: [], voiced: 0 };
function useHttpAsr(why) {
  S.asrMode = 'http';
  chip('#c-asr', true, '聞き取り: ' + S.caps.asr + ' (発話ごと)');
  note(`聞き取りを発話ごとの方式に切り替えました(${why})`);
}
function clientVad(i16, rms) {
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
      body: JSON.stringify({ lines, prevSummary: S.summary, profile: { gen: cfg.gen, place: cfg.place }, model: cfg.model }) });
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
  if (!S.on) { $('#toggle').textContent = mode === 'listen' ? '聞きはじめる' : '話しはじめる'; $('#caption').className = 'caption'; $('#caption').textContent = mode === 'listen' ? '「聞きはじめる」を押すと、声を出さずに会話を聞き取ります。' : '「話しはじめる」を押すと、こちらから声をかけます。'; }
  $('#text').placeholder = mode === 'listen' ? '聞き取りの代わりに文字で入れる' : '文字で話しかける(マイクなしでも使えます)';
  if (initial || was === mode) return;
  if (mode === 'listen') { // 話の途中でも黙る
    for (const t of ['nudgeTimer', 'commitTimer', 'resumeTimer', 'holdTimer', 'aizuchiTimer']) clearTimeout(S[t]);
    interrupt(); S.pending = []; setState(S.on ? 'listening' : 'idle');
    note('聞き役に切り替えました。声は出しません。');
  } else {
    clearTimeout(S.digestTimer); setState(S.state);
    note('話し相手に切り替えました。');
    const recent = S.heard.slice(S.digested).slice(-6).join(' / ');
    if (S.on && (S.summary || recent)) startTurn(null, { hidden: JOIN(S.summary, recent) }); // 聞いていた内容を踏まえて会話に加わる
    else armNudge();
  }
}
$('#m-talk').onclick = () => setMode('talk');
$('#m-listen').onclick = () => setMode('listen');
$('#dg-refresh').onclick = runDigest;

// ---------- 起動・設定 ----------
async function refreshStatus() {
  try {
    const st = await (await fetch('/api/status')).json();
    S.caps = { asr: st.speech.asr, tts: st.speech.tts, vad: st.speech.vad, zen: !!st.zen, moon: !!st.moonshine && self.crossOriginIsolated && !S.caps.moonTtsFailed, moonTtsFailed: S.caps.moonTtsFailed };
    const ae = asrEngine();
    if (!S.on) chip('#c-asr', ae !== 'off', ae === 'speech' ? '聞き取り: ' + st.speech.asr : ae === 'moonshine' ? '聞き取り: Moonshine ' + cfg.moonArch : '聞き取り: なし(文字入力のみ)');
    const eng = engine();
    chip('#c-tts', eng !== 'browser', eng === 'speech' ? '声: ' + st.speech.tts : eng === 'zen' ? '声: ZEN-TTS (' + cfg.zenVoice + ')' : eng === 'moonshine' ? '声: Moonshine' : '声: ブラウザ内蔵で代替');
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
async function refreshToday() {
  try {
    const c = await (await fetch('/api/context?place=' + encodeURIComponent(cfg.place))).json();
    const w = c.weather;
    $('#today').textContent = `${c.date}(${c.wareki})` + (w ? ` ・ ${w.place} ${w.now.sky} ${w.now.temp}℃` : '');
  } catch {}
}
async function start() {
  player ??= new Player(); await player.ctx.resume();
  await refreshStatus();
  S.on = true; $('#toggle').textContent = '終わる';
  if (engine() === 'zen' && cfg.mode === 'talk') loadZen();
  if (engine() === 'moonshine' && cfg.mode === 'talk') loadMoonTts().catch(() => {});
  try { if (asrEngine() === 'moonshine') await startMoonshine(); else { await startMic(); connectAsr(); } }
  catch (e) { chip('#c-asr', false, '聞き取り: 使えません(文字入力のみ)'); note('聞き取りを始められません: ' + (e.message || e)); }
  if (cfg.aizuchi) loadClips();
  if (cfg.mode === 'talk') startTurn(null, { greet: true }); else setState('listening');
}
function stop() {
  S.on = false; $('#toggle').textContent = cfg.mode === 'listen' ? '聞きはじめる' : '話しはじめる';
  for (const t of ['nudgeTimer', 'commitTimer', 'resumeTimer', 'holdTimer', 'aizuchiTimer']) clearTimeout(S[t]);
  if (cfg.mode === 'listen' && S.heard.length > S.digested) runDigest();
  interrupt(); S.asrMode = 'off'; S.ws?.close(); S.pending = []; S.userSpeaking = false;
  mic?.stream.getTracks().forEach((t) => t.stop()); mic?.ctx.close(); mic = null;
  if (S.moonMic) { const mm = S.moonMic; S.moonMic = null; Promise.resolve(mm.stop()).catch(() => {}).then(() => mm.close()); }
  setState('idle'); refreshStatus();
}
$('#toggle').onclick = () => (S.on ? stop() : start());
$('#textform').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('#text').value.trim(); if (!text) return;
  $('#text').value = '';
  if (cfg.mode === 'listen') return hear(text);
  player ??= new Player(); await player.ctx.resume();
  if (S.turn) { S.interrupts++; S.justInterrupted = true; }
  S.nudges = 0; log('you', text); caption('you', text);
  startTurn(text);
};
for (const [id, key] of [['#f-asr', 'asr'], ['#f-moon', 'moonArch'], ['#f-tts', 'tts'], ['#f-zen', 'zenVoice'], ['#f-name', 'name'], ['#f-gen', 'gen'], ['#f-place', 'place'], ['#f-voice', 'voice'], ['#f-model', 'model'], ['#f-nudge', 'nudge'], ['#f-aizuchi', 'aizuchi']]) {
  const el = $(id), isCheck = el.type === 'checkbox';
  if (isCheck) el.checked = cfg[key]; else if (key !== 'model') el.value = cfg[key];
  el.onchange = () => {
    cfg[key] = isCheck ? el.checked : el.value.trim();
    localStorage.setItem('chanoma', JSON.stringify(cfg));
    if (key === 'place') refreshToday();
    if (key === 'model' || key === 'tts' || key === 'zenVoice') refreshStatus();
    if (key === 'model') warmLlm();
    if (key === 'asr' || key === 'moonArch') { if (S.on) note('聞き取りの方式は、いったん「終わる」を押してから始め直すと切り替わります。'); else refreshStatus(); }
    if (key === 'aizuchi' && cfg.aizuchi && S.on) loadClips();
  };
}
setMode(cfg.mode, true);
refreshStatus().then(warmLlm); refreshToday();
