// Fun-ASR-Nano: 手元専用の聞き取り。モデルが大きい(約1GB)ので、別のプロセスで動かす
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { CLOUD, ROOT } from './config.mjs';
import { json, readBody } from './util.mjs';

const NANO_DIR = path.join(ROOT, 'models', 'nano');
const NANO_MODEL = 'sherpa-onnx-funasr-nano-int8-2025-12-30';
const NANO_FILES = ['encoder_adaptor.int8.onnx', 'llm.int8.onnx', 'embedding.int8.onnx', 'Qwen3-0.6B/vocab.json', 'Qwen3-0.6B/merges.txt', 'Qwen3-0.6B/tokenizer.json'];
const nanoReady = () => !CLOUD && fs.existsSync(path.join(NANO_DIR, 'node_modules', 'sherpa-onnx-node', 'package.json'))
  && NANO_FILES.every((f) => fs.existsSync(path.join(NANO_DIR, NANO_MODEL, f)));

const RATE = 16000, MAX_BYTES = RATE * 4 * 60; // 1回に受け取るのは60秒まで
let worker = null; // { proc, ready: Promise, wait: Map, seq }
function startWorker() {
  if (worker) return worker;
  const w = worker = { proc: fork(path.join(ROOT, 'lib', 'nano-worker.mjs'), [NANO_DIR, path.join(NANO_DIR, NANO_MODEL)], { serialization: 'advanced' }), wait: new Map(), seq: 0 };
  w.ready = new Promise((ok, ng) => {
    w.proc.on('message', (m) => {
      if (m.ready) return ok(m.ms);
      const p = w.wait.get(m.id); w.wait.delete(m.id);
      if (m.error) p?.ng(new Error(m.error)); else p?.ok(m);
    });
    const end = (why) => { if (worker === w) worker = null; const e = new Error('Fun-ASR-Nano が止まりました: ' + why); ng(e); for (const p of w.wait.values()) p.ng(e); w.wait.clear(); };
    w.proc.on('error', (e) => end(e.message)); w.proc.on('exit', (code, sig) => end(sig || '終了コード ' + code));
  });
  w.ready.catch(() => {});
  return w;
}
async function transcribe(samples) {
  const w = startWorker(); await w.ready;
  return new Promise((ok, ng) => { const id = ++w.seq; w.wait.set(id, { ok, ng }); w.proc.send({ id, samples }, (e) => { if (e) { w.wait.delete(id); ng(e); } }); });
}
// 音声が無いときに混じる印(/sil)や、中国語の聞き違い(「嗯。」「你好。」)を取り除き、日本語の間の余分な空白を詰める
const JA = '[\\u3040-\\u30ff\\u3400-\\u9fff\\u3001\\u3002]';
function cleanNano(text) {
  const t = String(text || '').replace(/\/sil/g, '').replace(new RegExp(`(?<=${JA})\\s+(?=${JA})`, 'g'), '').trim();
  return /^[呃啊哦、。,.!?\s]*$/.test(t) || (/[嗯你您吗这们说谢没]/.test(t) && !/[\u3040-\u30ff]/.test(t)) ? '' : t; // 日本語では使わない字があり、かなが無ければ中国語の聞き違い
}
// GET /api/asr/nano: モデルを先に読み込む。POST: 16kHz の Float32 を文字にする
async function handleNano(req, res) {
  if (!nanoReady()) return json(res, 404, { error: 'Fun-ASR-Nano が未取得です(npm run vendor:nano)' });
  if (req.method !== 'POST') return json(res, 200, { ok: true, ms: await startWorker().ready });
  const b = await readBody(req);
  if (b.length > MAX_BYTES) return json(res, 413, { error: '音声が長すぎます' });
  if (!b.length || b.length % 4) return json(res, 400, { error: '音声の形式が違います' });
  const r = await transcribe(new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)));
  return json(res, 200, { text: cleanNano(r.text), ms: r.ms });
}

export { NANO_DIR, NANO_FILES, NANO_MODEL, cleanNano, handleNano, nanoReady };
