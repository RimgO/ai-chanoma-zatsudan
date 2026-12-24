# 使い方: python3 uidiff.py baseline/ui.json 新しい記録.json  — 読み込み直後のログ(読み込みの進み具合で変わる)だけは比べない
import json, sys
a, b = (json.load(open(p)) for p in sys.argv[1:3]); n = 0
def diff(x, y, p=''):
    global n
    if p.endswith('/load/log') or p.endswith('/p4/log'): return
    if type(x) != type(y): n += 1; print('型が違う', p); return
    if isinstance(x, dict):
        for k in sorted(set(x) | set(y)):
            if k not in x or k not in y: n += 1; print('項目の有無', p + '/' + k)
            else: diff(x[k], y[k], p + '/' + k)
    elif isinstance(x, list):
        if len(x) != len(y): n += 1; print('長さ', p, len(x), len(y)); return
        for i, (u, v) in enumerate(zip(x, y)): diff(u, v, f'{p}[{i}]')
    elif x != y: n += 1; print('違い', p, '|', str(x)[:100], '|', str(y)[:100])
diff(a, b); print('一致' if not n else f'{n} か所の違い'); sys.exit(1 if n else 0)
