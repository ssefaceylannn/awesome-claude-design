// Küçük, bağımlılıksız .xlsx okuyucu (yalnızca okuma): sayfa adları, gizli/görünür durumu ve DOLU hücreler.
// Google'ın dışa aktardığı dosyalarda boş ama biçimli milyonlarca hücre olabiliyor (ör. 75 MB XML);
// bunlar atlanır, tarayıcıya yalnızca değerler gider. Tarihler gün.ay.yıl metni, sayılar sayı olarak döner.
import { inflateRawSync } from 'node:zlib';

/** ZIP içindeki dosyalar → { ad: () => Buffer } (açma işi istendiğinde yapılır) */
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Geçersiz Excel dosyası');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Geçersiz Excel dosyası');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    files[name] = () => {
      const ln = buf.readUInt16LE(off + 26), lx = buf.readUInt16LE(off + 28);
      const data = buf.subarray(off + 30 + ln + lx, off + 30 + ln + lx + csize);
      return method === 0 ? data : inflateRawSync(data);
    };
    p += 46 + nlen + xlen + clen;
  }
  return files;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()]));
const attr = (s, a) => { const m = s.match(new RegExp(`(?:^|\\s)${a}="([^"]*)"`)); return m ? unesc(m[1]) : null; };
const texts = (s) => { let out = ''; const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g; let m; while ((m = re.exec(s))) out += m[1]; return unesc(out); };

/** Sütun harfi → 0 tabanlı sıra (A→0, AA→26) */
function colIndex(ref) {
  let n = 0;
  for (let i = 0; i < ref.length; i++) { const c = ref.charCodeAt(i); if (c < 65 || c > 90) break; n = n * 26 + (c - 64); }
  return n - 1;
}

/** Excel seri tarih → gün.ay.yıl */
function serialToTr(v) {
  const ms = Math.round((v - 25569) * 86400000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
}

/** styles.xml → stil sırası başına "tarih mi" */
function dateStyles(xml) {
  if (!xml) return [];
  const custom = {};
  for (const m of xml.matchAll(/<numFmt\s([^>]*?)\/?>/g)) custom[attr(m[1], 'numFmtId')] = attr(m[1], 'formatCode') || '';
  const isDateFmt = (id) => {
    const n = +id;
    if ((n >= 14 && n <= 22) || (n >= 45 && n <= 47)) return true;
    const code = custom[id];
    if (!code) return false;
    const clean = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
    return /[dy]/i.test(clean) || (/m/i.test(clean) && !/[h:s0#]/i.test(clean));
  };
  const xfs = (xml.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || '';
  return [...xfs.matchAll(/<xf\s([^>]*?)(?:\/>|>)/g)].map((m) => isDateFmt(attr(m[1], 'numFmtId') || '0'));
}

/**
 * xlsx Buffer → [{ name, hidden, rows: [[hücre…]…] }]
 * maxRows/maxCols: sınırsız büyümeye karşı tavan (satır sırası korunur; boş satırlar [] olarak kalır).
 */
export function readXlsx(buf, { maxRows = 50000, maxCols = 40 } = {}) {
  const files = unzip(buf);
  const read = (n) => (files[n] ? files[n]().toString('utf8') : '');
  const wb = read('xl/workbook.xml');
  if (!wb) throw new Error('Geçersiz Excel dosyası');
  const rels = {};
  for (const m of read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s([^>]*?)\/?>/g)) {
    const t = attr(m[1], 'Target') || '';
    rels[attr(m[1], 'Id')] = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
  }
  const shared = [];
  const ss = read('xl/sharedStrings.xml');
  for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(texts(m[1]));
  const isDate = dateStyles(read('xl/styles.xml'));

  const sheets = [];
  for (const m of wb.matchAll(/<sheet\s([^>]*?)\/?>/g)) {
    const name = attr(m[1], 'name') || '';
    const state = attr(m[1], 'state');
    const target = rels[attr(m[1], 'r:id')];
    const sheet = { name, hidden: !!state && state !== 'visible', rows: [] };
    sheets.push(sheet);
    if (!target || !files[target]) continue;
    const xml = files[target]().toString('utf8');
    const rows = sheet.rows;
    const rowRe = /<row\s([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
    let rm, auto = 0;
    while ((rm = rowRe.exec(xml))) {
      const r = +(attr(rm[1], 'r') || auto + 1);
      auto = r;
      if (!rm[2] || r > maxRows) continue;
      const cells = [];
      const cellRe = /<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm, ci = -1;
      while ((cm = cellRe.exec(rm[2]))) {
        const ref = attr(cm[1], 'r');
        ci = ref ? colIndex(ref) : ci + 1;
        if (!cm[2] || ci >= maxCols || ci < 0) continue;
        const t = attr(cm[1], 't');
        let val;
        if (t === 'inlineStr') val = texts(cm[2]);
        else {
          const v = (cm[2].match(/<v>([\s\S]*?)<\/v>/) || [])[1];
          if (v == null) continue;
          if (t === 's') val = shared[+v] ?? '';
          else if (t === 'str' || t === 'e') val = t === 'e' ? '' : unesc(v);
          else if (t === 'b') val = v === '1' ? 'DOĞRU' : 'YANLIŞ';
          else {
            const n = Number(v);
            if (!Number.isFinite(n)) val = unesc(v);
            else val = isDate[+(attr(cm[1], 's') || 0)] ? serialToTr(n) : n;
          }
        }
        if (val === '' || val == null) continue;
        cells[ci] = val;
      }
      if (!cells.length) continue;
      for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = '';
      rows[r - 1] = cells;
    }
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
  }
  return sheets;
}
