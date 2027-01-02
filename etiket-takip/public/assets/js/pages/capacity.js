// Malzeme & Kapasite (yalnızca bilgi): her ürünü satışa hazırlamak için hangi depo malzemesinden kaç adet gerektiği
// burada tanımlanır. Depo Stok Takip tablosundaki anlık malzeme stoku + Sipariş Stok tablosundaki hazır ürün stoku +
// sitedeki satış hızıyla "kaç tane yapabiliriz, kaç gün / kaç sipariş yeter" hesaplanır. Hiçbir tabloya yazılmaz.
import { html, mount, icon, n, toast, busy, emptyState, trDate, trDateTime, addDays, today, modal, confirmDialog, collator } from '../core/ui.js';
import { api, state, levelOf } from '../core/api.js';
import { loadCapacityInputs, capacityOf, rulesPreview } from '../core/capdata.js';
import { describeRule } from '../shared/caprules.js';
import { fold } from '../shared/text.js';

const PREF = 'et-capacity';
const loadPref = () => { try { return JSON.parse(localStorage.getItem(PREF) || '{}'); } catch { return {}; } };
const savePref = (p) => { try { localStorage.setItem(PREF, JSON.stringify({ ...loadPref(), ...p })); } catch { /* yok */ } };
const MODES = { made: 'Fabrikada hazırlanıyor', ready: 'Hazır alınıyor', skip: 'Takip edilmiyor', none: 'Malzeme girilmemiş' };
const CRIT = 14, WARN = 30;
const num1 = (v) => (v >= 10 || v === 0 ? n(v) : v.toLocaleString('tr-TR', { maximumFractionDigits: 1 }));

export default async function capacityPage(ctx) {
  const pref = loadPref();
  let filter = pref.filter || 'recipe';
  let view = 'products';
  let q = '';
  let recipes = {}, rules = [], parts = new Map(), partList = [], finished = null, finishedAt = '', depoAt = '', depoWarn = '', stockWarn = '';
  let sales = new Map(), salesDays = 0, salesFrom = '', salesTo = '', dailyOrders = 0;
  let result = null;
  const canEdit = levelOf('capacity') === 'edit';

  mount(ctx.actions, html`<button class="btn" id="cRefresh">${icon('refresh')}Yenile</button>`);
  mount(ctx.el, html`<div class="stack">
    <div class="callout info">${icon('info')}<div class="c"><b>Yalnızca bilgi amaçlıdır</b>Malzeme stokları Depo Stok Takip tablosundan, satışa hazır ürün stoku Sipariş Stok Kontrol tablosundan <b>yalnızca okunur</b>. Hiçbir tabloya yazılmaz, stok düşülmez. Malzeme eşleştirmeleri yalnızca bu sitede saklanır.<br>Eşleştirmesi girilmemiş ürünlerde site, ürün adına göre depo malzemelerini <b>otomatik eşleştirir</b> (ör. ürün adı geçen etiket ve kutular). Bunlar <span class="badge warn">Otomatik</span> işaretiyle hesaba katılır; doğruysa onaylayın, değilse düzeltin.</div></div>
    <div id="cHead"></div>
    <div class="card iv-filters"><div class="card-b row wrap" style="gap:10px">
      <input class="input" id="cQ" placeholder="Ürün ara…" style="flex:1 1 200px;min-width:0">
      <div class="seg" id="cFilter">${[['recipe', 'Takip edilen'], ['auto', 'Kontrol bekleyen'], ['none', 'Malzemesiz'], ['all', 'Tümü']].map(([k, l]) => html`<button type="button" data-f="${k}" class="${filter === k ? 'on' : ''}">${l}</button>`)}</div>
    </div></div>
    <div id="cKpis"></div>
    <div class="card"><div class="tabs" id="cTabs"><button data-v="products" class="on">${icon('box')} Ürünler</button><button data-v="parts">${icon('archive')} Malzemeler</button><button data-v="rules">${icon('edit')} Toplu kurallar</button><button data-v="help">${icon('info')} Nasıl hesaplanır?</button></div><div id="cBody">${html`<div class="loading"><div class="spin"></div><span>Okunuyor…</span></div>`}</div></div>
  </div>`);
  const $ = (s) => ctx.el.querySelector(s);
  const fresh = (sel) => { const old = $(sel); const el = old.cloneNode(false); old.replaceWith(el); return el; };

  $('#cQ').addEventListener('input', (e) => { q = e.target.value; draw(); });
  $('#cFilter').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (!b) return; filter = b.dataset.f; savePref({ filter }); $('#cFilter').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
  $('#cTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; view = b.dataset.v; $('#cTabs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
  ctx.actions.querySelector('#cRefresh').addEventListener('click', async (e) => { const btn = e.currentTarget; busy(btn, true, 'Okunuyor…'); await loadAll(true); busy(btn, false); });

  // ------------------------------------------------------------ veri
  let D = null;
  async function loadAll(force) {
    D = await loadCapacityInputs(force);
    if (!ctx.isCurrent()) return;
    if (D.recipeError) toast(D.recipeError, 'err');
    if (D.salesError) toast(D.salesError, 'err');
    ({ recipes, rules, parts, partList, finished, finishedAt, depoAt, depoWarn, stockWarn, sales, salesDays, salesFrom, salesTo, dailyOrders } = D);
    compute();
  }
  function compute() {
    D.recipes = recipes;
    D.rules = rules;
    result = capacityOf(D);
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
    const auto = result.rows.filter((r) => r.rec && r.rec.auto).length;
    mount($('#cKpis'), html`<div class="kpis">
      <div class="kpi"><div class="l">${icon('box')}Takip edilen ürün</div><div class="v">${n(rows.length)}</div><div class="s">malzemesi tanımlı / hazır alınan</div></div>
      <div class="kpi"><div class="l">${icon('alert')}Kritik</div><div class="v" style="color:var(--danger)">${n(crit)}</div><div class="s">${CRIT} günden az yeter</div></div>
      <div class="kpi"><div class="l">Yakında</div><div class="v" style="color:var(--warn)">${n(warnN)}</div><div class="s">${CRIT}–${WARN} gün</div></div>
      <div class="kpi"><div class="l">${icon('check')}Kontrol bekleyen</div><div class="v">${n(auto)}</div><div class="s">otomatik eşleşti</div></div>
      <div class="kpi"><div class="l">${icon('edit')}Malzeme bekleyen</div><div class="v">${n(waiting)}</div><div class="s">satışı olan, eşleşme yok</div></div>
    </div>`);
  }
  const daysBadge = (d) => (d === Infinity ? html`<span class="badge">satış yok</span>` : html`<span class="badge ${d < CRIT ? 'err' : d < WARN ? 'warn' : 'ok'}">${n(Math.floor(d))} gün</span>`);
  const until = (d) => (d === Infinity || d > 3650 ? '—' : trDate(addDays(today(), Math.floor(d))));

  function draw() {
    if (!result) return;
    if (view === 'parts') return drawParts();
    if (view === 'help') return drawHelp();
    if (view === 'rules') return drawRules();
    const words = fold(q).split(' ').filter(Boolean);
    let rows = result.rows.filter((r) => (filter === 'recipe' ? r.mode === 'made' || r.mode === 'ready' : filter === 'auto' ? !!(r.rec && r.rec.auto) : filter === 'none' ? r.mode === 'none' : true));
    if (words.length) rows = rows.filter((r) => { const t = fold([r.product.name, r.product.sku, r.product.brand, r.product.category].join(' ')); return words.every((w) => t.includes(w)); });
    const rank = (r) => (r.mode === 'made' || r.mode === 'ready' ? 0 : r.mode === 'none' ? 1 : 2);
    rows.sort((a, b) => rank(a) - rank(b) || (a.daysLeft === b.daysLeft ? b.daily - a.daily : a.daysLeft - b.daysLeft) || collator.compare(a.product.name, b.product.name));
    const body = fresh('#cBody');
    mount(body, html`<div class="tw" style="max-height:70vh"><table class="t mc"><thead><tr><th>Ürün</th><th class="num">Satışa hazır stok</th><th class="num">Yapılabilir</th><th class="num">Toplam</th><th class="num">Günlük satış</th><th>Yeter</th>${canEdit ? html`<th></th>` : ''}</tr></thead><tbody>
      ${rows.length ? rows.map((r) => html`<tr>
        <td class="mc-main"><b>${r.product.name}</b><div class="muted xs">${[r.product.sku, r.product.brand].filter(Boolean).join(' · ')}</div><div class="row wrap" style="gap:6px;margin-top:3px"><span class="badge ${r.mode === 'made' ? 'info' : r.mode === 'ready' ? 'violet' : ''}">${MODES[r.mode]}</span>${r.rec && r.rec.auto ? html`<span class="badge warn" title="Site ürün adına göre eşleştirdi; kontrol edilmedi">Otomatik · kontrol edin</span>` : ''}${(r.mode === 'made' && r.items.length) || (r.mode === 'ready' && r.rec.ready) ? html`<button type="button" class="btn ghost sm" data-info="${r.id}" title="Malzeme ayrıntısı">${icon('info')}${r.mode === 'made' ? `Malzemeler (${r.items.length})` : 'Ayrıntı'}</button>` : ''}</div></td>
        <td class="num" data-l="Satışa hazır stok">${finished ? n(r.finished || 0) : '—'}</td>
        <td class="num" data-l="Yapılabilir">${r.mode === 'made' ? n(r.makeable) : r.mode === 'ready' && r.rec.ready ? '+' + n(r.readyStock) : '—'}</td>
        <td class="num big mc-stock" data-l="Toplam">${n(r.total)}</td>
        <td class="num" data-l="Günlük satış">${num1(r.daily)}${r.perOrder ? html`<div class="muted xs nowrap">sipariş başı ${num1(r.perOrder)}</div>` : ''}</td>
        <td class="nowrap" data-l="Yeter">${daysBadge(r.daysLeft)}<div class="muted xs">${until(r.daysLeft)}</div></td>
        ${canEdit ? html`<td class="nowrap">${r.mode === 'none' ? html`<button class="btn sm" data-edit="${r.id}">${icon('plus')}Malzeme gir</button>` : html`${r.rec && r.rec.auto ? html`<button class="btn sm" data-ok="${r.id}" title="Otomatik eşleşme doğru: kaydet">${icon('check')}Doğru</button> ` : ''}<button class="btn sm icon" data-edit="${r.id}" title="Malzemeleri düzenle" aria-label="Malzemeleri düzenle">${icon('edit')}</button>`}</td>` : ''}
      </tr>`) : html`<tr><td colspan="7">${emptyState('box', filter === 'recipe' ? 'Henüz takip edilen ürün yok' : filter === 'auto' ? 'Kontrol bekleyen otomatik eşleşme yok' : 'Ürün yok', filter === 'recipe' ? (canEdit ? '“Malzemesi girilmemiş” sekmesinden bir ürün seçip “Malzeme gir” ile malzemelerini girin.' : 'Bir yöneticinin ürünlerin malzemelerini girmesi gerekiyor.') : '')}</td></tr>`}
    </tbody></table></div>`);
    body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-edit]'); if (b) return editRecipe(b.dataset.edit);
      const ok = e.target.closest('[data-ok]'); if (ok) return confirmAuto(ok.dataset.ok, ok);
      const inf = e.target.closest('[data-info]'); if (inf) showParts(inf.dataset.info);
    });
  }

  /** Bilgi kutusu: ürünün malzemeleri, stokları ve her birinin kaç ürüne yettiği */
  function showParts(pid) {
    const r = result.rows.find((x) => x.id === pid);
    if (!r) return;
    const body = r.mode === 'ready'
      ? html`<p class="small">Bu ürün hazır alınıyor. Depodaki hazır ürün: <b>${r.readyName}</b> · stok <b>${n(r.readyStock)}</b>. Bu stok, satışa hazır stokla birlikte toplama eklenir.</p>`
      : html`<div class="tw"><table class="t mc"><thead><tr><th>Malzeme</th><th class="num">Ürün başına</th><th class="num">Depo stoku</th><th class="num">Kaç ürüne yeter</th></tr></thead><tbody>
          ${r.items.map((x) => html`<tr><td class="mc-main">${x.name}${x.found ? '' : html` <span class="badge">depoda bulunamadı</span>`}</td><td class="num" data-l="Ürün başına">${num1(x.qty)}${x.unit ? ' ' + x.unit : ''}</td><td class="num" data-l="Depo stoku">${n(x.stock)}${x.shared ? html`<div class="muted xs">${x.users} üründe ortak</div>` : ''}</td><td class="num big mc-stock" data-l="Kaç ürüne yeter">${n(x.can)}</td></tr>`)}
        </tbody></table></div>
        <p class="small muted" style="margin-top:10px">Yapılabilir adet (<b>${n(r.makeable)}</b>) en az yeten malzemeye göre belirlenir${r.items.length > 1 && r.bottleneck ? html`: <b>${r.bottleneck.name}</b>` : ''}.${r.items.some((x) => x.shared) ? ' Ortak malzemelerde (ör. şişe) stoğun tamamı her ürün için ayrı sayılır; ürünler aynı stoğu kullandığı için hepsinin birlikte yapılabilecek miktarı daha azdır.' : ''}</p>`;
    modal({ title: `Malzemeler · ${r.product.name}`, size: 'lg', body });
  }

  function drawParts() {
    const words = fold(q).split(' ').filter(Boolean);
    const name = new Map(state.config.products.map((p) => [p.id, p.name]));
    let rows = result.components.slice();
    if (words.length) rows = rows.filter((c) => { const t = fold(c.name + ' ' + c.users.map((u) => name.get(u.id)).join(' ')); return words.every((w) => t.includes(w)); });
    rows.sort((a, b) => a.days - b.days || collator.compare(a.name, b.name));
    const body = fresh('#cBody');
    mount(body, html`<div class="card-b muted xs" style="padding-bottom:0">Ürünlere eşleştirilen depo malzemeleri (otomatik eşleşmeler dahil). Bir malzeme birden çok üründe kullanılıyorsa stoğun tamamı her ürün için ayrı sayılır. Buradaki “Yeter”, o malzemeyi kullanan tüm ürünlerin toplam günlük tüketimine göredir.</div>
      <div class="tw" style="max-height:70vh"><table class="t mc"><thead><tr><th>Malzeme</th><th class="num">Anlık stok</th><th>Kullanan ürünler</th><th class="num">Günlük tüketim</th><th>Yeter</th></tr></thead><tbody>
      ${rows.length ? rows.map((c) => html`<tr><td class="mc-main"><b>${c.name}</b>${c.found ? '' : html` <span class="badge err">depoda bulunamadı</span>`}</td>
        <td class="num big mc-stock" data-l="Anlık stok">${n(c.stock)}${c.unit ? html` <span class="muted xs">${c.unit}</span>` : ''}</td>
        <td class="small" data-l="Kullanan">${c.users.map((u) => html`<div class="nowrap">${name.get(u.id) || u.id}: ${num1(u.qty)} adet/ürün</div>`)}</td>
        <td class="num" data-l="Günlük tüketim">${num1(c.perDay)}</td><td data-l="Yeter">${daysBadge(c.days)}<div class="muted xs">${until(c.days)}</div></td></tr>`)
      : html`<tr><td colspan="5">${emptyState('archive', 'Eşleştirilmiş malzeme yok', '')}</td></tr>`}
    </tbody></table></div>`);
  }

  function drawHelp() {
    const body = fresh('#cBody');
    mount(body, html`<div class="card-b small" style="line-height:1.7">
      <p><b>Otomatik eşleştirme</b>: malzemesi girilmemiş ürünlerde site, depo malzemelerinin adlarında ürünün adını arar (ör. “Coconut Mix” → “… COCONUT MİX ETİKET”, “… COCONUT MİX TERS ETİKET”). Marka, boyut ve “etiket, kutu, kapak” gibi kelimeler çıkarılınca ad birebir aynı olmalı. <b>Şişe</b> de eklenir: ürün adında ya da SKU'sunda boyut varsa (ör. 250 ml) o boyuttaki şişe, “shot” ürünlerinde shot şişesi; aynı boyutta birden çok şişe varsa (ör. yeşil / şeffaf) stoğu çok olan seçilir, rengini kontrol edin. Kapak gibi diğer ortak malzemeler otomatik eklenmez. Ürün başına 1 adet varsayılır; ürün adında ya da SKU'sunda “10'lu / 10AD” gibi paket adedi varsa etiket ve şişe için o sayı, kutu için 1. Bu eşleşmeler kaydedilmez; “Doğru” ile onaylayın ya da düzenleyin.</p>
      <p><b>Yapılabilir</b> = ürüne eşleştirilen her malzemenin stoku ÷ ürün başına adedi; en az olan belirler (darboğaz). Örnek: 4 blister + 1 kutu + 1 emniyet bandı; 4.000 blister, 900 kutu, 5.000 bant varsa 900 adet yapılabilir (kutu yetmiyor).</p>
      <p><b>Ortak malzeme</b>: aynı malzeme birkaç üründe kullanılıyorsa (ör. 250 ml şişe) stoğun tamamı her ürün için ayrı sayılır: 200.000 şişe varsa her ürün için 200.000. Bu yüzden ürünlerin “yapılabilir” sayıları toplanmaz; şişe hepsine birlikte yetmez. Malzemeler sekmesindeki “Yeter”, o malzemeyi kullanan tüm ürünlerin toplam tüketimine göre kaç gün yettiğini gösterir.</p>
      <p><b>Satışa hazır stok</b>: Sipariş Stok Kontrol sayfasındaki tablodan (KALAN) okunan hazır ürün. <b>Hazır alınıyor</b> seçilen ürünlerde depodaki hazır ürün de (seçildiyse) eklenir.</p>
      <p><b>Toplam</b> = satışa hazır stok + yapılabilir. <b>Günlük satış</b> = sitedeki tüm etiketlerdeki adet ÷ gün (ilk etiket gününden dünkü güne kadar). <b>Yeter</b> = toplam ÷ günlük satış.</p>
      <p class="muted">Örnek: günde 900 adet satılıyor, toplam 90.000 ise 100 gün yeter.</p></div>`);
  }

  // ------------------------------------------------------------ toplu kurallar
  const ask = async (title, body, ok) => (await modal({ title, size: 'lg', body, actions: [{ label: 'Vazgeç', value: 'cancel' }, { label: ok, value: 'ok', variant: 'primary' }] })) === 'ok';
  const persistRules = async (list) => { const r = await api.put('recipes/_rules', { rules: list }); rules = r.rules; compute(); };
  function drawRules() {
    const body = fresh('#cBody');
    const prev = rulesPreview({ ...D, recipes, rules });
    mount(body, html`<div class="card-b stack" style="gap:12px">
      <p class="small muted" style="margin:0">Birçok üründe ortak kullanılan malzemeleri (kapak, emniyet bandı…) tek tek girmek yerine kural yazın. Ör. <b>250 ml şişe kullanan ürünlere her şişe için 1× 31 mm siyah kapak</b>; <b>shot şişesi</b> kullananlara her şişe için 1× shot kapağı; adında ya da malzemesinde <b>“blister”</b> geçen ürünlere 1× emniyet bandı ve blister adedi 4. Kurallar otomatik eşleşmelere hemen uygulanır; kaydettiğiniz eşleştirmelere yalnızca aşağıdaki düğmeyle uygulanır.</p>
      ${canEdit ? html`<div class="row wrap" style="gap:8px"><button class="btn primary sm" id="rlNew">${icon('plus')}Yeni kural</button>${rules.length ? '' : html`<button class="btn sm" id="rlEx">${icon('check')}Örnek kuralları oluştur</button>`}${prev.length ? html`<button class="btn sm" id="rlApply">${icon('refresh')}Kayıtlı eşleştirmelere uygula (${n(prev.length)} ürün)</button>` : ''}</div>` : ''}
      ${rules.length ? html`<div class="tw"><table class="t mc"><thead><tr><th>Hangi ürünlere</th><th>Ne yapılır</th>${canEdit ? html`<th></th>` : ''}</tr></thead><tbody>
        ${rules.map((r, i) => { const d = describeRule(r); return html`<tr><td class="mc-main">${r.name ? html`<b>${r.name}</b><div class="small">${d.when}</div>` : html`<b>${d.when}</b>`}</td><td class="small" data-l="Ne yapılır">${d.then.map((t) => html`<div>${t}</div>`)}</td>
          ${canEdit ? html`<td class="nowrap"><button class="btn sm icon" data-rle="${i}" title="Düzenle" aria-label="Düzenle">${icon('edit')}</button> <button class="btn sm icon ghost" data-rld="${i}" title="Sil" aria-label="Sil">${icon('trash')}</button></td>` : ''}</tr>`; })}
      </tbody></table></div>` : emptyState('edit', 'Henüz kural yok', canEdit ? '“Yeni kural” ile ekleyin ya da örnek kuralları oluşturun.' : 'Bir yöneticinin kural eklemesi gerekiyor.')}
    </div>`);
    body.addEventListener('click', async (e) => {
      if (e.target.closest('#rlNew')) return editRule(-1);
      if (e.target.closest('#rlEx')) return exampleRules();
      if (e.target.closest('#rlApply')) return applySaved();
      const ed = e.target.closest('[data-rle]'); if (ed) return editRule(Number(ed.dataset.rle));
      const dl = e.target.closest('[data-rld]');
      if (dl && (await confirmDialog('Bu kural silinsin mi?', { ok: 'Sil', danger: true }))) { try { await persistRules(rules.filter((_, i) => i !== Number(dl.dataset.rld))); toast('Kural silindi', 'ok'); } catch (err) { toast(err.message, 'err'); } }
    });
  }

  async function editRule(idx) {
    const cur = idx >= 0 ? rules[idx] : { name: '', when: { type: 'part', key: '', name: '' }, add: [], set: [] };
    let type = cur.when.type;
    const label = (x) => `${x.name}${x.sku ? ' · ' + x.sku : ''} · stok ${n(x.qty)}`;
    const byLabel = new Map(partList.map((x) => [label(x), x]));
    const byKey = new Map(partList.map((x) => [x.key, x]));
    const show = (key, fb) => { const x = byKey.get(key); return x ? label(x) : fb || key || ''; };
    const find = (t) => byLabel.get(t) || partList.find((y) => fold(y.name) === fold(t) || (y.sku && fold(y.sku) === fold(t)));
    const addRow = (x) => html`<div class="row rl-add" style="gap:6px;margin-bottom:6px"><input class="input" list="rlParts" data-p="name" placeholder="Eklenecek depo malzemesi…" value="${x ? show(x.key, x.name) : ''}" style="flex:1;min-width:0"><input class="input" type="number" min="0" step="any" data-p="qty" value="${x ? x.qty : 1}" style="width:80px" aria-label="Adet"><span class="small muted rl-per">${type === 'part' ? 'adet (her 1 için)' : 'adet'}</span><button type="button" class="btn ghost icon" data-rm title="Kaldır">${icon('trash')}</button></div>`;
    const setRow = (x) => html`<div class="row rl-set" style="gap:6px;margin-bottom:6px"><span class="small">Adında</span><input class="input" data-p="word" placeholder="ör. blister" value="${x ? x.word : ''}" style="flex:1;min-width:0"><span class="small">geçen malzemenin adedi</span><input class="input" type="number" min="0" step="any" data-p="qty" value="${x ? x.qty : ''}" style="width:80px" aria-label="Adet"><button type="button" class="btn ghost icon" data-rm title="Kaldır">${icon('trash')}</button></div>`;
    const appendTo = (d, sel, tpl) => { const w = document.createElement('div'); mount(w, tpl); d.querySelector(sel).appendChild(w.firstElementChild); };
    const v = await modal({
      title: idx >= 0 ? 'Kuralı düzenle' : 'Yeni kural',
      size: 'lg',
      body: html`<datalist id="rlParts">${partList.map((x) => html`<option value="${label(x)}"></option>`)}</datalist>
        <label class="small" style="display:block;margin-bottom:10px">Kural adı (isteğe bağlı)<input class="input" id="rlName" value="${cur.name || ''}" maxlength="120" placeholder="ör. Şişe kapakları" style="width:100%"></label>
        <div class="small" style="font-weight:600;margin-bottom:6px">Hangi ürünlere?</div>
        <div class="seg" id="rlType" style="margin-bottom:8px"><button type="button" data-t="part" class="${type === 'part' ? 'on' : ''}">Şu malzemeyi kullananlar</button><button type="button" data-t="word" class="${type === 'word' ? 'on' : ''}">Şu kelime geçenler</button></div>
        <div id="rlWhenPart" class="${type === 'part' ? '' : 'hidden'}"><input class="input" list="rlParts" id="rlKey" placeholder="ör. 250 ml şişe…" value="${cur.when.type === 'part' ? show(cur.when.key, cur.when.name) : ''}" style="width:100%"></div>
        <div id="rlWhenWord" class="${type === 'word' ? '' : 'hidden'}"><input class="input" id="rlText" placeholder="ör. blister, kapsül, shot" value="${cur.when.type === 'word' ? cur.when.text : ''}" style="width:100%"><div class="muted xs" style="margin-top:4px">Ürünün adında, SKU'sunda, kategorisinde ya da malzemelerinin adında geçmesi yeterli.</div></div>
        <div class="small" style="font-weight:600;margin:14px 0 6px">Eklenecek malzemeler</div>
        <div id="rlAdds">${(cur.add.length ? cur.add : [null]).map(addRow)}</div>
        <button type="button" class="btn sm" id="rlAddBtn">${icon('plus')}Malzeme ekle</button>
        <div class="small" style="font-weight:600;margin:14px 0 6px">Adet değiştir (isteğe bağlı)</div>
        <div id="rlSets">${cur.set.map(setRow)}</div>
        <button type="button" class="btn sm" id="rlSetBtn">${icon('plus')}Adet kuralı ekle</button>`,
      actions: [{ label: 'Vazgeç', value: 'cancel' }, { label: 'Kaydet', value: 'save', variant: 'primary' }],
      onOpen: (d) => {
        d.querySelector('#rlType').addEventListener('click', (e) => {
          const b = e.target.closest('[data-t]'); if (!b) return;
          type = b.dataset.t;
          d.querySelectorAll('#rlType button').forEach((x) => x.classList.toggle('on', x === b));
          d.querySelector('#rlWhenPart').classList.toggle('hidden', type !== 'part');
          d.querySelector('#rlWhenWord').classList.toggle('hidden', type !== 'word');
          d.querySelectorAll('.rl-per').forEach((x) => { x.textContent = type === 'part' ? 'adet (her 1 için)' : 'adet'; });
        });
        d.querySelector('#rlAddBtn').addEventListener('click', () => appendTo(d, '#rlAdds', addRow(null)));
        d.querySelector('#rlSetBtn').addEventListener('click', () => appendTo(d, '#rlSets', setRow(null)));
        d.addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) b.closest('.row').remove(); });
      },
      onSubmit: async (val, d) => {
        const rule = { id: cur.id, name: d.querySelector('#rlName').value.trim(), add: [], set: [] };
        if (type === 'part') {
          const t = d.querySelector('#rlKey').value.trim();
          const x = t && find(t);
          if (!x) { toast('Hangi malzemeyi kullanan ürünler? Listeden seçin.', 'err'); return false; }
          rule.when = { type, key: x.key, name: x.name };
        } else {
          const t = d.querySelector('#rlText').value.trim();
          if (!t) { toast('Kelime yazın (ör. blister)', 'err'); return false; }
          rule.when = { type, text: t };
        }
        for (const row of d.querySelectorAll('.rl-add')) {
          const t = row.querySelector('[data-p="name"]').value.trim();
          if (!t) continue;
          const x = find(t);
          const qty = Number(String(row.querySelector('[data-p="qty"]').value).replace(',', '.'));
          if (!x) { toast('Depo listesinde bulunamadı: ' + t, 'err'); return false; }
          if (!(qty > 0)) { toast(`${x.name}: adet 0'dan büyük olmalı`, 'err'); return false; }
          rule.add.push({ key: x.key, name: x.name, qty });
        }
        for (const row of d.querySelectorAll('.rl-set')) {
          const w = row.querySelector('[data-p="word"]').value.trim();
          const qty = Number(String(row.querySelector('[data-p="qty"]').value).replace(',', '.'));
          if (!w) continue;
          if (!(qty > 0)) { toast(`“${w}”: adet 0'dan büyük olmalı`, 'err'); return false; }
          rule.set.push({ word: w, qty });
        }
        if (!rule.add.length && !rule.set.length) { toast('En az bir malzeme ya da adet kuralı girin', 'err'); return false; }
        const list = rules.slice();
        if (idx >= 0) list[idx] = rule; else list.push(rule);
        await persistRules(list);
        return true;
      },
    });
    if (v === 'save') toast('Kural kaydedildi', 'ok');
  }

  /** Sık kullanılan kurallar: depo listesinde adıyla bulunanlar için */
  async function exampleRules() {
    const has = (x, ...w) => { const f = fold(x.name).split(' '); return w.every((t) => f.includes(t)); };
    const one = (...w) => partList.filter((x) => has(x, ...w)).sort((a, b) => b.qty - a.qty)[0];
    const list = [];
    const blackCap = one('31', 'mm', 'siyah', 'kapak') || one('31mm', 'siyah', 'kapak');
    const shotCap = one('20', 'mm', 'shot', 'kapak') || one('20mm', 'shot', 'kapak');
    const gold = one('gold', 'kapuson');
    const band = one('kapsul', 'emniyet') || one('emniyet', 'banti') || one('emniyet', 'bandi');
    const sise = partList.filter((x) => { const f = fold(x.name).split(' '); return f.includes('sise') && !f.includes('kapak') && !f.includes('kapagi'); });
    if (blackCap) for (const b of sise.filter((x) => has(x, 'dorica'))) list.push({ name: 'Şişe kapağı', when: { type: 'part', key: b.key, name: b.name }, add: [{ key: blackCap.key, name: blackCap.name, qty: 1 }], set: [] });
    if (shotCap) for (const b of sise.filter((x) => has(x, 'shot'))) list.push({ name: 'Shot kapağı', when: { type: 'part', key: b.key, name: b.name }, add: [{ key: shotCap.key, name: shotCap.name, qty: 1 }], set: [] });
    if (gold) for (const b of partList.filter((x) => has(x, 'kavanoz') && !has(x, 'kapak') && !has(x, 'strafor'))) list.push({ name: 'Kavanoz kapağı', when: { type: 'part', key: b.key, name: b.name }, add: [{ key: gold.key, name: gold.name, qty: 1 }], set: [] });
    list.push({ name: 'Kapsül', when: { type: 'word', text: 'blister' }, add: band ? [{ key: band.key, name: band.name, qty: 1 }] : [], set: [{ word: 'blister', qty: 4 }] });
    const ok = await ask('Örnek kurallar', html`<div class="small">Şu kurallar oluşturulacak (sonra düzenleyebilir ya da silebilirsiniz):<ul style="margin:8px 0 0 18px">${list.map((r) => { const d = describeRule(r); return html`<li><b>${d.when}</b>: ${d.then.join(', ')}</li>`; })}</ul>${[blackCap ? '' : '31 mm siyah kapak', shotCap ? '' : 'shot kapağı', gold ? '' : 'gold kapüşon', band ? '' : 'emniyet bandı'].filter(Boolean).length ? html`<p class="muted" style="margin-top:8px">Depoda bulunamadı: ${[blackCap ? '' : '31 mm siyah kapak', shotCap ? '' : 'shot kapağı', gold ? '' : 'gold kapüşon', band ? '' : 'emniyet bandı'].filter(Boolean).join(', ')}</p>` : ''}</div>`, 'Oluştur');
    if (!ok) return;
    try { await persistRules([...rules, ...list]); toast(`${list.length} kural oluşturuldu`, 'ok'); } catch (e) { toast(e.message, 'err'); }
  }

  /** Kuralları kaydedilmiş eşleştirmelere uygula (önizleme + onay) */
  async function applySaved() {
    const prev = rulesPreview({ ...D, recipes, rules });
    if (!prev.length) return toast('Değişecek kayıtlı eşleştirme yok', 'ok');
    const ok = await ask('Kayıtlı eşleştirmelere uygula', html`<div class="small">${n(prev.length)} ürünün kayıtlı eşleştirmesi değişecek:<div style="max-height:45vh;overflow:auto;margin-top:8px">${prev.map((x) => html`<div style="margin-bottom:6px"><b>${x.product.name}</b><div class="muted">${x.changes.join(' · ')}</div></div>`)}</div></div>`, 'Uygula');
    if (!ok) return;
    try {
      const r = await api.post('recipes/_bulk', { recipes: Object.fromEntries(prev.map((x) => [x.id, x.rec])) });
      recipes = r.recipes;
      toast(`${prev.length} ürüne uygulandı`, 'ok');
      compute();
    } catch (e) { toast(e.message, 'err'); }
  }

  // ------------------------------------------------------------ malzeme eşleştirme (iç adı: recipe)
  const autoOf = (pid) => { const r = result && result.rows.find((x) => x.id === pid); return r && r.rec && r.rec.auto ? r.rec : null; };
  /** Otomatik eşleşmeyi olduğu gibi kaydet */
  async function confirmAuto(pid, btn) {
    const a = autoOf(pid);
    if (!a) return;
    busy(btn, true);
    try {
      const r = await api.put(`recipes/${encodeURIComponent(pid)}`, { mode: a.mode, parts: a.parts, ready: a.ready, note: 'Otomatik eşleşme onaylandı' });
      recipes = r.recipes;
      toast('Eşleştirme kaydedildi', 'ok');
      compute();
    } catch (e) { busy(btn, false); toast(e.message, 'err'); }
  }
  async function editRecipe(pid) {
    const p = state.config.products.find((x) => x.id === pid);
    if (!p) return;
    const auto = autoOf(pid);
    const cur = recipes[pid] || auto || { mode: 'made', parts: [], ready: null, note: '' };
    let mode = cur.mode === 'ready' ? 'ready' : 'made';
    const label = (x) => `${x.name}${x.sku ? ' · ' + x.sku : ''} · stok ${n(x.qty)}`;
    const byLabel = new Map(partList.map((x) => [label(x), x]));
    const byKey = new Map(partList.map((x) => [x.key, x]));
    const show = (key, fallback) => { const x = byKey.get(key); return x ? label(x) : fallback || key; };
    const partRow = (x) => html`<div class="row cap-part" style="gap:6px;margin-bottom:6px"><input class="input" list="capParts" data-p="name" placeholder="Depo malzemesi ara…" value="${x ? show(x.key, x.name) : ''}" style="flex:1;min-width:0"><input class="input" type="number" min="0" step="any" data-p="qty" value="${x ? x.qty : 1}" style="width:80px" aria-label="Adet"><span class="small muted">adet</span><button type="button" class="btn ghost icon" data-rm title="Kaldır">${icon('trash')}</button></div>`;
    const v = await modal({
      title: `Malzemeler · ${p.name}`,
      size: 'lg',
      body: html`<datalist id="capParts">${partList.map((x) => html`<option value="${label(x)}"></option>`)}</datalist>
        <div class="seg" id="rmode" style="margin-bottom:12px">${['made', 'ready'].map((k) => html`<button type="button" data-m="${k}" class="${mode === k ? 'on' : ''}">${MODES[k]}</button>`)}</div>
        ${auto ? html`<div class="callout warn" style="margin-bottom:10px">${icon('info')}<div class="c"><b>Otomatik eşleştirildi</b>Aşağıdakiler ürün adına göre bulundu. Kontrol edip düzeltin; adetleri (ör. kutu başına etiket), şişenin rengini/türünü kontrol edin; kapak gibi eksik malzemeleri ekleyin, sonra kaydedin.</div></div>` : ''}
        <div id="rMade" class="${mode === 'made' ? '' : 'hidden'}"><p class="small muted">Bu ürünün 1 adedini fabrikada satışa hazırlamak için hangi depo malzemesinden kaç adet kullanılıyor? (ör. 4 blister + 1 kutu + 1 emniyet bandı)</p><div id="rParts">${(cur.parts.length ? cur.parts : [null]).map(partRow)}</div><button type="button" class="btn sm" id="rAdd">${icon('plus')}Malzeme ekle</button></div>
        <div id="rReady" class="${mode === 'ready' ? '' : 'hidden'}"><p class="small muted">Ürün hazır alınıyor. Depo tablosunda hazır ürün olarak takip ediliyorsa seçin; stoku toplama eklenir (isteğe bağlı).</p><input class="input" list="capParts" id="rReadyIn" placeholder="Depodaki hazır ürün (isteğe bağlı)…" value="${cur.ready ? show(cur.ready.key, cur.ready.name) : ''}" style="width:100%"></div>
        <label class="small" style="display:block;margin-top:12px">Not (isteğe bağlı)<input class="input" id="rNote" value="${cur.note || ''}" maxlength="300" style="width:100%"></label>
        ${partList.length ? '' : html`<div class="callout warn" style="margin-top:10px">${icon('alert')}<div class="c">Depo malzeme listesi okunamadı; önce Depo Stok Kontrol tablosunun bağlı ve okunabilir olduğundan emin olun.</div></div>`}`,
      actions: [...(recipes[pid] ? [{ label: 'Eşleştirmeyi sil', value: 'del', variant: 'danger' }] : []), ...(recipes[pid] && recipes[pid].mode === 'skip' ? [] : [{ label: 'Takip etme', value: 'skip' }]), { label: 'Vazgeç', value: 'cancel' }, { label: 'Kaydet', value: 'save', variant: 'primary' }],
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
          if (!(await confirmDialog(`${p.name} ürününün malzeme eşleştirmesi silinsin mi? (Silinince site yeniden otomatik eşleştirmeyi dener.)`, { ok: 'Sil', danger: true }))) return false;
          const r = await api.del(`recipes/${encodeURIComponent(pid)}`);
          recipes = r.recipes;
          return true;
        }
        if (val === 'skip') {
          const r = await api.put(`recipes/${encodeURIComponent(pid)}`, { mode: 'skip', note: d.querySelector('#rNote').value });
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
    if (v === 'save' || v === 'del' || v === 'skip') { toast(v === 'del' ? 'Eşleştirme silindi' : v === 'skip' ? 'Ürün takip dışı bırakıldı' : 'Eşleştirme kaydedildi', 'ok'); compute(); }
  }

  await loadAll(false);
}
