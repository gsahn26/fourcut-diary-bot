import { useEffect, useRef, useState } from 'react'
import './App.css'
import { ApiError, judge, listModels, streamChat, type Conn, type Judge } from './lib/api'
import { getEmbedder, QUERY_PREFIX } from './lib/embed-browser'
import { hybridSearch } from './lib/search.js'
import { buildMessages, chunkLine } from './lib/prompt.js'

interface Chunk { id: string; text: string; url: string; section: string; vector: number[] }
interface Hit { chunk: Chunk; score: number; method: 'vector' | 'bm25' }
interface Turn {
  ts: number; thumb?: 'up' | 'down'; stars?: number
  question: string; answer: string; hits: Hit[]; weak: boolean
  stage: string; error?: string; judge?: Judge; judgeError?: string; judgeInput?: unknown; done: boolean
}


// 답변에 쓴 [ID]가 실제 검색 결과에 있는지 확인한다(자동 판정과 별개의 기계적 검증)
function citeCheck(answer: string, hits: Hit[]) {
  const ids = [...new Set(answer.match(/NC-\d{3}/g) ?? [])]
  const retrieved = new Set(hits.map((h) => h.chunk.id))
  return { ids, unknown: ids.filter((id) => !retrieved.has(id)) }
}

function saveFeedback(t: Turn) {
  const all: Record<string, unknown> = JSON.parse(localStorage.getItem('feedback') ?? '{}')
  all[String(t.ts)] = {
    question: t.question, answer: t.answer, citedIds: citeCheck(t.answer, t.hits).ids,
    judgeScore: t.judge?.score ?? null, judgeRefusal: t.judge?.refusal ?? null,
    thumb: t.thumb ?? null, stars: t.stars ?? null,
  }
  localStorage.setItem('feedback', JSON.stringify(all))
}

// 공유 링크의 #key=… 는 서버로 전송되지 않는다. 읽은 즉시 주소창에서 지우고 이 탭(sessionStorage)에만 둔다.
function initialKey(): string {
  const fromHash = new URLSearchParams(location.hash.replace(/^#/, '')).get('key')
  if (fromHash) {
    sessionStorage.setItem('apiKey', fromHash)
    history.replaceState(null, '', location.pathname + location.search)
    return fromHash
  }
  return sessionStorage.getItem('apiKey') ?? ''
}

export default function App() {
  const [conn, setConn] = useState<Conn>({
    // 공유 링크의 ?base=https://…/v1 (키는 링크에 넣지 않는다) > 저장된 값 > 기본값
    baseUrl: new URLSearchParams(location.search).get('base') ?? localStorage.getItem('baseUrl') ?? 'http://localhost:11434/v1',
    apiKey: initialKey(),
    model: new URLSearchParams(location.search).get('model') ?? localStorage.getItem('model') ?? 'qwen3.5:4b-mlx',
    noThink: localStorage.getItem('noThink') !== '0',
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
    localStorage.setItem('baseUrl', conn.baseUrl); localStorage.setItem('model', conn.model); localStorage.setItem('noThink', conn.noThink ? '1' : '0')
    setBanner(null)
    try { setModels(await listModels(conn)) }
    catch (e) { setModels(null); setBanner((e as Error).message) }
  }
  useEffect(() => { check() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (i: number, p: Partial<Turn>) => setTurns((t) => t.map((x, k) => (k === i ? { ...x, ...p } : x)))
  const rate = (i: number, p: Partial<Turn>) => {
    const next = { ...turns[i], ...p }
    patch(i, p); saveFeedback(next)
  }

  async function ask() {
    const question = q.trim()
    if (!question || busy) return
    setQ(''); setBusy(true)
    const idx = turns.length
    setTurns((t) => [...t, { ts: Date.now(), question, answer: '', hits: [], weak: false, stage: '임베딩', done: false }])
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
      // 실험(README)에서 가장 좋았던 문구: 자료에 없는 것을 '없다'고 단정하지 않는다
      const messages = buildMessages(question, hits, r.weak, undefined, { strictAbsence: true })
      await streamChat(conn, messages, (d) => { answer += d; patch(idx, { answer, stage: '생성' }) }, ctrl.signal)
      patch(idx, { stage: '판정' })
      const evidence = hits.map(chunkLine).join('\n')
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
      <h1>네컷일기 안내 챗봇</h1>
      <section className="intro">
        <p><b>대상:</b> 네컷일기(일기를 AI가 4컷 웹툰으로 바꿔 주는 무료 웹앱)의 사용법이 궁금한 방문자 · <b>자료:</b> 공개 저장소의 README·문서·개인정보처리방침 {docs.length}개 청크</p>
        <p><b>범위 밖 질문:</b> 자료에 없으면 "찾지 못했다"고 답합니다. 앱 설치 방법, 유료 플랜, 제작자 연락처처럼 자료에 없는 정보는 안내하지 않습니다.</p>
        <p className="muted">첫 질문에서 임베딩 모델(약 200MB)을 내려받습니다.</p>
      </section>

      {/localhost|127\.0\.0\.1/.test(conn.baseUrl) && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && (
        <p className="muted">※ 주소가 localhost이면 <b>지금 쓰는 컴퓨터</b>의 Ollama에 접속합니다. 다른 사람이 공유한 챗봇을 쓰는 경우에는 공유받은 <b>https 주소</b>와 키를 입력하세요.</p>
      )}
      <section className="conn">
        <label>주소(/v1까지)<input value={conn.baseUrl} onChange={(e) => setConn({ ...conn, baseUrl: e.target.value })} /></label>
        <label>키(탭을 닫으면 지워짐)<input type="password" placeholder="local" value={conn.apiKey} onChange={(e) => setConn({ ...conn, apiKey: e.target.value })} /></label>
        <label>모델명<input value={conn.model} onChange={(e) => setConn({ ...conn, model: e.target.value })} /></label>
        <label className="inline"><input type="checkbox" checked={!!conn.noThink} onChange={(e) => setConn({ ...conn, noThink: e.target.checked })} /> 생각 끄기(Qwen3.5·Ollama 권장, 지원 안 하는 서버는 해제)</label>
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
            {t.done && t.answer && (() => {
              const c = citeCheck(t.answer, t.hits)
              return (
                <div className="verify">
                  <p className="muted">※ 아래는 서로 다른 세 가지 확인입니다. 문장이 자연스러운 것과 근거가 있는 것은 별개입니다.</p>
                  <p>① <b>인용 검증(기계 확인)</b>: {c.ids.length === 0 ? '답변에 [ID] 인용이 없습니다.'
                    : c.unknown.length ? <span className="bad">검색 결과에 없는 ID를 인용했습니다: {c.unknown.join(', ')}</span>
                    : <span className="ok">인용한 {c.ids.join(', ')} 모두 검색 결과에 있습니다.</span>}</p>
                  <p>② <b>자동 판정(LLM)</b>: {t.judge ? `${t.judge.score}점 · 근거성 ${t.judge.grounded ? '있음' : '없음'} · 거절 ${t.judge.refusal ? '예' : '아니오'}` : '판정 없음'}</p>
                  <p>③ <b>사람 평가</b>:{' '}
                    <button className={t.thumb === 'up' ? 'on' : ''} onClick={() => rate(i, { thumb: 'up' })}>👍 도움 됨</button>
                    <button className={t.thumb === 'down' ? 'on' : ''} onClick={() => rate(i, { thumb: 'down' })}>👎 아쉬움</button>
                    {' '}별점{' '}
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button key={n} className={`star ${(t.stars ?? 0) >= n ? 'on' : ''}`} onClick={() => rate(i, { stars: n })} aria-label={`${n}점`}>★</button>
                    ))}
                    {t.stars && t.judge && Math.abs(t.stars * 20 - t.judge.score) >= 30 && <span className="warn"> ← 자동 판정과 차이가 큽니다</span>}
                  </p>
                </div>
              )
            })()}
            {t.judgeError && (
              <p className="bad">judgeError: {t.judgeError}
                <button onClick={() => navigator.clipboard.writeText(JSON.stringify(t.judgeInput, null, 2))}>입력 JSON 복사</button></p>
            )}
          </article>
        ))}
      </section>

      <p className="muted">
        <button onClick={() => navigator.clipboard.writeText(JSON.stringify(JSON.parse(localStorage.getItem('feedback') ?? '{}'), null, 2))}>사람 피드백 JSON 복사</button>
        {' '}피드백은 이 브라우저(localStorage)에만 저장됩니다.
      </p>
      <form className="ask" onSubmit={(e) => { e.preventDefault(); ask() }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="예: 네컷일기가 뭐야?" disabled={busy} />
        {busy ? <button type="button" onClick={() => abortRef.current?.abort()}>중지</button> : <button type="submit">질문</button>}
      </form>
    </main>
  )
}
