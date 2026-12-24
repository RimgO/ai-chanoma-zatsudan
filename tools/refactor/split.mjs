// 1つの大きなモジュールを、行範囲の対応表に従って複数の ES モジュールへ機械的に分ける。
// 使い方: node split.mjs <src> <plan.json> [--write]
// plan.json: { outDir, ext, entry, entryPrelude?, sections: [[開始行, モジュール名], ...], move: { 名前: モジュール名 }, moveLines: [[行, モジュール名]] }
import fs from 'node:fs'; import path from 'node:path';
import * as acorn from 'acorn'; import { analyze } from 'eslint-scope';
const [src, planFile, flag] = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8')); const code = fs.readFileSync(src, 'utf8');
const comments = [];
const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true, ranges: true, onComment: comments });
const lineOf = (pos) => code.slice(0, pos).split('\n').length;
const sectionOf = (line) => { let m = plan.sections[0][1]; for (const [l, name] of plan.sections) if (line >= l) m = name; return m; };
const declNames = (node) => { const out = []; const pat = (p) => { if (!p) return; if (p.type === 'Identifier') out.push(p.name); else if (p.type === 'ObjectPattern') p.properties.forEach((q) => pat(q.value || q.argument)); else if (p.type === 'ArrayPattern') p.elements.forEach(pat); else if (p.type === 'AssignmentPattern') pat(p.left); else if (p.type === 'RestElement') pat(p.argument); };
  const d = node.type === 'ExportNamedDeclaration' ? node.declaration : node; if (!d) return out;
  if (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') out.push(d.id.name); else if (d.type === 'VariableDeclaration') d.declarations.forEach((x) => pat(x.id)); return out; };
// 文ごとの塊(直前の文の終わりから、この文の終わりまで。コメントと空行は次の文に付く)
const items = []; let prevEnd = 0; const imports = [];
for (const node of ast.body) {
  if (node.type === 'ImportDeclaration') { imports.push(node); prevEnd = node.end; continue; }
  let start = prevEnd; // 行末までは前の文のもの(行末コメント)
  const nl = code.indexOf('\n', prevEnd); const between = code.slice(prevEnd, node.start);
  if (prevEnd && nl >= 0 && nl < node.start) { const tail = code.slice(prevEnd, nl); if (tail.trim()) { items[items.length - 1].end = nl; start = nl; } }
  const line = lineOf(node.start); const names = declNames(node);
  let mod = sectionOf(line);
  for (const n of names) if (plan.move?.[n]) mod = plan.move[n];
  for (const [l, m] of plan.moveLines || []) if (l === line) mod = m;
  const kind = (node.type === 'ExportNamedDeclaration' ? node.declaration : node).type === 'VariableDeclaration' ? (node.declaration || node).kind : (names.length ? 'function' : 'stmt');
  items.push({ node, start, end: node.end, line, names, mod, kind, exported: node.type === 'ExportNamedDeclaration' });
  prevEnd = node.end;
}
const tailText = code.slice(prevEnd);
const itemAt = (pos) => items.find((it) => pos >= it.node.start && pos < it.node.end);
const owner = new Map(); for (const it of items) for (const n of it.names) owner.set(n, it);
// 取り込み(import)された名前
const imported = new Map(); // local -> { source, spec }
for (const im of imports) for (const s of im.specifiers) imported.set(s.local.name, { source: im.source.value, text: s.type === 'ImportDefaultSpecifier' ? { def: s.local.name } : s.type === 'ImportNamespaceSpecifier' ? { ns: s.local.name } : { named: s.imported.name === s.local.name ? s.local.name : `${s.imported.name} as ${s.local.name}` } });
const sideEffectImports = imports.filter((im) => !im.specifiers.length).map((im) => im.source.value);
const sm = analyze(ast, { ecmaVersion: 2022, sourceType: 'module' });
const modScope = sm.globalScope.childScopes.find((s) => s.type === 'module');
const mods = new Map(); const mod = (n) => { if (!mods.has(n)) mods.set(n, { name: n, items: [], needs: new Map(), ext: new Map(), exports: new Set() }); return mods.get(n); };
for (const it of items) mod(it.mod).items.push(it);
const problems = []; const eager = [];
const inFunction = (ref) => { let s = ref.from; while (s && s !== modScope) { if (s.type === 'function' || s.type === 'class-field-initializer') return true; s = s.upper; } return false; };
for (const v of modScope.variables) {
  for (const ref of v.references) {
    const user = itemAt(ref.identifier.start); if (!user) continue;
    if (imported.has(v.name)) { const m = mod(user.mod); if (!m.ext.has(v.name)) m.ext.set(v.name, imported.get(v.name)); continue; }
    const decl = owner.get(v.name); if (!decl) continue;
    if (decl.mod === user.mod) continue;
    mod(user.mod).needs.set(v.name, decl.mod); mod(decl.mod).exports.add(v.name);
    if (ref.isWrite() && !(ref.init)) problems.push(`書き込み: ${v.name}(定義 ${decl.mod}:${decl.line})を ${user.mod}:${lineOf(ref.identifier.start)} で代入`);
    if (!inFunction(ref) && decl.kind !== 'function') eager.push({ name: v.name, from: user.mod, to: decl.mod, line: lineOf(ref.identifier.start) });
  }
}
const order = []; for (const [, name] of plan.sections) if (!order.includes(name)) order.push(name); for (const n of mods.keys()) if (!order.includes(n)) order.push(n);
const rel = (from, to) => (from === plan.entryModule ? plan.entryRel : './') + to + plan.ext;
const out = {};
for (const name of order) { const m = mods.get(name); if (!m) continue;
  const lines = [];
  const bySource = new Map(); for (const [, e] of m.ext) { if (!bySource.has(e.source)) bySource.set(e.source, { def: null, ns: null, named: [] }); const b = bySource.get(e.source); if (e.text.def) b.def = e.text.def; else if (e.text.ns) b.ns = e.text.ns; else b.named.push(e.text.named); }
  for (const im of imports) { const b = bySource.get(im.source.value); if (!b) continue; bySource.delete(im.source.value);
    const src2 = plan.extSource?.[im.source.value] ?? im.source.value;
    if (b.ns) lines.push(`import * as ${b.ns} from '${src2}';`); else lines.push(`import ${[b.def, b.named.length ? `{ ${b.named.join(', ')} }` : null].filter(Boolean).join(', ')} from '${src2}';`); }
  const byMod = new Map(); for (const [n, from] of m.needs) { if (!byMod.has(from)) byMod.set(from, []); byMod.get(from).push(n); }
  for (const dep of order) if (byMod.has(dep)) lines.push(`import { ${byMod.get(dep).sort().join(', ')} } from '${rel(name, dep)}';`);
  let body = m.items.map((it) => code.slice(it.start, it.end)).join('').replace(/^\n+/, '');
  const head = plan.headers?.[name] ? plan.headers[name] + '\n' : '';
  const ex = [...m.exports].filter((n) => !owner.get(n).exported).sort();
  out[name] = head + (lines.length ? lines.join('\n') + '\n\n' : '') + body.replace(/\s+$/, '') + '\n' + (ex.length ? `\nexport { ${ex.join(', ')} };\n` : '');
}
// 読み込み順の検査: 入口が sections の順に取り込むとして、実際に評価される順を求める
const deps = (n) => { const m = mods.get(n); const seen = []; for (const dep of order) if ([...m.needs.values()].includes(dep)) seen.push(dep); return seen; };
const evalOrder = []; const state = new Map(); const visit = (n) => { if (state.get(n)) return; state.set(n, 1); for (const d of deps(n)) visit(d); evalOrder.push(n); }; for (const n of order) if (mods.has(n)) visit(n);
const pos = new Map(evalOrder.map((n, i) => [n, i]));
const eagerBad = eager.filter((e) => pos.get(e.to) > pos.get(e.from));
console.log('モジュール:', order.filter((n) => mods.has(n)).map((n) => `${n}(${mods.get(n).items.length}文, ${out[n].split('\n').length}行)`).join(' '));
console.log('評価順:', evalOrder.join(' → '));
console.log('書き込みの問題:', problems.length); problems.forEach((p) => console.log('  ' + p));
console.log('読み込み時に未評価の相手を読む箇所:', eagerBad.length); eagerBad.forEach((e) => console.log(`  ${e.from}:${e.line} が ${e.to} の ${e.name} を読み込み時に使う`));
if (process.argv.includes('--deps')) for (const n of order) if (mods.has(n)) console.log(n, '←', deps(n).join(', '));
if (flag === '--write') {
  fs.mkdirSync(plan.outDir, { recursive: true });
  for (const [name, text] of Object.entries(out)) if (name !== plan.entryModule) fs.writeFileSync(path.join(plan.outDir, name + plan.ext), text);
  if (plan.entryModule) { for (const m of mods.values()) if ([...m.needs.values()].includes(plan.entryModule)) throw new Error(m.name + ' が入口のモジュールを取り込もうとしています');
    const side = order.filter((n) => mods.has(n) && n !== plan.entryModule && !deps(plan.entryModule).includes(n));
    if (side.length) console.log('入口から直接は使われないモジュール(副作用のために取り込む):', side.join(', '));
    fs.writeFileSync(plan.entry, out[plan.entryModule].replace(/\n\n/, '\n' + side.map((n) => `import '${plan.entryRel}${n}${plan.ext}';`).join('\n') + (side.length ? '\n' : '') + '\n')); console.log('書き出し:', plan.outDir, '+', plan.entry); process.exit(0); }
  const entryLines = [...(plan.entryPrelude || []), ...sideEffectImports.map((s) => `import '${s}';`), ...evalOrder.length ? order.filter((n) => mods.has(n)).map((n) => `import '${plan.entryRel}${n}${plan.ext}';`) : [], ...(plan.entryExports || [])];
  fs.writeFileSync(plan.entry, entryLines.join('\n') + '\n' + (tailText.trim() ? tailText : ''));
  console.log('書き出し:', plan.outDir, '+', plan.entry);
}
