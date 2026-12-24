// 合言葉の入力画面
import { $, PASS_KEY } from './core.js';
import { refreshTopics } from './topics.js';
import { refreshStatus } from './status.js';
import { refreshToday } from './weather.js';

function askPass(st) {
  const box = $('#pass'), need = !!st.needPass && !st.passOk;
  if (!need) { box.hidden = true; return; }
  if (box.hidden) { box.hidden = false; $('#pass-msg').textContent = localStorage.getItem(PASS_KEY) ? '合言葉が違います。もう一度入れてください。' : ''; $('#pass-input').focus(); }
}
$('#pass-form').onsubmit = async (e) => {
  e.preventDefault();
  localStorage.setItem(PASS_KEY, $('#pass-input').value.trim()); $('#pass').hidden = true; $('#pass-input').value = '';
  await refreshStatus(); if (!$('#pass').hidden) return;
  refreshToday(); refreshTopics();
};

export { askPass };
