// Depo Stok Kontrol / Ürün Envanter Kontrol: Google tablosunu linkten (yalnızca okuyarak) raporlar.
// Tablo Excel (.xlsx) olarak indirilip tüm sekmeleri okunur; olmazsa sekme sekme CSV. Tabloya hiçbir şey yazılmaz.
import { html, mount, icon, n, toast, trDate, trDateTime, emptyState, addDays, today, modal, collator } from './ui.js';
import { api, state, can } from './api.js';
import { parseCsv } from '../shared/csv.js';
import { parseTab, summarize, byPeriod, itemKey, FIELD_LABEL } from '../shared/inventory.js';
import { fold } from '../shared/text.js';

const TITLES = { depo: 'Depo Stok Kontrol', envanter: 'Ürün Envanter Kontrol' };
const VIEWS = [
  ['moves', 'Hareketler', 'history'], ['stock', 'Stok', 'archive'], ['items', 'Ürün bazında', 'box'], ['sources', 'Firmalar', 'store'],
  ['time', 'Zaman', 'calendar'], ['raw', 'Tablo görünümü', 'sheet'],
];
const PAGE_SIZE = 200;

export function inventoryPage(kind) {
  return async function page(ctx) {
    const cfgEditor = can('admin');
    let readAt = '', staleWarn = '';
    let cfg = null, tabs = [], loadErr = [], loadedAt = null, method = '', sheetNames = [], hiddenCount = 0;
    let view = ctx.params.view || 'moves';
    // Varsayılan filtre: son 7 gün (bugün dahil, en yeni en üstte); tablo yine de tamamen okunur
    const f = { q: ctx.params.q || '', from: ctx.params.from || (ctx.params.q || ctx.params.brand || ctx.params.category ? '' : addDays(today(), -6)), to: ctx.params.to || (ctx.params.q || ctx.params.brand || ctx.params.category ? '' : today()), type: '', brand: ctx.params.brand || '', category: ctx.params.category || '', source: '', tab: '' };
    let filtersOpen = false;
    let sort = { key: 'date', dir: -1 }, shown = PAGE_SIZE, timeUnit = 'month', rawTab = 0, rawQ = '';

    ctx.setSub(kind === 'depo' ? 'Depo tablosundaki giriş/çıkışlar ve anlık stok · tablo yalnızca okunur' : 'Envanter tablosundaki ürün girişleri/çıkışları ve anlık stok · tablo yalnızca okunur');
    mount(ctx.actions, html`<button class="btn sm" id="ivRefresh">${icon('refresh')}Yenile</button><button class="btn sm" id="ivExcel">${icon('download')}Excel</button>${cfgEditor ? html`<button class="btn sm ghost" id="ivCfg">${icon('settings')}Tablo ayarı</button>` : ''}`);
    mount(ctx.el, html`<div class="stack"><div id="ivHead"></div><div id="ivFilters"></div><div id="ivKpis"></div>
      <div class="card"><div class="tabs" id="ivTabs">${VIEWS.map(([v, l, ic]) => html`<button data-v="${v}">${icon(ic)} ${l}</button>`)}</div><div id="ivBody"></div></div></div>`);
    const $ = (s) => ctx.el.querySelector(s);
    // Her çizimde kabı yenile: önceki çizimin olay dinleyicileri birikmesin
    const fresh = (sel) => { const old = $(sel); const el = old.cloneNode(false); old.replaceWith(el); return el; };
    $('#ivTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; view = b.dataset.v; shown = PAGE_SIZE; drawBody(); });
    ctx.actions.querySelector('#ivRefresh').addEventListener('click', () => load(true));
    ctx.actions.querySelector('#ivExcel').addEventListener('click', exportExcel);
    if (cfgEditor) ctx.actions.querySelector('#ivCfg').addEventListener('click', editConfig);

    // ------------------------------------------------------------ veri
    const catalog = new Map();
    for (const p of state.config.products) if (p.sku) catalog.set(String(p.sku).trim().toUpperCase(), p);
    const enrich = (m) => {
      const p = m.sku ? catalog.get(String(m.sku).trim().toUpperCase()) : null;
      if (!p) return m;
      return { ...m, name: m.name || p.name, brand: m.brand || p.brand || '', category: m.category || p.category || '' };
    };
    const tabLabel = (t) => t.name || (cfg && cfg.found || []).find((x) => x.gid === t.gid)?.name || `Sayfa (gid ${t.gid})`;

    /** 1) Tablonun tamamı: sunucu .xlsx'i açar, yalnızca dolu hücreleri gönderir (tüm sayfalar, adlarıyla) */
    async function loadXlsx(force) {
      const r = await api.get(`inv/${kind}/sheets${force ? '?force=1' : ''}`);
      sheetNames = r.sheets.map((w) => w.name);
      readAt = r.at || ''; staleWarn = r.stale ? r.warn || 'Google şu an yanıt vermedi' : '';
      const want = (cfg.tabs || []).map((t) => t.name).filter(Boolean);
      const out = [];
      hiddenCount = 0;
      for (const ws of r.sheets) {
        if (want.length ? !want.includes(ws.name) : ws.hidden) { if (!want.length) hiddenCount++; continue; }
        out.push({ t: { name: ws.name }, p: parseTab(ws.name, ws.rows) });
      }
      return out;
    }
    /** Okunan sayfaları birbirine bağla: katalog sayfasından SKU/marka/kategori, başka sayfanın kopyası olan hareket sayfalarını tekrar sayma */
    function linkTabs(list) {
      const byName = new Map(), bySku = new Map();
      const put = (x) => {
        if (!x.name) return;
        const k = fold(x.name).replace(/\s+/g, ' ').trim();
        const cur = byName.get(k) || {};
        byName.set(k, { sku: cur.sku || x.sku || '', brand: cur.brand || x.brand || '', category: cur.category || x.category || '' });
        if (x.sku) { const s2 = String(x.sku).trim().toUpperCase(); const c2 = bySku.get(s2) || {}; bySku.set(s2, { name: c2.name || x.name, brand: c2.brand || x.brand || '', category: c2.category || x.category || '' }); }
      };
      // Katalog: SKU + ürün adı olan ama miktar sütunu olmayan sayfalar (ör. ürün listesi)
      for (const x of list) if (x.p.kind === 'table' && x.p.cols.sku != null && x.p.cols.name != null) {
        const C = x.p.cols, g = (r, f) => (C[f] == null ? '' : String(r[C[f]] ?? '').trim());
        for (let i = x.p.headerRow + 1; i < x.p.rows.length; i++) { const r = x.p.rows[i]; if (g(r, 'sku') && g(r, 'name')) put({ sku: g(r, 'sku'), name: g(r, 'name'), brand: g(r, 'brand'), category: g(r, 'category') }); }
        x.catalog = true;
      }
      for (const x of list) for (const m of x.p.moves) put(m);
      const fill = (m) => {
        const k = m.name ? fold(m.name).replace(/\s+/g, ' ').trim() : '';
        const a = k ? byName.get(k) : null;
        const sku = m.sku || (a && a.sku) || '';
        const b = sku ? bySku.get(String(sku).trim().toUpperCase()) : null;
        return enrich({ ...m, sku, name: m.name || (b && b.name) || '', brand: m.brand || (a && a.brand) || (b && b.brand) || '', category: m.category || (a && a.category) || (b && b.category) || '' });
      };
      for (const x of list) { x.p.moves = x.p.moves.map(fill); x.p.balances = x.p.balances.map(fill); }
      // Kopya hareket sayfası: tüm satırları daha büyük başka bir sayfada da varsa toplamlara katılmaz
      const key = (m) => `${m.date}|${itemKey(m)}|${m.in}|${m.out}`;
      const sets = new Map(list.map((x) => [x, new Set(x.p.moves.map(key))]));
      for (const x of list) {
        if (!x.p.moves.length) continue;
        const host = list.find((y) => y !== x && !y.dupOf && y.p.moves.length >= x.p.moves.length && x.p.moves.every((m) => sets.get(y).has(key(m))));
        if (host) x.dupOf = host.t.name;
      }
      return list;
    }
    /** 2) Yedek: sekme başına CSV (sekme adı ya da gid ile) */
    async function loadCsv() {
      const list = (cfg.tabs && cfg.tabs.length ? cfg.tabs : cfg.found && cfg.found.length ? cfg.found.slice(0, 15) : cfg.fallback || []).map((t) => ({ ...t, name: tabLabel(t) }));
      const out = [], errs = [];
      let i = 0;
      const worker = async () => {
        while (i < list.length) {
          const t = list[i++];
          try {
            const q = t.gid ? `gid=${t.gid}&name=${encodeURIComponent(t.name)}` : `name=${encodeURIComponent(t.name)}`;
            const r = await api.get(`inv/${kind}/tab?${q}`);
            out.push({ t, p: parseTab(t.name, parseCsv(r.csv, ',')) });
          } catch (e) { errs.push(`${t.name}: ${e.message}`); }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      return { out: list.map((t) => out.find((x) => x.t === t)).filter(Boolean), errs };
    }
    async function load(force) {
      mount($('#ivHead'), html`<div class="loading"><div class="spin"></div><span>Tablo okunuyor…</span></div>`);
      try { cfg = await api.get(`inv/${kind}/config`); } catch (e) { return mount($('#ivHead'), html`<div class="callout err">${icon('alert')}<div class="c"><b>Okunamadı</b>${e.message}</div></div>`); }
      loadErr = []; tabs = []; method = ''; readAt = ''; staleWarn = '';
      if (cfg.id) {
        try { tabs = await loadXlsx(force); method = 'xlsx'; } catch (e) { loadErr.push(`Tablo Excel olarak indirilemedi: ${e.message}`); }
        if (method !== 'xlsx') {
          const r = await loadCsv();
          if (r.out.length) { tabs = r.out; method = 'csv'; loadErr = r.errs; } else loadErr.push(...r.errs);
        }
      }
      tabs = linkTabs(tabs);
      loadedAt = readAt || new Date().toISOString();
      if (force) toast(tabs.length ? 'Tablo yeniden okundu' : 'Tablo okunamadı', tabs.length ? 'ok' : 'err');
      drawAll();
    }

    const allMoves = () => tabs.filter((x) => !x.dupOf).flatMap((x) => x.p.moves);
    function filtered() {
      const words = fold(f.q).split(' ').filter(Boolean);
      return allMoves().filter((m) => {
        if (f.from && (!m.date || m.date < f.from)) return false;
        if (f.to && (!m.date || m.date > f.to)) return false;
        if (f.type === 'in' && !m.in) return false;
        if (f.type === 'out' && !m.out) return false;
        if (f.brand && m.brand !== f.brand) return false;
        if (f.category && m.category !== f.category) return false;
        if (f.source && (m.from || m.to) !== f.source && m.from !== f.source && m.to !== f.source) return false;
        if (f.tab && m.tab !== f.tab) return false;
        if (words.length) {
          const hay = fold(`${m.sku} ${m.name} ${m.brand} ${m.category} ${m.from} ${m.to} ${m.doc} ${m.note} ${m.type} ${m.who}`);
          if (!words.every((w) => hay.includes(w))) return false;
        }
        return true;
      });
    }
    const uniq = (arr) => [...new Set(arr.filter(Boolean))].sort(collator.compare);

    // ------------------------------------------------------------ çizim
    function drawAll() { drawHead(); drawFilters(); drawKpisAndBody(); }
    function drawKpisAndBody() { drawKpis(); drawBody(); }

    function drawHead() {
      const kinds = tabs.map((x) => `${x.t.name} (${x.dupOf ? `${x.dupOf} sayfasının kopyası, tekrar sayılmadı` : x.catalog ? 'ürün listesi' : x.p.kind === 'moves' ? `${n(x.p.moves.length)} hareket` : x.p.kind === 'balance' ? `${n(x.p.balances.length)} ürün stoğu` : 'yalnızca tablo görünümü'})`);
      const sheetUrl = cfg.id ? `https://docs.google.com/spreadsheets/d/${cfg.id}/edit` : '';
      mount($('#ivHead'), html`<div class="stack" style="gap:8px">
        ${!cfg.id ? html`<div class="callout warn">${icon('alert')}<div class="c"><b>Tablo bağlı değil</b>${cfgEditor ? '“Tablo ayarı”ndan tablonun linkini girin.' : 'Yöneticinin “Tablo ayarı”ndan tablonun linkini girmesi gerekiyor.'}</div></div>` : ''}
        ${cfg.id && !tabs.length ? html`<div class="callout err">${icon('alert')}<div class="c"><b>Tablo okunamadı</b>${loadErr.join(' · ') || 'Tabloda okunacak sayfa yok.'}<div class="small" style="margin-top:6px">Kontrol edin: tablo Google E-Tablolar dosyası mı (.xlsx yüklenmişse “Dosya → Google E-Tablolar olarak kaydet”), paylaşım “Bağlantıya sahip olan herkes → Görüntüleyen” mi${kind === 'depo' ? ', Tablo ayarındaki bağlantı doğru mu' : ', Sipariş Stok Kontrol’deki bağlantı doğru mu'}.</div></div></div>` : ''}
        ${staleWarn ? html`<div class="callout warn">${icon('alert')}<div class="c"><b>Son okuma gösteriliyor (${trDateTime(readAt)})</b>Tablo şu an yeniden okunamadı: ${staleWarn}. Biraz sonra “Yenile”ye basın.</div></div>` : ''}
        ${tabs.length && loadErr.length ? html`<div class="callout warn">${icon('alert')}<div class="c"><b>Bazı sayfalar okunamadı</b>${loadErr.join(' · ')}</div></div>` : ''}
        ${tabs.length && !tabs.some((x) => x.p.kind !== 'table') ? html`<div class="callout info">${icon('info')}<div class="c"><b>Tablo okundu ama giriş/çıkış ya da stok sütunları tanınmadı</b>Sayfalar “Tablo görünümü” sekmesinde olduğu gibi görünür. Başlık satırında Tarih, Ürün/SKU, Giriş/Çıkış/Miktar, Kalan gibi sütun adları olmalı.</div></div>` : ''}
        ${tabs.length ? html`<details class="iv-info muted small"><summary>${icon('sheet')} ${n(tabs.length)} sayfa okundu · ${loadedAt ? trDateTime(loadedAt) : ''}${method === 'csv' ? ' · sekme sekme' : ''} <span class="xs">(ayrıntı)</span></summary>
          <div class="stack" style="gap:4px;margin-top:6px">${kinds.map((k) => html`<div>• ${k}</div>`)}${hiddenCount ? html`<div>• ${hiddenCount} gizli sayfa atlandı</div>` : ''}${tabs.some((x) => x.p.kind === 'table' && !x.catalog) ? html`<div class="xs">Hareket ya da stok sütunları tanınmayan sayfalar yalnızca “Tablo görünümü”nde gösterilir.</div>` : ''}${sheetUrl ? html`<a href="${sheetUrl}" target="_blank" rel="noopener noreferrer">Tabloyu Google’da aç</a>` : ''}</div></details>` : ''}
      </div>`);
    }

    function drawFilters() {
      const ms = allMoves();
      const brands = uniq(ms.map((m) => m.brand)), cats = uniq(ms.map((m) => m.category));
      const sources = uniq(ms.flatMap((m) => [m.from, m.to]));
      const tabNames = uniq(ms.map((m) => m.tab));
      const sel = (id, label, opts, val) => html`<label class="f">${label}<select class="input sm" data-f="${id}"><option value="">Tümü</option>${opts.map((o) => html`<option value="${o}" ${o === val ? 'selected' : ''}>${o}</option>`)}</select></label>`;
      const extra = [f.type, f.brand, f.category, f.source, f.tab].filter(Boolean).length + (activePreset() === null ? 1 : 0);
      mount(fresh('#ivFilters'), html`<div class="card iv-filters ${filtersOpen ? 'open' : ''}"><div class="card-b stack" style="gap:10px">
        <div class="row wrap" style="gap:10px;align-items:flex-end">
          <label class="f" style="flex:1 1 240px">Ara<div class="search">${icon('search')}<input class="input sm" type="search" data-f="q" placeholder="Ürün, SKU, açıklama, firma…" value="${f.q}"></div></label>
          <div class="f iv-presets"><span class="hide-m">Hızlı</span><div class="chips">${[['bugun', 'Bugün'], ['7g', 'Son 7 gün'], ['30g', 'Son 30 gün'], ['ay', 'Bu ay'], ['gay', 'Geçen ay'], ['yil', 'Bu yıl'], ['', 'Tümü']].map(([k, l]) => html`<button class="btn sm ${activePreset() === k ? 'primary' : 'ghost'}" data-p="${k}">${l}</button>`)}</div></div>
          <button class="btn sm show-m" id="fMore">${icon('filter')}Filtreler${extra ? ` (${extra})` : ''}</button>
        </div>
        <div class="row wrap iv-more" style="gap:10px;align-items:flex-end">
          <label class="f">Başlangıç<input class="input sm" type="date" data-f="from" value="${f.from}"></label>
          <label class="f">Bitiş<input class="input sm" type="date" data-f="to" value="${f.to}"></label>
          <label class="f">Yön<select class="input sm" data-f="type"><option value="">Giriş + Çıkış</option><option value="in" ${f.type === 'in' ? 'selected' : ''}>Yalnız giriş</option><option value="out" ${f.type === 'out' ? 'selected' : ''}>Yalnız çıkış</option></select></label>
          ${brands.length ? sel('brand', 'Marka', brands, f.brand) : ''}
          ${cats.length ? sel('category', 'Kategori', cats, f.category) : ''}
          ${sources.length ? sel('source', 'Firma', sources, f.source) : ''}
          ${tabNames.length > 1 ? sel('tab', 'Sayfa', tabNames, f.tab) : ''}
          <button class="btn sm ghost" id="fClear">${icon('x')}Temizle</button>
        </div>
      </div></div>`);
      const box = $('#ivFilters');
      let timer = null;
      box.addEventListener('input', (e) => {
        const k = e.target.dataset.f;
        if (!k) return;
        f[k] = e.target.value;
        shown = PAGE_SIZE;
        clearTimeout(timer);
        timer = setTimeout(drawKpisAndBody, k === 'q' ? 200 : 0);
      });
      box.addEventListener('click', (e) => {
        const b = e.target.closest('[data-p]');
        if (b) {
          const t = today(), k = b.dataset.p, d = new Date(t + 'T12:00:00');
          const ymdL = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
          if (k === 'bugun') { f.from = t; f.to = t; }
          else if (k === '7g') { f.from = addDays(t, -6); f.to = t; }
          else if (k === '30g') { f.from = addDays(t, -29); f.to = t; }
          else if (k === 'ay') { f.from = t.slice(0, 8) + '01'; f.to = t; }
          else if (k === 'gay') { const a = new Date(d.getFullYear(), d.getMonth() - 1, 1), z = new Date(d.getFullYear(), d.getMonth(), 0); f.from = ymdL(a); f.to = ymdL(z); }
          else if (k === 'yil') { f.from = t.slice(0, 4) + '-01-01'; f.to = t; }
          else { f.from = ''; f.to = ''; }
          box.querySelector('[data-f="from"]').value = f.from; box.querySelector('[data-f="to"]').value = f.to;
          box.querySelectorAll('[data-p]').forEach((x) => { x.classList.toggle('primary', x === b); x.classList.toggle('ghost', x !== b); });
          b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          shown = PAGE_SIZE; drawKpisAndBody();
        }
        if (e.target.closest('#fMore')) { filtersOpen = !filtersOpen; box.querySelector('.iv-filters').classList.toggle('open', filtersOpen); return; }
        if (e.target.closest('#fClear')) { Object.keys(f).forEach((k) => { f[k] = ''; }); f.from = addDays(today(), -6); f.to = today(); drawFilters(); drawKpisAndBody(); }
      });
    }

    function drawKpis() {
      const ms = filtered();
      const tin = ms.reduce((a, m) => a + m.in, 0), tout = ms.reduce((a, m) => a + m.out, 0);
      const items = new Set(ms.map(itemKey)).size;
      const srcs = new Set(ms.filter((m) => m.in && m.from).map((m) => m.from)).size;
      const dates = ms.map((m) => m.date).filter(Boolean).sort();
      mount($('#ivKpis'), html`<div class="kpis">
        <div class="kpi"><div class="l">${icon('download')}Toplam giriş</div><div class="v" style="color:var(--ok)">${n(tin)}</div><div class="s">${n(ms.filter((m) => m.in).length)} hareket</div></div>
        <div class="kpi"><div class="l">${icon('upload')}Toplam çıkış</div><div class="v" style="color:var(--danger)">${n(tout)}</div><div class="s">${n(ms.filter((m) => m.out).length)} hareket</div></div>
        <div class="kpi"><div class="l">Net</div><div class="v">${tin - tout > 0 ? '+' : ''}${n(tin - tout)}</div><div class="s">giriş − çıkış</div></div>
        <div class="kpi"><div class="l">${icon('box')}Ürün</div><div class="v">${n(items)}</div><div class="s">${srcs ? `${n(srcs)} farklı firma` : 'filtreye göre'}</div></div>
        <div class="kpi hide-m"><div class="l">${icon('calendar')}Tarih aralığı</div><div class="v" style="font-size:1.05rem">${dates.length ? `${trDate(dates[0])} – ${trDate(dates[dates.length - 1])}` : '—'}</div><div class="s">${n(ms.length)} kayıt (filtreye göre)</div></div>
      </div>`);
    }

    function drawBody() {
      // Firmalar sekmesi yalnızca tabloda firma (nereden/nereye/tedarikçi) bilgisi varsa görünür
      const firms = hasFirms();
      if (view === 'sources' && !firms) view = 'moves';
      $('#ivTabs').querySelectorAll('[data-v]').forEach((b) => { b.classList.toggle('on', b.dataset.v === view); if (b.dataset.v === 'sources') b.classList.toggle('hidden', !firms); });
      const fn = { moves: drawMoves, items: drawItems, sources: drawSources, time: drawTime, stock: drawStock, raw: drawRaw }[view] || drawMoves;
      fn();
    }

    const th = (key, label, cls = '') => html`<th class="${cls} sortable" data-sort="${key}" style="cursor:pointer;white-space:nowrap">${label}${sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    const sorter = (rows) => {
      const k = sort.key, d = sort.dir;
      return rows.slice().sort((a, b) => {
        const x = a[k], y = b[k];
        const c = typeof x === 'number' || typeof y === 'number' ? (x || 0) - (y || 0) : collator.compare(String(x || ''), String(y || ''));
        // Eşitlikte tablodaki sıra: aynı gün içinde en son girilen satır en üstte
        return (c || (k === 'date' ? (a.row || 0) - (b.row || 0) : 0)) * d;
      });
    };
    const wireSort = (el, redraw) => el.addEventListener('click', (e) => {
      const t = e.target.closest('[data-sort]');
      if (!t) return;
      const k = t.dataset.sort;
      sort = sort.key === k ? { key: k, dir: -sort.dir } : { key: k, dir: typeof filtered()[0]?.[k] === 'number' ? -1 : 1 };
      redraw();
    });
    const more = (total) => (total > shown ? html`<div class="row" style="justify-content:center;padding:12px"><button class="btn sm" id="more">${n(total - shown)} kayıt daha göster</button></div>` : '');
    const wireMore = (redraw) => { const b = $('#more'); if (b) b.addEventListener('click', () => { shown += PAGE_SIZE * 2; redraw(); }); };
    const itemLink = (m) => html`<a href="#" data-item="${itemKey(m)}"><b>${m.name || m.sku}</b></a>`;
    const wireItems = (el) => el.addEventListener('click', (e) => { const a = e.target.closest('[data-item]'); if (!a) return; e.preventDefault(); openItem(a.dataset.item); });

    function drawMoves() {
      const rows = sorter(filtered());
      // Tabloda hiç dolu olmayan sütunlar gösterilmez
      const all = allMoves();
      const has = (k) => all.some((m) => m[k]);
      const show = { sku: has('sku'), from: has('from'), to: has('to'), doc: has('doc'), note: has('note') || all.some((m) => m.type && !/^(giris|cikis)$/.test(fold(m.type))), who: has('who') };
      const cols = 5 + Object.values(show).filter(Boolean).length;
      const body = fresh('#ivBody');
      mount(body, html`<div class="tw" style="max-height:65vh"><table class="t mc"><thead><tr>${th('date', 'Tarih')}${th('name', 'Ürün')}${show.sku ? th('sku', 'SKU') : ''}${th('in', 'Giriş', 'num')}${th('out', 'Çıkış', 'num')}${show.from ? th('from', 'Nereden') : ''}${show.to ? th('to', 'Nereye') : ''}${show.doc ? th('doc', 'Belge') : ''}${show.note ? th('note', 'Açıklama') : ''}${show.who ? th('who', 'Kaydeden') : ''}${th('tab', 'Sayfa')}</tr></thead><tbody>
        ${rows.length ? rows.slice(0, shown).map((m) => html`<tr><td class="nowrap mc-top">${m.date ? trDate(m.date) : html`<span class="muted">tarih yok</span>`}</td><td class="mc-main">${itemLink(m)}<div class="muted xs">${[m.brand, m.category].filter(Boolean).join(' · ')}</div></td>${show.sku ? html`<td class="small muted" data-l="SKU">${m.sku}</td>` : ''}
          <td class="num mc-qty">${m.in ? html`<b style="color:var(--ok)">+${n(m.in)}</b>` : ''}</td><td class="num mc-qty">${m.out ? html`<b style="color:var(--danger)">−${n(m.out)}</b>` : ''}</td>
          ${show.from ? html`<td class="small" data-l="Nereden">${m.from}</td>` : ''}${show.to ? html`<td class="small" data-l="Nereye">${m.to}</td>` : ''}${show.doc ? html`<td class="small" data-l="Belge">${m.doc}</td>` : ''}${show.note ? html`<td class="small" style="max-width:280px" data-l="Açıklama">${m.note}${m.type && !/^(giris|cikis)$/.test(fold(m.type)) ? html` <span class="badge">${m.type}</span>` : ''}</td>` : ''}${show.who ? html`<td class="small" data-l="Kaydeden">${m.who}</td>` : ''}
          <td class="small mc-tab"><span class="muted">${m.tab}${m.row ? ' #' + m.row : ''}</span></td></tr>`)
        : html`<tr><td colspan="${cols}">${emptyState('history', 'Hareket yok', all.length ? 'Filtreleri değiştirmeyi deneyin.' : 'Tabloda tarihli giriş/çıkış satırı bulunamadı; “Stok” ve “Tablo görünümü” sekmelerine bakın.')}</td></tr>`}
      </tbody></table></div>${more(rows.length)}`);
      wireSort(body, drawMoves); wireItems(body); wireMore(drawMoves);
    }

    function stockMap() {
      // Tablodaki "kalan" sayfaları + hareketlerden hesaplanan net (filtre tarihlerinden bağımsız, tüm kayıtlar)
      const map = new Map();
      for (const x of tabs) if (!x.dupOf) for (const b of x.p.balances) {
        const k = itemKey(b);
        const cur = map.get(k) || { key: k, sku: b.sku, name: b.name, brand: b.brand, category: b.category, sheetBal: null, sheetIn: null, sheetOut: null, tab: x.t.name };
        if (b.balance != null) cur.sheetBal = (cur.sheetBal || 0) + b.balance;
        if (b.in != null) cur.sheetIn = (cur.sheetIn || 0) + b.in;
        if (b.out != null) cur.sheetOut = (cur.sheetOut || 0) + b.out;
        map.set(k, cur);
      }
      for (const s of summarize(allMoves())) {
        const cur = map.get(s.key) || { key: s.key, sku: s.sku, name: s.name, brand: s.brand, category: s.category, sheetBal: null };
        Object.assign(cur, { in: s.in, out: s.out, net: s.in - s.out, last: s.last, lastIn: s.lastIn });
        cur.name = cur.name || s.name; cur.brand = cur.brand || s.brand; cur.category = cur.category || s.category;
        map.set(s.key, cur);
      }
      return [...map.values()];
    }

    const activePreset = () => (!f.from && !f.to ? '' : f.from === today() && f.to === today() ? 'bugun' : f.from === addDays(today(), -6) && f.to === today() ? '7g' : f.from === addDays(today(), -29) && f.to === today() ? '30g' : null);
    function drawItems() {
      const firms = hasFirms();
      const rows = sorter(summarize(filtered()).map((x) => ({ ...x, net: x.in - x.out, src: [...x.sources.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k).join(', ') })));
      const body = fresh('#ivBody');
      mount(body, html`<div class="card-b muted xs" style="padding-bottom:0">Seçili tarih aralığında her üründen toplam ne kadar girdi, ne kadar çıktı, kaç hareket oldu ve son giriş/çıkış ne zamandı. Hareketler tek tek satır satırken, burada ürün başına tek satırda toplanır. Anlık stok için “Stok” sekmesine bakın.</div><div class="tw" style="max-height:65vh"><table class="t mc"><thead><tr>${th('name', 'Ürün')}${th('sku', 'SKU')}${th('brand', 'Marka')}${th('category', 'Kategori')}${th('in', 'Giriş', 'num')}${th('out', 'Çıkış', 'num')}${th('net', 'Net', 'num')}${th('count', 'Hareket', 'num')}${th('lastIn', 'Son giriş')}${th('lastOut', 'Son çıkış')}${firms ? th('src', 'Firma') : ''}</tr></thead><tbody>
        ${rows.length ? rows.slice(0, shown).map((x) => html`<tr><td class="mc-main">${itemLink(x)}</td><td class="small muted" data-l="SKU">${x.sku}</td><td class="small" data-l="Marka">${x.brand}</td><td class="small" data-l="Kategori">${x.category}</td><td class="num" style="color:var(--ok)" data-l="Giriş">${n(x.in)}</td><td class="num" style="color:var(--danger)" data-l="Çıkış">${n(x.out)}</td><td class="num big" data-l="Net">${n(x.net)}</td><td class="num" data-l="Hareket">${n(x.count)}</td><td class="nowrap small" data-l="Son giriş">${x.lastIn ? trDate(x.lastIn) : '—'}</td><td class="nowrap small" data-l="Son çıkış">${x.lastOut ? trDate(x.lastOut) : '—'}</td>${firms ? html`<td class="small" style="max-width:260px" data-l="Firma">${x.src}</td>` : ''}</tr>`)
        : html`<tr><td colspan="11">${emptyState('box', 'Ürün yok', '')}</td></tr>`}
      </tbody></table></div>${more(rows.length)}`);
      wireSort(body, drawItems); wireItems(body); wireMore(drawItems);
    }

    const hasFirms = () => allMoves().some((m) => m.from || m.to);
    /** Firma başına: gelen (giriş) ve giden (çıkış) miktarlar, ilk/son tarih, ürünler */
    function firmRows(ms) {
      const map = new Map();
      for (const m of ms) {
        for (const [name, q, dir] of [[m.from, m.in, 'in'], [m.to, m.out, 'out']]) {
          if (!name || !q) continue;
          let x = map.get(name);
          if (!x) { x = { name, in: 0, out: 0, count: 0, first: '', last: '', items: new Map() }; map.set(name, x); }
          x[dir] += q; x.count++;
          if (m.date) { if (!x.first || m.date < x.first) x.first = m.date; if (!x.last || m.date > x.last) x.last = m.date; }
          const nm = m.name || m.sku;
          x.items.set(nm, (x.items.get(nm) || 0) + q);
        }
      }
      return [...map.values()];
    }
    function drawSources() {
      const rows = sorter(firmRows(filtered()).map((x) => ({ ...x, total: x.in + x.out })));
      const body = fresh('#ivBody');
      mount(body, html`<div class="tw" style="max-height:65vh"><table class="t"><thead><tr>${th('name', 'Firma')}${th('in', 'Gelen (giriş)', 'num')}${th('out', 'Giden (çıkış)', 'num')}${th('count', 'Hareket', 'num')}${th('first', 'İlk')}${th('last', 'Son')}<th>Ürünler</th></tr></thead><tbody>
        ${rows.length ? rows.map((x) => html`<tr><td><a href="#" data-src="${x.name}"><b>${x.name}</b></a></td><td class="num" style="color:var(--ok)">${x.in ? n(x.in) : ''}</td><td class="num" style="color:var(--danger)">${x.out ? n(x.out) : ''}</td><td class="num">${n(x.count)}</td><td class="nowrap small">${x.first ? trDate(x.first) : '—'}</td><td class="nowrap small">${x.last ? trDate(x.last) : '—'}</td>
          <td class="small">${[...x.items.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} (${n(v)})`).join(' · ')}${x.items.size > 5 ? ` · +${x.items.size - 5} ürün` : ''}</td></tr>`)
        : html`<tr><td colspan="7">${emptyState('store', 'Bu filtrede firma yok', '')}</td></tr>`}
      </tbody></table></div>`);
      wireSort(body, drawSources);
      body.addEventListener('click', (e) => { const a = e.target.closest('[data-src]'); if (!a) return; e.preventDefault(); f.source = a.dataset.src; view = 'moves'; drawFilters(); drawKpisAndBody(); });
    }

    function drawTime() {
      const rows = byPeriod(filtered(), timeUnit);
      const max = Math.max(1, ...rows.map((r) => Math.max(r.in, r.out)));
      const label = (k) => (timeUnit === 'month' ? `${['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'][+k.slice(5, 7) - 1]} ${k.slice(0, 4)}` : timeUnit === 'week' ? `${trDate(k)} haftası` : trDate(k, true));
      const body = fresh('#ivBody');
      mount(body, html`<div class="card-b stack">
        <div class="row" style="gap:6px">${[['day', 'Günlük'], ['week', 'Haftalık'], ['month', 'Aylık']].map(([u, l]) => html`<button class="btn sm ${u === timeUnit ? 'primary' : ''}" data-u="${u}">${l}</button>`)}<span class="muted xs" style="margin-left:8px"><span style="color:var(--ok)">■</span> giriş <span style="color:var(--danger)">■</span> çıkış</span></div>
        <div class="tw" style="max-height:62vh"><table class="t"><thead><tr><th>Dönem</th><th style="width:45%">Grafik</th><th class="num">Giriş</th><th class="num">Çıkış</th><th class="num">Net</th><th class="num">Hareket</th></tr></thead><tbody>
          ${rows.length ? rows.slice().reverse().map((r) => html`<tr><td class="nowrap">${label(r.key)}</td><td><div style="display:grid;gap:2px"><div style="height:8px;border-radius:4px;background:var(--ok);width:${(r.in / max) * 100}%"></div><div style="height:8px;border-radius:4px;background:var(--danger);width:${(r.out / max) * 100}%"></div></div></td><td class="num">${n(r.in)}</td><td class="num">${n(r.out)}</td><td class="num big">${n(r.in - r.out)}</td><td class="num">${n(r.count)}</td></tr>`)
          : html`<tr><td colspan="6">${emptyState('calendar', 'Tarihli hareket yok', '')}</td></tr>`}
        </tbody></table></div></div>`);
      body.querySelectorAll('[data-u]').forEach((b) => b.addEventListener('click', () => { timeUnit = b.dataset.u; drawTime(); }));
    }

    function drawStock() {
      const words = fold(f.q).split(' ').filter(Boolean);
      const rows = sorter(stockMap().filter((x) => (!f.brand || x.brand === f.brand) && (!f.category || x.category === f.category) && (!words.length || words.every((w) => fold(`${x.sku} ${x.name} ${x.brand} ${x.category}`).includes(w)))));
      const hasSheet = rows.some((x) => x.sheetBal != null);
      const body = fresh('#ivBody');
      mount(body, html`<div class="card-b muted xs" style="padding-bottom:0">Anlık stok: tarih filtresi uygulanmaz. ${hasSheet ? '“Anlık stok”, tablonun stok/kalan sütunundan okunur; giriş/çıkış tablodaki hareketlerin toplamıdır.' : 'Tabloda stok/kalan sütunu yok; anlık stok = tablodaki toplam giriş − çıkış.'}</div>
        <div class="tw" style="max-height:65vh"><table class="t mc"><thead><tr>${th('name', 'Ürün')}${th('sku', 'SKU')}${th('brand', 'Marka')}${th('category', 'Kategori')}${hasSheet ? th('sheetBal', 'Anlık stok', 'num') : ''}${th('in', 'Giriş', 'num')}${th('out', 'Çıkış', 'num')}${th('net', hasSheet ? 'Hareket neti' : 'Anlık stok', 'num')}${th('last', 'Son hareket')}</tr></thead><tbody>
          ${rows.length ? rows.slice(0, shown).map((x) => html`<tr><td class="mc-main">${itemLink(x)}<div class="muted xs show-m">${[x.sku, x.brand, x.category].filter(Boolean).join(' · ')}</div></td><td class="small muted hide-m">${x.sku}</td><td class="small hide-m">${x.brand}</td><td class="small hide-m">${x.category}</td>${hasSheet ? html`<td class="num big mc-stock" data-l="Anlık stok">${x.sheetBal == null ? '—' : n(x.sheetBal)}</td>` : ''}<td class="num ${x.in == null ? 'hide-m' : ''}" data-l="Giriş">${x.in == null ? '—' : n(x.in)}</td><td class="num ${x.out == null ? 'hide-m' : ''}" data-l="Çıkış">${x.out == null ? '—' : n(x.out)}</td><td class="num ${hasSheet ? 'hide-m' : 'big mc-stock'}" data-l="${hasSheet ? 'Hareket neti' : 'Anlık stok'}">${x.net == null ? '—' : n(x.net)}</td><td class="nowrap small ${x.last ? '' : 'hide-m'}" data-l="Son hareket">${x.last ? trDate(x.last) : '—'}</td></tr>`)
          : html`<tr><td colspan="10">${emptyState('archive', 'Stok bilgisi yok', '')}</td></tr>`}
        </tbody></table></div>${more(rows.length)}`);
      wireSort(body, drawStock); wireItems(body); wireMore(drawStock);
    }

    function drawRaw() {
      const body = fresh('#ivBody');
      if (!tabs.length) return mount(body, html`<div class="card-b">${emptyState('sheet', 'Okunan sayfa yok', '')}</div>`);
      rawTab = Math.min(rawTab, tabs.length - 1);
      const p = tabs[rawTab].p;
      const words = fold(rawQ).split(' ').filter(Boolean);
      const h = Math.max(0, p.headerRow);
      const header = p.rows[h] || [];
      const width = Math.min(40, Math.max(header.length, ...p.rows.slice(0, 50).map((r) => r.length)));
      const data = p.rows.slice(h + 1).map((r, i) => ({ r, i: h + i + 2 })).filter(({ r }) => r.some((c) => String(c).trim()) && (!words.length || words.every((w) => fold(r.join(' ')).includes(w))));
      const fieldBy = Object.fromEntries(Object.entries(p.cols).map(([k, v]) => [v, k]));
      const colName = (i) => { let s = '', c = i + 1; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
      mount(body, html`<div class="card-b stack">
        <div class="row wrap" style="gap:8px"><select class="input sm" id="rawTab">${tabs.map((x, i) => html`<option value="${i}" ${i === rawTab ? 'selected' : ''}>${x.t.name}</option>`)}</select>
          <div class="search" style="width:260px">${icon('search')}<input class="input sm" id="rawQ" placeholder="Bu sayfada ara…" value="${rawQ}"></div><span class="muted small">${n(data.length)} satır · tanınan sütunlar: ${Object.keys(p.cols).map((k) => FIELD_LABEL[k]).join(', ') || 'yok'}</span></div>
        <div class="tw" style="max-height:62vh"><table class="t sheetlike"><thead><tr><th class="muted">#</th>${Array.from({ length: width }, (_, i) => html`<th title="${fieldBy[i] ? 'tanındı: ' + FIELD_LABEL[fieldBy[i]] : ''}"><span class="muted xs">${colName(i)}</span><div>${header[i] || ''}${fieldBy[i] ? html` <span class="badge ok">${FIELD_LABEL[fieldBy[i]]}</span>` : ''}</div></th>`)}</tr></thead><tbody>
          ${data.slice(0, shown).map(({ r, i }) => html`<tr><td class="muted xs">${i}</td>${Array.from({ length: width }, (_, k) => html`<td class="small nowrap ${typeof r[k] === 'number' ? 'num' : ''}">${typeof r[k] === 'number' ? r[k].toLocaleString('tr-TR', { maximumFractionDigits: 3 }) : r[k] || ''}</td>`)}</tr>`)}
        </tbody></table></div>${more(data.length)}</div>`);
      $('#rawTab').addEventListener('change', (e) => { rawTab = +e.target.value; shown = PAGE_SIZE; drawRaw(); });
      $('#rawQ').addEventListener('input', (e) => { rawQ = e.target.value; const pos = e.target.selectionStart; shown = PAGE_SIZE; drawRaw(); const i = $('#rawQ'); i.focus(); i.setSelectionRange(pos, pos); });
      wireMore(drawRaw);
    }

    // ------------------------------------------------------------ ürün detayı
    function openItem(key) {
      const ms = allMoves().filter((m) => itemKey(m) === key).sort((a, b) => (a.date < b.date ? 1 : -1));
      const s = summarize(ms)[0];
      const st = stockMap().find((x) => x.key === key);
      if (!s && !st) return;
      const x = s || st;
      const srcs = s ? [...s.sources.entries()].sort((a, b) => b[1] - a[1]) : [];
      const dests = s ? [...s.dests.entries()].sort((a, b) => b[1] - a[1]) : [];
      const months = byPeriod(ms, 'month').slice(-12);
      const max = Math.max(1, ...months.map((r) => Math.max(r.in, r.out)));
      modal({
        title: x.name || x.sku, size: 'lg',
        body: html`<div class="stack">
          <div class="muted small">${[x.sku, x.brand, x.category].filter(Boolean).join(' · ')}</div>
          <div class="kpis">
            <div class="kpi"><div class="l">Giriş</div><div class="v" style="color:var(--ok)">${n(s ? s.in : 0)}</div></div>
            <div class="kpi"><div class="l">Çıkış</div><div class="v" style="color:var(--danger)">${n(s ? s.out : 0)}</div></div>
            <div class="kpi"><div class="l">Net</div><div class="v">${n(s ? s.in - s.out : 0)}</div></div>
            ${st && st.sheetBal != null ? html`<div class="kpi"><div class="l">Anlık stok</div><div class="v">${n(st.sheetBal)}</div></div>` : ''}
          </div>
          <div class="muted small">İlk hareket: ${s && s.first ? trDate(s.first) : '—'} · Son giriş: ${s && s.lastIn ? trDate(s.lastIn) : '—'} · Son çıkış: ${s && s.lastOut ? trDate(s.lastOut) : '—'}</div>
          ${srcs.length ? html`<div><b class="small">Nereden geldi</b><div class="row wrap" style="gap:6px;margin-top:4px">${srcs.map(([k, v]) => html`<span class="badge">${k} · ${n(v)}</span>`)}</div></div>` : ''}
          ${dests.length ? html`<div><b class="small">Nereye gitti</b><div class="row wrap" style="gap:6px;margin-top:4px">${dests.map(([k, v]) => html`<span class="badge">${k} · ${n(v)}</span>`)}</div></div>` : ''}
          ${months.length ? html`<div><b class="small">Aylık (son 12 ay)</b>${months.map((r) => html`<div class="row" style="gap:8px;align-items:center;margin-top:3px"><span class="xs muted" style="width:70px">${r.key}</span><div style="flex:1;display:grid;gap:2px"><div style="height:6px;border-radius:3px;background:var(--ok);width:${(r.in / max) * 100}%"></div><div style="height:6px;border-radius:3px;background:var(--danger);width:${(r.out / max) * 100}%"></div></div><span class="xs" style="width:110px;text-align:right">+${n(r.in)} / −${n(r.out)}</span></div>`)}</div>` : ''}
          <div class="tw" style="max-height:40vh"><table class="t"><thead><tr><th>Tarih</th><th class="num">Giriş</th><th class="num">Çıkış</th><th>Nereden</th><th>Nereye</th><th>Belge</th><th>Açıklama</th><th>Kaynak</th></tr></thead><tbody>
            ${ms.map((m) => html`<tr><td class="nowrap">${m.date ? trDate(m.date) : '—'}</td><td class="num" style="color:var(--ok)">${m.in ? '+' + n(m.in) : ''}</td><td class="num" style="color:var(--danger)">${m.out ? '−' + n(m.out) : ''}</td><td class="small">${m.from}</td><td class="small">${m.to}</td><td class="small">${m.doc}</td><td class="small">${m.note}</td><td class="small muted">${m.tab}</td></tr>`)}
          </tbody></table></div></div>`,
      });
    }

    // ------------------------------------------------------------ tablo ayarı
    async function editConfig() {
      // Sekme adları: Excel'den okunanlar (yoksa Google'ın sayfa listesi)
      const names = sheetNames.length ? sheetNames : (cfg.found || []).map((t) => t.name);
      const chosen = new Set((cfg.tabs || []).map((t) => t.name).filter(Boolean));
      const extra = (cfg.tabs || []).filter((t) => !t.name || !names.includes(t.name));
      await modal({
        title: `${TITLES[kind]} · tablo ayarı`, size: 'md',
        body: html`<div class="stack">
          <label class="f">Tablo bağlantısı <span class="hint">Google E-Tablolar linkini olduğu gibi yapıştırın</span><input class="input" name="id" value="${cfg.id ? `https://docs.google.com/spreadsheets/d/${cfg.id}/edit` : ''}" placeholder="https://docs.google.com/spreadsheets/d/…"></label>
          ${kind === 'envanter' && cfg.shared ? html`<div class="muted xs">Şu an Sipariş Stok Kontrol'ün tablosu kullanılıyor; buraya başka bir link kaydederseniz bu menü yalnızca onu okur.</div>` : ''}
          <div><b class="small">Okunacak sayfalar</b> <span class="muted xs">(hiçbiri seçilmezse tüm görünür sayfalar okunur)</span>
            ${names.length ? html`<div class="stack" style="gap:4px;margin-top:6px">${names.map((nm) => html`<label class="row" style="gap:6px"><input type="checkbox" name="tab" value="${nm}" ${chosen.has(nm) ? 'checked' : ''}> ${nm}</label>`)}</div>` : html`<div class="muted small" style="margin-top:6px">Sayfa listesi henüz okunamadı; bağlantıyı kaydedip yenileyin.</div>`}</div>
          ${extra.length ? html`<label class="f">Diğer sayfa adları<textarea class="input" name="extra" rows="2">${extra.map((t) => t.name || t.gid).join('\n')}</textarea></label>` : html`<input type="hidden" name="extra" value="">`}
        </div>`,
        actions: [{ label: 'Vazgeç', value: 'cancel' }, { label: 'Kaydet', value: 'ok', variant: 'primary' }],
        onSubmit: async (_, d) => {
          const fm = d.querySelector('form');
          const tabsSel = [...fm.querySelectorAll('[name="tab"]:checked')].map((c) => ({ name: c.value, gid: null }));
          const ex = String(fm.extra.value || '').split('\n').map((x) => x.trim()).filter(Boolean).map((x) => (/^\d+$/.test(x) ? { gid: x, name: '' } : { name: x, gid: null }));
          const payload = { tabs: [...tabsSel, ...ex] };
          {
            payload.id = fm.id.value.trim();
            const oldId = cfg.id;
            const m = payload.id.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,100})/) || payload.id.match(/^([a-zA-Z0-9_-]{20,100})$/);
            if (!m) throw new Error('Geçerli bir Google E-Tablolar bağlantısı yapıştırın');
            if (m[1] !== oldId) payload.tabs = []; // yeni tablo: eski sekme seçimi geçersiz
          }
          await api.put(`inv/${kind}/config`, payload);
          toast('Kaydedildi', 'ok');
          load(true);
        },
      });
    }

    // ------------------------------------------------------------ Excel
    async function exportExcel() {
      const { exportSheets } = await import('./excel.js');
      const ms = sorter(filtered());
      const items = summarize(ms);
      const sub = `${f.from || f.to ? `${f.from ? trDate(f.from) : '…'} – ${f.to ? trDate(f.to) : '…'}` : 'tüm tarihler'}${f.q ? ` · arama: ${f.q}` : ''}${f.brand ? ` · ${f.brand}` : ''}${f.category ? ` · ${f.category}` : ''}`;
      await exportSheets(`${kind === 'depo' ? 'depo-stok' : 'urun-envanter'}-${today()}.xlsx`, [
        { title: 'Hareketler', columns: [{ label: 'Tarih', width: 12 }, { label: 'Ürün', width: 34 }, { label: 'SKU', width: 16 }, { label: 'Marka' }, { label: 'Kategori' }, { label: 'Giriş', num: true, width: 10 }, { label: 'Çıkış', num: true, width: 10 }, { label: 'Nereden', width: 22 }, { label: 'Nereye', width: 22 }, { label: 'Belge' }, { label: 'Açıklama', width: 40 }, { label: 'Kaynak', width: 18 }],
          rows: ms.map((m) => [m.date ? trDate(m.date) : '', m.name, m.sku, m.brand, m.category, m.in || null, m.out || null, m.from, m.to, m.doc, m.note, `${m.tab}${m.row ? ' #' + m.row : ''}`]) },
        { title: 'Ürün özeti', columns: [{ label: 'Ürün', width: 34 }, { label: 'SKU', width: 16 }, { label: 'Marka' }, { label: 'Kategori' }, { label: 'Giriş', num: true }, { label: 'Çıkış', num: true }, { label: 'Net', num: true }, { label: 'Hareket', num: true }, { label: 'Son giriş' }, { label: 'Son çıkış' }, { label: 'Nereden', width: 40 }],
          rows: items.map((x) => [x.name, x.sku, x.brand, x.category, x.in, x.out, x.in - x.out, x.count, x.lastIn ? trDate(x.lastIn) : '', x.lastOut ? trDate(x.lastOut) : '', [...x.sources.keys()].join(', ')]) },
        { title: 'Stok', columns: [{ label: 'Ürün', width: 34 }, { label: 'SKU', width: 16 }, { label: 'Marka' }, { label: 'Kategori' }, { label: 'Anlık stok (tablo)', num: true }, { label: 'Giriş', num: true }, { label: 'Çıkış', num: true }, { label: 'Hareket neti', num: true }, { label: 'Son hareket' }],
          rows: stockMap().map((x) => [x.name, x.sku, x.brand, x.category, x.sheetBal ?? null, x.in ?? null, x.out ?? null, x.net ?? null, x.last ? trDate(x.last) : '']) },
        ...(hasFirms() ? [{ title: 'Firmalar', columns: [{ label: 'Firma', width: 30 }, { label: 'Gelen', num: true }, { label: 'Giden', num: true }, { label: 'Hareket', num: true }, { label: 'İlk' }, { label: 'Son' }, { label: 'Ürünler', width: 60 }],
          rows: firmRows(ms).map((x) => [x.name, x.in, x.out, x.count, x.first ? trDate(x.first) : '', x.last ? trDate(x.last) : '', [...x.items.entries()].map(([k, v]) => `${k} (${v})`).join(', ')]) }] : []),
      ], `${TITLES[kind]} · ${sub}`);
    }

    await load();
  };
}
