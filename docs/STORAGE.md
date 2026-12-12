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
