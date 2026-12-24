// Cloud Functions と同じ呼び方(本文を先に読み切って rawBody で渡す)で handle を呼ぶ
import http from 'node:http'; import path from 'node:path';
const { handle } = await import(path.join(process.env.SNAP_REPO, 'server.mjs'));
http.createServer((req, res) => { const c = []; req.on('data', (d) => c.push(d)).on('end', () => { req.rawBody = Buffer.concat(c); handle(req, res); }); }).listen(Number(process.env.PORT), '127.0.0.1');
