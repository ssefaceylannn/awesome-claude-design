// Google E-Tablolar için veri düzeni (tek sayfa: "Veri"). Kurulum dosyasındaki Rapor / Tahmin / Ürünler / Kapasite /
// Mağazalar / Günlük sayfaları bu düzene formüllerle bağlıdır; her gün yalnızca "Veri" sayfası yeni CSV ile değiştirilir.
//
// Satır düzeni sabittir (formüller bu satırlara bakar):
//   1            başlık
//   2            GENEL (toplam sipariş tahmini)
//   3..602       ÜRÜN satırları (çok satandan aza; ürün listesi + kapasite + tahmin), kalanı "BOŞ"
//   603..802     MAĞAZA-LİSTE satırları, kalanı "BOŞ"
//   803..        GÜN (günlük toplam), SATIŞ (gün × ürün), MAĞAZA (gün × mağaza), TAHMİN-GÜN (sonraki 30 gün) satırları
// CSV'de yalnızca tam sayı, ISO tarih (yyyy-aa-gg) ve metin vardır: ondalık ayırıcı dile göre karışmasın.

export const HEADER = ['Tür', 'Tarih', 'Ad', 'SKU', 'Marka', 'Kategori / Platform', 'Adet', 'Sipariş', 'Satışa hazır', 'Yapılabilir', 'Günlük satış', 'Yeter (gün)', 'Tükenme tarihi', 'Durum', 'Haftanın günü',
  'Son 30 gün', 'Günlük tahmin', 'Sonraki 7 gün', 'Sonraki 30 gün', 'Değişim %', 'Yön', 'Son 2 hafta %', 'Yoğun günde', 'En yüksek', 'Doğruluk %',
  'En yoğun gün', 'O gün tahmini', 'En sakin gün', 'O gün tahmini (sakin)', 'Haftanın en yoğun günü', 'Haftanın en sakin günü', '1. hafta', '2. hafta', '3. hafta', '4. hafta', 'Yorum',
  '8 hafta önce', '7 hafta önce', '6 hafta önce', '5 hafta önce', '4 hafta önce', '3 hafta önce', '2 hafta önce', 'Son hafta'];
export const G_ROW = 2, P_START = 3, P_N = 600, S_START = P_START + P_N, S_N = 200, D_START = S_START + S_N;
export const T = { total: 'GENEL', product: 'ÜRÜN', storeList: 'MAĞAZA-LİSTE', day: 'GÜN', sale: 'SATIŞ', store: 'MAĞAZA', fcDay: 'TAHMİN-GÜN', empty: 'BOŞ' };
export const TOTAL_NAME = 'TOPLAM SİPARİŞ';
export const DATE_COLS = [1, 12, 25, 27]; // Tarih, Tükenme tarihi, En yoğun gün, En sakin gün (0 tabanlı)
export const DIR = { up: '↑ Yükseliyor', down: '↓ Düşüyor', flat: '→ Yatay' };
/** 0 tabanlı sütun numarası → harf (A, B, … Z, AA, AB …) */
export const col = (i) => (i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(65 + i - 26));
const MODE = { made: 'Fabrikada hazırlanıyor', ready: 'Hazır alınıyor', skip: 'Takip edilmiyor', none: 'Malzeme girilmemiş' };

const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (ymd) => ((new Date(ymd + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1; // 1 = Pazartesi … 7 = Pazar
const int = (v) => (Number.isFinite(v) ? Math.round(v) : '');
const trn = (v) => Math.round(v).toLocaleString('tr-TR');
const trd = (ymd) => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}`;
// Metin hücreleri formül sanılmasın
const txt = (v) => { const s = String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim(); return /^[=+\-@<>]/.test(s) ? ' ' + s : s; };

/** Tahmin sütunları (P..AR, 29 sütun: P..AJ tahmin, AK..AR son 8 haftanın gerçekleşen toplamı) — x: forecastSet öğesi, ds: describe() sonucu */
function fcCols(x, ds, unit) {
  if (!x || !ds) return Array(29).fill('');
  const f = x.f;
  const pct = ds.change == null ? '' : Math.round(ds.change * 100);
  const words = ds.dir === 'up' ? `%${Math.abs(pct)} artış bekleniyor` : ds.dir === 'down' ? `%${Math.abs(pct)} düşüş bekleniyor` : 'yaklaşık aynı seviyede kalması bekleniyor';
  const note = `Önümüzdeki 30 günde ~${trn(f.next30)} ${unit} (son 30 gün ${trn(f.last30)}): ${words}. `
    + `En yoğun gün ${trd(ds.peak.date)} (~${trn(ds.peak.v)}), en sakin ${trd(ds.low.date)} (~${trn(ds.low.v)}). `
    + `Haftalar: ${ds.weeks.map(trn).join(' → ')}. Son 60 günde yoğun günler ~${trn(f.p90)}, en yüksek ${trn(f.peak)} ${unit}.`;
  return [int(f.last30), int(f.daily), int(f.next7), int(f.next30), pct, ds.dir ? DIR[ds.dir] : '', f.change14 == null ? '' : Math.round(f.change14 * 100),
    int(f.p90), int(f.peak), f.accuracy == null ? '' : Math.round(f.accuracy * 100), ds.peak.date, int(ds.peak.v), ds.low.date, int(ds.low.v), ds.busyDow, ds.calmDow,
    ...ds.weeks.map(int), note, ...pastWeeks(x.y)];
}
/** Son 8 haftanın (son veri gününe kadar 7'şer gün) gerçekleşen toplamları, eskiden yeniye */
function pastWeeks(y) {
  const n = y.length;
  return [7, 6, 5, 4, 3, 2, 1, 0].map((k) => (n < 7 * (k + 1) ? '' : int(y.slice(n - 7 * (k + 1), n - 7 * k).reduce((a, b) => a + b, 0))));
}

/**
 * products: [{ id, name, sku, brand, category, active }], days: [{ date, orders, units, p:{id:[units,orders]}, st:{k:[orders,units,name,platform]} }]
 * capRows: computeCapacity().rows, fc: forecastSet() sonucu, describe: shared/forecast.js describe, today: yyyy-aa-gg
 * Dönüş: { rows, warn: [] }
 */
export function buildSheetRows({ products, days, capRows = [], fc = null, describe = null, today }) {
  const warn = [];
  const cap = new Map(capRows.map((r) => [r.id, r]));
  const ok = !!(fc && fc.enough && describe);
  const fcById = new Map(ok ? fc.items.map((x) => [x.id, x]) : []);
  const desc = (x) => (x && ok ? describe(x, fc.end, addDays) : null);
  const totals = new Map();
  for (const d of days) for (const [id, v] of Object.entries(d.p || {})) totals.set(id, (totals.get(id) || 0) + (v[0] || 0));
  let list = products.filter((p) => p.active !== false || totals.has(p.id) || cap.has(p.id));
  // Çok satandan aza (satışı olmayanlar sonda, katalog sırasıyla)
  const order = new Map(products.map((p, i) => [p.id, i]));
  list.sort((a, b) => (totals.get(b.id) || 0) - (totals.get(a.id) || 0) || order.get(a.id) - order.get(b.id));
  if (list.length > P_N) { warn.push(`${list.length} ürün var; e-tabloya en çok ${P_N} ürün sığar, az satanlar listelenmedi.`); list = list.slice(0, P_N); }
  // Aynı adlı iki ürün varsa SKU eklenir (formüller ürünü adıyla bulur)
  const count = new Map();
  for (const p of list) count.set(p.name, (count.get(p.name) || 0) + 1);
  const name = new Map();
  for (const p of products) name.set(p.id, txt(count.get(p.name) > 1 ? `${p.name} (${p.sku || p.id})` : p.name));
  const meta = new Map(products.map((p) => [p.id, p]));

  const rows = [HEADER.slice()];
  const tot = ok ? fc.total : null;
  rows.push([T.total, today, TOTAL_NAME, '', '', '', '', '', '', '', '', '', '', '', '', ...fcCols(tot, desc(tot), 'sipariş')]);
  for (const p of list) {
    const r = cap.get(p.id);
    const has = r && (r.mode === 'made' || r.mode === 'ready');
    const x = fcById.get(p.id);
    rows.push([T.product, today, name.get(p.id), txt(p.sku), txt(p.brand), txt(p.category),
      has ? int(r.total) : '', has && r.ordersLeft != null ? Math.floor(r.ordersLeft) : '',
      r && r.finished != null ? int(r.finished) : '', has ? int(r.makeable + (r.readyStock || 0)) : '',
      r ? int(r.daily) : '', has && Number.isFinite(r.daysLeft) ? Math.floor(r.daysLeft) : '',
      has && Number.isFinite(r.daysLeft) && r.daysLeft <= 3650 ? addDays(today, Math.floor(r.daysLeft)) : '',
      r ? (MODE[r.mode] || '') + (r.rec && r.rec.auto ? ' (otomatik, kontrol edilmedi)' : '') : (p.active === false ? 'Pasif ürün' : MODE.none), '', ...fcCols(x, desc(x), 'adet')]);
  }
  while (rows.length < S_START - 1) rows.push([T.empty]); // satır k = rows[k-1]

  // Mağaza listesi (ad + platform)
  const stores = new Map();
  for (const d of days) for (const v of Object.values(d.st || {})) {
    const k = `${v[2]}|${v[3] || ''}`;
    const s = stores.get(k) || { name: txt(v[2] || '?'), platform: txt(v[3] || ''), orders: 0 };
    s.orders += v[0] || 0;
    stores.set(k, s);
  }
  let sl = [...stores.values()].sort((a, b) => b.orders - a.orders);
  if (sl.length > S_N) { warn.push(`${sl.length} mağaza var; en çok sipariş alan ${S_N} mağaza listelendi.`); sl = sl.slice(0, S_N); }
  for (const s of sl) rows.push([T.storeList, '', s.name, '', '', s.platform]);
  while (rows.length < D_START - 1) rows.push([T.empty]);

  // Günlük toplamlar, ürün ve mağaza satırları (eski → yeni). GÜN satırları ilk sırada ve ardışık olmalı.
  for (const d of days) rows.push([T.day, d.date, '', '', '', '', int(d.units || 0), int(d.orders || 0), '', '', '', '', '', '', dow(d.date)]);
  for (const d of days) {
    for (const [id, v] of Object.entries(d.p || {})) {
      if (!v[0] && !v[1]) continue;
      const m = meta.get(id) || { name: id };
      rows.push([T.sale, d.date, name.get(id) || txt(m.name), txt(m.sku), txt(m.brand), txt(m.category), int(v[0]), int(v[1]), '', '', '', '', '', '', dow(d.date)]);
    }
    for (const v of Object.values(d.st || {})) {
      if (!v[0] && !v[1]) continue;
      rows.push([T.store, d.date, txt(v[2] || '?'), '', '', txt(v[3] || ''), int(v[1]), int(v[0]), '', '', '', '', '', '', dow(d.date)]);
    }
  }
  // Sonraki 30 günün günlük tahmini (toplam sipariş + tahmini olan ürünler)
  if (ok) {
    const put = (label, f) => f.fc.forEach((v, i) => { const d = addDays(fc.end, i + 1); rows.push([T.fcDay, d, label, '', '', '', int(v), '', '', '', '', '', '', '', dow(d)]); });
    put(TOTAL_NAME, fc.total.f);
    for (const x of fc.items) if (name.has(x.id)) put(name.get(x.id), x.f);
  }
  return { rows, warn };
}

/** CSV (virgülle ayrılmış, UTF-8) */
export function toCsv(rows) {
  const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
