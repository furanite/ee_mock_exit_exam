// PDF -> lines. Uses each character's font, size and position, plus the rendered page for colour and pictures.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { BOLD, HILITE, COLOUR, SUBO, SUBC, SUPO, SUPC, imgChar, push, mk, guard } from './text.js';
import { ocrPage } from './ocr.js';

import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
// The PDF reader runs inside this page (no separate worker file), so the tool stays one self-contained file.
globalThis.pdfjsWorker = pdfWorker;
export async function openPdf(bytes) { return pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise; }
export async function renderPage(doc, n, scale = 2) {
  const page = await doc.getPage(n), vp = page.getViewport({ scale }); const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); await page.render({ canvasContext: g, viewport: vp }).promise; return c;
}
export const crop = (c, x, y, w, h) => { const o = document.createElement('canvas'); o.width = Math.max(1, Math.round(w)); o.height = Math.max(1, Math.round(h)); const g = o.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, o.width, o.height); g.drawImage(c, -Math.round(x), -Math.round(y)); return o; };
export const pngBytes = async c => { const s = atob(c.toDataURL('image/png').split(',')[1]), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };

const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const box = (m, x0, y0, x1, y1) => { const p = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]); const X = p.map(q => q[0]), Y = p.map(q => q[1]); return { x0: Math.min(...X), y0: Math.min(...Y), x1: Math.max(...X), y1: Math.max(...Y) }; };
const near = (a, b, d) => a.x0 - d < b.x1 && b.x0 - d < a.x1 && a.y0 - d < b.y1 && b.y0 - d < a.y1;
const uni = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), n: (a.n || 1) + (b.n || 1) });
const areaOf = a => Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);
// strips of one sliced picture share their left and right edges; two separate pictures that only touch stay separate
const samePic = (a, b) => (Math.abs(a.x0 - b.x0) < 1.5 && Math.abs(a.x1 - b.x1) < 1.5) || (Math.abs(a.y0 - b.y0) < 1.5 && Math.abs(a.y1 - b.y1) < 1.5) || areaOf({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) }) > .2 * Math.min(areaOf(a), areaOf(b));
function cluster(rs, d, test = () => true) { let again = true; while (again) { again = false; outer: for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) if (near(rs[i], rs[j], d) && test(rs[i], rs[j])) { rs[i] = uni(rs[i], rs[j]); rs.splice(j, 1); again = true; break outer; } } return rs; }

async function graphics(page, vp) { // where pictures and line drawings sit on the page
  const ops = await page.getOperatorList(), O = pdfjs.OPS; let m = vp.transform.slice(); const stack = [], pics = [], paths = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const f = ops.fnArray[i], a = ops.argsArray[i];
    if (f === O.save) stack.push(m); else if (f === O.restore) m = stack.pop() || m;
    else if (f === O.transform) m = mul(m, a);
    else if (f === O.paintFormXObjectBegin) { stack.push(m); if (a[0]) m = mul(m, a[0]); } else if (f === O.paintFormXObjectEnd) m = stack.pop() || m;
    else if ([O.paintImageXObject, O.paintInlineImageXObject, O.paintImageMaskXObject].includes(f)) pics.push(box(m, 0, 0, 1, 1));
    else if (f === O.constructPath && a[2]) { const k = a[2]; const b = Number.isFinite(k[0]) ? box(m, k[0], k[1], k[2], k[3]) : null; if (b && !(b.x1 - b.x0 > vp.width * .8 && b.y1 - b.y0 > vp.height * .5)) paths.push(b); }
  }
  return { pics, paths };
}

export async function readPdf(bytes, addImage, tell = () => {}) {
  const doc = await openPdf(bytes); const pages = []; const notes = []; let scanned = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    tell(`Reading page ${n} of ${doc.numPages}`);
    const page = await doc.getPage(n), vp = page.getViewport({ scale: 1 });
    const [tc, gfx] = [await page.getTextContent(), await graphics(page, vp)];
    const items = tc.items.filter(i => i.str !== undefined && i.str.length && i.width >= 0);
    const area = gfx.pics.reduce((s, p) => Math.max(s, (p.x1 - p.x0) * (p.y1 - p.y0)), 0) / (vp.width * vp.height);
    const chars = items.reduce((s, i) => s + i.str.trim().length, 0);
    if (chars < 40 ? gfx.pics.length || gfx.paths.length > 40 : area > .8) {
      scanned++; tell(`Page ${n} is a scan. Reading it with text recognition (a few seconds)`);
      const c = await renderPage(doc, n, 200 / 72); pages.push({ n, w: vp.width, lines: await ocrPage(c, n), ocr: true }); continue;
    }
    if (!chars) continue;
    const S = 2.5, cv = await renderPage(doc, n, S), px = cv.getContext('2d', { willReadFrequently: true });
    const look = (x0, y0, x1, y1) => { const X = Math.max(0, Math.floor(x0 * S)), Y = Math.max(0, Math.floor(y0 * S)), w = Math.min(cv.width - X, Math.ceil((x1 - x0) * S)), h = Math.min(cv.height - Y, Math.ceil((y1 - y0) * S)); if (w < 3 || h < 3) return 0; const d = px.getImageData(X, Y, w, h).data; let ink = 0, col = 0, bg = 0, tot = w * h; for (let k = 0; k < d.length; k += 4) { const hi = Math.max(d[k], d[k + 1], d[k + 2]), lo = Math.min(d[k], d[k + 1], d[k + 2]); if (lo < 150) { ink++; if (hi - lo > 90) col++; } if (hi > 200 && hi - lo > 40) bg++; } return (bg / tot > .45 ? HILITE : 0) | (ink > 8 && col / ink > .6 && bg / tot <= .45 ? COLOUR : 0); };
    const fonts = {}; const bold = id => fonts[id] ??= (() => { try { const f = page.commonObjs.get(id); return f && (f.bold || /bold|black|heavy|demi/i.test(f.name || '')) ? 1 : 0; } catch { return 0; } })();
    const it = items.map(i => { const T = i.transform, size = Math.hypot(T[2], T[3]) || i.height, [x, y] = vp.convertToViewportPoint(T[4], T[5]); return { s: i.str, x, y, w: i.width, size, bold: bold(i.fontName) }; }).filter(i => i.s.trim() || i.w > 0);
    const hist = {}; for (const i of it) { const k = Math.round(i.size * 2) / 2; hist[k] = (hist[k] || 0) + i.s.trim().length; }
    const body = +Object.entries(hist).sort((a, b) => b[1] - a[1])[0][0];
    const main = it.filter(i => i.size >= body * .82 && i.s.trim()), small = it.filter(i => i.size < body * .82 && i.s.trim());
    // two columns: a vertical gap near the middle that almost no line crosses
    let gut = 0; { const W = vp.width; let best = null; for (let x = W * .38; x < W * .62; x += 3) { const cross = main.filter(i => i.x < x - 4 && i.x + i.w > x + 4).length; const l = main.filter(i => i.x + i.w <= x + 4).length, r = main.filter(i => i.x >= x - 4).length; if (cross <= main.length * .03 && Math.min(l, r) > main.length * .25 && (!best || cross < best[1])) best = [x, cross]; } if (best) { const R = main.filter(i => i.x >= best[0] - 4); const starts = {}; for (const i of R) { const k = Math.round(i.x / 4); starts[k] = (starts[k] || 0) + 1; } if (Math.max(...Object.values(starts)) >= 8 && R.reduce((s, i) => s + i.w, 0) / R.length > W * .08) gut = best[0]; } }
    const colOf = x => gut && x >= gut - 4 ? 1 : 0;
    const rows = [];
    for (const i of main.sort((a, b) => a.y - b.y || a.x - b.x)) { const c = colOf(i.x), r = rows.find(r => r.c === c && Math.abs(r.y - i.y) < body * .35); if (r) r.i.push(i); else rows.push({ c, y: i.y, size: i.size, i: [i] }); }
    for (const i of small) {
      const c = colOf(i.x); const r = rows.filter(r => r.c === c && r.i.some(k => Math.abs(k.x + k.w - i.x) < body * .7 || Math.abs(i.x + i.w - k.x) < body * .7 || (i.x > k.x && i.x < k.x + k.w))).sort((a, b) => Math.abs(a.y - body * .25 - i.y + i.size * .3) - Math.abs(b.y - body * .25 - i.y + i.size * .3))[0];
      const d = r ? i.y - r.y : 99;
      if (r && d > -body * .9 && d < body * .6) { i.k = d > body * .06 ? 'sub' : d < -body * .12 ? 'sup' : ''; r.i.push(i); } else { const q = rows.find(r => r.c === c && r.tiny && Math.abs(r.y - i.y) < 3); if (q) q.i.push(i); else rows.push({ c, y: i.y, size: i.size, tiny: true, i: [i] }); }
    }
    let lines = rows.map(r => {
      const l = mk('', 0, { page: n, para: true }); let end = null, prevK = ''; r.i.sort((a, b) => a.x - b.x);
      for (const i of r.i) {
        const bits = (i.bold ? BOLD : 0) | look(i.x, i.y - i.size * .8, i.x + i.w, i.y + i.size * .2);
        const gap = end === null ? 0 : i.x - end; const sp = gap > body * 1.6 ? '   ' : gap > body * .16 && !/\s$/.test(l.t) && !/^\s/.test(i.s) ? ' ' : '';
        if (sp && !(i.k && i.k === prevK)) push(l, sp, bits);
        push(l, i.k === 'sub' ? SUBO + (sp && prevK ? ' ' : '') + guard(i.s) + SUBC : i.k === 'sup' ? SUPO + guard(i.s) + SUPC : guard(i.s.normalize('NFKC') === i.s ? i.s : i.s.replace(/[\uFB00-\uFB06]/g, c => c.normalize('NFKC'))), bits);
        end = i.x + i.w; prevK = i.k || '';
      }
      return Object.assign(l, { c: r.c, y: r.y, top: r.y - r.size, x0: Math.min(...r.i.map(i => i.x)), x1: Math.max(...r.i.map(i => i.x + i.w)), size: r.size });
    });
    // pictures and drawings
    let figs = cluster(gfx.pics.filter(p => p.x1 - p.x0 > 6 && p.y1 - p.y0 > 6), 1, samePic).map(p => ({ ...p, pic: true }));
    const wordy = p => lines.filter(l => l.x0 > p.x0 - 3 && l.x1 < p.x1 + 3 && l.y < p.y1 + 2 && l.top > p.y0 - 4).reduce((a, l) => a + (l.x1 - l.x0) * l.size * 1.2, 0) > areaOf(p) * .3;
    const vec = cluster(gfx.paths.filter(p => p.x1 - p.x0 < vp.width * .8), 9).filter(p => p.n >= 6 && p.x1 - p.x0 > 45 && p.y1 - p.y0 > 35 && !wordy(p));   // boxes drawn behind text are not figures
    figs = [...figs, ...vec.filter(v => !figs.some(f => near(f, v, 2)))];
    const BARE = /^\s*\(?[A-Ha-h]\s?[).]\s*(\(\s*(the\s+)?correct(\s+answer)?\s*\))?\s*$/i;
    const blank = c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let ink = 0; for (let k = 0; k < d.length; k += 16) if (d[k] + d[k + 1] + d[k + 2] < 660) ink++; return ink < d.length / 16 * .002; };
    const put = (host, id) => { const k = /[).]\s*/.exec(host.t), at = k.index + k[0].length; host.t = host.t.slice(0, at) + ' ' + imgChar(id) + ' ' + host.t.slice(at); host.f.splice(at, 0, 0, 0, 0); };
    for (const f of figs) {
      const col = colOf(f.x0), mid = (f.y0 + f.y1) / 2, cy = l => (l.y + l.top) / 2 + l.size * .15;
      const labels = lines.filter(l => l.c === col && BARE.test(l.t) && cy(l) > f.y0 - 2 && cy(l) < f.y1 + 2 && l.x0 < f.x1).sort((a, b) => a.y - b.y);
      const inside = lines.filter(l => !labels.includes(l) && l.x0 > f.x0 - 3 && l.x1 < f.x1 + 3 && l.y < f.y1 + 2 && l.top > f.y0 - 4);
      for (const l of inside) if (labels.length && /^\W*(the\s+)?correct(\s+answer)?\W*$/i.test(l.t)) { const host = labels.reduce((a, b) => Math.abs(cy(b) - cy(l)) < Math.abs(cy(a) - cy(l)) ? b : a); push(host, ' (correct answer)', 0); }
      if (f.y1 - f.y0 > 30) lines = lines.filter(l => !inside.includes(l) || /^\s*(Q?\d+[.)]|\(?[a-f][).])\s+\S{3}/i.test(l.t));
      const grab = async (x0, y0, x1, y1) => { const pad = 2, c = crop(cv, (x0 - pad) * S, (y0 - pad) * S, (x1 - x0 + 2 * pad) * S, (y1 - y0 + 2 * pad) * S); return blank(c) ? -1 : addImage(await pngBytes(c), { name: `page ${n}`, w: x1 - x0, h: y1 - y0 }); };
      if (labels.length >= 2) { // one picture that holds several options: cut it into one strip per option
        for (let k = 0; k < labels.length; k++) {
          const y0 = k ? (cy(labels[k - 1]) + cy(labels[k])) / 2 : Math.min(f.y0, labels[0].top), y1 = k < labels.length - 1 ? (cy(labels[k]) + cy(labels[k + 1])) / 2 : f.y1;
          const id = await grab(Math.max(f.x0, labels[k].x0 + labels[k].size * 1.6), y0, f.x1, y1); if (id >= 0) put(labels[k], id);
        }
        continue;
      }
      const id = await grab(f.x0, f.y0, f.x1, f.y1); if (id < 0) continue;
      if (labels.length === 1 && Math.abs(cy(labels[0]) - mid) < Math.max(12, (f.y1 - f.y0) / 2)) put(labels[0], id);
      else {
        const inl = f.y1 - f.y0 < body * 1.8 && lines.find(l => col === l.c && !l.pic && l.top < mid && l.y + 2 > mid && l.x0 < f.x0);
        if (inl) { const at = [...inl.t].length && f.x0 > inl.x1 - 2 ? inl.t.length : Math.max(0, Math.round(inl.t.length * (f.x0 - inl.x0) / Math.max(1, inl.x1 - inl.x0))); const cutAt = inl.t.indexOf(' ', at) < 0 ? inl.t.length : inl.t.indexOf(' ', at); inl.t = inl.t.slice(0, cutAt) + ' ' + imgChar(id) + inl.t.slice(cutAt); inl.f.splice(cutAt, 0, 0, 0); }
        else if (f.y1 - f.y0 > 9 && f.x1 - f.x0 > 14) lines.push({ ...mk(imgChar(id)), page: n, para: true, c: col, y: mid, top: f.y0, x0: f.x0, x1: f.x0, size: body, pic: true });
      }
    }
    lines.sort((a, b) => a.c - b.c || a.y - b.y || a.x0 - b.x0);
    for (const c of [0, 1]) { const ls = lines.filter(l => l.c === c && !l.pic); if (!ls.length) continue; const xs = ls.map(l => l.x1).sort((a, b) => a - b), right = xs[Math.floor(xs.length * .97)], left = Math.min(...ls.map(l => l.x0)); let p = null; for (const l of ls) { l.full = l.x1 > left + (right - left) * .7; l.gap = p ? l.y - p.y > Math.max(l.size, p.size) * 2.1 : false; p = l; } }
    pages.push({ n, w: vp.width, h: vp.height, lines });
  }
  // running headers, footers and page numbers (a repeated "Answer: C" at the top of several pages is content, not a header)
  const seen = {}, dropped = []; const key = (p, l) => l.t.trim().replace(/\d+/g, '#') + '@' + Math.round((l.y || 0) / 6);
  for (const p of pages) if (!p.ocr) for (const l of p.lines) if (!l.pic && (l.y < p.h * .1 || l.y > p.h * .9)) (seen[key(p, l)] ||= new Set()).add(p.n);
  for (const p of pages) if (!p.ocr) p.lines = p.lines.filter(l => { if (l.pic) return true; const edge = l.y < p.h * .1 || l.y > p.h * .9; const drop = edge && (/^\W*(page)?\s*\d+(\s*(of|\/)\s*\d+)?\W*$/i.test(l.t) || (seen[key(p, l)]?.size >= Math.max(3, pages.length * .5) && !/^\W*(answer|ans|key|correct|explanation|note|Q?\d+\s*[.)]|\(?[A-Ha-h]\s?[).])/i.test(l.t.trim()))); if (drop) dropped.push({ t: l.t.trim(), page: p.n, why: 'page header or footer' }); return !drop; });
  if (scanned) notes.push(`${scanned} of ${doc.numPages} pages are scans. Text recognition is only a first draft, mainly for symbols and fractions, so every question from them must be compared with the page.`);
  // a line that is not indented like a wrapped line still counts as a new paragraph for headings
  return { lines: pages.flatMap(p => p.lines), notes, dropped, kind: 'pdf', pages: doc.numPages, scanned, doc, ocrPages: pages.filter(p => p.ocr).map(p => p.n) };
}
