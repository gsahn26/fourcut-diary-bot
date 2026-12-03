import type { ReactNode } from 'react'
import type { Inline } from './markdown'
import { parseBlocks } from './markdown.js'

interface HitLite { chunk: { id: string; url: string; section: string } }

// 답변의 마크다운을 React 요소로 그린다. HTML 문자열을 쓰지 않아 스크립트가 실행될 수 없다.
// [NC-001] 같은 인용은 검색 결과에 있으면 원문 링크 배지로, 없으면 경고 배지로 보여 준다.
export function Rich({ text, hits }: { text: string; hits: HitLite[] }) {
  const byId = new Map(hits.map((h) => [h.chunk.id, h.chunk]))

  const inline = (xs: Inline[], path: string): ReactNode[] =>
    xs.map((x, i) => {
      const key = `${path}.${i}`
      switch (x.t) {
        case 'text': return x.v
        case 'bold': return <strong key={key}>{inline(x.c, key)}</strong>
        case 'em': return <em key={key}>{inline(x.c, key)}</em>
        case 'code': return <code key={key}>{x.v}</code>
        case 'link': return <a key={key} href={x.v} target="_blank" rel="noreferrer noopener">{x.v}</a>
        case 'cite':
          return (
            <span key={key} className="cites">
              {x.ids.map((id) => {
                const c = byId.get(id)
                return c
                  ? <a key={id} className="cite" href={c.url} target="_blank" rel="noreferrer noopener" title={`${c.section} · 원문 열기`}>{id}</a>
                  : <span key={id} className="cite bad" title="검색 결과에 없는 ID예요">{id}?</span>
              })}
            </span>
          )
      }
    })

  return (
    <div className="rich">
      {parseBlocks(text).map((b, bi) => {
        const k = `b${bi}`
        switch (b.t) {
          case 'h': return <p key={k} className="rh">{inline(b.c, k)}</p>
          case 'code': return <pre key={k}>{b.v}</pre>
          case 'ul': return <ul key={k}>{b.items.map((it, i) => <li key={i}>{inline(it, `${k}.${i}`)}</li>)}</ul>
          case 'ol': return <ol key={k}>{b.items.map((it, i) => <li key={i}>{inline(it, `${k}.${i}`)}</li>)}</ol>
          case 'p':
            return (
              <p key={k}>
                {b.lines.map((ln, li) => (
                  <span key={li}>{li > 0 && <br />}{inline(ln, `${k}.${li}`)}</span>
                ))}
              </p>
            )
        }
      })}
    </div>
  )
}
