// 하이브리드 검색: 벡터 상위 N개 + 겹치지 않는 BM25 후보. 브라우저와 Node 공용.
export const WEAK_THRESHOLD = 0.55;
const STOP = new Set(["the","and","for","are","was","is","of","to","in","on","an","은","는","이","가","을","를","의","에","도","로","와","과","좀","뭐","뭐야","어떻게","알려줘","알려","해줘"]);

export const cosine = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export function tokenize(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1 && !STOP.has(t));
}

function bm25Scores(query, docs, k1 = 1.5, b = 0.75) {
  const qt = [...new Set(tokenize(query))];
  const toks = docs.map((d) => tokenize(d.text));
  const avg = toks.reduce((s, t) => s + t.length, 0) / (toks.length || 1);
  const N = docs.length;
  return toks.map((t) => {
    let score = 0;
    for (const q of qt) {
      const tf = t.filter((w) => w.includes(q)).length;
      if (!tf) continue;
      const df = toks.filter((tt) => tt.some((w) => w.includes(q))).length;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * t.length) / avg)));
    }
    return score;
  });
}

export function vectorRank(qVec, docs) {
  return docs.map((chunk) => ({ chunk, score: cosine(qVec, chunk.vector), method: "vector" }))
    .sort((a, b) => b.score - a.score);
}

export function hybridSearch(query, qVec, docs, { vectorK = 10, bm25K = 5 } = {}) {
  const ranked = vectorRank(qVec, docs);
  const top = ranked.slice(0, vectorK);
  const inTop = new Set(top.map((r) => r.chunk.id));
  const bm = bm25Scores(query, docs);
  const extra = docs.map((chunk, i) => ({ chunk, raw: bm[i] }))
    .filter((r) => r.raw > 0 && !inTop.has(r.chunk.id))
    .sort((a, b) => b.raw - a.raw).slice(0, bm25K);
  const max = extra[0]?.raw ?? 1;
  const results = [...top, ...extra.map((r) => ({ chunk: r.chunk, score: r.raw / max, method: "bm25" }))];
  return { results, weak: (ranked[0]?.score ?? 0) < WEAK_THRESHOLD };
}
