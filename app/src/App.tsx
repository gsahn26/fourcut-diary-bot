import { useEffect, useRef, useState } from 'react'
import './App.css'
import { ApiError, judge, listModels, streamChat, type Conn, type Judge } from './lib/api'
import { getEmbedder, QUERY_PREFIX } from './lib/embed-browser'
import { hybridSearch } from './lib/search.js'
import { buildMessages, chunkLine } from './lib/prompt.js'
import { Rich } from './lib/Rich'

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
const PRESETS = [
  { name: 'Gemini (API 키)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest', noThink: false, keyPrefix: 'AIza', keyHint: 'Google AI Studio에서 받은 키(AIza…)' },
  { name: 'OpenRouter (무료 모델)', baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free', noThink: false, keyPrefix: 'sk-or-', keyHint: 'openrouter.ai/keys에서 무료 키(sk-or-…, 카드 불필요). 모델 openrouter/free는 무료 모델 중 하나로 자동 연결' },
  { name: 'Ollama (내 컴퓨터)', baseUrl: 'http://localhost:11434/v1', model: 'qwen3.5:4b-mlx', noThink: true, keyPrefix: '', keyHint: '비워 두면 local' },
]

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
    baseUrl: new URLSearchParams(location.search).get('base') ?? localStorage.getItem('baseUrl') ?? PRESETS[0].baseUrl,
    apiKey: initialKey(),
    model: new URLSearchParams(location.search).get('model') ?? localStorage.getItem('model') ?? PRESETS[0].model,
    noThink: (localStorage.getItem('noThink') ?? (localStorage.getItem('baseUrl') || new URLSearchParams(location.search).get('base') ? '1' : '0')) !== '0',
  })
  const [models, setModels] = useState<string[] | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [docs, setDocs] = useState<Chunk[]>([])
  const [q, setQ] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [busy, setBusy] = useState(false)
  const [showConn, setShowConn] = useState(false)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}moducon-docs.json`)
      .then((r) => r.json()).then(setDocs)
      .catch(() => setBanner('벡터스토어(moducon-docs.json)를 불러오지 못했습니다.'))
  }, [])

  const isLocal = (u: string) => /localhost|127\.0\.0\.1/.test(u)
  async function check() {
    if (!conn.apiKey && !isLocal(conn.baseUrl)) { setModels(null); setBanner(null); return } // 키가 없으면 조용히 건너뜀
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

  async function ask(override?: string) {
    const question = (override ?? q).trim()
    if (!question || busy) return
    const pre = PRESETS.find((x) => x.baseUrl === conn.baseUrl)
    if (pre && conn.apiKey && pre.keyPrefix && !conn.apiKey.startsWith(pre.keyPrefix)) { setBanner(`키가 ${pre.name}용이 아닙니다. 이 서비스의 키는 '${pre.keyPrefix}…'로 시작합니다. ⚙ 설정에서 맞는 키를 넣으세요.`); setShowConn(true); return }
    if (!conn.apiKey && !isLocal(conn.baseUrl)) { setBanner('API 키가 없습니다. 오른쪽 위 ⚙ 설정에서 키를 입력하세요.'); setShowConn(true); return }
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
      // 모델이 404(중단·이름 오류)면 내 키로 쓸 수 있는 다른 gemini 모델을 차례로 시도한다
      const names = (models ?? []).map((m) => m.replace(/^models\//, ''))
      const alts = names.filter((m) => /^gemini-/.test(m) && !/(image|tts|live|audio|embed|robotics|computer|native|vision|aqa|customtools|deep-research)/.test(m) && m !== conn.model)
        .concat(['gemini-flash-lite-latest', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'].filter((m) => m !== conn.model))
        .sort((a, b) => Number(/flash/.test(b)) - Number(/flash/.test(a)) || Number(/lite/.test(a)) - Number(/lite/.test(b))).filter((m, i, arr) => arr.indexOf(m) === i && m !== 'gemini-flash-lite-latest' && m !== 'gemini-2.5-flash-lite').slice(0, 4)
      alts.unshift(...['gemini-flash-lite-latest', 'gemini-2.5-flash-lite'].filter((m) => m !== conn.model)) // 가벼운 모델을 먼저
      let useConn = conn
      for (let t = 0; ; t++) {
        try { await streamChat(useConn, messages, (d) => { answer += d; patch(idx, { answer, stage: '생성' }) }, ctrl.signal); break }
        catch (e) {
          if (!(e instanceof ApiError) || ![404, 429, 500, 502, 503, 504].includes(e.status ?? 0) || answer || t >= alts.length || !/generativelanguage/.test(conn.baseUrl)) throw e
          if (e.status !== 404) await new Promise((r) => setTimeout(r, 1500)) // 일시적 과부하는 잠깐 쉬고 다른 모델로
          useConn = { ...conn, model: alts[t] }
          patch(idx, { stage: `생성 (${conn.model} 혼잡·불가 → ${alts[t]}로 다시 시도)` })
        }
      }
      if (useConn !== conn) { setConn(useConn); localStorage.setItem('model', useConn.model) }
      patch(idx, { stage: '판정' })
      const evidence = hits.map(chunkLine).join('\n')
      const input = { question, chunks: hits.map((h) => ({ id: h.chunk.id, section: h.chunk.section, text: h.chunk.text })), answer }
      try { patch(idx, { judge: await judge(useConn, question, evidence, answer), judgeInput: input }) }
      catch (e) { patch(idx, { judgeError: (e as Error).message, judgeInput: input }) }
      patch(idx, { stage: '완료', done: true })
    } catch (e) {
      const err = e as Error
      if (err.name === 'AbortError') patch(idx, { stage: '중지됨', done: true })
      else {
        patch(idx, { error: err.message, stage: '오류', done: true })
        if (err instanceof ApiError) setBanner(err.status === 404 ? `404: 모델 '${conn.model}'을(를) 쓸 수 없습니다. ⚙ 설정의 모델명 칸을 눌러 목록에서 다른 모델(예: gemini-…-flash)을 고르세요.` : err.message)
      }
    } finally { setBusy(false); abortRef.current = null }
  }

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) }, [turns.length, turns[turns.length - 1]?.answer])

  const modelOk = models?.some((m) => m.replace(/^models\//, '') === conn.model)
  const connOpen = showConn
  const status = models ? (modelOk ? { cls: 'ok', text: '연결됨' } : { cls: 'warnp', text: '모델명 확인' }) : (!conn.apiKey && !isLocal(conn.baseUrl) ? { cls: 'warnp', text: '키 입력 필요' } : { cls: 'bad', text: '연결 안 됨' })
  const STEPS = ['임베딩', '검색', '생성', '판정']
  const stepOf = (stage: string) => stage.startsWith('임베딩') ? 0 : stage.startsWith('검색') ? 1 : stage.startsWith('생성') ? 2 : stage.startsWith('판정') ? 3 : 4
  const tone = (n: number) => (n >= 85 ? 'good' : n >= 60 ? 'mid' : 'low')
  const SAMPLES = ['네컷일기가 뭐야?', '그림 4컷은 얼마나 걸려?', '일기 원문이 서버에 저장돼?', '내일 날씨 어때?']
  const copy = (v: unknown) => navigator.clipboard.writeText(JSON.stringify(v, null, 2))

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden="true"><i /><i /><i /><i /></span>
          <div><h1>네컷일기</h1><p>사용 안내 챗봇</p></div>
        </div>
        <button className={`pill ${status.cls}`} onClick={() => setShowConn(!connOpen)} aria-expanded={connOpen}>
          <span className="dot" />{status.text}<span className="gear">⚙ 설정</span>
        </button>
      </header>

      <main>
        {connOpen && (
          <section className="panel conn">
            <h2>연결 설정</h2>
            {isLocal(conn.baseUrl) && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && (
              <p className="hint">주소가 localhost이면 <b>지금 쓰는 컴퓨터</b>의 Ollama에 접속합니다. 공유받은 챗봇이라면 <b>https 주소</b>와 키를 입력하세요.</p>
            )}
            <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              <small>서비스 선택:</small>
              {PRESETS.map((p) => (
                <button key={p.name} type="button" className={'btn' + (conn.baseUrl === p.baseUrl ? ' primary' : '')}
                  onClick={() => { setConn({ ...conn, baseUrl: p.baseUrl, model: p.model, noThink: p.noThink, apiKey: conn.apiKey.startsWith(p.keyPrefix) ? conn.apiKey : '' }); setModels(null) }}>{p.name}</button>
              ))}
            </div>
            <p className="hint">{PRESETS.find((p) => p.baseUrl === conn.baseUrl)?.keyHint ?? ''} · 키는 이 탭에만 두고 어디에도 저장·전송하지 않습니다(선택한 서비스로만 전송).</p>
            <div className="fields">
              <label>주소 <small>(/v1까지)</small><input value={conn.baseUrl} onChange={(e) => setConn({ ...conn, baseUrl: e.target.value })} /></label>
              <label>키 <small>(탭을 닫으면 지워짐)</small><input type="password" placeholder="API 키" value={conn.apiKey} onChange={(e) => setConn({ ...conn, apiKey: e.target.value })} /></label>
              <label>모델명<input list="model-list" value={conn.model} onChange={(e) => setConn({ ...conn, model: e.target.value })} /></label>
            </div>
            <datalist id="model-list">{(models ?? []).map((m) => m.replace(/^models\//, '')).filter((m) => /^gemini-/.test(m) || !/^models\//.test(m)).map((m) => <option key={m} value={m} />)}</datalist>
            <label className="check"><input type="checkbox" checked={!!conn.noThink} onChange={(e) => setConn({ ...conn, noThink: e.target.checked })} /> 생각 끄기 <small>(Qwen3.5·Ollama 권장 · 지원하지 않는 서버는 해제)</small></label>
            <div className="row">
              <button className="btn primary" onClick={check}>연결 확인 / 재시도</button>
              {models && <span className={modelOk ? 'ok' : 'bad'}>{modelOk ? '✓ 모델명 일치' : `모델 없음 (가능: ${models.join(', ')})`}</span>}
            </div>
          </section>
        )}

        {banner && (
          <div className="banner" role="alert"><span>{banner}</span><button className="btn" onClick={check}>재시도</button></div>
        )}

        {turns.length === 0 && (
          <section className="hero">
            <h2>일기를 4컷 만화로 바꿔 주는<br />네컷일기, 궁금한 걸 물어보세요</h2>
            <p>공개 저장소의 README·문서·개인정보처리방침 <b>{docs.length}개 조각</b>을 근거로 답하고, 답마다 <b>출처</b>를 보여 드려요.</p>
            <ul className="facts">
              <li><b>대상</b>네컷일기 사용법이 궁금한 방문자</li>
              <li><b>자료</b>공개 원문 청크 {docs.length}개</li>
              <li><b>범위 밖</b>자료에 없으면 “확인되지 않는다”고 답해요</li>
            </ul>
            <div className="samples">
              {SAMPLES.map((x) => <button key={x} className="sample" disabled={busy} onClick={() => ask(x)}>{x}</button>)}
            </div>
            <p className="tiny">첫 질문에서 임베딩 모델(약 200MB)을 내려받아요. 이후에는 캐시를 써서 빨라요.</p>
          </section>
        )}

        <section className="chat">
          {turns.map((t, i) => {
            const c = citeCheck(t.answer, t.hits)
            return (
              <div key={t.ts} className="turn">
                <div className="bubble user">{t.question}</div>
                <div className="bot">
                  <div className="avatar" aria-hidden="true">📔</div>
                  <div className="botbody">
                    {!t.done && (
                      <div className="progress">
                        <ol className="steps">
                          {STEPS.map((name, n) => <li key={name} className={n < stepOf(t.stage) ? 'done' : n === stepOf(t.stage) ? 'active' : ''}>{name}</li>)}
                        </ol>
                        <p className="stage">{t.stage}</p>
                      </div>
                    )}
                    {t.weak && <div className="note warnnote">⚠ 근거가 약해요(검색 1위 유사도 0.55 미만). 짧게 답하니 출처를 꼭 확인하세요.</div>}
                    <div className={`bubble bot ${!t.done ? 'streaming' : ''}`}>{t.answer ? <Rich text={t.answer} hits={t.hits} /> : (t.done ? '(답변 없음)' : '답변을 준비하고 있어요…')}</div>
                    {t.error && <div className="note badnote">{t.error} (표시된 답변은 유지돼요)</div>}

                    {t.hits.length > 0 && (
                      <details className="sources" open={!t.weak}>
                        <summary>{t.weak ? `검색된 자료 ${t.hits.length}개 (근거가 약해 접어 둠)` : `참고한 자료 ${t.hits.length}개`}</summary>
                        <div className="srclist">
                          {t.hits.map((h) => (
                            <a key={h.chunk.id} className={`src ${c.ids.includes(h.chunk.id) ? 'cited' : ''}`} href={h.chunk.url} target="_blank" rel="noreferrer" title={h.chunk.text}>
                              <span className="sid">{h.chunk.id}</span>
                              <span className="ssec">{h.chunk.section}</span>
                              <span className="smeta">{h.method === 'vector' ? '벡터' : 'BM25'} {h.score.toFixed(2)}</span>
                              <span className="sbar"><i style={{ width: `${Math.max(4, Math.min(100, h.score * 100))}%` }} /></span>
                              <span className="slink">원문 ↗</span>
                            </a>
                          ))}
                        </div>
                      </details>
                    )}

                    {t.done && t.answer && (
                      <div className="verify">
                        <p className="vnote">문장이 자연스러운 것과 근거가 있는 것은 별개예요. 아래 세 가지를 따로 보세요.</p>
                        <div className="vgrid">
                          <div className="vcard">
                            <h4>① 인용 검증 <small>기계 확인</small></h4>
                            {c.ids.length === 0 ? (t.judge?.refusal ? <p className="tiny">거절 답변이라 인용이 필요 없어요</p> : <p className="mid">[ID] 인용이 없어요</p>)
                              : c.unknown.length ? <p className="low">검색 결과에 없는 ID: {c.unknown.join(', ')}</p>
                              : <p className="good">{c.ids.join(', ')} 모두 검색 결과에 있어요</p>}
                          </div>
                          <div className="vcard">
                            <h4>② 자동 판정 <small>LLM</small></h4>
                            {t.judge ? (
                              <>
                                <p className={`score ${tone(t.judge.score)}`}>{t.judge.score}<small>점</small></p>
                                <p className="tiny">근거성 {t.judge.grounded ? '있음' : '없음'} · 거절 {t.judge.refusal ? '예' : '아니오'}</p>
                              </>
                            ) : <p className="mid">판정 없음</p>}
                          </div>
                          <div className="vcard">
                            <h4>③ 사람 평가</h4>
                            <div className="rate">
                              <button className={`chipbtn ${t.thumb === 'up' ? 'on' : ''}`} onClick={() => rate(i, { thumb: 'up' })}>👍 도움 됨</button>
                              <button className={`chipbtn ${t.thumb === 'down' ? 'on' : ''}`} onClick={() => rate(i, { thumb: 'down' })}>👎 아쉬움</button>
                            </div>
                            <div className="stars">
                              {[1, 2, 3, 4, 5].map((n) => (
                                <button key={n} className={`star ${(t.stars ?? 0) >= n ? 'on' : ''}`} onClick={() => rate(i, { stars: n })} aria-label={`${n}점`}>★</button>
                              ))}
                            </div>
                            {t.stars && t.judge && Math.abs(t.stars * 20 - t.judge.score) >= 30 && <p className="tiny low">자동 판정과 차이가 커요</p>}
                          </div>
                        </div>
                        {t.judge && (
                          <details className="jdetail">
                            <summary>판정 평어 · 자세히</summary>
                            <p>{t.judge.comment}</p>
                            <pre>{JSON.stringify(t.judge, null, 2)}</pre>
                            <div className="row">
                              <button className="btn" onClick={() => copy(t.judge)}>판정 JSON 복사</button>
                              <button className="btn" onClick={() => copy(t.judgeInput)}>입력 JSON 복사</button>
                            </div>
                          </details>
                        )}
                      </div>
                    )}
                    {t.judgeError && (
                      <div className="note badnote">judgeError: {t.judgeError} <button className="btn" onClick={() => copy(t.judgeInput)}>입력 JSON 복사</button></div>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
          <div ref={bottomRef} />
        </section>
      </main>

      <footer className="composer">
        <form onSubmit={(e) => { e.preventDefault(); ask() }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="네컷일기에 대해 물어보세요 (예: 네컷일기가 뭐야?)" disabled={busy} aria-label="질문" />
          {busy
            ? <button type="button" className="send stop" onClick={() => abortRef.current?.abort()}>■ 중지</button>
            : <button type="submit" className="send" disabled={!q.trim()}>보내기</button>}
        </form>
        <p className="tiny">
          사람 피드백은 이 브라우저에만 저장돼요 ·{' '}
          <button className="linkbtn" onClick={() => copy(JSON.parse(localStorage.getItem('feedback') ?? '{}'))}>피드백 JSON 복사</button>
        </p>
      </footer>
    </div>
  )
}
