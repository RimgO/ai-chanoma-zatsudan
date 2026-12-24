// 目線の位置合わせ(マウスで13点)
import { $, cfg, note } from './core.js';
import { gazeDebugDraw, startGaze } from './gaze.js';
import { gaze } from './gaze-read.js';

// 画面の9か所に順に印を出す。印を見ながらクリックしてもらい、そのときの顔の向きと目の動きを集めて、
// 「向き・目の動き → 画面上の位置」の一次式を最小二乗で求める。結果は端末に保存する。
const gazeFeat = (r) => (r.ix != null ? [1, r.headX, r.headY, r.ix, r.iy] : [1, r.headX, r.headY, -r.eyeL / 3 + 0.5, -r.eyeU / 5]); // 顔の向きと黒目の位置
const CAL_V = 2, CAL_MS = 1500; // 1点につき1.5秒ぶん集める
const CAL_SHIFT = 0.05, CAL_SCALE = 0.12; // 位置合わせの最初の点から、顔の位置が映像の幅の5%以上、または顔の大きさ(カメラとの距離)が12%以上変わったら、最初からやり直す
const CAL_MOVE_EYE = 0.012, CAL_MOVE_HEAD = 0.015; // 見つめているあいだに、黒目の位置・顔の向きがこれ以上動いたら、その点をやり直す
const CAL_POINTS = [[.5, .5], [.1, .1], [.9, .1], [.9, .9], [.1, .9], [.5, .1], [.9, .5], [.5, .9], [.1, .5], [.3, .3], [.7, .3], [.7, .7], [.3, .7]];
function solveRidge(X, y, lam = 1e-4) { // (XᵀX + λI) w = Xᵀy を消去法で解く
  const n = X[0].length, A = Array.from({ length: n }, (_, i) => Array.from({ length: n + 1 }, (_, j) => j === n ? X.reduce((a, row, k) => a + row[i] * y[k], 0) : X.reduce((a, row) => a + row[i] * row[j], 0) + (i === j && i > 0 ? lam : 0)));
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) if (r !== c) { const k = A[r][c] / A[c][c]; for (let j = c; j <= n; j++) A[r][j] -= k * A[c][j]; }
  }
  return A.map((row, i) => row[n] / row[i]);
}
function calNote() {
  const c = cfg.gazeCal;
  $('#cal-note').textContent = c ? `位置合わせ済み(${c.at}、${c.n}点)。ずれの目安: 当てはめ 約${c.err}% / 未知の点 約${c.loo ?? '-'}% / ふらつき 約${c.jit ?? '-'}%(画面の大きさに対する割合)。座る位置や画面の大きさを変えたら、やり直してください` : 'まだ位置合わせをしていません。印はおおよその位置に出ます';
  $('#cal-clear').disabled = !c;
}
function calShow() {
  const [x, y] = CAL_POINTS[gaze.cal.i], t = $('#cal-target');
  t.style.left = x * 100 + '%'; t.style.top = y * 100 + '%';
  t.classList.remove('busy');
  const head = gaze.cal.notice || '赤い印を見ながら、印をクリックしてください'; gaze.cal.notice = '';
  $('#cal-msg').innerHTML = `${head}<small>${gaze.cal.i + 1} / ${CAL_POINTS.length} ・ クリックしたあと1.5秒、目を動かさずに見つづけます ・ 頭の位置は最後まで変えないでください ・ Esc でやめる</small>`;
}
function calEnd(msg) { gaze.cal = null; $('#cal').hidden = true; if (msg) note(msg); calNote(); gazeDebugDraw(); }
async function calStart() {
  if (!cfg.gaze) { cfg.gaze = true; $('#f-gaze').checked = true; localStorage.setItem('chanoma', JSON.stringify(cfg)); }
  if (!gaze.on) await startGaze();
  if (!gaze.on) return note('位置合わせを始められません。目線の検出が動いていません。');
  gaze.cal = { i: 0, X: [], S: [], tx: [], ty: [], buf: [], hbuf: [], head: null, until: 0 }; $('#cal').hidden = false; calShow(); $('#cal-target').focus();
}
$('#cal-target').onclick = () => { // クリックから1秒、印を見ているあいだの値を集める
  const c = gaze.cal; if (!c || c.until) return;
  c.buf = []; c.hbuf = []; c.until = performance.now() + CAL_MS; $('#cal-target').classList.add('busy');
  $('#cal-msg').innerHTML = `そのまま印を見つづけてください<small>${c.i + 1} / ${CAL_POINTS.length}</small>`;
};
function calTake() { // 集めた値の中央値を使う。見つめているあいだに目や顔が動いていたら、その点をやり直す
  const c = gaze.cal, buf = c.buf; c.until = 0; $('#cal-target').classList.remove('busy');
  const retry = (m) => { $('#cal-msg').innerHTML = `${m}<small>${c.i + 1} / ${CAL_POINTS.length} ・ もう一度、印を見ながらクリックしてください</small>`; };
  if (buf.length < 9) return retry('顔か目が見えていませんでした');
  const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1], col = (rows, k) => rows.map((f) => f[k]);
  const med = buf[0].map((_, k) => median(col(buf, k)));
  // 動いたかどうか: 1.5秒を3つに分け、それぞれの中央値のずれを見る(一瞬の目移りも、ゆっくりした流れも拾う)。細かいふらつきは中央値で消えるので引っかからない
  const n3 = Math.floor(buf.length / 3), parts = [buf.slice(0, n3), buf.slice(n3, 2 * n3), buf.slice(2 * n3)];
  const move = (k) => { const m = parts.map((p) => median(col(p, k))); return Math.max(...m) - Math.min(...m); };
  const eyeMove = Math.max(move(3), move(4)), headMove = Math.max(move(1), move(2));
  if (eyeMove > CAL_MOVE_EYE) return retry(`途中で目線が動きました(動き ${eyeMove.toFixed(3)})`);
  if (headMove > CAL_MOVE_HEAD) return retry(`途中で顔が動きました(動き ${headMove.toFixed(3)})`);
  // 頭の位置: 最初の点を基準にして、そこから大きく動いていたら、それまでの点は使えないので最初からやり直す
  if (c.hbuf.length >= 5) {
    const h = [0, 1, 2].map((k) => median(col(c.hbuf, k)));
    if (!c.head) c.head = h;
    else {
      const shift = Math.hypot(h[0] - c.head[0], h[1] - c.head[1]), scale = Math.abs(h[2] / c.head[2] - 1);
      if (shift > CAL_SHIFT || scale > CAL_SCALE) {
        const why = scale > CAL_SCALE ? `カメラとの距離が変わりました(${Math.round(scale * 100)}%)` : `頭の位置が動きました(映像の幅の${Math.round(shift * 100)}%)`;
        Object.assign(c, { i: 0, X: [], S: [], tx: [], ty: [], head: null, notice: `${why}。最初からやり直します` });
        return calShow();
      }
    }
  }
  const [x, y] = CAL_POINTS[c.i];
  c.X.push(med); c.S.push(buf); c.tx.push(x); c.ty.push(y); c.i++;
  if (c.i < CAL_POINTS.length) return calShow();
  const wx = solveRidge(c.X, c.tx), wy = solveRidge(c.X, c.ty);
  if (!wx || !wy) return calEnd('位置合わせに失敗しました。もう一度お試しください。');
  const dot = (w, f) => w.reduce((a, v, i) => a + v * f[i], 0), rms = (e) => Math.sqrt(e.reduce((a, v) => a + v, 0) / e.length), pct = (v) => Math.round(v * 100);
  // ずれの目安を3つ出す。当てはめ=合わせた点でのずれ / 未知の点=1点を抜いて合わせ、その点を当てたときのずれ(実際の使い心地に近い) / ふらつき=見つめているあいだの印の揺れ
  const fit = rms(c.X.map((f, k) => (dot(wx, f) - c.tx[k]) ** 2 + (dot(wy, f) - c.ty[k]) ** 2));
  const loo = rms(c.X.map((f, k) => { const X = c.X.filter((_, q) => q !== k), ax = solveRidge(X, c.tx.filter((_, q) => q !== k)), ay = solveRidge(X, c.ty.filter((_, q) => q !== k)); return ax && ay ? (dot(ax, f) - c.tx[k]) ** 2 + (dot(ay, f) - c.ty[k]) ** 2 : 0; }));
  const sd = (v) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); };
  const jit = median(c.S.map((rows) => Math.hypot(sd(rows.map((f) => dot(wx, f))), sd(rows.map((f) => dot(wy, f))))));
  const d = new Date(), at = `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  cfg.gazeCal = { v: CAL_V, wx, wy, head: c.head, n: c.X.length, err: pct(fit), loo: pct(loo), jit: pct(jit), at }; localStorage.setItem('chanoma', JSON.stringify(cfg)); gaze.sx = gaze.sy = null; gaze.fx = gaze.fy = null;
  calEnd(`目線の位置合わせが済みました(当てはめ 約${pct(fit)}% / 未知の点 約${pct(loo)}% / ふらつき 約${pct(jit)}%)。`);
}
$('#cal-start').onclick = () => calStart();
$('#cal-clear').onclick = () => { cfg.gazeCal = null; localStorage.setItem('chanoma', JSON.stringify(cfg)); gaze.sx = gaze.sy = null; calEnd('目線の位置合わせを消しました。'); };
addEventListener('keydown', (e) => { if (e.key === 'Escape' && gaze.cal) calEnd('位置合わせをやめました。'); });

export { CAL_SCALE, CAL_SHIFT, CAL_V, calNote, calTake, gazeFeat };
