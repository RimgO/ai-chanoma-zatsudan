// 目線と在席: 見つめたら話しはじめる、いなくなったら聞き役へ。上部の札と確認用の表示
import { $, S, cfg, err, note } from './core.js';
import { chip } from './view.js';
import { out } from './voice.js';
import { startTurn } from './turn.js';
import { setMode } from './listen.js';
import { start } from './session.js';
import { demogSync } from './demog.js';
import { gazePoint } from './gaze-point.js';
import { bull, bullCheck, bullPoint, closeBull, openBull } from './bullseye.js';
import { BACK } from './prompts.js';
import { gaze, gazeFrame, gazeFrameP, gazeRead } from './gaze-read.js';

// 映像は端末の中だけで処理し、保存も送信もしない。顔が30秒見つからなければ、話し相手から聞き役へ切り替える。
const GAZE_AWAY_MS = 30000, GAZE_START_MS = 5000, GAZE_QUIET_MS = 60000; // よそ見、または口が閉じたままが1分つづいたら聞き役へ // 30秒いなければ聞き役へ。5秒こちらを見ていれば話しはじめる

// 確認用の表示: 検出の状態
function gazeDebugDraw(r) {
  const dot = $('#gaze-dot'), box = $('#gaze-debug'), show = cfg.gazeDebug;
  box.hidden = !show; if (!gaze.on) dot.hidden = true;
  if (!show) return;
  const f = (v, n = 2) => (Number.isFinite(v) ? v.toFixed(n) : '-');
  if ((gaze.dbgN = (gaze.dbgN || 0) + 1) % 5 && r) return; // 文字の更新は5回に1回
  box.textContent = [
    '目線の確認',
    '設定    : ' + (cfg.gaze ? 'オン' : 'オフ(「カメラで目線と在席を見る」をオンにしてください)'),
    'モデル  : ' + (!S.caps.gaze ? '未取得(npm install → npm start)' : gaze.win || window.__gazeDetect ? '読み込み済み' : gaze.error ? '失敗' : '読み込み中/未開始'),
    'カメラ  : ' + (gaze.on ? `動作中 ${(gaze.win?.gazeSize() || []).join('x') || '-'} / ${f(gaze.fps, 1)}回毎秒` : gaze.error ? '使えません' : '停止'),
    gaze.error ? 'エラー  : ' + gaze.error : null,
    '顔      : ' + (!gaze.on ? '-' : r?.present ? (r.looking ? 'あり(こちらを見ている)' : 'あり(よそを見ている)') : 'なし'),
    r?.present ? `顔の向き: 左右 ${f(r.yaw, 0)}° 上下 ${f(r.pitch, 0)}° / ずれ ${f(r.headX)} ${f(r.headY)}` : null,
    r?.present ? `黒目    : 左右 ${f(r.ix, 3)} 上下 ${f(r.iy, 3)}` + (r.blink ? '(まばたき)' : '') : null,
    r?.present ? `印の位置: 横 ${f(r.px * 100, 0)}% 縦 ${f(r.py * 100, 0)}%` : null,
    r?.present && Number.isFinite(r.mouth) ? `口      : ${gaze.mouthMoving ? '動いている' : '止まっている'}(開き ${f(r.mouth)})` + (cfg.lipGate ? (gaze.muted ? ' → 聞き取りを止めています' : ' → 聞き取り中') : '') : null,
    'BullsEye: ' + ({ off: '停止', loading: '読み込み中', error: '使えません(' + bull.error + ')', ready: '動作中 ' + f(bull.hz, 1) + '回毎秒 / ' + (bull.tracker?.stats().cpuThreads || '-') + 'スレッド' }[bull.state]) + (bull.state === 'ready' && !bullPoint() ? '(いまは測れていません)' : ''),
    '位置合わせ: ' + (bull.fit ? `済み(${cfg.gazeCal?.at}) ずれの目安 約${cfg.gazeCal?.err}px` : cfg.gazeCal ? '前回のものがあります(6点の確認が必要)' : 'なし'),
  ].filter(Boolean).join('\n');
}
// 見ている位置をどのエンジンで求めているか(聞き取り・声・頭脳と同じ行に、いつも出す。デモの収録中は隠す)
function eyeChip() {
  const c = $('#c-eye'); c.hidden = !!gaze.sim || !!S.demo; if (c.hidden) return;
  const [ok, t] = !cfg.gaze ? [false, (S.caps.bullseye ? 'BullsEye' : 'MediaPipe') + '(カメラはオフ)']
    : !gaze.on ? (gaze.error ? [false, '使えません'] : [false, '準備中'])
    : bull.state === 'ready' ? [true, bull.fit ? 'BullsEye(位置合わせ済み)' : 'BullsEye(位置合わせ前)']
    : bull.state === 'loading' ? [false, 'MediaPipe(BullsEye を読み込み中)'] : [false, 'MediaPipe で代替(おおよその位置)'];
  if (c.textContent !== '目線のエンジン: ' + t) chip('#c-eye', ok, '目線のエンジン: ' + t);
}
function gazeChip() {
  eyeChip();
  const mc = $('#c-mouth'); mc.hidden = !gaze.on;
  if (gaze.on) { // 口の動き。聞き取りを止めているときは、それも示す
    const gated = cfg.lipGate && gaze.present && !gaze.mouthMoving;
    const ml = gaze.mouthLeft != null && gaze.mouthLeft < 30000 && gaze.mouthLeft > 0 ? `(あと${Math.ceil(gaze.mouthLeft / 1000)}秒で聞き役へ)` : gated ? '(聞き取りを休止)' : '';
    mc.textContent = !gaze.present || gaze.mouth == null ? '口: 見えません' : gaze.mouthMoving ? '口: 動いています' : '口: 止まっています' + ml;
    mc.classList.toggle('ok', gaze.present && gaze.mouthMoving); mc.classList.toggle('ng', gated);
  }
  const c = $('#c-gaze'); c.hidden = !gaze.on; if (!gaze.on) return;
  const now = performance.now(), away = now - gaze.lastSeen, left = Math.ceil((GAZE_AWAY_MS - away) / 1000);
  const wait = gaze.lookSince && gaze.armed && (!S.on || (gaze.autoListen && gaze.autoListen !== 'mouth')) ? Math.ceil((GAZE_START_MS - (now - gaze.lookSince)) / 1000) : 0;
  const lk = gaze.lookLeft != null && gaze.lookLeft < 30000 && gaze.lookLeft > 0 ? `(あと${Math.ceil(gaze.lookLeft / 1000)}秒で聞き役へ)` : '';
  c.textContent = gaze.present ? (gaze.looking ? (wait > 0 ? `目線: こちらを見ています(あと${wait}秒で話しはじめます)` : '目線: こちらを見ています') : '目線: よそを見ています' + lk)
    : cfg.mode === 'talk' && S.on && left > 0 && away > 5000 ? `目線: 姿が見えません(あと${left}秒で聞き役へ)` : '目線: 姿が見えません';
  c.classList.toggle('ok', gaze.present && gaze.looking); c.classList.toggle('ng', !gaze.present);
}
function gazeTick() {
  if (!gaze.on) return;
  let r = { present: false };
  try { if (gaze.sim) r = gaze.sim(); else if (window.__gazeDetect) r = window.__gazeDetect(); else { const res = gaze.win.gazeDetect(); r = res ? gazeRead(res) : { present: gaze.present, x: 0.5, y: 0.5, looking: gaze.looking }; } }
  catch (e) { if (gaze.error !== String(e.message || e)) { gaze.error = String(e.message || e); note('目線の検出でエラー: ' + gaze.error); } }
  bullCheck();
  { // 位置合わせが済んでいれば、「こちらを見ている」は目線の位置が画面の中(少し外まで)にあるかで決める。測れないときは顔の向きで決める
    const p = !gaze.sim && r.present && bull.fit ? bullPoint() : null;
    if (p?.exact) r.looking = p.x > -0.2 && p.x < 1.2 && p.y > -0.2 && p.y < 1.2;
  }
  gaze.present = !!r.present; gaze.looking = !!r.looking;
  { // 口の動き: 開きが変わったか、大きく開いていれば「動いている」。止まってから1.2秒は動いている扱いにして、言葉の切れ目で途切れないようにする
    const now = performance.now(), m = r.present && Number.isFinite(r.mouth) ? r.mouth : null;
    if (m != null && gaze.mouthPrev != null && (Math.abs(m - gaze.mouthPrev) > 0.02 || m > 0.18)) gaze.mouthAt = now;
    gaze.mouthPrev = m == null ? null : gaze.mouthPrev == null ? m : gaze.mouthPrev * 0.85 + m * 0.15; gaze.mouth = m; // 少し前の開きのならした値と比べる
    gaze.mouthMoving = now - (gaze.mouthAt || -1e9) < 1200;
  }
  const tn = performance.now(); gaze.fps = gaze.tPrev ? 0.8 * (gaze.fps || 4) + 0.2 * (1000 / (tn - gaze.tPrev)) : 4; gaze.tPrev = tn;
  gazePoint(r); gazeDebugDraw(r);
  const st = $('#listener').style;
  if (r.present) { // 相手のいる方へ目を向ける(カメラの映像は左右が逆なので反転する)
    gaze.lastSeen = performance.now();
    st.setProperty('--gx', (-(r.x - 0.5) * 12).toFixed(1) + 'px'); st.setProperty('--gy', ((r.y - 0.5) * 8).toFixed(1) + 'px');
  } else { st.removeProperty('--gx'); st.removeProperty('--gy'); }
  const now = performance.now();
  if (S.demo && !gaze.sim) return gazeChip();
  if (gaze.cal) { gaze.lookSince = 0; gaze.talkAt = now; return gazeChip(); } // 位置合わせのあいだは、話しはじめたり聞き役に変わったりしない
  if (cfg.mode === 'talk') gaze.autoListen = false;
  // 話し相手のあいだだけ数える。AIが話しているあいだは、口が閉じていて当然なので数え直す
  const talking = S.on && cfg.mode === 'talk';
  if (!talking) gaze.talkAt = now;
  if (r.present && r.looking) gaze.lookAt = now;
  if (S.turn || out.busy()) gaze.aiAt = now;
  const since = (...t) => now - Math.max(gaze.talkAt || 0, ...t.map((v) => v || 0));
  gaze.lookLeft = talking ? GAZE_QUIET_MS - since(gaze.lookAt) : null;
  gaze.mouthLeft = talking && r.present ? GAZE_QUIET_MS - since(gaze.mouthAt, gaze.aiAt) : null;
  const toListen = (why, msg) => { setMode('listen'); gaze.autoListen = why; note(msg); };
  if (talking && !r.present && now - gaze.lastSeen > GAZE_AWAY_MS) toListen('away', 'カメラの前に30秒いなかったので、聞き役に切り替えました。');
  else if (talking && gaze.lookLeft <= 0) toListen('look', '1分ほどこちらを見ていなかったので、聞き役に切り替えました。');
  else if (talking && gaze.mouthLeft != null && gaze.mouthLeft <= 0) toListen('mouth', '1分ほど口が閉じたままだったので、聞き役に切り替えました。');
  // 口が閉じたままで聞き役になった場合は、また話しはじめたら話し相手に戻す
  if (S.on && cfg.mode === 'listen' && gaze.autoListen === 'mouth') {
    gaze.mouthRun = gaze.mouthMoving ? (gaze.mouthRun || now) : 0;
    if (gaze.mouthRun && now - gaze.mouthRun > 1000) { gaze.autoListen = false; gaze.mouthRun = 0; setMode('talk'); note('話しはじめたので、話し相手に戻りました。'); }
  }
  // こちらを5秒見つづけたら話しはじめる。止まっているときは開始、不在で聞き役になっていたときは話し相手に戻す
  if (r.present && r.looking) gaze.lookSince ||= now; else { gaze.lookSince = 0; gaze.armed = true; }
  if (gaze.lookSince && gaze.armed && now - gaze.lookSince >= GAZE_START_MS && !gaze.starting) {
    if (!S.on) {
      gaze.starting = true; note('こちらを5秒見ていたので、話しはじめます。');
      if (cfg.mode !== 'talk') setMode('talk');
      Promise.resolve(start()).catch((e) => err(e.message || e)).finally(() => { gaze.starting = false; });
    } else if (gaze.autoListen && gaze.autoListen !== 'mouth' && cfg.mode === 'listen') {
      gaze.autoListen = false; setMode('talk'); note('戻ってきたので、話し相手に戻りました。'); if (!S.turn) startTurn(null, { greet: true, hidden: BACK });
    }
  }
  gazeChip();
}
async function startGaze() {
  if (gaze.on || (S.demo && !gaze.sim)) return;
  gaze.error = ''; eyeChip();
  try {
    if (!S.caps.gaze && !window.__gazeDetect && !gaze.sim) throw new Error('検出モデルがまだ取得されていません(npm install → npm start をやり直してください)');
    if (!window.__gazeDetect && !gaze.sim) { const w = await gazeFrame(); await w.gazeInit(1280, 720); gaze.win = w; }
    if (!cfg.gaze) { gaze.win?.gazeStop(); return; }
    gaze.sx = gaze.sy = null; gaze.on = true; gaze.armed = true; gaze.lookSince = 0; gaze.lastSeen = performance.now(); gaze.timer = setInterval(gazeTick, 40); // 毎秒25回
    demogSync(); openBull();
  } catch (e) {
    try { gazeFrameP?.then((w) => w.gazeStop()).catch(() => {}); } catch {}
    gaze.error = e.name === 'NotAllowedError' ? 'カメラの利用が許可されていません(ブラウザのサイト設定でカメラを許可してください)' : e.name === 'NotFoundError' ? 'カメラが見つかりません' : String(e.message || e).split('\n')[0].slice(0, 160);
    note('目線の検出を始められません: ' + gaze.error); gazeDebugDraw(); eyeChip();
  }
}
function stopGaze() {
  clearInterval(gaze.timer); gaze.on = false; gaze.present = false;
  gaze.cal?.stop(); closeBull(); gaze.win?.gazeStop(); demogSync();
  $('#listener').style.removeProperty('--gx'); $('#listener').style.removeProperty('--gy'); gazeChip(); gazeDebugDraw();
}

export { eyeChip, gazeDebugDraw, startGaze, stopGaze };
