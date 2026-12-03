// 브라우저와 Node가 같은 방식으로 임베딩하기 위한 공용 모듈
import fs from "node:fs";
import path from "node:path";
import { AutoTokenizer } from "@huggingface/transformers";
import * as ort from "onnxruntime-node";

export const MODEL_ID = "onnx-community/embeddinggemma-300m-ONNX";
export const CORE = "model_no_gather_q4.onnx";
export const DATA = "model_no_gather_q4.onnx_data";
export const DOC_PREFIX = "title: none | text: ";
export const QUERY_PREFIX = "task: search result | query: ";
const CACHE = path.join(import.meta.dirname, ".model-cache");

async function download(file) {
  const dest = path.join(CACHE, file);
  if (fs.existsSync(dest)) return dest;
  fs.mkdirSync(CACHE, { recursive: true });
  const url = `https://huggingface.co/${MODEL_ID}/resolve/main/onnx/${file}`;
  console.log(`다운로드: ${file}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

export async function loadEmbedder() {
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
  const corePath = await download(CORE);
  const dataPath = await download(DATA);
  const session = await ort.InferenceSession.create(corePath, {
    executionProviders: ["cpu"],
    externalData: [{ path: DATA, data: fs.readFileSync(dataPath) }],
  });
  return async function embed(text) {
    const enc = await tokenizer(text, { padding: true, truncation: true, max_length: 512 });
    const ids = enc.input_ids.data, mask = enc.attention_mask.data;
    const dims = enc.input_ids.dims;
    const feeds = {
      input_ids: new ort.Tensor("int64", ids, dims),
      attention_mask: new ort.Tensor("int64", mask, dims),
    };
    const out = await session.run(feeds);
    const hidden = out.last_hidden_state;
    const [, seq, dim] = hidden.dims;
    const sum = new Float64Array(dim);
    let count = 0;
    for (let t = 0; t < seq; t++) {
      if (Number(mask[t]) === 0) continue;
      count++;
      for (let d = 0; d < dim; d++) sum[d] += hidden.data[t * dim + d];
    }
    let norm = 0;
    for (let d = 0; d < dim; d++) { sum[d] /= count; norm += sum[d] * sum[d]; }
    norm = Math.sqrt(norm);
    return Array.from(sum, (v) => v / norm);
  };
}
