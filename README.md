# toondiary 안내 챗봇 (RAG, 연습용)

사진 한 장으로 4컷 만화 일기를 만드는 앱 **toondiary**를 공개 자료로 안내하는 브라우저 RAG 챗봇입니다.
네컷만화일기 자료를 확인하기 전, 파이프라인을 익히려고 비슷한 공개 앱으로 만든 연습 프로젝트입니다.

- 배포 주소: https://gsahn26.github.io/fourcut-diary-bot/
- PRD: [PRD.md](PRD.md)

## 동작 방식
질문 → 브라우저에서 임베딩(`onnx-community/embeddinggemma-300m-ONNX`, 768차원) → 벡터 상위 10개 + BM25 후보 → 프롬프트 조립 → Ollama(OpenAI 호환 API) 스트리밍 답변 → 출처 칩 → 자동 판정 배지.
벡터 1위 코사인 유사도가 0.55 미만이면 "근거 약함" 경고를 표시합니다.

## 처음 쓰는 방법
Pages(https) 페이지에서 내 컴퓨터의 Ollama를 부르려면 아래 설정이 필요합니다.

1. Ollama가 실행 중이고 모델이 있어야 합니다. 예: `ollama pull qwen3.5:4b-mlx`
2. Pages 출처를 허용하고 Ollama를 다시 시작합니다.
   - macOS 앱: `launchctl setenv OLLAMA_ORIGINS "https://gsahn26.github.io"` 후 Ollama 재시작
   - 터미널 실행: `OLLAMA_ORIGINS="https://gsahn26.github.io" ollama serve`
3. 페이지를 열고 입력합니다.
   - 주소: `http://localhost:11434/v1`
   - 키: 아무 값(예: `local`). 저장되지 않습니다.
   - 모델명: `ollama list`에 있는 이름
4. Chrome이 로컬 네트워크 접근을 물으면 허용합니다.
5. 연결 확인에서 "연결됨", "모델명 일치"가 뜨면 질문하세요.
   첫 질문에서 임베딩 모델(약 200MB)을 내려받으니 끝날 때까지 기다립니다.

문제 해결: 연결 안 됨이면 주소와 `OLLAMA_ORIGINS`를, 404면 `/v1` 경로와 모델명을 확인하세요.
Qwen3.5는 먼저 생각하고 답하므로 첫 응답이 느릴 수 있습니다.

## 로컬 개발
```bash
cd app
npm install
npm run dev
```
자료를 바꿀 때는 `app/public/chunks.json`을 고치고 `node embed-docs-browser-path.mjs`로 벡터를 다시 만듭니다.
검색 점검: `node check-retrieval.mjs --hybrid "질문"`

## 자료와 출처
모든 청크는 아래 원문에서 확인한 내용을 한국어로 옮긴 요약입니다.
- https://www.producthunt.com/p/toondiary/toondiary-3

확인하지 못한 항목: App Store 링크(404), 가격·플랫폼 정보. 청크는 현재 3개이며 교안의 11~15개에 못 미칩니다.
원문이 바뀌면 URL을 다시 열어 확인하고 임베딩을 다시 만드세요.

## 개발 중 확인한 사실
- Ollama의 `qwen3.5:4b-mlx`는 `response_format`에 HTTP 501을 반환합니다. 판정 요청은 400·501이면 옵션을 빼고 "JSON 객체 하나로만 답하세요"를 붙여 다시 보냅니다.
- 같은 요청을 옵션 없이 보내면 content에 JSON만 담겨 옵니다.

## 평가 기록 (미실시)
아직 Q1~Q9 실험을 하지 않았습니다. 아래 항목은 실험 후 채웁니다.

| 항목 | 내용 |
|---|---|
| 고정 질문 Q1~Q9 | (미정) |
| 변경 전 cited:true 수 / 직접 채점 | (미측정) |
| 바꾼 변수 | (미정) |
| 변경 후 측정값 | (미측정) |
| 동료 의견 vs 자동 판정 | 피드백 대기 |

## 팀원과 함께 테스트하기 (터널 공유)
내 Mac의 Ollama를 ngrok으로 공유합니다. ngrok 직결은 브라우저에서 안내 페이지와 CORS 때문에 막혀서 중계 서버를 둡니다.
```bash
PROXY_KEY=<공유 키> node tools/ollama-proxy.mjs     # 127.0.0.1:11435
ngrok http 11435
```
팀원은 크롬으로 사이트를 열고 주소에 `https://<ngrok 주소>/v1`, 키에 공유 키, 모델명에 `qwen3.5:4b-mlx`를 입력합니다.
중계 서버는 `GET /v1/models`, `POST /v1/chat/completions`만 통과시키고 공유 키를 검사합니다. 테스트가 끝나면 ngrok과 중계 서버를 종료하세요.
