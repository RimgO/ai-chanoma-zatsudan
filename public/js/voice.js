// 声と聞き取りの方式選び、文ごとの音声合成(speech.cpp / ZEN-TTS / ブラウザ内蔵)
import { $, RATE, S, cfg, err, note } from './core.js';
import { chip, setState } from './view.js';
import { concat, pcmToF32, player } from './audio.js';

const EMO = { 明るく: { happy: 60, neutral: 40 }, 穏やかに: { neutral: 100 }, しんみり: { sad: 50, neutral: 50 }, すまなそうに: { apologetic: 60, neutral: 40 } };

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
  if (cfg.asr === 'nano' && S.caps.nano && S.caps.sherpa) return 'nano'; // 発話の区切りに sherpa-onnx も使う
  return S.caps.sherpa ? 'sherpa' : S.caps.asr ? 'speech' : 'off'; // 自動: sherpa-onnx を優先し、無ければ speech.cpp
}
let zen = null; // { voice, ready: Promise<ZenTts> }
function loadZen() {
  if (zen?.voice === cfg.zenVoice) return zen.ready;
  zen?.ready.then((t) => t.destroy()).catch(() => {});
  const voice = cfg.zenVoice;
  note('ZEN-TTS の声(' + voice + ')を読み込んでいます。初回は40MBほど受け取ります。');
  const ready = import('../vendor/zen-tts/dist/index.js').then((m) =>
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

export { EMO, asrEngine, engine, loadZen, out, ttsRequest, ttsSentence };
