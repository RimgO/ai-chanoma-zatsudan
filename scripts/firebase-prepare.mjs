// Firebase へ載せる前の準備: server.mjs を functions/ へ写し、Hosting に載せる部品がそろっているか確かめる。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.copyFileSync(path.join(root, 'server.mjs'), path.join(root, 'functions', 'server.mjs'));
for (const d of ['lib', 'dialects']) fs.rmSync(path.join(root, 'functions', d), { recursive: true, force: true });
fs.cpSync(path.join(root, 'lib'), path.join(root, 'functions', 'lib'), { recursive: true });
if (fs.existsSync(path.join(root, 'dialects'))) fs.cpSync(path.join(root, 'dialects'), path.join(root, 'functions', 'dialects'), { recursive: true });
console.log('[firebase] functions/ に server.mjs・lib/・dialects/ を写しました');
const need = [
  ['聞き取り(sherpa-onnx)', 'public/vendor/sherpa-ja/sherpa-onnx-wasm-main-vad-asr.data', 'npm run vendor:sherpa'],
  ['声(ZEN-TTS)', 'public/vendor/zen-tts/dist/index.js', 'npm run vendor'],
  ['目線(MediaPipe)', 'public/vendor/mediapipe/face_landmarker.task', 'npm run vendor'],
  ['目線の位置(BullsEye)', 'public/vendor/bullseye/sdk/index.js', 'npm run vendor'],
  ['年代の推定(face-api)', 'public/vendor/face-api/model/age_gender_model.bin', 'npm run vendor'],
];
let missing = 0;
for (const [name, file, how] of need) {
  if (fs.existsSync(path.join(root, file))) continue;
  missing++; console.warn(`[firebase] ${name} がありません(${file})。先に \`${how}\` を実行してください。無いまま載せると、その機能は公開先で使えません。`);
}
if (!missing) console.log('[firebase] 載せる部品はそろっています');
