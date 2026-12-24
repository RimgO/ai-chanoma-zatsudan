// 今日の情報: 日付・天気(Open-Meteo)・ニュース見出し。場所の名前や現在地から緯度経度を求める
import { DEFAULT_PLACE, NEWS_RSS } from './config.mjs';
import { cached, getJSON } from './util.mjs';

// ---------- 今日の情報(日付・天気・ニュース見出し) ----------
const WMO = { 0: '快晴', 1: '晴れ', 2: '晴れ時々くもり', 3: 'くもり', 45: '霧', 48: '霧', 51: '弱い霧雨', 53: '霧雨', 55: '強い霧雨',
  56: '冷たい霧雨', 57: '冷たい霧雨', 61: '弱い雨', 63: '雨', 65: '強い雨', 66: '凍るような雨', 67: '凍るような雨', 71: '弱い雪', 73: '雪',
  75: '大雪', 77: '細かい雪', 80: 'にわか雨', 81: 'にわか雨', 82: '激しいにわか雨', 85: 'にわか雪', 86: '強いにわか雪', 95: '雷雨', 96: '雷雨(ひょう)', 99: '激しい雷雨' };

async function geocodeOpenMeteo(q) {
  const d = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&language=ja&count=5&countryCode=JP`);
  return d.results || [];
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

export { GEO, context, geocode };
