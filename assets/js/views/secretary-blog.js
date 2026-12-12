/* AI 비서 → 블로그 탭 (네이버 블로그 자동화 · _server/BLOG-AUTO.md)
 * 서버가 쓴 글(blog_push) 검토 → 제목·문단 수정 후 승인(blog_decide, edits 포함) → Aside 루틴이 네이버에 임시저장/발행(blog_mark)
 * 우체통 호출은 WD.secretary.relay(승인 키 자동 첨부) 재사용. */
(function () {
  'use strict';
  const WD = (window.WD = window.WD || {});
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const I = (n, s) => (WD.icon ? WD.icon(n, s || 'xs') : '');
  const STATES = [['review', '검토 대기'], ['approved', '게시 대기'], ['posted', '게시됨'], ['rejected', '반려'], ['failed', '게시 실패']];
  const LBL = Object.fromEntries(STATES);
  let cur = 'review', cache = {}, editing = null;

  function relay(action, body) {
    if (!WD.secretary?.relay) throw new Error('AI 비서가 준비되지 않았습니다.');
    if (action === 'blog_decide') {
      const k = WD.secretary.approveKey?.(); if (!k) throw new Error('승인 키를 먼저 넣어 주세요 (AI 비서 화면 오른쪽 위 [승인 키]).');
      const cu = WD.auth?.current?.(); body = { ...body, approveKey: k, approvedBy: body.approvedBy || (cu ? WD.secretary.who(cu) : undefined) };
    }
    return WD.secretary.relay(action, body);
  }
  function css() {
    if (document.getElementById('sec-blog-css')) return;
    const st = document.createElement('style'); st.id = 'sec-blog-css';
    st.textContent = `.sb-seg{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 12px}.sb-seg button{border:1px solid var(--line,#ddd);background:var(--card,#fff);border-radius:999px;padding:5px 12px;font-size:13px;cursor:pointer}.sb-seg button.on{background:#1F3864;color:#fff;border-color:#1F3864}
.sb-post{border:1px solid var(--line,#e5e5e5);border-radius:12px;padding:14px;margin-bottom:12px;background:var(--card,#fff)}.sb-post h3{margin:6px 0 4px;font-size:17px}.sb-b{display:inline-block;font-size:11px;border-radius:6px;padding:2px 7px;margin-right:4px}
.sb-rv{background:#fff3d6;color:#8a5a00}.sb-ap{background:#e3f1e7;color:#276738}.sb-ps{background:#e3ecf7;color:#1F3864}.sb-fl{background:#fde2e2;color:#a33}.sb-warn{background:#fde2e2;color:#a33;border-radius:8px;padding:8px 10px;margin:8px 0;font-weight:600}
.sb-body h4{margin:12px 0 4px;color:#1F3864;font-size:15px}.sb-body p{margin:4px 0;line-height:1.65}.sb-body img{max-width:100%;border-radius:8px}.sb-tag{display:inline-block;background:#f0f0f0;border-radius:10px;padding:1px 8px;font-size:12px;margin:2px}
.sb-tbl{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px}.sb-tbl td,.sb-tbl th{border:1px solid #e5e5e5;padding:4px 6px;text-align:left;vertical-align:top}.sb-tbl th{background:#E2EFDA}
.sb-acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}.sb-ed input,.sb-ed textarea{width:100%;box-sizing:border-box;margin:3px 0 8px;font:inherit;padding:7px;border:1px solid #ccc;border-radius:8px}.sb-ed textarea{min-height:90px}
@media (max-width:640px){.sb-acts .btn{flex:1 1 100%}}`;
    document.head.appendChild(st);
  }
  const imgH = (m) => (!m ? '' : m.url ? `<img src="${esc(m.url)}" alt="${esc(m.alt)}" loading="lazy">${m.caption ? `<div class="tiny muted">${esc(m.caption)}</div>` : ''}` : `<div class="tiny muted">[이미지: ${esc(m.alt || m.fileId)}]</div>`);
  function postBody(p) {
    let h = p.intro ? `<p>${esc(p.intro)}</p>` : '';
    (p.sections || []).forEach((s) => { h += `<h4>${esc(s.h)}</h4>${(s.p || []).map((t) => `<p>${esc(t)}</p>`).join('')}${imgH(s.img)}`; });
    if (p.outro) h += `<p>${esc(p.outro)}</p>`;
    if ((p.tags || []).length) h += `<div class="mt-xs">${p.tags.map((t) => `<span class="sb-tag">#${esc(t)}</span>`).join('')}</div>`;
    return h;
  }
  function verifyH(p) {
    const c = p.verify?.claims || [];
    let h = c.length ? `<table class="sb-tbl"><tr><th>주장</th><th>판정</th><th>출처</th></tr>${c.map((x) => `<tr><td>${esc(x.text)}</td><td style="font-weight:700;color:${x.verdict === '참' ? '#276738' : x.verdict === '상충' ? '#a33' : '#8a5a00'}">${esc(x.verdict)}</td><td>${(x.sources || []).map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">[${i + 1}]</a>`).join(' ')}</td></tr>`).join('')}</table>` : '<p class="tiny muted">검증표가 없습니다.</p>';
    if ((p.sources || []).length) h += `<p class="tiny muted mt-xs">출처: ${p.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a>${s.checkedAt ? ` (${esc(s.checkedAt)})` : ''}`).join(' · ')}</p>`;
    return h;
  }
  function editorH(it) {
    const p = it.post || {};
    return `<div class="sb-ed" data-sb-ed="${esc(it.id)}"><label class="tiny">제목</label><input data-ed-title value="${esc(p.title)}" maxlength="120">
      <label class="tiny">도입</label><textarea data-ed-intro>${esc(p.intro)}</textarea>
      ${(p.sections || []).map((s, i) => `<label class="tiny">소제목 ${i + 1}</label><input data-ed-h="${i}" value="${esc(s.h)}" maxlength="120"><textarea data-ed-p="${i}" placeholder="문단은 빈 줄로 구분">${esc((s.p || []).join('\n\n'))}</textarea>`).join('')}
      <label class="tiny">맺음말(문의 안내)</label><textarea data-ed-outro>${esc(p.outro)}</textarea>
      <label class="tiny">태그 (쉼표로 구분, 최대 10개)</label><input data-ed-tags value="${esc((p.tags || []).join(', '))}"></div>`;
  }
  function readEdits(card, it) {
    const ed = card.querySelector('[data-sb-ed]'); if (!ed) return null;
    const p = it.post || {}; const q = (s) => ed.querySelector(s);
    const sections = (p.sections || []).map((s, i) => ({ ...s, h: q(`[data-ed-h="${i}"]`).value.trim(), p: q(`[data-ed-p="${i}"]`).value.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean) }));
    const e = { title: q('[data-ed-title]').value.trim(), intro: q('[data-ed-intro]').value.trim(), outro: q('[data-ed-outro]').value.trim(), sections, tags: q('[data-ed-tags]').value.split(/[,，]/).map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 10) };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const out = {}; ['title', 'intro', 'outro', 'sections', 'tags'].forEach((k) => { if (!same(e[k], p[k] ?? (k === 'tags' || k === 'sections' ? [] : ''))) out[k] = e[k]; });
    return Object.keys(out).length ? out : null;
  }
  function cardH(it, u) {
    const p = it.post || {}; const top = WD.isTop?.(u); const ceo = (u.realRole || u.role) === 'ceo';
    const cls = { review: 'sb-rv', approved: 'sb-ap', posted: 'sb-ps', rejected: 'sb-fl', failed: 'sb-fl' }[it.state] || 'sb-rv';
    const canAct = top && ['review', 'failed'].includes(it.state); const privLock = p.privacy && !ceo;
    return `<div class="sb-post" data-sb-id="${esc(it.id)}">
      <span class="sb-b ${cls}">${esc(LBL[it.state] || it.state)}</span><span class="sb-b" style="background:#f0f0f0">${it.publishMode === 'publish' ? '바로 발행' : '임시저장'}</span>
      <h3>${esc(p.title)}</h3><div class="tiny muted">${p.seo?.mainKeyword ? `키워드 ${esc(p.seo.mainKeyword)} · ` : ''}${p.seo?.length ? `${p.seo.length}자 · ` : ''}${esc(String(it.updatedAt || '').slice(0, 16).replace('T', ' '))}${it.decidedBy ? ` · 결정 ${esc(it.decidedBy)}` : ''}</div>
      ${p.privacy ? `<div class="sb-warn">⚠ 개인정보(수강생 이름·얼굴 등)가 들어 있을 수 있어요${p.privacyNote ? ': ' + esc(p.privacyNote) : ''} — 대표만 승인할 수 있습니다.</div>` : ''}
      ${it.error ? `<div class="sb-warn">마지막 게시 오류: ${esc(it.error)} (시도 ${it.attempts || 0}회)</div>` : ''}
      ${it.url ? `<p><a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${I('external')} 네이버에서 열기</a>${it.postedAt ? ` <span class="tiny muted">${esc(String(it.postedAt).slice(0, 16).replace('T', ' '))}</span>` : ''}</p>` : ''}
      ${it.reason ? `<p class="tiny muted">반려 사유: ${esc(it.reason)}</p>` : ''}
      ${it.edits?.fields?.length ? `<p class="tiny muted">사람이 고친 곳: ${esc(it.edits.fields.join(', '))}</p>` : ''}
      ${editing === it.id ? editorH(it) : `<details ${it.state === 'review' ? 'open' : ''}><summary>미리보기</summary><div class="sb-body">${postBody(p)}</div></details>`}
      <details><summary>검증표·출처</summary>${verifyH(p)}</details>
      ${canAct ? `<div class="sb-acts">${privLock ? '' : `<button type="button" class="btn sm primary" data-sb-act="draft">${I('check')} ${editing === it.id ? '고친 내용으로 ' : ''}임시저장 승인</button>`}${ceo ? `<button type="button" class="btn sm" data-sb-act="publish">${I('send')} 바로 발행 승인</button>` : ''}<button type="button" class="btn sm ghost" data-sb-act="edit">${editing === it.id ? '수정 닫기' : '제목·문단 수정'}</button><button type="button" class="btn sm ghost" data-sb-act="reject">반려</button></div>` : ''}
    </div>`;
  }
  async function html(u) {
    css();
    let res;
    try { res = await relay('blog_list', { state: cur, limit: 40 }); } catch (e) { return `<div class="alert alert-info">${I('info')}<span>${esc(e.message)}</span></div>`; }
    const posts = res.posts || []; cache = Object.fromEntries(posts.map((p) => [p.id, p]));
    return `<div class="card"><div class="row between wrap"><div><h3 style="margin:0">${I('edit')} 네이버 블로그 자동화</h3><p class="tiny muted mt-xs">서버가 주제를 고르고 네이버·구글에서 교차 검증해 글을 씁니다. 승인한 글만 Aside 루틴(매일 08:30·13:30)이 blog.naver.com/wooriduri1004 에 <b>임시저장</b>(기본) 또는 <b>바로 발행</b>(대표 승인)합니다.</p></div><a href="#" class="tiny" data-sb-reload>새로 불러오기</a></div>
      <div class="sb-seg">${STATES.map(([k, l]) => `<button type="button" class="${cur === k ? 'on' : ''}" data-sb-st="${k}">${l}</button>`).join('')}</div>
      ${posts.length ? posts.map((it) => cardH(it, u)).join('') : WD.ui?.empty ? WD.ui.empty(cur === 'review' ? '검토할 블로그 글이 없습니다. 서버가 새 글을 쓰면 아침 요약에 알려 드려요.' : '해당하는 글이 없습니다.', 'edit') : '<p class="muted">글이 없습니다.</p>'}
      <p class="tiny muted mt-s">관리자는 임시저장까지만 승인할 수 있고, 바로 발행·개인정보 경고 글은 대표만 승인합니다. 반려 사유와 수정한 내용은 다음 글쓰기에 학습됩니다.</p></div>`;
  }
  function bind(body, u, ctx) {
    const rer = () => (ctx?.rerender ? ctx.rerender() : null);
    body.querySelectorAll('[data-sb-st]').forEach((b) => b.addEventListener('click', () => { cur = b.dataset.sbSt; editing = null; rer(); }));
    body.querySelector('[data-sb-reload]')?.addEventListener('click', (e) => { e.preventDefault(); rer(); });
    body.querySelectorAll('[data-sb-id]').forEach((card) => {
      const id = card.dataset.sbId; const it = cache[id]; if (!it) return;
      card.querySelectorAll('[data-sb-act]').forEach((b) => b.addEventListener('click', async () => {
        const act = b.dataset.sbAct;
        if (act === 'edit') { editing = editing === id ? null : id; return rer(); }
        try {
          if (act === 'reject') {
            const reason = window.prompt('반려 사유 (다음 글에 반영돼요)'); if (reason === null) return;
            await relay('blog_decide', { id, decision: 'reject', reason });
            WD.ui?.toast?.('반려했습니다.');
          } else {
            const mode = act === 'publish' ? 'publish' : 'draft';
            const edits = editing === id ? readEdits(card, it) : null;
            if (!window.confirm(mode === 'publish' ? '이 글을 네이버 블로그에 바로 발행하도록 승인할까요?' : '이 글을 네이버 블로그 임시저장으로 승인할까요?')) return;
            b.disabled = true;
            const r = await relay('blog_decide', { id, decision: 'approve', publishMode: mode, ...(edits ? { edits } : {}) });
            editing = null; WD.ui?.toast?.(`승인했습니다 · ${r.publishMode === 'publish' ? '바로 발행' : '임시저장'} 대기`);
          }
          try { WD.auditTx && WD.auditTx('BLOG_DECIDE', { type: 'blog', id, name: it.post?.title || '' }, `블로그 글 ${act === 'reject' ? '반려' : '승인(' + act + ')'}`); } catch (e) { /* noop */ }
          rer();
        } catch (e) { b.disabled = false; WD.ui?.toast?.(e.message, 'error'); }
      }));
    });
  }
  WD.secBlog = { html, bind, _readEdits: readEdits, _state: () => cur };
})();
