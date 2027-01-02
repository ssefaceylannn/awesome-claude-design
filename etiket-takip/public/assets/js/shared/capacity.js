// Kapasite hesabı (yalnızca bilgi): ürünlere eşleştirilen malzemeler + depo malzeme stokları + satış hızı →
// yapılabilecek adet, anlık stok, toplam, kaç gün / kaç sipariş yeter. Hiçbir yere yazmaz, stok düşmez.
//
// Ortak malzeme: bir malzeme birden çok ürüne eşleştirildiyse stok, ürünlerin günlük tüketimine
// (günlük satış × ürün başına adet) oranla paylaştırılır. Böylece çok satan ürün malzemenin büyük kısmını alır
// ve hepsi yaklaşık aynı anda tükenir. Hiç satışı yoksa ürün başına adede göre eşit paylaştırılır.

const pos = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/**
 * @param {object} o
 * @param {Array<{id,name}>} o.products
 * @param {Record<string,{mode,parts:[{key,name,qty}],ready}>} o.recipes
 * @param {Map<string,{qty,name,unit}>} o.parts   depo malzemesi anahtarı → anlık stok
 * @param {Map<string,number>} o.finished          ürünId → satışa hazır anlık stok (Sipariş stok tablosu)
 * @param {Map<string,{units,orders}>} o.sales      ürünId → dönemdeki satış
 * @param {number} o.days                           satış döneminin gün sayısı
 */
export function computeCapacity({ products, recipes = {}, parts = new Map(), finished = new Map(), sales = new Map(), days = 30 }) {
  const D = Math.max(1, days);
  const rows = products.map((p) => {
    const rec = recipes[p.id] || null;
    const s = sales.get(p.id) || { units: 0, orders: 0 };
    const daily = pos(s.units) / D;
    const perOrder = s.orders ? s.units / s.orders : 0;
    return { id: p.id, product: p, rec, mode: rec ? rec.mode : 'none', daily, perOrder, units: s.units || 0, orders: s.orders || 0, finished: finished.has(p.id) ? finished.get(p.id) : null, items: [] };
  });
  // Malzeme → kullanan ürünler
  const users = new Map();
  for (const r of rows) {
    if (r.mode !== 'made') continue;
    for (const x of r.rec.parts) {
      if (!users.has(x.key)) users.set(x.key, []);
      users.get(x.key).push({ r, qty: x.qty });
    }
  }
  const components = [];
  for (const [key, list] of users) {
    const st = parts.get(key);
    const stock = pos(st ? st.qty : 0);
    const w = list.map((u) => u.r.daily * u.qty);
    const sum = w.reduce((a, b) => a + b, 0);
    const wq = list.map((u) => u.qty);
    const sumQ = wq.reduce((a, b) => a + b, 0);
    const use = list.reduce((a, u) => a + u.r.daily * u.qty, 0);
    list.forEach((u, i) => {
      const share = sum > 0 ? w[i] / sum : wq[i] / sumQ;
      const alloc = stock * share;
      u.r.items.push({ key, name: (st && st.name) || key, unit: (st && st.unit) || '', qty: u.qty, stock, found: !!st, share, alloc, can: Math.floor(alloc / u.qty + 1e-9), solo: Math.floor(stock / u.qty + 1e-9), shared: list.length > 1 });
    });
    components.push({ key, name: (st && st.name) || key, unit: (st && st.unit) || '', stock, found: !!st, users: list.map((u) => ({ id: u.r.id, qty: u.qty })), perDay: use, days: use > 0 ? stock / use : Infinity });
  }
  for (const r of rows) {
    r.makeable = 0;
    r.bottleneck = null;
    if (r.mode === 'made' && r.items.length) {
      r.makeable = Math.min(...r.items.map((x) => x.can));
      r.bottleneck = r.items.reduce((a, b) => (b.can < a.can ? b : a));
    }
    r.readyStock = 0;
    if (r.mode === 'ready' && r.rec.ready) { const st = parts.get(r.rec.ready.key); r.readyStock = pos(st ? st.qty : 0); r.readyName = (st && st.name) || r.rec.ready.name || r.rec.ready.key; }
    r.total = pos(r.finished || 0) + r.makeable + r.readyStock;
    r.daysLeft = r.daily > 0 ? r.total / r.daily : Infinity;
    r.ordersLeft = r.perOrder > 0 ? r.total / r.perOrder : null;
  }
  return { rows, components };
}
