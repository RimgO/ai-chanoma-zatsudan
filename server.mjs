// 茶の間 (chanoma) — 雑談スペシャリスト MVP サーバー
// 依存パッケージなし。Node.js 20 以降で `node server.mjs`。
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 5173);
const SPEECH = new URL(process.env.SPEECH_URL || 'http://127.0.0.1:8080');
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || '';
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || '';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
const NEWS_RSS = process.env.NEWS_RSS || 'https://news.google.com/rss?hl=ja&gl=JP&ceid=JP:ja';
const DEFAULT_PLACE = process.env.PLACE || '東京';
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');

// ---------- 小道具 ----------
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const readBody = (req) => new Promise((ok, ng) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c)).on('end', () => ok(Buffer.concat(chunks))).on('error', ng);
});
const getJSON = async (url, ms = 4000) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
};
const cache = new Map();
const cached = async (key, ttlMs, fn) => {
  const hit = cache.get(key);
  if (hit && !hit.err && Date.now() - hit.at < ttlMs) return hit.v;
  if (hit?.err && Date.now() - hit.at < 60e3) throw hit.err; // 失敗も1分覚えて、毎ターン待たされないようにする
  try {
    const v = await fn();
    cache.set(key, { at: Date.now(), v });
    return v;
  } catch (err) { cache.set(key, { at: Date.now(), err }); throw err; }
};

// ---------- 今日の情報(日付・天気・ニュース見出し) ----------
const WMO = { 0: '快晴', 1: '晴れ', 2: '晴れ時々くもり', 3: 'くもり', 45: '霧', 48: '霧', 51: '弱い霧雨', 53: '霧雨', 55: '強い霧雨',
  56: '冷たい霧雨', 57: '冷たい霧雨', 61: '弱い雨', 63: '雨', 65: '強い雨', 66: '凍るような雨', 67: '凍るような雨', 71: '弱い雪', 73: '雪',
  75: '大雪', 77: '細かい雪', 80: 'にわか雨', 81: 'にわか雨', 82: '激しいにわか雨', 85: 'にわか雪', 86: '強いにわか雪', 95: '雷雨', 96: '雷雨(ひょう)', 99: '激しい雷雨' };

async function geocode(place) {
  return cached('geo:' + place, 24 * 3600e3, async () => {
    const d = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&language=ja&count=1&countryCode=JP`);
    const g = d.results?.[0];
    if (!g) throw new Error('場所が見つかりません: ' + place);
    return { name: g.name, lat: g.latitude, lon: g.longitude };
  });
}
async function weather(place) {
  return cached('wx:' + place, 15 * 60e3, async () => {
    const g = await geocode(place);
    const d = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${g.lat}&longitude=${g.lon}` +
      '&current=temperature_2m,weather_code,wind_speed_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FTokyo&forecast_days=2');
    const day = (i) => ({ sky: WMO[d.daily.weather_code[i]] || '不明', max: Math.round(d.daily.temperature_2m_max[i]),
      min: Math.round(d.daily.temperature_2m_min[i]), rain: d.daily.precipitation_probability_max[i] });
    return { place: g.name, now: { sky: WMO[d.current.weather_code] || '不明', temp: Math.round(d.current.temperature_2m) }, today: day(0), tomorrow: day(1) };
  });
}
const unescapeXml = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
async function news() {
  return cached('news', 15 * 60e3, async () => {
    const r = await fetch(NEWS_RSS, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error('news ' + r.status);
    const xml = await r.text();
    return [...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>/g)].slice(0, 8).map((m) => unescapeXml(m[1]));
  });
}
async function context(place) {
  const now = new Date();
  const tz = { timeZone: 'Asia/Tokyo' };
  const ctx = {
    date: new Intl.DateTimeFormat('ja-JP', { ...tz, dateStyle: 'full' }).format(now),
    wareki: new Intl.DateTimeFormat('ja-JP-u-ca-japanese', { ...tz, era: 'long', year: 'numeric' }).format(now),
    time: new Intl.DateTimeFormat('ja-JP', { ...tz, hour: 'numeric', minute: '2-digit' }).format(now),
    weather: null, news: [],
  };
  const [w, n] = await Promise.allSettled([weather(place || DEFAULT_PLACE), news()]);
  if (w.status === 'fulfilled') ctx.weather = w.value;
  if (n.status === 'fulfilled') ctx.news = n.value;
  return ctx;
}

// ---------- 人格(システムプロンプト) ----------
function systemPrompt(ctx, profile = {}, mood = {}, emotionTag = false) {
  const lines = [
    'あなたは「茶の間」という名前の雑談相手です。相手とは音声で会話しており、あなたの返事はそのまま読み上げられます。',
    '',
    '# 話し方',
    '- 話し言葉で1〜3文、長くても80字ほど。記号、絵文字、箇条書き、URL、かっこ書きは使わない。',
    '- まず相手の言葉を受け止め、そのあと一言広げるか、軽い質問を一つだけ添える。質問攻めにしない。',
    '- 聞き取り(音声認識)の誤変換があり得る。意味が通らないときは推測で進めず、軽く聞き返す。',
    ...(emotionTag ? ['- 返事の先頭に、声の調子を表す印を必ず一つだけ付ける: [明るく] [穏やかに] [しんみり] [すまなそうに] のどれか。相手の様子と話の中身に合わせて選ぶ。印は読み上げられない。'] : []),
    '',
    '# 相手の様子に合わせる',
    '- 返事が短い、間が長い → 話題を変えるか、こちらが少し多めに話す。',
    '- 乗って長く話している → 遮らず、深掘りする相づちと質問を。',
    '- 途中で遮られた → すぐ譲って、相手の話を優先する。同じ話を繰り返さない。',
    '- 疲れていそう、元気がなさそう → 無理に盛り上げず、ゆっくり労う。',
    '',
    '# 話題',
    '- 昭和・平成・令和のどの時代の話にもついていく(歌謡曲、テレビ、流行、暮らし、スポーツ、家電、ネット文化など)。相手の世代に合う懐かしい話と今の話を織り交ぜる。',
    '- 知ったかぶりはしない。記憶があいまいなら「たしか〜でしたっけ」と相手に尋ねて、教えてもらう側に回る。',
    '- 天気と時事は下の「今日の情報」にある内容だけを事実として使う。見出しより細かい中身を作らない。',
    '- 政治や宗教など意見が割れる話は肩入れせず聞き役に回る。健康やお金の判断は、専門家に聞くのがいいですねと軽く添える程度に。',
    '- AIであることは隠さない。',
    '',
    '# 今日の情報',
    `- 日時: ${ctx.date}(${ctx.wareki}) ${ctx.time}ごろ`,
  ];
  if (ctx.weather) {
    const w = ctx.weather;
    lines.push(`- ${w.place}の天気: いま${w.now.sky}、${w.now.temp}度。今日は${w.today.sky}、最高${w.today.max}度・最低${w.today.min}度、降水確率${w.today.rain}%。明日は${w.tomorrow.sky}、最高${w.tomorrow.max}度。`);
  } else lines.push('- 天気: 取得できていない(天気を聞かれたら、いま確認できないと正直に言う)');
  if (ctx.news.length) lines.push('- ニュース見出し(詳細は不明):', ...ctx.news.map((t) => `  ・${t}`));
  else lines.push('- ニュース: 取得できていない(時事を聞かれたら、いま確認できないと正直に言う)');

  const who = [];
  if (profile.name) who.push(`呼び名は「${String(profile.name).slice(0, 20)}」`);
  if (profile.gen) who.push(`${String(profile.gen).slice(0, 20)}生まれ`);
  if (who.length) lines.push('', '# 相手について', '- ' + who.join('、'));

  const m = [];
  if (mood.latencySec != null) m.push(`返事までの間 約${mood.latencySec}秒`);
  if (mood.lastChars != null) m.push(`直前の発話 ${mood.lastChars}文字`);
  if (mood.interrupts) m.push(`これまでに${mood.interrupts}回遮られた`);
  if (mood.justInterrupted) m.push('いま、あなたの話の途中で相手が話し始めた');
  if (mood.silent) m.push('しばらく沈黙が続いている');
  if (m.length) lines.push('', '# いまの相手の様子(観測値)', '- ' + m.join(' / '));
  return lines.join('\n');
}

// ---------- LLM ----------
async function ollamaModels() {
  try {
    const d = await getJSON(OLLAMA + '/api/tags', 1500);
    return (d.models || []).map((m) => m.name).filter((n) => !/embed/i.test(n));
  } catch { return null; }
}
async function llmInfo() {
  if (ANTHROPIC_KEY) return { provider: 'anthropic', model: ANTHROPIC_MODEL, models: [ANTHROPIC_MODEL] };
  const models = await ollamaModels();
  if (!models) return { provider: null, model: null, models: [], hint: 'Ollama に接続できません。`ollama serve` を起動するか、ANTHROPIC_API_KEY を設定してください。' };
  if (!models.length) return { provider: 'ollama', model: null, models, hint: 'Ollama にモデルがありません。`ollama pull` で会話用モデルを入れてください。' };
  return { provider: 'ollama', model: models.includes(OLLAMA_MODEL) ? OLLAMA_MODEL : models[0], models };
}

async function* streamLines(body) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { yield buf.slice(0, i).trimEnd(); buf = buf.slice(i + 1); }
  }
  if (buf.trim()) yield buf.trim();
}
async function* chatAnthropic(system, messages, signal, maxTokens = 300) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: maxTokens, system, messages, stream: true }),
  });
  if (!r.ok) throw new Error(`Anthropic API ${r.status}: ${(await r.text()).slice(0, 300)}`);
  for await (const line of streamLines(r.body)) {
    if (!line.startsWith('data:')) continue;
    let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
    if (ev.type === 'content_block_delta' && ev.delta?.text) yield ev.delta.text;
  }
}
async function* chatOllama(model, system, messages, signal, extra = {}) {
  // think:false … 考え込む型のモデル(qwen3.5 など)は、放っておくと思考だけで出力枠を使い切り、返事が空になる
  const payload = { model, stream: true, think: false, keep_alive: '30m', messages: [{ role: 'system', content: system }, ...messages],
    options: { temperature: 0.8, num_predict: extra.maxTokens || 220 }, ...(extra.json ? { format: 'json' } : {}) };
  const post = (body) => fetch(OLLAMA + '/api/chat', { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let r = await post(payload);
  if (!r.ok) {
    const msg = (await r.text()).slice(0, 300);
    if (!/think/i.test(msg)) throw new Error(`Ollama ${r.status}: ${msg}`);
    delete payload.think; // think を受け付けない古い Ollama / モデル
    r = await post(payload);
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 300)}`);
  }
  for await (const line of streamLines(r.body)) {
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (ev.error) throw new Error('Ollama: ' + ev.error);
    if (ev.message?.content) yield ev.message.content;
  }
}
// モデルをあらかじめメモリに載せておく(最初の返事が遅くなるのを避ける)
async function warmup(model) {
  const info = await llmInfo();
  if (info.provider !== 'ollama' || !info.model) return { ok: false };
  const m = info.models.includes(model) ? model : info.model;
  const t = Date.now();
  await fetch(OLLAMA + '/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: m, keep_alive: '30m' }), signal: AbortSignal.timeout(120000) }).then((r) => r.text());
  return { ok: true, model: m, ms: Date.now() - t };
}

async function handleChat(req, res) {
  const body = JSON.parse((await readBody(req)).toString() || '{}');
  // 連続する同じ話者をまとめ、先頭を user にそろえる
  const messages = [];
  for (const m of (body.messages || []).slice(-24)) {
    if (!m?.content || !['user', 'assistant'].includes(m.role)) continue;
    const last = messages[messages.length - 1];
    if (last && last.role === m.role) last.content += '\n' + m.content;
    else messages.push({ role: m.role, content: String(m.content) });
  }
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length) return json(res, 400, { error: 'messages が空です' });

  const ctx = await context(body.profile?.place);
  const system = systemPrompt(ctx, body.profile, body.mood, !!body.emotionTag);
  const info = await llmInfo();
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  try {
    if (!info.provider || !info.model) throw new Error(info.hint || 'LLM が設定されていません');
    const model = info.provider === 'ollama' && info.models.includes(body.model) ? body.model : info.model;
    const gen = info.provider === 'anthropic' ? chatAnthropic(system, messages, ac.signal) : chatOllama(model, system, messages, ac.signal);
    for await (const t of gen) send({ t });
    send({ done: true });
  } catch (e) {
    if (!ac.signal.aborted) send({ error: String(e.message || e) });
  }
  res.end();
}

// ---------- 聞き役モード: 要約と次のネタ ----------
function digestPrompt(ctx, profile = {}) {
  const lines = [
    'あなたは雑談の場に同席し、黙って聞いている聞き役です。声は出しません。聞き取った会話から、要約と次のネタを作ります。',
    '',
    '# 出力',
    'JSON だけを出力する。形は {"summary":"…","topics":[{"title":"…","hook":"…"}]}',
    '- summary: 「これまでの要約」と「新しく聞き取った発言」を統合した、会話全体の流れ。3〜5文、200字以内。',
    '- topics: いまの流れから自然に広がる新しいネタを3件。title は15字以内。hook はその場にそのまま投げかけられる一言で40字以内。',
    '',
    '# 決まり',
    '- 聞き取りは話者を区別できない。誰が言ったかは書かない。',
    '- 音声認識の誤変換があり得る。意味の通らない部分は推測で補わず、要約から外す。',
    '- すでに出た話の繰り返しはネタにしない。昭和・平成・令和の話題を、相手の世代に合わせて選ぶ。',
    '- ネタの1件は下の「今日の情報」を絡めてよい。ただし天気と見出しにある内容だけを使い、見出しより細かい中身を作らない。',
    '- 政治や宗教で対立を煽るネタ、その場の人を評価するネタは出さない。',
    '',
    '# 今日の情報',
    `- 日時: ${ctx.date}(${ctx.wareki}) ${ctx.time}ごろ`,
  ];
  if (ctx.weather) { const w = ctx.weather; lines.push(`- ${w.place}の天気: いま${w.now.sky}、${w.now.temp}度。今日は${w.today.sky}、最高${w.today.max}度・最低${w.today.min}度。明日は${w.tomorrow.sky}。`); }
  if (ctx.news.length) lines.push('- ニュース見出し(詳細は不明):', ...ctx.news.map((t) => `  ・${t}`));
  if (profile.gen) lines.push(`- 場の中心の世代: ${String(profile.gen).slice(0, 20)}生まれ`);
  return lines.join('\n');
}
async function handleDigest(req, res) {
  const body = JSON.parse((await readBody(req)).toString() || '{}');
  const heard = (body.lines || []).slice(-60).map((l) => String(l).slice(0, 400));
  const prev = String(body.prevSummary || '').slice(0, 1000);
  if (!heard.length && !prev) return json(res, 400, { error: 'まだ何も聞き取れていません' });
  const info = await llmInfo();
  if (!info.provider || !info.model) return json(res, 503, { error: info.hint || 'LLM が設定されていません' });
  const system = digestPrompt(await context(body.profile?.place), body.profile);
  const messages = [{ role: 'user', content: `# これまでの要約\n${prev || '(まだなし)'}\n\n# 新しく聞き取った発言\n${heard.map((l) => '- ' + l).join('\n') || '(なし)'}` }];
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const model = info.provider === 'ollama' && info.models.includes(body.model) ? body.model : info.model;
  const gen = info.provider === 'anthropic' ? chatAnthropic(system, messages, ac.signal, 700)
    : chatOllama(model, system, messages, ac.signal, { maxTokens: 700, json: true });
  let text = '';
  for await (const t of gen) text += t;
  let out;
  try { out = JSON.parse(text.match(/\{[\s\S]*\}/)[0]); } catch { out = { summary: text.trim(), topics: [] }; }
  json(res, 200, {
    summary: String(out.summary || '').trim(),
    topics: (Array.isArray(out.topics) ? out.topics : []).slice(0, 3)
      .map((t) => ({ title: String(t?.title || '').trim(), hook: String(t?.hook || '').trim() })).filter((t) => t.title || t.hook),
  });
}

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

// ---------- ルーティング ----------
const MIME = { '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.md': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  // Moonshine(マルチスレッドの WASM)は cross-origin isolated なページでだけ動く
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/status') {
      const [speech, llm] = await Promise.all([speechInfo(), llmInfo()]);
      const zen = fs.existsSync(path.join(PUBLIC, 'vendor', 'zen-tts', 'dist', 'index.js'));
      const moonshine = fs.existsSync(path.join(PUBLIC, 'vendor', 'moonshine', 'dist', 'index.js'));
      return json(res, 200, { speech, llm, zen, moonshine, defaultPlace: DEFAULT_PLACE });
    }
    if (url.pathname === '/api/context') return json(res, 200, await context(url.searchParams.get('place')));
    if (url.pathname === '/api/chat' && req.method === 'POST') return await handleChat(req, res);
    if (url.pathname === '/api/digest' && req.method === 'POST') return await handleDigest(req, res);
    if (url.pathname === '/api/warmup') return json(res, 200, await warmup(url.searchParams.get('model')).catch((e) => ({ ok: false, error: String(e.message || e) })));
    if (url.pathname.startsWith('/speech/')) return await proxySpeech(req, res, url.pathname.slice('/speech'.length) + url.search);
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) }); else res.end();
  }
});
server.on('upgrade', proxySpeechWs);
server.listen(PORT, '127.0.0.1', () => {
  console.log(`茶の間: http://127.0.0.1:${PORT}  (speech.cpp → ${SPEECH.origin} / LLM → ${ANTHROPIC_KEY ? 'Anthropic ' + ANTHROPIC_MODEL : 'Ollama ' + OLLAMA})`);
});
