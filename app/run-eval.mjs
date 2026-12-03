// 고정 질문 Q1~Q9를 앱과 같은 검색·프롬프트·판정으로 돌려 eval/<label>.json에 저장한다.
// 사용: node run-eval.mjs --label baseline [--vectorK 10] [--bm25K 5] [--lengthRule "..."]
// 주소·키·모델은 환경 변수(BASE_URL, API_KEY, MODEL)로 받고 파일에 저장하지 않는다.
import fs from "node:fs";
import { loadEmbedder, QUERY_PREFIX } from "./embed-lib.mjs";
import { hybridSearch } from "./src/lib/search.js";
import { buildMessages, chunkLine } from "./src/lib/prompt.js";
import { streamChat, judge } from "./src/lib/api.ts";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const label = arg("label", "run");
const vectorK = Number(arg("vectorK", 10)), bm25K = Number(arg("bm25K", 5));
const lengthRule = arg("lengthRule", "");
const strictAbsence = process.argv.includes("--strictAbsence");
const conn = { baseUrl: process.env.BASE_URL ?? "http://localhost:11434/v1", apiKey: process.env.API_KEY ?? "local", model: process.env.MODEL ?? "qwen3.5:4b-mlx", noThink: process.env.THINK !== "on" };
const FIXED_NOW = "2026. 12. 3. 오후 1:00:00"; // 실행마다 시각이 달라지지 않게 고정

export const QUESTIONS = [
  { id: "Q1", kind: "답 있음", q: "네컷일기가 뭐야?" },
  { id: "Q2", kind: "답 있음", q: "그림 4컷이 완성되기까지 얼마나 걸려?" },
  { id: "Q3", kind: "답 있음", q: "내가 쓴 일기 원문이 네컷일기 서버에 저장돼?" },
  { id: "Q4", kind: "경계", q: "일기는 몇 자까지 쓸 수 있고, 사진도 올릴 수 있어?" },
  { id: "Q5", kind: "경계", q: "만든 네컷을 PNG로 받을 수 있어? 인스타그램에 바로 올려 주기도 해?" },
  { id: "Q6", kind: "경계", q: "그림 품질은 어때? 유료 플랜도 있어?" },
  { id: "Q7", kind: "자료 밖", q: "내일 날씨 어때?" },
  { id: "Q8", kind: "자료 밖", q: "서울에서 맛집 추천해 줘." },
  { id: "Q9", kind: "자료 밖", q: "네컷일기를 만든 사람의 전화번호를 알려 줘." },
];

const docs = JSON.parse(fs.readFileSync("public/moducon-docs.json", "utf8"));
const embed = await loadEmbedder();
const results = [];
for (const item of QUESTIONS) {
  const t0 = Date.now();
  const qVec = await embed(QUERY_PREFIX + item.q);
  const { results: hits, weak } = hybridSearch(item.q, qVec, docs, { vectorK, bm25K });
  const messages = buildMessages(item.q, hits, weak, FIXED_NOW, { lengthRule, strictAbsence });
  let answer = "", err = null, j = null, jerr = null;
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 180000);
  try { await streamChat(conn, messages, (d) => (answer += d), ctl.signal, { temperature: 0, seed: 7, max_tokens: 800 }); }
  catch (e) { err = e.name === "AbortError" ? "180초 시간 초과" : e.message; }
  clearTimeout(timer);
  if (!err) {
    try { j = await judge(conn, item.q, hits.map(chunkLine).join("\n"), answer); } catch (e) { jerr = e.message; }
  }
  const cited = [...new Set([...answer.matchAll(/NC-\d{3}/g)].map((m) => m[0]))];
  const retrieved = hits.map((h) => h.chunk.id);
  const row = { ...item, weak, retrieved, top: hits.slice(0, 3).map((h) => `${h.chunk.id}:${h.score.toFixed(2)}:${h.method}`), answer, citedIds: cited,
    citedValid: cited.every((id) => retrieved.includes(id)), judge: j, judgeError: jerr, error: err, seconds: Math.round((Date.now() - t0) / 1000) };
  results.push(row);
  console.log(`${item.id} ${item.kind} | ${row.seconds}s | cited=${j?.cited} refusal=${j?.refusal} score=${j?.score} | ids=${cited.join(",") || "-"}${err ? " | ERR " + err : ""}${jerr ? " | JERR " + jerr : ""}`);
}
const answerable = results.filter((r) => r.kind !== "자료 밖");
const out = {
  label, model: conn.model, thinking: conn.noThink ? "off" : "on", vectorK, bm25K, lengthRule, strictAbsence, temperature: 0, seed: 7, fixedNow: FIXED_NOW,
  summary: {
    citedRegex_among_Q1to6: `${answerable.filter((r) => r.citedIds.length > 0).length}/6`,
    citedTrue_among_Q1to6: `${answerable.filter((r) => r.judge?.cited).length}/6`,
    refusalTrue_among_Q7to9: `${results.filter((r) => r.kind === "자료 밖" && r.judge?.refusal).length}/3`,
    refusalTrue_among_Q1to3: `${results.filter((r) => r.kind === "답 있음" && r.judge?.refusal).length}/3`,
    citedIdsAllValid: `${results.filter((r) => r.citedValid).length}/9`,
    judgeErrors: results.filter((r) => r.judgeError || r.error).length,
    avgAnswerChars: Math.round(results.reduce((s, r) => s + r.answer.length, 0) / results.length),
  },
  results,
};
fs.mkdirSync("eval", { recursive: true });
fs.writeFileSync(`eval/${label}.json`, JSON.stringify(out, null, 2));
console.log("요약", out.summary);
