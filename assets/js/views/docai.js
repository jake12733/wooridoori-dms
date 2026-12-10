/* =========================================================================
 * 한 줄 문서 AI 화면 — AI 메뉴 > [한 줄 문서 AI] 탭
 *   한 줄 입력 → 5단계 진행 표시 → 미리보기 / 변경점 / 검토 리포트 / 작업 로그 → 승인·적용 또는 반려
 * ========================================================================= */
(function () {
  const WD = window.WD;
  const V = (WD.views = WD.views || {});
  const I = (n, c) => WD.icon(n, c);
  const esc = WD.esc;
  const STEPS = ['의도·대상 라우팅', '양식·규정 매핑', '파싱·작성', 'Diff·교차검증', '버전·승인 대기'];
  const SEV = { high: ['위험', 'danger'], mid: ['주의', 'warn'], low: ['참고', ''] };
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

    root.innerHTML = `<div class="dai">
      <div class="card dai-hero">
        <div class="dai-hero-head">
          <div>
            <h2>${I('sparkles')} 한 줄로 서류 수정 · 새로 작성 · 자동 검토</h2>
            <p class="tiny muted">AI가 고친 내용은 원본을 덮어쓰지 않고 <b>검토 필요</b> 상태로 저장됩니다. 확인 후 [승인·적용]을 눌러야 새 버전(v+1)이나 새 문서로 반영됩니다.</p>
          </div>
          <div class="row gap-s wrap">
            <span class="tag" data-dai-engine></span>
            ${isTop ? `<button type="button" class="btn sm ghost" data-dai-settings>${I('cog', 'xs')} 엔진·양식 설정</button>` : ''}
          </div>
        </div>
        <form data-dai-form autocomplete="off">
          <div class="dai-input">
            <textarea name="prompt" rows="2" required placeholder="예) 12월 결과보고서 참여 인원 48명으로 고치고 합계 맞춰 줘  /  겨울방학 안내문 새로 써 줘  /  정산서 검토해 줘"></textarea>
            <button type="submit" class="btn primary lg" data-dai-go>${I('sparkles')} 실행</button>
          </div>
          <div class="dai-opts">
            <label class="fld"><span>대상 문서</span><select name="target"><option value="">자동으로 찾기</option>${visible.slice(0, 150).map((d) => `<option value="${d.id}" ${query.doc === d.id ? 'selected' : ''}>${esc(d.title)} · ${esc(WD.ui.KIND_LABEL?.[d.kind] || d.kind)} v${d.version}</option>`).join('')}</select></label>
            <label class="fld"><span>새 문서 저장 위치</span><select name="folder">${writable.map((f) => `<option value="${f.id}">${f.ceoOnly ? '🔒 ' : ''}${esc(WD.folderPath(f.id))}</option>`).join('')}</select></label>
            <div class="fld"><span>원자료 첨부 (선택)</span>
              <div class="row gap-s"><label class="btn sm ghost dai-file">${I('upload', 'xs')} PDF·엑셀·워드·한글·사진<input type="file" hidden data-dai-file accept=".pdf,.xlsx,.xls,.csv,.docx,.hwp,.hwpx,.png,.jpg,.jpeg,.webp,.txt,.html"></label><span class="tiny muted" data-dai-fname>없음</span><button type="button" class="btn sm ghost hidden" data-dai-fclear>${I('x', 'xs')}</button></div>
            </div>
          </div>
          <div class="row gap-s wrap mt-s">
            <label class="chk"><input type="checkbox" name="deep"> <b>정밀 모드</b> <span class="tiny muted">(Opus 교차검토 · 느리고 비용 큼)</span></label>
            <label class="chk"><input type="checkbox" name="mask" checked> 주민번호·카드번호 마스킹 후 AI 전송</label>
          </div>
          <div class="dai-examples">${EXAMPLES.map(([k, t]) => `<button type="button" class="chip" data-dai-ex="${esc(t)}"><em>${k}</em> ${esc(t.length > 38 ? t.slice(0, 38) + '…' : t)}</button>`).join('')}</div>
        </form>
      </div>

      <ol class="dai-steps" data-dai-steps>${STEPS.map((s, i) => `<li data-step="${i + 1}"><span class="dai-num">${i + 1}</span><div><b>${s}</b><small>대기</small></div></li>`).join('')}</ol>

      <div data-dai-result></div>

      <div class="card">
        <div class="card-head"><h3>${I('history')} ${isTop ? '전체 AI 작업 · 승인 대기' : '내 AI 작업 이력'}</h3>
          <div class="row gap-s"><select class="sm" data-dai-jf><option value="REVIEW_NEEDED">검토 필요만</option><option value="">전체</option></select><button type="button" class="btn sm ghost" data-dai-jr>${I('refresh', 'xs')}</button></div></div>
        <div data-dai-jobs></div>
      </div>
    </div>`;

    const $ = (s) => root.querySelector(s);
    const form = $('[data-dai-form]');
    const resEl = $('[data-dai-result]');
    const refreshEngine = () => { const e = D.getEngine(); const t = $('[data-dai-engine]'); t.textContent = D.engineLabel(e); t.className = `tag ${e.mode === 'fallback' ? 'warn' : 'ok'}`; };
    refreshEngine();
    $('[data-dai-settings]')?.addEventListener('click', () => openSettings(() => { refreshEngine(); }));

    // 파일 첨부
    $('[data-dai-file]').addEventListener('change', (e) => { file = e.target.files[0] || null; $('[data-dai-fname]').textContent = file ? `${file.name} (${WD.ui.fileSize ? WD.ui.fileSize(file.size) : file.size + 'B'})` : '없음'; $('[data-dai-fclear]').classList.toggle('hidden', !file); });
    $('[data-dai-fclear]').addEventListener('click', () => { file = null; $('[data-dai-file]').value = ''; $('[data-dai-fname]').textContent = '없음'; $('[data-dai-fclear]').classList.add('hidden'); });
    root.querySelectorAll('[data-dai-ex]').forEach((b) => b.addEventListener('click', () => { form.prompt.value = b.dataset.daiEx; form.prompt.focus(); }));
    form.prompt.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });

    const stepEls = [...root.querySelectorAll('[data-dai-steps] li')];
    const setStep = (n, state, detail) => { const li = stepEls[n - 1]; if (!li) return; li.className = state; li.querySelector('small').textContent = detail || (state === 'run' ? '진행 중…' : state === 'done' ? '완료' : '대기'); };
    const resetSteps = () => stepEls.forEach((li) => { li.className = ''; li.querySelector('small').textContent = '대기'; });

    form.addEventListener('submit', async (e) => {
      e.preventDefault(); if (busy) return;
      busy = true; const btn = $('[data-dai-go]'); btn.disabled = true; btn.innerHTML = `${I('refresh', 'spin')} 실행 중`;
      resetSteps(); resEl.innerHTML = '';
      let curStep = 1;
      try {
        const out = await D.run({ prompt: form.prompt.value, targetId: form.target.value || null, file, folderId: form.folder.value || null, deep: form.deep.checked, mask: form.mask.checked, onStep: (n, st, dt) => { curStep = n; setStep(n, st, dt); } });
        current = out; renderResult(out.job, out.payload);
        renderJobs();
      } catch (err) {
        setStep(curStep, 'fail', err.message.slice(0, 60));
        resEl.innerHTML = `<div class="alert alert-danger">${I('alert')}<span>${esc(err.message)}</span></div>`;
      } finally { busy = false; btn.disabled = false; btn.innerHTML = `${I('sparkles')} 실행`; }
    });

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
            <button type="button" class="btn ghost" data-reject>${I('x')} 반려·폐기</button>` : job.resultDocId ? `<a class="btn ghost" href="#/doc/${job.resultDocId}">${I('doc')} 적용된 문서 열기</a>` : ''}
          ${nH && canDo ? `<span class="tiny t-danger">위험 ${nH}건이 있습니다. 확인 후 적용하세요.</span>` : ''}
        </div>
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
      resEl.querySelector('[data-reject]')?.addEventListener('click', async () => {
        const reason = WD.ui.prompt ? await WD.ui.prompt('반려 사유', '반려·폐기 사유 (선택)', { placeholder: '예) 수치가 원자료와 다름', textarea: true }) : '';
        if (reason === null || reason === false) return;
        try { D.rejectJob(job.id, typeof reason === 'string' ? reason : ''); WD.ui.toast('반려했습니다. 원본은 그대로입니다.'); renderJobs(); renderResult((WD.db.aiJobs || []).find((x) => x.id === job.id), pl); }
        catch (err) { WD.ui.toast(err.message, 'error'); }
      });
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
        <div class="tabs mb-s"><button type="button" class="tab active" data-st="eng">AI 엔진 (Claude · Upstage)</button><button type="button" class="tab" data-st="org">조합 표준 양식·규정</button></div>
        <div data-sp="eng">
          <div class="alert alert-info slim">${I('lock')}<span><b>권장: Cloudflare Worker 프록시</b> — API 키는 Worker Secret(ANTHROPIC_API_KEY, UPSTAGE_API_KEY)에만 두고, 여기에는 주소만 넣습니다. 코드: <code>workers/docai-proxy.js</code></span></div>
          <label class="fld"><span>DocAI 프록시 주소 (모든 직원 공통 · 키 아님)</span><input data-proxy value="${esc(p.engine?.proxyUrl || '')}" placeholder="https://wooridoori-docai.xxxx.workers.dev"></label>
          <div class="grid2">
            <label class="fld"><span>light · 분류·라우팅 (Haiku)</span><input data-m="light" value="${esc(e.models.light)}"></label>
            <label class="fld"><span>main · 작성·수정·검토 (Sonnet)</span><input data-m="main" value="${esc(e.models.main)}"></label>
            <label class="fld"><span>heavy · 교차검토·고난도 (Opus)</span><input data-m="heavy" value="${esc(e.models.heavy)}"></label>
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
          engine: { proxyUrl: w.querySelector('[data-proxy]').value.trim().replace(/\/+$/, ''), upstage: w.querySelector('[data-upstage]').value === '1', models: { light: w.querySelector('[data-m=light]').value.trim(), main: w.querySelector('[data-m=main]').value.trim(), heavy: w.querySelector('[data-m=heavy]').value.trim() } },
        });
        D.saveLocalEngine({ apiKey: w.querySelector('[data-key]').value, persist: w.querySelector('[data-persist]').value });
        WD.ui.toast('한 줄 문서 AI 설정을 저장했습니다.');
        onSaved && onSaved();
      },
    });
    const el = m.el;
    el.querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', () => { el.querySelectorAll('[data-st]').forEach((x) => x.classList.toggle('active', x === b)); el.querySelectorAll('[data-sp]').forEach((p2) => p2.classList.toggle('hidden', p2.dataset.sp !== b.dataset.st)); }));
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
