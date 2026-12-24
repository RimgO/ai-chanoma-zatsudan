// 辞書の取り込み(/api/dict/import): CSV と XLSX を、依存パッケージなしで読む
import zlib from 'node:zlib';
import { json, readBody } from './util.mjs';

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

export { handleDictImport };
