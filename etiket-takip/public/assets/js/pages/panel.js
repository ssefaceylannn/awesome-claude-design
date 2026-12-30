// Tablo Senkron: üretim listesini "STOK YÖNETİM SİSTEMİ ANA PANEL" Google tablosuna yazar (her gün 21:00 otomatik),
// elle gün/hafta seçerek gönderme, tablodaki sayıları görme ve kurulum. Tabloya yazma işini tablonun içindeki
// Apps Script yapar (site yalnızca o betiğe veri gönderir).
import { html, mount, icon, n, toast, busy, trDate, trDateTime, personName, confirmDialog, emptyState, addDays, today } from '../core/ui.js';
import { api, state } from '../core/api.js';
import { refreshPanelReminder } from '../core/reminder.js';

const DAYS = ['Cumartesi', 'Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma'];
const SEND_DAYS = ['Cumartesi', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma']; // Pazar, Pazartesi ile gider
const dowIdx = (ymd) => (new Date(ymd + 'T12:00:00').getDay() + 1) % 7;
const weekStartOf = (ymd) => addDays(ymd, -dowIdx(ymd));

export default async function panelPage(ctx) {
  const owner = !!(state.me && state.me.owner);
  let status = null, sheet = null, preview = null;
  let week = weekStartOf(today());
  let day = DAYS[dowIdx(today())] === 'Pazar' ? 'Pazartesi' : DAYS[dowIdx(today())];
  let tab = 'sync', q = '';

  ctx.setSub('Üretim listesi → STOK YÖNETİM SİSTEMİ ANA PANEL (her gün 21:00 otomatik)');
  mount(ctx.el, html`<div class="stack">
    <div id="state"></div>
    <div class="card">
      <div class="tabs"><button data-t="sync">${icon('upload')} Elle gönder</button><button data-t="sheet">${icon('sheet')} Tablodaki sayılar</button><button data-t="log">${icon('history')} Geçmiş</button>${owner ? html`<button data-t="setup">${icon('settings')} Kurulum</button>` : ''}</div>
      <div id="tabBody"></div>
    </div>
  </div>`);
  const $ = (s) => ctx.el.querySelector(s);
  ctx.el.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (!b) return; tab = b.dataset.t; drawTab(); });

  async function loadStatus() {
    try { status = await api.get('panel/status'); } catch (e) { mount($('#state'), html`<div class="callout err">${icon('alert')}<div class="c">${e.message}</div></div>`); return; }
    drawState();
  }

  // ---------------------------------------------------------------- bu haftanın durumu
  function drawState() {
    const s = status;
    if (!s.configured) {
      mount($('#state'), html`<div class="callout warn">${icon('alert')}<div class="c"><b>Tablo bağlantısı kurulmadı</b>${owner ? 'Kurulum sekmesindeki adımları izleyin (tabloya bir kez Apps Script eklenir).' : 'Site sahibinin Kurulum sekmesinden bağlantıyı kurması gerekiyor.'}</div></div>`);
      return;
    }
    const ws = s.weekStart;
    const logs = s.log || [];
    const lastFor = (d) => logs.find((l) => l.weekStart === ws && (l.kind === 'day' || l.kind === 'day+week') && l.day === d);
    const weekLog = logs.find((l) => l.weekStart === ws && l.kind === 'week' && l.ok);
    const lastErr = logs.find((l) => !l.ok);
    const chips = SEND_DAYS.map((d, i) => {
      const date = d === 'Pazartesi' ? addDays(ws, 2) : addDays(ws, DAYS.indexOf(d));
      const l = lastFor(d);
      const cls = l ? (l.ok ? 'ok' : 'err') : date < s.today ? 'warn' : '';
      const txt = l ? (l.ok ? `${trDateTime(l.at).slice(11)} ✓` : 'hata') : date < s.today ? 'gönderilmedi' : date === s.today ? 'bugün 21:00' : 'bekliyor';
      return html`<span class="badge ${cls}" title="${l && !l.ok ? l.error : ''}">${d === 'Pazartesi' ? 'Pzt (+Pazar)' : d.slice(0, 3)} ${trDate(date).slice(0, 5)} · ${txt}</span>`;
    });
    mount($('#state'), html`<div class="card"><div class="card-b stack" style="gap:10px">
      <div class="row wrap" style="gap:8px"><b>Bu hafta · ${trDate(ws)} – ${trDate(addDays(ws, 6))}</b>${s.sheetUrl ? html`<a class="small" href="${s.sheetUrl}" target="_blank" rel="noopener noreferrer">${icon('sheet')} Tabloyu aç</a>` : ''}</div>
      <div class="row wrap" style="gap:6px">${chips}<span class="badge ${weekLog ? 'ok' : ''}">Haftalık toplam · ${weekLog ? `${weekLog.week}. haftaya aktarıldı` : 'Cuma 21:00'}</span></div>
      ${lastErr && (!weekLog || lastErr.at > weekLog.at) && logs[0] === lastErr ? html`<div class="callout err" style="margin:0">${icon('alert')}<div class="c"><b>Son gönderim başarısız (${trDateTime(lastErr.at)})</b>${lastErr.error}</div></div>` : ''}
    </div></div>`);
  }

  // ---------------------------------------------------------------- sekmeler
  function drawTab() {
    ctx.el.querySelectorAll('[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    if (tab === 'sync') return drawSync();
    if (tab === 'sheet') return drawSheet();
    if (tab === 'log') return drawLog();
    if (tab === 'setup') return drawSetup();
  }

  function weekOptions() {
    const cur = weekStartOf(today());
    return Array.from({ length: 10 }, (_, i) => addDays(cur, -7 * i));
  }
  async function drawSync() {
    mount($('#tabBody'), html`<div class="card-b stack">
      <div class="row wrap" style="gap:10px">
        <label class="f">Hafta<select class="input" id="wk">${weekOptions().map((w) => html`<option value="${w}" ${w === week ? 'selected' : ''}>${trDate(w)} – ${trDate(addDays(w, 6))}${w === weekStartOf(today()) ? ' (bu hafta)' : ''}</option>`)}</select></label>
        <label class="f">Gün<select class="input" id="dy">${SEND_DAYS.map((d) => html`<option value="${d}" ${d === day ? 'selected' : ''}>${d === 'Pazartesi' ? 'Pazartesi (Pazar + Pazartesi siparişleri)' : d}</option>`)}</select></label>
      </div>
      <div id="pv">${emptyState('sheet', 'Hesaplanıyor…', '')}</div>
    </div>`);
    $('#wk').addEventListener('change', (e) => { week = e.target.value; loadPreview(); });
    $('#dy').addEventListener('change', (e) => { day = e.target.value; loadPreview(); });
    loadPreview();
  }
  async function loadPreview() {
    const box = $('#pv');
    mount(box, html`<div class="loading"><div class="spin"></div><span>Hesaplanıyor…</span></div>`);
    try {
      preview = await api.get(`panel/preview?week=${week}&day=${encodeURIComponent(day)}`);
      if (!sheet && status && status.configured) { try { sheet = await api.get('panel/read'); } catch { sheet = null; } }
    } catch (e) { return mount(box, html`<div class="callout err">${icon('alert')}<div class="c">${e.message}</div></div>`); }
    const col = day;
    const sameWeek = sheet && sheet.range && sheet.range.startsWith(trDate(week));
    const rows = preview.rows.filter((r) => r.qty || (sheet && sheet.daily[r.sku] && Number(sheet.daily[r.sku][col === 'Pazartesi' ? 'Pazartesi (ham)' : col])));
    const inSheet = (sku) => !sheet || sheet.skus.includes(sku);
    const missing = preview.rows.filter((r) => r.qty && !inSheet(r.sku));
    const total = preview.rows.reduce((a, r) => a + r.qty, 0);
    mount(box, html`<div class="stack">
      <div class="muted small">${preview.dates.map((d) => trDate(d, true)).join(' + ')} · ${n(preview.orders)} sipariş · ${n(total)} ürün (etiket + kampanya) · tabloda <b>${col === 'Pazartesi' ? `${sheet ? sheet.mondayColumn : 'AC'} sütununa (Pazar/Pazartesi formülü ikiye böler)` : `${col} sütununa`}</b> yazılır${col === 'Cumartesi' ? '; Cumartesi yeni hafta başlatır: önceki haftanın gün sütunları temizlenir' : ''}.</div>
      ${sheet && !sameWeek ? html`<div class="callout info" style="margin:0">${icon('info')}<div class="c">Tabloda şu an <b>${sheet.range || '—'}</b> haftası var.${col !== 'Cumartesi' ? ' Bu haftaya başka hafta günü yazılırsa haftalar karışır; önce o haftanın Cumartesi gününü gönderin.' : ''}</div></div>` : ''}
      ${missing.length ? html`<div class="callout warn" style="margin:0">${icon('alert')}<div class="c"><b>${missing.length} ürünün SKU'su tabloda yok</b>${missing.slice(0, 6).map((r) => `${r.name} (${r.sku})`).join(' · ')}${missing.length > 6 ? ' …' : ''} — Ürünler sayfasında SKU'yu tablodakiyle aynı yazın.</div></div>` : ''}
      ${preview.noSku.length ? html`<div class="callout warn" style="margin:0">${icon('alert')}<div class="c"><b>${preview.noSku.length} ürünün SKU'su yok, gönderilmez</b>${preview.noSku.slice(0, 6).map((r) => `${r.name} (${n(r.qty)})`).join(' · ')}</div></div>` : ''}
      <div class="row wrap" style="gap:8px">
        <button class="btn primary" id="send" ${status && status.configured ? '' : 'disabled'}>${icon('upload')}${col} gününü tabloya yaz</button>
        <button class="btn" id="sendWeek" ${status && status.configured ? '' : 'disabled'}>${icon('sheet')}Haftalık toplamı aktar${sheet ? ` (→ ${sheet.next.week}. hafta)` : ''}</button>
        <span class="muted xs">Otomatik: her gün 21:00 · Cuma 21:00'de haftalık toplam da aktarılır.</span>
      </div>
      <div class="tw"><table class="t"><thead><tr><th>Ürün</th><th>SKU</th><th class="num">Site (gönderilecek)</th><th class="num">Tabloda şu an</th><th class="num">Fark</th></tr></thead><tbody>
        ${rows.length ? rows.map((r) => {
          const cur = sheet && sheet.daily[r.sku] ? Number(sheet.daily[r.sku][col === 'Pazartesi' ? 'Pazartesi (ham)' : col]) || 0 : null;
          const d = cur == null ? null : r.qty - cur;
          return html`<tr><td><b>${r.name}</b></td><td class="small muted">${r.sku}${inSheet(r.sku) ? '' : html` <span class="badge warn">tabloda yok</span>`}</td><td class="num big">${n(r.qty)}</td><td class="num">${cur == null ? '—' : n(cur)}</td><td class="num">${d == null || !d ? html`<span class="muted">·</span>` : html`<b style="color:${d > 0 ? 'var(--ok)' : 'var(--danger)'}">${d > 0 ? '+' : ''}${n(d)}</b>`}</td></tr>`;
        }) : html`<tr><td colspan="5">${emptyState('sheet', 'Bu gün için sipariş yok', 'Gönderilirse bu gün sütunu 0 olur.')}</td></tr>`}
      </tbody></table></div>
    </div>`);
    $('#send').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!(await confirmDialog(`${trDate(week)} haftasının ${col} sütunu bu değerlerle değiştirilsin mi?${col === 'Cumartesi' ? ' Cumartesi yeni hafta başlatır: tablodaki önceki haftanın gün sütunları temizlenir.' : ''}`, { title: 'Tabloya yaz', ok: 'Yaz' }))) return;
      busy(btn, true, 'Yazılıyor…');
      try {
        const r = await api.post('panel/sync', { week, day: col });
        toast(`${col}: ${n(r.written)} ürün tabloya yazıldı${r.notInSheet && r.notInSheet.length ? ` · ${r.notInSheet.length} SKU tabloda yok` : ''}`, 'ok');
        sheet = null; await loadStatus(); loadPreview();
      } catch (err) { toast(err.message, 'err'); busy($('#send'), false); }
    });
    $('#sendWeek').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!(await confirmDialog(`GÜNLÜK VERİ'deki TOPLAM sütunu HAFTALIK VERİ'de ${sheet ? sheet.next.week + '. haftaya' : 'sıradaki haftaya'} yazılsın mı?`, { title: 'Haftalık toplamı aktar', ok: 'Aktar' }))) return;
      busy(btn, true, 'Aktarılıyor…');
      try {
        const r = await api.post('panel/week', { week });
        toast(`Haftalık toplam ${r.week}. haftaya aktarıldı (başlık ${r.red ? 'kırmızı' : 'siyah'})`, 'ok');
        sheet = null; await loadStatus(); refreshPanelReminder(); loadPreview();
      } catch (err) { toast(err.message, 'err'); busy($('#sendWeek'), false); }
    });
  }

  async function drawSheet() {
    mount($('#tabBody'), html`<div class="card-b"><div class="loading"><div class="spin"></div><span>Tablo okunuyor…</span></div></div>`);
    try { sheet = await api.get('panel/read'); } catch (e) { return mount($('#tabBody'), html`<div class="card-b"><div class="callout err">${icon('alert')}<div class="c">${e.message}</div></div></div>`); }
    renderSheet();
  }
  function renderSheet() {
    const s = sheet;
    const ql = q.toLocaleLowerCase('tr-TR');
    const skus = s.skus.filter((k) => !ql || (k + ' ' + (s.names[k] || '')).toLocaleLowerCase('tr-TR').includes(ql));
    mount($('#tabBody'), html`<div class="card-b stack">
      <div class="row wrap" style="gap:10px"><b>${s.title}</b><span class="muted small">GÜNLÜK VERİ · ${s.range || 'tarih yok'} · sıradaki haftalık aktarım: <b>${s.next.week}. hafta</b> (${s.next.red ? 'kırmızı' : 'siyah'} tur)</span><span class="spacer"></span>
        <div class="search" style="width:220px">${icon('search')}<input class="input sm" id="sq" placeholder="Ürün / SKU ara…" value="${q}"></div><button class="btn sm" id="reread">${icon('refresh')}Yenile</button></div>
      <div class="tw" style="max-height:60vh"><table class="t"><thead><tr><th>Ürün</th>${DAYS.map((d) => html`<th class="num">${d.slice(0, 3)}</th>`)}<th class="num">TOPLAM</th>${s.weeks.map((w) => html`<th class="num" style="${w.red ? 'color:var(--danger)' : ''}" title="${w.red ? 'kırmızı' : 'siyah'}">${w.n}. H</th>`)}</tr></thead><tbody>
        ${skus.map((k) => { const d = s.daily[k] || {}; const w = s.weekly[k] || []; return html`<tr><td><b>${s.names[k] || k}</b><div class="muted xs">${k}</div></td>${DAYS.map((x) => html`<td class="num">${d[x] === '' || d[x] == null ? html`<span class="muted">·</span>` : n(d[x])}</td>`)}<td class="num big">${n(d.TOPLAM)}</td>${w.map((v) => html`<td class="num small">${v === '' || v == null ? html`<span class="muted">·</span>` : n(v)}</td>`)}</tr>`; })}
      </tbody></table></div>
      <div class="muted xs">Hafta başlığı kırmızıysa o hafta bu turda yazıldı; sıradaki aktarım rengi 1. haftadan farklı olan ilk haftaya yapılır.</div>
    </div>`);
    $('#sq').addEventListener('input', (e) => { q = e.target.value; const pos = e.target.selectionStart; renderSheet(); const i = $('#sq'); i.focus(); i.setSelectionRange(pos, pos); });
    $('#reread').addEventListener('click', drawSheet);
  }

  function drawLog() {
    const logs = (status && status.log) || [];
    mount($('#tabBody'), html`<div class="tw"><table class="t"><thead><tr><th>Zaman</th><th>İşlem</th><th>Kim</th><th>Sonuç</th></tr></thead><tbody>
      ${logs.length ? logs.map((l) => html`<tr><td class="nowrap small">${trDateTime(l.at)}</td><td class="small">${l.kind === 'week' ? `Haftalık toplam (${trDate(l.weekStart)} haftası)` : `${l.day} (${trDate(l.weekStart)} haftası)`}</td><td class="small">${l.by === 'otomatik' ? 'otomatik 21:00' : personName(l.by)}</td>
        <td class="small">${l.ok ? html`<span class="badge ok">${l.kind === 'week' ? `${l.week}. hafta · ${l.red ? 'kırmızı' : 'siyah'}` : `${n(l.written)} ürün · ${n(l.total)} adet`}</span>${l.notInSheet && l.notInSheet.length ? html` <span class="badge warn" title="${l.notInSheet.join(', ')}">${l.notInSheet.length} SKU tabloda yok</span>` : ''}` : html`<span class="badge err">hata</span> ${l.error}`}</td></tr>`)
        : html`<tr><td colspan="4">${emptyState('history', 'Henüz gönderim yok', '')}</td></tr>`}
    </tbody></table></div>`);
  }

  async function drawSetup() {
    let s;
    try { s = await api.get('panel/setup'); } catch (e) { return mount($('#tabBody'), html`<div class="card-b"><div class="callout err">${icon('alert')}<div class="c">${e.message}</div></div></div>`); }
    mount($('#tabBody'), html`<div class="card-b stack">
      <ol class="small" style="margin:0;padding-left:18px;display:grid;gap:6px">
        <li>Tabloyu, <b>düzenleme yetkisi olan</b> hesapla açın → <b>Uzantılar → Apps Script</b>. <a href="/assets/apps-script/uretim-paneli.gs" download>Betiği indirin</a> ya da aşağıdan kopyalayıp yapıştırın, kaydedin.</li>
        <li><b>Proje Ayarları → Komut dosyası özellikleri</b>: ad <code>ETIKET_SECRET</code>, değer aşağıdaki gizli anahtar.</li>
        <li><b>Dağıt → Yeni dağıtım → Web uygulaması</b> · Yürüten: <b>Ben</b> · Erişim: <b>Herkes</b> → Dağıt, izinleri onaylayın.</li>
        <li>Çıkan web uygulaması adresini aşağıya yapıştırıp kaydedin, sonra <b>Bağlantıyı dene</b>.</li>
      </ol>
      <label class="f">Gizli anahtar <span class="hint">Apps Script'e ETIKET_SECRET olarak girin; başkasıyla paylaşmayın</span><div class="row" style="gap:6px"><input class="input" id="sec" value="${s.secret}" readonly style="font-family:monospace"><button class="btn" id="copySec">${icon('copy')}Kopyala</button></div></label>
      <label class="f">Apps Script web uygulaması adresi<input class="input" id="url" value="${s.url}" placeholder="https://script.google.com/macros/s/…/exec"></label>
      <label class="f">Tablonun bağlantısı <span class="hint">“Tabloyu aç” ve hatırlatmalar için</span><input class="input" id="surl" value="${s.sheetUrl}" placeholder="https://docs.google.com/spreadsheets/d/…"></label>
      <div class="row" style="gap:8px"><button class="btn primary" id="save">${icon('check')}Kaydet</button><button class="btn" id="ping">${icon('refresh')}Bağlantıyı dene</button></div>
      <details><summary class="small" style="cursor:pointer">Apps Script kodunu göster</summary><pre id="code" class="small" style="max-height:320px;overflow:auto;background:var(--surface-2);padding:10px;border-radius:8px;white-space:pre"></pre></details>
    </div>`);
    fetch('/assets/apps-script/uretim-paneli.gs').then((r) => r.text()).then((t) => { $('#code').textContent = t; }).catch(() => {});
    $('#copySec').addEventListener('click', async () => { try { await navigator.clipboard.writeText(s.secret); toast('Kopyalandı', 'ok'); } catch { $('#sec').select(); } });
    $('#save').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      busy(btn, true, 'Kaydediliyor…');
      try { await api.put('panel/setup', { url: $('#url').value.trim(), sheetUrl: $('#surl').value.trim() }); toast('Kaydedildi', 'ok'); await loadStatus(); } catch (err) { toast(err.message, 'err'); }
      busy($('#save'), false);
    });
    $('#ping').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      busy(btn, true, 'Deneniyor…');
      try { const r = await api.post('panel/ping'); toast(`Bağlantı tamam: ${r.title}`, 'ok'); } catch (err) { toast(err.message, 'err'); }
      busy($('#ping'), false);
    });
  }

  await loadStatus();
  drawTab();
}
