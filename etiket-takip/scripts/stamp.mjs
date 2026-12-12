// Netlify derlemesinde çalışır: HTML'deki ?v=… sürüm parametrelerini bu yayının commit kimliğiyle değiştirir.
// Böylece her yayında app.css / theme.js / app.js / login.js (ve app.js üzerinden sayfa modülleri) yeni adresten
// istenir; tarayıcı önbelleğindeki eski kod yüklenmez. Yerelde çalıştırılmasına gerek yok (?v=dev kalır).
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const pub = fileURLToPath(new URL('../public/', import.meta.url));
const raw = process.env.COMMIT_REF || process.env.DEPLOY_ID || String(Date.now());
const v = raw.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || String(Date.now());

for (const f of ['index.html', 'login.html']) {
  const path = pub + f;
  const before = await readFile(path, 'utf8');
  const after = before.replace(/(\/assets\/(?:css|js)\/[\w./-]+\.(?:css|js))\?v=[\w-]*/g, `$1?v=${v}`);
  const n = (after.match(new RegExp(`\\?v=${v}`, 'g')) || []).length;
  if (!n) throw new Error(`${f}: sürüm parametresi bulunamadı`);
  await writeFile(path, after);
  console.log(`${f}: ${n} dosya ?v=${v}`);
}
