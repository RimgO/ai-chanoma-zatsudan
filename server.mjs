// 茶の間 (chanoma) — 雑談スペシャリストのサーバー。依存パッケージなし。Node.js 20 以降で `node server.mjs`。
// ここは入口(道案内と待ち受け)だけ。中身は lib/ の役割ごとのファイルにある。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLOUD, DEFAULT_PLACE, PASS, PORT, PUBLIC, SPEECH } from './lib/config.mjs';
import { json } from './lib/util.mjs';
import { context } from './lib/today.mjs';
import { llmInfo, warmup } from './lib/llm.mjs';
import { handleChat } from './lib/chat.mjs';
import { handleDigest } from './lib/digest.mjs';
import { handleTopics } from './lib/topics.mjs';
import { proxySpeech, proxySpeechWs, speechInfo } from './lib/speech.mjs';
import { handleFixTranscript, layaInfo } from './lib/dict.mjs';
import { handleNano, nanoReady } from './lib/nano.mjs';
import { handleDictImport } from './lib/dict-import.mjs';
import { LLM_PATHS, openToday, overLimit, passOk } from './lib/access.mjs';
import { DIALECT_TABLES } from './lib/dialect.mjs';

// ---------- ルーティング ----------
const MIME = { '.task': 'application/octet-stream', '.data': 'application/octet-stream', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.md': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
export async function handle(req, res) {
  // ブラウザ内の音声エンジン(WASM)がマルチスレッドで動けるよう、ページを cross-origin isolated にする
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/dialects') return json(res, 200, { tables: DIALECT_TABLES.map((t) => ({ name: t.name, match: t.match, words: t.words.length })) });
    if (url.pathname === '/api/status' && CLOUD) { // クラウドでは部品はすべて Hosting に載せてある前提。手元のサービスは探さない
      const ok = passOk(req);
      return json(res, 200, { speech: { ok: false }, llm: ok ? await llmInfo() : { provider: null, model: null, models: [], hint: '合言葉を入れてください。' }, laya: { ok: false },
        zen: true, sherpa: { onlineStream: true }, demog: true, gaze: true, defaultPlace: DEFAULT_PLACE, cloud: true, needPass: !!PASS && !openToday(), passOk: ok, openToday: openToday() });
    }
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/status' && !passOk(req)) return json(res, 401, { error: '合言葉が違います' });
    if (req.method === 'POST' && LLM_PATHS.has(url.pathname)) { const over = overLimit(req); if (over) return json(res, 429, { error: over }); }
    if (url.pathname.startsWith('/speech/') && CLOUD) return json(res, 404, { error: 'not available' });
    if (url.pathname === '/api/status') {
      const [speech, llm, laya] = await Promise.all([speechInfo(), llmInfo(), layaInfo()]);
      const zen = fs.existsSync(path.join(PUBLIC, 'vendor', 'zen-tts', 'dist', 'index.js'));
      const sherpaDir = path.join(PUBLIC, 'vendor', 'sherpa-ja');
      const sherpa = fs.existsSync(path.join(sherpaDir, 'sherpa-onnx-wasm-main-vad-asr.js')) && { onlineStream: fs.existsSync(path.join(sherpaDir, 'sherpa-onnx-online-stream.js')) };
      return json(res, 200, { speech, llm, laya, zen, sherpa, nano: nanoReady(), demog: fs.existsSync(path.join(PUBLIC, 'vendor', 'face-api', 'model', 'age_gender_model.bin')), gaze: fs.existsSync(path.join(PUBLIC, 'vendor', 'mediapipe', 'face_landmarker.task')) && fs.existsSync(path.join(PUBLIC, 'vendor', 'mediapipe', 'vision_bundle.mjs')), defaultPlace: DEFAULT_PLACE , needPass: !!PASS && !openToday(), passOk: passOk(req), openToday: openToday() });
    }
    if (url.pathname === '/api/context') return json(res, 200, await context(url.searchParams.get('place')));
    if (url.pathname === '/api/chat' && req.method === 'POST') return await handleChat(req, res);
    if (url.pathname === '/api/digest' && req.method === 'POST') return await handleDigest(req, res);
    if (url.pathname === '/api/warmup') return json(res, 200, await warmup(url.searchParams.get('model')).catch((e) => ({ ok: false, error: String(e.message || e) })));
    if (url.pathname === '/api/topics' && req.method === 'POST') return await handleTopics(req, res);
    if (url.pathname === '/api/fix-transcript' && req.method === 'POST') return await handleFixTranscript(req, res);
    if (url.pathname === '/api/dict/import' && req.method === 'POST') return await handleDictImport(req, res, url.searchParams.get('name') || '');
    if (url.pathname === '/api/asr/nano') return await handleNano(req, res);
    if (url.pathname.startsWith('/speech/')) return await proxySpeech(req, res, url.pathname.slice('/speech'.length) + url.search);
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) }); else res.end();
  }
}
// 手元で `node server.mjs` として起動したときだけ待ち受ける(Cloud Functions からは handle だけを使う)
if (!CLOUD && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const server = http.createServer(handle);
  server.on('upgrade', proxySpeechWs);
  server.listen(PORT, '127.0.0.1', () => {
    llmInfo().then((i) => console.log(`茶の間: http://127.0.0.1:${PORT}  (speech.cpp → ${SPEECH.origin} / LLM → ${i.provider ? i.provider + ' ' + (i.model || '') : '未設定'}${PASS ? ' / 合言葉あり' : ''})`));
  });
}
