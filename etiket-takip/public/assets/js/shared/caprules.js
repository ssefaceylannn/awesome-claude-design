// Toplu malzeme kuralları (Malzeme & Kapasite): "şu malzemeyi kullanan ürünlere şunu da ekle" ya da
// "adında / malzemesinde şu kelime geçen ürünlere şunu ekle, şunun adedini şu yap".
// Ör. 250 ml şişe → her şişe için 1× 31 mm siyah kapak; shot şişesi → her şişe için 1× shot kapağı;
// "blister" geçen ürünler → 1× emniyet bandı ve blister adedi 4.
// Kurallar otomatik eşleşmelere her zaman uygulanır; kaydedilmiş eşleştirmelere yalnızca kullanıcı
// "Kayıtlı eşleştirmelere uygula" derse uygulanır.
import { fold } from './text.js';

const words = (s) => fold(s).split(' ').filter(Boolean);
const hasAll = (hay, needle) => { const h = new Set(hay); const n = words(needle); return n.length > 0 && n.every((w) => h.has(w)); };

/** Kural bu ürüne uyar mı? Dönüş: tetikleyen adet (malzeme kuralında o malzemenin adedi, kelime kuralında 1) ya da 0 */
function trigger(rule, product, parts) {
  if (rule.when.type === 'part') { const x = parts.find((y) => y.key === rule.when.key); return x ? x.qty : 0; }
  const hay = [...words(product.name), ...words(product.sku || ''), ...words(product.category || ''), ...parts.flatMap((x) => words(x.name || ''))];
  return hasAll(hay, rule.when.text) ? 1 : 0;
}

/**
 * rec: { mode, parts, ... } (değiştirilmez), product: { name, sku, category }, rules: kural listesi
 * Dönüş: { rec: yeni kayıt, changes: ['+1× …', 'blister → 4', …] }
 * Malzeme kuralında eklenecek adet = kuraldaki adet × tetikleyen malzemenin ürün başına adedi (10 şişe → 10 kapak).
 * Zaten olan malzeme yeniden eklenmez. Kurallar sırayla uygulanır (önceki kuralın eklediği malzeme sonrakini tetikleyebilir).
 */
export function applyRules(rec, product, rules) {
  if (!rec || rec.mode !== 'made' || !rules || !rules.length) return { rec, changes: [] };
  const parts = rec.parts.map((x) => ({ ...x }));
  const changes = [];
  for (const rule of rules) {
    const t = trigger(rule, product, parts);
    if (!t) continue;
    for (const s of rule.set || []) {
      for (const x of parts) {
        if (hasAll(words(x.name || ''), s.word) && x.qty !== s.qty) { changes.push(`${x.name}: ${x.qty} → ${s.qty}`); x.qty = s.qty; }
      }
    }
    for (const a of rule.add || []) {
      if (parts.some((x) => x.key === a.key)) continue;
      const qty = Math.round((rule.when.type === 'part' ? a.qty * t : a.qty) * 1000) / 1000;
      parts.push({ key: a.key, name: a.name, qty });
      changes.push(`+${qty}× ${a.name}`);
    }
  }
  return { rec: changes.length ? { ...rec, parts } : rec, changes };
}

/** Kuralın okunur özeti */
export function describeRule(r) {
  const when = r.when.type === 'part' ? `“${r.when.name || r.when.key}” kullanan ürünler` : `adında ya da malzemesinde “${r.when.text}” geçen ürünler`;
  const per = r.when.type === 'part' ? ' (her 1 adet için)' : '';
  const add = (r.add || []).map((a) => `+${a.qty}× ${a.name}${per}`);
  const set = (r.set || []).map((s) => `“${s.word}” geçen malzemenin adedi ${s.qty}`);
  return { when, then: [...add, ...set] };
}
