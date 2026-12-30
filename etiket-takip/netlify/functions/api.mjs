// Etiket Takip API — tüm /api/* istekleri buradan geçer.
import { webcrypto } from 'node:crypto';
import { COOKIE, getSecret, parseUsers, passwordTag, readCookie, safeEqual, signToken, verifyToken } from '../lib/auth.js';
import { del, getJSON, listKeys, pmap, setJSON, update } from '../lib/store.js';
import { fold, hashStr, isYmd, orderKey } from '../../public/assets/js/shared/text.js';
import { DEFAULT_NOISE } from '../../public/assets/js/shared/matcher.js';
import { createContext, computeOrder, aggregate } from '../../public/assets/js/shared/calc.js';
import { parseCsv } from '../../public/assets/js/shared/csv.js';
import { resolveLevels, sanitizePerms, PAGES } from '../../public/assets/js/shared/pages.js';
import { parseSheetTabs, ymdOf } from '../../public/assets/js/shared/inventory.js';
import { parseStockRows, matchStock, checkStock, stockSnapshot, uploadOrder, DEFAULT_STOCK_TIMES, STOCK_TIME_RANGE } from '../../public/assets/js/shared/stock.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const env = (k) => globalThis.Netlify?.env?.get(k) ?? process.env[k];
const BUCKETS = 64;
const bucketKey = (orderNo) => 'idx/' + String(hashStr(String(orderNo).trim()) % BUCKETS).padStart(2, '0');
const PLATFORMS = ['trendyol', 'ikas', 'shopify', 'hepsiburada', 'n11', 'amazon', 'pazarama', 'ciceksepeti', 'diger'];

// Karma Ayıklama kuralı: seçilen kategoriler/ürünler, grup adları, 3. grup (varsayılan kapalı)
const DEFAULT_KARMA = () => ({ cats: ['İçecek & Mix'], productIds: [], names: { only: 'Sadece Şişe', rest: 'Kutulu', none: 'Şişesiz' }, third: false, cities: ['Düzce'] });
const DEFAULT_CONFIG = () => ({
  stores: [],
  products: [],
  campaigns: [],
  campaignTemplates: [],
  aliases: {},
  settings: { retentionDays: 365, noiseWords: DEFAULT_NOISE },
  karma: DEFAULT_KARMA(),
  updatedAt: null,
  updatedBy: null,
});

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

const RESEND_EVERY_DAYS = 2; // yeniden gönderim hatırlatma aralığı (gün)
const todayTR = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); // Türkiye UTC+3
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------------ doğrulama
const str = (v, max = 200) => String(v ?? '').slice(0, max).trim();
const id = (v) => (/^[a-z0-9_-]{1,40}$/i.test(String(v)) ? String(v) : null);
const ymdOrEmpty = (v) => (isYmd(v) ? v : '');
const int = (v, min, max, def) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };

const SANITIZE = {
  stores: (arr) => {
    if (!Array.isArray(arr)) throw new HttpError(400, 'Geçersiz mağaza listesi');
    return arr.slice(0, 200).map((s) => {
      if (!id(s.id)) throw new HttpError(400, 'Geçersiz mağaza kimliği');
      return {
        id: s.id,
        name: str(s.name, 80) || 'Adsız mağaza',
        platform: PLATFORMS.includes(s.platform) ? s.platform : 'diger',
        senders: (Array.isArray(s.senders) ? s.senders : []).map((x) => str(x, 120)).filter(Boolean).slice(0, 20),
        color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#64748b',
        code: str(s.code, 20),
        company: str(s.company, 60),
        note: str(s.note, 500),
        active: s.active !== false,
      };
    });
  },
  products: (arr) => {
    if (!Array.isArray(arr)) throw new HttpError(400, 'Geçersiz ürün listesi');
    return arr.slice(0, 1000).map((p) => {
      if (!id(p.id)) throw new HttpError(400, 'Geçersiz ürün kimliği');
      return {
        id: p.id,
        name: str(p.name, 120) || 'Adsız ürün',
        sku: str(p.sku, 60),
        brand: str(p.brand, 60),
        category: str(p.category, 60),
        unit: str(p.unit, 20) || 'adet',
        keywords: str(p.keywords, 1000),
        exclude: str(p.exclude, 300),
        packMultiplier: !!p.packMultiplier,
        active: p.active !== false,
        // Marka kuralına ek olarak satıldığı mağazalar (yoksa varsayılan kural uygulanır)
        ...(Array.isArray(p.stores) ? { stores: p.stores.filter(id).slice(0, 200) } : {}),
      };
    });
  },
  campaigns: (arr) => {
    if (!Array.isArray(arr)) throw new HttpError(400, 'Geçersiz kampanya listesi');
    return arr.slice(0, 500).map((c) => {
      if (!id(c.id)) throw new HttpError(400, 'Geçersiz kampanya kimliği');
      return {
        id: c.id,
        name: str(c.name, 120) || 'Adsız kampanya',
        note: str(c.note, 500),
        active: !!c.active,
        archived: !!c.archived,
        storeIds: (Array.isArray(c.storeIds) ? c.storeIds : []).filter(id).slice(0, 200),
        platforms: (Array.isArray(c.platforms) ? c.platforms : []).filter((p) => PLATFORMS.includes(p)),
        storeMode: c.storeMode === 'exclude' ? 'exclude' : 'include',
        triggerProductIds: (Array.isArray(c.triggerProductIds) ? c.triggerProductIds : []).filter(id).slice(0, 500),
        productMode: c.productMode === 'exclude' ? 'exclude' : 'include',
        condition: ['qty', 'distinct', 'amount', 'order'].includes(c.condition) ? c.condition : 'qty',
        minAmount: Math.max(0, Math.min(1e9, parseFloat(c.minAmount) || 0)),
        maxPerOrder: int(c.maxPerOrder, 0, 99999, 0),
        maxQty: int(c.maxQty, 0, 9999, 0),
        pureOnly: !!c.pureOnly,
        rewards: (Array.isArray(c.rewards) ? c.rewards : [])
          .map((r) => ({ productId: r && r.productId && id(r.productId) ? r.productId : '', qty: int(r && r.qty, 1, 9999, 1) }))
          .slice(0, 20),
        templateId: str(c.templateId, 40),
        minQty: int(c.minQty, 1, 9999, 1),
        rewardQty: int(c.rewardQty, 1, 9999, 1),
        rewardProductId: c.rewardProductId && id(c.rewardProductId) ? c.rewardProductId : '',
        countMode: c.countMode === 'sum' ? 'sum' : 'each',
        mode: ['every', 'once', 'roundup'].includes(c.mode) ? c.mode : 'every',
        start: ymdOrEmpty(c.start),
        end: ymdOrEmpty(c.end),
        createdAt: str(c.createdAt, 40) || nowIso(),
        createdBy: str(c.createdBy, 60),
        // Durdurulduğu aralıklar: bu günlerdeki siparişlere uygulanmaz (öncesi ve sonrası korunur)
        pauses: (Array.isArray(c.pauses) ? c.pauses : []).filter((p) => p && isYmd(p.from)).slice(-50).map((p) => ({ from: p.from, to: ymdOrEmpty(p.to) })),
      };
    });
  },
  aliases: (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new HttpError(400, 'Geçersiz eşleştirme listesi');
    const out = {};
    for (const [k, v] of Object.entries(obj).slice(0, 20000)) {
      const key = fold(k);
      if (!key || !v) continue;
      if (v.productId === '__bundle') {
        const parts = (Array.isArray(v.parts) ? v.parts : []).filter((x) => x && id(x.productId)).map((x) => ({ productId: x.productId, qty: int(x.qty, 1, 1000, 1) })).slice(0, 20);
        if (parts.length) out[key] = { productId: '__bundle', parts, by: str(v.by, 60), at: str(v.at, 40) };
        continue;
      }
      if (!(id(v.productId) || v.productId === '__ignore')) continue;
      out[key] = { productId: v.productId, multiplier: int(v.multiplier, 1, 1000, 1), by: str(v.by, 60), at: str(v.at, 40) };
    }
    return out;
  },
  campaignTemplates: (arr) => {
    if (!Array.isArray(arr)) throw new HttpError(400, 'Geçersiz şablon listesi');
    return arr.slice(0, 200).map((t) => {
      if (!id(t.id)) throw new HttpError(400, 'Geçersiz şablon kimliği');
      const r = t.rule || {};
      return {
        id: t.id,
        name: str(t.name, 80) || 'Adsız tür',
        description: str(t.description, 300),
        rule: {
          condition: ['qty', 'distinct', 'amount', 'order'].includes(r.condition) ? r.condition : 'qty',
          mode: ['every', 'once', 'roundup'].includes(r.mode) ? r.mode : 'every',
          countMode: r.countMode === 'sum' ? 'sum' : 'each',
          minQty: int(r.minQty, 1, 9999, 1),
          minAmount: Math.max(0, parseFloat(r.minAmount) || 0),
          maxPerOrder: int(r.maxPerOrder, 0, 99999, 0),
          maxQty: int(r.maxQty, 0, 9999, 0),
          pureOnly: !!r.pureOnly,
          rewardSame: r.rewardSame !== false,
          rewardQty: int(r.rewardQty, 1, 9999, 1),
        },
      };
    });
  },
  karma: (k) => {
    const d = DEFAULT_KARMA();
    const nm = (v, def) => str(v, 40) || def;
    const names = (k && k.names) || {};
    return {
      cats: Array.isArray(k && k.cats) ? [...new Set(k.cats.map((c) => str(c, 60)).filter(Boolean))].slice(0, 30) : d.cats,
      productIds: Array.isArray(k && k.productIds) ? [...new Set(k.productIds.filter(id))].slice(0, 500) : [],
      names: { only: nm(names.only, d.names.only), rest: nm(names.rest, d.names.rest), none: nm(names.none, d.names.none) },
      third: !!(k && k.third),
      // Seçilen ürünün yanında başka ürün de olan siparişler de 1. gruba
      mixed: !!(k && k.mixed),
      // Şehre göre ayırma: seçilen iller (etiketteki alıcı adresinin ili)
      cities: Array.isArray(k && k.cities) ? [...new Set(k.cities.map((c) => str(c, 40)).filter(Boolean))].slice(0, 81) : d.cities,
      // Karma ayırmanın yapılacağı mağazalar (null = henüz seçilmedi → varsayılan mağaza adları)
      storeIds: Array.isArray(k && k.storeIds) ? [...new Set(k.storeIds.filter(id))].slice(0, 200) : null,
    };
  },
  settings: (s) => ({
    retentionDays: int(s && s.retentionDays, 30, 3650, 365),
    noiseWords: (Array.isArray(s && s.noiseWords) ? s.noiseWords : DEFAULT_NOISE).map((w) => str(w, 40)).filter(Boolean).slice(0, 500),
    // Marka → yalnızca satıldığı mağazalar (boş/yok = tüm mağazalar). null = henüz ayarlanmadı.
    brandStores: s && s.brandStores && typeof s.brandStores === 'object'
      ? Object.fromEntries(Object.entries(s.brandStores).slice(0, 200).map(([b, ids]) => [str(b, 60), (Array.isArray(ids) ? ids : []).filter(id).slice(0, 200)]).filter(([b]) => b))
      : null,
    // Stok kontrolü: Google E-Tablolar bağlantısı (yalnızca okunur) — { id, tab } ya da null
    stockSheet: sheetRef(s && s.stockSheet),
    // Otomatik stok kontrol saatleri (Türkiye saati, SS:DD)
    stockTimes: stockTimes(s && s.stockTimes),
  }),
};

function stockTimes(v) {
  if (!Array.isArray(v)) return DEFAULT_STOCK_TIMES.slice();
  const ok = v.map((t) => String(t).trim().replace('.', ':')).map((t) => (/^\d:\d\d$/.test(t) ? '0' + t : t))
    .filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t) && t >= STOCK_TIME_RANGE[0] && t <= STOCK_TIME_RANGE[1]);
  return [...new Set(ok)].sort().slice(0, 12);
}

/**
 * Kampanya yalnızca kendi tarih aralığını etkiler: yeni kampanyada başlangıç boşsa bugün olur;
 * durdurulunca o günden itibaren hesaplanmaz (geçmiş korunur), yeniden başlatılınca durdurma aralığı kapanır.
 */
function campaignTransitions(list, old) {
  const prev = new Map(old.map((c) => [c.id, c]));
  const t = todayTR();
  return list.map((c) => {
    const o = prev.get(c.id);
    if (!o) {
      const start = c.start || t;
      return { ...c, start, pauses: c.active ? [] : [{ from: start, to: '' }] };
    }
    let pauses = (o.pauses || []).map((p) => ({ ...p }));
    const open = pauses.length && !pauses[pauses.length - 1].to ? pauses[pauses.length - 1] : null;
    if (o.active && !c.active && !open) pauses.push({ from: t, to: '' });
    if (!o.active && c.active && open) {
      if (open.from >= t) pauses.pop(); else open.to = addDays(t, -1);
    }
    return { ...c, pauses };
  });
}

/** Google E-Tablolar bağlantısı/kimliği → { id, tab }. Başka adresler kabul edilmez. */
function sheetRef(v) {
  if (!v || typeof v !== 'object') return null;
  const m = String(v.id || v.url || '').match(/(?:\/spreadsheets\/d\/)?([a-zA-Z0-9_-]{20,100})/);
  if (!m) return null;
  return { id: m[1], tab: str(v.tab, 60) || 'KALAN' };
}

// Kilit anahtarı: yükleme kimliği (ya da eski kayıtlarda "gün 2026-11-30" / "2026-11-30 08:12")
const lockKeyOk = (k) => typeof k === 'string' && k.length > 0 && k.length <= 60 && /^[\p{L}\p{N} :._-]+$/u.test(k);
const lockId = (k) => encodeURIComponent(k).replace(/%/g, '_');

// ------------------------------------------------------------------ yardımcılar
async function audit(user, action, detail) {
  const month = todayTR().slice(0, 7);
  try {
    await update(`audit/${month}`, (list) => {
      list.push({ at: nowIso(), user: user ? user.u : 'sistem', action, detail: str(detail, 500) });
      return list.slice(-5000);
    }, []);
  } catch (e) {
    console.error('audit', e);
  }
}

async function getConfig() {
  const c = await getJSON('config');
  return c ? { ...DEFAULT_CONFIG(), ...c, settings: { ...DEFAULT_CONFIG().settings, ...(c.settings || {}) }, karma: SANITIZE.karma(c.karma || DEFAULT_KARMA()) } : DEFAULT_CONFIG();
}

// IP adresi kaydedilmez, yalnızca özeti (deneme sayacı anahtarı için)
async function sha(text) {
  const buf = await (globalThis.crypto || webcrypto).subtle.digest('SHA-256', new TextEncoder().encode('etiket-takip-ip:' + text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------------ şifre
// Kullanıcılar Netlify'daki USERS değişkeninden gelir. Kullanıcı kendi şifresini değiştirirse yeni şifre
// pwd/<kullanıcı> kaydında PBKDF2 ile şifrelenmiş saklanır ve girişte bu kullanılır. Netlify'da o kullanıcının
// şifresi sonradan değiştirilirse (ör. unutulan şifre) kayıt geçersiz olur ve Netlify'daki şifre geçerli olur.
const PBKDF2_ITER = 120000;
const hexOf = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function pbkdf2(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return hexOf(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256));
}
const pwdKey = (username) => 'pwd/' + (fold(username).replace(/\s+/g, '-') || '_');
/** Kullanıcının geçerli şifresi: doğrulama + oturuma yazılan parmak izi */
async function credOf(u, secret) {
  const envTag = await passwordTag(u.password, secret);
  const ov = await getJSON(pwdKey(u.username));
  if (ov && ov.hash && ov.salt && ov.envTag === envTag) {
    return { custom: true, envTag, tag: await passwordTag('ov:' + ov.hash, secret), verify: async (pw) => safeEqual(await pbkdf2(pw, ov.salt), ov.hash) };
  }
  return { custom: false, envTag, tag: envTag, verify: async (pw) => safeEqual(u.password, pw) };
}

async function changePassword(req, user) {
  const b = await body(req);
  const current = String(b.current ?? ''), next = String(b.next ?? '');
  const u = parseUsers(env('USERS')).find((x) => x.username === user.u);
  if (!u) throw new HttpError(404, 'Kullanıcı bulunamadı');
  if (next.length < 8 || next.length > 100) throw new HttpError(400, 'Yeni şifre en az 8 karakter olmalı');
  if (next === current) throw new HttpError(400, 'Yeni şifre eskisiyle aynı olamaz');
  const secret = await getSecret(env);
  const cred = await credOf(u, secret);
  if (!(await cred.verify(current))) {
    await new Promise((r) => setTimeout(r, 400));
    throw new HttpError(400, 'Mevcut şifre hatalı');
  }
  const salt = hexOf(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await pbkdf2(next, salt);
  await setJSON(pwdKey(u.username), { salt, hash, envTag: cred.envTag, at: nowIso() });
  await audit(user, 'şifre değişikliği', '');
  // Bu tarayıcıdaki oturum açık kalır (aynı süreyle); diğer cihazlardaki oturumlar kapanır
  const old = await verifyToken(readCookie(req.headers.get('cookie'), COOKIE), secret);
  const exp = old && old.exp ? old.exp : Date.now() + 12 * 3600e3;
  const token = await signToken({ u: u.username, r: u.role, pw: await passwordTag('ov:' + hash, secret), exp }, secret);
  return json({ ok: true }, 200, { 'set-cookie': cookie(token, Math.max(60, Math.round((exp - Date.now()) / 1000))) });
}

async function session(req) {
  const secret = await getSecret(env);
  const tok = readCookie(req.headers.get('cookie'), COOKIE);
  const s = await verifyToken(tok, secret);
  if (!s) return null;
  // Kullanıcı USERS listesinden silindiyse, rolü veya şifresi değiştiyse oturumu geçersiz say
  const u = parseUsers(env('USERS')).find((x) => x.username === s.u);
  if (!u || !safeEqual(s.pw || '', (await credOf(u, secret)).tag)) return null;
  return { u: u.username, r: u.role };
}

const need = (user, ...roles) => {
  if (!user) throw new HttpError(401, 'Oturum açmanız gerekiyor');
  if (roles.length && !roles.includes(user.r) && !user.grant) throw new HttpError(403, 'Bu işlem için yetkiniz yok');
};
// Site sahibi (Ayarlar sayfasındaki site ayarları, yedek, geri yükleme, işlem geçmişi). Varsayılan: "sefa";
// Netlify ortam değişkeni SITE_OWNER ile değiştirilebilir.
const ownerName = () => String(env('SITE_OWNER') || 'sefa').trim().toLocaleLowerCase('tr-TR');
const isOwner = (user) => !!user && user.u === ownerName();
const needOwner = (user) => { if (!isOwner(user)) throw new HttpError(403, 'Bu işlemi yalnızca site sahibi yapabilir'); };

// ------------------------------------------------------------------ menü yetkileri (site sahibi düzenler)
// perms → { kullanıcı: { sayfa: 'none'|'view'|'edit' } }. Kullanıcıya özel kayıt yoksa eski rol kuralları aynen geçerli.
// Kayıt varsa: istek hangi sayfaya aitse o sayfadaki seviye karar verir (sayfalardan biri yeterli).
const WRITE_PAGES = [
  [/^import$/, ['upload', 'resend']],
  [/^config\/products$/, ['products']],
  [/^config\/aliases$/, ['matching', 'products']],
  [/^config\/(campaigns|campaignTemplates)$/, ['campaigns', 'products']],
  [/^config\/stores$/, ['stores', 'settings']],
  [/^config\/settings$/, ['settings', 'products', 'stock']],
  [/^config\/karma$/, ['karma']],
  [/^(locks|assign)$/, ['combos']],
  [/^check$/, ['orders', 'scan', 'calendar']],
  [/^(order|orders\/delete)$/, ['orders', 'resend', 'calendar']],
  [/^(batches\/delete|batch|dispatch)$/, ['upload']],
  [/^panel\//, ['panel']],
  [/^resend\/done$/, ['resend']],
  [/^inv\/depo/, ['depo']],
  [/^inv\/envanter/, ['envanter']],
];
const READ_PAGES = [
  [/^stock/, ['stock']],
  [/^panel\//, ['panel']],
  [/^inv\/depo/, ['depo']],
  [/^inv\/envanter/, ['envanter']],
  [/^(dispatch|batches|batch\/refs)$/, ['upload']],
];
const pagesFor = (list, path) => { const x = list.find(([re]) => re.test(path)); return x ? x[1] : null; };
async function applyPerms(user, path, m) {
  const perms = await getJSON('perms', {});
  user.levels = resolveLevels(user.u, user.r, isOwner(user), perms);
  user.custom = !isOwner(user) && !!perms[user.u];
  if (!user.custom || path === 'password' || path === 'me') return;
  const write = m !== 'GET' && m !== 'HEAD';
  const pages = pagesFor(write ? WRITE_PAGES : READ_PAGES, path);
  if (!pages) return;
  const ok = pages.some((p) => (write ? user.levels[p] === 'edit' : user.levels[p] !== 'none'));
  if (!ok) throw new HttpError(403, write ? 'Bu sayfada düzenleme yetkiniz yok' : 'Bu sayfaya erişim yetkiniz yok');
  user.grant = true; // sayfa seviyesi izin veriyorsa rol kontrolleri bu isteği engellemez (site sahibi işlemleri hariç)
}

async function body(req) {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new HttpError(415, 'JSON bekleniyor');
  try { return await req.json(); } catch { throw new HttpError(400, 'Geçersiz JSON'); }
}

function cookie(value, maxAge) {
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

// ------------------------------------------------------------------ oturum
async function login(req) {
  const users = parseUsers(env('USERS'));
  if (req.method === 'GET') return json({ configured: users.length > 0 });
  const b = await body(req);
  const username = str(b.username, 60).toLocaleLowerCase('tr-TR');
  const password = String(b.password ?? '');
  if (!users.length) throw new HttpError(503, 'Netlify ortam değişkenlerinde USERS tanımlı değil');

  const lockKey = 'auth/' + (fold(username) || '_');
  const lock = await getJSON(lockKey, { fails: 0, until: 0 });
  // Aynı IP'den çok sayıda hatalı deneme (farklı kullanıcı adlarıyla şifre tahmini) → 15 dk bekleme
  // Netlify'ın kendi başlığı güvenilirdir; x-forwarded-for istemci tarafından uydurulabilir (yalnızca yerelde yedek)
  const ip = req.headers.get('x-nf-client-connection-ip') || (globalThis.Netlify?.context ? '' : req.headers.get('x-forwarded-for')) || '';
  const ipKey = 'auth/ip-' + (await sha(ip.split(',')[0].trim() || '_')).slice(0, 24);
  const ipLock = await getJSON(ipKey, { fails: 0, until: 0, at: 0 });
  if (ipLock.until > Date.now()) throw new HttpError(429, 'Bu bağlantıdan çok fazla hatalı deneme yapıldı. 15 dakika sonra tekrar deneyin.');
  if (lock.until > Date.now()) {
    const min = Math.ceil((lock.until - Date.now()) / 60000);
    throw new HttpError(429, `Çok fazla hatalı deneme. ${min} dakika sonra tekrar deneyin.`);
  }
  const u = users.find((x) => x.username === username);
  const secret = await getSecret(env);
  const cred = u ? await credOf(u, secret) : null;
  const ok = cred ? await cred.verify(password) : (safeEqual('x'.repeat(password.length), password + '!'), false);
  if (!ok) {
    // Sayaçlar atomik artırılır: eşzamanlı çok sayıda deneme sayacı ezip kilidi atlatamaz
    await update(lockKey, (cur) => {
      const fails = (cur.fails || 0) + 1;
      return { fails: fails >= 5 ? 0 : fails, until: fails >= 5 ? Date.now() + 5 * 60e3 : 0 };
    }, { fails: 0, until: 0 }).catch(() => {});
    await update(ipKey, (cur) => {
      const ipFails = (Date.now() - (cur.at || 0) < 3600e3 ? cur.fails || 0 : 0) + 1;
      return { fails: ipFails >= 20 ? 0 : ipFails, until: ipFails >= 20 ? Date.now() + 15 * 60e3 : 0, at: Date.now() };
    }, { fails: 0, until: 0, at: 0 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
    throw new HttpError(401, 'Kullanıcı adı veya şifre hatalı');
  }
  if (lock.fails) await del(lockKey);
  const maxAge = b.remember ? 30 * 86400 : 12 * 3600;
  const token = await signToken({ u: u.username, r: u.role, pw: cred.tag, exp: Date.now() + maxAge * 1000 }, secret);
  await audit({ u: u.username }, 'giriş', b.remember ? 'Beni hatırla' : '');
  return json({ user: { username: u.username, role: u.role } }, 200, { 'set-cookie': cookie(token, maxAge) });
}

// ------------------------------------------------------------------ içe aktarma
function sanitizeOrder(o) {
  const items = (Array.isArray(o.items) ? o.items : [])
    .map((it) => ({ name: str(it.name, 200), qty: int(it.qty, 1, 100000, 1), ...(it.productId && id(it.productId) ? { productId: it.productId } : {}) }))
    .filter((it) => it.name)
    .slice(0, 200);
  return {
    orderNo: str(o.orderNo, 60).replace(/\s+/g, ''),
    sender: str(o.sender, 120),
    platform: fold(o.platform).replace(/\s/g, '').slice(0, 30),
    recipient: str(o.recipient, 120),
    city: str(o.city, 80),
    cargo: str(o.cargo, 60),
    cargoCode: str(o.cargoCode, 60).replace(/\s+/g, ''),
    platformOrderNo: str(o.platformOrderNo, 60).replace(/\s+/g, ''),
    packageNo: str(o.packageNo, 60).replace(/\s+/g, ''),
    amount: Math.max(0, Math.min(1e9, parseFloat(o.amount) || 0)),
    source: ['excel', 'resend'].includes(o.source) ? o.source : 'pdf',
    note: str(o.note, 300),
    items,
    pages: int(o.pages, 1, 100, 1),
    file: str(o.file, 200),
    date: isYmd(o.date) ? o.date : todayTR(),
    startsAsContinuation: !!o.startsAsContinuation,
    orphan: !!o.orphan,
  };
}

function mergeItems(target, items) {
  for (const it of items) {
    const ex = target.items.find((x) => x.name === it.name);
    if (ex) ex.qty += it.qty;
    else target.items.push({ name: it.name, qty: it.qty });
  }
}

async function importOrders(req, user) {
  const b = await body(req);
  if (!Array.isArray(b.orders)) throw new HttpError(400, 'orders listesi gerekli');
  if (b.orders.length > 3000) throw new HttpError(413, 'Tek seferde en fazla 3000 sipariş yüklenebilir');
  const orders = b.orders.map(sanitizeOrder);
  const dryRun = !!b.dryRun;

  // Mevcut kayıtları dizinden oku
  const buckets = new Map();
  for (const o of orders) if (!o.orphan && o.orderNo) buckets.set(bucketKey(o.orderNo), null);
  await pmap([...buckets.keys()], 32, async (k) => buckets.set(k, await getJSON(k, {})));
  const lastOrder = await getJSON('meta/last-order');

  const seen = new Map(); // k → bu yüklemedeki ilk görülüşünün hedef kaydı (devam etiketi için)
  const results = orders.map((o, i) => {
    if (o.orphan) return { i, status: lastOrder ? 'merge' : 'error', target: lastOrder, note: lastOrder ? 'Önceki yüklemedeki son siparişin devamı' : 'Devam etiketinin ait olduğu sipariş bulunamadı' };
    if (!o.orderNo) return { i, status: 'error', note: 'Sipariş numarası yok' };
    const k = orderKey(o.sender, o.orderNo);
    const bucket = buckets.get(bucketKey(o.orderNo));
    let existingDate = bucket[k];
    let existingKey = k;
    if (!existingDate && /^\d{10,}$/.test(o.orderNo) && bucket['legacy|' + o.orderNo]) {
      return { i, k, status: 'dup', existingDate: bucket['legacy|' + o.orderNo], note: `Eski sistemde ${bucket['legacy|' + o.orderNo]} tarihinde kaydedilmiş` };
    }
    if (!existingDate && /^\d{12,}$/.test(o.orderNo)) {
      // Uzun kargo takip numarası tekildir: PDF'te gönderici adı Excel'deki mağaza adından farklı olsa da aynı paket
      const other = Object.keys(bucket).find((x) => x.endsWith('|' + o.orderNo));
      if (other) { existingDate = bucket[other]; existingKey = other; }
    }
    if (seen.has(k)) {
      // Aynı yüklemede ana etiket + ayrı gelen "Devamı" etiketi: ürünleri ana siparişe eklenir (atılmaz)
      return o.startsAsContinuation
        ? { i, k, status: 'merge', target: seen.get(k), note: 'Aynı yüklemedeki siparişin devamı, siparişe eklenecek' }
        : { i, k, status: 'dup', note: 'Aynı yüklemede tekrar ediyor' };
    }
    seen.set(k, existingDate ? { k: existingKey, date: existingDate } : { k, date: o.date });
    if (existingDate) {
      return o.startsAsContinuation
        ? { i, k, status: 'merge', target: { k: existingKey, date: existingDate }, note: 'Önceki etiketin devamı, mevcut siparişe eklenecek' }
        : { i, k, status: 'dup', existingDate, target: { k: existingKey, date: existingDate }, note: `Daha önce ${existingDate} tarihinde kaydedilmiş` };
    }
    return { i, k, status: 'new' };
  });

  // Aynı etiket tekrar yüklendi ve ürünleri farklı okundu (ör. okuyucu düzeltmesinden sonra):
  // kayıttaki ürün satırları yeni okumayla düzeltilir. Sipariş yine bir kez sayılır.
  const sig = (items) => items.map((it) => `${fold(it.name)}|${it.qty}`).sort().join('\n');
  const dupDates = [...new Set(results.filter((r) => r.status === 'dup' && r.target).map((r) => r.target.date))];
  const dupDays = new Map();
  await pmap(dupDates, 8, async (d) => dupDays.set(d, await getJSON(`day/${d}`)));
  for (const r of results) {
    if (r.status !== 'dup' || !r.target) continue;
    const day = dupDays.get(r.target.date);
    const rec = day && day.orders.find((x) => x.k === r.target.k);
    const o = orders[r.i];
    if (!rec || rec.summary || rec.mergedBy || (rec.source || 'pdf') !== o.source || !o.items.length) continue;
    if (sig(rec.items || []) === sig(o.items)) continue;
    r.status = 'fix';
    r.old = rec.items;
    r.note = `${r.target.date} tarihli kayıt; ürün satırları bu okumayla düzeltilecek`;
  }
  if (dryRun) return json({ results });
  need(user, 'admin', 'personel');

  // Büyük yüklemeler istemciden parça parça gelir; hepsi aynı yükleme kaydına eklenir
  const batchId = /^[0-9a-z-]{10,40}$/.test(b.batchId || '') ? b.batchId : new Date().toISOString().replace(/[-:.TZ]/g, '') + '-' + Math.random().toString(36).slice(2, 6);
  const at = nowIso();

  // 1) Yeni siparişleri dizinde "sahiplen" (eşzamanlı yüklemede aynı sipariş iki kez yazılmasın)
  const newRes = results.filter((r) => r.status === 'new');
  const byBucket = new Map();
  for (const r of newRes) {
    const bk = bucketKey(orders[r.i].orderNo);
    if (!byBucket.has(bk)) byBucket.set(bk, []);
    byBucket.get(bk).push(r);
  }
  await pmap([...byBucket.entries()], 32, async ([bk, rs]) => {
    await update(bk, (idx) => {
      for (const r of rs) {
        if (idx[r.k]) { r.status = 'dup'; r.existingDate = idx[r.k]; r.note = 'Başka bir kullanıcı az önce kaydetti'; }
        else idx[r.k] = orders[r.i].date;
      }
      return idx;
    }, {});
  });

  // 2) Gün kayıtlarına yaz
  const dayAdds = new Map();
  const dayMerges = new Map();
  const dayFixes = new Map();
  let lastKey = null;
  for (const r of results) {
    const o = orders[r.i];
    if (r.status === 'new') {
      const rec = {
        k: r.k, no: o.orderNo, sender: o.sender, platform: o.platform, recipient: o.recipient, city: o.city,
        cargo: o.cargo, cargoCode: o.cargoCode, items: o.items, pages: o.pages, file: o.file,
        date: o.date, batch: batchId, by: user.u, at, checked: false,
        ...(o.platformOrderNo ? { platformOrderNo: o.platformOrderNo } : {}),
        ...(o.packageNo ? { packageNo: o.packageNo } : {}),
        ...(o.amount ? { amount: o.amount } : {}),
        ...(o.note ? { note: o.note } : {}),
        source: o.source,
      };
      if (!dayAdds.has(o.date)) dayAdds.set(o.date, []);
      dayAdds.get(o.date).push(rec);
      lastKey = { k: r.k, date: o.date };
    } else if (r.status === 'merge') {
      const t = r.target;
      if (!dayMerges.has(t.date)) dayMerges.set(t.date, []);
      dayMerges.get(t.date).push({ k: t.k, items: o.items, pages: o.pages });
      lastKey = t;
    } else if (r.status === 'fix') {
      const t = r.target;
      if (!dayFixes.has(t.date)) dayFixes.set(t.date, []);
      dayFixes.get(t.date).push({ k: t.k, items: o.items });
    }
  }
  const dates = [...new Set([...dayAdds.keys(), ...dayMerges.keys(), ...dayFixes.keys()])];
  await pmap(dates, 8, (date) =>
    update(`day/${date}`, (day) => {
      const list = day.orders;
      const have = new Set(list.map((x) => x.k));
      for (const rec of dayAdds.get(date) || []) if (!have.has(rec.k)) list.push(rec);
      for (const m of dayMerges.get(date) || []) {
        const t = list.find((x) => x.k === m.k);
        if (t) { mergeItems(t, m.items); t.pages = (t.pages || 1) + m.pages; t.mergedBy = user.u; }
      }
      for (const f of dayFixes.get(date) || []) {
        const t = list.find((x) => x.k === f.k);
        if (t && !t.mergedBy) { t.items = f.items.map((it) => ({ name: it.name, qty: it.qty })); t.fixedBy = user.u; t.fixedAt = at; }
      }
      return day;
    }, () => ({ date, orders: [] })),
  );
  if (lastKey) await setJSON('meta/last-order', lastKey);

  // 3) Etiketlerde görülen ürün adları (eşleştirme ekranı için)
  const names = new Map();
  const addName = (it, date, sign, single) => {
    const k = fold(it.name);
    const n = names.get(k) || { raw: it.name, qty: 0, lines: 0, date };
    n.qty += sign * it.qty; n.lines += sign; if (single) n.single = true; names.set(k, n);
  };
  for (const r of results) {
    if (r.status !== 'new' && r.status !== 'merge' && r.status !== 'fix') continue;
    const o = orders[r.i];
    // Yeniden gönderimde ürünü elle seçilmiş satırlar eşleştirme ekranına düşmez
    // Hepsiburada satırı tek ürün kalemidir; eşleştirme ekranı da adı bölmeden değerlendirir
    for (const it of o.items) if (!it.productId) addName(it, o.date, 1, o.platform === 'hepsiburada');
    // Düzeltilen kayıttaki eski (hatalı okunmuş) adlar eşleştirme ekranından düşer
    if (r.status === 'fix') for (const it of r.old || []) addName(it, o.date, -1);
  }
  if (names.size) {
    await update('labelnames', (all) => {
      for (const [k, n] of names) {
        const cur = all[k] || { raw: n.raw, qty: 0, lines: 0, firstSeen: n.date };
        cur.qty += n.qty; cur.lines += n.lines; cur.raw = cur.raw || n.raw;
        if (n.single) cur.single = true;
        if (n.qty > 0) { cur.lastSeen = n.date > (cur.lastSeen || '') ? n.date : cur.lastSeen; delete cur.archive; }
        if (cur.lines <= 0 || cur.qty <= 0) delete all[k];
        else all[k] = cur;
      }
      return all;
    }, {});
  }

  // Yeniden gönderim etiketi kaydedildi → hatırlatma sayacı sıfırlanır
  if (results.some((r) => r.status === 'new' && orders[r.i].source === 'resend')) {
    await setJSON('meta/resend-reminder', { lastDone: nowIso(), by: user.u, how: 'etiket' }).catch(() => {});
  }

  // 4) Yükleme kaydı + işlem geçmişi
  const counts = {
    new: results.filter((r) => r.status === 'new').length,
    dup: results.filter((r) => r.status === 'dup').length,
    merge: results.filter((r) => r.status === 'merge').length,
    fix: results.filter((r) => r.status === 'fix').length,
    error: results.filter((r) => r.status === 'error').length,
  };
  const part = {
    files: (Array.isArray(b.files) ? b.files : []).map((f) => str(f, 200)).slice(0, 5000),
    pages: int(b.pages, 0, 1000000, 0),
    dates: [...dayAdds.keys()],
    orders: results.filter((r) => r.status === 'new').map((r) => ({ k: r.k, date: orders[r.i].date, no: orders[r.i].orderNo })),
    units: results.filter((r) => r.status === 'new').reduce((s, r) => s + orders[r.i].items.reduce((a, it) => a + it.qty, 0), 0),
    // Bu yüklemede yeniden gelen (daha önce kaydedilmiş) siparişler: kombinasyon analizinde
    // "bu yüklemede ne vardı" sorusunun cevabı yeni + yeniden gelenlerdir
    refs: [...new Map(results.filter((r) => (r.status === 'dup' || r.status === 'fix' || r.status === 'merge') && r.target && r.target.k)
      .map((r) => [r.target.k, { k: r.target.k, date: r.target.date }])).values()],
  };
  const batch = await update(`batch/${batchId}`, (cur) => {
    if (!cur) return { id: batchId, at, by: user.u, ...part, dates: part.dates.sort(), counts };
    return {
      ...cur,
      files: cur.files.length ? cur.files : part.files,
      pages: cur.pages || part.pages,
      dates: [...new Set([...cur.dates, ...part.dates])].sort(),
      orders: cur.orders.concat(part.orders),
      refs: [...new Map((cur.refs || []).concat(part.refs).map((x) => [x.k, x])).values()].slice(0, 20000),
      units: cur.units + part.units,
      counts: Object.fromEntries(Object.keys(counts).map((key) => [key, (cur.counts[key] || 0) + counts[key]])),
    };
  });
  const fl = part.files;
  await audit(user, 'etiket yükleme', `${counts.new} yeni, ${counts.dup} mükerrer, ${counts.merge} devam${counts.fix ? `, ${counts.fix} düzeltildi` : ''} · ${fl.length > 3 ? `${fl.length} dosya (${fl.slice(0, 2).join(', ')}…)` : fl.join(', ')}`);
  await maybeCleanup(user);
  return json({ batchId, results, counts });
}

// ------------------------------------------------------------------ saklama süresi
async function maybeCleanup(user, force = false) {
  const today = todayTR();
  const meta = await getJSON('meta/cleanup', {});
  if (!force && meta.date === today) return null;
  const cfg = await getConfig();
  const cutoff = addDays(today, -cfg.settings.retentionDays);
  const dayKeys = (await listKeys('day/')).filter((k) => k.slice(4) < cutoff);
  await pmap(dayKeys, 8, (k) => del(k));
  const idxKeys = Array.from({ length: BUCKETS }, (_, i) => 'idx/' + String(i).padStart(2, '0'));
  await pmap(idxKeys, 8, (k) =>
    update(k, (idx) => {
      let changed = false;
      for (const [key, d] of Object.entries(idx)) if (d < cutoff) { delete idx[key]; changed = true; }
      return changed ? idx : undefined;
    }, {}),
  );
  const batchKeys = (await listKeys('batch/')).filter((k) => {
    const s = k.slice(6, 14);
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` < cutoff;
  });
  await pmap(batchKeys, 8, (k) => del(k));
  await setJSON('meta/cleanup', { date: today, cutoff, removedDays: dayKeys.length });
  if (dayKeys.length) await audit(user, 'otomatik temizlik', `${cutoff} öncesi ${dayKeys.length} günlük kayıt silindi`);
  return { cutoff, removedDays: dayKeys.length };
}

// ------------------------------------------------------------------ okuma
async function getOrders(url) {
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to') || from;
  if (!isYmd(from) || !isYmd(to) || from > to) throw new HttpError(400, 'Geçersiz tarih aralığı');
  const dates = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    dates.push(d);
    if (dates.length > 31) throw new HttpError(400, 'Tek istekte en fazla 31 gün');
  }
  const days = await pmap(dates, 12, (d) => getJSON(`day/${d}`));
  // ?source=resend → yalnızca o kaynaktaki siparişler (ör. Yeniden Gönderim listesi; on binlerce sipariş indirilmesin)
  const source = url.searchParams.get('source');
  const all = days.filter(Boolean).flatMap((d) => d.orders);
  return json({ orders: source ? all.filter((o) => o.source === source) : all });
}

/** Tablonun sayfasını CSV olarak oku (yalnızca okuma) */
async function fetchSheetCsv(ref) {
  const src = `https://docs.google.com/spreadsheets/d/${ref.id}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent(ref.tab || 'KALAN')}`;
  let r;
  try {
    r = await fetch(src, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  } catch {
    throw new HttpError(502, 'Google E-Tablolar’a ulaşılamadı, biraz sonra tekrar deneyin');
  }
  const type = r.headers.get('content-type') || '';
  // Herkese açık değilse Google giriş sayfası (HTML) döner
  if (!r.ok || /text\/html/i.test(type)) throw new HttpError(502, 'Tablo okunamadı: “Bağlantıya sahip olan herkes görüntüleyebilir” olarak paylaşıldığından emin olun');
  const csv = await r.text();
  if (csv.length > 2_000_000) throw new HttpError(502, 'Tablo sayfası çok büyük');
  return csv;
}

// ------------------------------------------------------------------ depo / ürün envanter (Google tabloları, yalnızca okuma)
// depo: kendi tablosu (varsayılan aşağıdaki); envanter: Sipariş Stok Kontrol'ün tablosu. Tablolara hiçbir şey yazılmaz.
// Elle girilen giriş/çıkış kayıtları sitede tutulur (invmoves/<tür>) ve raporlarda tablo hareketleriyle birlikte gösterilir.
const INV_KINDS = ['depo', 'envanter'];
// Varsayılan: tablodaki tüm sayfalar okunur; sayfa listesi alınamazsa linkteki sayfa (gid) okunur
const DEFAULT_DEPO = { id: '1Huda8pa_z9zwuN0ivqb5-5GNSUHn4BJQQ1Vx5lTX-Cs', tabs: [], fallback: [{ name: '', gid: '1425862697' }] };
const MAX_INV_MOVES = 30000;
async function invConfig(kind) {
  const saved = await getJSON(`inv/cfg/${kind}`);
  if (kind === 'depo') {
    const c = { ...DEFAULT_DEPO, ...(saved || {}) };
    return { ...c, fallback: c.id === DEFAULT_DEPO.id ? DEFAULT_DEPO.fallback : [] };
  }
  const st = (await getConfig()).settings.stockSheet;
  return { id: st && st.id ? st.id : '', tabs: [], ...(saved || {}), ...(st && st.id ? { id: st.id } : {}) };
}
const gidOk = (g) => /^\d{1,12}$/.test(String(g));
async function invFetchTab(id, tab) {
  const q = tab.gid != null && gidOk(tab.gid) ? `gid=${tab.gid}` : `sheet=${encodeURIComponent(tab.name || '')}`;
  const src = `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&headers=0&${q}`;
  let r;
  try { r = await fetch(src, { redirect: 'follow', signal: AbortSignal.timeout(20000) }); } catch { throw new HttpError(502, 'Google E-Tablolar’a ulaşılamadı, biraz sonra tekrar deneyin'); }
  const type = r.headers.get('content-type') || '';
  if (!r.ok || /text\/html/i.test(type)) throw new HttpError(502, 'Tablo okunamadı: “Bağlantıya sahip olan herkes görüntüleyebilir” olarak paylaşıldığından emin olun');
  const csv = await r.text();
  if (csv.length > 4_500_000) throw new HttpError(502, `“${tab.name || tab.gid}” sayfası çok büyük (4,5 MB üstü)`);
  return csv;
}
async function invListTabs(id) {
  try {
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${id}/htmlview`, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
    if (!r.ok) return [];
    return parseSheetTabs(await r.text()).slice(0, 60);
  } catch { return []; }
}
function cleanMove(b, user) {
  const type = ['in', 'out', 'adjust'].includes(b.type) ? b.type : null;
  if (!type) throw new HttpError(400, 'İşlem türü giriş, çıkış ya da sayım düzeltme olmalı');
  const date = ymdOf(b.date);
  if (!date) throw new HttpError(400, 'Geçerli bir tarih girin');
  const qty = Number(b.qty);
  if (!Number.isFinite(qty) || qty === 0 || Math.abs(qty) > 1e9) throw new HttpError(400, 'Miktar sıfırdan farklı bir sayı olmalı');
  if (type !== 'adjust' && qty < 0) throw new HttpError(400, 'Giriş/çıkış miktarı pozitif olmalı');
  const sku = str(b.sku, 60), name = str(b.name, 160);
  if (!sku && !name) throw new HttpError(400, 'Ürün (SKU ya da ad) gerekli');
  return { type, date, qty: Math.round(qty * 1000) / 1000, sku, name, brand: str(b.brand, 60), category: str(b.category, 60), party: str(b.party, 120), doc: str(b.doc, 80), note: str(b.note, 500), by: user.u };
}
async function invRoute(path, m, url, req, user) {
  const [, kind, ...rest] = path.split('/');
  if (!INV_KINDS.includes(kind)) throw new HttpError(404, 'Bilinmeyen envanter');
  const sub = rest.join('/');
  const isEditor = () => need(user, 'admin', 'personel'); // giriş/çıkış kaydı
  const isConfigEditor = () => need(user, 'admin'); // tablo ayarı
  if (sub === 'config' && m === 'GET') {
    const cfg = await invConfig(kind);
    const found = cfg.id ? await invListTabs(cfg.id) : [];
    return json({ ...cfg, found, kind });
  }
  if (sub === 'config' && m === 'PUT') {
    isConfigEditor();
    const b = await body(req);
    const cur = await invConfig(kind);
    const next = { ...cur };
    if (kind === 'depo' && b.id != null) {
      const ref = sheetRef({ id: b.id });
      if (!ref) throw new HttpError(400, 'Tablo bağlantısı geçersiz');
      next.id = ref.id;
    }
    if (Array.isArray(b.tabs)) next.tabs = b.tabs.slice(0, 30).map((t) => ({ name: str(t && t.name, 100), gid: t && gidOk(t.gid) ? String(t.gid) : null })).filter((t) => t.name || t.gid);
    await setJSON(`inv/cfg/${kind}`, kind === 'depo' ? { id: next.id, tabs: next.tabs } : { tabs: next.tabs });
    await audit(user, `${kind === 'depo' ? 'depo' : 'envanter'} tablo ayarı`, next.tabs.map((t) => t.name || 'gid ' + t.gid).join(', '));
    return json({ ok: true, ...next });
  }
  if (sub === 'tab' && m === 'GET') {
    const cfg = await invConfig(kind);
    if (!cfg.id) throw new HttpError(400, kind === 'envanter' ? 'Önce Sipariş Stok Kontrol sayfasında tablo bağlantısını kaydedin' : 'Tablo bağlantısı yok');
    const gid = url.searchParams.get('gid'), name = url.searchParams.get('name');
    const tab = gid && gidOk(gid) ? { gid, name: name || '' } : { name: str(name, 100) };
    if (!tab.gid && !tab.name) throw new HttpError(400, 'Sayfa seçin');
    return json({ csv: await invFetchTab(cfg.id, tab), fetchedAt: nowIso() });
  }
  if (sub === 'moves' && m === 'GET') return json({ moves: await getJSON(`invmoves/${kind}`, []) });
  if (sub === 'moves' && m === 'POST') {
    isEditor();
    const b = await body(req);
    const list = (Array.isArray(b.moves) ? b.moves : [b.move]).filter(Boolean).slice(0, 500);
    if (!list.length) throw new HttpError(400, 'Kayıt yok');
    const clean = list.map((x) => ({ ...cleanMove(x, user), id: x.id && id(x.id) ? x.id : null }));
    const at = nowIso();
    let added = 0, edited = 0;
    const saved = await update(`invmoves/${kind}`, (cur) => {
      added = 0; edited = 0; // yeniden denemede baştan say
      const arr = Array.isArray(cur) ? cur.slice() : [];
      for (const c of clean) {
        const i = c.id ? arr.findIndex((x) => x.id === c.id) : -1;
        if (i >= 0) { arr[i] = { ...arr[i], ...c, id: arr[i].id, by: arr[i].by, at: arr[i].at, editedBy: user.u, editedAt: at }; edited++; }
        else { arr.push({ ...c, id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), at }); added++; }
      }
      if (arr.length > MAX_INV_MOVES) throw new HttpError(400, `En fazla ${MAX_INV_MOVES} kayıt saklanabilir`);
      return arr;
    }, []);
    await audit(user, `${kind} giriş/çıkış kaydı`, `${added ? added + ' eklendi' : ''}${added && edited ? ', ' : ''}${edited ? edited + ' düzeltildi' : ''}: ${clean.slice(0, 5).map((c) => `${c.name || c.sku} ${c.type === 'out' ? '-' : c.type === 'in' ? '+' : '±'}${c.qty}`).join(', ')}${clean.length > 5 ? ' …' : ''}`);
    return json({ ok: true, added, edited, moves: saved });
  }
  if (sub === 'moves' && m === 'DELETE') {
    isEditor();
    const ids = String(url.searchParams.get('ids') || '').split(',').filter((x) => id(x)).slice(0, 500);
    if (!ids.length) throw new HttpError(400, 'Kayıt seçin');
    const set = new Set(ids);
    let removed = [];
    const saved = await update(`invmoves/${kind}`, (cur) => {
      const arr = Array.isArray(cur) ? cur : [];
      removed = arr.filter((x) => set.has(x.id));
      return arr.filter((x) => !set.has(x.id));
    }, []);
    await audit(user, `${kind} giriş/çıkış kaydı silindi`, removed.slice(0, 5).map((c) => `${c.date} ${c.name || c.sku} ${c.qty}`).join(', ') + (removed.length > 5 ? ' …' : ''));
    return json({ ok: true, removed: removed.length, moves: saved });
  }
  throw new HttpError(404, 'Bulunamadı');
}

async function getStock(user) {
  const ref = (await getConfig()).settings.stockSheet;
  if (!ref || !ref.id) return json({ configured: false });
  const csv = await fetchSheetCsv(ref);
  try { await recordStock(parseStockRows(parseCsv(csv)), user ? user.u : '', 'sayfa'); } catch { /* geçmiş kaydı okumayı engellemez */ }
  return json({ configured: true, tab: ref.tab, csv, fetchedAt: nowIso() });
}

/**
 * Stok geçmişi: tablo her okunduğunda KALAN değerleri bir öncekinden farklıysa yeni sürüm olarak saklanır
 * (stockhist/<gün> → { names: {kod: ad}, versions: [{ at, by, src, q: {kod: adet} }] }). Yalnızca okuma kaydıdır.
 */
async function recordStock(items, by, src) {
  const date = todayTR();
  const q = {}, names = {};
  for (const it of items) {
    if (it.qty == null) continue;
    const code = it.sku || it.name;
    if (!code) continue;
    q[code] = (q[code] || 0) + it.qty;
    if (it.name) names[code] = it.name;
  }
  if (!Object.keys(q).length) return;
  const sig = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
  // Günün ilk okuması her zaman yazılır (önceki günün son sürümüyle farkı ekranda gösterilir); sonrakiler yalnızca değiştiyse
  await update(`stockhist/${date}`, (cur) => {
    const h = cur && Array.isArray(cur.versions) ? cur : { names: {}, versions: [] };
    const last = h.versions[h.versions.length - 1];
    if (last && sig(last.q) === sig(q)) return undefined;
    h.names = { ...h.names, ...names };
    h.versions.push({ at: nowIso(), by: str(by, 60), src, q });
    if (h.versions.length > 300) h.versions.splice(1, h.versions.length - 300);
    return h;
  }, null);
}

/**
 * Zamanlanmış stok kontrolü (stock-cron fonksiyonu 10 dakikada bir çağırır). Saati gelmiş ve son 30 dakika
 * içinde kalan, bugün henüz yapılmamış kontrol varsa: tabloyu okur, günün siparişleriyle karşılaştırır ve
 * özeti stockrun/<gün> kaydına yazar. Tabloya hiçbir şey yazılmaz, stok düşülmez.
 */
// ------------------------------------------------------------------ üretim paneli (Google E-Tablolar, Apps Script)
// Site her akşam 21:00'de günün üretim listesini (etiket + kampanya, SKU'ya göre) tablodaki Apps Script'e gönderir.
// Cumartesi → Cuma; Pazar siparişleri Pazartesi'ye eklenir (tablodaki formül Pazar/Pazartesi'ye böler).
// Cuma gönderiminden sonra haftanın TOPLAM'ı HAFTALIK VERİ'deki sıradaki haftaya aktarılır.
const PANEL_DAYS = ['Cumartesi', 'Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma'];
/** Gün (0 = Pazar) → tablodaki gün; haftanın Cumartesi'si */
const trDow = (ymd) => new Date(ymd + 'T12:00:00Z').getUTCDay();
const panelWeekStart = (ymd) => addDays(ymd, -((trDow(ymd) + 1) % 7));
const panelDayOf = (ymd) => PANEL_DAYS[(trDow(ymd) + 1) % 7];
const dmy = (ymd) => ymd.split('-').reverse().join('.');
/** Tablodaki bir gün sütununa giden tarihler: Pazartesi = Pazar + Pazartesi */
function panelDates(weekStart, day) {
  const i = PANEL_DAYS.indexOf(day);
  if (i < 0) throw new HttpError(400, 'Geçersiz gün');
  if (day === 'Pazar' || day === 'Pazartesi') return [addDays(weekStart, 1), addDays(weekStart, 2)];
  return [addDays(weekStart, i)];
}
/** Günlerin üretim listesi: SKU → adet (etiket + kampanya); SKU'su olmayan ürünler ayrıca */
async function panelValues(dates) {
  const config = await getConfig();
  const ctx = createContext(config);
  const days = await pmap(dates, 4, (d) => getJSON(`day/${d}`));
  const orders = days.filter(Boolean).flatMap((d) => d.orders).filter((o) => !o.summary || (o.items || []).length);
  const R = aggregate(orders, ctx);
  const values = {}, rows = [], noSku = [];
  for (const p of config.products) {
    const a = R.products.get(p.id);
    const qty = a ? a.labelUnits + a.campaignUnits : 0;
    const sku = String(p.sku || '').trim().toUpperCase();
    if (!sku) { if (qty) noSku.push({ name: p.name, qty }); continue; }
    values[sku] = (values[sku] || 0) + qty;
    rows.push({ sku, name: p.name, qty });
  }
  return { values, rows, noSku, orders: R.orders };
}
async function panelPost(body) {
  const cfg = await getJSON('secret/panel');
  if (!cfg || !cfg.url || !cfg.secret) throw new HttpError(400, 'Tablo bağlantısı kurulmadı (Tablo Senkron → Kurulum)');
  let r;
  try {
    r = await fetch(cfg.url, { method: 'POST', redirect: 'follow', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, secret: cfg.secret }), signal: AbortSignal.timeout(60000) });
  } catch (e) { throw new HttpError(502, 'Tabloya ulaşılamadı: ' + (e.message || e)); }
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new HttpError(502, 'Tablodan beklenmeyen cevap geldi (Apps Script dağıtımı "Herkes" erişimli mi?)'); }
  if (!j.ok) throw new HttpError(502, 'Tablo: ' + (j.error || 'hata'));
  return j;
}
async function panelLog(entry) {
  await update('panel/log', (cur) => [{ at: nowIso(), ...entry }, ...(Array.isArray(cur) ? cur : [])].slice(0, 120), []).catch(() => {});
}
async function panelSyncDay(weekStart, day, by) {
  const dates = panelDates(weekStart, day);
  const v = await panelValues(dates);
  const r = await panelPost({ action: 'day', day, values: v.values, newWeek: day === 'Cumartesi', rangeLabel: `${dmy(weekStart)} ${dmy(addDays(weekStart, 6))}` });
  await panelLog({ kind: 'day', weekStart, day, dates, by, ok: true, written: r.written, notInSheet: r.notInSheet || [], noSku: v.noSku.length, total: Object.values(v.values).reduce((a, b) => a + b, 0) });
  return { ...r, dates, noSku: v.noSku };
}
async function panelSyncWeek(weekStart, by) {
  const r = await panelPost({ action: 'week' });
  const rec = { weekStart, weekEnd: addDays(weekStart, 6), week: r.week, red: r.red, at: nowIso(), by };
  await setJSON('meta/panel-week', rec);
  await panelLog({ kind: 'week', weekStart, by, ok: true, week: r.week, red: r.red });
  return { ...r, ...rec };
}
/** Zamanlanmış: her gün 21:00 (Türkiye). Pazar atlanır (Pazartesi'ye eklenir). Cuma: hafta toplamı da aktarılır. */
export async function runPanelDaily(now = new Date()) {
  const today = new Date(now.getTime() + 3 * 3600e3).toISOString().slice(0, 10);
  const cfg = await getJSON('secret/panel');
  if (!cfg || !cfg.url) return { skipped: 'bağlantı yok' };
  const day = panelDayOf(today);
  if (day === 'Pazar') return { skipped: 'Pazar (Pazartesi ile gönderilir)' };
  const ws = panelWeekStart(today);
  try {
    const r = await panelSyncDay(ws, day, 'otomatik');
    if (day === 'Cuma') await panelSyncWeek(ws, 'otomatik');
    return { ok: true, day, written: r.written };
  } catch (e) {
    await panelLog({ kind: day === 'Cuma' ? 'day+week' : 'day', weekStart: ws, day, by: 'otomatik', ok: false, error: String(e.message || e).slice(0, 300) });
    return { ok: false, error: e.message };
  }
}

export async function runDueStockChecks(now = new Date()) {
  const tr = new Date(now.getTime() + 3 * 3600e3);
  const date = tr.toISOString().slice(0, 10);
  const hm = tr.toISOString().slice(11, 16);
  const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
  const config = await getConfig();
  const ref = config.settings.stockSheet;
  if (!ref || !ref.id) return { skipped: 'tablo bağlı değil' };
  const times = config.settings.stockTimes || DEFAULT_STOCK_TIMES;
  const done = await getJSON(`stockrun/${date}`, {});
  const due = times.filter((t) => t <= hm && mins(hm) - mins(t) < 30 && !done[t]);
  if (!due.length) return { skipped: 'zamanı gelen kontrol yok', date, hm };
  const slot = due[due.length - 1];
  let rec;
  try {
    const items = parseStockRows(parseCsv(await fetchSheetCsv(ref)));
    try { await recordStock(items, '', 'otomatik ' + slot); } catch { /* geçmiş kaydı kontrolü engellemez */ }
    const ctx = createContext(config);
    const day = await getJSON(`day/${date}`);
    const orders = uploadOrder(((day && day.orders) || []).filter((o) => !o.summary));
    const R = checkStock(orders.map((o) => computeOrder(o, ctx)), matchStock(config.products, items), { includeRewards: true });
    rec = { at: nowIso(), ok: true, sheetRows: items.length, ...stockSnapshot(R, ctx) };
  } catch (e) {
    rec = { at: nowIso(), ok: false, error: str(e.message, 300) };
  }
  // Aynı dilimde kaçırılan önceki saatler de "atlandı" olarak işaretlenir (tekrar denenmez)
  await update(`stockrun/${date}`, (cur) => {
    const m = cur && typeof cur === 'object' ? cur : {};
    for (const t of due) if (!m[t]) m[t] = t === slot ? rec : { at: nowIso(), ok: false, skipped: true, error: 'Kontrol zamanında çalışmadı, bir sonraki saatte yapıldı' };
    return m;
  }, {});
  // Eski kayıtları temizle (60 günden eski)
  if (hm >= '17:00') {
    const old = [...(await listKeys('stockrun/')).filter((k) => k.slice(9) < addDays(date, -60)), ...(await listKeys('stockhist/')).filter((k) => k.slice(10) < addDays(date, -60))];
    await pmap(old, 6, (k) => del(k));
  }
  return { date, slot, ok: rec.ok };
}

async function removeFromIndex(entries) {
  const byBucket = new Map();
  for (const e of entries) {
    const bk = bucketKey(e.no ?? e.k.split('|').pop());
    if (!byBucket.has(bk)) byBucket.set(bk, []);
    byBucket.get(bk).push(e);
  }
  await pmap([...byBucket.entries()], 12, ([bk, es]) =>
    update(bk, (idx) => {
      for (const e of es) if (idx[e.k] === e.date) delete idx[e.k];
      return idx;
    }, {}),
  );
}

// ------------------------------------------------------------------ silme
async function deleteOrders(items, user) {
  const byDate = new Map();
  for (const it of items) { if (!byDate.has(it.date)) byDate.set(it.date, new Set()); byDate.get(it.date).add(it.k); }
  const removed = [];
  await pmap([...byDate.entries()], 8, ([date, keys]) =>
    update(`day/${date}`, (day) => {
      if (!day) return undefined;
      const keep = [];
      for (const o of day.orders) (keys.has(o.k) ? removed : keep).push(o);
      if (keep.length === day.orders.length) return undefined;
      day.orders = keep;
      return day;
    }),
  );
  if (!removed.length) return 0;
  await removeFromIndex(removed.map((o) => ({ k: o.k, date: o.date, no: o.no })));
  await audit(user, 'sipariş silme', removed.length === 1 ? `${removed[0].no} (${removed[0].sender}) · ${removed[0].date}` : `${removed.length} sipariş toplu silindi`);
  return removed.length;
}

async function deleteBatch(bid, user) {
  if (!/^[0-9a-z-]{10,40}$/.test(bid || '')) throw new HttpError(400, 'Geçersiz yükleme');
  const batch = await getJSON(`batch/${bid}`);
  if (!batch) throw new HttpError(404, 'Yükleme bulunamadı');
  const byDate = new Map();
  for (const o of batch.orders) { if (!byDate.has(o.date)) byDate.set(o.date, new Set()); byDate.get(o.date).add(o.k); }
  await pmap([...byDate.entries()], 8, ([date, keys]) =>
    update(`day/${date}`, (day) => {
      if (!day) return undefined;
      day.orders = day.orders.filter((x) => !(keys.has(x.k) && x.batch === bid));
      return day;
    }),
  );
  await removeFromIndex(batch.orders);
  await del(`batch/${bid}`);
  await audit(user, 'yükleme silme', `${batch.orders.length} sipariş · ${batch.files.slice(0, 3).join(', ')}${batch.files.length > 3 ? '…' : ''}`);
  return batch.orders.length;
}

// Yedekten gelen sipariş kaydı: yalnızca bilinen alanlar, sınırlı uzunlukta
function restoredOrder(o, date) {
  if (!o || typeof o !== 'object' || typeof o.k !== 'string' || !o.k || o.k.length > 200) return null;
  const lines = (arr) => (Array.isArray(arr) ? arr : []).map((it) => ({ name: str(it && it.name, 200), qty: int(it && it.qty, 1, 100000, 1), ...(it && it.productId && id(it.productId) ? { productId: it.productId } : {}) })).filter((it) => it.name).slice(0, 500);
  const items = lines(o.items);
  const rec = {
    k: o.k, no: str(o.no, 60), sender: str(o.sender, 120), platform: fold(o.platform).replace(/\s/g, '').slice(0, 30), recipient: str(o.recipient, 120),
    city: str(o.city, 80), cargo: str(o.cargo, 60), cargoCode: str(o.cargoCode, 60), items, pages: int(o.pages, 0, 100, 1), file: str(o.file, 200),
    date, batch: str(o.batch, 40), by: str(o.by, 60), at: str(o.at, 40), checked: !!o.checked,
    source: ['excel', 'pdf', 'resend', 'kampanya-hesaplama'].includes(o.source) ? o.source : 'pdf',
  };
  if (o.note) rec.note = str(o.note, 300);
  for (const f of ['platformOrderNo', 'packageNo']) if (o[f]) rec[f] = str(o[f], 60);
  if (o.amount) rec.amount = Math.max(0, Math.min(1e9, parseFloat(o.amount) || 0));
  if (o.checked) { rec.checkedAt = str(o.checkedAt, 40); rec.checkedBy = str(o.checkedBy, 60); }
  for (const f of ['mergedBy', 'fixedBy']) if (o[f]) rec[f] = str(o[f], 60);
  if (o.fixedAt) rec.fixedAt = str(o.fixedAt, 40);
  if (o.summary) { rec.summary = true; rec.bonus = lines(o.bonus); rec.orderCount = int(o.orderCount, 0, 1e7, 0); }
  return rec;
}

// ------------------------------------------------------------------ yönlendirici
export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  const m = req.method;
  try {
    if (m !== 'GET' && m !== 'HEAD') {
      // Başka sitelerden gelen yazma isteklerini reddet (CSRF). Bozuk/"null" Origin de reddedilir.
      const origin = req.headers.get('origin');
      let host = null;
      try { host = origin ? new URL(origin).host : url.host; } catch { /* geçersiz */ }
      if (host !== url.host) throw new HttpError(403, 'Geçersiz istek kaynağı');
      if (req.headers.get('sec-fetch-site') === 'cross-site') throw new HttpError(403, 'Geçersiz istek kaynağı');
    }
    if (path === 'login') return await login(req);
    if (path === 'logout') return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });

    const user = await session(req);
    need(user);
    // Kendi şifresini değiştir (her rol). Netlify'daki USERS değişmez; yeni şifre sitede şifrelenmiş olarak saklanır.
    if (path === 'password' && m === 'POST') return await changePassword(req, user);
    await applyPerms(user, path, m);
    if (m !== 'GET') need(user, 'admin', 'personel');

    // Menü yetkileri (yalnızca site sahibi görür/düzenler)
    if (path === 'perms' && m === 'GET') {
      needOwner(user);
      const users = parseUsers(env('USERS')).map((x) => ({ username: x.username, role: x.role, owner: x.username === ownerName() }));
      return json({ users, perms: await getJSON('perms', {}), pages: PAGES.map((p) => p.id) });
    }
    if (path === 'perms' && m === 'PUT') {
      needOwner(user);
      const b = await body(req);
      const names = parseUsers(env('USERS')).map((x) => x.username).filter((x) => x !== ownerName());
      const clean = sanitizePerms(b.perms, names);
      await setJSON('perms', clean);
      await audit(user, 'menü yetkileri', Object.keys(clean).length ? `özel yetkili kullanıcılar: ${Object.keys(clean).join(', ')}` : 'tüm kullanıcılar rol varsayılanında');
      return json({ ok: true, perms: clean });
    }

    if (path === 'me' && m === 'GET') {
      const secretSet = !!(env('AUTH_SECRET') && env('AUTH_SECRET').length >= 16);
      return json({ user: { username: user.u, role: user.r, owner: isOwner(user), levels: user.levels, custom: user.custom }, warnings: secretSet ? [] : ['AUTH_SECRET tanımlı değil'] });
    }

    if (path === 'config' && m === 'GET') return json({ config: await getConfig() });
    if (path.startsWith('config/') && m === 'PUT') {
      need(user, 'admin');
      const section = path.slice(7);
      if (!SANITIZE[section]) throw new HttpError(404, 'Bilinmeyen ayar bölümü');
      const b = await body(req);
      let value = SANITIZE[section](b.value);
      const cfg = await update('config', (c) => {
        // Site ayarları (kayıt saklama süresi, yok sayılan kelimeler) yalnızca site sahibince değişir; diğer
        // yöneticilerin kaydettiği ayarlarda (stok tablosu, marka kuralları) bu alanlar olduğu gibi kalır
        if (section === 'campaigns') value = campaignTransitions(value, (c && c.campaigns) || []);
        if (section === 'settings' && !isOwner(user)) {
          const cur = { ...DEFAULT_CONFIG().settings, ...((c && c.settings) || {}) };
          value = { ...value, retentionDays: cur.retentionDays, noiseWords: cur.noiseWords };
        }
        return { ...c, [section]: value, updatedAt: nowIso(), updatedBy: user.u };
      }, DEFAULT_CONFIG);
      await audit(user, 'ayar değişikliği', `${section}${b.summary ? ': ' + str(b.summary, 300) : ''}`);
      return json({ config: { ...DEFAULT_CONFIG(), ...cfg } });
    }

    // Yeniden gönderim hatırlatması: son kontrolden 2 gün geçince uyarı (herkes için ortak kayıt)
    if (path === 'resend/reminder' && m === 'GET') return json({ every: RESEND_EVERY_DAYS, ...(await getJSON('meta/resend-reminder', {})) });
    if (path === 'resend/done' && m === 'POST') {
      need(user, 'admin', 'personel');
      const rec = { lastDone: nowIso(), by: user.u, how: 'kontrol' };
      await setJSON('meta/resend-reminder', rec);
      await audit(user, 'yeniden gönderim kontrol edildi', '');
      return json({ every: RESEND_EVERY_DAYS, ...rec });
    }
    if (path === 'labelnames' && m === 'GET') return json({ names: await getJSON('labelnames', {}) });
    if (path === 'import' && m === 'POST') return await importOrders(req, user);
    if (path === 'orders' && m === 'GET') return await getOrders(url);
    // Stok kontrolü: tablonun KALAN sayfasını CSV olarak okur (yalnızca okuma; tabloya hiçbir şey yazılmaz)
    if (path === 'stock' && m === 'GET') return await getStock(user);
    // ---------------------------------------------------------------- depo / ürün envanter
    if (path.startsWith('inv/')) return await invRoute(path, m, url, req, user);
    // ---------------------------------------------------------------- üretim paneli (Google E-Tablolar)
    if (path.startsWith('panel/')) {
      need(user, 'admin');
      if (path === 'panel/setup' && m === 'GET') {
        needOwner(user);
        let cfg = await getJSON('secret/panel', {});
        if (!cfg.secret) { cfg = { ...cfg, secret: Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('') }; await setJSON('secret/panel', cfg); }
        return json({ url: cfg.url || '', secret: cfg.secret, sheetUrl: cfg.sheetUrl || '' });
      }
      if (path === 'panel/setup' && m === 'PUT') {
        needOwner(user);
        const b = await body(req);
        const url = str(b.url, 300);
        if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) throw new HttpError(400, 'Apps Script web uygulaması adresi https://script.google.com/macros/s/…/exec biçiminde olmalı');
        const sheetUrl = str(b.sheetUrl, 300);
        if (sheetUrl && !/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+/.test(sheetUrl)) throw new HttpError(400, 'Tablo bağlantısı geçersiz');
        const cur = await getJSON('secret/panel', {});
        await setJSON('secret/panel', { ...cur, url, sheetUrl });
        await audit(user, 'tablo senkron kurulumu', url ? 'Apps Script adresi kaydedildi' : 'adres silindi');
        return json({ ok: true });
      }
      if (path === 'panel/ping' && m === 'POST') return json(await panelPost({ action: 'ping' }));
      if (path === 'panel/read' && m === 'GET') return json(await panelPost({ action: 'read' }));
      if (path === 'panel/status' && m === 'GET') {
        const cfg = await getJSON('secret/panel', {});
        return json({ configured: !!(cfg.url && cfg.secret), sheetUrl: cfg.sheetUrl || '', log: await getJSON('panel/log', []), week: await getJSON('meta/panel-week'), ack: await getJSON('meta/panel-week-ack'), today: todayTR(), weekStart: panelWeekStart(todayTR()) });
      }
      if (path === 'panel/preview' && m === 'GET') {
        const ws = url.searchParams.get('week'), day = url.searchParams.get('day');
        if (!isYmd(ws) || panelDayOf(ws) !== 'Cumartesi') throw new HttpError(400, 'Hafta Cumartesi ile başlamalı');
        const dates = panelDates(ws, day);
        return json({ dates, ...(await panelValues(dates)) });
      }
      if (path === 'panel/sync' && m === 'POST') {
        const b = await body(req);
        if (!isYmd(b.week) || panelDayOf(b.week) !== 'Cumartesi') throw new HttpError(400, 'Hafta Cumartesi ile başlamalı');
        try { return json(await panelSyncDay(b.week, String(b.day), user.u)); }
        catch (e) { await panelLog({ kind: 'day', weekStart: b.week, day: b.day, by: user.u, ok: false, error: String(e.message).slice(0, 300) }); throw e; }
      }
      if (path === 'panel/week' && m === 'POST') {
        const b = await body(req);
        const ws = isYmd(b.week) ? b.week : panelWeekStart(todayTR());
        try { return json(await panelSyncWeek(ws, user.u)); }
        catch (e) { await panelLog({ kind: 'week', weekStart: ws, by: user.u, ok: false, error: String(e.message).slice(0, 300) }); throw e; }
      }
      if (path === 'panel/ack' && m === 'POST') {
        await setJSON('meta/panel-week-ack', { at: nowIso(), by: user.u });
        return json({ ok: true });
      }
    }
    if (path === 'stock/history' && m === 'GET') {
      const date = url.searchParams.get('date');
      if (!isYmd(date)) throw new HttpError(400, 'Geçersiz tarih');
      const [h, y] = await Promise.all([getJSON(`stockhist/${date}`), getJSON(`stockhist/${addDays(date, -1)}`)]);
      const yl = y && y.versions && y.versions.length ? y.versions[y.versions.length - 1] : null;
      return json({ date, names: { ...((y && y.names) || {}), ...((h && h.names) || {}) }, versions: (h && h.versions) || [], before: yl });
    }
    if (path === 'stock/runs' && m === 'GET') {
      const date = url.searchParams.get('date');
      if (!isYmd(date)) throw new HttpError(400, 'Geçersiz tarih');
      const cfg = await getConfig();
      return json({ date, times: cfg.settings.stockTimes || DEFAULT_STOCK_TIMES, runs: await getJSON(`stockrun/${date}`, {}) });
    }
    if (path === 'days' && m === 'GET') return json({ days: (await listKeys('day/')).map((k) => k.slice(4)).sort() });

    // ---------------------------------------------------------------- teslim alan (kim yaptı)
    // Sipariş bazında: assign/<sipariş tarihi> → { [k]: { n: ad, c: kombinasyon, s: mağaza, at, by } }
    if (path === 'assign' && m === 'POST') {
      need(user, 'admin', 'personel');
      const b = await body(req);
      // Sessizce kesilmez: istemci 4000'lik parçalar hâlinde gönderir; fazlası açık hata verir
      if (Array.isArray(b.items) && b.items.length > 5000) throw new HttpError(413, 'Bir seferde en çok 5000 sipariş gönderilebilir');
      const items = (Array.isArray(b.items) ? b.items : [])
        .filter((x) => x && isYmd(x.date) && typeof x.k === 'string' && x.k && x.k.length <= 200);
      if (!items.length) throw new HttpError(400, 'Kayıt yok');
      const byDate = new Map();
      for (const x of items) { if (!byDate.has(x.date)) byDate.set(x.date, []); byDate.get(x.date).push(x); }
      if (byDate.size > 400) throw new HttpError(400, 'Çok fazla gün');
      const at = nowIso();
      let set = 0, cleared = 0;
      await pmap([...byDate.keys()], 6, (date) => update(`assign/${date}`, (cur) => {
        const map = cur && typeof cur === 'object' ? cur : {};
        for (const x of byDate.get(date)) {
          const name = str(x.name, 60);
          if (!name) { if (map[x.k]) { delete map[x.k]; cleared++; } continue; }
          map[x.k] = { n: name, c: str(x.combo, 160), s: str(x.store, 80), at, by: user.u };
          set++;
        }
        return map;
      }, {}));
      await audit(user, 'teslim alan', `${set} siparişe isim yazıldı${cleared ? `, ${cleared} silindi` : ''}${b.summary ? ' — ' + str(b.summary, 200) : ''}`);
      return json({ ok: true, set, cleared });
    }
    // ---------------------------------------------------------------- kilitli teslim listesi (yazdırılan liste)
    // lock/<yükleme> → { at, by, meta, lines: [{ store, label, key, karma, refs: [[k, tarih], …] }] }
    if (path === 'locks' && m === 'GET') {
      const keys = String(url.searchParams.get('keys') || '').split(',').map((k) => k.trim()).filter(lockKeyOk).slice(0, 60);
      const vals = await pmap(keys, 8, (k) => getJSON('lock/' + lockId(k)));
      const map = {};
      keys.forEach((k, i) => { if (vals[i]) map[k] = vals[i]; });
      return json({ map });
    }
    if (path === 'locks' && m === 'POST') {
      need(user, 'admin', 'personel');
      const b = await body(req);
      const items = (Array.isArray(b.items) ? b.items : []).filter((x) => x && lockKeyOk(x.key) && Array.isArray(x.lines)).slice(0, 60);
      if (!items.length) throw new HttpError(400, 'Kilitlenecek liste yok');
      const at = nowIso();
      const map = {};
      for (const it of items) {
        const lines = it.lines.slice(0, 5000).map((l) => ({
          store: str(l.store, 120), label: str(l.label, 600), key: l.key == null ? null : str(l.key, 600), karma: l.karma == null ? null : str(l.karma, 20),
          refs: (Array.isArray(l.refs) ? l.refs : []).filter((r) => Array.isArray(r) && typeof r[0] === 'string' && r[0].length <= 200 && isYmd(r[1])).slice(0, 30000).map((r) => [r[0], r[1]]),
        }));
        const meta = it.meta && typeof it.meta === 'object' ? { camps: (Array.isArray(it.meta.camps) ? it.meta.camps : []).map((c) => str(c, 80)).slice(0, 50), again: !!it.meta.again, split: !!it.meta.split, min: int(it.meta.min, 1, 1000, 10), reason: str(it.meta.reason, 80) } : {};
        const rec = { at, by: user.u, meta, lines };
        await setJSON('lock/' + lockId(it.key), rec);
        map[it.key] = rec;
      }
      await audit(user, 'teslim listesi kilitlendi', `${items.length} yükleme${items[0].meta && items[0].meta.reason ? ' · ' + str(items[0].meta.reason, 80) : ''}`);
      return json({ map });
    }
    if (path === 'locks' && m === 'DELETE') {
      need(user, 'admin', 'personel');
      const key = url.searchParams.get('key');
      if (!lockKeyOk(key)) throw new HttpError(400, 'Geçersiz yükleme');
      await del('lock/' + lockId(key));
      await audit(user, 'teslim listesi kilidi kaldırıldı', str(key, 60));
      return json({ ok: true });
    }

    if (path === 'assign' && m === 'GET') {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      if (!isYmd(from) || !isYmd(to) || from > to) throw new HttpError(400, 'Tarih aralığı geçersiz');
      const days = [];
      for (let d = from; d <= to && days.length < 400; d = addDays(d, 1)) days.push(d);
      const out = {};
      await pmap(days, 12, async (d) => { const m2 = await getJSON(`assign/${d}`); if (m2) for (const [k, v] of Object.entries(m2)) out[k] = { ...v, date: d }; });
      return json({ map: out });
    }

    // ---------------------------------------------------------------- günlük dağıtım (zimmet)
    // Hangi etiket paketinin (P1, P2…) kime verildiği: dispatch/<tarih> altında, her kayıt bir dağıtım
    if (path === 'dispatch' && m === 'POST') {
      need(user, 'admin', 'personel');
      const b = await body(req);
      const date = isYmd(b.date) ? b.date : todayTR();
      const packets = (Array.isArray(b.packets) ? b.packets : []).slice(0, 999).map((p, i) => ({
        no: int(p && p.no, 1, 9999, i + 1),
        label: str(p && p.label, 160),
        kind: ['combo', 'only', 'rest', 'none', 'karma', 'city', 'other'].includes(p && p.kind) ? p.kind : 'other',
        assignee: str(p && p.assignee, 60),
        pages: int(p && p.pages, 0, 100000, 0),
        orders: (Array.isArray(p && p.orders) ? p.orders : []).slice(0, 5000).map((no) => str(no, 60)).filter(Boolean),
      })).filter((p) => p.orders.length || p.pages);
      if (!packets.length) throw new HttpError(400, 'Paket yok');
      const rec = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: nowIso(), by: user.u, files: (Array.isArray(b.files) ? b.files : []).slice(0, 200).map((f) => str(f, 200)), packets };
      await update(`dispatch/${date}`, (d) => { const list = Array.isArray(d && d.list) ? d.list : []; list.push(rec); return { list: list.slice(-200) }; }, { list: [] });
      await audit(user, 'dağıtım', `${date}: ${packets.length} paket — ${packets.map((p) => `P${p.no} ${p.assignee || '?'}`).join(', ').slice(0, 250)}`);
      return json({ ok: true, id: rec.id, date });
    }
    if (path === 'dispatch' && m === 'GET') {
      // ?date=YYYY-MM-DD → o günün dağıtımları; ?no=… → son 90 günde bu sipariş hangi pakette, kimde
      const date = url.searchParams.get('date');
      if (isYmd(date)) return json({ date, list: ((await getJSON(`dispatch/${date}`)) || { list: [] }).list });
      const no = str(url.searchParams.get('no'), 60).replace(/\s+/g, '');
      const days = (await listKeys('dispatch/')).map((k) => k.slice(9)).filter(isYmd).sort().reverse().slice(0, 90);
      const hits = [];
      const names = new Set();
      await pmap(days, 8, async (d) => {
        const rec = await getJSON(`dispatch/${d}`);
        for (const r of (rec && rec.list) || []) for (const p of r.packets) {
          if (p.assignee) names.add(p.assignee);
          if (no && no.length >= 6 && p.orders.some((x) => x === no || (x.length >= 10 && no.length >= 10 && (x.endsWith(no) || no.endsWith(x))))) hits.push({ date: d, at: r.at, by: r.by, no: p.no, label: p.label, assignee: p.assignee, orders: p.orders.length });
        }
      });
      hits.sort((a, b) => b.at.localeCompare(a.at));
      return json({ hits, names: [...names].sort((a, b) => a.localeCompare(b, 'tr')).slice(0, 200) });
    }

    if (path === 'check' && m === 'POST') {
      const b = await body(req);
      if (!isYmd(b.date) || typeof b.k !== 'string' || !b.k || b.k.length > 200) throw new HttpError(400, 'Eksik bilgi');
      let found = null;
      await update(`day/${b.date}`, (day) => {
        const o = day && day.orders.find((x) => x.k === b.k);
        if (!o) return undefined;
        o.checked = !!b.checked;
        o.checkedAt = b.checked ? nowIso() : null;
        o.checkedBy = b.checked ? user.u : null;
        found = o;
        return day;
      });
      if (!found) throw new HttpError(404, 'Sipariş bulunamadı');
      return json({ order: found });
    }

    if (path === 'order' && m === 'DELETE') {
      need(user, 'admin');
      const date = url.searchParams.get('date'), k = url.searchParams.get('k');
      if (!isYmd(date) || !k) throw new HttpError(400, 'Eksik bilgi');
      const removed = await deleteOrders([{ date, k }], user);
      if (!removed) throw new HttpError(404, 'Sipariş bulunamadı');
      return json({ ok: true });
    }

    // Toplu sipariş silme: { items: [{date, k}] }
    if (path === 'orders/delete' && m === 'POST') {
      need(user, 'admin');
      const b = await body(req);
      const items = (Array.isArray(b.items) ? b.items : []).filter((x) => x && isYmd(x.date) && x.k).slice(0, 5000);
      if (!items.length) throw new HttpError(400, 'Silinecek sipariş seçilmedi');
      return json({ removed: await deleteOrders(items, user) });
    }

    if (path === 'batches' && m === 'GET') {
      const limit = int(url.searchParams.get('limit'), 1, 100, 30);
      const keys = (await listKeys('batch/')).sort().reverse().slice(0, limit);
      const batches = await pmap(keys, 12, (k) => getJSON(k));
      return json({ batches: batches.filter(Boolean).map(({ orders, refs, ...b }) => ({ ...b, orderCount: orders ? orders.length : 0, refCount: refs ? refs.length : 0 })) });
    }

    // Seçilen yüklemelerdeki tüm siparişler (yeni + yeniden gelen): [{k, date}]
    if (path === 'batch/refs' && m === 'GET') {
      const ids = String(url.searchParams.get('ids') || '').split(',').filter((x) => /^[0-9a-z-]{10,40}$/.test(x)).slice(0, 100);
      const list = await pmap(ids, 12, (bid) => getJSON(`batch/${bid}`));
      const out = new Map();
      list.forEach((bt, n) => {
        if (!bt) return;
        for (const o of bt.orders || []) out.set(o.k, { k: o.k, date: o.date, batch: ids[n] });
        for (const o of bt.refs || []) if (!out.has(o.k)) out.set(o.k, { k: o.k, date: o.date, batch: ids[n], again: true });
      });
      return json({ refs: [...out.values()] });
    }

    if (path === 'batch' && m === 'DELETE') {
      need(user, 'admin');
      const removed = await deleteBatch(url.searchParams.get('id'), user);
      return json({ ok: true, removed });
    }

    // Toplu yükleme silme: { ids: [...] }
    if (path === 'batches/delete' && m === 'POST') {
      need(user, 'admin');
      const b = await body(req);
      let removed = 0;
      for (const bid of (Array.isArray(b.ids) ? b.ids : []).slice(0, 500)) removed += await deleteBatch(bid, user);
      return json({ ok: true, removed });
    }

    if (path === 'audit' && m === 'GET') {
      needOwner(user);
      const month = url.searchParams.get('month') || todayTR().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'Geçersiz ay');
      return json({ events: (await getJSON(`audit/${month}`, [])).slice().reverse() });
    }

    if (path === 'cleanup' && m === 'POST') {
      needOwner(user);
      return json({ result: await maybeCleanup(user, true) });
    }

    // Eski sistemin (Kampanya Hesaplama) sipariş numaraları: yalnızca mükerrer kontrolü için
    if (path === 'legacy/index' && m === 'POST') {
      needOwner(user);
      const b = await body(req);
      const entries = (Array.isArray(b.entries) ? b.entries : []).filter((e) => Array.isArray(e) && /^\d{10,30}$/.test(String(e[0])) && isYmd(e[1])).slice(0, 30000);
      const byBucket = new Map();
      for (const [no, date] of entries) { const bk = bucketKey(no); if (!byBucket.has(bk)) byBucket.set(bk, []); byBucket.get(bk).push([String(no), date]); }
      let added = 0;
      await pmap([...byBucket.entries()], 12, ([bk, list]) =>
        update(bk, (idx) => {
          let ch = false;
          for (const [no, date] of list) if (!idx['legacy|' + no]) { idx['legacy|' + no] = date; added++; ch = true; }
          return ch ? idx : undefined;
        }, {}),
      );
      if (b.final) await audit(user, 'eski sistem aktarımı', str(b.summary, 400));
      return json({ added });
    }

    // Aktarılan arşiv özetlerini kaldır
    if (path === 'legacy/remove' && m === 'POST') {
      needOwner(user);
      const keys = await listKeys('day/');
      let removed = 0;
      await pmap(keys, 8, (k) =>
        update(k, (day) => {
          if (!day) return undefined;
          const keep = day.orders.filter((o) => !o.summary);
          if (keep.length === day.orders.length) return undefined;
          removed += day.orders.length - keep.length;
          day.orders = keep;
          return day;
        }),
      );
      await audit(user, 'arşiv özetleri silindi', `${removed} kayıt`);
      return json({ removed });
    }

    // Yedek: ay ay indirilir (Netlify yanıt boyutu sınırı nedeniyle)
    if (path === 'backup' && m === 'GET') {
      needOwner(user);
      const month = url.searchParams.get('month');
      if (!month) {
        const days = (await listKeys('day/')).map((k) => k.slice(4)).sort();
        return json({ config: await getConfig(), labelnames: await getJSON('labelnames', {}), months: [...new Set(days.map((d) => d.slice(0, 7)))] });
      }
      if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'Geçersiz ay');
      const keys = (await listKeys(`day/${month}`)).sort();
      const days = await pmap(keys, 12, (k) => getJSON(k));
      return json({ days: days.filter(Boolean) });
    }

    if (path === 'restore' && m === 'POST') {
      needOwner(user);
      const b = await body(req);
      if (b.config) {
        const c = b.config;
        const clean = { stores: SANITIZE.stores(c.stores || []), products: SANITIZE.products(c.products || []), campaigns: SANITIZE.campaigns(c.campaigns || []), campaignTemplates: SANITIZE.campaignTemplates(c.campaignTemplates || []), aliases: SANITIZE.aliases(c.aliases || {}), settings: SANITIZE.settings(c.settings || {}), ...(c.karma ? { karma: SANITIZE.karma(c.karma) } : {}) };
        await update('config', (cur) => ({ ...cur, ...clean, updatedAt: nowIso(), updatedBy: user.u }), DEFAULT_CONFIG);
      }
      if (b.labelnames && typeof b.labelnames === 'object' && !Array.isArray(b.labelnames)) {
        const clean = {};
        for (const [k, v] of Object.entries(b.labelnames).slice(0, 50000)) {
          const key = fold(k);
          if (!key || !v || typeof v !== 'object' || key === '__proto__') continue;
          clean[key] = { raw: str(v.raw, 200), qty: int(v.qty, 0, 1e9, 0), lines: int(v.lines, 0, 1e9, 0), ...(isYmd(v.firstSeen) ? { firstSeen: v.firstSeen } : {}), ...(isYmd(v.lastSeen) ? { lastSeen: v.lastSeen } : {}), ...(v.archive ? { archive: true } : {}), ...(v.single ? { single: true } : {}) };
        }
        await update('labelnames', (all) => ({ ...all, ...clean }), {});
      }
      let restored = 0;
      for (const d of Array.isArray(b.days) ? b.days : []) {
        if (!isYmd(d.date) || !Array.isArray(d.orders)) continue;
        await update(`day/${d.date}`, (day) => {
          const have = new Set(day.orders.map((x) => x.k));
          for (const o of d.orders.slice(0, 20000)) {
            const rec = restoredOrder(o, d.date);
            if (rec && !have.has(rec.k)) { day.orders.push(rec); have.add(rec.k); restored++; }
          }
          return day;
        }, () => ({ date: d.date, orders: [] }));
        const byBucket = new Map();
        for (const o of d.orders) { if (!o || typeof o.k !== 'string' || !o.k || o.summary) continue; const bk = bucketKey(o.no ?? o.k.split('|').pop()); if (!byBucket.has(bk)) byBucket.set(bk, []); byBucket.get(bk).push(o.k); }
        await pmap([...byBucket.entries()], 12, ([bk, ks]) => update(bk, (idx) => { for (const k of ks) if (!idx[k]) idx[k] = d.date; return idx; }, {}));
      }
      if (b.config || restored) await audit(user, 'yedekten geri yükleme', `${restored} sipariş${b.config ? ' + ayarlar' : ''}`);
      return json({ restored });
    }

    throw new HttpError(404, 'Bulunamadı');
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    // Beklenmeyen hataların iç ayrıntısı istemciye gönderilmez (yalnızca sunucu kaydına yazılır)
    return json({ error: status >= 500 && !e.status ? 'Sunucu hatası, lütfen tekrar deneyin.' : e.message }, status);
  }
};

export const config = { path: '/api/*' };
