import { useEffect, useRef, useState } from 'react'
import './App.css'
import { ApiError, judge, listModels, streamChat, type Conn, type Judge, type Msg } from './lib/api'
import { getEmbedder, QUERY_PREFIX } from './lib/embed-browser'
import { hybridSearch } from './lib/search.js'

interface Chunk { id: string; text: string; url: string; section: string; vector: number[] }
interface Hit { chunk: Chunk; score: number; method: 'vector' | 'bm25' }
interface Turn {
  question: string; answer: string; hits: Hit[]; weak: boolean
  stage: string; error?: string; judge?: Judge; judgeError?: string; judgeInput?: unknown; done: boolean
}

const kst = () => new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })

function buildMessages(question: string, hits: Hit[], weak: boolean): Msg[] {
  const context = hits.map((h) => `[${h.chunk.id} | ${h.chunk.section}] ${h.chunk.text}`).join('\n')
  const lines = [
    '다음 자료는 toondiary(사진으로 4컷 만화 일기를 만드는 앱)에 대한 공개 문서에서 뽑은 조각입니다.',
    '자료에 있는 내용만 답하고, 자료에 없으면 없다고 말합니다.',
    ...(weak ? ['주의: 검색된 조각의 유사도가 낮습니다. 짧게 답합니다.'] : []),
    '근거가 된 조각의 [ID]를 답 안에서 표시합니다.',
    `현재 시각은 ${kst()}(KST)입니다. '지금', '올해', '다음 주' 같은 상대 표현은 이 시각을 기준으로 해석합니다.`,
  ]
  return [
    { role: 'system', content: lines.join('\n') },
    { role: 'user', content: `[자료]\n${context}\n\n[질문]\n${question}` },
  ]
}

export default function App() {
  const [conn, setConn] = useState<Conn>({
    baseUrl: localStorage.getItem('baseUrl') ?? 'http://localhost:11434/v1',
    apiKey: '',
    model: localStorage.getItem('model') ?? 'qwen3.5:4b-mlx',
  })
  const [models, setModels] = useState<string[] | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [docs, setDocs] = useState<Chunk[]>([])
  const [q, setQ] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [busy, setBusy] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}moducon-docs.json`)
      .then((r) => r.json()).then(setDocs)
      .catch(() => setBanner('벡터스토어(moducon-docs.json)를 불러오지 못했습니다.'))
  }, [])

  async function check() {
    localStorage.setItem('baseUrl', conn.baseUrl); localStorage.setItem('model', conn.model)
    setBanner(null)
    try { setModels(await listModels(conn)) }
    catch (e) { setModels(null); setBanner((e as Error).message) }
  }
  useEffect(() => { check() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (i: number, p: Partial<Turn>) => setTurns((t) => t.map((x, k) => (k === i ? { ...x, ...p } : x)))

  async function ask() {
    const question = q.trim()
    if (!question || busy) return
    setQ(''); setBusy(true)
    const idx = turns.length
    setTurns((t) => [...t, { question, answer: '', hits: [], weak: false, stage: '임베딩', done: false }])
    const ctrl = new AbortController(); abortRef.current = ctrl
    let answer = ''; let hits: Hit[] = []
    try {
      const embed = await getEmbedder((m) => patch(idx, { stage: `임베딩: ${m}` }))
      patch(idx, { stage: '임베딩: 질문 벡터 계산 중' })
      const qVec = await embed(QUERY_PREFIX + question)
      ;(window as unknown as { questionVector: number[] }).questionVector = qVec
      console.log('questionVector', qVec); console.log(JSON.stringify(qVec))
      patch(idx, { stage: '검색' })
      const r = hybridSearch(question, qVec, docs)
      hits = r.results as Hit[]
      patch(idx, { hits, weak: r.weak, stage: '생성 (모델이 생각 중일 수 있습니다)' })
      const messages = buildMessages(question, hits, r.weak)
      await streamChat(conn, messages, (d) => { answer += d; patch(idx, { answer, stage: '생성' }) }, ctrl.signal)
      patch(idx, { stage: '판정' })
      const evidence = hits.map((h) => `[${h.chunk.id} | ${h.chunk.section}] ${h.chunk.text}`).join('\n')
      const input = { question, chunks: hits.map((h) => ({ id: h.chunk.id, section: h.chunk.section, text: h.chunk.text })), answer }
      try { patch(idx, { judge: await judge(conn, question, evidence, answer), judgeInput: input }) }
      catch (e) { patch(idx, { judgeError: (e as Error).message, judgeInput: input }) }
      patch(idx, { stage: '완료', done: true })
    } catch (e) {
      const err = e as Error
      if (err.name === 'AbortError') patch(idx, { stage: '중지됨', done: true })
      else {
        patch(idx, { error: err.message, stage: '오류', done: true })
        if (err instanceof ApiError) setBanner(err.message)
      }
    } finally { setBusy(false); abortRef.current = null }
  }

  const modelOk = models?.includes(conn.model)
  return (
    <main>
      <h1>toondiary 안내 챗봇</h1>
      <section className="intro">
        <p><b>대상:</b> toondiary가 어떤 앱인지 알고 싶은 방문자 · <b>자료:</b> Product Hunt 공개 글 {docs.length}개 청크</p>
        <p><b>범위 밖 질문:</b> 자료에 없으면 "찾지 못했다"고 답합니다. 가격·플랫폼 정보는 확인된 자료가 없습니다.</p>
        <p className="muted">연습용 주제입니다. 첫 질문에서 임베딩 모델(약 200MB)을 내려받습니다.</p>
      </section>

      <section className="conn">
        <label>주소(/v1까지)<input value={conn.baseUrl} onChange={(e) => setConn({ ...conn, baseUrl: e.target.value })} /></label>
        <label>키(저장 안 됨)<input type="password" placeholder="local" value={conn.apiKey} onChange={(e) => setConn({ ...conn, apiKey: e.target.value })} /></label>
        <label>모델명<input value={conn.model} onChange={(e) => setConn({ ...conn, model: e.target.value })} /></label>
        <button onClick={check}>연결 확인 / 재시도</button>
        <span className={models ? 'ok' : 'bad'}>{models ? '연결됨' : '연결 안 됨'}</span>
        {models && <span className={modelOk ? 'ok' : 'bad'}>{modelOk ? '모델명 일치' : `모델 없음 (가능: ${models.join(', ')})`}</span>}
      </section>

      {banner && <div className="banner">{banner} <button onClick={check}>재시도</button></div>}

      <section className="chat">
        {turns.map((t, i) => (
          <article key={i}>
            <p className="qs">Q. {t.question}</p>
            <p className="stage">단계: {t.stage}</p>
            {t.weak && <p className="warn">⚠ 근거가 약합니다(벡터 1위 유사도 0.55 미만).</p>}
            <p className="ans">{t.answer || (t.done ? '(답변 없음)' : '…')}</p>
            {t.error && <p className="bad">{t.error} (표시된 답변은 유지됩니다)</p>}
            {t.hits.length > 0 && (
              <div className="chips">
                {t.hits.map((h) => (
                  <a key={h.chunk.id} className="chip" href={h.chunk.url} target="_blank" rel="noreferrer"
                    title={h.chunk.text}>
                    {h.chunk.id} · {h.chunk.section} · {h.method} {h.score.toFixed(2)} ↗ 원문
                  </a>
                ))}
              </div>
            )}
            {t.judge && (
              <details className="badge">
                <summary>판정 {t.judge.score}점 · {t.judge.comment}</summary>
                <pre>{JSON.stringify(t.judge, null, 2)}</pre>
                <button onClick={() => navigator.clipboard.writeText(JSON.stringify(t.judge, null, 2))}>판정 JSON 복사</button>
                <button onClick={() => navigator.clipboard.writeText(JSON.stringify(t.judgeInput, null, 2))}>입력 JSON 복사</button>
              </details>
            )}
            {t.judgeError && (
              <p className="bad">judgeError: {t.judgeError}
                <button onClick={() => navigator.clipboard.writeText(JSON.stringify(t.judgeInput, null, 2))}>입력 JSON 복사</button></p>
            )}
          </article>
        ))}
      </section>

      <form className="ask" onSubmit={(e) => { e.preventDefault(); ask() }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="예: toondiary가 뭐야?" disabled={busy} />
        {busy ? <button type="button" onClick={() => abortRef.current?.abort()}>중지</button> : <button type="submit">질문</button>}
      </form>
    </main>
  )
}
