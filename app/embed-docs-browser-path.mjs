import fs from "node:fs";
import { loadEmbedder, DOC_PREFIX } from "./embed-lib.mjs";

const chunks = JSON.parse(fs.readFileSync("public/chunks.json", "utf8"));
const embed = await loadEmbedder();
const out = [];
for (const [i, c] of chunks.entries()) {
  const vector = await embed(DOC_PREFIX + c.text);
  const ok = vector.length === 768 && vector.every(Number.isFinite);
  const len = Math.sqrt(vector.reduce((s, v) => s + v * v, 0));
  console.log(`[${i + 1}/${chunks.length}] ${c.id} dim=${vector.length} finite=${ok} L2=${len.toFixed(4)}`);
  if (!ok) throw new Error(`${c.id}: 잘못된 벡터`);
  out.push({ id: c.id, text: c.text, url: c.url, section: c.section, vector });
}
fs.writeFileSync("public/moducon-docs.json", JSON.stringify(out));
console.log("저장: public/moducon-docs.json");
