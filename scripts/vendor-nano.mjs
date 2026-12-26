// Fun-ASR-Nano(手元専用の聞き取り)を models/nano/ に用意する。
//   npm run vendor:nano
//   1. sherpa-onnx の Node.js 版(npm の sherpa-onnx-node。このPCに合う実行部品も一緒に入る)
//   2. Fun-ASR-Nano-2512 の int8 版(GitHub の sherpa-onnx 公式リリース。約842MB の tar.bz2、展開後は約1.0GB)
// public/ の外に置くので、Firebase には載らない。大きいので npm start では自動実行しない。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { download } from './download.mjs';
import { NANO_DIR, NANO_FILES, NANO_MODEL, nanoReady } from '../lib/nano.mjs';

const VER = process.env.SHERPA_VERSION || '2.0.4';
const REL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/';

try {
  fs.mkdirSync(NANO_DIR, { recursive: true });
  if (!fs.existsSync(path.join(NANO_DIR, 'package.json'))) fs.writeFileSync(path.join(NANO_DIR, 'package.json'), '{ "private": true }\n');
  console.log('[nano] 実行部品を入れています…');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', `sherpa-onnx-node@${VER}`], { cwd: NANO_DIR, stdio: 'inherit', shell: process.platform === 'win32' });
  if (!NANO_FILES.every((f) => fs.existsSync(path.join(NANO_DIR, NANO_MODEL, f)))) {
    const tar = path.join(NANO_DIR, NANO_MODEL + '.tar.bz2');
    await download(`${REL}${NANO_MODEL}.tar.bz2`, tar, 'nano');
    console.log('[nano] 展開しています(数分かかることがあります)…');
    execFileSync('tar', ['-xjf', tar, '-C', NANO_DIR, ...NANO_FILES.map((f) => `${NANO_MODEL}/${f}`)], { stdio: 'inherit' });
    fs.rmSync(tar);
  }
  if (!nanoReady()) throw new Error('必要なファイルがそろいませんでした。もう一度実行してください');
  console.log('[nano] 用意しました。設定の「聞き取りの方式」で Fun-ASR-Nano を選べます。');
} catch (e) { console.error('[nano] ' + (e.message || e)); process.exit(1); }
