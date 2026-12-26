// Fun-ASR-Nano を動かす別プロセス(lib/nano.mjs から起動する)。1つずつ順番に文字にする
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const [dir, model] = process.argv.slice(2);
const IDLE_MS = 30 * 60e3; // 30分使わなければ終わって、メモリ(約1.8GB)を返す。次に使うときに読み込み直す
const { OfflineRecognizer } = createRequire(path.join(dir, 'package.json'))('sherpa-onnx-node');
const f = (n) => path.join(model, n), t0 = Date.now();
const recognizer = new OfflineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    funasrNano: { encoderAdaptor: f('encoder_adaptor.int8.onnx'), llm: f('llm.int8.onnx'), embedding: f('embedding.int8.onnx'), tokenizer: f('Qwen3-0.6B'),
      systemPrompt: 'You are a helpful assistant.', userPrompt: '语音转写:', maxNewTokens: 512, temperature: 1e-6, topP: 0.8, seed: 42, language: '日文', itn: 1, hotwords: '' },
    tokens: '', numThreads: Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2))), provider: 'cpu', debug: 0,
  },
});
let idle; const touch = () => { clearTimeout(idle); idle = setTimeout(() => process.exit(0), IDLE_MS); };
process.on('disconnect', () => process.exit(0)); // 本体が終わったら一緒に終わる
process.on('message', ({ id, samples }) => {
  touch();
  try {
    const t = Date.now(), stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: 16000, samples });
    recognizer.decode(stream);
    process.send({ id, text: recognizer.getResult(stream).text, ms: Date.now() - t });
  } catch (e) { process.send({ id, error: String(e.message || e) }); }
});
touch();
process.send({ ready: true, ms: Date.now() - t0 });
