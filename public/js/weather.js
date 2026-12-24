// 今日の情報: 天気の場所、現在地、空模様の背景
import { $, S, cfg, note } from './core.js';

// 天気の場所: 現在地を使う設定なら "geo:緯度,経度"(約1km単位に丸める)、そうでなければ地名
function placeParam() { return cfg.useGeo && cfg.geo ? `geo:${cfg.geo.lat},${cfg.geo.lon}` : cfg.place; }
function locate() {
  return new Promise((ok, ng) => navigator.geolocation.getCurrentPosition(
    (p) => { cfg.geo = { lat: p.coords.latitude.toFixed(2), lon: p.coords.longitude.toFixed(2) }; localStorage.setItem('chanoma', JSON.stringify(cfg)); ok(); },
    (e) => ng(new Error(e.code === 1 ? '位置情報の利用が許可されていません。ブラウザのサイト設定で位置情報を「許可」にしてください。'
      : e.code === 3 ? '時間内に現在地を取得できませんでした。' : '現在地を特定できませんでした。')),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 }));
}
// 空模様を背景に映す。雨・雪・雲・霧は各情景の窓(バス停は空)の中に描く
const SKY = { clear: 'fair', partly: 'fair', cloudy: 'gray', fog: 'gray', snow: 'gray', rain: 'wet', storm: 'wet' };
const SVGNS = 'http://www.w3.org/2000/svg';
function drawWeather(now) {
  const b = document.body.dataset, on = cfg.wxScene && now?.kind;
  const key = on ? now.kind + ':' + Math.round(now.wind || 0) : '';
  if (on) { b.wx = now.kind; b.sky = SKY[now.kind]; b.phase = now.phase || 'day'; } else { delete b.wx; delete b.sky; delete b.phase; }
  if (S.wxKey === key) return;
  S.wxKey = key;
  const el = (g, tag, attrs, cls) => { const n = document.createElementNS(SVGNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); n.setAttribute('class', cls); g.appendChild(n); return n; };
  const wind = Math.min(Math.max(now?.wind || 0, 0), 15);
  for (const g of document.querySelectorAll('.wx-fx')) {
    g.replaceChildren();
    if (!on) continue;
    const [x, y, w, h] = g.dataset.box.split(' ').map(Number), rnd = (a, c) => a + Math.random() * c, k = now.kind, area = (w * h) / 16e4;
    const clouds = k === 'partly' ? 2 : k === 'clear' ? 0 : k === 'fog' ? 0 : 5;
    for (let i = 0; i < clouds; i++) {
      const cx = x + w * (i + 0.5) / clouds + rnd(-w * 0.06, w * 0.12), cy = y + h * rnd(0.08, k === 'partly' ? 0.2 : 0.35), r = Math.max(w * 0.13, 60);
      const c = el(g, 'path', { d: `M${cx - r} ${cy}a${r * 0.45} ${r * 0.34} 0 0 1 ${r * 0.5}-${r * 0.3}a${r * 0.55} ${r * 0.42} 0 0 1 ${r}-${r * 0.05}a${r * 0.4} ${r * 0.3} 0 0 1 ${r * 0.5} ${r * 0.35}z` }, 'wx-cloud');
      c.style.animationDelay = `-${rnd(0, 90).toFixed(0)}s`; c.style.animationDuration = `${(110 - wind * 5).toFixed(0)}s`;
    }
    if (k === 'fog') for (let i = 0; i < 3; i++) el(g, 'rect', { x: x - 60, y: y + h * (0.2 + i * 0.27), width: w + 120, height: h * 0.16, rx: h * 0.08 }, 'wx-fogband').style.animationDelay = `-${i * 37}s`;
    if (k === 'rain' || k === 'storm') {
      const dx = wind * 14, n = Math.round((k === 'storm' ? 34 : 22) * Math.max(area, 1));
      for (let i = 0; i < n; i++) {
        const px = rnd(x - dx, w + dx), py = rnd(y - h, h), r = el(g, 'path', { d: `M${px} ${py}l${(dx * 26 / h).toFixed(1)} 26` }, 'wx-rain');
        r.style.cssText = `--wx-dx:${dx}px;--wx-dy:${h}px;--wx-dur:${(k === 'storm' ? 0.6 : 0.9)}s;animation-delay:-${rnd(0, 1).toFixed(2)}s`;
      }
      if (k === 'storm') el(g, 'rect', { x, y, width: w, height: h }, 'wx-flash');
    }
    if (k === 'snow') {
      const dx = wind * 20 + 20, n = Math.round(26 * Math.max(area, 1));
      for (let i = 0; i < n; i++) {
        const f = el(g, 'circle', { cx: rnd(x - dx, w + dx), cy: rnd(y - h, h), r: rnd(2, 3.5).toFixed(1) }, 'wx-snow');
        f.style.cssText = `--wx-dx:${rnd(dx - 30, 60).toFixed(0)}px;--wx-dy:${h}px;--wx-dur:${rnd(6, 5).toFixed(1)}s;animation-delay:-${rnd(0, 11).toFixed(1)}s`;
      }
    }
  }
}
async function refreshToday() {
  try {
    if (cfg.useGeo && !cfg.geo) await locate().catch((e) => { note(e.message + ' 設定の「天気の場所」を使います。'); cfg.useGeo = false; $('#f-geo').checked = false; });
    const c = await (await fetch('/api/context?place=' + encodeURIComponent(placeParam()))).json();
    const w = c.weather;
    $('#today').textContent = `${c.date}(${c.wareki})` + (w ? ` ・ ${w.place} ${w.now.sky} ${w.now.temp}℃` : '');
    S.wxNow = w?.now || null; drawWeather(S.demoWx || S.wxNow);
  } catch {}
}

export { drawWeather, placeParam, refreshToday };
