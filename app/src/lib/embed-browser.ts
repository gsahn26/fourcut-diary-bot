import { AutoTokenizer } from '@huggingface/transformers'
import * as ort from 'onnxruntime-web'

const MODEL_ID = 'onnx-community/embeddinggemma-300m-ONNX'
const CORE = 'model_no_gather_q4.onnx'
const DATA = 'model_no_gather_q4.onnx_data'
export const QUERY_PREFIX = 'task: search result | query: '
const CACHE_NAME = 'embeddinggemma-files-v1'

export type Progress = (msg: string, ratio?: number) => void

async function fetchWithCache(file: string, onProgress: Progress): Promise<Uint8Array> {
  const url = `https://huggingface.co/${MODEL_ID}/resolve/main/onnx/${file}`
  let cache: Cache | null = null
  try { cache = await caches.open(CACHE_NAME) } catch { /* 캐시 불가 */ }
  const hit = await cache?.match(url).catch(() => undefined)
  if (hit) {
    onProgress(`${file} 캐시에서 읽는 중`)
    return new Uint8Array(await hit.arrayBuffer())
  }
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`${file}: HTTP ${res.status}`)
  const total = Number(res.headers.get('Content-Length') ?? 0)
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let got = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value); got += value.length
    onProgress(`${file} 다운로드 ${(got / 1e6).toFixed(0)}MB${total ? ` / ${(total / 1e6).toFixed(0)}MB` : ''}`, total ? got / total : undefined)
  }
  const bytes = new Uint8Array(got)
  let off = 0
  for (const p of parts) { bytes.set(p, off); off += p.length }
  if (cache && total) {
    const put = () => cache!.put(url, new Response(bytes, { headers: { 'Content-Length': String(total) } }))
    await put().catch(() => put().catch(() => undefined))
  }
  return bytes
}

let embedderPromise: Promise<(text: string) => Promise<number[]>> | null = null
export let embedderCached = false

export function getEmbedder(onProgress: Progress) {
  if (!embedderPromise) {
    embedderPromise = (async () => {
      ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`
      onProgress('토크나이저 불러오는 중')
      const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID)
      const core = await fetchWithCache(CORE, onProgress)
      const data = await fetchWithCache(DATA, onProgress)
      onProgress('모델 세션 만드는 중')
      const session = await ort.InferenceSession.create(core, {
        executionProviders: ['wasm'],
        externalData: [{ path: DATA, data }],
      })
      embedderCached = true
      return async (text: string) => {
        const enc = await tokenizer(text, { padding: true, truncation: true, max_length: 512 })
        const mask = enc.attention_mask.data as BigInt64Array
        const dims = enc.input_ids.dims as number[]
        const out = await session.run({
          input_ids: new ort.Tensor('int64', enc.input_ids.data as BigInt64Array, dims),
          attention_mask: new ort.Tensor('int64', mask, dims),
        })
        const hidden = out.last_hidden_state
        const [, seq, dim] = hidden.dims as number[]
        const h = hidden.data as Float32Array
        const sum = new Float64Array(dim)
        let count = 0
        for (let t = 0; t < seq; t++) {
          if (Number(mask[t]) === 0) continue
          count++
          for (let d = 0; d < dim; d++) sum[d] += h[t * dim + d]
        }
        let norm = 0
        for (let d = 0; d < dim; d++) { sum[d] /= count; norm += sum[d] * sum[d] }
        norm = Math.sqrt(norm)
        return Array.from(sum, (v) => v / norm)
      }
    })().catch((e) => { embedderPromise = null; throw e })
  }
  return embedderPromise
}
