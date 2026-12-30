// Zamanlanmış: her gün 21:00 (Türkiye) günün üretim listesini "STOK YÖNETİM SİSTEMİ ANA PANEL" tablosuna yazar;
// Cuma günü haftanın toplamını HAFTALIK VERİ'ye aktarır. Ayrıntılar: api.mjs → runPanelDaily
import { runPanelDaily } from './api.mjs';

export default async () => {
  try {
    console.log('tablo senkron:', JSON.stringify(await runPanelDaily()));
  } catch (e) {
    console.error('tablo senkron hatası:', e.message);
  }
  return new Response('ok');
};

// Cron UTC'dir: 18:00 UTC = 21:00 Türkiye
export const config = { schedule: '0 18 * * *' };
