// Satış tahmini (yalnızca bilgi). Birkaç basit yöntem geçmişe karşı denenir ("geriye dönük test"):
// son 4 haftanın her biri için o haftadan önceki veriyle tahmin yapılıp gerçekleşenle karşılaştırılır.
// Hatası en düşük yöntemler ağırlıklı birleştirilir; her açılışta en yeni veriyle yeniden seçilir.
// Geçmişte kaydedilen tahminler gerçekleşenle karşılaştırılıp sistematik sapma (hep fazla / hep az) düzeltilir.

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sum = (a) => a.reduce((x, y) => x + y, 0);

/** Haftanın günü katsayıları (son 8 hafta): o günün ortalaması / genel ortalama */
function weekdayFactors(y, dow0) {
  const n = y.length, start = Math.max(0, n - 56);
  const by = Array.from({ length: 7 }, () => []);
  for (let i = start; i < n; i++) by[(dow0 + i) % 7].push(y[i]);
  const all = mean(y.slice(start));
  return by.map((a) => (all > 0 && a.length ? mean(a) / all : 1));
}

// Her yöntem: (geçmiş dizi, ilk günün haftagünü, kaç gün) → tahmin dizisi
export const METHODS = {
  ort7: { label: 'Son 7 gün ortalaması', fn: (y, d0, h) => Array(h).fill(mean(y.slice(-7))) },
  ort28: { label: 'Son 28 gün ortalaması', fn: (y, d0, h) => Array(h).fill(mean(y.slice(-28))) },
  haftagunu: {
    label: 'Haftanın günü ortalaması',
    fn: (y, d0, h) => {
      const n = y.length;
      return Array.from({ length: h }, (_, k) => {
        const same = [];
        for (let i = n - 7 + (k % 7); i >= 0 && same.length < 4; i -= 7) same.push(y[i]);
        return mean(same);
      });
    },
  },
  egilim: {
    label: 'Eğilim + haftanın günü',
    fn: (y, d0, h) => {
      // Haftanın günü etkisi çıkarılmış seri üzerinde sönümlü Holt (düzey + eğilim)
      const f = weekdayFactors(y, d0);
      const z = y.map((v, i) => { const c = f[(d0 + i) % 7]; return c > 0 ? v / c : v; });
      const a = 0.3, b = 0.1, phi = 0.9;
      let L = mean(z.slice(0, Math.min(7, z.length))), T = 0;
      for (const v of z) { const L0 = L; L = a * v + (1 - a) * (L + phi * T); T = b * (L - L0) + (1 - b) * phi * T; }
      const n = y.length;
      let damp = 0;
      return Array.from({ length: h }, (_, k) => { damp += phi ** (k + 1); return Math.max(0, (L + damp * T) * f[(d0 + n + k) % 7]); });
    },
  },
};

/** Ağırlıklı mutlak yüzde hata: Σ|gerçek − tahmin| / Σ gerçek */
export function wape(actual, fc) {
  const s = sum(actual);
  if (!s) return sum(fc) ? 1 : 0;
  return actual.reduce((a, v, i) => a + Math.abs(v - (fc[i] || 0)), 0) / s;
}

/**
 * y: günlük satış (takvim günleri, en eskiden en yeniye, bugün hariç), dow0: y[0]'ın haftagünü (0=Pazar), h: kaç gün
 * bias: geçmiş tahmin kayıtlarından düzeltme katsayısı (1 = düzeltme yok)
 */
export function forecast(y, dow0, h = 30, { bias = 1 } = {}) {
  const n = y.length;
  const folds = [];
  for (let k = 4; k >= 1; k--) { const cut = n - 7 * k; if (cut >= 21) folds.push(cut); }
  const scores = {};
  for (const [id, m] of Object.entries(METHODS)) {
    if (!folds.length) { scores[id] = null; continue; }
    const errs = folds.map((cut) => wape(y.slice(cut, cut + 7), m.fn(y.slice(0, cut), dow0, 7)));
    scores[id] = mean(errs);
  }
  const ranked = Object.entries(scores).filter(([, v]) => v != null).sort((a, b) => a[1] - b[1]);
  let used, fc;
  if (!ranked.length) {
    used = [['ort7', 1]];
    fc = METHODS.ort7.fn(y, dow0, h);
  } else {
    // En iyi yöntem + hatası en iyinin 1,5 katını geçmeyenler (en fazla 3)
    const top = ranked.slice(0, 3).filter(([, e], i) => i === 0 || e <= Math.max(0.02, ranked[0][1]) * 1.5);
    const w = top.map(([, e]) => 1 / Math.max(0.05, e) ** 2);
    const W = sum(w);
    used = top.map(([id], i) => [id, w[i] / W]);
    const parts = top.map(([id]) => METHODS[id].fn(y, dow0, h));
    fc = Array.from({ length: h }, (_, k) => parts.reduce((a, p, i) => a + p[k] * w[i], 0) / W);
  }
  const b = Math.min(1.3, Math.max(0.7, bias || 1));
  fc = fc.map((v) => Math.max(0, v * b));
  const err = ranked.length ? ranked[0][1] : null;
  // Eğilim: son 14 gün / önceki 14 gün, tahmin 30 gün / son 30 gün
  const last14 = mean(y.slice(-14)), prev14 = mean(y.slice(-28, -14));
  const last30 = sum(y.slice(-30));
  const recent = y.slice(-60).filter((v) => v > 0).sort((a, c) => a - c);
  const p90 = recent.length ? recent[Math.min(recent.length - 1, Math.floor(recent.length * 0.9))] : 0;
  return {
    fc, best: ranked.length ? ranked[0][0] : 'ort7', used, scores, err, accuracy: err == null ? null : Math.max(0, 1 - err),
    daily: mean(fc), next7: sum(fc.slice(0, 7)), next30: sum(fc.slice(0, 30)), last30, change14: prev14 > 0 ? last14 / prev14 - 1 : null,
    p90, peak: recent.length ? recent[recent.length - 1] : 0, band: err == null ? null : [mean(fc) * Math.max(0, 1 - err), mean(fc) * (1 + err)], bias: b,
  };
}

/**
 * Kaydedilmiş tahminlerin gerçekleşenle karşılaştırılması.
 * logs: [{ date, items: [{ id, start, f: [günlük] }] }], actual(id, ymd) → gerçekleşen (bilinmiyorsa null), until: son tam gün
 * Dönüş: { byId: Map(id → { fc, act, wape, bias }), overall: { fc, act, wape } }
 */
export function scoreLogs(logs, actual, until, addDays) {
  const byId = new Map();
  let F = 0, A = 0, E = 0;
  for (const lg of logs) for (const it of lg.items || []) {
    let d = it.start;
    for (const v of it.f || []) {
      if (d > until) break;
      const a = actual(it.id, d);
      if (a != null) {
        const x = byId.get(it.id) || { fc: 0, act: 0, err: 0 };
        x.fc += v; x.act += a; x.err += Math.abs(a - v);
        byId.set(it.id, x);
        F += v; A += a; E += Math.abs(a - v);
      }
      d = addDays(d, 1);
    }
  }
  for (const x of byId.values()) { x.wape = x.act ? x.err / x.act : null; x.bias = x.act > 0 && x.fc > 0 ? x.act / x.fc : 1; }
  return { byId, overall: { fc: F, act: A, wape: A ? E / A : null } };
}

/**
 * Tüm tahmin seti (site Tahmin sekmesi ve E-Tablolar dosyası aynı hesabı kullanır).
 * allDays: [{ date, has, orders, p:{id:[units,...]} }] (takvim sırası), logs: kayıtlı tahminler, addDays(ymd,n)
 * Baştaki/sondaki etiket yüklenmemiş günler çıkarılır. En çok satan `top` ürün için tahmin yapılır.
 */
export function forecastSet(allDays, logs, addDays, { top = 40, h = 30 } = {}) {
  const first = allDays.findIndex((d) => d.has);
  let last = allDays.length - 1;
  while (last >= 0 && !allDays[last].has) last--;
  const days = first < 0 ? [] : allDays.slice(first, last + 1);
  const end = days.length ? days[days.length - 1].date : allDays.length ? allDays[allDays.length - 1].date : '';
  const dow0 = days.length ? new Date(days[0].date + 'T00:00:00Z').getUTCDay() : 0;
  const byDate = new Map(allDays.map((d) => [d.date, d]));
  const actual = (id, d) => { const x = byDate.get(d); if (!x || !x.has) return null; return id === '__total' ? x.orders : ((x.p || {})[id] || [0])[0]; };
  const sc = scoreLogs(logs || [], actual, end, addDays);
  const totals = new Map();
  for (const d of days) for (const [id, v] of Object.entries(d.p || {})) totals.set(id, (totals.get(id) || 0) + v[0]);
  const ids = [...totals.entries()].filter(([, u]) => u > 0).sort((a, b) => b[1] - a[1]).slice(0, top).map(([id]) => id);
  const mk = (id, y) => { const s = sc.byId.get(id); const bias = s && s.act >= 20 ? s.bias : 1; return { id, f: forecast(y, dow0, h, { bias }), past: s || null, y }; };
  const total = mk('__total', days.map((d) => d.orders || 0));
  const items = ids.map((id) => mk(id, days.map((d) => ((d.p || {})[id] || [0])[0])));
  return { total, items, days, start: days.length ? days[0].date : end, end, overall: sc.overall, enough: days.length >= 14 };
}

const DOW_TR = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
/**
 * Okunur özet: ne zaman artar/azalır, ne kadara çıkar. x: forecastSet öğesi, end: son veri günü
 * Dönüş: { dir, change, weeks[4], peak:{date,v}, low:{date,v}, busyDow, calmDow }
 */
export function describe(x, end, addDays) {
  const f = x.f, fc = f.fc;
  const change = f.last30 > 0 ? f.next30 / f.last30 - 1 : null;
  const dir = change == null ? '' : change >= 0.05 ? 'up' : change <= -0.05 ? 'down' : 'flat'; // ±%5 altı: yatay
  const weeks = [0, 1, 2, 3].map((w) => fc.slice(w * 7, w * 7 + 7).reduce((a, b) => a + b, 0));
  let pi = 0, li = 0;
  fc.forEach((v, i) => { if (v > fc[pi]) pi = i; if (v < fc[li]) li = i; });
  const day = (i) => addDays(end, i + 1);
  // Haftanın günü: son 8 haftanın ortalaması
  const y = x.y, n = y.length, by = Array.from({ length: 7 }, () => []);
  const d0 = new Date(addDays(end, -(n - 1)) + 'T00:00:00Z').getUTCDay();
  for (let i = Math.max(0, n - 56); i < n; i++) by[(d0 + i) % 7].push(y[i]);
  const avg = by.map((a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0));
  let bi = 0, ci = 0;
  avg.forEach((v, i) => { if (v > avg[bi]) bi = i; if (v < avg[ci]) ci = i; });
  return { dir, change, weeks, peak: { date: day(pi), v: fc[pi] || 0 }, low: { date: day(li), v: fc[li] || 0 }, busyDow: DOW_TR[bi], calmDow: DOW_TR[ci] };
}
