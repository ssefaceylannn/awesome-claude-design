// Önbellek kırma: index.html'deki /v/dev/ önekini JS ve CSS dosyalarının içerik özetiyle değiştirir.
// Netlify her yayında bunu derleme komutu olarak çalıştırır (node scripts/stamp.mjs). /v/<sürüm>/assets/...
// adresleri netlify.toml'daki yönlendirmeyle /assets/...'e gider; uygulamanın bütün modülleri göreli içe
// aktarıldığı için sürümlü klasörün altında kalır. Böylece kod değişince tarayıcı eski JS'i kullanamaz.
// Derleme çalışmasa da (/v/dev/) site çalışır; yalnızca sürüm değişmez.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLACEHOLDER = '/v/dev/';

async function listFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** public/assets/js ve public/assets/css içeriğinin kısa özeti (dosya adı + içerik; sıra sabit) */
export async function assetVersion(pubDir) {
  const h = createHash('sha256');
  const files = [];
  for (const d of ['assets/js', 'assets/css']) files.push(...(await listFiles(join(pubDir, d))));
  files.sort();
  for (const f of files) {
    h.update(relative(pubDir, f).split(sep).join('/'));
    h.update('\0');
    h.update(await readFile(f));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 12);
}

export function stampHtml(html, version) {
  if (!/^[a-z0-9]+$/i.test(version)) throw new Error(`Geçersiz sürüm: ${version}`);
  return html.split(PLACEHOLDER).join(`/v/${version}/`);
}

/** /v/<sürüm>/assets/... → /assets/... (yerel sunucu için; Netlify'da netlify.toml yönlendirmesi yapar) */
export function stripVersion(pathname) {
  return pathname.replace(/^\/v\/[a-z0-9]+(?=\/)/i, '');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const pub = fileURLToPath(new URL('../public', import.meta.url));
  const version = await assetVersion(pub);
  const file = join(pub, 'index.html');
  const html = await readFile(file, 'utf8');
  if (!html.includes(PLACEHOLDER)) throw new Error(`index.html içinde ${PLACEHOLDER} bulunamadı`);
  await writeFile(file, stampHtml(html, version));
  console.log(`Önbellek sürümü: ${version}`);
}
