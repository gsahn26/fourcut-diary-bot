import fs from "node:fs";
import { loadEmbedder, QUERY_PREFIX } from "./embed-lib.mjs";
import { vectorRank, hybridSearch, cosine } from "./src/lib/search.js";

const args = process.argv.slice(2);
const hybrid = args.includes("--hybrid");
const ci = args.indexOf("--compare");
const embed = await loadEmbedder();

if (ci >= 0) {
  const phrase = args[ci + 1];
  const browser = JSON.parse(fs.readFileSync("public/question-vector.json", "utf8"));
  const node = await embed(QUERY_PREFIX + phrase);
  console.log(`브라우저 vs Node 코사인 유사도: ${cosine(browser, node).toFixed(5)} (0.99 이상이어야 함)`);
  process.exit(0);
}

const docs = JSON.parse(fs.readFileSync("public/moducon-docs.json", "utf8"));
for (const q of args.filter((a) => !a.startsWith("--"))) {
  const qVec = await embed(QUERY_PREFIX + q);
  console.log(`\n질문: ${q}`);
  if (hybrid) {
    const { results, weak } = hybridSearch(q, qVec, docs);
    results.forEach((r, i) => console.log(`${String(i + 1).padStart(2)}. ${r.chunk.id} ${r.method.padEnd(6)} ${r.score.toFixed(4)}  ${r.chunk.section}`));
    if (weak) console.log("⚠ 근거 약함: 벡터 1위 < 0.55");
  } else {
    vectorRank(qVec, docs).slice(0, 11).forEach((r, i) => console.log(`${String(i + 1).padStart(2)}. ${r.chunk.id} ${r.score.toFixed(4)}  ${r.chunk.section}`));
  }
}
