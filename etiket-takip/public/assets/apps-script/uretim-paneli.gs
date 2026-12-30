/**
 * Etiket Takip → "STOK YÖNETİM SİSTEMİ ANA PANEL" bağlantısı (Google Apps Script, web uygulaması).
 *
 * KURULUM (tabloda düzenleme yetkisi olan biri, bir kez):
 *  1. Tabloyu açın → Uzantılar → Apps Script. Bu dosyanın tamamını yapıştırıp kaydedin.
 *  2. Sol menü → Proje Ayarları → Komut dosyası özellikleri → "ETIKET_SECRET" adında bir özellik ekleyin;
 *     değeri, Etiket Takip'teki "Tablo Senkron" sayfasında gösterilen gizli anahtar olsun.
 *  3. Dağıt → Yeni dağıtım → Tür: Web uygulaması · Yürüten: Ben · Erişim: Herkes → Dağıt → izinleri onaylayın.
 *  4. Çıkan "Web uygulaması URL'si"ni Etiket Takip → Tablo Senkron → Kurulum'a yapıştırın.
 *
 * Site yalnızca şu işleri yaptırır (başka hiçbir hücreye dokunmaz):
 *  - day:  GÜNLÜK VERİ'de bir günün sütununa ürün adetlerini SKU'ya göre yazar (yalnızca sitedeki SKU'lar; diğer satırlar kalır). Pazartesi, Pazar/Pazartesi
 *          formülünün bağlı olduğu sütuna yazılır (formülden bulunur). Cumartesi yeni hafta başlar: gün sütunları
 *          temizlenir (formüller kalır) ve tarih aralığı yazılır.
 *  - week: GÜNLÜK VERİ'nin TOPLAM sütununu HAFTALIK VERİ'de sıradaki haftaya yazar. Sıradaki hafta: başlık rengi
 *          1. haftanınkinden farklı olan ilk hafta (hepsi aynıysa 1. hafta); yazılan haftanın başlığı turun rengine
 *          boyanır (kırmızı tur bitince siyah tur başlar ve tersi).
 *  - read: tablodaki sayıları siteye gösterir (değiştirmez).
 */
const DAILY = 'GÜNLÜK VERİ';
const WEEKLY = 'HAFTALIK VERİ';
const DAYS = ['Cumartesi', 'Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma'];
const RED = '#ff0000', BLACK = '#000000';

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'Geçersiz istek' }); }
  const secret = PropertiesService.getScriptProperties().getProperty('ETIKET_SECRET');
  if (!secret || body.secret !== secret) return out_({ ok: false, error: 'Gizli anahtar tutmuyor' });
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (body.action === 'ping') return out_({ ok: true, title: ss.getName() });
    if (body.action === 'read') return out_({ ok: true, ...read_(ss) });
    if (body.action === 'day') return out_({ ok: true, ...writeDay_(ss, body) });
    if (body.action === 'week') return out_({ ok: true, ...writeWeek_(ss, body) });
    return out_({ ok: false, error: 'Bilinmeyen işlem' });
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
const norm_ = (s) => String(s == null ? '' : s).trim().toUpperCase();

/** GÜNLÜK VERİ yerleşimi: başlıklardan sütunlar, SKU satırları, Pazartesi'nin bağlı olduğu sütun */
function dailyLayout_(ss) {
  const sh = ss.getSheetByName(DAILY);
  if (!sh) throw new Error(`"${DAILY}" sayfası bulunamadı`);
  const lastCol = sh.getLastColumn();
  const head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map((x) => String(x).trim());
  const col = (name) => head.findIndex((h) => h.toLocaleUpperCase('tr-TR') === name.toLocaleUpperCase('tr-TR')) + 1;
  const skuCol = col('SKU');
  if (!skuCol) throw new Error('GÜNLÜK VERİ: SKU sütunu yok');
  const days = {};
  for (const d of DAYS) { days[d] = col(d); if (!days[d]) throw new Error(`GÜNLÜK VERİ: "${d}" sütunu yok`); }
  const totalCol = col('TOPLAM');
  const rows = lastDataRow_(sh, skuCol);
  const skus = rows > 1 ? sh.getRange(2, skuCol, rows - 1, 1).getValues().map((r) => norm_(r[0])) : [];
  // Pazartesi (ve Pazar) formülü hangi sütuna bağlı? Ör. =ROUNDUP(AC2/2,0) → AC
  let mondaySrc = days['Pazartesi'];
  const f = sh.getRange(2, days['Pazartesi']).getFormula() || sh.getRange(2, days['Pazar']).getFormula();
  const m = f && f.match(/\$?([A-Z]{1,3})\$?2\b/);
  if (m) mondaySrc = colIndex_(m[1]);
  return { sh, head, skuCol, days, totalCol, rows, skus, mondaySrc, rangeCell: col('TARİH ARALIĞI') };
}

/** Bir sütundaki son dolu satır (çok satırlı sayfada getLastRow boş biçimli satırları da sayabilir) */
function lastDataRow_(sh, c) {
  const n = sh.getLastRow();
  if (n < 1) return 0;
  const v = sh.getRange(1, c, n, 1).getValues();
  for (let i = v.length - 1; i >= 0; i--) if (String(v[i][0]).trim() !== '') return i + 1;
  return 0;
}
function colIndex_(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }

function writeDay_(ss, b) {
  const L = dailyLayout_(ss);
  const day = String(b.day);
  if (!L.days[day]) throw new Error('Geçersiz gün: ' + day);
  const n = L.skus.length;
  if (!n) throw new Error('GÜNLÜK VERİ: ürün satırı yok');
  if (day === 'Cumartesi' && b.newWeek) {
    // Yeni hafta: gün sütunlarındaki eski değerler temizlenir (Pazar/Pazartesi formülleri ve diğer formüller kalır)
    for (const d of DAYS) {
      const c = d === 'Pazartesi' || d === 'Pazar' ? L.mondaySrc : L.days[d];
      const rng = L.sh.getRange(2, c, n, 1);
      const fs = rng.getFormulas();
      if (fs.every((r) => !r[0])) rng.clearContent();
    }
    if (L.rangeCell && b.rangeLabel) L.sh.getRange(2, L.rangeCell).setValue(String(b.rangeLabel));
  }
  const target = day === 'Pazartesi' || day === 'Pazar' ? L.mondaySrc : L.days[day];
  const vals = b.values || {};
  const seen = {};
  // Yalnızca sitenin bildiği SKU'lar yazılır; sitede SKU'su olmayan satırlardaki değer olduğu gibi kalır
  const rng = L.sh.getRange(2, target, n, 1);
  const cur = rng.getValues();
  const out = L.skus.map((s, i) => { if (s && Object.prototype.hasOwnProperty.call(vals, s)) { seen[s] = 1; return [Number(vals[s]) || 0]; } return [cur[i][0]]; });
  rng.setValues(out);
  const notInSheet = Object.keys(vals).filter((s) => !seen[s] && Number(vals[s]));
  return { day, column: L.head[target - 1] || letter_(target), written: Object.keys(seen).length, rows: n, notInSheet };
}

function letter_(c) { let s = ''; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }
const isRed_ = (color) => String(color || '').toLowerCase().replace('#', '').slice(-6) === 'ff0000';

/** HAFTALIK VERİ: hafta sütunları ve başlık renkleri */
function weeklyLayout_(ss) {
  const sh = ss.getSheetByName(WEEKLY);
  if (!sh) throw new Error(`"${WEEKLY}" sayfası bulunamadı`);
  const lastCol = sh.getLastColumn();
  const headR = sh.getRange(1, 1, 1, lastCol);
  const head = headR.getValues()[0].map((x) => String(x).trim());
  const colors = headR.getFontColors()[0];
  const skuCol = head.findIndex((h) => h.toUpperCase() === 'SKU') + 1;
  const weeks = [];
  head.forEach((h, i) => { const m = h.match(/^(\d+)\.\s*Hafta$/i); if (m) weeks.push({ n: +m[1], col: i + 1, red: isRed_(colors[i]), color: colors[i] }); });
  weeks.sort((a, b) => a.n - b.n);
  if (!skuCol || !weeks.length) throw new Error('HAFTALIK VERİ: SKU ya da hafta sütunları yok');
  const rows = lastDataRow_(sh, skuCol);
  const skus = rows > 1 ? sh.getRange(2, skuCol, rows - 1, 1).getValues().map((r) => norm_(r[0])) : [];
  return { sh, head, skuCol, weeks, rows, skus };
}

/** Sıradaki hafta: rengi 1. haftadan farklı ilk hafta; hepsi aynıysa 1. hafta ve tur rengi değişir */
function nextWeek_(weeks) {
  const firstRed = weeks[0].red;
  const i = weeks.findIndex((w) => w.red !== firstRed);
  if (i === -1) return { w: weeks[0], red: !firstRed };
  return { w: weeks[i], red: firstRed };
}

function writeWeek_(ss, b) {
  const D = dailyLayout_(ss);
  if (!D.totalCol) throw new Error('GÜNLÜK VERİ: TOPLAM sütunu yok');
  const totals = {};
  const tv = D.sh.getRange(2, D.totalCol, D.skus.length, 1).getValues();
  D.skus.forEach((s, i) => { if (s) totals[s] = Number(tv[i][0]) || 0; });
  const W = weeklyLayout_(ss);
  const pick = b.week ? { w: W.weeks.find((x) => x.n === Number(b.week)), red: null } : nextWeek_(W.weeks);
  if (!pick.w) throw new Error('Hafta bulunamadı: ' + b.week);
  const red = pick.red === null ? !pick.w.red : pick.red;
  if (b.dryRun) return { week: pick.w.n, red, preview: true };
  const n = W.skus.length;
  const cur = W.sh.getRange(2, pick.w.col, n, 1).getValues();
  const out = W.skus.map((s, i) => [s && Object.prototype.hasOwnProperty.call(totals, s) ? totals[s] : cur[i][0]]);
  W.sh.getRange(2, pick.w.col, n, 1).setValues(out);
  W.sh.getRange(1, pick.w.col).setFontColor(red ? RED : BLACK);
  const missing = Object.keys(totals).filter((s) => W.skus.indexOf(s) === -1 && totals[s]);
  return { week: pick.w.n, red, written: W.skus.filter((s) => s && totals.hasOwnProperty(s)).length, notInWeekly: missing };
}

function read_(ss) {
  const D = dailyLayout_(ss);
  const n = D.skus.length;
  const grab = (c) => (n ? D.sh.getRange(2, c, n, 1).getValues().map((r) => r[0]) : []);
  const daily = {};
  const cols = { ...D.days, 'Pazartesi (ham)': D.mondaySrc, TOPLAM: D.totalCol };
  const data = {};
  for (const [k, c] of Object.entries(cols)) if (c) data[k] = grab(c);
  D.skus.forEach((s, i) => { if (!s) return; daily[s] = {}; for (const k of Object.keys(data)) daily[s][k] = data[k][i]; });
  const names = n ? D.sh.getRange(2, D.skuCol + 2, n, 1).getValues().map((r) => r[0]) : [];
  const W = weeklyLayout_(ss);
  const wn = W.skus.length;
  const weekly = {};
  const wv = W.weeks.map((w) => (wn ? W.sh.getRange(2, w.col, wn, 1).getValues().map((r) => r[0]) : []));
  W.skus.forEach((s, i) => { if (s) weekly[s] = wv.map((col) => col[i]); });
  return {
    title: ss.getName(),
    range: D.rangeCell ? String(D.sh.getRange(2, D.rangeCell).getDisplayValue()) : '',
    mondayColumn: letter_(D.mondaySrc),
    skus: D.skus.filter(Boolean),
    names: D.skus.reduce((o, s, i) => { if (s) o[s] = names[i]; return o; }, {}),
    daily,
    weeks: W.weeks.map((w) => ({ n: w.n, red: w.red })),
    next: (() => { const x = nextWeek_(W.weeks); return { week: x.w.n, red: x.red }; })(),
    weekly,
  };
}
