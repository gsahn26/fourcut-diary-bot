export const WEAK_THRESHOLD: number
export function hybridSearch(
  query: string,
  qVec: number[],
  docs: { id: string; text: string; vector: number[] }[],
  opts?: { vectorK?: number; bm25K?: number },
): { results: { chunk: any; score: number; method: 'vector' | 'bm25' }[]; weak: boolean }
