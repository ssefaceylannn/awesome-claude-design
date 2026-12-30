// Yeniden gönderim hatırlatması: son kontrolün (etiket kaydı ya da "Kontrol ettim") üzerinden 2 gün geçince
// sağ altta kart, menüde rozet, Genel Bakış'ta uyarı ve izin verildiyse tarayıcı bildirimi. Kayıt herkes için ortak.
import { html, mount, icon, personName, toast, trDateTime } from './ui.js';
import { api, levelOf } from './api.js';

const SNOOZE = 'et-resend-snooze';
const NOTIFIED = 'et-resend-notified';
let st = null; // { lastDone, by, how, every, due }
let card = null;
let navigate = null;
let onBadge = () => {};
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* yok */ } } };

const pad = (x) => String(x).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDaysYmd = (s, k) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + k)); };
/** Ertesi günün başı (yarın siteyi ilk açışta tekrar gösterilsin) */
const tomorrowStart = () => { const d = new Date(); d.setHours(24, 0, 0, 0); return d.getTime(); };

/** "2 gün önce", "5 saat önce" */
export function ago(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const h = Math.floor(Math.max(0, ms) / 3600e3); // cihaz saati birkaç saniye geride olsa da "az önce"

  if (h < 1) return 'az önce';
  if (h < 24) return `${h} saat önce`;
  return `${Math.floor(h / 24)} gün önce`;
}
export const lastText = (s) => (s && s.lastDone ? `${ago(s.lastDone)} (${trDateTime(s.lastDone)}) · ${personName(s.by)}${s.how === 'etiket' ? ' · etiket kaydedildi' : ''}` : 'henüz kayıt yok');

/** Güncel durum (sayfalar kullanır) */
export const resendState = () => st;

export async function refreshResendReminder() {
  if (levelOf('resend') === 'none') return null;
  try {
    const r = await api.get('resend/reminder');
    // Güne göre: son kontrol günü + 2 gün olan sabah, site ilk açıldığında uyarı çıkar (saati beklemez)
    st = { ...r, due: !r.lastDone || ymd(new Date()) >= addDaysYmd(ymd(new Date(r.lastDone)), r.every || 2) };
  } catch { return st; }
  draw();
  return st;
}

export async function markResendDone({ silent = false } = {}) {
  const r = await api.post('resend/done');
  st = { ...r, due: false };
  draw();
  if (!silent) toast('Yeniden gönderim kontrolü kaydedildi; 2 gün sonra tekrar hatırlatılır', 'ok');
  return st;
}

function draw() {
  onBadge(st && st.due ? '!' : 0);
  if (!st || !st.due) document.querySelectorAll('a.callout[href="#/resend"]').forEach((e) => e.remove());
  const snoozed = Date.now() < +(ls.get(SNOOZE) || 0);
  const onResendPage = location.hash.startsWith('#/resend');
  if (!st || !st.due || snoozed || onResendPage) { if (card) { card.remove(); card = null; } return; }
  notifyOnce();
  if (!card) { card = document.createElement('div'); card.className = 'remind'; card.setAttribute('role', 'alert'); stack().appendChild(card); }
  const canNotify = 'Notification' in window && Notification.permission === 'default';
  mount(card, html`
    <button class="remind-x" data-r="later" aria-label="Sonra hatırlat" title="4 saat sonra hatırlat">${icon('x')}</button>
    <div class="remind-h">${icon('refresh')}<b>Yeniden gönderimleri kontrol et</b></div>
    <div class="remind-s">Trendyol panelinde yeniden gönderim talebi var mı? Son kontrol: ${lastText(st)}.</div>
    <div class="remind-b">
      <button class="btn sm primary" data-r="go">${icon('refresh')}Yeniden Gönderim'e git</button>
      <button class="btn sm" data-r="done">${icon('check')}Kontrol ettim</button>
      <button class="btn sm ghost" data-r="tomorrow">Yarın hatırlat</button>
    </div>
    ${canNotify ? html`<a href="#" class="remind-n" data-r="notify">${icon('info')} Site açıkken masaüstü bildirimi de gelsin</a>` : ''}`);
}

function notifyOnce() {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const key = st.lastDone || 'yok';
  if (ls.get(NOTIFIED) === key) return;
  ls.set(NOTIFIED, key);
  try {
    const n = new Notification('Yeniden gönderimleri kontrol et', { body: `Son kontrol: ${lastText(st)}`, tag: 'et-resend' });
    n.onclick = () => { window.focus(); navigate && navigate('resend'); n.close(); };
  } catch { /* bazı tarayıcılarda yalnızca service worker ile */ }
}

/** Sağ alttaki kartların ortak kabı (birden çok hatırlatma üst üste dizilir) */
function stack() {
  let s = document.querySelector('.remind-stack');
  if (!s) { s = document.createElement('div'); s.className = 'remind-stack'; document.body.appendChild(s); }
  return s;
}

/** Uygulama açılışında bir kez çağrılır */
export function startResendReminder({ go, badge }) {
  if (levelOf('resend') === 'none') return;
  navigate = go; onBadge = badge;
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('.remind [data-r]');
    if (!b) return;
    e.preventDefault();
    const a = b.dataset.r;
    if (a === 'go') { go('resend'); return; }
    if (a === 'done') { try { await markResendDone(); } catch (err) { toast(err.message, 'err'); } return; }
    if (a === 'later') ls.set(SNOOZE, String(Date.now() + 4 * 3600e3));
    if (a === 'tomorrow') ls.set(SNOOZE, String(tomorrowStart()));
    if (a === 'notify') { try { await Notification.requestPermission(); } catch { /* yok */ } }
    draw();
  });
  window.addEventListener('hashchange', () => draw());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshResendReminder(); });
  setInterval(refreshResendReminder, 30 * 60e3);
  refreshResendReminder();
}
