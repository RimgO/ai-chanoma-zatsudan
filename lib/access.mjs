// だれが使えるか: 合言葉、合言葉なしで開放する日、1日の回数の上限
import crypto from 'node:crypto';
import { PASS } from './config.mjs';

// 合言葉(CHANOMA_PASS)を設定しているとき、/api/* はヘッダー x-chanoma-pass が一致した人だけに応える
// 合言葉なしで開放する日(日本時間の YYYY-MM-DD をカンマ区切り)。その日だけ、合言葉を知らなくても使える
const OPEN_DATES = (process.env.CHANOMA_OPEN_DATES || '').split(',').map((d) => d.trim()).filter(Boolean);
const todayJST = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
const openToday = () => OPEN_DATES.includes(todayJST());
// 費用の暴走を防ぐ回数の上限(LLM を呼ぶ回数、日本時間の1日あたり)。0 は無制限。数はこのプロセスの中だけで数える目安で、再起動すると0に戻る
const DAILY_MAX = Number(process.env.CHANOMA_DAILY_MAX || 0), IP_DAILY_MAX = Number(process.env.CHANOMA_IP_DAILY_MAX || 0);
const usage = { day: '', total: 0, byIp: new Map() };
const LLM_PATHS = new Set(['/api/chat', '/api/digest', '/api/topics', '/api/fix-transcript']);
function overLimit(req) {
  if (!DAILY_MAX && !IP_DAILY_MAX) return null;
  const day = todayJST(); if (usage.day !== day) { usage.day = day; usage.total = 0; usage.byIp.clear(); }
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim() || '?';
  const mine = usage.byIp.get(ip) || 0;
  if (DAILY_MAX && usage.total >= DAILY_MAX) return '本日は利用が集中しているため、ここまでとさせてください。また明日どうぞ。';
  if (IP_DAILY_MAX && mine >= IP_DAILY_MAX) return '本日はたくさんお話ししました。続きはまた明日にしましょう。';
  usage.total++; usage.byIp.set(ip, mine + 1); return null;
}
function passOk(req) {
  if (!PASS || openToday()) return true;
  let given = ''; try { given = decodeURIComponent(String(req.headers['x-chanoma-pass'] || '')); } catch {}
  const a = Buffer.from(given), b = Buffer.from(PASS);
  try { return a.length === b.length && crypto.timingSafeEqual(a, b); } catch { return false; }
}

export { LLM_PATHS, openToday, overLimit, passOk };
