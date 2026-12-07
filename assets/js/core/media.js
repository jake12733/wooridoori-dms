/* =========================================================================
 * 우리두리 사진 · 영상 제작 (WD.media)
 *  - 사진 만들기: AI 이미지 생성 (Cloudflare Workers AI FLUX, 무료 한도). 아동·노출 표현은 자동 차단, 성인·단정한 옷차림만.
 *  - 영상 만들기: AI 사진 4장 + 천천히 확대·이동 + 한국어 자막 + 장면 전환 + 배경음악
 *               → 세로 9:16 MP4를 브라우저에서 바로 제작 (Mediabunny / WebCodecs, 0원)
 *    ※ 무료 "AI 영상 생성" API는 없어서, AI 사진으로 만든 릴스 영상입니다.
 * ========================================================================= */
(function () {
  const WD = window.WD;
  const esc = (s) => WD.esc(s);
  const icon = (n, c) => WD.icon(n, c);

  /* Cloudflare Worker 주소 (workers/sns-bot.js 의 /image). 비어 있으면 [SNS 연동 설정]의 봇 주소 사용 */
  const FLUX_URL = 'https://wooridoori-sns.yunt59894.workers.dev';
  const MB_URL = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.2/+esm';
  const FONT = "Pretendard, 'Malgun Gothic', sans-serif";
  const VW = 720, VH = 1280, FPS = 30;

  const fluxBase = () => FLUX_URL || (WD.sns?.getBot?.().url || '');
  const engineName = () => (fluxBase() ? 'FLUX · Cloudflare 무료 AI' : '연결 필요');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------------- 이미지 생성 ---------------- */
  /* 안전장치: 아동·노출 관련 표현을 지우고, 성인·단정한 옷차림만 그리도록 고정 (우리두리는 아동 교육 기관) */
  const UNSAFE = /\b(child(?:ren)?|kids?|boys?|girls?|bab(?:y|ies)|toddlers?|infants?|students?|pupils?|teen(?:ager)?s?|minors?|sons?|daughters?|schoolchild(?:ren)?|nude|naked|nudity|bare|shirtless|topless|undress(?:ed)?|bath(?:ing)?|swim(?:suit|wear|ming)?|bikini|lingerie|underwear|sexy|sensual)\b/gi;
  function safePrompt(p) {
    const cleaned = String(p || '').replace(UNSAFE, 'adult').replace(/\s{2,}/g, ' ').trim();
    return `${cleaned}. Only adults appear, fully clothed in modest everyday clothing, family-friendly, wholesome, safe for work. No children, no minors, no nudity.`;
  }
  async function genImage(prompt, { seed = Math.floor(Math.random() * 1e9), w = 768, h = 960 } = {}) {
    const p = String(prompt || '').trim().slice(0, 1200);
    if (!p) throw new Error('사진 설명(프롬프트)이 비어 있어요.');
    const base = fluxBase();
    if (!base) { const e = new Error('사진·영상 만들기는 무료 AI(Cloudflare FLUX) 연결 후 쓸 수 있어요. 관리자에게 연결을 부탁해 주세요.'); e.needSetup = true; throw e; }
    const res = await fetch(`${base}/image`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: safePrompt(p), seed, width: w, height: h }),
    });
    if (res.ok && (res.headers.get('content-type') || '').startsWith('image/')) {
      const blob = await res.blob();
      return { blob, url: URL.createObjectURL(blob), engine: 'FLUX' };
    }
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || `사진을 만들지 못했어요 (${res.status}). 잠시 후 다시 시도해 주세요.`);
  }

  async function ensureMedia(media, { topic, context }) {
    if (media?.photos?.length && media?.video?.prompt) return media;
    const fresh = await WD.gemini.generateMediaPrompts({ topic, context });
    return { photos: media?.photos?.length ? media.photos : fresh.photos, video: media?.video || fresh.video };
  }

  const saveBlob = (blob, name, title) => WD.sec.exportDoc({ type: 'media', title }, name.endsWith('.mp4') ? 'MP4' : 'JPG', async () => WD.sec.saveBlob(blob, name));
  const safeName = (s) => String(s || '우리두리').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 30);

  /* ---------------- 사진 만들기 창 ---------------- */
  async function openPhotoMaker(media, { topic = '', context = '', onUpdate, slides = [] } = {}) {
    const m = WD.ui.modal({
      title: '사진 만들기', size: 'lg', hideOk: true, cancelText: '닫기',
      body: `<div class="mk" data-mk><div class="ai-loading sns-wait">${icon('refresh', 'spin')} <span>어떤 사진을 만들지 정하는 중이에요…</span></div></div>`,
    });
    const box = m.el.querySelector('[data-mk]');
    let photos = [];
    try {
      media = await ensureMedia(media, { topic, context });
      onUpdate && onUpdate(media);
      photos = media.photos.slice(0, 3).map((p) => ({ ...p, img: null, busy: true, err: '' }));
    } catch (e) {
      box.innerHTML = `<div class="alert alert-danger">${icon('alert')}<span>${esc(e.message)}</span></div>`;
      return m;
    }
    const render = () => {
      box.innerHTML = `
        <p class="sns-hint">AI가 이 글에 어울리는 사진 ${photos.length}장을 만들어요. <span class="tag">${esc(engineName())}</span></p>
        <div class="mk-grid">${photos.map((p, i) => `<figure class="mk-cell">
          <div class="mk-img">${p.img ? `<img src="${p.img.url}" alt="${esc(p.title)}">` : p.err ? `<div class="mk-err">${icon('alert')} ${esc(p.err)}</div>` : `<div class="ai-loading">${icon('refresh', 'spin')} <span>만드는 중…</span></div>`}</div>
          <figcaption>${esc(p.title || `사진 ${i + 1}`)}</figcaption>
          <div class="row gap-s wrap">
            <button type="button" class="btn ghost sm" data-re="${i}" ${p.busy ? 'disabled' : ''}>${icon('refresh', 'xs')} 다시 만들기</button>
            ${p.img ? `<button type="button" class="btn ghost sm" data-save="${i}">${icon('download', 'xs')} 저장</button>` : ''}
          </div></figure>`).join('')}</div>
        <div class="mk-foot">
          <button type="button" class="btn primary sns-big" data-to-video ${photos.some((p) => p.img) ? '' : 'disabled'}>${WD.sns.ICON_VIDEO} 이 사진들로 영상 만들기</button>
          <p class="tiny muted">아이(미성년자)는 그리지 않고 성인·공간·사물만 만들어요. 무료 AI라 손·글자 모양이 어색할 수 있으니 올리기 전에 꼭 눈으로 확인하고, 홍보에 쓸 때는 "AI 생성 이미지"라고 밝혀 주세요.</p>
        </div>`;
      box.querySelectorAll('[data-re]').forEach((b) => b.addEventListener('click', () => make(+b.dataset.re)));
      box.querySelectorAll('[data-save]').forEach((b) => b.addEventListener('click', () => { const p = photos[+b.dataset.save]; saveBlob(p.img.blob, `${safeName(topic)}_사진${+b.dataset.save + 1}.jpg`, `AI 사진_${topic}`); }));
      box.querySelector('[data-to-video]')?.addEventListener('click', () => { m.close(); openVideoMaker(media, { topic, context, slides, images: photos.filter((p) => p.img).map((p) => p.img) }); });
    };
    const make = async (i) => {
      photos[i].busy = true; photos[i].err = ''; photos[i].img = null; render();
      try { photos[i].img = await genImage(photos[i].prompt, { w: 768, h: 960 }); }
      catch (e) { photos[i].err = e.message; }
      photos[i].busy = false; render();
    };
    render();
    for (let i = 0; i < photos.length; i++) { if (!m.el.isConnected) break; await make(i); }
    return m;
  }

  /* ---------------- 배경음악 (저작권 걱정 없는 자동 생성 피아노·패드) ---------------- */
  async function makeBgm(seconds) {
    const SR = 44100;
    const oac = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
    const master = oac.createGain(); master.gain.value = 0.32; master.connect(oac.destination);
    const bpm = 84, beat = 60 / bpm;
    const prog = [[60, 64, 67, 72], [55, 59, 62, 67], [57, 60, 64, 69], [53, 57, 60, 65]]; // C G Am F
    const hz = (n) => 440 * Math.pow(2, (n - 69) / 12);
    const note = (n, t, d, vol, type = 'triangle') => {
      const o = oac.createOscillator(); const g = oac.createGain();
      o.type = type; o.frequency.value = hz(n);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0008, t + d);
      o.connect(g).connect(master); o.start(t); o.stop(t + d + 0.05);
    };
    let t = 0, bar = 0;
    while (t < seconds) {
      const ch = prog[bar % 4];
      [ch[0] - 12, ch[0] - 24].forEach((n) => note(n, t, beat * 4, 0.10, 'sine')); // 베이스·패드
      ch.forEach((n) => note(n, t, beat * 4, 0.025, 'sine'));
      const arp = [0, 1, 2, 3, 2, 1, 2, 3];
      arp.forEach((k, i) => note(ch[k] + 12, t + i * beat / 2, beat * 1.6, 0.07)); // 아르페지오
      t += beat * 4; bar++;
    }
    master.gain.setValueAtTime(0.32, Math.max(0, seconds - 1.5)); master.gain.linearRampToValueAtTime(0, seconds);
    return oac.startRendering();
  }

  /* ---------------- 영상 그리기 ---------------- */
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => x * x * (3 - 2 * x);
  function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  function wrap(ctx, text, maxW, maxLines) {
    const out = []; let line = '';
    for (const w of String(text || '').split(/\s+/).filter(Boolean)) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width <= maxW || !line) line = test; else { out.push(line); line = w; }
    }
    if (line) out.push(line);
    return out.slice(0, maxLines);
  }
  function kenBurns(ctx, bmp, p, si, alpha = 1) {
    const s = Math.max(VW / bmp.width, VH / bmp.height);
    const z = 1.04 + 0.12 * ease(p);
    const dir = si % 4;
    const dx = (dir === 0 ? -1 : dir === 1 ? 1 : 0) * 0.04 * VW * (p - 0.5);
    const dy = (dir === 2 ? -1 : dir === 3 ? 1 : 0) * 0.03 * VH * (p - 0.5);
    const w = bmp.width * s * z, h = bmp.height * s * z;
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.drawImage(bmp, (VW - w) / 2 + dx, (VH - h) / 2 + dy, w, h);
    ctx.restore();
  }
  function drawFrame(ctx, plan, t, logo) {
    const si = Math.min(plan.scenes.length - 1, Math.floor(t / plan.dur));
    const lt = t - si * plan.dur;
    const sc = plan.scenes[si];
    ctx.fillStyle = '#123c30'; ctx.fillRect(0, 0, VW, VH);
    // 장면 전환 (0.6초 크로스페이드)
    const XF = 0.6;
    if (si > 0 && lt < XF) kenBurns(ctx, plan.scenes[si - 1].bmp, (plan.dur + lt) / (plan.dur + XF), si - 1);
    kenBurns(ctx, sc.bmp, (lt + XF) / (plan.dur + XF), si, si > 0 && lt < XF ? ease(lt / XF) : 1);
    // 아래·위 그라데이션 (글씨 잘 보이게)
    let g = ctx.createLinearGradient(0, VH * 0.55, 0, VH); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.62)');
    ctx.fillStyle = g; ctx.fillRect(0, VH * 0.55, VW, VH * 0.45);
    g = ctx.createLinearGradient(0, 0, 0, 200); g.addColorStop(0, 'rgba(0,0,0,.45)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, VW, 200);
    // 상단 로고
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    if (logo) ctx.drawImage(logo, 40, 44, 52, 52);
    ctx.fillStyle = '#fff'; ctx.font = `700 26px ${FONT}`; ctx.fillText('우리두리 사회적협동조합', logo ? 106 : 40, 70);
    ctx.textAlign = 'center';
    // 첫 장면 큰 제목
    if (si === 0 && plan.title) {
      const a = ease(clamp((lt - 0.2) / 0.6));
      ctx.save(); ctx.globalAlpha = a; ctx.font = `800 62px ${FONT}`; ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 24;
      const lines = wrap(ctx, plan.title, VW * 0.84, 3);
      lines.forEach((l, i) => ctx.fillText(l, VW / 2, VH * 0.42 + (i - (lines.length - 1) / 2) * 78 + (1 - a) * 20));
      ctx.fillStyle = '#e0a23a'; ctx.shadowBlur = 0; rr(ctx, VW / 2 - 50, VH * 0.42 - lines.length * 39 - 40, 100, 10, 5); ctx.fill();
      ctx.restore();
    }
    // 마지막 장면 안내 박스
    if (si === plan.scenes.length - 1 && plan.cta) {
      const a = ease(clamp((lt - 0.3) / 0.6));
      ctx.save(); ctx.globalAlpha = a; ctx.font = `800 40px ${FONT}`;
      const lines = wrap(ctx, plan.cta, VW * 0.74, 3); const lh = 56;
      const bw = Math.min(VW * 0.86, Math.max(...lines.map((l) => ctx.measureText(l).width)) + 70); const bh = lh * lines.length + 50;
      ctx.fillStyle = 'rgba(255,255,255,.94)'; rr(ctx, (VW - bw) / 2, VH * 0.40 - bh / 2, bw, bh, 26); ctx.fill();
      ctx.fillStyle = '#1a4d3e'; lines.forEach((l, i) => ctx.fillText(l, VW / 2, VH * 0.40 - bh / 2 + 25 + lh * (i + 0.5)));
      ctx.restore();
    }
    // 자막
    if (sc.caption && !(si === 0 && plan.title && sc.caption === plan.title)) {
      const a = Math.min(clamp((lt - 0.25) / 0.35), clamp((plan.dur - lt - 0.1) / 0.3));
      if (a > 0) {
        ctx.save(); ctx.globalAlpha = a; ctx.font = `700 36px ${FONT}`;
        const lines = wrap(ctx, sc.caption, VW * 0.82, 3); const lh = 50;
        const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 56; const bh = lh * lines.length + 28;
        const y = VH - 150 - bh;
        ctx.fillStyle = 'rgba(18,60,48,.78)'; rr(ctx, (VW - bw) / 2, y, bw, bh, 18); ctx.fill();
        ctx.fillStyle = '#fff'; lines.forEach((l, i) => ctx.fillText(l, VW / 2, y + 14 + lh * (i + 0.5)));
        ctx.restore();
      }
    }
    // 하단 계정
    ctx.font = `600 24px ${FONT}`; ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillText('@wooriduri.center', VW / 2, VH - 70);
    // 처음·끝 페이드
    const k = Math.min(clamp(t / 0.5), clamp((plan.total - t) / 0.6));
    if (k < 1) { ctx.fillStyle = `rgba(0,0,0,${1 - k})`; ctx.fillRect(0, 0, VW, VH); }
  }

  async function renderMp4(plan, onProgress) {
    const canvas = document.createElement('canvas'); canvas.width = VW; canvas.height = VH;
    const ctx = canvas.getContext('2d');
    const logo = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = 'assets/img/logo-icon-white.png'; });
    try { await Promise.all([document.fonts.load(`800 60px Pretendard`), document.fonts.load(`700 36px Pretendard`)]); } catch (e) { /* 기본 글꼴 */ }
    const audio = await makeBgm(plan.total);
    const totalFrames = Math.round(plan.total * FPS);
    if (window.VideoEncoder) {
      const MB = await import(MB_URL);
      const output = new MB.Output({ format: new MB.Mp4OutputFormat(), target: new MB.BufferTarget() });
      const vsrc = new MB.CanvasSource(canvas, { codec: 'avc', quality: new MB.Quality({ bitrate: 4e6 }) });
      output.addVideoTrack(vsrc, { frameRate: FPS });
      const asrc = new MB.AudioBufferSource({ codec: 'aac', quality: new MB.Quality({ bitrate: 128e3 }) });
      output.addAudioTrack(asrc);
      await output.start();
      for (let f = 0; f < totalFrames; f++) {
        drawFrame(ctx, plan, f / FPS, logo);
        await vsrc.add(f / FPS, 1 / FPS);
        if (f % 10 === 0) onProgress && onProgress(f / totalFrames);
      }
      await asrc.add(audio);
      await output.finalize();
      return new Blob([output.target.buffer], { type: 'video/mp4' });
    }
    // 대체: 실시간 녹화 (WebCodecs 미지원 브라우저)
    const ac = new AudioContext(); const dest = ac.createMediaStreamDestination();
    const src = ac.createBufferSource(); src.buffer = audio; src.connect(dest);
    const stream = new MediaStream([...canvas.captureStream(FPS).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const mime = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 4e6 } : undefined);
    const chunks = []; rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise((r) => { rec.onstop = r; });
    rec.start(); src.start();
    const t0 = performance.now();
    await new Promise((resolve) => { const loop = () => { const t = (performance.now() - t0) / 1000; if (t >= plan.total) { resolve(); return; } drawFrame(ctx, plan, t, logo); onProgress && onProgress(t / plan.total); requestAnimationFrame(loop); }; loop(); });
    rec.stop(); await done; ac.close();
    return new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] });
  }

  /* ---------------- 영상 만들기 창 ---------------- */
  async function openVideoMaker(media, { topic = '', context = '', slides = [], images = [], onUpdate } = {}) {
    const m = WD.ui.modal({
      title: '영상 만들기 (세로 릴스)', size: 'lg', hideOk: true, cancelText: '닫기',
      body: `<div class="mk" data-mk></div>`,
    });
    const box = m.el.querySelector('[data-mk]');
    const steps = [['plan', '어떤 장면으로 만들지 정하기'], ['img', 'AI 사진 만들기'], ['edit', '자막·움직임·음악 넣어 영상 편집']];
    const state = { plan: 'now', img: '', edit: '' };
    let detail = '';
    const show = (extra = '') => {
      box.innerHTML = `<p class="sns-hint">AI 사진에 천천히 움직이는 효과, 한국어 자막, 장면 전환, 배경음악을 넣어 <b>세로 9:16 MP4</b>를 만들어요. <span class="tag">${esc(engineName())}</span></p>
        <ol class="mk-steps">${steps.map(([k, t]) => `<li class="${state[k]}">${state[k] === 'done' ? icon('check', 'xs') : state[k] === 'now' ? icon('refresh', 'spin') : ''} ${t}${state[k] === 'now' && detail ? ` <small>${esc(detail)}</small>` : ''}</li>`).join('')}</ol>${extra}`;
    };
    show();
    try {
      media = await ensureMedia(media, { topic, context });
      onUpdate && onUpdate(media);
      const v = media.video || {};
      const cleanScene = (s) => String(s || '').replace(/^\s*\d+\s*[~\-–]\s*\d+\s*초\s*[:：]?\s*/, '').trim();
      const sl = (slides || []).map((s) => WD.sns.cleanSlide(s)).filter(Boolean);
      const title = sl[0] || v.title || topic;
      const cta = sl.length > 2 ? sl[sl.length - 1] : (v.caption || '자세한 내용은 프로필 링크에서 확인하세요');
      const prompts = [...(media.photos || []).map((p) => p.prompt), v.prompt].filter(Boolean).slice(0, 4);
      const captions = sl.length > 2 ? sl.slice(1, -1) : (v.scenes || []).map(cleanScene);
      state.plan = 'done'; state.img = 'now'; show();
      const bmps = [];
      for (const im of images) { try { bmps.push(await createImageBitmap(im.blob)); } catch (e) { /* 건너뜀 */ } }
      let pi = 0;
      const target = 4;
      while (bmps.length < target && pi < prompts.length + 2) {
        if (!m.el.isConnected) return m;
        detail = `${bmps.length + 1}/${target}`; show();
        try { const im = await genImage(prompts[pi % prompts.length], { w: 720, h: 1280 }); bmps.push(await createImageBitmap(im.blob)); } catch (e) { if (e.needSetup || /한도/.test(e.message)) throw e; }
        pi++;
      }
      if (bmps.length < 1) throw new Error('사진을 만들지 못했어요. 잠시 후 다시 시도해 주세요.');
      state.img = 'done'; state.edit = 'now'; detail = '0%'; show();
      const dur = 3.2;
      const nScenes = Math.max(4, Math.min(5, bmps.length));
      const scenes = Array.from({ length: nScenes }, (_, i) => ({ bmp: bmps[i % bmps.length], caption: i === 0 ? '' : (captions[i - 1] || '') }));
      const plan = { scenes, dur, total: scenes.length * dur, title, cta };
      const blob = await renderMp4(plan, (p) => { detail = `${Math.round(p * 100)}%`; const s = box.querySelector('.mk-steps li.now small'); if (s) s.textContent = detail; });
      if (!m.el.isConnected) return m;
      state.edit = 'done'; detail = '';
      const url = URL.createObjectURL(blob);
      const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
      show(`<div class="mk-video"><video src="${url}" controls autoplay muted loop playsinline></video>
        <div class="mk-video-side">
          <div class="sns-done-big">${icon('check')} 영상이 완성됐어요</div>
          <p class="tiny muted">${plan.total.toFixed(0)}초 · 세로 ${VW}×${VH} · ${(blob.size / 1048576).toFixed(1)}MB · 배경음악 포함</p>
          <button type="button" class="btn primary sns-mid" data-vsave>${icon('download', 'xs')} 영상 저장 (${ext.toUpperCase()})</button>
          <button type="button" class="btn ghost sns-mid" data-vagain>${icon('refresh', 'xs')} 다른 사진으로 다시 만들기</button>
          <p class="tiny muted">저장한 영상은 인스타 앱에서 [릴스]로 올리면 됩니다. 소리를 들으려면 영상의 음소거를 꺼 주세요.</p>
        </div></div>`);
      box.querySelector('[data-vsave]').addEventListener('click', () => saveBlob(blob, `${safeName(topic)}_릴스.${ext}`, `AI 영상_${topic}`));
      box.querySelector('[data-vagain]').addEventListener('click', () => { m.close(); openVideoMaker(media, { topic, context, slides }); });
    } catch (e) {
      show(`<div class="alert alert-danger mt-s">${icon('alert')}<span>${esc(e.message)}</span></div><button type="button" class="btn ghost mt-s" data-vretry>${icon('refresh', 'xs')} 다시 시도</button>`);
      box.querySelector('[data-vretry]')?.addEventListener('click', () => { m.close(); openVideoMaker(media, { topic, context, slides }); });
    }
    return m;
  }

  WD.media = { genImage, openPhotoMaker, openVideoMaker, renderMp4, makeBgm, engineName, FLUX_URL };
})();
