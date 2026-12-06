// ZEN-TTS の実行ファイルを public/vendor/zen-tts へ写す(改変なし)。
// ZEN-TTS は再配布禁止のため、このリポジトリには含めず、各自の npm install 時に取得する。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'node_modules', 'zen-tts');
const dst = path.join(root, 'public', 'vendor', 'zen-tts');
if (!fs.existsSync(path.join(src, 'dist', 'index.js'))) {
  console.warn('[zen-tts] node_modules/zen-tts/dist が見つかりません。`npm install` をやり直してください(ZEN-TTS なしでも他の声で動きます)。');
  process.exit(0);
}
fs.rmSync(dst, { recursive: true, force: true });
for (const part of ['dist', 'cpu', path.join('models', 'g2p'), 'LICENSE.md']) {
  fs.cpSync(path.join(src, part), path.join(dst, part), { recursive: true, filter: (f) => !/\.(d\.ts|map|c|h)$/.test(f) });
}
console.log('[zen-tts] public/vendor/zen-tts を用意しました');
