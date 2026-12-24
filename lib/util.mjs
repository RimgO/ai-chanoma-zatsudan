// 小道具: JSON の応答、本文の読み取り、外部 API の取得、短い間の覚え置き(cache)
// ---------- 小道具 ----------
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const readBody = (req) => new Promise((ok, ng) => {
  if (req.rawBody) return ok(Buffer.from(req.rawBody)); // Cloud Functions では本文が読み取り済みで渡される
  const chunks = [];
  req.on('data', (c) => chunks.push(c)).on('end', () => ok(Buffer.concat(chunks))).on('error', ng);
});
const getJSON = async (url, ms = 4000) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
};
const cache = new Map();
const cached = async (key, ttlMs, fn) => {
  const hit = cache.get(key);
  if (hit && !hit.err && Date.now() - hit.at < ttlMs) return hit.v;
  if (hit?.err && Date.now() - hit.at < 60e3) throw hit.err; // 失敗も1分覚えて、毎ターン待たされないようにする
  try {
    const v = await fn();
    cache.set(key, { at: Date.now(), v });
    return v;
  } catch (err) { cache.set(key, { at: Date.now(), err }); throw err; }
};

export { cached, getJSON, json, readBody };
