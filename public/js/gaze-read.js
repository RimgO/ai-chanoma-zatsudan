// 目線: 隠した iframe の MediaPipe から、顔・瞳・口の値を読む
const gaze = { on: false, win: null, timer: null, lastSeen: 0, present: false, looking: false, lookSince: 0, armed: true, autoListen: false };
// MediaPipe は別の枠(gaze-frame.html)で動かす。聞き取りの sherpa-onnx と同じ window に置くと、どちらも window.Module を使って互いを壊すため
let gazeFrameP = null;
function gazeFrame() {
  return gazeFrameP ??= new Promise((ok, ng) => {
    const f = Object.assign(document.createElement('iframe'), { src: 'gaze-frame.html', title: '目線の検出', allow: 'camera' });
    f.setAttribute('aria-hidden', 'true'); f.style.cssText = 'position:fixed;left:-10px;top:-10px;width:4px;height:4px;border:0;opacity:0;pointer-events:none';
    f.onerror = () => ng(new Error('目線の検出の枠を開けません'));
    document.body.appendChild(f);
    const t0 = performance.now(), wait = setInterval(() => {
      if (f.contentWindow?.gazeReady) { clearInterval(wait); ok(f.contentWindow); }
      else if (performance.now() - t0 > 20000) { clearInterval(wait); f.remove(); ng(new Error('目線の検出の部品を読み込めません')); }
    }, 100);
  }).catch((e) => { gazeFrameP = null; throw e; });
}
// 検出結果を「いるか・画面を見ているか・どこにいるか」に直す(テストから差し替えられるよう window.__gazeDetect を優先)
function gazeRead(res) {
  const lm = res?.faceLandmarks?.[0];
  if (!lm) return { present: false };
  const m = res.facialTransformationMatrixes?.[0]?.data, deg = 180 / Math.PI;
  const yaw = m ? Math.atan2(m[8], m[10]) * deg : 0, pitch = m ? Math.asin(Math.max(-1, Math.min(1, -m[9]))) * deg : 0;
  const bs = Object.fromEntries((res.faceBlendshapes?.[0]?.categories || []).map((c) => [c.categoryName, c.score]));
  const side = Math.max(bs.eyeLookOutLeft || 0, bs.eyeLookOutRight || 0), down = Math.max(bs.eyeLookDownLeft || 0, bs.eyeLookDownRight || 0);
  // 見ているおおよその位置(0〜1)。顔の向きは鼻先が顔の中心からどれだけずれているか、目の動きは表情の係数から出す。位置合わせはしていない
  const cx = (lm[234].x + lm[454].x) / 2, w = Math.abs(lm[454].x - lm[234].x) || 1e-6, eyeY = (lm[33].y + lm[263].y) / 2, h = Math.abs(lm[13].y - eyeY) || 1e-6;
  const headX = (lm[1].x - cx) / w, headY = (lm[1].y - (eyeY + lm[13].y) / 2) / h; // 映像は左右が逆。鼻が映像の左へ寄る=画面の右を向いている
  const eyeL = ((bs.eyeLookOutLeft || 0) + (bs.eyeLookInRight || 0) - (bs.eyeLookInLeft || 0) - (bs.eyeLookOutRight || 0)) / 2; // 正=本人の左(画面の左)を見ている
  const eyeU = ((bs.eyeLookUpLeft || 0) + (bs.eyeLookUpRight || 0) - (bs.eyeLookDownLeft || 0) - (bs.eyeLookDownRight || 0)) / 2;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  // 黒目の位置: 目頭と目尻のあいだのどこに黒目の中心があるか(映像上の右目=33/133/468、左目=362/263/473)。上下は目の幅で割って、まばたきの影響を減らす
  let ix = null, iy = null;
  if (lm.length > 473) {
    const eye = (a, b, c) => { const wd = (lm[b].x - lm[a].x) || 1e-6; return [(lm[c].x - lm[a].x) / wd, (lm[c].y - (lm[a].y + lm[b].y) / 2) / Math.abs(wd)]; };
    const R = eye(33, 133, 468), L = eye(362, 263, 473); ix = (R[0] + L[0]) / 2; iy = (R[1] + L[1]) / 2;
  }
  const blink = Math.max(bs.eyeBlinkLeft || 0, bs.eyeBlinkRight || 0) > 0.5;
  const mouth = Math.max(bs.jawOpen || 0, Math.abs(lm[14].y - lm[13].y) / h); // 口の開き(あごの開きの係数と、上下の唇のすき間の大きいほう)
  return { present: true, mouth, x: lm[1].x, y: lm[1].y, looking: Math.abs(yaw) < 25 && Math.abs(pitch) < 22 && side < 0.6 && down < 0.75,
    px: clamp(0.5 - headX * 2.6 - (ix != null ? (ix - 0.5) * 3 : eyeL * 0.9)), py: clamp(0.5 + (headY - 0.12) * 2.2 + (iy != null ? iy * 5 : -eyeU * 0.9)), ix, iy, blink, fcx: cx, fcy: (eyeY + lm[13].y) / 2, fw: w, yaw, pitch, headX, headY, eyeL, eyeU };
}

export { gaze, gazeFrame, gazeFrameP, gazeRead };
