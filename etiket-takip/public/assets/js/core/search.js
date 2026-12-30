// Üst çubuktaki ürün arama kutusu: yazdıkça tamamlar, seçilen ürünün detay sayfasını açar.
import { html, mount, icon, esc } from './ui.js';
import { state } from './api.js';
import { fold } from '../shared/text.js';

const RECENT_KEY = 'et-recent-products';
const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };
export function rememberProduct(id) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, 6))); } catch { /* yok */ }
}

/** Ürünleri sorguya göre sırala: ad başı > kelime başı > içerir; SKU ve marka da aranır */
export function searchProducts(q, products, limit = 8) {
  const words = fold(q).split(' ').filter(Boolean);
  if (!words.length) return [];
  const out = [];
  products.forEach((p, pos) => {
    const name = fold(p.name);
    const hay = `${name} ${fold(p.brand || '')} ${fold(p.sku || '').replace(/[^a-z0-9]+/g, ' ')} ${fold(p.category || '')} ${fold((p.keywords || '').replace(/[\n/]/g, ' '))}`;
    const flat = hay.replace(/\s+/g, '');
    let score = 0;
    for (const w of words) {
      if (name.startsWith(w)) score += 30;
      else if ((' ' + name).includes(' ' + w)) score += 20;
      else if ((' ' + hay).includes(' ' + w)) score += 10;
      else if (hay.includes(w) || flat.includes(w)) score += 4;
      else return; // her kelime bir yerde geçmeli
    }
    // Bitişik/boşluklu yazım farkı: "detox mix" = "DetoxMix"
    const qn = words.join(''), nn = name.replace(/\s+/g, '');
    if (nn === qn) score += 100;
    else if (nn.startsWith(qn)) score += 15;
    if (p.active === false) score -= 5;
    out.push({ p, score, pos });
  });
  return out.sort((a, b) => b.score - a.score || a.pos - b.pos).slice(0, limit).map((x) => x.p);
}

// Arama seçenekleri: neyin arandığı seçilir, sonuçlar ona göre listelenir (yetkisi olmayan seçenekler gizlenir)
const SCOPES = [
  { id: 'all', label: 'Tümü', page: 'dashboard', ph: 'Her yerde ara…' },
  { id: 'product', label: 'Ürünler', page: 'products', ph: 'Ürün ara…' },
  { id: 'order', label: 'Siparişler', page: 'orders', ph: 'Sipariş no, müşteri, ürün…' },
  { id: 'brand', label: 'Markalar', page: 'products', ph: 'Marka ara…' },
  { id: 'category', label: 'Kategoriler', page: 'products', ph: 'Kategori ara…' },
  { id: 'depo', label: 'Depo stok', page: 'depo', ph: 'Depoda ürün, firma, belge…' },
  { id: 'envanter', label: 'Ürün envanter', page: 'envanter', ph: 'Envanterde ürün, SKU…' },
];
const SCOPE_KEY = 'et-search-scope2'; // varsayılan: Tümü

/** Marka/kategori adlarını ürün sayılarıyla birlikte ara */
function searchGroups(q, products, field) {
  const map = new Map();
  for (const p of products) { const v = (p[field] || '').trim(); if (v) map.set(v, (map.get(v) || 0) + 1); }
  const w = fold(q);
  return [...map.entries()].filter(([k]) => !w || fold(k).includes(w)).sort((a, b) => (fold(a[0]).startsWith(w) ? 0 : 1) - (fold(b[0]).startsWith(w) ? 0 : 1) || b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name, count }));
}

/**
 * Üst çubuk araması. onPick(ürün) eski davranış (ürün detay sayfası); go(sayfa, parametreler) diğer seçenekler için.
 * levelOf(sayfa) verilirse yetkisi olmayan seçenekler gizlenir.
 */
export function mountProductSearch(el, onPick, { go, levelOf } = {}) {
  const scopes = SCOPES.filter((x) => !levelOf || levelOf(x.page) !== 'none');
  let scope = (() => { try { return localStorage.getItem(SCOPE_KEY) || 'all'; } catch { return 'all'; } })();
  if (!scopes.some((x) => x.id === scope)) scope = scopes[0] ? scopes[0].id : 'product';
  const cur = () => scopes.find((x) => x.id === scope) || SCOPES[0];
  mount(el, html`<div class="gsearch">${go && scopes.length > 1 ? html`<select class="gs-scope" aria-label="Arama türü">${scopes.map((x) => html`<option value="${x.id}" ${x.id === scope ? 'selected' : ''}>${x.label}</option>`)}</select>` : icon('search')}<input class="input sm" type="search" placeholder="${cur().ph}  ( / )" autocomplete="off" aria-label="Ara"><div class="gs-pop hidden" role="listbox"></div></div>`);
  const input = el.querySelector('input');
  const pop = el.querySelector('.gs-pop');
  const sel = el.querySelector('.gs-scope');
  if (sel) sel.addEventListener('change', () => { scope = sel.value; try { localStorage.setItem(SCOPE_KEY, scope); } catch { /* yok */ } input.placeholder = cur().ph + '  ( / )'; active = 0; input.focus(); draw(); });
  let items = [];
  let active = 0;
  const hl = (text, q) => {
    // Eşleşen kısmı kalın göster (Türkçe karakterlere duyarsız)
    const t = String(text);
    const f = fold(t);
    const w = fold(q).split(' ').filter(Boolean).sort((a, b) => b.length - a.length)[0];
    const i = w && f.length === t.length ? f.indexOf(w) : -1;
    return i < 0 ? esc(t) : `${esc(t.slice(0, i))}<b>${esc(t.slice(i, i + w.length))}</b>${esc(t.slice(i + w.length))}`;
  };
  const productRow = (p, i, q, extra = '') => `<div class="gs-i${i === active ? ' on' : ''}" data-i="${i}" role="option"><div class="gs-n">${hl(state.ctx.labelOf(p), q)}${p.active === false ? ' <span class="badge">pasif</span>' : ''}${extra}</div><div class="gs-m">${esc([p.brand, p.sku, p.category].filter(Boolean).join(' · '))}</div></div>`;
  const draw = () => {
    const q = input.value.trim();
    const products = state.config.products;
    const s = scope;
    let head = '';
    if (s === 'all') {
      // Tümü: ürünler, markalar, kategoriler ve yetkili olunan yerlerde arama kısayolları
      const can = (id) => scopes.some((x) => x.id === id);
      if (!q) { items = recent().map((id) => products.find((p) => p.id === id)).filter(Boolean).map((p) => ({ kind: 'product', p })); if (items.length) head = '<div class="gs-h">Son bakılanlar</div>'; }
      else {
        items = [
          ...searchProducts(q, products, 5).map((p) => ({ kind: 'product', p })),
          ...(can('brand') ? searchGroups(q, products, 'brand').slice(0, 3).map((g) => ({ kind: 'brand', ...g })) : []),
          ...(can('category') ? searchGroups(q, products, 'category').slice(0, 3).map((g) => ({ kind: 'category', ...g })) : []),
          ...['order', 'depo', 'envanter'].filter(can).map((k) => ({ kind: k, q })),
        ];
      }
    } else if (s === 'product') {
      items = (q ? searchProducts(q, products) : recent().map((id) => products.find((p) => p.id === id)).filter(Boolean)).map((p) => ({ kind: 'product', p }));
      if (!q) head = '<div class="gs-h">Son bakılanlar</div>';
    } else if (s === 'brand' || s === 'category') {
      items = searchGroups(q, products, s).map((g) => ({ kind: s, ...g }));
      if (!q) head = `<div class="gs-h">${s === 'brand' ? 'Markalar' : 'Kategoriler'}</div>`;
    } else if (s === 'order') {
      items = q ? [{ kind: 'order', q }, ...searchProducts(q, products, 5).map((p) => ({ kind: 'order', q: state.ctx.labelOf(p), p }))] : [];
    } else {
      items = q ? [{ kind: s, q }, ...searchProducts(q, products, 6).map((p) => ({ kind: s, q: p.sku || p.name, p }))] : [];
    }
    active = Math.min(active, Math.max(0, items.length - 1));
    if (!q && !items.length) { pop.classList.add('hidden'); return; }
    const where = { order: 'siparişlerde', depo: 'depo stokta', envanter: 'ürün envanterde' };
    pop.innerHTML = head + (items.length
      ? items.map((it, i) => {
        if (it.kind === 'product') return productRow(it.p, i, q);
        if (it.kind === 'brand' || it.kind === 'category') return `<div class="gs-i${i === active ? ' on' : ''}" data-i="${i}" role="option"><div class="gs-n">${hl(it.name, q)}${s === 'all' ? ` <span class="badge">${it.kind === 'brand' ? 'marka' : 'kategori'}</span>` : ''}</div><div class="gs-m">${it.count} ürün</div></div>`;
        if (!it.p) return `<div class="gs-i${i === active ? ' on' : ''}" data-i="${i}" role="option"><div class="gs-n">${icon('search')} “${esc(it.q)}” için ${where[it.kind]} ara</div>${s === 'all' ? '' : '<div class="gs-m">Enter</div>'}</div>`;
        return productRow(it.p, i, q, ` <span class="badge">${where[it.kind]}</span>`);
      }).join('')
      : `<div class="gs-empty">“${esc(q)}” ile eşleşen sonuç yok</div>`);
    pop.classList.remove('hidden');
  };
  const close = () => pop.classList.add('hidden');
  const pick = (it) => {
    if (!it) return;
    input.value = ''; input.blur(); close();
    if (it.kind === 'product') { rememberProduct(it.p.id); onPick(it.p); return; }
    if (!go) return;
    if (it.kind === 'brand' || it.kind === 'category') go(it.kind, { name: it.name });
    else if (it.kind === 'order') go('orders', { q: it.q });
    else go(it.kind, { q: it.q });
  };
  input.addEventListener('input', () => { active = 0; draw(); });
  input.addEventListener('focus', draw);
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(items[active]); }
    else if (e.key === 'Escape') { input.value = ''; close(); input.blur(); }
  });
  pop.addEventListener('mousedown', (e) => {
    const it = e.target.closest('[data-i]');
    if (it) { e.preventDefault(); pick(items[+it.dataset.i]); }
  });
  return input;
}
