// LLM: Ollama / Anthropic / Gemini を同じ形(文字の流れ)で呼ぶ
import { ANTHROPIC_KEY, ANTHROPIC_MODEL, CLOUD, GEMINI_KEY, GEMINI_MODEL, GEMINI_THINKING, GEMINI_URL, LLM_PROVIDER, OLLAMA, OLLAMA_MODEL } from './config.mjs';
import { getJSON } from './util.mjs';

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

export { llmInfo, llmStream, warmup };
