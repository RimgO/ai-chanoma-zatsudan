// 相づち: 相手の相づちの見分けと、聞いているあいだに打つ短い声
import { RATE, S } from './core.js';
import { pcmToF32, player } from './audio.js';
import { ttsRequest } from './voice.js';

const AIZUCHI = /^((うん|はい|ええ|へえ|へ|ほう|ほ|ふーん|ふうん|ふ|そう|そうか|そっか|そうなんだ|そうですね|そうですか|なるほど|あ|ああ|お|おお|まじ|たしかに|確かに|ですね|ね)[ー〜っん]*)+$/;
function aiAizuchi() {
  if (!S.userSpeaking || S.turn || !clips.length) return;
  player.playClip(clips[Math.floor(Math.random() * clips.length)]);
  S.aizuchiTimer = setTimeout(aiAizuchi, 5000);
}
const clips = [];
async function loadClips() {
  if (!S.caps.tts || clips.length) return;
  for (const w of ['うん', 'へえ', 'なるほど', 'うんうん']) {
    try {
      const r = await ttsRequest(w); if (!r.ok) continue;
      const f = pcmToF32(new Uint8Array(await r.arrayBuffer())), rate = Number(r.headers.get('x-sample-rate')) || RATE;
      const b = player.ctx.createBuffer(1, f.length, rate); b.copyToChannel(f, 0); clips.push(b);
    } catch {}
  }
}

export { AIZUCHI, aiAizuchi, loadClips };
