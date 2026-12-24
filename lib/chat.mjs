// 話し相手モード: 1回の返事(/api/chat)
import { json, readBody } from './util.mjs';
import { context } from './today.mjs';
import { systemPrompt } from './persona.mjs';
import { llmInfo, llmStream } from './llm.mjs';
import { dialectLines } from './dialect.mjs';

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

export { handleChat };
