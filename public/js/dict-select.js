// 会話の記録をマウスで選んで辞書に登録する
import { $, S, note } from './core.js';
import { saveDict, upsertDictEntry } from './dict.js';

let selState = null;
function closeSelPop() {
  selState = null;
  $('#sel-pop').hidden = true;
  $('#sel-form').hidden = true;
  $('#sel-trigger').hidden = false;
}
function placeSelPop(rect) {
  const pop = $('#sel-pop');
  pop.hidden = false;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.left + rect.width / 2 - w / 2));
  const above = rect.top - h - 8;
  const top = above >= 8 ? above : Math.min(window.innerHeight - h - 8, rect.bottom + 8);
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(top) + 'px';
}
function findTranscriptSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString().trim();
  if (!text || text.length > 40 || /[\r\n]/.test(text)) return null;
  const hostOf = (node) => {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;
    const msg = el.closest('#log .msg.you');
    if (msg) return msg;
    const cap = el.closest('#caption.you');
    if (cap && !el.closest('.who')) return cap.querySelector('span:not(.who)') || cap;
    return null;
  };
  const a = hostOf(sel.anchorNode), b = hostOf(sel.focusNode);
  if (!a || a !== b) return null;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (!rect.width && !rect.height) return null;
  return { text, el: a, rect };
}
document.addEventListener('mouseup', (e) => {
  if ($('#sel-pop').contains(e.target)) return;
  setTimeout(() => {
    const hit = findTranscriptSelection();
    if (!hit) { if ($('#sel-form').hidden) closeSelPop(); return; }
    selState = hit;
    $('#sel-trigger').textContent = `「${hit.text}」を辞書登録`;
    $('#sel-trigger').hidden = false;
    $('#sel-form').hidden = true;
    placeSelPop(hit.rect);
  }, 0);
});
document.addEventListener('mousedown', (e) => { if (!$('#sel-pop').hidden && !$('#sel-pop').contains(e.target)) closeSelPop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sel-pop').hidden) closeSelPop(); });
$('#sel-close').onclick = closeSelPop;
$('#sel-trigger').onclick = () => {
  if (!selState) return;
  $('#sel-trigger').hidden = true;
  $('#sel-form').hidden = false;
  $('#sel-from').textContent = selState.text;
  $('#sel-word').value = '';
  $('#sel-note').value = '';
  $('#sel-ctx').checked = false;
  placeSelPop(selState.rect);
  $('#sel-word').focus();
};
$('#sel-form').onsubmit = (e) => {
  e.preventDefault();
  if (!selState) return;
  const from = selState.text, word = $('#sel-word').value.trim();
  if (!word) return;
  upsertDictEntry({ word, aliases: [from], note: $('#sel-note').value.trim(), context: $('#sel-ctx').checked });
  saveDict();
  if (selState.el?.textContent?.includes(from) && from !== word) {
    selState.el.textContent = selState.el.textContent.replaceAll(from, word);
    for (let i = S.history.length - 1; i >= 0; i--) {
      if (S.history[i].role === 'user' && S.history[i].content.includes(from)) { S.history[i].content = S.history[i].content.replaceAll(from, word); break; }
    }
    for (let i = S.heard.length - 1; i >= 0; i--) {
      if (S.heard[i].includes(from)) { S.heard[i] = S.heard[i].replaceAll(from, word); break; }
    }
  }
  note(`辞書に登録しました: 「${from}」→「${word}」`);
  window.getSelection()?.removeAllRanges();
  closeSelPop();
};
