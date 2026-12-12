# OPCT 연결 폴더 (데이터 다리)

DMS는 서버 없는 정적 사이트라 데이터가 **이 브라우저**(localStorage `wd_db_v1`, IndexedDB `wd_files_v1`)에만 있습니다.
그래서 바깥 AI(OPCT 에이전트, Claude Desktop 등 MCP 클라이언트)는 DMS를 직접 읽거나 쓸 수 없습니다.
**OPCT 연결 폴더**는 PC 폴더 하나를 사이에 두고 주고받는 "다리"입니다.

```
DMS(브라우저) ──내보내기──▶ _sync/kb/wooridoori-kb.json ──▶ OPCT · MCP 서버(읽기)
DMS(브라우저) ◀─가져오기── _sync/inbox/*.json ◀────────── OPCT · MCP 쓰기 도구(초안 제안)
DMS(브라우저) ──결과 보고─▶ _sync/outbox/<작업id>.json ──▶ OPCT(학습 루프: 승인/반려 사유)
DMS(브라우저) ──명령────▶ _sync/requests/<요청id>.json ──▶ OPCT 감시 루틴 → 우리두리 사무장
DMS(브라우저) ◀─상태──── _sync/responses/<요청id>.json ◀── OPCT (running · done · failed · need_input)
```

## 사용법
1. PC의 **크롬 또는 엣지**로 DMS에 대표·관리자 계정으로 로그인합니다. (사파리·파이어폭스·모바일은 폴더 연결 미지원)
2. AI → 한 줄 문서 AI → **AI 학습 센터** → **자동화·연결** → **OPCT 연결 폴더** 카드에서 [폴더 연결]을 누르고 `문서\우리두리-AI` 폴더를 고릅니다. 브라우저가 "파일 편집 허용"을 물으면 허용합니다.
3. [지금 동기화] 또는 **자동 동기화**(DMS 창이 열려 있는 동안 60초마다 + 접속 시)를 켭니다.
4. OPCT/MCP가 넣은 작업은 한 줄 문서 AI의 **검토 필요** 목록에 "OPCT (외부 AI 초안)"으로 나타납니다. 결과·변경점·검토 리포트를 확인하고 승인하거나 반려합니다.
   - 수정(`edit`) 승인 → 원본은 보존되고 **새 버전**으로 저장 (되돌리기 가능)
   - 신규(`create`, `receipt_rows`) 승인 → 고른 폴더에 **DRAFT 문서**로 등록
   - SNS 초안(`sns_draft`) → SNS 화면 **블로그 발행 대기 목록**에만 들어감 (자동 게시 없음)
5. 승인·반려 직후(또는 다음 동기화 때) `_sync/outbox/<작업id>.json`에 결과가 기록됩니다.

브라우저를 다시 열면 보안상 폴더 권한이 풀릴 수 있습니다. 카드에 "권한 다시 허용 필요"가 보이면 [폴더 다시 연결]을 누르세요.

## 폴더 구조
| 경로 | 쓰는 쪽 | 내용 |
|---|---|---|
| `_sync/kb/wooridoori-kb.json` | DMS | 지식 베이스 스냅샷 (MCP용 데이터 내보내기와 같은 형식 `wooridoori-kb/1`) — 최신 본문만, 주민번호·카드번호 마스킹, **대표 전용 폴더 제외**. 데이터가 바뀌었을 때만 다시 씀 |
| `_sync/status.json` | DMS | 마지막 동기화 시각, 가져옴·오류·결과 보고 건수, 대기 중인 OPCT 작업 수 |
| `_sync/inbox/*.json` | OPCT · MCP | 작업 파일 (아래 스키마). 한 번에 최대 50개 처리 |
| `_sync/inbox/done/` | DMS | 처리한 작업 파일 보관 (원본은 inbox에서 삭제) |
| `_sync/inbox/error/` | DMS | 형식 오류 파일 + `<파일명>.error.txt`(사유) |
| `_sync/outbox/<작업id>.json` | DMS | 승인/반려 결과 |
| `_sync/requests/<요청id>.json` | DMS | [🖥 OPCT로 실행]으로 보낸 한 줄 명령 (아래 스키마). DMS는 쓰기만 하고 지우지 않음 |
| `_sync/responses/<요청id>.json` | OPCT | 요청 처리 상태. DMS가 동기화(60초)마다 읽음 |

## 작업 파일 스키마 v1
```json
{
  "v": 1,
  "id": "opct_20261212_0001",
  "type": "create",
  "title": "12월 정기수업 결과보고서",
  "folder": "수업·운영",
  "kind": "doc",
  "content": "# 결과보고\n\n- 참여 12명",
  "targetDocId": null,
  "instruction": "12월 정기수업 결과보고 초안",
  "source": "opct",
  "createdAt": "2026-12-12T09:00:00+09:00"
}
```
| 필드 | 필수 | 설명 |
|---|---|---|
| `v` | ✔ | 항상 `1` |
| `id` | ✔ | 영문·숫자·`_.-` 1~80자. 같은 id는 한 번만 가져옴(중복 무시) |
| `type` | ✔ | `create`(새 문서) · `edit`(기존 문서 수정안) · `receipt_rows`(영수증 행) · `sns_draft`(SNS 초안) |
| `title` | create·receipt·sns | 120자 이하 |
| `folder` | | DMS 폴더 이름 또는 경로(예: `회계·정산`). 쓰기 권한 없는/없는 폴더면 승인할 때 고름 |
| `kind` | | `doc`(기본) 또는 `sheet`. `receipt_rows`는 항상 sheet, `sns_draft`는 doc |
| `content` | ✔ | doc = **마크다운** 문자열(제목·목록·표·굵게 지원, HTML은 걸러짐) / sheet = **2차원 배열** (최대 3000행 × 60열) |
| `targetDocId` | edit ✔ | 수정할 문서 id(`wooridoori-kb.json`의 documents[].id). `receipt_rows`에 넣으면 그 시트 끝에 행을 덧붙인 수정안 |
| `instruction` | | 무엇을 왜 했는지 한 줄 (검토 화면·감사 로그에 표시) |
| `tags` | | sns_draft 해시태그 배열 |
| `source` | | `"opct"` |
| `createdAt` | | ISO 시각 |

`edit`의 content는 **수정된 전체 본문**입니다(부분 패치 아님). 시트 수정은 첫 번째 시트만 바꾸고 나머지 시트는 보존합니다. 파일·한글(HWP) 문서는 수정 대상이 될 수 없으니 `create`로 보내세요.

## 결과 파일 (outbox)
```json
{ "v": 1, "id": "opct_20261212_0001", "type": "create", "jobId": "aij_…", "title": "…",
  "status": "APPLIED", "decidedBy": "ceo", "decidedAt": "2026-12-12T10:00:00Z",
  "rejectReason": "", "resultDocId": "doc_…", "resultVersion": null, "note": "새 문서 등록 → 수업·운영" }
```
- `status`: `APPLIED`(승인·적용) · `REJECTED`(반려) · `REVERTED`(적용 후 되돌림) · `SUPERSEDED`(이어서 수정됨) · `QUEUED`(SNS 초안이 대기 목록에 들어감)
- `decidedBy`는 **역할만**(ceo/admin/manager/staff) 기록하고 이름·이메일은 남기지 않습니다.
- OPCT는 `rejectReason`을 다음 초안 작성 때 반영합니다(학습 루프).

## DMS → OPCT 명령 (requests / responses)
한 줄 문서 AI 입력창과 AI 채팅 입력창 옆 **[🖥 OPCT로 실행]** 버튼(폴더가 연결돼 있고 대표·관리자일 때만 보임)을 누르면 입력한 한 줄이 그대로 `_sync/requests/`에 요청 파일로 저장됩니다. 기존 [실행]·[전송] 버튼 동작은 바뀌지 않습니다.
**OPCT가 꺼져 있으면 요청은 폴더에 대기했다가 OPCT가 켜지면 처리됩니다.**

흐름:
1. DMS → `_sync/requests/<id>.json` (status `queued`, 감사 로그 `OPCT_REQUEST`)
2. OPCT 감시 루틴이 새 요청을 발견 → 우리두리 사무장이 처리 → `_sync/responses/<id>.json`에 `running` → `done`/`failed`/`need_input`
3. 만든 초안은 지금처럼 `_sync/inbox/*.json`(작업 파일 v1)에 넣고 그 id를 `inboxIds`에 적음
4. DMS 동기화(자동 60초 / [지금 동기화])가 responses를 먼저 읽어 **OPCT 요청 현황** 표를 갱신 → `done`이면 알림함에 "OPCT 완료: 요약" 1건(요청당 1번) → 같은 동기화에서 inbox를 가져와 **검토 필요**로 등록
5. `need_input`이면 표에 질문과 [답하기]가 뜨고, 답은 `replyTo`가 붙은 **새 요청**으로 보냄

### 요청 파일 (DMS가 씀)
```json
{
  "v": 1,
  "id": "dms-20261212-223015-a1b2",
  "command": "강사 회의 안내 공문 존댓말로 다듬어 줘",
  "docId": "doc_…",
  "docTitle": "강사 회의 안내",
  "from": "ceo",
  "createdAt": "2026-12-12T13:30:15.000Z",
  "status": "queued",
  "content": "## 안내\n…(마스킹된 본문)",
  "attachments": [{ "id": "doc_…", "title": "…", "kind": "doc", "folder": "수업·운영", "version": 1, "content": "…" }],
  "replyTo": null,
  "answers": [],
  "source": "wooridoori-dms",
  "responseFile": "_sync/responses/dms-20261212-223015-a1b2.json",
  "inboxDir": "_sync/inbox"
}
```
| 필드 | 설명 |
|---|---|
| `id` | `dms-YYYYMMDD-HHMMSS-랜덤4` (응답 파일 이름도 같은 id) |
| `command` | 입력한 한 줄 그대로 (최대 2000자) |
| `docId` / `docTitle` | 한 줄 문서 AI에서 [대상 문서]를 고르거나 `@[문서]`로 지정한 경우. 없으면 `null` |
| `from` | **역할만** (`ceo` / `admin`). 이름·이메일은 넣지 않음 |
| `content` / `attachments[]` | 지정 문서 본문. MCP 내보내기와 같은 규칙(최신 본문 · 주민번호·카드번호 마스킹 · 2만 자). **대표 전용 폴더 문서는 거부**(파일을 만들지 않음). 최대 3건 |
| `replyTo` / `answers` | need_input 질문에 답할 때만: 원래 요청 id와 답 |

### 응답 파일 (OPCT가 씀)
```json
{ "id": "dms-20261212-223015-a1b2", "status": "done", "summary": "강사 회의 안내 공문 초안 1건 작성",
  "questions": [], "files": ["01-문서초안/20261212_공문_강사회의안내_v초안.md"],
  "inboxIds": ["opct-20261212-2233-instructor-meeting"], "finishedAt": "2026-12-12T13:33:00Z" }
```
- `status`: `running`(처리 중) · `done`(완료) · `failed`(실패, summary에 사유) · `need_input`(questions에 질문)
- 같은 파일을 덮어써서 상태를 바꾸면 됩니다. DMS는 내용이 바뀐 경우에만 표를 갱신하고, `done` 알림은 요청당 한 번만 냅니다.
- 요청 목록(최근 50건)은 이 브라우저 localStorage `wd_opct_requests`에만 저장됩니다(DMS 본 데이터 `wd_db_v1`과 분리). 다른 기기에서 보낸 요청의 응답이 오면 "(다른 기기에서 보낸 요청)"으로 표시합니다.
- OPCT 쪽은 결과를 **초안**으로만 만듭니다. 게시·발송·결제·계약·신고는 하지 않습니다.

## 보안·하네스
- 폴더 연결·동기화는 **대표·관리자만** 할 수 있습니다. 직원 화면에는 카드가 보이지 않습니다.
- 가져온 작업은 전부 **검토 필요** 초안입니다. 사람이 승인하기 전에는 문서함·원본에 아무것도 반영되지 않으며 원본을 덮어쓰지 않습니다.
- DMS는 OPCT 초안에 **코드 검증**(합계·날짜·요일·필수 항목·개인정보)을 돌려 점수와 위험 항목을 붙입니다. AI 정성 검토 호출은 하지 않습니다(비용 0).
- 감사 로그: 가져오기 `OPCT_SYNC_IMPORT`, 내보내기·연결·해제 `OPCT_SYNC_EXPORT`, 명령 요청 `OPCT_REQUEST`.
- 연결 폴더에는 조합 내부 자료가 저장됩니다. 클라우드 공유 폴더·메신저에 올리지 마세요. `wooridoori-kb.json`은 마스킹되지만 이름·연락처 등은 문서 내용 그대로일 수 있습니다.
- 마크다운 본문은 HTML로 바꾼 뒤 DMS의 `sanitizeHtml`을 통과합니다(스크립트·iframe·이미지 등 제거).
- 블로그·인스타 **자동 게시는 하지 않습니다**. 게시·발송·결제·신고·계약은 언제나 사람이 직접 합니다.

## MCP 쓰기 도구
`server/mcp/wooridoori-mcp.mjs --sync "C:/Users/…/Documents/우리두리-AI"`로 실행하면 MCP 클라이언트가
`create_draft_document` · `propose_edit` · `add_receipt_rows` · `create_sns_draft`로 `_sync/inbox`에 작업 파일을 만들고,
`list_job_results`로 outbox 결과를 읽습니다. 자세히: [server/mcp/README.md](../server/mcp/README.md)

## 코드
- `assets/js/core/opct-bridge.js` — `WD.opct` (connect · attach · syncNow · setAuto · importTask · validate · mdToHtml · renderCard · send · answer · requests · readResponses · renderReqTable)
- [🖥 OPCT로 실행] 버튼은 opct-bridge.js가 `[data-dai-go]`(한 줄 문서 AI)와 `#ai-chat-send`(AI 채팅) 옆에 붙입니다(뷰 파일 수정 없음).
- 화면: `assets/js/views/docai-learn.js` 자동화·연결 탭의 `[data-opct-slot]`
- 폴더 핸들은 IndexedDB `wd_opct_bridge`, 설정은 localStorage `wd_opct_bridge_cfg`
- 승인·반려 직후 outbox 기록을 위해 `WD.docai.applyJob/rejectJob`을 감싸 동기화를 한 번 더 실행합니다.

## 테스트 (2026-12-12)
브라우저 자동화에서는 폴더 선택 창(showDirectoryPicker)을 누를 수 없어, 같은 API를 쓰는 OPFS 디렉터리 핸들(`navigator.storage.getDirectory()`)을 `WD.opct.attach()`에 넣어 확인했습니다:
연결 → 내보내기(kb·status) → inbox 6건(정상 4 + 깨진 JSON 1 + v2 스키마 1) → 검토 필요 3건 + SNS 초안 1건 + 오류 2건(error/로 이동, 사유 파일) → 신규 승인(DRAFT 등록) · 수정 승인(v1→v2) · 영수증 반려 → outbox 4건(APPLIED/REJECTED/QUEUED) → 같은 id 재투입 시 중복 무시. 실제 폴더 선택 창은 사람이 크롬에서 한 번 확인해야 합니다.

### 명령 큐 테스트 (2026-12-12, v=20261212b)
운영 데이터와 분리된 출처(example.com)에 DMS 스크립트를 올리고 OPFS 핸들로 확인: send(문서 지정) → requests 파일 생성(id 형식 · from=ceo · 주민번호 마스킹 · 이름·이메일 없음) → 대표 전용 문서 첨부 거부(파일 안 만듦) → responses에 done·need_input 수동 투입 → 동기화 1회로 상태 갱신 · 알림함 1건 · inbox 초안 1건 검토 필요 등록 → 재동기화 시 알림 중복 없음 → [답하기] → replyTo 새 요청 → running 반영. 화면: 두 입력창 옆 버튼 표시·클릭 시 요청 생성·입력 비움, 기존 [실행]은 실행 안 됨, 요청 현황 표 표시.


## 파일 형식 (format) — 2026-12-13

- 요청 JSON(`_sync/requests`)과 inbox 작업 JSON에 선택 필드 `format`: `"pdf" | "hwpx" | "docx" | "xlsx" | "gsheet"`.
- DMS가 보낼 때: 명령에 "PDF로 / 한글 파일로 / 엑셀로 / 구글 시트에" 같은 말이 있으면 자동으로 채움.
- OPCT(문서관)는 요청의 format 또는 명령 속 형식을 inbox 작업 JSON에 그대로 기록. 표는 마크다운 표로 써야 엑셀·구글 시트로 변환됨.
- DMS에서 그 작업을 승인하면 만들어진 문서를 해당 형식으로 바로 내보냄(대표·관리자만, 감사 로그). 자세한 내용: docs/GOOGLE-SHEETS.md


## 클라우드 모드 (24시간 서버, 2026-12-13)

폴더 연결 없이도(폰 포함) 명령을 보내고 결과를 받는 방식입니다.

```
DMS(어디서든) ⇄ Google Apps Script 웹앱(server/google-sheets/Code.gs, 24시간 "우체통") ⇄ PC 릴레이(relay.mjs) ⇄ OPCT 부서들
```

- **켜는 법**: AI 학습 센터 > 자동화·연결 > "문서 파일 형식 · 구글 시트 연결"에 웹앱 주소·키를 넣으면 자동으로 켜집니다(같은 주소·키 사용). 대표·관리자만.
- **보내기**: [🖥 OPCT로 실행] / `WD.opct.send()` → `relay_enqueue`. 폴더도 연결·허용돼 있으면 같은 id로 `_sync/requests`에도 씀(PC 릴레이는 같은 id면 건너뜀).
- **받기**: 접속 시·60초마다 `relay_sync` → 응답 상태 갱신·알림, inbox → 기존 `importTask`로 [검토 필요] → `relay_ack`. 가져오기 오류도 ack 하고 사유를 `relay_outbox`(status ERROR)로 보고.
- **결과 보고**: 승인·반려 → `relay_outbox` (`aiJobs[].opctRelayReported`, 폴더 모드의 `opctReported`와 별개).
- **지식 베이스**: 바뀌었을 때만 `relay_kb` (기존 MCP 내보내기와 같은 마스킹, 대표 전용 제외).
- **서버 상태**: 카드에 "24시간 서버 🟢 온라인/⚪ 오프라인 · 마지막 신호 · 서버 대기 n건" (`relay_status`, PC 하트비트 2분 이내면 온라인). 오프라인이어도 요청은 쌓였다가 PC가 켜지면 처리.
- **변경 번호(seq)**: `relay_sync`/`relay_pull`에 직전 `seq`를 보내면 바뀐 게 없을 때 약 1.5초 만에 `unchanged` 응답(드라이브를 읽지 않음). `relay_pull`은 `heartbeat` 객체를 같이 받아 한 번에 처리.
- **저장 위치**: 웹앱 계정 드라이브 "우리두리 DMS/_relay/{requests,responses,inbox,outbox,kb}" JSON 파일. 하트비트·변경 번호·폴더 id는 스크립트 속성. 30일 지난 처리 완료 항목은 `relay_cleanup`이 휴지통으로.
- 전체 API: `_server/RELAY-API.md`(PC 작업 폴더) 또는 Code.gs `relay_()` 참고. 액션: relay_enqueue · relay_pull · relay_push · relay_sync · relay_ack · relay_outbox · relay_kb · relay_heartbeat · relay_status · relay_cleanup (+ 시험·정리용 relay_delete).
- 감사 로그: OPCT_RELAY_REQUEST, OPCT_RELAY_IMPORT, OPCT_RELAY_KB.
