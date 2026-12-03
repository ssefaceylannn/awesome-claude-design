// Telefon kamerasıyla barkod okuma (tam ekran). İki okuyucu birlikte çalışır:
//   • Tarayıcının kendi okuyucusu (BarcodeDetector — Android Chrome'da hızlı)
//   • zxing (WebAssembly, sitenin kendi sunucusundan; iPhone dahil her tarayıcıda) — zayıf kamerada çerçevenin
//     ortası büyütülüp keskinleştirilerek ve farklı eşikleme yöntemleriyle tekrar denenir
// Kötü kamera için: yüksek çözünürlük istenir, sürekli odak açılır, fener ve yakınlaştırma düğmeleri, dokununca
// odakla, kamera değiştir. Okunan kod sitede bulunamazsa yanlış okuma olmasın diye ikinci kez aynı okunması beklenir.
import { html, mount, icon, loadScript } from './ui.js';

const PREF = 'et-cam';
const pref = () => { try { return JSON.parse(localStorage.getItem(PREF) || '{}'); } catch { return {}; } };
const savePref = (p) => { try { localStorage.setItem(PREF, JSON.stringify({ ...pref(), ...p })); } catch { /* yok */ } };

let zxingReady = null;
/** zxing'i ilk kullanımda yükle (≈1 MB, bir kez; tarayıcı önbelleğinde kalır) */
function loadZxing() {
  if (!zxingReady) {
    zxingReady = (async () => {
      await loadScript('/assets/vendor/zxing/zxing-reader.js');
      const Z = window.ZXingWASM;
      await Z.prepareZXingModule({ overrides: { locateFile: (p) => '/assets/vendor/zxing/' + p }, fireImmediately: true });
      return Z;
    })().catch((e) => { zxingReady = null; throw e; });
  }
  return zxingReady;
}

const BD_FORMATS = ['code_128', 'ean_13', 'ean_8', 'code_39', 'itf', 'qr_code'];
const ZX_FORMATS = ['Code128', 'EAN13', 'EAN8', 'Code39', 'ITF', 'QRCode'];

async function makeDetector() {
  if (!('BarcodeDetector' in window)) return null;
  try {
    const sup = await window.BarcodeDetector.getSupportedFormats();
    const f = BD_FORMATS.filter((x) => sup.includes(x));
    return f.includes('code_128') ? new window.BarcodeDetector({ formats: f }) : null;
  } catch { return null; }
}

/**
 * Tam ekran kamera tarayıcısı.
 * onCode(kod) → { ok: true|false|'again', title, sub } döner (sonuç ekranda kısa süre gösterilir).
 * known(kod) → kod sitede tanınıyor mu (tanınmıyorsa ikinci kez aynı okunana kadar beklenir).
 */
export function openScanner({ onCode, known = () => true, title = 'Barkod okut' }) {
  const box = document.createElement('div');
  box.className = 'camx';
  mount(box, html`
    <video playsinline muted autoplay></video>
    <div class="camx-mask"><div class="camx-frame"><i class="camx-line"></i><b class="c1"></b><b class="c2"></b><b class="c3"></b><b class="c4"></b></div></div>
    <div class="camx-top">
      <button class="camx-btn" data-a="close" aria-label="Kapat">${icon('x')}</button>
      <div class="camx-title">${title}<small id="cxEngine">Kamera açılıyor…</small></div>
      <button class="camx-btn hidden" data-a="torch" aria-label="Fener">${icon('sun')}</button>
      <button class="camx-btn hidden" data-a="switch" aria-label="Kamera değiştir">${icon('refresh')}</button>
    </div>
    <div class="camx-zoom hidden"><span>1×</span><input type="range" min="1" max="1" step="0.1" value="1" aria-label="Yakınlaştır"><span class="zmax">1×</span></div>
    <div class="camx-res hidden" id="cxRes"></div>
    <div class="camx-bot">
      <div class="camx-hint" id="cxHint">Barkodu çerçevenin içine yatay getirin · bulanıksa biraz uzaklaştırıp yakınlaştırın</div>
      <form class="camx-manual" id="cxManual"><input class="input" inputmode="numeric" placeholder="Okunmuyorsa numarayı yazın" autocomplete="off"><button class="btn primary" type="submit">${icon('check')}</button></form>
    </div>`);
  document.body.appendChild(box);
  document.documentElement.classList.add('camx-open');
  const $ = (s) => box.querySelector(s);
  const video = $('video');
  const canvas = document.createElement('canvas');
  const cx = canvas.getContext('2d', { willReadFrequently: true });
  let stream = null, track = null, detector = null, zx = null, closed = false, busy = false, pausedUntil = 0, frame = 0, raf = 0;
  let lastCode = '', lastAt = 0, pending = '', pendingAt = 0;
  const engines = [];

  const setHint = (t) => { $('#cxHint').textContent = t; };
  const vib = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch { /* yok */ } };

  async function start(deviceId) {
    stopStream();
    const p = pref();
    const id = deviceId || p.deviceId;
    const base = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
    const tries = [
      id ? { video: { ...base, deviceId: { exact: id } } } : null,
      { video: { ...base, facingMode: { ideal: 'environment' } } },
      { video: { facingMode: 'environment' } },
      { video: true },
    ].filter(Boolean);
    let err;
    for (const c of tries) {
      try { stream = await navigator.mediaDevices.getUserMedia(c); break; } catch (e) { err = e; }
    }
    if (!stream) throw err || new Error('Kamera bulunamadı');
    if (closed) return stopStream();
    track = stream.getVideoTracks()[0];
    video.srcObject = stream;
    await video.play().catch(() => {});
    await tune();
    const cams = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput');
    $('[data-a=switch]').classList.toggle('hidden', cams.length < 2);
  }
  /** Odak, fener, yakınlaştırma (cihaz destekliyorsa) */
  async function tune() {
    const cap = (track.getCapabilities && track.getCapabilities()) || {};
    const adv = {};
    if (cap.focusMode && cap.focusMode.includes('continuous')) adv.focusMode = 'continuous';
    if (cap.exposureMode && cap.exposureMode.includes('continuous')) adv.exposureMode = 'continuous';
    if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] }).catch(() => {});
    $('[data-a=torch]').classList.toggle('hidden', !cap.torch);
    if (cap.torch && pref().torch) setTorch(true);
    const zb = $('.camx-zoom');
    if (cap.zoom && cap.zoom.max > cap.zoom.min) {
      const r = zb.querySelector('input');
      r.min = cap.zoom.min; r.max = Math.min(cap.zoom.max, 8); r.step = cap.zoom.step || 0.1;
      const want = Math.min(Math.max(pref().zoom || cap.zoom.min, cap.zoom.min), r.max);
      r.value = want;
      zb.querySelector('.zmax').textContent = `${Math.round(+r.max * 10) / 10}×`;
      zb.classList.remove('hidden');
      if (want !== cap.zoom.min) track.applyConstraints({ advanced: [{ zoom: want }] }).catch(() => {});
    } else zb.classList.add('hidden');
  }
  let torchOn = false;
  async function setTorch(on) {
    try { await track.applyConstraints({ advanced: [{ torch: on }] }); torchOn = on; $('[data-a=torch]').classList.toggle('on', on); savePref({ torch: on }); } catch { /* desteklenmiyor */ }
  }
  function stopStream() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; track = null;
  }

  /**
   * Ekrandaki rehber çerçevenin videodaki karşılığı (video ekranı "cover" ile doldurur; telefonda dik tutulunca
   * görüntünün yalnız bir kısmı görünür). Çerçeve biraz genişletilir (barkod taşsa da okunsun).
   * mode: 'fast' küçültülmüş · 'up' büyütülmüş · 'enh' büyütülmüş + kontrast + keskinleştirme (kötü kamera)
   */
  const frameEl = box.querySelector('.camx-frame');
  function roiImage(mode) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const vr = video.getBoundingClientRect(), fr = frameEl.getBoundingClientRect();
    const sc = Math.max(vr.width / vw, vr.height / vh);
    const ox = vr.left + (vr.width - vw * sc) / 2, oy = vr.top + (vr.height - vh * sc) / 2;
    const padX = fr.width * 0.12, padY = fr.height * 0.25;
    let sx = (fr.left - padX - ox) / sc, sy = (fr.top - padY - oy) / sc;
    let sw = (fr.width + padX * 2) / sc, sh = (fr.height + padY * 2) / sc;
    sx = Math.max(0, sx); sy = Math.max(0, sy); sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
    if (sw < 16 || sh < 8) return null;
    const k = mode === 'fast' ? Math.min(1, 1280 / sw) : Math.min(3, Math.max(1, 1400 / sw));
    canvas.width = Math.round(sw * k); canvas.height = Math.round(sh * k);
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
    cx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const img = cx.getImageData(0, 0, canvas.width, canvas.height);
    if (mode === 'enh') enhance(img);
    return img;
  }
  /** Gri tonlama + kontrast germe (soluk/karanlık görüntü) + keskinleştirme (bulanık odak) */
  function enhance(img) {
    const { data: d, width: w, height: h } = img;
    const g = new Float32Array(w * h);
    const hist = new Uint32Array(256);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) { const v = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; g[j] = v; hist[v]++; }
    // %2 – %98 aralığını 0–255'e ger
    const n = g.length; let acc = 0, lo = 0, hi = 255;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.02) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.02) { hi = v; break; } }
    const span = Math.max(16, hi - lo);
    // Yatay keskinleştirme (1B barkodda çubuklar dikey; bulanıklık yatayda kenarları yayar) + dikey yumuşatma (gürültü)
    for (let y = 0; y < h; y++) {
      const r = y * w, up = (y > 0 ? y - 1 : y) * w, dn = (y < h - 1 ? y + 1 : y) * w;
      for (let x = 0; x < w; x++) {
        const c = (g[up + x] + 2 * g[r + x] + g[dn + x]) / 4;
        const l = x > 1 ? (g[up + x - 2] + 2 * g[r + x - 2] + g[dn + x - 2]) / 4 : c;
        const rr = x < w - 2 ? (g[up + x + 2] + 2 * g[r + x + 2] + g[dn + x + 2]) / 4 : c;
        let v = c + 1.2 * (c - (l + c + rr) / 3);
        v = ((v - lo) * 255) / span;
        const o = (r + x) * 4;
        d[o] = d[o + 1] = d[o + 2] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }

  async function decodeOnce() {
    const eng = engines[frame++ % engines.length];
    if (!eng) return null;
    return eng();
  }

  async function loop() {
    if (closed) return;
    raf = requestAnimationFrame(loop);
    if (busy || Date.now() < pausedUntil || video.readyState < 2) return;
    busy = true;
    try {
      const code = await decodeOnce();
      if (code) await handle(code);
    } catch { /* bu kareyi atla */ }
    busy = false;
  }

  async function handle(raw) {
    const code = String(raw).trim().replace(/\s+/g, '');
    if (!code) return;
    const now = Date.now();
    if (code === lastCode && now - lastAt < 2500) return; // aynı etiket hâlâ kamerada
    // Tanınmayan kod: iki kez aynı okunmadan "bulunamadı" denmez (bulanık kamerada yanlış okumaya karşı)
    if (!known(code)) {
      if (pending !== code || now - pendingAt > 2000) { pending = code; pendingAt = now; return; }
    }
    pending = '';
    lastCode = code; lastAt = now;
    pausedUntil = now + 900;
    const r = await onCode(code);
    show(code, r || {});
  }

  function show(code, r) {
    const el = $('#cxRes');
    const cls = r.ok === true ? 'ok' : r.ok === 'again' ? 'again' : 'nf';
    vib(cls === 'ok' ? 60 : [80, 60, 80]);
    el.className = `camx-res ${cls}`;
    mount(el, html`<b>${r.title || code}</b>${r.sub ? html`<span>${r.sub}</span>` : ''}`);
    box.classList.remove('flash-ok', 'flash-err'); void box.offsetWidth;
    box.classList.add(cls === 'nf' ? 'flash-err' : 'flash-ok');
  }

  // Dokununca odakla (destekleyen cihazlarda)
  video.addEventListener('click', async () => {
    if (!track) return;
    const cap = (track.getCapabilities && track.getCapabilities()) || {};
    if (cap.focusMode && cap.focusMode.includes('single-shot')) {
      await track.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] }).catch(() => {});
      setTimeout(() => track && track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}), 1200);
    }
  });
  box.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'close') return close();
    if (a.dataset.a === 'torch') return setTorch(!torchOn);
    if (a.dataset.a === 'switch') {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      const cur = track && track.getSettings ? track.getSettings().deviceId : '';
      const next = cams[(cams.findIndex((c) => c.deviceId === cur) + 1) % cams.length];
      savePref({ deviceId: next.deviceId });
      try { await start(next.deviceId); } catch (err) { setHint('Kamera açılamadı: ' + err.message); }
    }
  });
  $('.camx-zoom input').addEventListener('input', (e) => {
    const z = +e.target.value;
    savePref({ zoom: z });
    if (track) track.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {});
  });
  $('#cxManual').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = e.target.querySelector('input');
    const v = inp.value.trim();
    if (!v) return;
    inp.value = ''; inp.blur();
    lastCode = v; lastAt = Date.now();
    show(v, (await onCode(v)) || {});
  });
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);

  function close() {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    stopStream();
    document.removeEventListener('keydown', onKey);
    document.documentElement.classList.remove('camx-open');
    box.remove();
  }

  (async () => {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Bu tarayıcı kameraya erişemiyor (site https üzerinden açılmalı)');
      const camP = start();
      detector = await makeDetector();
      if (detector) engines.push(async () => { const r = await detector.detect(video); return r.length ? r[0].rawValue : null; });
      // zxing: tarayıcı okuyucusu yoksa tek okuyucu; varsa her 3 karede bir büyütülmüş çerçeveyle yedek okuyucu
      const zxP = loadZxing().then((Z) => {
        zx = Z;
        const read = async (opts, mode) => {
          const img = roiImage(mode);
          if (!img) return null;
          const res = await zx.readBarcodes(img, { formats: ZX_FORMATS, maxNumberOfSymbols: 1, tryRotate: true, tryInvert: false, ...opts });
          const ok = res.find((x) => x.isValid && x.text);
          return ok ? ok.text : null;
        };
        const zxNormal = () => read({ tryHarder: true, tryDownscale: true, binarizer: 'LocalAverage' }, 'fast');
        const zxUp = () => read({ tryHarder: true, tryDownscale: false, binarizer: 'GlobalHistogram' }, 'up');
        const zxEnh = () => read({ tryHarder: true, tryDownscale: false, binarizer: 'LocalAverage' }, 'enh');
        // Tarayıcı okuyucusu varsa (Android) o önde; zxing büyütülmüş ve iyileştirilmiş çerçeveyle yedek
        if (detector) engines.push(zxEnh); else engines.push(zxNormal, zxEnh, zxUp);
      }).catch(() => { /* zxing yüklenemezse tarayıcı okuyucusu yeter */ });
      await camP;
      await zxP;
      if (!engines.length) throw new Error('Barkod okuyucu yüklenemedi');
      $('#cxEngine').textContent = detector ? 'Hızlı okuyucu' + (zx ? ' + yedek okuyucu' : '') : 'Okuyucu hazır';
      loop();
    } catch (err) {
      setHint((err && err.name === 'NotAllowedError') ? 'Kamera izni verilmedi. Tarayıcı ayarlarından bu siteye kamera izni verin ya da numarayı aşağıya yazın.' : `Kamera açılamadı: ${err.message || err}. Numarayı aşağıya yazabilirsiniz.`);
      $('#cxEngine').textContent = 'Kamera yok';
    }
  })();

  return { close };
}

/** Bir görüntü dosyasındaki barkodu oku (kamera açılamazsa fotoğraf çekip yüklemek için) */
export async function readImageFile(file) {
  const Z = await loadZxing();
  const res = await Z.readBarcodes(file, { formats: ZX_FORMATS, tryHarder: true, tryRotate: true, maxNumberOfSymbols: 1 });
  const ok = res.find((x) => x.isValid && x.text);
  return ok ? ok.text : null;
}
