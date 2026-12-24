// 音の再生: 割り込みで止める・待つ・小さくする
class Player {
  constructor() {
    this.ctx = new AudioContext();
    this.gain = this.ctx.createGain(); this.gain.connect(this.ctx.destination);
    this.side = this.ctx.createGain(); this.side.gain.value = 0.45; this.side.connect(this.ctx.destination);
    this.t = 0; this.live = new Set(); this.waiters = [];
  }
  tap() { const d = this.ctx.createMediaStreamDestination(); this.gain.connect(d); this.side.connect(d); return d.stream; } // 収録用に、出ている音をそのまま取り出す
  push(f32, rate) {
    const b = this.ctx.createBuffer(1, f32.length, rate); b.copyToChannel(f32, 0);
    const src = this.ctx.createBufferSource(); src.buffer = b; src.connect(this.gain);
    const at = Math.max(this.ctx.currentTime + 0.04, this.t);
    src.start(at); this.t = at + b.duration; this.live.add(src);
    src.onended = () => { this.live.delete(src); if (!this.live.size) this.flush(); };
    return at;
  }
  flush() { this.waiters.splice(0).forEach((r) => r()); }
  drained() { return this.live.size ? new Promise((r) => this.waiters.push(r)) : Promise.resolve(); }
  get busy() { return this.live.size > 0; }
  stop() {
    for (const s of this.live) { s.onended = null; try { s.stop(); } catch {} }
    this.live.clear(); this.t = 0; this.duck(1); this.ctx.resume(); this.flush();
  }
  pause() { this.ctx.suspend(); }
  resume() { this.ctx.resume(); }
  duck(v) { this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }
  playClip(buf) { const s = this.ctx.createBufferSource(); s.buffer = buf; s.connect(this.side); s.start(); }
}
let player = null; // ブラウザの決まりで、利用者の操作のあとに作る
const ensurePlayer = () => (player ??= new Player());
const pcmToF32 = (u8) => {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = new Float32Array(u8.byteLength >> 1);
  for (let i = 0; i < out.length; i++) out[i] = dv.getInt16(i * 2, true) / 32768;
  return out;
};
const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

export { concat, ensurePlayer, pcmToF32, player };
