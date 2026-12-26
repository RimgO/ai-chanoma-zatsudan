// 目線の位置合わせ(BullsEye): 15点を目で追って合わせ、別の6点でずれを測る
import { $, cfg, note, saveCfg } from './core.js';
import { gazeDebugDraw, startGaze } from './gaze.js';
import { gaze } from './gaze-read.js';
import { bull, openBull } from './bullseye.js';

const CAL_V = 3;
function calNote() {
  const c = cfg.gazeCal, live = !!bull.fit;
  $('#cal-note').textContent = !c ? 'まだ位置合わせをしていません。印はおおよその位置に出ます'
    : `${live ? '位置合わせ済み' : '前回の位置合わせがあります'}(${c.at})。ずれの目安: 約${c.err}px(6点の中央値)、最大 約${c.max}px。` + (live ? 'ウィンドウの大きさや位置を変えたら、やり直してください' : '使うには、6点の確認が必要です');
  $('#cal-clear').disabled = !c; $('#cal-reuse').hidden = !c?.profile || live;
}
function say(text, sub = '') { const p = $('#cal-msg'); p.textContent = text; p.append(Object.assign(document.createElement('small'), { textContent: sub })); }
// 印を順に出す。見ているあいだの値を BullsEye が集め、十分に集まると次へ進む(クリックは要らない)
const game = (playTargets) => ({
  id: 'chanoma-dots', version: '1', requirements: { feedback: 'none', headPose: false },
  async run(ctx) {
    const m = Object.assign(document.createElement('div'), { className: 'cal-dot' }); ctx.mount.append(m);
    let head = '';
    try {
      return await playTargets(ctx, {
        show(i, p) { m.style.left = p.xNorm * 100 + '%'; m.style.top = p.yNorm * 100 + '%'; head = `印を目で追ってください ${i + 1} / 15`; },
        update(k, _ready, lost) { m.style.setProperty('--k', (1 - k).toFixed(2)); say(lost ? '顔をカメラに向けて、印を見つづけてください' : head, '頭はなるべく動かさないでください ・ Esc でやめる'); },
        collect() {},
      });
    } finally { m.remove(); }
  },
});
async function calRun(reuse) {
  if (gaze.cal) return;
  if (!cfg.gaze) { cfg.gaze = true; $('#f-gaze').checked = true; saveCfg(); }
  if (!gaze.on) await startGaze();
  if (gaze.on && !bull.tracker) { note('目線のモデルを読み込んでいます(約60MB)…'); await openBull(); }
  const t = bull.tracker;
  if (!t) return note('位置合わせを始められません。' + (bull.error || '目線の検出が動いていません。'));
  const ac = new AbortController(), opt = { mount: $('#cal'), signal: ac.signal };
  gaze.cal = { stop: () => ac.abort() }; bull.fit = null; bull.p = null; $('#cal').hidden = false; $('#cal-stop').focus();
  let msg = '';
  try {
    let fit = null;
    if (reuse) { try { fit = t.restoreProfile(cfg.gazeCal.profile, { sameCamera: true }); } catch { msg = '前回とウィンドウの大きさか位置が違うため、前回の位置合わせは使えません。「位置合わせをする」をやり直してください。'; return; } }
    else {
      const { playTargets } = await import('../vendor/bullseye/sdk/index.js');
      const r = await t.calibrate({ ...opt, preset: 'thorough', game: game(playTargets) });
      if (r.status !== 'calibrated') { msg = ac.signal.aborted ? '位置合わせをやめました。' : '位置合わせができませんでした。顔が明るく映る場所で、カメラの正面に座ってやり直してください。'; return; }
      fit = r.fit;
    }
    say('確認です。続けて6つの点を見てください', '合わせた結果のずれを測ります ・ Esc でやめる');
    const c = await t.validate(fit, opt), px = c.accuracy.cssPx;
    if (ac.signal.aborted) { msg = '位置合わせをやめました。'; return; }
    if (!c.accepted) { msg = !c.outcomes.every((o) => o.status === 'measured') ? '確認の点の一部を測れなかったため、この位置合わせは使いません。明るい場所で、まばたきを少なめにしてやり直してください。' : `ずれが大きいため(約${Math.round(px.median)}px)、この位置合わせは使いません。明るい場所で、頭を動かさずにやり直してください。`; t.reset(); return; }
    await t.start(fit); bull.fit = fit; gaze.sx = gaze.sy = gaze.fx = gaze.fy = null;
    const d = new Date();
    cfg.gazeCal = { v: CAL_V, at: `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`, err: Math.round(px.median), max: Math.round(px.p90), profile: t.exportProfile(fit) }; saveCfg();
    msg = `目線の位置合わせが済みました(ずれの目安 約${cfg.gazeCal.err}px、最大 約${cfg.gazeCal.max}px)。`;
  } catch (e) {
    msg = ac.signal.aborted || e.name === 'AbortError' ? '位置合わせをやめました。' : /Display or camera changed/.test(e.message) ? '途中でウィンドウの大きさか位置が変わりました。やり直してください。' : e.name === 'TimeoutError' ? '時間がかかりすぎたため、位置合わせをやめました。' : '位置合わせに失敗しました: ' + (e.message || e);
  } finally {
    gaze.cal = null; $('#cal').hidden = true;
    if (!bull.fit) try { bull.tracker?.reset(); } catch { /* すでに閉じている */ } // 使わない位置合わせは捨て、おおよその値に戻す
    if (msg) note(msg); calNote(); gazeDebugDraw();
  }
}
$('#cal-start').onclick = () => calRun(false);
$('#cal-reuse').onclick = () => calRun(true);
$('#cal-stop').onclick = () => gaze.cal?.stop();
$('#cal-clear').onclick = () => { cfg.gazeCal = null; saveCfg(); bull.fit = null; bull.tracker?.reset(); gaze.sx = gaze.sy = null; note('目線の位置合わせを消しました。'); calNote(); };
addEventListener('keydown', (e) => { if (e.key === 'Escape') gaze.cal?.stop(); });
addEventListener('bull-change', calNote);

export { CAL_V, calNote };
