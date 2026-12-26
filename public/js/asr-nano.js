// 聞き取り: Fun-ASR-Nano(手元専用)。発話の区切りは sherpa-onnx がブラウザ内で見つけ、文字にする部分だけを手元のサーバーに頼む
import { S, note } from './core.js';
import { chip } from './view.js';
import { onUserUtterance } from './asr-events.js';

async function loadNano() { // モデルの読み込みを待つ
  const r = await fetch('/api/asr/nano'), d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.status);
}
async function startNano() { // sherpa-onnx の準備ができたあとに呼ぶ。だめなら ReazonSpeech のまま続ける
  note('Fun-ASR-Nano を読み込んでいます(約1GB)…');
  try { await loadNano(); } catch (e) { note(`Fun-ASR-Nano を使えないため、ReazonSpeech で聞き取ります: ${e.message || e}`); return; }
  if (!S.on || S.asrMode !== 'sherpa') return; // 読み込んでいる間に終わった
  S.asrMode = 'nano';
  chip('#c-asr', true, '聞き取り: Fun-ASR-Nano (手元のPC)');
  note('Fun-ASR-Nano の準備ができました');
}
let queue = Promise.resolve();
function nanoDecode(samples, fallback) { // 話した順に文字にする。失敗したら、その発話はブラウザ内の ReazonSpeech で文字にする
  S.asrBusy++;
  queue = queue.then(async () => {
    let text = null;
    try {
      const r = await fetch('/api/asr/nano', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: samples });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || r.status);
      text = d.text; console.debug(`[nano] ${(samples.length / 16000).toFixed(1)}秒の発話を ${d.ms}ms で認識`);
    } catch (e) { note('Fun-ASR-Nano で聞き取れなかったため、この発話は ReazonSpeech で文字にします: ' + (e.message || e)); }
    S.asrBusy--;
    if (!S.on) return;
    if (text == null) fallback(samples); else onUserUtterance(text);
  }).catch((e) => console.error(e));
}

export { loadNano, nanoDecode, startNano };
