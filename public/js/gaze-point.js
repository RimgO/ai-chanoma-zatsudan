// 目線: 画面のどこを見ているかを求め、話題の葉を見つめて選ぶ
import { $, S, cfg, note } from './core.js';
import { bull, bullPoint } from './bullseye.js';
import { gaze } from './gaze-read.js';

// One Euro フィルター: 動きが小さいときは強くならしてふらつきを消し、大きく動いたときは弱めて遅れを減らす
function oneEuro(minCut = 0.8, beta = 3, dCut = 1) {
  let x = null, dx = 0, t = 0; const alpha = (cut, dt) => 1 / (1 + 1 / (2 * Math.PI * cut * dt));
  return (v, now) => {
    if (x == null || now - t > 500) { x = v; dx = 0; t = now; return x; }
    const dt = Math.max(1e-3, (now - t) / 1000), d = (v - x) / dt; t = now;
    dx += alpha(dCut, dt) * (d - dx); x += alpha(minCut + beta * Math.abs(dx), dt) * (v - x);
    return x;
  };
}
function moveTo(r, t) { gaze.fx ||= oneEuro(); gaze.fy ||= oneEuro(); gaze.sx = gaze.fx(r.px, t); gaze.sy = gaze.fy(r.py, t); }
// 見ている位置の印を動かし、話題の葉に1秒とどまったら、その葉を選ぶ
const GAZE_DWELL_MS = 1000, GAZE_SLOW_TAU = 800, GAZE_DEAD_PX = 14, GAZE_STICK_PX = 44;
// 話題の木の近くでは狙いを定めやすくする: 追いかけ方を遅くする(時定数0.8秒)、小さな揺れ(14px以内)では印を動かさない、いったん乗った葉からは44px離れるまで外れない、印を葉の中心へ寄せて見せる
function gazePoint(r) {
  const dot = $('#gaze-dot'), now = performance.now();
  const p = !gaze.sim && r?.present ? bullPoint() : null, clamp = (v) => Math.max(0, Math.min(1, v));
  if (p) { // BullsEye の値。新しい値が届いたときだけ動かす(まばたきの最中は届かないので、その場にとどまる)
    r.px = clamp(p.x); r.py = clamp(p.y);
    if (p.at !== gaze.pAt) { gaze.pAt = p.at; moveTo(r, p.at); }
  } else if (r?.present && Number.isFinite(r.px) && !r.blink && !(bull.tracker && !gaze.sim)) moveTo(r, now); // BullsEye が使えないとき、読み込んでいるあいだは、顔の向きと黒目からのおおよその位置
  const has = r?.present && gaze.sx != null;
  let x = -1, y = -1;
  if (has) {
    const fx = gaze.sx * innerWidth, fy = gaze.sy * innerHeight, pb0 = $('#topics-branch').getBoundingClientRect();
    const inTree = cfg.mode === 'talk' && !gaze.cal && fx > pb0.left - 60 && fx < pb0.right + 60 && fy > pb0.top - 60 && fy < pb0.bottom + 60;
    if (inTree && gaze.vx != null) {
      const a = 1 - Math.exp(-Math.min(200, now - (gaze.vt || now)) / GAZE_SLOW_TAU), d = Math.hypot(fx - gaze.vx, fy - gaze.vy);
      if (d > GAZE_DEAD_PX) { const k = a * (d - GAZE_DEAD_PX) / d; gaze.vx += k * (fx - gaze.vx); gaze.vy += k * (fy - gaze.vy); } // 揺れの範囲を超えたぶんだけ、ゆっくり追う
    }
    else { gaze.vx = fx; gaze.vy = fy; } // 木の外では、そのまま速く追いかける
    gaze.vt = now; x = gaze.vx; y = gaze.vy;
  }
  // 葉は少し広めに当たりを取る。重なったら中心が近いほうを選ぶ
  let hit = null, best = 1e9, near = false;
  if (has && cfg.mode === 'talk' && !(S.demo && !gaze.sim) && !gaze.cal) {
    const pb = $('#topics-branch').getBoundingClientRect();
    near = x > pb.left - 60 && x < pb.right + 60 && y > pb.top - 60 && y < pb.bottom + 60;
    for (const el of [...$('#topics-leaves').querySelectorAll('.leaf'), $('#topics-refresh')]) {
      if (el.disabled) continue;
      const b = el.getBoundingClientRect(), pad = 16;
      if (x < b.left - pad || x > b.right + pad || y < b.top - pad || y > b.bottom + pad) continue;
      const d = Math.hypot(x - (b.left + b.width / 2), y - (b.top + b.height / 2));
      if (d < best) { best = d; hit = el; }
    }
    // いま乗っている葉からは、十分に離れるまで外れない(隣の葉との境目で行ったり来たりしないように)
    const cur = gaze.dwellEl;
    if (cur && cur !== hit && cur.isConnected && !cur.disabled) {
      const b = cur.getBoundingClientRect(), p = GAZE_STICK_PX;
      if (x > b.left - p && x < b.right + p && y > b.top - p && y < b.bottom + p) hit = cur;
    }
  }
  if (hit !== gaze.dwellEl) { gaze.dwellEl?.classList.remove('dwell'); gaze.dwellEl?.style.removeProperty('--dwell'); gaze.dwellEl = hit; gaze.dwellSince = now; }
  if (hit && now > (gaze.dwellHold || 0)) {
    const k = Math.min(1, (now - gaze.dwellSince) / GAZE_DWELL_MS);
    hit.classList.add('dwell'); hit.style.setProperty('--dwell', k.toFixed(2));
    if (k >= 1) { // 選んだ直後は、同じ葉を続けて選ばないよう少し休む
      hit.classList.remove('dwell'); hit.style.removeProperty('--dwell'); gaze.dwellEl = null; gaze.dwellHold = now + 2500;
      note(hit.id === 'topics-refresh' ? '目線で「別の話題」を選びました。' : '目線で話題を選びました: ' + hit.textContent.trim()); hit.click();
    }
  } else if (hit) gaze.dwellSince = now;
  dot.hidden = !(gaze.on && !gaze.cal && (cfg.gazeDebug || near));
  if (has) { // 葉に乗っているあいだは、印を葉の高さの中心に寄せて見せる
    const hb = hit?.getBoundingClientRect(), sy = hb ? hb.top + hb.height / 2 : y, sx = hb ? Math.max(hb.left + 17, Math.min(hb.right - 17, x)) : x;
    dot.style.transform = `translate(${sx.toFixed(0)}px, ${sy.toFixed(0)}px)`;
  }
  dot.classList.toggle('lost', !r?.present);
}

export { gazePoint };
