# 우리두리 DMS — MCP 참고 서버

MCP(Model Context Protocol)는 AI 앱과 도구를 잇는 표준 "멀티 플러그"입니다. 이 폴더의 서버를 Claude Desktop 같은 MCP 클라이언트에 연결하면 AI가 조합 문서를 검색·열람하고, 지식 베이스에서 근거를 찾아 답할 수 있습니다.

- **읽기 전용**입니다. 문서 작성·수정은 DMS 안에서 "검토 필요 → 사람 승인"을 거칩니다 (하네스 원칙).
- 의존성 없음, Node.js 18 이상.
- DMS는 서버 없는 정적 사이트라, 데이터는 DMS에서 **내보낸 JSON 파일**을 읽습니다.

## 1. 데이터 내보내기
DMS → AI → 한 줄 문서 AI → **AI 학습 센터** → **자동화·연결** → **MCP용 데이터 내보내기** → `wooridoori-kb.json`

- 문서 최신 버전 본문만, 주민번호·카드번호 마스킹, **대표 전용 폴더는 제외**
- 내보낸 파일은 조합 내부 자료이므로 공유 폴더·메신저에 올리지 마세요.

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

## 3. 제공 도구
| 도구 | 설명 |
|---|---|
| search_documents | 제목·태그·본문 검색 |
| read_document | 문서 본문 읽기 |
| ask_knowledge | 문서 섹션 + 용어집 BM25 검색 (근거 없으면 "자료 없음") |
| list_deadlines | 서류 마감과 D-day |
| list_pending_jobs | 사람 승인을 기다리는 AI 초안 |

## 4. 수동 확인
```
echo {"jsonrpc":"2.0","id":1,"method":"tools/list"} | node wooridoori-mcp.mjs wooridoori-kb.json
```

> 브라우저에서 처리기(createServer)만 단위 테스트했고, 실제 Claude Desktop 연결은 아직 시험하지 않았습니다.
