// Marka / Kategori detayı: üstteki aramadan seçilen markanın ya da kategorinin ürünleri, seçili tarih aralığındaki
// satış (etiket + kampanya) ve sipariş sayıları; depo/envanter/sipariş ekranlarına kısayollar.
import { html, mount, icon, n, pct, addDays, rangeLabel, today, emptyState, collator } from './ui.js';
import { state, fetchOrders, getRange, setRange, levelOf } from './api.js';
import { aggregate } from '../shared/calc.js';
import { rangePicker } from './widgets.js';
import { exportTable } from './excel.js';

export function groupPage(field) {
  const L = field === 'brand' ? { one: 'Marka', other: 'category', otherL: 'Kategori' } : { one: 'Kategori', other: 'brand', otherL: 'Marka' };
  return async function page(ctx) {
    const name = String(ctx.params.name || '');
    const all = state.config.products.filter((p) => (p[field] || '') === name);
    document.querySelector('#topbar h1').textContent = `${L.one}: ${name || '—'}`;
    document.title = `${name} · ${L.one} · Etiket Takip`;
    if (!name || !all.length) {
      mount(ctx.el, emptyState('box', `${L.one} bulunamadı`, 'Üstteki aramadan başka bir arama yapın.'));
      return;
    }
    let { from, to } = getRange();
    if (from === to) { to = today(); from = addDays(to, -29); setRange(from, to); }
    let orders = [];
    let q = '', showPassive = false;
    const links = [
      levelOf('depo') !== 'none' ? html`<a class="btn sm" href="#/depo?${field}=${encodeURIComponent(name)}">${icon('store')}Depo stok</a>` : '',
      levelOf('envanter') !== 'none' ? html`<a class="btn sm" href="#/envanter?${field}=${encodeURIComponent(name)}">${icon('sheet')}Ürün envanter</a>` : '',
      field === 'brand' && levelOf('orders') !== 'none' ? html`<a class="btn sm" href="#/orders?q=${encodeURIComponent(name)}">${icon('receipt')}Siparişler</a>` : '',
      html`<button class="btn sm primary" id="xls">${icon('sheet')}Excel</button>`,
    ];
    mount(ctx.actions, html`${links}`);
    mount(ctx.el, html`<div class="stack">
      <div class="card"><div class="card-b row wrap" style="gap:12px;align-items:flex-end"><div id="range"></div>
        <div class="search" style="width:240px">${icon('search')}<input class="input sm" id="q" placeholder="Bu listede ara…"></div>
        <label class="row small" style="gap:6px"><input type="checkbox" id="pas"> Pasif ürünleri göster</label></div></div>
      <div id="kpis"></div>
      <div class="card"><div id="body"><div class="loading"><div class="spin"></div></div></div></div>
    </div>`);
    rangePicker(ctx.el.querySelector('#range'), { onChange: (f, t) => { from = f; to = t; load(); } });
    ctx.el.querySelector('#q').addEventListener('input', (e) => { q = e.target.value.toLocaleLowerCase('tr-TR'); render(); });
    ctx.el.querySelector('#pas').addEventListener('change', (e) => { showPassive = e.target.checked; render(); });
    ctx.actions.querySelector('#xls').addEventListener('click', () => {
      const rows = compute().rows;
      exportTable(`${field === 'brand' ? 'marka' : 'kategori'}-${name}-${today()}.xlsx`, `${L.one}: ${name} · ${rangeLabel(from, to)}`,
        [{ label: 'Ürün', width: 36 }, { label: 'SKU', width: 16 }, { label: L.otherL, width: 20 }, { label: 'Etiket adedi', num: true }, { label: 'Kampanya adedi', num: true }, { label: 'Toplam', num: true }, { label: 'Sipariş', num: true }, { label: 'Durum' }],
        rows.map((r) => [r.p.name, r.p.sku || '', r.p[L.other] || '', r.label, r.camp, r.total, r.orders, r.p.active === false ? 'Pasif' : 'Aktif']));
    });

    async function load() {
      mount(ctx.el.querySelector('#body'), html`<div class="loading"><div class="spin"></div><span>Yükleniyor…</span></div>`);
      try { orders = await fetchOrders(from, to); } catch (e) { return mount(ctx.el.querySelector('#body'), html`<div class="callout err">${icon('alert')}<div class="c">${e.message}</div></div>`); }
      if (ctx.isCurrent()) render();
    }
    function compute() {
      const R = aggregate(orders, state.ctx);
      const rows = all.map((p) => {
        const a = R.products.get(p.id) || { labelUnits: 0, campaignUnits: 0, orders: new Set() };
        return { p, label: a.labelUnits, camp: a.campaignUnits, total: a.labelUnits + a.campaignUnits, orders: a.orders.size };
      }).sort((x, y) => y.total - x.total || collator.compare(x.p.name, y.p.name));
      const ids = new Set(all.map((p) => p.id));
      const orderSet = new Set();
      for (const p of all) { const a = R.products.get(p.id); if (a) for (const o of a.orders) orderSet.add(o); }
      const grand = [...R.products.entries()].reduce((s, [, a]) => s + a.labelUnits + a.campaignUnits, 0);
      return { rows, ids, orders: orderSet.size, grand };
    }
    function render() {
      const D = compute();
      const total = D.rows.reduce((s, r) => s + r.total, 0);
      const others = new Map();
      for (const r of D.rows) { const k = r.p[L.other] || '(yok)'; others.set(k, (others.get(k) || 0) + r.total); }
      ctx.setSub(`${all.length} ürün · ${rangeLabel(from, to)}`);
      mount(ctx.el.querySelector('#kpis'), html`<div class="kpis">
        <div class="kpi hl"><div class="l">Toplam adet</div><div class="v">${n(total)}</div><div class="s">tüm satışların %${pct(total, D.grand)}'i</div></div>
        <div class="kpi"><div class="l">Sipariş</div><div class="v">${n(D.orders)}</div><div class="s">bu ${L.one.toLocaleLowerCase('tr-TR')}dan en az bir ürün</div></div>
        <div class="kpi"><div class="l">Ürün</div><div class="v">${n(all.filter((p) => p.active !== false).length)}</div><div class="s">${n(all.filter((p) => p.active === false).length)} pasif</div></div>
        <div class="kpi"><div class="l">${L.otherL} dağılımı</div><div class="small" style="margin-top:6px">${[...others.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => html`<div>${k}: <b>${n(v)}</b></div>`)}</div></div>
      </div>`);
      const rows = D.rows.filter((r) => (showPassive || r.p.active !== false) && (!q || `${r.p.name} ${r.p.sku || ''}`.toLocaleLowerCase('tr-TR').includes(q)));
      const max = Math.max(1, ...rows.map((r) => r.total));
      mount(ctx.el.querySelector('#body'), html`<div class="tw"><table class="t"><thead><tr><th>Ürün</th><th>SKU</th><th>${L.otherL}</th><th style="width:22%"></th><th class="num">Etiket</th><th class="num">Kampanya</th><th class="num">Toplam</th><th class="num">Sipariş</th></tr></thead><tbody>
        ${rows.length ? rows.map((r) => html`<tr><td><a href="#/product?id=${r.p.id}"><b>${r.p.name}</b></a>${r.p.active === false ? html` <span class="badge">pasif</span>` : ''}</td><td class="small muted">${r.p.sku || ''}</td>
          <td class="small">${r.p[L.other] ? html`<a href="#/${L.other === 'brand' ? 'brand' : 'category'}?name=${encodeURIComponent(r.p[L.other])}">${r.p[L.other]}</a>` : ''}</td>
          <td><div style="height:8px;border-radius:4px;background:var(--brand);width:${(r.total / max) * 100}%"></div></td>
          <td class="num">${n(r.label)}</td><td class="num">${r.camp ? n(r.camp) : ''}</td><td class="num big">${n(r.total)}</td><td class="num">${n(r.orders)}</td></tr>`)
        : html`<tr><td colspan="8">${emptyState('box', 'Ürün yok', '')}</td></tr>`}
      </tbody></table></div>`);
    }
    await load();
  };
}
