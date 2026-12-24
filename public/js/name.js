// 会話の中で名乗った呼び名を覚える
import { $, cfg, note } from './core.js';

// 名乗ったら覚える: 「私のことは○○と呼んで」「名前は○○です」。覚えた呼び名は設定(このブラウザの中)に残り、次からも呼びかけに使う
const NAME_RES = [
  /(?:私|わたし|わたくし|僕|ぼく|俺|おれ|うち)(?:のこと)?[はを]?[、\s]*([^、。\s]{1,12}?)(?:と|って)[、\s]*(?:呼んで|よんで|呼ばれて)/,
  /(?:名前|なまえ)は[、\s]*([^、。\s]{1,12}?)[、\s]*(?:です|と(?:いい|言い|申し)ます|って(?:いい|言い)ます|だよ|。|$)/,
  /(?:^|[、。\s])([^、。\sはをがにで]{1,10}?)(?:と|って)(?:呼んで|よんで)(?:ください|くれ|ほしい|もらえ|ね|よ|$)/,
];
function learnName(text) {
  for (const re of NAME_RES) {
    const m = re.exec(String(text || '')); if (!m) continue;
    const name = m[1].replace(/^[「『"']+|[」』"']+$/g, '').trim();
    if (!name || /^(何|なん|なに|どう|そう|こう|ああ|それ|これ|あれ|名前|自分)/.test(name)) continue;
    if (name === cfg.name) return name;
    cfg.name = name; localStorage.setItem('chanoma', JSON.stringify(cfg));
    const f = $('#f-name'); if (f) f.value = name;
    note(`呼び名を「${name}」と覚えました(設定でいつでも変えられます)。`);
    return name;
  }
  return null;
}

export { learnName };
