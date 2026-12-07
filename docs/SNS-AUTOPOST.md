# 인스타 · 블로그 자동 업로드 설정 (0원)

DMS → **AI → 인스타 · 블로그** 탭에서 키워드 하나로 AI가 글과 카드뉴스를 만들고,

- **인스타그램**: 버튼 한 번으로 바로 게시하거나, 키워드 목록을 넣어 두면 정해진 날짜·시각에 자동으로 게시합니다 (PC가 꺼져 있어도 됨).
- **네이버 블로그**: 네이버가 2020-05-06 외부 글쓰기 API를 종료했고, 자동 게시 프로그램은 약관상 금지(계정 제한 위험)입니다. 그래서 **① 제목 복사 → ② 본문 서식 그대로 복사 + 글쓰기 창 열기 → [발행]만 클릭**하는 반자동으로 처리합니다.

인스타 자동 게시는 처음 한 번만 아래 설정이 필요합니다. (약 15분, 비용 0원)

## 1. 인스타 액세스 토큰 발급 (Meta)

조건: @wooriduri.center 가 **프로페셔널(비즈니스/크리에이터) 계정**일 것.

1. https://developers.facebook.com/apps/ → **앱 만들기**
2. 사용 사례: **Instagram에서 메시지 및 콘텐츠 관리** (Manage messaging & content on Instagram)
3. 앱 대시보드 → **Instagram 로그인을 사용한 API 설정** (API setup with Instagram login)
4. **액세스 토큰 생성** → 계정 추가 → @wooriduri.center 로그인·허용
5. 표시된 토큰 복사 (권한: `instagram_business_basic`, `instagram_business_content_publish`)

> 본인(앱 관리자) 계정에 올리는 용도라 앱 검수(App Review)는 필요 없습니다.

## 2. Cloudflare Worker 만들기

1. https://dash.cloudflare.com/ → **Workers & Pages → Create → Worker** → 이름 `wooridoori-sns` → **Deploy**
2. **Edit code** → [`workers/sns-bot.js`](../workers/sns-bot.js) 내용을 전부 붙여넣기 → **Deploy**
3. **Storage & Databases → KV → Create** → 이름 `wooridoori-sns`
4. Worker → **Settings → Bindings → Add → KV namespace** → 변수 이름 **`SNS`**, 3번에서 만든 KV 선택
5. Worker → **Settings → Variables and Secrets → Add (Secret)**
   - `BOT_KEY` = 직접 정한 긴 비밀번호 (DMS에 입력할 값)
   - `IG_TOKEN` = 1번에서 복사한 토큰
   - (선택) `GEMINI_API_KEY` = 넣으면 이 Worker 주소 + `/gemini` 를 AI 설정의 프록시 주소로도 쓸 수 있음
6. Worker → **Settings → Trigger events → Cron Triggers → Add** → `*/10 * * * *` (10분마다 예약 확인)

## 3. DMS 연결

1. DMS → AI → **[SNS 연동 설정]**
2. 봇 주소: `https://wooridoori-sns.<계정>.workers.dev` / 봇 비밀번호: `BOT_KEY`
3. **[연결 테스트]** → `연결됨 · @wooriduri.center` 가 보이면 완료

## 동작 방식 · 참고

- 카드뉴스는 브라우저에서 1080×1350 JPEG로 그려 Worker(KV)에 잠시 보관합니다. 인스타 서버가 그 공개 주소에서 이미지를 가져가 게시합니다 (인스타 API는 공개 URL의 JPEG만 받음).
- 예약은 Worker Cron이 10분마다 확인해 한 번에 1건씩 게시합니다. 실패 시 2번까지 재시도하고, 결과는 [인스타 예약 · 업로드 현황]에 표시됩니다.
- 인스타 토큰(60일 만료)은 Worker가 7일마다 자동 연장합니다. 오래 꺼져 있다가 만료되면 1번을 다시 해서 `IG_TOKEN`만 바꾸면 됩니다.
- 무료 한도: 인스타 API 게시 하루 최대 100건(공식 문서 기준) / Cloudflare Workers 무료 하루 10만 요청, KV 쓰기 하루 1,000회.
- 게시·예약은 대표·관리자만 가능하며 감사 로그(원클릭 발송)에 남습니다. 봇 비밀번호는 그 브라우저에만 저장됩니다.
