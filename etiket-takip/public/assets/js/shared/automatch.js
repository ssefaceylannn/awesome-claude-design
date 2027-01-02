// Otomatik malzeme eşleştirme (yalnızca öneri; kaydedilmez, kullanıcı kontrol edip onaylar).
// Ürün adıyla depo malzemelerinin adları karşılaştırılır. Ör. ürün "Coconut Mix" →
// depoda "MOMORDİCA COCONUT MİX ETİKET" ve "MOMORDİCA COCONUT MİX TERS ETİKET".
//
// Kural: malzeme adından marka, boyut/sayı ve ambalaj türü kelimeleri ("etiket", "kutu", "kapak"…) çıkarılınca
// kalan kelimeler, ürün adının (marka ve boyut çıkarılmış) kelimeleriyle BİREBİR aynı olmalı. Böylece
// "Coconut Mix", "COCONUT SHOT ETİKET" ya da "COCONUT MİX ŞEKERSİZ ETİKET" ile eşleşmez.
// Şişe, kapak gibi adında ürün geçmeyen ortak malzemeler eşleşmez; kullanıcı kendisi ekler.
// Adet: ürün başına 1. Ürün adında/SKU'sunda paket adedi varsa (ör. "10'lu", "10AD") etiket, şişe gibi tekil
// malzemeler için o sayı, kutu/koli/poşet ve kendi adında adet yazan malzemeler (ör. "10'LU KUTU") için 1.
// Depoda "hazır ürün" olarak tutulan kalem ürünle aynı adı taşıyorsa "Hazır alınıyor" önerilir.
import { fold } from './text.js';

// Ambalaj türü kelimeleri (malzemenin ne olduğunu söyler, hangi ürün olduğunu değil)
const PACK = new Set(['etiket', 'etiketi', 'ters', 'on', 'arka', 'kutu', 'kutusu', 'koli', 'kolisi', 'sise', 'sisesi', 'kapak', 'kapagi', 'kpk', 'kapuson', 'tipa', 'pompa', 'bant', 'bandi', 'banti', 'poset', 'jelatin', 'blister', 'kavanoz', 'sticker', 'stiker', 'karton', 'ambalaj', 'folyo', 'sase', 'kilif', 'brosur', 'kart', 'tup', 'baslik']);
const PER_PACK = new Set(['kutu', 'kutusu', 'koli', 'kolisi', 'poset', 'karton', 'kilif', 'brosur', 'kart']); // pakette 1 tane
// Sürüm / biçim niteleyicileri: anahtara girmez (eski ve yeni kutu aynı türdür)
const QUAL = new Set(['eski', 'yeni', 'dar', 'genis', 'buyuk', 'kucuk', 'bos', 'model', 'tasarim', 'baski', 've', 'ile', 'adet', 'li', 'lu']);
const READY_WORDS = new Set(['hazir', 'urun', 'kutulu']);
const RAW_CAT = /hammadde|ham madde/;
const RAW_UNIT = /^(kg|gr|g|lt|l|litre|mt|m|metre)$/;
const SIZE = /^\d+(\.\d+)?(ml|g|gr|cc|cl|l|lt|kg|mm|cm|li|lu|ad|adet|x\d+.*)?$/;

const words = (s) => fold(s).split(' ').filter(Boolean);

/** Metinden bilinen marka adlarını (tam kelime dizisi olarak) çıkar */
function stripBrands(w, brands) {
  let out = w.slice();
  for (const b of brands) {
    if (!b.length || b.length > out.length) continue;
    for (let i = 0; i + b.length <= out.length; i++) {
      if (b.every((t, j) => out[i + j] === t)) { out = [...out.slice(0, i), ...out.slice(i + b.length)]; break; }
    }
  }
  return out;
}
/** Paket adedi: "10'lu", "10 lu", "10 adet", SKU'da "10AD" */
function packCount(p) {
  const m = fold(p.name).match(/\b(\d{1,3}) ?(li|lu|adet|ad)\b/) || fold(p.sku || '').match(/(\d{1,3}) ?ad\b/);
  const v = m ? Number(m[1]) : 1;
  return v >= 2 && v <= 200 ? v : 1;
}

/**
 * products: [{ id, name, brand, sku }], parts: [{ key, name, brand, category, unit, qty }]
 * Dönüş: Map(ürünId → { mode, parts: [{ key, name, qty }], ready, note: '', auto: true })
 */
export function autoMatch(products, parts) {
  const brands = [...new Set([...products.map((p) => p.brand), ...parts.map((x) => x.brand)].map((b) => fold(b || '')).filter((b) => b && b !== 'markasiz'))]
    .map((b) => b.split(' ')).sort((a, b) => b.length - a.length);
  const made = new Map(), ready = new Map();
  for (const x of parts) {
    if (!x || !x.name || RAW_CAT.test(fold(x.category || '')) || RAW_UNIT.test(fold(x.unit || ''))) continue;
    const w = stripBrands(words(x.name), brands);
    const isReady = /\burun\b/.test(fold(x.category || '')) || /hazir urun|hazir kutulu/.test(fold(x.name));
    const type = w.filter((t) => PACK.has(t));
    const rest = w.filter((t) => !PACK.has(t) && !QUAL.has(t) && !SIZE.test(t) && (!isReady || !READY_WORDS.has(t)));
    if (!rest.length) continue;
    const id = rest.slice().sort().join(' ');
    const m = { x, type: [...new Set(type)].sort().join(' '), brand: fold(x.brand || ''), ownCount: w.some((t) => /^\d+(li|lu)$/.test(t)), perPack: type.some((t) => PER_PACK.has(t)) };
    const into = isReady ? ready : type.length ? made : null;
    if (!into) continue;
    if (!into.has(id)) into.set(id, []);
    into.get(id).push(m);
  }
  const keyOf = new Map(products.map((p) => [p.id, stripBrands(words(p.name), brands).filter((t) => !SIZE.test(t) && !QUAL.has(t)).sort().join(' ')]));
  const keyCount = new Map();
  for (const k of keyOf.values()) if (k) keyCount.set(k, (keyCount.get(k) || 0) + 1);
  const pick = (p, list) => {
    const pb = fold(p.brand || '');
    if (pb) return list.filter((m) => !m.brand || m.brand === pb || m.brand === 'markasiz');
    // Marka bilinmiyorsa ve adaylar farklı markalardansa hangisi olduğu belli değil
    return new Set(list.map((m) => m.brand).filter((b) => b && b !== 'markasiz')).size > 1 ? [] : list;
  };

  const out = new Map();
  for (const p of products) {
    const k = keyOf.get(p.id);
    if (!k || keyCount.get(k) > 1) continue; // aynı adlı iki ürün: hangisi olduğu belli değil
    const rd = pick(p, ready.get(k) || []);
    if (rd.length === 1) { out.set(p.id, { mode: 'ready', parts: [], ready: { key: rd[0].x.key, name: rd[0].x.name }, note: '', auto: true }); continue; }
    const list = pick(p, made.get(k) || []);
    if (!list.length) continue;
    const byType = new Map();
    for (const m of list) { const cur = byType.get(m.type); if (!cur || (m.x.qty || 0) > (cur.x.qty || 0)) byType.set(m.type, m); }
    const n = packCount(p);
    const chosen = [...byType.values()].sort((a, b) => a.type.localeCompare(b.type));
    out.set(p.id, { mode: 'made', parts: chosen.map((m) => ({ key: m.x.key, name: m.x.name, qty: m.perPack || m.ownCount ? 1 : n })), ready: null, note: '', auto: true });
  }
  return out;
}
