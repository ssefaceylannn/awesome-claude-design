// Karışık etiket PDF'ini içeriğe göre sıralama (sayfaların içeriği değişmez, yalnızca yerleri değişir).
// Önce tek kalan (eşsiz) siparişler, ardından aynı içerikteki siparişler yan yana; gruplar en azdan en kalabalığa
// (en kalabalık grup PDF'in en sonunda).
// Devam etiketleri ASLA ana etiketinden ayrılmaz: sıralama sayfa değil "blok" taşır — blok, yeni bir etiketle
// başlayan sayfa ve ardından gelen bütün devam sayfalarıdır (okuyucu siparişe bağlayamasa bile).
import { fold } from './text.js';

/**
 * Siparişin içeriği (etikette yazdığı gibi; sıra ve büyük/küçük harf önemsiz): "1x Lavanta + 1x Okyanus".
 * Aynı ürün etikette iki satıra bölünmüşse ("1x Lavanta" + "1x Lavanta") adetleri toplanır, "2x Lavanta" ile aynı sayılır.
 */
export function contentKey(items) {
  const qty = new Map();
  for (const it of items || []) {
    const k = fold(it.name);
    qty.set(k, (qty.get(k) || 0) + (Number(it.qty) || 1));
  }
  return [...qty].map(([name, q]) => `${q}x ${name}`).sort().join(' + ');
}
export const contentLabel = (items) => (items || []).slice().sort((a, b) => a.name.localeCompare(b.name, 'tr')).map((it) => `${it.qty}x ${it.name}`).join(' + ');

/**
 * pageList: [{ start }] (readLabels), orders: [{ pageNos (1'den), items, orphan }]
 * @returns {{ order: number[] (yeni sıradaki sayfa numaraları, 1'den), groups, unique, loose, orphan }}
 */
export function sortByContent(pageList, orders) {
  const N = pageList.length;
  const byFirst = new Map();
  for (const o of orders) {
    const ps = o.pageNos;
    for (let j = 1; j < ps.length; j++) if (ps[j] !== ps[j - 1] + 1) throw new Error(`Sipariş ${o.orderNo || ''} sayfaları ardışık değil; sıralama yapılmadı`);
    byFirst.set(ps[0], o);
  }
  // Bloklar: yeni etiketle başlayan sayfa + ardından gelen devam sayfaları
  const blocks = [];
  for (let p = 1; p <= N; p++) {
    const isStart = pageList[p - 1].start !== false || byFirst.has(p) || !blocks.length;
    if (isStart) blocks.push({ pages: [p], order: byFirst.get(p) || null });
    else blocks[blocks.length - 1].pages.push(p);
  }
  for (const b of blocks) {
    if (b.order && b.order.pageNos.some((x) => !b.pages.includes(x))) throw new Error(`Sipariş ${b.order.orderNo || ''} devam sayfaları ayrı düştü; sıralama yapılmadı`);
  }
  const orphan = blocks.filter((b) => b.order && b.order.orphan);
  const loose = blocks.filter((b) => !b.order); // mükerrer / okunamayan etiketler (ve devamları)
  const byKey = new Map();
  for (const b of blocks) {
    if (!b.order || b.order.orphan) continue;
    const k = contentKey(b.order.items);
    if (!byKey.has(k)) byKey.set(k, { key: k, label: contentLabel(b.order.items), blocks: [] });
    byKey.get(k).blocks.push(b);
  }
  const all = [...byKey.values()];
  const groups = all.filter((g) => g.blocks.length > 1).sort((a, b) => a.blocks.length - b.blocks.length); // azdan kalabalığa; eşitte ilk görülen önce (kararlı)
  const unique = all.filter((g) => g.blocks.length === 1);
  const seq = [...orphan, ...unique.flatMap((g) => g.blocks), ...groups.flatMap((g) => g.blocks), ...loose];
  const order = seq.flatMap((b) => b.pages);
  verifyOrder(pageList, order);
  return { order, groups, unique, loose, orphan };
}

/** Güvence: her sayfa tam bir kez var ve her devam sayfası yeni sırada da önceki sayfasının hemen arkasında */
export function verifyOrder(pageList, order) {
  const N = pageList.length;
  if (order.length !== N) throw new Error(`Sayfa sayısı tutmuyor (${order.length} / ${N})`);
  const pos = new Array(N + 1).fill(-1);
  order.forEach((p, i) => {
    if (p < 1 || p > N || pos[p] !== -1) throw new Error(`Sayfa ${p} eksik ya da iki kez var`);
    pos[p] = i;
  });
  for (let p = 2; p <= N; p++) {
    if (pageList[p - 1].start === false && pos[p] !== pos[p - 1] + 1) throw new Error(`Devam sayfası ${p} ana etiketinden ayrıldı`);
  }
  return true;
}
