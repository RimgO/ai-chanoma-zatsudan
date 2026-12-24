// 聞き取り: speech.cpp(realtime の WebSocket と、代わりの HTTP)
import { RATE, S, err, note, waitSpeech } from './core.js';
import { chip } from './view.js';
import { onUserPartial, onUserSpeechStart, onUserSpeechStop, onUserUtterance } from './asr-events.js';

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

export { clientVad, connectAsr };
