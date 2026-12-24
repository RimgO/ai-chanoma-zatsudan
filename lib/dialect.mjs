// 土地の言葉(方言): 場所から都道府県を求め、LLM への指示と、地域ごとの言い回しの表(dialects/*.json)を用意する
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PLACE, ROOT } from './config.mjs';
import { cached, getJSON } from './util.mjs';
import { GEO, geocode } from './today.mjs';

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
const DIALECT_DIR = path.join(ROOT, 'dialects');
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

export { DIALECT_TABLES, dialectLines };
