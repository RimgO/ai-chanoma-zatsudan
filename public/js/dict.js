// よく使う言葉(辞書): 文字起こしの修正、一覧、取り込みと書き出し
import { $, S, cfg, err, note } from './core.js';

const normKey = (s) => String(s).replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[A-Z]/g, (c) => c.toLowerCase());
function findLocalSpans(text, dict) {
  const byKey = new Map();
  for (const e of dict) {
    for (const a of e.aliases || []) {
      const k = normKey(a);
      if (!k) continue;
      const list = byKey.get(k) || [];
      if (!list.some((x) => x.word === e.word)) list.push(e);
      byKey.set(k, list);
    }
  }
  const keys = [...byKey.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return [];
  const norm = normKey(text), spans = [];
  for (let i = 0; i < norm.length;) {
    let hit = null;
    for (const k of keys) { if (norm.startsWith(k, i)) { hit = k; break; } }
    if (!hit) { i++; continue; }
    const matched = text.slice(i, i + hit.length), candidates = byKey.get(hit);
    if (!(candidates.length === 1 && matched === candidates[0].word)) spans.push({ start: i, end: i + hit.length, matched, candidates });
    i += hit.length;
  }
  return spans;
}
function applyLocalRules(text, spans) {
  let out = '', cur = 0;
  const changes = [];
  for (const sp of spans) {
    out += text.slice(cur, sp.start);
    if (sp.candidates.length === 1 && !sp.candidates[0].context && sp.candidates[0].word !== sp.matched) {
      out += sp.candidates[0].word;
      changes.push({ from: sp.matched, to: sp.candidates[0].word, method: 'rule' });
    } else out += sp.matched;
    cur = sp.end;
  }
  out += text.slice(cur);
  return { text: out, changes };
}
async function applyDict(raw) {
  if (!raw || !cfg.dict.length) return raw;
  const spans = findLocalSpans(raw, cfg.dict);
  if (!spans.length) return raw;
  const needsLaya = spans.some((sp) => sp.candidates.length > 1 || sp.candidates[0].context);
  let res;
  if (needsLaya && S.caps.laya) {
    try {
      const r = await fetch('/api/fix-transcript', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: raw, dict: cfg.dict, history: S.history.slice(-4) }),
      });
      if (r.ok) res = await r.json();
    } catch {}
  }
  res ??= applyLocalRules(raw, spans);
  if (res.changes?.length) {
    note('辞書で修正: ' + res.changes.map((c) => `「${c.from}」→「${c.to}」${c.method === 'laya' ? '(Laya)' : ''}`).join('、'));
  }
  return res.text || raw;
}
function saveDict() {
  localStorage.setItem('chanoma', JSON.stringify(cfg));
  renderDict();
  updateLayaBadge();
}
function updateLayaBadge() {
  const b = $('#laya-badge');
  if (!b) return;
  const n = cfg.dict.length ? cfg.dict.length + '語・' : '';
  b.className = 'sum-badge' + (S.caps.laya ? ' ok' : '');
  b.textContent = n + (S.caps.laya ? 'Laya連携中' : 'Laya未起動');
}
function renderDict() {
  const ul = $('#dict-list');
  if (!cfg.dict.length) { ul.innerHTML = '<li class="dict-empty">まだ登録がありません</li>'; return; }
  ul.replaceChildren(...cfg.dict.map((e, i) => {
    const li = document.createElement('li'); li.className = 'dict-item';
    const head = document.createElement('div'); head.className = 'dict-item-head';
    const b = document.createElement('b'); b.textContent = e.word;
    const mode = document.createElement('button');
    mode.type = 'button'; mode.className = 'dict-mode' + (e.context ? ' ctx' : '');
    mode.textContent = e.context ? '文脈(Laya)' : '即時置換';
    mode.title = 'クリックで即時置換 / 文脈で判断(Laya)を切り替え';
    mode.onclick = () => { cfg.dict[i].context = !cfg.dict[i].context; saveDict(); };
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'dict-del'; del.textContent = '×'; del.title = '削除';
    del.onclick = () => { cfg.dict.splice(i, 1); saveDict(); };
    head.append(b, mode, del);
    li.append(head);
    const meta = [];
    if (e.aliases?.length) meta.push(e.aliases.join('、'));
    if (e.note) meta.push(e.note);
    if (meta.length) { const m = document.createElement('div'); m.className = 'dict-meta'; m.textContent = meta.join(' ／ '); li.append(m); }
    return li;
  }));
}
function upsertDictEntry({ word, aliases = [], note: noteText = '', context = false }, { append = false } = {}) {
  const cleanWord = String(word || '').trim().slice(0, 40);
  if (!cleanWord) return null;
  const cleanAliases = [...new Set(aliases.map((s) => String(s).trim().slice(0, 40)).filter(Boolean))];
  const idx = cfg.dict.findIndex((x) => x.word === cleanWord);
  if (idx >= 0) {
    cfg.dict[idx] = {
      word: cleanWord,
      aliases: [...new Set([...(cfg.dict[idx].aliases || []), ...cleanAliases])],
      note: noteText || cfg.dict[idx].note || '',
      context: context || !!cfg.dict[idx].context,
    };
    return 'updated';
  }
  const entry = { word: cleanWord, aliases: cleanAliases, note: noteText, context: !!context };
  if (append) cfg.dict.push(entry); else cfg.dict.unshift(entry);
  return 'added';
}
$('#dict-form').onsubmit = (e) => {
  e.preventDefault();
  const word = $('#d-word').value.trim(); if (!word) return;
  const aliases = $('#d-aliases').value.split(/[,、，;\n|｜]+/);
  upsertDictEntry({ word, aliases, note: $('#d-note').value.trim(), context: $('#d-ctx').checked });
  $('#d-word').value = ''; $('#d-aliases').value = ''; $('#d-note').value = ''; $('#d-ctx').checked = false;
  saveDict();
};
$('#dict-import').onclick = () => $('#dict-file').click();
$('#dict-file').onchange = async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const r = await fetch('/api/dict/import?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || '取り込みに失敗しました');
    let added = 0, updated = 0;
    for (const entry of d.entries || []) {
      const st = upsertDictEntry(entry, { append: true });
      if (st === 'added') added++; else if (st === 'updated') updated++;
    }
    saveDict();
    note(`辞書を取り込みました(${(d.format || '').toUpperCase()}): 新規 ${added}件` + (updated ? `、更新 ${updated}件` : ''));
  } catch (ex) { err(ex.message || ex); }
};
$('#dict-export').onclick = () => {
  const esc = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = [['正しい表記', '読み・誤変換', '文脈メモ', '文脈で判断'],
    ...cfg.dict.map((e) => [e.word, (e.aliases || []).join('、'), e.note || '', e.context ? '1' : ''])];
  const csv = '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'chanoma-dict.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

export { applyDict, renderDict, saveDict, updateLayaBadge, upsertDictEntry };
