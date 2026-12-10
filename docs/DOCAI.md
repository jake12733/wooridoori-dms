# 한 줄 문서 AI (DocAI) — 설계 · 연동 · 운영 가이드

> "프롬프트 한 줄로 서류 수정 · 신규 생성 · 자동 검토"
> 위치: **AI 메뉴 → [한 줄 문서 AI] 탭**, 또는 문서 화면 상단 **[한 줄 AI]** 버튼(해당 문서가 대상으로 자동 지정)

---

## 1. 5개 스킬 모듈

| # | 스킬 | 하는 일 | 구현 위치 (`assets/js/core/docai.js`) |
|---|---|---|---|
| ① | **의도·대상 라우터** | 한 줄을 EDIT / CREATE / REVIEW로 판별 (규칙 우선, 애매하면 Haiku 분류). 대상 문서는 직접 지정 → 따옴표 제목 일치 → TF-IDF 유사도 검색 순으로 자동 연결. "대조/교차/서로 맞는지"면 문서 2건을 묶어 교차검토 | `route()`, `search()` |
| ② | **조합 표준 양식·규정 매핑** | 공식 기관명, 금지 표기, 사업 유형, 문서 유형별 필수 항목, 문체 규칙을 매 요청 맨 앞 system 블록에 고정 (Prompt Caching 대상). 표준 양식(템플릿)·유사 사례 자동 첨부 | `profile()`, `profileBlock()` · 대표가 [엔진·양식 설정]에서 편집 |
| ③ | **문서 파싱·템플릿 채우기** | 워드형(HTML)·엑셀형(셀 주소 마크다운)·PDF·DOCX·XLSX·이미지·스캔·HWP/HWPX 원문 추출 → 수정본(HTML 전체 또는 셀 단위 ops) / 신규 초안 생성 | `extractDoc()`, `extractBlob()`, `editHtml()`, `editSheet()`, `createDoc()` |
| ④ | **Diff · 교차검증** | 문단→단어 2단계 Diff, 숫자 변경 목록, 셀 변경표. **코드 검증**: 합계·소계 = 항목 합, 금액 = 단가×수량, 존재하지 않는 날짜, 요일 불일치, 기간 역전, 날짜 표기 혼용, 필수 항목 누락, 비공식 기관명, 주민번호·휴대전화, 쉼표 오류, 자주 틀리는 맞춤법, 과다 삭제, [확인 필요] 잔존. **AI 정성 검토**: 문맥 오류·규정 위반 소지·문서 간 불일치 | `textDiff()`, `runChecks()`, `aiReview()` |
| ⑤ | **버전·승인·감사로그** | 결과는 `검토 필요` 상태 작업(Job)으로만 저장 (결과 본문은 IndexedDB). [승인·적용] 시 EDIT → 새 버전 vN+1 (원본 vN 보존), CREATE/파일 수정 → 새 문서(DRAFT). AI가 읽은 뒤 원본이 바뀌면 적용 전 경고. 감사 로그 `AI_RUN` / `AI_APPLY` / `AI_REJECT` / `AI_PROFILE` | `run()`, `applyJob()`, `rejectJob()` |

승인 권한: 작업을 실행한 담당자 본인 또는 대표·관리자. 적용된 문서는 기존 결재 흐름(제출 → 보완 → 승인·잠금)을 그대로 탑니다. 승인·잠금 문서는 AI도 수정하지 못합니다.

## 2. AI API 조합 (역할 분담)

```
한 줄 입력
  │
  ├─ ① 라우팅 ─────────── 규칙 → (애매할 때만) Claude Haiku   [light]
  ├─ ② 규정 블록 ───────── system[0] + cache_control:ephemeral  (Prompt Caching)
  ├─ ③ 파싱 ────────────── Upstage Document Parse (프록시)  ─ 없으면 PDF.js / SheetJS / mammoth / 비전 입력
  │    작성·수정 ────────── Claude Sonnet                       [main]
  ├─ ④ 코드 검증 ────────── 브라우저 규칙 엔진 (AI 아님, 항상 실행)
  │    정성 검토 ────────── Claude Sonnet / 교차·정밀 모드는 Claude Opus  [heavy]
  └─ ⑤ 저장 ────────────── LocalDB(aiJobs) + IndexedDB(결과) + 감사 로그
                             운영: PostgreSQL + Supabase pgvector (아래 §5)
```

| 역할 | 기본 모델 ID | 언제 |
|---|---|---|
| light | `claude-haiku-5-5` | 의도 분류, 연결 테스트 |
| main | `claude-sonnet-5-5` | 일반 수정·작성·검토 |
| heavy | `claude-opus-5-5` | 문서 2건 이상 교차검토, [정밀 모드] |

모델 ID는 [엔진·양식 설정]에서 바꿀 수 있습니다. **Claude 미연결 상태에서도 내장 Gemini로 자동 대체 실행**되므로 바로 써 볼 수 있고, Claude 호출이 일시 오류(429/5xx/네트워크)면 내장 엔진으로 넘어갑니다.

## 3. 연동 방법 (대표·관리자, 1회)

1. Cloudflare → Workers & Pages → Create Worker → `workers/docai-proxy.js` 붙여넣기 → Deploy
2. Settings → Variables and Secrets
   - Secret `ANTHROPIC_API_KEY` (필수)
   - Secret `UPSTAGE_API_KEY` (선택, 표·스캔·HWP 파싱 품질 향상)
   - Text `ALLOWED_ORIGIN` = `https://jake12733.github.io`
3. DMS → AI → 한 줄 문서 AI → **[엔진·양식 설정]** → 프록시 주소 입력 → [연결 테스트] → 저장
4. Cloudflare Rate Limiting 규칙(IP당 분당 30회 등) + Anthropic 콘솔 월 사용 한도 설정 권장

> 테스트 목적이라면 설정 창의 "이 브라우저에만 Claude API 키 직접 입력"도 가능하지만, 운영에서는 반드시 프록시를 쓰세요. 코드·DB에는 키가 저장되지 않습니다.

## 4. 보안 · 개인정보

- AI 전송 전 주민등록번호·카드번호 기본 마스킹 (체크 해제 가능)
- 열람 권한이 있는 문서만 검색·전송 (`WD.api.documents.visible()` + `WD.sec.canEdit`)
- 직원 화면 미리보기 중에는 실행·적용 차단
- 모든 실행·승인·반려·설정 변경은 감사 로그에 기록
- 기능 코드는 `WD.docai` 모듈 하나로 분리: 기관 고유값은 `profile`(DB)에만 있으므로 다른 기관에 같은 모듈을 그대로 이식 가능

## 5. 운영 전환: 검색·저장 (Supabase + pgvector)

```sql
create extension if not exists vector;

create table doc_chunks (
  id bigserial primary key,
  document_id uuid references documents(id) on delete cascade,
  version int not null,
  doc_type text,
  status text,                -- APPROVED 문서 우선 검색
  chunk text not null,
  embedding vector(1024),
  created_at timestamptz default now()
);
create index on doc_chunks using hnsw (embedding vector_cosine_ops);

create table ai_jobs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references users(id),
  prompt text not null,
  intent text check (intent in ('EDIT','CREATE','REVIEW')),
  target_document_id uuid references documents(id),
  base_version int,
  status text check (status in ('REVIEW_NEEDED','APPLIED','REVIEWED','REJECTED')) default 'REVIEW_NEEDED',
  score int, high_count int, payload jsonb,       -- 결과·diff·issues·호출 로그
  usage jsonb, decided_by uuid, decided_at timestamptz,
  created_at timestamptz default now()
);
-- RLS: 실행자 본인 + ceo/admin만 select/update
```

브라우저 `search()`(TF-IDF, 한글 2-gram)를 `match_doc_chunks(query_embedding, doc_type, k)` RPC로 바꾸면 됩니다. 승인된 수정 사례(`ai_jobs.status='APPLIED'`)를 함께 끌어오면 조합 문체가 더 잘 유지됩니다.

## 6. 도입 순서 (권장)

1. **1단계 (2~3주)**: 결과보고서 수정·검토, 가정통신문/안내문 신규, 정산서 합계 검토 3종만 운영 → 검토 리포트 오탐·미탐 수집
2. **2단계**: 오탐 많은 규칙은 [엔진·양식 설정]의 필수 항목·문체 규칙으로 조정, 자주 쓰는 양식을 템플릿으로 저장(라우터가 자동 연결)
3. **3단계**: 서버(DB) 전환 + pgvector 검색 + 프록시 Rate Limit, 다른 기관 확장 시 `profile`만 교체


## 7. 2차 확장 (2026-12-10) — 채팅 연결 · 실제 데이터 · 영수증 · 규정 근거 · 마감 · 되돌리기
파일: `assets/js/core/docai-plus.js`(신규), `assets/js/core/docai.js`, `assets/js/views/docai.js`, `assets/js/views/ai.js`, `workers/docai-proxy.js`

| # | 추가한 것 | 어디서 | 동작 |
|---|---|---|---|
| ① | 채팅 → 문서 에이전트 | AI 채팅 | `@문서` · "문서 종류 + 고쳐/작성/검토" · 직전 초안 후속 요청이면 `WD.docai.agent()`로 보냄. Claude 도구 호출(search_documents, read_document, list_templates, get_data, ask_regulation, create_document, edit_document, review_documents, revise_draft), Claude 미연결 시 Gemini JSON 플래너. 한 대화당 초안 최대 3건, 승인은 사람만 |
| ② | @문서 지정 | 한 줄 문서 AI 입력창 | `@` 입력 → 권한 내 문서 자동완성 → `targetIds`로 정확히 지정 |
| ③ | 이어서 수정(승인 전 다듬기) | 결과 카드 · 대화 스레드 | 직전 초안을 부모로 다시 생성(`parentJobId`), 이전 초안은 `이어서 수정됨`(SUPERSEDED). 검토 리포트에서 이어서 수정하면 지적 사항을 반영한 수정안 생성 |
| ④ | 섹션 단위 수정 | 엔진 | 섹션 4개 이상 · 1,800자 넘는 문서는 바꿀 섹션만 AI에 요청(토큰 절약 · 의도치 않은 변경 방지) |
| ⑤ | 슬롯 채우기 신규 작성 | 엔진 | 양식이 없으면 필수 항목별 내용만 AI가 쓰고 제목·번호·순서는 코드가 조립 → 필수 항목 누락 0 |
| ⑥ | 교정 노트 | 설정 › 교정 노트·사용 한도 | 반려 사유(켜짐) · 후속 수정 요청(꺼짐)이 쌓이고, 켜진 항목은 조합 규정 블록에 "반복 금지"로 붙음 |
| ⑦ | 실제 데이터 연결 | 엔진 | 출석부·정산 시트 요약(행 수 · 명단 인원 · 금액 합계), 경영 장부(대표), 재직 직원, 근태 통계를 프롬프트에 넣음. 없는 값은 [확인 필요] |
| ⑧ | 영수증 → 정산표 | 도구 | 사진·PDF 여러 장 → 날짜·거래처·금액 판독(CLOVA OCR 또는 AI 비전) → 기존 정산표 합계 행 위에 삽입 또는 새 정산표 → 승인 시 증빙 파일 자동 등록 |
| ⑨ | 규정·지침 근거 | 도구 · 엔진 | 제목·태그에 규정/지침/정관/요강/협약/매뉴얼이 있는 문서를 조항 단위로 색인, 작성·검토 때 관련 조항을 붙이고 "근거: 문서명 > 조항" 인용 |
| ⑩ | 회의 받아쓰기 | 도구 | Chrome·Edge 음성 인식(ko-KR) 또는 녹취록 붙여넣기 → 회의록 슬롯 생성 |
| ⑪ | 공휴일·주말 검사 | 코드 검증 | 2026~2027 관공서 공휴일·대체공휴일 표, 일정표·안내문·가정통신문은 '주의', 그 외 '참고' |
| ⑫ | 되돌리기 | 결과 카드 | 적용된 수정을 직전 버전 내용으로 새 버전 저장(이력 삭제 없음, 감사 로그 AI_REVERT) |
| ⑬ | 마감 캘린더 | 도구 | 마감 등록 → 로그인 알림 때 D-14/D-7/D-1 알림(작성자 + 대표·관리자) → [초안 만들기] |
| ⑭ | 사용 한도 | 설정 | 직원 40 · 실장 60 · 대표 무제한(기본, 하루 실행 횟수) |
| ⑮ | 자가 진단 | 도구(대표) | 검증 규칙 21개 회귀 테스트 |

### 프록시 추가 설정 (선택)
- `/messages`가 `tools`·`tool_choice`를 전달하도록 바뀌었습니다 → **Worker 코드를 다시 붙여넣고 Deploy** 해야 채팅 에이전트가 Claude 도구 호출로 동작합니다(이전 코드면 Gemini 플래너로 동작).
- 영수증 정확도를 높이려면 NAVER CLOVA OCR(영수증 특화) 도메인을 만들고 Worker에 `CLOVA_OCR_URL`(Text), `CLOVA_OCR_SECRET`(Secret)을 넣은 뒤 [엔진·양식 설정] › 영수증 인식 = CLOVA OCR 우선. (응답 필드 매핑은 문서 기준으로 작성, 실연동 확인 전)

### 검증 범위
- 별도 도메인에서 AI 응답을 모의(mock)로 넣어 확인: 자가 진단 21/21, 섹션 수정(숫자 변경 45→48 · 30→32 · 15→16 추출), 이어서 수정 체인, 승인→되돌리기(v1→v2→v3 복원), 슬롯 생성, 반려→교정 노트 반영, 영수증 행 삽입·합계·증빙 등록, 규정 조항 검색, 마감 D-7 알림, 한도 차단, 채팅 에이전트(검색→수정안 생성→결과 카드 링크).
- 실제 Claude·CLOVA 응답 품질, 음성 인식은 키·마이크 연결 후 확인 필요.


## 8. 시연 영상 · 정확도 보완 (2026-12-11)
- 시연 영상: [docs/media/docai-demo.mp4](media/docai-demo.mp4) (1분 46초, 실제 내장 AI(Gemini)로 촬영, AI 대기 구간만 4배속)
  - ① 한 줄로 가정통신문 새로 만들기 → 자동 검토 92점 → 승인 → 문서함 등록
  - ② "@결과보고서 참여 인원 48명으로 고치고 합계 맞춰 줘" → 지시한 곳만 수정(45→48, 800,000→825,000) → 변경점·검토 리포트 → 승인 → v2
- 촬영 중 발견해 고친 것
  - **수정 범위 규칙 강화**: 요청에 적힌 값과 그 때문에 반드시 바뀌는 합계만 고치고, 수량·단가 등 연동돼 보이는 값은 바꾸지 않고 "함께 바꿀지 확인"으로 남김 (이전에는 수량까지 45→48로 바꾸는 경우가 있었음)
  - **요청 외 변경 검사(코드)**: 요청 문장에 없는 숫자로 바뀐 곳(합계·소계 줄 제외)을 '요청 외 변경'으로 표시
  - **날짜 연도 이어받기**: "2027년 1월 6일 ~ 1월 22일(금)"처럼 뒤 날짜에 연도가 없으면 앞 연도를 이어받음 (이전에는 2026년으로 보고 요일 오류로 잘못 표시)
  - **문서 유형 판별**: 수정·검토는 대상 문서 제목의 유형을 우선 (결과보고서를 고치며 "예산 집행표"를 말해도 결과보고서로 판단)
  - **내장 AI 할당량 초과 시 자동 재시도**(12초·24초 후 최대 2회), 규정 조항 자동 첨부는 관련도 높은 것만
  - 자가 진단 22개로 확대

## 9. 3차 확장 (2026-12-11): AI 학습 센터 (AI 용어 12개를 기능으로)

유튜브 「모르면 따라가기 힘든 AI 용어정리 12개」(혼잡스, 2026-07)의 흐름("신입 AI를 우리 회사에 맞게 키운다")을 기준으로, 각 개념을 이 시스템 기능에 연결했습니다. 새 파일: `assets/js/core/docai-learn.js`, `assets/js/views/docai-learn.js`, `server/mcp/`.

| # | 용어 | 이 시스템에서 | 상태 |
|---|---|---|---|
| 1 | LLM | Claude Haiku·Sonnet·Opus 역할 분담 + 내장 Gemini 대체 | 기존 |
| 2 | 멀티모달 | 사진·스캔 PDF·영수증 판독, 음성 받아쓰기 | 기존 |
| 3 | RLHF | 결과마다 좋아요/아쉬워요, 승인/반려, 이어서 수정에서 **선호 쌍** 자동 수집 → 승인 사례·교정 노트·학습 데이터 | 추가 |
| 4 | 파인튜닝 | 승인 결과 → **Vertex AI(Gemini) SFT JSONL**·대화형 JSONL·DPO JSONL 내보내기, Worker `/tuned`로 튜닝 모델 연결, 평가로 비교 | 추가 |
| 5 | 프롬프트 엔지니어링 | 입력 중 빠진 정보(날짜·장소·대상·문의·@대상) 안내, [AI로 다듬기] | 추가 |
| 6 | 지식 베이스 | 권한 안 문서 섹션 색인 + **조합 용어집**(규정 블록에 고정 → 캐시) | 추가 |
| 7 | RAG | [지식 베이스 질문] BM25 검색 → 출처 번호 답변, 근거 없으면 "자료 없음" | 추가 |
| 8 | MCP | 도구 목록 MCP 형식 내보내기, `server/mcp/` 읽기 전용 참고 서버(Claude Desktop) | 추가 |
| 9 | AI 에이전트 | 도구 14종 (추가: ask_knowledge · add_deadline · calendar_link · email_draft_link · queue_notification) | 확장 |
| 10 | 워크플로우 자동화 | 규칙 5종: 아침 브리핑, 70점 미만 알림, 승인 시 Slack, 마감 D-7 초안, 승인 5건마다 재학습 | 추가 |
| 11 | 하네스 | 사람 승인 필수(기존) + 역할별 도구 권한, 대화당 초안 한도, 외부 발송은 사람 클릭, AI 행동 기록 | 확장 |
| 12 | AGI·ASI | 아직 존재하지 않는 목표 개념 → 구현 대상 아님 | - |

### 이 AI도 학습·파인튜닝이 되나요? (2026년 12월 기준)
- **Claude**: API 파인튜닝 없음. Bedrock의 Claude 3 Haiku 튜닝도 2026-09-10 Oregon 종료.
- **OpenAI**: 파인튜닝 플랫폼 종료 수순(신규 사용자 불가, 기존 고객도 2026-12-15까지 학습 작업 생성).
- **Gemini (Google Vertex AI)**: 지도 미세조정(SFT) 지원 (Gemini 2.5 Flash/Flash-Lite/Pro, 3.x Flash 계열). Google 권장 시작 100건, 튜닝 리전 us-central1·europe-west4.
- **오픈모델**: 직접 튜닝 후 OpenAI 호환 API(vLLM·Ollama 등)로 서빙 → Worker `TUNED_BASE_URL`.
- 그래서 이 시스템은 (1) 지금 바로: 승인 사례 few-shot·용어집·교정 노트·**자체 ML 분류기**로 "파인튜닝 없이" 학습하고, (2) 데이터가 100건 넘게 쌓이면: Vertex AI 학습 파일로 튜닝 → `/tuned` 연결 → [평가]에서 기본 모델과 비교 → 좋으면 켜고 나쁘면 끕니다.

### 머신러닝 (자체 분류기)
- 브라우저 안 **다항 나이브 베이즈**. 의도는 어미·동사 특징(단어 앞·끝 2자, 마지막 두 단어), 문서 유형은 한글 2-gram.
- 학습 데이터: 기본 예문 62개 + 승인된 실제 요청(가중 2) + 대표가 교정한 라벨(가중 3). 승인 5건마다 자동 재학습.
- 5겹 교차검증 의도 정확도 87.1%(기본 예문만, 테스트 환경). 기준값별 적용률·정확도 보정표를 보여 주고, 확신 80% 이상이면 Haiku 분류 호출을 생략.

### 튜닝 모델 연결 방식
- 운영 호출과 학습 데이터가 **같은 프롬프트 모양**을 쓰도록 `createMsg / editMsg / createTarget / editTarget`를 docai.js 한 곳에 둠 (Google 권장: "운영 데이터와 형식 일치").
- 튜닝 모델을 켜면 작성·수정(main)만 `/tuned`로 가고, 검토·분류는 기본 모델 유지. 실패 시 기본 모델로 자동 대체.

### 프록시 추가 설정 (선택)
| 변수 | 용도 |
|---|---|
| `SLACK_WEBHOOK_URL` (Secret) | 자동화·에이전트 Slack 알림 (발송은 대기열 → 사람 클릭) |
| `VERTEX_ENDPOINT` + `GCP_SA_JSON` (Secret) | Vertex AI 튜닝 엔드포인트 (서비스 계정 JWT → OAuth 토큰) |
| `TUNED_BASE_URL` + `TUNED_MODEL` (+ `TUNED_API_KEY`) | OpenAI 호환으로 서빙하는 튜닝 오픈모델 |

### 검증 범위
- 자가 진단 41/41 (기존 22 + 학습 19). 테스트 환경(example.com, 모의 AI)에서 승인→사례 수집→few-shot 주입, 이어서 수정→선호 쌍, 데이터셋 3형식, 지식 베이스 답변·근거 없음 처리, 에이전트 새 도구 4종 실행·하네스 차단, 평가(라우팅 4/4·전체 6/6, 저장 안 됨), 자동화 알림, 튜닝 모델 경로(모의 프록시)를 확인.
- Worker `/slack`·`/tuned`(OpenAI 호환·Vertex)는 모의 응답으로 요청 형식만 확인. RS256 JWT 서명은 브라우저 WebCrypto로 서명·검증 확인. **실제 Slack·Vertex·튜닝 모델 연결은 미시험**.
- MCP 서버는 처리기(createServer)만 브라우저에서 시험(initialize·tools/list·tools/call·오류). **Node 실행·Claude Desktop 연결은 미시험**.
