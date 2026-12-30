// Ayarlar → Menü yetkileri (yalnızca site sahibi): her kullanıcı için her menüde Göremez / Görüntüleme / Düzenleme.
// Bir kullanıcıya hiç özel ayar yapılmazsa rolüne göre eski kurallar geçerlidir ("Rol varsayılanı").
import { html, mount, icon, toast, busy, personName, confirmDialog } from './ui.js';
import { api } from './api.js';
import { PAGES, LEVELS, LEVEL_LABEL, defaultLevel } from '../shared/pages.js';

const ROLE_LABEL = { admin: 'Yönetici', personel: 'Personel', izleyici: 'İzleyici' };

export async function permCard(el) {
  mount(el, html`<div class="card"><div class="card-h"><h2>Menü yetkileri</h2><span class="sub">Kim hangi menüyü görebilir, hangisinde değişiklik yapabilir</span></div><div class="card-b"><div class="loading"><div class="spin"></div></div></div></div>`);
  let data;
  try { data = await api.get('perms'); } catch (e) { return mount(el, html`<div class="callout err">${icon('alert')}<div class="c">${e.message}</div></div>`); }
  const users = data.users.filter((u) => !u.owner);
  let perms = JSON.parse(JSON.stringify(data.perms || {}));
  let dirty = false;
  const groups = [...new Set(PAGES.map((p) => p.group))];

  function draw() {
    if (!users.length) return mount(el.querySelector('.card-b'), html`<div class="muted small">Site sahibi dışında kullanıcı yok (kullanıcılar Netlify'daki USERS ayarından gelir).</div>`);
    mount(el.querySelector('.card-b'), html`<div class="stack">
      <div class="muted small">“Rol varsayılanı” seçili menülerde kullanıcının rolüne göre eski kurallar geçerlidir. Bir menüyü değiştirdiğinizde o kullanıcı için özel ayar başlar; sunucu da her isteği bu ayara göre denetler. Site sahibi (siz) her menüyü düzenleyebilir.</div>
      <div class="tw" style="max-height:70vh"><table class="t perm-grid"><thead><tr><th>Menü</th>${users.map((u) => html`<th><b>${personName(u.username)}</b><div class="muted xs">${ROLE_LABEL[u.role] || u.role}${perms[u.username] ? ' · özel' : ''}</div></th>`)}</tr></thead><tbody>
        ${groups.map((g) => html`<tr><td colspan="${users.length + 1}" class="muted xs" style="background:var(--surface-2);font-weight:700">${g}</td></tr>
          ${PAGES.filter((p) => p.group === g).map((p) => html`<tr><td><b>${p.label}</b></td>${users.map((u) => {
            const own = perms[u.username] && perms[u.username][p.id];
            const def = defaultLevel(u.role, p.id);
            const lv = own || def;
            return html`<td><select class="input sm" data-u="${u.username}" data-p="${p.id}" data-lv="${lv}"><option value="" ${own ? '' : 'selected'}>Rol varsayılanı (${LEVEL_LABEL[def]})</option>${LEVELS.map((l) => html`<option value="${l}" ${own === l ? 'selected' : ''}>${LEVEL_LABEL[l]}</option>`)}</select></td>`;
          })}</tr>`)}`)}
        <tr><td class="muted xs">Toplu</td>${users.map((u) => html`<td><div class="row" style="gap:4px;flex-wrap:wrap"><button class="btn sm ghost" data-all="${u.username}" data-v="view">Hepsi görüntüleme</button><button class="btn sm ghost" data-all="${u.username}" data-v="edit">Hepsi düzenleme</button><button class="btn sm ghost" data-all="${u.username}" data-v="">Varsayılana dön</button></div></td>`)}</tr>
      </tbody></table></div>
      <div class="row" style="gap:8px"><button class="btn primary" id="permSave" ${dirty ? '' : 'disabled'}>${icon('check')}Yetkileri kaydet</button><span class="muted small">${dirty ? 'Kaydedilmemiş değişiklik var' : ''}</span></div>
    </div>`);
  }
  const set = (u, p, v) => {
    const row = { ...(perms[u] || {}) };
    if (v) row[p] = v; else delete row[p];
    if (Object.keys(row).length) perms[u] = row; else delete perms[u];
    dirty = true;
  };
  el.addEventListener('change', (e) => {
    const s = e.target.closest('select[data-u]');
    if (!s) return;
    set(s.dataset.u, s.dataset.p, s.value);
    draw();
  });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-all]');
    if (b) { for (const p of PAGES) set(b.dataset.all, p.id, b.dataset.v); draw(); return; }
    if (e.target.closest('#permSave')) {
      // Hiçbir menüyü göremeyen kullanıcı uyarısı
      const blind = users.filter((u) => perms[u.username] && PAGES.every((p) => (perms[u.username][p.id] || defaultLevel(u.role, p.id)) === 'none'));
      if (blind.length && !(await confirmDialog(`${blind.map((u) => personName(u.username)).join(', ')} hiçbir menüyü göremeyecek. Yine de kaydedilsin mi?`, { title: 'Dikkat', ok: 'Kaydet' }))) return;
      const btn = el.querySelector('#permSave');
      busy(btn, true, 'Kaydediliyor…');
      try {
        const r = await api.put('perms', { perms });
        perms = r.perms; dirty = false;
        toast('Yetkiler kaydedildi; kullanıcılar sayfayı yenilediğinde geçerli olur (sunucu hemen uygular)', 'ok');
        draw();
      } catch (err) { toast(err.message, 'err'); busy(btn, false); }
    }
  });
  draw();
}
