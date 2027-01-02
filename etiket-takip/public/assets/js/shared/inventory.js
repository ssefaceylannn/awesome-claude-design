// Depo / envanter tablolarını çözümleme (yalnızca okuma). Sütunlar başlık adlarından tanınır; sabit bir düzen gerekmez.
import { fold } from './text.js';

// Başlık → alan. Sıra önemli: ilk eşleşen kazanır; daha özel olanlar önce.
const FIELDS = [
  ['date', /^(tarih|islem tarihi|giris tarihi|cikis tarihi|gelis tarihi|sevk tarihi|kayit tarihi|date|gun|zaman)$|tarih/],
  ['sku', /^(sku|stok kodu|urun kodu|kod|barkod|barcode|malzeme kodu|stok no|urun no)$|(^| )(sku|kodu?)$/],
  ['in', /^(giris|gelen|giren|alis|alinan|giris miktari|gelen miktar|giris adedi|giris adet|stok giris)$|giris (miktar|adet)/],
  ['out', /^(cikis|giden|cikan|satis|sevk|sevk edilen|cikis miktari|cikis adedi|cikis adet|stok cikis|harcanan|kullanilan)$|cikis (miktar|adet)/],
  ['balance', /^(kalan|bakiye|stok|mevcut|mevcut stok|kalan stok|anlik stok|anlik stok miktari|stok miktari|toplam stok|guncel stok)$/],
  ['qty', /^(miktar|adet|adet sayisi|miktari|sayi|koli adedi|toplam adet|toplam)$/],
  ['type', /^(islem|islem turu|islem tipi|tur|tip|hareket|hareket turu|hareket tipi|giris\/cikis|giris cikis|durum)$/],
  ['from', /^(nereden|kimden|gonderen|tedarikci|tedarikci firma|firma|uretici|kaynak|cari|cari adi|satici|gelen yer|geldigi yer|depo|cikis deposu)$/],
  ['to', /^(nereye|kime|alici|teslim alan|gonderilen|gittigi yer|musteri|giris deposu|hedef|cikilan yer|cikis yeri|cikan yer|gonderilen yer|kullanim yeri)$/],
  ['doc', /^(irsaliye|irsaliye no|fatura|fatura no|belge|belge no|evrak|evrak no|fis no|siparis no|lot|lot no|parti|parti no|seri no)$/],
  ['who', /^(kaydeden|personel|kullanici|sorumlu|teslim eden|islem yapan|kim)$/],
  ['brand', /^(marka|brand)$/],
  ['category', /^(kategori|kategori adi|grup|urun grubu|category)$/],
  ['unit', /^(birim|olcu birimi)$/],
  ['name', /^(urun|urun adi|urun ismi|malzeme|malzeme adi|stok adi|urun\/malzeme|aciklama urun|isim|ad|product)$|urun adi/],
  ['note', /^(aciklama|aciklamalar|not|notlar|detay|bilgi|yorum)$/],
];
export const FIELD_LABEL = {
  date: 'Tarih', sku: 'SKU', name: 'Ürün', brand: 'Marka', category: 'Kategori', in: 'Giriş', out: 'Çıkış', qty: 'Miktar',
  balance: 'Kalan', type: 'İşlem', from: 'Nereden', to: 'Nereye', doc: 'Belge', who: 'Kaydeden', unit: 'Birim', note: 'Açıklama',
};

/** Başlık metnini alan adına çevir (bulunamazsa null) */
export function fieldOf(header) {
  const h = fold(String(header || '')).replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!h) return null;
  for (const [f, re] of FIELDS) if (re.test(h)) return f;
  return null;
}

/** Sayı: "1.234", "1.234,5", "1234.5", "12 adet", "-3" → sayı; boş/anlamsız → null */
export function num(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v).trim().replace(/\s+/g, '').replace(/[^\d.,-]/g, '');
  if (!s || !/\d/.test(s)) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /,\d{3}$/.test(s) && !/^-?0,/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

/** Tarih → "YYYY-MM-DD" (Türkiye biçimi gün.ay.yıl öncelikli); tanınmazsa '' */
export function ymdOf(v) {
  if (v == null) return '';
  const s = String(v).trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return fmt(+m[1], +m[2], +m[3]);
  m = s.match(/^Date\((\d{4}),(\d{1,2}),(\d{1,2})/); // gviz
  if (m) return fmt(+m[1], +m[2] + 1, +m[3]);
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) {
    let d = +m[1], mo = +m[2], y = +m[3];
    if (y < 100) y += 2000;
    if (mo > 12 && d <= 12) [d, mo] = [mo, d]; // ay/gün/yıl yazılmışsa
    return fmt(y, mo, d);
  }
  const tr = ['ocak', 'subat', 'mart', 'nisan', 'mayis', 'haziran', 'temmuz', 'agustos', 'eylul', 'ekim', 'kasim', 'aralik'];
  m = fold(s).match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
  if (m) { const i = tr.findIndex((x) => m[2].startsWith(x.slice(0, 3))); if (i >= 0) return fmt(+m[3], i + 1, +m[1]); }
  return '';
}
function fmt(y, m, d) {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return '';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Sayfa adından hareket yönü: "GİRİŞ" sayfası → giriş, "ÇIKIŞ" → çıkış */
export function tabDirection(name) {
  const f = fold(String(name || ''));
  if (/giris|gelen|alis|kabul/.test(f) && !/cikis/.test(f)) return 'in';
  if (/cikis|giden|sevk|satis|sarf/.test(f) && !/giris/.test(f)) return 'out';
  return '';
}
/** İşlem sütunundaki yazıdan yön */
function typeDirection(t) {
  const f = fold(String(t || ''));
  if (!f) return '';
  if (/giris|gelen|alis|iade al|kabul|uretim|uretildi|\+/.test(f)) return 'in';
  if (/cikis|giden|sevk|satis|sarf|fire|zayi|iade et|-/.test(f)) return 'out';
  return '';
}

/** İlk 15 satırdan başlık satırını bul: en çok tanınan başlık içeren satır (en az 2) */
export function findHeader(rows) {
  let best = -1, score = 1;
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const fs = new Set(rows[i].map(fieldOf).filter(Boolean));
    if (fs.size > score) { score = fs.size; best = i; }
  }
  return best;
}

/**
 * Bir tablo sayfasını çözümle.
 * Dönüş: { tab, header, cols: {alan: sütun}, kind: 'moves'|'balance'|'table', moves: [...], balances: [...], rows }
 *  - moves: tarihli giriş/çıkış satırları { tab, row, date, sku, name, brand, category, in, out, from, to, doc, who, note, type }
 *  - balances: tarih olmadan ürün başına kalan { tab, row, sku, name, brand, category, in, out, balance }
 */
export function parseTab(tab, rows) {
  // Excel'den gelen sayılar sayı olarak kalır (1.234 ondalığı binlik sanılmasın); diğer her şey metin
  rows = (rows || []).map((r) => (Array.isArray(r) ? r.map((c) => (c == null ? '' : typeof c === 'number' ? c : String(c))) : []));
  const h = findHeader(rows);
  const res = { tab, header: h >= 0 ? rows[h] : [], cols: {}, kind: 'table', moves: [], balances: [], rows, headerRow: h };
  if (h < 0) return res;
  rows[h].forEach((c, i) => { const f = fieldOf(c); if (f && res.cols[f] == null) res.cols[f] = i; });
  const C = res.cols;
  const dir = tabDirection(tab);
  // Hareket sayfası: tarih + (giriş/çıkış sütunu) ya da (miktar + yön: işlem sütunu veya sayfa adında giriş/çıkış).
  // Yönü belli olmayan "Tarih + Miktar" sayfaları giriş sayılmaz; stok listesi olarak okunur.
  const hasQty = C.in != null || C.out != null || (C.qty != null && (C.type != null || !!dir));
  const isMoves = C.date != null && hasQty;
  const isBalance = !isMoves && (C.sku != null || C.name != null) && (C.balance != null || C.in != null || C.out != null || C.qty != null);
  res.kind = isMoves ? 'moves' : isBalance ? 'balance' : 'table';
  const get = (r, f) => (C[f] == null ? '' : String(r[C[f]] ?? '').trim());
  const val = (r, f) => (C[f] == null ? '' : typeof r[C[f]] === 'number' ? r[C[f]] : get(r, f));
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r.some((c) => String(c).trim())) continue;
    const base = { tab, row: i + 1, sku: get(r, 'sku'), name: get(r, 'name'), brand: get(r, 'brand'), category: get(r, 'category') };
    if (!base.sku && !base.name) continue;
    if (/^(toplam|genel toplam|total)$/i.test(fold(base.name || base.sku))) continue;
    if (isMoves) {
      const date = ymdOf(get(r, 'date'));
      let inQ = num(val(r, 'in')), outQ = num(val(r, 'out'));
      const q = num(val(r, 'qty'));
      const type = get(r, 'type');
      if (inQ == null && outQ == null && q != null) {
        const d = typeDirection(type) || dir || (q < 0 ? 'out' : 'in');
        if (d === 'out') outQ = Math.abs(q); else inQ = Math.abs(q);
      }
      if (!inQ && !outQ) continue;
      res.moves.push({ ...base, date, in: inQ || 0, out: outQ || 0, type, from: get(r, 'from'), to: get(r, 'to'), doc: get(r, 'doc'), who: get(r, 'who'), unit: get(r, 'unit'), note: get(r, 'note') });
    } else if (isBalance) {
      const bal = num(val(r, 'balance'));
      const inQ = num(val(r, 'in')), outQ = num(val(r, 'out'));
      const q = num(val(r, 'qty'));
      res.balances.push({ ...base, in: inQ, out: outQ, balance: bal != null ? bal : inQ != null || outQ != null ? (inQ || 0) - (outQ || 0) : q });
    }
  }
  return res;
}

/** Ürün anahtarı: SKU varsa SKU, yoksa ad */
export const itemKey = (m) => (m.sku ? 'S:' + String(m.sku).trim().toUpperCase() : 'N:' + fold(m.name));

/** Hareketleri ürün başına özetle */
export function summarize(moves) {
  const map = new Map();
  for (const m of moves) {
    const k = itemKey(m);
    let x = map.get(k);
    if (!x) { x = { key: k, sku: m.sku, name: m.name, brand: m.brand, category: m.category, in: 0, out: 0, count: 0, first: '', last: '', lastIn: '', lastOut: '', sources: new Map(), dests: new Map() }; map.set(k, x); }
    if (!x.name && m.name) x.name = m.name;
    if (!x.sku && m.sku) x.sku = m.sku;
    if (!x.brand && m.brand) x.brand = m.brand;
    if (!x.category && m.category) x.category = m.category;
    x.in += m.in; x.out += m.out; x.count++;
    if (m.date) {
      if (!x.first || m.date < x.first) x.first = m.date;
      if (!x.last || m.date > x.last) x.last = m.date;
      if (m.in && (!x.lastIn || m.date > x.lastIn)) x.lastIn = m.date;
      if (m.out && (!x.lastOut || m.date > x.lastOut)) x.lastOut = m.date;
    }
    if (m.in && m.from) x.sources.set(m.from, (x.sources.get(m.from) || 0) + m.in);
    if (m.out && m.to) x.dests.set(m.to, (x.dests.get(m.to) || 0) + m.out);
  }
  return [...map.values()];
}

/** Kaynak (nereden) başına özet */
export function bySource(moves) {
  const map = new Map();
  for (const m of moves) {
    if (!m.in) continue;
    const k = m.from || '(belirtilmemiş)';
    let x = map.get(k);
    if (!x) { x = { name: k, qty: 0, count: 0, first: '', last: '', items: new Map() }; map.set(k, x); }
    x.qty += m.in; x.count++;
    if (m.date) { if (!x.first || m.date < x.first) x.first = m.date; if (!x.last || m.date > x.last) x.last = m.date; }
    const nm = m.name || m.sku;
    x.items.set(nm, (x.items.get(nm) || 0) + m.in);
  }
  return [...map.values()].sort((a, b) => b.qty - a.qty);
}

/** Dönem (gün/hafta/ay) başına giriş-çıkış */
export function byPeriod(moves, unit = 'month') {
  const map = new Map();
  for (const m of moves) {
    if (!m.date) continue;
    let k = m.date.slice(0, 7);
    if (unit === 'day') k = m.date;
    else if (unit === 'week') { const d = new Date(m.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); k = d.toISOString().slice(0, 10); }
    const x = map.get(k) || { key: k, in: 0, out: 0, count: 0 };
    x.in += m.in; x.out += m.out; x.count++;
    map.set(k, x);
  }
  return [...map.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

/** Google E-Tablolar "htmlview" sayfasından sayfa adları ve gid'ler */
export function parseSheetTabs(htmlText) {
  const out = [];
  const seen = new Set();
  const dec = (s) => s.replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\\//g, '/').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  const re = /name:\s*"((?:[^"\\]|\\.)*)"[^{}]*?gid:\s*"(\d+)"/g;
  let m;
  while ((m = re.exec(htmlText))) { if (!seen.has(m[2])) { seen.add(m[2]); out.push({ name: dec(m[1]), gid: m[2] }); } }
  if (!out.length) {
    // Yedek biçim: <li id="sheet-button-123"><a ...>Ad</a>
    const re2 = /id="sheet-button-(\d+)"[^>]*>\s*<a[^>]*>([^<]+)</g;
    while ((m = re2.exec(htmlText))) if (!seen.has(m[1])) { seen.add(m[1]); out.push({ name: m[2].trim(), gid: m[1] }); }
  }
  return out;
}

/** ExcelJS hücre değeri → metin ya da sayı (tarih gün.ay.yıl, formül sonucu, zengin metin) */
export function cellValue(v) {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? v : '';
  if (typeof v === 'boolean') return v ? 'DOĞRU' : 'YANLIŞ';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const p = (x) => String(x).padStart(2, '0');
    return `${p(v.getUTCDate())}.${p(v.getUTCMonth() + 1)}.${v.getUTCFullYear()}`;
  }
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    if ('text' in v) return String(v.text ?? '');
    if ('sharedFormula' in v || 'formula' in v) return '';
    return '';
  }
  return String(v);
}

/**
 * Okunan sayfaları birbirine bağla (list: [{ t: {name}, p: parseTab sonucu }]):
 * katalog sayfasından (SKU + ad, miktarsız) SKU/marka/kategori eşlenir, adı aynı ürünler aynı SKU'yu alır,
 * başka bir sayfanın kopyası olan hareket sayfası `dupOf` ile işaretlenir (toplamlara katılmaz).
 */
export function linkSheets(list, enrich = (m) => m) {
  const norm = (s) => fold(s).replace(/\s+/g, ' ').trim();
  const byName = new Map(), bySku = new Map();
  const put = (x) => {
    if (!x.name) return;
    const k = norm(x.name);
    const cur = byName.get(k) || {};
    byName.set(k, { sku: cur.sku || x.sku || '', brand: cur.brand || x.brand || '', category: cur.category || x.category || '', unit: cur.unit || x.unit || '' });
    if (x.sku) { const s2 = String(x.sku).trim().toUpperCase(); const c2 = bySku.get(s2) || {}; bySku.set(s2, { name: c2.name || x.name, brand: c2.brand || x.brand || '', category: c2.category || x.category || '', unit: c2.unit || x.unit || '' }); }
  };
  for (const x of list) if (x.p.kind === 'table' && x.p.cols.sku != null && x.p.cols.name != null) {
    const C = x.p.cols, g = (r, f) => (C[f] == null ? '' : String(r[C[f]] ?? '').trim());
    for (let i = x.p.headerRow + 1; i < x.p.rows.length; i++) { const r = x.p.rows[i]; if (g(r, 'sku') && g(r, 'name')) put({ sku: g(r, 'sku'), name: g(r, 'name'), brand: g(r, 'brand'), category: g(r, 'category'), unit: g(r, 'unit') }); }
    x.catalog = true;
  }
  for (const x of list) for (const m of x.p.moves) put(m);
  const fill = (m) => {
    const k = m.name ? norm(m.name) : '';
    const a = k ? byName.get(k) : null;
    const sku = m.sku || (a && a.sku) || '';
    const b = sku ? bySku.get(String(sku).trim().toUpperCase()) : null;
    return enrich({ ...m, sku, name: m.name || (b && b.name) || '', brand: m.brand || (a && a.brand) || (b && b.brand) || '', category: m.category || (a && a.category) || (b && b.category) || '', unit: m.unit || (a && a.unit) || (b && b.unit) || '' });
  };
  for (const x of list) { x.p.moves = x.p.moves.map(fill); x.p.balances = x.p.balances.map(fill); }
  const key = (m) => `${m.date}|${itemKey(m)}|${m.in}|${m.out}`;
  const sets = new Map(list.map((x) => [x, new Set(x.p.moves.map(key))]));
  for (const x of list) {
    if (!x.p.moves.length) continue;
    const host = list.find((y) => y !== x && !y.dupOf && y.p.moves.length >= x.p.moves.length && x.p.moves.every((m) => sets.get(y).has(key(m))));
    if (host) x.dupOf = host.t.name;
  }
  return list;
}

/**
 * Ürün başına stok: tablodaki kalan/stok sütunu (sheetBal) + hareketlerden hesaplanan giriş/çıkış/net.
 * list: kopya olmayan sayfalar; moves: bu sayfaların hareketleri. Tarih filtresinden bağımsızdır.
 */
export function sheetStock(list, moves) {
  const map = new Map();
  for (const x of list) for (const b of x.p.balances) {
    const k = itemKey(b);
    const cur = map.get(k) || { key: k, sku: b.sku, name: b.name, brand: b.brand, category: b.category, unit: b.unit || '', sheetBal: null, sheetIn: null, sheetOut: null, tab: x.t.name };
    if (b.balance != null) cur.sheetBal = (cur.sheetBal || 0) + b.balance;
    if (b.in != null) cur.sheetIn = (cur.sheetIn || 0) + b.in;
    if (b.out != null) cur.sheetOut = (cur.sheetOut || 0) + b.out;
    map.set(k, cur);
  }
  for (const s of summarize(moves)) {
    const cur = map.get(s.key) || { key: s.key, sku: s.sku, name: s.name, brand: s.brand, category: s.category, unit: '', sheetBal: null };
    Object.assign(cur, { in: s.in, out: s.out, net: s.in - s.out, last: s.last, lastIn: s.lastIn });
    cur.name = cur.name || s.name; cur.brand = cur.brand || s.brand; cur.category = cur.category || s.category;
    map.set(s.key, cur);
  }
  for (const m of moves) { const c = map.get(itemKey(m)); if (c && !c.unit && m.unit) c.unit = m.unit; }
  return [...map.values()];
}
/** Anlık stok: tabloda kalan/stok sütunu varsa o, yoksa giriş − çıkış */
export const currentQty = (x) => (x.sheetBal != null ? x.sheetBal : x.net != null ? x.net : 0);
