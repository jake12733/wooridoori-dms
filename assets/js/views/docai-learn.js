/**
 * 우리두리 DMS — AI 학습 센터 화면 (views/docai-learn.js)
 * 한 줄 문서 AI 패널의 [AI 학습 센터](대표·관리자)와 [지식 베이스 질문](전 직원) 도구에서 열림.
 * 탭: 개요(AI 용어 12개 ↔ 기능) · 피드백·사례 · 자체 학습(ML) · 지식 베이스 · 파인튜닝 · 평가 · 자동화·연결 · 하네스
 */
(() => {
  'use strict';
  const WD = window.WD;
  const V = (WD.views = WD.views || {});
  const I = (n, c) => WD.icon(n, c);
  const esc = (s) => WD.esc(s);
  const pct = (x) => Math.round((x || 0) * 100) + '%';

  const CONCEPTS = [
    ['LLM', 'AI의 두뇌. 글을 엄청 많이 읽고 배운 모델', 'Claude(Haiku·Sonnet·Opus 역할 분담) + 내장 Gemini 대체', 'on', null],
    ['멀티모달', '사진·PDF·소리도 알아듣는 눈과 귀', '사진·스캔 PDF·영수증 판독, 음성 받아쓰기 → 회의록', 'on', null],
    ['RLHF', '사람이 답을 채점해 원하는 방향으로 교육', '결과마다 좋아요/아쉬워요 · 승인/반려 · 이어서 수정에서 선호 쌍 자동 수집', 'new', 'fb'],
    ['파인튜닝', '회사 자료로 추가 학습시켜 우리 회사 전문가로', '승인 결과 → Vertex AI(Gemini) 학습 파일 내보내기 · 튜닝 모델 연결 · 성능 비교', 'new', 'ft'],
    ['프롬프트 엔지니어링', '잘 시키는 기술', '입력할 때 빠진 정보 안내 · [AI로 다듬기]', 'new', null],
    ['지식 베이스', '회사 자료 창고', '권한 안 문서 섹션 색인 + 조합 용어집(매 요청에 고정)', 'new', 'kb'],
    ['RAG', '창고에서 찾아서 답하기', '지식 베이스 질문 → 출처 번호 단 답변, 근거 없으면 "자료 없음"', 'new', 'kb'],
    ['MCP', 'AI와 도구를 잇는 멀티 플러그 표준', '도구 목록을 MCP 형식으로 정리 · Claude Desktop용 참고 서버(server/mcp)', 'new', 'auto'],
    ['AI 에이전트', '목표만 주면 스스로 계획하고 도구 사용', 'AI 채팅 에이전트 도구 14종 (검색·작성·마감 등록·캘린더·메일·Slack 대기열)', 'on', null],
    ['워크플로우 자동화', '반복 업무 컨베이어벨트', '아침 브리핑 · 저점수 알림 · 승인 시 Slack · 마감 D-7 초안 · 자동 재학습', 'new', 'auto'],
    ['하네스', '똑똑한 야생마를 부리는 마구', '사람 승인 필수 · 역할별 도구 권한 · 쓰기 한도 · 외부 발송은 사람 클릭 · 행동 기록', 'new', 'hn'],
    ['AGI · ASI', '만능 직원 · 초지능', '아직 존재하지 않는 목표 개념이라 구현 대상이 아님', 'no', null],
  ];
  const ST = { on: ['기존 기능', 'tag ok'], new: ['이번에 추가', 'tag info'], no: ['구현 불가', 'tag'] };

  /* ---------------- 지식 베이스 질문 (전 직원) ---------------- */
  V.docaiKbAsk = () => {
    const D = WD.docai;
    const m = WD.ui.modal({ title: '지식 베이스 질문 (RAG)', size: 'lg', hideOk: true, cancelText: '닫기', body:
      '<p class="tiny muted">내가 볼 수 있는 문서와 조합 용어집에서만 찾아 답합니다. 문장 끝 [1] 번호가 출처이고, 자료에 없으면 지어내지 않고 "자료 없음"이라고 답합니다.</p>' +
      '<div class="row gap-s"><input data-q placeholder="예) 간식비는 1인당 얼마까지 쓸 수 있어? / 공유학교가 뭐야?" style="flex:1"><button type="button" class="btn primary" data-go>' + I('search', 'xs') + ' 묻기</button></div><div data-a class="mt-s"></div>' });
    const w = m.el; const go = async () => {
      const q = w.querySelector('[data-q]').value.trim(); if (!q) return; const a = w.querySelector('[data-a]');
      a.innerHTML = '<p class="tiny muted">' + I('refresh', 'spin') + ' 자료 찾는 중…</p>';
      try { const r = await D.askKnowledge(q); a.innerHTML = kbAnswerHtml(r); } catch (e) { a.innerHTML = '<div class="alert alert-danger">' + esc(e.message) + '</div>'; }
    };
    w.querySelector('[data-go]').addEventListener('click', go);
    w.querySelector('[data-q]').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    setTimeout(() => w.querySelector('[data-q]').focus(), 50);
  };
  function kbAnswerHtml(r) {
    return '<div class="dlc-answer ' + (r.grounded ? '' : 'warn') + '"><p>' + esc(r.answer).replace(/\[(\d+)\]/g, '<sup>[$1]</sup>') + '</p>' + (r.engine ? '<small class="muted">' + esc(r.engine) + ' · ' + esc(r.model || '') + '</small>' : '') + '</div>' +
      (r.sources?.length ? '<h4 class="mt-s">출처</h4>' + r.sources.map((s) => '<div class="dai-reg ' + (s.used ? 'used' : '') + '"><b>[' + s.n + '] ' + esc(s.title) + ' › ' + esc(s.head) + '</b> <small class="muted">BM25 ' + s.score + (s.used ? ' · 답변에 사용' : '') + '</small>' + (s.docId ? ' <a class="tiny" href="#/doc/' + s.docId + '">열기</a>' : '') + '<p class="pre tiny">' + esc(s.text.slice(0, 400)) + '</p></div>').join('') : '');
  }

  /* ---------------- AI 학습 센터 (대표·관리자) ---------------- */
  V.docaiLearnCenter = (u, startTab = 'ov') => {
    const D = WD.docai;
    if (!WD.isTop(u)) { WD.ui.toast('AI 학습 센터는 대표·관리자 전용입니다.', 'error'); return; }
    const TABS = [['ov', '개요'], ['fb', '피드백·사례'], ['ml', '자체 학습(ML)'], ['kb', '지식 베이스'], ['ft', '파인튜닝'], ['ev', '평가'], ['auto', '자동화·연결'], ['hn', '하네스']];
    const m = WD.ui.modal({ title: 'AI 학습 센터', size: 'xl', hideOk: true, cancelText: '닫기', body:
      '<div class="tabs dlc-tabs" role="tablist">' + TABS.map(([k, t]) => '<button type="button" class="tab" data-lt="' + k + '">' + t + '</button>').join('') + '</div><div data-lp class="dlc-pane"></div>' });
    const w = m.el; const pane = w.querySelector('[data-lp]');
    const show = (k) => { w.querySelectorAll('[data-lt]').forEach((b) => b.classList.toggle('active', b.dataset.lt === k)); try { (R[k] || R.ov)(); } catch (e) { pane.innerHTML = '<div class="alert alert-danger">' + esc(e.message) + '</div>'; } };
    w.querySelectorAll('[data-lt]').forEach((b) => b.addEventListener('click', () => show(b.dataset.lt)));
    const $ = (s) => pane.querySelector(s); const $$ = (s) => pane.querySelectorAll(s);
    const save = (patch, why) => { try { D.saveLearnSettings(patch, why); WD.ui.toast('저장했습니다.'); } catch (e) { WD.ui.toast(e.message, 'error'); } };
    const toggle = (label, key, val, hint = '') => '<label class="chk"><input type="checkbox" data-set="' + key + '" ' + (val ? 'checked' : '') + '> <b>' + label + '</b>' + (hint ? ' <span class="tiny muted">' + hint + '</span>' : '') + '</label>';
    const bindToggles = () => $$('[data-set]').forEach((c) => c.addEventListener('change', () => { const k = c.dataset.set; save({ [k]: c.checked }, k + ' = ' + c.checked); }));

    const R = {
      ov() {
        const st = D.learnSettings(); const meta = D.modelMeta(); const ds = D.datasetStats();
        pane.innerHTML = '<p class="tiny muted">유튜브 「모르면 따라가기 힘든 AI 용어정리 12개」(혼잡스)의 흐름("신입 AI를 우리 회사에 맞게 키운다")대로, 각 용어가 이 시스템 어디에 들어가 있는지 정리했습니다.</p>' +
          '<div class="dlc-kpis">' +
            '<div><b>' + (D.feedback().length) + '</b><small>사람 평가</small></div>' +
            '<div><b>' + D.examples().length + '</b><small>승인 사례(few-shot)</small></div>' +
            '<div><b>' + D.pairs().length + '</b><small>선호 쌍(DPO)</small></div>' +
            '<div><b>' + (meta ? meta.accIntent + '%' : '-') + '</b><small>자체 분류기 정확도</small></div>' +
            '<div><b>' + ds.usable + '/' + ds.recommend + '</b><small>파인튜닝 데이터</small></div>' +
            '<div><b>' + D.glossary().length + '</b><small>용어집</small></div>' +
          '</div>' +
          '<table class="tbl dlc-concepts"><thead><tr><th>#</th><th>용어</th><th>쉬운 뜻</th><th>이 시스템에서</th><th>상태</th><th></th></tr></thead><tbody>' +
          CONCEPTS.map(([k, mean, here, s, tab], i) => '<tr><td>' + (i + 1) + '</td><td><b>' + k + '</b></td><td class="tiny">' + mean + '</td><td class="tiny">' + here + '</td><td><span class="' + ST[s][1] + '">' + ST[s][0] + '</span></td><td>' + (tab ? '<button type="button" class="btn sm ghost" data-go="' + tab + '">열기</button>' : '') + '</td></tr>').join('') + '</tbody></table>' +
          '<div class="alert mt-s">' + I('alert') + '<span><b>파인튜닝 가능 여부 (2026년 12월 기준)</b> · Claude는 API로 파인튜닝을 제공하지 않습니다. Google Vertex AI의 Gemini 지도 미세조정(SFT)은 가능하고, 이 화면에서 그 형식의 학습 파일을 바로 만들 수 있습니다. OpenAI 파인튜닝은 신규 사용자에게 닫히는 중입니다. 그 전까지는 승인 사례·용어집·교정 노트·자체 분류기로 "파인튜닝 없이" 학습 효과를 냅니다. 현재: few-shot ' + (st.fewShot ? '켜짐' : '꺼짐') + ' · 자체 분류기 라우팅 ' + (st.mlRoute ? '켜짐' : '꺼짐') + ' · 튜닝 모델 ' + (D.tunedActive() ? '사용 중' : '미사용') + '</span></div>';
        $$('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));
      },
      fb() {
        const st = D.learnSettings(); const fbs = D.feedback(); const exs = D.examples();
        const up = fbs.filter((f) => f.value > 0).length, dn = fbs.length - up;
        pane.innerHTML = '<p class="tiny muted"><b>RLHF식 학습</b>: 사람이 결과를 채점하면(좋아요/아쉬워요, 승인/반려, 이어서 수정) 그 기록이 ① 다음 작성 때 보여 줄 <b>승인 사례</b>, ② 반복 금지 <b>교정 노트</b>, ③ 파인튜닝용 <b>선호 쌍</b>이 됩니다. 모델 자체를 바꾸는 진짜 RLHF는 모델 회사만 할 수 있어서, 같은 효과를 프롬프트와 데이터로 냅니다.</p>' +
          '<div class="row gap-s wrap">' + toggle('승인 사례 few-shot', 'fewShot', st.fewShot, '비슷한 요청의 승인 결과를 문체 참고로 붙임 (수치 복사 금지)') +
          '<label class="fld sm"><span>붙일 사례 수</span><select data-k>' + [1, 2, 3].map((n) => '<option ' + (n === st.fewShotK ? 'selected' : '') + '>' + n + '</option>').join('') + '</select></label></div>' +
          '<div class="dlc-kpis"><div><b>' + up + '</b><small>좋아요</small></div><div><b>' + dn + '</b><small>아쉬워요</small></div><div><b>' + exs.length + '</b><small>승인 사례</small></div><div><b>' + D.pairs().length + '</b><small>선호 쌍</small></div><div><b>' + (WD.db.docaiLessons || []).length + '</b><small>교정 노트</small></div></div>' +
          '<h4>승인 사례 (few-shot 재료) · 끄면 참고에서 빠짐</h4>' +
          (exs.length ? '<table class="tbl"><thead><tr><th>사용</th><th>종류</th><th>요청</th><th>점수</th><th>평가</th></tr></thead><tbody>' + exs.slice(0, 40).map((e) => '<tr><td><input type="checkbox" data-ex="' + e.id + '" ' + (e.active !== false ? 'checked' : '') + '></td><td class="tiny">' + esc((e.docType || '일반') + ' · ' + D.INTENT_LABEL[e.intent]) + '</td><td class="tiny">' + esc(e.prompt.slice(0, 70)) + '</td><td>' + e.score + '</td><td>' + (e.rating > 0 ? '<span class="tag ok">좋아요</span>' : e.rating < 0 ? '<span class="tag danger">아쉬워요</span>' : '-') + '</td></tr>').join('') + '</tbody></table>' : WD.ui.empty('아직 없습니다. 한 줄 AI 결과를 [승인·적용]하면 자동으로 쌓입니다.', 'history')) +
          '<h4 class="mt-s">최근 평가</h4>' + (fbs.length ? '<ul class="tiny">' + fbs.slice(0, 15).map((f) => '<li>' + (f.value > 0 ? '좋아요' : '<b class="t-danger">아쉬워요</b>') + ' · ' + esc(f.prompt.slice(0, 60)) + (f.note ? ' — ' + esc(f.note) : '') + ' <span class="muted">' + WD.fmtDT(f.at) + '</span></li>').join('') + '</ul>' : '<p class="tiny muted">아직 없습니다. 결과 카드 아래 [좋아요]/[아쉬워요]로 평가합니다.</p>');
        bindToggles();
        $('[data-k]').addEventListener('change', (e) => save({ fewShotK: +e.target.value }, 'few-shot 사례 수 ' + e.target.value));
        $$('[data-ex]').forEach((c) => c.addEventListener('change', () => D.toggleExample(c.dataset.ex, c.checked)));
      },
      ml() {
        const st = D.learnSettings(); const meta = D.modelMeta(); const types = Object.keys(D.profile().docTypes);
        const conf = meta?.confusion || {};
        pane.innerHTML = '<p class="tiny muted"><b>진짜 머신러닝</b>: 브라우저 안에서 도는 <b>나이브 베이즈 분류기</b>입니다. 기본 예문 ' + D.SEED_LABELS.length + '개 + 승인된 실제 요청 + 직접 교정한 라벨로 "수정/새로 작성/검토"와 문서 유형을 학습합니다. 확신이 ' + pct(st.mlThreshold) + ' 이상이면 Haiku 분류 호출을 건너뛰어 빠르고 비용이 0입니다. 데이터는 외부로 나가지 않습니다.</p>' +
          '<div class="row gap-s wrap">' + toggle('자체 분류기로 라우팅', 'mlRoute', st.mlRoute) + '<label class="fld sm"><span>확신 기준</span><select data-th>' + [0.7, 0.8, 0.85, 0.9, 0.95].map((x) => '<option value="' + x + '" ' + (x === st.mlThreshold ? 'selected' : '') + '>' + pct(x) + '</option>').join('') + '</select></label><button type="button" class="btn sm primary" data-train>' + I('refresh', 'xs') + ' 지금 학습</button></div>' +
          '<div class="dlc-kpis" data-meta>' + metaHtml(meta) + '</div>' +
          (meta?.calib ? '<p class="tiny"><b>확신 기준별 성능</b> (교차검증): ' + meta.calib.map((c) => pct(c.th) + ' 이상 → 적용 ' + c.cover + '% · 정확도 ' + (c.acc == null ? '-' : c.acc + '%')).join(' / ') + '</p>' : '') +
          (Object.keys(conf).length ? '<details><summary class="tiny">교차검증 결과 (정답→예측)</summary><p class="tiny">' + Object.entries(conf).map(([k, v]) => esc(k) + ' ' + v).join(' · ') + '</p></details>' : '') +
          '<h4 class="mt-s">시험해 보기</h4><div class="row gap-s"><input data-t placeholder="예) 결과보고서 인원 50명으로 바꿔 줘" style="flex:1"><button type="button" class="btn sm" data-pred>예측</button></div><div data-pr class="tiny mt-s"></div>' +
          '<h4 class="mt-s">분류 교정 (라벨 추가 → 다음 학습에 3배 가중)</h4><div class="grid2"><label class="fld full"><span>요청 문장</span><input data-lt2></label><label class="fld"><span>의도</span><select data-li><option value="EDIT">수정</option><option value="CREATE">새로 작성</option><option value="REVIEW">검토</option></select></label><label class="fld"><span>문서 유형</span><select data-ld><option value="">없음</option>' + types.map((t) => '<option>' + esc(t) + '</option>').join('') + '</select></label></div><button type="button" class="btn sm" data-addl>' + I('plus', 'xs') + ' 라벨 추가</button> <span class="tiny muted">교정 라벨 ' + D.userLabels().length + '개</span>';
        bindToggles();
        $('[data-th]').addEventListener('change', (e) => save({ mlThreshold: +e.target.value }, '분류기 확신 기준 ' + e.target.value));
        $('[data-train]').addEventListener('click', () => { const mt = D.train(); $('[data-meta]').innerHTML = metaHtml(mt); WD.auditTx && WD.auditTx('AI_LEARN', { type: 'model', name: '분류기' }, '자체 분류기 학습 ' + mt.n + '문장 · 정확도 ' + mt.accIntent + '%'); WD.ui.toast('학습 완료: ' + mt.n + '문장 · 의도 정확도 ' + mt.accIntent + '%'); });
        $('[data-pred]').addEventListener('click', () => { const t = $('[data-t]').value; if (!t.trim()) return; const p = D.mlPredict(t); $('[data-pr]').innerHTML = '의도: <b>' + esc(D.INTENT_LABEL[p.intent?.label] || '-') + '</b> ' + pct(p.intent?.p) + (p.alts.length ? ' (다음 후보 ' + p.alts.map((a) => esc(D.INTENT_LABEL[a.label]) + ' ' + pct(a.p)).join(', ') + ')' : '') + ' · 문서 유형: <b>' + esc(p.docType?.label || '-') + '</b> ' + pct(p.docType?.p) + ' · ' + (p.intent?.p >= st.mlThreshold ? '<span class="tag ok">Haiku 생략</span>' : '<span class="tag warn">기준 미달 → 규칙/Haiku</span>'); $('[data-lt2]').value = t; });
        $('[data-addl]').addEventListener('click', () => { try { D.addLabel({ text: $('[data-lt2]').value, intent: $('[data-li]').value, docType: $('[data-ld]').value || null }); WD.ui.toast('라벨을 추가했습니다. [지금 학습]을 누르면 반영됩니다.'); R.ml(); } catch (e) { WD.ui.toast(e.message, 'error'); } });
      },
      kb() {
        const st = D.learnSettings(); const idx = D.kbChunks(); const g = D.glossary();
        pane.innerHTML = '<p class="tiny muted"><b>지식 베이스</b> = 회사 자료 창고, <b>RAG</b> = 창고에서 찾아 답하기. 문서함의 워드형·표 문서를 섹션 단위 ' + idx.chunks.length + '조각으로 색인했습니다(질문한 사람이 볼 수 있는 문서만). <b>용어집</b>은 우리 조합만 쓰는 말을 AI에게 가르치는 곳으로, 매 요청의 규정 블록(프롬프트 캐시)에 들어가 파인튜닝 없이 사내 용어를 알아듣게 합니다.</p>' +
          toggle('용어집을 매 요청에 넣기', 'glossaryOn', st.glossaryOn) +
          '<h4>조합 용어집 ' + g.length + '개</h4>' + (g.length ? '<table class="tbl"><tbody>' + g.map((x) => '<tr><td><b>' + esc(x.term) + '</b></td><td class="tiny">' + esc(x.meaning) + '</td><td><button type="button" class="btn sm ghost" data-delg="' + x.id + '">' + I('trash', 'xs') + '</button></td></tr>').join('') + '</tbody></table>' : '<p class="tiny muted">예) 공유학교 = 지역 아동 대상 방과후·방학 돌봄 교육 프로그램 / 운영위 = 조합 운영위원회</p>') +
          '<div class="row gap-s"><input data-gt placeholder="용어 (예: 공유학교)" style="width:180px"><input data-gm placeholder="뜻" style="flex:1"><button type="button" class="btn sm" data-addg>' + I('plus', 'xs') + ' 추가</button></div>' +
          '<h4 class="mt-s">질문해 보기</h4><div class="row gap-s"><input data-q placeholder="예) 간식비 한도가 얼마야?" style="flex:1"><button type="button" class="btn sm primary" data-ask>' + I('search', 'xs') + ' 묻기</button></div><div data-a class="mt-s"></div>';
        bindToggles();
        $('[data-addg]').addEventListener('click', () => { try { D.addTerm({ term: $('[data-gt]').value, meaning: $('[data-gm]').value }); R.kb(); } catch (e) { WD.ui.toast(e.message, 'error'); } });
        $$('[data-delg]').forEach((b) => b.addEventListener('click', () => { D.removeTerm(b.dataset.delg); R.kb(); }));
        $('[data-ask]').addEventListener('click', async () => { const a = $('[data-a]'); a.innerHTML = '<p class="tiny muted">' + I('refresh', 'spin') + ' 찾는 중…</p>'; try { a.innerHTML = kbAnswerHtml(await D.askKnowledge($('[data-q]').value)); } catch (e) { a.innerHTML = '<div class="alert alert-danger">' + esc(e.message) + '</div>'; } });
      },
      ft() {
        const st = D.learnSettings(); const ds = D.datasetStats(); const e = D.getEngine();
        const bar = Math.min(100, Math.round((ds.usable / ds.recommend) * 100));
        pane.innerHTML = '<div class="alert">' + I('alert') + '<span><b>이 AI도 파인튜닝할 수 있나요?</b> Claude는 2026년 10월 기준 API 파인튜닝이 없고(Bedrock의 Claude 3 Haiku 튜닝도 종료), OpenAI는 파인튜닝 신규 이용을 닫는 중입니다. 지금 실제로 가능한 길은 <b>Google Vertex AI의 Gemini 지도 미세조정(SFT)</b>이나 <b>오픈모델 직접 튜닝</b>입니다. 이 시스템은 승인된 결과를 운영 때와 똑같은 형식의 학습 파일로 만들고, 튜닝된 모델을 Worker로 연결해 기본 모델과 성능을 비교할 수 있게 했습니다.</span></div>' +
          '<h4>학습 데이터 준비도</h4><div class="dlc-bar"><i style="width:' + bar + '%"></i></div><p class="tiny">사용 가능한 승인 결과 <b>' + ds.usable + '건</b> / 권장 시작 ' + ds.recommend + '건 (Google 권장) · 선호 쌍 ' + ds.pairs + '건 · 아쉬워요(제외) ' + ds.negatives + '건' + (ds.sheets ? ' · 표 수정 ' + ds.sheets + '건은 제외' : '') + '</p>' +
          (Object.keys(ds.byType).length ? '<p class="tiny muted">' + Object.entries(ds.byType).map(([k, v]) => esc(k) + ' ' + v).join(' · ') + '</p>' : '') +
          '<div class="row gap-s wrap"><button type="button" class="btn sm primary" data-ex="vertex">' + I('download', 'xs') + ' Vertex AI(Gemini) 학습 파일</button><button type="button" class="btn sm" data-ex="chat">' + I('download', 'xs') + ' 대화형 JSONL (오픈모델용)</button><button type="button" class="btn sm" data-ex="dpo">' + I('download', 'xs') + ' 선호 쌍 JSONL (DPO)</button><label class="chk"><input type="checkbox" data-mask checked> 개인정보 마스킹</label></div><p class="tiny muted" data-exr></p>' +
          '<details class="mt-s"><summary><b>Vertex AI에서 튜닝하는 순서</b></summary><ol class="tiny"><li>위 [Vertex AI 학습 파일]로 train.jsonl · validation.jsonl을 받습니다 (같은 작업은 항상 같은 쪽으로 나뉘어 섞이지 않음).</li><li>Google Cloud 콘솔에서 Cloud Storage 버킷에 두 파일을 올립니다.</li><li>Vertex AI(Gemini Enterprise Agent Platform) → 튜닝 → 지도 미세조정 → 기본 모델(예: Gemini 2.5 Flash) 선택 → 파일 지정 → 시작 (튜닝 리전 us-central1 또는 europe-west4).</li><li>완료되면 엔드포인트 경로(projects/…/endpoints/…)를 Worker의 VERTEX_ENDPOINT에, 서비스 계정 키를 GCP_SA_JSON 시크릿에 넣습니다.</li><li>아래 [튜닝 모델 사용]을 켜고 [평가] 탭에서 기본 모델과 같은 사례로 점수를 비교합니다. 나쁘면 끄면 바로 원래대로 돌아갑니다.</li></ol></details>' +
          '<h4 class="mt-s">튜닝 모델 연결</h4><p class="tiny" data-th>Worker 상태 확인 중…</p>' +
          '<div class="row gap-s wrap"><label class="chk"><input type="checkbox" data-tuned ' + (st.tuned.enabled ? 'checked' : '') + '> <b>튜닝 모델 사용</b> <span class="tiny muted">(작성·수정만. 검토·분류는 기본 모델 그대로, 실패하면 자동으로 기본 모델)</span></label><input data-tl placeholder="표시 이름 (예: gemini-2.5-flash 우리두리 v1)" value="' + esc(st.tuned.label || '') + '" style="flex:1"><button type="button" class="btn sm" data-tsave>저장</button></div>';
        D.proxyHealth().then((h) => { const el = $('[data-th]'); if (!el) return; el.innerHTML = e.mode !== 'proxy' ? '<span class="tag warn">프록시 미연결</span> 튜닝 모델은 Cloudflare Worker 프록시가 있어야 연결됩니다.' : h?.tuned ? '<span class="tag ok">Worker 튜닝 모델 설정됨</span> 방식: ' + esc(h.tuned) : '<span class="tag">Worker에 튜닝 모델 미설정</span> VERTEX_ENDPOINT + GCP_SA_JSON 또는 TUNED_BASE_URL + TUNED_MODEL을 넣고 Worker를 다시 배포하세요.'; });
        $$('[data-ex]').forEach((b) => b.addEventListener('click', async () => {
          const fmt = b.dataset.ex; const out = $('[data-exr]'); b.disabled = true;
          try {
            const r = await D.buildDataset({ format: fmt, mask: $('[data-mask]').checked, onProgress: (i, n) => { out.textContent = '만드는 중 ' + i + '/' + n; } });
            if (!r.train.length && !r.val.length) { out.textContent = '내보낼 데이터가 없습니다. (승인된 결과가 쌓이면 다시 시도) ' + (r.skipped.length ? '제외 ' + r.skipped.length + '건' : ''); return; }
            const base = 'wooridoori_' + fmt + '_' + WD.ymd();
            if (r.train.length) D.download(base + '_train.jsonl', r.trainJsonl);
            if (r.val.length) setTimeout(() => D.download(base + '_validation.jsonl', r.valJsonl), 400);
            out.textContent = '학습 ' + r.train.length + '줄 · 검증 ' + r.val.length + '줄 내려받음' + (r.skipped.length ? ' · 제외 ' + r.skipped.length + '건 (' + r.skipped.slice(0, 3).join(' / ') + ')' : '');
          } catch (er) { out.textContent = er.message; } finally { b.disabled = false; }
        }));
        $('[data-tsave]').addEventListener('click', () => save({ tuned: { enabled: $('[data-tuned]').checked, label: $('[data-tl]').value.trim() } }, '튜닝 모델 ' + ($('[data-tuned]').checked ? '사용' : '미사용')));
      },
      ev() {
        const cases = D.evalCases(); const runs = D.evalRuns();
        pane.innerHTML = '<p class="tiny muted"><b>평가(골든 세트)</b>: 정답 조건이 정해진 사례를 같은 조건으로 돌려 점수를 남깁니다. 프롬프트·규칙을 바꾸거나 튜닝 모델을 켰을 때 <b>좋아졌는지 나빠졌는지</b> 숫자로 비교하는 하네스입니다. [라우팅 평가]는 AI 호출이 거의 없고, [전체 평가]는 실제로 문서를 만들어 보되 작업 이력에는 저장하지 않습니다(AI 사용량은 듭니다).</p>' +
          '<div class="row gap-s wrap"><button type="button" class="btn sm primary" data-run="route">' + I('check', 'xs') + ' 라우팅 평가</button><button type="button" class="btn sm" data-run="full">' + I('sparkles', 'xs') + ' 전체 평가 (AI 호출)</button><span class="tiny muted" data-prog></span></div>' +
          '<h4 class="mt-s">평가 사례 ' + cases.length + '개</h4><table class="tbl"><thead><tr><th>이름</th><th>종류</th><th>요청</th><th>정답 조건</th><th></th></tr></thead><tbody>' + cases.map((c) => '<tr><td>' + esc(c.name) + '</td><td class="tiny">' + (c.mode === 'full' ? '전체' : '라우팅') + '</td><td class="tiny">' + esc(c.prompt.slice(0, 60)) + '</td><td class="tiny">' + esc(expectText(c.expect)) + '</td><td><button type="button" class="btn sm ghost" data-delc="' + c.id + '">' + I('trash', 'xs') + '</button></td></tr>').join('') + '</tbody></table>' +
          '<details class="mt-s"><summary><b>사례 추가</b></summary><div class="grid2 mt-s"><label class="fld"><span>이름</span><input data-cn></label><label class="fld"><span>종류</span><select data-cm><option value="route">라우팅</option><option value="full">전체</option></select></label><label class="fld full"><span>요청 (@[문서 제목] 가능)</span><input data-cp></label><label class="fld"><span>정답 의도</span><select data-ci><option value="">상관없음</option><option value="EDIT">수정</option><option value="CREATE">새로 작성</option><option value="REVIEW">검토</option></select></label><label class="fld"><span>정답 유형</span><input data-cd placeholder="예) 가정통신문"></label><label class="fld full"><span>결과에 꼭 들어갈 말 (쉼표로)</span><input data-cmi placeholder="예) 1월 6일, 031-123-4567"></label><label class="fld full"><span>들어가면 안 되는 말 (쉼표로)</span><input data-cmn placeholder="예) 우리두리 협동조합"></label></div><button type="button" class="btn sm" data-addc>' + I('plus', 'xs') + ' 추가</button></details>' +
          '<h4 class="mt-s">평가 기록</h4>' + (runs.length ? '<table class="tbl"><thead><tr><th>시각</th><th>종류</th><th>결과</th><th>엔진</th><th>설정</th><th>실패</th></tr></thead><tbody>' + runs.map((r) => '<tr><td class="tiny">' + WD.fmtDT(r.at) + '</td><td>' + (r.mode === 'full' ? '전체' : '라우팅') + '</td><td><b class="' + (r.passed === r.total ? 't-ok' : 't-danger') + '">' + r.passed + '/' + r.total + '</b></td><td class="tiny">' + esc(r.engine) + '</td><td class="tiny">' + (r.ml ? 'ML ' : '') + (r.fewShot ? 'few-shot ' : '') + (r.tuned ? '튜닝' : '') + '</td><td class="tiny">' + r.results.filter((x) => !x.pass).map((x) => esc(x.name + ': ' + x.fails.join(', '))).join('<br>') + '</td></tr>').join('') + '</tbody></table>' : '<p class="tiny muted">아직 없습니다.</p>');
        $$('[data-run]').forEach((b) => b.addEventListener('click', async () => {
          const mode = b.dataset.run; if (mode === 'full' && WD.ui.confirm && !(await WD.ui.confirm('전체 평가', '전체 평가 사례마다 실제 AI로 문서를 만들고 검토합니다. 사례당 AI 호출 2~3회가 듭니다. 진행할까요?', { okText: '진행' }))) return;
          $$('[data-run]').forEach((x) => { x.disabled = true; });
          try { const r = await D.runEvals({ mode, onProgress: (i, n, name) => { const p = $('[data-prog]'); if (p) p.textContent = i + '/' + n + ' ' + name; } }); WD.ui.toast('평가 ' + r.passed + '/' + r.total + ' 통과'); R.ev(); }
          catch (e) { WD.ui.toast(e.message, 'error'); $$('[data-run]').forEach((x) => { x.disabled = false; }); }
        }));
        $$('[data-delc]').forEach((b) => b.addEventListener('click', () => { D.removeEvalCase(b.dataset.delc); R.ev(); }));
        $('[data-addc]').addEventListener('click', () => {
          const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
          const p = $('[data-cp]').value.trim(); if (!p) { WD.ui.toast('요청을 입력하세요.', 'error'); return; }
          const ex = {}; if ($('[data-ci]').value) ex.intent = $('[data-ci]').value; if ($('[data-cd]').value.trim()) ex.docType = $('[data-cd]').value.trim();
          if (list($('[data-cmi]').value).length) ex.mustInclude = list($('[data-cmi]').value); if (list($('[data-cmn]').value).length) ex.mustNotInclude = list($('[data-cmn]').value);
          if ($('[data-cm]').value === 'full') ex.maxHigh = 0;
          D.addEvalCase({ name: $('[data-cn]').value.trim() || p.slice(0, 20), prompt: p, mode: $('[data-cm]').value, expect: ex }); R.ev();
        });
      },
      auto() {
        const st = D.learnSettings(); const ob = D.outbox().filter((o) => o.status === 'pending'); const lg = D.autoLog();
        pane.innerHTML = '<p class="tiny muted"><b>워크플로우 자동화</b>: "언제(트리거) → 무엇을(동작)" 규칙입니다. 이 시스템은 서버 없는 정적 사이트라 대표·관리자가 접속하거나 작업할 때 실행됩니다. 외부로 나가는 Slack 발송은 하네스 설정에 따라 <b>발송 대기열</b>에 쌓이고 사람이 [보내기]를 눌러야 나갑니다.</p>' +
          '<table class="tbl"><thead><tr><th>사용</th><th>규칙</th><th>트리거</th></tr></thead><tbody>' + st.automations.map((a) => '<tr><td><input type="checkbox" data-au="' + a.id + '" ' + (a.enabled ? 'checked' : '') + '></td><td>' + esc(a.name) + '</td><td class="tiny">' + ({ daily: '하루 첫 접속', job_created: '초안 생성', job_applied: '승인' }[a.trigger] || a.trigger) + '</td></tr>').join('') + '</tbody></table>' +
          '<div class="row gap-s mt-s"><button type="button" class="btn sm" data-dg>' + I('megaphone', 'xs') + ' 아침 브리핑 미리 보기</button><button type="button" class="btn sm" data-dgq>Slack 대기열에 브리핑 넣기</button></div><pre class="tiny dlc-pre hidden" data-dgt></pre>' +
          '<h4 class="mt-s">발송 대기열 ' + ob.length + '건</h4>' + (ob.length ? ob.map((o) => '<div class="dai-reg"><b>' + esc(o.channel) + '</b> <small class="muted">' + esc(o.by) + ' · ' + WD.fmtDT(o.at) + '</small><p class="pre tiny">' + esc(o.text) + '</p><div class="row gap-s"><button type="button" class="btn sm primary" data-send="' + o.id + '">보내기</button><button type="button" class="btn sm ghost" data-copy="' + o.id + '">복사</button><button type="button" class="btn sm ghost" data-drop="' + o.id + '">버리기</button></div></div>').join('') : '<p class="tiny muted">대기 중인 발송이 없습니다.</p>') +
          '<h4 class="mt-s">연결 (MCP 개념: 도구마다 다른 연결 방식을 한 목록으로)</h4><table class="tbl" data-conn><tbody><tr><td>불러오는 중…</td></tr></tbody></table>' +
          '<div class="row gap-s mt-s wrap"><button type="button" class="btn sm" data-mcp>' + I('download', 'xs') + ' 도구 목록 MCP 형식(JSON)</button><button type="button" class="btn sm" data-kbx>' + I('download', 'xs') + ' MCP용 데이터 내보내기 (server/mcp)</button><button type="button" class="btn sm" data-ics>' + I('calendar', 'xs') + ' 서류 마감 전체 .ics (캘린더 가져오기)</button></div>' +
          '<div data-opct-slot></div><div data-fmtx-slot></div><div data-style-slot></div><div data-storage-slot></div>' +
          '<h4 class="mt-s">자동화 실행 기록</h4>' + (lg.length ? '<ul class="tiny">' + lg.slice(0, 20).map((l) => '<li>' + WD.fmtDT(l.at) + ' · ' + esc(l.name) + ' → ' + esc(l.result) + '</li>').join('') + '</ul>' : '<p class="tiny muted">아직 없습니다.</p>');
        const drawConn = (h) => { const t = $('[data-conn]'); if (!t) return; t.innerHTML = '<thead><tr><th>연결</th><th>방식</th><th>상태</th><th>도구</th><th>설명</th></tr></thead><tbody>' + D.connectors(h).map((c) => '<tr><td><b>' + esc(c.name) + '</b></td><td class="tiny">' + esc(c.kind) + '</td><td>' + ({ on: '<span class="tag ok">연결</span>', ready: '<span class="tag info">준비됨</span>', off: '<span class="tag">미설정</span>', 'need-proxy': '<span class="tag warn">프록시 필요</span>', ref: '<span class="tag">참고 구현</span>' }[c.status] || c.status) + '</td><td class="tiny">' + c.tools.map(esc).join(', ') + '</td><td class="tiny">' + esc(c.note) + '</td></tr>').join('') + '</tbody>'; };
        drawConn(null); D.proxyHealth().then(drawConn);
        $$('[data-au]').forEach((c) => c.addEventListener('change', () => { const list = D.learnSettings().automations.map((a) => (a.id === c.dataset.au ? { ...a, enabled: c.checked } : a)); save({ automations: list }, '자동화 ' + c.dataset.au + ' = ' + c.checked); }));
        $('[data-dg]').addEventListener('click', () => { const p = $('[data-dgt]'); p.textContent = D.digestText().text; p.classList.remove('hidden'); });
        $('[data-dgq]').addEventListener('click', () => { D.queueOutbox({ channel: 'slack', text: D.digestText().text, by: '대표 수동' }); R.auto(); });
        $$('[data-send]').forEach((b) => b.addEventListener('click', async () => { b.disabled = true; try { await D.sendOutbox(b.dataset.send); WD.ui.toast('Slack으로 보냈습니다.'); R.auto(); } catch (e) { WD.ui.toast(e.message, 'error'); b.disabled = false; } }));
        $$('[data-copy]').forEach((b) => b.addEventListener('click', async () => { const o = D.outbox().find((x) => x.id === b.dataset.copy); try { await navigator.clipboard.writeText(o.text); WD.ui.toast('복사했습니다.'); } catch (e) { WD.ui.toast('복사 실패', 'error'); } }));
        $$('[data-drop]').forEach((b) => b.addEventListener('click', () => { D.dropOutbox(b.dataset.drop); R.auto(); }));
        $('[data-mcp]').addEventListener('click', () => D.download('wooridoori_mcp_tools.json', JSON.stringify(D.mcpManifest(), null, 2), 'application/json'));
        $('[data-kbx]').addEventListener('click', () => { try { const s = D.exportKbSnapshot(); D.download('wooridoori-kb.json', JSON.stringify(s, null, 1), 'application/json'); WD.ui.toast('문서 ' + s.documents.length + '건을 내보냈습니다. (대표 전용 폴더 제외 · 개인정보 마스킹)'); } catch (e) { WD.ui.toast(e.message, 'error'); } });
        if (WD.opct) WD.opct.renderCard($('[data-opct-slot]'));
        if (WD.fmtx) WD.fmtx.renderSettings($('[data-fmtx-slot]')); if (WD.style?.renderCard) WD.style.renderCard($('[data-style-slot]')); if (WD.storage?.renderLine) WD.storage.renderLine($('[data-storage-slot]'));
        $('[data-ics]').addEventListener('click', () => { const dl = D.deadlines().filter((d) => !d.done); if (!dl.length) { WD.ui.toast('등록된 마감이 없습니다.', 'error'); return; } D.download('wooridoori_deadlines.ics', D.icsText(dl.map((d) => ({ id: d.id, title: '[서류 마감] ' + d.title, date: d.date, details: d.prompt || '' }))), 'text/calendar'); });
      },
      hn() {
        const st = D.learnSettings(); const h = st.harness; const lv = ['read', 'draft', 'write', 'external']; const roles = [['staff', '직원'], ['manager', '팀장'], ['top', '대표·관리자']];
        const log = D.actionLog(40);
        pane.innerHTML = '<p class="tiny muted"><b>하네스</b>: 똑똑하지만 언제 엇나갈지 모르는 AI에 씌우는 마구입니다. 이 시스템의 고정 원칙: AI 결과는 항상 "검토 필요"로만 저장되고 사람이 승인해야 반영, 원본은 덮어쓰지 않음(버전 보존·되돌리기), 개인정보 마스킹, 코드 검증(합계·날짜·요일·필수 항목·요청 외 변경), 하루 사용 한도. 아래는 에이전트가 쓸 수 있는 도구 권한입니다.</p>' +
          '<table class="tbl dlc-matrix"><thead><tr><th>역할</th>' + lv.map((l) => '<th>' + esc(D.LEVEL_LABEL[l]) + '</th>').join('') + '</tr></thead><tbody>' + roles.map(([rk, rn]) => '<tr><td><b>' + rn + '</b></td>' + lv.map((l) => '<td><input type="checkbox" data-hr="' + rk + ':' + l + '" ' + ((h.roles[rk] || []).includes(l) ? 'checked' : '') + (rk === 'top' && l === 'read' ? ' disabled' : '') + '></td>').join('') + '</tr>').join('') + '</tbody></table>' +
          '<p class="tiny muted">도구별 등급: ' + Object.entries(D.TOOL_LEVEL).map(([t, l]) => esc(t) + '=' + esc(D.LEVEL_LABEL[l])).join(' · ') + '</p>' +
          '<div class="row gap-s wrap"><label class="fld sm"><span>대화 1회 초안 한도</span><select data-mw>' + [1, 2, 3, 5].map((n) => '<option ' + (n === h.maxWrites ? 'selected' : '') + '>' + n + '</option>').join('') + '</select></label><label class="chk"><input type="checkbox" data-ext ' + (h.externalNeedsClick ? 'checked' : '') + '> <b>외부 발송은 사람이 [보내기]를 눌러야 나감</b> <span class="tiny muted">(끄면 자동화 규칙이 Slack에 바로 보냄)</span></label><button type="button" class="btn sm primary" data-hsave>저장</button></div>' +
          '<h4 class="mt-s">AI 행동 기록 (감사로그 AI_*)</h4>' + (log.length ? '<table class="tbl"><thead><tr><th>시각</th><th>사람</th><th>행동</th><th>내용</th></tr></thead><tbody>' + log.map((r) => '<tr><td class="tiny">' + WD.fmtDT(r.at) + '</td><td class="tiny">' + esc(r.userName) + '</td><td class="tiny">' + esc((WD.AUDIT_LABEL || {})[r.action] || r.action) + '</td><td class="tiny">' + esc(r.detail.slice(0, 90)) + '</td></tr>').join('') + '</tbody></table>' : '<p class="tiny muted">아직 없습니다.</p>');
        $('[data-hsave]').addEventListener('click', () => {
          const rolesOut = { staff: [], manager: [], top: ['read'] };
          $$('[data-hr]').forEach((c) => { const [rk, l] = c.dataset.hr.split(':'); if (c.checked && !rolesOut[rk].includes(l)) rolesOut[rk].push(l); });
          save({ harness: { ...h, roles: rolesOut, maxWrites: +$('[data-mw]').value, externalNeedsClick: $('[data-ext]').checked } }, '하네스 정책 변경');
        });
      },
    };
    show(startTab);
    return m;
  };
  function metaHtml(meta) {
    if (!meta) return '<div><b>-</b><small>아직 학습 전 (첫 요청 때 기본 예문으로 자동 학습)</small></div>';
    return '<div><b>' + meta.accIntent + '%</b><small>의도 정확도(5겹 교차검증)</small></div><div><b>' + meta.accDocType + '%</b><small>문서 유형 정확도</small></div><div><b>' + meta.n + '</b><small>학습 문장 (기본 ' + meta.nSeed + ' · 승인 ' + meta.nJob + ' · 교정 ' + meta.nLabel + ')</small></div><div><b>' + meta.vocab + '</b><small>특징 수</small></div><div><b class="tiny">' + WD.fmtDT(meta.trainedAt) + '</b><small>마지막 학습</small></div>';
  }
  function expectText(x = {}) {
    const a = []; if (x.intent) a.push('의도=' + ({ EDIT: '수정', CREATE: '작성', REVIEW: '검토' }[x.intent])); if (x.docType) a.push('유형=' + x.docType);
    if (x.mustInclude?.length) a.push('포함: ' + x.mustInclude.join(', ')); if (x.mustNotInclude?.length) a.push('금지: ' + x.mustNotInclude.join(', '));
    if (x.maxHigh != null) a.push('위험≤' + x.maxHigh); if (x.minScore != null) a.push('점수≥' + x.minScore); return a.join(' · ') || '-';
  }
})();
