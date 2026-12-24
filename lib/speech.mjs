// speech.cpp への中継(/speech/*)。Origin を外して同一オリジンとして使えるようにする
import net from 'node:net';
import { SPEECH } from './config.mjs';
import { getJSON, json, readBody } from './util.mjs';

// ---------- speech.cpp への中継(Origin を外して同一オリジン化) ----------
async function proxySpeech(req, res, subpath) {
  const ac = new AbortController();
  res.on('close', () => ac.abort()); // 割り込み時に合成も止める
  try {
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    const headers = {};
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    const r = await fetch(new URL(subpath, SPEECH), { method: req.method, headers, body: hasBody ? await readBody(req) : undefined, signal: ac.signal });
    const out = { 'Cache-Control': 'no-store' };
    for (const h of ['content-type', 'x-sample-rate', 'x-speech-stop', 'retry-after']) if (r.headers.get(h)) out[h] = r.headers.get(h);
    res.writeHead(r.status, out);
    if (r.body) for await (const chunk of r.body) res.write(chunk);
    res.end();
  } catch (e) {
    if (ac.signal.aborted) return;
    if (!res.headersSent) json(res, 502, { error: 'speech.cpp に接続できません: ' + (e.cause?.code || e.message) });
    else res.end();
  }
}
function proxySpeechWs(req, sock, head) {
  if (!req.url.startsWith('/speech/')) return sock.destroy();
  const up = net.connect(Number(SPEECH.port || 80), SPEECH.hostname, () => {
    let h = `GET ${req.url.slice('/speech'.length)} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i], lk = k.toLowerCase();
      if (lk === 'origin') continue;
      h += `${k}: ${lk === 'host' ? SPEECH.host : req.rawHeaders[i + 1]}\r\n`;
    }
    up.write(h + '\r\n');
    if (head?.length) up.write(head);
    sock.pipe(up); up.pipe(sock);
  });
  const kill = () => { up.destroy(); sock.destroy(); };
  up.on('error', kill); sock.on('error', kill); up.on('close', kill); sock.on('close', kill);
}

async function speechInfo() {
  try {
    const d = await getJSON(new URL('/v1/models', SPEECH), 1500);
    const ids = (d.data || d.models || d || []).map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean);
    return { ok: true, tts: ids.find((i) => /tts/i.test(i)) || null, asr: ids.find((i) => /asr|reazon|parakeet/i.test(i)) || null,
      vad: ids.find((i) => /vad/i.test(i)) || null, models: ids };
  } catch { return { ok: false, tts: null, asr: null, vad: null, models: [] }; }
}

export { proxySpeech, proxySpeechWs, speechInfo };
