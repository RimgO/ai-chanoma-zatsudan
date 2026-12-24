// Firebase(Cloud Functions 第2世代)で /api/* を受ける入り口。中身は手元と同じ server.mjs の handle を使う。
// server.mjs は、デプロイの直前に scripts/firebase-prepare.mjs がこのフォルダへ写す。
import { onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';

const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY'); // 返事を作る LLM の鍵
const CHANOMA_PASS = defineSecret('CHANOMA_PASS');     // 合言葉

export const api = onRequest(
  { region: 'asia-northeast1', secrets: [GEMINI_API_KEY, CHANOMA_PASS], timeoutSeconds: 60, memory: '256MiB', maxInstances: 2, concurrency: 20 },
  async (req, res) => {
    process.env.CHANOMA_CLOUD = '1';
    process.env.LLM_PROVIDER ||= 'gemini';
    const { handle } = await import('./server.mjs'); // 鍵が環境に入ってから読み込む
    return handle(req, res);
  },
);
