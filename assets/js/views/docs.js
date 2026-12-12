/* =========================================================================
 * 통합 문서함 · 문서 뷰어/편집기 · 새 문서 · 양식 템플릿 보관함 · 원클릭 발송
 * ========================================================================= */
(function () {
  const WD = window.WD;
  const V = (WD.views = WD.views || {});
  const I = (n, c) => WD.icon(n, c);
  const esc = WD.esc;

  /* ---------- 공통 헬퍼 ---------- */
  WD.bindDD = (el) => {
    el.querySelectorAll('[data-dd]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const m = el.querySelector(`[data-ddm="${b.dataset.dd}"]`);
      const open = m.classList.contains('open');
      document.querySelectorAll('.dd-menu.open').forEach((x) => x.classList.remove('open'));
      if (!open) m.classList.add('open');
    }));
  };
  const closeAllDD = () => document.querySelectorAll('.dd-menu.open').forEach((x) => x.classList.remove('open'));
  document.addEventListener('click', closeAllDD);

  WD.folderOptions = (u, { mode = 'edit', selected = '' } = {}) => WD.db.folders
    .filter((f) => { const a = WD.sec.folderAccess(f, u); return mode === 'edit' ? a === 'edit' : a !== 'none'; })
    .map((f) => `<option value="${f.id}" ${f.id === selected ? 'selected' : ''}>${f.ceoOnly ? '🔒 ' : ''}${esc(f.name)}</option>`).join('');

  const visibleDocs = (u) => WD.db.documents.filter((d) => WD.sec.canView(d, u));

  /* ---------- 반출(내보내기) ---------- */
  const FORMATS = { sheet: [['xlsx', '엑셀 (.xlsx)'], ['csv', 'CSV (.csv)'], ['gsheet', '구글 시트'], ['pdf', 'PDF (.pdf)'], ['hwpx', '한글 (.hwpx)'], ['pptx', '파워포인트 (.pptx)'], ['png', '이미지 (.png)'], ['html', '웹페이지 (.html)'], ['txt', '텍스트 (.txt)'], ['md', '마크다운 (.md)']], doc: [['pdf', 'PDF (.pdf)'], ['hwpx', '한글 (.hwpx)'], ['xlsx', '엑셀 (.xlsx, 표)'], ['gsheet', '구글 시트 (표)'], ['docx', '한글·워드용 (.docx)'], ['pptx', '파워포인트 (.pptx)'], ['png', '이미지 (.png)'], ['jpg', '이미지 (.jpg)'], ['csv', 'CSV (.csv, 표)'], ['txt', '텍스트 (.txt)'], ['md', '마크다운 (.md)'], ['html', '웹페이지 (.html)'], ['doc', 'Word 호환 (.doc)']], hwp: [['hwp', '한글 (.hwp)'], ['hwpx', '한글 (.hwpx)']], file: [['original', '원본 파일']] };
  async function exportDoc(d, fmt, live) {
    if (WD.fmtx && (fmt === 'gsheet' || WD.fmtx.handles(d.kind, fmt)) && !(fmt === 'pdf' && d.kind === 'doc' && live?.isDirty?.())) {
      if (live?.isDirty?.()) { WD.ui.toast('저장하지 않은 변경이 있습니다. [새 버전 저장] 후 내보내 주세요.', 'error'); return false; }
      return WD.fmtx.run(d, fmt);
    }
    return WD.sec.exportDoc(d, fmt.toUpperCase(), async () => {
      const v = WD.latest(d.id); const base = d.title.replace(/[\\/:*?"<>|]/g, '_');
      if (d.kind === 'sheet') {
        const data = live?.getData?.() || v.content;
        const blob = fmt === 'csv' ? WD.editors.sheet.toCsvBlob(data) : await WD.editors.sheet.toXlsxBlob(data);
        WD.sec.saveBlob(blob, `${base}.${fmt}`);
      } else if (d.kind === 'doc') {
        const html = live?.getHTML?.() || v.content;
        const blob = fmt === 'pdf' ? await WD.editors.doc.toPdfBlob(d.title, html) : WD.editors.doc.toWordBlob(d.title, html);
        WD.sec.saveBlob(blob, `${base}.${fmt}`);
      } else if (d.kind === 'hwp' && live?.exportBytes) {
        const bytes = await live.exportBytes(fmt);
        WD.sec.saveBlob(new Blob([bytes], { type: fmt === 'hwpx' ? 'application/vnd.hancom.hwpx' : 'application/x-hwp' }), `${base}.${fmt}`);
      } else {
        const rec = await WD.files.get(v.content?.fileId);
        if (!rec) throw new Error('원본 파일이 이 브라우저 저장소에 없습니다.');
        WD.sec.saveBlob(rec.blob, rec.name);
      }
    });
  }
  WD.exportDoc = exportDoc;

  function exportMenu(d, live) {
    const u = WD.auth.currentRaw();
    if (!WD.sec.canExport(u)) { exportDoc(d, 'blocked'); return; }
    const fm = d.kind === 'hwp' && !live ? [['original', '저장된 한글 원본']] : FORMATS[d.kind];
    const m = WD.ui.modal({ title: '파일 반출 (대표 전용)', hideOk: true, cancelText: '닫기',
      body: `<p class="muted">반출 시 감사 로그에 사용자·일시·형식이 기록됩니다. PDF에는 시스템 브랜딩과 출력자가 표기됩니다.</p><div class="fmt-grid">${fm.map(([k, l]) => `<button class="btn ghost" data-fmt="${k}">${I('download')} ${l}</button>`).join('')}</div>` });
    m.el.querySelectorAll('[data-fmt]').forEach((b) => b.addEventListener('click', async () => { b.disabled = true; b.textContent = '내보내는 중…'; await exportDoc(d, b.dataset.fmt, live); m.close(); }));
  }

  /* ---------- 원클릭 발송 ---------- */
  function presetIcon(p) { return I(p.icon || ({ SUBMIT_CEO: 'stamp', REQUEST_USER: 'pen', SAVE_FOLDER: 'folder', BROADCAST: 'megaphone', DEPT: 'users' }[p.action] || 'send')); }
  function presetDesc(p) {
    if (p.action === 'REQUEST_USER') return `→ ${WD.userName(p.targetUserId)}`;
    if (p.action === 'SAVE_FOLDER') return `→ ${WD.folderPath(p.folderId)}`;
    if (p.action === 'DEPT') return `→ ${p.dept}`;
    return WD.wf.ACTION_LABEL[p.action];
  }
  WD.dispatchMenuHTML = (docId) => {
    const ps = WD.db.presets.filter((p) => p.action !== 'REQUEST_USER' || WD.user(p.targetUserId)?.status === 'ACTIVE');
    return `<div class="dd">
      <button class="btn accent" data-dd="dispatch-${docId}">${I('send')} 원클릭 발송</button>
      <div class="dd-menu preset-menu" data-ddm="dispatch-${docId}">
        <div class="dd-head"><b>발송 프리셋</b><small>클릭 즉시 발송·알림·이력 기록</small></div>
        ${ps.map((p) => `<button class="preset" data-preset="${p.id}" data-doc="${docId}">${presetIcon(p)}<span><b>${esc(p.name)}</b><small>${esc(presetDesc(p))}</small></span></button>`).join('')}
        <button class="preset custom" data-custom-dispatch="${docId}">${I('plus')}<span><b>직접 선택해서 발송…</b><small>선생님·부서·전체·폴더 지정, 프리셋 저장</small></span></button>
      </div></div>`;
  };
  WD.bindDispatch = (el, after) => {
    el.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation(); closeAllDD();
      const p = WD.db.presets.find((x) => x.id === b.dataset.preset);
      try {
        const r = WD.wf.dispatch(b.dataset.doc, p);
        WD.ui.toast(`'${p.name}' 발송 완료 → ${r.targets.map((t) => WD.userName(t)).join(', ') || '수신자 없음'}`);
        after ? after() : WD.app.refresh();
      } catch (err) { WD.ui.toast(err.message, 'error'); }
    }));
    el.querySelectorAll('[data-custom-dispatch]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); closeAllDD(); customDispatch(b.dataset.customDispatch, after); }));
  };
  function customDispatch(docId, after) {
    const u = WD.auth.current(); const db = WD.db;
    const users = WD.activeUsers().filter((x) => x.id !== u.id);
    const depts = [...new Set(users.map((x) => x.dept))];
    const m = WD.ui.modal({ title: '직접 선택해서 발송', okText: '즉시 발송', size: 'md',
      body: `<div class="grid2">
        <div><div class="fld-label">받는 사람</div>
          <div class="chk-list">${users.map((x) => `<label class="chk"><input type="checkbox" value="${x.id}" data-u data-dept="${esc(x.dept)}"> ${WD.ui.avatar(x, 22)} ${esc(x.name)} <small>${esc(x.title)} · ${esc(x.dept)}</small></label>`).join('')}</div>
          <div class="row gap-s wrap mt-s"><button type="button" class="chip" data-all>전체 선택</button>${depts.map((d) => `<button type="button" class="chip" data-dept-pick="${esc(d)}">${esc(d)}</button>`).join('')}</div>
        </div>
        <div>
          <label class="fld"><span>저장·공유할 폴더 (선택)</span><select data-folder><option value="">이동 안 함</option>${WD.folderOptions(u, { mode: 'edit' })}</select></label>
          <label class="fld"><span>메시지</span><textarea rows="3" data-msg placeholder="예) 내일까지 서명 부탁드립니다."></textarea></label>
          <label class="chk"><input type="checkbox" data-save> 이 설정을 발송 프리셋으로 저장</label>
          <input class="mt-s" data-pname placeholder="프리셋 이름 (예: 방과후팀 공지)">
        </div></div>`,
      onOk: (w) => {
        const targets = [...w.querySelectorAll('[data-u]:checked')].map((c) => c.value);
        const folderId = w.querySelector('[data-folder]').value;
        if (!targets.length && !folderId) throw new Error('받는 사람이나 폴더를 선택하세요.');
        const r = WD.wf.dispatch(docId, { name: '직접 선택 발송', action: 'CUSTOM' }, { targets, folderId, message: w.querySelector('[data-msg]').value });
        if (w.querySelector('[data-save]').checked) {
          const name = w.querySelector('[data-pname]').value.trim() || `맞춤 발송 ${db.presets.length + 1}`;
          WD.tx((d) => {
            if (targets.length === 1 && !folderId) d.presets.push({ id: WD.uid('p'), name, action: 'REQUEST_USER', targetUserId: targets[0] });
            else if (!targets.length && folderId) d.presets.push({ id: WD.uid('p'), name, action: 'SAVE_FOLDER', folderId });
            else { const dep = [...new Set(targets.map((t) => WD.user(t)?.dept))]; const all = WD.activeUsers().filter((x) => x.id !== u.id); if (targets.length === all.length) d.presets.push({ id: WD.uid('p'), name, action: 'BROADCAST' }); else if (dep.length === 1 && all.filter((x) => x.dept === dep[0]).length === targets.length) d.presets.push({ id: WD.uid('p'), name, action: 'DEPT', dept: dep[0] }); else WD.ui.toast('여러 명 개별 지정은 프리셋 대신 부서/전체 단위로 저장됩니다.', 'warn'); }
          });
        }
        WD.ui.toast(`발송 완료 → ${r.targets.map((t) => WD.userName(t)).join(', ') || '폴더 저장'}`);
        after ? after() : WD.app.refresh();
      } });
    m.el.querySelector('[data-all]').addEventListener('click', () => m.el.querySelectorAll('[data-u]').forEach((c) => (c.checked = true)));
    m.el.querySelectorAll('[data-dept-pick]').forEach((b) => b.addEventListener('click', () => m.el.querySelectorAll('[data-u]').forEach((c) => { if (c.dataset.dept === b.dataset.deptPick) c.checked = true; })));
  }

  /* ---------- + 문서 등록 (직접 작성 / 파일 올리기) ---------- */
  const catBadge = (fid) => { const f = WD.folder(fid); return f ? `<span class="cat-badge" style="--c:${f.color}">${f.ceoOnly ? '🔒 ' : ''}${esc(f.name)}</span>` : ''; };
  WD.catBadge = catBadge;

  function registerFlow(u, folderId, subDef = '') {
    const isCEO = WD.isTop(u);
    const writable = WD.db.folders.filter((f) => WD.sec.folderAccess(f, u) === 'edit');
    if (!writable.length) { WD.ui.toast('문서를 등록할 수 있는 분류가 없습니다.', 'warn'); return; }
    const def = writable.some((f) => f.id === folderId) ? folderId : (writable.find((f) => f.id === 'c_ops') || writable[0]).id;
    const catOpts = writable.map((f) => `<option value="${f.id}" ${f.id === def ? 'selected' : ''}>${f.ceoOnly ? '🔒 ' : ''}${esc(f.name)}</option>`).join('');
    const tpls = WD.db.templates.filter((t) => t.kind !== 'hwp' || isCEO);
    const today = WD.ymd();
    const textToHtml = (txt) => String(txt || '').trim().split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join('') || '<p></p>';
    let aiState = { analysis: null, draftHtml: '' };

    const m = WD.ui.modal({ title: '새 문서 · 항목 등록', okText: '등록하기', size: 'lg',
      body: `<div class="reg-choice">
          <button type="button" class="reg-opt active" data-mode="write">${I('pen')}<b>직접 작성</b><small>웹에서 바로 작성해요</small></button>
          <button type="button" class="reg-opt" data-mode="file">${I('upload')}<b>파일 올리기</b><small>한글·엑셀·워드·PDF·사진 등</small></button>
        </div>
        <div data-pane="write">
          <div class="fld"><span>어떤 문서인가요?</span><div class="kind-pick">
            <label><input type="radio" name="kind" value="doc" checked><span>${WD.ui.kindIcon('doc')} 일반 문서</span></label>
            <label><input type="radio" name="kind" value="sheet"><span>${WD.ui.kindIcon('sheet')} 표·엑셀</span></label>
            ${isCEO ? `<label><input type="radio" name="kind" value="hwp"><span>${WD.ui.kindIcon('hwp')} 한글(HWP)</span></label>` : ''}
          </div></div>
          ${tpls.length ? `<label class="fld"><span>양식 (선택)</span><select data-tpl><option value="">빈 문서로 시작</option>${tpls.map((t) => `<option value="${t.id}" data-kind="${t.kind}">[${esc(t.category)}] ${esc(t.title)}</option>`).join('')}</select></label>` : ''}
        </div>
        <div data-pane="file" class="hidden">
          <label class="fld"><span>파일</span><input type="file" data-file></label>
          <p class="tiny muted">엑셀·워드는 웹에서 바로 고칠 수 있게 변환돼요. 올린 원본은 대표만 내려받을 수 있습니다.</p>
        </div>
        <div class="grid2">
          <label class="fld"><span>문서명 / 제목 *</span><input data-title placeholder="예) 12월 방과후 프로그램 결과보고서"></label>
          <label class="fld"><span>분류 / 사업 구분</span><select data-folder>${catOpts}</select></label>
          <label class="fld"><span>작성일 / 기준일</span><input type="date" data-date value="${today}"></label>
          <label class="fld"><span>상태</span><select data-status>
            <option value="DRAFT">작성 중 (초안)</option>
            <option value="PENDING">제출됨 (결재·검토 요청)</option>
            ${isCEO ? '<option value="APPROVED">승인·잠금 (완료)</option>' : ''}
          </select></label>
        </div>
        <label class="fld"><span>메모 / 주요 내용</span><textarea rows="3" data-memo placeholder="핵심 내용이나 메모를 입력하면 문서 초기 내용으로 반영되고, Gemini AI로 요약·분류·초안을 자동 생성할 수 있습니다."></textarea></label>
        <div class="grid2">
          <label class="fld"><span>태그 (쉼표로 구분)</span><input data-tags placeholder="예) 방과후, 결과보고, 12월"></label>
          <label class="fld"><span>첨부 / 참고 링크 (URL)</span><input type="url" data-ref-url placeholder="https://... (선택)"></label>
        </div>
        ${isCEO ? `<label class="fld"><span>🔒 세부 항목 (선택 · 대표·관리자만 보임)</span><select data-sub><option value="">지정 안 함</option>${WD.SUB_ITEMS.map((s) => `<option ${s === subDef ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>` : ''}
        <div class="ai-box" data-ai-box>
          <div class="ai-head">
            <div class="row gap-s center">${I('sparkles')}<b>Gemini AI 도우미</b><span class="tag" data-ai-badge>확인 중</span></div>
            <div class="row gap-s wrap">
              <button type="button" class="btn sm ghost" data-ai-analyze>${I('sparkles')} AI 분석·추천</button>
              <button type="button" class="btn sm ghost" data-ai-draft>${I('pen')} 초안 생성</button>
              <button type="button" class="btn sm ghost" data-ai-cfg>${I('cog')} 설정</button>
            </div>
          </div>
          <div class="ai-loading hidden" data-ai-load>${I('refresh', 'spin')} <span>Gemini가 문서 내용을 분석·생성하고 있습니다…</span></div>
          <div class="alert alert-danger slim hidden" data-ai-err></div>
          <div class="ai-res hidden" data-ai-res></div>
        </div>`,
      onOk: async (w) => {
        const mode = w.querySelector('.reg-opt.active').dataset.mode;
        const fid = w.querySelector('[data-folder]').value;
        const docDate = w.querySelector('[data-date]').value || today;
        const status = w.querySelector('[data-status]').value || 'DRAFT';
        const memo = w.querySelector('[data-memo]').value.trim();
        const tags = WD.wf.parseTags(w.querySelector('[data-tags]').value);
        const refUrl = w.querySelector('[data-ref-url]').value.trim();
        const aiMeta = aiState.analysis ? { ...aiState.analysis, updatedAt: WD.now() } : null;
        let title = w.querySelector('[data-title]').value.trim();
        if (mode === 'write') {
          const tplId = w.querySelector('[data-tpl]')?.value;
          const t = WD.db.templates.find((x) => x.id === tplId);
          const kind = t ? t.kind : w.querySelector('input[name=kind]:checked').value;
          if (kind === 'hwp' && !isCEO) throw new Error('한글(HWP) 작성은 대표만 가능합니다.');
          if (!title) title = t ? t.title : `새 ${kind === 'sheet' ? '표' : '문서'} ${docDate}`;
          let content;
          if (t) content = JSON.parse(JSON.stringify(t.content));
          else if (kind === 'sheet') content = [{ name: 'Sheet1' }];
          else if (kind === 'doc') content = aiState.draftHtml || textToHtml(memo);
          else content = { fileId: null };
          if (kind === 'hwp' && !content) content = { fileId: null };
          const d = WD.wf.createDoc({ title, kind, folderId: fid, content, note: t ? `양식 '${t.title}'에서 작성` : (aiState.draftHtml ? 'Gemini AI 초안으로 작성' : '직접 작성'), status, sub: w.querySelector('[data-sub]')?.value || '', docDate, memo, tags, refUrl, aiMeta });
          WD.ui.toast('새 항목을 등록했습니다.');
          WD.app.go(`#/doc/${d.id}`); return;
        }
        const f = w.querySelector('[data-file]').files[0]; if (!f) throw new Error('올릴 파일을 선택하세요.');
        if (!title) title = f.name.replace(/\.[^.]+$/, '');
        const ext = (f.name.split('.').pop() || '').toLowerCase();
        const fileId = await WD.files.put(f, { name: f.name });
        let kind = 'file', content = { fileId, name: f.name, size: f.size, type: f.type };
        if (['xlsx', 'xls', 'csv', 'ods'].includes(ext)) { kind = 'sheet'; content = await WD.editors.sheet.importFile(f); }
        else if (ext === 'docx') { kind = 'doc'; content = await WD.editors.doc.importDocx(f); }
        else if (['hwp', 'hwpx', 'hml'].includes(ext)) { kind = 'hwp'; }
        const d = WD.wf.createDoc({ title, kind, folderId: fid, content, note: `파일 올리기: ${f.name}`, status, sub: w.querySelector('[data-sub]')?.value || '', docDate, memo, tags, refUrl, aiMeta });
        WD.tx((db) => { const x = db.documents.find((y) => y.id === d.id); x.sourceFileId = fileId; WD.audit('DOC_UPLOAD', { type: 'document', id: d.id, name: title }, `${f.name} (${WD.ui.fileSize(f.size)}) → ${WD.folderPath(fid)}`); });
        WD.ui.toast('등록했습니다.');
        WD.app.go(`#/doc/${d.id}`);
      } });

    const w = m.el;
    w.querySelectorAll('.reg-opt').forEach((b) => b.addEventListener('click', () => {
      w.querySelectorAll('.reg-opt').forEach((x) => x.classList.toggle('active', x === b));
      w.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.mode));
    }));
    w.querySelector('[data-tpl]')?.addEventListener('change', (e) => { const k = e.target.selectedOptions[0]?.dataset.kind; if (k) { const r = w.querySelector(`input[name=kind][value=${k}]`); if (r) r.checked = true; } });

    // Gemini AI 도우미 바인딩
    const badgeEl = w.querySelector('[data-ai-badge]');
    const loadEl = w.querySelector('[data-ai-load]');
    const errEl = w.querySelector('[data-ai-err]');
    const resEl = w.querySelector('[data-ai-res]');
    const btnAnalyze = w.querySelector('[data-ai-analyze]');
    const btnDraft = w.querySelector('[data-ai-draft]');

    const refreshAiBadge = () => {
      const st = WD.gemini?.getStatus?.();
      if (!st) return;
      badgeEl.textContent = st.configured ? `${st.mode === 'proxy' ? '프록시' : st.model}` : '키 미설정';
      badgeEl.className = `tag ${st.configured ? 'ok' : 'lock'}`;
    };
    refreshAiBadge();

    const setLoading = (on) => {
      loadEl.classList.toggle('hidden', !on);
      btnAnalyze.disabled = on;
      btnDraft.disabled = on;
    };
    const showAiErr = (err) => {
      errEl.classList.remove('hidden');
      errEl.innerHTML = `${I('alert')}<span>${esc(err.message)}</span>${err.isConfigError ? ` <button type="button" class="btn sm ghost" data-open-cfg>AI 설정 열기</button>` : ''}`;
      errEl.querySelector('[data-open-cfg]')?.addEventListener('click', () => WD.gemini.openSettingsModal(refreshAiBadge));
    };
    const renderAiResult = () => {
      const a = aiState.analysis;
      const dHtml = aiState.draftHtml;
      if (!a && !dHtml) { resEl.classList.add('hidden'); return; }
      resEl.classList.remove('hidden');
      resEl.innerHTML = `
        ${a ? `<div class="ai-row"><div><b>추천 분류:</b> ${esc(a.recommendedFolderName)} <small class="muted">(${esc(a.recommendedFolderReason)})</small></div><button type="button" class="btn sm ghost" data-apply-cat>분류 적용</button></div>
        <div class="ai-row"><div><b>요약 · 정리된 메모:</b><p class="tiny mt-xs">${esc(a.organizedMemo || a.summary)}</p></div><button type="button" class="btn sm ghost" data-apply-memo>메모 적용</button></div>
        <div class="ai-row"><div><b>추출 키워드:</b> ${a.keywords.map((k) => `<span class="tag">#${esc(k)}</span>`).join(' ')}</div><button type="button" class="btn sm ghost" data-apply-tags>태그 적용</button></div>` : ''}
        ${dHtml ? `<div class="ai-row"><div><b>생성된 문서 초안:</b><div class="ai-draft-preview">${dHtml}</div></div><span class="tag ok">등록 시 본문 자동 반영</span></div>` : ''}
        ${a ? `<div class="row gap-s mt-s"><button type="button" class="btn sm primary" data-apply-all>${I('check')} 추천 결과 한 번에 적용</button></div>` : ''}`;

      resEl.querySelector('[data-apply-cat]')?.addEventListener('click', () => {
        const sel = w.querySelector('[data-folder]');
        if ([...sel.options].some((o) => o.value === a.recommendedFolderId)) { sel.value = a.recommendedFolderId; WD.ui.toast(`분류를 '${a.recommendedFolderName}'(으)로 적용했습니다.`); }
        else WD.ui.toast('현재 권한으로 해당 분류를 선택할 수 없습니다.', 'warn');
      });
      resEl.querySelector('[data-apply-memo]')?.addEventListener('click', () => {
        w.querySelector('[data-memo]').value = a.organizedMemo || a.summary;
        WD.ui.toast('메모 필드에 적용했습니다.');
      });
      resEl.querySelector('[data-apply-tags]')?.addEventListener('click', () => {
        const cur = WD.wf.parseTags(w.querySelector('[data-tags]').value);
        w.querySelector('[data-tags]').value = [...new Set([...cur, ...a.keywords])].join(', ');
        WD.ui.toast('태그 필드에 적용했습니다.');
      });
      resEl.querySelector('[data-apply-all]')?.addEventListener('click', () => {
        const sel = w.querySelector('[data-folder]');
        if ([...sel.options].some((o) => o.value === a.recommendedFolderId)) sel.value = a.recommendedFolderId;
        w.querySelector('[data-memo]').value = a.organizedMemo || a.summary;
        const cur = WD.wf.parseTags(w.querySelector('[data-tags]').value);
        w.querySelector('[data-tags]').value = [...new Set([...cur, ...a.keywords])].join(', ');
        WD.ui.toast('분류·메모·태그를 모두 적용했습니다.');
      });
    };

    w.querySelector('[data-ai-cfg]').addEventListener('click', () => WD.gemini.openSettingsModal(refreshAiBadge));
    btnAnalyze.addEventListener('click', async () => {
      errEl.classList.add('hidden');
      setLoading(true);
      try {
        aiState.analysis = await WD.gemini.analyzeDocument({
          title: w.querySelector('[data-title]').value.trim(),
          memo: w.querySelector('[data-memo]').value.trim(),
          docDate: w.querySelector('[data-date]').value,
          refUrl: w.querySelector('[data-ref-url]').value.trim(),
          folders: writable,
        });
        renderAiResult();
      } catch (err) { showAiErr(err); }
      finally { setLoading(false); }
    });
    btnDraft.addEventListener('click', async () => {
      errEl.classList.add('hidden');
      setLoading(true);
      try {
        const sel = w.querySelector('[data-folder]');
        const catName = sel.selectedOptions[0]?.textContent || '';
        aiState.draftHtml = await WD.gemini.generateDraft({
          title: w.querySelector('[data-title]').value.trim(),
          memo: w.querySelector('[data-memo]').value.trim(),
          categoryName: catName,
          docDate: w.querySelector('[data-date]').value,
          kind: 'doc',
        });
        renderAiResult();
        WD.ui.toast('문서 초안을 생성했습니다. 등록 시 본문에 자동 반영됩니다.');
      } catch (err) { showAiErr(err); }
      finally { setLoading(false); }
    });

    return m;
  }
  WD.registerFlow = registerFlow;

  /* =====================================================================
   * 통합 문서함 (단일 분류 · 요약 카드 · 5열 목록)
   * ===================================================================== */
  // 기존 세부 항목 (🔒 대표 전용 아래 서브 항목으로 유지)
  WD.SUB_ITEMS = ['근로계약', '위촉계약', '인사기록·제출서류', '증명서·확인서', '공문·안내문', '보고서', '출석부', '회의록', '매출', '지출·증빙', '정산', '보안서약', '개인정보'];
  WD.CEO_LINKS = [['#/finance', '경영·매출 장부', 'chart'], ['#/docs/c_ceo', '대표 전용 보안 폴더', 'lock'], ['#/workflow', '└ 결재·보완', 'flow'], ['#/vault', '퇴사자 보관함', 'vault'], ['#/audit', '보안 기록(감사 로그)', 'audit'], ['#/launcher', '바로가기 관리', 'rocket'], ['#/people', '직원·계정 관리', 'users'], ['#/contracts', '근로·위촉계약서', 'contract']];

  V.docs = (el, params, query, u) => {
    const db = WD.db;
    const isCEO = WD.isTop(u);
    const folderId = params.folder || 'all';
    const sub = query.sub || '';
    if (sub && !isCEO) { WD.auditTx('ACCESS_DENIED', { type: 'folder', name: sub }, '대표 전용 세부 항목 접근 시도'); V.forbidden(el); return; }
    const cur = WD.folder(folderId);
    if (cur?.ceoOnly && !isCEO) { WD.auditTx('ACCESS_DENIED', { type: 'folder', id: cur.id, name: cur.name }, '대표 전용 보안 폴더 접근 시도'); V.forbidden(el); return; }
    const docs = WD.api.documents.visible();
    const cats = db.folders.filter((f) => isCEO || !f.ceoOnly);
    const inCat = (d) => (sub ? d.sub === sub : (folderId === 'all' || d.folderId === folderId));
    const mine = (d) => d.ownerId === u.id || d.assigneeId === u.id;
    // 요약 카드: 대표=전체 결재 흐름 / 그 외=내 문서 기준
    const isPending = (d) => ['PENDING', 'RESUBMITTED'].includes(d.status) && (isCEO || mine(d));
    const isRevision = (d) => d.status === 'REVISION_REQUIRED' && (isCEO || mine(d));
    const base = docs.filter(inCat);
    const filter = query.f || 'all';
    let list = base.filter((d) => (filter === 'pending' ? isPending(d) : filter === 'revision' ? isRevision(d) : true));
    list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    const canExport = WD.sec.canExport(u);
    const qsF = (f) => { const p = new URLSearchParams(); if (sub) p.set('sub', sub); if (f !== 'all') p.set('f', f); const s = p.toString(); return `#/docs${folderId === 'all' ? '' : '/' + folderId}${s ? '?' + s : ''}`; };
    const canWriteHere = cur ? WD.sec.folderAccess(cur, u) === 'edit' : true;

    el.innerHTML = `<div class="page">
      <div class="page-head simple"><div><h1>${sub ? `🔒 대표 전용 › ${esc(sub)}` : cur ? `${cur.ceoOnly ? '🔒 ' : ''}${esc(cur.name)}` : '통합 문서함'}</h1>
        <p class="muted">${cur?.ceoOnly ? '대표만 볼 수 있는 보안 폴더입니다. 모든 문서가 웹 열람전용으로 보호됩니다.' : '문서를 고르면 바로 열려요. 새 문서는 오른쪽 [+ 문서 등록]을 누르세요.'}</p></div>
        <div class="row gap-s wrap">
          <div class="search-box">${I('search')}<input id="doc-q" placeholder="문서명 · 태그 · 메모로 찾기" value="${esc(query.q || '')}"></div>
          <button class="btn ghost" data-ai-settings title="Gemini API 키 · 프록시 설정">${I('sparkles')} AI 설정</button>
          ${canWriteHere ? `<button class="btn primary lg" data-register>${I('plus')} 문서 등록</button>` : ''}
        </div>
      </div>
      ${(WD.db.notices || []).length ? WD.noticeBoardHTML(u, { manage: false, limit: 3 }) : ''}
      <div class="sum-cards">
        <a class="sum-card s-pending ${filter === 'pending' ? 'active' : ''}" href="${qsF('pending')}">${I('stamp')}<div><small>${isCEO ? '결재·확인 필요' : '결재 대기 (내 문서)'}</small><b>${base.filter(isPending).length}</b></div></a>
        <a class="sum-card s-revision ${filter === 'revision' ? 'active' : ''}" href="${qsF('revision')}">${I('pen')}<div><small>${isCEO ? '보완 요청 중' : '보완 요청 (내가 고칠 문서)'}</small><b>${base.filter(isRevision).length}</b></div></a>
        <a class="sum-card s-all ${filter === 'all' ? 'active' : ''}" href="${qsF('all')}">${I('folder')}<div><small>전체 문서</small><b>${base.length}</b></div></a>
      </div>
      <div class="docs-layout simple">
        <aside class="cat-menu">
          <a class="cat-item ${folderId === 'all' ? 'active' : ''}" href="#/docs">${I('inbox')}<span>전체 문서</span><em>${docs.length}</em></a>
          ${cats.map((c) => `<a class="cat-item ${folderId === c.id && !sub ? 'active' : ''} ${c.ceoOnly ? 'ceo' : ''}" href="#/docs/${c.id}"><span class="fdot" style="background:${c.color}"></span><span>${c.ceoOnly ? '🔒 ' : ''}${esc(c.name)}</span><em>${docs.filter((d) => d.folderId === c.id).length}</em></a>${c.ceoOnly && isCEO ? `<details class="cat-sub" ${folderId === 'c_ceo' || sub ? 'open' : ''}><summary>세부 항목 · 대표 메뉴</summary>
            ${WD.CEO_LINKS.map(([h, l, ic]) => `<a class="sub-item link" href="${h}">${I(ic, 'xs')}<span>${l}</span></a>`).join('')}
            <div class="sub-sep">세부 항목</div>
            ${WD.SUB_ITEMS.map((s) => `<a class="sub-item ${sub === s ? 'active' : ''}" href="#/docs/c_ceo?sub=${encodeURIComponent(s)}"><span>${esc(s)}</span><em>${docs.filter((d) => d.sub === s).length}</em></a>`).join('')}</details>` : ''}`).join('')}
        </aside>
        <section class="card flush">
          <table class="tbl docs-tbl simple"><thead><tr><th>문서명 · 태그 · 메모</th><th>분류</th><th>상태</th><th>기준일 · 작성자</th><th class="r">작업</th></tr></thead>
          <tbody id="doc-rows">${list.map((d) => {
            const tagsHtml = (d.tags || []).slice(0, 4).map((t) => `<span class="tag-chip">#${esc(t)}</span>`).join('');
            const searchHay = `${d.title} ${(d.tags || []).join(' ')} ${d.memo || ''} ${WD.folderPath(d.folderId)}`.toLowerCase();
            const docDate = d.docDate || WD.ymd(new Date(d.createdAt));
            return `<tr data-search="${esc(searchHay)}">
            <td class="click" data-href="#/doc/${d.id}"><div class="doc-name">${WD.ui.kindIcon(d.kind)}<span><b>${esc(d.title)}</b>${WD.sec.dlpBadge(d)}${d.refUrl ? ` <span class="tag" title="참고 링크 있음">${I('link', 'xs')}</span>` : ''}${d.memo ? `<small class="doc-memo-snip">${esc(d.memo.slice(0, 70))}${d.memo.length > 70 ? '…' : ''}</small>` : ''}${tagsHtml ? `<div class="tag-list">${tagsHtml}</div>` : ''}</span></div></td>
            <td>${catBadge(d.folderId)}</td>
            <td>${WD.ui.status(d.status)}</td>
            <td class="nowrap"><b class="who">${esc(docDate)}</b><small class="muted">${esc(WD.userName(d.ownerId))} · ${WD.fmtDT(d.updatedAt)}</small></td>
            <td class="r nowrap"><a class="btn sm ghost" href="#/doc/${d.id}">${I(WD.sec.canEdit(d, u) ? 'pen' : 'eye')} ${WD.sec.canEdit(d, u) ? '열기·수정' : '열람'}</a>${canExport ? ` <button class="btn sm ghost icon-only" data-export="${d.id}" title="다운로드·PDF/엑셀 내보내기 (대표 전용)">${I('download')}</button>` : ''}</td></tr>`;
          }).join('')}</tbody></table>
          ${list.length ? '' : WD.ui.empty(filter === 'all' ? '아직 문서가 없습니다. [+ 문서 등록]으로 첫 문서를 만들어 보세요.' : '해당하는 문서가 없습니다.', 'folder')}
        </section>
      </div></div>`;
    el.querySelectorAll('[data-href]').forEach((r) => r.addEventListener('click', () => (location.hash = r.dataset.href)));
    WD.bindNotices(el, { ...u, role: 'staff' });
    if (query.notice) WD.openNoticeById(query.notice, { ...u, role: 'staff' });
    el.querySelector('[data-ai-settings]')?.addEventListener('click', () => WD.gemini.openSettingsModal());
    el.querySelector('[data-register]')?.addEventListener('click', () => registerFlow(u, sub ? 'c_ceo' : cur?.id, sub));
    el.querySelectorAll('[data-export]').forEach((b) => b.addEventListener('click', () => exportMenu(WD.doc(b.dataset.export))));
    const q = el.querySelector('#doc-q');
    const doFilter = () => { const v = q.value.trim().toLowerCase(); el.querySelectorAll('#doc-rows tr').forEach((tr) => { tr.style.display = !v || tr.dataset.search.includes(v) ? '' : 'none'; }); };
    q.addEventListener('input', doFilter); doFilter();
  };

  /* =====================================================================
   * 문서 뷰어 / 편집기
   * ===================================================================== */
  async function mountFileViewer(host, content) {
    const rec = await WD.files.get(content?.fileId);
    if (!rec) { host.innerHTML = `<div class="file-view">${WD.ui.empty('원본 파일이 이 브라우저 저장소에 없습니다. (운영 버전은 서버 스토리지에서 스트리밍)', 'file')}</div>`; return; }
    const type = rec.type || ''; const name = rec.name || '';
    if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
      await WD.ui.loadScript(WD.ui.LIBS.pdfjs);
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = WD.ui.LIBS.pdfWorker;
      const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(await rec.blob.arrayBuffer()) }).promise;
      host.innerHTML = `<div class="file-view pdf-view"><div class="muted tiny">${esc(name)} · ${pdf.numPages}쪽 · 보안 뷰어(PDF.js, 텍스트 선택·다운로드 불가)</div></div>`;
      const wrap = host.firstChild;
      for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) {
        const page = await pdf.getPage(i); const vp = page.getViewport({ scale: 1.4 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; c.className = 'pdf-page';
        wrap.appendChild(c); await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      }
    } else if (type.startsWith('image/')) {
      const url = URL.createObjectURL(rec.blob); WD.app.onCleanup(() => URL.revokeObjectURL(url));
      host.innerHTML = `<div class="file-view img-view"><div class="img-guard" style="background-image:url(${url})"></div><div class="muted tiny">${esc(name)} · ${WD.ui.fileSize(rec.size)}</div></div>`;
      const img = new Image(); img.onload = () => { const g = host.querySelector('.img-guard'); g.style.aspectRatio = `${img.width}/${img.height}`; }; img.src = url;
    } else if (type.startsWith('text/') || /\.(txt|md|csv|json|log)$/i.test(name)) {
      host.innerHTML = `<div class="file-view"><pre class="text-view">${esc(await rec.blob.text())}</pre></div>`;
    } else {
      host.innerHTML = `<div class="file-view">${WD.ui.empty(`${name} (${WD.ui.fileSize(rec.size)}) — 웹 미리보기를 지원하지 않는 형식입니다. 원본 다운로드는 대표만 가능합니다.`, 'file')}</div>`;
    }
  }

  function timelineHTML(d) {
    const db = WD.db;
    const items = [
      ...WD.versions(d.id).map((v) => ({ at: v.at, html: `<b>v${v.version}</b> 저장 · ${esc(WD.userName(v.authorId))}<small>${esc(v.note || '')}</small>`, cls: 'tl-ver' })),
      ...db.wfEvents.filter((e) => e.docId === d.id).map((e) => ({ at: e.at, html: `${WD.ui.status(e.to)} ${esc(WD.userName(e.actorId))}${e.reason ? `<small class="reason">사유: ${esc(e.reason)}</small>` : ''}`, cls: 'tl-' + e.to.toLowerCase() })),
      ...db.dispatches.filter((x) => x.docId === d.id).map((x) => ({ at: x.at, html: `${I('send', 'xs')} 발송 '${esc(x.presetName)}' · ${esc(WD.userName(x.senderId))}<small>→ ${esc(x.targets.map((t) => WD.userName(t)).join(', ') || '폴더 저장')}</small>`, cls: 'tl-send' })),
    ].sort((a, b) => (a.at < b.at ? 1 : -1));
    return `<ol class="timeline">${items.map((i) => `<li class="${i.cls}"><time>${WD.fmtDT(i.at)}</time><div>${i.html}</div></li>`).join('')}</ol>`;
  }

  V.docView = async (el, { id }, query, u) => {
    WD.load();
    const d = WD.doc(id);
    if (!d) { el.innerHTML = `<div class="page">${WD.ui.empty('문서를 찾을 수 없습니다. (퇴사자 법정 서류는 보관 DB로 이관되었을 수 있습니다)', 'alert')}</div>`; return; }
    const lvl = WD.sec.level(d, u);
    if (lvl === 'none') { WD.auditTx('ACCESS_DENIED', { type: 'document', id: d.id, name: d.title }, '권한 없는 문서 열람 시도'); V.forbidden(el); return; }
    WD.tx((db) => { WD.audit('DOC_VIEW', { type: 'document', id: d.id, name: d.title }, `v${d.version} · ${lvl === 'edit' ? '편집 모드' : '열람 전용'}`); db.notifications.forEach((n) => { if (n.userId === u.id && n.docId === d.id) n.read = true; }); });
    const v = WD.latest(d.id);
    const editable = lvl === 'edit';
    const isOwner = d.ownerId === u.id || d.assigneeId === u.id;
    const canExport = WD.sec.canExport(u);
    const wfBtns = [];
    if (WD.wf.canTransition(d, 'PENDING', u) && isOwner && !WD.isTop(u)) wfBtns.push(`<button class="btn ghost" data-wf="PENDING">${I('send')} 대표에게 제출</button>`);
    if (WD.wf.canTransition(d, 'RESUBMITTED', u)) wfBtns.push(`<button class="btn ghost" data-wf="RESUBMITTED">${I('refresh')} 재제출</button>`);
    if (WD.isTop(u) && ['PENDING', 'RESUBMITTED'].includes(d.status)) wfBtns.push(`<button class="btn warn" data-wf="REVISION_REQUIRED">${I('pen')} 보완 요청</button>`, `<button class="btn success" data-wf="APPROVED">${I('check')} 최종 승인·잠금</button>`);
    const lastRev = [...WD.db.wfEvents].reverse().find((e) => e.docId === d.id && e.to === 'REVISION_REQUIRED');

    el.innerHTML = `<div class="page doc-page-v">
      <div class="doc-head">
        <div class="doc-head-l">
          <div class="crumb"><a href="#/docs">통합 문서함</a> / <a href="#/docs/${d.folderId}">${esc(WD.folderPath(d.folderId))}</a></div>
          <div class="row gap-s center wrap">${WD.ui.kindIcon(d.kind)}
            ${editable ? `<input class="title-input" id="doc-title" value="${esc(d.title)}" aria-label="문서 제목">` : `<h1 class="doc-title">${esc(d.title)}</h1>`}
            ${WD.catBadge(d.folderId)} ${WD.ui.status(d.status)} ${WD.sec.dlpBadge(d)}
            <span class="tag ${editable ? 'ok' : ''}">${WD.sec.ACCESS_LABEL[lvl]}</span><span class="dirty hidden" id="dirty">● 저장 안 됨</span>
          </div>
        </div>
        <div class="doc-actions">
          <a class="btn ghost" href="#/ai?tab=docai&doc=${d.id}" title="이 문서를 한 줄 명령으로 수정·검토 (원본 보존, 승인 후 새 버전)">${I('sparkles')} 한 줄 AI</a>
          ${wfBtns.join('')}
          <div class="dd"><button class="btn ghost icon-only" data-dd="more" aria-label="더보기">⋯</button>
            <div class="dd-menu right" data-ddm="more">
              ${editable && d.kind === 'sheet' ? `<button class="dd-item" data-import="sheet">${I('upload')} 엑셀/CSV 가져오기</button>` : ''}
              ${editable && d.kind === 'doc' ? `<button class="dd-item" data-import="docx">${I('upload')} Word(.docx) 가져오기</button>` : ''}
              ${editable && d.kind === 'hwp' ? `<button class="dd-item" data-import="hwp">${I('upload')} HWP/HWPX 파일 열기</button>` : ''}
              ${(['sheet', 'doc'].includes(d.kind) || (d.kind === 'hwp' && WD.isTop(u))) ? `<button class="dd-item" data-tpl>${I('template')} 템플릿으로 저장</button>` : ''}
              ${editable ? `<button class="dd-item" data-move>${I('folder')} 폴더 이동</button>` : ''}
            </div></div>
          ${canExport ? `<button class="btn ghost" data-export title="다운로드·PDF/엑셀 내보내기 (대표 전용, 기록됨)">${I('download')} 다운로드·내보내기</button>` : ''}
        </div>
      </div>
      ${d.status === 'REVISION_REQUIRED' && lastRev ? `<div class="alert alert-warn">${I('alert')}<span><b>보완 요청</b> (${esc(WD.userName(lastRev.actorId))}, ${WD.fmtDT(lastRev.at)}) — ${esc(lastRev.reason)}<br><small>내용을 수정해 새 버전으로 저장한 뒤 [재제출]하세요.</small></span></div>` : ''}
      ${!canExport ? `<div class="alert alert-info slim">${I('lock')}<span>웹 열람전용 문서입니다. 다운로드·복사·인쇄·우클릭이 막혀 있습니다.</span></div>` : ''}
      <div class="doc-body">
        <div class="office office-${d.kind}">
          <div class="ribbon">
            <span class="app-mark">${({ sheet: 'X', doc: 'W', hwp: '한', file: 'F' })[d.kind]}</span><span class="app-name">${({ sheet: 'Excel형 · 표 편집', doc: 'Word형 · 문서 편집', hwp: '한글형 · 문서 작성', file: '파일 보기' })[d.kind]}${editable ? '' : ' (열람)'}</span>
            <div class="ribbon-actions">
              ${editable ? `<button class="rb-btn" data-save>${I('save')} 저장</button>` : ''}
              <div class="dd"><button class="rb-btn" data-dd="targets">${I('users')} <span data-tg-label>발송 대상 선택</span> ▾</button><div class="dd-menu right tg-menu" data-ddm="targets"></div></div>
              <button class="rb-btn rb-send" data-oneclick>${I('send')} 원클릭 발송</button>
            </div>
          </div>
          <section class="editor-area protected ${editable ? '' : 'readonly'}" id="editor-area"><div class="editor-host" id="editor-host"><div class="loading">${I('refresh', 'spin')} 편집기 불러오는 중…</div></div></section>
        </div>
        <aside class="doc-side card">
          <div class="tabs" role="tablist"><button class="tab active" data-tab="info">정보</button><button class="tab" data-tab="ai">${I('sparkles', 'xs')} AI</button><button class="tab" data-tab="ver">버전 ${d.version}</button><button class="tab" data-tab="tl">이력</button></div>
          <div class="tab-pane" data-pane="info">
            <dl class="kv"><dt>분류</dt><dd>${esc(WD.folderPath(d.folderId))}</dd>${WD.isTop(u) && d.sub ? `<dt>세부 항목</dt><dd>🔒 ${esc(d.sub)}</dd>` : ''}<dt>형식</dt><dd>${WD.ui.KIND_LABEL[d.kind]}</dd><dt>기준일</dt><dd>${esc(d.docDate || WD.ymd(new Date(d.createdAt)))}</dd><dt>작성자</dt><dd>${esc(WD.userName(d.ownerId))}</dd>
            ${d.assigneeId ? `<dt>담당(요청)</dt><dd>${esc(WD.userName(d.assigneeId))}</dd>` : ''}<dt>생성</dt><dd>${WD.fmtDT(d.createdAt)}</dd><dt>최종 수정</dt><dd>${WD.fmtDT(d.updatedAt)}</dd>
            ${d.locked ? `<dt>승인·잠금</dt><dd>${WD.fmtDT(d.lockedAt)}</dd>` : ''}<dt>공유 대상</dt><dd>${(d.recipients || []).map((r) => esc(WD.userName(r))).join(', ') || '-'}</dd>
            <dt>태그</dt><dd>${(d.tags || []).length ? d.tags.map((t) => `<span class="tag-chip">#${esc(t)}</span>`).join(' ') : '-'}</dd>
            <dt>참고 링크</dt><dd>${d.refUrl ? `<a href="${esc(d.refUrl)}" target="_blank" rel="noopener noreferrer">${I('link', 'xs')} 링크 열기</a>` : '-'}</dd>
            ${d.memo ? `<dt>메모</dt><dd class="pre">${esc(d.memo)}</dd>` : ''}
            ${d.legalHold || WD.folder(d.folderId)?.legal ? '<dt>보관</dt><dd><span class="tag">법정 보관 대상</span></dd>' : ''}</dl>
            ${editable ? `<details class="meta-edit mt-s"><summary>기준일 · 태그 · 메모 수정</summary>
              <div class="mt-s">
                <label class="fld"><span>기준일</span><input type="date" data-m-date value="${esc(d.docDate || WD.ymd(new Date(d.createdAt)))}"></label>
                <label class="fld"><span>태그 (쉼표 구분)</span><input data-m-tags value="${esc((d.tags || []).join(', '))}" placeholder="예) 방과후, 정산"></label>
                <label class="fld"><span>참고 링크 (URL)</span><input type="url" data-m-url value="${esc(d.refUrl || '')}" placeholder="https://..."></label>
                <label class="fld"><span>메모 / 요약</span><textarea rows="3" data-m-memo>${esc(d.memo || '')}</textarea></label>
                <button type="button" class="btn sm primary block" data-m-save>${I('save')} 정보 저장</button>
              </div></details>` : ''}
          </div>
          <div class="tab-pane hidden" data-pane="ai" data-doc-ai>
            <div class="row gap-s wrap mb-s" style="justify-content:space-between">
              <span class="tag" data-vai-badge>AI 상태</span>
              <button type="button" class="btn sm ghost" data-vai-cfg>${I('cog')} AI 설정</button>
            </div>
            <div class="row gap-s wrap mb-s">
              <button type="button" class="btn sm primary" data-vai-analyze>${I('sparkles')} 요약·키워드·분류</button>
              <button type="button" class="btn sm ghost" data-vai-draft>${I('pen')} 초안 정리</button>
            </div>
            <div class="ai-loading hidden" data-vai-load>${I('refresh', 'spin')} <span>Gemini가 문서를 분석 중입니다…</span></div>
            <div class="alert alert-danger slim hidden" data-vai-err></div>
            <div class="ai-res ${d.aiMeta ? '' : 'hidden'}" data-vai-res></div>
          </div>
          <div class="tab-pane hidden" data-pane="ver"><ul class="ver-list">${WD.versions(d.id).reverse().map((x) => `<li><div><b>v${x.version}</b> ${x.version === d.version ? '<span class="tag ok">현재</span>' : ''}<small>${esc(WD.userName(x.authorId))} · ${WD.fmtDT(x.at)}</small><small>${esc(x.note || '')}</small></div>${x.version !== d.version && d.kind !== 'hwp' && d.kind !== 'file' ? `<button class="btn sm ghost" data-ver="${x.version}">${editable ? '불러오기' : '보기'}</button>` : ''}</li>`).join('')}</ul></div>
          <div class="tab-pane hidden" data-pane="tl">${timelineHTML(d)}</div>
        </aside>
      </div></div>`;

    WD.bindDD(el);
    WD.bindDispatch(el);
    el.querySelectorAll('[data-tab]').forEach((t) => t.addEventListener('click', () => {
      el.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('active', x === t));
      el.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== t.dataset.tab));
    }));

    // 편집기 마운트
    const host = el.querySelector('#editor-host');
    const dirtyEl = el.querySelector('#dirty');
    const onChange = () => dirtyEl.classList.remove('hidden');
    let ed = null;
    try {
      if (d.kind === 'sheet') ed = await WD.editors.sheet.mount(host, v.content, { readOnly: !editable, onChange });
      else if (d.kind === 'doc') ed = await WD.editors.doc.mount(host, v.content, { readOnly: !editable, onChange });
      else if (d.kind === 'hwp') ed = await WD.editors.hwp.mount(host, v.content, { readOnly: !editable });
      else await mountFileViewer(host, v.content);
    } catch (e) { console.error(e); host.insertAdjacentHTML('beforeend', `<div class="alert alert-danger">${I('alert')}<span>편집기 로드 실패: ${esc(e.message)}</span></div>`); }
    if (ed) WD.app.onCleanup(() => ed.destroy && ed.destroy());
    // 대표 외 직급: 화면 배경 전체에 워터마크(이름·직급·아이디·접속 시간)
    if (!WD.isTop(u)) WD.sec.watermark(el.querySelector('.doc-page-v'), { full: true });

    // 저장 (공통): 현재 편집 내용을 새 버전으로 기록
    const collectContent = async () => {
      if (d.kind === 'sheet') return ed.getData();
      if (d.kind === 'doc') return ed.getHTML();
      if (d.kind === 'hwp') {
        const bytes = await ed.exportBytes('hwp');
        const name = (el.querySelector('#doc-title')?.value || d.title) + '.hwp';
        const fileId = await WD.files.put(new Blob([bytes], { type: 'application/x-hwp' }), { name });
        ed.markSaved(name);
        return { fileId, name, size: bytes.byteLength };
      }
      return null;
    };
    const saveNow = async (note) => {
      const content = await collectContent();
      if (content === null) throw new Error('파일 형식 문서는 새 파일을 올려 교체하세요.');
      const newTitle = el.querySelector('#doc-title')?.value.trim();
      WD.wf.saveVersion(d.id, content, note);
      if (newTitle && newTitle !== d.title) WD.tx((db) => { db.documents.find((x) => x.id === d.id).title = newTitle; });
    };
    el.querySelector('[data-save]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        const note = await WD.ui.prompt(`v${WD.doc(d.id).version + 1} 저장`, '변경 내용 메모', { placeholder: '예) 참여 인원 통계표 추가', value: d.status === 'REVISION_REQUIRED' ? '보완 요청 반영' : '내용 수정' });
        if (note === null) { btn.disabled = false; return; }
        await saveNow(note);
        WD.ui.toast(`v${WD.doc(d.id).version}로 저장했습니다.`);
        WD.app.refresh();
      } catch (err) { WD.ui.toast(err.message, 'error'); btn.disabled = false; }
    });

    // 발송 대상 선택 (직급 또는 직원 다중 선택) + 원클릭 발송(저장 → 발송)
    const tgKey = `wd_targets_${u.id}`;
    const people = WD.activeUsers().filter((x) => x.id !== u.id).map((x) => ({ ...x, role: WD.effectiveRole(x) }));
    let picked = new Set(JSON.parse(localStorage.getItem(tgKey) || 'null') || people.filter((x) => !WD.isTop(u) && WD.isTop(x)).map((x) => x.id));
    picked = new Set([...picked].filter((id) => people.some((x) => x.id === id)));
    const picker = el.querySelector('[data-ddm="targets"]');
    const label = el.querySelector('[data-tg-label]');
    const renderPicker = () => {
      const groups = [['top', '대표·관리자', (x) => WD.isTop(x)], ['manager', '실장', (x) => x.role === 'manager'], ['staff', '직원', (x) => x.role === 'staff']];
      picker.innerHTML = `<div class="dd-head"><b>발송 대상</b><small>직급을 누르면 한꺼번에 선택돼요</small></div>
        <div class="tg-roles">${groups.map(([k, l, fn]) => { const ids = people.filter(fn).map((x) => x.id); const all = ids.length && ids.every((id) => picked.has(id)); return `<button type="button" class="chip ${all ? 'active' : ''}" data-tg-role="${k}" ${ids.length ? '' : 'disabled'}>${l} <em>${ids.length}</em></button>`; }).join('')}<button type="button" class="chip" data-tg-clear>선택 해제</button></div>
        <div class="tg-list">${people.map((x) => `<label class="chk"><input type="checkbox" value="${x.id}" ${picked.has(x.id) ? 'checked' : ''}> ${WD.ui.avatar(x, 22)} ${esc(x.name)} ${WD.roleBadge(x.role)}</label>`).join('') || '<p class="muted pad">보낼 수 있는 다른 직원 계정이 없습니다.</p>'}</div>`;
      label.textContent = picked.size ? `${picked.size}명 선택` : '발송 대상 선택';
      picker.querySelectorAll('[data-tg-role]').forEach((b) => b.addEventListener('click', (e) => {
        e.stopPropagation();
        const fn = groups.find((g) => g[0] === b.dataset.tgRole)[2];
        const ids = people.filter(fn).map((x) => x.id); const all = ids.every((id) => picked.has(id));
        ids.forEach((id) => (all ? picked.delete(id) : picked.add(id))); save(); renderPicker();
      }));
      picker.querySelector('[data-tg-clear]').addEventListener('click', (e) => { e.stopPropagation(); picked.clear(); save(); renderPicker(); });
      picker.querySelectorAll('input[type=checkbox]').forEach((c) => c.addEventListener('change', () => { c.checked ? picked.add(c.value) : picked.delete(c.value); save(); label.textContent = picked.size ? `${picked.size}명 선택` : '발송 대상 선택'; }));
    };
    const save = () => localStorage.setItem(tgKey, JSON.stringify([...picked]));
    picker.addEventListener('click', (e) => e.stopPropagation());
    renderPicker();
    el.querySelector('[data-oneclick]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!picked.size) { WD.ui.toast('먼저 [발송 대상 선택]에서 받을 사람을 골라 주세요.', 'warn'); el.querySelector('[data-dd="targets"]').click(); return; }
      btn.disabled = true; btn.textContent = '저장·발송 중…';
      try {
        let saved = false;
        if (editable && ed && (dirtyEl && !dirtyEl.classList.contains('hidden') || d.kind === 'hwp' || d.status === 'REVISION_REQUIRED')) { await saveNow('발송 전 자동 저장'); saved = true; }
        const r = WD.wf.dispatch(d.id, { name: '원클릭 발송', action: 'CUSTOM' }, { targets: [...picked] });
        WD.ui.toast(`${saved ? '저장 후 ' : ''}발송 완료 → ${r.targets.map((t) => WD.userName(t)).join(', ')}`);
        WD.app.refresh();
      } catch (err) { WD.ui.toast(err.message, 'error'); btn.disabled = false; btn.textContent = '원클릭 발송'; }
    });

    // 워크플로우
    el.querySelectorAll('[data-wf]').forEach((b) => b.addEventListener('click', async () => {
      const to = b.dataset.wf; let reason = '';
      if (dirtyEl && !dirtyEl.classList.contains('hidden') && to !== 'REVISION_REQUIRED' && to !== 'APPROVED') { WD.ui.toast('저장되지 않은 변경이 있습니다. 먼저 [새 버전 저장]을 눌러 주세요.', 'warn'); return; }
      if (to === 'REVISION_REQUIRED') { reason = await WD.ui.prompt('보완 요청 (반려)', '보완 사유', { textarea: true, placeholder: '예) 3쪽 참여 인원 통계표를 추가해 주세요.' }); if (!reason) return; }
      if (to === 'APPROVED' && !(await WD.ui.confirm('최종 승인', `v${d.version}을 최종 승인하고 잠금합니다. 승인 후에는 누구도 수정할 수 없습니다.`))) return;
      try { WD.wf.transition(d.id, to, reason); WD.ui.toast(`${WD.STATUS[to].label} 처리되었습니다.`); WD.app.refresh(); }
      catch (err) { WD.ui.toast(err.message, 'error'); }
    }));

    el.querySelector('[data-export]')?.addEventListener('click', () => exportMenu(d, ed));

    // 가져오기
    el.querySelectorAll('[data-import]').forEach((b) => b.addEventListener('click', async () => {
      const t = b.dataset.import;
      const f = await WD.ui.pickFile(t === 'sheet' ? '.xlsx,.xls,.csv,.ods' : t === 'docx' ? '.docx' : '.hwp,.hwpx');
      if (!f) return;
      try {
        if (t === 'sheet') { ed.load(await WD.editors.sheet.importFile(f)); onChange(); }
        else if (t === 'docx') { ed.setHTML(await WD.editors.doc.importDocx(f)); onChange(); }
        else { await ed.editor.loadFile(await f.arrayBuffer(), f.name, { skipUnsavedGuard: true }); }
        WD.auditTx('DOC_UPLOAD', { type: 'document', id: d.id, name: d.title }, `가져오기: ${f.name}`);
        WD.ui.toast(`${f.name} 내용을 불러왔습니다. [새 버전 저장]으로 확정하세요.`);
      } catch (err) { WD.ui.toast('가져오기 실패: ' + err.message, 'error'); }
    }));

    // 템플릿으로 저장
    el.querySelector('[data-tpl]')?.addEventListener('click', async () => {
      const m = WD.ui.modal({ title: '템플릿으로 저장', okText: '저장',
        body: `<label class="fld"><span>템플릿 이름</span><input data-n value="${esc(d.title)}"></label><label class="fld"><span>카테고리</span><select data-c>${['보고서', '출석부', '안내문', '확인서', '회계', '계약서', '기타'].map((c) => `<option>${c}</option>`).join('')}</select></label>`,
        onOk: async (w) => {
          let content;
          if (d.kind === 'sheet') content = ed ? ed.getData() : v.content;
          else if (d.kind === 'doc') content = ed ? ed.getHTML() : v.content;
          else if (d.kind === 'hwp') { const bytes = await ed.exportBytes('hwp'); const fileId = await WD.files.put(new Blob([bytes], { type: 'application/x-hwp' }), { name: w.querySelector('[data-n]').value + '.hwp' }); content = { fileId, name: w.querySelector('[data-n]').value + '.hwp' }; }
          WD.tx((db) => { const t = { id: WD.uid('tpl'), category: w.querySelector('[data-c]').value, title: w.querySelector('[data-n]').value, kind: d.kind, content, ownerId: u.id, createdAt: WD.now() }; db.templates.push(t); WD.audit('TEMPLATE_SAVE', { type: 'template', id: t.id, name: t.title }, `원본: ${d.title}`); });
          WD.ui.toast('템플릿 보관함에 저장했습니다.');
        } });
      return m;
    });

    el.querySelector('[data-move]')?.addEventListener('click', () => {
      WD.ui.modal({ title: '폴더 이동', okText: '이동', body: `<label class="fld"><span>대상 폴더</span><select data-f>${WD.folderOptions(u, { mode: 'edit', selected: d.folderId })}</select></label>`,
        onOk: (w) => { const f = w.querySelector('[data-f]').value; WD.tx((db) => { const x = db.documents.find((y) => y.id === d.id); WD.audit('DOC_MOVE', { type: 'document', id: d.id, name: d.title }, `${WD.folderPath(x.folderId)} → ${WD.folderPath(f)}`); x.folderId = f; }); WD.app.refresh(); } });
    });

    // 버전 보기/불러오기
    el.querySelectorAll('[data-ver]').forEach((b) => b.addEventListener('click', async () => {
      const ver = WD.versions(d.id).find((x) => x.version === +b.dataset.ver);
      if (editable && ed) {
        if (!(await WD.ui.confirm(`v${ver.version} 불러오기`, `v${ver.version} 내용을 편집기에 불러옵니다. 저장하면 v${d.version + 1}로 기록됩니다.`))) return;
        if (d.kind === 'sheet') ed.load(ver.content); else ed.setHTML(ver.content);
        onChange();
      } else {
        const m = WD.ui.modal({ title: `v${ver.version} 미리보기 (${WD.fmtDT(ver.at)})`, size: 'lg', hideOk: true, cancelText: '닫기', body: `<div class="protected ver-preview" id="vp">${d.kind === 'sheet' ? WD.editors.sheet.toHtml(ver.content) : `<div class="ql-editor">${ver.content}</div>`}</div>` });
        if (d.kind === 'sheet') await WD.editors.sheet.ensure().then(() => { m.el.querySelector('#vp').innerHTML = WD.editors.sheet.toHtml(ver.content); });
        WD.sec.watermark(m.el.querySelector('#vp'));
      }
    }));

    // 메타데이터(기준일·태그·참고링크·메모) 저장
    el.querySelector('[data-m-save]')?.addEventListener('click', () => {
      try {
        WD.wf.updateDocMeta(d.id, {
          docDate: el.querySelector('[data-m-date]').value,
          tags: el.querySelector('[data-m-tags]').value,
          refUrl: el.querySelector('[data-m-url]').value,
          memo: el.querySelector('[data-m-memo]').value,
        });
        WD.ui.toast('문서 정보를 저장했습니다.');
        WD.app.refresh();
      } catch (err) { WD.ui.toast(err.message, 'error'); }
    });

    // 상세 화면 AI 도우미 바인딩
    const aiPane = el.querySelector('[data-doc-ai]');
    if (aiPane && WD.gemini) {
      const badgeEl = aiPane.querySelector('[data-vai-badge]');
      const loadEl = aiPane.querySelector('[data-vai-load]');
      const errEl = aiPane.querySelector('[data-vai-err]');
      const resEl = aiPane.querySelector('[data-vai-res]');
      const btnA = aiPane.querySelector('[data-vai-analyze]');
      const btnD = aiPane.querySelector('[data-vai-draft]');
      let curAnalysis = d.aiMeta || null;
      let curDraft = '';

      const refreshBadge = () => {
        const st = WD.gemini.getStatus();
        badgeEl.textContent = st.configured ? (st.mode === 'proxy' ? '프록시 연동' : st.model) : 'API 키 미설정';
        badgeEl.className = `tag ${st.configured ? 'ok' : 'lock'}`;
      };
      refreshBadge();

      const setBusy = (on) => { loadEl.classList.toggle('hidden', !on); btnA.disabled = on; btnD.disabled = on; };
      const showErr = (err) => {
        errEl.classList.remove('hidden');
        errEl.innerHTML = `${I('alert')}<span>${esc(err.message)}</span>${err.isConfigError ? ' <button type="button" class="btn sm ghost" data-vai-open-cfg>설정</button>' : ''}`;
        errEl.querySelector('[data-vai-open-cfg]')?.addEventListener('click', () => WD.gemini.openSettingsModal(refreshBadge));
      };
      const renderAi = () => {
        if (!curAnalysis && !curDraft) { resEl.classList.add('hidden'); return; }
        resEl.classList.remove('hidden');
        resEl.innerHTML = `
          ${curAnalysis ? `<div class="ai-row"><div><b>요약:</b><p class="tiny mt-xs">${esc(curAnalysis.summary || curAnalysis.organizedMemo)}</p></div>${editable ? '<button type="button" class="btn sm ghost" data-apply-memo>메모 적용</button>' : ''}</div>
          <div class="ai-row"><div><b>키워드:</b> ${(curAnalysis.keywords || []).map((k) => `<span class="tag-chip">#${esc(k)}</span>`).join(' ')}</div>${editable ? '<button type="button" class="btn sm ghost" data-apply-tags>태그 적용</button>' : ''}</div>
          <div class="ai-row"><div><b>추천 분류:</b> ${esc(curAnalysis.recommendedFolderName)} <small class="muted">(${esc(curAnalysis.recommendedFolderReason)})</small></div>${editable ? '<button type="button" class="btn sm ghost" data-apply-cat>분류 이동</button>' : ''}</div>` : ''}
          ${curDraft ? `<div class="ai-row"><div><b>생성된 초안:</b><div class="ai-draft-preview">${d.kind === 'doc' ? curDraft : `<pre class="tiny pre">${esc(curDraft)}</pre>`}</div></div>${editable && d.kind === 'doc' && ed ? '<button type="button" class="btn sm primary" data-apply-draft>본문에 적용</button>' : editable ? '<button type="button" class="btn sm primary" data-apply-draft-memo>메모에 적용</button>' : ''}</div>` : ''}`;

        resEl.querySelector('[data-apply-memo]')?.addEventListener('click', () => {
          WD.wf.updateDocMeta(d.id, { memo: curAnalysis.organizedMemo || curAnalysis.summary, aiMeta: { ...curAnalysis, updatedAt: WD.now() } });
          WD.ui.toast('요약을 문서 메모에 적용했습니다.'); WD.app.refresh();
        });
        resEl.querySelector('[data-apply-tags]')?.addEventListener('click', () => {
          const merged = [...new Set([...(d.tags || []), ...(curAnalysis.keywords || [])])];
          WD.wf.updateDocMeta(d.id, { tags: merged, aiMeta: { ...curAnalysis, updatedAt: WD.now() } });
          WD.ui.toast('키워드를 태그에 적용했습니다.'); WD.app.refresh();
        });
        resEl.querySelector('[data-apply-cat]')?.addEventListener('click', () => {
          const targetF = WD.folder(curAnalysis.recommendedFolderId);
          if (!targetF || WD.sec.folderAccess(targetF, u) !== 'edit') { WD.ui.toast('해당 분류로 이동할 권한이 없습니다.', 'warn'); return; }
          WD.wf.updateDocMeta(d.id, { folderId: targetF.id, aiMeta: { ...curAnalysis, updatedAt: WD.now() } });
          WD.ui.toast(`'${targetF.name}' 분류로 이동했습니다.`); WD.app.refresh();
        });
        resEl.querySelector('[data-apply-draft]')?.addEventListener('click', () => {
          if (ed?.setHTML) { ed.setHTML(curDraft); onChange(); WD.ui.toast('초안을 편집기에 적용했습니다. [저장]을 눌러 확정하세요.'); }
        });
        resEl.querySelector('[data-apply-draft-memo]')?.addEventListener('click', () => {
          WD.wf.updateDocMeta(d.id, { memo: curDraft });
          WD.ui.toast('초안을 메모에 적용했습니다.'); WD.app.refresh();
        });
      };
      renderAi();

      aiPane.querySelector('[data-vai-cfg]').addEventListener('click', () => WD.gemini.openSettingsModal(refreshBadge));
      btnA.addEventListener('click', async () => {
        errEl.classList.add('hidden'); setBusy(true);
        try {
          const liveContent = d.kind === 'doc' && ed ? ed.getHTML() : d.kind === 'sheet' && ed ? ed.getData() : v.content;
          const writable = WD.db.folders.filter((f) => WD.sec.folderAccess(f, u) === 'edit');
          curAnalysis = await WD.gemini.analyzeDocument({ title: el.querySelector('#doc-title')?.value || d.title, content: liveContent, memo: d.memo, docDate: d.docDate, refUrl: d.refUrl, folders: writable });
          if (editable) WD.wf.updateDocMeta(d.id, { aiMeta: { ...curAnalysis, updatedAt: WD.now() } });
          renderAi();
        } catch (err) { showErr(err); }
        finally { setBusy(false); }
      });
      btnD.addEventListener('click', async () => {
        errEl.classList.add('hidden'); setBusy(true);
        try {
          curDraft = await WD.gemini.generateDraft({
            title: el.querySelector('#doc-title')?.value || d.title,
            memo: d.memo || (curAnalysis?.summary || ''),
            categoryName: WD.folderPath(d.folderId),
            docDate: d.docDate,
            kind: d.kind,
          });
          renderAi();
        } catch (err) { showErr(err); }
        finally { setBusy(false); }
      });
    }
  };

  /* =====================================================================
   * 새 문서
   * ===================================================================== */
  V.newDoc = (el, { kind }, query, u) => {
    if (!['sheet', 'doc', 'hwp'].includes(kind)) { V.notFound(el); return; }
    if (kind === 'hwp' && !WD.isTop(u)) { el.innerHTML = `<div class="page narrow"><div class="forbidden">${I('lock')}<h2>한글(HWP) 작성은 대표만 가능합니다</h2><p>한글 편집기는 외부 엔진 내부의 저장 단축키를 차단할 수 없어, 유출 방지를 위해 실장·직원은 보안 열람만 할 수 있습니다. 문서(워드형)·스프레드시트(엑셀형)로 작성해 주세요.</p><a class="btn primary" href="#/new/doc">문서(워드형)로 작성</a></div></div>`; return; }
    const tpls = WD.db.templates.filter((t) => t.kind === kind);
    const tpl = WD.db.templates.find((t) => t.id === query.template);
    const defFolder = query.folder || 'c_ops';
    el.innerHTML = `<div class="page narrow">
      <div class="crumb"><a href="#/templates">새 문서·양식 템플릿</a> / 새 ${WD.ui.KIND_LABEL[kind]}</div>
      <h1>${WD.ui.kindIcon(kind)} 새 ${WD.ui.KIND_LABEL[kind]} 작성</h1>
      <form class="card form" id="nf">
        <label class="fld"><span>제목</span><input name="title" required value="${esc(tpl ? tpl.title.replace(/\s*\(.*\)$/, '') + ' ' + WD.ymd().slice(0, 7) : '')}" placeholder="예) 12월 활동 결과보고서"></label>
        <label class="fld"><span>저장 폴더</span><select name="folder">${WD.folderOptions(u, { mode: 'edit', selected: defFolder })}</select></label>
        <label class="fld"><span>양식</span><select name="tpl"><option value="">빈 ${WD.ui.KIND_LABEL[kind]}</option>${tpls.map((t) => `<option value="${t.id}" ${tpl?.id === t.id ? 'selected' : ''}>[${esc(t.category)}] ${esc(t.title)}</option>`).join('')}</select></label>
        ${kind === 'hwp' ? `<p class="tiny muted">한글 문서는 무료 오픈소스 rhwp(WebAssembly) 엔진으로 브라우저에서 바로 작성·편집합니다. 기존 HWP/HWPX 파일은 [업로드]로 올리면 됩니다.</p>` : ''}
        <div class="row gap-s"><button class="btn primary" type="submit">${I('pen')} 작성 시작</button><a class="btn ghost" href="#/templates">취소</a></div>
      </form></div>`;
    el.querySelector('#nf').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target; const t = WD.db.templates.find((x) => x.id === f.tpl.value);
      let content = t ? JSON.parse(JSON.stringify(t.content)) : (kind === 'sheet' ? [{ name: 'Sheet1' }] : kind === 'doc' ? '<p></p>' : { fileId: null });
      if (kind === 'hwp' && !content) content = { fileId: null };
      try {
        const d = WD.wf.createDoc({ title: f.title.value.trim(), kind, folderId: f.folder.value, content, note: t ? `템플릿 '${t.title}'에서 작성` : '빈 문서로 작성' });
        WD.app.go(`#/doc/${d.id}`);
      } catch (err) { WD.ui.toast(err.message, 'error'); }
    });
  };

  /* =====================================================================
   * 양식 템플릿 보관함
   * ===================================================================== */
  V.templates = (el, p, query, u) => {
    const db = WD.db;
    const cats = ['전체', ...new Set(db.templates.map((t) => t.category))];
    const cat = query.cat || '전체';
    const list = db.templates.filter((t) => cat === '전체' || t.category === cat);
    el.innerHTML = `<div class="page">
      <div class="page-head"><div><h1>새 문서 · 양식 템플릿</h1><p class="muted">보고서·출석부·안내문·확인서 등 반복 문서를 양식으로 불러와 내용만 고쳐 바로 쓰세요. 유료 오피스 없이 브라우저에서 작성합니다.</p></div>
        <button class="btn ghost" data-up-tpl>${I('upload')} 파일을 템플릿으로 등록</button></div>
      <div class="quick-new">
        <a class="qn" href="#/new/sheet">${WD.ui.kindIcon('sheet')}<b>빈 스프레드시트</b><small>수식·서식·표 · xlsx/csv</small></a>
        <a class="qn" href="#/new/doc">${WD.ui.kindIcon('doc')}<b>빈 문서</b><small>글꼴·표·이미지 · PDF 출력</small></a>
        ${WD.isTop(u) ? `<a class="qn" href="#/new/hwp">${WD.ui.kindIcon('hwp')}<b>빈 한글 문서</b><small>HWP/HWPX · rhwp 엔진 (관리자)</small></a>` : ''}
      </div>
      <div class="chips">${cats.map((c) => `<a class="chip ${c === cat ? 'active' : ''}" href="#/templates${c === '전체' ? '' : '?cat=' + encodeURIComponent(c)}">${esc(c)} <em>${c === '전체' ? db.templates.length : db.templates.filter((t) => t.category === c).length}</em></a>`).join('')}</div>
      ${list.length ? '' : WD.ui.empty('아직 등록된 양식 템플릿이 없습니다. 자주 쓰는 문서를 작성한 뒤 문서 화면의 [⋯ → 템플릿으로 저장]으로 등록하거나, 파일을 템플릿으로 등록하세요.', 'template')}
      <div class="tpl-grid">${list.filter((t) => t.kind !== 'hwp' || WD.isTop(u)).map((t) => `<div class="tpl-card">
        <div class="tpl-thumb kind-${t.kind}">${WD.ui.kindIcon(t.kind)}<span>${WD.ui.KIND_LABEL[t.kind]}</span></div>
        <div class="tpl-meta"><span class="tag">${esc(t.category)}</span><b>${esc(t.title)}</b><small>${esc(WD.userName(t.ownerId))} · ${WD.ymd(new Date(t.createdAt))}</small></div>
        <div class="row gap-s"><a class="btn sm primary" href="#/new/${t.kind}?template=${t.id}">이 양식으로 작성</a>${t.kind !== 'hwp' ? `<button class="btn sm ghost" data-pv="${t.id}">미리보기</button>` : ''}${WD.isTop(u) || t.ownerId === u.id ? `<button class="btn sm ghost icon-only" data-del="${t.id}" title="삭제">${I('trash')}</button>` : ''}</div>
      </div>`).join('')}</div></div>`;
    el.querySelectorAll('[data-pv]').forEach((b) => b.addEventListener('click', async () => {
      const t = db.templates.find((x) => x.id === b.dataset.pv);
      if (t.kind === 'sheet') await WD.editors.sheet.ensure(); else await WD.editors.doc.ensure();
      WD.ui.modal({ title: `양식 미리보기 · ${t.title}`, size: 'lg', hideOk: true, cancelText: '닫기', body: `<div class="ver-preview">${t.kind === 'sheet' ? WD.editors.sheet.toHtml(t.content) : `<div class="ql-editor">${t.content}</div>`}</div>` });
    }));
    el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const t = db.templates.find((x) => x.id === b.dataset.del);
      if (!(await WD.ui.confirm('템플릿 삭제', `'${t.title}' 템플릿을 삭제할까요?`, { danger: true }))) return;
      WD.tx((d) => { d.templates = d.templates.filter((x) => x.id !== t.id); WD.audit('TEMPLATE_DELETE', { type: 'template', id: t.id, name: t.title }); });
      WD.app.refresh();
    }));
    el.querySelector('[data-up-tpl]').addEventListener('click', () => {
      WD.ui.modal({ title: '파일을 템플릿으로 등록', okText: '등록',
        body: `<label class="fld"><span>파일 (.xlsx .csv .docx${WD.isTop(u) ? ' .hwp .hwpx' : ''})</span><input type="file" data-f accept=".xlsx,.xls,.csv,.docx${WD.isTop(u) ? ',.hwp,.hwpx' : ''}"></label><label class="fld"><span>템플릿 이름</span><input data-n></label><label class="fld"><span>카테고리</span><select data-c>${['보고서', '출석부', '안내문', '확인서', '회계', '계약서', '기타'].map((c) => `<option>${c}</option>`).join('')}</select></label>`,
        onOk: async (w) => {
          const f = w.querySelector('[data-f]').files[0]; if (!f) throw new Error('파일을 선택하세요.');
          const ext = f.name.split('.').pop().toLowerCase(); let kind, content;
          if (['xlsx', 'xls', 'csv'].includes(ext)) { kind = 'sheet'; content = await WD.editors.sheet.importFile(f); }
          else if (ext === 'docx') { kind = 'doc'; content = await WD.editors.doc.importDocx(f); }
          else if (['hwp', 'hwpx'].includes(ext) && WD.isTop(u)) { kind = 'hwp'; content = { fileId: await WD.files.put(f, { name: f.name }), name: f.name }; }
          else throw new Error('지원하지 않는 형식입니다.');
          const title = w.querySelector('[data-n]').value.trim() || f.name.replace(/\.[^.]+$/, '');
          WD.tx((db2) => { const t = { id: WD.uid('tpl'), category: w.querySelector('[data-c]').value, title, kind, content, ownerId: u.id, createdAt: WD.now() }; db2.templates.push(t); WD.audit('TEMPLATE_SAVE', { type: 'template', id: t.id, name: title }, `파일 등록: ${f.name}`); });
          WD.ui.toast('템플릿을 등록했습니다.'); WD.app.refresh();
        } });
    });
  };
})();
