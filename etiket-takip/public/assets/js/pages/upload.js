// Etiket yükleme: PDF oku → önizle (mükerrer / devam / eşleşme / kampanya) → kaydet.
import { html, mount, personName, icon, toast, modal, n, trDate, trDateTime, today, confirmDialog, busy, emptyState, storeTag, rangeLabel, selTh, selTd, bulkBar, wireBulk } from '../core/ui.js';
import { api, state, isAdmin, invalidateOrders, setRange } from '../core/api.js';
import { readLabels } from '../core/labels.js';
import { takeHandOff } from '../core/handoff.js';
import { readSheets } from '../core/sheets.js';
import { computeOrder } from '../shared/calc.js';
import { storeForm } from './stores.js';
import { refreshBadges } from '../app.js';
import { fold } from '../shared/text.js';

const ST = {
  new: html`<span class="badge ok">Yeni</span>`,
  dup: html`<span class="badge warn">Mükerrer</span>`,
  merge: html`<span class="badge info">Devam etiketi</span>`,
  fix: html`<span class="badge violet">Düzeltilecek</span>`,
  error: html`<span class="badge err">Hata</span>`,
};

export default async function uploadPage(ctx) {
  const admin = isAdmin();
  let pending = null; // { read, results }
  // Sipariş tarihi seçimi: varsayılan "Bugün"; değiştirilince bu tarayıcıda kalıcı olarak hatırlanır
  const DATE_MODES = ['file', 'today', 'manual', 'platform'];
  let dateMode = 'today';
  try { const v = localStorage.getItem('et-datemode'); if (DATE_MODES.includes(v)) dateMode = v; } catch { /* yok */ }
  let manualDate = today();
  let statusFilter = 'all';

  mount(ctx.el, html`<div class="stack">
    <div class="card"><div class="card-b stack">
      <label class="drop" id="drop">
        <input type="file" id="file" accept="application/pdf,.pdf,.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple hidden>
        <div class="ic">${icon('upload')}</div>
        <b>Etiket PDF'lerini ve Excel/CSV sipariş listelerini buraya sürükleyin</b>
        <div class="muted">veya tıklayıp seçin · dosya sayısı sınırı yok (100–200+ PDF, birden çok Excel) · PDF ve Excel birlikte atılabilir · Hepsiburada “Gönderime Hazır” listesi (.csv/.xlsx) de okunur</div>
      </label>
      <div class="row wrap bottom">
        <label class="f">Sipariş tarihi<select class="input" id="dateMode" style="width:auto">
          <option value="file">Dosya adındaki tarih (yoksa bugün)</option><option value="today">Bugün</option><option value="manual">Seçeceğim tarih</option><option value="platform">Excel: siparişin platform tarihi</option></select></label>
        <label class="f" id="mdWrap"><span>Tarih</span><input type="date" class="input" id="md" value="${manualDate}"></label>
        <span class="spacer"></span>
        <span class="muted small">Dosyalar bu bilgisayarda okunur; sunucuya yalnızca sipariş bilgileri gönderilir (telefon ve adres gönderilmez).</span>
      </div>
      <div id="prog" class="hidden"><div class="row small" style="margin-bottom:6px"><span id="progText">Okunuyor…</span></div><div class="progress"><i id="progBar" style="width:0"></i></div></div>
    </div></div>
    <div id="preview"></div>
    <div class="card"><div class="card-h"><h2>Yükleme geçmişi</h2><span class="sub">Kim, ne zaman, hangi dosyaları yükledi</span></div><div class="card-b flush" id="history">${html`<div class="loading"><div class="spin"></div></div>`}</div></div>
  </div>`);

  const $ = (s) => ctx.el.querySelector(s);
  $('#dateMode').value = dateMode;
  const syncDate = () => { $('#mdWrap').classList.toggle('hidden', dateMode !== 'manual'); };
  syncDate();
  $('#dateMode').addEventListener('change', (e) => { dateMode = e.target.value; try { localStorage.setItem('et-datemode', dateMode); } catch { /* yok */ } syncDate(); });
  $('#md').addEventListener('change', (e) => { manualDate = e.target.value || today(); });
  const drop = $('#drop');
  $('#file').addEventListener('change', (e) => { handle([...e.target.files]); e.target.value = ''; });
  const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const isXlsx = (f) => /\.(xlsx|csv)$/i.test(f.name);
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => handle([...e.dataTransfer.files]));

  /** A1'deki ad → tek bir Hepsiburada mağazası (yoksa / birden çoksa null) */
  function hbStoreFor(hint) {
    const k = fold(hint || '').replace(/\s+/g, '');
    if (k.length < 3) return null;
    const hits = state.config.stores.filter((st) => st.active !== false && st.platform === 'hepsiburada'
      && [st.name, ...(st.senders || [])].some((x) => fold(x).replace(/\s+/g, '').includes(k)));
    return hits.length === 1 ? hits[0] : null;
  }

  /** Hepsiburada dosyaları için mağaza seçimi → { dosyaAdı: mağaza } ya da vazgeçilirse null */
  async function askStores(fileNames, hints = {}) {
    // Yalnızca Hepsiburada mağazaları: bu siparişler Trendyol/ikas mağazasına karışmasın
    const stores = state.config.stores.filter((st) => st.active !== false && st.platform === 'hepsiburada').sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    if (!stores.length) { toast('Önce Mağazalar sayfasından platformu “Hepsiburada” olan mağazalarınızı ekleyin (ör. Momordica Hepsiburada)', 'err'); return null; }
    let last = '';
    try { last = localStorage.getItem('et-hb-store') || ''; } catch { /* yok */ }
    const def = stores.find((st) => st.id === last) || null;
    let out = null;
    await modal({
      title: 'Hepsiburada mağazası',
      body: html`<div class="stack">
        <p class="muted small">Hepsiburada sipariş listesinde mağaza adı yok. Dosyanın en üst satırına (A1 hücresine) mağaza adını yazarsanız (ör. “Momordica”) bir dahaki sefere otomatik seçilir. Şimdilik her dosyanın mağazasını seçin.</p>
        ${fileNames.map((fn, i) => html`<label class="f">${fn}${hints[fn] ? html` <span class="hint">A1: “${hints[fn]}” — bu adla tek bir Hepsiburada mağazası bulunamadı</span>` : ''}<select class="input" data-hb="${i}"><option value="">Mağaza seçin…</option>
          ${stores.map((st) => html`<option value="${st.id}" ${def && st.id === def.id && !hints[fn] ? 'selected' : ''}>${st.name}</option>`)}</select></label>`)}
      </div>`,
      actions: [{ label: 'Vazgeç', value: 'cancel' }, { label: 'Devam', value: 'ok', variant: 'primary' }],
      onSubmit: (_, d) => {
        const map = {};
        fileNames.forEach((fn, i) => {
          const st = stores.find((x) => x.id === d.querySelector(`[data-hb="${i}"]`).value);
          if (!st) throw new Error(`${fn} için mağaza seçin`);
          map[fn] = st;
        });
        try { localStorage.setItem('et-hb-store', map[fileNames[fileNames.length - 1]].id); } catch { /* yok */ }
        out = map;
      },
    });
    return out;
  }

  async function handle(files) {
    if (!files || !files.length) return;
    const pdfs = files.filter(isPdf), sheets = files.filter(isXlsx);
    const other = files.length - pdfs.length - sheets.length;
    if (!pdfs.length && !sheets.length) return toast('PDF, .xlsx veya .csv dosyası seçilmedi', 'err');
    const prog = $('#prog');
    prog.classList.remove('hidden');
    const total = pdfs.length + sheets.length;
    const progress = (d) => { $('#progText').textContent = `${d}/${total} dosya okundu`; $('#progBar').style.width = `${(d / total) * 100}%`; };
    try {
      const md = dateMode === 'manual' ? manualDate : dateMode === 'today' ? today() : '';
      const read = { orders: [], log: [], pages: 0, files: [], rows: 0 };
      if (pdfs.length) {
        const r = await readLabels(pdfs, { manualDate: md, onProgress: (d) => progress(d) });
        Object.assign(read, { orders: r.orders, log: r.log, pages: r.pages, files: r.files });
      }
      if (sheets.length) {
        const r = await readSheets(sheets, { dateMode, manualDate, onProgress: (d) => progress(pdfs.length + d) });
        read.orders.push(...r.orders);
        read.log.push(...r.log);
        read.files.push(...r.files);
        read.rows = r.rows;
      }
      if (other) read.log.push({ type: 'warn', msg: `${other} dosya PDF/.xlsx/.csv olmadığı için atlandı.` });
      // Hepsiburada listesinde mağaza sütunu yok: A1'e yazılan addan Hepsiburada mağazası bulunur,
      // bulunamazsa (ya da birden çok mağaza uyarsa) sorulur. Asla başka platformun mağazasına atanmaz.
      const needFiles = [...new Set(read.orders.filter((o) => o.needStore).map((o) => o.needStore))];
      if (needFiles.length) {
        const hints = Object.fromEntries(read.orders.filter((o) => o.needStore).map((o) => [o.needStore, o.storeHint || '']));
        const chosen = {};
        const ask = [];
        for (const fn of needFiles) {
          const st = hbStoreFor(hints[fn]);
          if (st) { chosen[fn] = st; read.log.push({ type: 'info', msg: `${fn}: “${hints[fn]}” → ${st.name}` }); } else ask.push(fn);
        }
        if (ask.length) {
          const picked = await askStores(ask, hints);
          if (!picked) { prog.classList.add('hidden'); return; }
          Object.assign(chosen, picked);
        }
        for (const o of read.orders) {
          if (!o.needStore) continue;
          const st = chosen[o.needStore];
          o.sender = st.name;
          o.platform = st.platform || 'hepsiburada';
          delete o.needStore;
          delete o.storeHint;
        }
      }
      // Aynı paket hem PDF hem Excel'de varsa (kargo takip no) bir kez say
      const seenNo = new Set();
      read.orders = read.orders.filter((o) => {
        if (!/^\d{12,}$/.test(o.orderNo || '')) return true;
        if (seenNo.has(o.orderNo)) { read.log.push({ type: 'dup', msg: `${o.orderNo}: aynı yüklemede hem PDF hem Excel'de var, bir kez sayıldı.` }); return false; }
        seenNo.add(o.orderNo);
        return true;
      });
      if (!read.orders.length) throw new Error('Dosyalarda sipariş bulunamadı' + (read.log.length ? ': ' + read.log[0].msg : ''));
      // Kayıtlarla karşılaştır: yalnızca okuma olduğu için büyük parçalar, 3'ü aynı anda
      const results = [];
      const CH = 2500;
      const starts = [];
      for (let k = 0; k < read.orders.length; k += CH) starts.push(k);
      let doneN = 0, nextI = 0;
      const worker = async () => {
        while (nextI < starts.length) {
          const k = starts[nextI++];
          const r = await api.post('import', { orders: read.orders.slice(k, k + CH), dryRun: true });
          results.push(...r.results.map((x) => ({ ...x, i: x.i + k })));
          doneN += Math.min(CH, read.orders.length - k);
          $('#progText').textContent = `Kayıtlarla karşılaştırılıyor… ${n(doneN)}/${n(read.orders.length)}`;
        }
      };
      $('#progText').textContent = `Kayıtlarla karşılaştırılıyor… 0/${n(read.orders.length)}`;
      await Promise.all(Array.from({ length: Math.min(3, starts.length) }, worker));
      results.sort((a, b) => a.i - b.i);
      pending = { read, results };
      statusFilter = 'all';
      renderPreview();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      prog.classList.add('hidden');
      $('#progBar').style.width = '0';
    }
  }

  function renderPreview() {
    const el = $('#preview');
    if (!pending) return mount(el, '');
    const { read, results } = pending;
    const rows = results.map((r) => ({ r, o: read.orders[r.i], c: computeOrder({ ...read.orders[r.i], k: String(r.i) }, state.ctx) }));
    const newRows = rows.filter((x) => x.r.status === 'new');
    const count = (s) => rows.filter((x) => x.r.status === s).length;
    const units = newRows.reduce((s, x) => s + x.c.lines.reduce((a, l) => a + (l.ignored ? 0 : l.units), 0), 0);
    const extra = newRows.reduce((s, x) => s + x.c.rewards.reduce((a, r) => a + r.qty, 0), 0);
    const campOrders = newRows.filter((x) => x.c.rewards.length).length;
    const unknown = new Map();
    const unmatched = new Map();
    for (const x of rows) {
      if (x.r.status !== 'new' && x.r.status !== 'merge') continue;
      if (!x.c.store && x.o.sender) unknown.set(x.o.sender, (unknown.get(x.o.sender) || 0) + 1);
      for (const l of x.c.lines) if (!l.productId && !l.ignored) unmatched.set(l.raw, (unmatched.get(l.raw) || 0) + l.units);
    }
    // Farklı ürün adlarının eşleşme özeti (yanlış eşleşmeyi kaydetmeden önce görmek için)
    const byName = new Map();
    for (const x of rows) {
      if (x.r.status !== 'new' && x.r.status !== 'merge' && x.r.status !== 'fix') continue;
      for (const l of x.c.lines) {
        const e = byName.get(l.raw) || { raw: l.raw, qty: 0, lines: new Map() };
        e.qty += l.qty;
        const k = l.ignored ? '__ign' : l.productId || '__none';
        e.lines.set(k, { productId: l.productId, ignored: l.ignored, method: l.method, mult: l.mult, units: ((e.lines.get(k) || {}).units || 0) + l.units });
        byName.set(l.raw, e);
      }
    }
    const nameRows = [...byName.values()].sort((a, b) => b.qty - a.qty);
    const hasHb = rows.some((x) => x.o.platform === 'hepsiburada');
    const dates = [...new Set(newRows.map((x) => x.o.date))].sort();
    const list = rows.filter((x) => statusFilter === 'all' || x.r.status === statusFilter);
    const pname = (id) => state.ctx.label(id);
    const canSave = newRows.length || count('merge') || count('fix');

    mount(el, html`<div class="card">
      <div class="card-h"><h2>Önizleme</h2><span class="sub">${read.files.length} dosya · ${read.pages ? `${read.pages} etiket sayfası · ` : ''}${read.rows ? `${read.rows} Excel satırı · ` : ''}${dates.length ? rangeLabel(dates[0], dates[dates.length - 1]) : ''}</span>
        <span class="spacer"></span>
        <button class="btn" id="cancel">Vazgeç</button>
        <button class="btn primary" id="save" ${canSave && state.me.role !== 'izleyici' ? '' : 'disabled'}>${icon('check')}Kaydet · ${n(newRows.length)} yeni sipariş${count('fix') ? ` · ${n(count('fix'))} düzeltme` : ''}</button></div>
      <div class="card-b stack">
        <div class="kpis">
          <div class="kpi hl"><div class="l">Yeni sipariş</div><div class="v">${n(newRows.length)}</div><div class="s">${n(units)} ürün adedi</div></div>
          <div class="kpi"><div class="l">Kampanyalı sipariş</div><div class="v">${n(campOrders)}</div><div class="s">+${n(extra)} ürün eklenecek</div></div>
          <div class="kpi"><div class="l">Toplam gönderilecek</div><div class="v">${n(units + extra)}</div><div class="s">etiket + kampanya</div></div>
          <div class="kpi"><div class="l">Mükerrer (sayılmaz)</div><div class="v">${n(count('dup'))}</div><div class="s">daha önce yüklenmiş</div></div>
          <div class="kpi"><div class="l">Devam etiketi</div><div class="v">${n(count('merge') + newRows.filter((x) => x.o.pages > 1).length)}</div><div class="s">önceki etikete eklendi</div></div>
        </div>
        ${count('fix') ? html`<div class="callout info">${icon('refresh')}<div class="c"><b>${n(count('fix'))} sipariş daha önce kaydedilmiş ama ürünleri farklı okunmuş</b>
          Etiket okuyucu iyileştirildiği için bu siparişlerin ürün satırları yeni okumayla düzeltilecek. Siparişler yine bir kez sayılır. Önce/sonra için “Düzeltilecek” sekmesine bakın.</div></div>` : ''}
        ${unknown.size ? html`<div class="callout warn">${icon('store')}<div class="c"><b>${unknown.size} gönderici hiçbir mağazaya bağlı değil</b>
          Bu siparişler “Tanımsız” mağaza olarak kaydedilir ve mağazaya özel kampanyalar uygulanmaz. Mağazayı sonradan tanımlarsanız raporlar otomatik düzelir.
          <div class="row wrap" style="margin-top:8px">${[...unknown].map(([s, c]) => html`<span class="chip static"><b>${s}</b>&nbsp;· ${c} sipariş</span>${admin ? html`<button class="btn sm" data-addstore="${s}">${icon('plus')}Mağaza olarak ekle</button>` : ''}`)}</div></div></div>` : ''}
        ${unmatched.size ? html`<div class="callout warn">${icon('link')}<div class="c"><b>${unmatched.size} ürün adı katalogla eşleşmedi</b>
          Kaydedebilirsiniz; <a href="#/matching">Ürün Eşleştirme</a> sayfasında atadığınızda üretim listesi otomatik güncellenir.
          <div class="row wrap" style="margin-top:8px;gap:6px">${[...unmatched].slice(0, 12).map(([nm, q]) => html`<span class="chip static">${nm} · ${q}</span>`)}${unmatched.size > 12 ? html`<span class="muted small">+${unmatched.size - 12} daha</span>` : ''}</div></div></div>` : ''}
        ${nameRows.length ? html`<details ${hasHb ? 'open' : ''}><summary class="small" style="cursor:pointer"><b>Ürün adı eşleşmeleri</b> <span class="muted">(${nameRows.length} farklı ad — kaydetmeden önce kontrol edin)</span></summary>
          <div class="tw" style="max-height:380px;margin-top:8px"><table class="t"><thead><tr><th>Dosyadaki ürün adı</th><th>Katalog ürünü</th><th class="num">Adet</th></tr></thead><tbody>
          ${nameRows.map((e) => html`<tr><td class="small">${e.raw}</td><td class="small">${[...e.lines.values()].map((l) => html`<div>${l.ignored ? html`<span class="muted">yoksayılır</span>` : l.productId ? html`<b>${pname(l.productId)}</b>${l.mult > 1 ? html` <span class="badge info">×${l.mult}</span>` : ''}${l.method === 'manual' ? html` <span class="badge violet">elle</span>` : ''}` : html`<span class="badge err">eşleşmedi</span>`}</div>`)}</td><td class="num">${n(e.qty)}</td></tr>`)}
          </tbody></table></div></details>` : ''}
        ${read.log.length ? html`<details><summary class="small muted" style="cursor:pointer">Okuma günlüğü (${read.log.length})</summary><div class="stack small" style="gap:4px;margin-top:8px">${read.log.map((l) => html`<div class="${l.type === 'error' || l.type === 'warn' ? 'unm' : 'muted'}">• ${l.msg}</div>`)}</div></details>` : ''}
      </div>
      <div class="tabs">${[['all', 'Tümü', rows.length], ['new', 'Yeni', newRows.length], ['dup', 'Mükerrer', count('dup')], ['merge', 'Devam', count('merge')], ['fix', 'Düzeltilecek', count('fix')], ['error', 'Hatalı', count('error')]].filter(([k, , c]) => k === 'all' || c).map(([k, l, c]) => html`<button data-sf="${k}" class="${statusFilter === k ? 'on' : ''}">${l} <span class="muted">${c}</span></button>`)}</div>
      <div class="tw" style="max-height:560px"><table class="t"><thead><tr><th>Durum</th><th>Tarih</th><th>Sipariş no</th><th>Mağaza</th><th>Etiketteki ürün → katalog</th><th>Kampanya</th><th>Not</th></tr></thead><tbody>
      ${list.slice(0, 400).map(({ r, o, c }) => html`<tr>
        <td>${ST[r.status]}</td><td class="nowrap">${trDate(o.date)}</td>
        <td class="nowrap"><b>${o.orderNo || '—'}</b>${o.pages > 1 ? html` <span class="badge info">${o.pages} etiket</span>` : ''}</td>
        <td>${storeTag(c.store, o.sender)}</td>
        <td class="lines small">${c.lines.map((l) => html`<div><span class="q">${l.qty}x</span> ${l.raw} ${l.ignored ? html`<span class="muted">(yoksayılır)</span>` : l.productId ? html`<span class="muted">→</span> <b>${pname(l.productId)}</b>${l.mult > 1 ? html` <span class="badge info">×${l.mult}</span>` : ''}` : html`<span class="badge err">eşleşmedi</span>`}</div>`)}${r.status === 'fix' && r.old ? html`<div class="xs muted" style="margin-top:4px">Önceki (hatalı) okuma:</div>${r.old.map((it) => html`<div class="xs was"><span class="q">${it.qty}x</span> ${it.name}</div>`)}` : ''}</td>
        <td class="small">${c.rewards.length ? c.rewards.map((rw) => html`<div class="gift">+${rw.qty} ${pname(rw.productId)}</div>`) : html`<span class="muted">—</span>`}</td>
        <td class="small muted">${r.status === 'fix' ? `${trDate(r.target.date)} kaydı düzeltilecek` : r.note || (o.warnings || []).join(', ')}</td>
      </tr>`)}
      </tbody></table></div>
      ${list.length > 400 ? html`<div class="card-f small muted">İlk 400 satır gösteriliyor (toplam ${n(list.length)}). Kaydet tüm siparişleri kaydeder.</div>` : ''}
    </div>`);

    el.querySelector('#cancel').addEventListener('click', () => { pending = null; renderPreview(); });
    el.querySelector('#save').addEventListener('click', save);
    el.querySelectorAll('[data-sf]').forEach((b) => b.addEventListener('click', () => { statusFilter = b.dataset.sf; renderPreview(); }));
    el.querySelectorAll('[data-addstore]').forEach((b) => b.addEventListener('click', async () => { if (await storeForm(null, { presetSender: b.dataset.addstore })) renderPreview(); }));
  }

  async function save() {
    const btn = $('#save');
    busy(btn, true, 'Kaydediliyor…');
    try {
      const { read } = pending;
      // Parça parça gönder; hepsi tek yükleme kaydında toplanır. Parça boyu sunucunun hızına göre ayarlanır:
      // hızlı cevap gelirse büyür (en çok 2500), yavaşlarsa küçülür (süre sınırına yaklaşmasın)
      let CH = 800;
      const N = read.orders.length, t0all = performance.now();
      const r = { results: [], counts: { new: 0, dup: 0, merge: 0, fix: 0, error: 0 }, batchId: null };
      for (let k = 0; k < N;) {
        const size = Math.min(CH, N - k);
        const el = (performance.now() - t0all) / 1000;
        const eta = k ? Math.round((el / k) * (N - k)) : 0;
        btn.lastChild.textContent = `Kaydediliyor… ${n(k)}/${n(N)}${eta > 3 ? ` · ~${eta < 60 ? eta + ' sn' : Math.ceil(eta / 60) + ' dk'} kaldı` : ''}`;
        const t0 = performance.now();
        const part = await api.post('import', { orders: read.orders.slice(k, k + size), files: read.files, pages: read.pages, batchId: r.batchId });
        const dt = performance.now() - t0;
        r.batchId = part.batchId;
        r.results.push(...part.results.map((x) => ({ ...x, i: x.i + k })));
        for (const key of Object.keys(r.counts)) r.counts[key] += part.counts[key] || 0;
        k += size;
        if (dt < 3000) CH = Math.min(2500, Math.round(CH * 1.6));
        else if (dt > 6000) CH = Math.max(200, Math.round(CH / 2));
      }
      invalidateOrders();
      const dates = [...new Set(r.results.filter((x) => x.status === 'new' || x.status === 'fix').map((x) => read.orders[x.i].date))].sort();
      pending = null;
      mount($('#preview'), html`<div class="callout ok">${icon('check')}<div class="c"><b>${n(r.counts.new)} yeni sipariş kaydedildi</b>
        ${n(r.counts.dup)} mükerrer etiket hesaba katılmadı${r.counts.merge ? `, ${n(r.counts.merge)} devam etiketi mevcut siparişlere eklendi` : ''}${r.counts.fix ? `, ${n(r.counts.fix)} siparişin ürünleri düzeltildi` : ''}.
        <div class="row wrap" style="margin-top:10px">${dates.length ? html`<button class="btn primary sm" id="goCombo">${icon('copy')}Bu yüklemenin kombinasyon listesini aç</button><button class="btn sm" id="goProd">${icon('factory')}Üretim listesini aç</button>` : ''}<button class="btn sm" id="again">Yeni yükleme</button></div></div></div>`);
      const gp = $('#goProd');
      if (gp) gp.addEventListener('click', () => { setRange(dates[0], dates[dates.length - 1]); ctx.navigate('production'); });
      // Kombinasyon Analizi bu yükleme seçili açılır (yalnızca bu yüklemedeki yeni siparişler)
      const gc = $('#goCombo');
      if (gc && r.batchId) gc.addEventListener('click', () => { setRange(dates[0], today()); ctx.navigate('combos', { batch: r.batchId }); });
      $('#again').addEventListener('click', () => mount($('#preview'), ''));
      toast('Kayıt tamamlandı', 'ok');
      loadHistory();
      refreshBadges();
    } catch (e) {
      toast(e.message, 'err');
      busy(btn, false);
    }
  }

  const hsel = new Set();
  async function loadHistory() {
    try {
      const { batches } = await api.get('batches?limit=100');
      const box = $('#history');
      mount(box, batches.length ? html`<div class="tw"><table class="t"><thead><tr>${admin ? selTh() : ''}<th>Zaman</th><th>Kullanıcı</th><th>Dosyalar</th><th>Sipariş tarihi</th><th class="num">Yeni</th><th class="num">Mükerrer</th><th class="num">Devam</th><th class="num">Adet</th><th></th></tr></thead><tbody>
        ${batches.map((b) => html`<tr>${admin ? (b.orderCount ? selTd(b.id, hsel) : html`<td class="sel"></td>`) : ''}<td class="nowrap">${trDateTime(b.at)}</td><td>${personName(b.by)}</td>
          <td class="small">${b.files.slice(0, 3).map((f) => html`<div>${f}</div>`)}${b.files.length > 3 ? html`<div class="muted">+${b.files.length - 3} dosya</div>` : ''}</td>
          <td class="small nowrap">${b.dates.length ? rangeLabel(b.dates[0], b.dates[b.dates.length - 1]) : '—'}</td>
          <td class="num"><b>${n(b.counts.new)}</b></td><td class="num">${n(b.counts.dup)}</td><td class="num">${n(b.counts.merge)}</td><td class="num">${n(b.units)}</td>
          <td class="num nowrap">${b.dates.length ? html`<button class="btn sm ghost" data-combo="${b.dates[0]}|${b.dates[b.dates.length - 1]}" data-batch="${b.id}" title="Bu yüklemenin kombinasyon listesi (yalnızca yeni siparişler)">Kombinasyon</button><button class="btn sm ghost" data-open="${b.dates[0]}|${b.dates[b.dates.length - 1]}" data-batch="${b.id}" title="Bu yüklemenin üretim listesi">Rapor</button>` : ''}${admin && b.orderCount ? html`<button class="btn sm ghost icon danger" data-undo="${b.id}" data-n="${b.orderCount}" title="Bu yüklemeyi geri al">${icon('trash')}</button>` : ''}</td></tr>`)}
        </tbody></table></div>${admin ? bulkBar() : ''}` : emptyState('history', 'Henüz yükleme yapılmadı', ''));
      // Rapor: yalnızca bu yüklemenin siparişleriyle üretim listesi
      box.querySelectorAll('[data-combo]').forEach((b) => b.addEventListener('click', () => {
        const [f] = b.dataset.combo.split('|');
        setRange(f, today());
        ctx.navigate('combos', { batch: b.dataset.batch });
      }));
      box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => {
        const [f, t] = b.dataset.open.split('|');
        setRange(f, t);
        ctx.navigate('production', { batch: b.dataset.batch });
      }));
      if (admin && batches.length) {
        wireBulk(box, hsel, [{ id: 'del', label: 'Seçili yüklemeleri sil', icon: 'trash', danger: true }], async (a, ids) => {
          const cnt = batches.filter((b) => ids.includes(b.id)).reduce((s2, b) => s2 + b.orderCount, 0);
          if (!(await confirmDialog(`${ids.length} yükleme ve içindeki ${n(cnt)} sipariş silinsin mi? Bu işlem geri alınamaz.`, { danger: true, ok: 'Sil' }))) return false;
          const r = await api.post('batches/delete', { ids });
          invalidateOrders();
          toast(`${n(r.removed)} sipariş silindi`);
          loadHistory();
        });
      }
    } catch (e) { mount($('#history'), html`<div class="card-b unm">${e.message}</div>`); }
  }
  loadHistory();
  // Karma Ayıklama'dan "siteye kaydet" ile gelen dosyalar: normal yükleme gibi işlenir (mükerrer kontrolü dahil)
  const handed = takeHandOff();
  if (handed && handed.length) handle(handed);
}
