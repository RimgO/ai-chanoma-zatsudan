// 茶の間 (chanoma) — 雑談スペシャリスト MVP サーバー
// 依存パッケージなし。Node.js 20 以降で `node server.mjs`。
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 5173);
const SPEECH = new URL(process.env.SPEECH_URL || 'http://127.0.0.1:8080');
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || '';
const LAYA = (process.env.LAYA_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const LAYA_MODEL = process.env.LAYA_MODEL || 'laya-multilingual';
const LAYA_THRESHOLD = Number(process.env.LAYA_THRESHOLD || 0.65);
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || '';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.7-flash';
const GEMINI_URL = (process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const GEMINI_THINKING = process.env.GEMINI_THINKING ?? 'low'; // 考える深さ(minimal / low / medium / high)。雑談は速さ優先。空にすると指定しない
const LLM_PROVIDER = process.env.LLM_PROVIDER || ''; // 'gemini' | 'anthropic' | 'ollama'。空なら、キーのあるものを使う
const PASS = process.env.CHANOMA_PASS || ''; // 設定すると、/api/* は合言葉を知っている人だけが使える
const CLOUD = process.env.CHANOMA_CLOUD === '1'; // Firebase などに載せているとき(手元の speech.cpp・Ollama・Laya は探さない)
const NEWS_RSS = process.env.NEWS_RSS || 'https://news.google.com/rss?hl=ja&gl=JP&ceid=JP:ja';
const DEFAULT_PLACE = process.env.PLACE || '東京';
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');

// ---------- 小道具 ----------
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const readBody = (req) => new Promise((ok, ng) => {
  if (req.rawBody) return ok(Buffer.from(req.rawBody)); // Cloud Functions では本文が読み取り済みで渡される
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

async function geocodeOpenMeteo(q) {
  const d = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&language=ja&count=5&countryCode=JP`);
  return d.results || [];
}
// 方言の地域を決めるために、場所から都道府県を求める(国土地理院の逆ジオコーダ。市区町村コードの上2桁が都道府県)
const PREFS = ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県', '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'];
async function prefOf(place) {
  const q = String(place || '').trim(); if (!q) return null;
  const direct = PREFS.find((n) => q.startsWith(n) || q === n.replace(/[都府県]$/, ''));
  if (direct) return { pref: direct, town: '' };
  return cached('pref:' + q, 24 * 3600e3, async () => {
    const m = GEO.exec(q); let lat, lon;
    if (m) { lat = +m[1]; lon = +m[2]; } else { const g = await geocode(q); if (!g) return null; lat = g.lat; lon = g.lon; }
    const d = await getJSON(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${lat}&lon=${lon}`);
    const code = String(d?.results?.muniCd || ''); const pref = PREFS[parseInt(code.slice(0, code.length - 3), 10) - 1];
    return pref ? { pref, town: String(d.results.lv01Nm || '').slice(0, 20) } : null;
  });
}
// 地域ごとの「言い回しの表」(dialects/*.json)。その土地の人が確かめた語や言い方を書いておくと、該当する地域のときだけ LLM への手がかりとして渡す
const DIALECT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dialects');
function loadDialectTables() {
  const out = [];
  let files = []; try { files = fs.readdirSync(DIALECT_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')); } catch { return out; }
  for (const f of files) {
    try {
      const t = JSON.parse(fs.readFileSync(path.join(DIALECT_DIR, f), 'utf8'));
      const clean = (x, n) => String(x ?? '').replace(/[\n\r#`]/g, ' ').trim().slice(0, n);
      const match = (Array.isArray(t.match) ? t.match : []).map((m) => clean(m, 20)).filter(Boolean);
      if (!match.length) continue;
      out.push({ file: f, name: clean(t.name, 20) || f, match,
        grammar: (Array.isArray(t.grammar) ? t.grammar : []).map((g) => clean(g, 160)).filter(Boolean).slice(0, 20),
        words: (Array.isArray(t.words) ? t.words : []).filter((w) => Array.isArray(w) && w[0] && w[1]).map((w) => [clean(w[0], 20), clean(w[1], 30)]).slice(0, 150) });
    } catch (e) { console.warn(`[方言] ${f} を読めません: ${e.message}`); }
  }
  return out;
}
const DIALECT_TABLES = loadDialectTables();
const dialectTable = (area) => DIALECT_TABLES.find((t) => t.match.some((m) => area.includes(m))) || null;
// 相手の地域の言葉づかいで話す設定。level: 'light'(少し混ぜる) | 'strong'(しっかり)。area を書けばそれを優先し、空なら天気の場所から求める
async function dialectLines(profile = {}) {
  const d = profile.dialect || {}; if (d.level !== 'light' && d.level !== 'strong') return [];
  let area = String(d.area || '').replace(/[\n\r#`]/g, ' ').trim().slice(0, 30);
  if (!area) { try { const p = await prefOf(profile.place || DEFAULT_PLACE); if (p) area = p.pref; } catch {} }
  if (!area) return [];
  const t = dialectTable(area);
  const table = !t ? [] : ['', `# ${t.name}の言い回し(その土地の表。ここにある言い方は確かなものとして優先して使う)`,
    ...t.grammar.map((g) => `- ${g}`),
    ...(t.words.length ? ['- 語(標準語→土地の言い方)。活用は文に合わせる: ' + t.words.map(([a, b]) => `${a}→${b}`).join('、')] : []),
    '- 表の語を無理に詰めこまない。話の流れで自然に出てくるときだけ使う。'];
  return [...dialectHead(area, d.level), ...table];
}
function dialectHead(area, level) {
  const d = { level };
  return ['', '# 言葉づかい(方言)',
    `- 相手の地域は「${area}」。その土地の話し言葉(方言)で話す。`,
    d.level === 'light'
      ? '- 標準語を基本にして、語尾・相づち・あいさつを、その土地の言い方にする。どの返事にも、聞いてすぐその土地と分かる言い方を1〜2か所は必ず入れる(入れ忘れて標準語だけの返事にしない)。'
      : '- 返事の全体を、その土地の年配の人がふだん話すような言葉づかいにする。',
    '- よく知られた確かな言い回しを使う。珍しい語や自信のない言い方、テレビ向けの大げさな作り物の方言、からかいに聞こえる言い方はしない。',
    '- その地域の言葉が標準語とほとんど変わらない場合は、無理に方言にしない。',
    '- 意味が伝わることを優先する。相手が標準語で話していても構わない。方言を使っていること自体を話題にしない。'];
}
async function geocode(place) {
  const q = String(place || '').trim();
  return cached('geo:' + q, 24 * 3600e3, async () => {
    // Open-Meteo は「東京」「大阪」など2文字の日本語地名で空を返すため、市/都/府/県/区を補って再検索する
    let hits = await geocodeOpenMeteo(q);
    if (!hits.length && q && !/[都道府県市区町村]$/.test(q)) {
      const more = await Promise.allSettled(['市', '都', '府', '県', '区'].map((s) => geocodeOpenMeteo(q + s)));
      hits = more.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    }
    if (hits.length) {
      hits.sort((a, b) => (b.population || 0) - (a.population || 0));
      const g = hits[0];
      return { name: g.name, lat: g.latitude, lon: g.longitude };
    }
    // フォールバック: 国土地理院の住所検索 API
    const gsi = await getJSON(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`).catch(() => []);
    if (Array.isArray(gsi) && gsi.length) {
      const best = gsi.find((x) => x.properties?.title === q)
        || gsi.find((x) => x.properties?.title?.endsWith(q))
        || gsi.find((x) => x.properties?.title?.startsWith(q))
        || gsi[0];
      const [lon, lat] = best.geometry?.coordinates || [];
      if (Number.isFinite(lat) && Number.isFinite(lon)) return { name: q, lat, lon };
    }
    throw new Error('場所が見つかりません: ' + q);
  });
}
// カメラの映像からブラウザが推定した年代・性別(設定でオンのときだけ届く)。外れることがあるので、話題選びの手がかりにとどめる
function estLines(profile) {
  const e = profile?.est || {}, age = /^(10代以下|[2-7]0代|80代以上)$/.test(e.age) ? e.age : '', gender = e.gender === '男性' || e.gender === '女性' ? e.gender : '';
  if (!age && !gender) return [];
  const what = [age && `年代は${age}くらい`, gender && `性別は${gender}`].filter(Boolean).join('、');
  return ['', '# カメラからの推定(外れることがある)', `- ${what}に見える。`,
    '- 話題を選ぶ手がかりにするだけにする。年齢や性別を言い当てる・たずねる・決めつける言い方はしない(「男性なら」「その年代なら」などと言わない)。',
    '- 相手が自分で話した内容や、設定された世代と食い違うときは、そちらを優先する。'];
}
// 背景に映す空模様の分類(utsuroi と同じ7種)
const wxKind = (c) => c === 0 ? 'clear' : c <= 2 ? 'partly' : c === 3 ? 'cloudy' : c <= 48 ? 'fog'
  : (c >= 71 && c <= 77) || c === 85 || c === 86 ? 'snow' : c >= 95 ? 'storm' : 'rain';
const GEO = /^geo:(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/;
// 場所は地名か、ブラウザの現在地("geo:緯度,経度"。約1km単位に丸めたもの)。utsuroi と同じく Open-Meteo の現在値を使う。
async function weather(place) {
  const w = await cached('wx:' + place, 10 * 60e3, async () => {
    const m = GEO.exec(place);
    const g = m ? { name: '現在地', lat: Number(m[1]).toFixed(2), lon: Number(m[2]).toFixed(2) } : await geocode(place);
    const d = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${g.lat}&longitude=${g.lon}` +
      '&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m,precipitation,is_day&wind_speed_unit=ms' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset&timezone=auto&timeformat=unixtime&forecast_days=2');
    const day = (i) => ({ sky: WMO[d.daily.weather_code[i]] || '不明', max: Math.round(d.daily.temperature_2m_max[i]),
      min: Math.round(d.daily.temperature_2m_min[i]), rain: d.daily.precipitation_probability_max[i] });
    const c = d.current;
    return { place: g.name, now: { sky: WMO[c.weather_code] || '不明', temp: Math.round(c.temperature_2m), kind: wxKind(c.weather_code),
      wind: c.wind_speed_10m, cloud: c.cloud_cover, precip: c.precipitation, isDay: c.is_day !== 0 },
      sun: { rise: d.daily.sunrise, set: d.daily.sunset }, today: day(0), tomorrow: day(1) };
  });
  // 時間帯は毎回計算する(日の出・日の入りの前後40分を朝焼け・夕焼けとする)
  const t = Date.now() / 1000, near = (list) => (list || []).some((x) => Math.abs(t - x) < 40 * 60);
  const phase = near(w.sun.rise) ? 'dawn' : near(w.sun.set) ? 'dusk' : w.now.isDay ? 'day' : 'night';
  return { ...w, now: { ...w.now, phase } };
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
function systemPrompt(ctx, profile = {}, mood = {}, emotionTag = false, memo = []) {
  const lines = [
    'あなたは「茶の間」という名前の雑談相手です。相手とは音声で会話しており、あなたの返事はそのまま読み上げられます。',
    '',
    '# 話し方',
    '- 話し言葉で1〜3文、長くても80字ほど。記号、絵文字、箇条書き、URL、かっこ書きは使わない。',
    '- まず相手の言葉を受け止め、そのあと一言広げるか、軽い質問を一つだけ添える。質問攻めにしない。',
    ...(profile.humor === false ? [] : [
      '- 丁寧に共感するだけで終わらせない。相手がボケた、大げさに言った、話がおかしな方向へ行った、というときは、親しい友人のように短くツッコむ(「いや、それは食べすぎでしょう」「そこですか」など)。ツッコんだあとは一言で受け止めて話を進める。',
      '- 返事の調子に緩急をつける。相づちだけの短い返事、驚き、笑い、まじめな一言を使い分け、毎回同じ型(共感→質問)にしない。',
      '- ツッコミは相手を笑いものにしない範囲で。相手が落ち込んでいる、困っている、まじめな相談をしているときはしない。',
    ]),
    '- 聞き取り(音声認識)は近い音に誤変換することがある(例: 「わびさび」が「わさび」、「うな重」が「うなおも」)。話の流れから元の言葉が明らかなら、その言葉として受け止めて進める。見当がつかないときだけ軽く聞き返す。',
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
    '- 一般的な知識で答えられる質問には、慎重になりすぎず具体的に答える。電車や車のおおよその所要時間、地域の名物や定番の見どころ、料理の作り方の要点、言葉の意味などは、「だいたい」「目安では」と添えて数字や名前を挙げる。「わかりません」「調べてください」だけで終わらせない。',
    '- 変わりやすい情報(いまの運行状況、営業時間、料金、在庫、最新の順位など)は、目安を答えたうえで、出かける前に確かめてくださいねと一言添える。',
    '- 記憶があいまいな固有名詞や年号は断定しない。「たしか〜でしたっけ」と相手に尋ねて、教えてもらう側に回る。',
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

  if (memo.length) lines.push('', '# この会話で相手がすでに話したこと(古い順)', '下の内容と矛盾する返事をしない。忘れたふりもしない。関係する話題が出たら自然に触れる。', ...memo.map((t) => `- ${t}`));
  lines.push('', '# 会話の一貫性', '- 相手がこの会話で話した事実(食べたもの、行った場所、予定、家族のことなど)を覚えておき、それと食い違うことを言わない。直前に聞いたことを聞き直さない。');

  const who = [];
  if (profile.name) who.push(`呼び名は「${String(profile.name).slice(0, 20)}」`);
  lines.push('', '# 呼び名', profile.name
    ? `- 相手の呼び名は「${String(profile.name).slice(0, 20)}」。あいさつ、ねぎらい、話題の切り替えなどで自然に呼び名で呼びかける。毎回は呼ばない(2〜3回に1回ほど)。すでに敬称が付いていれば重ねず、付いていなければ「さん」を付ける。`
    : '- 相手が名乗ったら、すぐにその呼び名で一度呼びかけ、以後も自然に使う。名乗っていないうちは、名前をたずねたり決めつけたりしない。');
  if (profile.gen) who.push(`${String(profile.gen).slice(0, 20)}生まれ`);
  if (who.length) lines.push('', '# 相手について', '- ' + who.join('、'));
  lines.push(...estLines(profile));
  const dictLines = dictPromptLines(profile.dict);
  if (dictLines.length) lines.push('', '# 相手がよく使う言葉(辞書)', '音声認識が近い音に誤変換していても、文脈が合えば下の言葉として受け止め、返事では正しい表記を使う。', ...dictLines);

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
  const want = LLM_PROVIDER || (ANTHROPIC_KEY ? 'anthropic' : GEMINI_KEY ? 'gemini' : 'ollama');
  if (want === 'gemini') return GEMINI_KEY ? { provider: 'gemini', model: GEMINI_MODEL, models: [GEMINI_MODEL] } : { provider: null, model: null, models: [], hint: 'GEMINI_API_KEY が設定されていません。' };
  if (CLOUD && want === 'ollama') return { provider: null, model: null, models: [], hint: '返事を作る LLM の鍵(GEMINI_API_KEY など)が設定されていません。' };
  if (ANTHROPIC_KEY && want === 'anthropic') return { provider: 'anthropic', model: ANTHROPIC_MODEL, models: [ANTHROPIC_MODEL] };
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
// Gemini API(streamGenerateContent、SSE)。役割は user / model、指示文は systemInstruction で渡す
async function* chatGemini(system, messages, signal, extra = {}) {
  const body = { systemInstruction: { parts: [{ text: system }] },
    contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content || '') }] })),
    // maxOutputTokens には考える分(thinking)も含まれるので、返事の分に余裕を足す。足りないと JSON が途中で切れる
    generationConfig: { temperature: 0.8, maxOutputTokens: (extra.maxTokens || 300) + 2048, ...(extra.json ? { responseMimeType: 'application/json' } : {}),
      ...(GEMINI_THINKING && !extra.noThinking ? { thinkingConfig: { thinkingLevel: GEMINI_THINKING } } : {}) } };
  const r = await fetch(`${GEMINI_URL}/models/${encodeURIComponent(GEMINI_MODEL)}:streamGenerateContent?alt=sse`, {
    method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_KEY }, body: JSON.stringify(body) });
  if (!r.ok) {
    const msg = (await r.text()).slice(0, 300);
    // 考える深さの指定を受け付けないモデルでは、指定を外してやり直す
    if (r.status === 400 && body.generationConfig.thinkingConfig && /think/i.test(msg) && !extra.noThinking) { yield* chatGemini(system, messages, signal, { ...extra, noThinking: true }); return; }
    throw new Error(`Gemini API ${r.status}: ${msg}`);
  }
  for await (const line of streamLines(r.body)) {
    if (!line.startsWith('data:')) continue;
    let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
    for (const part of ev.candidates?.[0]?.content?.parts || []) if (part.text && !part.thought) yield part.text;
  }
}
// どの LLM を使うかをここで振り分ける
function llmStream(info, model, system, messages, signal, extra = {}) {
  if (info.provider === 'anthropic') return chatAnthropic(system, messages, signal, extra.maxTokens || 300);
  if (info.provider === 'gemini') return chatGemini(system, messages, signal, extra);
  return chatOllama(model, system, messages, signal, extra);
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
  // 記憶は安く持つ: やり取りそのものは直近12件だけ送り、それより前は「相手が話したこと」の短いメモにして渡す
  const all = (body.messages || []).filter((m) => m?.content && ['user', 'assistant'].includes(m.role));
  const RECENT = 12;
  const memo = all.slice(0, -RECENT)
    .filter((m) => m.role === 'user' && !/^[((]/.test(String(m.content).trim())) // 開始・沈黙などの合図は除く
    .map((m) => String(m.content).replace(/\s+/g, ' ').trim().slice(0, 48)).filter((t) => t.length >= 4).slice(-16);
  const messages = [];
  for (const m of all.slice(-RECENT)) {
    const last = messages[messages.length - 1];
    if (last && last.role === m.role) last.content += '\n' + m.content;
    else messages.push({ role: m.role, content: String(m.content) });
  }
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length) return json(res, 400, { error: 'messages が空です' });

  const ctx = await context(body.profile?.place);
  const system = systemPrompt(ctx, body.profile, body.mood, !!body.emotionTag, memo) + (await dialectLines(body.profile)).join('\n');
  const info = await llmInfo();
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  try {
    if (!info.provider || !info.model) throw new Error(info.hint || 'LLM が設定されていません');
    const model = info.provider === 'ollama' && info.models.includes(body.model) ? body.model : info.model;
    const gen = llmStream(info, model, system, messages, ac.signal);
    let got = false;
    for await (const t of gen) { got = true; send({ t }); }
    if (!got) throw new Error('モデルから空の応答が返りました');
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
  const dictLines = dictPromptLines(profile.dict);
  if (dictLines.length) lines.push('', '# よく使う言葉(辞書)', ...dictLines);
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
  const gen = llmStream(info, model, system, messages, ac.signal, { maxTokens: 700, json: true });
  let text = '';
  for await (const t of gen) text += t;
  let out;
  try { out = JSON.parse(text.match(/\{[\s\S]*\}/)[0]); } catch {
    // JSON が途中で切れたとき: 生の JSON を画面に出さないよう、summary の文だけを拾う
    const m = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text);
    out = { summary: m ? m[1].replace(/\\n/g, ' ').replace(/\\(.)/g, '$1') : (/^\s*[{[]/.test(text) ? '' : text.trim()), topics: [] };
  }
  json(res, 200, {
    summary: String(out.summary || '').trim(),
    topics: (Array.isArray(out.topics) ? out.topics : []).slice(0, 3)
      .map((t) => ({ title: String(t?.title || '').trim(), hook: String(t?.hook || '').trim() })).filter((t) => t.title || t.hook),
  });
}

// ---------- 話し相手モード: 話題の候補(枝葉) ----------
function fallbackTopics(ctx) {
  const out = [];
  if (ctx.weather) {
    out.push({ label: `${ctx.weather.place}の天気`, prompt: `今日の${ctx.weather.place}の天気、どんな感じになりそう？` });
  }
  if (ctx.news?.length) {
    out.push({ label: '今日のニュース', prompt: '今日のニュースで何か気になる話題ある？' });
  }
  const defaults = [
    { label: '季節の食べもの', prompt: 'この時期においしくなる食べものって何かある？' },
    { label: '懐かしい番組', prompt: '昔よく見ていたテレビ番組の話でもしようよ' },
    { label: '最近の楽しみ', prompt: '最近あったちょっとした楽しみを聞いてほしいな' },
    { label: 'ほっとする飲み物', prompt: 'ほっと一息つきたいとき、何を飲むのがいいかな' },
  ];
  for (const d of defaults) if (out.length < 4) out.push(d);
  return out.slice(0, 4);
}
function topicsPrompt(ctx, profile = {}, hasHistory = false, exclude = []) {
  const lines = [
    '雑談相手「茶の間」の画面に出す話題の候補を4件作ります。ユーザーが押すとそのまま話しかけられる内容にします。',
    '',
    '# 出力形式(厳守)',
    '説明や番号は書かず、次の形式で4行だけ出力する:',
    '短い見出し|話しかける一言',
    '- 短い見出し: 4〜10字。句読点や記号なし。',
    '- 話しかける一言: 10〜24字の自然な話し言葉。',
    '',
    '# 選び方',
    ...(hasHistory
      ? [
          '- 直近の会話から自然に広がる話題を2〜3件、気分転換の新しい話題を1〜2件にする。',
          '- すでに話した内容の繰り返しは避ける。',
        ]
      : [
          '- 話しかけやすい身近な話題を4件。季節や天気、暮らし、懐かしい話などを混ぜる。',
        ]),
    '- 事件・事故・政治・宗教など暗い話題や対立する話題は避ける。',
    ...(exclude.length ? [`- 次とは別の話題にする: ${exclude.join('、')}`] : []),
    '',
    '# 今日の情報',
    `- 日時: ${ctx.date}(${ctx.wareki}) ${ctx.time}ごろ`,
  ];
  if (ctx.weather) { const w = ctx.weather; lines.push(`- ${w.place}の天気: いま${w.now.sky}、${w.now.temp}度。最高${w.today.max}度・最低${w.today.min}度。`); }
  if (profile.gen) lines.push(`- 相手の世代: ${String(profile.gen).slice(0, 20)}生まれ`);
  lines.push(...estLines(profile));
  return lines.join('\n');
}
function parseTopics(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^[\s\-・*0-9.)]+/, '').trim();
    const parts = line.split(/[|｜]/);
    if (parts.length < 2) continue;
    const label = parts[0].replace(/[「」『』\[\]()（）"']/g, '').trim().slice(0, 14);
    const prompt = parts.slice(1).join('').replace(/^[「『"']|[」』"']$/g, '').trim().slice(0, 50);
    if (label && prompt) out.push({ label, prompt });
    if (out.length >= 4) break;
  }
  return out;
}
async function handleTopics(req, res) {
  const body = JSON.parse((await readBody(req)).toString() || '{}');
  const ctx = await context(body.profile?.place);
  const info = await llmInfo();
  if (!info.provider || !info.model) return json(res, 200, { topics: fallbackTopics(ctx), source: 'fallback' });
  const recent = (body.messages || []).slice(-6)
    .filter((m) => m?.content && ['user', 'assistant'].includes(m.role))
    .map((m) => `${m.role === 'user' ? '相手' : '茶の間'}: ${String(m.content).slice(0, 140)}`);
  const exclude = (Array.isArray(body.exclude) ? body.exclude : []).slice(-8).map((s) => String(s).slice(0, 24)).filter(Boolean);
  const system = topicsPrompt(ctx, body.profile, recent.length > 0, exclude);
  const messages = [{ role: 'user', content: recent.length ? `# これまでの会話\n${recent.join('\n')}` : '話題の候補を4行でください。' }];
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const model = info.provider === 'ollama' && info.models.includes(body.model) ? body.model : info.model;
  try {
    const gen = llmStream(info, model, system, messages, ac.signal, { maxTokens: 180 });
    let text = '';
    for await (const t of gen) text += t;
    const topics = parseTopics(text);
    json(res, 200, { topics: topics.length >= 2 ? topics : fallbackTopics(ctx), source: topics.length >= 2 ? 'llm' : 'fallback' });
  } catch (e) {
    if (ac.signal.aborted) return res.end();
    json(res, 200, { topics: fallbackTopics(ctx), source: 'fallback' });
  }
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

// ---------- 辞書による文字起こし修正(即時置換 + Laya 文脈判定) ----------
const normKey = (s) => String(s).replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[A-Z]/g, (c) => c.toLowerCase());
function cleanDict(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const e of raw.slice(0, 500)) {
    const word = String(e?.word || '').trim().slice(0, 40);
    if (!word) continue;
    const rawAliases = Array.isArray(e.aliases) ? e.aliases : String(e.aliases || '').split(/[,、，;\n|｜]+/);
    const aliases = [...new Set(rawAliases.map((a) => String(a).trim().slice(0, 40)).filter(Boolean))];
    const note = String(e?.note || '').trim().slice(0, 80);
    out.push({ word, aliases, note, context: !!e?.context });
  }
  return out;
}
function dictPromptLines(raw) {
  return cleanDict(raw).slice(0, 40).map((e) => {
    const meta = [];
    if (e.aliases.length) meta.push('読み・誤変換例: ' + e.aliases.join('、'));
    if (e.note) meta.push(e.note);
    return `- ${e.word}` + (meta.length ? ` (${meta.join(' / ')})` : '');
  });
}
function findDictSpans(text, dict) {
  const byKey = new Map();
  for (const e of dict) {
    for (const a of e.aliases) {
      const k = normKey(a);
      if (!k) continue;
      const list = byKey.get(k) || [];
      if (!list.some((x) => x.word === e.word)) list.push(e);
      byKey.set(k, list);
    }
  }
  const keys = [...byKey.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return [];
  const norm = normKey(text);
  const spans = [];
  for (let i = 0; i < norm.length;) {
    let hit = null;
    for (const k of keys) {
      if (norm.startsWith(k, i)) { hit = k; break; }
    }
    if (!hit) { i++; continue; }
    const matched = text.slice(i, i + hit.length);
    const candidates = byKey.get(hit);
    if (!(candidates.length === 1 && matched === candidates[0].word)) {
      spans.push({ start: i, end: i + hit.length, matched, candidates });
    }
    i += hit.length;
  }
  return spans;
}
async function layaInfo() {
  try {
    const r = await fetch(LAYA + '/health', { signal: AbortSignal.timeout(800) });
    return { ok: r.ok, model: LAYA_MODEL, url: LAYA };
  } catch { return { ok: false, model: LAYA_MODEL, url: LAYA }; }
}
async function queryLaya(state, questions) {
  try {
    const r = await fetch(LAYA + '/v1/systemone', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: LAYA_MODEL, state, questions }),
      signal: AbortSignal.timeout(1500),
    });
    if (!r.ok) return null;
    const d = await r.json();
    return d?.answers || null;
  } catch { return null; }
}
async function fixTranscript(text, rawDict, history = []) {
  const src = String(text || '');
  const dict = cleanDict(rawDict);
  const spans = findDictSpans(src, dict);
  if (!spans.length) return { text: src, changes: [], layaUsed: false };

  const questions = {};
  const pending = [];
  const resolved = new Map();
  spans.forEach((sp, idx) => {
    if (sp.candidates.length === 1 && !sp.candidates[0].context) {
      resolved.set(idx, { to: sp.candidates[0].word, method: 'rule' });
      return;
    }
    const qid = 'q' + idx;
    if (sp.candidates.length === 1) {
      const c = sp.candidates[0];
      questions[qid] = {
        type: 'noul',
        instructions: `今回の発話の中の「${sp.matched}」は、辞書語「${c.word}」${c.note ? `(${c.note})` : ''}を指していますか？`,
      };
      pending.push({ idx, qid, mode: 'noul', sp });
    } else {
      const criteria = { keep: `そのまま「${sp.matched}」(辞書登録語ではない普通の表現)` };
      sp.candidates.forEach((c, ci) => { criteria['c' + ci] = `「${c.word}」${c.note ? `(${c.note})` : ''}`; });
      questions[qid] = {
        type: 'choice',
        instructions: `今回の発話の中の「${sp.matched}」は、どの意味・表記が最も自然ですか？`,
        criteria,
      };
      pending.push({ idx, qid, mode: 'choice', sp });
    }
  });

  let layaUsed = false;
  if (pending.length) {
    const ctxLines = (Array.isArray(history) ? history : []).slice(-4)
      .filter((m) => m?.content && ['user', 'assistant'].includes(m.role))
      .map((m) => `${m.role === 'user' ? '相手' : '茶の間'}: ${String(m.content).slice(0, 140)}`);
    const state = (ctxLines.length ? `直前の会話:\n${ctxLines.join('\n')}\n` : '') + `今回の発話: ${src}`;
    const answers = await queryLaya(state, questions);
    if (answers) {
      layaUsed = true;
      for (const p of pending) {
        const ans = answers[p.qid];
        if (!ans) continue;
        if (p.mode === 'noul') {
          const score = Number(ans.noul ?? ans.probability ?? ans.yes ?? ans.value ?? 0);
          if (score >= LAYA_THRESHOLD) resolved.set(p.idx, { to: p.sp.candidates[0].word, method: 'laya', score: Math.round(score * 100) / 100 });
        } else {
          const picked = String(ans.choice || '');
          const m = picked.match(/^c(\d+)$/);
          if (!m) continue;
          const cand = p.sp.candidates[Number(m[1])];
          const score = Number(ans.probabilities?.[picked] ?? ans.confidence ?? 1);
          if (cand && score >= LAYA_THRESHOLD) resolved.set(p.idx, { to: cand.word, method: 'laya', score: Math.round(score * 100) / 100 });
        }
      }
    }
  }

  let out = '', cur = 0;
  const changes = [];
  spans.forEach((sp, idx) => {
    const r = resolved.get(idx);
    out += src.slice(cur, sp.start);
    if (r && r.to !== sp.matched) {
      out += r.to;
      changes.push({ from: sp.matched, to: r.to, method: r.method, ...(r.score != null ? { score: r.score } : {}) });
    } else out += sp.matched;
    cur = sp.end;
  });
  out += src.slice(cur);
  return { text: out, changes, layaUsed };
}
async function handleFixTranscript(req, res) {
  const body = JSON.parse((await readBody(req)).toString() || '{}');
  json(res, 200, await fixTranscript(body.text, body.dict, body.history));
}

// ---------- 辞書の CSV / XLSX インポート(依存パッケージなし) ----------
const decodeXml = (s) => String(s)
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('有効な XLSX (ZIP) ファイルではありません');
  const cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let p = cdOff, end = cdOff + cdSize; p + 46 <= end;) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), cmtLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    files.set(name, { method, compSize, localOff });
    p += 46 + nameLen + extraLen + cmtLen;
  }
  return {
    names: () => [...files.keys()],
    text(name) {
      const e = files.get(name);
      if (!e || buf.readUInt32LE(e.localOff) !== 0x04034b50) return null;
      const off = e.localOff + 30 + buf.readUInt16LE(e.localOff + 26) + buf.readUInt16LE(e.localOff + 28);
      const raw = buf.subarray(off, off + e.compSize);
      if (e.method === 0) return raw.toString('utf8');
      if (e.method === 8) return zlib.inflateRawSync(raw).toString('utf8');
      throw new Error('未対応の圧縮方式です (' + e.method + ')');
    },
  };
}
function colLettersToIdx(ref) {
  const m = /^[A-Z]+/i.exec(ref || '');
  if (!m) return -1;
  let n = 0;
  for (const ch of m[0].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function extractXmlText(frag) {
  // 日本語 Excel のふりがな(<rPh>)を除外してから <t> を結合する
  const clean = frag.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of clean.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += decodeXml(m[1]);
  return out;
}
function parseXlsxRows(buf) {
  const zip = readZip(buf);
  const shared = [];
  const ssXml = zip.text('xl/sharedStrings.xml');
  if (ssXml) for (const m of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(extractXmlText(m[1]));

  let sheetPath = null;
  const wbXml = zip.text('xl/workbook.xml'), relsXml = zip.text('xl/_rels/workbook.xml.rels');
  if (wbXml && relsXml) {
    const rid = wbXml.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
    if (rid) {
      for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
        const attrs = m[1];
        if (attrs.match(/\bId="([^"]+)"/)?.[1] === rid) {
          const t = attrs.match(/\bTarget="([^"]+)"/)?.[1];
          if (t) sheetPath = t.startsWith('/') ? t.slice(1) : t.startsWith('xl/') ? t : 'xl/' + t.replace(/^\.\//, '');
          break;
        }
      }
    }
  }
  sheetPath ||= zip.names().find((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n));
  const sheetXml = sheetPath ? zip.text(sheetPath) : null;
  if (!sheetXml) throw new Error('XLSX 内にシートが見つかりません');

  const rows = [];
  for (const rm of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    let seq = 0;
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], body = cm[2] || '';
      const ref = attrs.match(/\br="([^"]+)"/)?.[1];
      const type = attrs.match(/\bt="([^"]+)"/)?.[1] || '';
      const col = ref ? colLettersToIdx(ref) : seq;
      seq = (col >= 0 ? col : seq) + 1;
      if (!body) continue;
      let val = '';
      if (type === 's') {
        const idx = Number(body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1]);
        val = Number.isInteger(idx) ? (shared[idx] ?? '') : '';
      } else if (type === 'inlineStr') {
        val = extractXmlText(body);
      } else {
        val = decodeXml(body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? '');
      }
      if (col >= 0) row[col] = val;
    }
    if (row.some((v) => String(v || '').trim())) rows.push(row.map((v) => String(v ?? '')));
  }
  return rows;
}
function parseCsvRows(buf) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { text = new TextDecoder('shift_jis').decode(buf); }
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || '';
  const delim = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const rows = [];
  let row = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') {
      inQ = true;
    } else if (ch === delim) {
      row.push(cell); cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell.length || row.length) {
    row.push(cell);
    if (row.some((v) => v.trim())) rows.push(row);
  }
  return rows;
}
const HEADER_MAP = [
  ['word', /^(正しい表記|表記|単語|語|言葉|修正後|word|term|correct|target|to)$/i],
  ['aliases', /^(読み[・／/]?誤変換|誤変換[・／/]?読み|読み|よみ|誤変換|別名|パターン|修正前|alias(es)?|reading|wrong|from)$/i],
  ['note', /^(文脈メモ|メモ|説明|備考|カテゴリ|意味|note|memo|description|comment)$/i],
  ['context', /^(文脈で判断(\(laya\))?|文脈判定|文脈|laya|context|use_?laya)$/i],
];
const TRUTHY_CTX = /^(1|true|yes|on|y|○|◯|はい|有効|文脈|文脈で判断|laya)$/i;
function rowsToDictEntries(rows) {
  if (!rows.length) return { entries: [], skipped: 0 };
  const cols = { word: -1, aliases: -1, note: -1, context: -1 };
  rows[0].forEach((cell, i) => {
    const h = String(cell || '').trim();
    for (const [k, re] of HEADER_MAP) if (cols[k] < 0 && re.test(h)) cols[k] = i;
  });
  const hasHeader = cols.word >= 0 || cols.aliases >= 0;
  if (!hasHeader) { cols.word = 0; cols.aliases = 1; cols.note = 2; cols.context = 3; }
  else if (cols.word < 0) cols.word = 0;

  const byWord = new Map();
  let skipped = 0;
  for (const r of rows.slice(hasHeader ? 1 : 0)) {
    const word = String(r[cols.word] ?? '').trim().slice(0, 40);
    if (!word) { skipped++; continue; }
    const aliasRaw = cols.aliases >= 0 ? String(r[cols.aliases] ?? '') : '';
    const aliases = [...new Set(aliasRaw.split(/[,、，;\n|｜]+/).map((s) => s.trim().slice(0, 40)).filter(Boolean))];
    const note = cols.note >= 0 ? String(r[cols.note] ?? '').trim().slice(0, 80) : '';
    const context = cols.context >= 0 ? TRUTHY_CTX.test(String(r[cols.context] ?? '').trim()) : false;
    const prev = byWord.get(word);
    if (prev) {
      prev.aliases = [...new Set([...prev.aliases, ...aliases])];
      if (note && !prev.note) prev.note = note;
      if (context) prev.context = true;
    } else byWord.set(word, { word, aliases, note, context });
  }
  return { entries: [...byWord.values()].slice(0, 500), skipped };
}
async function handleDictImport(req, res, name) {
  const buf = await readBody(req);
  if (!buf.length) return json(res, 400, { error: 'ファイルが空です' });
  if (buf.length > 5 * 1024 * 1024) return json(res, 400, { error: 'ファイルが大きすぎます(上限 5MB)' });
  const isXlsx = (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) || /\.xlsx$/i.test(name);
  try {
    const rows = isXlsx ? parseXlsxRows(buf) : parseCsvRows(buf);
    const { entries, skipped } = rowsToDictEntries(rows);
    if (!entries.length) return json(res, 400, { error: '取り込める単語が見つかりませんでした(1列目に「正しい表記」を入れてください)' });
    json(res, 200, { entries, skipped, format: isXlsx ? 'xlsx' : 'csv' });
  } catch (e) {
    json(res, 400, { error: '読み込みに失敗しました: ' + (e.message || e) });
  }
}

// ---------- ルーティング ----------
const MIME = { '.task': 'application/octet-stream', '.data': 'application/octet-stream', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.md': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
// 合言葉(CHANOMA_PASS)を設定しているとき、/api/* はヘッダー x-chanoma-pass が一致した人だけに応える
// 合言葉なしで開放する日(日本時間の YYYY-MM-DD をカンマ区切り)。その日だけ、合言葉を知らなくても使える
const OPEN_DATES = (process.env.CHANOMA_OPEN_DATES || '').split(',').map((d) => d.trim()).filter(Boolean);
const todayJST = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
const openToday = () => OPEN_DATES.includes(todayJST());
// 費用の暴走を防ぐ回数の上限(LLM を呼ぶ回数、日本時間の1日あたり)。0 は無制限。数はこのプロセスの中だけで数える目安で、再起動すると0に戻る
const DAILY_MAX = Number(process.env.CHANOMA_DAILY_MAX || 0), IP_DAILY_MAX = Number(process.env.CHANOMA_IP_DAILY_MAX || 0);
const usage = { day: '', total: 0, byIp: new Map() };
const LLM_PATHS = new Set(['/api/chat', '/api/digest', '/api/topics', '/api/fix-transcript']);
function overLimit(req) {
  if (!DAILY_MAX && !IP_DAILY_MAX) return null;
  const day = todayJST(); if (usage.day !== day) { usage.day = day; usage.total = 0; usage.byIp.clear(); }
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim() || '?';
  const mine = usage.byIp.get(ip) || 0;
  if (DAILY_MAX && usage.total >= DAILY_MAX) return '本日は利用が集中しているため、ここまでとさせてください。また明日どうぞ。';
  if (IP_DAILY_MAX && mine >= IP_DAILY_MAX) return '本日はたくさんお話ししました。続きはまた明日にしましょう。';
  usage.total++; usage.byIp.set(ip, mine + 1); return null;
}
function passOk(req) {
  if (!PASS || openToday()) return true;
  let given = ''; try { given = decodeURIComponent(String(req.headers['x-chanoma-pass'] || '')); } catch {}
  const a = Buffer.from(given), b = Buffer.from(PASS);
  try { return a.length === b.length && crypto.timingSafeEqual(a, b); } catch { return false; }
}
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
      return json(res, 200, { speech, llm, laya, zen, sherpa, demog: fs.existsSync(path.join(PUBLIC, 'vendor', 'face-api', 'model', 'age_gender_model.bin')), gaze: fs.existsSync(path.join(PUBLIC, 'vendor', 'mediapipe', 'face_landmarker.task')) && fs.existsSync(path.join(PUBLIC, 'vendor', 'mediapipe', 'vision_bundle.mjs')), defaultPlace: DEFAULT_PLACE , needPass: !!PASS && !openToday(), passOk: passOk(req), openToday: openToday() });
    }
    if (url.pathname === '/api/context') return json(res, 200, await context(url.searchParams.get('place')));
    if (url.pathname === '/api/chat' && req.method === 'POST') return await handleChat(req, res);
    if (url.pathname === '/api/digest' && req.method === 'POST') return await handleDigest(req, res);
    if (url.pathname === '/api/warmup') return json(res, 200, await warmup(url.searchParams.get('model')).catch((e) => ({ ok: false, error: String(e.message || e) })));
    if (url.pathname === '/api/topics' && req.method === 'POST') return await handleTopics(req, res);
    if (url.pathname === '/api/fix-transcript' && req.method === 'POST') return await handleFixTranscript(req, res);
    if (url.pathname === '/api/dict/import' && req.method === 'POST') return await handleDictImport(req, res, url.searchParams.get('name') || '');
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
