// ngrok과 Ollama 사이의 작은 중계 서버 (의존성 없음)
// - CORS 처리(ngrok 우회 헤더 포함), 공유 키 검사, 필요한 두 API만 통과
// 실행: PROXY_KEY=비밀키 node tools/ollama-proxy.mjs
import http from "node:http";

const KEY = process.env.PROXY_KEY;
if (!KEY) { console.error("PROXY_KEY 환경 변수가 필요합니다."); process.exit(1); }
const PORT = Number(process.env.PORT ?? 11435);
const UPSTREAM = { host: "127.0.0.1", port: Number(process.env.OLLAMA_PORT ?? 11434) };
const ORIGINS = (process.env.ALLOWED_ORIGINS ?? "https://fourcut-diary-bot.vercel.app,https://gsahn26.github.io,http://localhost:5173,http://127.0.0.1:5173").split(",");
const ALLOWED = new Set(["GET /v1/models", "POST /v1/chat/completions"]);

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  const path = (req.url ?? "").split("?")[0];
  const cors = {};
  if (origin) {
    if (!ORIGINS.includes(origin)) { res.writeHead(403).end("origin not allowed"); return; }
    Object.assign(cors, {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "authorization,content-type,ngrok-skip-browser-warning",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    });
  }
  if (req.method === "OPTIONS") { res.writeHead(204, cors).end(); return; }
  if (req.headers.authorization !== `Bearer ${KEY}`) { res.writeHead(401, cors).end(JSON.stringify({ error: "unauthorized" })); return; }
  if (!ALLOWED.has(`${req.method} ${path}`)) { res.writeHead(404, cors).end(JSON.stringify({ error: "not found" })); return; }

  const up = http.request({ ...UPSTREAM, method: req.method, path, headers: { "content-type": req.headers["content-type"] ?? "application/json", host: `localhost:${UPSTREAM.port}` } }, (r) => {
    const h = { ...cors };
    for (const k of ["content-type", "cache-control"]) if (r.headers[k]) h[k] = r.headers[k];
    res.writeHead(r.statusCode ?? 502, h);
    r.pipe(res);
  });
  up.on("error", () => { if (!res.headersSent) res.writeHead(502, cors); res.end(JSON.stringify({ error: "ollama unreachable" })); });
  res.on("close", () => up.destroy());
  req.pipe(up);
});
server.listen(PORT, "127.0.0.1", () => console.log(`proxy 127.0.0.1:${PORT} -> ollama :${UPSTREAM.port}`));
