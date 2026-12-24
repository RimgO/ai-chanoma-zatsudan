// 基準の記録用: 時刻を固定し、外へ出る fetch をすべて決まった応答に差し替え、LLM への要求を記録する
import fs from 'node:fs'; import crypto from 'node:crypto';
const FIX = Date.parse('2026-12-25T10:00:00+09:00'); const RD = Date;
class FD extends RD { constructor(...a) { if (a.length) super(...a); else super(FIX); } static now() { return FIX; } }
globalThis.Date = FD;
const LOG = process.env.SNAP_LOG; const log = (o) => LOG && fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const real = globalThis.fetch; const now = Math.floor(FIX / 1000);
const sse = (chunks) => new Response(chunks.join(''), { headers: { 'content-type': 'text/event-stream' } });
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (u, o = {}) => { u = String(u); const body = typeof o.body === 'string' ? o.body : '';
  if (u.includes('api.open-meteo.com')) { log({ wx: u }); return J({ current: { temperature_2m: 4.6, weather_code: 73, cloud_cover: 100, wind_speed_10m: 3.2, precipitation: 0.4, is_day: 1 }, daily: { weather_code: [73, 3], temperature_2m_max: [6.1, 9], temperature_2m_min: [0.2, 1], precipitation_probability_max: [80, 20], sunrise: [now - 3600 * 3, now + 3600 * 21], sunset: [now + 3600 * 7, now + 3600 * 31] } }); }
  if (u.includes('geocoding-api')) { log({ geo: u }); return J({ results: /zzz/.test(u) ? [] : [{ name: '金沢市', latitude: 36.6, longitude: 136.6, admin1: '石川県', country_code: 'JP' }] }); }
  if (u.includes('mreversegeocoder.gsi.go.jp')) { log({ rev: u }); return J({ results: { muniCd: '27127', lv01Nm: '梅田' } }); }
  if (u.includes('gsi.go.jp')) { log({ gsi: u }); return J([{ geometry: { coordinates: [139.7, 35.7], type: 'Point' }, type: 'Feature', properties: { addressCode: '', title: '東京都新宿区' } }]); }
  if (u.includes('news.google.com')) return new Response('<?xml version="1.0"?><rss><channel><item><title>見出しその一 - 新聞A</title></item><item><title>見出しその二 - 新聞B</title></item><item><title><![CDATA[見出しその三 - 新聞C]]></title></item></channel></rss>');
  if (u.includes('generativelanguage.googleapis.com')) { const j = JSON.parse(body); log({ gemini: u.replace(/^.*\/models\//, ''), key: o.headers?.['x-goog-api-key'], body: j });
    if (process.env.SNAP_GEMINI_400 && j.generationConfig.thinkingConfig) return J({ error: { message: 'thinking_level is not supported' } }, 400);
    const h = sha(body); const parts = j.generationConfig.responseMimeType ? [`{"summary":"要約${h}","topics":[{"title":"題${h}","line":"切り出しの一言です。"},{"title":"二つめ","hook":"二つめの一言です。"}]}`] : [`返事${h}です。`, '[emotion:happy]二文目もあります。', '1. 話題あ | 話題あの一言\n2. 話題い | 話題いの一言\n3. 話題う | 一言'];
    return sse(parts.map((t) => 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] }) + '\n\n')); }
  if (u.includes('api.anthropic.com')) { const j = JSON.parse(body); log({ anthropic: u, key: o.headers?.['x-api-key'], body: j }); const h = sha(body);
    return sse([`返事${h}です。`, '二文目。'].map((t) => 'data: ' + JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } }) + '\n\n')); }
  if (u.includes(':11434')) { if (u.endsWith('/api/tags')) return J({ models: [{ name: 'gemma4:12b' }, { name: 'nomic-embed-text' }] });
    const j = JSON.parse(body || '{}'); log({ ollama: u.replace(/^.*11434/, ''), body: j }); const h = sha(body);
    if (j.stream === false) return J({ message: { content: `{"summary":"要約${h}","topics":[]}` }, done: true });
    return new Response([`返事${h}です。`, '二文目。'].map((t) => JSON.stringify({ message: { content: t }, done: false }) + '\n').join('') + JSON.stringify({ done: true }) + '\n'); }
  if (u.includes(':8000') && process.env.SNAP_LAYA) { if (u.endsWith('/health')) return J({ ok: true }); const j = JSON.parse(body); log({ laya: u.replace(/^.*8000/, ''), body: j }); return J({ answers: (j.questions || []).map((q, i) => ({ answer: i % 2 === 0, probability: 0.9, confidence: 0.9, score: 0.9, yes: i % 2 === 0, p: 0.9 })) }); }
  if (u.includes(':8000') || u.includes('127.0.0.1:1/') || u.includes(':8080')) throw new TypeError('fetch failed (stub: offline)');
  log({ passthrough: u }); return real(u, o); };
