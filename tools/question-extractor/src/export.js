// Exports: the ZIP the exam app accepts (questions.csv + pictures), an Excel review workbook, and a save file.
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { S, check, status, sectionOf, pointsOf, fileOf } from './model.js';

const load = url => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('picture')); i.src = url; });
// toDataURL is used instead of toBlob: toBlob waits for the browser to be idle and can take a third of a second per picture
const blobOf = async (c, type, q) => { const s = atob(c.toDataURL(type, q).split(',')[1]), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new Blob([u], { type }); };
// All of a question's pictures become one PNG (the exam app takes one picture per question, at most 2 MB).
export async function figure(q) {
  const ims = []; for (const id of q.figs) { const im = S.imgs[id]; if (im && im.url) ims.push(await load(im.url)); }
  if (!ims.length) return null;
  for (let scale = Math.min(1, 1600 / Math.max(...ims.map(i => i.naturalWidth))); scale > .1; scale *= .75) {
    const w = Math.round(Math.max(...ims.map(i => i.naturalWidth)) * scale), gap = ims.length > 1 ? 12 : 0, h = Math.round(ims.reduce((a, i) => a + i.naturalHeight * scale + gap, -gap));
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    let y = 0; for (const i of ims) { g.drawImage(i, 0, y, i.naturalWidth * scale, i.naturalHeight * scale); y += i.naturalHeight * scale + gap; }
    const b = await blobOf(c, 'image/png'); if (b.size <= 1.9e6) return b;
    const j = await blobOf(c, 'image/jpeg', .85); if (j.size <= 1.9e6) return Object.assign(j, { jpg: true });
  }
  return null;
}
const cell = v => { v = String(v ?? '').replace(/\r?\n/g, ' ').trim(); return /[",\n]/.test(v) || /^\s|\s$/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
export const HEADER = ['section', 'points', 'question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct', 'image', 'outcome', 'explanation', 'practice'];
export async function examZip() {
  const ready = S.qs.filter(q => status(q) === 'ready'), zip = new JSZip(), rows = [HEADER.join(',')]; let n = 0, pics = 0;
  for (const q of ready) {
    n++; let name = ''; const b = await figure(q);
    if (b) { name = `q${String(n).padStart(4, '0')}.${b.jpg ? 'jpg' : 'png'}`; zip.file(name, b); pics++; }
    rows.push([sectionOf(q), pointsOf(q), q.text, ...q.options, 'ABCD'[q.correct[0]], name, '', q.explanation, ''].map(cell).join(','));
  }
  zip.file('questions.csv', '\ufeff' + rows.join('\r\n') + '\r\n');
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), count: ready.length, pics };
}

const WORD = { fix: 'Needs fixing', look: 'Needs checking', ready: 'Ready', out: 'Left out' };
export async function workbook() {
  const wb = new ExcelJS.Workbook(), head = (ws, cols) => { ws.columns = cols.map(([header, width]) => ({ header, width })); const r = ws.getRow(1); r.font = { bold: true, color: { argb: 'FFFFFFFF' } }; r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0C2A4D' } }; ws.views = [{ state: 'frozen', ySplit: 1 }]; ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } }; };
  const wrap = ws => ws.eachRow((r, i) => { if (i > 1) r.alignment = { wrapText: true, vertical: 'top' }; });
  const A = wb.addWorksheet('Question bank'), B = wb.addWorksheet('Needs attention'), C = wb.addWorksheet('Text not used'), D = wb.addWorksheet('Files');
  head(A, [['Status', 15], ['File', 28], ['No. in file', 10], ['Page', 7], ['Section', 18], ['Topic', 24], ['Points', 8], ['Question', 60], ['A', 24], ['B', 24], ['C', 24], ['D', 24], ['More options', 20], ['Answer', 9], ['How the answer was marked', 24], ['Explanation', 40], ['Pictures', 9], ['Checked by a person', 12], ['What to look at', 60]]);
  head(B, [['Status', 15], ['File', 28], ['No. in file', 10], ['Page', 7], ['Question', 60], ['What to look at', 90]]);
  head(C, [['File', 28], ['Page', 7], ['Why it was not used', 30], ['Text', 110]]);
  head(D, [['File', 34], ['Type', 12], ['Section', 18], ['Questions', 11], ['Ready', 9], ['Needs checking', 15], ['Needs fixing', 13], ['Left out', 10], ['Notes', 100]]);
  const safe = v => typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v;
  for (const q of S.qs) {
    const st = status(q), c = check(q), why = [...c.stop, ...(q.checked ? [] : c.look)].join('\n'), f = fileOf(q);
    A.addRow([WORD[st], f.name, q.no, q.page || '', sectionOf(q), q.topic, pointsOf(q), q.text, ...[0, 1, 2, 3].map(i => q.options[i] || ''), q.options.slice(4).join(' | '), q.correct.map(i => 'ABCDEFGH'[i]).join(', '), q.how, q.explanation, q.figs.length || '', q.checked ? 'yes' : '', why].map(safe));
    if (st === 'fix' || st === 'look') B.addRow([WORD[st], f.name, q.no, q.page || '', q.text, why].map(safe));
  }
  for (const f of S.files) {
    for (const u of f.unused) C.addRow([f.name, u.page || '', u.why, u.t].map(safe));
    const qs = S.qs.filter(q => q.file === f.id), n = k => qs.filter(q => status(q) === k).length;
    D.addRow([f.name, f.kind === 'docx' ? 'Word' : f.scanned ? 'PDF (scanned)' : 'PDF', f.section, qs.length, n('ready'), n('look'), n('fix'), n('out'), f.notes.join('\n')]);
  }
  [A, B, C, D].forEach(wrap);
  return new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export function saveFile() {
  return new Blob([JSON.stringify({ app: 'question-extractor', v: 1, nextId: S.nextId, files: S.files.map(f => ({ ...f, doc: null, bytes: f.bytes ? b64(f.bytes) : null })), qs: S.qs, imgs: S.imgs.map(i => ({ ...i, url: '', bytes: i.bytes ? b64(i.bytes) : null })) })], { type: 'application/json' });
}
export function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); }
