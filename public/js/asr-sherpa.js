// 聞き取り: sherpa-onnx + ReazonSpeech(ブラウザ内の WASM)
import { RATE, S, err, note } from './core.js';
import { chip } from './view.js';
import { onUserSpeechStart, onUserSpeechStop, onUserUtterance } from './asr-events.js';
import { resample } from './mic.js';
import { nanoDecode } from './asr-nano.js';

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
  if (S.asrMode === 'nano') nanoDecode(copy, sherpaText); else sherpaText(copy);
}
function sherpaText(copy) {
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

export { sherpaFeed, sherpaModule, startSherpa };
