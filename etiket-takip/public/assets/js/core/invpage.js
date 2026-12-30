// Depo Stok Kontrol / Ürün Envanter Kontrol: Google tablosundaki hareketleri (yalnızca okuyarak) ve sitede elle girilen
// giriş/çıkış kayıtlarını birlikte raporlar. Tabloya hiçbir şey yazılmaz.
import { html, mount, icon, n, toast, busy, trDate, trDateTime, personName, confirmDialog, emptyState, addDays, today, modal, collator } from './ui.js';
import { api, state, can } from './api.js';
import { parseCsv } from '../shared/csv.js';
import { parseTab, siteMoves, summarize, bySource, byPeriod, itemKey, FIELD_LABEL, ymdOf, num } from '../shared/inventory.js';
import { fold } from '../shared/text.js';

const TITLES = { depo: 'Depo Stok Kontrol', envanter: 'Ürün Envanter Kontrol' };
const VIEWS = [
  ['moves', 'Hareketler', 'history'], ['items', 'Ürün özeti', 'box'], ['sources', 'Nereden geldi', 'store'], ['time', 'Zaman', 'calendar'],
  ['stock', 'Stok durumu', 'archive'], ['raw', 'Tablo görünümü', 'sheet'], ['entry', 'Giriş / Çıkış kaydı', 'plus'],
];
const PAGE_SIZE = 200;
const TYPE_LABEL = { in: 'Giriş', out: 'Çıkış', adjust: 'Sayım düzeltme' };

export function inventoryPage(kind) {
  return async function page(ctx) {
    const editor = can('personel');
    const cfgEditor = can('admin');
    let cfg = null, tabs = [], site = [], loadErr = [], loadedAt = null;
    let view = ctx.params.view || 'moves';
    const f = { q: ctx.params.q || '', from: ctx.params.from || '', to: ctx.params.to || '', type: '', brand: ctx.params.brand || '', category: ctx.params.category || '', source: '', tab: '', origin: '' };
    let sort = { key: 'date', dir: -1 }, shown = PAGE_SIZE, timeUnit = 'month', rawTab = 0, rawQ = '';
    let grid = [blankRow()];

    ctx.setSub(kind === 'depo' ? 'Depo tablosundaki giriş/çıkışlar, nereden ve ne zaman geldiği · tabloya yazılmaz' : 'Sipariş Stok Kontrol tablosundaki ürün girişleri/çıkışları · tabloya yazılmaz');
    mount(ctx.actions, html`<button class="btn sm" id="ivRefresh">${icon('refresh')}Yenile</button><button class="btn sm" id="ivExcel">${icon('download')}Excel</button>${cfgEditor ? html`<button class="btn sm ghost" id="ivCfg">${icon('settings')}Tablo ayarı</button>` : ''}`);
    mount(ctx.el, html`<div class="stack"><div id="ivHead"></div><div id="ivFilters"></div><div id="ivKpis"></div>
      <div class="card"><div class="tabs" id="ivTabs">${VIEWS.filter(([v]) => v !== 'entry' || editor).map(([v, l, ic]) => html`<button data-v="${v}">${icon(ic)} ${l}</button>`)}</div><div id="ivBody"></div></div></div>`);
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

    async function load(force) {
      mount($('#ivHead'), html`<div class="loading"><div class="spin"></div><span>Tablo okunuyor…</span></div>`);
      try {
        [cfg, site] = await Promise.all([api.get(`inv/${kind}/config`), api.get(`inv/${kind}/moves`).then((r) => r.moves)]);
      } catch (e) { return mount($('#ivHead'), html`<div class="callout err">${icon('alert')}<div class="c"><b>Okunamadı</b>${e.message}</div></div>`); }
      const list = (cfg.tabs && cfg.tabs.length ? cfg.tabs : cfg.found && cfg.found.length ? cfg.found.slice(0, 15) : cfg.fallback || []).map((t) => ({ ...t, name: tabLabel(t) }));
      loadErr = [];
      const out = [];
      let i = 0;
      const worker = async () => {
        while (i < list.length) {
          const t = list[i++];
          try {
            const q = t.gid ? `gid=${t.gid}&name=${encodeURIComponent(t.name)}` : `name=${encodeURIComponent(t.name)}`;
            const r = await api.get(`inv/${kind}/tab?${q}`);
            const p = parseTab(t.name, parseCsv(r.csv, ','));
            p.moves = p.moves.map(enrich); p.balances = p.balances.map(enrich);
            out.push({ t, p });
          } catch (e) { loadErr.push(`${t.name}: ${e.message}`); }
        }
      };
      if (cfg.id) await Promise.all([worker(), worker(), worker()]);
      tabs = list.map((t) => out.find((x) => x.t === t)).filter(Boolean);
      loadedAt = new Date().toISOString();
      if (force) toast('Tablo yeniden okundu', 'ok');
      drawAll();
    }

    const allMoves = () => [...tabs.flatMap((x) => x.p.moves), ...siteMoves(site).map(enrich)];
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
        if (f.origin && m.src !== f.origin) return false;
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
      const kinds = tabs.map((x) => `${x.t.name} (${x.p.kind === 'moves' ? `${n(x.p.moves.length)} hareket` : x.p.kind === 'balance' ? `${n(x.p.balances.length)} ürün stoğu` : `${n(Math.max(0, x.p.rows.length - 1))} satır`})`);
      const sheetUrl = cfg.id ? `https://docs.google.com/spreadsheets/d/${cfg.id}/edit` : '';
      mount($('#ivHead'), html`<div class="stack" style="gap:8px">
        ${!cfg.id ? html`<div class="callout warn">${icon('alert')}<div class="c"><b>Tablo bağlı değil</b>${kind === 'envanter' ? 'Sipariş Stok Kontrol sayfasında stok tablosunun bağlantısını kaydedin; bu menü aynı tabloyu kullanır.' : 'Tablo ayarından depo tablosunun bağlantısını girin.'}</div></div>` : ''}
        ${loadErr.length ? html`<div class="callout err">${icon('alert')}<div class="c"><b>Bazı sayfalar okunamadı</b>${loadErr.join(' · ')}</div></div>` : ''}
        ${cfg.id && !tabs.length && !loadErr.length ? html`<div class="callout info">${icon('info')}<div class="c"><b>Okunacak sayfa bulunamadı</b>${cfgEditor ? '“Tablo ayarı”ndan sayfa adlarını ekleyin.' : 'Yöneticinin tablo ayarından sayfa seçmesi gerekiyor.'}</div></div>` : ''}
        <div class="row wrap muted small" style="gap:6px">${sheetUrl ? html`<a href="${sheetUrl}" target="_blank" rel="noopener noreferrer">${icon('sheet')} Tabloyu aç</a> ·` : ''} Okunan sayfalar: ${kinds.join(' · ') || '—'} · Site kayıtları: ${n(site.length)} · ${loadedAt ? trDateTime(loadedAt) : ''}</div>
        ${tabs.some((x) => x.p.kind === 'table') ? html`<div class="muted xs">Hareket ya da stok sütunları tanınmayan sayfalar yalnızca “Tablo görünümü”nde gösterilir.</div>` : ''}
      </div>`);
    }

    function drawFilters() {
      const ms = allMoves();
      const brands = uniq(ms.map((m) => m.brand)), cats = uniq(ms.map((m) => m.category));
      const sources = uniq(ms.flatMap((m) => [m.from, m.to]));
      const tabNames = uniq(ms.map((m) => m.tab));
      const sel = (id, label, opts, val) => html`<label class="f">${label}<select class="input sm" data-f="${id}"><option value="">Tümü</option>${opts.map((o) => html`<option value="${o}" ${o === val ? 'selected' : ''}>${o}</option>`)}</select></label>`;
      mount(fresh('#ivFilters'), html`<div class="card"><div class="card-b row wrap" style="gap:10px;align-items:flex-end">
        <label class="f" style="flex:1 1 240px">Ara<div class="search">${icon('search')}<input class="input sm" data-f="q" placeholder="Ürün, SKU, açıklama, firma, belge…" value="${f.q}"></div></label>
        <label class="f">Başlangıç<input class="input sm" type="date" data-f="from" value="${f.from}"></label>
        <label class="f">Bitiş<input class="input sm" type="date" data-f="to" value="${f.to}"></label>
        <div class="f"><span>Hızlı</span><div class="row" style="gap:4px">${[['7g', 'Son 7 gün'], ['30g', 'Son 30 gün'], ['ay', 'Bu ay'], ['gay', 'Geçen ay'], ['yil', 'Bu yıl'], ['', 'Tümü']].map(([k, l]) => html`<button class="btn sm ghost" data-p="${k}">${l}</button>`)}</div></div>
        <label class="f">Yön<select class="input sm" data-f="type"><option value="">Giriş + Çıkış</option><option value="in" ${f.type === 'in' ? 'selected' : ''}>Yalnız giriş</option><option value="out" ${f.type === 'out' ? 'selected' : ''}>Yalnız çıkış</option></select></label>
        ${brands.length ? sel('brand', 'Marka', brands, f.brand) : ''}
        ${cats.length ? sel('category', 'Kategori', cats, f.category) : ''}
        ${sources.length ? sel('source', 'Nereden / Nereye', sources, f.source) : ''}
        ${tabNames.length > 1 ? sel('tab', 'Sayfa', tabNames, f.tab) : ''}
        <label class="f">Kaynak<select class="input sm" data-f="origin"><option value="">Tablo + site</option><option value="sheet" ${f.origin === 'sheet' ? 'selected' : ''}>Yalnız tablo</option><option value="site" ${f.origin === 'site' ? 'selected' : ''}>Yalnız site kaydı</option></select></label>
        <button class="btn sm ghost" id="fClear">${icon('x')}Temizle</button>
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
          if (k === '7g') { f.from = addDays(t, -6); f.to = t; }
          else if (k === '30g') { f.from = addDays(t, -29); f.to = t; }
          else if (k === 'ay') { f.from = t.slice(0, 8) + '01'; f.to = t; }
          else if (k === 'gay') { const a = new Date(d.getFullYear(), d.getMonth() - 1, 1), z = new Date(d.getFullYear(), d.getMonth(), 0); f.from = ymdL(a); f.to = ymdL(z); }
          else if (k === 'yil') { f.from = t.slice(0, 4) + '-01-01'; f.to = t; }
          else { f.from = ''; f.to = ''; }
          box.querySelector('[data-f="from"]').value = f.from; box.querySelector('[data-f="to"]').value = f.to;
          shown = PAGE_SIZE; drawKpisAndBody();
        }
        if (e.target.closest('#fClear')) { Object.keys(f).forEach((k) => { f[k] = ''; }); drawFilters(); drawKpisAndBody(); }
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
        <div class="kpi"><div class="l">${icon('box')}Ürün</div><div class="v">${n(items)}</div><div class="s">${n(srcs)} farklı kaynak</div></div>
        <div class="kpi"><div class="l">${icon('calendar')}Tarih aralığı</div><div class="v" style="font-size:1.05rem">${dates.length ? `${trDate(dates[0])} – ${trDate(dates[dates.length - 1])}` : '—'}</div><div class="s">${n(ms.length)} kayıt (filtreye göre)</div></div>
      </div>`);
    }

    function drawBody() {
      $('#ivTabs').querySelectorAll('[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === view));
      const fn = { moves: drawMoves, items: drawItems, sources: drawSources, time: drawTime, stock: drawStock, raw: drawRaw, entry: drawEntry }[view] || drawMoves;
      fn();
    }

    const th = (key, label, cls = '') => html`<th class="${cls} sortable" data-sort="${key}" style="cursor:pointer;white-space:nowrap">${label}${sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    const sorter = (rows) => {
      const k = sort.key, d = sort.dir;
      return rows.slice().sort((a, b) => {
        const x = a[k], y = b[k];
        if (typeof x === 'number' || typeof y === 'number') return ((x || 0) - (y || 0)) * d;
        return collator.compare(String(x || ''), String(y || '')) * d;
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
      const body = fresh('#ivBody');
      mount(body, html`<div class="tw" style="max-height:65vh"><table class="t"><thead><tr>${th('date', 'Tarih')}${th('name', 'Ürün')}${th('sku', 'SKU')}${th('in', 'Giriş', 'num')}${th('out', 'Çıkış', 'num')}${th('from', 'Nereden')}${th('to', 'Nereye')}${th('doc', 'Belge')}${th('note', 'Açıklama')}${th('tab', 'Sayfa')}</tr></thead><tbody>
        ${rows.length ? rows.slice(0, shown).map((m) => html`<tr><td class="nowrap">${m.date ? trDate(m.date) : html`<span class="muted">tarih yok</span>`}</td><td>${itemLink(m)}<div class="muted xs">${[m.brand, m.category].filter(Boolean).join(' · ')}</div></td><td class="small muted">${m.sku}</td>
          <td class="num">${m.in ? html`<b style="color:var(--ok)">+${n(m.in)}</b>` : ''}</td><td class="num">${m.out ? html`<b style="color:var(--danger)">−${n(m.out)}</b>` : ''}</td>
          <td class="small">${m.from}</td><td class="small">${m.to}</td><td class="small">${m.doc}</td><td class="small" style="max-width:280px">${m.note}${m.type && !/^(giris|cikis)$/.test(fold(m.type)) ? html` <span class="badge">${m.type}</span>` : ''}</td>
          <td class="small">${m.src === 'site' ? html`<span class="badge info" title="${m.who ? 'Kaydeden: ' + personName(m.who) : ''}">site</span>` : html`<span class="muted">${m.tab}${m.row ? ' #' + m.row : ''}</span>`}</td></tr>`)
        : html`<tr><td colspan="10">${emptyState('history', 'Hareket yok', 'Filtreleri değiştirmeyi deneyin.')}</td></tr>`}
      </tbody></table></div>${more(rows.length)}`);
      wireSort(body, drawMoves); wireItems(body); wireMore(drawMoves);
    }

    function stockMap() {
      // Tablodaki "kalan" sayfaları + hareketlerden hesaplanan net (filtre tarihlerinden bağımsız, tüm kayıtlar)
      const map = new Map();
      for (const x of tabs) for (const b of x.p.balances) {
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
      const siteNet = new Map();
      for (const m of siteMoves(site)) siteNet.set(itemKey(m), (siteNet.get(itemKey(m)) || 0) + m.in - m.out);
      for (const [k, v] of siteNet) { const cur = map.get(k); if (cur) cur.site = v; }
      return [...map.values()];
    }

    function drawItems() {
      const rows = sorter(summarize(filtered()).map((x) => ({ ...x, net: x.in - x.out, src: [...x.sources.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k).join(', ') })));
      const body = fresh('#ivBody');
      mount(body, html`<div class="tw" style="max-height:65vh"><table class="t"><thead><tr>${th('name', 'Ürün')}${th('sku', 'SKU')}${th('brand', 'Marka')}${th('category', 'Kategori')}${th('in', 'Giriş', 'num')}${th('out', 'Çıkış', 'num')}${th('net', 'Net', 'num')}${th('count', 'Hareket', 'num')}${th('lastIn', 'Son giriş')}${th('lastOut', 'Son çıkış')}${th('src', 'Nereden')}</tr></thead><tbody>
        ${rows.length ? rows.slice(0, shown).map((x) => html`<tr><td>${itemLink(x)}</td><td class="small muted">${x.sku}</td><td class="small">${x.brand}</td><td class="small">${x.category}</td><td class="num" style="color:var(--ok)">${n(x.in)}</td><td class="num" style="color:var(--danger)">${n(x.out)}</td><td class="num big">${n(x.net)}</td><td class="num">${n(x.count)}</td><td class="nowrap small">${x.lastIn ? trDate(x.lastIn) : '—'}</td><td class="nowrap small">${x.lastOut ? trDate(x.lastOut) : '—'}</td><td class="small" style="max-width:260px">${x.src}</td></tr>`)
        : html`<tr><td colspan="11">${emptyState('box', 'Ürün yok', '')}</td></tr>`}
      </tbody></table></div>${more(rows.length)}`);
      wireSort(body, drawItems); wireItems(body); wireMore(drawItems);
    }

    function drawSources() {
      const rows = bySource(filtered());
      const body = fresh('#ivBody');
      mount(body, html`<div class="tw" style="max-height:65vh"><table class="t"><thead><tr><th>Nereden</th><th class="num">Gelen miktar</th><th class="num">Giriş sayısı</th><th>İlk</th><th>Son</th><th>En çok gelen ürünler</th></tr></thead><tbody>
        ${rows.length ? rows.map((s) => html`<tr><td><a href="#" data-src="${s.name}"><b>${s.name}</b></a></td><td class="num big">${n(s.qty)}</td><td class="num">${n(s.count)}</td><td class="nowrap small">${s.first ? trDate(s.first) : '—'}</td><td class="nowrap small">${s.last ? trDate(s.last) : '—'}</td>
          <td class="small">${[...s.items.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} (${n(v)})`).join(' · ')}${s.items.size > 5 ? ` · +${s.items.size - 5} ürün` : ''}</td></tr>`)
        : html`<tr><td colspan="6">${emptyState('store', 'Girişlerde “nereden” bilgisi yok', 'Tabloda Nereden/Tedarikçi/Firma sütunu varsa burada listelenir.')}</td></tr>`}
      </tbody></table></div>`);
      body.addEventListener('click', (e) => { const a = e.target.closest('[data-src]'); if (!a) return; e.preventDefault(); f.source = a.dataset.src === '(belirtilmemiş)' ? '' : a.dataset.src; view = 'moves'; drawFilters(); drawKpisAndBody(); });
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
      mount(body, html`<div class="card-b muted xs" style="padding-bottom:0">Tüm kayıtlar üzerinden (tarih filtresi uygulanmaz). ${hasSheet ? '“Tablodaki kalan”, tablonun stok/kalan sayfasından okunur.' : ''} Hareket neti = tablo + site kayıtlarındaki giriş − çıkış.</div>
        <div class="tw" style="max-height:65vh"><table class="t"><thead><tr>${th('name', 'Ürün')}${th('sku', 'SKU')}${th('brand', 'Marka')}${th('category', 'Kategori')}${hasSheet ? th('sheetBal', 'Tablodaki kalan', 'num') : ''}${th('in', 'Giriş', 'num')}${th('out', 'Çıkış', 'num')}${th('net', 'Hareket neti', 'num')}${th('site', 'Site kaydı ±', 'num')}${th('last', 'Son hareket')}</tr></thead><tbody>
          ${rows.length ? rows.slice(0, shown).map((x) => html`<tr><td>${itemLink(x)}</td><td class="small muted">${x.sku}</td><td class="small">${x.brand}</td><td class="small">${x.category}</td>${hasSheet ? html`<td class="num big">${x.sheetBal == null ? '—' : n(x.sheetBal)}</td>` : ''}<td class="num">${x.in == null ? '—' : n(x.in)}</td><td class="num">${x.out == null ? '—' : n(x.out)}</td><td class="num ${hasSheet ? '' : 'big'}">${x.net == null ? '—' : n(x.net)}</td><td class="num">${x.site ? (x.site > 0 ? '+' : '') + n(x.site) : ''}</td><td class="nowrap small">${x.last ? trDate(x.last) : '—'}</td></tr>`)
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
          ${data.slice(0, shown).map(({ r, i }) => html`<tr><td class="muted xs">${i}</td>${Array.from({ length: width }, (_, k) => html`<td class="small nowrap">${r[k] || ''}</td>`)}</tr>`)}
        </tbody></table></div>${more(data.length)}</div>`);
      $('#rawTab').addEventListener('change', (e) => { rawTab = +e.target.value; shown = PAGE_SIZE; drawRaw(); });
      $('#rawQ').addEventListener('input', (e) => { rawQ = e.target.value; const pos = e.target.selectionStart; shown = PAGE_SIZE; drawRaw(); const i = $('#rawQ'); i.focus(); i.setSelectionRange(pos, pos); });
      wireMore(drawRaw);
    }

    // ------------------------------------------------------------ giriş / çıkış kaydı (sitede saklanır)
    function blankRow(o = {}) { return { id: null, date: today(), type: 'in', sku: '', name: '', qty: '', party: '', doc: '', note: '', ...o }; }
    function knownItems() {
      const map = new Map();
      for (const p of state.config.products) map.set(itemKey(p), { sku: p.sku || '', name: p.name, brand: p.brand || '', category: p.category || '' });
      for (const m of allMoves()) { const k = itemKey(m); if (!map.has(k)) map.set(k, { sku: m.sku, name: m.name, brand: m.brand, category: m.category }); }
      return [...map.values()];
    }
    function validate(r) {
      const errs = [];
      if (!ymdOf(r.date)) errs.push('tarih');
      if (!String(r.sku).trim() && !String(r.name).trim()) errs.push('ürün');
      const q = num(r.qty);
      if (q == null || q === 0) errs.push('miktar');
      else if (r.type !== 'adjust' && q < 0) errs.push('miktar pozitif olmalı');
      return errs;
    }
    function drawEntry() {
      const body = fresh('#ivBody');
      const items = knownItems();
      const mySite = site.slice().sort((a, b) => (b.date + b.at < a.date + a.at ? -1 : 1));
      const sel = new Set();
      mount(body, html`<div class="card-b stack">
        <div class="muted small">Excel'deki gibi satır satır girin; Excel'den kopyaladığınız satırları ilk hücreye yapıştırabilirsiniz (sütun sırası: Tarih · İşlem · SKU · Ürün · Miktar · Nereden/Nereye · Belge · Açıklama). Kayıtlar sitede saklanır, tabloya yazılmaz; raporlarda “site” olarak görünür.</div>
        <datalist id="ivSkus">${items.filter((x) => x.sku).map((x) => html`<option value="${x.sku}">${x.name}</option>`)}</datalist>
        <datalist id="ivNames">${items.map((x) => html`<option value="${x.name}">${x.sku}</option>`)}</datalist>
        <div class="tw"><table class="t entry"><thead><tr><th>Tarih</th><th>İşlem</th><th>SKU</th><th>Ürün</th><th class="num">Miktar</th><th>Nereden / Nereye</th><th>Belge no</th><th>Açıklama</th><th></th></tr></thead><tbody id="gridBody">
          ${grid.map((r, i) => html`<tr data-r="${i}" class="${r.id ? 'editing' : ''}">
            <td><input class="input sm" type="date" data-k="date" value="${r.date}"></td>
            <td><select class="input sm" data-k="type" style="min-width:140px">${Object.entries(TYPE_LABEL).map(([k, l]) => html`<option value="${k}" ${r.type === k ? 'selected' : ''}>${l}</option>`)}</select></td>
            <td><input class="input sm" data-k="sku" list="ivSkus" value="${r.sku}" style="width:130px"></td>
            <td><input class="input sm" data-k="name" list="ivNames" value="${r.name}" style="min-width:200px"></td>
            <td><input class="input sm num" data-k="qty" inputmode="decimal" value="${r.qty}" style="width:90px" placeholder="${r.type === 'adjust' ? '± adet' : 'adet'}"></td>
            <td><input class="input sm" data-k="party" value="${r.party}" placeholder="${r.type === 'out' ? 'nereye' : 'nereden'}"></td>
            <td><input class="input sm" data-k="doc" value="${r.doc}" style="width:110px"></td>
            <td><input class="input sm" data-k="note" value="${r.note}"></td>
            <td class="nowrap">${r.id ? html`<span class="badge warn" title="Var olan kaydı düzeltiyorsunuz">düzeltme</span>` : ''}<button class="btn ghost icon sm" data-del="${i}" title="Satırı kaldır">${icon('x')}</button></td></tr>`)}
        </tbody></table></div>
        <div class="row wrap" style="gap:8px"><button class="btn" id="addRow">${icon('plus')}Satır ekle</button><button class="btn" id="add5">5 satır ekle</button><span class="spacer"></span><span class="muted small" id="gridInfo"></span><button class="btn primary" id="saveGrid">${icon('check')}Kaydet</button></div>
        <h3 style="margin:10px 0 0">Site kayıtları <span class="muted small">(${n(mySite.length)})</span></h3>
        <div class="row wrap" style="gap:8px"><button class="btn sm danger" id="delSel" disabled>${icon('trash')}Seçilenleri sil</button><span class="muted xs">Bir kaydı düzeltmek için “Düzelt”e basın; yukarıdaki tabloya gelir.</span></div>
        <div class="tw" style="max-height:50vh"><table class="t"><thead><tr><th class="sel"><input type="checkbox" id="selAll"></th><th>Tarih</th><th>İşlem</th><th>Ürün</th><th class="num">Miktar</th><th>Nereden/Nereye</th><th>Belge</th><th>Açıklama</th><th>Kaydeden</th><th></th></tr></thead><tbody>
          ${mySite.length ? mySite.slice(0, shown).map((m) => html`<tr><td class="sel"><input type="checkbox" data-s="${m.id}"></td><td class="nowrap">${trDate(m.date)}</td><td><span class="badge ${m.type === 'in' ? 'ok' : m.type === 'out' ? 'err' : 'warn'}">${TYPE_LABEL[m.type]}</span></td><td><b>${m.name || m.sku}</b><div class="muted xs">${m.sku}</div></td><td class="num big">${m.type === 'out' || (m.type === 'adjust' && m.qty < 0) ? '−' : '+'}${n(Math.abs(m.qty))}</td><td class="small">${m.party}</td><td class="small">${m.doc}</td><td class="small">${m.note}</td><td class="small nowrap">${personName(m.by)}<div class="muted xs">${trDateTime(m.at)}${m.editedBy ? ` · düzelten ${personName(m.editedBy)}` : ''}</div></td><td><button class="btn sm ghost" data-edit="${m.id}">${icon('edit')}Düzelt</button></td></tr>`)
          : html`<tr><td colspan="10">${emptyState('plus', 'Henüz site kaydı yok', '')}</td></tr>`}
        </tbody></table></div>${more(mySite.length)}
      </div>`);
      const gb = $('#gridBody');
      const info = () => { const ok = grid.filter((r) => !validate(r).length).length; $('#gridInfo').textContent = `${ok} / ${grid.length} satır hazır`; };
      info();
      gb.addEventListener('input', (e) => {
        const tr = e.target.closest('[data-r]'), k = e.target.dataset.k;
        if (!tr || !k) return;
        const r = grid[+tr.dataset.r];
        r[k] = e.target.value;
        // SKU ya da ad seçilince diğerini doldur
        if (k === 'sku') { const it = items.find((x) => x.sku && x.sku.toUpperCase() === r.sku.trim().toUpperCase()); if (it) { r.name = it.name; tr.querySelector('[data-k="name"]').value = it.name; } }
        if (k === 'name') { const it = items.find((x) => x.name === r.name); if (it && it.sku && !r.sku) { r.sku = it.sku; tr.querySelector('[data-k="sku"]').value = it.sku; } }
        if (k === 'type') { tr.querySelector('[data-k="party"]').placeholder = r.type === 'out' ? 'nereye' : 'nereden'; tr.querySelector('[data-k="qty"]').placeholder = r.type === 'adjust' ? '± adet' : 'adet'; }
        tr.classList.toggle('bad', false);
        info();
      });
      gb.addEventListener('paste', (e) => {
        const text = (e.clipboardData || window.clipboardData).getData('text');
        if (!text || (!text.includes('\t') && !text.includes('\n'))) return;
        e.preventDefault();
        const start = +e.target.closest('[data-r]').dataset.r;
        const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
        const typeOf = (s) => { const x = fold(s); return /cik/.test(x) ? 'out' : /sayim|duzelt|adjust/.test(x) ? 'adjust' : 'in'; };
        lines.forEach((l, j) => {
          const c = l.split('\t');
          const row = blankRow({ date: ymdOf(c[0]) || today(), type: typeOf(c[1] || ''), sku: (c[2] || '').trim(), name: (c[3] || '').trim(), qty: (c[4] || '').trim(), party: (c[5] || '').trim(), doc: (c[6] || '').trim(), note: (c[7] || '').trim() });
          if (!row.name && row.sku) { const it = items.find((x) => x.sku && x.sku.toUpperCase() === row.sku.toUpperCase()); if (it) row.name = it.name; }
          grid[start + j] = row;
        });
        toast(`${lines.length} satır yapıştırıldı`, 'ok');
        drawEntry();
      });
      gb.addEventListener('click', (e) => { const b = e.target.closest('[data-del]'); if (!b) return; grid.splice(+b.dataset.del, 1); if (!grid.length) grid.push(blankRow()); drawEntry(); });
      $('#addRow').addEventListener('click', () => { const last = grid[grid.length - 1]; grid.push(blankRow({ date: last ? last.date : today(), type: last ? last.type : 'in' })); drawEntry(); });
      $('#add5').addEventListener('click', () => { for (let i = 0; i < 5; i++) grid.push(blankRow()); drawEntry(); });
      $('#saveGrid').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const filled = grid.filter((r) => r.id || String(r.sku).trim() || String(r.name).trim() || String(r.qty).trim());
        if (!filled.length) return toast('Kaydedilecek satır yok', 'err');
        let bad = 0;
        gb.querySelectorAll('[data-r]').forEach((tr) => { const r = grid[+tr.dataset.r]; const isFilled = filled.includes(r); const errs = isFilled ? validate(r) : []; tr.classList.toggle('bad', errs.length > 0); tr.title = errs.length ? 'Eksik/hatalı: ' + errs.join(', ') : ''; if (errs.length) bad++; });
        if (bad) return toast(`${bad} satırda eksik ya da hatalı bilgi var (kırmızı satırlar)`, 'err');
        const outs = filled.filter((r) => r.type === 'out').length, ins = filled.filter((r) => r.type === 'in').length, adj = filled.length - outs - ins;
        if (!(await confirmDialog(`${filled.length} kayıt kaydedilsin mi? (${ins} giriş, ${outs} çıkış${adj ? `, ${adj} sayım düzeltme` : ''}) Tabloya yazılmaz; sitede saklanır.`, { title: 'Giriş / çıkış kaydı', ok: 'Kaydet' }))) return;
        busy(btn, true, 'Kaydediliyor…');
        try {
          const r = await api.post(`inv/${kind}/moves`, { moves: filled.map((x) => ({ ...x, qty: num(x.qty) })) });
          site = r.moves; grid = [blankRow()];
          toast(`${r.added ? r.added + ' kayıt eklendi' : ''}${r.added && r.edited ? ', ' : ''}${r.edited ? r.edited + ' kayıt düzeltildi' : ''}`, 'ok');
          drawFilters(); drawKpis(); drawEntry();
        } catch (err) { toast(err.message, 'err'); busy($('#saveGrid'), false); }
      });
      body.addEventListener('change', (e) => {
        if (e.target.id === 'selAll') body.querySelectorAll('[data-s]').forEach((c) => { c.checked = e.target.checked; if (c.checked) sel.add(c.dataset.s); else sel.delete(c.dataset.s); });
        else if (e.target.dataset.s) { if (e.target.checked) sel.add(e.target.dataset.s); else sel.delete(e.target.dataset.s); }
        $('#delSel').disabled = !sel.size;
        $('#delSel').lastChild.textContent = sel.size ? `Seçilenleri sil (${sel.size})` : 'Seçilenleri sil';
      });
      body.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const ed = e.target.closest('[data-edit]');
        if (ed) {
          const m = site.find((x) => x.id === ed.dataset.edit);
          if (!m) return;
          if (grid.some((g) => g.id === m.id)) return toast('Bu kayıt zaten düzeltme tablosunda', 'err');
          const empty = grid.length === 1 && !grid[0].sku && !grid[0].name && !grid[0].qty;
          const row = blankRow({ id: m.id, date: m.date, type: m.type, sku: m.sku, name: m.name, qty: String(m.qty), party: m.party, doc: m.doc, note: m.note });
          grid = empty ? [row] : [...grid, row];
          drawEntry();
          body.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        if (e.target.closest('#delSel') && sel.size) {
          if (!(await confirmDialog(`${sel.size} site kaydı silinsin mi? Bu işlem işlem geçmişine yazılır.`, { title: 'Kayıt sil', ok: 'Sil', danger: true }))) return;
          try { const r = await api.del(`inv/${kind}/moves?ids=${[...sel].join(',')}`); site = r.moves; toast(`${r.removed} kayıt silindi`, 'ok'); drawFilters(); drawKpis(); drawEntry(); } catch (err) { toast(err.message, 'err'); }
        }
      });
      wireMore(drawEntry);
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
            ${st && st.sheetBal != null ? html`<div class="kpi"><div class="l">Tablodaki kalan</div><div class="v">${n(st.sheetBal)}</div></div>` : ''}
          </div>
          <div class="muted small">İlk hareket: ${s && s.first ? trDate(s.first) : '—'} · Son giriş: ${s && s.lastIn ? trDate(s.lastIn) : '—'} · Son çıkış: ${s && s.lastOut ? trDate(s.lastOut) : '—'}</div>
          ${srcs.length ? html`<div><b class="small">Nereden geldi</b><div class="row wrap" style="gap:6px;margin-top:4px">${srcs.map(([k, v]) => html`<span class="badge">${k} · ${n(v)}</span>`)}</div></div>` : ''}
          ${dests.length ? html`<div><b class="small">Nereye gitti</b><div class="row wrap" style="gap:6px;margin-top:4px">${dests.map(([k, v]) => html`<span class="badge">${k} · ${n(v)}</span>`)}</div></div>` : ''}
          ${months.length ? html`<div><b class="small">Aylık (son 12 ay)</b>${months.map((r) => html`<div class="row" style="gap:8px;align-items:center;margin-top:3px"><span class="xs muted" style="width:70px">${r.key}</span><div style="flex:1;display:grid;gap:2px"><div style="height:6px;border-radius:3px;background:var(--ok);width:${(r.in / max) * 100}%"></div><div style="height:6px;border-radius:3px;background:var(--danger);width:${(r.out / max) * 100}%"></div></div><span class="xs" style="width:110px;text-align:right">+${n(r.in)} / −${n(r.out)}</span></div>`)}</div>` : ''}
          <div class="tw" style="max-height:40vh"><table class="t"><thead><tr><th>Tarih</th><th class="num">Giriş</th><th class="num">Çıkış</th><th>Nereden</th><th>Nereye</th><th>Belge</th><th>Açıklama</th><th>Kaynak</th></tr></thead><tbody>
            ${ms.map((m) => html`<tr><td class="nowrap">${m.date ? trDate(m.date) : '—'}</td><td class="num" style="color:var(--ok)">${m.in ? '+' + n(m.in) : ''}</td><td class="num" style="color:var(--danger)">${m.out ? '−' + n(m.out) : ''}</td><td class="small">${m.from}</td><td class="small">${m.to}</td><td class="small">${m.doc}</td><td class="small">${m.note}</td><td class="small muted">${m.src === 'site' ? 'site · ' + personName(m.who) : m.tab}</td></tr>`)}
          </tbody></table></div></div>`,
      });
    }

    // ------------------------------------------------------------ tablo ayarı
    async function editConfig() {
      const found = cfg.found || [];
      const chosen = new Set((cfg.tabs || []).map((t) => t.gid || 'n:' + t.name));
      const extra = (cfg.tabs || []).filter((t) => !t.gid || !found.some((x) => x.gid === t.gid));
      await modal({
        title: `${TITLES[kind]} · tablo ayarı`, size: 'md',
        body: html`<div class="stack">
          ${kind === 'depo' ? html`<label class="f">Tablo bağlantısı<input class="input" name="id" value="${cfg.id ? `https://docs.google.com/spreadsheets/d/${cfg.id}/edit` : ''}" placeholder="https://docs.google.com/spreadsheets/d/…"></label>` : html`<div class="muted small">Bu menü, Sipariş Stok Kontrol sayfasındaki tabloyu kullanır.</div>`}
          <div><b class="small">Okunacak sayfalar</b> <span class="muted xs">(hiçbiri seçilmezse bulunan ilk 15 sayfa okunur)</span>
            ${found.length ? html`<div class="stack" style="gap:4px;margin-top:6px">${found.map((t) => html`<label class="row" style="gap:6px"><input type="checkbox" name="tab" value="${t.gid}" ${chosen.has(t.gid) ? 'checked' : ''}> ${t.name}</label>`)}</div>` : html`<div class="muted small" style="margin-top:6px">Sayfa listesi alınamadı; sayfa adlarını aşağıya yazın.</div>`}</div>
          <label class="f">Ek sayfa adları / gid <span class="hint">her satıra bir tane; sayı yazarsanız gid olarak alınır</span><textarea class="input" name="extra" rows="3">${extra.map((t) => t.name || t.gid).join('\n')}</textarea></label>
        </div>`,
        actions: [{ label: 'Vazgeç', value: 'cancel' }, { label: 'Kaydet', value: 'ok', variant: 'primary' }],
        onSubmit: async (_, d) => {
          const fm = d.querySelector('form');
          const tabsSel = [...fm.querySelectorAll('[name="tab"]:checked')].map((c) => ({ gid: c.value, name: found.find((x) => x.gid === c.value)?.name || '' }));
          const ex = fm.extra.value.split('\n').map((s) => s.trim()).filter(Boolean).map((s) => (/^\d+$/.test(s) ? { gid: s, name: '' } : { name: s, gid: null }));
          const payload = { tabs: [...tabsSel, ...ex] };
          if (kind === 'depo') payload.id = fm.id.value.trim();
          await api.put(`inv/${kind}/config`, payload);
          toast('Kaydedildi', 'ok');
          load();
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
          rows: ms.map((m) => [m.date ? trDate(m.date) : '', m.name, m.sku, m.brand, m.category, m.in || null, m.out || null, m.from, m.to, m.doc, m.note, m.src === 'site' ? `site (${m.who})` : `${m.tab}${m.row ? ' #' + m.row : ''}`]) },
        { title: 'Ürün özeti', columns: [{ label: 'Ürün', width: 34 }, { label: 'SKU', width: 16 }, { label: 'Marka' }, { label: 'Kategori' }, { label: 'Giriş', num: true }, { label: 'Çıkış', num: true }, { label: 'Net', num: true }, { label: 'Hareket', num: true }, { label: 'Son giriş' }, { label: 'Son çıkış' }, { label: 'Nereden', width: 40 }],
          rows: items.map((x) => [x.name, x.sku, x.brand, x.category, x.in, x.out, x.in - x.out, x.count, x.lastIn ? trDate(x.lastIn) : '', x.lastOut ? trDate(x.lastOut) : '', [...x.sources.keys()].join(', ')]) },
        { title: 'Nereden geldi', columns: [{ label: 'Nereden', width: 30 }, { label: 'Miktar', num: true }, { label: 'Giriş sayısı', num: true }, { label: 'İlk' }, { label: 'Son' }, { label: 'Ürünler', width: 60 }],
          rows: bySource(ms).map((s) => [s.name, s.qty, s.count, s.first ? trDate(s.first) : '', s.last ? trDate(s.last) : '', [...s.items.entries()].map(([k, v]) => `${k} (${v})`).join(', ')]) },
      ], `${TITLES[kind]} · ${sub}`);
    }

    await load();
  };
}
