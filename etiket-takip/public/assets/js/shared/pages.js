// Menü sayfaları ve yetki seviyeleri (hem tarayıcı hem sunucu kullanır).
// Seviye: 'none' (göremez) · 'view' (görüntüleme) · 'edit' (düzenleme).
// Kullanıcıya özel ayar yoksa eski rol kuralları geçerlidir: sayfayı görmek için `role`, değiştirmek için `edit` rolü.
export const ROLE_RANK = { izleyici: 1, personel: 2, admin: 3 };
export const LEVELS = ['none', 'view', 'edit'];
export const LEVEL_LABEL = { none: 'Göremez', view: 'Görüntüleme', edit: 'Düzenleme' };

export const PAGES = [
  { id: 'dashboard', label: 'Genel Bakış', group: 'Operasyon', icon: 'dashboard', role: 'izleyici', edit: 'personel' },
  { id: 'upload', label: 'Etiket Yükle', group: 'Operasyon', icon: 'upload', role: 'personel', edit: 'personel' },
  { id: 'resend', label: 'Yeniden Gönderim', group: 'Operasyon', icon: 'refresh', role: 'personel', edit: 'personel' },
  { id: 'production', label: 'Üretim Listesi', group: 'Operasyon', icon: 'factory', role: 'izleyici', edit: 'personel' },
  { id: 'stock', label: 'Sipariş Stok Kontrol', group: 'Operasyon', icon: 'box', role: 'izleyici', edit: 'admin' },
  { id: 'combos', label: 'Kombinasyon Analizi', group: 'Operasyon', icon: 'copy', role: 'izleyici', edit: 'personel' },
  { id: 'karma', label: 'Etiket Ayıklama', group: 'Operasyon', icon: 'split', role: 'personel', edit: 'personel' },
  { id: 'orders', label: 'Siparişler', group: 'Operasyon', icon: 'receipt', role: 'izleyici', edit: 'personel' },
  { id: 'calendar', label: 'Günlük Arşiv', group: 'Operasyon', icon: 'calendar', role: 'izleyici', edit: 'personel' },
  { id: 'scan', label: 'Barkod Kontrol', group: 'Operasyon', icon: 'scan', role: 'personel', edit: 'personel' },
  { id: 'depo', label: 'Depo Stok Kontrol', group: 'Stok & Envanter', icon: 'store', role: 'izleyici', edit: 'admin' },
  { id: 'envanter', label: 'Ürün Envanter Kontrol', group: 'Stok & Envanter', icon: 'sheet', role: 'izleyici', edit: 'admin' },
  { id: 'capacity', label: 'Malzeme & Kapasite', group: 'Stok & Envanter', icon: 'factory', role: 'izleyici', edit: 'admin' },
  { id: 'reports', label: 'Raporlar', group: 'Analiz', icon: 'chart', role: 'izleyici', edit: 'admin' },
  { id: 'stores', label: 'Mağazalar', group: 'Katalog & Kurallar', icon: 'store', role: 'izleyici', edit: 'admin' },
  { id: 'products', label: 'Ürünler & Sıra', group: 'Katalog & Kurallar', icon: 'box', role: 'izleyici', edit: 'admin' },
  { id: 'matching', label: 'Ürün Eşleştirme', group: 'Katalog & Kurallar', icon: 'link', role: 'izleyici', edit: 'admin' },
  { id: 'campaigns', label: 'Kampanyalar', group: 'Katalog & Kurallar', icon: 'tag', role: 'izleyici', edit: 'admin' },
  { id: 'settings', label: 'Ayarlar & Kayıtlar', group: 'Sistem', icon: 'settings', role: 'izleyici', edit: 'admin' },
];
// Menüde görünmeyen, adresle açılan sayfalar (yetkisi bağlı olduğu sayfadan gelir)
export const HIDDEN_PAGES = [
  { id: 'product', label: 'Ürün', of: 'products' },
  { id: 'brand', label: 'Marka', of: 'products' },
  { id: 'category', label: 'Kategori', of: 'products' },
  { id: 'dispatch', label: 'Günlük Dağıtım', of: 'upload' },
];
const byId = new Map(PAGES.map((p) => [p.id, p]));

/** Rol kurallarına göre varsayılan seviye */
export function defaultLevel(role, pageId) {
  const p = byId.get(pageId);
  if (!p) return 'none';
  const r = ROLE_RANK[role] || 0;
  if (r < ROLE_RANK[p.role]) return 'none';
  return r >= ROLE_RANK[p.edit] ? 'edit' : 'view';
}

/** Kullanıcının tüm sayfalardaki seviyesi. owner her yerde düzenler; özel ayar varsa o geçerli. */
export function resolveLevels(username, role, owner, perms) {
  const own = (perms && perms[username]) || null;
  const out = {};
  for (const p of PAGES) {
    if (owner) { out[p.id] = 'edit'; continue; }
    const o = own && own[p.id];
    out[p.id] = LEVELS.includes(o) ? o : defaultLevel(role, p.id);
  }
  for (const h of HIDDEN_PAGES) out[h.id] = out[h.of];
  return out;
}

/** Ayar kaydı temizliği: yalnızca bilinen sayfa ve seviyeler */
export function sanitizePerms(v, usernames) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const u of usernames) {
    const row = v[u];
    if (!row || typeof row !== 'object') continue;
    const r = {};
    for (const p of PAGES) if (LEVELS.includes(row[p.id])) r[p.id] = row[p.id];
    if (Object.keys(r).length) out[u] = r;
  }
  return out;
}
