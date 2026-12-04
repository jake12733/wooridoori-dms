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
    const tab = ['chat', 'autodoc', 'sns'].includes(query.tab) ? query.tab : 'chat';
    const chatKey = `wd_ai_chat_${u.id}`;
    const writable = WD.db.folders.filter((f) => WD.sec.folderAccess(f, u) === 'edit');
    const today = WD.ymd();

    let messages = [];
    try { messages = JSON.parse(localStorage.getItem(chatKey) || '[]'); } catch (e) { messages = []; }
    const saveChat = () => {
      for (let keep = 30; keep >= 2; keep -= 6) {
        try { localStorage.setItem(chatKey, JSON.stringify(messages.slice(-keep))); return; } catch (e) { /* retry smaller */ }
      }
    };

    let autoDocResult = null;
    let snsResult = null;

    el.innerHTML = `<div class="page">
      <div class="page-head">
        <div>
          <h1>${I('sparkles')} 우리두리 AI</h1>
          <p class="muted">자체 사내 AI 비서 · 자동 문서 제작 · 인스타/블로그 자동 작성 및 업로드</p>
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
          </div>
          <form class="ai-composer" id="ai-chat-form">
            <textarea id="ai-chat-input" rows="2" placeholder="질문이나 업무 지시를 입력하세요… (Shift+Enter 줄바꿈, Enter 전송)"></textarea>
            <button type="submit" class="btn primary" id="ai-chat-send">${I('send')} 전송</button>
          </form>
        </div>
      </section>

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

      <!-- 3. 인스타 · 블로그 자동 작성 및 업로드 -->
      <section class="ai-panel ${tab === 'sns' ? '' : 'hidden'}" data-ai-pane="sns">
        <div class="card mb-s">
          <form id="ai-sns-form">
            <div class="grid2">
              <label class="fld"><span>생성 채널</span><select name="channel">
                <option value="all">인스타그램 + 네이버 블로그 동시 생성</option>
                <option value="instagram">인스타그램만</option>
                <option value="blog">네이버 블로그만</option>
              </select></label>
              <label class="fld"><span>주제 *</span><input name="topic" placeholder="예) 겨울방학 특강 수강생 모집 안내"></label>
              <label class="fld"><span>타겟 독자</span><input name="target" placeholder="예) 초등학생 학부모, 지역 주민"></label>
              <label class="fld"><span>문체 / 톤</span><input name="tone" value="따뜻하고 신뢰감 있는 협동조합 톤"></label>
            </div>
            <label class="fld"><span>핵심 전달 사항</span><textarea name="keyPoints" rows="3" placeholder="일정, 장소, 혜택, 교육 특징 등 꼭 들어갈 내용을 적어 주세요."></textarea></label>
            <div class="grid2">
              <label class="fld"><span>행동 유도 (CTA)</span><input name="cta" placeholder="예) 프로필 링크 및 전화 문의 000-0000"></label>
              <label class="fld"><span>이미지 공개 URL (인스타 자동 업로드 시 선택)</span><input type="url" name="imageUrl" placeholder="https://... (웹훅 연동 시 사용)"></label>
            </div>
            <button type="submit" class="btn primary lg" id="ai-sns-btn">${I('sparkles')} 인스타 · 블로그 글 자동 작성</button>
          </form>
        </div>
        <div id="ai-sns-result"></div>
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
          <div class="ai-msg-meta"><b>${m.role === 'user' ? esc(u.name) : '우리두리 AI'}</b>${m.model ? `<span class="tag">${esc(m.model)}</span>` : ''}</div>
          ${m.thoughts ? `<details class="ai-think"><summary>사고 과정 보기 (Thinking)</summary><div class="ai-think-body">${formatMdLight(m.thoughts)}</div></details>` : ''}
          <div class="ai-msg-body">${formatMdLight(m.text)}</div>
          ${m.sns ? `<div class="ai-res mt-s">
            ${m.sns.instagram?.caption ? `<div class="ai-row"><div><b>인스타그램 초안</b><p class="tiny mt-xs pre">${esc(m.sns.instagram.caption)}\n${esc((m.sns.instagram.hashtags || []).join(' '))}</p></div><div class="row gap-s wrap"><button type="button" class="btn sm primary" data-chat-pub="${idx}:instagram">${I('send', 'xs')} 인스타 자동 업로드</button><button type="button" class="btn sm ghost" data-chat-copy-ig="${idx}">복사</button></div></div>` : ''}
            ${m.sns.blog?.title ? `<div class="ai-row"><div><b>블로그 초안: ${esc(m.sns.blog.title)}</b><p class="tiny muted mt-xs">${esc(m.sns.blog.summary || '')}</p></div><div class="row gap-s wrap"><button type="button" class="btn sm primary" data-chat-pub="${idx}:blog">${I('send', 'xs')} 블로그 자동 업로드</button><button type="button" class="btn sm ghost" data-chat-copy-bl="${idx}">복사</button><a class="btn sm ghost" href="https://blog.naver.com/wooriduri1004" target="_blank" rel="noopener noreferrer">블로그 열기</a></div></div>` : ''}
          </div>` : ''}
          ${m.autoDoc ? `<div class="ai-res mt-s"><div class="ai-row"><div><b>자동 제작 문서: ${esc(m.autoDoc.title)}</b><p class="tiny muted mt-xs">${esc(m.autoDoc.summary || '')}</p></div>${writable.length ? `<button type="button" class="btn sm primary" data-chat-regdoc="${idx}">${I('save', 'xs')} 문서함에 바로 등록</button>` : ''}</div></div>` : ''}
          ${m.role === 'model' ? `<div class="ai-msg-actions">
            <button type="button" class="btn sm ghost" data-copy-msg="${idx}">복사</button>
            ${writable.length ? `<button type="button" class="btn sm ghost" data-save-msg="${idx}">${I('doc', 'xs')} 문서함에 저장</button>` : ''}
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
      logEl.querySelectorAll('[data-chat-pub]').forEach((b) => b.addEventListener('click', async () => {
        const [idxStr, ch] = b.dataset.chatPub.split(':');
        const sns = messages[+idxStr]?.sns;
        if (!sns) return;
        b.disabled = true;
        try {
          const payload = ch === 'instagram'
            ? { caption: `${sns.instagram.caption || ''}\n\n${(sns.instagram.hashtags || []).join(' ')}`.trim(), hashtags: sns.instagram.hashtags || [], slides: sns.instagram.slides || [] }
            : { title: sns.blog.title || '', html: sns.blog.html || '', summary: sns.blog.summary || '', tags: sns.blog.tags || [] };
          await WD.gemini.publishSocialPost({ channel: ch, payload });
          WD.ui.toast(`${ch === 'instagram' ? '인스타그램' : '블로그'} 자동 업로드를 전송했습니다!`);
        } catch (err) {
          WD.ui.toast(err.message, 'error');
          if (err.message.includes('웹훅')) WD.gemini.openSnsSettingsModal();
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
      logEl.querySelectorAll('[data-save-msg]').forEach((b) => b.addEventListener('click', () => {
        const msg = messages[+b.dataset.saveMsg];
        const html = msg.text.split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join('');
        const d = WD.wf.createDoc({
          title: `AI 답변 정리 ${WD.ymd()}`,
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

    const submitChat = async (overrideText = null) => {
      const text = (overrideText !== null ? overrideText : chatInput.value).trim();
      if (!text) return;
      if (overrideText === null) chatInput.value = '';
      messages.push({ role: 'user', text });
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
        const isSns = /(블로그|인스타|포스팅|피드).*(작성|써|올려|업로드|만들)/.test(text);
        const isAutoDoc = !isSns && /(문서|보고서|공문|안내문|회의록|계획서|가정통신문).*(작성|만들|제작|생성)/.test(text);
        if (isSns) {
          const ch = /인스타/.test(text) && !/블로그/.test(text) ? 'instagram' : (/블로그/.test(text) && !/인스타/.test(text) ? 'blog' : 'all');
          const sns = await WD.gemini.generateSocialPost({ channel: ch, topic: text, keyPoints: text });
          const summaryMsg = `${ch === 'instagram' ? '인스타그램' : ch === 'blog' ? '네이버 블로그' : '인스타그램·블로그'} 원고를 자동 생성했습니다. 아래 버튼으로 바로 자동 업로드(웹훅 연동 시)하거나 복사해 발행하실 수 있습니다.`;
          messages.push({ role: 'model', text: summaryMsg, sns, model: WD.gemini.getStatus().model });
        } else if (isAutoDoc) {
          const autoDoc = await WD.gemini.autoCreateDocContent({ docType: '실무 문서', title: '', folderName: writable[0]?.name || '수업·운영', docDate: today, keyPoints: text });
          messages.push({ role: 'model', text: `'${autoDoc.title}' 문서를 자동 제작했습니다. 아래 [문서함에 바로 등록] 버튼을 누르면 즉시 저장되고 편집 화면으로 이동합니다.`, autoDoc, model: WD.gemini.getStatus().model });
        } else {
          const res = await WD.gemini.chat({ messages, thinking, useCompanyContext, user: u });
          messages.push({ role: 'model', text: res.text, thoughts: res.thoughts, model: res.model });
        }
        saveChat();
        renderChat();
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

    /* ---------------- 3. 인스타 · 블로그 자동 작성 & 업로드 ---------------- */
    const snsForm = el.querySelector('#ai-sns-form');
    const snsBtn = el.querySelector('#ai-sns-btn');
    const snsResEl = el.querySelector('#ai-sns-result');

    snsForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(snsForm);
      const channel = fd.get('channel');
      const imageUrl = String(fd.get('imageUrl') || '').trim();
      snsBtn.disabled = true;
      snsResEl.innerHTML = `<div class="card"><div class="ai-loading">${I('refresh', 'spin')} <span>인스타 · 블로그 콘텐츠를 자동 작성하고 있습니다…</span></div></div>`;
      try {
        snsResult = await WD.gemini.generateSocialPost({
          channel,
          topic: fd.get('topic'),
          target: fd.get('target'),
          keyPoints: fd.get('keyPoints'),
          cta: fd.get('cta'),
          tone: fd.get('tone'),
        });
        const showInsta = channel === 'all' || channel === 'instagram';
        const showBlog = channel === 'all' || channel === 'blog';
        const ig = snsResult.instagram || {};
        const bl = snsResult.blog || {};
        const igFullText = `${ig.caption || ''}\n\n${(ig.hashtags || []).join(' ')}`.trim();

        snsResEl.innerHTML = `<div class="${showInsta && showBlog ? 'grid2' : ''}">
          ${showInsta ? `<section class="card">
            <div class="card-head"><h3>인스타그램 초안</h3><span class="tag">Instagram</span></div>
            <label class="fld"><span>본문 + 해시태그</span><textarea rows="8" id="sns-ig-text">${esc(igFullText)}</textarea></label>
            ${(ig.slides || []).length ? `<div class="mb-s"><b class="tiny">카드뉴스 슬라이드 문구</b><ul class="tiny muted" style="padding-left:18px;margin:4px 0">${ig.slides.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>` : ''}
            <div class="row gap-s wrap">
              <button type="button" class="btn primary sm" data-pub="instagram">${I('send')} 자동 업로드</button>
              <button type="button" class="btn ghost sm" data-copy-ig>원클릭 복사</button>
              <a class="btn ghost sm" href="https://www.instagram.com/wooriduri.center/" target="_blank" rel="noopener noreferrer">인스타 열기</a>
            </div>
          </section>` : ''}
          ${showBlog ? `<section class="card">
            <div class="card-head"><h3>네이버 블로그 초안</h3><span class="tag">Naver Blog</span></div>
            <label class="fld"><span>제목</span><input id="sns-bl-title" value="${esc(bl.title || '')}"></label>
            <div class="tag-list mb-s">${(bl.tags || []).map((t) => `<span class="tag-chip">#${esc(t)}</span>`).join('')}</div>
            <div class="ai-draft-preview" style="max-height:260px">${bl.html || ''}</div>
            <div class="row gap-s wrap mt-s">
              <button type="button" class="btn primary sm" data-pub="blog">${I('send')} 자동 업로드</button>
              <button type="button" class="btn ghost sm" data-copy-bl>제목·본문 복사</button>
              <a class="btn ghost sm" href="https://blog.naver.com/wooriduri1004" target="_blank" rel="noopener noreferrer">블로그 열기</a>
              ${writable.length ? `<button type="button" class="btn ghost sm" data-save-bl>${I('doc', 'xs')} 문서함 저장</button>` : ''}
            </div>
          </section>` : ''}
        </div>`;

        snsResEl.querySelector('[data-copy-ig]')?.addEventListener('click', async () => {
          await copyText(snsResEl.querySelector('#sns-ig-text').value);
          WD.ui.toast('인스타그램 본문·해시태그를 복사했습니다.');
        });
        snsResEl.querySelector('[data-copy-bl]')?.addEventListener('click', async () => {
          const tmp = document.createElement('div');
          tmp.innerHTML = bl.html || '';
          const plain = `${snsResEl.querySelector('#sns-bl-title').value}\n\n${tmp.innerText || tmp.textContent || ''}`;
          await copyText(plain);
          WD.ui.toast('블로그 제목과 본문을 복사했습니다.');
        });
        snsResEl.querySelector('[data-save-bl]')?.addEventListener('click', () => {
          const d = WD.wf.createDoc({
            title: snsResEl.querySelector('#sns-bl-title').value.trim() || '블로그 원고',
            kind: 'doc',
            folderId: writable[0].id,
            content: bl.html || '<p></p>',
            docDate: today,
            memo: bl.summary || '',
            tags: ['블로그', ...(bl.tags || [])],
            note: '우리두리 AI 블로그 자동 작성',
          });
          WD.ui.toast('블로그 원고를 문서함에 저장했습니다.');
          WD.app.go(`#/doc/${d.id}`);
        });
        snsResEl.querySelectorAll('[data-pub]').forEach((b) => b.addEventListener('click', async () => {
          const ch = b.dataset.pub;
          b.disabled = true;
          try {
            const payload = ch === 'instagram'
              ? { caption: snsResEl.querySelector('#sns-ig-text').value, hashtags: ig.hashtags || [], slides: ig.slides || [], imageUrl }
              : { title: snsResEl.querySelector('#sns-bl-title').value, html: bl.html || '', summary: bl.summary || '', tags: bl.tags || [] };
            await WD.gemini.publishSocialPost({ channel: ch, payload });
            WD.ui.toast(`${ch === 'instagram' ? '인스타그램' : '블로그'} 자동 업로드 요청을 전송했습니다!`);
          } catch (err) {
            WD.ui.toast(err.message, 'error');
            if (err.message.includes('웹훅')) WD.gemini.openSnsSettingsModal();
          } finally {
            b.disabled = false;
          }
        }));
      } catch (err) {
        snsResEl.innerHTML = `<div class="alert alert-danger">${I('alert')}<span>${esc(err.message)}</span></div>`;
        if (err.isConfigError) WD.gemini.openSettingsModal(refreshStatus);
      } finally {
        snsBtn.disabled = false;
      }
    });
  };
})();
