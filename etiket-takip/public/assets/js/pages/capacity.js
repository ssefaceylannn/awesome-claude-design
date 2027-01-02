// Reçete & Kapasite (yalnızca bilgi): her ürünü satışa hazırlamak için hangi depo malzemesinden kaç adet gerektiği
// burada tanımlanır. Depo Stok Takip tablosundaki anlık malzeme stoku + Sipariş Stok tablosundaki hazır ürün stoku +
// sitedeki satış hızıyla "kaç tane yapabiliriz, kaç gün / kaç sipariş yeter" hesaplanır. Hiçbir tabloya yazılmaz.
import { html, mount, icon, n, toast, busy, emptyState, trDate, trDateTime, addDays, today, modal, confirmDialog, collator } from '../core/ui.js';
import { api, state, levelOf, fetchAllSales } from '../core/api.js';
import { parseTab, linkSheets, sheetStock, currentQty } from '../shared/inventory.js';
import { parseCsv } from '../shared/csv.js';
import { parseStockRows, matchStock } from '../shared/stock.js';
import { computeCapacity } from '../shared/capacity.js';
import { fold } from '../shared/text.js';

const PREF = 'et-capacity';
const loadPref = () => { try { return JSON.parse(localStorage.getItem(PREF) || '{}'); } catch { return {}; } };
const savePref = (p) => { try { localStorage.setItem(PREF, JSON.stringify({ ...loadPref(), ...p })); } catch { /* yok */ } };
const MODES = { made: 'Fabrikada hazırlanıyor', ready: 'Hazır alınıyor', skip: 'Takip edilmiyor', none: 'Reçete yok' };
const CRIT = 14, WARN = 30;
const num1 = (v) => (v >= 10 || v === 0 ? n(v) : v.toLocaleString('tr-TR', { maximumFractionDigits: 1 }));

export default async function capacityPage(ctx) {
  const pref = loadPref();
  let filter = pref.filter || 'recipe';
  let view = 'products';
  let q = '';
  let recipes = {}, parts = new Map(), partList = [], finished = null, finishedAt = '', depoAt = '', depoWarn = '', stockWarn = '';
  let sales = new Map(), salesDays = 0, salesFrom = '', salesTo = '', dailyOrders = 0;
  let result = null;
  const canEdit = levelOf('capacity') === 'edit';

  mount(ctx.actions, html`<button class="btn" id="cRefresh">${icon('refresh')}Yenile</button>`);
  mount(ctx.el, html`<div class="stack">
    <div class="callout info">${icon('info')}<div class="c"><b>Yalnızca bilgi amaçlıdır</b>Malzeme stokları Depo Stok Takip tablosundan, satışa hazır ürün stoku Sipariş Stok Kontrol tablosundan <b>yalnızca okunur</b>. Hiçbir tabloya yazılmaz, stok düşülmez. Reçeteler yalnızca bu sitede saklanır.</div></div>
    <div id="cHead"></div>
    <div class="card iv-filters"><div class="card-b row wrap" style="gap:10px">
      <input class="input" id="cQ" placeholder="Ürün ara…" style="flex:1 1 200px;min-width:0">
      <div class="seg" id="cFilter">${[['recipe', 'Reçetesi olanlar'], ['all', 'Tümü'], ['none', 'Reçete bekleyenler']].map(([k, l]) => html`<button type="button" data-f="${k}" class="${filter === k ? 'on' : ''}">${l}</button>`)}</div>
    </div></div>
    <div id="cKpis"></div>
    <div class="card"><div class="tabs" id="cTabs"><button data-v="products" class="on">${icon('box')} Ürünler</button><button data-v="parts">${icon('archive')} Malzemeler</button><button data-v="help">${icon('info')} Nasıl hesaplanır?</button></div><div id="cBody">${html`<div class="loading"><div class="spin"></div><span>Okunuyor…</span></div>`}</div></div>
  </div>`);
  const $ = (s) => ctx.el.querySelector(s);
  const fresh = (sel) => { const old = $(sel); const el = old.cloneNode(false); old.replaceWith(el); return el; };

  $('#cQ').addEventListener('input', (e) => { q = e.target.value; draw(); });
  $('#cFilter').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (!b) return; filter = b.dataset.f; savePref({ filter }); $('#cFilter').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
  $('#cTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; view = b.dataset.v; $('#cTabs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
  ctx.actions.querySelector('#cRefresh').addEventListener('click', async (e) => { const btn = e.currentTarget; busy(btn, true, 'Okunuyor…'); await loadAll(true); busy(btn, false); });

  // ------------------------------------------------------------ veri
  async function loadDepo(force) {
    depoWarn = '';
    try {
      let want = [];
      try { const c = await api.get('inv/depo/config'); want = (c.tabs || []).map((t) => t.name).filter(Boolean); } catch { /* ayar okunamazsa görünür sayfalar */ }
      const r = await api.get(`inv/depo/sheets${force ? '?force=1' : ''}`);
      depoAt = r.at || '';
      if (r.stale) depoWarn = 'Google şu an yanıt vermedi; son okunan depo verisi kullanılıyor.';
      const tabs = [];
      for (const ws of r.sheets || []) {
        if (want.length ? !want.includes(ws.name) : ws.hidden) continue;
        tabs.push({ t: { name: ws.name }, p: parseTab(ws.name, ws.rows) });
      }
      linkSheets(tabs);
      const use = tabs.filter((x) => !x.dupOf);
      const list = sheetStock(use, use.flatMap((x) => x.p.moves));
      parts = new Map(list.map((x) => [x.key, { qty: currentQty(x), name: x.name, unit: x.unit, sku: x.sku, brand: x.brand, category: x.category }]));
      partList = list.filter((x) => x.name).map((x) => ({ key: x.key, name: x.name, sku: x.sku || '', brand: x.brand || '', category: x.category || '', qty: currentQty(x), unit: x.unit || '' })).sort((a, b) => collator.compare(a.name, b.name));
    } catch (e) {
      parts = new Map(); partList = [];
      depoWarn = 'Depo Stok Takip tablosu okunamadı: ' + e.message;
    }
  }
  async function loadFinished() {
    stockWarn = ''; finished = null;
    try {
      const r = await api.get('stock');
      if (!r.configured) { stockWarn = 'Sipariş Stok Kontrol tablosu bağlı değil; satışa hazır stok 0 sayılır.'; return; }
      const m = matchStock(state.config.products, parseStockRows(parseCsv(r.csv)));
      finished = new Map([...m.entries()].map(([id, x]) => [id, x.qty || 0]));
      finishedAt = r.fetchedAt || '';
    } catch (e) { stockWarn = 'Sipariş stok tablosu okunamadı: ' + e.message; }
  }
  async function loadSales() {
    // Bugün henüz bitmediği için dahil edilmez
    salesTo = addDays(today(), -1);
    salesFrom = salesTo;
    try {
      const { days } = await fetchAllSales();
      // Baştaki ve sondaki etiket yüklenmemiş günler sayılmaz (henüz yüklenmemiş gün satışı düşük göstermesin)
      const first = days.findIndex((d) => d.has);
      let last = days.length - 1;
      while (last >= 0 && !days[last].has) last--;
      const used = first < 0 ? [] : days.slice(first, last + 1);
      salesDays = Math.max(1, used.length);
      sales = new Map();
      let orders = 0;
      for (const d of used) {
        orders += d.orders || 0;
        for (const [id, v] of Object.entries(d.p || {})) { const s = sales.get(id) || { units: 0, orders: 0 }; s.units += v[0]; s.orders += v[1]; sales.set(id, s); }
      }
      dailyOrders = orders / salesDays;
      if (used.length) { salesFrom = used[0].date; salesTo = used[used.length - 1].date; }
    } catch (e) {
      sales = new Map(); salesDays = 1;
      toast('Satış verisi okunamadı: ' + e.message, 'err');
    }
  }
  async function loadAll(force) {
    const r = await api.get('recipes').catch((e) => { toast(e.message, 'err'); return { recipes: {} }; });
    recipes = r.recipes || {};
    await Promise.all([loadDepo(force), loadFinished(), loadSales()]);
    if (!ctx.isCurrent()) return;
    compute();
  }
  function compute() {
    const products = state.config.products.filter((p) => p.active !== false || recipes[p.id]);
    result = computeCapacity({ products, recipes, parts, finished: finished || new Map(), sales, days: salesDays });
    drawHead(); draw();
  }

  // ------------------------------------------------------------ çizim
  function drawHead() {
    const warn = [depoWarn, stockWarn].filter(Boolean);
    mount($('#cHead'), html`${warn.map((w) => html`<div class="callout warn" style="margin-bottom:8px">${icon('alert')}<div class="c">${w}</div></div>`)}
      <details class="iv-info small muted"><summary>${partList.length ? `${n(partList.length)} depo malzemesi` : 'Depo verisi yok'} · satış ${trDate(salesFrom)} – ${trDate(salesTo)} (${salesDays} gün) <span class="xs">(ayrıntı)</span></summary>
        <div class="xs" style="margin-top:6px">Depo tablosu okundu: ${depoAt ? trDateTime(depoAt) : '—'} · Sipariş stok tablosu: ${finishedAt ? trDateTime(finishedAt) : '—'} · Günlük ortalama ${num1(dailyOrders)} sipariş. Satış hızı, siteye yüklenmiş tüm etiketlerden (ilk günden dünkü güne kadar, kampanya hediyeleri dahil) hesaplanır; bugün dahil değildir.</div></details>`);
    const rows = result.rows.filter((r) => r.mode === 'made' || r.mode === 'ready');
    const crit = rows.filter((r) => r.daysLeft < CRIT).length, warnN = rows.filter((r) => r.daysLeft >= CRIT && r.daysLeft < WARN).length;
    const waiting = result.rows.filter((r) => r.mode === 'none' && r.units > 0).length;
    mount($('#cKpis'), html`<div class="kpis">
      <div class="kpi"><div class="l">${icon('box')}Takip edilen ürün</div><div class="v">${n(rows.length)}</div><div class="s">reçeteli / hazır alınan</div></div>
      <div class="kpi"><div class="l">${icon('alert')}Kritik</div><div class="v" style="color:var(--danger)">${n(crit)}</div><div class="s">${CRIT} günden az yeter</div></div>
      <div class="kpi"><div class="l">Yakında</div><div class="v" style="color:var(--warn)">${n(warnN)}</div><div class="s">${CRIT}–${WARN} gün</div></div>
      <div class="kpi"><div class="l">${icon('edit')}Reçete bekleyen</div><div class="v">${n(waiting)}</div><div class="s">satışı olan, reçetesi yok</div></div>
    </div>`);
  }
  const daysBadge = (d) => (d === Infinity ? html`<span class="badge">satış yok</span>` : html`<span class="badge ${d < CRIT ? 'err' : d < WARN ? 'warn' : 'ok'}">${n(Math.floor(d))} gün</span>`);
  const until = (d) => (d === Infinity || d > 3650 ? '—' : trDate(addDays(today(), Math.floor(d))));

  function draw() {
    if (!result) return;
    if (view === 'parts') return drawParts();
    if (view === 'help') return drawHelp();
    const words = fold(q).split(' ').filter(Boolean);
    let rows = result.rows.filter((r) => (filter === 'recipe' ? r.mode === 'made' || r.mode === 'ready' : filter === 'none' ? r.mode === 'none' : true));
    if (words.length) rows = rows.filter((r) => { const t = fold([r.product.name, r.product.sku, r.product.brand, r.product.category].join(' ')); return words.every((w) => t.includes(w)); });
    const rank = (r) => (r.mode === 'made' || r.mode === 'ready' ? 0 : r.mode === 'none' ? 1 : 2);
    rows.sort((a, b) => rank(a) - rank(b) || (a.daysLeft === b.daysLeft ? b.daily - a.daily : a.daysLeft - b.daysLeft) || collator.compare(a.product.name, b.product.name));
    const body = fresh('#cBody');
    mount(body, html`<div class="tw" style="max-height:70vh"><table class="t mc"><thead><tr><th>Ürün</th><th class="num">Satışa hazır stok</th><th class="num">Yapılabilir</th><th class="num">Toplam</th><th class="num">Günlük satış</th><th>Yeter</th><th class="num">Karşılar</th>${canEdit ? html`<th></th>` : ''}</tr></thead><tbody>
      ${rows.length ? rows.map((r) => html`<tr>
        <td class="mc-main"><b>${r.product.name}</b><div class="muted xs">${[r.product.sku, r.product.brand].filter(Boolean).join(' · ')}</div><div class="row wrap" style="gap:6px;margin-top:3px"><span class="badge ${r.mode === 'made' ? 'info' : r.mode === 'ready' ? 'violet' : ''}">${MODES[r.mode]}</span>${(r.mode === 'made' && r.items.length) || (r.mode === 'ready' && r.rec.ready) ? html`<button type="button" class="btn ghost sm" data-info="${r.id}" title="Malzeme ayrıntısı">${icon('info')}${r.mode === 'made' ? `Malzemeler (${r.items.length})` : 'Ayrıntı'}</button>` : ''}</div></td>
        <td class="num" data-l="Satışa hazır stok">${finished ? n(r.finished || 0) : '—'}</td>
        <td class="num" data-l="Yapılabilir">${r.mode === 'made' ? n(r.makeable) : r.mode === 'ready' && r.rec.ready ? '+' + n(r.readyStock) : '—'}</td>
        <td class="num big mc-stock" data-l="Toplam">${n(r.total)}</td>
        <td class="num" data-l="Günlük satış">${num1(r.daily)}${r.perOrder ? html`<div class="muted xs nowrap">sipariş başı ${num1(r.perOrder)}</div>` : ''}</td>
        <td class="nowrap" data-l="Yeter">${daysBadge(r.daysLeft)}<div class="muted xs">${until(r.daysLeft)}</div></td>
        <td class="num" data-l="Karşılar">${r.ordersLeft == null ? '—' : html`${n(Math.floor(r.ordersLeft))} <span class="muted xs">sipariş</span>`}</td>
        ${canEdit ? html`<td class="nowrap">${r.mode === 'none' ? html`<button class="btn sm" data-edit="${r.id}">${icon('plus')}Reçete ekle</button>` : html`<button class="btn sm icon" data-edit="${r.id}" title="Reçeteyi düzenle" aria-label="Reçeteyi düzenle">${icon('edit')}</button>`}</td>` : ''}
      </tr>`) : html`<tr><td colspan="8">${emptyState('box', filter === 'recipe' ? 'Henüz reçete yok' : 'Ürün yok', filter === 'recipe' ? (canEdit ? '“Reçete bekleyenler” ya da “Tümü” sekmesinden bir ürün seçip “Reçete ekle” ile malzemelerini girin.' : 'Bir yöneticinin ürün reçetelerini girmesi gerekiyor.') : '')}</td></tr>`}
    </tbody></table></div>`);
    body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-edit]'); if (b) return editRecipe(b.dataset.edit);
      const inf = e.target.closest('[data-info]'); if (inf) showParts(inf.dataset.info);
    });
  }

  /** Bilgi kutusu: ürünün malzemeleri, stokları ve her birinin kaç ürüne yettiği */
  function showParts(pid) {
    const r = result.rows.find((x) => x.id === pid);
    if (!r) return;
    const body = r.mode === 'ready'
      ? html`<p class="small">Bu ürün hazır alınıyor. Depodaki hazır ürün: <b>${r.readyName}</b> · stok <b>${n(r.readyStock)}</b>. Bu stok, satışa hazır stokla birlikte toplama eklenir.</p>`
      : html`<div class="tw"><table class="t mc"><thead><tr><th>Malzeme</th><th class="num">Ürün başına</th><th class="num">Depo stoku</th><th class="num">Bu ürüne ayrılan</th><th class="num">Kaç ürüne yeter</th></tr></thead><tbody>
          ${r.items.map((x) => html`<tr><td class="mc-main">${x.name}${x.found ? '' : html` <span class="badge">depoda bulunamadı</span>`}</td><td class="num" data-l="Ürün başına">${num1(x.qty)}${x.unit ? ' ' + x.unit : ''}</td><td class="num" data-l="Depo stoku">${n(x.stock)}</td>
            <td class="num" data-l="Bu ürüne ayrılan">${x.shared ? html`${n(x.alloc)} <span class="muted xs">(%${Math.round(x.share * 100)})</span>` : html`<span class="muted">tamamı</span>`}</td><td class="num big mc-stock" data-l="Kaç ürüne yeter">${n(x.can)}</td></tr>`)}
        </tbody></table></div>
        <p class="small muted" style="margin-top:10px">Yapılabilir adet (<b>${n(r.makeable)}</b>) en az yeten malzemeye göre belirlenir${r.items.length > 1 && r.bottleneck ? html`: <b>${r.bottleneck.name}</b>` : ''}.${r.items.some((x) => x.shared) ? ' Birden çok üründe kullanılan malzemenin stoku, ürünlerin satış hızına göre paylaştırılır.' : ''}</p>`;
    modal({ title: `Malzemeler · ${r.product.name}`, size: 'lg', body });
  }

  function drawParts() {
    const words = fold(q).split(' ').filter(Boolean);
    const name = new Map(state.config.products.map((p) => [p.id, p.name]));
    let rows = result.components.slice();
    if (words.length) rows = rows.filter((c) => { const t = fold(c.name + ' ' + c.users.map((u) => name.get(u.id)).join(' ')); return words.every((w) => t.includes(w)); });
    rows.sort((a, b) => a.days - b.days || collator.compare(a.name, b.name));
    const R = new Map(result.rows.map((r) => [r.id, r]));
    const body = fresh('#cBody');
    mount(body, html`<div class="card-b muted xs" style="padding-bottom:0">Reçetelerde kullanılan depo malzemeleri. Bir malzeme birden çok üründe kullanılıyorsa stok, ürünlerin satış hızına göre paylaştırılır (çok satana daha çok ayrılır).</div>
      <div class="tw" style="max-height:70vh"><table class="t mc"><thead><tr><th>Malzeme</th><th class="num">Anlık stok</th><th>Kullanan ürünler (pay)</th><th class="num">Günlük tüketim</th><th>Yeter</th></tr></thead><tbody>
      ${rows.length ? rows.map((c) => html`<tr><td class="mc-main"><b>${c.name}</b>${c.found ? '' : html` <span class="badge err">depoda bulunamadı</span>`}</td>
        <td class="num big mc-stock" data-l="Anlık stok">${n(c.stock)}${c.unit ? html` <span class="muted xs">${c.unit}</span>` : ''}</td>
        <td class="small" data-l="Kullanan">${c.users.map((u) => { const it = R.get(u.id).items.find((x) => x.key === c.key); return html`<div class="nowrap">${name.get(u.id) || u.id}: ${num1(u.qty)} adet/ürün${c.users.length > 1 ? html` <span class="muted">· %${Math.round(it.share * 100)}</span>` : ''}</div>`; })}</td>
        <td class="num" data-l="Günlük tüketim">${num1(c.perDay)}</td><td data-l="Yeter">${daysBadge(c.days)}<div class="muted xs">${until(c.days)}</div></td></tr>`)
      : html`<tr><td colspan="5">${emptyState('archive', 'Reçetelerde malzeme yok', '')}</td></tr>`}
    </tbody></table></div>`);
  }

  function drawHelp() {
    const body = fresh('#cBody');
    mount(body, html`<div class="card-b small" style="line-height:1.7">
      <p><b>Yapılabilir</b> = reçetedeki her malzemenin stoku ÷ ürün başına adedi; en az olan belirler (darboğaz). Örnek: 4 blister + 1 kutu + 1 emniyet bandı; 4.000 blister, 900 kutu, 5.000 bant varsa 900 adet yapılabilir (kutu yetmiyor).</p>
      <p><b>Ortak malzeme</b>: aynı malzeme birkaç üründe kullanılıyorsa stok, ürünlerin günlük tüketimine göre (günlük satış × ürün başına adet) paylaştırılır. Çok satan ürün büyük payı alır; hiç satış yoksa eşit bölünür.</p>
      <p><b>Satışa hazır stok</b>: Sipariş Stok Kontrol sayfasındaki tablodan (KALAN) okunan hazır ürün. <b>Hazır alınıyor</b> seçilen ürünlerde depodaki hazır ürün de (seçildiyse) eklenir.</p>
      <p><b>Toplam</b> = satışa hazır stok + yapılabilir. <b>Günlük satış</b> = sitedeki tüm etiketlerdeki adet ÷ gün (ilk etiket gününden dünkü güne kadar). <b>Yeter</b> = toplam ÷ günlük satış. <b>Karşılar</b> = toplam ÷ sipariş başına düşen adet.</p>
      <p class="muted">Örnek: günde 900 adet satılıyor, sipariş başına 3 adet düşüyor, toplam 90.000 ise 100 gün yeter ve 30.000 sipariş karşılanır.</p></div>`);
  }

  // ------------------------------------------------------------ reçete düzenleme
  async function editRecipe(pid) {
    const p = state.config.products.find((x) => x.id === pid);
    if (!p) return;
    const cur = recipes[pid] || { mode: 'made', parts: [], ready: null, note: '' };
    let mode = cur.mode === 'ready' ? 'ready' : 'made';
    const label = (x) => `${x.name}${x.sku ? ' · ' + x.sku : ''} · stok ${n(x.qty)}`;
    const byLabel = new Map(partList.map((x) => [label(x), x]));
    const byKey = new Map(partList.map((x) => [x.key, x]));
    const show = (key, fallback) => { const x = byKey.get(key); return x ? label(x) : fallback || key; };
    const partRow = (x) => html`<div class="row cap-part" style="gap:6px;margin-bottom:6px"><input class="input" list="capParts" data-p="name" placeholder="Depo malzemesi ara…" value="${x ? show(x.key, x.name) : ''}" style="flex:1;min-width:0"><input class="input" type="number" min="0" step="any" data-p="qty" value="${x ? x.qty : 1}" style="width:80px" aria-label="Adet"><span class="small muted">adet</span><button type="button" class="btn ghost icon" data-rm title="Kaldır">${icon('trash')}</button></div>`;
    const v = await modal({
      title: `Reçete · ${p.name}`,
      size: 'lg',
      body: html`<datalist id="capParts">${partList.map((x) => html`<option value="${label(x)}"></option>`)}</datalist>
        <div class="seg" id="rmode" style="margin-bottom:12px">${['made', 'ready'].map((k) => html`<button type="button" data-m="${k}" class="${mode === k ? 'on' : ''}">${MODES[k]}</button>`)}</div>
        <div id="rMade" class="${mode === 'made' ? '' : 'hidden'}"><p class="small muted">Bu ürünün 1 adedini fabrikada satışa hazırlamak için hangi depo malzemesinden kaç adet kullanılıyor? (ör. 4 blister + 1 kutu + 1 emniyet bandı)</p><div id="rParts">${(cur.parts.length ? cur.parts : [null]).map(partRow)}</div><button type="button" class="btn sm" id="rAdd">${icon('plus')}Malzeme ekle</button></div>
        <div id="rReady" class="${mode === 'ready' ? '' : 'hidden'}"><p class="small muted">Ürün hazır alınıyor. Depo tablosunda hazır ürün olarak takip ediliyorsa seçin; stoku toplama eklenir (isteğe bağlı).</p><input class="input" list="capParts" id="rReadyIn" placeholder="Depodaki hazır ürün (isteğe bağlı)…" value="${cur.ready ? show(cur.ready.key, cur.ready.name) : ''}" style="width:100%"></div>
        <label class="small" style="display:block;margin-top:12px">Not (isteğe bağlı)<input class="input" id="rNote" value="${cur.note || ''}" maxlength="300" style="width:100%"></label>
        ${partList.length ? '' : html`<div class="callout warn" style="margin-top:10px">${icon('alert')}<div class="c">Depo malzeme listesi okunamadı; önce Depo Stok Kontrol tablosunun bağlı ve okunabilir olduğundan emin olun.</div></div>`}`,
      actions: [...(recipes[pid] ? [{ label: 'Reçeteyi sil', value: 'del', variant: 'danger' }] : []), { label: 'Vazgeç', value: 'cancel' }, { label: 'Kaydet', value: 'save', variant: 'primary' }],
      onOpen: (d) => {
        d.querySelector('#rmode').addEventListener('click', (e) => {
          const b = e.target.closest('[data-m]'); if (!b) return;
          mode = b.dataset.m;
          d.querySelectorAll('#rmode button').forEach((x) => x.classList.toggle('on', x === b));
          d.querySelector('#rMade').classList.toggle('hidden', mode !== 'made');
          d.querySelector('#rReady').classList.toggle('hidden', mode !== 'ready');
        });
        d.querySelector('#rAdd').addEventListener('click', () => { const w = document.createElement('div'); mount(w, partRow(null)); d.querySelector('#rParts').appendChild(w.firstElementChild); w.remove(); d.querySelector('#rParts').lastElementChild.querySelector('input').focus(); });
        d.querySelector('#rParts').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) b.closest('.cap-part').remove(); });
      },
      onSubmit: async (val, d) => {
        if (val === 'del') {
          if (!(await confirmDialog(`${p.name} ürününün reçetesi silinsin mi?`, { ok: 'Sil', danger: true }))) return false;
          const r = await api.del(`recipes/${encodeURIComponent(pid)}`);
          recipes = r.recipes;
          return true;
        }
        const payload = { mode, note: d.querySelector('#rNote').value, parts: [], ready: null };
        if (mode === 'made') {
          const bad = [];
          for (const row of d.querySelectorAll('.cap-part')) {
            const txt = row.querySelector('[data-p="name"]').value.trim();
            const qty = Number(String(row.querySelector('[data-p="qty"]').value).replace(',', '.'));
            if (!txt) continue;
            const x = byLabel.get(txt) || partList.find((y) => fold(y.name) === fold(txt) || (y.sku && fold(y.sku) === fold(txt)));
            if (!x) { bad.push(txt); continue; }
            if (!(qty > 0)) { toast(`${x.name}: adet 0'dan büyük olmalı`, 'err'); return false; }
            const same = payload.parts.find((y) => y.key === x.key);
            if (same) same.qty += qty; else payload.parts.push({ key: x.key, name: x.name, qty });
          }
          if (bad.length) { toast('Depo listesinde bulunamadı: ' + bad.join(', ') + ' — listeden seçin', 'err'); return false; }
          if (!payload.parts.length) { toast('En az bir malzeme seçin ya da “Hazır alınıyor” seçeneğini kullanın', 'err'); return false; }
        }
        if (mode === 'ready') {
          const txt = d.querySelector('#rReadyIn').value.trim();
          if (txt) {
            const x = byLabel.get(txt) || partList.find((y) => fold(y.name) === fold(txt));
            if (!x) { toast('Depo listesinde bulunamadı: ' + txt, 'err'); return false; }
            payload.ready = { key: x.key, name: x.name };
          }
        }
        const r = await api.put(`recipes/${encodeURIComponent(pid)}`, payload);
        recipes = r.recipes;
        return true;
      },
    });
    if (v === 'save' || v === 'del') { toast(v === 'del' ? 'Reçete silindi' : 'Reçete kaydedildi', 'ok'); compute(); }
  }

  await loadAll(false);
}
