// sherpa-onnx(WASM)+ ReazonSpeech(日本語 Zipformer)を public/vendor/sherpa-ja/ に用意する。
//   npm run vendor:sherpa
// どちらも GitHub の公式リリースから取る(ログイン不要。sherpa-onnx も ReazonSpeech のモデルも Apache 2.0)。
//   1. sherpa-onnx の WASM 実行ファイル一式(発話検出つき音声認識のビルド。約52MB)
//   2. ReazonSpeech の日本語モデル(約713MB の tar.bz2。使うのは int8 版の約170MB)
// 実行ファイルに同梱の英語モデルを日本語モデルに入れ替えて、.data と読み込み表を作り直す。
// ダウンロードは .cache/sherpa/ に残すので、やり直しは速い。大きいので npm start では自動実行しない。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const VER = process.env.SHERPA_VERSION || '2.0.4';
const RT = `sherpa-onnx-wasm-${VER}-vad-asr-whisper-tiny-en-silero-vad`;
const MODEL = 'sherpa-onnx-zipformer-ja-reazonspeech-2024-08-01';
const REL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(root, '.cache', 'sherpa');
const dst = path.join(root, 'public', 'vendor', 'sherpa-ja');
const MAIN = 'sherpa-onnx-wasm-main-vad-asr';
// モデル内のファイル → アプリが探す名前
const MODEL_FILES = [
  ['tokens.txt', 'tokens.txt'],
  ['encoder-epoch-99-avg-1.int8.onnx', 'transducer-encoder.onnx'],
  ['decoder-epoch-99-avg-1.onnx', 'transducer-decoder.onnx'],
  ['joiner-epoch-99-avg-1.int8.onnx', 'transducer-joiner.onnx'],
];

async function download(url, out) {
  if (fs.existsSync(out)) return console.log(`[sherpa] あり  ${path.basename(out)}`);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${url} を取得できません(${r.status})`);
  const total = Number(r.headers.get('content-length')) || 0;
  console.log(`[sherpa] 取得 ${path.basename(out)}${total ? ` (${(total / 1e6).toFixed(0)}MB)` : ''}…`);
  let got = 0, last = 0;
  const src = Readable.fromWeb(r.body);
  src.on('data', (c) => { got += c.length; const p = total ? Math.floor(got / total * 10) : 0; if (p > last) { last = p; process.stdout.write(`  ${p * 10}%`); } });
  await pipeline(src, fs.createWriteStream(out + '.part'));
  if (last) process.stdout.write('\n');
  fs.renameSync(out + '.part', out);
}

try {
  fs.mkdirSync(cache, { recursive: true });
  const rtTar = path.join(cache, RT + '.tar.bz2'), modelTar = path.join(cache, MODEL + '.tar.bz2');
  await download(`${REL}v${VER}/${RT}.tar.bz2`, rtTar);
  await download(`${REL}asr-models/${MODEL}.tar.bz2`, modelTar);

  console.log('[sherpa] 展開しています…');
  const rtDir = path.join(cache, RT), modelDir = path.join(cache, MODEL);
  if (!fs.existsSync(path.join(rtDir, MAIN + '.js'))) execFileSync('tar', ['-xjf', rtTar, '-C', cache], { stdio: 'inherit' });
  if (!MODEL_FILES.every(([f]) => fs.existsSync(path.join(modelDir, f)))) {
    execFileSync('tar', ['-xjf', modelTar, '-C', cache, ...MODEL_FILES.map(([f]) => `${MODEL}/${f}`)], { stdio: 'inherit' });
  }

  // 実行ファイルの読み込み表から、同梱の発話検出モデル(silero_vad.onnx)の位置を調べる
  const js = fs.readFileSync(path.join(rtDir, MAIN + '.js'), 'utf8');
  const m = /loadPackage\(\{files:(\[.*?\]),remote_package_size:(\d+)\}\)/.exec(js);
  if (!m) throw new Error('実行ファイルの読み込み表が想定と違います(sherpa-onnx の版が変わった可能性があります)');
  const table = JSON.parse(m[1].replace(/(\{|,)(filename|start|end):/g, '$1"$2":'));
  const vad = table.find((f) => /vad\.onnx$/.test(f.filename));
  if (!vad) throw new Error('実行ファイルに発話検出モデルが見つかりません');
  const fd = fs.openSync(path.join(rtDir, MAIN + '.data'), 'r');
  const vadBuf = Buffer.alloc(vad.end - vad.start);
  fs.readSync(fd, vadBuf, 0, vadBuf.length, vad.start); fs.closeSync(fd);

  // 日本語モデルで .data と読み込み表を作り直す
  console.log('[sherpa] 日本語モデルを組み込んでいます…');
  fs.rmSync(dst, { recursive: true, force: true }); fs.mkdirSync(dst, { recursive: true });
  const out = fs.openSync(path.join(dst, MAIN + '.data'), 'w');
  const files = []; let pos = 0;
  const add = (name, buf) => { fs.writeSync(out, buf); files.push({ filename: '/' + name, start: pos, end: pos + buf.length }); pos += buf.length; };
  add(vad.filename.slice(1), vadBuf);
  for (const [src, name] of MODEL_FILES) add(name, fs.readFileSync(path.join(modelDir, src)));
  fs.closeSync(out);
  const newTable = `loadPackage({files:${JSON.stringify(files).replace(/"(filename|start|end)":/g, '$1:')},remote_package_size:${pos}})`;
  fs.writeFileSync(path.join(dst, MAIN + '.js'), js.replace(m[0], newTable));
  for (const f of [MAIN + '.wasm', 'sherpa-onnx-asr.js', 'sherpa-onnx-vad.js', 'sherpa-onnx-online-stream.js']) {
    if (fs.existsSync(path.join(rtDir, f))) fs.copyFileSync(path.join(rtDir, f), path.join(dst, f));
  }
  console.log(`[sherpa] public/vendor/sherpa-ja を用意しました(モデル ${(pos / 1e6).toFixed(0)}MB)。設定の「聞き取りの方式」で sherpa-onnx を選べます。`);
} catch (e) { console.error('[sherpa] ' + (e.message || e)); process.exit(1); }
