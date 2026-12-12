# 저장 구조 (2026-12-13 변경)

## 왜 바꿨나
예전에는 DMS 데이터 전체(문서 목록·버전·감사 로그·AI 작업·알림 등)를 브라우저 **localStorage 키 `wd_db_v1` 하나**에 저장했습니다.
localStorage는 사이트 주소(https://jake12733.github.io)당 약 5MB이고, 같은 주소의 다른 앱(펫스타웨이·RWM 등)과 한도를 나눠 씁니다.
데이터가 쌓이면 저장이 실패하고 "브라우저 저장 공간이 부족합니다" 알림이 떴습니다.

## 지금 구조
| 데이터 | 위치 |
|-|-|
| 본 DB (`wd_db_v1`) | **IndexedDB `wd_store_v1` → store `kv` → key `wd_db_v1`** (JSON 문자열). 용량은 디스크 여유에 비례(수백 MB~GB) |
| 오래된 감사 로그 | IndexedDB `wd_store_v1` → store `audit_archive` (본 DB에는 최근 3,000건, 나머지는 보관·삭제 안 함) |
| 올린 파일 원본 | IndexedDB `wd_files_v1` (기존과 같음) |
| 대표 전용 보관 DB, AI 채팅 기록, 블로그 초안, 설정 | localStorage (기존과 같음, 작음) |

- 앱은 메모리(`WD.db`)를 쓰고, `WD.save()` 때마다 IndexedDB에 바로 기록합니다(쓰는 중이면 한 번으로 합침). 탭을 숨기거나 닫을 때도 남은 변경을 기록합니다.
- **첫 실행 이전**: localStorage의 기존 DB를 IndexedDB에 쓰고 → 다시 읽어 **똑같은지 확인한 뒤에만** localStorage에서 지우고 `wd_db_moved_v1`(이전 시각)만 남깁니다.
- 이전 뒤 옛 버전 탭이 localStorage에 다시 쓴 데이터는 지우지 않고 `kv`의 `wd_db_v1_ls_copy_<시각>`으로 보관합니다.
- IndexedDB를 쓸 수 없는 브라우저는 예전처럼 localStorage에 저장합니다(폴백). 이미 이전된 데이터가 있는데 IndexedDB를 못 여는 경우에는 빈 DB로 시작하지 않고 오류 화면을 띄웁니다(데이터 보호).
- 여러 탭: BroadcastChannel `wd_db`로 저장을 알리고, 다른 탭은 다시 읽은 뒤 기존 `storage` 이벤트 처리 로직을 그대로 탑니다.
- `WD.seedIfEmpty`는 항상 `WD.dbReady`(저장소 준비) 뒤에 실행됩니다(캐시된 옛 seed.js가 와도 db.js가 감쌈).
- 사용량: AI → 한 줄 문서 AI → AI 학습 센터 → 자동화·연결 아래 "저장 공간" 줄. 보관된 감사 로그는 거기서 JSON으로 내려받을 수 있습니다(대표·관리자).

## 운영(서버) 전환 시
`WD.load / WD.save / WD.tx` 호출부를 REST API로 바꾸는 계획은 그대로입니다. `WD.dbReady`를 서버 초기 로드로 바꾸면 됩니다.

## 중앙 DB · 여러 기기 동기화 (2026-12-13, assets/js/core/cloudsync.js)
- 켜짐 조건: 자동화·연결의 구글 시트 연결(웹앱 주소·연결 키)이 저장된 브라우저. 따로 켤 것 없음.
- 원본 위치: 관리자 구글 드라이브 `우리두리 DMS/_db/wd_db.json`(우체통 Apps Script의 db_pull/db_push), 매일 03:00 백업 `_db/backup/`(30일), 첨부 원본 `_db/files/`.
- 동작: 로그인 화면 전에 서버 최신본을 받음(최대 8초, 실패해도 로컬로 계속) → 저장할 때마다 3초 모아서 올림 → 탭이 보이는 동안 30초마다 다른 기기 변경 확인.
- 충돌: 마지막으로 맞춘 서버본(base, IndexedDB kv `wd_cloud_base`)과 비교하는 3방향 병합. 컬렉션 배열은 id 기준으로 합치고, 한쪽만 바뀐 항목은 바뀐 쪽, 양쪽이 다 바뀐 항목은 updatedAt/at이 늦은 쪽. 한쪽에서 지운 항목은 지워짐(다른 쪽이 그 사이 고쳤으면 남김).
- 오프라인: 변경은 이 브라우저에 그대로 저장되고 "대기 n"으로 표시, 연결되면 자동 전송.
- 동기화 제외: `sessions`(로그인 세션). 비밀번호는 해시만 동기화됨.
- 주의: 대표 전용 폴더 문서도 중앙 DB에 함께 저장됩니다(드라이브는 관리자 계정 소유). 드라이브 공유 설정을 바꾸지 마세요.
- 상단 배지: "☁️ 동기화됨 n초 전 / 대기 n / 충돌 병합 n / 서버 준비 중" — 누르면 즉시 동기화.
- 자동화·연결 화면(저장 공간 줄 아래) "중앙 DB · 자동 백업" 카드: 지금 동기화, 이 브라우저 DB 내려받기(json), 대표만 백업 목록·[이 시점으로 복원](AI 비서 승인 키 필요, 복원 전 현재본은 서버에 따로 보존).
- 로컬 상태 키: localStorage `wd_cloud_ver`(맞춘 서버 버전), `wd_cloud_dirty`, `wd_cloud_files_pending`, `wd_cloud_at`.
