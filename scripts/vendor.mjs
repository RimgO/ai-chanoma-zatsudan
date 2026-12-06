// ブラウザ内で動く音声エンジンの実行ファイルを public/vendor/ へ写す(改変なし)。npm install の後に自動で走る。
// - ZEN-TTS(声): 再配布禁止のため、このリポジトリには含めず各自の npm install 時に取得する。
// - Moonshine(聞き取り・声): MIT。同じ扱いで node_modules から写す。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const skip = (f) => !/\.(d\.ts|map|c|h)$/.test(f);
function vendor(label, pkg, name, parts) {
  const src = path.join(root, 'node_modules', pkg), dst = path.join(root, 'public', 'vendor', name);
  if (!fs.existsSync(path.join(src, 'dist', 'index.js'))) {
    console.warn(`[${label}] node_modules/${pkg}/dist が見つかりません(なくても他の方式で動きます)。`);
    return;
  }
  fs.rmSync(dst, { recursive: true, force: true });
  for (const part of parts) if (fs.existsSync(path.join(src, part))) fs.cpSync(path.join(src, part), path.join(dst, part), { recursive: true, filter: skip });
  console.log(`[${label}] public/vendor/${name} を用意しました`);
}
vendor('zen-tts', 'zen-tts', 'zen-tts', ['dist', 'cpu', path.join('models', 'g2p'), 'LICENSE.md']);
vendor('moonshine', path.join('@moonshine-ai', 'moonshine-wasm'), 'moonshine', ['dist']);
