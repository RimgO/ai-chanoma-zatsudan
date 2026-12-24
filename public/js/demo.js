// デモ収録(アドレスに ?demo を付けたときだけ)
import { $, RATE, S, cfg, err, note } from './core.js';
import { ensurePlayer, player } from './audio.js';
import { EMO, loadZen, out } from './voice.js';
import { interrupt } from './turn.js';
import { onMicFrame, resample } from './mic.js';
import { hear, runDigest, setMode } from './listen.js';
import { sendUserText } from './topics.js';
import { start, stop } from './session.js';
import { startGaze, stopGaze } from './gaze.js';
import { refreshStatus } from './status.js';
import { drawWeather, refreshToday } from './weather.js';
import { gaze } from './gaze-read.js';

// 相手役の声も ZEN-TTS で合成し、その音を聞き取りへ直接流す。聞き取り・返事・読み上げは本番と同じ処理を通る。
// 画面(このタブ)と出ている音を1本の動画に収め、場面の開始時刻を JSON で添える。
const DEMO = new URLSearchParams(location.search);
const demoVoices = {};
function demoVoice(voice) {
  return demoVoices[voice] ??= import('../vendor/zen-tts/dist/index.js').then((m) =>
    m.ZenTts.load({ modelsUrl: 'vendor/zen-tts/models', cpuWasmUrl: 'vendor/zen-tts/cpu/tts-cpu.wasm', model: m.ztmUrl(voice) }));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms) { const t0 = performance.now(); while (!cond()) { if (performance.now() - t0 > ms) return false; await sleep(100); } return true; }
async function demoSay(voice, text) { // 合成した声をスピーカーに出しながら、同じ音を100msずつ聞き取りへ流す
  const tts = await demoVoice(voice), r = await tts.speak(text, { emotion: EMO.穏やかに });
  const pcm = resample(r.audio, r.sampleRate || 44100), step = RATE / 10;
  player.push(r.audio, r.sampleRate || 44100);
  demoSay.onStart?.(pcm.length / RATE);
  const t0 = performance.now() + 40, n = Math.ceil(pcm.length / step) + 14; // 終わりに1.4秒の無音を足して、発話の終わりを検出させる
  for (let i = 0; i < n; i++) {
    const f = new Float32Array(step); f.set(pcm.subarray(i * step, (i + 1) * step));
    await sleep(Math.max(0, t0 + i * 100 - performance.now()));
    onMicFrame(f);
  }
}
async function demoTalk(mark, voice, text) { // 相手役が話し、AIの返事が終わるまで待つ
  mark('user', text);
  const before = S.history.length;
  await demoSay(voice, text);
  if (!await waitFor(() => S.turn || S.history.length > before, 6000)) { note('デモ: 聞き取れなかったため、文字で渡しました'); mark('fallback', text); sendUserText(text); }
  mark('ai', '');
  await waitFor(() => !S.turn && !out.busy() && !S.pending.length, 120000);
  await sleep(900);
}
async function runDemo() {
  const btn = $('#demo-btn'), saved = localStorage.getItem('chanoma'), keep = { ...cfg };
  const script = await fetch('demo-script.json').then((r) => r.json()); // 台本。相手役のセリフと声はここで変えられる
  const me = DEMO.get('me') || script.voices?.me || 'kai', friend = DEMO.get('friend') || script.voices?.friend || 'hashiro';
  let rec = null, screen = null; const marks = [], chunks = [];
  const mark = (kind, text) => { marks.push({ t: rec ? Math.round(performance.now() - rec.t0) / 1000 : 0, kind, text }); };
  try {
    if (S.on) stop();
    await refreshStatus();
    if (!S.caps.zen) throw new Error('ZEN-TTS が用意されていません(npm start で取得されます)');
    btn.disabled = true; btn.textContent = '準備中…';
    Object.assign(cfg, { mode: 'talk', scene: 'chashitsu', tts: 'zen', face: true, wxScene: true, nudge: false, waitEnd: false, aizuchi: false,
      gaze: true, gazeDebug: false, gazeCal: null, lipGate: false, ageEst: !!script.gaze?.age, genderEst: false, dialect: false });
    stopGaze();
    document.body.dataset.scene = cfg.scene; setMode('talk'); S.demo = true; S.history = []; cfg.name = ''; // 呼び名は、デモの中で名乗って覚えてもらう
    ensurePlayer(); await player.ctx.resume();
    note('デモ: 声を読み込んでいます(' + me + ' / ' + friend + ' / ' + cfg.zenVoice + ')');
    await Promise.all([demoVoice(me), demoVoice(friend), loadZen()]);
    screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include' });
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    rec = new MediaRecorder(new MediaStream([...screen.getVideoTracks(), ...player.tap().getAudioTracks()]), { mimeType: mime, videoBitsPerSecond: 8e6, audioBitsPerSecond: 192e3 });
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    document.body.classList.add('demo-rec'); await sleep(600);
    rec.start(1000); rec.t0 = performance.now(); btn.textContent = '収録中…';

    // 1) 話し相手: 実際の天気の茶室で雑談する
    // 目線・在席・年代は、カメラを使わずに台本どおりの値で再現する(動画には「再現」と明記すること)。判定や切り替えは本番と同じ処理を通る
    const sim = { present: true, looking: true, tx: 0.5, ty: 0.42, x: 0.5, y: 0.42, mouth: false };
    gaze.sim = () => {
      if (!sim.present) return { present: false };
      sim.x += (sim.tx - sim.x) * 0.1; sim.y += (sim.ty - sim.y) * 0.1; // 目を移すときは、なめらかに動かす
      const j = () => (Math.random() - 0.5) * 0.012;
      return { present: true, looking: sim.looking, x: 0.5, y: 0.5, px: sim.x + j(), py: sim.y + j(), headX: 0, headY: 0, eyeL: 0, eyeU: 0, ix: 0.5, iy: 0, blink: false, yaw: 0, pitch: 0,
        mouth: sim.mouth ? 0.1 + 0.08 * Math.sin(performance.now() / 90) : 0.03 };
    };
    gaze.simAge = script.gaze?.age || 0;
    demoSay.onStart = (sec) => { mark('voice', sec.toFixed(2)); sim.mouth = true; setTimeout(() => { sim.mouth = false; }, sec * 1000); };
    const turnDone = async () => { await waitFor(() => S.turn, 15000); await waitFor(() => !S.turn && !out.busy(), 120000); await sleep(800); };

    // 1) こちらを5秒見ると、自動で話しはじめる
    mark('scene', 'talk'); mark('gaze-look', '');
    await startGaze();
    if (!await waitFor(() => S.on, 16000)) { mark('fallback', 'auto-start'); await start(); }
    mark('auto-start', ''); await turnDone();
    // 台本の {あいさつ} は、収録する時刻に合わせる
    const hr = new Date().getHours(), hello = hr >= 5 && hr < 10 ? 'おはようございます' : hr < 17 ? 'こんにちは' : 'こんばんは';
    const fill = (t) => String(t).replaceAll('{あいさつ}', hello);
    // 名乗って呼び名を覚えてもらい、そのまま雑談する
    for (const line of script.talk || []) await demoTalk(mark, me, fill(line));

    // 2) 話題の葉を見つめて選ぶ
    // 話題の候補は LLM が作るので、遅い機械では出るまで時間がかかる。出そろうのを待ってから選ぶ
    const leaves = () => $('#topics-leaves').querySelectorAll('.leaf');
    if (!await waitFor(() => leaves().length > 0, 90000)) mark('fallback', 'no-topics');
    const leaf = leaves()[script.gaze?.pickLeaf ?? 0] || leaves()[0];
    if (leaf) {
      const b = leaf.getBoundingClientRect(), n = S.history.length;
      mark('gaze-pick', leaf.textContent.trim());
      sim.tx = (b.left + b.width / 2) / innerWidth; sim.ty = (b.top + b.height / 2) / innerHeight;
      if (await waitFor(() => S.turn || S.history.length > n, 9000)) { mark('picked', ''); sim.tx = 0.5; sim.ty = 0.42; await waitFor(() => !S.turn && !out.busy() && !S.pending.length, 120000); await sleep(900); }
      else { mark('fallback', 'pick'); sim.tx = 0.5; sim.ty = 0.42; }
    }
    for (const line of script.afterPick || []) await demoTalk(mark, me, fill(line));

    // 3) 席を外すと聞き役になり、戻ってこちらを見ると話し相手に戻る
    interrupt(); mark('away', ''); sim.present = false;
    if (await waitFor(() => cfg.mode === 'listen', 40000)) { mark('auto-listen', ''); await sleep(3500); } else mark('fallback', 'away');
    sim.present = true; sim.looking = true; mark('back', '');
    if (await waitFor(() => cfg.mode === 'talk', 16000)) { mark('auto-talk', ''); await turnDone(); } else { mark('fallback', 'back'); setMode('talk'); }

    // 4) 現在地の方言に合わせる: 場所を台本の土地にして、設定を入れた状態で1往復する
    if (script.dialect?.place && script.dialect?.line) {
      interrupt(); Object.assign(cfg, { useGeo: false, place: script.dialect.place, dialect: true });
      mark('dialect', script.dialect.place); await refreshToday().catch(() => {}); await sleep(1200);
      await demoTalk(mark, me, fill(script.dialect.line));
      cfg.dialect = false;
    }

    // 5) 背景: 情景と空模様を切り替えて見せる(ここだけ天気を仮の値にする)
    interrupt();
    for (const [scene, kind, phase, wind] of [['living', 'rain', 'day', 5], ['busstop', 'snow', 'night', 2], ['chashitsu', 'clear', 'dusk', 1], ['busstop', 'storm', 'night', 9]]) {
      mark('wx', scene + ' ' + kind + ' ' + phase);
      document.body.dataset.scene = scene; S.demoWx = { kind, phase, wind }; drawWeather(S.demoWx); await sleep(4500);
    }
    S.demoWx = null; document.body.dataset.scene = 'living'; drawWeather(S.wxNow);

    // 6) 聞き役: つぶやきを声を出さずに聞き、要約と次のネタを出す
    mark('scene', 'listen');
    setMode('listen'); S.heard = []; S.digested = 0; S.summary = ''; await sleep(1500);
    for (const line of script.listen) {
      const v = line.who === 'friend' ? friend : me, t = line.text;
      mark(line.who === 'friend' ? 'friend' : 'user', t); const n = S.heard.length;
      await demoSay(v, t);
      if (!await waitFor(() => S.heard.length > n, 5000)) { mark('fallback', t); hear(t); }
      await sleep(line.pauseAfter || 500); // 間をあけても、AIは口をはさまない
    }
    mark('digest', ''); await runDigest(); await waitFor(() => !S.digesting, 90000);
    mark('digest-shown', ''); await sleep(8000);
    mark('end', '');
  } catch (e) { err('デモ収録: ' + (e.message || e)); }
  // 後片付け: 収録を止めて保存し、設定を元に戻す
  gaze.sim = null; gaze.simAge = 0; demoSay.onStart = null; stopGaze();
  S.demo = false; S.demoWx = null; if (S.on) stop();
  document.body.classList.remove('demo-rec');
  if (rec && rec.state !== 'inactive') { await new Promise((r) => { rec.onstop = r; rec.stop(); }); }
  screen?.getTracks().forEach((t) => t.stop());
  const save = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); };
  if (chunks.length) { save(new Blob(chunks, { type: 'video/webm' }), 'chanoma-demo.webm'); save(new Blob([JSON.stringify({ voices: { me, friend, ai: keep.zenVoice }, marks }, null, 2)], { type: 'application/json' }), 'chanoma-demo.json'); note('デモ: chanoma-demo.webm と chanoma-demo.json を保存しました'); }
  for (const k in cfg) delete cfg[k]; Object.assign(cfg, keep);
  if (saved == null) localStorage.removeItem('chanoma'); else localStorage.setItem('chanoma', saved);
  document.body.dataset.scene = cfg.scene; setMode(cfg.mode); drawWeather(S.wxNow);
  if (cfg.gaze) startGaze(); // ふだんの目線の検出に戻す
  btn.disabled = false; btn.textContent = 'デモを収録する';
}

export { DEMO, runDemo };
