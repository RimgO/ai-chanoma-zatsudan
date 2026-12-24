// よく使う言葉(辞書)による文字起こしの修正(/api/fix-transcript)。即時の置き換えと、Laya による文脈の判定
import { LAYA, LAYA_MODEL, LAYA_THRESHOLD } from './config.mjs';
import { json, readBody } from './util.mjs';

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

export { dictPromptLines, handleFixTranscript, layaInfo };
