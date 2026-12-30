// Ayarlar → Menü yetkileri (yalnızca site sahibi): listeden seçilen kullanıcı için her menüde Göremez / Görüntüleme / Düzenleme.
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

  // Listeden seçilen tek kullanıcı düzenlenir; yeni eklenen kullanıcılar listeye kendiliğinden gelir
  let sel = users[0] ? users[0].username : '';
  function draw() {
    if (!users.length) return mount(el.querySelector('.card-b'), html`<div class="muted small">Site sahibi dışında kullanıcı yok (kullanıcılar Netlify'daki USERS ayarından gelir).</div>`);
    const u = users.find((x) => x.username === sel) || users[0];
    sel = u.username;
    const mine = perms[u.username] || {};
    mount(el.querySelector('.card-b'), html`<div class="stack">
      <div class="row wrap" style="gap:10px;align-items:flex-end">
        <label class="f" style="min-width:260px">Kullanıcı<select class="input" id="permUser">${users.map((x) => html`<option value="${x.username}" ${x.username === sel ? 'selected' : ''}>${personName(x.username)} (${x.username}) · ${ROLE_LABEL[x.role] || x.role}${perms[x.username] ? ' · özel' : ''}</option>`)}</select></label>
        <div class="row wrap" style="gap:4px"><button class="btn sm ghost" data-all="view">Hepsi görüntüleme</button><button class="btn sm ghost" data-all="edit">Hepsi düzenleme</button><button class="btn sm ghost" data-all="none">Hepsi kapalı</button><button class="btn sm ghost" data-all="">Rol varsayılanına dön</button></div>
      </div>
      <div class="muted small">“Rol varsayılanı” seçili menülerde kullanıcının rolüne (${ROLE_LABEL[u.role] || u.role}) göre eski kurallar geçerlidir. Bir menüyü değiştirdiğinizde bu kullanıcı için özel ayar başlar; sunucu da her isteği bu ayara göre denetler. Site sahibi (siz) her menüyü düzenleyebilir.</div>
      <div class="tw" style="max-height:65vh"><table class="t perm-grid"><thead><tr><th>Menü</th><th>${personName(u.username)} için yetki</th></tr></thead><tbody>
        ${groups.map((g) => html`<tr><td colspan="2" class="muted xs" style="background:var(--surface-2);font-weight:700">${g}</td></tr>
          ${PAGES.filter((p) => p.group === g).map((p) => {
            const own = mine[p.id];
            const def = defaultLevel(u.role, p.id);
            return html`<tr><td><b>${p.label}</b></td><td><select class="input sm" data-u="${u.username}" data-p="${p.id}" style="min-width:230px"><option value="" ${own ? '' : 'selected'}>Rol varsayılanı (${LEVEL_LABEL[def]})</option>${LEVELS.map((l) => html`<option value="${l}" ${own === l ? 'selected' : ''}>${LEVEL_LABEL[l]}</option>`)}</select></td></tr>`;
          })}`)}
      </tbody></table></div>
      <div class="row" style="gap:8px"><button class="btn primary" id="permSave" ${dirty ? '' : 'disabled'}>${icon('check')}Yetkileri kaydet</button><span class="muted small">${dirty ? 'Kaydedilmemiş değişiklik var (kaydet tüm kullanıcılardaki değişiklikleri kaydeder)' : ''}</span></div>
    </div>`);
  }
  const set = (u, p, v) => {
    const row = { ...(perms[u] || {}) };
    if (v) row[p] = v; else delete row[p];
    if (Object.keys(row).length) perms[u] = row; else delete perms[u];
    dirty = true;
  };
  el.addEventListener('change', (e) => {
    if (e.target.id === 'permUser') { sel = e.target.value; draw(); return; }
    const s = e.target.closest('select[data-u]');
    if (!s) return;
    set(s.dataset.u, s.dataset.p, s.value);
    draw();
  });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-all]');
    if (b) { for (const p of PAGES) set(sel, p.id, b.dataset.v); draw(); return; }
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
