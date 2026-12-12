# 우리두리 DMS — MCP 참고 서버

MCP(Model Context Protocol)는 AI 앱과 도구를 잇는 표준 "멀티 플러그"입니다. 이 폴더의 서버를 Claude Desktop 같은 MCP 클라이언트에 연결하면 AI가 조합 문서를 검색·열람하고, 지식 베이스에서 근거를 찾아 답할 수 있습니다.

- 기본은 **읽기 전용**입니다. `--sync` 모드에서는 **쓰기 도구**가 켜지지만, DMS 데이터를 직접 바꾸지 않고 `_sync/inbox`에 작업 파일(초안 제안)만 만듭니다. DMS에서 "검토 필요 → 사람 승인"을 거쳐야 반영됩니다 (하네스 원칙, [docs/OPCT-BRIDGE.md](../../docs/OPCT-BRIDGE.md)).
- 의존성 없음, Node.js 18 이상.
- DMS는 서버 없는 정적 사이트라, 데이터는 DMS에서 **내보낸 JSON 파일**을 읽습니다.

## 1. 데이터 내보내기
DMS → AI → 한 줄 문서 AI → **AI 학습 센터** → **자동화·연결** → **MCP용 데이터 내보내기** → `wooridoori-kb.json`

- 문서 최신 버전 본문만, 주민번호·카드번호 마스킹, **대표 전용 폴더는 제외**
- 내보낸 파일은 조합 내부 자료이므로 공유 폴더·메신저에 올리지 마세요.

또는 **OPCT 연결 폴더**(같은 화면의 카드)를 연결해 두면 `우리두리-AI/_sync/kb/wooridoori-kb.json`이 자동으로 최신화됩니다.

## 2. Claude Desktop 연결
`claude_desktop_config.json`에 추가:

```json
{
  "mcpServers": {
    "wooridoori": {
      "command": "node",
      "args": ["C:/경로/server/mcp/wooridoori-mcp.mjs", "C:/경로/wooridoori-kb.json"]
    }
  }
}
```

쓰기 도구까지 쓰려면(권장, OPCT 연결 폴더 필요):
```json
{
  "mcpServers": {
    "wooridoori": {
      "command": "node",
      "args": ["C:/경로/server/mcp/wooridoori-mcp.mjs", "--sync", "C:/Users/사용자/Documents/우리두리-AI"]
    }
  }
}
```
`--sync` 모드는 `_sync/kb/wooridoori-kb.json`을 읽습니다(파일이 아직 없으면 쓰기 도구만 동작).

## 3. 제공 도구
| 도구 | 설명 |
|---|---|
| search_documents | 제목·태그·본문 검색 |
| read_document | 문서 본문 읽기 |
| ask_knowledge | 문서 섹션 + 용어집 BM25 검색 (근거 없으면 "자료 없음") |
| list_deadlines | 서류 마감과 D-day |
| list_pending_jobs | 사람 승인을 기다리는 AI 초안 |

쓰기 도구 (`--sync` 모드 전용 · 모두 `_sync/inbox/<id>.json` 작업 파일만 생성 · 사람 승인 필요):

| 도구 | 설명 |
|---|---|
| create_draft_document | 새 문서(마크다운) 또는 시트(2차원 배열) 초안 → 승인 시 DRAFT 문서 |
| propose_edit | 기존 문서 수정안(전체 본문) → 승인 시 새 버전, 원본 보존 |
| add_receipt_rows | 영수증 행 → 지정 시트 끝에 추가안 또는 새 시트 초안 |
| create_sns_draft | SNS 초안 → DMS 블로그 발행 대기 목록 (자동 게시 없음) |
| list_job_results | `_sync/outbox`의 승인/반려 결과(반려 사유 포함) |

`--sync` 없이 쓰기 도구를 부르면 "쓰기 도구는 --sync 모드에서만" 오류를 돌려줍니다.

## 4. 수동 확인
```
echo {"jsonrpc":"2.0","id":1,"method":"tools/list"} | node wooridoori-mcp.mjs wooridoori-kb.json
```

```
node wooridoori-mcp.mjs --sync "C:/Users/사용자/Documents/우리두리-AI"
```

> 2026-12-12: Node stdio로 initialize · tools/list(10개) · 쓰기 도구 4종 → inbox 파일 생성 · 필수값 누락 오류 · list_job_results · 읽기 전용 모드 쓰기 거부를 확인했습니다. 실제 Claude Desktop 연결은 아직 시험하지 않았습니다.
