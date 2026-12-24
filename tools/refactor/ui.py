# 画面の主要な流れを通し、結果(文字・設定・サーバーへの要求)を JSON に記録する。リファクタリングの前後で照合する
import sys, time, json, re, subprocess, os
from playwright.sync_api import sync_playwright
repo, out = os.path.abspath(sys.argv[1]), sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
STUB = """
export const ztmUrl = (v) => 'stub://' + v;
export class ZenTts {
  static async load(o) { const t = new ZenTts(); t.backend = 'stub'; t.voice = o.model; (window.__zenLoads ??= []).push(o.model); return t; }
  async speak(text, o) { (window.__calls ??= []).push(this.voice + ':' + text); const n = 4410; const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = Math.sin(i / 30) * 0.05; return { audio: a, sampleRate: 44100 }; }
  destroy() {}
}
"""
def server(port, env):
    e = dict(os.environ, PORT=str(port), SPEECH_URL='http://127.0.0.1:1', GEMINI_API_KEY='gk', **env)
    p = subprocess.Popen(['node', '--import', os.path.join(HERE, 'stub.mjs'), 'server.mjs'], cwd=repo, env=e, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1.5); return p
SNAP = """() => { const t = (q) => { const e = document.querySelector(q); return e ? e.innerText.replace(/\\s+/g, ' ').trim() : null; };
  const strip = (s) => s && s.replace(/\\d{1,2}:\\d{2}(:\\d{2})?/g, 'TIME');
  return { caption: t('#caption'), face: t('#faceState'), state: t('#state'), sub: t('#sub'), today: strip(t('#today')), chips: ['#c-asr', '#c-tts', '#c-llm', '#c-gaze', '#c-mouth', '#c-age'].map(t), toggle: t('#toggle'),
    body: document.body.className + ' | ' + JSON.stringify(document.body.dataset), leaves: [...document.querySelectorAll('#topics-leaves .leaf')].map((e) => e.innerText.trim()), hint: t('#topics-hint'),
    digest: [strip(t('#dg-time')), t('#dg-summary'), t('#dg-topics')], passHidden: document.querySelector('#pass').hidden, passMsg: t('#pass-msg'), name: document.querySelector('#f-name').value,
    notes: [t('#gaze-note'), t('#cal-note'), t('#demog-note'), t('#dialect-note'), t('#laya-badge'), t('#credit'), t('#author')], dict: t('#dict-list'),
    log: [...document.querySelectorAll('#log > *')].slice(-6).map((e) => strip(e.innerText.replace(/\\s+/g, ' ').trim())) }; }"""
FORM = """() => Object.fromEntries([...document.querySelectorAll('#settings input, #settings select, #dict-panel input')].filter((e) => e.id).map((e) => [e.id, e.type === 'checkbox' ? e.checked : e.type === 'file' ? null : e.value + (e.tagName === 'SELECT' ? ' /' + [...e.options].map((o) => o.value + (o.disabled ? '!' : '')).join(',') : '')]))"""
CFG = "() => { const c = JSON.parse(localStorage.getItem('chanoma') || 'null'); if (c) { delete c.geo; } return c; }"
trace = {}
def run(pw, port, name, init_cfg, steps, url='/'):
    b = pw.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
    ctx = b.new_context(viewport={'width': 1512, 'height': 806}); pg = ctx.new_page(); errs = []; reqs = []
    pg.on('pageerror', lambda e: errs.append(str(e)[:300])); pg.on('console', lambda m: errs.append('console.error ' + m.text[:200]) if m.type == 'error' and 'Failed to load resource' not in m.text and 'favicon' not in m.text else None)
    def onreq(r):
        if '/api/' in r.url and r.method == 'POST':
            try: body = json.loads(r.post_data or 'null')
            except Exception: body = '(binary)'
            reqs.append([re.sub(r'^.*?/api/', '/api/', r.url), body])
    pg.on('request', onreq)
    pg.route('**/vendor/zen-tts/dist/index.js', lambda r: r.fulfill(body=STUB, content_type='text/javascript'))
    if init_cfg is not None: pg.add_init_script("if (!sessionStorage.getItem('__i')) { sessionStorage.setItem('__i', '1'); localStorage.setItem('chanoma', %s); }" % json.dumps(json.dumps(init_cfg)))
    pg.add_init_script("window.__gazeDetect = () => window.__g || { present: false };")
    pg.goto(f'http://127.0.0.1:{port}{url}'); time.sleep(3.0)
    T = {'load': pg.evaluate(SNAP), 'form': pg.evaluate(FORM), 'cfg0': pg.evaluate(CFG)}
    steps(pg, T)
    T['errs'] = errs; T['reqs'] = reqs; T['tts'] = pg.evaluate("() => [window.__zenLoads || [], window.__calls || []]"); T['cfg'] = pg.evaluate(CFG)
    trace[name] = T; b.close()
def say(pg, text, wait=3.0):
    pg.fill('#text', text); pg.press('#text', 'Enter'); time.sleep(wait)
def openall(pg): pg.evaluate("() => document.querySelectorAll('details').forEach((d) => (d.open = true))")

def talk(pg, T):
    say(pg, 'こんばんは'); T['t1'] = pg.evaluate(SNAP)
    say(pg, '私のことは、太郎さんと呼んでください。'); T['t2'] = pg.evaluate(SNAP)
    say(pg, 'タクシーを呼んでください'); T['t3'] = pg.evaluate(SNAP)
    pg.evaluate("() => document.querySelector('#topics-leaves .leaf')?.click()"); time.sleep(3); T['leaf'] = pg.evaluate(SNAP)
    pg.click('#topics-refresh'); time.sleep(2.5); T['refresh'] = pg.evaluate(SNAP)
    pg.click('#toggle'); time.sleep(4); T['on'] = pg.evaluate(SNAP)
    pg.click('#toggle'); time.sleep(1); T['off'] = pg.evaluate(SNAP)
def listen(pg, T):
    pg.click('label[for=m-listen], #m-listen', force=True); time.sleep(.6); T['l0'] = pg.evaluate(SNAP)
    say(pg, '今日、会議で提案したのに誰も何も言ってくれなくてさ。', 1.0); say(pg, '準備に三日もかけたんだよ。', 1.0); T['l1'] = pg.evaluate(SNAP)
    pg.click('#dg-refresh'); time.sleep(3); T['l2'] = pg.evaluate(SNAP)
    pg.click('label[for=m-talk], #m-talk', force=True); time.sleep(.6); T['l3'] = pg.evaluate(SNAP)
def settings(pg, T):
    openall(pg)
    for cid in pg.evaluate("() => [...document.querySelectorAll('#settings input[type=checkbox]')].map((e) => e.id)"):
        if cid in ('f-gaze', 'f-geo'): continue
        pg.evaluate("(id) => document.getElementById(id).click()", cid); time.sleep(.15)
    T['toggled'] = pg.evaluate(CFG); T['toggledForm'] = pg.evaluate(FORM); T['s1'] = pg.evaluate(SNAP)
    for sid in pg.evaluate("() => [...document.querySelectorAll('#settings select')].map((e) => e.id)"):
        for v in pg.evaluate("(id) => [...document.getElementById(id).options].filter((o) => !o.disabled).map((o) => o.value)", sid):
            pg.select_option('#' + sid, v); time.sleep(.25)
        T['sel-' + sid] = [pg.evaluate(CFG), pg.evaluate("() => document.body.className + ' | ' + JSON.stringify(document.body.dataset)"), pg.evaluate("() => ['#c-asr', '#c-tts', '#c-llm'].map((q) => document.querySelector(q).innerText)")]
    for iid, v in (('f-name', 'はなこ'), ('f-place', '大阪'), ('f-wait', None), ('f-nudge', None)):
        if v is None:
            typ = pg.evaluate("(id) => { const e = document.getElementById(id); return e.type + ':' + e.min + ':' + e.max; }", iid); T['typ-' + iid] = typ
            if typ.startswith('range') or typ.startswith('number'): pg.evaluate("(id) => { const e = document.getElementById(id); e.value = e.max || 3; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }", iid)
        else: pg.fill('#' + iid, v); pg.press('#' + iid, 'Tab')
        time.sleep(.4)
    time.sleep(2.5); T['s2'] = pg.evaluate(SNAP); T['s2cfg'] = pg.evaluate(CFG)
    # 辞書: 追加 → 一覧 → 文字入力での置き換え
    pg.fill('#d-word', '茶の間'); pg.fill('#d-aliases', 'ちゃのま, チャノマ'); pg.fill('#d-note', '部屋'); pg.evaluate("() => document.querySelector('#dict-form').requestSubmit()"); time.sleep(.5)
    T['dict1'] = pg.evaluate(SNAP)['dict']; say(pg, '今日はちゃのまでお茶をのんだ'); T['dict2'] = pg.evaluate(SNAP)
    pg.reload(); time.sleep(3); openall(pg); T['reload'] = pg.evaluate(SNAP); T['reloadForm'] = pg.evaluate(FORM)
def gaze(pg, T):
    openall(pg); T['g0'] = pg.evaluate(SNAP)
    G = "{ present: true, x: .5, y: .5, looking: true, px: .5, py: .5, yaw: 0, pitch: 0, headX: 0, headY: 0, eyeL: 0, eyeU: 0, ix: .5, iy: 0, blink: false, mouth: 0, fcx: .5, fcy: .5, fw: .3 }"
    pg.evaluate("() => { window.__g = %s; }" % G); time.sleep(2.0); T['g1'] = pg.evaluate(SNAP)['chips']
    time.sleep(4.5); T['g2-autostart'] = pg.evaluate(SNAP)
    pg.evaluate("() => { window.__g = { present: false }; }"); time.sleep(2); c = pg.evaluate(SNAP)['chips']; T['g3-away'] = [re.sub(r'\d+', 'N', x) if x else x for x in c]
    pg.evaluate("() => { window.__g = %s; }" % G); time.sleep(1.5)
    # 葉を見つめて選ぶ
    pos = pg.evaluate("() => { const r = document.querySelector('#topics-leaves .leaf').getBoundingClientRect(); return [(r.x + r.width / 2) / innerWidth, (r.y + r.height / 2) / innerHeight]; }")
    pg.evaluate("([x, y]) => { window.__g = { ...window.__g, px: x, py: y }; }", pos); time.sleep(3.5); T['g4-dwell'] = pg.evaluate(SNAP)
    pg.click('#toggle'); time.sleep(.8)
def passflow(pg, T):
    T['p0'] = pg.evaluate(SNAP); pg.fill('#pass-input', 'まちがい'); pg.press('#pass-input', 'Enter'); time.sleep(1.5); T['p1'] = pg.evaluate(SNAP)
    pg.fill('#pass-input', 'ちゃのま'); pg.press('#pass-input', 'Enter'); time.sleep(2.5); T['p2'] = pg.evaluate(SNAP); say(pg, 'やあ'); T['p3'] = pg.evaluate(SNAP)
    pg.reload(); time.sleep(2.5); T['p4'] = pg.evaluate(SNAP)

base = {'asr': 'speech'}
OLD = bytes.fromhex('6d6f6f6e7368696e65').decode()  # 以前の版の設定値(古い設定の読み替えを確かめるため)
s1 = server(5310, {}); s2 = server(5311, {'CHANOMA_PASS': 'ちゃのま'})
try:
    with sync_playwright() as pw:
        run(pw, 5310, 'fresh', None, lambda pg, T: None)
        run(pw, 5310, 'talk', base, talk)
        run(pw, 5310, 'listen', base, listen)
        run(pw, 5310, 'settings', base, settings)
        run(pw, 5310, 'gaze', dict(base, gaze=True, gazeDebug=True, ageEst=False), gaze)
        run(pw, 5310, 'old-cfg', {'asr': OLD, 'tts': OLD, 'dialect': 'strong', 'dialectArea': '津軽', 'name': 'たろう', 'scene': 'busstop'}, lambda pg, T: say(pg, 'やあ'))
        run(pw, 5310, 'demo-page', base, lambda pg, T: T.update(demo=pg.evaluate("() => [document.querySelector('#demo-btn').hidden, document.body.className]")), url='/?demo')
        run(pw, 5311, 'pass', base, passflow)
finally:
    s1.kill(); s2.kill()
json.dump(trace, open(out, 'w'), ensure_ascii=False, indent=1, sort_keys=True)
print('記録:', out, {k: (len(v['reqs']), len(v['errs'])) for k, v in trace.items()})
