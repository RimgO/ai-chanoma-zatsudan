// 話し相手モード: 話題の候補(/api/topics)
import { json, readBody } from './util.mjs';
import { context } from './today.mjs';
import { estLines } from './persona.mjs';
import { llmInfo, llmStream } from './llm.mjs';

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

export { handleTopics };
