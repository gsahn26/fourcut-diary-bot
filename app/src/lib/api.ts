// noThink: 생각하는 모델(Qwen3.5 등)의 생각 단계를 끈다(reasoning_effort:'none'). 지원하지 않는 서버는 끈다.
export interface Conn { baseUrl: string; apiKey: string; model: string; noThink?: boolean }
export interface Msg { role: 'system' | 'user' | 'assistant'; content: string }
export interface Judge { grounded: boolean; noHalluc: boolean; cited: boolean; refusal: boolean; score: number; comment: string }

export class ApiError extends Error {
  status?: number
  constructor(message: string, status?: number) { super(message); this.status = status }
}

// ngrok 터널일 때만 안내 페이지 우회 헤더를 붙인다(Ollama 등은 이 헤더를 CORS에서 허용하지 않는다)
const headers = (c: Conn): Record<string, string> => ({
  Authorization: `Bearer ${c.apiKey || 'local'}`,
  'Content-Type': 'application/json',
  ...(/ngrok/i.test(c.baseUrl) ? { 'ngrok-skip-browser-warning': '1' } : {}),
})
const base = (c: Conn) => c.baseUrl.replace(/\/+$/, '')

// https 페이지에서 http 주소로 보내면 사파리 등은 '혼합 콘텐츠'로 막는다(크롬은 localhost만 예외로 허용)
export function connectFailMessage(c: Conn): string {
  const remoteLocal = typeof location !== 'undefined' && /localhost|127\.0\.0\.1/.test(c.baseUrl) && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)
  if (remoteLocal) return '연결 실패: localhost는 지금 쓰는 컴퓨터를 뜻합니다. 이 컴퓨터에 Ollama가 없다면, 공유받은 https 주소(예: https://….ngrok-free.dev/v1)와 키를 입력하세요.'
  const mixed = typeof location !== 'undefined' && location.protocol === 'https:' && /^http:\/\//i.test(c.baseUrl)
  return mixed
    ? '연결 실패: https 페이지에서 http 주소(' + c.baseUrl + ')로는 사파리 등 일부 브라우저가 접속을 막습니다. 크롬을 쓰거나, https 터널 주소(예: https://….ngrok-free.dev/v1)를 입력하세요.'
    : '연결 실패: 서버가 꺼져 있거나 CORS(OLLAMA_ORIGINS) 설정을 확인하세요.'
}

export function httpMessage(status: number, c?: Conn): string {
  if (status === 401 && c && !c.apiKey) return '401: 키 칸이 비어 있어요. 공유받은 키를 입력하거나, 키가 들어 있는 전체 링크(…#key=…)로 다시 여세요.'
  if (status === 400 || status === 403) return `${status}: 요청이 거부되었습니다. API 키와 모델명을 확인하세요.`
  if (status === 401) return '401: 인증 실패. 키가 맞는지(앞뒤 공백 없이) 확인하세요.'
  if (status === 404) return '404: 주소 경로(/v1) 또는 모델명을 확인하세요.'
  if (status === 429) return '429: 요청이 너무 많습니다. 잠시 후 다시 시도하세요.'
  if (status >= 500) return `${status}: 서버 오류. 잠시 후 다시 시도하세요.`
  return `HTTP ${status}`
}

// 서버가 돌려준 오류 설명을 덧붙인다(원인 파악용)
async function serverDetail(res: Response): Promise<string> {
  try {
    const t = await res.text()
    let m = t
    try { const j = JSON.parse(t); m = (Array.isArray(j) ? j[0] : j)?.error?.message ?? t } catch { /* 본문 그대로 */ }
    m = m.replace(/\s+/g, ' ').trim().slice(0, 160)
    return m ? ` (서버: ${m})` : ''
  } catch { return '' }
}

export async function listModels(c: Conn): Promise<string[]> {
  let res: Response
  try { res = await fetch(`${base(c)}/models`, { headers: headers(c) }) }
  catch { throw new ApiError(connectFailMessage(c)) }
  if (!res.ok) throw new ApiError(httpMessage(res.status, c), res.status)
  const json = await res.json()
  return (json.data ?? []).map((m: { id: string }) => m.id)
}

export async function streamChat(c: Conn, messages: Msg[], onDelta: (t: string) => void, signal: AbortSignal, extra: Record<string, unknown> = {}) {
  let res: Response
  try {
    res = await fetch(`${base(c)}/chat/completions`, {
      method: 'POST', headers: headers(c), signal,
      body: JSON.stringify({ model: c.model, messages, stream: true, ...(c.noThink ? { reasoning_effort: 'none' } : {}), ...extra }),
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new ApiError(connectFailMessage(c))
  }
  if (!res.ok || !res.body) throw new ApiError(httpMessage(res.status, c) + (await serverDetail(res)), res.status)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) throw new ApiError('응답이 중단되었습니다.')
    buf += dec.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') return
      let j
      try { j = JSON.parse(payload) } catch { continue }
      if (j.error) throw new ApiError(`서버 오류: ${j.error.message ?? JSON.stringify(j.error)}`)
      const t = j.choices?.[0]?.delta?.content
      if (typeof t === 'string') onDelta(t)
    }
  }
}

const JUDGE_PROMPT = `당신은 RAG 챗봇 답변의 평가자입니다. 아래 [질문], [근거자료], [답변]을 읽고 다음 기준으로 JSON만 출력합니다.
grounded: 답변 내용이 근거자료에서 나왔는가 (true 또는 false)
noHalluc: 근거에 없는 사실을 지어내지 않았는가 (true 또는 false)
cited: 답변에 [ID] 표시가 있는가 (true 또는 false)
refusal: 근거자료에 답이 없어 답을 찾을 수 없다고 응답했으면 true, 그 외에는 false
score: grounded, noHalluc, cited를 반영한 0~100 사이 정수
comment: 짧은 한국어 평어

출력 예시:
{"grounded":true,"noHalluc":true,"cited":true,"refusal":false,"score":90,"comment":"자료에 있는 일정으로 답했고 ID를 표시했습니다."}`

export const judgeInput = (q: string, evidence: string, answer: string) =>
  `${JUDGE_PROMPT}\n\n[질문] ${q}\n\n[근거자료] ${evidence}\n\n[답변] ${answer}`

async function judgeRequest(c: Conn, content: string, withFormat: boolean, withNoThink: boolean) {
  const body: Record<string, unknown> = { model: c.model, stream: false, temperature: 0, messages: [{ role: 'user', content }] }
  if (withFormat) body.response_format = { type: 'json_object' }
  if (withNoThink && c.noThink) body.reasoning_effort = 'none'
  return fetch(`${base(c)}/chat/completions`, { method: 'POST', headers: headers(c), body: JSON.stringify(body) })
}

export async function judge(c: Conn, q: string, evidence: string, answer: string): Promise<Judge> {
  const prompt = judgeInput(q, evidence, answer)
  const retry = (st: number) => st === 400 || st === 501
  // 1) 모든 옵션 → 2) response_format 제거(400, Ollama mlx는 501) → 3) 생각 끄기 옵션도 제거
  let res = await judgeRequest(c, prompt, true, true)
  if (retry(res.status)) res = await judgeRequest(c, prompt + '\n\nJSON 객체 하나로만 답하세요.', false, true)
  if (retry(res.status)) res = await judgeRequest(c, prompt + '\n\nJSON 객체 하나로만 답하세요.', false, false)
  if (!res.ok) throw new ApiError(httpMessage(res.status, c), res.status)
  const json = await res.json()
  const choice = json.choices?.[0]
  if (choice?.finish_reason !== 'stop') throw new ApiError(`판정 중단: finish_reason=${choice?.finish_reason}`)
  let j
  try { j = JSON.parse(choice.message.content) } catch { throw new ApiError('판정 JSON을 읽을 수 없습니다.') }
  const bools = ['grounded', 'noHalluc', 'cited', 'refusal'] as const
  if (bools.some((k) => typeof j[k] !== 'boolean') || !Number.isInteger(j.score) || j.score < 0 || j.score > 100 || typeof j.comment !== 'string')
    throw new ApiError('판정 JSON 형식이 올바르지 않습니다.')
  return j as Judge
}
