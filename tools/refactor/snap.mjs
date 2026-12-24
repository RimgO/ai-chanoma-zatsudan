// 使い方: node snap.mjs <リポジトリ> <出力先>  — いくつかの設定でサーバーを起動し、決まった要求の応答と LLM への要求を記録する
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url'; import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [repo, out] = process.argv.slice(2).map((p) => path.resolve(p)); fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
const req = (port, method, p, body, headers = {}) => new Promise((ok) => { const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(body != null ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => ok({ status: res.statusCode, type: res.headers['content-type'], coop: res.headers['cross-origin-opener-policy'], body: Buffer.concat(c) })); }); r.on('error', (e) => ok({ status: 0, body: Buffer.from(String(e)) })); if (body != null) r.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); else r.end(); });
const msgs = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `発言${i}です。今日はいい天気ですね。` }));
const chat = (profile, extra = {}) => ({ messages: [{ role: 'user', content: 'こんばんは。私のことは太郎さんと呼んでください。' }], profile, ...extra });
const P = { name: '太郎さん', era: '昭和', place: '金沢', humor: true, dict: [{ word: '茶の間', aliases: ['ちゃのま', 'チャノマ'], note: '部屋', context: false }, { word: '高田', aliases: ['たかだ'], note: '人名', context: true }] };
const common = [
  ['status', 'GET', '/api/status'], ['dialects', 'GET', '/api/dialects'], ['context-default', 'GET', '/api/context'], ['context-place', 'GET', '/api/context?place=' + encodeURIComponent('金沢')],
  ['context-geo', 'GET', '/api/context?place=' + encodeURIComponent('geo:34.70,135.50')], ['context-zzz', 'GET', '/api/context?place=zzz'],
  ['chat-plain', 'POST', '/api/chat', { messages: [{ role: 'user', content: 'やあ' }] }],
  ['chat-profile', 'POST', '/api/chat', chat(P)], ['chat-mood', 'POST', '/api/chat', chat(P, { mood: 'sad', emotionTag: true })],
  ['chat-long', 'POST', '/api/chat', { messages: msgs(31), profile: P, memo: 'x' }],
  ['chat-est', 'POST', '/api/chat', chat({ ...P, est: { age: 54, gender: 'male' } })], ['chat-est2', 'POST', '/api/chat', chat({ est: { age: '#x', gender: 'female' } })],
  ['chat-dialect-osaka', 'POST', '/api/chat', chat({ place: '大阪', dialect: { level: 'light' } })], ['chat-dialect-geo', 'POST', '/api/chat', chat({ place: 'geo:34.70,135.50', dialect: { level: 'light' } })],
  ['chat-dialect-strong', 'POST', '/api/chat', chat({ place: '東京', dialect: { level: 'strong', area: '津軽' } })], ['chat-dialect-off', 'POST', '/api/chat', chat({ place: '大阪', dialect: { level: '' } })],
  ['chat-hidden', 'POST', '/api/chat', { messages: [{ role: 'user', content: '(相手が席に戻ってきました)' }], profile: { name: '' } }],
  ['chat-bad', 'POST', '/api/chat', '{bad json'], ['chat-empty', 'POST', '/api/chat', {}],
  ['digest', 'POST', '/api/digest', { lines: ['今日、会議で提案したのに誰も何も言ってくれなくてさ。', '準備に三日もかけたんだよ。'], prevSummary: '前の要約', profile: P }], ['digest-empty', 'POST', '/api/digest', { lines: [] }],
  ['topics', 'POST', '/api/topics', { messages: msgs(4), profile: P, exclude: ['天気', 'お昼ごはん'] }], ['topics-fresh', 'POST', '/api/topics', { profile: { place: '金沢', est: { age: 70 } } }],
  ['fix', 'POST', '/api/fix-transcript', { text: '今日はちゃのまでたかださんとお茶をのんだ', dict: P.dict, history: ['前の文'] }],
  ['dict-xlsx', 'POST', '/api/dict/import?name=d.xlsx', fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'dict.xlsx'))], ['fix-nodict', 'POST', '/api/fix-transcript', { text: 'こんにちは' }],
  ['dict-csv', 'POST', '/api/dict/import?name=' + encodeURIComponent('辞書.csv'), Buffer.from('単語,読み,メモ\n茶の間,ちゃのま,部屋\n"囲炉裏, 炉",いろり,\n')], ['dict-bad', 'POST', '/api/dict/import?name=x.bin', Buffer.from([0, 1, 2, 3])],
  ['warmup', 'GET', '/api/warmup'], ['warmup-model', 'GET', '/api/warmup?model=gemma4:12b'], ['index-head', 'GET', '/'], ['static-404', 'GET', '/nope.js'], ['static-escape', 'GET', '/../server.mjs'], ['api-404', 'GET', '/api/nope'], ['speech', 'GET', '/speech/v1/models'],
];
const scenarios = [
  ['gemini', { GEMINI_API_KEY: 'gk' }, common],
  ['gemini-nothink', { GEMINI_API_KEY: 'gk', SNAP_GEMINI_400: '1', GEMINI_MODEL: 'gemini-x' }, common.filter((c) => /^(status|chat-plain|digest|topics)$/.test(c[0]))],
  ['ollama', {}, common.filter((c) => !/^context|^dict|^static|^index|dialect-(geo|strong|off)|^fix-nodict|chat-(bad|empty|est2|hidden)/.test(c[0]))],
  ['ollama-model', { OLLAMA_MODEL: 'nomic-embed-text' }, common.filter((c) => /^(status|chat-plain|warmup)$/.test(c[0]))],
  ['anthropic', { ANTHROPIC_API_KEY: 'ak' }, common.filter((c) => /^(status|chat-plain|chat-profile|chat-long|digest|topics|fix|warmup)$/.test(c[0]))],
  ['provider-forced', { ANTHROPIC_API_KEY: 'ak', GEMINI_API_KEY: 'gk', LLM_PROVIDER: 'gemini', PLACE: '大阪' }, common.filter((c) => /^(status|chat-plain|context-default)$/.test(c[0]))],
  ['laya', { GEMINI_API_KEY: 'gk', SNAP_LAYA: '1', LAYA_THRESHOLD: '0.5' }, common.filter((c) => /^(status|fix|fix-nodict|chat-profile)$/.test(c[0]))],
  ['pass', { GEMINI_API_KEY: 'gk', CHANOMA_PASS: 'ちゃのま' }, [['status-nopass', 'GET', '/api/status'], ['status-pass', 'GET', '/api/status', null, { 'x-chanoma-pass': encodeURIComponent('ちゃのま') }], ['chat-nopass', 'POST', '/api/chat', { messages: [{ role: 'user', content: 'やあ' }] }], ['chat-wrong', 'POST', '/api/chat', { messages: [{ role: 'user', content: 'やあ' }] }, { 'x-chanoma-pass': 'x' }], ['chat-pass', 'POST', '/api/chat', { messages: [{ role: 'user', content: 'やあ' }] }, { 'x-chanoma-pass': encodeURIComponent('ちゃのま') }], ['context-nopass', 'GET', '/api/context'], ['dialects-nopass', 'GET', '/api/dialects'], ['index-nopass', 'GET', '/']]],
  ['open', { GEMINI_API_KEY: 'gk', CHANOMA_PASS: 'pw', CHANOMA_OPEN_DATES: '2026-12-01, 2026-12-25', CHANOMA_IP_DAILY_MAX: '2' }, [['status', 'GET', '/api/status'], ['chat1', 'POST', '/api/chat', { messages: [{ role: 'user', content: 'やあ' }] }], ['topics2', 'POST', '/api/topics', {}], ['chat3-over', 'POST', '/api/chat', { messages: [{ role: 'user', content: 'やあ' }] }], ['context-ok', 'GET', '/api/context']]],
  ['closed', { GEMINI_API_KEY: 'gk', CHANOMA_PASS: 'pw', CHANOMA_OPEN_DATES: '2026-12-24', CHANOMA_DAILY_MAX: '1' }, [['status', 'GET', '/api/status'], ['chat-nopass', 'POST', '/api/chat', {}], ['chat1', 'POST', '/api/chat', { messages: [{ role: 'user', content: 'やあ' }] }, { 'x-chanoma-pass': 'pw' }], ['chat2-over', 'POST', '/api/digest', { lines: ['a'] }, { 'x-chanoma-pass': 'pw' }]]],
  ['cloud', { GEMINI_API_KEY: 'gk', CHANOMA_PASS: 'pw', CHANOMA_CLOUD: '1', LLM_PROVIDER: 'gemini', SNAP_WRAP: '1' }, [['status-nopass', 'GET', '/api/status'], ['status', 'GET', '/api/status', null, { 'x-chanoma-pass': 'pw' }], ['chat', 'POST', '/api/chat', chat(P), { 'x-chanoma-pass': 'pw' }], ['digest', 'POST', '/api/digest', { lines: ['a', 'b'] }, { 'x-chanoma-pass': 'pw' }], ['speech', 'GET', '/speech/v1/models', null, { 'x-chanoma-pass': 'pw' }], ['dialects', 'GET', '/api/dialects']]],
  ['cloud-nokey', { CHANOMA_CLOUD: '1', SNAP_WRAP: '1' }, [['status', 'GET', '/api/status'], ['chat', 'POST', '/api/chat', { messages: [{ role: 'user', content: 'やあ' }] }]]],
];
let port = 5300;
for (const [name, env, reqs] of scenarios) {
  port++; const dir = path.join(out, name); fs.mkdirSync(dir, { recursive: true }); const logFile = path.join(dir, '_llm.log');
  const args = ['--import', path.join(HERE, 'stub.mjs'), env.SNAP_WRAP ? path.join(HERE, 'wrap.mjs') : path.join(repo, 'server.mjs')];
  const child = spawn('node', args, { cwd: repo, env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), SPEECH_URL: 'http://127.0.0.1:1', SNAP_LOG: logFile, SNAP_REPO: repo, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errOut = ''; child.stderr.on('data', (d) => (errOut += d)); let stdOut = ''; child.stdout.on('data', (d) => (stdOut += d));
  for (let i = 0; i < 50; i++) { const r = await req(port, 'GET', '/api/dialects'); if (r.status) break; await new Promise((r2) => setTimeout(r2, 100)); }
  fs.writeFileSync(logFile, '');
  for (const [rn, method, p, body, headers] of reqs) {
    const r = await req(port, method, p, body ?? null, headers);
    let text = r.body.toString('utf8'); if (rn.startsWith('index')) text = `(${r.body.length >= 0 ? 'html' : ''}) title=${/<title>([^<]*)/.exec(text)?.[1]}`;
    fs.writeFileSync(path.join(dir, rn + '.txt'), `${r.status} ${r.type || ''} coop=${r.coop || ''}\n${text}\n`);
  }
  child.kill(); await new Promise((r) => child.on('exit', r));
  fs.writeFileSync(path.join(dir, '_stdout.txt'), stdOut.replace(new RegExp(String(port), 'g'), 'PORT')); if (errOut.trim()) fs.writeFileSync(path.join(dir, '_stderr.txt'), errOut.replace(/\(node:\d+\)/g, '(node)').replace(new RegExp(repo, 'g'), 'REPO'));
}
console.log('記録:', out, fs.readdirSync(out).map((d) => `${d}(${fs.readdirSync(path.join(out, d)).length})`).join(' '));
