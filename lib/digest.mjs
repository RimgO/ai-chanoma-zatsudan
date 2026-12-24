// 聞き役モード: 要約と次のネタ(/api/digest)
import { json, readBody } from './util.mjs';
import { context } from './today.mjs';
import { llmInfo, llmStream } from './llm.mjs';
import { dictPromptLines } from './dict.mjs';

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

export { handleDigest };
