/* =========================================================================
 * 한 줄 문서 AI 화면 — AI 메뉴 > [한 줄 문서 AI] 탭
 *   한 줄 입력(@문서 지정·이어서 수정) → 5단계 진행 → 미리보기 / 변경점 / 검토 리포트 / 작업 로그 → 승인·적용 · 반려 · 되돌리기
 *   도구: 영수증→정산표 · 회의 받아쓰기 · 마감 캘린더 · 규정 근거 · 자가 진단 / 설정: 엔진 · 조합 표준 · 교정 노트 · 한도
 * ========================================================================= */
(function () {
  const WD = window.WD;
  const V = (WD.views = WD.views || {});
  const I = (n, c) => WD.icon(n, c);
  const esc = WD.esc;
  const STEPS = ['의도·대상 라우팅', '양식·규정 매핑', '파싱·작성', 'Diff·교차검증', '버전·승인 대기'];
  const SEV = { high: ['위험', 'danger'], mid: ['주의', 'warn'], low: ['참고', ''] };
  const FOLLOW_RE = /^(더|좀|조금|다시|그리고|또|추가로|그럼|그러면|이번엔|대신|아니|그거|이거)|(방금|아까|위\s*(문서|내용)|그\s*(문서|초안|내용|표)|이\s*(문서|초안)|표로|짧게|길게|간결|부드럽게|정중하게|말투|문체|줄여|늘려|빼\s*줘|빼고|추가해|반영해|고쳐\s*줘|수정해\s*줘)/;
  const EXAMPLES = [
    ['수정', '12월 공유학교 결과보고서 참여 인원을 48명으로 고치고 예산 집행표 합계 다시 맞춰 줘'],
    ['신규', '겨울방학 공유학교 운영 안내 가정통신문 새로 작성해 줘. 1월 6일~1월 24일, 주 3회, 장소는 조합 2층 교육실'],
    ['검토', '정산서 금액 합계·날짜·필수 항목 누락 없는지 검토해 줘'],
    ['교차', '결과보고서랑 정산서 금액·인원이 서로 맞는지 대조 검토해 줘'],
  ];

  V.docaiPanel = (root, query, u) => {
    const D = WD.docai;
    const isTop = WD.isTop(u);
    const visible = WD.api.documents.visible().slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    const writable = WD.db.folders.filter((f) => WD.sec.folderAccess(f, u) === 'edit');
    let file = null; let current = null; let busy = false;
    let mentions = []; let parent = null;
    const threadKey = 'wd_docai_thread_' + u.id;
    let thread = []; try { thread = JSON.parse(sessionStorage.getItem(threadKey) || '[]'); } catch (e) { thread = []; }
    const saveThread = () => { try { sessionStorage.setItem(threadKey, JSON.stringify(thread.slice(-30))); } catch (e) { /* full */ } };
    const regCount = D.regDocs ? D.regDocs().length : 0;

    root.innerHTML = '<div class="dai">' +
      '<div class="card dai-hero">' +
        '<div class="dai-hero-head"><div>' +
          '<h2>' + I('sparkles') + ' 한 줄로 서류 수정 · 새로 작성 · 자동 검토</h2>' +
          '<p class="tiny muted">AI가 만든 결과는 원본을 덮어쓰지 않고 <b>검토 필요</b>로 저장됩니다. 마음에 안 들면 이어서 한 줄 더 적어 다듬고, 확인 후 [승인·적용]을 눌러야 새 버전(v+1)이나 새 문서로 반영됩니다. <b>@</b>를 입력하면 문서를 지정할 수 있습니다.</p>' +
        '</div><div class="row gap-s wrap">' +
          '<span class="tag" data-dai-usage></span><span class="tag" data-dai-engine></span>' +
          (isTop ? '<button type="button" class="btn sm ghost" data-dai-settings>' + I('cog', 'xs') + ' 엔진·양식 설정</button>' : '') +
        '</div></div>' +
        '<div class="dai-thread" data-dai-thread></div>' +
        '<form data-dai-form autocomplete="off">' +
          '<div class="dai-ctx" data-dai-ctx></div>' +
          '<div class="dai-input"><div class="dai-ta-wrap"><textarea name="prompt" rows="2" required placeholder="예) @12월 결과보고서 참여 인원 48명으로 고치고 합계 맞춰 줘  /  겨울방학 안내문 새로 써 줘  /  정산서 검토해 줘"></textarea><div class="dai-mention hidden" data-dai-mention></div></div>' +
          '<button type="submit" class="btn primary lg" data-dai-go>' + I('sparkles') + ' 실행</button></div>' +
          '<div class="dai-hints" data-dai-hints></div>' +
          '<div class="dai-opts">' +
            '<label class="fld"><span>대상 문서</span><select name="target"><option value="">자동으로 찾기 (또는 @문서)</option>' + visible.slice(0, 150).map((d) => '<option value="' + d.id + '" ' + (query.doc === d.id ? 'selected' : '') + '>' + esc(d.title) + ' · ' + esc(WD.ui.KIND_LABEL?.[d.kind] || d.kind) + ' v' + d.version + '</option>').join('') + '</select></label>' +
            '<label class="fld"><span>새 문서 저장 위치</span><select name="folder">' + writable.map((f) => '<option value="' + f.id + '">' + (f.ceoOnly ? '🔒 ' : '') + esc(WD.folderPath(f.id)) + '</option>').join('') + '</select></label>' +
            '<div class="fld"><span>원자료 첨부 (선택)</span><div class="row gap-s"><label class="btn sm ghost dai-file">' + I('upload', 'xs') + ' PDF·엑셀·워드·한글·사진<input type="file" hidden data-dai-file accept=".pdf,.xlsx,.xls,.csv,.docx,.hwp,.hwpx,.png,.jpg,.jpeg,.webp,.txt,.html"></label><span class="tiny muted" data-dai-fname>없음</span><button type="button" class="btn sm ghost hidden" data-dai-fclear>' + I('x', 'xs') + '</button></div></div>' +
          '</div>' +
          '<div class="row gap-s wrap mt-s">' +
            '<label class="chk"><input type="checkbox" name="deep" ' + (isTop ? '' : 'disabled') + '> <b>정밀 모드</b> <span class="tiny muted">(Opus 교차검토 · ' + (isTop ? '느리고 비용 큼' : '대표·관리자 전용') + ')</span></label>' +
            '<label class="chk"><input type="checkbox" name="mask" checked> 주민번호·카드번호 마스킹 후 AI 전송</label>' +
          '</div>' +
          '<div class="dai-examples">' + EXAMPLES.map(([k, t]) => '<button type="button" class="chip" data-dai-ex="' + esc(t) + '"><em>' + k + '</em> ' + esc(t.length > 38 ? t.slice(0, 38) + '…' : t) + '</button>').join('') + '</div>' +
        '</form>' +
      '</div>' +
      '<div class="dai-tools">' +
        '<button type="button" class="dai-tool" data-tool="receipt">' + I('upload') + '<b>영수증 → 정산표</b><small>사진·PDF 여러 장 → 지출 행 자동 추가 · 증빙 등록</small></button>' +
        '<button type="button" class="dai-tool" data-tool="minutes">' + I('megaphone') + '<b>회의 받아쓰기 → 회의록</b><small>음성 인식 또는 녹취록 붙여넣기</small></button>' +
        '<button type="button" class="dai-tool" data-tool="deadline">' + I('calendar') + '<b>서류 마감 캘린더</b><small>D-14·D-7·D-1 알림 · 초안 미리 만들기</small></button>' +
        '<button type="button" class="dai-tool" data-tool="regs">' + I('audit') + '<b>규정·지침 근거</b><small>색인된 문서 ' + regCount + '건 · 검토 시 조항 인용</small></button>' +
        '<button type="button" class="dai-tool" data-tool="kb">' + I('search') + '<b>지식 베이스 질문</b><small>조합 문서·용어집에서 찾아 출처와 함께 답변</small></button>' +
        (isTop ? '<button type="button" class="dai-tool dai-tool-learn" data-tool="learn">' + I('sparkles') + '<b>AI 학습 센터</b><small>피드백·자체 학습·파인튜닝·평가·자동화·하네스</small></button>' : '') +
        (isTop ? '<button type="button" class="dai-tool" data-tool="test">' + I('check') + '<b>자가 진단</b><small>검증 규칙 회귀 테스트</small></button>' : '') +
      '</div>' +
      '<ol class="dai-steps" data-dai-steps>' + STEPS.map((s, i) => '<li data-step="' + (i + 1) + '"><span class="dai-num">' + (i + 1) + '</span><div><b>' + s + '</b><small>대기</small></div></li>').join('') + '</ol>' +
      '<div data-dai-result></div>' +
      '<div class="card"><div class="card-head"><h3>' + I('history') + ' ' + (isTop ? '전체 AI 작업 · 승인 대기' : '내 AI 작업 이력') + '</h3>' +
        '<div class="row gap-s"><select class="sm" data-dai-jf><option value="REVIEW_NEEDED">검토 필요만</option><option value="">전체</option></select><button type="button" class="btn sm ghost" data-dai-jr>' + I('refresh', 'xs') + '</button></div></div>' +
        '<div data-dai-jobs></div></div>' +
    '</div>';

    const $ = (s) => root.querySelector(s);
    const form = $('[data-dai-form]');
    const resEl = $('[data-dai-result]');
    const refreshEngine = () => {
      const e = D.getEngine(); const t = $('[data-dai-engine]'); t.textContent = D.engineLabel(e); t.className = 'tag ' + (e.mode === 'fallback' ? 'warn' : 'ok');
      const us = D.usageToday ? D.usageToday(u) : null; const ut = $('[data-dai-usage]');
      if (us) { ut.textContent = '오늘 ' + us.used + (us.limit ? '/' + us.limit : '') + '회'; ut.className = 'tag ' + (us.limit && us.used >= us.limit ? 'danger' : ''); }
    };
    refreshEngine();
    $('[data-dai-settings]')?.addEventListener('click', () => openSettings(() => { refreshEngine(); }));

    // 파일 첨부
    $('[data-dai-file]').addEventListener('change', (e) => { file = e.target.files[0] || null; $('[data-dai-fname]').textContent = file ? file.name + ' (' + (WD.ui.fileSize ? WD.ui.fileSize(file.size) : file.size + 'B') + ')' : '없음'; $('[data-dai-fclear]').classList.toggle('hidden', !file); });
    $('[data-dai-fclear]').addEventListener('click', () => { file = null; $('[data-dai-file]').value = ''; $('[data-dai-fname]').textContent = '없음'; $('[data-dai-fclear]').classList.add('hidden'); });
    root.querySelectorAll('[data-dai-ex]').forEach((b) => b.addEventListener('click', () => { form.prompt.value = b.dataset.daiEx; form.prompt.focus(); }));

    /* ---- @문서 멘션 ---- */
    const mBox = $('[data-dai-mention]');
    let mItems = []; let mSel = 0;
    const closeMention = () => { mBox.classList.add('hidden'); mItems = []; };
    const mentionQuery = () => { const ta = form.prompt; const before = ta.value.slice(0, ta.selectionStart); const m = /@([^\s@\[\]]{0,20})$/.exec(before); return m ? m[1] : null; };
    const drawMention = () => {
      const q = mentionQuery(); if (q === null) return closeMention();
      mItems = visible.filter((d) => !q || d.title.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
      if (!mItems.length) return closeMention();
      mSel = Math.min(mSel, mItems.length - 1);
      mBox.innerHTML = mItems.map((d, i) => '<button type="button" class="' + (i === mSel ? 'on' : '') + '" data-mi="' + i + '">' + WD.ui.kindIcon(d.kind) + '<span>' + esc(d.title) + '</span><small>v' + d.version + ' · ' + esc(WD.folderPath(d.folderId)) + '</small></button>').join('');
      mBox.classList.remove('hidden');
      mBox.querySelectorAll('[data-mi]').forEach((b) => b.addEventListener('mousedown', (ev) => { ev.preventDefault(); pickMention(+b.dataset.mi); }));
    };
    const pickMention = (i) => {
      const d = mItems[i]; if (!d) return; const ta = form.prompt; const pos = ta.selectionStart;
      const before = ta.value.slice(0, pos).replace(/@([^\s@\[\]]{0,20})$/, '@[' + d.title + '] ');
      ta.value = before + ta.value.slice(pos); ta.selectionStart = ta.selectionEnd = before.length;
      if (!mentions.some((m) => m.id === d.id)) mentions.push({ id: d.id, title: d.title });
      closeMention(); drawCtx(); ta.focus();
    };
    form.prompt.addEventListener('input', () => { mSel = 0; drawMention(); });
    form.prompt.addEventListener('blur', () => setTimeout(closeMention, 150));
    form.prompt.addEventListener('keydown', (e) => {
      if (!mBox.classList.contains('hidden') && mItems.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); mSel = (mSel + 1) % mItems.length; drawMention(); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); mSel = (mSel - 1 + mItems.length) % mItems.length; drawMention(); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMention(mSel); return; }
        if (e.key === 'Escape') { closeMention(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
    });
    const activeMentions = () => mentions.filter((m) => form.prompt.value.includes('@[' + m.title + ']'));

    /* ---- 컨텍스트 칩: 이어서 수정 대상 · 지정 문서 ---- */
    function drawCtx() {
      const box = $('[data-dai-ctx]'); const ms = activeMentions(); mentions = ms;
      const pj = parent ? (WD.db.aiJobs || []).find((j) => j.id === parent) : null;
      if (pj && pj.status !== 'REVIEW_NEEDED') parent = null;
      box.innerHTML = (parent && pj ? '<span class="dai-chip chain">' + I('refresh', 'xs') + ' 이어서 수정: ' + esc(pj.title || pj.targetTitle || D.INTENT_LABEL[pj.intent]) + ' <small>(' + D.INTENT_LABEL[pj.intent] + (pj.chainDepth ? ' ' + pj.chainDepth + '차' : '') + ')</small><button type="button" data-unchain title="새 요청으로 시작">' + I('x', 'xs') + '</button></span>' : '') +
        ms.map((m) => '<span class="dai-chip">@' + esc(m.title) + '</span>').join('');
      box.querySelector('[data-unchain]')?.addEventListener('click', () => { parent = null; drawCtx(); });
    }

    /* ---- 대화 스레드 ---- */
    function drawThread() {
      const box = $('[data-dai-thread]');
      if (!thread.length) { box.innerHTML = ''; box.classList.add('hidden'); return; }
      box.classList.remove('hidden');
      box.innerHTML = thread.slice(-8).map((t) => {
        const j = (WD.db.aiJobs || []).find((x) => x.id === t.jobId);
        const st = j ? (D.JOB_STATUS[j.status] || [j.status, 'tag']) : null;
        return '<div class="dai-turn"><div class="dai-u">' + esc(t.prompt) + '</div>' + (t.error ? '<div class="dai-b err">' + I('alert', 'xs') + ' ' + esc(t.error) + '</div>' : j ? '<div class="dai-b"><span class="dai-intent i-' + j.intent + '">' + D.INTENT_LABEL[j.intent] + (j.chainDepth ? ' · ' + j.chainDepth + '차 수정' : '') + '</span> ' + esc(j.title || j.targetTitle || '') + ' · 검토 <b>' + j.score + '</b>점' + (j.high ? ' · <span class="t-danger">위험 ' + j.high + '</span>' : '') + ' <span class="' + st[1] + '">' + st[0] + '</span> <button type="button" class="btn sm ghost" data-open-job="' + j.id + '">열기</button>' + (j.status === 'REVIEW_NEEDED' && D.canDecide(j) ? '<button type="button" class="btn sm ghost" data-chain="' + j.id + '">이어서 수정</button>' : '') + '</div>' : '') + '</div>';
      }).join('');
      box.querySelectorAll('[data-open-job]').forEach((b) => b.addEventListener('click', () => openJob(b.dataset.openJob)));
      box.querySelectorAll('[data-chain]').forEach((b) => b.addEventListener('click', () => { parent = b.dataset.chain; drawCtx(); form.prompt.focus(); }));
      box.scrollTop = box.scrollHeight;
    }
    async function openJob(id) { const j = (WD.db.aiJobs || []).find((x) => x.id === id); if (!j) return; try { const pl = await D.loadPayload(j); renderResult(j, pl); resEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (err) { WD.ui.toast(err.message, 'error'); } }

    const stepEls = [...root.querySelectorAll('[data-dai-steps] li')];
    const setStep = (n, state, detail) => { const li = stepEls[n - 1]; if (!li) return; li.className = state; li.querySelector('small').textContent = detail || (state === 'run' ? '진행 중…' : state === 'done' ? '완료' : '대기'); };
    const resetSteps = () => stepEls.forEach((li) => { li.className = ''; li.querySelector('small').textContent = '대기'; });

    async function execRun(runner, label) {
      if (busy) return; busy = true;
      const btn = $('[data-dai-go]'); btn.disabled = true; btn.innerHTML = I('refresh', 'spin') + ' 실행 중';
      resetSteps(); resEl.innerHTML = '';
      let curStep = 1;
      const onStep = (n, st, dt) => { curStep = n; setStep(n, st, dt); };
      try {
        const out = await runner(onStep);
        current = out; thread.push({ prompt: label, jobId: out.job.id, at: Date.now() }); saveThread();
        parent = out.job.status === 'REVIEW_NEEDED' ? out.job.id : null; // 결과가 나오면 다음 한 줄은 이어서 수정 후보
        renderResult(out.job, out.payload); renderJobs();
        return out;
      } catch (err) {
        setStep(curStep, 'fail', err.message.slice(0, 60));
        thread.push({ prompt: label, error: err.message, at: Date.now() }); saveThread();
        resEl.innerHTML = '<div class="alert alert-danger">' + I('alert') + '<span>' + esc(err.message) + '</span></div>';
      } finally { busy = false; btn.disabled = false; btn.innerHTML = I('sparkles') + ' 실행'; drawThread(); drawCtx(); refreshEngine(); }
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault(); if (busy) return;
      const text = form.prompt.value.trim(); if (!text) return;
      // 자동완성으로 고른 @문서 + 직접 입력·붙여넣은 @[문서 제목]도 인식
      const ms = [...activeMentions()];
      (D.resolveMentions ? D.resolveMentions(text) : []).forEach((m) => { if (/^@\[/.test('@[' + m.mention + ']') && text.includes('@[' + m.mention + ']') && !ms.some((x) => x.id === m.id)) ms.push({ id: m.id, title: m.title }); });
      const pj = parent ? (WD.db.aiJobs || []).find((j) => j.id === parent) : null;
      // 이어서 수정: 칩이 켜져 있고, 새 대상(@·선택·첨부)이 없고, 후속 표현이거나 짧은 요청일 때
      const useChain = !!(pj && pj.status === 'REVIEW_NEEDED' && !ms.length && !form.target.value && !file && !/(새로|신규|새\s*문서|다른\s*문서)/.test(text) && (FOLLOW_RE.test(text) || text.length <= 30));
      const cleanPrompt = text.replace(/@\[([^\]]+)\]/g, '「$1」');
      const out = await execRun((onStep) => D.run({ prompt: cleanPrompt, targetId: form.target.value || null, targetIds: ms.map((m) => m.id), file, folderId: form.folder.value || null, deep: form.deep.checked, mask: form.mask.checked, parentJobId: useChain ? pj.id : null, onStep }), text);
      if (out) { form.prompt.value = ''; mentions = []; drawCtx(); }
    });
    drawThread(); drawCtx();

    /* ---- ⑤ 프롬프트 도우미: 입력하는 동안 빠진 정보 안내 + [AI로 다듬기] ---- */
    const hintEl = $('[data-dai-hints]'); let hintT = null;
    const drawHints = () => {
      if (!D.lintPrompt || !hintEl) return;
      const t = form.prompt.value.trim(); if (t.length < 3) { hintEl.innerHTML = ''; return; }
      const r = D.lintPrompt(t, { hasTarget: !!form.target.value || activeMentions().length > 0, hasFile: !!file });
      hintEl.innerHTML = (r.hints.length ? r.hints.map((h) => '<span class="dai-hint ' + h.lv + '">' + I(h.lv === 'high' ? 'alert' : 'eye', 'xs') + ' ' + esc(h.msg) + '</span>').join('') : '<span class="dai-hint ok">' + I('check', 'xs') + ' 요청이 구체적입니다' + (r.docType ? ' · ' + esc(r.docType) + ' 양식 적용' : '') + '</span>') +
        (r.hints.length ? '<button type="button" class="btn sm ghost" data-improve>' + I('sparkles', 'xs') + ' AI로 다듬기</button>' : '');
      hintEl.querySelector('[data-improve]')?.addEventListener('click', async (ev) => {
        const b = ev.currentTarget; b.disabled = true; b.innerHTML = I('refresh', 'spin') + ' 다듬는 중';
        try { const out = await D.improvePrompt(form.prompt.value); form.prompt.value = out.prompt; drawHints(); WD.ui.toast(out.missing.length ? '빈칸(' + out.missing.join(', ') + ')을 채운 뒤 실행하세요.' : '요청을 다듬었습니다. 확인 후 실행하세요.'); }
        catch (err) { WD.ui.toast(err.message, 'error'); b.disabled = false; }
      });
    };
    form.prompt.addEventListener('input', () => { clearTimeout(hintT); hintT = setTimeout(drawHints, 300); });
    form.target.addEventListener('change', drawHints);

    /* ---- 도구 ---- */
    root.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => ({ receipt: openReceipt, minutes: openMinutes, deadline: openDeadlines, regs: openRegs, test: openSelfTest, kb: () => V.docaiKbAsk && V.docaiKbAsk(), learn: () => V.docaiLearnCenter && V.docaiLearnCenter(u) })[b.dataset.tool]()));
    function sheetOptions() { return visible.filter((d) => d.kind === 'sheet' && WD.sec.canEdit(d, u)).map((d) => '<option value="' + d.id + '">' + esc(d.title) + ' v' + d.version + '</option>').join(''); }
    function folderOpts(sel) { return writable.map((f) => '<option value="' + f.id + '" ' + (f.id === sel ? 'selected' : '') + '>' + esc(WD.folderPath(f.id)) + '</option>').join(''); }
    function openReceipt() {
      const acc = writable.find((f) => /회계|정산/.test(f.name))?.id;
      const m = WD.ui.modal({ title: '영수증 → 정산표 (⑧ 영수증 인식)', size: 'md', okText: '판독하고 정산표 만들기', body:
        '<p class="tiny muted">영수증·카드전표·세금계산서 사진이나 PDF를 여러 장 올리면 날짜·거래처·금액·부가세를 읽어 정산표에 행으로 넣고, 원본은 증빙 파일로 문서함에 등록합니다(승인 시). ' + (D.profile().engine?.clova ? 'CLOVA OCR 우선 사용.' : 'AI 비전으로 판독 (CLOVA OCR 연결 시 더 정확).') + '</p>' +
        '<label class="fld"><span>영수증 파일 (최대 20장)</span><input type="file" multiple accept="image/*,.pdf" data-rf></label>' +
        '<label class="fld"><span>반영할 정산표</span><select data-rt><option value="">새 지출 정산표 만들기</option>' + sheetOptions() + '</select></label>' +
        '<label class="fld"><span>새 정산표·증빙 저장 위치</span><select data-rfo>' + folderOpts(acc) + '</select></label>',
        onOk: (w) => {
          const files = [...w.querySelector('[data-rf]').files]; if (!files.length) throw new Error('영수증 파일을 선택하세요.');
          const targetId = w.querySelector('[data-rt]').value || null; const folderId = w.querySelector('[data-rfo]').value;
          execRun((onStep) => D.receiptJob({ files, targetId, folderId, mask: form.mask.checked, onStep }), '영수증 ' + files.length + '건 → ' + (targetId ? '정산표에 반영' : '새 정산표'));
        } });
      return m;
    }
    function openMinutes() {
      let dict = null;
      const m = WD.ui.modal({ title: '회의 받아쓰기 → 회의록 (⑩)', size: 'lg', okText: '회의록 초안 만들기', body:
        '<div class="grid2"><label class="fld"><span>회의 이름 · 안건 (선택)</span><input data-mt placeholder="예) 12월 운영위원회 · 겨울 공유학교 예산"></label><label class="fld"><span>참석자 (선택)</span><input data-mp placeholder="예) 대표, 실장, 강사 3명"></label></div>' +
        '<div class="row gap-s wrap mb-s"><button type="button" class="btn sm primary" data-rec>' + I('megaphone', 'xs') + ' 받아쓰기 시작</button><span class="tiny muted" data-rs>' + (D.dictationSupported() ? 'Chrome·Edge 음성 인식(한국어). 마이크 권한이 필요합니다.' : '이 브라우저는 음성 인식을 지원하지 않습니다. 녹취록을 붙여 넣어 주세요.') + '</span></div>' +
        '<label class="fld"><span>녹취록 (받아쓴 내용이 여기에 쌓이고, 직접 붙여넣기·수정도 됩니다)</span><textarea rows="10" data-tx placeholder="회의 녹취록 또는 메모"></textarea></label><p class="tiny muted" data-int></p>',
        onOk: (w) => {
          dict?.stop();
          const tx = w.querySelector('[data-tx]').value.trim(); if (tx.length < 20) throw new Error('녹취록이 너무 짧습니다.');
          const title = w.querySelector('[data-mt]').value.trim(); const ppl = w.querySelector('[data-mp]').value.trim();
          const f = new File([tx], 'meeting-transcript.txt', { type: 'text/plain' });
          execRun((onStep) => D.run({ prompt: '첨부 녹취록으로 회의록을 작성해 줘. ' + (title ? '회의: ' + title + '. ' : '') + (ppl ? '참석자: ' + ppl + '. ' : '') + '안건별 논의 내용, 결정 사항, 담당자·기한을 표로 정리.', forceIntent: 'CREATE', file: f, folderId: form.folder.value || null, mask: form.mask.checked, onStep }), '회의록 만들기' + (title ? ': ' + title : ''));
        } });
      const w = m.el; const btn = w.querySelector('[data-rec]');
      btn.addEventListener('click', () => {
        if (dict) { dict.stop(); dict = null; btn.innerHTML = I('megaphone', 'xs') + ' 받아쓰기 시작'; return; }
        try {
          const ta = w.querySelector('[data-tx]'); const base = ta.value ? ta.value.trim() + '\n' : '';
          dict = D.startDictation({ onText: (fin, interim) => { ta.value = base + fin; w.querySelector('[data-int]').textContent = interim ? '… ' + interim : ''; }, onError: (er) => { w.querySelector('[data-rs]').textContent = er.message; } });
          btn.innerHTML = I('x', 'xs') + ' 받아쓰기 멈춤'; w.querySelector('[data-rs]').textContent = '듣는 중…';
        } catch (err) { w.querySelector('[data-rs]').textContent = err.message; }
      });
      w.querySelectorAll('[data-x]').forEach((x) => x.addEventListener('click', () => dict?.stop()));
    }
    function openDeadlines() {
      const types = Object.keys(D.profile().docTypes || {});
      const m = WD.ui.modal({ title: '서류 마감 캘린더 (⑬)', size: 'lg', hideOk: true, cancelText: '닫기', body: '<div data-dl-list></div><details class="mt-s" open><summary><b>마감 추가</b></summary><div class="grid2 mt-s">' +
        '<label class="fld"><span>마감 이름</span><input data-dt placeholder="예) 겨울 공유학교 결과보고서 제출"></label><label class="fld"><span>마감일</span><input type="date" data-dd value="' + WD.addDays(14) + '"></label>' +
        '<label class="fld"><span>문서 유형</span><select data-dy><option value="">선택 안 함</option>' + types.map((t) => '<option>' + esc(t) + '</option>').join('') + '</select></label><label class="fld"><span>저장 위치</span><select data-df>' + folderOpts() + '</select></label>' +
        '<label class="fld full"><span>초안 요청 문장 ([초안 만들기]를 누르면 이 한 줄로 작성)</span><input data-dp placeholder="예) 12월 공유학교 결과보고서 작성. 출석부·정산표 실제 값 반영"></label></div><button type="button" class="btn primary" data-dadd>' + I('plus', 'xs') + ' 추가</button></details>' });
      const w = m.el;
      const draw = () => {
        const list = D.deadlines();
        w.querySelector('[data-dl-list]').innerHTML = list.length ? '<table class="tbl"><thead><tr><th>D-day</th><th>마감</th><th>유형</th><th>초안 요청</th><th></th></tr></thead><tbody>' + list.map((d) => { const left = WD.daysLeft(d.date); return '<tr class="' + (d.done ? 'muted' : '') + '"><td><b class="' + (!d.done && left <= 7 ? 't-danger' : '') + '">' + (d.done ? '완료' : left < 0 ? Math.abs(left) + '일 지남' : 'D-' + left) + '</b><br><small>' + d.date + (WD.docai.holidayName(+d.date.slice(0, 4), +d.date.slice(5, 7), +d.date.slice(8)) ? ' (공휴일)' : '') + '</small></td><td>' + esc(d.title) + '</td><td>' + esc(d.docType || '-') + '</td><td class="tiny">' + esc(d.prompt || '-') + '</td><td class="nowrap">' + (!d.done && d.prompt ? '<button type="button" class="btn sm primary" data-ddraft="' + d.id + '">초안 만들기</button> ' : '') + (!d.done ? '<button type="button" class="btn sm ghost" data-ddone="' + d.id + '">완료</button> ' : '') + '<button type="button" class="btn sm ghost" data-ddel="' + d.id + '">' + I('trash', 'xs') + '</button></td></tr>'; }).join('') + '</tbody></table>' : WD.ui.empty('등록된 마감이 없습니다. 공모·정산·보고 마감을 등록하면 D-14·D-7·D-1에 알림이 갑니다.', 'calendar');
        w.querySelectorAll('[data-ddone]').forEach((b) => b.addEventListener('click', () => { D.updateDeadline(b.dataset.ddone, { done: true }); draw(); }));
        w.querySelectorAll('[data-ddel]').forEach((b) => b.addEventListener('click', () => { D.removeDeadline(b.dataset.ddel); draw(); }));
        w.querySelectorAll('[data-ddraft]').forEach((b) => b.addEventListener('click', () => { const d = D.deadlines().find((x) => x.id === b.dataset.ddraft); m.close(); execRun((onStep) => D.run({ prompt: d.prompt + (d.docType && !d.prompt.includes(d.docType) ? ' (' + d.docType + ')' : '') + ' · 마감 ' + d.date, forceIntent: 'CREATE', folderId: d.folderId, mask: form.mask.checked, onStep }), '마감 초안: ' + d.title); }));
      };
      w.querySelector('[data-dadd]').addEventListener('click', () => {
        try { D.addDeadline({ title: w.querySelector('[data-dt]').value, date: w.querySelector('[data-dd]').value, docType: w.querySelector('[data-dy]').value || null, prompt: w.querySelector('[data-dp]').value, folderId: w.querySelector('[data-df]').value }); D.deadlineNotify(); w.querySelector('[data-dt]').value = ''; w.querySelector('[data-dp]').value = ''; draw(); WD.ui.toast('마감을 등록했습니다.'); } catch (err) { WD.ui.toast(err.message, 'error'); }
      });
      draw();
    }
    function openRegs() {
      const docs = D.regDocs();
      const m = WD.ui.modal({ title: '규정·지침 근거 (⑨)', size: 'lg', hideOk: true, cancelText: '닫기', body:
        '<p class="tiny muted">제목이나 태그에 <b>규정 · 지침 · 정관 · 요강 · 협약 · 매뉴얼</b>이 들어간 워드형 문서를 조항 단위로 색인합니다. 검토·작성 때 관련 조항을 자동으로 붙이고, AI는 "근거: 문서명 > 조항"으로 인용합니다. PDF로 받은 지침은 [한 줄 AI]로 "이 PDF를 워드형 문서로 옮겨 줘" 한 뒤 태그에 "지침"을 넣으면 색인됩니다.</p>' +
        '<h4>색인된 문서 ' + docs.length + '건</h4>' + (docs.length ? '<ul class="tiny">' + docs.map((d) => '<li><a href="#/doc/' + d.id + '">' + esc(d.title) + '</a> v' + d.version + '</li>').join('') + '</ul>' : WD.ui.empty('아직 없습니다.', 'audit')) +
        '<div class="row gap-s mt-s"><input data-rq placeholder="예) 간식비 집행 한도" style="flex:1"><button type="button" class="btn sm primary" data-rgo>' + I('search', 'xs') + ' 조항 찾기</button></div><div data-rres class="mt-s"></div>' });
      const w = m.el;
      w.querySelector('[data-rgo]').addEventListener('click', () => { const h = D.askRegulation(w.querySelector('[data-rq]').value, { k: 5 }); w.querySelector('[data-rres]').innerHTML = h.length ? h.map((c) => '<div class="dai-reg"><b>' + esc(c.title) + ' › ' + esc(c.head) + '</b> <small class="muted">유사도 ' + c.score + '</small><p class="pre tiny">' + esc(c.text) + '</p></div>').join('') : '<p class="tiny muted">관련 조항이 없습니다.</p>'; });
    }
    async function openSelfTest() {
      const m = WD.ui.modal({ title: '자가 진단 (검증 규칙 회귀 테스트)', size: 'lg', hideOk: true, cancelText: '닫기', body: '<div data-st>' + I('refresh', 'spin') + ' 실행 중…</div>' });
      const r = await D.selfTest();
      m.el.querySelector('[data-st]').innerHTML = '<p><b>' + r.passed + ' / ' + r.total + '</b> 통과 ' + (r.passed === r.total ? '<span class="tag ok">정상</span>' : '<span class="tag danger">확인 필요</span>') + '</p><table class="tbl"><tbody>' + r.tests.map((t) => '<tr><td>' + (t.pass ? '<span class="tag ok">통과</span>' : '<span class="tag danger">실패</span>') + '</td><td>' + esc(t.name) + '</td><td class="tiny muted">' + esc(t.pass ? '' : t.detail) + '</td></tr>').join('') + '</tbody></table><p class="tiny muted">규칙·프롬프트를 바꾼 뒤 이 진단을 다시 돌려 기존 검증이 깨지지 않았는지 확인하세요.</p>';
    }
    if (query.panel === 'deadline') setTimeout(openDeadlines, 50);

    /* ---------- 결과 카드 ---------- */
    async function renderResult(job, pl) {
      const r = pl.result; const iss = pl.issues || [];
      const nH = iss.filter((i) => i.sev === 'high').length, nM = iss.filter((i) => i.sev === 'mid').length;
      const target = job.targetDocId ? WD.doc(job.targetDocId) : null;
      const st = D.JOB_STATUS[job.status] || [job.status, 'tag'];
      const canDo = D.canDecide(job);
      const isFileEdit = job.intent === 'EDIT' && ['file', 'hwp'].includes(job.targetKind);
      const applyLabel = job.intent === 'REVIEW' ? '검토 완료 처리' : job.intent === 'CREATE' || isFileEdit ? '승인 · 문서함에 새 문서로 등록' : `승인 · 새 버전 v${(target?.version || job.baseVersion) + 1}로 적용 (원본 v${job.baseVersion} 보존)`;
      const scoreCls = job.score >= 85 ? 'ok' : job.score >= 65 ? 'warn' : 'danger';
      const diffCount = pl.diff ? pl.diff.total : 0;
      resEl.innerHTML = `<div class="card dai-res">
        <div class="dai-res-head">
          <div class="row gap-s wrap center">
            <span class="dai-intent i-${job.intent}">${D.INTENT_LABEL[job.intent]}</span>
            <b class="dai-res-title">${esc(r?.title || job.targetTitle || '검토 리포트')}</b>
            ${target ? `<a class="tiny" href="#/doc/${target.id}">${I('link', 'xs')} 원본 열기 (v${job.baseVersion})</a>` : ''}
            ${(job.extraTargets || []).map((t) => `<a class="tiny" href="#/doc/${t.id}">+ ${esc(t.title)}</a>`).join('')}
            <span class="${st[1]}">${st[0]}</span>
          </div>
          <div class="dai-score s-${scoreCls}" title="코드 검증 + AI 검토 평균"><b>${job.score}</b><small>검토 점수</small></div>
        </div>
        <p class="tiny muted mb-s">"${esc(job.prompt)}" · ${esc(job.docType || '유형 자동')} · ${esc(job.engine)} · ${WD.fmtDT(job.at)} ${esc(job.actorName || '')}</p>
        <div class="tabs" role="tablist">
          ${job.intent !== 'REVIEW' ? `<button type="button" class="tab active" data-rt="pv">${I('eye', 'xs')} 결과 미리보기</button>` : ''}
          ${pl.diff ? `<button type="button" class="tab" data-rt="df">${I('flow', 'xs')} 변경점 <em>${diffCount}</em></button>` : ''}
          <button type="button" class="tab ${job.intent === 'REVIEW' ? 'active' : ''}" data-rt="rv">${I('audit', 'xs')} 검토 리포트 <em class="${nH ? 'danger' : ''}">${iss.length}</em></button>
          <button type="button" class="tab" data-rt="lg">${I('list', 'xs')} 작업 로그</button>
        </div>
        <div class="dai-pane ${job.intent !== 'REVIEW' ? '' : 'hidden'}" data-rp="pv"><div class="dai-preview" data-pv>${WD.ui.empty('불러오는 중…', 'doc')}</div></div>
        <div class="dai-pane hidden" data-rp="df">${diffHTML(pl.diff)}</div>
        <div class="dai-pane ${job.intent === 'REVIEW' ? '' : 'hidden'}" data-rp="rv">${reviewHTML(pl, nH, nM)}</div>
        <div class="dai-pane hidden" data-rp="lg">${logHTML(job, pl)}</div>
        ${r?.changes?.length || r?.checks?.length ? `<div class="dai-notes">${r.changes?.length ? `<div><b>${I('check', 'xs')} AI가 바꾼 내용</b><ul>${r.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>` : ''}${r.checks?.length ? `<div><b>${I('alert', 'xs')} 사람이 확인할 점</b><ul>${r.checks.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>` : ''}</div>` : ''}
        <div class="dai-actions">
          ${canDo ? `${(job.intent === 'CREATE' || isFileEdit) ? `<select class="sm" data-apply-folder>${writable.map((f) => `<option value="${f.id}" ${f.id === job.folderId ? 'selected' : ''}>${esc(WD.folderPath(f.id))}</option>`).join('')}</select>` : ''}
            <button type="button" class="btn ${nH ? 'warn' : 'success'}" data-apply>${I('check')} ${applyLabel}</button>
            <button type="button" class="btn ghost" data-reject>${I('x')} 반려·폐기</button>
            <button type="button" class="btn ghost" data-chain-here title="승인 전에 한 줄 더 적어 다듬기">${I('refresh', 'xs')} 이어서 수정</button>` : job.resultDocId ? `<a class="btn ghost" href="#/doc/${job.resultDocId}">${I('doc')} 적용된 문서 열기</a>${WD.fmtx ? WD.fmtx.barHTML(job.resultDocId, { compact: true }) : ''}` : ''}
          ${job.status === 'APPLIED' && job.intent === 'EDIT' && job.resultVersion && (isTop || job.actorId === u.id || job.decidedBy === u.id) ? `<button type="button" class="btn ghost" data-revert>${I('history', 'xs')} 되돌리기 (v${job.resultVersion - 1} 내용 복원)</button>` : ''}
          ${job.status === 'SUPERSEDED' && job.supersededBy ? `<button type="button" class="btn ghost" data-open-next="${job.supersededBy}">최신 수정본 열기</button>` : ''}
          ${job.chainDepth ? `<span class="tiny muted">이어서 수정 ${job.chainDepth}차</span>` : ''}
          ${nH && canDo ? `<span class="tiny t-danger">위험 ${nH}건이 있습니다. 확인 후 적용하세요.</span>` : ''}
        </div>
        ${D.rate ? `<div class="dai-rate" data-rate-bar>${rateHTML(job)}</div>` : ''}
      </div>`;
      // 탭
      resEl.querySelectorAll('[data-rt]').forEach((b) => b.addEventListener('click', () => {
        resEl.querySelectorAll('[data-rt]').forEach((x) => x.classList.toggle('active', x === b));
        resEl.querySelectorAll('[data-rp]').forEach((p) => p.classList.toggle('hidden', p.dataset.rp !== b.dataset.rt));
      }));
      resEl.querySelector('[data-only-chg]')?.addEventListener('change', (ev) => resEl.querySelector('.dai-diff')?.classList.toggle('only-chg', ev.target.checked));
      // 미리보기
      const pv = resEl.querySelector('[data-pv]');
      if (pv && r) {
        if (r.kind === 'sheet') { await WD.editors.sheet.ensure(); pv.innerHTML = r.sheet.map((x, i) => `${r.sheet.length > 1 ? `<h4>${esc(x.name || 'Sheet' + (i + 1))}</h4>` : ''}${WD.editors.sheet.toHtml([x])}`).join(''); markCells(pv, r.cellChanges); }
        else pv.innerHTML = `<div class="ql-snow"><div class="ql-editor dai-doc">${D.sanitizeHtml(r.html)}</div></div>`;
      }
      resEl.querySelector('[data-apply]')?.addEventListener('click', async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        const folderId = resEl.querySelector('[data-apply-folder]')?.value || null;
        const go = async (force) => {
          const out = await D.applyJob(job.id, { folderId, force });
          WD.ui.toast(`${job.intent === 'REVIEW' ? '검토 완료로 기록했습니다.' : '승인·적용했습니다'} (${out.note})`);
          renderJobs();
          const nj = (WD.db.aiJobs || []).find((x) => x.id === job.id); renderResult(nj, pl);
          if (out.docId && job.intent !== 'REVIEW' && await WD.ui.confirm?.('적용 완료', `${out.note}\n문서를 열어 볼까요?`, { okText: '문서 열기' })) WD.app.go(`#/doc/${out.docId}`);
        };
        try { await go(false); }
        catch (err) {
          if (err.code === 'STALE' && await WD.ui.confirm?.('원본이 바뀌었습니다', err.message, { danger: true, okText: '그래도 적용' })) { try { await go(true); } catch (e2) { WD.ui.toast(e2.message, 'error'); } }
          else if (err.code !== 'STALE') WD.ui.toast(err.message, 'error');
        } finally { b.disabled = false; }
      });
      const bindRate = () => resEl.querySelectorAll('[data-rate]').forEach((b) => b.addEventListener('click', async () => {
        const v = +b.dataset.rate; let note = '';
        if (v < 0 && WD.ui.prompt) { note = await WD.ui.prompt('아쉬운 점', '무엇이 아쉬웠나요? (선택 · 4자 이상이면 교정 노트 후보로 저장)', { placeholder: '예) 문장이 너무 딱딱함 / 표 대신 문단으로', textarea: true }); if (note === null || note === false) return; }
        try { D.rate(job.id, { value: v, note: typeof note === 'string' ? note : '' }); resEl.querySelector('[data-rate-bar]').innerHTML = rateHTML(job); bindRate(); WD.ui.toast(v > 0 ? '좋아요로 기록했습니다. 승인되면 다음 작성 때 참고 사례가 됩니다.' : '기록했습니다. 학습 데이터에서 제외되고 교정 노트 후보가 됩니다.'); }
        catch (err) { WD.ui.toast(err.message, 'error'); }
      }));
      bindRate();
      resEl.querySelector('[data-chain-here]')?.addEventListener('click', () => { parent = job.id; drawCtx(); form.prompt.focus(); form.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
      resEl.querySelector('[data-open-next]')?.addEventListener('click', (ev) => openJob(ev.currentTarget.dataset.openNext));
      resEl.querySelector('[data-revert]')?.addEventListener('click', async () => {
        if (WD.ui.confirm && !(await WD.ui.confirm('AI 수정 되돌리기', `v${job.resultVersion - 1} 내용을 새 버전으로 다시 저장합니다. 기존 이력은 지워지지 않습니다.`, { okText: '되돌리기' }))) return;
        try { const r = D.revertJob(job.id); WD.ui.toast(`되돌렸습니다 (현재 v${r.version})`); renderJobs(); renderResult((WD.db.aiJobs || []).find((x) => x.id === job.id), pl); } catch (err) { WD.ui.toast(err.message, 'error'); }
      });
      resEl.querySelector('[data-reject]')?.addEventListener('click', async () => {
        const reason = WD.ui.prompt ? await WD.ui.prompt('반려 사유', '반려·폐기 사유 (선택)', { placeholder: '예) 수치가 원자료와 다름', textarea: true }) : '';
        if (reason === null || reason === false) return;
        try { D.rejectJob(job.id, typeof reason === 'string' ? reason : ''); WD.ui.toast('반려했습니다. 원본은 그대로입니다.' + (typeof reason === 'string' && reason.trim().length >= 4 ? ' 사유는 교정 노트에 기록되어 다음 작성에 반영됩니다.' : '')); renderJobs(); renderResult((WD.db.aiJobs || []).find((x) => x.id === job.id), pl); }
        catch (err) { WD.ui.toast(err.message, 'error'); }
      });
    }
    function rateHTML(job) {
      const r = D.myRating ? D.myRating(job.id) : null;
      return '<span class="tiny muted">이 결과 평가 (AI 학습에 쓰임)</span>' +
        '<button type="button" class="btn sm ' + (r?.value > 0 ? 'success' : 'ghost') + '" data-rate="1">' + I('check', 'xs') + ' 좋아요</button>' +
        '<button type="button" class="btn sm ' + (r?.value < 0 ? 'warn' : 'ghost') + '" data-rate="-1">' + I('x', 'xs') + ' 아쉬워요</button>' +
        (r?.note ? '<span class="tiny muted">"' + esc(r.note) + '"</span>' : '');
    }
    function markCells(host, changes) {
      const tbl = host.querySelector('table'); if (!tbl || !changes) return;
      changes.forEach((c) => { const m = /^([A-Z]+)(\d+)$/.exec(c.cell); if (!m) return; let col = 0; for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64; const tr = tbl.querySelectorAll('tbody tr')[+m[2] - 1]; const td = tr?.children[col]; if (td) { td.classList.add('dai-cell-chg'); td.title = `이전: ${c.before || '(빈칸)'}`; } });
    }
    function diffHTML(df) {
      if (!df) return WD.ui.empty('변경점이 없습니다.', 'flow');
      if (df.cells) return `<table class="tbl dai-celltbl"><thead><tr><th>셀</th><th>이전</th><th>이후</th></tr></thead><tbody>${df.cells.map((c) => `<tr><td><b>${esc(c.sheet)}!${esc(c.cell)}</b></td><td><del>${esc(c.before || '(빈칸)')}</del></td><td><ins>${esc(c.after)}</ins></td></tr>`).join('')}</tbody></table>`;
      return `<div class="row gap-s wrap mb-s"><span class="tag">수정 ${df.changed}</span><span class="tag ok">추가 ${df.added}</span><span class="tag danger">삭제 ${df.removed}</span>${df.numChanges?.length ? `<span class="tag warn">숫자 변경 ${df.numChanges.length}</span>` : ''}<label class="chk tiny"><input type="checkbox" data-only-chg checked> 바뀐 문단만 보기</label></div>
        ${df.numChanges?.length ? `<div class="alert alert-warn slim">${I('alert')}<span><b>숫자 변경:</b> ${df.numChanges.slice(0, 20).map(esc).join(' · ')}</span></div>` : ''}
        <div class="dai-diff only-chg">${df.rows.map((r) => `<p class="d-${r.t}">${r.html}</p>`).join('')}</div>`;
    }
    function reviewHTML(pl, nH, nM) {
      const iss = pl.issues || [];
      const nL = iss.length - nH - nM;
      return `<div class="dai-rv-sum"><span class="tag danger">위험 ${nH}</span><span class="tag warn">주의 ${nM}</span><span class="tag">참고 ${nL}</span><span class="tiny muted">코드 검증 ${iss.filter((i) => i.code).length}건 · AI 검토 ${iss.filter((i) => i.ai).length}건</span></div>
        ${pl.aiSummary ? `<p class="dai-ai-sum">${I('sparkles', 'xs')} ${esc(pl.aiSummary)}</p>` : ''}
        ${iss.length ? `<table class="tbl dai-issues"><thead><tr><th>수준</th><th>분류</th><th>내용</th><th>고칠 방법</th><th>근거</th></tr></thead><tbody>${iss.map((i) => `<tr class="sev-${i.sev}"><td><span class="tag ${SEV[i.sev][1]}">${SEV[i.sev][0]}</span></td><td>${esc(i.cat)}</td><td>${esc(i.msg)}</td><td>${esc(i.fix || '')}</td><td class="tiny muted">${i.code ? '코드 검증' : 'AI'}</td></tr>`).join('')}</tbody></table>` : `<div class="alert alert-info slim">${I('check')}<span>발견된 문제가 없습니다.</span></div>`}`;
    }
    function logHTML(job, pl) {
      const rt = pl.route || {};
      const uu = job.usage || {};
      return `<dl class="kv">
        <dt>의도 판별</dt><dd>${esc(D.INTENT_LABEL[job.intent])} (${rt.via === 'ai' ? 'Haiku AI 분류' : '규칙 분류'})</dd>
        <dt>대상 연결</dt><dd>${(rt.targets || []).map((t) => `${esc(t.title)} <span class="tiny muted">${esc(t.via)}</span>`).join('<br>') || (job.targetKind === 'file' ? esc(job.targetTitle) + ' (첨부)' : '새 문서')}</dd>
        <dt>표준 양식·사례</dt><dd>${rt.template ? `양식: ${esc(rt.template.title)}<br>` : ''}${(rt.refs || []).map((r) => `${esc(r.title)} <span class="tiny muted">유사도 ${r.score}</span>`).join('<br>') || '-'}</dd>
        <dt>원문 파싱</dt><dd>${(pl.sources || []).map((s) => `${esc(s.label)} · ${esc(s.via)}`).join('<br>') || '-'}</dd>
        <dt>AI 호출</dt><dd>${(pl.calls || []).map((c) => `${esc(c.step)} · <b>${esc(c.model)}</b> <span class="tiny muted">${esc(D.TIER_LABEL[c.tier] || c.tier)} · ${(c.ms / 1000).toFixed(1)}초${c.usage ? ` · 입력 ${c.usage.input_tokens || 0} / 출력 ${c.usage.output_tokens || 0}${c.usage.cache_read_input_tokens ? ` / 캐시 적중 ${c.usage.cache_read_input_tokens}` : ''} 토큰` : ''}</span>`).join('<br>') || '-'}</dd>
        <dt>비용(추정)</dt><dd>${uu.in || uu.out ? `약 $${uu.usd.toFixed(4)} · 캐시 적중 ${uu.cacheRead.toLocaleString()} 토큰` : '내장 엔진 (토큰 정보 없음)'}</dd>
        <dt>실제 데이터·규정</dt><dd>${job.usedData ? '시스템 실제 데이터 연결' : '연결 없음'} · ${job.usedRegs ? '근거 규정 인용' : '규정 근거 없음'}${pl.dataCtx ? `<details><summary class="tiny">AI에 넘긴 데이터 보기</summary><pre class="tiny pre">${esc(pl.dataCtx)}</pre></details>` : ''}${pl.regCtx ? `<details><summary class="tiny">AI에 넘긴 규정 조항 보기</summary><pre class="tiny pre">${esc(pl.regCtx)}</pre></details>` : ''}</dd>
        <dt>개인정보</dt><dd>${job.masked ? '주민번호·카드번호 마스킹 후 전송' : '마스킹 안 함'}</dd>
        <dt>상태</dt><dd>${esc((D.JOB_STATUS[job.status] || [job.status])[0])}${job.decidedAt ? ` · ${esc(WD.userName(job.decidedBy))} ${WD.fmtDT(job.decidedAt)} · ${esc(job.decisionNote || '')}` : ''}</dd>
      </dl>`;
    }

    /* ---------- 작업 이력 ---------- */
    const jobsEl = $('[data-dai-jobs]');
    function renderJobs() {
      const f = $('[data-dai-jf]').value;
      const list = D.jobs().filter((j) => !f || j.status === f).slice(0, 40);
      jobsEl.innerHTML = list.length ? `<table class="tbl dai-jobtbl"><thead><tr><th>시각</th><th>작업자</th><th>종류</th><th>요청</th><th>대상</th><th>점수</th><th>상태</th><th></th></tr></thead><tbody>${list.map((j) => {
        const st = D.JOB_STATUS[j.status] || [j.status, 'tag'];
        return `<tr><td class="nowrap tiny">${WD.fmtDT(j.at)}</td><td class="nowrap">${esc(j.actorName || WD.userName(j.actorId))}</td><td><span class="dai-intent i-${j.intent}">${D.INTENT_LABEL[j.intent]}</span></td><td class="dai-jp">${esc(j.prompt)}</td><td class="tiny">${esc(j.targetTitle || j.title || '-')}</td><td><b class="${j.high ? 't-danger' : ''}">${j.score}</b>${j.high ? `<small class="t-danger"> 위험${j.high}</small>` : ''}</td><td><span class="${st[1]}">${st[0]}</span></td><td><button type="button" class="btn sm ghost" data-open-job="${j.id}">열기</button></td></tr>`;
      }).join('')}</tbody></table>` : WD.ui.empty(f ? '검토를 기다리는 AI 작업이 없습니다.' : '아직 AI 작업 이력이 없습니다.', 'history');
      jobsEl.querySelectorAll('[data-open-job]').forEach((b) => b.addEventListener('click', async () => {
        const j = (WD.db.aiJobs || []).find((x) => x.id === b.dataset.openJob);
        try { const pl = await D.loadPayload(j); resetSteps(); renderResult(j, pl); resEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (err) { WD.ui.toast(err.message, 'error'); }
      }));
    }
    $('[data-dai-jf]').addEventListener('change', renderJobs);
    $('[data-dai-jr]').addEventListener('click', () => { WD.load(); renderJobs(); });
    renderJobs();
    if (query.job) { const j = (WD.db.aiJobs || []).find((x) => x.id === query.job); if (j) D.loadPayload(j).then((pl) => renderResult(j, pl)).catch(() => {}); }
  };

  /* ---------- 엔진·양식 설정 (대표·관리자) ---------- */
  function openSettings(onSaved) {
    const D = WD.docai;
    const p = D.profile(); const e = D.getEngine();
    const local = (() => { try { return JSON.parse(sessionStorage.getItem('wd_docai_cfg') || localStorage.getItem('wd_docai_cfg') || '{}'); } catch (x) { return {}; } })();
    const m = WD.ui.modal({
      title: '한 줄 문서 AI · 엔진과 조합 표준 설정', size: 'lg', okText: '저장',
      body: `
        <div class="tabs mb-s"><button type="button" class="tab active" data-st="eng">AI 엔진 (Claude · Upstage)</button><button type="button" class="tab" data-st="org">조합 표준 양식·규정</button><button type="button" class="tab" data-st="les">교정 노트·사용 한도</button></div>
        <div data-sp="eng">
          <div class="alert alert-info slim">${I('lock')}<span><b>권장: Cloudflare Worker 프록시</b> — API 키는 Worker Secret(ANTHROPIC_API_KEY, UPSTAGE_API_KEY)에만 두고, 여기에는 주소만 넣습니다. 코드: <code>workers/docai-proxy.js</code></span></div>
          <label class="fld"><span>DocAI 프록시 주소 (모든 직원 공통 · 키 아님)</span><input data-proxy value="${esc(p.engine?.proxyUrl || '')}" placeholder="https://wooridoori-docai.xxxx.workers.dev"></label>
          <div class="grid2">
            <label class="fld"><span>light · 분류·라우팅 (Haiku)</span><input data-m="light" value="${esc(e.models.light)}"></label>
            <label class="fld"><span>main · 작성·수정·검토 (Sonnet)</span><input data-m="main" value="${esc(e.models.main)}"></label>
            <label class="fld"><span>heavy · 교차검토·고난도 (Opus)</span><input data-m="heavy" value="${esc(e.models.heavy)}"></label>
            <label class="fld"><span>영수증 인식</span><select data-clova><option value="0" ${!p.engine?.clova ? 'selected' : ''}>AI 비전 (Claude·Gemini)</option><option value="1" ${p.engine?.clova ? 'selected' : ''}>CLOVA OCR 우선 (프록시에 CLOVA 키 필요)</option></select></label>
            <label class="fld"><span>문서 파싱</span><select data-upstage><option value="1" ${p.engine?.upstage !== false ? 'selected' : ''}>프록시에 Upstage 키가 있으면 사용</option><option value="0" ${p.engine?.upstage === false ? 'selected' : ''}>브라우저 파싱만 (PDF.js·SheetJS·mammoth)</option></select></label>
          </div>
          <details class="mt-s"><summary class="tiny"><b>테스트용: 이 브라우저에만 Claude API 키 직접 입력</b> (운영 비권장)</summary>
            <div class="alert alert-warn slim mt-s">${I('alert')}<span>브라우저에 키를 두면 이 PC를 쓰는 사람이 키를 볼 수 있습니다. 시험용으로만 쓰고 운영은 프록시로 전환하세요.</span></div>
            <div class="grid2"><label class="fld"><span>Claude API 키</span><input type="password" data-key value="${esc(local.apiKey || '')}" placeholder="sk-ant-..." autocomplete="off"></label>
            <label class="fld"><span>보관</span><select data-persist><option value="session">이 탭에서만</option><option value="local" ${e.persist === 'local' ? 'selected' : ''}>이 브라우저에 저장</option></select></label></div>
          </details>
          <div class="row gap-s wrap mt-s"><button type="button" class="btn sm ghost" data-test>${I('sparkles', 'xs')} 연결 테스트</button><span class="tiny muted" data-tstat>현재: ${esc(D.engineLabel(e))}</span></div>
        </div>
        <div data-sp="org" class="hidden">
          <div class="grid2">
            <label class="fld"><span>공식 기관명</span><input data-org value="${esc(p.orgName)}"></label>
            <label class="fld"><span>약칭</span><input data-short value="${esc(p.orgShort)}"></label>
          </div>
          <label class="fld"><span>사용 금지 기관명 표기 (쉼표로 구분)</span><input data-wrong value="${esc((p.wrongNames || []).join(', '))}"></label>
          <label class="fld"><span>사업 유형 (쉼표로 구분)</span><input data-biz value="${esc((p.businessTypes || []).join(', '))}"></label>
          <label class="fld"><span>문체·표기 규칙 (한 줄에 하나)</span><textarea rows="6" data-style>${esc((p.style || []).join('\n'))}</textarea></label>
          <label class="fld"><span>문서 유형별 필수 항목 (형식: 유형: 항목1, 항목2 …)</span><textarea rows="8" data-types>${esc(Object.entries(p.docTypes || {}).map(([k, v]) => `${k}: ${v.join(', ')}`).join('\n'))}</textarea></label>
          <p class="tiny muted">이 규정은 모든 AI 요청 앞부분에 고정으로 붙어 Prompt Caching 대상이 됩니다(반복 비용·지연 절감). 코드 검증(필수 항목 누락·기관명 표기)도 이 값을 그대로 씁니다.</p>
        <div data-sp="les" class="hidden">
          <p class="tiny muted">반려 사유와 "이어서 수정" 요청이 교정 노트로 쌓입니다. <b>켜진 항목</b>은 모든 AI 요청의 조합 규정 블록에 "반복 금지"로 붙습니다(최대 20개). 후속 수정 요청은 기본 꺼짐으로 쌓이니, 반복되는 것만 켜세요.</p>
          <div data-les-list></div>
          <div class="row gap-s mt-s"><input data-les-new placeholder="예) 결과보고서 인원은 실인원과 연인원을 구분해 적는다" style="flex:1"><button type="button" class="btn sm" data-les-add>${I('plus', 'xs')} 추가</button></div>
          <h4 class="mt">하루 사용 한도 (0 = 무제한)</h4>
          <div class="grid2"><label class="fld"><span>직원</span><input type="number" min="0" data-lim="staff" value="${p.limits.staff}"></label><label class="fld"><span>실장·팀장</span><input type="number" min="0" data-lim="manager" value="${p.limits.manager}"></label><label class="fld"><span>대표·관리자</span><input type="number" min="0" data-lim="top" value="${p.limits.top}"></label></div>
        </div>`,
      onOk: (w) => {
        const types = {};
        w.querySelector('[data-types]').value.split('\n').forEach((ln) => { const i = ln.indexOf(':'); if (i > 0) { const k = ln.slice(0, i).trim(); const v = ln.slice(i + 1).split(',').map((x) => x.trim()).filter(Boolean); if (k && v.length) types[k] = v; } });
        const splitC = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
        D.saveProfile({
          orgName: w.querySelector('[data-org]').value.trim() || p.orgName, orgShort: w.querySelector('[data-short]').value.trim(),
          wrongNames: splitC(w.querySelector('[data-wrong]').value), businessTypes: splitC(w.querySelector('[data-biz]').value),
          style: w.querySelector('[data-style]').value.split('\n').map((x) => x.trim()).filter(Boolean),
          docTypes: Object.keys(types).length ? types : p.docTypes,
          limits: { staff: Math.max(0, +w.querySelector('[data-lim=staff]').value || 0), manager: Math.max(0, +w.querySelector('[data-lim=manager]').value || 0), top: Math.max(0, +w.querySelector('[data-lim=top]').value || 0) },
          engine: { clova: w.querySelector('[data-clova]').value === '1', proxyUrl: w.querySelector('[data-proxy]').value.trim().replace(/\/+$/, ''), upstage: w.querySelector('[data-upstage]').value === '1', models: { light: w.querySelector('[data-m=light]').value.trim(), main: w.querySelector('[data-m=main]').value.trim(), heavy: w.querySelector('[data-m=heavy]').value.trim() } },
        });
        D.saveLocalEngine({ apiKey: w.querySelector('[data-key]').value, persist: w.querySelector('[data-persist]').value });
        WD.ui.toast('한 줄 문서 AI 설정을 저장했습니다.');
        onSaved && onSaved();
      },
    });
    const el = m.el;
    el.querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', () => { el.querySelectorAll('[data-st]').forEach((x) => x.classList.toggle('active', x === b)); el.querySelectorAll('[data-sp]').forEach((p2) => p2.classList.toggle('hidden', p2.dataset.sp !== b.dataset.st)); }));
    const drawLes = () => {
      const ls = WD.db.docaiLessons || [];
      el.querySelector('[data-les-list]').innerHTML = ls.length ? `<table class="tbl"><thead><tr><th>적용</th><th>교정 내용</th><th>출처</th><th></th></tr></thead><tbody>${ls.slice(0, 60).map((l) => `<tr><td><input type="checkbox" data-les-on="${l.id}" ${l.active ? 'checked' : ''}></td><td>${l.docType ? `<span class="tag">${esc(l.docType)}</span> ` : ''}${esc(l.text)}</td><td class="tiny muted">${esc(l.source)} · ${WD.fmtDT(l.at)}</td><td><button type="button" class="btn sm ghost" data-les-del="${l.id}">${I('trash', 'xs')}</button></td></tr>`).join('')}</tbody></table>` : WD.ui.empty('아직 교정 노트가 없습니다.', 'audit');
      el.querySelectorAll('[data-les-on]').forEach((c) => c.addEventListener('change', () => { WD.tx((db) => { const l = (db.docaiLessons || []).find((x) => x.id === c.dataset.lesOn); if (l) l.active = c.checked; }); }));
      el.querySelectorAll('[data-les-del]').forEach((b) => b.addEventListener('click', () => { WD.tx((db) => { db.docaiLessons = (db.docaiLessons || []).filter((x) => x.id !== b.dataset.lesDel); }); drawLes(); }));
    };
    drawLes();
    el.querySelector('[data-les-add]').addEventListener('click', () => { const t = el.querySelector('[data-les-new]').value.trim(); if (t.length < 3) return; D.addLesson({ text: t, source: '직접 입력', active: true }); el.querySelector('[data-les-new]').value = ''; drawLes(); });
    el.querySelector('[data-test]').addEventListener('click', async (ev) => {
      const b = ev.currentTarget; const stat = el.querySelector('[data-tstat]'); b.disabled = true; stat.textContent = '확인 중…';
      const prevEnv = window.WD_DOCAI_CONFIG;
      try {
        window.WD_DOCAI_CONFIG = { proxyUrl: el.querySelector('[data-proxy]').value.trim(), apiKey: el.querySelector('[data-key]').value.trim(), models: { light: el.querySelector('[data-m=light]').value.trim() } };
        const r = await D.llm({ tier: 'light', prompt: '연결 확인입니다. OK 한 단어만 답하세요.', maxTokens: 20 });
        let extra = '';
        if (D.getEngine().mode === 'proxy') { try { const h = await D.health(); extra = h ? ` · Upstage ${h.upstage ? '사용 가능' : '키 없음'}` : ''; } catch (x) { /* optional */ } }
        stat.textContent = `성공: ${r.model} (${r.engine}) ${(r.ms / 1000).toFixed(1)}초${extra}`;
      } catch (err) { stat.textContent = `실패: ${err.message}`; }
      finally { window.WD_DOCAI_CONFIG = prevEnv; b.disabled = false; }
    });
  }
  WD.docaiSettings = openSettings;
})();
