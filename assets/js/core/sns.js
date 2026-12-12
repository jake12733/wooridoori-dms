/* =========================================================================
 * 우리두리 SNS 자동화 (WD.sns)
 *  - 카드뉴스 이미지 자동 생성 (canvas → 1080×1350 JPEG, 우리두리 초록 톤)
 *  - 인스타그램: 우리두리 SNS 봇(Cloudflare Worker, workers/sns-bot.js)으로 즉시 게시 · 예약 게시
 *  - 네이버 블로그: 공식 글쓰기 API가 2020년 종료 → 반자동(서식 그대로 복사 + 글쓰기 창 열기)
 *  - 블로그 발행 대기 목록 (이 브라우저 저장)
 * ========================================================================= */
(function () {
  const WD = window.WD;
  const esc = (s) => WD.esc(s);
  const icon = (n, c) => WD.icon(n, c);

  const BOT_KEY = 'wd_sns_bot';
  const BLOG_KEY = 'wd_blog_drafts';
  const BLOG_ID = 'wooriduri1004';
  const IG_HANDLE = '@wooriduri.center';
  const W = 1080, H = 1350;

  /* ---------------- 봇 설정 ---------------- */
  function getBot() {
    try { const v = JSON.parse(localStorage.getItem(BOT_KEY) || '{}'); return { url: String(v.url || '').replace(/\/+$/, ''), key: String(v.key || '') }; }
    catch (e) { return { url: '', key: '' }; }
  }
  function saveBot({ url = '', key = '' }) {
    const v = { url: String(url).trim().replace(/\/+$/, ''), key: String(key).trim() };
    localStorage.setItem(BOT_KEY, JSON.stringify(v));
    return v;
  }
  const botReady = () => { const b = getBot(); return !!(b.url && b.key); };

  async function api(path, { method = 'GET', body = null, timeout = 90000 } = {}) {
    const b = getBot();
    if (!b.url || !b.key) { const e = new Error('인스타 자동 업로드 봇이 아직 연결되지 않았습니다. [SNS 연동 설정]에서 봇 주소와 비밀번호를 넣어 주세요.'); e.needSetup = true; throw e; }
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(b.url + path, {
        method, signal: ctl.signal,
        headers: { 'X-Bot-Key': b.key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { const e = new Error(d.error?.message || d.error || `봇 응답 오류 (${res.status})`); if (res.status === 401) e.needSetup = true; throw e; }
      return d;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('봇 응답 시간이 초과되었습니다. 잠시 후 [예약·업로드 현황]에서 결과를 확인해 주세요.');
      if (e instanceof TypeError) throw new Error('봇 주소에 연결할 수 없습니다. 주소가 맞는지, Worker가 배포되었는지 확인해 주세요.');
      throw e;
    } finally { clearTimeout(t); }
  }

  /* ---------------- 본문 정리 (인스타 제한: 2,200자 · 해시태그 30개) ---------------- */
  function cleanCaption(text) {
    let s = String(text || '').replace(/\*\*(.+?)\*\*/g, '$1').trim();
    let n = 0;
    s = s.replace(/#[^\s#]+/g, (m) => (++n > 30 ? '' : m)).replace(/[ \t]+\n/g, '\n').trim();
    return s.length > 2200 ? s.slice(0, 2195) + '…' : s;
  }
  const cleanSlide = (s) => String(s || '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*\d+\s*[장.)]\s*[:：-]?\s*/, '').replace(/^(표지|커버)\s*[:：-]\s*/, '').trim();

  /* ---------------- 카드뉴스 이미지 생성 ---------------- */
  const imgCache = {};
  const loadImg = (src) => imgCache[src] || (imgCache[src] = new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; }));

  function wrapLines(ctx, text, maxW) {
    const out = [];
    let broken = false;
    String(text).split('\n').forEach((para) => {
      let line = '';
      const putWord = (w) => {
        if (ctx.measureText(w).width <= maxW) { line = w; return; }
        broken = true; // 한 단어가 너무 길면 글자 단위로 자름
        let cur = '';
        for (const ch of w) { if (cur && ctx.measureText(cur + ch).width > maxW) { out.push(cur); cur = ch; } else cur += ch; }
        line = cur;
      };
      para.split(/\s+/).filter(Boolean).forEach((w) => {
        if (!line) { putWord(w); return; }
        const test = line + ' ' + w;
        if (ctx.measureText(test).width <= maxW) line = test;
        else { out.push(line); line = ''; putWord(w); }
      });
      if (line) out.push(line);
    });
    out.broken = broken;
    return out;
  }
  function fitText(ctx, text, { maxW, maxH, start, min, weight, lh = 1.32, maxLines = 8 }) {
    const font = (s) => `${weight} ${s}px Pretendard, 'Malgun Gothic', sans-serif`;
    // 1차: 단어를 자르지 않고 들어가는 가장 큰 글씨 / 2차: 어쩔 수 없으면 글자 단위로 자름
    for (const allowBreak of [false, true]) {
      for (let size = start; size >= min; size -= 4) {
        ctx.font = font(size);
        const lines = wrapLines(ctx, text, maxW);
        if ((allowBreak || !lines.broken) && lines.length <= maxLines && lines.length * size * lh <= maxH) return { size, lines, lh };
      }
    }
    ctx.font = font(min);
    return { size: min, lines: wrapLines(ctx, text, maxW).slice(0, maxLines), lh };
  }
  function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

  async function drawCard(text, idx, total) {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const kind = idx === 0 ? 'cover' : (idx === total - 1 && total > 2 ? 'cta' : 'body');
    const logoW = await loadImg('assets/img/logo-icon-white.png');
    const logoG = await loadImg('assets/img/logo-icon.png');
    const PAD = 96;

    if (kind === 'cover' || kind === 'cta') {
      const g = ctx.createLinearGradient(0, 0, W, H);
      if (kind === 'cover') { g.addColorStop(0, '#1f5f4a'); g.addColorStop(1, '#123c30'); } else { g.addColorStop(0, '#2f7d62'); g.addColorStop(1, '#1a4d3e'); }
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      // 장식 원
      ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.beginPath(); ctx.arc(W - 120, 170, 260, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(224,162,58,.16)'; ctx.beginPath(); ctx.arc(110, H - 150, 190, 0, Math.PI * 2); ctx.fill();
      // 상단 로고
      if (logoW) ctx.drawImage(logoW, PAD, 88, 76, 76);
      ctx.fillStyle = '#fff'; ctx.font = `700 34px Pretendard, sans-serif`; ctx.textBaseline = 'middle';
      ctx.fillText('우리두리 사회적협동조합', PAD + (logoW ? 96 : 0), 126);
      // 본문
      const f = fitText(ctx, text, { maxW: W - PAD * 2, maxH: 640, start: kind === 'cover' ? 104 : 80, min: 52, weight: 800, maxLines: 6 });
      const blockH = f.lines.length * f.size * f.lh;
      let y = (H - blockH) / 2 + 20;
      ctx.fillStyle = '#e0a23a'; rr(ctx, PAD, y - 64, 120, 14, 7); ctx.fill();
      ctx.fillStyle = '#ffffff'; ctx.textBaseline = 'top';
      f.lines.forEach((l) => { ctx.fillText(l, PAD, y); y += f.size * f.lh; });
      // 하단
      ctx.font = `600 32px Pretendard, sans-serif`; ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(kind === 'cover' && total > 1 ? '옆으로 넘겨 보세요  →' : IG_HANDLE, PAD, H - 96);
    } else {
      ctx.fillStyle = '#f6f3ec'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#ffffff'; rr(ctx, 56, 56, W - 112, H - 112, 44); ctx.fill();
      ctx.strokeStyle = '#e4dfd4'; ctx.lineWidth = 3; ctx.stroke();
      // 번호 배지
      ctx.fillStyle = '#2f7d62'; ctx.beginPath(); ctx.arc(PAD + 52, 196, 52, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = `800 44px Pretendard, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(idx).padStart(2, '0'), PAD + 52, 198); ctx.textAlign = 'left';
      const f = fitText(ctx, text, { maxW: W - PAD * 2 - 40, maxH: 760, start: 88, min: 46, weight: 700, lh: 1.42, maxLines: 9 });
      const blockH = f.lines.length * f.size * f.lh;
      let y = Math.max(320, (H - blockH) / 2 + 30);
      ctx.fillStyle = '#1d2a26'; ctx.textBaseline = 'top';
      f.lines.forEach((l) => { ctx.fillText(l, PAD + 20, y); y += f.size * f.lh; });
      // 하단 로고
      if (logoG) ctx.drawImage(logoG, PAD + 20, H - 196, 60, 60);
      ctx.fillStyle = '#3a4a44'; ctx.font = `700 30px Pretendard, sans-serif`; ctx.textBaseline = 'middle';
      ctx.fillText('우리두리 사회적협동조합', PAD + 20 + (logoG ? 78 : 0), H - 166);
    }
    // 페이지 표시
    if (total > 1) {
      ctx.font = `700 28px Pretendard, sans-serif`; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = kind === 'body' ? '#6f7d77' : 'rgba(255,255,255,.75)';
      ctx.fillText(`${idx + 1} / ${total}`, W - PAD - (kind === 'body' ? 20 : 0), kind === 'body' ? H - 152 : H - 96);
      ctx.textAlign = 'left';
    }
    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    return { dataUrl, b64: dataUrl.split(',')[1] };
  }

  async function renderCards(slides) {
    const list = (slides || []).map(cleanSlide).filter(Boolean).slice(0, 10);
    if (!list.length) throw new Error('카드뉴스 문구가 없습니다.');
    try { await Promise.all([document.fonts.load("800 80px Pretendard"), document.fonts.load("700 40px Pretendard")]); } catch (e) { /* 기본 글꼴 사용 */ }
    const out = [];
    for (let i = 0; i < list.length; i++) out.push(await drawCard(list[i], i, list.length));
    return out;
  }

  /* ---------------- 인스타 ---------------- */
  const status = () => api('/ig/status', { timeout: 20000 });
  async function publishNow({ caption, cards, keyword = '' }) {
    const r = await api('/ig/publish', { method: 'POST', body: { caption: cleanCaption(caption), images: cards.map((c) => c.b64), keyword } });
    WD.auditTx?.('DISPATCH', { type: 'instagram', name: keyword || '인스타 게시' }, `인스타그램 즉시 게시 (${cards.length}장)${r.permalink ? ' · ' + r.permalink : ''}`);
    return r;
  }
  async function schedule({ at, caption, cards, keyword = '' }) {
    const when = new Date(at);
    if (isNaN(when)) throw new Error('예약 날짜·시각을 확인해 주세요.');
    if (when.getTime() < Date.now() - 60000) throw new Error('지난 시각으로는 예약할 수 없습니다.');
    const r = await api('/ig/queue', { method: 'POST', body: { at: when.toISOString(), caption: cleanCaption(caption), images: cards.map((c) => c.b64), keyword } });
    WD.auditTx?.('DISPATCH', { type: 'instagram', name: keyword || '인스타 예약' }, `인스타그램 예약 게시 ${WD.fmtDT ? WD.fmtDT(when.toISOString()) : when.toISOString()} (${cards.length}장)`);
    return r;
  }
  const queue = () => api('/ig/queue', { timeout: 20000 });
  const cancel = (id) => api('/ig/queue/' + encodeURIComponent(id), { method: 'DELETE', timeout: 20000 });

  /* ---------------- 네이버 블로그 (반자동) ---------------- */
  const blogWriteUrl = () => `https://blog.naver.com/${BLOG_ID}/postwrite`;
  async function copyRich(html, plain) {
    try {
      if (window.ClipboardItem && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([plain], { type: 'text/plain' }) })]);
        return true;
      }
    } catch (e) { /* 아래 방식으로 */ }
    // 대체: 화면 밖 요소를 선택해 복사 (서식 유지)
    const box = document.createElement('div');
    box.contentEditable = 'true'; box.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    box.innerHTML = html; document.body.appendChild(box);
    const r = document.createRange(); r.selectNodeContents(box);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    const ok = document.execCommand('copy'); s.removeAllRanges(); box.remove();
    return ok;
  }
  async function copyPlain(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove(); return ok;
    }
  }
  const blogBodyHtml = ({ html = '', tags = [] }) => `${html}${tags.length ? `<p><br></p><p>${tags.map((t) => '#' + esc(String(t).replace(/^#/, '').replace(/\s+/g, ''))).join(' ')}</p>` : ''}`;
  async function blogCopyTitle(title) { await copyPlain(String(title || '')); WD.ui.toast('① 제목을 복사했습니다. 블로그 제목 칸에 붙여넣기(Ctrl+V) 하세요.'); }
  async function blogCopyBodyAndOpen({ html = '', tags = [] }) {
    const full = blogBodyHtml({ html, tags });
    const tmp = document.createElement('div'); tmp.innerHTML = full;
    await copyRich(full, tmp.innerText || tmp.textContent || '');
    window.open(blogWriteUrl(), '_blank', 'noopener');
    WD.ui.toast('② 본문을 서식 그대로 복사했고 블로그 글쓰기 창을 열었습니다. 본문 칸에 Ctrl+V → [발행]만 누르세요.');
  }

  /* 쉬운 화면용: ① 제목 복사 + 글쓰기 열기 → ② 본문만 복사 */
  async function blogOpenWithTitle(title) {
    await copyPlain(String(title || ''));
    window.open(blogWriteUrl(), '_blank', 'noopener');
    WD.ui.toast('제목을 복사했어요. 블로그 제목 칸을 누르고 Ctrl+V 하세요.');
  }
  async function blogCopyBody({ html = '', tags = [] }) {
    const full = blogBodyHtml({ html, tags });
    const tmp = document.createElement('div'); tmp.innerHTML = full;
    await copyRich(full, tmp.innerText || tmp.textContent || '');
    WD.ui.toast('본문을 복사했어요. 블로그 본문 칸을 누르고 Ctrl+V → [발행]');
  }

  const blogDrafts = {
    list() { try { return JSON.parse(localStorage.getItem(BLOG_KEY) || '[]'); } catch (e) { return []; } },
    save(list) { for (const n of [60, 30, 10]) { try { localStorage.setItem(BLOG_KEY, JSON.stringify(list.slice(0, n))); return; } catch (e) { /* 공간 부족: 오래된 초안부터 줄여 재시도 */ } } WD.ui?.toast?.('블로그 초안 목록을 저장할 공간이 부족합니다. 오래된 초안을 지워 주세요.', 'error', 7000); },
    add(d) { const l = this.list(); const item = { id: WD.uid('bd'), createdAt: new Date().toISOString(), done: false, ...d }; l.unshift(item); this.save(l); return item; },
    update(id, patch) { const l = this.list(); const x = l.find((y) => y.id === id); if (x) Object.assign(x, patch); this.save(l); },
    remove(id) { this.save(this.list().filter((x) => x.id !== id)); },
  };

  /* ---------------- 채팅 탭 등에서 쓰는 통합 발행 ---------------- */
  async function publishDraft({ channel, payload }) {
    if (channel === 'blog') {
      await blogCopyBodyAndOpen({ html: payload.html || '', tags: payload.tags || [] });
      return { message: '블로그 본문을 복사하고 글쓰기 창을 열었습니다. 제목은 [① 제목 복사]로 붙여넣으세요.' };
    }
    const cards = await renderCards(payload.slides && payload.slides.length ? payload.slides : [String(payload.caption || '').split('\n')[0]]);
    if (!(await WD.ui.confirm('인스타그램에 바로 올릴까요?', `카드 ${cards.length}장과 본문이 ${IG_HANDLE}에 바로 게시됩니다.`, { okText: '지금 올리기' }))) return { message: '게시를 취소했습니다.', cancelled: true };
    const r = await publishNow({ caption: payload.caption, cards, keyword: payload.keyword || '' });
    return { message: '인스타그램에 게시했습니다!', ...r };
  }

  /* ---------------- 사진·동영상 프롬프트 ---------------- */
  const ICON_PHOTO = '<svg class="ico" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="4"/></svg>';
  const ICON_VIDEO = '<svg class="ico" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3z"/></svg>';
  const TOOL_LINKS = {
    photo: [['Google Flow 열기', 'https://labs.google/fx/tools/flow'], ['Gemini 열기', 'https://gemini.google.com/app']],
    video: [['Google Flow 열기 (Veo 영상)', 'https://labs.google/fx/tools/flow'], ['Gemini 열기', 'https://gemini.google.com/app']],
  };

  /** 사진/동영상 프롬프트 창. media가 없으면 바로 만듦. onUpdate(media)로 새 결과 전달 */
  async function openMediaModal(kind, media, { topic = '', context = '', onUpdate } = {}) {
    const isPhoto = kind === 'photo';
    const has = (m) => (isPhoto ? m?.photos?.length : m?.video?.prompt);
    const m = WD.ui.modal({
      title: isPhoto ? '사진 프롬프트' : '동영상 프롬프트', size: 'lg', hideOk: true, cancelText: '닫기',
      body: `<div class="sns-media-modal" data-mm><div class="ai-loading sns-wait">${icon('refresh', 'spin')} <span>${isPhoto ? '사진' : '동영상'} 프롬프트를 만드는 중이에요…</span></div></div>`,
    });
    const box = m.el.querySelector('[data-mm]');
    const copyBtn = (text, label = '복사') => `<button type="button" class="btn primary sns-mid" data-mm-copy="${esc(text)}">${icon('check', 'xs')} ${label}</button>`;
    const render = (md) => {
      const links = TOOL_LINKS[kind].map(([t, u]) => `<a class="btn ghost sm" href="${u}" target="_blank" rel="noopener noreferrer">${icon('link', 'xs')} ${t}</a>`).join('');
      const how = `<p class="sns-hint">아래 문장을 <b>[복사]</b> → Google Flow나 Gemini를 열고 <b>붙여넣기</b> 하면 ${isPhoto ? '사진이' : '영상이'} 만들어져요. (각 도구의 무료 한도 안에서)</p>`;
      let html = how;
      if (isPhoto) {
        html += md.photos.map((p, i) => `<div class="sns-mm-item"><div class="sns-mm-title"><span class="sns-num sm">${i + 1}</span><b>${esc(p.title || `사진 ${i + 1}`)}</b></div>
          <textarea readonly rows="4">${esc(p.prompt)}</textarea>${copyBtn(p.prompt)}</div>`).join('');
      } else {
        const v = md.video;
        html += `<div class="sns-mm-item"><div class="sns-mm-title"><b>${esc(v.title || '릴스 영상')}</b>${v.duration ? `<span class="tag">${esc(v.duration)} · 세로 9:16</span>` : ''}</div>
          ${v.scenes.length ? `<ol class="sns-mm-scenes">${v.scenes.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
          <label class="fld"><span>영상 만들기 문장 (영어)</span><textarea readonly rows="6">${esc(v.prompt)}</textarea></label>${copyBtn(v.prompt, '영상 문장 복사')}
          ${v.caption ? `<label class="fld mt-s"><span>영상에 넣을 자막</span><textarea readonly rows="2">${esc(v.caption)}</textarea></label>${copyBtn(v.caption, '자막 복사')}` : ''}</div>`;
      }
      html += `<div class="row gap-s wrap mt-s">${links}<button type="button" class="btn ghost sm" data-mm-again>${icon('refresh', 'xs')} 다른 걸로 다시 만들기</button></div>`;
      box.innerHTML = html;
      box.querySelectorAll('[data-mm-copy]').forEach((b) => b.addEventListener('click', async () => {
        await copyPlain(b.dataset.mmCopy);
        const t = b.innerHTML; b.innerHTML = `${icon('check', 'xs')} 복사됐어요`; setTimeout(() => { b.innerHTML = t; }, 1600);
        WD.ui.toast('복사했어요. Google Flow나 Gemini에 붙여넣으세요.');
      }));
      box.querySelector('[data-mm-again]').addEventListener('click', () => load(true));
    };
    const load = async (force) => {
      if (!force && has(media)) { render(media); return; }
      box.innerHTML = `<div class="ai-loading sns-wait">${icon('refresh', 'spin')} <span>${isPhoto ? '사진' : '동영상'} 프롬프트를 만드는 중이에요… (10~20초)</span></div>`;
      try {
        const fresh = await WD.gemini.generateMediaPrompts({ topic, context });
        media = { photos: fresh.photos?.length ? fresh.photos : (media?.photos || []), video: fresh.video || media?.video || null };
        onUpdate && onUpdate(media);
        if (!has(media)) throw new Error('프롬프트를 만들지 못했어요. 다시 눌러 주세요.');
        render(media);
      } catch (e) {
        box.innerHTML = `<div class="alert alert-danger">${icon('alert')}<span>${esc(e.message)}</span></div><button type="button" class="btn ghost mt-s" data-mm-retry>${icon('refresh', 'xs')} 다시 시도</button>`;
        box.querySelector('[data-mm-retry]').addEventListener('click', () => load(true));
        if (e.isConfigError) WD.gemini.openSettingsModal?.();
      }
    };
    load(false);
    return m;
  }

  /* ---------------- 설정 모달 ---------------- */
  function openSettings(onSaved) {
    const b = getBot();
    const m = WD.ui.modal({
      title: '인스타 · 블로그 자동 업로드 연동 설정', okText: '저장', size: 'md',
      body: `
        <div class="alert alert-info slim">${icon('info')}<span><b>인스타그램</b>은 우리두리 SNS 봇(무료 Cloudflare Worker)을 한 번만 연결하면 버튼 하나로 게시·예약됩니다. <b>네이버 블로그</b>는 네이버가 자동 글쓰기를 막아 두어(2020년 API 종료, 자동 게시는 약관 위반) 서식 그대로 복사 + 글쓰기 창 열기로 처리합니다.</span></div>
        <label class="fld"><span>봇 주소 (Worker URL)</span><input type="url" data-bot-url value="${esc(b.url)}" placeholder="https://wooridoori-sns.○○○.workers.dev"></label>
        <label class="fld"><span>봇 비밀번호 (Worker의 BOT_KEY)</span><input type="password" data-bot-key value="${esc(b.key)}" autocomplete="off" placeholder="Worker에 넣은 BOT_KEY와 같은 값"></label>
        <div class="row gap-s wrap"><button type="button" class="btn sm primary" data-bot-test>${icon('check')} 연결 테스트</button><span class="tiny" data-bot-stat></span></div>
        <details class="mt-s sns-guide"><summary><b>처음 설정 순서 (약 15분, 0원)</b></summary>
          <ol class="tiny">
            <li><b>Meta 앱 만들기</b>: <a href="https://developers.facebook.com/apps/" target="_blank" rel="noopener">developers.facebook.com/apps</a> → 앱 만들기 → 사용 사례 <b>“Instagram에서 메시지 및 콘텐츠 관리”</b> → <b>Instagram 로그인을 사용한 API 설정</b> → 계정 추가에서 <b>${IG_HANDLE}</b>로 로그인 → <b>액세스 토큰 생성</b> → 토큰 복사 (권한: instagram_business_basic, instagram_business_content_publish)</li>
            <li><b>Worker 만들기</b>: <a href="https://dash.cloudflare.com/" target="_blank" rel="noopener">Cloudflare</a> → Workers &amp; Pages → Create → Worker → 이름 <code>wooridoori-sns</code> → Deploy → Edit code에 <a href="https://github.com/jake12733/wooridoori-dms/blob/main/workers/sns-bot.js" target="_blank" rel="noopener">workers/sns-bot.js</a> 내용 붙여넣기 → Deploy</li>
            <li><b>저장소 연결</b>: Storage &amp; Databases → KV → Create (<code>wooridoori-sns</code>) → Worker → Settings → Bindings → Add → KV namespace, 변수 이름 <code>SNS</code></li>
            <li><b>비밀값</b>: Worker → Settings → Variables and Secrets → Secret 추가: <code>BOT_KEY</code> = 직접 정한 비밀번호, <code>IG_TOKEN</code> = 1번 토큰</li>
            <li><b>예약 자동 실행</b>: Worker → Settings → Trigger events → Cron Triggers → 10분마다(<code>*/10 * * * *</code>)</li>
            <li>여기에 Worker 주소와 BOT_KEY 입력 → <b>연결 테스트</b>에 ${IG_HANDLE}이 보이면 끝</li>
          </ol>
          <p class="tiny muted">토큰은 Worker 안에만 보관되고 7일마다 자동 연장됩니다. 자세한 안내: <a href="https://github.com/jake12733/wooridoori-dms/blob/main/docs/SNS-AUTOPOST.md" target="_blank" rel="noopener">docs/SNS-AUTOPOST.md</a></p>
        </details>`,
      onOk: (w) => {
        const v = saveBot({ url: w.querySelector('[data-bot-url]').value, key: w.querySelector('[data-bot-key]').value });
        if (v.url && !/^https:\/\//.test(v.url)) throw new Error('봇 주소는 https:// 로 시작해야 합니다.');
        WD.auditTx?.('LAUNCHER_EDIT', { type: 'sns', name: 'SNS 봇 연동' }, v.url ? `봇 주소 저장: ${v.url}` : '봇 연동 해제');
        WD.ui.toast('SNS 연동 설정을 저장했습니다.');
        onSaved && onSaved(v);
      },
    });
    const stat = m.el.querySelector('[data-bot-stat]');
    m.el.querySelector('[data-bot-test]').addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true; stat.className = 'tiny muted'; stat.textContent = '확인 중…';
      const prev = getBot();
      saveBot({ url: m.el.querySelector('[data-bot-url]').value, key: m.el.querySelector('[data-bot-key]').value });
      try {
        const s = await status();
        stat.className = 'tiny ok-txt'; stat.textContent = `연결됨 · @${s.username} · 예약 ${s.scheduled}건${s.lastCron ? '' : ' · (Cron 아직 실행 전)'}`;
      } catch (err) {
        saveBot(prev); stat.className = 'tiny warn-txt'; stat.textContent = err.message;
      } finally { btn.disabled = false; }
    });
    return m;
  }

  WD.sns = {
    IG_HANDLE, BLOG_ID, getBot, saveBot, botReady, cleanCaption, cleanSlide, renderCards,
    status, publishNow, schedule, queue, cancel,
    blogWriteUrl, blogCopyTitle, blogCopyBodyAndOpen, blogOpenWithTitle, blogCopyBody, openMediaModal, ICON_PHOTO, ICON_VIDEO, copyRich, copyPlain, blogDrafts, publishDraft, openSettings,
  };
})();
