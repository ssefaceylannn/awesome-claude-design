// Google E-Tablolar dosyaları: bir kez kullanılan kurulum dosyası (.xlsx, formüllü) ve her gün "Veri" sayfasının
// yerine içe aktarılan güncel CSV. Site hiçbir Google tablosuna yazmaz; dosyaları kullanıcı kendisi yükler.
import { download, today } from './ui.js';
import { state } from './api.js';
import { lib } from './excel.js';
import { loadCapacityInputs, capacityOf } from './capdata.js';
import { buildSheetRows, toCsv, HEADER, P_START, P_N, S_START, S_N, D_START, T, DATE_COLS } from '../shared/gsheet.js';

/** Tüm satış geçmişi + güncel kapasite → Veri satırları */
export async function sheetData() {
  const D = await loadCapacityInputs(false);
  if (D.salesError) throw new Error(D.salesError);
  const cap = capacityOf(D);
  const products = (D.salesProducts && D.salesProducts.length ? D.salesProducts : state.config.products).map((p) => ({ id: p.id, name: p.name, sku: p.sku || '', brand: p.brand || '', category: p.category || '', active: p.active !== false }));
  const { rows, warn } = buildSheetRows({ products, days: D.usedDays, capRows: cap.rows, today: today() });
  return { rows, warn: [...warn, D.depoWarn, D.stockWarn].filter(Boolean), days: D.usedDays.length, from: D.salesFrom, to: D.salesTo };
}

export async function downloadCsv(data) {
  download(`etiket-takip-veri-${today()}.csv`, new Blob([toCsv(data.rows)], { type: 'text/csv;charset=utf-8' }));
}

const GREEN = 'FF166534';
const ymdToDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s)); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : s; };

export async function downloadWorkbook(data) {
  const ExcelJS = await lib();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Etiket Takip';
  const V = "Veri!";
  const inRange = (s = '$Y$4', e = '$Y$5') => `${V}$B:$B,">="&Rapor!${s},${V}$B:$B,"<="&Rapor!${e}`;
  const head = (ws, row, labels) => labels.forEach((l, i) => { const c = ws.getCell(row, i + 1); c.value = l; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } }; });
  const f = (formula, numFmt) => ({ value: { formula }, numFmt });
  const put = (ws, ref, v) => { const c = ws.getCell(ref); if (v && typeof v === 'object' && 'value' in v) { c.value = v.value; if (v.numFmt) c.numFmt = v.numFmt; } else c.value = v; return c; };
  const nProd = Math.min(P_N, data.rows.slice(P_START - 1, S_START - 1).filter((r) => r[0] === T.product).length + 100);
  const nStore = Math.min(S_N, data.rows.slice(S_START - 1, D_START - 1).filter((r) => r[0] === T.storeList).length + 30);

  // ---------------------------------------------------------------- Rapor
  const R = wb.addWorksheet('Rapor', { views: [{ showGridLines: false }] });
  R.columns = [{ width: 34 }, { width: 22 }, { width: 16 }, { width: 12 }, { width: 4 }, { width: 34 }, { width: 14 }];
  put(R, 'A1', 'Satış Raporu').font = { bold: true, size: 16, color: { argb: GREEN } };
  put(R, 'A2', f(`"Son güncelleme: "&IF(ISNUMBER(${V}B${P_START}),TEXT(${V}B${P_START},"dd.mm.yyyy"),"-")&IF(ISNUMBER(${V}B${D_START}),"","   ⚠ Tarihler metin olarak gelmiş: CSV'yi içe aktarırken 'Metni sayılara, tarihlere ve formüllere dönüştür' işaretli olmalı.")`)).font = { size: 10, color: { argb: 'FF5F6B65' } };
  const label = (ref, t) => { const c = put(R, ref, t); c.font = { bold: true }; return c; };
  label('A3', 'Ürün (listeden seçin)');
  const sel = put(R, 'B3', 'Tümü');
  sel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7D6' } };
  sel.dataValidation = { type: 'list', allowBlank: false, formulae: [`$Z$1:$Z$${nProd + 1}`], showErrorMessage: true, errorTitle: 'Listeden seçin', error: 'Ürünü açılan listeden seçin.' };
  R.mergeCells('B3:D3');
  label('A4', 'Başlangıç (boş: son 30 gün)'); put(R, 'B4', null).numFmt = 'dd.mm.yyyy';
  label('A5', 'Bitiş (boş: son gün)'); put(R, 'B5', null).numFmt = 'dd.mm.yyyy';
  for (const ref of ['B4', 'B5']) R.getCell(ref).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7D6' } };
  put(R, 'C4', 'Tarih yazın, ör. 01.12.2026').font = { size: 9, color: { argb: 'FF5F6B65' } };
  label('A6', 'Kullanılan aralık');
  put(R, 'B6', f('TEXT($Y$4,"dd.mm.yyyy")&" – "&TEXT($Y$5,"dd.mm.yyyy")&"   (önceki dönem: "&TEXT($Y$7,"dd.mm.yyyy")&" – "&TEXT($Y$8,"dd.mm.yyyy")&")"'));
  // Gizli hesap hücreleri: Y4 başlangıç, Y5 bitiş, Y6 gün, Y7-Y8 önceki dönem; Z ürün listesi
  put(R, 'Y5', f(`IF(ISNUMBER($B$5),$B$5,INDEX(${V}$B:$B,${D_START}+COUNTIF(${V}$A:$A,"${T.day}")-1))`, 'dd.mm.yyyy'));
  put(R, 'Y4', f('IF(ISNUMBER($B$4),$B$4,$Y$5-29)', 'dd.mm.yyyy'));
  put(R, 'Y6', f('$Y$5-$Y$4+1'));
  put(R, 'Y7', f('$Y$4-$Y$6', 'dd.mm.yyyy'));
  put(R, 'Y8', f('$Y$4-1', 'dd.mm.yyyy'));
  put(R, 'Z1', 'Tümü');
  for (let i = 0; i < nProd; i++) put(R, `Z${i + 2}`, f(`'Ürünler'!A${i + 2}`));
  R.getColumn('Y').hidden = true; R.getColumn('Z').hidden = true;

  // Özet (seçili dönem / önceki dönem)
  head(R, 8, ['Özet', 'Seçili dönem', 'Önceki dönem', 'Değişim']);
  const sum = (col, s, e) => `IF($B$3="Tümü",SUMIFS(${V}$${col}:$${col},${V}$A:$A,"${T.day}",${inRange(s, e)}),SUMIFS(${V}$${col}:$${col},${V}$A:$A,"${T.sale}",${V}$C:$C,$B$3,${inRange(s, e)}))`;
  const days = (s, e) => `COUNTIFS(${V}$A:$A,"${T.day}",${inRange(s, e)})`;
  const lines = [
    ['Sipariş sayısı', sum('H', '$Y$4', '$Y$5'), sum('H', '$Y$7', '$Y$8'), '#,##0'],
    ['Satılan ürün adedi', sum('G', '$Y$4', '$Y$5'), sum('G', '$Y$7', '$Y$8'), '#,##0'],
    ['Veri olan gün', days('$Y$4', '$Y$5'), days('$Y$7', '$Y$8'), '#,##0'],
    ['Günlük ortalama sipariş', 'IFERROR(B9/B11,0)', 'IFERROR(C9/C11,0)', '#,##0.0'],
    ['Günlük ortalama adet', 'IFERROR(B10/B11,0)', 'IFERROR(C10/C11,0)', '#,##0.0'],
    ['Sipariş başına adet', 'IFERROR(B10/B9,0)', 'IFERROR(C10/C9,0)', '#,##0.0'],
  ];
  lines.forEach(([l, a, b, fmt], i) => {
    const r = 9 + i;
    put(R, `A${r}`, l);
    put(R, `B${r}`, f(a, fmt)).font = { bold: true };
    put(R, `C${r}`, f(b, fmt));
    if (i !== 2) put(R, `D${r}`, f(`IF(C${r}=0,"",B${r}/C${r}-1)`, '+0%;-0%;0%'));
  });

  // Seçili ürünün kapasitesi (anlık)
  head(R, 16, ['Stok ve kapasite (anlık)', 'Seçili ürün', '', '']);
  const pick = (col) => `IF($B$3="Tümü","",IFERROR(INDEX(${V}$${col}$${P_START}:$${col}$${P_START + P_N - 1},MATCH($B$3,${V}$C$${P_START}:$C$${P_START + P_N - 1},0)),""))`;
  [['Durum', 'N', '@'], ['Satışa hazır stok', 'I', '#,##0'], ['Yapılabilir (malzemeye göre)', 'J', '#,##0'], ['Toplam', 'G', '#,##0'], ['Günlük satış (tüm geçmiş)', 'K', '#,##0'], ['Kaç gün yeter', 'L', '#,##0'], ['Tükenme tarihi', 'M', 'dd.mm.yyyy'], ['Kaç sipariş karşılar', 'H', '#,##0']]
    .forEach(([l, col, fmt], i) => { put(R, `A${17 + i}`, l); put(R, `B${17 + i}`, f(pick(col), fmt)).font = { bold: true }; });
  put(R, 'A25', 'Tümü seçiliyken boş kalır. Ürün seçiliyken sipariş = içinde o ürün olan siparişler. Grafik: F27:G87 seçip Ekle → Grafik.').font = { size: 9, color: { argb: 'FF5F6B65' } };

  // Haftanın günü
  head(R, 27, ['Haftanın günü (ortalama)', 'Ortalama', '', '']);
  const DOW = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
  DOW.forEach((d, i) => {
    const k = i + 1, r = 28 + i;
    put(R, `A${r}`, d);
    put(R, `B${r}`, f(`IFERROR(IF($B$3="Tümü",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.day}",${inRange()},${V}$O:$O,${k}),SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,$B$3,${inRange()},${V}$O:$O,${k}))/COUNTIFS(${V}$A:$A,"${T.day}",${inRange()},${V}$O:$O,${k}),0)`, '#,##0.0'));
  });
  put(R, 'C28', f('IF($B$3="Tümü","sipariş","adet")'));

  // En çok satan 10 ürün (seçili dönem)
  ['F', 'G'].forEach((c, i) => { const cell = R.getCell(`${c}8`); cell.value = ['En çok satan 10 ürün', 'Adet'][i]; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } }; });
  for (let k = 1; k <= 10; k++) {
    const r = 8 + k;
    put(R, `F${r}`, f(`IFERROR(IF(LARGE('Ürünler'!$J$2:$J$${nProd + 1},${k})<1,"",INDEX('Ürünler'!$A$2:$A$${nProd + 1},MATCH(LARGE('Ürünler'!$J$2:$J$${nProd + 1},${k}),'Ürünler'!$J$2:$J$${nProd + 1},0))),"")`));
    put(R, `G${r}`, f(`IF(F${r}="","",INT(LARGE('Ürünler'!$J$2:$J$${nProd + 1},${k})))`, '#,##0'));
  }

  // Günlük seri (grafik için): bitiş gününe kadar son 60 gün
  ['F', 'G'].forEach((c, i) => { const cell = R.getCell(`${c}27`); cell.value = ['Günlük (son 60 gün)', 'Değer'][i]; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } }; });
  for (let i = 0; i < 60; i++) {
    const r = 28 + i;
    put(R, `F${r}`, f(`$Y$5-${59 - i}`, 'dd.mm.yyyy'));
    put(R, `G${r}`, f(`IF($B$3="Tümü",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.day}",${V}$B:$B,F${r}),SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,$B$3,${V}$B:$B,F${r}))`, '#,##0'));
  }

  // ---------------------------------------------------------------- Ürünler
  const U = wb.addWorksheet('Ürünler', { views: [{ state: 'frozen', ySplit: 1 }] });
  U.columns = [{ width: 36 }, { width: 16 }, { width: 18 }, { width: 18 }, { width: 14 }, { width: 12 }, { width: 14 }, { width: 11 }, { width: 13 }, { width: 6 }];
  head(U, 1, ['Ürün', 'SKU', 'Marka', 'Kategori', 'Seçili dönem adet', 'Sipariş', 'Önceki dönem adet', 'Değişim', 'Günlük ort.', 'sıra']);
  for (let i = 0; i < nProd; i++) {
    const r = i + 2, vr = P_START + i;
    put(U, `A${r}`, f(`IF(${V}$A${vr}="${T.product}",${V}C${vr},"")`));
    put(U, `B${r}`, f(`IF($A${r}="","",${V}D${vr}&"")`));
    put(U, `C${r}`, f(`IF($A${r}="","",${V}E${vr}&"")`));
    put(U, `D${r}`, f(`IF($A${r}="","",${V}F${vr}&"")`));
    put(U, `E${r}`, f(`IF($A${r}="","",SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,$A${r},${inRange()}))`, '#,##0'));
    put(U, `F${r}`, f(`IF($A${r}="","",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.sale}",${V}$C:$C,$A${r},${inRange()}))`, '#,##0'));
    put(U, `G${r}`, f(`IF($A${r}="","",SUMIFS(${V}$G:$G,${V}$A:$A,"${T.sale}",${V}$C:$C,$A${r},${inRange('$Y$7', '$Y$8')}))`, '#,##0'));
    put(U, `H${r}`, f(`IF(OR($A${r}="",N(G${r})=0),"",E${r}/G${r}-1)`, '+0%;-0%;0%'));
    put(U, `I${r}`, f(`IF($A${r}="","",IFERROR(E${r}/Rapor!$B$11,0))`, '#,##0.0'));
    put(U, `J${r}`, f(`IF($A${r}="",0,N(E${r})+ROW()/1000000)`));
  }
  U.getColumn('J').hidden = true;
  U.autoFilter = { from: 'A1', to: 'I1' };

  // ---------------------------------------------------------------- Kapasite
  const K = wb.addWorksheet('Kapasite', { views: [{ state: 'frozen', ySplit: 1 }] });
  K.columns = [{ width: 36 }, { width: 24 }, { width: 14 }, { width: 14 }, { width: 12 }, { width: 13 }, { width: 13 }, { width: 14 }, { width: 16 }];
  head(K, 1, ['Ürün', 'Durum', 'Satışa hazır', 'Yapılabilir', 'Toplam', 'Günlük satış', 'Kaç gün yeter', 'Tükenme tarihi', 'Kaç sipariş karşılar']);
  const kc = [['B', 'N', '@'], ['C', 'I', '#,##0'], ['D', 'J', '#,##0'], ['E', 'G', '#,##0'], ['F', 'K', '#,##0'], ['G', 'L', '#,##0'], ['H', 'M', 'dd.mm.yyyy'], ['I', 'H', '#,##0']];
  for (let i = 0; i < nProd; i++) {
    const r = i + 2, vr = P_START + i;
    put(K, `A${r}`, f(`IF(${V}$A${vr}="${T.product}",${V}C${vr},"")`));
    for (const [c, vc, fmt] of kc) put(K, `${c}${r}`, f(`IF(OR($A${r}="",${V}${vc}${vr}=""),"",${V}${vc}${vr})`, fmt === '@' ? undefined : fmt));
  }
  K.autoFilter = { from: 'A1', to: 'I1' };

  // ---------------------------------------------------------------- Mağazalar
  const M = wb.addWorksheet('Mağazalar', { views: [{ state: 'frozen', ySplit: 1 }] });
  M.columns = [{ width: 36 }, { width: 16 }, { width: 14 }, { width: 14 }, { width: 18 }, { width: 11 }];
  head(M, 1, ['Mağaza', 'Platform', 'Seçili dönem sipariş', 'Ürün adedi', 'Önceki dönem sipariş', 'Değişim']);
  for (let i = 0; i < nStore; i++) {
    const r = i + 2, vr = S_START + i;
    put(M, `A${r}`, f(`IF(${V}$A${vr}="${T.storeList}",${V}C${vr},"")`));
    put(M, `B${r}`, f(`IF($A${r}="","",${V}F${vr}&"")`));
    put(M, `C${r}`, f(`IF($A${r}="","",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.store}",${V}$C:$C,$A${r},${V}$F:$F,$B${r},${inRange()}))`, '#,##0'));
    put(M, `D${r}`, f(`IF($A${r}="","",SUMIFS(${V}$G:$G,${V}$A:$A,"${T.store}",${V}$C:$C,$A${r},${V}$F:$F,$B${r},${inRange()}))`, '#,##0'));
    put(M, `E${r}`, f(`IF($A${r}="","",SUMIFS(${V}$H:$H,${V}$A:$A,"${T.store}",${V}$C:$C,$A${r},${V}$F:$F,$B${r},${inRange('$Y$7', '$Y$8')}))`, '#,##0'));
    put(M, `F${r}`, f(`IF(OR($A${r}="",N(E${r})=0),"",C${r}/E${r}-1)`, '+0%;-0%;0%'));
  }
  M.autoFilter = { from: 'A1', to: 'F1' };

  // ---------------------------------------------------------------- Veri
  const W = wb.addWorksheet('Veri', { views: [{ state: 'frozen', ySplit: 1 }] });
  W.columns = HEADER.map((h, i) => ({ width: [12, 12, 36, 14, 16, 20][i] || 12 }));
  data.rows.forEach((row, i) => {
    const out = row.map((v, j) => (DATE_COLS.includes(j) && i > 0 ? ymdToDate(v) : v));
    const r = W.addRow(out);
    if (i === 0) r.font = { bold: true };
  });
  for (const j of DATE_COLS) W.getColumn(j + 1).numFmt = 'dd.mm.yyyy';

  // ---------------------------------------------------------------- Nasıl güncellenir
  const H = wb.addWorksheet('Nasıl güncellenir');
  H.getColumn(1).width = 120;
  [
    ['Bu dosya Etiket Takip sitesinden alındı. Site bu tabloya hiçbir şey yazmaz; güncellemeyi siz yaparsınız.', true],
    [''],
    ['KURULUM (bir kez)', true],
    ['1) Google Drive → Yeni → Dosya yükleme → bu .xlsx dosyasını seçin.'],
    ['2) Dosyayı açın → Dosya → "Google E-Tablolar olarak kaydet". Bundan sonra o Google E-Tablolar dosyasını kullanın (paylaşacağınız dosya bu).'],
    [''],
    ['HER GÜN GÜNCELLEME (1 dakika)', true],
    ['1) Sitede Raporlar → "Google E-Tablolar" → "Günlük güncelleme (CSV)" dosyasını indirin.'],
    ['2) Google E-Tablolar\'da alttan "Veri" sekmesini açın.'],
    ['3) Dosya → İçe aktar → Yükle → indirdiğiniz .csv dosyasını seçin.'],
    ['4) İçe aktarma konumu: "Geçerli sayfayı değiştir" · Ayırıcı türü: "Virgül" · "Metni sayılara, tarihlere ve formüllere dönüştür": işaretli → Verileri içe aktar.'],
    ['Rapor, Ürünler, Kapasite ve Mağazalar sayfaları kendiliğinden güncellenir.'],
    [''],
    ['NEDEN HER GÜN TÜM VERİ?', true],
    ['CSV dosyası tüm geçmişi içerir ve eski "Veri" sayfasının yerine geçer. Böylece yer sorunu olmaz (yaklaşık 15-20 bin satır; Google sınırı 10 milyon hücre),'],
    ['aynı gün iki kez yüklense de çift sayılmaz ve sitede geçmiş bir günde yapılan düzeltmeler de tabloya yansır.'],
    [''],
    ['DİKKAT', true],
    ['• "Veri" sayfasının satır düzenini değiştirmeyin (satır eklemeyin/silmeyin); formüller bu sayfaya bağlıdır.'],
    ['• Rapor sayfasında yalnızca sarı hücreleri değiştirin: ürün seçimi ve tarih aralığı.'],
    ['• Grafik için: Rapor sayfasında "Günlük (son 60 gün)" tablosunu seçip Ekle → Grafik.'],
  ].forEach(([t, b], i) => { const c = H.getCell(i + 1, 1); c.value = t; if (b) c.font = { bold: true, color: { argb: GREEN } }; c.alignment = { wrapText: true, horizontal: 'left' }; });

  // Hizalama korunur (excel.js/save tüm hücreleri ortalar; burada kullanılmaz)
  const buf = await wb.xlsx.writeBuffer();
  download(`etiket-takip-e-tablo-kurulum-${today()}.xlsx`, new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}
