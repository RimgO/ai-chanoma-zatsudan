// マイク: 音を取り込み、選ばれた聞き取りの方式へ渡す
import { $, RATE, S, cfg } from './core.js';
import { clientVad } from './asr-speech.js';
import { sherpaFeed } from './asr-sherpa.js';
import { gaze } from './gaze-read.js';

let mic = null;
function stopMic() { mic?.stream.getTracks().forEach((t) => t.stop()); mic?.ctx.close(); mic = null; }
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
// 口が動いていないあいだは聞き取らない(既定でオン)。カメラで顔が見えていて口が止まっていれば、マイクの音の代わりに無音を渡す。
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
  else if (S.asrMode === 'sherpa' || S.asrMode === 'nano') sherpaFeed(f32);
}

export { onMicFrame, resample, startMic, stopMic };
