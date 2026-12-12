/* =========================================================================
 * 링크 분석 · 문서화 (WD.linkreader)
 * - 메시지 속 URL(여러 개) 감지 → 3단계로 읽기
 *   a) Gemini 도구: urlContext + googleSearch(공개 웹), YouTube 는 fileData(영상 이해)
 *   b) 구글 시트 연결(우체통)이 켜져 있으면 relay_fetch_url 로 본문·메타·표 수집 → 근거로 첨부
 *   c) 로그인해야 보이는 페이지(Threads 인사이트·인스타 등)는 캡처 이미지(비전)로 수치 읽기
 * - 결과는 "링크 분석 보고서" 표준 구조(마크다운) → 문서함 저장용 HTML(toHtml)
 * 키·개인정보는 다루지 않음. 수집 결과는 이 탭 세션에만 캐시.
 * ========================================================================= */
(function () {
  const WD = (window.WD = window.WD || {});
  const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
  const MAX_LINKS = 5;
  const PER_LINK = 6000;
  const TOTAL = 16000;
  const CACHE_KEY = 'wd_link_cache_v1';

  const escH = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function extractUrls(text) {
    const raw = String(text || '').match(URL_RE) || [];
    const clean = raw.map((u) => {
      let x = u.replace(/[.,;:!?。、]+$/, '');
      // 닫는 괄호가 여는 괄호보다 많으면 끝 괄호 제거
      while (/[)\]]$/.test(x) && (x.split('(').length < x.split(')').length || x.split('[').length < x.split(']').length)) x = x.slice(0, -1);
      return x;
    });
    return [...new Set(clean)].slice(0, MAX_LINKS);
  }
  const isYouTube = (u) => /^(https?:\/\/)?(www\.|m\.)?(youtube\.com\/(watch|shorts|live)|youtu\.be\/)/i.test(u);
  const LOGIN_HOST = /(^|\.)(threads\.net|threads\.com|instagram\.com|facebook\.com|band\.us|cafe\.naver\.com|x\.com|twitter\.com|linkedin\.com|tiktok\.com)$/i;
  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  function guessLogin(u) {
    const h = hostOf(u);
    return LOGIN_HOST.test(h) || /\/(insights?|analytics|admin|dashboard|stats)(\/|$|\?)/i.test(u);
  }

  /* ---------- 세션 캐시 ---------- */
  function cacheAll() { try { return JSON.parse(sessionStorage.getItem(CACHE_KEY) || '{}'); } catch (e) { return {}; } }
  function cacheGet(k) { const c = cacheAll(); return c[k] || null; }
  function cacheSet(k, v) {
    const c = cacheAll(); c[k] = v;
    const keys = Object.keys(c); if (keys.length > 20) keys.slice(0, keys.length - 20).forEach((x) => delete c[x]);
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (e) { /* 용량 초과 시 캐시 생략 */ }
  }

  /* ---------- b) 우체통으로 본문 수집 ---------- */
  const relayReady = () => { try { return !!WD.fmtx?.gsReady?.(); } catch (e) { return false; } };
  async function fetchViaRelay(url) {
    const hit = cacheGet('f:' + url);
    if (hit) return { ...hit, cached: true };
    if (isYouTube(url)) return { ok: false, skipped: 'youtube' };
    if (!relayReady()) return { ok: false, skipped: 'no-relay' };
    try {
      const r = await WD.fmtx.gsCall({ action: 'relay_fetch_url', url, maxChars: 12000 });
      if (r && r.ok !== false) {
        const v = { ok: true, fetchedAt: new Date().toISOString(), finalUrl: r.finalUrl || url, status: r.status, kind: r.kind || '', title: r.title || '', description: r.description || '', siteName: r.siteName || '', image: r.image || '', author: r.author || '', publishedAt: r.publishedAt || '', text: String(r.text || ''), headings: Array.isArray(r.headings) ? r.headings.slice(0, 30) : [], tables: Array.isArray(r.tables) ? r.tables.slice(0, 5) : [], needsLogin: !!r.needsLogin, note: r.note || '' };
        cacheSet('f:' + url, v);
        return v;
      }
      return { ok: false, error: String(r?.error || '수집 실패') };
    } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 120) }; }
  }

  function tableMd(t) {
    const rows = Array.isArray(t) ? t : (Array.isArray(t?.rows) ? [t.headers || [], ...t.rows] : []);
    const clean = rows.filter((r) => Array.isArray(r) && r.length).slice(0, 25).map((r) => r.slice(0, 8).map((c) => String(c ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 60)));
    if (!clean.length) return '';
    const w = Math.max(...clean.map((r) => r.length));
    const pad = (r) => [...r, ...Array(w - r.length).fill('')];
    return ['| ' + pad(clean[0]).join(' | ') + ' |', '|' + Array(w).fill('---').join('|') + '|', ...clean.slice(1).map((r) => '| ' + pad(r).join(' | ') + ' |')].join('\n');
  }

  /* ---------- 보고서 지침 ---------- */
  const SYS = [
    '당신은 우리두리사회적협동조합의 "링크 분석 담당" AI입니다. 사용자가 준 링크(웹 페이지·블로그·뉴스·YouTube·SNS 게시물·인사이트 화면)와 캡처 이미지를 분석해 실무 보고서로 문서화합니다.',
    '절대 "링크를 분석할 수 없습니다", "지원하지 않습니다" 같은 거절로 답하지 마세요. 제공된 수집 본문·메타·표, 도구(URL 읽기·검색)로 얻은 내용, 캡처 이미지에서 읽은 내용으로 최대한 분석하고, 확인하지 못한 부분만 [확인 필요]로 표시하세요.',
    '수치는 원문(또는 캡처)에 있는 값만 쓰고 계산한 값은 계산식을 함께 적으세요. 추측은 [추정]으로 표시하세요. 개인 연락처·계좌 등 개인정보는 옮기지 마세요.',
    '로그인해야 보이는 페이지인데 본문과 캡처가 없으면, 공개적으로 확인 가능한 정보(제목·작성자·게시글 공개 내용·검색 결과)만으로 쓰고 [확인 필요]에 "로그인해야 보이는 수치(조회수·도달·참여 등)는 화면 캡처를 붙여 주시면 표로 정리합니다"를 넣으세요.',
    '항목 기호는 공문 규칙을 따릅니다: 1. → 가. → 1) → 가) 순서, 하위 항목은 두 칸씩 들여쓰기, 기호 뒤 한 칸. 날짜는 2026. 12. 13. 형식.',
    '반드시 아래 마크다운 구조 그대로, 한국어로만 답하세요(머리말·맺음말 없이 보고서만):',
    '# 링크 분석 보고서: <핵심 제목>',
    '## 1. 출처',
    '| 구분 | 내용 |  ← 행: 링크(URL), 사이트, 작성자, 게시일, 수집일, 분석 근거(수집 본문/URL 읽기/검색/캡처). 링크가 여러 개면 열을 링크별로 늘려도 됨',
    '## 2. 한 줄 요약',
    '## 3. 핵심 내용  (1. 가. 1) 구조)',
    '## 4. 수치·통계  (| 항목 | 값 | 기준·출처 | 표. 수치가 없으면 "원문에 수치 없음" 한 줄)',
    '## 5. 링크 비교  (링크가 2개 이상일 때만: | 구분 | 링크1 | 링크2 | 비교표. 1개면 이 절 생략)',
    '## 6. 시사점',
    '## 7. 우리두리 적용 방안  (사회적협동조합의 교육·돌봄·문화 프로그램, 홍보(인스타 @wooriduri.center, 네이버 블로그), 운영 관점에서 바로 할 수 있는 일 3~5개, 담당·시점 제안 포함)',
    '## 8. 확인 필요',
  ].join('\n');

  /* ---------- 분석 ---------- */
  async function analyze({ text = '', images = [], onStep = null, onText = null, thinking = false } = {}) {
    if (!WD.gemini?.call) throw new Error('AI 연결이 준비되지 않았습니다.');
    const urls = extractUrls(text);
    const step = (s) => { try { onStep && onStep(s); } catch (e) { /* 무시 */ } };
    const today = new Date();
    const ymd = `${today.getFullYear()}. ${today.getMonth() + 1}. ${today.getDate()}.`;

    // 같은 요청(이미지 없음) 재요청 → 세션 캐시
    const rkey = 'r:' + urls.join(' ') + '|' + String(text).replace(URL_RE, '').trim().slice(0, 200);
    if (!images.length && urls.length) { const hit = cacheGet(rkey); if (hit) return { ...hit, cached: true }; }

    const links = [];
    let budget = TOTAL;
    for (const [i, url] of urls.entries()) {
      step(`링크 ${i + 1}/${urls.length} 읽는 중… ${hostOf(url)}`);
      const yt = isYouTube(url);
      const r = yt ? { ok: false, skipped: 'youtube' } : await fetchViaRelay(url);
      const body = r.ok ? String(r.text || '').trim() : '';
      const needsLogin = !yt && (!!r.needsLogin || (guessLogin(url) && body.length < 200));
      const take = Math.max(0, Math.min(PER_LINK, budget));
      budget -= Math.min(body.length, take);
      links.push({ n: i + 1, url, host: hostOf(url), youtube: yt, fetched: !!r.ok, cached: !!r.cached, needsLogin, title: r.title || '', siteName: r.siteName || '', author: r.author || '', publishedAt: r.publishedAt || '', description: r.description || '', fetchedAt: r.fetchedAt || today.toISOString(), finalUrl: r.finalUrl || url, error: r.error || r.skipped || '', body: body.slice(0, take), tables: (r.tables || []).map(tableMd).filter(Boolean).slice(0, 3), headings: r.headings || [] });
    }

    const ctx = links.map((l) => [
      `[링크 ${l.n}] ${l.url}`,
      l.youtube ? '- 종류: YouTube 영상 (영상 자체를 함께 첨부했습니다. 영상 내용을 직접 보고 분석하세요)' : '',
      l.fetched ? `- 수집: 우체통(relay) 본문 수집 성공 · 수집 시각 ${l.fetchedAt}${l.cached ? ' (세션 캐시)' : ''}` : (!l.youtube ? `- 수집: 본문 미수집(${l.error || '연결 없음'}) → URL 읽기 도구·검색으로 확인하세요` : ''),
      l.finalUrl && l.finalUrl !== l.url ? `- 최종 주소: ${l.finalUrl}` : '',
      l.title ? `- 제목: ${l.title}` : '', l.siteName ? `- 사이트: ${l.siteName}` : '', l.author ? `- 작성자: ${l.author}` : '', l.publishedAt ? `- 게시일: ${l.publishedAt}` : '', l.description ? `- 설명: ${l.description.slice(0, 300)}` : '',
      l.needsLogin ? '- 주의: 로그인해야 전체가 보이는 페이지로 보입니다(본문이 비었거나 일부만 공개).' : '',
      l.headings.length ? `- 소제목: ${l.headings.slice(0, 15).join(' / ')}` : '',
      l.tables.length ? `- 표:\n${l.tables.join('\n\n')}` : '',
      l.body ? `- 본문(발췌):\n"""\n${l.body}\n"""` : '',
    ].filter(Boolean).join('\n')).join('\n\n');

    const userAsk = String(text).replace(URL_RE, ' ').replace(/\s+/g, ' ').trim();
    const prompt = [
      `오늘 날짜(수집일): ${ymd}`,
      `사용자 요청: ${userAsk || '링크를 분석해서 보고서로 문서화해 줘'}`,
      urls.length ? `분석할 링크 ${urls.length}개:\n${ctx}` : '링크 없음 — 첨부한 캡처 이미지를 분석해 같은 구조로 보고서를 쓰세요(출처는 "사용자 제공 캡처").',
      images.length ? `캡처 이미지 ${images.length}장을 함께 보냈습니다. 화면 속 수치·표·기간·게시물 제목을 빠짐없이 읽어 "4. 수치·통계" 표에 넣으세요(읽기 어려운 숫자는 [확인 필요]).` : '',
    ].filter(Boolean).join('\n\n');

    const parts = [{ text: prompt }];
    for (const l of links) if (l.youtube) parts.push({ fileData: { fileUri: l.url, mimeType: 'video/*' } });
    for (const im of images.slice(0, 4)) parts.push({ inlineData: { mimeType: im.mime || 'image/jpeg', data: im.data } });

    const webLinks = links.filter((l) => !l.youtube);
    // 내장 무료 AI는 검색 도구 할당량이 없어(429) URL 읽기만, 직접 키·프록시는 검색도 함께 (실패 시 gemini.call 이 자동으로 빼고 재시도)
    const builtin = (WD.gemini.getStatus?.().mode || '') === 'builtin';
    const tools = webLinks.length ? (builtin ? [{ urlContext: {} }] : [{ urlContext: {} }, { googleSearch: {} }]) : null;

    step(images.length ? '링크·캡처를 분석해 보고서를 쓰는 중…' : '링크 내용을 분석해 보고서를 쓰는 중…');
    const res = await WD.gemini.call({ contents: [{ role: 'user', parts }], systemInstruction: SYS, tools, thinking, returnMeta: true, task: 'link_analysis', timeoutMs: 90000, onText });
    let md = String(res.text || '').trim().replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/, '');
    if (!/^#\s/m.test(md)) md = `# 링크 분석 보고서: ${links[0]?.title || links[0]?.host || '캡처 분석'}\n\n${md}`;
    const needLoginNoImg = links.some((l) => l.needsLogin) && !images.length;
    const title = (md.match(/^#\s*(?:링크 분석 보고서\s*[:：]\s*)?(.+)$/m) || [])[1]?.trim() || links[0]?.title || '링크 분석';
    const oneLine = ((md.split(/^##\s*2\.[^\n]*\n/m)[1] || '').split(/\n##\s/)[0] || '').trim().split('\n')[0].slice(0, 160);
    const out = { md, title: title.slice(0, 80), oneLine, links: links.map(({ body, tables, headings, ...rest }) => rest), needLoginNoImg, images: images.length, model: res.model };
    if (!images.length && urls.length) cacheSet(rkey, out);
    return out;
  }

  /* ---------- 보고서 마크다운 → 문서 HTML (공문 항목 기호·들여쓰기 유지, 표 테두리) ---------- */
  function inline(s) {
    return escH(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  }
  function toHtml(md, { forDoc = false } = {}) {
    const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    const out = []; let i = 0;
    const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
    const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
    const tb = forDoc ? ' border="1" style="border-collapse:collapse;width:100%"' : ' style="border-collapse:collapse;width:100%;font-size:12.5px;margin:6px 0"';
    const cs = forDoc ? ' style="border:1px solid #999;padding:4px 6px"' : ' style="border:1px solid var(--line2,#ddd);padding:4px 6px;text-align:left;vertical-align:top"';
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) { i++; continue; }
      let m;
      if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { const n = Math.min(m[1].length, 4); out.push(`<h${n}>${inline(m[2])}</h${n}>`); i++; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { i++; continue; }
      if (isRow(l)) {
        const rows = []; while (i < lines.length && isRow(lines[i])) { rows.push(lines[i]); i++; }
        const body = rows.filter((r) => !/^[\s|:-]+$/.test(r));
        const [head, ...rest] = body;
        out.push(`<table${tb}><thead><tr>${cells(head).map((c) => `<th${cs}>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rest.map((r) => `<tr>${cells(r).map((c) => `<td${cs}>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
        continue;
      }
      const ind = (l.match(/^(\s*)/)[1] || '').replace(/\t/g, '  ').length;
      const t = l.trim().replace(/^[-*]\s+/, '- ');
      const lvl = Math.min(4, Math.floor(ind / 2));
      out.push(`<p${lvl ? ` style="margin-left:${(lvl * 1.4).toFixed(1)}em"` : ''}>${inline(t)}</p>`);
      i++;
    }
    return out.join('\n');
  }

  WD.linkreader = { extractUrls, isYouTube, guessLogin, fetchViaRelay, analyze, toHtml, SYS };
})();
