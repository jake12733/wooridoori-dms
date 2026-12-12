# 문서 파일 형식 · 구글 시트 연결

## 형식 버튼 (2026-12-13)

| 형식 | 만드는 방법 | 비고 |
|-|-|-|
| PDF | 기존 html2pdf 출력(브랜딩 머리·꼬리) + 쪽번호, A4 | 글자는 이미지로 들어감(검색·복사 불가) |
| 한글 HWPX | `assets/hwpx/skeleton.json`(한컴 빈 문서 골격) + 본문 section0 생성 (JSZip) | 제목·소제목·문단·목록·표(머리글 음영·테두리) |
| 한글용 DOCX | 최소 OOXML (JSZip) | HWPX가 안 열릴 때 한글·워드에서 열기 |
| 엑셀 XLSX | ExcelJS. 표마다 시트, 숫자 서식, "합계" 행은 SUM 수식, 머리글 굵게·열 너비 | 시트 문서는 기존 x-spreadsheet 내보내기 |
| 구글 시트 | Apps Script 웹앱 커넥터(`server/google-sheets/Code.gs`) | 미연결이면 XLSX 다운로드로 대신 |

- 위치: 문서 화면 제목 아래 [PDF] [한글(HWPX)] [엑셀(XLSX)] [구글 시트] [DOCX], 문서 반출 메뉴, 한 줄 문서 AI의 "적용된 문서 열기" 옆.
- 한 줄 명령에 "PDF로 / 한글 파일로 / hwp / 엑셀로 / xlsx / 구글 시트에 / 스프레드시트로 / 워드로"가 있으면 문서가 만들어진 직후 그 형식으로 자동 내보내기.
- 기본 형식: AI 학습 센터 > 자동화·연결 > "문서 파일 형식 · 구글 시트 연결". AI가 만든 문서(명령에 형식이 없을 때)에 적용.
- 반출은 모두 `WD.sec.exportDoc` 게이트(대표·관리자만, 감사 로그 DOC_DOWNLOAD)를 통과.
- OPCT: 요청 JSON·inbox 작업 JSON에 선택 필드 `format`("pdf"|"hwpx"|"docx"|"xlsx"|"gsheet"). 승인 시 그 형식으로 자동 내보내기.

## 구글 시트 연결 설치 (1회, 약 5분)

1. 조합 Google 계정으로 https://script.google.com → 새 프로젝트, 이름 "우리두리 DMS 시트 커넥터".
2. `server/google-sheets/Code.gs` 내용을 붙여넣고 저장.
3. 함수 선택에서 `setup` → 실행 → 권한 검토·허용. 실행 로그의 **연결 키**를 복사(다시 실행하면 키가 바뀜).
4. 배포 > 새 배포 > 유형 "웹 앱" · 실행 사용자 "나" · 액세스 "모든 사용자" → 배포 → 웹 앱 URL(`…/exec`) 복사.
5. DMS > AI > 한 줄 문서 AI > AI 학습 센터 > 자동화·연결 > "구글 시트 연결"에 URL과 키 입력 → [저장] → [연결 시험].

- 시트는 그 Google 계정 드라이브의 **"우리두리 DMS"** 폴더에 만들어집니다.
- 키가 틀리면 아무 동작도 하지 않습니다. 추가·삭제는 이 폴더 안 시트로만 제한됩니다.
- 보내기 전 주민번호·카드번호는 마스킹되고, 대표 전용 폴더 문서는 보내지 않습니다.
- 키가 새면 편집기에서 `setup`을 다시 실행(키 교체) 후 DMS에 새 키를 넣으세요.

### 커넥터 API (POST, Content-Type text/plain, 본문 JSON)
- `{key, action:"ping"}` → `{ok, folder}`
- `{key, action:"create", title, sheets:[{name, rows:[[...]]}]}` → `{ok, id, url}` (`=`로 시작하는 문자열은 수식)
- `{key, action:"append", id|url, sheet?, rows}` → `{ok, added}`
- `{key, action:"list"}` → `{ok, files:[{id,name,url,updated}]}`
- `{key, action:"delete", id}` → 휴지통 이동
