// Google E-Tablolar için veri düzeni (tek sayfa: "Veri"). Kurulum dosyasındaki Rapor / Ürünler / Kapasite /
// Mağazalar sayfaları bu düzene formüllerle bağlıdır; her gün yalnızca "Veri" sayfası yeni CSV ile değiştirilir.
//
// Satır düzeni sabittir (formüller bu satırlara bakar):
//   1            başlık
//   2..601       ÜRÜN satırları (ürün listesi + kapasite), kalanı "BOŞ"
//   602..801     MAĞAZA-LİSTE satırları, kalanı "BOŞ"
//   802..        GÜN (günlük toplam), SATIŞ (gün × ürün), MAĞAZA (gün × mağaza) satırları
// CSV'de yalnızca tam sayı, ISO tarih (yyyy-aa-gg) ve metin vardır: ondalık ayırıcı dile göre karışmasın.

export const HEADER = ['Tür', 'Tarih', 'Ad', 'SKU', 'Marka', 'Kategori / Platform', 'Adet', 'Sipariş', 'Satışa hazır', 'Yapılabilir', 'Günlük satış', 'Yeter (gün)', 'Tükenme tarihi', 'Durum', 'Haftanın günü'];
export const P_START = 2, P_N = 600, S_START = P_START + P_N, S_N = 200, D_START = S_START + S_N;
export const T = { product: 'ÜRÜN', storeList: 'MAĞAZA-LİSTE', day: 'GÜN', sale: 'SATIŞ', store: 'MAĞAZA', empty: 'BOŞ' };
export const DATE_COLS = [1, 12]; // Tarih, Tükenme tarihi (0 tabanlı)
const MODE = { made: 'Fabrikada hazırlanıyor', ready: 'Hazır alınıyor', skip: 'Takip edilmiyor', none: 'Reçete yok' };

const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (ymd) => ((new Date(ymd + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1; // 1 = Pazartesi … 7 = Pazar
const int = (v) => (Number.isFinite(v) ? Math.round(v) : '');
// Metin hücreleri formül sanılmasın
const txt = (v) => { const s = String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim(); return /^[=+\-@<>]/.test(s) ? ' ' + s : s; };

/**
 * products: [{ id, name, sku, brand, category, active }], days: [{ date, orders, units, p:{id:[units,orders]}, st:{k:[orders,units,name,platform]} }]
 * capRows: computeCapacity().rows (isteğe bağlı), today: yyyy-aa-gg
 * Dönüş: { rows, warn: [] }
 */
export function buildSheetRows({ products, days, capRows = [], today }) {
  const warn = [];
  const cap = new Map(capRows.map((r) => [r.id, r]));
  const sold = new Set();
  for (const d of days) for (const id of Object.keys(d.p || {})) sold.add(id);
  let list = products.filter((p) => p.active !== false || sold.has(p.id) || cap.has(p.id));
  if (list.length > P_N) { warn.push(`${list.length} ürün var; e-tabloya en çok ${P_N} ürün sığar, fazlası listelenmedi.`); list = list.slice(0, P_N); }
  // Aynı adlı iki ürün varsa SKU eklenir (formüller ürünü adıyla bulur)
  const count = new Map();
  for (const p of list) count.set(p.name, (count.get(p.name) || 0) + 1);
  const name = new Map();
  for (const p of products) name.set(p.id, txt(count.get(p.name) > 1 ? `${p.name} (${p.sku || p.id})` : p.name));
  const meta = new Map(products.map((p) => [p.id, p]));

  const rows = [HEADER.slice()];
  for (const p of list) {
    const r = cap.get(p.id);
    const has = r && (r.mode === 'made' || r.mode === 'ready');
    rows.push([T.product, today, name.get(p.id), txt(p.sku), txt(p.brand), txt(p.category),
      has ? int(r.total) : '', has && r.ordersLeft != null ? Math.floor(r.ordersLeft) : '',
      r && r.finished != null ? int(r.finished) : '', has ? int(r.makeable + (r.readyStock || 0)) : '',
      r ? int(r.daily) : '', has && Number.isFinite(r.daysLeft) ? Math.floor(r.daysLeft) : '',
      has && Number.isFinite(r.daysLeft) && r.daysLeft <= 3650 ? addDays(today, Math.floor(r.daysLeft)) : '',
      r ? MODE[r.mode] || '' : (p.active === false ? 'Pasif ürün' : MODE.none), '']);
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

  // Günlük toplamlar, ürün ve mağaza satırları (eski → yeni)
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
  return { rows, warn };
}

/** CSV (virgülle ayrılmış, UTF-8) */
export function toCsv(rows) {
  const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
