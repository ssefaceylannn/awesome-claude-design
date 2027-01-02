// Kapasite hesabının girdileri (Malzeme & Kapasite sayfası ve E-Tablolar dosyası ortak kullanır). Yalnızca okur.
import { addDays, today, collator } from './ui.js';
import { api, state, fetchAllSales } from './api.js';
import { parseTab, linkSheets, sheetStock, currentQty } from '../shared/inventory.js';
import { parseCsv } from '../shared/csv.js';
import { parseStockRows, matchStock } from '../shared/stock.js';
import { computeCapacity } from '../shared/capacity.js';
import { autoMatch } from '../shared/automatch.js';
import { applyRules } from '../shared/caprules.js';

async function loadDepo(force, D) {
  try {
    let want = [];
    try { const c = await api.get('inv/depo/config'); want = (c.tabs || []).map((t) => t.name).filter(Boolean); } catch { /* ayar okunamazsa görünür sayfalar */ }
    const r = await api.get(`inv/depo/sheets${force ? '?force=1' : ''}`);
    D.depoAt = r.at || '';
    if (r.stale) D.depoWarn = 'Google şu an yanıt vermedi; son okunan depo verisi kullanılıyor.';
    const tabs = [];
    for (const ws of r.sheets || []) {
      if (want.length ? !want.includes(ws.name) : ws.hidden) continue;
      tabs.push({ t: { name: ws.name }, p: parseTab(ws.name, ws.rows) });
    }
    linkSheets(tabs);
    const use = tabs.filter((x) => !x.dupOf);
    const list = sheetStock(use, use.flatMap((x) => x.p.moves));
    D.parts = new Map(list.map((x) => [x.key, { qty: currentQty(x), name: x.name, unit: x.unit, sku: x.sku, brand: x.brand, category: x.category }]));
    D.partList = list.filter((x) => x.name).map((x) => ({ key: x.key, name: x.name, sku: x.sku || '', brand: x.brand || '', category: x.category || '', qty: currentQty(x), unit: x.unit || '' })).sort((a, b) => collator.compare(a.name, b.name));
  } catch (e) {
    D.parts = new Map(); D.partList = [];
    D.depoWarn = 'Depo Stok Takip tablosu okunamadı: ' + e.message;
  }
}
async function loadFinished(D) {
  try {
    const r = await api.get('stock');
    if (!r.configured) { D.stockWarn = 'Sipariş Stok Kontrol tablosu bağlı değil; satışa hazır stok 0 sayılır.'; return; }
    const m = matchStock(state.config.products, parseStockRows(parseCsv(r.csv)));
    D.finished = new Map([...m.entries()].map(([id, x]) => [id, x.qty || 0]));
    D.finishedAt = r.fetchedAt || '';
  } catch (e) { D.stockWarn = 'Sipariş stok tablosu okunamadı: ' + e.message; }
}
async function loadSales(D) {
  // Bugün henüz bitmediği için dahil edilmez
  D.salesTo = addDays(today(), -1);
  D.salesFrom = D.salesTo;
  try {
    const { days, products } = await fetchAllSales();
    D.allDays = days; D.salesProducts = products;
    // Baştaki ve sondaki etiket yüklenmemiş günler sayılmaz (henüz yüklenmemiş gün satışı düşük göstermesin)
    const first = days.findIndex((d) => d.has);
    let last = days.length - 1;
    while (last >= 0 && !days[last].has) last--;
    const used = first < 0 ? [] : days.slice(first, last + 1);
    D.usedDays = used;
    D.salesDays = Math.max(1, used.length);
    let orders = 0;
    for (const d of used) {
      orders += d.orders || 0;
      for (const [id, v] of Object.entries(d.p || {})) { const s = D.sales.get(id) || { units: 0, orders: 0 }; s.units += v[0]; s.orders += v[1]; D.sales.set(id, s); }
    }
    D.dailyOrders = orders / D.salesDays;
    if (used.length) { D.salesFrom = used[0].date; D.salesTo = used[used.length - 1].date; }
  } catch (e) {
    D.sales = new Map(); D.salesDays = 1;
    D.salesError = 'Satış verisi okunamadı: ' + e.message;
  }
}

/** Malzeme eşleştirmeleri + depo malzeme stoku + satışa hazır stok + tüm satış geçmişi */
export async function loadCapacityInputs(force = false) {
  const D = { recipes: {}, rules: [], parts: new Map(), partList: [], finished: null, finishedAt: '', depoAt: '', depoWarn: '', stockWarn: '', sales: new Map(), salesDays: 1, salesFrom: '', salesTo: '', dailyOrders: 0, allDays: [], usedDays: [], salesProducts: [], salesError: '', recipeError: '' };
  const r = await api.get('recipes').catch((e) => { D.recipeError = e.message; return { recipes: {} }; });
  D.recipes = r.recipes || {};
  D.rules = r.rules || [];
  await Promise.all([loadDepo(force, D), loadFinished(D), loadSales(D)]);
  return D;
}

/**
 * Eşleştirmesi kaydedilmemiş aktif ürünler için otomatik öneri (ürün adı ↔ depo malzeme adı).
 * Kaydedilmez; kapasite hesabında "otomatik" işaretiyle kullanılır, kullanıcı kontrol edip onaylar.
 */
export function autoRecipes(D) {
  if (!D.partList.length) return {};
  const todo = state.config.products.filter((p) => p.active !== false && !D.recipes[p.id]);
  const byId = new Map(todo.map((p) => [p.id, p]));
  // Toplu kurallar (kapak, emniyet bandı, blister adedi…) otomatik eşleşmelere her zaman uygulanır
  return Object.fromEntries([...autoMatch(todo, D.partList)].map(([id, rec]) => [id, { ...applyRules(rec, byId.get(id), D.rules).rec, auto: true }]));
}

/** Kuralların kayıtlı eşleştirmelere uygulanması (önizleme): [{ id, product, rec, changes }] — yalnızca değişecek olanlar */
export function rulesPreview(D) {
  const P = new Map(state.config.products.map((p) => [p.id, p]));
  const out = [];
  for (const [id, rec] of Object.entries(D.recipes)) {
    const p = P.get(id);
    if (!p) continue;
    const r = applyRules(rec, p, D.rules);
    if (r.changes.length) out.push({ id, product: p, rec: r.rec, changes: r.changes });
  }
  return out;
}

/** Aktif ürünler (ya da eşleştirmesi olanlar) için kapasite hesabı; kayıtlı eşleştirme otomatik öneriden önce gelir */
export function capacityOf(D) {
  const recipes = { ...autoRecipes(D), ...D.recipes };
  const products = state.config.products.filter((p) => p.active !== false || D.recipes[p.id]);
  return computeCapacity({ products, recipes, parts: D.parts, finished: D.finished || new Map(), sales: D.sales, days: D.salesDays });
}
