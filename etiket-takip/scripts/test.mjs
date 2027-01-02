// Çekirdek mantık testleri:  npm test
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createMatcher } from '../public/assets/js/shared/matcher.js';
import { createContext, aggregate, productionRows, computeOrder } from '../public/assets/js/shared/calc.js';
import { fold } from '../public/assets/js/shared/text.js';
import { signToken, verifyToken, parseUsers } from '../netlify/lib/auth.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('✓', name); };

const products = [
  { id: 'shot', name: 'Detox Shot', packMultiplier: true },
  { id: 'mix', name: 'Detox Mix' },
  { id: 'zen', name: 'Zencefil Shot' },
  { id: 's500', name: 'Sultan Sirkesi 500ml' },
  { id: 's1l', name: 'Sultan Sirkesi 1 Lt' },
  { id: 'kakao', name: 'Ham Kakao Tozu' },
];

await test('Trendyol sipariş listesi: çoklu sipariş, alıcı, 734 kodu, ürün ve adet', async () => {
  const { parseOrderList, companyFor } = await import('../public/assets/js/shared/resend.js');
  // Satıcı panelinden kopyalanan biçim (isimler ve numaralar örnek)
  const block = (no, name, qty, product, code, extra = '') => `#${no}\n\nSipariş Tarihi:\n\n25.09.2026 13:38\n\nPaket No:\n\n4189400162\n\nTeslimat No:\n\n10869694660\n\nTermin Süresi:\n\n3 gün 22 saat 43 dakika\n\t\n\n${name}\n${extra}\t\n\n${qty}\n${product}, one size-image\n${product}, one size\n\nStok Kodu:\n\nmerchantSku\n\nRenk:\n\n-\n\nBarkod:\n\n8682742502800\n\nBeden:\n\nTek Ebat\n\nBu ürünün iade riski yüksek\n\nNeden iade riski yüksek?\n\t\n\n₺199,00\n\t\n\n${code}\n\nSatıcı anlaşmalı kargo\n\t\n\nSatış Tutarı:\n\n₺398,00\n\nSatıcı İndirim Tutarı:\n\n₺143,20\n\nFaturalanacak Tutar:\n\n₺254,80\n\t\n`;
  const text = block('11600000001', 'Ali Veli', 2, 'Karnıyarık Otu Mix - 250ml KM-01', '7340000000000001')
    + block('11600000002', 'Ayşe Deneme Deneme', 3, 'Magnezyum Shot (Sitrat, Taurat, B6 Vitamini, D3 Vitamini) - 10 Adet MG', '7340000000000002', "\nTrendyol Plus'lı\n");
  const list = parseOrderList(text);
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((o) => [o.orderNo, o.recipient, o.code]), [['11600000001', 'Ali Veli', '7340000000000001'], ['11600000002', 'Ayşe Deneme Deneme', '7340000000000002']]);
  // Ürün adındaki "10 Adet" adet sayılmaz; adet görselin üstündeki satırdan
  assert.deepEqual(list[1].items, [{ name: 'Magnezyum Shot (Sitrat, Taurat, B6 Vitamini, D3 Vitamini) - 10 Adet MG', qty: 3, qtyFound: true }]);
  assert.deepEqual(list[0].items.map((x) => [x.name, x.qty]), [['Karnıyarık Otu Mix - 250ml KM-01', 2]]);
  assert.equal(list[0].amounts.billed, 254.8);
  assert.equal(list[0].packageNo, '4189400162');
  assert.equal(parseOrderList('Satış Tutarı: ₺199,00').length, 0);
  // Mağaza → etikette yazan firma
  const co = (name, company) => companyFor({ name, company });
  assert.deepEqual(['Momordica Trendyol', 'Pharma Labs', 'Daily Organics Trendyol', 'Homence', 'Ultra Natura Trendyol', 'BeeSafe Shopify', 'Power Vital İkas'].map((x) => co(x)), ['İpekyolu', 'İpekyolu', 'Power Vital', 'Homence', 'Formlife', 'Apidemia', '']);
  assert.equal(co('Ultra Natura Trendyol', 'Özel Firma'), 'Özel Firma');
});

await test('Code 128 barkod: çöz ve karşılaştır', async () => {
  const { code128Widths } = await import('../public/assets/js/shared/barcode.js');
  const PAT = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232'.split(' ');
  const decode = (w) => {
    assert.equal(w.slice(-7).join(''), '2331112');
    const vals = [];
    for (let i = 0; i < w.length - 7; i += 6) vals.push(PAT.indexOf(w.slice(i, i + 6).join('')));
    assert.ok(vals.every((v) => v >= 0));
    const check = vals.pop();
    assert.equal(vals.reduce((s, v, k) => s + v * (k || 1), 0) % 103, check);
    let set = vals[0] === 105 ? 'C' : 'B', out = '';
    for (const v of vals.slice(1)) {
      if (v === 99) set = 'C'; else if (v === 100) set = 'B';
      else out += set === 'C' ? String(v).padStart(2, '0') : String.fromCharCode(v + 32);
    }
    return out;
  };
  for (const t of ['7340037450818569', '734003745081856', 'TR-123456', 'A', '12']) assert.equal(decode(code128Widths(t)), t);
  assert.equal(code128Widths('7340037450818569').reduce((a, b) => a + b, 0), 11 * 11 + 2); // başlangıç + 8 çift + sağlama + bitiş(13)
});

await test('Kombinasyon analizi: aynı bileşim gruplanır, eşiğin altı Karma Siparişler', async () => {
  const { analyzeCombos, parseComboPaste, KARMA } = await import('../public/assets/js/shared/combos.js');
  const ps = [{ id: 'z', name: 'Zencefil Shot' }, { id: 'c', name: 'Coconut Mix' }, { id: 'd', name: 'Detox Mix' }];
  const ctx = createContext({ products: ps, stores: [], campaigns: [{ id: 'h', name: 'Hediye', active: true, condition: 'order', rewards: [{ productId: 'd', qty: 1 }], storeIds: [], platforms: [], triggerProductIds: [] }], aliases: {}, settings: {} });
  const mk = (k, items) => ({ k, date: '2026-10-12', sender: 'X', items });
  const orders = [];
  for (let i = 0; i < 10; i++) orders.push(mk('a' + i, [{ name: 'Zencefil Shot', qty: 2 }]));
  // Aynı ürün iki satırda → tek satır x2 sayılır; ürün sırası fark etmez
  for (let i = 0; i < 10; i++) orders.push(mk('b' + i, i % 2 ? [{ name: 'Coconut Mix', qty: 1 }, { name: 'Zencefil Shot', qty: 1 }] : [{ name: 'Zencefil Shot', qty: 1 }, { name: 'Coconut Mix', qty: 1 }]));
  for (let i = 0; i < 9; i++) orders.push(mk('c' + i, [{ name: 'Coconut Mix', qty: 1 }, { name: 'Coconut Mix', qty: 1 }]));
  orders.push(mk('e', [{ name: 'Bilinmeyen Ürün', qty: 1 }]));
  const computed = orders.map((o) => computeOrder(o, ctx));
  const R = analyzeCombos(computed, ctx, { min: 10 });
  assert.equal(R.orders, 30);
  assert.deepEqual(R.groups.map((g) => [g.label, g.orders]), [['Zencefil Shot x1 + Coconut Mix x1', 10], ['Zencefil Shot x2', 10]]); // ürünler katalog sırasıyla
  assert.equal(R.karma.orders, 10); // 9 × Coconut x2 + 1 eşleşmeyen
  assert.deepEqual(R.karma.groups.map((g) => [g.label, g.orders]), [['Coconut Mix x2', 9], ['⚠ Bilinmeyen Ürün x1', 1]]);
  assert.equal(R.karma.units, 19);
  // Kampanya varsayılan olarak bileşime girmez; istenirse pakete eklenir
  assert.equal(analyzeCombos(computed, ctx, { min: 10, includeRewards: true }).groups[0].label.includes('Detox Mix x1'), true);
  // Eşik değişince gruplar değişir
  assert.equal(analyzeCombos(computed, ctx, { min: 9 }).groups.length, 3);
  // Gönderime Hazır sayfası metni (eski araçla aynı mantık)
  const p = parseComboPaste('Zencefil Shot x2\n12 sipariş\n3 sipariş yakında gecikecek\nCoconut Mix × 1 + Detox Mix x1\n10 sipariş\nPTT Kargo: 4\nKarma Siparişler 23 sipariş\nbilinmeyen satır');
  assert.deepEqual(p.cards.map((c) => [c.combo, c.total]), [['Zencefil Shot x2', 12], ['Coconut Mix x1 + Detox Mix x1', 10], [KARMA, 23]]);
  assert.deepEqual(p.unrecognized, ['bilinmeyen satır']);
});

await test('Karma ayıklama: kategori + ürün seçimi; yalnızca seçilenler → 1. grup; karışık/tanınmayan → 2.; hiç yok → 3. grup (açıksa); kombinasyonda karma ayrılır', async () => {
  const { classifyOrder, kindOfIds, karmaRule } = await import('../public/assets/js/shared/karma.js');
  const { analyzeCombos } = await import('../public/assets/js/shared/combos.js');
  const ps = [{ id: 'cm', name: 'Coconut Mix', category: 'İçecek & Mix' }, { id: 'dm', name: 'Detox Mix', category: 'İçecek & Mix' },
    { id: 'zs', name: 'Zencefil Shot', category: 'Shot' }, { id: 'mk', name: 'Magnezyum Kapsül', category: 'Takviye & Kapsül' }, { id: 'xx', name: 'Kahve Kupası' }];
  const ctx = createContext({ products: ps, stores: [], campaigns: [], aliases: {}, settings: {} });
  const rule = karmaRule({ cats: ['içecek & mix'] }); // büyük/küçük harf farkı önemsiz; varsayılan: 3. grup kapalı
  assert.deepEqual(rule.names, { only: 'Sadece Şişe', rest: 'Kutulu', none: 'Şişesiz' });
  const kind = (items, r = rule) => classifyOrder(computeOrder({ k: '_', sender: 'X', items }, ctx), ctx, r);
  assert.deepEqual(kind([{ name: 'Coconut Mix', qty: 2 }, { name: 'Detox Mix', qty: 1 }]), { kind: 'only', group: 'only' });
  assert.deepEqual(kind([{ name: 'Coconut Mix', qty: 1 }, { name: 'Zencefil Shot', qty: 1 }]), { kind: 'mixed', group: 'rest' });
  assert.deepEqual(kind([{ name: 'Coconut Mix', qty: 1 }, { name: 'Magnezyum Kapsül', qty: 1 }]), { kind: 'mixed', group: 'rest' });
  assert.deepEqual(kind([{ name: 'Zencefil Shot', qty: 1 }, { name: 'Magnezyum Kapsül', qty: 1 }]), { kind: 'none', group: 'rest' }); // 3. grup kapalı
  assert.deepEqual(kind([{ name: 'Zencefil Shot', qty: 1 }], { ...rule, third: true }), { kind: 'none', group: 'none' }); // 3. grup açık
  assert.deepEqual(kind([{ name: 'Coconut Mix', qty: 1 }, { name: 'Kahve Kupası', qty: 1 }]), { kind: 'mixed', group: 'rest' }); // kategorisiz ürün seçim dışı
  assert.deepEqual(kind([{ name: 'Coconut Mix', qty: 1 }, { name: 'Bilinmeyen Şey', qty: 1 }], { ...rule, third: true }), { kind: 'unmatched', group: 'rest' });
  assert.equal(kindOfIds(['cm'], ctx, karmaRule({ cats: [] })), 'none'); // seçim yoksa hiçbir şey ayrılmaz
  assert.equal(kindOfIds(['cm', 'zs'], ctx, karmaRule({ cats: ['İçecek & Mix', 'Shot'] })), 'only'); // birden çok kategori
  // Ürün ürün seçim: yalnızca Coconut Mix seçili → Detox Mix seçim dışı; kategoriye ek olarak da sayılır
  const onlyCm = karmaRule({ cats: [], productIds: ['cm'] });
  assert.equal(kindOfIds(['cm'], ctx, onlyCm), 'only');
  assert.equal(kindOfIds(['cm', 'dm'], ctx, onlyCm), 'mixed');
  assert.equal(kindOfIds(['cm', 'zs'], ctx, karmaRule({ cats: ['İçecek & Mix'], productIds: ['zs'] })), 'only');
  // "Karışıkları da 1. gruba al": Zencefil Shot seçiliyken Zencefil + Coconut da 1. grupta; hiç olmayan 2. grupta; 3. grup kullanılmaz
  const zsMix = karmaRule({ cats: [], productIds: ['zs'], mixed: true, third: true });
  assert.deepEqual(kind([{ name: 'Zencefil Shot', qty: 1 }], zsMix), { kind: 'only', group: 'only' });
  assert.deepEqual(kind([{ name: 'Zencefil Shot', qty: 1 }, { name: 'Coconut Mix', qty: 1 }], zsMix), { kind: 'mixed', group: 'only' });
  assert.deepEqual(kind([{ name: 'Coconut Mix', qty: 1 }], zsMix), { kind: 'none', group: 'rest' });
  assert.deepEqual(kind([{ name: 'Zencefil Shot', qty: 1 }, { name: 'Bilinmeyen Şey', qty: 1 }], zsMix), { kind: 'unmatched', group: 'rest' }); // tanınmayan yine 2. grupta
  assert.deepEqual(kind([{ name: 'Zencefil Shot', qty: 1 }, { name: 'Coconut Mix', qty: 1 }], { ...zsMix, mixed: false }), { kind: 'mixed', group: 'rest' }); // kapalıyken eskisi gibi
  // Kombinasyon: eşik altı bileşimler gruplara ayrılır, toplam aynı kalır
  const mk = (k, items) => computeOrder({ k, sender: 'X', items }, ctx);
  const computed = [];
  for (let i = 0; i < 10; i++) computed.push(mk('a' + i, [{ name: 'Zencefil Shot', qty: 1 }]));
  computed.push(mk('b', [{ name: 'Coconut Mix', qty: 1 }, { name: 'Detox Mix', qty: 1 }]), mk('c', [{ name: 'Coconut Mix', qty: 3 }]),
    mk('d', [{ name: 'Coconut Mix', qty: 1 }, { name: 'Zencefil Shot', qty: 1 }]), mk('e', [{ name: 'Magnezyum Kapsül', qty: 1 }]), mk('f', [{ name: 'Bilinmeyen', qty: 1 }]));
  const R = analyzeCombos(computed, ctx, { min: 10, karmaRule: rule });
  assert.equal(R.karma.orders, 5);
  assert.deepEqual(R.karma.split.map((x) => [x.key, x.orders, x.units]), [['only', 2, 5], ['rest', 3, 4]]);
  const R3 = analyzeCombos(computed, ctx, { min: 10, karmaRule: { ...rule, third: true } });
  assert.deepEqual(R3.karma.split.map((x) => [x.key, x.orders, x.units]), [['only', 2, 5], ['rest', 2, 3], ['none', 1, 1]]);
  const RM = analyzeCombos(computed, ctx, { min: 10, karmaRule: { ...rule, third: true, mixed: true } });
  assert.deepEqual(RM.karma.split.map((x) => [x.key, x.orders, x.units]), [['only', 3, 7], ['rest', 2, 2]]);
  assert.equal(analyzeCombos(computed, ctx, { min: 10 }).karma.split, null);
  // Mağaza seçimi: yalnızca seçilen mağazanın karması ayrılır, diğerininki "plain" (tek satır) kalır
  const { karmaStoreIds } = await import('../public/assets/js/shared/karma.js');
  const stores = [{ id: 'mt', name: 'Momordica Trendyol', platform: 'trendyol', senders: ['Momordica Trendyol'] }, { id: 'un', name: 'Ultra Natura Trendyol', platform: 'trendyol', senders: ['Ultra Natura Trendyol'] },
    { id: 'mi', name: 'Momordica İkas', platform: 'ikas', senders: [] }, { id: 'do', name: 'Daily Organics Trendyol', platform: 'trendyol', senders: [] }];
  assert.deepEqual(karmaStoreIds(karmaRule({}), stores), ['mt', 'mi', 'do']); // varsayılan üç mağaza
  assert.deepEqual(karmaStoreIds(karmaRule({ storeIds: ['un'] }), stores), ['un']);
  const sctx = createContext({ products: ps, stores, campaigns: [], aliases: {}, settings: {} });
  const so = (k, sender, items) => computeOrder({ k, sender, items }, sctx);
  const sc = [so('1', 'Momordica Trendyol', [{ name: 'Coconut Mix', qty: 1 }]), so('2', 'Ultra Natura Trendyol', [{ name: 'Coconut Mix', qty: 1 }]),
    so('3', 'Momordica Trendyol', [{ name: 'Coconut Mix', qty: 1 }, { name: 'Zencefil Shot', qty: 1 }]), so('4', 'Ultra Natura Trendyol', [{ name: 'Zencefil Shot', qty: 2 }])];
  const RS = analyzeCombos(sc, sctx, { min: 10, karmaRule: { ...rule, storeIds: ['mt'] } });
  assert.deepEqual(RS.karma.split.map((x) => [x.key, x.orders]), [['only', 1], ['rest', 1], ['plain', 2]]);
  assert.equal(RS.karma.split.reduce((s2, x) => s2 + x.orders, 0), RS.karma.orders);
});

await test('Şehre göre ayırma: etiketteki "İLÇE / İL" metninden il bulunur; seçilen il (varsayılan Düzce) ayrılır, okunamayan diğerlerinde kalır', async () => {
  const { provinceOf, PROVINCES } = await import('../public/assets/js/shared/cities.js');
  const { classifyCity, karmaRule } = await import('../public/assets/js/shared/karma.js');
  assert.equal(PROVINCES.length, 81);
  assert.equal(provinceOf('AKÇAKOCA / DÜZCE'), 'Düzce');
  assert.equal(provinceOf('MERKEZ / AFYONKARAHISAR'), 'Afyonkarahisar');
  assert.equal(provinceOf('ŞEHITKAMIL / GAZIANTEP'), 'Gaziantep');
  assert.equal(provinceOf('İZMIT / KOCAELI'), 'Kocaeli');
  assert.equal(provinceOf('K.MARAŞ'), 'Kahramanmaraş');
  assert.equal(provinceOf(''), '');
  const rule = karmaRule({}); // varsayılan: Düzce
  assert.deepEqual(rule.cities, ['Düzce']);
  assert.deepEqual(classifyCity('MERKEZ / DÜZCE', rule), { kind: 'in', group: 'in', province: 'Düzce' });
  assert.deepEqual(classifyCity('KADIKÖY / İSTANBUL', rule), { kind: 'out', group: 'out', province: 'İstanbul' });
  assert.deepEqual(classifyCity('', rule), { kind: 'nocity', group: 'out', province: '' });
  assert.equal(classifyCity('KADIKÖY / İSTANBUL', karmaRule({ cities: ['Düzce', 'İstanbul'] })).group, 'in');
});

await test('Kombinasyon: kampanya seçimi — yalnızca seçilen kampanyaların hediyesi bileşime girer', async () => {
  const { analyzeCombos } = await import('../public/assets/js/shared/combos.js');
  const ps = [{ id: 'z', name: 'Zencefil Shot' }, { id: 'd', name: 'Detox Mix' }];
  const stores = [{ id: 'do', name: 'Daily Organics Trendyol', platform: 'trendyol', senders: ['Daily Organics Trendyol'] }, { id: 'mt', name: 'Momordica Trendyol', platform: 'trendyol', senders: ['Momordica Trendyol'] }];
  const camp = (id, store) => ({ id, name: id, active: true, condition: 'qty', countMode: 'each', mode: 'once', minQty: 2, maxQty: 0, pureOnly: true, rewards: [{ productId: null, qty: 1 }], storeIds: [store], platforms: [], triggerProductIds: [] });
  const ctx = createContext({ products: ps, stores, campaigns: [camp('cDO', 'do'), camp('cMT', 'mt')], aliases: {}, settings: {} });
  const mk = (k, sender) => computeOrder({ k, sender, items: [{ name: 'Zencefil Shot', qty: 2 }] }, ctx);
  const cs = [mk('1', 'Daily Organics Trendyol'), mk('2', 'Momordica Trendyol')];
  const labels = (rw) => analyzeCombos(cs, ctx, { min: 1, includeRewards: rw }).groups.map((g) => g.label).sort();
  assert.deepEqual(labels(false), ['Zencefil Shot x2']);
  assert.deepEqual(labels(true), ['Zencefil Shot x3']);
  assert.deepEqual(labels(new Set(['cDO'])), ['Zencefil Shot x2', 'Zencefil Shot x3']); // yalnızca Daily Organics kampanyası
  assert.deepEqual(labels(new Set()), ['Zencefil Shot x2']);
  // Kampanyanın kendisi (siparişe hediye) değişmez: seçim yalnızca bileşim adını etkiler
  assert.equal(cs[1].rewards.length, 1);
});

await test('Hepsiburada CSV: paket = sipariş, satır başına kalem, adet sütundan, mağaza A1\'den', async () => {
  const { parseCsv, readTable } = await import('../public/assets/js/core/sheets.js');
  const head = 'Barkod;Paket Numarası;Kargo Firması;Sipariş Tarihi;Kargo Takip No;Sipariş Numarası;Kalem Numarası;Alıcı;Şehir;Semt;Hepsiburada Ürün Kodu;Satıcı Stok Kodu;Ürün Adı;Adet;Faturalandırılacak Satış Fiyatı;Paket Durumu';
  const row = (bk, pk, sn, k, name, qty, amt, st = 'Gönderime Hazır') => `${bk};${pk};hepsiJET;12-10-2026 12:59:59;;${sn};${k};ÖRNEK ALICI;İstanbul;Kadıköy;HBC1;SKU;${name};${qty};${amt};${st}`;
  const csv = '﻿Momordica;;;\r\n' + head + '\r\n'
    + row('62700000000011', '5500000001', '4000000001', 10, 'Momordica Zencefil Shot - 10 Adet, Zencefil, Zerdeçal, Portakal, Bal ve Limon İçeren', 2, '364,0000') + '\r\n'
    + row('62700000000022', '5500000002', '4000000002', 10, 'Momordica Coconut Mix - 250 ml', 1, '1.188,5000') + '\r\n'
    + row('62700000000022', '5500000002', '4000000002', 11, '"Momordica Detoxmix - 250 ml; cam şişe"', 3, '10,00') + '\r\n'
    + row('62700000000033', '5500000003', '4000000003', 10, 'Momordica Coconut Mix - 250 ml', 1, '5,00', 'İptal Edildi') + '\r\n';
  const byKey = new Map();
  const r = readTable(parseCsv(csv), 'hb.csv', '2026-10-12', {}, byKey);
  assert.deepEqual(r, { rows: 4, skipped: 1, hb: true });
  const list = [...byKey.values()];
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((o) => [o.orderNo, o.platformOrderNo, o.cargoCode, o.platform, o.storeHint, o.items.reduce((s, i) => s + i.qty, 0)]), [['5500000001', '4000000001', '62700000000011', 'hepsiburada', 'Momordica', 2], ['5500000002', '4000000002', '62700000000022', 'hepsiburada', 'Momordica', 4]]);
  assert.equal(list[1].items[1].name, 'Momordica Detoxmix - 250 ml; cam şişe'); // tırnaklı alan
  assert.equal(list[1].amount, 1198.5);
  assert.equal(list[0].items[0].qty, 2); // "10 Adet" ürün adında, adet değil
  // Hepsiburada satırı tek ürün: uzun açıklamadaki başka ürün kelimeleri satırı bölmez
  const ps = [{ id: 'dms', name: 'Detox Mix Shot', brand: 'Momordica' }, { id: 'es', name: 'Elma Sirkesi', brand: 'Momordica' }];
  const stores = [{ id: 'hb', name: 'Momordica Hepsiburada', platform: 'hepsiburada', senders: [] }, { id: 'ty', name: 'Momordica Trendyol', platform: 'trendyol', senders: [] }];
  const cx = createContext({ products: ps, stores, campaigns: [], aliases: {}, settings: {} });
  const name = 'Momordica Detox Mix Shot 10 Adet Yeşil Elma Sirkesi Aromalı Sağlıklı İçecek';
  const hbLines = computeOrder({ k: 'h', sender: 'Momordica Hepsiburada', platform: 'hepsiburada', items: [{ name, qty: 1 }] }, cx).lines;
  assert.deepEqual(hbLines.map((l) => [l.productId, l.units]), [['dms', 1]]);
  // Diğer platformlarda set bölmesi eskisi gibi çalışır
  assert.equal(computeOrder({ k: 't', sender: 'Momordica Trendyol', items: [{ name, qty: 1 }] }, cx).lines.length, 2);
});

await test('Etiket tasarımı: varsayılan düzen her kâğıt boyutunda kâğıdın içinde, alanlar üst üste binmez', async () => {
  const { defaultLayout, ELEMENTS } = await import('../public/assets/js/core/labeldesign.js');
  for (const [W, H] of [[100, 150], [100, 100], [210, 297], [297, 210], [80, 50], [60, 40], [150, 100]]) {
    const L = defaultLayout(W, H);
    for (const { key } of ELEMENTS) {
      const e = L[key];
      assert.ok(e.x >= 0 && e.y >= 0 && e.x + e.w <= W + 0.01 && e.y + e.h <= H + 0.01, `${W}x${H} ${key} kâğıt dışında: ${JSON.stringify(e)}`);
      assert.ok(e.w > 0 && e.h > 0, `${W}x${H} ${key} boyutsuz`);
    }
    assert.ok(L.name.y + L.name.h <= L.items.y && L.items.y + L.items.h <= L.barcode.y && L.barcode.y + L.barcode.h <= L.code.y + 0.6, `${W}x${H} sıra bozuk`);
    assert.ok(L.store.x + L.store.w <= L.company.x, `${W}x${H} mağaza/firma çakışıyor`);
  }
});

await test('Metin sadeleştirme ve birimler', () => {
  assert.equal(fold("ULTRA NATURA Detoks Shot 7'li"), 'ultra natura detoks shot 7li');
  assert.equal(fold('Sultan Sirkesi 1 Lt'), 'sultan sirkesi 1000ml');
  assert.equal(fold('0,5 L'), '500ml');
  assert.equal(fold('Çiğ Kakao 250 gr'), 'cig kakao 250g');
});

await test('Detox Shot ile Detox Mix karışmaz, ekler ayıklanır', () => {
  const m = createMatcher({ products });
  assert.equal(m('Ultra Natura Detox Shot - Zencefilli 60ml Hediyeli').productId, 'shot');
  assert.equal(m('DETOKS SHOT').productId, 'shot');
  assert.equal(m('Detox Mix Toz 250gr').productId, 'mix');
  assert.equal(m('Organik Detox Mix Kampanyalı').productId, 'mix');
  assert.equal(m('Zencefil Shotu').productId, 'zen');
  const set = m('Detox Shot + Detox Mix Set');
  assert.equal(set.method, 'bundle');
  assert.deepEqual(set.parts.map((x) => x.productId).sort(), ['mix', 'shot']);
  assert.equal(m('Elma Sirkesi').productId, null);
  // Bitişik yazım: "Detoxmix" = Detox Mix, "Detoxshot" = Detox Shot (karışmaz)
  assert.equal(m('Momordica Detoxmix - 250 ml').productId, 'mix');
  assert.equal(m('Detoxshot').productId, 'shot');
});

await test('Birleşik ad iki ürüne bölünür (Daily Shake Ginger Shot)', () => {
  const ps = [{ id: 'ds', name: 'Daily Shake' }, { id: 'gs', name: 'Ginger Shot' }, { id: 'd', name: 'Detox' }, { id: 'dsh', name: 'Detox Shot' }];
  let m = createMatcher({ products: ps });
  const r = m('Momordica Daily Shake Ginger Shot');
  assert.equal(r.method, 'bundle');
  assert.deepEqual(r.parts.map((x) => x.productId), ['ds', 'gs']);
  assert.equal(m('Daily Shake').productId, 'ds');
  assert.equal(m('Ginger Shot 7li').productId, 'gs');
  assert.equal(m('Detox Shot').productId, 'dsh'); // "Detox" alt kümesi → set sayılmaz
  // Katalogda set ürünün kendisi varsa o seçilir
  m = createMatcher({ products: [...ps, { id: 'set', name: 'Daily Shake Ginger Shot Set' }] });
  assert.equal(m('Daily Shake Ginger Shot Set').productId, 'set');
  // Elle set tanımı
  m = createMatcher({ products: ps, aliases: { [fold('DS+GS Paket')]: { productId: '__bundle', parts: [{ productId: 'ds', qty: 2 }, { productId: 'gs', qty: 1 }] } } });
  assert.deepEqual(m('DS+GS Paket').parts, [{ productId: 'ds', qty: 2 }, { productId: 'gs', qty: 1 }]);
  // Rapor: 3 adet set → 3 Daily Shake + 3 Ginger Shot
  const ctx = createContext({ products: ps, stores: [], campaigns: [], aliases: {}, settings: {} });
  const R = aggregate([{ k: 'a', date: '2026-09-24', sender: 'X', items: [{ name: 'Daily Shake Ginger Shot', qty: 3 }] }], ctx);
  assert.equal(R.products.get('ds').labelUnits, 3);
  assert.equal(R.products.get('gs').labelUnits, 3);
  assert.equal(R.unmatched.size, 0);
});

await test('Yapıştırılan ürün listesi: SKU ile eşleştir, sıra, tekrar, marka ayrımı', async () => {
  const { parseProductList, planCatalogReplace } = await import('../public/assets/js/core/catalog.js');
  const text = 'IC-CCN-250ML\tMomordica\tCoconut Mix\nIC-DTX-250ML\tMomordica\tDetoxMix\nGDA-DSK-200GR\tMomordica\tDaily Shake Ara Öğün Tozu\n' +
    'TAK-KMK-680GR - ULT\tUltra Natura\tKaramürver ve Karadut Özü\nTAK-KMK-680GR\tPower Vital\tKaramürver ve Karadut Özü\nIC-CCN-250ML\tMomordica\tCoconut Mix\n';
  const rows = parseProductList(text);
  assert.equal(rows.length, 5); // son satır tekrar
  const existing = [
    { id: 'old1', name: 'Coconut Mix', sku: 'IC-CCN-250ML', keywords: 'coconut mix' },
    { id: 'old2', name: 'Detox Mix', sku: 'IC-DTX-250ML', keywords: '' },
    { id: 'old3', name: 'Daily Shake', sku: '', keywords: '' },
    { id: 'gone', name: 'Silinecek Ürün', sku: 'X-1' },
  ];
  const plan = planCatalogReplace(existing, rows);
  assert.deepEqual(plan.products.map((p) => p.name), ['Coconut Mix', 'DetoxMix', 'Daily Shake Ara Öğün Tozu', 'Karamürver ve Karadut Özü', 'Karamürver ve Karadut Özü']);
  assert.equal(plan.products[0].id, 'old1');
  assert.equal(plan.products[1].id, 'old2');        // SKU ile eşleşti, adı değişti
  assert.equal(plan.removed.map((p) => p.id).join(), 'gone');
  // SKU'suz "Daily Shake" → listedeki "Daily Shake Ara Öğün Tozu"na birleşir, bağlantıları taşınır
  assert.equal(plan.remap.old3, plan.products[2].id);
  assert.ok(createMatcher({ products: plan.products })('Daily Shake').productId === plan.products[2].id);
  // Yanlış SKU: eski kayıtta Kabak yağı Tatlı Badem SKU'sunu taşıyorsa ad benzemediği için eşleşmez
  const p2 = planCatalogReplace([{ id: 'k', name: 'Kabak Çekirdeği Yağı', sku: 'YAG-TBD-250ML' }], parseProductList('YAG-KCY-250ML\tUltra Natura\tKabak Çekirdeği Yağı\nYAG-TBD-250ML\tUltra Natura\tTatlı Badem Yağı'));
  assert.equal(p2.products[0].id, 'k');
  assert.notEqual(p2.products[1].id, 'k');
  assert.equal(plan.products[3].category, 'Takviye & Kapsül');
  // Eski adla etiketler hâlâ eşleşir
  const m = createMatcher({ products: plan.products });
  assert.equal(m('Detox Mix').productId, 'old2');
  // Aynı adlı iki marka: mağazanın markasına göre ayrılır
  const ctx = createContext({ products: plan.products, stores: [{ id: 'pv', name: 'Power Vital İkas', platform: 'ikas', senders: ['Power Vital İkas'] }, { id: 'un', name: 'Ultra Natura İkas', platform: 'ikas', senders: ['Ultra Natura İkas'] }], campaigns: [], aliases: {}, settings: {} });
  const who = (sender) => aggregate([{ k: 'a', date: '2026-09-24', sender, items: [{ name: 'Karamürver ve Karadut Özü 680 gr', qty: 1 }] }], ctx);
  const pv = who('Power Vital İkas'), un = who('Ultra Natura İkas');
  assert.equal(plan.products.find((p) => p.brand === 'Power Vital').id, [...pv.products.keys()][0]);
  assert.equal(plan.products.find((p) => p.brand === 'Ultra Natura').id, [...un.products.keys()][0]);
});

await test('Liste: başlık satırı, 4 sütun, tekrar raporu, sona ekleme; marka yalnızca kendi mağazasında', async () => {
  const { parseProductList, planCatalogReplace } = await import('../public/assets/js/core/catalog.js');
  const rows = parseProductList('Ürün Adı\tMarka\tSKU\tKategori\nCoconut Mix\tMomordica\tIC-CCN-250ML\tİçecek & Mix\nFit 365\tPower Vital\tTAK-FIT-365\t\nCoconut Mix\tMomordica\tIC-CCN-250ML\tİçecek & Mix\n');
  assert.equal(rows.header, true);
  assert.equal(rows.lines, 3);
  assert.deepEqual(rows[0], { sku: 'IC-CCN-250ML', brand: 'Momordica', name: 'Coconut Mix', category: 'İçecek & Mix' });
  assert.deepEqual(rows.repeats.map((r) => [r.line, r.first]), [[3, 1]]);
  const r4 = parseProductList('IC-CCN-250ML\tMomordica\tCoconut Mix\tİçecek & Mix');
  assert.equal(r4[0].category, 'İçecek & Mix');
  // Sona ekle: mevcut sıra korunur, yeni ürün sona
  const existing = [{ id: 'z', name: 'Zencefil Shot' }, { id: 'c', name: 'Coconut Mix' }];
  const plan = planCatalogReplace(existing, rows, undefined, { mode: 'append' });
  assert.deepEqual(plan.products.map((p) => p.name), ['Zencefil Shot', 'Coconut Mix', 'Fit 365']);
  assert.equal(plan.products[1].brand, 'Momordica');
  assert.equal(plan.removed.length, 0);
  // Power Vital yalnızca Power Vital İkas'ta sayılır (varsayılan kural)
  const ps = [{ id: 'un', name: 'Karamürver ve Karadut Özü', brand: 'Ultra Natura' }, { id: 'pv', name: 'Karamürver ve Karadut Özü', brand: 'Power Vital' }, { id: 'fit', name: 'Fit 365', brand: 'Power Vital' }];
  const stores = [{ id: 'spv', name: 'Power Vital İkas', platform: 'ikas', senders: [] }, { id: 'sun', name: 'Ultra Natura Trendyol', platform: 'trendyol', senders: [] }, { id: 'sdo', name: 'Daily Organics Trendyol', platform: 'trendyol', senders: [] }];
  const run = (settings, sender, name) => [...aggregate([{ k: 'a', date: '2026-09-24', sender, items: [{ name, qty: 1 }] }], createContext({ products: ps, stores, campaigns: [], aliases: {}, settings })).products.keys()];
  assert.deepEqual(run({}, 'Daily Organics Trendyol', 'Karamürver ve Karadut Özü 680 gr'), ['pv']); // ürüne özel varsayılan: Daily Organics → Power Vital
  assert.deepEqual(run({}, 'Ultra Natura Trendyol', 'Karamürver ve Karadut Özü'), ['un']);
  assert.deepEqual(run({}, 'Power Vital İkas', 'Karamürver ve Karadut Özü'), ['pv']);
  assert.deepEqual(run({}, 'Daily Organics Trendyol', 'Fit 365'), []); // PV ürünü başka mağazada eşleşmez
  // Kaydedilmiş kural varsayılanın yerine geçer (boş = tüm mağazalar)
  assert.deepEqual(run({ brandStores: { 'Power Vital': [] } }, 'Daily Organics Trendyol', 'Fit 365'), ['fit']);
});

await test('Karadut: Ultra Natura mağazasında Ultra Natura, Daily Organics ve Power Vital İkas\'ta Power Vital', () => {
  const ps = [{ id: 'un', name: 'Karamürver ve Karadut Özü', brand: 'Ultra Natura' }, { id: 'pv', name: 'Karamürver ve Karadut Özü', brand: 'Power Vital' }, { id: 'fit', name: 'Fit 365', brand: 'Power Vital' }];
  const stores = [{ id: 'spv', name: 'Power Vital İkas', platform: 'ikas', senders: [] }, { id: 'sun', name: 'Ultra Natura Trendyol', platform: 'trendyol', senders: [] }, { id: 'sdo', name: 'Daily Organics Trendyol', platform: 'trendyol', senders: [] }];
  const run = (list, sender, name) => [...aggregate([{ k: 'a', date: '2026-09-24', sender, items: [{ name, qty: 1 }] }], createContext({ products: list, stores, campaigns: [], aliases: {}, settings: {} })).products.keys()];
  assert.deepEqual(run(ps, 'Daily Organics Trendyol', 'Karamürver ve Karadut Özü 680 gr'), ['pv']);
  assert.deepEqual(run(ps, 'Power Vital İkas', 'Karamürver ve Karadut Özü'), ['pv']);
  assert.deepEqual(run(ps, 'Ultra Natura Trendyol', 'Karamürver ve Karadut Özü'), ['un']);
  // Etikette marka açıkça yazıyorsa o markanın ürünü
  assert.deepEqual(run(ps, 'Daily Organics Trendyol', 'Ultra Natura Karamürver ve Karadut Özü'), ['un']);
  // Yalnızca Power Vital Karadut Daily Organics'e açılır; diğer PV ürünleri yine eşleşmez
  assert.deepEqual(run(ps, 'Daily Organics Trendyol', 'Fit 365'), []);
  // Ürün ayarında ek mağaza boş bırakılırsa varsayılan kapanır (Daily Organics → Ultra Natura)
  assert.deepEqual(run(ps.map((p) => (p.id === 'pv' ? { ...p, stores: [] } : p)), 'Daily Organics Trendyol', 'Karamürver ve Karadut Özü'), ['un']);
});

await test('Yeniden gönderim: yapıştırılan sipariş detayından ürün, adet ve tutar', async () => {
  const { parseResendText, parseMoney, detectStore } = await import('../public/assets/js/shared/resend.js');
  assert.equal(parseMoney('₺1.234,56'), 1234.56);
  assert.equal(parseMoney('₺199,00'), 199);
  const m = createMatcher({ products });
  const matchLine = (l) => m(l).productId;
  const text = `Sipariş No: 10234567890
Alıcı Adı Soyadı: ayşe yılmaz
Ultra Natura Detox Shot Zencefilli 60ml
Barkod: 8680000000011
Adet
2
Birim Fiyat ₺99,50
Detox Mix Toz 250gr
1 Adet
Satış Tutarı:

₺199,00

Satıcı İndirim Tutarı:

₺49,50

Faturalanacak Tutar:

₺149,50`;
  const r = parseResendText(text, matchLine);
  assert.equal(r.orderNo, '10234567890');
  assert.equal(r.recipient, 'ayşe yılmaz');
  assert.deepEqual(r.amounts, { sale: 199, discount: 49.5, billed: 149.5 });
  assert.deepEqual(r.items.map((x) => [x.productId, x.qty]), [['shot', 2], ['mix', 1]]);
  // Yalnızca tutarlar yapıştırılırsa ürün yok, tutarlar okunur
  const only = parseResendText('Satış Tutarı:\n\n₺199,00\n\nSatıcı İndirim Tutarı:\n\n₺49,50\n\nFaturalanacak Tutar:\n\n₺149,50', matchLine);
  assert.equal(only.items.length, 0);
  assert.equal(only.amounts.billed, 149.5);
  // Adet yoksa 1; "2x" etiket biçimi
  assert.deepEqual(parseResendText('2x Zencefil Shot\nSultan Sirkesi 500ml', matchLine).items.map((x) => [x.productId, x.qty, x.qtyFound]), [['zen', 2, true], ['s500', 1, false]]);
  assert.equal(detectStore('Mağaza: Daily Organics Trendyol', [{ id: 'd', name: 'Daily Organics Trendyol' }, { id: 'u', name: 'Ultra Natura' }]).id, 'd');
  // Kayıt: ürün sabitlenir, kampanya uygulanmaz
  const ctx = createContext({ products, stores: [], campaigns: [{ id: 'c', name: 'Hediye', active: true, condition: 'order', rewards: [{ productId: 'kakao', qty: 1 }], storeIds: [], platforms: [], triggerProductIds: [] }], aliases: {}, settings: {} });
  const R = aggregate([{ k: 'r', date: '2026-09-24', sender: 'X', source: 'resend', items: [{ name: 'Detox Shot', qty: 3, productId: 'shot' }] }], ctx);
  assert.equal(R.products.get('shot').labelUnits, 3);
  assert.equal(R.campaignUnits, 0);
});

await test('Gramaj/hacim farkı ayrı ürün sayılır', () => {
  const m = createMatcher({ products });
  assert.equal(m('Sultan Sirkesi - 500ml').productId, 's500');
  assert.equal(m('Sultan Sirkesi 1000 ml Cam Şişe').productId, 's1l');
  assert.equal(m('Sultan Sirkesi').productId, null);
});

await test('Paket çarpanı ve elle eşleştirme önceliği', () => {
  const m = createMatcher({ products, aliases: { [fold('Detox Shot + Detox Mix Set')]: { productId: 'mix', multiplier: 2 }, [fold('Kargo Bedeli')]: { productId: '__ignore' } } });
  assert.equal(m("Detox Shot 7'li Paket").multiplier, 7);
  assert.equal(m('Detox Shot x 14').multiplier, 14);
  assert.equal(m('Zencefil Shot 7li').multiplier, 1); // çarpan kapalı
  const a = m('Detox Shot + Detox Mix Set');
  assert.equal(a.productId, 'mix'); assert.equal(a.multiplier, 2); assert.equal(a.method, 'manual');
  assert.equal(m('Kargo Bedeli').ignored, true);
});

await test('Hariç kelime', () => {
  const m = createMatcher({ products: [{ id: 'd', name: 'Detox', exclude: 'mix shot' }, ...products] });
  assert.equal(m('Detox Çayı').productId, 'd');
  assert.equal(m('Detox Mix').productId, 'mix');
});

const config = {
  products,
  stores: [
    { id: 'ty1', name: 'UN Trendyol', platform: 'trendyol', senders: ['Ultra Natura Trendyol'] },
    { id: 'ik1', name: 'UN ikas', platform: 'ikas', senders: ['Ultra Natura Ikas'] },
    { id: 'sh1', name: 'UN Shop', platform: 'shopify', senders: ['Ultra Natura Shop'], active: false },
  ],
  campaigns: [
    { id: 'c1', name: 'Shot 2 al 1', active: true, platforms: ['trendyol', 'ikas'], storeIds: [], triggerProductIds: ['shot'], minQty: 2, rewardQty: 1, rewardProductId: '', mode: 'every', start: '2026-09-01', end: '' },
    { id: 'c2', name: 'Mix yanına kakao', active: true, platforms: [], storeIds: ['sh1'], triggerProductIds: ['mix'], minQty: 1, rewardQty: 1, rewardProductId: 'kakao', mode: 'once', start: '', end: '' },
    { id: 'c3', name: 'Durdurulmuş', active: false, platforms: [], storeIds: [], triggerProductIds: ['kakao'], minQty: 1, rewardQty: 5, rewardProductId: '', mode: 'every' },
    { id: 'c4', name: 'Karışık sepet', active: true, archived: true, platforms: [], storeIds: ['ik1'], triggerProductIds: ['shot', 'mix'], minQty: 3, rewardQty: 1, rewardProductId: 'kakao', countMode: 'sum', mode: 'every', start: '2026-09-20', end: '2026-09-25' },
  ],
  aliases: {},
  settings: {},
};

await test('Kampanyalar: platform, mağaza, tarih, katlanma, karışık sepet', () => {
  const ctx = createContext(config);
  const orders = [
    { k: 'a', date: '2026-09-23', sender: 'ULTRA NATURA TRENDYOL', items: [{ name: 'Detox Shot', qty: 5 }] }, // +2 shot
    { k: 'b', date: '2026-08-30', sender: 'Ultra Natura Trendyol', items: [{ name: 'Detox Shot', qty: 4 }] }, // kampanya başlamadan
    { k: 'c', date: '2026-09-23', sender: 'Ultra Natura Shop', items: [{ name: 'Detox Mix', qty: 3 }, { name: 'Ham Kakao Tozu', qty: 1 }] }, // +1 kakao, pasif mağaza yine tanınır
    { k: 'd', date: '2026-09-23', sender: 'Ultra Natura Ikas', items: [{ name: 'Detox Shot', qty: 1 }, { name: 'Detox Mix', qty: 2 }] }, // c4: 3 → +1 kakao
    { k: 'e', date: '2026-09-23', sender: 'Bilinmeyen Mağaza', items: [{ name: 'Elma Sirkesi', qty: 2 }] },
  ];
  const R = aggregate(orders, ctx);
  assert.equal(R.orders, 5);
  assert.equal(R.labelUnits, 5 + 4 + 3 + 1 + 1 + 2 + 2);
  assert.equal(R.campaignOrders, 3);
  assert.equal(R.products.get('shot').campaignUnits, 2);
  assert.equal(R.products.get('kakao').campaignUnits, 2);
  assert.equal(R.unmatched.size, 1);
  assert.ok([...R.stores.keys()].some((k) => k.startsWith('?')));
  const rows = productionRows(R, ctx);
  assert.deepEqual(rows.map((r) => r.product.id), ['shot', 'mix', 'kakao']); // katalog sırası
  assert.equal(rows[0].total, 5 + 4 + 1 + 2);
  const onlyTy = aggregate(orders, ctx, { platforms: ['trendyol'] });
  assert.equal(onlyTy.orders, 2);
});

await test('Kampanya: ürün hariç / tüm ürünler / mağaza hariç / tutar / farklı ürün / üst sınır / hediye paketi', () => {
  const base = { active: true, platforms: [], storeIds: [], start: '', end: '' };
  const cfg = (campaigns) => createContext({ ...config, campaigns });
  const o = { k: 'x', date: '2026-09-23', sender: 'Ultra Natura Trendyol', amount: 750, items: [{ name: 'Detox Shot', qty: 4 }, { name: 'Detox Mix', qty: 2 }, { name: 'Ham Kakao Tozu', qty: 1 }] };
  const rw = (c) => aggregate([o], cfg([{ id: 'c', name: 'c', ...base, ...c }])).products;
  // Ürün seçilmedi → tüm ürünler, her ürün ayrı: 4→+2, 2→+1, 1→0
  let P = rw({ triggerProductIds: [], minQty: 2, mode: 'every', rewards: [{ productId: '', qty: 1 }] });
  assert.equal(P.get('shot').campaignUnits, 2); assert.equal(P.get('mix').campaignUnits, 1);
  // Detox Shot hariç
  P = rw({ triggerProductIds: ['shot'], productMode: 'exclude', minQty: 2, rewards: [{ productId: '', qty: 1 }] });
  assert.equal(P.get('shot').campaignUnits, 0); assert.equal(P.get('mix').campaignUnits, 1);
  // Mağaza hariç → uygulanmaz
  P = rw({ storeIds: ['ty1'], storeMode: 'exclude', rewards: [{ productId: 'kakao', qty: 1 }], condition: 'order' });
  assert.equal(P.get('kakao').campaignUnits, 0);
  // Tutar: 750 TL, her 300 TL için 1 kakao → +2
  P = rw({ condition: 'amount', minAmount: 300, mode: 'every', rewards: [{ productId: 'kakao', qty: 1 }] });
  assert.equal(P.get('kakao').campaignUnits, 2);
  // 3 farklı ürün alana bir kez 1 zencefil
  P = rw({ condition: 'distinct', minQty: 3, mode: 'once', rewards: [{ productId: 'zen', qty: 1 }] });
  assert.equal(P.get('zen').campaignUnits, 1);
  // Karışık sepet toplamı 7 → her 2'de 1 (3), üst sınır 2
  P = rw({ condition: 'qty', countMode: 'sum', minQty: 2, mode: 'every', maxPerOrder: 2, rewards: [{ productId: 'kakao', qty: 1 }] });
  assert.equal(P.get('kakao').campaignUnits, 2);
  // Hediye paketi: her siparişe 1 kakao + 2 zencefil
  P = rw({ condition: 'order', rewards: [{ productId: 'kakao', qty: 1 }, { productId: 'zen', qty: 2 }] });
  assert.equal(P.get('kakao').campaignUnits, 1); assert.equal(P.get('zen').campaignUnits, 2);
});

await test('2. ürün 1 TL: yalnızca tek ürünlü ve 1 adetlik siparişe +1', () => {
  const ctx = createContext({
    products: [{ id: 'coco', name: 'Coconut Mix' }, { id: 'detox', name: 'Detox Shot' }],
    stores: [{ id: 'mom', name: 'Momordica Trendyol', platform: 'trendyol', senders: ['Momordica Trendyol'] }, { id: 'oth', name: 'Diğer', platform: 'trendyol', senders: ['Diğer Mağaza'] }],
    campaigns: [{ id: 'c', name: '2. ürün 1 TL', active: true, platforms: [], storeIds: ['mom'], triggerProductIds: ['coco'], condition: 'qty', countMode: 'each', mode: 'once', minQty: 1, maxQty: 1, pureOnly: true, rewards: [{ productId: '', qty: 1 }] }],
    aliases: {}, settings: {},
  });
  const extra = (items, sender = 'Momordica Trendyol') => aggregate([{ k: 'x', date: '2026-09-24', sender, items }], ctx).campaignUnits;
  assert.equal(extra([{ name: 'Coconut Mix', qty: 1 }]), 1);                                     // 1 coconut → +1
  assert.equal(extra([{ name: 'Coconut Mix', qty: 2 }]), 0);                                     // 2 coconut → yok
  assert.equal(extra([{ name: 'Coconut Mix', qty: 1 }, { name: 'Detox Shot', qty: 1 }]), 0);     // karışık → yok
  assert.equal(extra([{ name: 'Coconut Mix', qty: 1 }, { name: 'Detox Shot', qty: 2 }]), 0);     // karışık → yok
  assert.equal(extra([{ name: 'Detox Shot', qty: 1 }]), 0);                                      // kampanyasız ürün
  assert.equal(extra([{ name: 'Coconut Mix', qty: 1 }], 'Diğer Mağaza'), 0);                     // başka mağaza
});

await test('Katına tamamla: 1→2, 2→2, 3→4, 4→4', () => {
  const ctx = createContext({ products: [{ id: 'a', name: 'Coconut Mix' }], stores: [], aliases: {}, settings: {},
    campaigns: [{ id: 'c', name: 'Çifte tamamla', active: true, platforms: [], storeIds: [], triggerProductIds: ['a'], condition: 'qty', countMode: 'each', mode: 'roundup', minQty: 2, rewards: [{ productId: '', qty: 1 }] }] });
  const total = (q) => aggregate([{ k: 'x', date: '2026-09-24', sender: 'X', items: [{ name: 'Coconut Mix', qty: q }] }], ctx).totalUnits;
  assert.deepEqual([1, 2, 3, 4, 5].map(total), [2, 2, 4, 4, 6]);
});

await test('Etiket: adet hücrede üste / ortaya / alta hizalı, uzun ad alt satıra kayar', async () => {
  const { parsePage } = await import('../public/assets/js/shared/parser.js');
  const H = 283;
  const t = (str, x, y, size = 10) => ({ str, transform: [size, 0, 0, size, x, H - y] });
  const head = [t('trendyol', 11, 25, 12), t('7340037392099880', 172, 35, 7), t('Gönderici', 16, 50, 7), t('Momordica İkas', 67, 50, 7),
    t('Alıcı', 16, 69, 7), t('Ayşe Yılmaz', 67, 69), t('Adres', 16, 87, 7), t('Merkez, Elazığ', 67, 87), t('PTT KARGO', 16, 165, 9), t('2755050147526', 109, 185, 9)];
  const page = (items) => parsePage([...head, ...items], H).items;
  // Alta hizalı: adet, adın son satırıyla aynı hizada (eski sürüm iki ürünü birleştiriyordu)
  assert.deepEqual(page([t('1x', 19, 200, 12), t('DetoxMix', 45, 200), t('Daily Shake Ara Öğün Tozu - 200 gr (Kakao', 45, 211), t('Aromalı)', 45, 222), t('2x', 19, 222, 12)]),
    [{ qty: 1, name: 'DetoxMix' }, { qty: 2, name: 'Daily Shake Ara Öğün Tozu - 200 gr (Kakao Aromalı)' }]);
  // Ortalanmış
  assert.deepEqual(page([t('1x', 19, 200, 12), t('DetoxMix', 45, 200), t('Daily Shake Ara Öğün Tozu - 200 gr (Kakao', 45, 211), t('1x', 19, 216.5, 12), t('Aromalı)', 45, 222)]),
    [{ qty: 1, name: 'DetoxMix' }, { qty: 1, name: 'Daily Shake Ara Öğün Tozu - 200 gr (Kakao Aromalı)' }]);
  assert.deepEqual(page([t('1x', 19, 209.5, 12), t('Daily Shake', 45, 209.5), t('Ginger Shot', 45, 225.5), t('1x', 19, 231.5, 12)]),
    [{ qty: 1, name: 'Daily Shake' }, { qty: 1, name: 'Ginger Shot' }]);
  // Üste hizalı, alt satıra kayan ad
  assert.deepEqual(page([t('1x', 19, 200, 12), t('Daily Shake Ara Öğün Tozu - 200 gr (Kakao', 45, 200), t('Aromalı)', 45, 211), t('3x', 19, 222, 12), t('DetoxMix', 45, 222)]),
    [{ qty: 1, name: 'Daily Shake Ara Öğün Tozu - 200 gr (Kakao Aromalı)' }, { qty: 3, name: 'DetoxMix' }]);
  // Ortalanmış, üç ürün, ortadaki iki satır
  assert.deepEqual(page([t('2x', 19, 200, 12), t('Coconut Mix', 45, 200), t('Momordica Daily Shake', 45, 211), t('1x', 19, 216.5, 12), t('Ananaslı 250 gr', 45, 222), t('1x', 19, 233, 12), t('Ginger Shot', 45, 233)]),
    [{ qty: 2, name: 'Coconut Mix' }, { qty: 1, name: 'Momordica Daily Shake Ananaslı 250 gr' }, { qty: 1, name: 'Ginger Shot' }]);
});

await test('Etiket: üst başlığı basılmamış ikas/PTT etiketi ayrı sipariş sayılır (devam sanılmaz), "!!!" ad dışında', async () => {
  const { parsePage, combinePages } = await import('../public/assets/js/shared/parser.js');
  const H = 283;
  const t = (str, x, y, size = 10) => ({ str, transform: [size, 0, 0, size, x, H - y] });
  // Normal: üstte "ikas" + numara
  const normal = [t('i̇kas', 11, 26, 12), t('2755060000001', 172, 35, 7), t('Gönderici', 16, 51, 7), t('Ultranatura İkas', 67, 51, 7), t('Alıcı', 16, 69, 7), t('Örnek Bir', 67, 69),
    t('Adres', 16, 88, 7), t('Merkez, Muğla', 67, 88), t('PTT KARGO', 16, 170, 9), t('2755060000001', 109, 190, 9), t('1x', 19, 217, 12), t('ERK Sirkesi - 500ml', 45, 217)];
  // Başlıksız şablon: aynı alanlar, üst kısım yok
  const headless = [t('Gönderici', 16, 23, 7), t('Ultranatura İkas', 67, 23, 7), t('Alıcı', 16, 41, 7), t('Örnek İki', 67, 41), t('Adres', 16, 60, 7), t('Konak, İzmir', 67, 60),
    t('PTT KARGO', 16, 131, 9), t('2755060000002', 109, 151, 9), t('3x', 19, 177, 12), t('Detox Kahve', 45, 177), t('!!!', 120, 276, 14)];
  const cont = [t('(devam) 218868', 11, 20, 9), t('1x', 19, 44, 12), t('Enginar Sirkesi - 500 ml', 45, 44), t('!!!', 120, 276, 14)];
  const pages = [normal, cont, headless].map((p, i) => Object.assign(parsePage(p, H), { file: 'x.pdf', filePage: i + 1 }));
  assert.equal(pages[2].orderNo, '2755060000002');
  const { orders } = combinePages(pages);
  assert.deepEqual(orders.map((o) => [o.orderNo, o.items.map((it) => `${it.qty}x ${it.name}`)]), [
    ['2755060000001', ['1x ERK Sirkesi - 500ml', '1x Enginar Sirkesi - 500 ml']],
    ['2755060000002', ['3x Detox Kahve']],
  ]);
});

await test('Excel ürün hücresi ayrıştırma', async () => {
  const { parseItems } = await import('../public/assets/js/core/sheets.js');
  assert.deepEqual(parseItems('Okyanus Oda Kokusu OK, one size x1, Lavanta Oda Kokusu LK, one size x2', 3), [
    { name: 'Okyanus Oda Kokusu OK, one size', qty: 1 }, { name: 'Lavanta Oda Kokusu LK, one size', qty: 2 },
  ]);
  assert.deepEqual(parseItems('Detox Shot', 4), [{ name: 'Detox Shot', qty: 4 }]);
});

await test('Oturum jetonu imza ve süre kontrolü', async () => {
  const t = await signToken({ u: 'sami', r: 'admin', exp: Date.now() + 1000 }, 'gizli-anahtar-1234567890');
  assert.equal((await verifyToken(t, 'gizli-anahtar-1234567890')).u, 'sami');
  assert.equal(await verifyToken(t, 'baska-anahtar-1234567890'), null);
  assert.equal(await verifyToken(t.slice(0, -2) + 'xx', 'gizli-anahtar-1234567890'), null);
  const old = await signToken({ u: 'sami', r: 'admin', exp: Date.now() - 1 }, 'gizli-anahtar-1234567890');
  assert.equal(await verifyToken(old, 'gizli-anahtar-1234567890'), null);
});

await test('USERS değişkeni ayrıştırma', () => {
  const u = parseUsers('Sami:Gizli:Şifre!1:admin, ayse:abc123:personel;\nmuhasebe:x:izleyici\nbos:\nali:sifre');
  assert.deepEqual(u.map((x) => [x.username, x.password, x.role]), [
    ['sami', 'Gizli:Şifre!1', 'admin'], ['ayse', 'abc123', 'personel'], ['muhasebe', 'x', 'izleyici'], ['ali', 'sifre', 'personel'],
  ]);
});

await test('Yeniden gönderim: "Sipariş Mesajı" başlığı alıcı adı sayılmaz', async () => {
  const { parseOrderList } = await import('../public/assets/js/shared/resend.js');
  const block = (no, before, name, after, product) => `#${no}\n\nSipariş Tarihi:\n\n10.10.2026 08:32\n\nPaket No:\n\n4232056487\n\nTeslimat No:\n\n10925934261\n\nTermin Süresi:\n\n1 gün 21 saat 28 dakika\n\t\n\n${before}${name}\n${after}\t\n\n1\n${product}, one size-image\n${product}, one size\n\nStok Kodu:\n\nmerchantSku\n\nBarkod:\n\n8682742502916\n\n₺699,00\n\t\n\n7340037888556903\n\nSatıcı anlaşmalı kargo\n\t\n\nSatış Tutarı:\n\n₺699,00\n`;
  const text = block('11674717664', 'Sipariş Mesajı\n\n', 'Deniz Örnek Yılmaz', "\nTrendyol Plus'lı\n", 'Lavanta Oda Kokusu LK')
    + block('11679682710', '', 'Selin Deneme', '', 'Lavanta Oda Kokusu LK')
    + block('11668013887', '', 'özge Test', "\nTrendyol Plus'lı\n", 'Lavanta Oda Kokusu LK')
    + block('11600000009', 'SİPARİŞ MESAJI\n\n', 'Ali Veli', '', 'Lavanta Oda Kokusu LK')
    + block('11600000010', 'Sipariş Mesajı:\n\n', 'Ayşe Kaya', '', 'Lavanta Oda Kokusu LK');
  const list = parseOrderList(text);
  assert.deepEqual(list.map((o) => o.recipient), ['Deniz Örnek Yılmaz', 'Selin Deneme', 'özge Test', 'Ali Veli', 'Ayşe Kaya']);
  assert.equal(list[0].items.length, 1);
  assert.equal(list[0].code, '7340037888556903');
  // Panelden kopyalamada görünmez karakterler, ayrık harfler ve farklı başlık yazımları
  const tricky = block('11600000011', 'Sipariş\u200b Mesajı\n\n', 'Can Örnek', '', 'Lavanta Oda Kokusu LK')
    + block('11600000012', 'Sipari\u0073\u0327 Mesaj\u0131\r\n\r\n', 'Ece Örnek', '', 'Lavanta Oda Kokusu LK') // "ş" ayrık yazılmış (NFD)
    + block('11600000013', 'Sipariş Mesajı Var\n\n', 'Efe Örnek', '', 'Lavanta Oda Kokusu LK')
    + block('11600000014', '\ufeffSipariş Mesajı\n\n', 'Ada Örnek', '', 'Lavanta Oda Kokusu LK');
  assert.deepEqual(parseOrderList(tricky).map((o) => o.recipient), ['Can Örnek', 'Ece Örnek', 'Efe Örnek', 'Ada Örnek']);
});

await test('Stok kontrol: KALAN sayfası okunur, ilk yüklenen önce pay alır, yetmeyen sipariş stok ayırmaz', async () => {
  const { parseStockRows, matchStock, checkStock } = await import('../public/assets/js/shared/stock.js');
  const items = parseStockRows([['SKU', 'MARKA', 'ÜRÜN ADI', 'GİRİŞ', 'ÇIKIŞ', 'KALAN'], ['A-1', 'M', 'Ürün A', '10', '5', '5'], ['B-1', 'M', 'Ürün B', '9', '7', '1.234'], ['', '', '', '', '', '']]);
  assert.deepEqual(items.map((i) => i.qty), [5, 1234]);
  const stock = matchStock([{ id: 'a', name: 'Ürün A', sku: 'a-1' }, { id: 'b', name: 'ürün b', sku: '' }, { id: 'c', name: 'Ürün C', sku: 'C-1' }], items);
  assert.equal(stock.get('a').qty, 5);
  assert.equal(stock.get('b').by, 'name');
  assert.ok(!stock.has('c'));
  const ord = (no, lines, rewards = []) => ({ order: { no }, lines: lines.map(([productId, units]) => ({ productId, units })), rewards });
  const R = checkStock([ord('1', [['a', 3]]), ord('2', [['a', 2]], [{ productId: 'a', qty: 1 }]), ord('3', [['a', 2], ['c', 4]])], stock);
  assert.deepEqual(R.blocked.map((b) => b.c.order.no), ['2']); // 3 + (2+1) > 5; 3. sipariş kalan 2 ile çıkar
  assert.equal(R.ok, 2);
  assert.deepEqual(R.rows.map((r) => [r.productId, r.need, r.short]), [['a', 8, 3]]);
  assert.equal(R.notInSheet.get('c'), 4);
  // Kampanya hediyesi sayılmazsa 2. sipariş de çıkar
  assert.equal(checkStock([ord('1', [['a', 3]]), ord('2', [['a', 2]], [{ productId: 'a', qty: 1 }])], stock, { includeRewards: false }).blocked.length, 0);
  // Bütün stok: katalog sırası (siparişsizler dahil) + sitede olmayan tablo satırları
  const { fullStockList } = await import('../public/assets/js/shared/stock.js');
  const all = fullStockList([{ id: 'c', name: 'Ürün C', sku: 'C-1' }, { id: 'b', name: 'ürün b', sku: '' }, { id: 'a', name: 'Ürün A', sku: 'a-1' }], stock, [...items, { sku: 'Z-9', name: 'Ürün Z', qty: 7 }], R.rows, R.notInSheet);
  assert.deepEqual(all.map((r) => [r.name, r.stock, r.need, r.inSheet, !!r.notInCatalog]), [['Ürün C', null, 4, false, false], ['ürün b', 1234, 0, true, false], ['Ürün A', 5, 8, true, false], ['Ürün Z', 7, 0, true, true]]);
});

await test('Aynı içeriğe göre sırala: eşsiz başta, gruplar azdan kalabalığa (en kalabalık en sonda), devam sayfası ana etiketinden ayrılmaz', async () => {
  const { sortByContent, verifyOrder } = await import('../public/assets/js/shared/sortlabels.js');
  // 1:A(+2 devam) 3:B 4:A 5:C(+6 devam) 7:B 8:A 9:mükerrer(+10 devam)
  const st = [1, 0, 1, 1, 1, 0, 1, 1, 1, 0].map((x) => ({ start: !!x }));
  const it = (...n) => n.map((name) => ({ name, qty: 1 }));
  const orders = [
    { orderNo: 'a1', pageNos: [1, 2], items: it('Lavanta', 'Okyanus') }, { orderNo: 'b1', pageNos: [3], items: it('Pudra') },
    { orderNo: 'a2', pageNos: [4], items: it('okyanus', 'Lavanta') }, { orderNo: 'c1', pageNos: [5, 6], items: it('Vanilya') },
    { orderNo: 'b2', pageNos: [7], items: it('Pudra') }, { orderNo: 'a3', pageNos: [8], items: it('Lavanta', 'Okyanus') },
  ];
  const S = sortByContent(st, orders);
  assert.deepEqual(S.order, [5, 6, 3, 7, 1, 2, 4, 8, 9, 10]); // eşsiz C (devamıyla), B×2, A×3, mükerrer en sonda (devamıyla)
  assert.equal(S.groups.length, 2); assert.equal(S.unique.length, 1); assert.equal(S.loose.length, 1);
  assert.throws(() => verifyOrder(st, [2, 1, 4, 8, 3, 7, 5, 6, 9, 10]), /Devam sayfası/);
  assert.throws(() => verifyOrder(st, [1, 2, 4, 8, 3, 7, 5, 6, 9, 9]), /eksik ya da iki kez/);
  // Okuyucu devam sayfasını siparişe bağlayamasa bile (start:false) önceki sayfasıyla birlikte taşınır
  const S2 = sortByContent([{ start: true }, { start: true }, { start: false }, { start: true }], [{ pageNos: [1], items: it('X') }, { pageNos: [2], items: it('Y') }, { pageNos: [4], items: it('X') }]);
  assert.deepEqual(S2.order, [2, 3, 1, 4]); // eşsiz Y (bağlanamayan devamıyla) başta
  // Tam istenen sıra: eşsizler, sonra 2'liler, 3'lüler, 4'lüler (en kalabalık en sonda); girdi sırası karışık
  const mk = (seq) => seq.map((name, i) => ({ orderNo: String(i + 1), pageNos: [i + 1], items: it(name) }));
  const seq = ['D', 'A', 'X', 'B', 'A', 'D', 'Y', 'A', 'D', 'B', 'D', 'A', 'Z', 'B'];
  const S3 = sortByContent(seq.map(() => ({ start: true })), mk(seq));
  assert.equal(S3.order.map((p) => seq[p - 1]).join(''), 'XYZ' + 'BBB' + 'DDDD' + 'AAAA'); // D ve A 4'er: eşitte ilk görülen önce
  assert.deepEqual(S3.groups.map((g) => g.blocks.length), [3, 4, 4]);
  const S4 = sortByContent(['A', 'A', 'B', 'C', 'B', 'A', 'C', 'C', 'C', 'E'].map(() => ({ start: true })), mk(['A', 'A', 'B', 'C', 'B', 'A', 'C', 'C', 'C', 'E']));
  assert.deepEqual(S4.order, [10, 3, 5, 1, 2, 6, 4, 7, 8, 9]); // E (eşsiz), B×2, A×3, C×4
  // Aynı ürün iki satıra bölünmüş etiket = "2x" yazan etiket
  const { contentKey } = await import('../public/assets/js/shared/sortlabels.js');
  assert.equal(contentKey([{ name: 'Lavanta', qty: 1 }, { name: 'lavanta', qty: '1' }]), contentKey([{ name: 'Lavanta', qty: 2 }]));
});

await test('Kampanya yalnızca kendi tarihlerinde: başlangıç öncesi yok, durdurulan günler yok, durdurma öncesi korunur', () => {
  const ps = [{ id: 'g', name: 'Ginger Shot' }];
  const base = { id: 'k1', name: '2 al 1 hediye', active: true, condition: 'qty', minQty: 2, mode: 'once', rewards: [{ productId: 'g', qty: 1 }], start: '2026-12-10', end: '' };
  const ctxOf = (c) => createContext({ products: ps, stores: [], campaigns: [c], aliases: {}, settings: {} });
  const gift = (ctx, date) => computeOrder({ k: date, date, sender: 'X', items: [{ name: 'Ginger Shot', qty: 2 }] }, ctx).rewards.length;
  let ctx = ctxOf(base);
  assert.equal(gift(ctx, '2026-12-09'), 0); // başlamadan önce
  assert.equal(gift(ctx, '2026-12-10'), 1);
  // 15'inde durduruldu, 20'sinde yeniden başlatıldı → 15–19 arası yok; öncesi ve sonrası var
  ctx = ctxOf({ ...base, pauses: [{ from: '2026-12-15', to: '2026-12-19' }] });
  assert.deepEqual(['2026-12-12', '2026-12-15', '2026-12-19', '2026-12-20'].map((d) => gift(ctx, d)), [1, 0, 0, 1]);
  // Hâlâ durdurulmuş (aktif değil): durdurmadan önceki günler korunur
  ctx = ctxOf({ ...base, active: false, pauses: [{ from: '2026-12-15', to: '' }] });
  assert.deepEqual(['2026-12-14', '2026-12-15', '2026-12-30'].map((d) => gift(ctx, d)), [1, 0, 0]);
  // Eski kayıt: durdurulmuş ama aralık bilgisi yok → eskisi gibi hiç hesaplanmaz
  assert.equal(gift(ctxOf({ ...base, active: false }), '2026-12-12'), 0);
});

await test('Depo/envanter tablosu: başlıklar tanınır, giriş/çıkış sayfa adından, TR sayı ve tarih, özetler', async () => {
  const { parseTab, num, ymdOf, summarize, bySource, parseSheetTabs, cellValue } = await import('../public/assets/js/shared/inventory.js');
  const { parseCsv } = await import('../public/assets/js/shared/csv.js');
  assert.deepEqual(['1.234', '1.234,5', '1234.5', '12 adet', '-3', '', 'x', '1,250'].map(num), [1234, 1234.5, 1234.5, 12, -3, null, null, 1250]);
  assert.deepEqual(['03.12.2026', '3/12/2026', '2026-12-03', 'Date(2026,11,3)', '31.02.2026', '12/25/2026'].map(ymdOf), ['2026-12-03', '2026-12-03', '2026-12-03', '2026-12-03', '', '2026-12-25']);
  // Başlık 2. satırda, ilk satır tek hücre (gviz virgüllü)
  const csv = '"DEPO GİRİŞ KAYITLARI"\n"Tarih","Ürün Kodu","Ürün Adı","Miktar","Tedarikçi","İrsaliye No","Açıklama"\n"03.12.2026","A-1","Örnek A","1.500","Firma X","I-1","not"\n"04.12.2026","A-1","Örnek A","500","Firma Y","",""\n"","","TOPLAM","2.000","","",""';
  const g = parseTab('DEPO GİRİŞ', parseCsv(csv, ','));
  assert.equal(g.kind, 'moves');
  assert.deepEqual(g.moves.map((m) => [m.date, m.sku, m.in, m.out, m.from]), [['2026-12-03', 'A-1', 1500, 0, 'Firma X'], ['2026-12-04', 'A-1', 500, 0, 'Firma Y']]);
  const c = parseTab('ÇIKIŞ', [['TARİH', 'SKU', 'ADET', 'NEREYE'], ['05.12.2026', 'A-1', '300', 'Sevk']]);
  assert.deepEqual(c.moves.map((m) => [m.in, m.out, m.to]), [[0, 300, 'Sevk']]);
  // Ayrı Giriş/Çıkış sütunları ve İşlem sütunu
  const t = parseTab('Hareket', [['Tarih', 'SKU', 'Giriş', 'Çıkış'], ['01.12.2026', 'B', '10', ''], ['02.12.2026', 'B', '', '4']]);
  assert.deepEqual(t.moves.map((m) => [m.in, m.out]), [[10, 0], [0, 4]]);
  const k = parseTab('Kayıt', [['Tarih', 'SKU', 'İşlem', 'Miktar'], ['01.12.2026', 'B', 'Çıkış', '7'], ['01.12.2026', 'B', 'Giriş', '9']]);
  assert.deepEqual(k.moves.map((m) => [m.in, m.out]), [[0, 7], [9, 0]]);
  // Stok (kalan) sayfası
  const b = parseTab('KALAN', [['SKU', 'GİRİŞ', 'ÇIKIŞ', 'KALAN'], ['A-1', '10', '4', '6']]);
  assert.equal(b.kind, 'balance');
  assert.equal(b.balances[0].balance, 6);
  // Özet: SKU büyük/küçük harf farkı aynı ürün
  const all = [...g.moves, ...c.moves, ...parseTab('Giriş', [['Tarih', 'SKU', 'Adet', 'Nereden'], ['07.12.2026', 'a-1', 5, 'Firma X']]).moves];
  const s = summarize(all);
  assert.equal(s.length, 1);
  assert.deepEqual([s[0].in, s[0].out, s[0].lastIn, s[0].lastOut], [2005, 300, '2026-12-07', '2026-12-05']);
  assert.deepEqual(bySource(all).map((x) => [x.name, x.qty]), [['Firma X', 1505], ['Firma Y', 500]]);
  // Excel hücreleri: sayı sayı kalır (1.234 ondalık binlik sanılmaz), tarih gün.ay.yıl, formül sonucu, zengin metin
  assert.deepEqual([1.234, new Date(Date.UTC(2026, 11, 3)), { formula: 'A1', result: 7 }, { richText: [{ text: 'Ör' }, { text: 'nek' }] }, null].map(cellValue), [1.234, '03.12.2026', 7, 'Örnek', '']);
  const x = parseTab('GİRİŞ', [['Tarih', 'SKU', 'Miktar'], ['03.12.2026', 'Z', 1.5], ['04.12.2026', 'Z', 1234]]);
  assert.deepEqual(x.moves.map((m) => m.in), [1.5, 1234]);
  // Sunucu .xlsx okuyucu: sayfa adları, gizli sayfa, tarih, sayı, paylaşılan metin, boş biçimli hücreler atlanır
  const { readXlsx } = await import('../netlify/lib/xlsx.js');
  const xs = readXlsx((await import('node:fs')).readFileSync(new URL('./fixtures/ornek.xlsx', import.meta.url)));
  assert.deepEqual(xs.map((w) => [w.name, w.hidden]), [['ANA GİRİŞ PANELİ', false], ['GİRİŞLER', true], ['KALAN', false]]);
  assert.deepEqual(xs[0].rows.slice(1, 3), [['03.12.2026', '', '', 1001, 'Örnek Şişe & Kapak', 1.5, 'Örnek A.Ş.'], ['04.12.2026', '', '', 'A-2', 'Deneme Etiket', 1234]]);
  assert.equal(xs[0].rows.length, 3);
  const xm = parseTab(xs[0].name, xs[0].rows).moves;
  assert.deepEqual(xm.map((m) => [m.date, m.sku, m.in, m.from]), [['2026-12-03', '1001', 1.5, 'Örnek A.Ş.'], ['2026-12-04', 'A-2', 1234, '']]);
  // Yönü belli olmayan Tarih + Miktar sayfası hareket sayılmaz (stok listesi)
  const y = parseTab('GÜNLÜK VERİ', [['Tarih', 'SKU', 'Ürün', 'Toplam'], ['03.12.2026', 'Z', 'Örnek', 40]]);
  assert.equal(y.kind, 'balance');
  assert.equal(y.moves.length, 0);
  assert.equal(y.balances[0].balance, 40);
  assert.deepEqual(parseSheetTabs('items.push({name: "GİRİŞ", pageUrl: "x\\x26gid\\x3d0", gid: "0",initialSheet: true});items.push({name: "Stok \\/ Kalan", pageUrl: "y", gid: "42"});'), [{ name: 'GİRİŞ', gid: '0' }, { name: 'Stok / Kalan', gid: '42' }]);
});

await test('Menü yetkileri: özel ayar yoksa rol kuralları aynen, varsa sayfa seviyesi, site sahibi her yerde düzenler', async () => {
  const { resolveLevels, sanitizePerms, defaultLevel } = await import('../public/assets/js/shared/pages.js');
  // Eski davranış: izleyici etiket yükleyemez/göremez, personel ürünleri değiştiremez, yönetici her şey
  assert.equal(defaultLevel('izleyici', 'upload'), 'none');
  assert.equal(defaultLevel('izleyici', 'orders'), 'view');
  assert.equal(defaultLevel('personel', 'products'), 'view');
  assert.equal(defaultLevel('personel', 'upload'), 'edit');
  assert.equal(defaultLevel('admin', 'products'), 'edit');
  const perms = sanitizePerms({ ali: { orders: 'none', products: 'edit', yok: 'edit', upload: 'kötü' }, sefa: { orders: 'none' }, kimse: { orders: 'view' } }, ['ali', 'veli']);
  assert.deepEqual(perms, { ali: { orders: 'none', products: 'edit' } });
  const L = resolveLevels('ali', 'personel', false, perms);
  assert.deepEqual([L.orders, L.products, L.product, L.upload, L.dispatch], ['none', 'edit', 'edit', 'edit', 'edit']);
  const O = resolveLevels('sefa', 'admin', true, { sefa: { orders: 'none' } });
  assert.ok(Object.values(O).every((v) => v === 'edit'));
});

await test('Kapasite: malzemeler, yapılabilecek adet, ortak malzemede stoğun tamamı her ürüne, kaç gün/sipariş yeter', async () => {
  const { computeCapacity } = await import('../public/assets/js/shared/capacity.js');
  const products = [{ id: 'edk', name: 'Örnek EDK' }, { id: 'a', name: 'Çok satan' }, { id: 'b', name: 'Az satan' }, { id: 'h', name: 'Hazır içecek' }, { id: 'x', name: 'Reçetesiz' }];
  const recipes = {
    edk: { mode: 'made', parts: [{ key: 'S:BL', qty: 4 }, { key: 'S:KT', qty: 1 }, { key: 'S:BANT', qty: 1 }] },
    a: { mode: 'made', parts: [{ key: 'S:HAM', qty: 2 }] },
    b: { mode: 'made', parts: [{ key: 'S:HAM', qty: 2 }] },
    h: { mode: 'ready', parts: [], ready: { key: 'S:HZR' } },
  };
  const parts = new Map([['S:BL', { qty: 4001, name: 'Blister' }], ['S:KT', { qty: 900 }], ['S:BANT', { qty: 5000 }], ['S:HAM', { qty: 1000 }], ['S:HZR', { qty: 70 }]]);
  const finished = new Map([['edk', 100], ['h', 30]]);
  const sales = new Map([['edk', { units: 900, orders: 300 }], ['a', { units: 90, orders: 90 }], ['b', { units: 10, orders: 10 }], ['h', { units: 30, orders: 10 }]]);
  const { rows, components } = computeCapacity({ products, recipes, parts, finished, sales, days: 30 });
  const R = Object.fromEntries(rows.map((r) => [r.id, r]));
  // EDK: blister 4001/4 = 1000, kutu 900, bant 5000 → 900 (darboğaz kutu); toplam 1000; günde 30 → 33,3 gün; sipariş başı 3 → 333 sipariş
  assert.deepEqual([R.edk.makeable, R.edk.bottleneck.key, R.edk.total], [900, 'S:KT', 1000]);
  assert.equal(Math.round(R.edk.daysLeft * 10), 333);
  assert.equal(Math.round(R.edk.ordersLeft), 333);
  // Ortak malzeme 1000, ürün başına 2: paylaştırma yok, her ürün için 500
  assert.deepEqual([R.a.makeable, R.b.makeable], [500, 500]);
  // Malzemenin kendi süresi toplam tüketime göre: 1000 / (3×2 + 0,333×2) = 150 gün
  assert.equal(Math.round(components.find((c) => c.key === 'S:HAM').days), 150);
  // Hazır gelen: depodaki hazır ürün + satışa hazır stok
  assert.deepEqual([R.h.makeable, R.h.readyStock, R.h.total], [0, 70, 100]);
  assert.deepEqual([R.x.mode, R.x.total, R.x.daysLeft], ['none', 0, Infinity]);
  assert.equal(components.find((c) => c.key === 'S:HAM').users.length, 2);
  // Satış olmasa da aynı: stoğun tamamı
  const z = computeCapacity({ products, recipes, parts, sales: new Map(), days: 30 });
  assert.deepEqual(z.rows.filter((r) => ['a', 'b'].includes(r.id)).map((r) => r.makeable), [500, 500]);
});

await test('Tahmin: geriye dönük test ile yöntem seçimi, haftanın günü etkisi, eğilim, geçmiş tahmin düzeltmesi', async () => {
  const { forecast, wape, scoreLogs } = await import('../public/assets/js/shared/forecast.js');
  // Pazar 0, hafta içi 100: haftanın günü yöntemi neredeyse hatasız bilmeli
  const y = Array.from({ length: 84 }, (_, i) => (i % 7 === 0 ? 0 : 100));
  const f = forecast(y, 0, 14);
  assert.ok(f.err < 0.05, 'hata ' + f.err);
  assert.ok(f.fc[0] < 3, 'pazar ' + f.fc[0]); // 84. gün Pazar
  assert.ok(Math.abs(f.fc[1] - 100) < 3, 'pzt ' + f.fc[1]);
  // Artan seri: eğilim yukarı, tahmin son düzeyin altında kalmamalı
  const up = Array.from({ length: 70 }, (_, i) => 50 + i * 2);
  const u = forecast(up, 1, 7);
  assert.ok(u.change14 > 0.1 && u.next7 / 7 > 150, JSON.stringify([u.change14, u.next7]));
  assert.equal(wape([10, 10], [8, 12]), 0.2);
  // Kısa geçmiş: son 7 gün ortalaması
  assert.equal(forecast([5, 5, 5], 0, 3).best, 'ort7');
  // Geçmiş tahminler hep %20 fazla çıkmış → düzeltme katsayısı ≈ 0,83
  const add = (d, k) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + k); return t.toISOString().slice(0, 10); };
  const s = scoreLogs([{ date: '2026-12-01', items: [{ id: 'p', start: '2026-12-01', f: [12, 12, 12, 12] }] }], () => 10, '2026-12-03', add);
  assert.deepEqual([s.byId.get('p').act, s.byId.get('p').fc], [30, 36]);
  assert.equal(Math.round(s.byId.get('p').bias * 100), 83);
  assert.ok(Math.abs(forecast(y, 0, 7, { bias: 0.83 }).fc[1] - 83) < 2);
});

await test('E-Tablolar veri düzeni: sabit bloklar, yalnızca tam sayı ve ISO tarih, formül sanılacak metin yok', async () => {
  const { buildSheetRows, toCsv, P_START, S_START, D_START, T } = await import('../public/assets/js/shared/gsheet.js');
  const products = [{ id: 'a', name: 'Örnek Mix', sku: 'S1', brand: 'Marka', category: 'İçecek' }, { id: 'b', name: '=KÖTÜ', sku: 'S2' }, { id: 'c', name: 'Pasif', active: false }];
  const days = [
    { date: '2026-12-07', orders: 10, units: 25, p: { a: [20, 9], b: [5, 3] }, st: { x: [10, 25, 'Örnek Mağaza', 'trendyol'] } },
    { date: '2026-12-08', orders: 0, units: 0, p: {}, st: {} },
  ];
  const capRows = [{ id: 'a', mode: 'made', total: 1000.4, ordersLeft: 333.9, finished: 100, makeable: 900, readyStock: 0, daily: 30.6, daysLeft: 32.7 }];
  const { rows, warn } = buildSheetRows({ products, days, capRows, today: '2026-12-09' });
  assert.deepEqual(warn, []);
  assert.equal(rows[P_START - 1][0], T.product);
  assert.deepEqual(rows[P_START - 1].slice(0, 14), ['ÜRÜN', '2026-12-09', 'Örnek Mix', 'S1', 'Marka', 'İçecek', 1000, 333, 100, 900, 31, 32, '2027-01-10', 'Fabrikada hazırlanıyor']);
  assert.equal(rows[P_START][2], ' =KÖTÜ'); // formül sanılmasın
  assert.equal(rows.filter((r) => r[0] === T.product).length, 2); // pasif ve satışsız ürün yok
  assert.equal(rows[S_START - 2][0], T.empty);
  assert.deepEqual(rows[S_START - 1].slice(0, 6), ['MAĞAZA-LİSTE', '', 'Örnek Mağaza', '', '', 'trendyol']);
  assert.deepEqual(rows[D_START - 1], ['GÜN', '2026-12-07', '', '', '', '', 25, 10, '', '', '', '', '', '', 1]); // Pazartesi = 1
  assert.equal(rows[D_START][0], T.day);
  assert.deepEqual(rows.filter((r) => r[0] === T.sale).map((r) => [r[2], r[6], r[7]]), [['Örnek Mix', 20, 9], [' =KÖTÜ', 5, 3]]);
  assert.equal(rows.filter((r) => r[0] === T.store).length, 1);
  const csv = toCsv(rows);
  assert.ok(!/\d\.\d/.test(csv.replace(/\d{4}-\d{2}-\d{2}/g, '')), 'ondalık sayı olmamalı');
  assert.ok(csv.startsWith('Tür,Tarih,Ad'));
});

await test('E-Tablolar tahmin sütunları ve sonraki 30 gün satırları', async () => {
  const { buildSheetRows, G_ROW, P_START, T, TOTAL_NAME, DIR } = await import('../public/assets/js/shared/gsheet.js');
  const { forecastSet, describe } = await import('../public/assets/js/shared/forecast.js');
  const add = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const days = Array.from({ length: 70 }, (_, i) => { const u = 10 + Math.round(i / 5); return { date: add('2026-10-01', i), has: true, orders: u, units: u, p: { a: [u, u] }, st: {} }; });
  const fc = forecastSet(days, [], add, { top: 5, h: 30 });
  assert.ok(fc.enough);
  const { rows } = buildSheetRows({ products: [{ id: 'a', name: 'Örnek' }], days, fc, describe, today: '2026-12-10' });
  const g = rows[G_ROW - 1], p = rows[P_START - 1];
  assert.equal(g[2], TOTAL_NAME);
  assert.equal(g[20], DIR.up); // artan seri
  assert.ok(g[18] > g[15]); // sonraki 30 > son 30
  assert.equal(p[20], DIR.up);
  assert.ok(/artış bekleniyor/.test(p[35]));
  for (const r of [g, p]) for (const v of r.slice(15, 35)) assert.ok(v === '' || Number.isInteger(v) || typeof v === 'string', String(v));
  const fd = rows.filter((r) => r[0] === T.fcDay);
  assert.equal(fd.length, 60);
  assert.equal(fd[0][1], add(days[69].date, 1));
  assert.equal(fd[30][2], 'Örnek');
  // 14 günden az veri: tahmin sütunları boş
  const few = buildSheetRows({ products: [{ id: 'a', name: 'Örnek' }], days: days.slice(0, 10), fc: forecastSet(days.slice(0, 10), [], add), describe, today: '2026-12-10' });
  assert.equal(few.rows[G_ROW - 1][20], '');
  assert.equal(few.rows.filter((r) => r[0] === T.fcDay).length, 0);
});

await test('otomatik malzeme eşleştirme: ad birebir, marka/boyut/ambalaj kelimeleri yok sayılır', async () => {
  const { autoMatch } = await import('../public/assets/js/shared/automatch.js');
  const parts = [
    { key: 'a1', name: 'ÖRNEKMARKA NANE MİX ETİKET', brand: 'ÖRNEKMARKA', category: 'ETİKET', unit: 'ADET', qty: 100 },
    { key: 'a2', name: 'ÖRNEKMARKA NANE MİX TERS ETİKET', brand: 'ÖRNEKMARKA', category: 'ETİKET', unit: 'ADET', qty: 50 },
    { key: 'a3', name: 'ÖRNEKMARKA NANE SHOT ETİKET', brand: 'ÖRNEKMARKA', category: 'ETİKET', unit: 'ADET', qty: 50 },
    { key: 'a4', name: 'ÖRNEKMARKA NANE MİX ŞEKERSİZ ETİKET', brand: 'ÖRNEKMARKA', category: 'ETİKET', unit: 'ADET', qty: 50 },
    { key: 'b1', name: 'ÖRNEKMARKA NANE 10\'LU SHOT KUTU', brand: 'ÖRNEKMARKA', category: 'KUTU', unit: 'ADET', qty: 10 },
    { key: 'c1', name: 'ÖRNEKMARKA ÇAY KUTU', brand: 'ÖRNEKMARKA', category: 'KUTU', unit: 'ADET', qty: 10 },
    { key: 'c2', name: 'ÖRNEKMARKA ÇAY ESKİ KUTU', brand: 'ÖRNEKMARKA', category: 'KUTU', unit: 'ADET', qty: 99 },
    { key: 'd1', name: '250 ml ŞEFFAF ŞİŞE', brand: 'ÖRNEKMARKA', category: 'ŞİŞE', unit: 'ADET', qty: 999 },
    { key: 'd0', name: '250 ml YEŞİL ŞİŞE', brand: 'ÖRNEKMARKA', category: 'ŞİŞE', unit: 'ADET', qty: 10 },
    { key: 'd2', name: '50 ml SHOT PET ŞİŞE', brand: 'ÖRNEKMARKA', category: 'PET ŞİŞE', unit: 'ADET', qty: 500 },
    { key: 'd3', name: 'ÖRNEKMARKA SİYAH ŞİŞE KAPAĞI', brand: 'ÖRNEKMARKA', category: 'KAPAK', unit: 'ADET', qty: 500 },
    { key: 'e1', name: 'NANE ÖZÜ', brand: 'MARKASIZ', category: 'HAMMADDE', unit: 'KG', qty: 5 },
    { key: 'f1', name: 'DİĞERMARKA LİMON ETİKET', brand: 'DİĞERMARKA', category: 'ETİKET', unit: 'ADET', qty: 5 },
    { key: 'f2', name: 'ÖRNEKMARKA LİMON ETİKET', brand: 'ÖRNEKMARKA', category: 'ETİKET', unit: 'ADET', qty: 5 },
    { key: 'g1', name: 'ÖRNEKMARKA KREM ( HAZIR ÜRÜN )', brand: 'ÖRNEKMARKA', category: 'ÜRÜN', unit: 'ADET', qty: 7 },
  ];
  const one = (p) => autoMatch([p], parts).get(p.id);
  assert.deepEqual(one({ id: 'x', name: 'Nane Mix 250 ml', brand: 'Örnekmarka' }).parts.map((x) => [x.key, x.qty]), [['a1', 1], ['a2', 1], ['d1', 1]]); // şişe: boyuta göre, stoğu çok olan
  assert.deepEqual(one({ id: 'x', name: 'Nane Shot', brand: 'Örnekmarka', sku: 'SHT-10AD' }).parts.map((x) => [x.key, x.qty]), [['a3', 10], ['b1', 1], ['d2', 10]]); // shot: 10'lu paket → 10 şişe
  assert.deepEqual(one({ id: 'x', name: 'Örnekmarka Çay', brand: '' }).parts.map((x) => x.key), ['c2']); // aynı tür: stoğu çok olan
  assert.equal(one({ id: 'x', name: 'Şeffaf Su', brand: 'Örnekmarka' }), undefined);
  assert.equal(one({ id: 'x', name: 'Limon', brand: '' }), undefined); // iki farklı marka: belirsiz
  assert.deepEqual(one({ id: 'x', name: 'Limon', brand: 'Örnekmarka' }).parts.map((x) => x.key), ['f2']);
  const k = one({ id: 'x', name: 'Krem', brand: 'Örnekmarka' });
  assert.equal(k.mode, 'ready'); assert.equal(k.ready.key, 'g1'); assert.ok(k.auto);
  // aynı adlı iki ürün: önerilmez
  assert.equal(autoMatch([{ id: 'p', name: 'Nane Mix' }, { id: 'q', name: 'Nane Mix 500 ml' }], parts).size, 0);
});

await test('toplu malzeme kuralları: malzemeye göre (adet çarpılır), kelimeye göre, adet değiştirme', async () => {
  const { applyRules } = await import('../public/assets/js/shared/caprules.js');
  const rules = [
    { when: { type: 'part', key: 'SHOT' }, add: [{ key: 'SK', name: 'Shot kapak', qty: 1 }], set: [] },
    { when: { type: 'part', key: 'SISE' }, add: [{ key: 'K31', name: '31 mm kapak', qty: 1 }], set: [] },
    { when: { type: 'word', text: 'blister' }, add: [{ key: 'BANT', name: 'Emniyet bandı', qty: 1 }], set: [{ word: 'blister', qty: 4 }] },
  ];
  const shot = applyRules({ mode: 'made', parts: [{ key: 'ET', name: 'Nane shot etiket', qty: 10 }, { key: 'SHOT', name: '50 ml shot şişe', qty: 10 }] }, { name: 'Nane Shot' }, rules);
  assert.deepEqual(shot.rec.parts.map((x) => [x.key, x.qty]), [['ET', 10], ['SHOT', 10], ['SK', 10]]);
  const kap = applyRules({ mode: 'made', parts: [{ key: 'BL', name: 'Örnek blister', qty: 1 }, { key: 'KT', name: 'Örnek kutu', qty: 1 }] }, { name: 'Örnek' }, rules);
  assert.deepEqual(kap.rec.parts.map((x) => [x.key, x.qty]), [['BL', 4], ['KT', 1], ['BANT', 1]]);
  // zaten olan malzeme tekrar eklenmez; hazır alınan ürüne dokunulmaz
  const again = applyRules(kap.rec, { name: 'Örnek' }, rules);
  assert.equal(again.changes.length, 0);
  const rd = { mode: 'ready', parts: [], ready: { key: 'H' } };
  assert.equal(applyRules(rd, { name: 'Blister' }, rules).rec, rd);
});

console.log(`\n${passed} test geçti`);
