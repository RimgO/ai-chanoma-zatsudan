// どこからも使う土台: 合言葉つきの fetch、設定(cfg)、状態(S)、記録(log・note・err)。ほかのファイルを取り込まない
// 合言葉つきで公開しているとき、/api/* の呼び出しに合言葉を添える(日本語も通るように符号化する)
const PASS_KEY = 'chanoma-pass', rawFetch = window.fetch.bind(window);
window.fetch = (u, o = {}) => (typeof u === 'string' && u.startsWith('/api/')
  ? rawFetch(u, { ...o, headers: { ...(o.headers || {}), 'x-chanoma-pass': encodeURIComponent(localStorage.getItem(PASS_KEY) || '') } }) : rawFetch(u, o));
const $ = (s) => document.querySelector(s);
const RATE = 24000; // speech.cpp の realtime が受け付けるサンプルレート
const cfg = Object.assign({ scene: 'chashitsu', gaze: false, gazeDebug: false, gazeCal: null, lipGate: true, ageEst: false, genderEst: false, gazeHi: false, wxScene: true, useGeo: false, geo: null, humor: true, face: true, mode: 'talk', asr: 'auto', tts: 'auto', zenVoice: 'marine', dialect: false, name: '', gen: '', place: '', voice: 'ono_anna', model: '', waitEnd: false, nudge: true, aizuchi: false, dict: [] },
  JSON.parse(localStorage.getItem('chanoma') || '{}'));
// 以前の版で保存された設定を、いまの形に直す
if (!['auto', 'sherpa', 'nano', 'speech'].includes(cfg.asr)) cfg.asr = 'auto';
if (!['auto', 'zen', 'speech', 'browser'].includes(cfg.tts)) cfg.tts = 'auto';
cfg.dialect = !!cfg.dialect; delete cfg.dialectArea;
if (!Array.isArray(cfg.dict)) cfg.dict = [];
const saveCfg = () => localStorage.setItem('chanoma', JSON.stringify(cfg)); // このブラウザの中にだけ残る
const S = {
  on: false, state: 'idle', caps: { asr: null, tts: null, vad: null, zen: false, sherpa: false, nano: false, laya: false }, asrMode: 'off', asrBusy: 0,
  history: [], turn: null, userSpeaking: false, held: false, pending: [], partial: '',
  heard: [], digested: 0, summary: '', digestAt: 0, digesting: false,
  topics: [], topicsAbort: null, queuedTopic: null,
  nudges: 0, interrupts: 0, justInterrupted: false, latency: null, aiDoneAt: 0, wsRetry: 0,
};
const waitSpeech = () => cfg.mode === 'talk' && cfg.waitEnd && !!S.turn;
function log(cls, text) {
  const el = document.createElement('div');
  el.className = 'msg ' + cls; el.textContent = text;
  $('#log').append(el); $('#log').scrollTop = 1e9;
  return el;
}
const note = (t) => log('note', t);
const err = (t) => { console.error(t); log('err', String(t)); };

export { $, PASS_KEY, RATE, S, cfg, err, log, note, saveCfg, waitSpeech };
