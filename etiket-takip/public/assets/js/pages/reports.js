// Raporlar: satış özeti, ürün / marka / kategori / mağaza / platform kırılımları, haftanın günü, tahmin ve
// tahmin. Veriler siteye yüklenen etiketlerden gelir (müşteri bilgisi kullanılmaz). Yalnızca okur.
import { html, mount, icon, n, toast, busy, emptyState, trDate, addDays, today, collator, raw, DOW, pLabel, parseYmd, modal } from '../core/ui.js';
import { api, fetchSalesDaily, fetchAllSales } from '../core/api.js';
import { sheetData, downloadCsv, downloadWorkbook } from '../core/gsheet.js';
import { barChart } from '../core/widgets.js';
import { forecast, scoreLogs, METHODS } from '../shared/forecast.js';
import { fold } from '../shared/text.js';

const PREF = 'et-reports';
const loadPref = () => { try { return JSON.parse(localStorage.getItem(PREF) || '{}'); } catch { return {}; } };
const savePref = (p) => { try { localStorage.setItem(PREF, JSON.stringify({ ...loadPref(), ...p })); } catch { /* yok */ } };
const PRESETS = [['7', 'Son 7 gün'], ['30', 'Son 30 gün'], ['90', 'Son 90 gün'], ['month', 'Bu ay'], ['lastmonth', 'Geçen ay']];
const H = 30; // tahmin ufku
const num1 = (v) => (Math.abs(v) >= 10 || v === 0 ? n(v) : v.toLocaleString('tr-TR', { maximumFractionDigits: 1 }));
const pctTxt = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`);
const diffDays = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000) + 1;

function rangeOf(p) {
  const y = addDays(today(), -1);
  if (p === '7') return [addDays(y, -6), y];
  if (p === '90') return [addDays(y, -89), y];
  if (p === 'month') { const t = today(); return [t.slice(0, 8) + '01', t]; }
  if (p === 'lastmonth') { const f = today().slice(0, 8) + '01'; const l = addDays(f, -1); return [l.slice(0, 8) + '01', l]; }
  return [addDays(y, -29), y];
}

export default async function reportsPage(ctx) {
  const pref = loadPref();
  let preset = PRESETS.some(([k]) => k === pref.preset) ? pref.preset : '30';
  let [from, to] = rangeOf(preset);
  let view = 'summary', q = '';
  let cur = null, prev = null, products = [], hist = null, fcCache = null, logs = null, prod = '';

  mount(ctx.actions, html`<button class="btn" id="rSheet">${icon('sheet')}Google E-Tablolar</button><button class="btn" id="rRefresh">${icon('refresh')}Yenile</button>`);
  mount(ctx.el, html`<div class="stack">
    <div class="card"><div class="card-b row wrap" style="gap:10px">
      <div class="seg" id="rPreset">${PRESETS.map(([k, l]) => html`<button type="button" data-p="${k}" class="${preset === k ? 'on' : ''}">${l}</button>`)}</div>
      <div class="row" style="gap:6px"><input type="date" class="input sm date-in" id="rFrom" value="${from}" aria-label="Başlangıç"><span class="muted">–</span><input type="date" class="input sm date-in" id="rTo" value="${to}" aria-label="Bitiş"></div>
      <span class="small muted" id="rCmp"></span>
    </div></div>
    <div id="rKpis"></div>
    <div class="card"><div class="tabs" id="rTabs">${[['summary', 'Özet', 'dashboard'], ['products', 'Ürünler', 'box'], ['stores', 'Mağaza & Platform', 'store'], ['forecast', 'Tahmin', 'chart']].map(([v, l, ic]) => html`<button data-v="${v}" class="${v === view ? 'on' : ''}">${icon(ic)} ${l}</button>`)}</div><div id="rBody"></div></div>
  </div>`);
  const $ = (s) => ctx.el.querySelector(s);
  const fresh = (sel) => { const old = $(sel); const el = old.cloneNode(false); old.replaceWith(el); return el; };

  $('#rPreset').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (!b) return; preset = b.dataset.p; savePref({ preset }); [from, to] = rangeOf(preset); load(); });
  ctx.el.querySelector('.card-b').addEventListener('change', (e) => {
    if (e.target.id !== 'rFrom' && e.target.id !== 'rTo') return;
    const f = $('#rFrom').value, t = $('#rTo').value;
    if (!f || !t) return;
    from = f <= t ? f : t; to = f <= t ? t : f;
    if (diffDays(from, to) > 366) { from = addDays(to, -365); toast('En fazla 1 yıllık aralık seçilebilir', 'err'); }
    preset = ''; load();
  });
  $('#rTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; view = b.dataset.v; $('#rTabs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
  ctx.actions.querySelector('#rSheet').addEventListener('click', sheetDialog);
  ctx.actions.querySelector('#rRefresh').addEventListener('click', async (e) => { const btn = e.currentTarget; busy(btn, true, 'Okunuyor…'); hist = null; fcCache = null; logs = null; await load(); busy(btn, false); });

  // ------------------------------------------------------------ veri
  function sumDays(days) {
    const R = { days, orders: 0, units: 0, campaignOrders: 0, withData: 0, products: new Map(), stores: new Map(), archive: false, unmatched: 0 };
    for (const d of days) {
      if (d.has) R.withData++;
      R.orders += d.orders || 0; R.units += d.units || 0; R.campaignOrders += d.campaignOrders || 0; R.unmatched += d.unmatched || 0;
      if (d.archive) R.archive = true;
      for (const [id, v] of Object.entries(d.p || {})) { const x = R.products.get(id) || { units: 0, orders: 0, campaign: 0 }; x.units += v[0]; x.orders += v[1]; x.campaign += v[2] || 0; R.products.set(id, x); }
      for (const [k, v] of Object.entries(d.st || {})) { const x = R.stores.get(k) || { orders: 0, units: 0, name: v[2], platform: v[3] }; x.orders += v[0]; x.units += v[1]; R.stores.set(k, x); }
    }
    return R;
  }
  async function load() {
    mount($('#rPreset'), html`${PRESETS.map(([k, l]) => html`<button type="button" data-p="${k}" class="${preset === k ? 'on' : ''}">${l}</button>`)}`);
    $('#rFrom').value = from; $('#rTo').value = to;
    const len = diffDays(from, to);
    const pFrom = addDays(from, -len), pTo = addDays(from, -1);
    $('#rCmp').textContent = `Karşılaştırma: ${trDate(pFrom)} – ${trDate(pTo)}`;
    mount($('#rBody'), html`<div class="loading"><div class="spin"></div><span>Satışlar hesaplanıyor…</span></div>`);
    try {
      const r = await fetchSalesDaily(pFrom, to);
      if (!ctx.isCurrent()) return;
      products = r.products;
      cur = sumDays(r.days.slice(len));
      prev = sumDays(r.days.slice(0, len));
    } catch (e) {
      mount($('#rBody'), html`<div class="callout err">${icon('alert')}<div class="c"><b>Satışlar okunamadı</b>${e.message}</div></div>`);
      return;
    }
    drawKpis(); draw();
  }
  async function loadHistory() {
    if (hist) return hist;
    // Tahmin sitedeki tüm satış geçmişini kullanır
    const r = await fetchAllSales();
    products = r.products;
    hist = { start: r.days.length ? r.days[0].date : addDays(today(), -1), end: addDays(today(), -1), days: r.days };
    return hist;
  }
  async function loadLogs() {
    if (logs) return logs;
    try { logs = (await api.get('forecast/log')).logs || []; } catch { logs = []; }
    return logs;
  }

  const pById = () => new Map(products.map((p) => [p.id, p]));
  const delta = (a, b) => (b ? a / b - 1 : null);
  const deltaBadge = (a, b) => { const d = delta(a, b); if (d == null) return ''; return html`<span class="badge ${d > 0.02 ? 'ok' : d < -0.02 ? 'err' : ''}">${pctTxt(d)}</span>`; };

  function drawKpis() {
    const D = Math.max(1, cur.withData || cur.days.length), PD = Math.max(1, prev.withData || prev.days.length);
    const upo = cur.orders ? cur.units / cur.orders : 0, pupo = prev.orders ? prev.units / prev.orders : 0;
    mount($('#rKpis'), html`<div class="kpis">
      <div class="kpi"><div class="l">${icon('receipt')}Sipariş ${deltaBadge(cur.orders, prev.orders)}</div><div class="v">${n(cur.orders)}</div><div class="s">önceki dönem ${n(prev.orders)}</div></div>
      <div class="kpi"><div class="l">${icon('box')}Satılan ürün ${deltaBadge(cur.units, prev.units)}</div><div class="v">${n(cur.units)}</div><div class="s">önceki dönem ${n(prev.units)}</div></div>
      <div class="kpi"><div class="l">Günlük ortalama ${deltaBadge(cur.orders / D, prev.orders / PD)}</div><div class="v">${num1(cur.orders / D)}</div><div class="s">sipariş/gün · ${num1(cur.units / D)} ürün/gün</div></div>
      <div class="kpi"><div class="l">Sipariş başına ürün</div><div class="v">${num1(upo)}</div><div class="s">önceki ${num1(pupo)}</div></div>
      <div class="kpi hide-m"><div class="l">${icon('gift')}Kampanyalı sipariş</div><div class="v">${n(cur.campaignOrders)}</div><div class="s">%${cur.orders ? Math.round((cur.campaignOrders / cur.orders) * 100) : 0}</div></div>
    </div>${cur.archive ? html`<div class="small muted" style="margin-top:6px">${icon('info')} Seçili dönemde yalnızca özet olarak arşivlenmiş günler var; o günlerin mağaza kırılımı eksik olabilir.</div>` : ''}`);
  }

  function draw() {
    if (!cur) return;
    if (view === 'summary') return drawSummary();
    if (view === 'products') return drawProducts();
    if (view === 'stores') return drawStores();
    if (view === 'forecast') return drawForecast();
  }

  function groupBy(R, field) {
    const P = pById(), m = new Map();
    for (const [id, x] of R.products) { const k = (P.get(id) || {})[field] || '(belirsiz)'; m.set(k, (m.get(k) || 0) + x.units); }
    return m;
  }
  function drawSummary() {
    const body = fresh('#rBody');
    const P = pById();
    // Ürün seçimi: boş = tüm ürünler. Satışı olanlar en üstte (çoktan aza)
    const sold = [...new Set([...cur.products.keys(), ...prev.products.keys()])].sort((a, b) => ((cur.products.get(b) || {}).units || 0) - ((cur.products.get(a) || {}).units || 0));
    const rest = products.filter((p) => !sold.includes(p.id) && p.active !== false).map((p) => p.id);
    if (prod && !P.has(prod) && !sold.includes(prod)) prod = '';
    const pname = (id) => (P.get(id) || { name: id }).name;
    const val = (d) => (prod ? ((d.p || {})[prod] || [0])[0] : d.orders || 0);
    const unitWord = prod ? 'adet' : 'sipariş';
    const chart = barChart(cur.days.map((d) => ({ key: d.date, label: trDate(d.date).slice(0, 5), a: val(d), b: 0, title: prod ? `${trDate(d.date, true)}: ${n(val(d))} adet ${pname(prod)}` : `${trDate(d.date, true)}: ${n(d.orders)} sipariş · ${n(d.units)} ürün` })), { h: 220 });
    // Haftanın günü (veri olan günlerin ortalaması)
    const wd = Array.from({ length: 7 }, () => ({ v: 0, c: 0 }));
    for (const d of cur.days) if (d.has) { const w = wd[parseYmd(d.date).getDay()]; w.v += val(d); w.c++; }
    const order = [1, 2, 3, 4, 5, 6, 0];
    const maxW = Math.max(1, ...wd.map((w) => (w.c ? w.v / w.c : 0)));
    const tot = Math.max(1, cur.units);
    const mini = (rows, prevMap) => html`<table class="t"><tbody>${rows.slice(0, 12).map(([k, v]) => html`<tr><td>${k}</td><td class="num">${n(v)}</td><td class="num muted small">%${Math.round((v / tot) * 100)}</td><td class="num">${deltaBadge(v, prevMap.get(k) || 0)}</td></tr>`)}</tbody></table>`;
    let side;
    if (prod) {
      const c = cur.products.get(prod) || { units: 0, orders: 0, campaign: 0 }, pv = prev.products.get(prod) || { units: 0, orders: 0 };
      const D = Math.max(1, cur.withData || cur.days.length);
      const meta = P.get(prod) || {};
      const row = (l, v) => html`<tr><td class="muted">${l}</td><td class="num"><b>${v}</b></td></tr>`;
      side = html`<div><b class="small">${pname(prod)}</b><div class="muted xs">${[meta.sku, meta.brand, meta.category].filter(Boolean).join(' · ')}</div><table class="t"><tbody>
        ${row('Satılan adet', html`${n(c.units)} ${deltaBadge(c.units, pv.units)}`)}${row('Önceki dönem', n(pv.units))}${row('Sipariş', n(c.orders))}${row('Günlük ortalama', num1(c.units / D) + ' adet')}
        ${row('Sipariş başına', c.orders ? num1(c.units / c.orders) + ' adet' : '—')}${row('Kampanya hediyesi', n(c.campaign))}${row('Toplam satıştaki payı', '%' + ((c.units / tot) * 100).toLocaleString('tr-TR', { maximumFractionDigits: 1 }))}
      </tbody></table><a class="small" href="#/product?id=${encodeURIComponent(prod)}">Ürün sayfasını aç →</a></div>`;
    } else {
      const brands = [...groupBy(cur, 'brand').entries()].sort((a, b) => b[1] - a[1]);
      const cats = [...groupBy(cur, 'category').entries()].sort((a, b) => b[1] - a[1]);
      side = html`<div><b class="small">Marka (ürün adedi)</b>${brands.length ? mini(brands, groupBy(prev, 'brand')) : emptyState('tag', 'Veri yok', '')}</div>
        <div><b class="small">Kategori (ürün adedi)</b>${cats.length ? mini(cats, groupBy(prev, 'category')) : emptyState('tag', 'Veri yok', '')}</div>`;
    }
    mount(body, html`<div class="card-b" style="padding-bottom:0"><label class="row wrap" style="gap:8px"><span class="small muted">Ürün:</span><select class="input" id="rProd" style="max-width:360px;flex:1 1 220px;min-width:0">
        <option value="">Tüm ürünler (sipariş sayısı)</option>
        ${sold.length ? html`<optgroup label="Satışı olanlar">${sold.map((id) => html`<option value="${id}" ${prod === id ? 'selected' : ''}>${pname(id)} · ${n((cur.products.get(id) || {}).units || 0)}</option>`)}</optgroup>` : ''}
        ${rest.length ? html`<optgroup label="Bu dönemde satışı yok">${rest.map((id) => html`<option value="${id}" ${prod === id ? 'selected' : ''}>${pname(id)}</option>`)}</optgroup>` : ''}
      </select></label></div>
      <div class="card-b"><div class="small muted" style="margin-bottom:6px">${prod ? `Günlük satış adedi · ${pname(prod)}` : 'Günlük sipariş'}</div><div id="rChart"></div></div>
      <div class="card-b grid2" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px">
        <div><b class="small">Haftanın günü (ortalama ${unitWord})</b><table class="t"><tbody>${order.map((i) => { const w = wd[i]; const v = w.c ? w.v / w.c : 0; return html`<tr><td style="width:90px">${DOW[i]}</td><td><div style="height:8px;border-radius:4px;background:var(--brand);width:${Math.round((v / maxW) * 100)}%"></div></td><td class="num">${num1(v)}</td></tr>`; })}</tbody></table></div>
        ${side}
      </div>`);
    body.querySelector('#rChart').appendChild(chart);
    body.querySelector('#rProd').addEventListener('change', (e) => { prod = e.target.value; drawSummary(); });
  }

  function drawProducts() {
    const P = pById(), D = Math.max(1, cur.withData || cur.days.length);
    const words = fold(q).split(' ').filter(Boolean);
    let rows = [...new Set([...cur.products.keys(), ...prev.products.keys()])].map((id) => {
      const c = cur.products.get(id) || { units: 0, orders: 0, campaign: 0 }, p = prev.products.get(id) || { units: 0, orders: 0 };
      const meta = P.get(id) || { name: id };
      return { id, meta, units: c.units, orders: c.orders, campaign: c.campaign, prev: p.units, change: delta(c.units, p.units), daily: c.units / D, perOrder: c.orders ? c.units / c.orders : 0 };
    });
    if (words.length) rows = rows.filter((r) => { const t = fold([r.meta.name, r.meta.sku, r.meta.brand, r.meta.category].join(' ')); return words.every((w) => t.includes(w)); });
    rows.sort((a, b) => b.units - a.units || collator.compare(a.meta.name || '', b.meta.name || ''));
    const tot = Math.max(1, cur.units);
    const body = fresh('#rBody');
    mount(body, html`<div class="card-b" style="padding-bottom:0"><input class="input" id="rQ" placeholder="Ürün ara…" value="${q}" style="max-width:320px;width:100%"></div>
      <div class="tw" style="max-height:70vh"><table class="t mc"><thead><tr><th>Ürün</th><th class="num">Adet</th><th class="num">Pay</th><th class="num">Sipariş</th><th class="num">Günlük</th><th class="num">Sipariş başı</th><th class="num">Önceki dönem</th><th class="num">Değişim</th></tr></thead><tbody>
      ${rows.length ? rows.map((r) => html`<tr><td class="mc-main"><a href="#/product?id=${encodeURIComponent(r.id)}">${r.meta.name}</a><div class="muted xs">${[r.meta.brand, r.meta.category].filter(Boolean).join(' · ')}</div></td>
        <td class="num big mc-stock" data-l="Adet">${n(r.units)}</td><td class="num small muted" data-l="Pay">%${((r.units / tot) * 100).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}</td><td class="num" data-l="Sipariş">${n(r.orders)}</td>
        <td class="num" data-l="Günlük">${num1(r.daily)}</td><td class="num" data-l="Sipariş başı">${r.perOrder ? num1(r.perOrder) : '—'}</td><td class="num" data-l="Önceki">${n(r.prev)}</td><td class="num" data-l="Değişim">${deltaBadge(r.units, r.prev) || (r.units ? html`<span class="badge info">yeni</span>` : '')}</td></tr>`)
      : html`<tr><td colspan="8">${emptyState('box', 'Satış yok', 'Seçili dönemde yüklenmiş etiket bulunamadı.')}</td></tr>`}
      </tbody></table></div>`);
    const inp = body.querySelector('#rQ');
    inp.addEventListener('input', (e) => { q = e.target.value; const pos = e.target.selectionStart; drawProducts(); const i2 = $('#rQ'); i2.focus(); i2.setSelectionRange(pos, pos); });
  }

  function drawStores() {
    const rows = [...cur.stores.entries()].map(([k, x]) => ({ k, ...x, prev: (prev.stores.get(k) || {}).orders || 0 })).sort((a, b) => b.orders - a.orders);
    const plat = new Map(), pplat = new Map();
    for (const x of cur.stores.values()) { const k = x.platform || 'diger'; const c = plat.get(k) || { orders: 0, units: 0 }; c.orders += x.orders; c.units += x.units; plat.set(k, c); }
    for (const x of prev.stores.values()) { const k = x.platform || 'diger'; pplat.set(k, (pplat.get(k) || 0) + x.orders); }
    const tot = Math.max(1, cur.orders);
    const body = fresh('#rBody');
    mount(body, html`<div class="card-b"><b class="small">Platform</b><table class="t mc"><thead><tr><th>Platform</th><th class="num">Sipariş</th><th class="num">Pay</th><th class="num">Ürün</th><th class="num">Değişim</th></tr></thead><tbody>
      ${[...plat.entries()].sort((a, b) => b[1].orders - a[1].orders).map(([k, x]) => html`<tr><td class="mc-main">${pLabel(k)}</td><td class="num big mc-stock" data-l="Sipariş">${n(x.orders)}</td><td class="num small muted" data-l="Pay">%${Math.round((x.orders / tot) * 100)}</td><td class="num" data-l="Ürün">${n(x.units)}</td><td class="num" data-l="Değişim">${deltaBadge(x.orders, pplat.get(k) || 0)}</td></tr>`)}
      </tbody></table></div>
      <div class="tw" style="max-height:60vh"><table class="t mc"><thead><tr><th>Mağaza</th><th class="num">Sipariş</th><th class="num">Pay</th><th class="num">Ürün</th><th class="num">Önceki dönem</th><th class="num">Değişim</th></tr></thead><tbody>
      ${rows.length ? rows.map((x) => html`<tr><td class="mc-main">${x.name}<div class="muted xs">${pLabel(x.platform)}</div></td><td class="num big mc-stock" data-l="Sipariş">${n(x.orders)}</td><td class="num small muted" data-l="Pay">%${Math.round((x.orders / tot) * 100)}</td><td class="num" data-l="Ürün">${n(x.units)}</td><td class="num" data-l="Önceki">${n(x.prev)}</td><td class="num" data-l="Değişim">${deltaBadge(x.orders, x.prev)}</td></tr>`)
      : html`<tr><td colspan="6">${emptyState('store', 'Veri yok', '')}</td></tr>`}</tbody></table></div>`);
  }

  // ------------------------------------------------------------ tahmin
  async function computeForecasts() {
    if (fcCache) return fcCache;
    const hst = await loadHistory();
    const lg = await loadLogs();
    // Baştaki ve sondaki etiket yüklenmemiş günler sayılmaz (henüz yüklenmemiş gün "0 satış" sanılmasın)
    const first = hst.days.findIndex((d) => d.has);
    let last = hst.days.length - 1;
    while (last >= 0 && !hst.days[last].has) last--;
    const days = first < 0 ? [] : hst.days.slice(first, last + 1);
    const end = days.length ? days[days.length - 1].date : hst.end;
    const dow0 = days.length ? parseYmd(days[0].date).getDay() : 0;
    const P = pById();
    const byDate = new Map(hst.days.map((d) => [d.date, d]));
    const actual = (id, d) => { const x = byDate.get(d); if (!x || !x.has) return null; return id === '__total' ? x.orders : ((x.p || {})[id] || [0])[0]; };
    const sc = scoreLogs(lg, actual, end, addDays);
    const totals = new Map();
    for (const d of days) for (const [id, v] of Object.entries(d.p || {})) totals.set(id, (totals.get(id) || 0) + v[0]);
    const ids = [...totals.entries()].filter(([, u]) => u > 0).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([id]) => id);
    const mk = (id, y) => { const s = sc.byId.get(id); const bias = s && s.act >= 20 ? s.bias : 1; return { id, f: forecast(y, dow0, H, { bias }), past: s || null, y }; };
    const total = mk('__total', days.map((d) => d.orders || 0));
    const items = ids.map((id) => ({ ...mk(id, days.map((d) => ((d.p || {})[id] || [0])[0])), meta: P.get(id) || { name: id } }));
    fcCache = { total, items, days, start: days.length ? days[0].date : end, end, overall: sc.overall, logged: lg.some((x) => x.date === today()) };
    // Bugünün tahminini bir kez kaydet: ileride gerçekleşenle karşılaştırılıp sapma düzeltilir
    if (!fcCache.logged && days.length >= 14) {
      const start = addDays(end, 1);
      api.post('forecast/log', { items: [{ id: '__total', method: total.f.best, f: total.f.fc, start }, ...items.map((x) => ({ id: x.id, method: x.f.best, f: x.f.fc, start }))] }).then(() => { fcCache.logged = true; logs = null; }).catch(() => {});
    }
    return fcCache;
  }

  function lineChart(y, fc, band, start) {
    const W = 760, Hh = 220, pad = { l: 40, r: 10, t: 10, b: 24 };
    const all = [...y, ...fc];
    const max = Math.max(4, ...all, ...(band ? fc.map((v) => v * (1 + band)) : []));
    const N = all.length, iw = W - pad.l - pad.r, ih = Hh - pad.t - pad.b;
    const x = (i) => pad.l + (N <= 1 ? 0 : (i / (N - 1)) * iw), yy = (v) => pad.t + ih - (v / max) * ih;
    const path = (arr, off) => arr.map((v, i) => `${i ? 'L' : 'M'}${x(i + off).toFixed(1)},${yy(v).toFixed(1)}`).join('');
    let s = `<svg viewBox="0 0 ${W} ${Hh}" role="img">`;
    for (const f of [0, 0.5, 1]) s += `<line class="grid-l" x1="${pad.l}" x2="${W - pad.r}" y1="${yy(max * f)}" y2="${yy(max * f)}"/><text class="ax" x="${pad.l - 6}" y="${yy(max * f) + 3}" text-anchor="end">${Math.round(max * f).toLocaleString('tr-TR')}</text>`;
    if (band && fc.length) {
      const up = fc.map((v, i) => `${x(y.length + i).toFixed(1)},${yy(v * (1 + band)).toFixed(1)}`), lo = fc.map((v, i) => `${x(y.length + i).toFixed(1)},${yy(Math.max(0, v * (1 - band))).toFixed(1)}`).reverse();
      s += `<polygon class="band" points="${[...up, ...lo].join(' ')}"/>`;
    }
    s += `<path class="ln" d="${path(y, 0)}"/>`;
    if (fc.length) s += `<path class="ln fc" d="${path([y[y.length - 1] ?? 0, ...fc], y.length - 1)}"/><line class="today" x1="${x(y.length - 1)}" x2="${x(y.length - 1)}" y1="${pad.t}" y2="${pad.t + ih}"/>`;
    const step = Math.max(1, Math.ceil(N / 8));
    for (let i = 0; i < N; i += step) s += `<text class="ax" x="${x(i)}" y="${Hh - 6}" text-anchor="middle">${trDate(addDays(start, i)).slice(0, 5)}</text>`;
    return s + '</svg>';
  }
  const trendTxt = (f) => {
    if (f.change14 == null) return html`<span class="muted">—</span>`;
    const c = f.change14;
    return c > 0.1 ? html`<span class="badge ok">↑ yükseliyor ${pctTxt(c)}</span>` : c < -0.1 ? html`<span class="badge err">↓ düşüyor ${pctTxt(c)}</span>` : html`<span class="badge">→ yatay ${pctTxt(c)}</span>`;
  };
  const accTxt = (f) => (f.accuracy == null ? html`<span class="muted xs">veri az</span>` : html`<span class="badge ${f.accuracy >= 0.8 ? 'ok' : f.accuracy >= 0.6 ? 'warn' : 'err'}">%${Math.round(f.accuracy * 100)}</span>`);

  async function drawForecast() {
    const body = fresh('#rBody');
    mount(body, html`<div class="loading"><div class="spin"></div><span>Tüm satış geçmişi okunuyor ve tahmin hesaplanıyor…</span></div>`);
    let F;
    try { F = await computeForecasts(); } catch (e) { mount(body, html`<div class="callout err">${icon('alert')}<div class="c"><b>Tahmin hesaplanamadı</b>${e.message}</div></div>`); return; }
    if (!ctx.isCurrent() || view !== 'forecast') return;
    if (F.days.length < 14) { mount(body, html`<div class="card-b">${emptyState('chart', 'Tahmin için veri az', 'En az 14 günlük satış verisi gerekiyor.')}</div>`); return; }
    const T = F.total.f;
    const show = F.total.y.slice(-60);
    const ov = F.overall;
    mount(body, html`<div class="card-b">
        <div class="row wrap" style="gap:8px;margin-bottom:8px"><b>Toplam sipariş: son 60 gün ve sonraki ${H} gün tahmini</b><span class="spacer"></span>${trendTxt(T)}<span class="small muted">Geçmiş doğruluk ${accTxt(T)}</span></div>
        <div class="chart rp-chart">${raw(lineChart(show, T.fc, T.err, addDays(F.end, -(show.length - 1))))}</div>
        ${F.end < addDays(today(), -1) ? html`<div class="callout warn" style="margin:6px 0">${icon('alert')}<div class="c">Son etiket yüklenen gün ${trDate(F.end)}; sonraki günler henüz yüklenmediği için hesaba katılmadı. Tahmin ${trDate(addDays(F.end, 1))} tarihinden başlar.</div></div>` : ''}
        <div class="small muted" style="margin-top:6px">Sonraki 7 gün ≈ <b>${n(T.next7)}</b> sipariş · 30 gün ≈ <b>${n(T.next30)}</b> (son 30 gün ${n(T.last30)}) · günlük ≈ ${num1(T.daily)}${T.band ? ` (olası aralık ${num1(T.band[0])}–${num1(T.band[1])})` : ''} · yoğun günlerde ${n(T.p90)}'e kadar çıkabilir (en yüksek ${n(T.peak)}).</div>
        <details class="small muted" style="margin-top:8px"><summary>Nasıl tahmin ediliyor? (kendini nasıl düzeltiyor)</summary><div style="margin-top:6px;line-height:1.6">
          Dört yöntem denenir: ${Object.values(METHODS).map((m) => m.label).join(', ')}. Her biri son 4 haftada “o haftayı bilmiyormuş gibi” tahmin yapıp gerçekleşenle karşılaştırılır (geriye dönük test). Hatası en düşük olan(lar) ağırlıklı birleştirilir; her açılışta en yeni veriyle yeniden seçilir.
          Ayrıca her gün yapılan tahmin kaydedilir; gerçekleşen satışlar geldikçe karşılaştırılır ve tahmin sürekli fazla ya da az çıkıyorsa ürün bazında düzeltme katsayısı uygulanır.
          ${ov.wape != null ? html`<br><b>Kaydedilmiş tahminlerin gerçekleşenle karşılaştırması:</b> tahmin ${n(ov.fc)}, gerçekleşen ${n(ov.act)} → doğruluk %${Math.max(0, Math.round((1 - ov.wape) * 100))}.` : html`<br>Henüz gerçekleşenle karşılaştırılacak kayıtlı tahmin yok; birkaç gün sonra burada görünecek.`}
          <br>Seçilen yöntem (toplam): ${T.used.map(([id, w]) => `${METHODS[id].label} %${Math.round(w * 100)}`).join(', ')}${T.bias !== 1 ? ` · düzeltme ×${T.bias.toFixed(2)}` : ''}.</div></details>
      </div>
      <div class="tw" style="max-height:60vh"><table class="t mc"><thead><tr><th>Ürün</th><th class="num">Son 30 gün</th><th class="num">Günlük tahmin</th><th class="num">7 gün</th><th class="num">30 gün</th><th>Eğilim</th><th class="num">Yoğun gün</th><th>Doğruluk</th></tr></thead><tbody>
        ${F.items.map((x) => html`<tr><td class="mc-main">${x.meta.name}<div class="muted xs">${METHODS[x.f.best].label}${x.f.bias !== 1 ? ` · düzeltme ×${x.f.bias.toFixed(2)}` : ''}</div></td>
          <td class="num" data-l="Son 30 gün">${n(x.f.last30)}</td><td class="num big mc-stock" data-l="Günlük">${num1(x.f.daily)}</td><td class="num" data-l="7 gün">${n(x.f.next7)}</td><td class="num" data-l="30 gün">${n(x.f.next30)}</td>
          <td data-l="Eğilim">${trendTxt(x.f)}</td><td class="num" data-l="Yoğun gün" title="Son 60 günün en yoğun %10'luk günlerindeki satış (en yüksek ${n(x.f.peak)})">${n(x.f.p90)}</td><td data-l="Doğruluk">${accTxt(x.f)}</td></tr>`)}
      </tbody></table></div>
      <div class="card-b xs muted">Tahminler yalnızca geçmiş satış hızına dayanır; kampanya, stok bitmesi, fiyat değişikliği ve özel günler gibi etkileri bilemez. Bu yüzden karar verirken bir aralık olarak düşünün.</div>`);
  }

  // ------------------------------------------------------------ Google E-Tablolar dosyaları
  function sheetDialog() {
    modal({
      title: 'Google E-Tablolar için dosyalar',
      size: 'lg',
      body: html`<div class="stack small" style="line-height:1.6">
        <p>Site Google tablosuna hiçbir şey yazmaz; dosyaları siz yüklersiniz. Dosyalar sitedeki <b>tüm satış geçmişini</b> (gün gün, ürün ve mağaza bazında) ve güncel <b>kapasite/stok</b> bilgisini içerir.</p>
        <div class="card"><div class="card-b"><b>1) Kurulum dosyası (bir kez)</b>
          <div class="muted">Rapor (ürün seçimi + tarih aralığı), Ürünler, Kapasite, Mağazalar ve Veri sayfaları; formüller hazır.<br>Google Drive → Yeni → Dosya yükleme → dosyayı açın → Dosya → <b>Google E-Tablolar olarak kaydet</b>.</div>
          <button type="button" class="btn primary" data-dl="xlsx" style="margin-top:8px">${icon('download')}Kurulum dosyası (.xlsx)</button></div></div>
        <div class="card"><div class="card-b"><b>2) Her gün güncelleme</b>
          <div class="muted">E-tabloda alttan <b>Veri</b> sekmesini açın → Dosya → İçe aktar → Yükle → CSV'yi seçin → <b>Geçerli sayfayı değiştir</b> · Ayırıcı: Virgül · "Metni sayılara, tarihlere ve formüllere dönüştür" işaretli.<br>Dosya tüm geçmişi içerir ve eskisinin yerine geçer: yer sorunu olmaz, iki kez yüklenirse çift sayılmaz, rapor sayfaları kendiliğinden güncellenir.</div>
          <button type="button" class="btn" data-dl="csv" style="margin-top:8px">${icon('download')}Günlük güncelleme (.csv)</button></div></div>
        <div id="gsMsg"></div></div>`,
      onOpen: (d) => d.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-dl]'); if (!b) return;
        busy(b, true, 'Hazırlanıyor…');
        try {
          const data = await sheetData();
          if (b.dataset.dl === 'csv') await downloadCsv(data); else await downloadWorkbook(data);
          mount(d.querySelector('#gsMsg'), html`<div class="callout ${data.warn.length ? 'warn' : 'info'}">${icon(data.warn.length ? 'alert' : 'check')}<div class="c"><b>Dosya indirildi</b>${n(data.days)} günlük satış (${trDate(data.from)} – ${trDate(data.to)}) · ${n(data.rows.length - 1)} satır.${data.warn.map((w) => html`<div>${w}</div>`)}</div></div>`);
        } catch (err) { mount(d.querySelector('#gsMsg'), html`<div class="callout err">${icon('alert')}<div class="c"><b>Dosya hazırlanamadı</b>${err.message}</div></div>`); }
        busy(b, false);
      }),
    });
  }

  await load();
}
