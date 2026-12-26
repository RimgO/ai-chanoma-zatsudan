// 大きなファイルを取得して保存する(途中経過つき。すでにあれば何もしない)
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export async function download(url, out, tag) {
  if (fs.existsSync(out)) return console.log(`[${tag}] あり  ${path.basename(out)}`);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${url} を取得できません(${r.status})`);
  const total = Number(r.headers.get('content-length')) || 0;
  console.log(`[${tag}] 取得 ${path.basename(out)}${total ? ` (${(total / 1e6).toFixed(0)}MB)` : ''}…`);
  let got = 0, last = 0;
  const src = Readable.fromWeb(r.body);
  src.on('data', (c) => { got += c.length; const p = total ? Math.floor(got / total * 10) : 0; if (p > last) { last = p; process.stdout.write(`  ${p * 10}%`); } });
  await pipeline(src, fs.createWriteStream(out + '.part'));
  if (last) process.stdout.write('\n');
  fs.renameSync(out + '.part', out);
}
