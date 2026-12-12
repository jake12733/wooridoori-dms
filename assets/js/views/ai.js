/* =========================================================================
 * 우리두리 자체 AI 워크스페이스 (#/ai)
 *  1) AI 채팅 (OpenAI 스타일 답변 + 깊은 사고 Thinking 모드 + 사내 데이터 참조)
 *  2) 자동 문서 제작 시스템 (생성 즉시 통합 문서함 등록)
 *  3) 인스타 · 네이버 블로그 글 자동 작성 및 웹훅/원클릭 업로드
 * ========================================================================= */
(function () {
  const WD = window.WD;
  const V = (WD.views = WD.views || {});
  const I = (n, c) => WD.icon(n, c);
  const esc = WD.esc;

  const copyText = async (txt) => {
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(txt); return; } catch (e) { /* fallback below */ }
    }
    const ta = document.createElement('textarea');
    ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  };

  const formatMdLight = (txt) => {
    const safe = esc(txt || '');
    return safe
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\n/g, '<br>');
  };

  V.ai = (el, params, query, u) => {
    const tab = ['chat', 'docai', 'autodoc', 'sns'].includes(query.tab) ? query.tab : 'chat';
    const chatKey = `wd_ai_chat_${u.id}`;
    const writable = WD.db.folders.filter((f) => WD.sec.folderAccess(f, u) === 'edit');
    const today = WD.ymd();
    const snsTop = WD.isTop(u); // 인스타 게시·예약은 대표·관리자만
    const tomorrowYmd = WD.ymd(new Date(Date.now() + 86400000));

    let messages = [];
    try { messages = JSON.parse(localStorage.getItem(chatKey) || '[]'); } catch (e) { messages = []; }
    const saveChat = () => {
      for (let keep = 30; keep >= 2; keep -= 6) {
        try { localStorage.setItem(chatKey, JSON.stringify(messages.slice(-keep))); return; } catch (e) { /* retry smaller */ }
      }
    };

    let autoDocResult = null;

    /* ---------- 파일로 받기: 모든 답변 → PDF·한글·워드·엑셀·구글시트·PPT·이미지·CSV·TXT·MD·HTML ---------- */
    const FX = () => WD.fmtx;
    const FP = () => WD.fmtxPlus;
    const FILE_FMTS = ['pdf', 'hwpx', 'docx', 'xlsx', 'gsheet', 'pptx', 'png', 'jpg', 'csv', 'txt', 'md', 'html'];
    const fmtLabel = (k) => (k === 'hwpx' || k === 'hwp' ? '한글(HWPX)' : FX()?.FORMATS?.[k]?.label || String(k).toUpperCase());
    const canFile = () => !!WD.sec?.canExport?.(WD.auth.currentRaw());
    const isFileMsg = (m) => !!(m && (m.fileOut || m.fileAsk || m.fileNeedApproval));
    const srcIdxFrom = (i) => { for (let k = Math.min(i, messages.length - 1); k >= 0; k--) { const m = messages[k]; if (m.role === 'model' && !isFileMsg(m) && (m.text || m.autoDoc || m.sns)) return k; } return -1; };
    const promptFor = (i) => { for (let k = i - 1; k >= 0; k--) if (messages[k].role === 'user') return messages[k].text; return ''; };
    const modelOf = (i) => {
      const m = messages[i]; const P = FP();
      const title = P.titleFromPrompt(promptFor(i));
      if (m.autoDoc?.html) return P.mdToModel('', { html: m.autoDoc.html, title: m.autoDoc.title });
      if (m.sns?.blog?.html) return P.mdToModel('', { html: m.sns.blog.html, title: m.sns.blog.title || title });
      return P.mdToModel(m.text, { title, styleKind: m.linkReport ? '보고서' : undefined });
    };
    const requestApproval = (i, fmt) => {
      const si = srcIdxFrom(i);
      if (si < 0 || !writable.length) { WD.ui.toast('저장할 답변이나 폴더가 없습니다.', 'error'); return; }
      const mdl = modelOf(si); const lab = fmtLabel(fmt || 'pdf');
      try { FX().consumeCmd?.(); } catch (e) { /* noop */ }
      const d = WD.wf.createDoc({ title: mdl.title, kind: 'doc', folderId: writable[0].id, content: mdl.html, docDate: WD.ymd(), memo: `AI 채팅 답변 · ${lab} 파일 요청`, tags: ['우리두리AI', '파일요청'], note: `우리두리 AI 채팅 → ${lab} 파일 요청 (대표·관리자 승인 후 문서 화면에서 내보내기)`, status: 'PENDING' });
      try { WD.auditTx('EXPORT_REQUEST', { type: 'document', id: d.id, name: d.title }, `${lab} 파일 요청 (AI 채팅, 승인 대기)`); } catch (e) { /* noop */ }
      WD.ui.toast('문서함에 저장하고 대표님께 승인 요청을 보냈습니다.', 'success');
      WD.app.go(`#/doc/${d.id}`);
    };
    /** i번째(또는 그 앞) 답변을 fmt 파일로. announce=true면 채팅에 결과 메시지 + [다시 받기] */
    const exportMsg = async (i, fmt, { announce = false } = {}) => {
      const si = srcIdxFrom(i);
      if (si < 0 || !FX()?.exportModel || !FP()) { WD.ui.toast('파일로 만들 답변이 없습니다.', 'error'); return null; }
      const lab = fmtLabel(fmt);
      if (!canFile()) {
        if (announce) { messages.push({ role: 'model', text: `${lab} 파일 내보내기는 대표·관리자만 할 수 있어요. 아래 [문서함에 저장 후 승인 요청]을 누르면 문서함에 저장되고 대표님께 결재 요청이 갑니다. 승인 뒤 문서 화면에서 ${lab}로 받을 수 있어요.`, fileNeedApproval: { fmt } }); saveChat(); renderChat(); }
        else WD.ui.toast('파일 내보내기는 대표·관리자 승인이 필요합니다. [문서함에 저장 후 승인 요청]을 이용하세요.', 'info');
        return null;
      }
      try { FX().consumeCmd?.(); } catch (e) { /* noop */ }
      const r = await FX().exportModel(modelOf(si), fmt, { source: 'ai-chat' });
      if (r?.ok) {
        const lab2 = fmtLabel(r.fmt || fmt);
        const msg = `${lab2} 파일을 만들었어요 (${r.name})${(r.fmt || fmt) === 'hwpx' ? '\n' + FX().HWP_NOTE : ''}${r.url ? '\n' + r.url : ''}`;
        if (announce) { messages.push({ role: 'model', text: msg, fileOut: { fmt: r.fmt || fmt, name: r.name }, model: '파일 만들기' }); saveChat(); renderChat(); }
        else WD.ui.toast(msg, 'success');
      }
      return r;
    };
    const fileMenuHTML = (idx, m) => {
      if (!WD.fmtx || !WD.fmtxPlus || m.role !== 'model') return '';
      if (m.fileOut) return canFile() ? `<button type="button" class="btn sm primary" data-file-again="${idx}">${I('download', 'xs')} 다시 받기</button>` : '';
      if (m.fileNeedApproval) return writable.length ? `<button type="button" class="btn sm primary" data-file-req="${idx}:${esc(m.fileNeedApproval.fmt)}">${I('save', 'xs')} 문서함에 저장 후 승인 요청</button>` : '';
      if (m.fileAsk) return '';
      if (!canFile()) return `<span class="tiny muted">파일로 받기: 대표·관리자 승인 필요</span>${writable.length ? `<button type="button" class="btn sm ghost" data-file-req="${idx}:pdf">${I('save', 'xs')} 문서함에 저장 후 승인 요청</button>` : ''}`;
      return `<details class="ai-file-menu" style="display:inline-block;vertical-align:top"><summary class="btn sm ghost" style="list-style:none;cursor:pointer">${I('download', 'xs')} 파일로 받기 ▾</summary><div class="row gap-s wrap" style="margin-top:6px;max-width:600px">${FILE_FMTS.map((k) => `<button type="button" class="btn sm ghost" data-file-fmt="${idx}:${k}"${k === 'hwpx' ? ` title="${esc(WD.fmtx.HWP_NOTE)}"` : ''}>${esc(fmtLabel(k))}</button>`).join('')}</div></details>`;
    };
    let snsResult = null;

    el.innerHTML = `<div class="page">
      <div class="page-head">
        <div>
          <h1>${I('sparkles')} 우리두리 AI</h1>
          <p class="muted">자체 사내 AI 비서 · 한 줄 문서 수정·작성·검토 · 자동 문서 제작 · 인스타/블로그 자동 작성 및 업로드</p>
        </div>
        <div class="row gap-s wrap">
          <span class="tag" data-ai-status>상태 확인 중</span>
          <button type="button" class="btn ghost" data-open-api>${I('cog')} API 설정</button>
          <button type="button" class="btn ghost" data-open-sns>${I('rocket')} SNS 연동 설정</button>
        </div>
      </div>

      <div class="alert alert-warn hidden" id="ai-setup-banner">
        ${I('alert')}
        <div style="flex:1"><b>Gemini API 연결이 필요합니다</b> — Google AI Studio 무료 API 키 또는 사내 프록시 URL을 1회만 등록하면 모든 기능을 바로 사용할 수 있습니다.</div>
        <button type="button" class="btn sm primary" data-open-api-banner>${I('cog')} 지금 연결하기</button>
      </div>

      <div class="tabs mb-s" role="tablist">
        <button type="button" class="tab ${tab === 'chat' ? 'active' : ''}" data-ai-tab="chat">${I('sparkles', 'xs')} AI 채팅 (답변 · 사고)</button>
        <button type="button" class="tab ${tab === 'docai' ? 'active' : ''}" data-ai-tab="docai">${I('pen', 'xs')} 한 줄 문서 AI <em>NEW</em></button>
        <button type="button" class="tab ${tab === 'autodoc' ? 'active' : ''}" data-ai-tab="autodoc">${I('doc', 'xs')} 자동 문서 제작</button>
        <button type="button" class="tab ${tab === 'sns' ? 'active' : ''}" data-ai-tab="sns">${I('megaphone', 'xs')} 인스타 · 블로그</button>
      </div>

      <!-- 1. AI 채팅 (답변 + 사고 모드) -->
      <section class="ai-panel ${tab === 'chat' ? '' : 'hidden'}" data-ai-pane="chat">
        <div class="card ai-chat-card">
          <div class="ai-chat-toolbar">
            <div class="row gap-s wrap">
              <label class="chk"><input type="checkbox" id="ai-thinking" checked> <b>깊은 사고 모드 (Thinking)</b></label>
              <label class="chk"><input type="checkbox" id="ai-ctx" checked> 사내 데이터 참조</label>
            </div>
            <button type="button" class="btn sm ghost" id="ai-chat-clear">${I('trash')} 새 대화</button>
          </div>
          <div class="ai-chat-log" id="ai-chat-log"></div>
          <div class="ai-quick-prompts">
            <button type="button" class="chip" data-qprompt="현재 열람 가능한 사내 문서와 최근 공지사항을 한눈에 정리해 줘.">사내 현황 요약</button>
            <button type="button" class="chip" data-qprompt="다음 달 방과후 교육 프로그램 운영 계획을 단계별로 기획해 줘.">프로그램 기획 (사고 모드)</button>
            <button type="button" class="chip" data-qprompt="학부모님께 보낼 동절기 수업 안내문 문구를 정중하게 작성해 줘.">안내문 초안</button>
            <button type="button" class="chip" data-qprompt="정산서 금액 합계·날짜·필수 항목 검토해 줘">정산서 검토 (한 줄 문서 AI)</button>
            <button type="button" class="chip" data-link-chip>링크 분석 문서화</button>
          </div>
          <div class="ai-attach-strip" id="ai-attach-strip" style="display:none;gap:6px;flex-wrap:wrap;margin:6px 0"></div>
          <form class="ai-composer" id="ai-chat-form">
            <button type="button" class="btn ghost" id="ai-attach-btn" title="칡처 이미지 첨부 (붙여넣기·끌어놓기도 됩니다)" aria-label="이미지 첨부">${I('image') || '🖼'} 이미지</button>
            <input type="file" id="ai-attach-input" accept="image/*" multiple hidden>
            <textarea id="ai-chat-input" rows="2" placeholder="질문이나 업무 지시를 입력하세요… 링크를 붙이면 분석해 보고서로 만들어 드려요. 캡처 이미지는 붙여넣기(Ctrl+V)·끌어놓기 (Shift+Enter 줄바꿈, Enter 전송)"></textarea>
            <button type="submit" class="btn primary" id="ai-chat-send">${I('send')} 전송</button>
          </form>
        </div>
      </section>

      <!-- 1-2. 한 줄 문서 AI (수정 · 신규 · 검토) — views/docai.js -->
      <section class="ai-panel ${tab === 'docai' ? '' : 'hidden'}" data-ai-pane="docai"><div id="docai-root"></div></section>

      <!-- 2. 자동 문서 제작 시스템 -->
      <section class="ai-panel ${tab === 'autodoc' ? '' : 'hidden'}" data-ai-pane="autodoc">
        <div class="grid2">
          <form class="card" id="ai-doc-form">
            <h3>${I('doc')} 문서 제작 조건</h3>
            <div class="grid2">
              <label class="fld"><span>문서 유형</span><select name="docType">
                <option>결과보고서</option><option>공문·안내문</option><option>회의록</option><option>사업계획서</option><option>기안서</option><option>가정통신문</option>
              </select></label>
              <label class="fld"><span>저장 분류</span><select name="folderId">${writable.map((f) => `<option value="${f.id}">${f.ceoOnly ? '🔒 ' : ''}${esc(f.name)}</option>`).join('')}</select></label>
              <label class="fld"><span>기준일</span><input type="date" name="docDate" value="${today}"></label>
              <label class="fld"><span>문체</span><select name="tone">
                <option>공식·실무형</option><option>친절한 안내형</option><option>간결한 보고형</option>
              </select></label>
            </div>
            <label class="fld"><span>제목 (비워두면 AI가 자동 생성)</span><input name="title" placeholder="예) 2026년 12월 방과후 프로그램 결과보고서"></label>
            <label class="fld"><span>수신 / 대상</span><input name="audience" placeholder="예) 내부 결재용, ○○초등학교 담당자, 학부모"></label>
            <label class="fld"><span>핵심 내용 / 메모 *</span><textarea name="keyPoints" rows="5" placeholder="포함할 주요 수치, 일정, 성과, 전달 사항을 자유롭게 적어 주세요."></textarea></label>
            <button type="submit" class="btn primary block lg" id="ai-doc-btn">${I('sparkles')} AI로 문서 자동 제작</button>
          </form>
          <div class="card" id="ai-doc-preview-card">
            <div class="card-head"><h3>${I('eye')} 생성된 문서 미리보기</h3></div>
            <div id="ai-doc-preview-body">${WD.ui.empty('왼쪽 조건을 입력하고 [AI로 문서 자동 제작]을 누르면 완성된 문서가 여기에 표시됩니다.', 'doc')}</div>
          </div>
        </div>
      </section>

      <!-- 3. 인스타 · 블로그: 어르신도 쓰는 쉬운 화면 (① 쓰기 → ② 딸깍 올리기) + 더 많은 기능(예약·일괄) -->
      <section class="ai-panel sns-simple ${tab === 'sns' ? '' : 'hidden'}" data-ai-pane="sns">
        <div class="card sns-easy mb-s">
          <div class="sns-step-head"><span class="sns-num">1</span><h2>무엇을 알리고 싶으세요?</h2>${snsTop ? `<button type="button" class="sns-conn" data-bot-tag>인스타 연결 확인 중…</button>` : ''}</div>
          <form id="ai-sns-form">
            <input name="topic" class="sns-kw" required autocomplete="off" placeholder="여기에 짧게 적어 주세요  예) 겨울방학 미술 특강 모집">
            <div class="sns-chips" aria-label="예시">
              ${['겨울방학 특강 모집', '행사 안내', '수업 모습 소개', '감사 인사', '신규 회원 모집'].map((c) => `<button type="button" class="sns-chip" data-chip="${c}">${c}</button>`).join('')}
            </div>
            <button type="submit" class="btn primary sns-big" id="ai-sns-btn">${I('sparkles')} 글 만들기</button>
            <details class="sns-opts"><summary>자세히 설정 (안 해도 됩니다)</summary>
              <div class="grid2 mt-s">
                <label class="fld"><span>어디에 올릴 글</span><select name="channel">
                  <option value="all">인스타 + 블로그</option>
                  <option value="instagram">인스타만</option>
                  <option value="blog">블로그만</option>
                </select></label>
                <label class="fld"><span>읽을 사람</span><input name="target" placeholder="예) 초등학생 학부모, 지역 주민"></label>
                <label class="fld"><span>꼭 들어갈 내용</span><input name="keyPoints" placeholder="날짜, 장소, 혜택 등"></label>
                <label class="fld"><span>문의 방법</span><input name="cta" placeholder="예) 전화 031-000-0000"></label>
                <label class="fld full"><span>말투</span><input name="tone" value="따뜻하고 신뢰감 있는 협동조합 톤"></label>
              </div>
            </details>
          </form>
        </div>
        <div id="ai-sns-result"></div>
        ${snsTop ? `
        <details class="card sns-adv" data-adv>
          <summary><b>${I('cog', 'xs')} 더 많은 기능</b><span class="tiny muted">예약해서 올리기 · 여러 개 한 번에 · 올린 기록 · 블로그 대기 목록</span></summary>
          <div class="card mb-s mt-s">
            <div class="card-head"><h3>${I('calendar')} 키워드 예약 자동 업로드</h3><span class="tiny muted">키워드만 넣어 두면 정해진 날짜·시각에 인스타에 자동으로 올라갑니다 (PC를 꺼도 됨)</span></div>
            <div class="grid2">
              <label class="fld full"><span>키워드 목록 (한 줄에 하나, 최대 14개)</span><textarea rows="4" data-b-kws placeholder="겨울방학 미술 특강 모집&#10;학부모 상담 주간 안내&#10;우리두리 연말 나눔 행사"></textarea></label>
              <label class="fld"><span>첫 업로드 날짜</span><input type="date" data-b-date value="${tomorrowYmd}"></label>
              <label class="fld"><span>업로드 시각</span><input type="time" data-b-time value="10:00"></label>
              <label class="fld"><span>간격</span><select data-b-every><option value="1">매일</option><option value="2">2일마다</option><option value="3">3일마다</option><option value="7" selected>매주 같은 요일</option></select></label>
              <label class="fld"><span>블로그 원고</span><select data-b-blog><option value="1" selected>같이 만들어 [블로그 발행 대기]에 저장</option><option value="0">인스타만</option></select></label>
            </div>
            <div class="row gap-s wrap center"><button type="button" class="btn primary" data-b-run>${I('calendar')} 한 번에 만들어 예약하기</button><span class="tiny muted" data-b-prog></span></div>
          </div>
          <div class="card mb-s">
            <div class="card-head"><h3>${I('clock')} 인스타 예약 · 올린 기록</h3><button type="button" class="btn sm ghost" data-q-refresh>${I('refresh', 'xs')} 새로고침</button></div>
            <div data-q-list><p class="muted tiny">불러오는 중…</p></div>
          </div>
          <div class="card">
            <div class="card-head"><h3>${I('doc')} 블로그 발행 대기</h3><span class="tiny muted">① 제목 복사 → ② 본문 복사 + 글쓰기 열기 → [발행]</span></div>
            <div data-bq-list></div>
          </div>
        </details>` : `<div class="alert alert-info slim">${I('info')}<span>인스타 올리기는 대표·관리자만 할 수 있습니다. 만든 글은 복사해서 쓰거나 문서함에 저장하세요.</span></div>`}
      </section>
    </div>`;

    const statusBadge = el.querySelector('[data-ai-status]');
    const setupBanner = el.querySelector('#ai-setup-banner');
    const refreshStatus = () => {
      const st = WD.gemini?.getStatus?.();
      if (!st) return;
      statusBadge.textContent = st.configured ? `연동됨 · ${st.mode === 'proxy' ? '프록시' : st.model}` : 'API 키 미설정';
      statusBadge.className = `tag ${st.configured ? 'ok' : 'lock'}`;
      setupBanner?.classList.toggle('hidden', !!st.configured);
    };
    refreshStatus();

    if (V.docaiPanel) { try { V.docaiPanel(el.querySelector('#docai-root'), query, u); } catch (e) { el.querySelector('#docai-root').innerHTML = `<div class="alert alert-danger">${I('alert')}<span>한 줄 문서 AI를 불러오지 못했습니다: ${esc(e.message)}</span></div>`; } }

    el.querySelector('[data-open-api]').addEventListener('click', () => WD.gemini.openSettingsModal(refreshStatus));
    el.querySelector('[data-open-api-banner]')?.addEventListener('click', () => WD.gemini.openSettingsModal(refreshStatus));
    el.querySelector('[data-open-sns]').addEventListener('click', () => WD.gemini.openSnsSettingsModal());

    // 탭 전환
    el.querySelectorAll('[data-ai-tab]').forEach((b) => b.addEventListener('click', () => {
      const t = b.dataset.aiTab;
      el.querySelectorAll('[data-ai-tab]').forEach((x) => x.classList.toggle('active', x === b));
      el.querySelectorAll('[data-ai-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.aiPane !== t));
    }));

    /* ---------------- 1. AI 채팅 로직 ---------------- */
    const logEl = el.querySelector('#ai-chat-log');
    const chatInput = el.querySelector('#ai-chat-input');
    const sendBtn = el.querySelector('#ai-chat-send');

    const renderChat = () => {
      if (!messages.length) {
        logEl.innerHTML = `<div class="ai-empty-chat">${I('sparkles')}<b>우리두리 AI에게 무엇이든 물어보세요</b><p class="muted tiny">사내 문서·공지·계약·일정 질문부터 깊은 사고가 필요한 기획, 문서 초안 작성까지 바로 도와드립니다.</p></div>`;
        return;
      }
      logEl.innerHTML = messages.map((m, idx) => `
        <div class="ai-msg ${m.role === 'user' ? 'user' : 'bot'}">
          <div class="ai-msg-meta"><b>${m.role === 'user' ? esc(u.name) : '우리두리 AI'}</b>${m.linkReport ? '<span class="tag">링크 분석</span>' : ''}${m.model ? `<span class="tag">${esc(m.model)}</span>` : ''}</div>
          ${m.thoughts ? `<details class="ai-think"><summary>사고 과정 보기 (Thinking)</summary><div class="ai-think-body">${formatMdLight(m.thoughts)}</div></details>` : ''}
          ${m.thumbs?.length ? `<div class="row gap-s wrap mb-s">${m.thumbs.map((t) => `<img src="${esc(t)}" alt="첨부 이미지" style="width:72px;height:72px;object-fit:cover;border-radius:8px;border:1px solid var(--line2)">`).join('')}</div>` : (m.imgCount ? `<p class="tiny muted">첨부 이미지 ${m.imgCount}장</p>` : '')}
          <div class="ai-msg-body">${m.linkReport && WD.linkreader ? `<div class="link-report">${WD.linkreader.toHtml(m.text)}</div>` : formatMdLight(m.text)}</div>
          ${m.linkReport?.needLoginNoImg ? `<div class="alert alert-info slim mt-s">${I('info')}<span>로그인해야 보이는 수치(조회·도달·참여 등)는 화면 <b>캡처 이미지를 붙여 주세요</b>. 같은 링크와 함께 보내면 표로 정리해 드려요.</span><button type="button" class="btn sm ghost" data-attach-for="${idx}">이미지 첨부</button></div>` : ''}
          ${m.sns ? `<div class="ai-res mt-s">
            ${m.sns.instagram?.caption ? `<div class="ai-row"><div><b>인스타그램 초안</b><p class="tiny mt-xs pre">${esc(m.sns.instagram.caption)}\n${esc((m.sns.instagram.hashtags || []).join(' '))}</p></div><div class="row gap-s wrap"><button type="button" class="btn sm primary" data-chat-pub="${idx}:instagram">${I('send', 'xs')} 인스타 자동 업로드</button><button type="button" class="btn sm ghost" data-chat-copy-ig="${idx}">복사</button></div></div>` : ''}
            ${m.sns.blog?.title ? `<div class="ai-row"><div><b>블로그 초안: ${esc(m.sns.blog.title)}</b><p class="tiny muted mt-xs">${esc(m.sns.blog.summary || '')}</p></div><div class="row gap-s wrap"><button type="button" class="btn sm primary" data-chat-pub="${idx}:blog">${I('send', 'xs')} 블로그 자동 업로드</button><button type="button" class="btn sm ghost" data-chat-copy-bl="${idx}">복사</button><a class="btn sm ghost" href="https://blog.naver.com/wooriduri1004" target="_blank" rel="noopener noreferrer">블로그 열기</a></div></div>` : ''}
            <div class="ai-row"><div><b>사진 · 영상</b><p class="tiny muted mt-xs">AI 사진 만들기 · 자막·음악이 들어간 세로 릴스 영상 만들기 · 프롬프트 보기</p></div><div class="row gap-s wrap"><button type="button" class="btn sm primary" data-chat-make="${idx}:photo">${WD.sns ? WD.sns.ICON_PHOTO : ''} 사진 만들기</button><button type="button" class="btn sm primary" data-chat-make="${idx}:video">${WD.sns ? WD.sns.ICON_VIDEO : ''} 영상 만들기</button><button type="button" class="btn sm ghost" data-chat-media="${idx}:photo">${WD.sns ? WD.sns.ICON_PHOTO : ''} 사진 프롬프트</button><button type="button" class="btn sm ghost" data-chat-media="${idx}:video">${WD.sns ? WD.sns.ICON_VIDEO : ''} 동영상 프롬프트</button></div></div>
          </div>` : ''}
          ${m.autoDoc ? `<div class="ai-res mt-s"><div class="ai-row"><div><b>자동 제작 문서: ${esc(m.autoDoc.title)}</b><p class="tiny muted mt-xs">${esc(m.autoDoc.summary || '')}</p></div>${writable.length ? `<button type="button" class="btn sm primary" data-chat-regdoc="${idx}">${I('save', 'xs')} 문서함에 바로 등록</button>` : ''}</div></div>` : ''}
          ${m.docJobs?.length ? `<div class="ai-res mt-s">${m.docJobs.map((j) => { const cur = (WD.db.aiJobs || []).find((x) => x.id === j.job_id); const st = cur && WD.docai ? (WD.docai.JOB_STATUS[cur.status] || [cur.status, 'tag']) : [j.status, 'tag warn']; return `<div class="ai-row"><div><b>${esc(j.intent)} · ${esc(j.title || '')}</b><p class="tiny muted mt-xs">검토 ${j.score}점${j.high_risk ? ` · 위험 ${j.high_risk}건` : ''} · 원본은 그대로, 승인해야 반영됩니다.</p></div><div class="row gap-s wrap"><span class="${st[1]}">${esc(st[0])}</span><a class="btn sm primary" href="#/ai?tab=docai&job=${esc(j.job_id)}">${I('eye', 'xs')} 결과 보기 · 승인</a></div></div>`; }).join('')}</div>` : ''}
          ${m.role === 'model' ? `<div class="ai-msg-actions" style="align-items:flex-start;flex-wrap:wrap">
            ${isFileMsg(m) ? '' : `<button type="button" class="btn sm ghost" data-copy-msg="${idx}">복사</button>
            ${writable.length ? `<button type="button" class="btn sm ghost" data-save-msg="${idx}">${I('doc', 'xs')} 문서함에 저장</button>` : ''}`}
            ${fileMenuHTML(idx, m)}
          </div>` : ''}
        </div>`).join('');
      logEl.scrollTop = logEl.scrollHeight;

      logEl.querySelectorAll('[data-chat-copy-ig]').forEach((b) => b.addEventListener('click', async () => {
        const ig = messages[+b.dataset.chatCopyIg]?.sns?.instagram;
        if (!ig) return;
        await copyText(`${ig.caption || ''}\n\n${(ig.hashtags || []).join(' ')}`.trim());
        WD.ui.toast('인스타그램 본문·해시태그를 복사했습니다.');
      }));
      logEl.querySelectorAll('[data-chat-copy-bl]').forEach((b) => b.addEventListener('click', async () => {
        const bl = messages[+b.dataset.chatCopyBl]?.sns?.blog;
        if (!bl) return;
        const tmp = document.createElement('div'); tmp.innerHTML = bl.html || '';
        await copyText(`${bl.title || ''}\n\n${tmp.innerText || tmp.textContent || ''}`);
        WD.ui.toast('블로그 제목·본문을 복사했습니다.');
      }));
      logEl.querySelectorAll('[data-chat-make]').forEach((b) => b.addEventListener('click', () => {
        const [idxStr, kind] = b.dataset.chatMake.split(':');
        const msg = messages[+idxStr];
        if (!msg?.sns || !WD.media) return;
        const opt = { topic: (messages[+idxStr - 1]?.text || '').slice(0, 80), context: `${msg.sns.instagram?.caption || ''}\n${msg.sns.blog?.title || ''}`, slides: msg.sns.instagram?.slides || [], onUpdate: (mm) => { msg.sns.media = mm; saveChat(); } };
        if (kind === 'photo') WD.media.openPhotoMaker(msg.sns.media || null, opt); else WD.media.openVideoMaker(msg.sns.media || null, opt);
      }));
      logEl.querySelectorAll('[data-chat-media]').forEach((b) => b.addEventListener('click', () => {
        const [idxStr, kind] = b.dataset.chatMedia.split(':');
        const msg = messages[+idxStr];
        if (!msg?.sns) return;
        const ctx = `${msg.sns.instagram?.caption || ''}\n${msg.sns.blog?.title || ''}\n${msg.sns.blog?.summary || ''}`;
        WD.sns.openMediaModal(kind, msg.sns.media || null, { topic: (messages[+idxStr - 1]?.text || '').slice(0, 80), context: ctx, onUpdate: (mm) => { msg.sns.media = mm; saveChat(); } });
      }));
      logEl.querySelectorAll('[data-chat-pub]').forEach((b) => b.addEventListener('click', async () => {
        const [idxStr, ch] = b.dataset.chatPub.split(':');
        const sns = messages[+idxStr]?.sns;
        if (!sns) return;
        b.disabled = true;
        try {
          const payload = ch === 'instagram'
            ? { caption: `${sns.instagram.caption || ''}\n\n${(sns.instagram.hashtags || []).join(' ')}`.trim(), hashtags: sns.instagram.hashtags || [], slides: sns.instagram.slides || [] }
            : { title: sns.blog.title || '', html: sns.blog.html || '', summary: sns.blog.summary || '', tags: sns.blog.tags || [] };
          const r = await WD.gemini.publishSocialPost({ channel: ch, payload: { ...payload, keyword: (messages[+idxStr - 1]?.text || '').slice(0, 40) } });
          if (!r?.cancelled) WD.ui.toast(r?.message || '처리했습니다.');
        } catch (err) {
          WD.ui.toast(err.message, 'error');
          if (err.needSetup || err.message.includes('웹훅')) WD.gemini.openSnsSettingsModal();
        } finally { b.disabled = false; }
      }));
      logEl.querySelectorAll('[data-chat-regdoc]').forEach((b) => b.addEventListener('click', () => {
        const docData = messages[+b.dataset.chatRegdoc]?.autoDoc;
        if (!docData || !writable.length) return;
        const d = WD.wf.createDoc({ title: docData.title, kind: 'doc', folderId: writable[0].id, content: docData.html, docDate: today, memo: docData.summary, tags: docData.tags, note: '우리두리 AI 채팅 자동 제작' });
        WD.ui.toast('통합 문서함에 등록했습니다.');
        WD.app.go(`#/doc/${d.id}`);
      }));

      logEl.querySelectorAll('[data-copy-msg]').forEach((b) => b.addEventListener('click', async () => {
        const msg = messages[+b.dataset.copyMsg];
        await copyText(msg.text);
        WD.ui.toast('답변을 복사했습니다.');
      }));
      logEl.querySelectorAll('[data-file-fmt]').forEach((b) => b.addEventListener('click', async () => {
        if (b.disabled) return;
        const [i, f] = b.dataset.fileFmt.split(':');
        const old = b.innerHTML; b.disabled = true; b.textContent = '만드는 중…';
        try { await exportMsg(+i, f); } catch (e) { WD.ui.toast('파일 만들기 실패: ' + e.message, 'error'); } finally { b.disabled = false; b.innerHTML = old; }
      }));
      logEl.querySelectorAll('[data-file-again]').forEach((b) => b.addEventListener('click', async () => {
        const i = +b.dataset.fileAgain; const f = messages[i]?.fileOut?.fmt || 'pdf';
        b.disabled = true;
        try { await exportMsg(i, f); } catch (e) { WD.ui.toast('파일 만들기 실패: ' + e.message, 'error'); } finally { b.disabled = false; }
      }));
      logEl.querySelectorAll('[data-file-req]').forEach((b) => b.addEventListener('click', () => { const [i, f] = b.dataset.fileReq.split(':'); requestApproval(+i, f); }));
      logEl.querySelectorAll('[data-attach-for]').forEach((b) => b.addEventListener('click', () => {
        const lr = messages[+b.dataset.attachFor]?.linkReport;
        if (lr?.links?.length && !chatInput.value.trim()) chatInput.value = lr.links.map((l) => l.url).join('\n') + '\n캡처 수치까지 넣어 다시 분석해 줘';
        attachInput.click();
      }));
      logEl.querySelectorAll('[data-save-msg]').forEach((b) => b.addEventListener('click', () => {
        const msg = messages[+b.dataset.saveMsg];
        if (msg.linkReport && WD.linkreader) {
          const lr = msg.linkReport;
          const srcs = (lr.links || []).map((l) => l.url);
          const d = WD.wf.createDoc({
            title: `링크 분석 보고서 - ${lr.title || WD.ymd()}`.slice(0, 120),
            kind: 'doc',
            folderId: writable[0].id,
            content: WD.linkreader.toHtml(msg.text, { forDoc: true }),
            docDate: WD.ymd(),
            memo: `${lr.oneLine || ''}${srcs.length ? ' · 출처: ' + srcs.join(' ') : ''}`.slice(0, 300),
            tags: ['우리두리AI', '링크분석', '보고서', ...[...new Set((lr.links || []).map((l) => l.host).filter(Boolean))].slice(0, 3)],
            note: '우리두리 AI 링크 분석 보고서 (서식 카드·보고서 양식 적용, 내보내기는 문서 화면에서 PDF·HWPX·DOCX)',
          });
          WD.ui.toast('링크 분석 보고서를 문서함에 저장했습니다.');
          WD.app.go(`#/doc/${d.id}`);
          return;
        }
        let html = msg.text.split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join('');
        let saveTitle = `AI 답변 정리 ${WD.ymd()}`;
        try { if (WD.fmtxPlus) { const mdl = modelOf(+b.dataset.saveMsg); html = mdl.html || html; saveTitle = mdl.title || saveTitle; } } catch (e) { /* 기본 저장 */ }
        const d = WD.wf.createDoc({
          title: saveTitle,
          kind: 'doc',
          folderId: writable[0].id,
          content: html,
          docDate: WD.ymd(),
          memo: msg.text.slice(0, 120),
          tags: ['우리두리AI', '답변저장'],
          note: '우리두리 AI 채팅에서 저장',
        });
        WD.ui.toast('통합 문서함에 저장했습니다.');
        WD.app.go(`#/doc/${d.id}`);
      }));
    };
    renderChat();

    /* ---------- 캡처 이미지 첨부 (붙여넣기·끌어놓기·파일) ---------- */
    const attachInput = el.querySelector('#ai-attach-input');
    const attachStrip = el.querySelector('#ai-attach-strip');
    let pendingImgs = [];
    const shrink = (file, max, q) => new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('이미지를 읽지 못했습니다.'));
      fr.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('이미지 형식을 읽지 못했습니다.'));
        img.onload = () => {
          const s = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
          const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', q));
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
    const renderAttach = () => {
      attachStrip.style.display = pendingImgs.length ? 'flex' : 'none';
      attachStrip.innerHTML = pendingImgs.map((p, i) => `<span style="position:relative;display:inline-block"><img src="${p.thumb}" alt="${esc(p.name)}" style="width:56px;height:56px;object-fit:cover;border-radius:8px;border:1px solid var(--line2)"><button type="button" data-rm-img="${i}" aria-label="빼기" style="position:absolute;top:-6px;right:-6px;border:0;border-radius:50%;width:20px;height:20px;background:#333;color:#fff;cursor:pointer;line-height:20px;padding:0">×</button></span>`).join('') + (pendingImgs.length ? '<span class="tiny muted" style="align-self:center">캡처는 AI가 읽고 바로 버려요(저장 안 함)</span>' : '');
      attachStrip.querySelectorAll('[data-rm-img]').forEach((b) => b.addEventListener('click', () => { pendingImgs.splice(+b.dataset.rmImg, 1); renderAttach(); }));
    };
    const addImages = async (files) => {
      const list = [...(files || [])].filter((f) => /^image\//.test(f.type));
      if (!list.length) return false;
      for (const f of list) {
        if (pendingImgs.length >= 4) { WD.ui.toast('이미지는 한 번에 4장까지 보낼 수 있어요.', 'error'); break; }
        if (f.size > 15 * 1024 * 1024) { WD.ui.toast(`${f.name || '이미지'}: 15MB보다 커서 뛴어요.`, 'error'); continue; }
        try {
          const full = await shrink(f, 1600, 0.85);
          const thumb = await shrink(f, 160, 0.7);
          pendingImgs.push({ name: f.name || '캡처.png', mime: 'image/jpeg', data: full.split(',')[1], thumb });
        } catch (e) { WD.ui.toast(e.message, 'error'); }
      }
      renderAttach();
      return true;
    };
    el.querySelector('#ai-attach-btn').addEventListener('click', () => attachInput.click());
    attachInput.addEventListener('change', async () => { await addImages(attachInput.files); attachInput.value = ''; chatInput.focus(); });
    chatInput.addEventListener('paste', async (e) => {
      const files = [...(e.clipboardData?.items || [])].filter((it) => it.kind === 'file' && /^image\//.test(it.type)).map((it) => it.getAsFile()).filter(Boolean);
      if (files.length) { e.preventDefault(); await addImages(files); WD.ui.toast(`이미지 ${files.length}장을 붙였어요.`); }
    });
    const chatCard = el.querySelector('.ai-chat-card');
    chatCard.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); chatCard.style.outline = '2px dashed var(--brand, #4a7)'; } });
    chatCard.addEventListener('dragleave', (e) => { if (e.target === chatCard) chatCard.style.outline = ''; });
    chatCard.addEventListener('drop', async (e) => { chatCard.style.outline = ''; if (e.dataTransfer?.files?.length) { e.preventDefault(); if (!(await addImages(e.dataTransfer.files))) WD.ui.toast('이미지 파일만 끌어놓을 수 있어요.', 'error'); } });
    el.querySelector('[data-link-chip]')?.addEventListener('click', () => {
      chatInput.value = '링크 분석 문서화: ';
      chatInput.focus(); chatInput.setSelectionRange(chatInput.value.length, chatInput.value.length);
      WD.ui.toast('분석할 링크(URL)를 붙여 주세요. 여러 개면 비교표도 만들어요. 로그인해야 보이는 화면은 캡처를 함께 붙여 주세요.');
    });

    const submitChat = async (overrideText = null) => {
      const text = (overrideText !== null ? overrideText : chatInput.value).trim();
      const imgs = pendingImgs.slice();
      if (!text && !imgs.length) return;
      if (overrideText === null) chatInput.value = '';
      pendingImgs = []; renderAttach();
      messages.push({ role: 'user', text: text || '(캡처 이미지 분석)', ...(imgs.length ? { thumbs: imgs.map((p) => p.thumb), imgCount: imgs.length } : {}) });
      saveChat();
      renderChat();

      const thinking = el.querySelector('#ai-thinking').checked;
      const useCompanyContext = el.querySelector('#ai-ctx').checked;
      sendBtn.disabled = true;
      const loader = document.createElement('div');
      loader.className = 'ai-msg bot';
      loader.innerHTML = `<div class="ai-loading">${I('refresh', 'spin')} <span>${thinking ? '깊은 사고 모드로 분석 및 답변 생성 중…' : '답변 생성 중…'}</span></div>`;
      logEl.appendChild(loader);
      logEl.scrollTop = logEl.scrollHeight;

      try {
        // 파일 형식 요청 판별: "방금 거 pdf로" → LLM 없이 직전 답변을 바로 파일로 / "보고서 PPT로 써줘" → 답변 후 자동 파일
        const linkUrls = WD.linkreader ? WD.linkreader.extractUrls(text) : [];
        const prevIdx = srcIdxFrom(messages.length - 2);
        const fileReq = WD.fmtxPlus && WD.fmtx ? WD.fmtxPlus.chatIntent(text, { hasPrev: prevIdx >= 0 }) : null;
        let pendingExport = null;
        if (fileReq) { try { WD.fmtx.consumeCmd?.(); } catch (e) { /* noop */ } }
        if (fileReq?.direct && !imgs.length && !linkUrls.length) {
          if (prevIdx >= 0) { loader.remove(); await exportMsg(prevIdx, fileReq.fmt, { announce: true }); return; }
          messages.push({ role: 'model', text: `어떤 내용을 ${fmtLabel(fileReq.fmt)} 파일로 만들까요? 내용(예: "양주 바우처 안내문 써줘 ${fmtLabel(fileReq.fmt)}로")을 함께 적어 주시면 답변을 만든 뒤 바로 파일로 드려요.`, fileAsk: true });
          saveChat(); renderChat(); return;
        }
        // 링크 분석·문서화: URL 또는 캡처 이미지가 있으면 우선 처리 (한 줄 문서 AI·SNS보다 먼저)
        if (WD.linkreader && (linkUrls.length || imgs.length)) {
          let firstAt = 0;
          const t0l = performance.now();
          const lr = await WD.linkreader.analyze({ text, images: imgs, thinking, onStep: (s) => { loader.innerHTML = `<div class="ai-loading">${I('refresh', 'spin')} <span>${esc(s)}</span></div>`; }, onText: (t) => {
            if (!firstAt) firstAt = performance.now();
            loader.innerHTML = `<div class="ai-msg-meta"><b>우리두리 AI</b><span class="tag">링크 분석 중</span></div><div class="ai-msg-body">${formatMdLight(t)}<span class="ai-caret"></span></div>`;
            logEl.scrollTop = logEl.scrollHeight;
          } });
          messages.push({ role: 'model', text: lr.md, linkReport: { title: lr.title, oneLine: lr.oneLine, links: lr.links, needLoginNoImg: lr.needLoginNoImg, images: lr.images }, model: `${lr.model || ''}${lr.cached ? ' · 캐시' : ` · ${((performance.now() - t0l) / 1000).toFixed(1)}초`}` });
          saveChat(); renderChat();
          if (fileReq) await exportMsg(messages.length - 1, fileReq.fmt, { announce: true });
          return;
        }
        const isSns = !fileReq && /(블로그|인스타|포스팅|피드).*(작성|써|올려|업로드|만들)/.test(text);
        const isAutoDoc = !isSns && !fileReq && /(문서|보고서|공문|안내문|회의록|계획서|가정통신문).*(작성|만들|제작|생성)/.test(text);
        // 한 줄 문서 AI 에이전트: @문서 지정 · 문서 작성/수정/검토 요청 · 직전 초안 후속 요청 → 도구 호출(검토 필요 초안만 생성)
        const DOCW = /(문서|보고서|공문|안내문|회의록|계획서|가정통신문|정산서|정산표|일정표|기안|품의|출석부|시트|표)/;
        const VERB = /(작성|만들|제작|생성|써\s*줘|고쳐|수정|바꿔|변경|맞춰|검토|점검|대조|확인해|다듬|줄여|늘려|추가해|빼\s*줘)/;
        const lastDocMsg = [...messages].reverse().find((m) => m.role === 'model');
        const recentJobIds = messages.filter((m) => m.docJobs).flatMap((m) => m.docJobs.map((j) => j.job_id)).slice(-5);
        const isFollowDoc = !!(lastDocMsg?.docJobs?.length && /(그거|그\s*문서|방금|아까|더|좀|다시|짧게|길게|표로|말투|고쳐|바꿔|추가|빼)/.test(text));
        const isDocAi = !isSns && !!WD.docai?.agent && !(fileReq && !/@\S/.test(text)) && (/@\S/.test(text) || (DOCW.test(text) && VERB.test(text)) || isFollowDoc);
        if (isDocAi) {
          try {
            loader.innerHTML = `<div class="ai-loading">${I('refresh', 'spin')} <span>한 줄 문서 AI가 문서를 찾고 초안을 만드는 중…</span></div>`;
            const ag = await WD.docai.agent({ messages: messages.map((m) => ({ role: m.role, text: m.text })), recentJobIds, folderId: writable[0]?.id || null, onStep: (s) => { loader.innerHTML = `<div class="ai-loading">${I('refresh', 'spin')} <span>${esc(s)}</span></div>`; } });
            messages.push({ role: 'model', text: ag.text, docJobs: ag.jobs.filter(Boolean), model: ag.engine });
            saveChat(); renderChat();
            return;
          } catch (err) {
            if (!isAutoDoc) throw err;
            console.warn('[docai] 에이전트 실패 → 기존 자동 제작', err);
          }
        }
        if (isSns) {
          const ch = /인스타/.test(text) && !/블로그/.test(text) ? 'instagram' : (/블로그/.test(text) && !/인스타/.test(text) ? 'blog' : 'all');
          loader.innerHTML = `<div class="ai-loading">${I('refresh', 'spin')} <span>인스타·블로그·사진/영상 프롬프트를 동시에 만드는 중…</span></div>`;
          const fast = await WD.gemini.generateSocialFast({ channel: ch, topic: text, keyPoints: text });
          const sns = { instagram: fast.instagram || { caption: '', hashtags: [], slides: [] }, blog: fast.blog || { title: '', summary: '', tags: [], html: '' }, media: fast.media };
          const summaryMsg = `${ch === 'instagram' ? '인스타그램' : ch === 'blog' ? '네이버 블로그' : '인스타그램·블로그'} 원고를 자동 생성했습니다 (${fast.total}초). 아래 버튼으로 바로 올리거나 복사해 쓰실 수 있습니다.`;
          messages.push({ role: 'model', text: summaryMsg, sns, model: WD.gemini.getStatus().model });
        } else if (isAutoDoc) {
          const autoDoc = await WD.gemini.autoCreateDocContent({ docType: '실무 문서', title: '', folderName: writable[0]?.name || '수업·운영', docDate: today, keyPoints: text });
          messages.push({ role: 'model', text: `'${autoDoc.title}' 문서를 자동 제작했습니다. 아래 [문서함에 바로 등록] 버튼을 누르면 즉시 저장되고 편집 화면으로 이동합니다.`, autoDoc, model: WD.gemini.getStatus().model });
        } else {
          let firstAt = 0;
          const t0c = performance.now();
          const res = await WD.gemini.chat({ messages: messages.filter((m) => !isFileMsg(m)), thinking, useCompanyContext, user: u, fileFormat: fileReq ? fmtLabel(fileReq.fmt) : '', onText: (t) => {
            if (!firstAt) firstAt = performance.now();
            loader.innerHTML = `<div class="ai-msg-meta"><b>우리두리 AI</b><span class="tag">답하는 중</span></div><div class="ai-msg-body">${formatMdLight(t)}<span class="ai-caret"></span></div>`;
            logEl.scrollTop = logEl.scrollHeight;
          } });
          res.model = `${res.model} · ${((performance.now() - t0c) / 1000).toFixed(1)}초`;
          // "PDF는 못 만든다 / 복사해서 붙여넣으라" 같은 거절 문구는 지우고 실제 파일로 대체
          const cleaned = WD.fmtxPlus ? WD.fmtxPlus.stripRefusal(res.text) : { text: res.text, hit: false, fmt: null };
          const autoFmt = fileReq?.fmt || (cleaned.hit ? cleaned.fmt || WD.fmtx?.detect?.(text) || 'pdf' : null);
          if (cleaned.hit && cleaned.text.replace(/\s/g, '').length < 40) {
            if (prevIdx >= 0) pendingExport = { idx: prevIdx, fmt: autoFmt };
            else messages.push({ role: 'model', text: `어떤 내용을 ${fmtLabel(autoFmt)} 파일로 만들까요? 내용을 함께 적어 주시면 바로 파일로 드려요.`, fileAsk: true });
          } else {
            messages.push({ role: 'model', text: cleaned.text, thoughts: res.thoughts, model: res.model });
            if (autoFmt) pendingExport = { idx: messages.length - 1, fmt: autoFmt };
          }
        }
        saveChat();
        renderChat();
        if (pendingExport) await exportMsg(pendingExport.idx, pendingExport.fmt, { announce: true });
      } catch (err) {
        loader.remove();
        WD.ui.toast(err.message, 'error');
        if (err.isConfigError) WD.gemini.openSettingsModal(refreshStatus);
      } finally {
        sendBtn.disabled = false;
      }
    };

    el.querySelector('#ai-chat-form').addEventListener('submit', (e) => { e.preventDefault(); submitChat(); });
    chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitChat(); } });
    el.querySelectorAll('[data-qprompt]').forEach((b) => b.addEventListener('click', () => submitChat(b.dataset.qprompt)));
    el.querySelector('#ai-chat-clear').addEventListener('click', () => { messages = []; saveChat(); renderChat(); WD.ui.toast('대화를 초기화했습니다.'); });

    /* ---------------- 2. 자동 문서 제작 시스템 ---------------- */
    const docForm = el.querySelector('#ai-doc-form');
    const docBtn = el.querySelector('#ai-doc-btn');
    const docPrev = el.querySelector('#ai-doc-preview-body');

    docForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(docForm);
      const folderId = fd.get('folderId');
      const docDate = fd.get('docDate') || today;
      docBtn.disabled = true;
      docPrev.innerHTML = `<div class="ai-loading">${I('refresh', 'spin')} <span>문서 구조 설계 및 본문 자동 작성 중…</span></div>`;
      try {
        autoDocResult = await WD.gemini.autoCreateDocContent({
          docType: fd.get('docType'),
          title: fd.get('title'),
          folderName: WD.folderPath(folderId),
          docDate,
          audience: fd.get('audience'),
          keyPoints: fd.get('keyPoints'),
          tone: fd.get('tone'),
        });
        docPrev.innerHTML = `
          <div class="mb-s">
            <h4 style="margin-bottom:4px">${esc(autoDocResult.title)}</h4>
            <p class="tiny muted">${esc(autoDocResult.summary)}</p>
            <div class="tag-list">${autoDocResult.tags.map((t) => `<span class="tag-chip">#${esc(t)}</span>`).join('')}</div>
          </div>
          <div class="ai-draft-preview" style="max-height:360px">${autoDocResult.html}</div>
          <div class="row gap-s mt-s">
            <button type="button" class="btn primary block" id="ai-doc-register">${I('save')} 통합 문서함에 자동 등록 및 열기</button>
          </div>`;
        docPrev.querySelector('#ai-doc-register').addEventListener('click', () => {
          const d = WD.wf.createDoc({
            title: autoDocResult.title,
            kind: 'doc',
            folderId,
            content: autoDocResult.html,
            docDate,
            memo: autoDocResult.summary,
            tags: autoDocResult.tags,
            note: '우리두리 AI 자동 문서 제작',
          });
          WD.ui.toast('새 문서를 통합 문서함에 자동 등록했습니다.');
          WD.app.go(`#/doc/${d.id}`);
        });
      } catch (err) {
        docPrev.innerHTML = `<div class="alert alert-danger">${I('alert')}<span>${esc(err.message)}</span></div>`;
        if (err.isConfigError) WD.gemini.openSettingsModal(refreshStatus);
      } finally {
        docBtn.disabled = false;
      }
    });

    /* ---------------- 3. 인스타 · 블로그: 키워드 → AI 작성 → 인스타 게시/예약 · 블로그 반자동 ---------------- */
    const S = WD.sns;
    const snsForm = el.querySelector('#ai-sns-form');
    const snsBtn = el.querySelector('#ai-sns-btn');
    const snsResEl = el.querySelector('#ai-sns-result');
    const fmtAt = (iso) => (WD.fmtDT ? WD.fmtDT(iso) : new Date(iso).toLocaleString('ko-KR'));
    const pad2 = (n) => String(n).padStart(2, '0');
    const localInput = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const sanitizeHtml = (h) => String(h || '')
      .replace(/<\s*(script|style|iframe|object|embed)[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
      .replace(/<\s*(script|style|iframe|object|embed)[^>]*>/gi, '')
      .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
    const openBotSettings = () => S.openSettings(() => { refreshBot(); loadQueue(); });

    /* 인스타 연결 상태 (쉬운 말로) */
    const botTag = el.querySelector('[data-bot-tag]');
    const refreshBot = async () => {
      if (!botTag) return;
      botTag.title = '';
      if (!S.botReady()) { botTag.innerHTML = `${I('alert', 'xs')} 인스타 연결 전 (설정)`; botTag.className = 'sns-conn off'; return; }
      botTag.textContent = '인스타 연결 확인 중…'; botTag.className = 'sns-conn';
      try { const s = await S.status(); botTag.innerHTML = `${I('check', 'xs')} 인스타 연결됨 · @${esc(s.username)}`; botTag.className = 'sns-conn on'; }
      catch (e) { botTag.innerHTML = `${I('alert', 'xs')} 인스타 연결 확인 필요`; botTag.className = 'sns-conn off'; botTag.title = e.message; }
    };
    botTag?.addEventListener('click', openBotSettings);

    /* 인스타 예약·업로드 현황 */
    const qEl = el.querySelector('[data-q-list]');
    const ST = { scheduled: ['예약됨', 'tag'], publishing: ['게시 중', 'tag warn'], done: ['게시 완료', 'tag ok'], failed: ['실패', 'tag danger'] };
    const loadQueue = async () => {
      if (!qEl) return;
      if (!S.botReady()) {
        qEl.innerHTML = `<p class="muted tiny">인스타 봇을 연결하면 예약·업로드 현황이 여기에 보입니다. <a href="#" data-q-setup>연결 설정 열기</a></p>`;
        qEl.querySelector('[data-q-setup]').addEventListener('click', (e) => { e.preventDefault(); openBotSettings(); });
        return;
      }
      qEl.innerHTML = `<div class="ai-loading">${I('refresh', 'spin')} <span>불러오는 중…</span></div>`;
      try {
        const { items = [] } = await S.queue();
        if (!items.length) { qEl.innerHTML = WD.ui.empty('아직 예약하거나 올린 글이 없습니다.', 'calendar'); return; }
        const live = items.filter((x) => x.status === 'scheduled' || x.status === 'publishing').sort((a, b) => (a.at < b.at ? -1 : 1));
        const past = items.filter((x) => !(x.status === 'scheduled' || x.status === 'publishing'));
        qEl.innerHTML = `<div class="tbl-scroll"><table class="tbl compact"><thead><tr><th></th><th>올리는 시각</th><th>키워드 · 본문</th><th>상태</th><th class="r"></th></tr></thead><tbody>${[...live, ...past].map((x) => `<tr>
          <td>${x.thumb ? `<img class="sns-thumb" src="${esc(x.thumb)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</td>
          <td class="nowrap">${fmtAt(x.status === 'done' && x.doneAt ? x.doneAt : x.at)}${x.now ? '<br><small class="muted">바로 게시</small>' : ''}</td>
          <td><b>${esc(x.keyword || '(키워드 없음)')}</b><div class="tiny muted sns-cap">${esc(Array.from(x.caption || '').slice(0, 90).join(''))}</div>${x.error ? `<div class="tiny warn-txt">${esc(x.error)}</div>` : ''}</td>
          <td class="nowrap"><span class="${(ST[x.status] || [])[1] || 'tag'}">${(ST[x.status] || [])[0] || esc(x.status)}</span> <small class="muted">${x.images}장</small></td>
          <td class="r nowrap">${x.permalink ? `<a class="btn sm ghost" href="${esc(x.permalink)}" target="_blank" rel="noopener noreferrer">인스타에서 보기</a>` : ''}${x.status === 'scheduled' ? `<button type="button" class="btn sm ghost" data-q-del="${esc(x.id)}">${I('trash', 'xs')} 예약 취소</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
        qEl.querySelectorAll('[data-q-del]').forEach((b) => b.addEventListener('click', async () => {
          if (!(await WD.ui.confirm('예약 취소', '이 인스타 예약 게시를 취소할까요?', { danger: true, okText: '예약 취소' }))) return;
          b.disabled = true;
          try { await S.cancel(b.dataset.qDel); WD.ui.toast('예약을 취소했습니다.'); loadQueue(); }
          catch (e) { WD.ui.toast(e.message, 'error'); b.disabled = false; }
        }));
      } catch (e) {
        qEl.innerHTML = `<div class="alert alert-danger slim">${I('alert')}<span>${esc(e.message)}</span></div>`;
      }
    };
    el.querySelector('[data-q-refresh]')?.addEventListener('click', loadQueue);

    /* 블로그 발행 대기 */
    const bqEl = el.querySelector('[data-bq-list]');
    const renderBlogQ = () => {
      if (!bqEl) return;
      const list = S.blogDrafts.list();
      if (!list.length) { bqEl.innerHTML = `<p class="muted tiny">대기 중인 블로그 원고가 없습니다. 위에서 글을 만든 뒤 [발행 대기에 저장]을 누르거나, 키워드 예약 때 같이 만들어집니다.</p>`; return; }
      bqEl.innerHTML = `<div class="tbl-scroll"><table class="tbl compact"><thead><tr><th>올릴 날</th><th>제목</th><th>상태</th><th class="r">발행 순서</th></tr></thead><tbody>${list.map((d) => `<tr class="${d.done ? 'sns-done' : ''}">
        <td class="nowrap">${d.plannedAt ? fmtAt(d.plannedAt) : '-'}</td>
        <td><b>${esc(d.title)}</b><div class="tiny muted">${esc(d.keyword || '')}${d.source === 'opct' ? ' · OPCT SNS 부서' : ''}${(d.mediaKinds || []).length ? ' · ' + esc(d.mediaKinds.map((k) => ({ reel: '릴스', video: '영상', cards: '카드뉴스', photo: '사진' }[k] || k)).join('·')) : ''}</div>${(d.media || (d.slides || []).length) ? `<div class="row gap-s wrap mt-xs">${d.media ? `<button type="button" class="btn sm ghost" data-bq-mk="photo" data-id="${d.id}">사진 만들기</button> <button type="button" class="btn sm ghost" data-bq-mk="video" data-id="${d.id}">영상 만들기</button>` : ''}${(d.slides || []).length && !d.done ? ` <button type="button" class="btn sm ghost" data-bq-ig="${d.id}">인스타 ${d.plannedAt ? '예약' : '게시'} (카드 ${d.slides.length}장)</button>` : ''}</div>` : ''}</td>
        <td class="nowrap">${d.done ? '<span class="tag ok">발행 완료</span>' : '<span class="tag">대기</span>'}</td>
        <td class="r nowrap"><button type="button" class="btn sm ghost" data-bq-title="${d.id}">① 제목 복사</button> <button type="button" class="btn sm primary" data-bq-body="${d.id}">② 본문 복사 + 글쓰기</button> <button type="button" class="btn sm ghost" data-bq-done="${d.id}">${d.done ? '되돌리기' : '발행 완료'}</button> <button type="button" class="btn sm ghost" data-bq-del="${d.id}" title="삭제" aria-label="삭제">${I('trash', 'xs')}</button></td></tr>`).join('')}</tbody></table></div>`;
      const find = (id) => S.blogDrafts.list().find((x) => x.id === id);
      bqEl.querySelectorAll('[data-bq-title]').forEach((b) => b.addEventListener('click', () => { const d = find(b.dataset.bqTitle); if (d) S.blogCopyTitle(d.title); }));
      bqEl.querySelectorAll('[data-bq-body]').forEach((b) => b.addEventListener('click', () => { const d = find(b.dataset.bqBody); if (d) S.blogCopyBodyAndOpen({ html: d.html, tags: d.tags || [] }); }));
      bqEl.querySelectorAll('[data-bq-mk]').forEach((b) => b.addEventListener('click', () => {
        const d = find(b.dataset.id); if (!d || !WD.media) return;
        const opt = { topic: d.title, context: `${d.caption || ''}\n${d.title || ''}`, slides: d.slides || [], onUpdate: (mm) => S.blogDrafts.update(d.id, { media: mm }) };
        if (b.dataset.bqMk === 'photo') WD.media.openPhotoMaker(d.media || null, opt); else WD.media.openVideoMaker(d.media || null, opt);
      }));
      bqEl.querySelectorAll('[data-bq-ig]').forEach((b) => b.addEventListener('click', async () => {
        const d = find(b.dataset.bqIg); if (!d) return;
        const at = d.plannedAt && new Date(d.plannedAt).getTime() > Date.now() + 60000 ? d.plannedAt : '';
        const cap = [d.caption || d.title, (d.hashtags || []).map((h) => (String(h).startsWith('#') ? h : '#' + h)).join(' ')].filter(Boolean).join('\n\n');
        if (!(await WD.ui.confirm(at ? '인스타 예약' : '인스타 게시', `카드 ${d.slides.length}장과 본문을 ${at ? fmtAt(at) + '에 예약 게시' : '지금 바로 게시'}합니다. 대표 승인을 받으셨나요?`, { okText: at ? '예약하기' : '지금 올리기' }))) return;
        b.disabled = true;
        try {
          const cards = await S.renderCards(d.slides);
          if (at) await S.schedule({ at, caption: cap, cards, keyword: d.title }); else await S.publishNow({ caption: cap, cards, keyword: d.title });
          S.blogDrafts.update(d.id, { igQueuedAt: new Date().toISOString() });
          WD.ui.toast(at ? '인스타 예약에 넣었습니다.' : '인스타에 게시했습니다.'); loadQueue(); renderBlogQ();
        } catch (e) { WD.ui.toast(e.message, 'error', 7000); b.disabled = false; }
      }));
      bqEl.querySelectorAll('[data-bq-done]').forEach((b) => b.addEventListener('click', () => { const d = find(b.dataset.bqDone); if (d) { S.blogDrafts.update(d.id, { done: !d.done, doneAt: d.done ? '' : new Date().toISOString() }); renderBlogQ(); } }));
      bqEl.querySelectorAll('[data-bq-del]').forEach((b) => b.addEventListener('click', async () => {
        if (!(await WD.ui.confirm('원고 삭제', '이 블로그 원고를 발행 대기 목록에서 지울까요?', { danger: true, okText: '삭제' }))) return;
        S.blogDrafts.remove(b.dataset.bqDel); renderBlogQ();
      }));
    };

    /* 키워드 → AI 작성 결과 */
    let snsCards = [];
    let snsSlides = [];
    const drawCards = async () => {
      const box = snsResEl.querySelector('[data-cards]');
      if (!box) return;
      box.innerHTML = `<div class="ai-loading">${I('refresh', 'spin')} <span>카드뉴스 이미지 만드는 중…</span></div>`;
      try {
        snsCards = await S.renderCards(snsSlides);
        box.innerHTML = snsCards.map((c, i) => `<button type="button" class="sns-card" data-card="${i}" title="크게 보기"><img src="${c.dataUrl}" alt="카드 ${i + 1}"></button>`).join('');
        box.querySelectorAll('[data-card]').forEach((b) => b.addEventListener('click', () => WD.ui.modal({ title: `카드 ${+b.dataset.card + 1} / ${snsCards.length}`, hideOk: true, cancelText: '닫기', body: `<img class="sns-card-big" src="${snsCards[+b.dataset.card].dataUrl}" alt="">` })));
      } catch (e) { box.innerHTML = `<div class="alert alert-danger slim">${I('alert')}<span>${esc(e.message)}</span></div>`; }
    };

    /* 결과 화면: 틀을 먼저 보여주고, 인스타·블로그·사진/영상 중 먼저 끝난 것부터 바로 채움 */
    let snsRun = 0;
    const renderSnsShell = (channel, topic) => {
      const showInsta = channel !== 'blog';
      const showBlog = channel !== 'instagram';
      const num = (k) => `<span class="sns-num">${k}</span>`;
      const wait = (msg) => `<div class="sns-skel"><div class="ai-loading sns-wait">${I('refresh', 'spin')} <span>${msg}</span></div><div class="sns-skel-bar"></div><div class="sns-skel-bar short"></div></div>`;
      snsResEl.innerHTML = `<div class="sns-result">
        <div class="sns-timer" data-timer>${I('clock', 'xs')} <span>0.0초</span> · "${esc(topic)}" 만드는 중</div>
        ${showInsta ? `<section class="card sns-easy mb-s" data-sec-ig>
          <div class="sns-step-head">${num(2)}<h2>인스타그램에 올리기</h2><span class="sns-done-tag hidden" data-t-ig></span></div>
          <div data-ig-body>${wait('인스타 글과 카드를 만들고 있어요…')}</div>
        </section>` : ''}
        ${showBlog ? `<section class="card sns-easy mb-s" data-sec-bl>
          <div class="sns-step-head">${num(showInsta ? 3 : 2)}<h2>네이버 블로그에 올리기</h2><span class="sns-done-tag hidden" data-t-bl></span></div>
          <div data-bl-body>${wait('블로그 글을 쓰고 있어요…')}</div>
        </section>` : ''}
        <section class="card sns-easy mb-s">
          <div class="sns-step-head"><span class="sns-num alt">+</span><h2>사진 · 영상 만들기</h2><span class="sns-done-tag hidden" data-t-md></span></div>
          <p class="sns-hint">버튼 한 번이면 AI가 이 글에 어울리는 <b>사진</b>을 만들고, 그 사진으로 자막·음악이 들어간 <b>세로 릴스 영상(MP4)</b>까지 만들어요.</p>
          <div class="sns-media-btns">
            <button type="button" class="btn primary sns-big sns-make" data-make="photo">${S.ICON_PHOTO} 사진 만들기</button>
            <button type="button" class="btn primary sns-big sns-make" data-make="video">${S.ICON_VIDEO} 영상 만들기</button>
          </div>
          <p class="tiny muted mt-s">다른 AI 도구에서 직접 만들 문장만 필요하면: <a href="#" data-media="photo">사진 프롬프트</a> · <a href="#" data-media="video">동영상 프롬프트</a></p>
        </section>
      </div>`;
    };
    const markDone = (key, s) => { const t = snsResEl.querySelector(`[data-t-${key}]`); if (t) { t.textContent = `${s}초`; t.classList.remove('hidden'); } };

    /* 인스타 부분 채우기 */
    const fillInsta = (ig, topic) => {
      const box = snsResEl.querySelector('[data-ig-body]');
      if (!box) return;
      snsSlides = (ig.slides || []).map(S.cleanSlide).filter(Boolean).slice(0, 10);
      if (!snsSlides.length) snsSlides = [topic];
      snsCards = [];
      const igFullText = S.cleanCaption(`${ig.caption || ''}\n\n${(ig.hashtags || []).join(' ')}`);
      const defAt = new Date(Date.now() + 86400000); defAt.setHours(10, 0, 0, 0);
      box.innerHTML = `
          <p class="sns-hint">이렇게 만들었어요. 카드를 누르면 크게 보입니다.</p>
          <div class="sns-cards" data-cards></div>
          <details class="sns-opts"><summary>글 내용 보기 · 고치기</summary>
            <label class="fld mt-s"><span>인스타 글 (해시태그 포함)</span><textarea rows="7" id="sns-ig-text">${esc(igFullText)}</textarea></label>
            ${snsSlides.map((s, i) => `<label class="fld"><span>카드 ${i + 1}장 문구</span><textarea rows="2" data-slide="${i}">${esc(s)}</textarea></label>`).join('')}
            <button type="button" class="btn sm ghost" data-redraw>${I('refresh', 'xs')} 카드 다시 그리기</button>
          </details>
          ${snsTop ? `<button type="button" class="btn primary sns-big sns-go" data-ig-now>${I('send')} 인스타에 올리기</button>
          <div class="sns-done-box hidden" data-ig-done></div>` : ''}
          <div class="sns-sub-actions"><button type="button" class="btn ghost sns-mid" data-regen>${I('refresh', 'xs')} 마음에 안 들면 다시 만들기</button></div>
          <details class="sns-opts"><summary>더보기 (시간 정해서 올리기 · 복사 · 이미지 저장)</summary>
            ${snsTop ? `<div class="sns-pub mt-s"><span>이 시간에 자동으로 올리기</span>
              <input type="datetime-local" data-ig-at value="${localInput(defAt)}" aria-label="예약 시각">
              <button type="button" class="btn ghost" data-ig-sched>${I('calendar', 'xs')} 예약</button></div>` : ''}
            <div class="row gap-s wrap mt-s">
              <button type="button" class="btn ghost sm" data-copy-ig>글 복사</button>
              ${snsTop ? `<button type="button" class="btn ghost sm" data-save-cards>${I('download', 'xs')} 카드 이미지 저장</button>` : ''}
              <a class="btn ghost sm" href="https://www.instagram.com/wooriduri.center/" target="_blank" rel="noopener noreferrer">인스타 열기</a>
            </div>
          </details>`;
      drawCards();
      const q = (s) => box.querySelector(s);
      q('[data-redraw]')?.addEventListener('click', () => {
        snsSlides = [...box.querySelectorAll('[data-slide]')].map((t) => t.value.trim()).filter(Boolean);
        drawCards();
      });
      q('[data-regen]')?.addEventListener('click', () => { if (lastReq) runGenerate(lastReq); });
      q('[data-copy-ig]')?.addEventListener('click', async () => { await copyText(q('#sns-ig-text').value); WD.ui.toast('인스타 글을 복사했습니다.'); });
      q('[data-save-cards]')?.addEventListener('click', () => WD.sec.exportDoc({ type: 'sns', title: `인스타 카드_${topic}` }, 'JPG', async () => {
        if (!snsCards.length) throw new Error('카드 이미지를 아직 만드는 중입니다.');
        for (let i = 0; i < snsCards.length; i++) {
          const blob = await (await fetch(snsCards[i].dataUrl)).blob();
          WD.sec.saveBlob(blob, `우리두리_${topic.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 30)}_${i + 1}.jpg`);
          await new Promise((r) => setTimeout(r, 300));
        }
      }));
      /* 딸깍 한 번으로 인스타 게시 (확인창 없음 — 위에 보이는 카드 그대로 올라감) */
      q('[data-ig-now]')?.addEventListener('click', async (e) => {
        const b = e.currentTarget;
        if (!S.botReady()) { WD.ui.toast('인스타 연결이 아직 안 되어 있어요. 관리자에게 연결을 부탁해 주세요.', 'error'); openBotSettings(); return; }
        if (!snsCards.length) { WD.ui.toast('카드를 만드는 중이에요. 잠깐만 기다렸다가 다시 눌러 주세요.'); return; }
        b.disabled = true; b.innerHTML = `${I('refresh', 'spin')} 올리는 중이에요… (최대 1분)`;
        try {
          const r = await S.publishNow({ caption: q('#sns-ig-text')?.value || igFullText, cards: snsCards, keyword: topic });
          b.classList.add('hidden');
          const done = q('[data-ig-done]');
          done.classList.remove('hidden');
          done.innerHTML = `<div class="sns-done-big">${I('check')} 인스타에 올라갔어요!</div>${r.permalink ? `<a class="btn ghost sns-mid" href="${esc(r.permalink)}" target="_blank" rel="noopener noreferrer">인스타에서 보기</a>` : ''}`;
          loadQueue();
        } catch (err) {
          WD.ui.toast(err.message, 'error'); if (err.needSetup) openBotSettings();
          b.disabled = false; b.innerHTML = `${I('send')} 다시 올려 보기`;
        }
      });
      q('[data-ig-sched]')?.addEventListener('click', async (e) => {
        const b = e.currentTarget;
        try {
          if (!snsCards.length) throw new Error('카드를 만드는 중이에요. 잠깐만 기다렸다가 다시 눌러 주세요.');
          if (!S.botReady()) { WD.ui.toast('인스타 연결이 아직 안 되어 있어요.', 'error'); openBotSettings(); return; }
          const at = q('[data-ig-at]').value;
          b.disabled = true;
          await S.schedule({ at, caption: q('#sns-ig-text')?.value || igFullText, cards: snsCards, keyword: topic });
          WD.ui.toast(`${fmtAt(new Date(at).toISOString())}에 자동으로 올라가도록 예약했어요.`);
          b.innerHTML = `${I('check', 'xs')} 예약됨`;
          loadQueue();
        } catch (err) {
          WD.ui.toast(err.message, 'error'); if (err.needSetup) openBotSettings();
          b.disabled = false;
        }
      });
    };

    /* 블로그 부분 채우기: ① 제목 복사 + 열기 → ② 본문 복사 → ③ 완료 */
    const fillBlog = (bl, topic) => {
      const box = snsResEl.querySelector('[data-bl-body]');
      if (!box) return;
      const blHtml = sanitizeHtml(bl.html);
      box.innerHTML = `
          <p class="sns-hint">제목: <b data-bl-title-view>${esc(bl.title || topic)}</b></p>
          <details class="sns-opts"><summary>블로그 글 미리보기 · 제목 고치기</summary>
            <label class="fld mt-s"><span>제목</span><input id="sns-bl-title" value="${esc(bl.title || topic)}"></label>
            <div class="ai-draft-preview" style="max-height:320px">${blHtml}</div>
          </details>
          <ol class="sns-blog-steps">
            <li data-bstep="1" class="now"><button type="button" class="btn primary sns-big" data-bl-a>① 제목 복사하고 블로그 열기</button>
              <p class="sns-hint">새 창이 열리면 <b>제목 칸</b>을 누르고 <kbd>Ctrl</kbd> + <kbd>V</kbd> (붙여넣기)</p></li>
            <li data-bstep="2"><button type="button" class="btn primary sns-big" data-bl-b>② 본문 복사하기</button>
              <p class="sns-hint">블로그 창의 <b>본문 칸</b>을 누르고 <kbd>Ctrl</kbd> + <kbd>V</kbd> → 오른쪽 위 <b>[발행]</b> 누르기</p></li>
            <li data-bstep="3"><button type="button" class="btn ghost sns-mid" data-bl-c>${I('check')} 다 올렸어요</button></li>
          </ol>
          <div class="sns-done-box hidden" data-bl-done></div>
          <div class="row gap-s wrap mt-s">
            ${snsTop ? `<button type="button" class="btn ghost sm" data-bl-queue>나중에 올리기 (대기 목록에 저장)</button>` : ''}
            ${writable.length ? `<button type="button" class="btn ghost sm" data-save-bl>${I('doc', 'xs')} 문서함 저장</button>` : ''}
          </div>
          <p class="tiny muted mt-s">네이버는 자동 올리기를 막아 두어(2020년 글쓰기 API 종료) 붙여넣기와 [발행]만 직접 해 주세요.</p>`;
      const q = (s) => box.querySelector(s);
      const blTitle = () => (q('#sns-bl-title')?.value || '').trim() || bl.title || topic;
      q('#sns-bl-title')?.addEventListener('input', () => { const v = q('[data-bl-title-view]'); if (v) v.textContent = blTitle(); });
      const setStep = (k) => box.querySelectorAll('[data-bstep]').forEach((li) => {
        const s = +li.dataset.bstep; li.classList.toggle('now', s === k); li.classList.toggle('done', s < k);
      });
      q('[data-bl-a]')?.addEventListener('click', async () => { await S.blogOpenWithTitle(blTitle()); setStep(2); });
      q('[data-bl-b]')?.addEventListener('click', async () => { await S.blogCopyBody({ html: blHtml, tags: bl.tags || [] }); setStep(3); });
      q('[data-bl-c]')?.addEventListener('click', () => {
        setStep(4);
        const d = q('[data-bl-done]'); d.classList.remove('hidden');
        d.innerHTML = `<div class="sns-done-big">${I('check')} 수고하셨어요! 블로그에 올라갔어요</div>`;
        if (snsTop) S.blogDrafts.add({ keyword: topic, title: blTitle(), html: blHtml, tags: bl.tags || [], plannedAt: '', done: true, doneAt: new Date().toISOString() });
        renderBlogQ();
      });
      q('[data-bl-queue]')?.addEventListener('click', (e) => {
        S.blogDrafts.add({ keyword: topic, title: blTitle(), html: blHtml, tags: bl.tags || [], plannedAt: '' });
        e.currentTarget.disabled = true; e.currentTarget.textContent = '대기 목록에 저장됨';
        renderBlogQ(); WD.ui.toast('블로그 대기 목록에 저장했어요. [더 많은 기능]에서 볼 수 있어요.');
      });
      q('[data-save-bl]')?.addEventListener('click', () => {
        const d = WD.wf.createDoc({
          title: blTitle() || '블로그 원고', kind: 'doc', folderId: writable[0].id, content: blHtml || '<p></p>',
          docDate: today, memo: bl.summary || '', tags: ['블로그', ...(bl.tags || [])], note: '우리두리 AI 블로그 자동 작성',
        });
        WD.ui.toast('블로그 원고를 문서함에 저장했습니다.');
        WD.app.go(`#/doc/${d.id}`);
      });
    };

    const partError = (key, err) => {
      const box = snsResEl.querySelector(key === 'instagram' ? '[data-ig-body]' : '[data-bl-body]');
      if (!box) return;
      box.innerHTML = `<div class="alert alert-danger">${I('alert')}<span>${esc(err.message)}</span></div><button type="button" class="btn ghost sns-mid mt-s" data-part-retry>${I('refresh', 'xs')} 다시 만들기</button>`;
      box.querySelector('[data-part-retry]').addEventListener('click', () => { if (lastReq) runGenerate(lastReq); });
    };

    /* 글 만들기 (빠른 모드: 세 가지를 동시에 요청, 끝난 것부터 바로 표시) */
    let lastReq = null;
    const runGenerate = async (req) => {
      lastReq = req;
      const run = ++snsRun;
      snsBtn.disabled = true;
      renderSnsShell(req.channel, req.topic);
      snsResEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      let media = null;
      const mediaContext = () => `${req.topic}\n${req.keyPoints || ''}`;
      snsResEl.querySelectorAll('[data-media]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); S.openMediaModal(b.dataset.media, media, { topic: req.topic, context: mediaContext(), onUpdate: (mm) => { media = mm; } }); }));
      snsResEl.querySelectorAll('[data-make]').forEach((b) => b.addEventListener('click', () => {
        const opt = { topic: req.topic, context: mediaContext(), slides: snsSlides.slice(), onUpdate: (mm) => { media = mm; } };
        if (b.dataset.make === 'photo') WD.media.openPhotoMaker(media, opt); else WD.media.openVideoMaker(media, opt);
      }));
      const t0 = performance.now();
      const timerEl = snsResEl.querySelector('[data-timer] span');
      const tick = setInterval(() => { if (timerEl) timerEl.textContent = `${((performance.now() - t0) / 1000).toFixed(1)}초`; }, 100);
      const alive = () => run === snsRun;
      try {
        const out = await WD.gemini.generateSocialFast(req, {
          onInstagram: (ig, s) => { if (alive()) { fillInsta(ig, req.topic); markDone('ig', s); } },
          onBlog: (bl, s) => { if (alive()) { fillBlog(bl, req.topic); markDone('bl', s); } },
          onMedia: (m, s) => { if (alive()) { media = m; markDone('md', s); } },
          onError: (part, err) => { if (alive() && part !== 'media') partError(part, err); },
        });
        if (alive()) { const tm = snsResEl.querySelector('[data-timer]'); if (tm) tm.innerHTML = `${I('check', 'xs')} <span>${out.total}초 만에 완성</span> · "${esc(req.topic)}"`; }
      } catch (err) {
        if (alive()) {
          snsResEl.innerHTML = `<div class="alert alert-danger mb-s">${I('alert')}<span>${esc(err.message)}</span></div>`;
          if (err.isConfigError) WD.gemini.openSettingsModal(refreshStatus);
        }
      } finally {
        clearInterval(tick);
        if (alive()) snsBtn.disabled = false;
      }
    };
    snsForm.querySelectorAll('[data-chip]').forEach((c) => c.addEventListener('click', () => {
      const inp = snsForm.querySelector('[name="topic"]');
      inp.value = c.dataset.chip + ' '; inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
    }));
    snsForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(snsForm);
      const topic = String(fd.get('topic') || '').trim();
      if (!topic) return;
      runGenerate({ channel: fd.get('channel') || 'all', topic, target: fd.get('target'), keyPoints: fd.get('keyPoints'), cta: fd.get('cta'), tone: fd.get('tone') });
    });

    /* 키워드 예약 자동 업로드 (일괄) */
    el.querySelector('[data-b-run]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const prog = el.querySelector('[data-b-prog]');
      const kws = [...new Set(el.querySelector('[data-b-kws]').value.split('\n').map((s) => s.trim()).filter(Boolean))].slice(0, 14);
      if (!kws.length) { WD.ui.toast('키워드를 한 줄에 하나씩 넣어 주세요.', 'error'); return; }
      if (!S.botReady()) { WD.ui.toast('먼저 인스타 봇을 연결해 주세요.', 'error'); openBotSettings(); return; }
      const every = +el.querySelector('[data-b-every]').value || 7;
      const withBlog = el.querySelector('[data-b-blog]').value === '1';
      const time = el.querySelector('[data-b-time]').value || '10:00';
      const first = new Date(`${el.querySelector('[data-b-date]').value}T${time}:00`);
      if (isNaN(first)) { WD.ui.toast('첫 업로드 날짜를 확인해 주세요.', 'error'); return; }
      if (first.getTime() < Date.now() + 5 * 60000) { WD.ui.toast('첫 업로드 시각은 지금보다 5분 이상 뒤여야 합니다.', 'error'); return; }
      const plan = kws.map((k, i) => ({ k, at: new Date(first.getTime() + i * every * 86400000) }));
      const everyLabel = { 1: '매일', 2: '2일마다', 3: '3일마다', 7: '매주' }[every] || `${every}일마다`;
      if (!(await WD.ui.confirm('키워드 예약 자동 업로드', `${kws.length}개 키워드로 AI가 글과 카드뉴스를 만들어\n${fmtAt(first.toISOString())}부터 ${everyLabel} ${time}에 ${S.IG_HANDLE}에 자동으로 올립니다.\n마지막 업로드: ${fmtAt(plan[plan.length - 1].at.toISOString())}${withBlog ? '\n블로그 원고는 [블로그 발행 대기]에 저장됩니다.' : ''}`, { okText: '만들어 예약하기' }))) return;
      btn.disabled = true;
      let ok = 0; const fail = [];
      for (let i = 0; i < plan.length; i++) {
        const p = plan[i];
        prog.textContent = `${i + 1}/${plan.length} "${p.k}" 작성·예약 중…`;
        try {
          const res = await WD.gemini.generateSocialPost({ channel: withBlog ? 'all' : 'instagram', topic: p.k });
          const ig = res.instagram || {};
          const slides = (ig.slides || []).map(S.cleanSlide).filter(Boolean);
          const cards = await S.renderCards(slides.length ? slides : [p.k]);
          await S.schedule({ at: p.at, caption: `${ig.caption || ''}\n\n${(ig.hashtags || []).join(' ')}`, cards, keyword: p.k });
          if (withBlog && res.blog?.title) S.blogDrafts.add({ keyword: p.k, title: res.blog.title, html: sanitizeHtml(res.blog.html), tags: res.blog.tags || [], plannedAt: p.at.toISOString() });
          ok++;
        } catch (err) {
          fail.push(`${p.k}: ${err.message}`);
          if (err.isConfigError || err.needSetup) break;
        }
        if (i < plan.length - 1) await new Promise((r) => setTimeout(r, 1500));
      }
      prog.textContent = `완료: ${ok}건 예약${fail.length ? ` · 실패 ${fail.length}건 (${fail[0]})` : ''}`;
      WD.ui.toast(fail.length ? `${ok}건 예약, ${fail.length}건 실패` : `${ok}건을 예약했습니다.`, fail.length ? 'error' : 'ok');
      if (ok) el.querySelector('[data-b-kws]').value = kws.filter((k) => fail.some((f) => f.startsWith(k + ':'))).join('\n');
      btn.disabled = false;
      loadQueue(); renderBlogQ();
    });

    if (snsTop) { refreshBot(); loadQueue(); renderBlogQ(); }
  };
})();
