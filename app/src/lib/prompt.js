// 답변 프롬프트 조립. 앱과 평가 스크립트(run-eval.mjs)가 같은 함수를 쓴다.
export const DOMAIN = "네컷일기(일기를 쓰면 AI가 4컷 웹툰으로 바꿔 주는 무료 웹앱)";

export const kstNow = () => new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });

export const chunkLine = (h) => `[${h.chunk.id} | ${h.chunk.section}] ${h.chunk.text}`;

// opts.lengthRule: 답변 길이 지시(실험용), 기본은 없음
// opts.strictAbsence: 자료에 없는 것을 "기능이 없다"로 단정하지 않게 하는 문구(실험용)
export function buildMessages(question, hits, weak, now = kstNow(), opts = {}) {
  const lines = [
    `다음 자료는 ${DOMAIN}에 대한 공개 문서에서 뽑은 조각입니다.`,
    opts.strictAbsence
      ? "자료에 있는 내용만 답합니다. 자료에 없는 내용은 '자료에서 확인되지 않습니다'라고만 말하고, 그 기능이나 사실이 없다고 단정하지 않습니다."
      : "자료에 있는 내용만 답하고, 자료에 없으면 없다고 말합니다.",
    "질문의 일부만 자료에 있으면 있는 부분만 답하고, 나머지는 자료에 없다고 말합니다.",
    ...(weak ? ["주의: 검색된 조각의 유사도가 낮습니다. 짧게 답합니다."] : []),
    ...(opts.lengthRule ? [opts.lengthRule] : []),
    "근거가 된 조각의 [ID]를 답 안에서 표시합니다.",
    `현재 시각은 ${now}(KST)입니다. '지금', '올해', '다음 주' 같은 상대 표현은 이 시각을 기준으로 해석합니다.`,
  ];
  return [
    { role: "system", content: lines.join("\n") },
    { role: "user", content: `[자료]\n${hits.map(chunkLine).join("\n")}\n\n[질문]\n${question}` },
  ];
}
