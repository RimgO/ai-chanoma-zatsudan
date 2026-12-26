// ブラウザ内で動く音声エンジンの実行ファイルを public/vendor/ へ用意する(改変なし)。
//   npm run vendor            … 取り直す
//   npm start(prestart)      … まだ無いものだけ用意する
// - ZEN-TTS(声): 再配布禁止のためこのリポジトリには含めない。npm 12 は git 依存を既定で拒否するので、
//   npm の依存にはせず、ここで配布元のタグを git clone してビルド(tsc)する。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ZEN_TAG = 'v1.4.0';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'public', 'vendor');
const onlyMissing = process.argv.includes('--if-missing');
const skip = (f) => !/\.(d\.ts|map|c|h)$/.test(f);
const ready = (name) => fs.existsSync(path.join(vendorDir, name, 'dist', 'index.js'));
function copy(src, name, parts) {
  const dst = path.join(vendorDir, name);
  fs.rmSync(dst, { recursive: true, force: true });
  for (const part of parts) if (fs.existsSync(path.join(src, part))) fs.cpSync(path.join(src, part), path.join(dst, part), { recursive: true, filter: skip });
  console.log(`[vendor] public/vendor/${name} を用意しました`);
}

// MediaPipe Face Landmarker(目線と在席の検出): Apache 2.0。実行ファイルは npm から写し、モデル(約4MB)は BullsEye のパッケージから写す(無ければ配布元から取得する)。
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
async function mediapipe() {
  const dst = path.join(vendorDir, 'mediapipe'), model = path.join(dst, 'face_landmarker.task');
  const src = path.join(root, 'node_modules', '@mediapipe', 'tasks-vision'), mark = path.join(dst, 'version.txt');
  if (!fs.existsSync(src)) return console.warn('[vendor] MediaPipe: 先に `npm install` を実行してください。');
  const ver = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).version; // 0.10.35 に固定している。1.x は使用状況の統計を Google へ送るため使わない
  if (onlyMissing && fs.existsSync(model) && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === ver) return; // 版が変わったら写し直す
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(src, 'vision_bundle.mjs'), path.join(dst, 'vision_bundle.mjs'));
  fs.cpSync(path.join(src, 'wasm'), path.join(dst, 'wasm'), { recursive: true, filter: (f) => !/mask_tracker/.test(f) });
  try {
    const bundled = path.join(root, 'node_modules', '@bigspinai', 'bullseye', 'models', 'landmarker'); // BullsEye に同じモデルが入っている
    if (!fs.existsSync(model) && fs.existsSync(bundled)) fs.copyFileSync(bundled, model);
    if (!fs.existsSync(model)) {
      const r = await fetch(FACE_MODEL); if (!r.ok) throw new Error('HTTP ' + r.status);
      fs.writeFileSync(model, Buffer.from(await r.arrayBuffer()));
    }
    fs.writeFileSync(mark, ver);
    console.log('[vendor] public/vendor/mediapipe を用意しました');
  } catch (e) { console.warn(`[vendor] MediaPipe のモデルを取得できませんでした(${e.message})。目線の検出は使えません。`); }
}

function zenTts() {
  if (onlyMissing && ready('zen-tts')) return;
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!fs.existsSync(tsc)) return console.warn('[vendor] ZEN-TTS: 先に `npm install` を実行してください(ビルドに typescript を使います)。');
  const src = path.join(root, '.cache', `zen-tts-${ZEN_TAG}`);
  try {
    if (!fs.existsSync(path.join(src, 'package.json'))) {
      fs.rmSync(src, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(src), { recursive: true });
      console.log(`[vendor] ZEN-TTS ${ZEN_TAG} を取得しています…`);
      execFileSync('git', ['clone', '--depth', '1', '--branch', ZEN_TAG, 'https://github.com/zenryokukikai/zen-tts.git', src], { stdio: 'inherit' });
    }
    if (!fs.existsSync(path.join(src, 'dist', 'index.js'))) {
      console.log('[vendor] ZEN-TTS をビルドしています…');
      execFileSync(process.execPath, [tsc, '-p', path.join(src, 'tsconfig.json')], { stdio: 'inherit' });
    }
    copy(src, 'zen-tts', ['dist', 'cpu', path.join('models', 'g2p'), 'LICENSE.md']);
  } catch (e) {
    console.warn('[vendor] ZEN-TTS を用意できませんでした(なくても他の方式で動きます): ' + (e.message || e));
  }
}

zenTts();
await mediapipe();
// face-api(年代・性別の推定): MIT。実行ファイルとモデルを npm のパッケージから写す。
(function faceApi() {
  const src = path.join(root, 'node_modules', '@vladmandic', 'face-api'), dst = path.join(vendorDir, 'face-api');
  if (onlyMissing && fs.existsSync(path.join(dst, 'model', 'age_gender_model.bin'))) return;
  if (!fs.existsSync(src)) return console.warn('[vendor] face-api: 先に `npm install` を実行してください。');
  fs.mkdirSync(path.join(dst, 'model'), { recursive: true });
  fs.copyFileSync(path.join(src, 'dist', 'face-api.esm.js'), path.join(dst, 'face-api.esm.js'));
  for (const f of fs.readdirSync(path.join(src, 'model'))) if (/^(age_gender_model|tiny_face_detector_model)/.test(f)) fs.copyFileSync(path.join(src, 'model', f), path.join(dst, 'model', f));
  console.log('[vendor] public/vendor/face-api を用意しました');
})();
// BullsEye(目線の位置): MIT。実行ファイルとモデル(約60MB)を npm のパッケージから書き出す。
(function bullseye() {
  const src = path.join(root, 'node_modules', '@bigspinai', 'bullseye'), dst = path.join(vendorDir, 'bullseye'), mark = path.join(dst, 'version.txt');
  if (!fs.existsSync(src)) return console.warn('[vendor] BullsEye: 先に `npm install` を実行してください。');
  const ver = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).version;
  if (onlyMissing && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === ver) return;
  try {
    fs.mkdirSync(vendorDir, { recursive: true }); fs.rmSync(dst, { recursive: true, force: true });
    execFileSync(process.execPath, [path.join(src, 'tools', 'lab.mjs'), 'web', dst], { stdio: ['ignore', 'ignore', 'inherit'] });
    fs.copyFileSync(path.join(src, 'LICENSE'), path.join(dst, 'LICENSE')); fs.writeFileSync(mark, ver);
    console.log('[vendor] public/vendor/bullseye を用意しました');
  } catch (e) { console.warn('[vendor] BullsEye を用意できませんでした(Node.js 22 以降が必要です。なくても、目線の位置はおおよその値で動きます): ' + (e.message || e)); }
})();
