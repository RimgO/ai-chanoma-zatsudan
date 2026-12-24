// 設定: 環境変数から読む値と、置き場所(ROOT・PUBLIC)
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 5173);
const SPEECH = new URL(process.env.SPEECH_URL || 'http://127.0.0.1:8080');
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || '';
const LAYA = (process.env.LAYA_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const LAYA_MODEL = process.env.LAYA_MODEL || 'laya-multilingual';
const LAYA_THRESHOLD = Number(process.env.LAYA_THRESHOLD || 0.65);
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || '';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.7-flash';
const GEMINI_URL = (process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const GEMINI_THINKING = process.env.GEMINI_THINKING ?? 'low'; // 考える深さ(minimal / low / medium / high)。雑談は速さ優先。空にすると指定しない
const LLM_PROVIDER = process.env.LLM_PROVIDER || ''; // 'gemini' | 'anthropic' | 'ollama'。空なら、キーのあるものを使う
const PASS = process.env.CHANOMA_PASS || ''; // 設定すると、/api/* は合言葉を知っている人だけが使える
const CLOUD = process.env.CHANOMA_CLOUD === '1'; // Firebase などに載せているとき(手元の speech.cpp・Ollama・Laya は探さない)
const NEWS_RSS = process.env.NEWS_RSS || 'https://news.google.com/rss?hl=ja&gl=JP&ceid=JP:ja';
const DEFAULT_PLACE = process.env.PLACE || '東京';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'); // リポジトリの直下(Cloud Functions では functions/)
const PUBLIC = path.join(ROOT, 'public');

export { ANTHROPIC_KEY, ANTHROPIC_MODEL, CLOUD, DEFAULT_PLACE, GEMINI_KEY, GEMINI_MODEL, GEMINI_THINKING, GEMINI_URL, LAYA, LAYA_MODEL, LAYA_THRESHOLD, LLM_PROVIDER, NEWS_RSS, OLLAMA, OLLAMA_MODEL, PASS, PORT, PUBLIC, ROOT, SPEECH };
