// Google E-Tablolar dosyaları: bir kez kullanılan kurulum dosyası (.xlsx, formüllü) ve her gün "Veri" sayfasının
// yerine içe aktarılan güncel CSV. Site hiçbir Google tablosuna yazmaz; dosyaları kullanıcı kendisi yükler.
// Görünüm: tüm sayfalar Calibri 11, dolu alanlarda tüm kenarlıklar açık; grafik alanlarında kenarlık yok.
// Rapor grafikleri sayılı çubuklardır (█, her programda görünür); Tahmin sayfasındaki küçük grafikler SPARKLINE (Google).
// Çubuklu tablolar (█) her programda görünür.
import { download, today, addDays } from './ui.js';
import { api, state } from './api.js';
import { lib } from './excel.js';
import { loadCapacityInputs, capacityOf } from './capdata.js';
import { forecastSet, describe } from '../shared/forecast.js';
import { buildSheetRows, toCsv, HEADER, G_ROW, P_START, P_N, S_START, S_N, D_START, T, DATE_COLS, TOTAL_NAME } from '../shared/gsheet.js';

/** Tüm satış geçmişi + güncel kapasite + tahmin → Veri satırları */
export async function sheetData() {
  const D = await loadCapacityInputs(false);
  if (D.salesError) throw new Error(D.salesError);
  const cap = capacityOf(D);
  let logs = [];
  try { logs = (await api.get('forecast/log')).logs || []; } catch { /* kayıt yoksa düzeltmesiz tahmin */ }
  const fc = forecastSet(D.allDays, logs, addDays, { top: 40, h: 30 });
  const products = (D.salesProducts && D.salesProducts.length ? D.salesProducts : state.config.products).map((p) => ({ id: p.id, name: p.name, sku: p.sku || '', brand: p.brand || '', category: p.category || '', active: p.active !== false }));
  const { rows, warn } = buildSheetRows({ products, days: D.usedDays, capRows: cap.rows, fc, describe, today: today() });
  if (!fc.enough) warn.push('Tahmin için en az 14 günlük satış gerekiyor; tahmin bölümleri boş kalır.');
  return { rows, warn: [...warn, D.depoWarn, D.stockWarn].filter(Boolean), days: D.usedDays.length, from: D.salesFrom, to: D.salesTo };
}

export async function downloadCsv(data) {
  download(`etiket-takip-veri-${today()}.csv`, new Blob([toCsv(data.rows)], { type: 'text/csv;charset=utf-8' }));
}

// ------------------------------------------------------------------ biçim yardımcıları
const C = { green: 'FF166534', dark: 'FF14532D', light: 'FFE3F1E7', yellow: 'FFFFF4C2', gray: 'FFF3F5F4', muted: 'FF5F6B65', red: 'FFB91C1C', redBg: 'FFFDE8E8', greenBg: 'FFDCF2E3', grayBg: 'FFEDEFF1', white: 'FFFFFFFF', purple: 'FF6D28D9' };
const thin = { style: 'thin', color: { argb: 'FFB9C2BD' } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const ymdToDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s)); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : s; };
const NUM = '#,##0', DEC = '#,##0.0', DATE = 'dd.mm.yyyy', PCT = '▲ 0%;▼ 0%;0%';
const V = 'Veri!';
// Renkler tahmindeki "Yükseliyor / Düşüyor" eşiğiyle aynı: ±%5 altı değişim renksiz (yatay)
const first = (ref) => ref.split(':')[0];
const UP_DOWN = (ref) => ({ ref, rules: [
  { type: 'expression', priority: 1, formulae: [`AND(ISNUMBER(${first(ref)}),${first(ref)}>=0.05)`], style: { font: { color: { argb: C.green }, bold: true }, fill: fill(C.greenBg) } },
  { type: 'expression', priority: 2, formulae: [`AND(ISNUMBER(${first(ref)}),${first(ref)}<=-0.05)`], style: { font: { color: { argb: C.red }, bold: true }, fill: fill(C.redBg) } },
] });
const ARROWS = (ref) => ({ ref, rules: [
  { type: 'expression', priority: 1, formulae: [`ISNUMBER(SEARCH("↑",${first(ref)}))`], style: { font: { color: { argb: C.green }, bold: true }, fill: fill(C.greenBg) } },
  { type: 'expression', priority: 2, formulae: [`ISNUMBER(SEARCH("↓",${first(ref)}))`], style: { font: { color: { argb: C.red }, bold: true }, fill: fill(C.redBg) } },
] });

/** Hücreye değer / formül + biçim */
function put(ws, ref, v, o = {}) {
  const c = ws.getCell(ref);
  c.value = typeof v === 'string' && v.startsWith('=') ? { formula: v.slice(1) } : v;
  if (o.fmt) c.numFmt = o.fmt;
  if (o.bold || o.color) c.font = { bold: !!o.bold, ...(o.color ? { color: { argb: o.color } } : {}) };
  if (o.bg) c.fill = fill(o.bg);
  if (o.align || o.wrap) c.alignment = { horizontal: o.align || 'left', vertical: o.wrap ? 'top' : 'middle', wrapText: !!o.wrap };
  return c;
}
/** Birleştirilmiş başlık şeridi (metin ya da formül) */
function band(ws, range, text, bg = C.green) {
  ws.mergeCells(range);
  const c = put(ws, range.split(':')[0], text, { bold: true, color: C.white, bg });
  c.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  return c;
}
/** Tablo başlık satırı */
function heads(ws, row, labels, startCol = 1) {
  labels.forEach((l, i) => {
    if (l == null) return;
    const c = ws.getCell(row, startCol + i);
    c.value = typeof l === 'string' && l.startsWith('=') ? { formula: l.slice(1) } : l;
    c.font = { bold: true }; c.fill = fill(C.light);
    c.alignment = { horizontal: i ? 'center' : 'left', vertical: 'middle', wrapText: true };
  });
}
const rc = (ref) => { const m = /^([A-Z]+)(\d+)$/.exec(ref); return [+m[2], m[1].split('').reduce((s, ch) => s * 26 + ch.charCodeAt(0) - 64, 0)]; };
/** Calibri 11 + (grafik alanları ve boşluk satırları dışında) tüm kenarlıklar */
function finish(ws, lastRow, lastCol, noBorder = []) {
  const skip = noBorder.map((rg) => { const [a, b] = rg.split(':'); return [...rc(a), ...rc(b || a)]; });
  for (let r = 1; r <= lastRow; r++) {
    const row = ws.getRow(r);
    for (let c = 1; c <= lastCol; c++) {
      const cell = row.getCell(c);
      cell.font = { ...(cell.font || {}), name: 'Calibri', family: 2, size: 11 };
      if (!skip.some(([r1, c1, r2, c2]) => r >= r1 && r <= r2 && c >= c1 && c <= c2)) cell.border = BORDER;
      if (!cell.alignment) cell.alignment = { vertical: 'middle' };
    }
  }
}

export async function downloadWorkbook(data) {
  const ExcelJS = await lib();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Etiket Takip';
  const rng = (s = '$Y$4', e = '$Y$5') => `${V}$B:$B,">="&Rapor!${s},${V}$B:$B,"<="&Rapor!${e}`;
  const top = data.rows.slice(P_START - 1, S_START - 1);
  const nProd = Math.min(P_N, top.filter((r) => r[0] === T.product).length + 100);
  const nFc = top.filter((r) => r[0] === T.product && r[20]).length + 10;
  const nStore = Math.min(S_N, data.rows.slice(S_START - 1, D_START - 1).filter((r) => r[0] === T.storeList).length + 30);
  const PL = `${V}$C$${P_START}:$C$${P_START + P_N - 1}`;
  const sel = 'Rapor!$B$5';
  const isAll = `${sel}="Tümü"`;

  // ================================================================ Rapor
  const R = wb.addWorksheet('Rapor', { views: [{ showGridLines: false }], properties: { tabColor: { argb: C.green } } });
  R.columns = [{ width: 44 }, { width: 18 }, { width: 16 }, { width: 14 }, { width: 34 }, { width: 14 }, { width: 28 }];
  band(R, 'A1:G1', 'SATIŞ RAPORU', C.dark); R.getRow(1).height = 26;
  R.mergeCells('A2:G2');
  put(R, 'A2', `="Son güncelleme: "&IF(ISNUMBER(${V}B${G_ROW}),TEXT(${V}B${G_ROW},"dd.mm.yyyy"),"-")&"   ·   Veriler siteye yüklenen etiketlerden gelir."&IF(ISNUMBER(${V}B${D_START}),"","   ⚠ Tarihler metin olarak gelmiş: CSV içe aktarılırken 'Metni sayılara, tarihlere ve formüllere dönüştür' işaretli olmalı.")`, { color: C.muted });

  band(R, 'A4:D4', 'SEÇİM  ·  yalnızca sarı hücreleri değiştirin');
  band(R, 'E4:G4', 'NASIL KULLANILIR?');
  put(R, 'A5', 'Ürün', { bold: true });
  R.mergeCells('B5:D5');
  put(R, 'B5', 'Tümü', { bold: true, bg: C.yellow }).dataValidation = { type: 'list', allowBlank: false, formulae: [`$Z$1:$Z$${nProd + 1}`], showErrorMessage: true, errorTitle: 'Listeden seçin', error: 'Ürünü açılan listeden seçin.' };
  put(R, 'A6', 'Başlangıç tarihi', { bold: true }); put(R, 'B6', null, { fmt: DATE, bg: C.yellow });
  R.mergeCells('C6:D6'); put(R, 'C6', 'Boş bırakılırsa: son 30 gün', { color: C.muted });
  put(R, 'A7', 'Bitiş tarihi', { bold: true }); put(R, 'B7', null, { fmt: DATE, bg: C.yellow });
  R.mergeCells('C7:D7'); put(R, 'C7', 'Boş bırakılırsa: son veri günü', { color: C.muted });
  put(R, 'A8', 'Hesaplanan aralık', { bold: true });
  R.mergeCells('B8:D8'); put(R, 'B8', '=TEXT($Y$4,"dd.mm.yyyy")&" – "&TEXT($Y$5,"dd.mm.yyyy")&"  ("&$Y$6&" gün)"');
  R.mergeCells('E5:G8');
  put(R, 'E5', '“Ürün” hücresindeki listeden bir ürün seçin (ya da Tümü). İsterseniz tarih yazın. Bu sayfadaki tüm rakamlar ve grafikler seçime göre değişir. “Önceki dönem” = seçili dönemden hemen önceki aynı uzunluktaki dönem.', { wrap: true });
  // Gizli hesap hücreleri
  put(R, 'Y10', `=INDEX(${V}$B:$B,${D_START}+COUNTIF(${V}$A:$A,"${T.day}")-1)`, { fmt: DATE }); // son veri günü
  put(R, 'Y5', '=IF(ISNUMBER($B$7),$B$7,$Y$10)', { fmt: DATE });
  put(R, 'Y4', '=IF(ISNUMBER($B$6),$B$6,$Y$5-29)', { fmt: DATE });
  put(R, 'Y6', '=$Y$5-$Y$4+1');
  put(R, 'Y7', '=$Y$4-$Y$6', { fmt: DATE });
  put(R, 'Y8', '=$Y$4-1', { fmt: DATE });
  put(R, 'Y9', `=IF($B$5="Tümü",${G_ROW},IFERROR(MATCH($B$5,${PL},0)+${P_START - 1},0))`); // Veri satırı (tahmin)
  put(R, 'Z1', 'Tümü');
  for (let i = 0; i < nProd; i++) put(R, `Z${i + 2}`, `='Ürünler'!A${i + 3}`);
  R.getColumn('Y').hidden = true; R.getColumn('Z').hidden = true;

  // --- Satış özeti (A10:D17)
  band(R, 'A10:D10', '=IF($B$5="Tümü","SATIŞ ÖZETİ  ·  tüm ürünler","SATIŞ ÖZETİ  ·  "&$B$5)');
  heads(R, 11, ['', 'Seçili dönem', 'Önceki dönem', 'Değişim']);
  const sum = (c, a, b) => `IF(${isAll},SUMIFS(${V}$${c}:$${c},${V}$A:$A,"${T.day}",${rng(a, b)}),SUMIFS(${V}$${c}:$${c},${V}$A:$A,"${T.sale}",${V}$C:$C,${sel},${rng(a, b)}))`;
  const nd = (a, b) => `COUNTIFS(${V}$A:$A,"${T.day}",${rng(a, b)})`;
  [
    ['=IF($B$5="Tümü","Sipariş sayısı","Sipariş sayısı (içinde bu ürün olan)")', sum('H', '$Y$4', '$Y$5'), sum('H', '$Y$7', '$Y$8'), NUM],
    ['Satılan ürün adedi', sum('G', '$Y$4', '$Y$5'), sum('G', '$Y$7', '$Y$8'), NUM],
    ['Satış verisi olan gün sayısı', nd('$Y$4', '$Y$5'), nd('$Y$7', '$Y$8'), NUM],
    ['Günde ortalama sipariş', 'IFERROR(B12/B14,0)', 'IFERROR(C12/C14,0)', DEC],
    ['Günde ortalama satılan adet', 'IFERROR(B13/B14,0)', 'IFERROR(C13/C14,0)', DEC],
    ['Bir siparişte ortalama adet', 'IFERROR(B13/B12,0)', 'IFERROR(C13/C12,0)', DEC],
  ].forEach(([l, a, b, fmt], i) => {
    const r = 12 + i;
    put(R, `A${r}`, l);
    put(R, `B${r}`, '=' + a, { fmt, bold: true });
    put(R, `C${r}`, '=' + b, { fmt });
    if (i !== 2) put(R, `D${r}`, `=IF(N(C${r})=0,"",B${r}/C${r}-1)`, { fmt: PCT, align: 'center' });
  });
  R.addConditionalFormatting(UP_DOWN('D12:D17'));

  // --- Tahmin (A19:D33)
  band(R, 'A19:D19', '=IF($B$5="Tümü","TAHMİN  ·  sipariş sayısı ne zaman artar, ne zaman azalır?","TAHMİN  ·  "&$B$5&" satışı ne zaman artar, ne zaman azalır?")');
  const g = (c) => `IF($Y$9=0,"",IF(INDEX(${V}$${c}:$${c},$Y$9)="","",INDEX(${V}$${c}:$${c},$Y$9)))`;
  const unit = `IF($B$5="Tümü","sipariş","adet")`;
  [
    ['Gidişat (önümüzdeki 30 gün)', `=IF($Y$9=0,"",IF(INDEX(${V}$U:$U,$Y$9)="","Tahmin için yeterli satış yok",INDEX(${V}$U:$U,$Y$9)))`, null, true],
    ['="Son 30 gün, gerçekleşen ("&' + unit + '&")"', '=' + g('P'), NUM],
    ['="Sonraki 7 gün, tahmin ("&' + unit + '&")"', '=' + g('R'), NUM],
    ['="Sonraki 30 gün, tahmin ("&' + unit + '&")"', '=' + g('S'), NUM, true],
    ['Beklenen değişim (son 30 güne göre)', `=IF(${g('T')}="","",${g('T')}/100)`, PCT, true],
    ['Haftalık tahmin (1. → 4. hafta)', `=IF(${g('AF')}="","",TEXT(${g('AF')},"#,##0")&"  →  "&TEXT(${g('AG')},"#,##0")&"  →  "&TEXT(${g('AH')},"#,##0")&"  →  "&TEXT(${g('AI')},"#,##0"))`],
    ['En yoğun gün (tahmin)', `=IF(${g('Z')}="","",TEXT(${g('Z')},"dd.mm.yyyy")&"  ·  yaklaşık "&TEXT(${g('AA')},"#,##0")&" "&${unit})`],
    ['En sakin gün (tahmin)', `=IF(${g('AB')}="","",TEXT(${g('AB')},"dd.mm.yyyy")&"  ·  yaklaşık "&TEXT(${g('AC')},"#,##0")&" "&${unit})`],
    ['Yoğun günlerde ne kadara çıkıyor? (son 60 gün)', `=IF(${g('W')}="","","Günde ~"&TEXT(${g('W')},"#,##0")&" "&${unit}&"  (en yüksek: "&TEXT(${g('X')},"#,##0")&")")`],
    ['Haftanın en yoğun / en sakin günü', `=IF(${g('AD')}="","",${g('AD')}&"  /  "&${g('AE')})`],
    ['Tahmin doğruluğu (geçmişte denendi)', `=IF(${g('Y')}="","Henüz ölçülmedi",${g('Y')}/100)`, '0%'],
  ].forEach(([l, v, fmt, bold], i) => {
    const r = 20 + i;
    put(R, `A${r}`, l);
    R.mergeCells(`B${r}:D${r}`);
    put(R, `B${r}`, v, { fmt: fmt || undefined, bold: !!bold, align: 'left' });
  });
  R.addConditionalFormatting(ARROWS('B20'));
  R.addConditionalFormatting(UP_DOWN('B24'));
  put(R, 'A31', 'Kısaca', { bold: true });
  R.mergeCells('B31:D33');
  R.getCell('B31').value = { formula: g('AJ') };
  R.getCell('B31').alignment = { wrapText: true, vertical: 'top', horizontal: 'left' };
  R.mergeCells('A32:A33');
  put(R, 'A32', 'Tahmin geçmiş satış hızına dayanır; kampanya, fiyat değişikliği ve stok kesintisini bilemez.', { wrap: true, color: C.muted });
  for (const r of [31, 32, 33]) R.getRow(r).height = 30;

  // --- Grafik: sonraki 30 gün (E19:G24, kenarlıksız)
  // --- Grafik (sayılı): son 8 haftanın gerçekleşeni + sonraki 4 haftanın tahmini (E10:G23)
  // Çubuklar metin (█) olduğu için her programda görünür; her çubuğun yanında sayısı yazar.
  band(R, 'E10:G10', '=IF($B$5="Tümü","GRAFİK  ·  haftalık sipariş: son 8 hafta ve 4 hafta tahmin","GRAFİK  ·  haftalık satılan adet: son 8 hafta ve 4 hafta tahmin")');
  heads(R, 11, ['Hafta', '=IF($B$5="Tümü","Sipariş","Adet")', 'Grafik'], 5);
  const wk = (a, b) => `IF(${isAll},SUMIFS(${V}$H:$H,${V}$A:$A,"${T.day}",${V}$B:$B,">="&(${a}),${V}$B:$B,"<="&(${b})),SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,${sel},${V}$B:$B,">="&(${a}),${V}$B:$B,"<="&(${b})))`;
  const lbl = (a, b, tail) => `=TEXT(${a},"dd.mm")&" – "&TEXT(${b},"dd.mm")${tail ? `&"  ${tail}"` : ''}`;
  for (let k = 8; k >= 1; k--) {
    const r = 12 + 8 - k, a = `$Y$10-${7 * k - 1}`, b = `$Y$10-${7 * (k - 1)}`;
    put(R, `E${r}`, lbl(a, b, k === 1 ? '(son hafta)' : ''));
    put(R, `F${r}`, '=' + wk(a, b), { fmt: NUM, bold: k === 1 });
    put(R, `G${r}`, `=IFERROR(REPT("█",ROUND(F${r}/MAX($F$12:$F$23)*15,0)),"")`, { color: C.green });
  }
  ['AF', 'AG', 'AH', 'AI'].forEach((c, w) => {
    const r = 20 + w, a = `$Y$10+${7 * w + 1}`, b = `$Y$10+${7 * w + 7}`;
    put(R, `E${r}`, lbl(a, b, 'tahmin'), { color: C.purple });
    put(R, `F${r}`, '=' + g(c), { fmt: NUM, color: C.purple });
    put(R, `G${r}`, `=IFERROR(IF(F${r}="","",REPT("█",ROUND(F${r}/MAX($F$12:$F$23)*15,0))),"")`, { color: C.purple });
    for (const col of 'EFG') R.getCell(`${col}${r}`).fill = fill('FFF3EEFD');
  });

  // --- En çok satan 10 ürün (E26:G37)
  band(R, 'E26:G26', 'EN ÇOK SATAN 10 ÜRÜN  ·  seçili dönem');
  heads(R, 27, ['Ürün', 'Satılan adet', 'Karşılaştırma'], 5);
  const K = `'Ürünler'!$K$3:$K$${nProd + 2}`, UA = `'Ürünler'!$A$3:$A$${nProd + 2}`;
  for (let k = 1; k <= 10; k++) {
    const r = 27 + k;
    put(R, `E${r}`, `=IFERROR(IF(LARGE(${K},${k})<1,"",${k}&". "&INDEX(${UA},MATCH(LARGE(${K},${k}),${K},0))),"")`);
    put(R, `F${r}`, `=IFERROR(IF(LARGE(${K},${k})<1,"",INT(LARGE(${K},${k}))),"")`, { fmt: NUM });
    put(R, `G${r}`, `=IFERROR(REPT("█",ROUND(F${r}/MAX($F$28:$F$37)*15,0)),"")`, { color: C.green });
  }

  // --- Stok ve kapasite (A35:D44)
  band(R, 'A35:D35', '=IF($B$5="Tümü","STOK VE KAPASİTE  ·  bir ürün seçin","STOK VE KAPASİTE  ·  "&$B$5&", bugün")');
  const pick = (c) => `IF($B$5="Tümü","",IFERROR(IF(INDEX(${V}$${c}$${P_START}:$${c}$${P_START + P_N - 1},MATCH($B$5,${PL},0))="","",INDEX(${V}$${c}$${P_START}:$${c}$${P_START + P_N - 1},MATCH($B$5,${PL},0))),""))`;
  [['Hazırlama şekli', 'N'], ['Satışa hazır stok (adet)', 'I', NUM], ['Malzemelerle yapılabilecek (adet)', 'J', NUM], ['Toplam (hazır + yapılabilir)', 'G', NUM, true], ['Günde ortalama satış (tüm geçmiş)', 'K', NUM], ['Stok kaç gün yeter?', 'L', NUM, true], ['Tahmini tükenme tarihi', 'M', DATE], ['Kaç sipariş karşılar?', 'H', NUM]]
    .forEach(([l, c, fmt, bold], i) => { const r = 36 + i; put(R, `A${r}`, l); R.mergeCells(`B${r}:D${r}`); put(R, `B${r}`, '=' + pick(c), { fmt, bold: !!bold, align: 'left' }); });
  R.mergeCells('A44:D44');
  put(R, 'A44', '=IF($B$5="Tümü","Tümü seçiliyken bu bölüm boş kalır; tüm ürünler için Kapasite sayfasına bakın.","Malzeme ayrıntısı sitede: Malzeme & Kapasite.")', { color: C.muted });

  // --- Haftanın günleri (E39:G47)
  band(R, 'E39:G39', '=IF($B$5="Tümü","HAFTANIN GÜNLERİ  ·  o gün ortalama kaç sipariş geliyor?","HAFTANIN GÜNLERİ  ·  o gün ortalama kaç adet satılıyor?")');
  heads(R, 40, ['Gün (seçili dönem)', '=IF($B$5="Tümü","Ortalama sipariş","Ortalama adet")', 'Karşılaştırma'], 5);
  ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'].forEach((d, i) => {
    const k = i + 1, r = 41 + i;
    put(R, `E${r}`, d);
    put(R, `F${r}`, `=IFERROR(IF(${isAll},SUMIFS(${V}$H:$H,${V}$A:$A,"${T.day}",${rng()},${V}$O:$O,${k}),SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,${sel},${rng()},${V}$O:$O,${k}))/COUNTIFS(${V}$A:$A,"${T.day}",${rng()},${V}$O:$O,${k}),0)`, { fmt: DEC });
    put(R, `G${r}`, `=IFERROR(REPT("█",ROUND(F${r}/MAX($F$41:$F$47)*15,0)),"")`, { color: C.green });
  });
  finish(R, 47, 7, ['A3:G3', 'A9:G9', 'A18:D18', 'E24:G25', 'A34:D34', 'E38:G38', 'A45:D47']);

  // ================================================================ Tahmin
  const TH = wb.addWorksheet('Tahmin', { views: [{ state: 'frozen', ySplit: 4, xSplit: 1, showGridLines: false }], properties: { tabColor: { argb: C.purple } } });
  TH.columns = [{ width: 34 }, { width: 16 }, { width: 14 }, { width: 14 }, { width: 13 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 24 }, { width: 22 }, { width: 14 }, { width: 12 }, { width: 80 }];
  band(TH, 'A1:N1', 'SATIŞ TAHMİNİ  ·  sonraki 30 gün', C.dark); TH.getRow(1).height = 26;
  TH.mergeCells('A2:N2');
  put(TH, 'A2', '="Son veri günü: "&TEXT(Rapor!$Y$10,"dd.mm.yyyy")&"   ·   İlk satır toplam sipariş sayısı, diğer satırlar ürünlerin satılan adedidir (en çok satandan aza). Tahmin geçmiş satış hızına dayanır; kampanya, fiyat ve stok kesintisini bilemez."', { color: C.muted, wrap: true });
  TH.getRow(2).height = 34;
  heads(TH, 4, ['Ürün', 'Gidişat', 'Son 30 gün (gerçekleşen)', 'Sonraki 30 gün (tahmin)', 'Beklenen değişim', '1. hafta', '2. hafta', '3. hafta', '4. hafta', 'Grafik: son 8 hafta → 4 hafta tahmin', 'En yoğun gün (tahmin)', 'Yoğun günlerde (son 60 gün)', 'Tahmin doğruluğu', 'Kısaca']);
  TH.getRow(4).height = 36;
  for (let i = 0; i <= nFc; i++) {
    const r = 5 + i, vr = i === 0 ? G_ROW : P_START + i - 1;
    const v = (c, f = (x) => x) => `IF($A${r}="","",IF(${V}${c}${vr}="","",${f(`${V}${c}${vr}`)}))`;
    put(TH, `A${r}`, `=IF(${V}U${vr}="","",${V}C${vr})`, { bold: i === 0 });
    put(TH, `B${r}`, '=' + v('U'), { align: 'center' });
    put(TH, `C${r}`, '=' + v('P'), { fmt: NUM });
    put(TH, `D${r}`, '=' + v('S'), { fmt: NUM, bold: true });
    put(TH, `E${r}`, '=' + v('T', (x) => `${x}/100`), { fmt: PCT, align: 'center' });
    ['AF', 'AG', 'AH', 'AI'].forEach((c, j) => put(TH, `${String.fromCharCode(70 + j)}${r}`, '=' + v(c), { fmt: NUM }));
    // Grafik: son 8 haftanın gerçekleşeni (P..W) + 4 haftalık tahmin (X..AA), gizli yardımcı sütunlar
    ['AK', 'AL', 'AM', 'AN', 'AO', 'AP', 'AQ', 'AR'].forEach((c, j) => put(TH, `${String.fromCharCode(80 + j)}${r}`, `=IF(${V}${c}${vr}="","",${V}${c}${vr})`));
    [['X', 'F'], ['Y', 'G'], ['Z', 'H'], ['AA', 'I']].forEach(([to, from]) => put(TH, `${to}${r}`, `=${from}${r}`));
    put(TH, `J${r}`, `=IFERROR(IF($A${r}="","",SPARKLINE(P${r}:AA${r},{"charttype","line";"color","#6d28d9";"linewidth",2})),"")`);
    put(TH, `K${r}`, `=IF(OR($A${r}="",${V}Z${vr}=""),"",TEXT(${V}Z${vr},"dd.mm.yyyy")&"  ~"&TEXT(${V}AA${vr},"#,##0"))`);
    put(TH, `L${r}`, '=' + v('W'), { fmt: NUM });
    put(TH, `M${r}`, '=' + v('Y', (x) => `${x}/100`), { fmt: '0%' });
    put(TH, `N${r}`, '=' + v('AJ'), { wrap: true });
    TH.getRow(r).height = 48;
    if (i === 0) for (let c = 1; c <= 14; c++) TH.getCell(r, c).fill = fill(C.gray);
  }
  TH.addConditionalFormatting(ARROWS(`B5:B${5 + nFc}`));
  TH.addConditionalFormatting(UP_DOWN(`E5:E${5 + nFc}`));
  finish(TH, 5 + nFc, 14, ['A3:N3', `J5:J${5 + nFc}`]);
  for (let c = 16; c <= 27; c++) TH.getColumn(c).hidden = true;

  // ================================================================ Ürünler
  const U = wb.addWorksheet('Ürünler', { views: [{ state: 'frozen', ySplit: 2, xSplit: 1 }] });
  U.columns = [{ width: 36 }, { width: 16 }, { width: 18 }, { width: 18 }, { width: 14 }, { width: 12 }, { width: 16 }, { width: 12 }, { width: 14 }, { width: 16 }, { width: 6 }];
  band(U, 'A1:J1', '="ÜRÜNLER  ·  "&TEXT(Rapor!$Y$4,"dd.mm.yyyy")&" – "&TEXT(Rapor!$Y$5,"dd.mm.yyyy")&"   (tarih aralığını Rapor sayfasından değiştirin)"', C.dark);
  heads(U, 2, ['Ürün', 'SKU', 'Marka', 'Kategori', 'Satılan adet', 'Sipariş', 'Önceki dönem adet', 'Değişim', 'Günde ortalama adet', 'Tahmin (gidişat)', 'sıra']);
  for (let i = 0; i < nProd; i++) {
    const r = i + 3, vr = P_START + i;
    put(U, `A${r}`, `=IF(${V}$A${vr}="${T.product}",${V}C${vr},"")`);
    put(U, `B${r}`, `=IF($A${r}="","",${V}D${vr}&"")`);
    put(U, `C${r}`, `=IF($A${r}="","",${V}E${vr}&"")`);
    put(U, `D${r}`, `=IF($A${r}="","",${V}F${vr}&"")`);
    put(U, `E${r}`, `=IF($A${r}="","",SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,$A${r},${rng()}))`, { fmt: NUM, bold: true });
    put(U, `F${r}`, `=IF($A${r}="","",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.sale}",${V}$C:$C,$A${r},${rng()}))`, { fmt: NUM });
    put(U, `G${r}`, `=IF($A${r}="","",SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,$A${r},${rng('$Y$7', '$Y$8')}))`, { fmt: NUM });
    put(U, `H${r}`, `=IF(OR($A${r}="",N(G${r})=0),"",E${r}/G${r}-1)`, { fmt: PCT, align: 'center' });
    put(U, `I${r}`, `=IF($A${r}="","",IFERROR(E${r}/Rapor!$B$14,0))`, { fmt: DEC });
    put(U, `J${r}`, `=IF($A${r}="","",${V}U${vr}&"")`, { align: 'center' });
    put(U, `K${r}`, `=IF($A${r}="",0,N(E${r})+ROW()/1000000)`);
  }
  U.getColumn('K').hidden = true;
  U.autoFilter = { from: 'A2', to: 'J2' };
  U.addConditionalFormatting(UP_DOWN(`H3:H${nProd + 2}`));
  U.addConditionalFormatting(ARROWS(`J3:J${nProd + 2}`));
  finish(U, nProd + 2, 10);

  // ================================================================ Kapasite
  const KP = wb.addWorksheet('Kapasite', { views: [{ state: 'frozen', ySplit: 2, xSplit: 1 }] });
  KP.columns = [{ width: 36 }, { width: 24 }, { width: 14 }, { width: 18 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 16 }, { width: 18 }];
  band(KP, 'A1:I1', `="STOK VE KAPASİTE  ·  "&IF(ISNUMBER(${V}B${G_ROW}),TEXT(${V}B${G_ROW},"dd.mm.yyyy"),"")&"   ·   kırmızı: 14 günden az yeter, sarı: 30 günden az yeter"`, C.dark);
  heads(KP, 2, ['Ürün', 'Hazırlama şekli', 'Satışa hazır stok', 'Malzemelerle yapılabilecek', 'Toplam', 'Günde ortalama satış', 'Kaç gün yeter', 'Tahmini tükenme', 'Kaç sipariş karşılar']);
  const kc = [['B', 'N'], ['C', 'I', NUM], ['D', 'J', NUM], ['E', 'G', NUM], ['F', 'K', NUM], ['G', 'L', NUM], ['H', 'M', DATE], ['I', 'H', NUM]];
  for (let i = 0; i < nProd; i++) {
    const r = i + 3, vr = P_START + i;
    put(KP, `A${r}`, `=IF(${V}$A${vr}="${T.product}",${V}C${vr},"")`);
    for (const [c, vc, fmt] of kc) put(KP, `${c}${r}`, `=IF(OR($A${r}="",${V}${vc}${vr}=""),"",${V}${vc}${vr})`, { fmt, bold: c === 'E' || c === 'G' });
  }
  KP.autoFilter = { from: 'A2', to: 'I2' };
  KP.addConditionalFormatting({ ref: `G3:G${nProd + 2}`, rules: [
    { type: 'expression', priority: 1, formulae: ['AND(ISNUMBER(G3),G3<14)'], style: { font: { color: { argb: C.red }, bold: true }, fill: fill(C.redBg) } },
    { type: 'expression', priority: 2, formulae: ['AND(ISNUMBER(G3),G3<30)'], style: { fill: fill(C.yellow) } },
  ] });
  finish(KP, nProd + 2, 9);

  // ================================================================ Mağazalar
  const M = wb.addWorksheet('Mağazalar', { views: [{ state: 'frozen', ySplit: 2, xSplit: 1 }] });
  M.columns = [{ width: 36 }, { width: 16 }, { width: 14 }, { width: 14 }, { width: 18 }, { width: 12 }, { width: 24 }];
  band(M, 'A1:G1', '="MAĞAZALAR  ·  "&TEXT(Rapor!$Y$4,"dd.mm.yyyy")&" – "&TEXT(Rapor!$Y$5,"dd.mm.yyyy")&"   (tarih aralığını Rapor sayfasından değiştirin)"', C.dark);
  heads(M, 2, ['Mağaza', 'Platform', 'Sipariş', 'Satılan adet', 'Önceki dönem sipariş', 'Değişim', 'Sipariş payı']);
  for (let i = 0; i < nStore; i++) {
    const r = i + 3, vr = S_START + i;
    put(M, `A${r}`, `=IF(${V}$A${vr}="${T.storeList}",${V}C${vr},"")`);
    put(M, `B${r}`, `=IF($A${r}="","",${V}F${vr}&"")`);
    put(M, `C${r}`, `=IF($A${r}="","",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.store}",${V}$C:$C,$A${r},${V}$F:$F,$B${r},${rng()}))`, { fmt: NUM, bold: true });
    put(M, `D${r}`, `=IF($A${r}="","",SUMIFS(${V}$G:$G,${V}$A:$A,"${T.store}",${V}$C:$C,$A${r},${V}$F:$F,$B${r},${rng()}))`, { fmt: NUM });
    put(M, `E${r}`, `=IF($A${r}="","",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.store}",${V}$C:$C,$A${r},${V}$F:$F,$B${r},${rng('$Y$7', '$Y$8')}))`, { fmt: NUM });
    put(M, `F${r}`, `=IF(OR($A${r}="",N(E${r})=0),"",C${r}/E${r}-1)`, { fmt: PCT, align: 'center' });
    put(M, `G${r}`, `=IF(OR($A${r}="",N(C${r})=0),"",REPT("█",ROUND(C${r}/MAX($C$3:$C$${nStore + 2})*16,0))&"  "&TEXT(C${r}/SUM($C$3:$C$${nStore + 2}),"0%"))`, { color: C.green });
  }
  M.autoFilter = { from: 'A2', to: 'G2' };
  M.addConditionalFormatting(UP_DOWN(`F3:F${nStore + 2}`));
  finish(M, nStore + 2, 7);

  // ================================================================ Günlük (grafiklerin verisi, Rapor seçimine göre)
  const GN = wb.addWorksheet('Günlük', { views: [{ state: 'frozen', ySplit: 2 }] });
  GN.columns = [{ width: 14 }, { width: 16 }, { width: 24 }, { width: 3 }, { width: 14 }, { width: 16 }, { width: 24 }];
  band(GN, 'A1:C1', '=IF(Rapor!$B$5="Tümü","GERÇEKLEŞEN  ·  sipariş","GERÇEKLEŞEN  ·  "&Rapor!$B$5)', C.dark);
  band(GN, 'E1:G1', 'TAHMİN  ·  sonraki 30 gün', C.purple);
  heads(GN, 2, ['Tarih', '=IF(Rapor!$B$5="Tümü","Sipariş","Satılan adet")', 'Karşılaştırma', null, 'Tarih', '=IF(Rapor!$B$5="Tümü","Tahmini sipariş","Tahmini adet")', 'Karşılaştırma']);
  for (let i = 0; i < 60; i++) {
    const r = 3 + i;
    put(GN, `A${r}`, `=Rapor!$Y$5-${59 - i}`, { fmt: DATE });
    put(GN, `B${r}`, `=IF(Rapor!$B$5="Tümü",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.day}",${V}$B:$B,A${r}),SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,Rapor!$B$5,${V}$B:$B,A${r}))`, { fmt: NUM });
    put(GN, `C${r}`, `=IFERROR(REPT("█",ROUND(B${r}/MAX($B$3:$B$62)*20,0)),"")`, { color: C.green });
  }
  for (let i = 0; i < 30; i++) {
    const r = 3 + i;
    put(GN, `E${r}`, `=Rapor!$Y$10+${i + 1}`, { fmt: DATE });
    put(GN, `F${r}`, `=SUMIFS(${V}$G:$G,${V}$A:$A,"${T.fcDay}",${V}$C:$C,IF(Rapor!$B$5="Tümü","${TOTAL_NAME}",Rapor!$B$5),${V}$B:$B,E${r})`, { fmt: NUM });
    put(GN, `G${r}`, `=IFERROR(REPT("█",ROUND(F${r}/MAX($F$3:$F$32)*20,0)),"")`, { color: C.purple });
  }
  finish(GN, 62, 7, ['D1:D62', 'E33:G62']);

  // ================================================================ Veri (her gün CSV ile değiştirilen sayfa)
  const W = wb.addWorksheet('Veri', { views: [{ state: 'frozen', ySplit: 1 }], properties: { tabColor: { argb: 'FF9AA5A0' } } });
  W.columns = HEADER.map((h, i) => ({ width: [14, 12, 36, 14, 16, 20][i] || (i === HEADER.length - 1 ? 60 : 13) }));
  data.rows.forEach((row, i) => {
    const r = W.addRow(row.map((v, j) => (DATE_COLS.includes(j) && i > 0 ? ymdToDate(v) : v)));
    const w = i === 0 || row[0] === T.total || row[0] === T.product ? HEADER.length : 15;
    for (let c = 1; c <= w; c++) { const cell = r.getCell(c); cell.border = BORDER; cell.font = { name: 'Calibri', family: 2, size: 11, bold: i === 0 }; if (i === 0) cell.fill = fill(C.light); }
  });
  for (const j of DATE_COLS) W.getColumn(j + 1).numFmt = DATE;

  // ================================================================ Nasıl güncellenir
  const H = wb.addWorksheet('Nasıl güncellenir', { views: [{ showGridLines: false }] });
  H.getColumn(1).width = 130;
  const help = [
    ['NASIL GÜNCELLENİR?', 'band'],
    ['Bu dosya Etiket Takip sitesinden alındı. Site bu tabloya hiçbir şey yazmaz; güncellemeyi siz yaparsınız.'],
    ['KURULUM (bir kez)', 'h'],
    ['1) Google Drive → Yeni → Dosya yükleme → bu .xlsx dosyasını seçin.'],
    ['2) Dosyayı açın → Dosya → "Google E-Tablolar olarak kaydet". Bundan sonra o Google E-Tablolar dosyasını kullanın (paylaşacağınız dosya bu).'],
    ['HER GÜN GÜNCELLEME (1 dakika)', 'h'],
    ['1) Sitede Raporlar → "Google E-Tablolar" → "Günlük güncelleme (.csv)" dosyasını indirin.'],
    ['2) Google E-Tablolar\'da alttan "Veri" sekmesini açın.'],
    ['3) Dosya → İçe aktar → Yükle → indirdiğiniz .csv dosyasını seçin.'],
    ['4) İçe aktarma konumu: "Geçerli sayfayı değiştir" · Ayırıcı türü: "Virgül" · "Metni sayılara, tarihlere ve formüllere dönüştür": işaretli → Verileri içe aktar.'],
    ['Rapor, Tahmin, Ürünler, Kapasite, Mağazalar ve Günlük sayfaları kendiliğinden güncellenir.'],
    ['SAYFALAR', 'h'],
    ['Rapor: ürün ve tarih seçilir; satış özeti, tahmin, stok, en çok satanlar, haftanın günleri ve grafikler.'],
    ['Tahmin: toplam sipariş ve en çok satan ürünler için sonraki 30 günün tahmini, haftalara bölünmüş.'],
    ['Ürünler / Mağazalar: seçili tarih aralığında satışlar, önceki dönemle karşılaştırma. Kapasite: stok kaç gün yeter.'],
    ['Günlük: grafiklerin günlük rakamları. Veri: sitenin gönderdiği ham veri (elle değiştirmeyin).'],
    ['NEDEN HER GÜN TÜM VERİ?', 'h'],
    ['CSV dosyası tüm geçmişi içerir ve eski "Veri" sayfasının yerine geçer: yer sorunu olmaz (Google sınırı 10 milyon hücre),'],
    ['aynı gün iki kez yüklense de çift sayılmaz ve sitede geçmiş bir günde yapılan düzeltmeler de tabloya yansır.'],
    ['DİKKAT', 'h'],
    ['• "Veri" sayfasının satır düzenini değiştirmeyin (satır eklemeyin/silmeyin); diğer sayfalar bu sayfaya bağlıdır.'],
    ['• Rapor sayfasında yalnızca sarı hücreleri değiştirin: ürün seçimi ve tarih aralığı.'],
    ['• Tahmin sayfasındaki küçük çizgi grafikler Google E-Tablolar\'da çizilir; diğer grafikler (█ çubuklar) her programda görünür.'],
  ];
  help.forEach(([t, k], i) => {
    const c = H.getCell(i + 1, 1);
    c.value = t;
    if (k === 'band') { c.font = { bold: true, color: { argb: C.white } }; c.fill = fill(C.dark); } else if (k === 'h') { c.font = { bold: true, color: { argb: C.green } }; c.fill = fill(C.light); }
    c.alignment = { wrapText: true, horizontal: 'left', vertical: 'middle' };
  });
  finish(H, help.length, 1);

  const buf = await wb.xlsx.writeBuffer();
  download(`etiket-takip-e-tablo-kurulum-${today()}.xlsx`, new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}
