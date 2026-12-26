// サーバーの状態を読み、使える方式を画面に出す
import { $, S, cfg, err, note } from './core.js';
import { chip } from './view.js';
import { asrEngine, engine, loadZen } from './voice.js';
import { updateLayaBadge } from './dict.js';
import { askPass } from './pass.js';

async function refreshStatus() {
  try {
    const st = await (await fetch('/api/status')).json();
    askPass(st);
    if (!S.dialectsShown) { S.dialectsShown = true; fetch('/api/dialects').then((r) => r.json()).then((d) => { const n = $('#dialect-note'); if (n && d.tables?.length) n.textContent += '。言い回しの表がある地域: ' + d.tables.map((t) => t.name).join('、'); }).catch(() => { S.dialectsShown = false; }); }
    S.caps = { asr: st.speech.asr, tts: st.speech.tts, vad: st.speech.vad, zen: !!st.zen, sherpa: st.sherpa || false, nano: !!st.nano, gaze: !!st.gaze, demog: !!st.demog, laya: !!st.laya?.ok };
    $('#gaze-note').textContent = S.caps.gaze ? '映像は端末の中だけで処理し、保存も送信もしません。5秒こちらを見ると話しはじめます。30秒いない、または1分ほどよそ見か口を閉じたままだと、聞き役に切り替えます。話題の葉を1秒見つめると、その話題を選びます' : '検出モデルがまだ取得されていません。ターミナルで npm install → npm start をやり直してください';
    updateLayaBadge();
    const on = $('#f-asr option[value=nano]'); on.hidden = on.disabled = !!st.cloud; // 公開先では選べない
    const ae = asrEngine();
    if (!S.on) chip('#c-asr', ae !== 'off', ae === 'speech' ? '聞き取り: ' + st.speech.asr : ae === 'nano' ? '聞き取り: Fun-ASR-Nano (手元のPC)' : ae === 'sherpa' ? '聞き取り: sherpa-onnx ReazonSpeech' : cfg.asr !== 'speech' ? '聞き取り: sherpa-onnx 未取得(npm run vendor:sherpa)' : '聞き取り: なし(文字入力のみ)');
    const eng = engine();
    chip('#c-tts', eng !== 'browser', eng === 'speech' ? '声: ' + st.speech.tts : eng === 'zen' ? '声: ZEN-TTS (' + cfg.zenVoice + ')' : '声: ブラウザ内蔵で代替');
    $('#credit').hidden = eng !== 'zen';
    if (eng === 'zen' && S.on) loadZen();
    chip('#c-llm', !!st.llm.model, st.llm.model ? '頭脳: ' + (st.llm.models.includes(cfg.model) ? cfg.model : st.llm.model) : '頭脳: 未設定');
    if (st.llm.hint) note(st.llm.hint);
    $('#f-place').placeholder = st.defaultPlace;
    $('#f-model').replaceChildren(...st.llm.models.map((m) => new Option(m, m, false, m === cfg.model)));
  } catch (e) { err('サーバーに接続できません: ' + e.message); }
}
function warmLlm() { // モデルを先にメモリへ載せる
  fetch('/api/warmup?model=' + encodeURIComponent(cfg.model)).then((r) => r.json()).then((d) => { if (d.ok && d.ms > 3000) note(`頭脳(${d.model})の読み込みに ${(d.ms / 1000).toFixed(0)}秒かかりました`); }).catch(() => {});
}

export { refreshStatus, warmLlm };
