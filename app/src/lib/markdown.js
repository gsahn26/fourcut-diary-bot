// 아주 작은 마크다운 해석기(굵게·기울임·코드·링크·목록·제목·코드블록 + [NC-001] 인용 배지).
// HTML 문자열을 만들지 않고 토큰만 돌려주므로, 화면에서 React 요소로 그리면 XSS 위험이 없다.
const INLINE_SRC = [
    // 1: 인용 [NC-001], [ID: NC-005], [NC-001, NC-002], [NC-006 | 섹션명]
    String.raw`\[(?:ID:\s*)?((?:NC-\d{3})(?:\s*[,，]\s*(?:ID:\s*)?NC-\d{3})*)(?:\s*\|[^\]]*)?\]`,
    String.raw`\*\*([^*]+?)\*\*`, // 2: 굵게
    String.raw`__([^_]+?)__`, // 3: 굵게(밑줄)
    "`([^`]+)`", // 4: 코드
    String.raw`(https?:\/\/[A-Za-z0-9\-._~:\/?#@!$&+,;=%]+)`, // 5: 주소(ASCII만. 한글이 바로 붙어도 주소에 끼지 않게)
    String.raw`\*([^*\s][^*]*?)\*`, // 6: 기울임
].join("|");

export function parseInline(text) {
  // 재귀 호출이 서로의 lastIndex를 건드리지 않도록 호출마다 새 정규식을 쓴다
  const re = new RegExp(INLINE_SRC, "g");
  const out = [];
  let last = 0, m;
  const pushText = (v) => { if (v) out.push({ t: "text", v: v.replace(/\*\*/g, "") }); }; // 스트리밍 중 닫히지 않은 ** 숨김
  while ((m = re.exec(text))) {
    pushText(text.slice(last, m.index));
    if (m[1]) out.push({ t: "cite", ids: m[1].match(/NC-\d{3}/g) });
    else if (m[2] ?? m[3]) out.push({ t: "bold", c: parseInline(m[2] ?? m[3]) });
    else if (m[4]) out.push({ t: "code", v: m[4] });
    else if (m[5]) {
      const url = m[5].replace(/[.,;:!?]+$/, "");
      out.push({ t: "link", v: url });
      last = m.index + url.length; re.lastIndex = last;
      // 주소 바로 뒤에 한글이 붙어 있으면 공백을 하나 넣는다. 복사해 메신저에 붙여도 주소가 한글까지 이어지지 않는다
      if (/[가-힣]/.test(text[last] ?? "")) out.push({ t: "text", v: " " });
      continue;
    } else if (m[6]) out.push({ t: "em", c: parseInline(m[6]) });
    last = m.index + m[0].length;
  }
  pushText(text.slice(last));
  return out;
}

export function parseBlocks(text) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks = [];
  let para = [], list = null, code = null;
  const flushPara = () => { if (para.length) { blocks.push({ t: "p", lines: para.map(parseInline) }); para = []; } };
  const flushList = () => { if (list) { blocks.push(list); list = null; } };
  for (const line of lines) {
    if (code) {
      if (/^\s*```/.test(line)) { blocks.push({ t: "code", v: code.join("\n") }); code = null; } else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { flushPara(); flushList(); code = []; continue; }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    const h = line.match(/^\s{0,3}#{1,4}\s+(.*)$/);
    if (h) { flushPara(); flushList(); blocks.push({ t: "h", c: parseInline(h[1]) }); continue; }
    const ul = line.match(/^\s*[-*•]\s+(.*)$/), ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const kind = ul ? "ul" : "ol";
      if (!list || list.t !== kind) { flushList(); list = { t: kind, items: [] }; }
      list.items.push(parseInline((ul ?? ol)[1]));
      continue;
    }
    flushList(); para.push(line);
  }
  if (code) blocks.push({ t: "code", v: code.join("\n") }); // 스트리밍 중 닫히지 않은 코드블록
  flushPara(); flushList();
  return blocks;
}
