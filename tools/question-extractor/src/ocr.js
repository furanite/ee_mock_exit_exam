// Scanned pages: text recognition that runs inside the browser. Always treated as a draft.
import { createWorker } from 'tesseract.js';
import { mk, guard } from './text.js';
let worker = null;
const b64 = id => Uint8Array.from(atob(document.getElementById(id).textContent.trim()), c => c.charCodeAt(0));
// Offline copy: the engine and its English data are embedded in the page. Hosted copy: they are separate files beside the page,
// fetched from the same site only when a scanned page turns up.
async function start() {
  const here = document.getElementById('ocr-worker');
  const data = here ? b64('ocr-lang') : new Uint8Array(await (await fetch(new URL('ocr/eng.dat', location.href))).arrayBuffer());
  const workerPath = here ? URL.createObjectURL(new Blob([b64('ocr-worker')], { type: 'text/javascript' })) : new URL('ocr/worker.js', location.href).href;
  return createWorker([{ code: 'eng', data }], 1, { workerPath, corePath: 'embedded.js', workerBlobURL: false, cacheMethod: 'none', gzip: true, legacyCore: false, legacyLang: false });
}
// "(a" is often read as @, "(c" as © and so on. When a line holds a run of such marks, put the letters back in order.
export function fixLabels(t, expect) {
  const re = /(^|\s)(?:\(\s?([a-fA-F@©®0Ooe])\s?[)y]|\(([@©®])\s?|([@©®])\s?|\(([a-f])(?=\s)|\((?=mb\)))/g;
  let n = expect, hits = 0;
  const s = t.replace(re, (m, sp, a, b, c, d) => { const g = a || b || c || d || ''; const i = 'abcdef'.indexOf(g.toLowerCase()); if (i > n) n = i; else if (i === 0 && n > 1) n = 0; hits++; const o = `${sp}(${'abcdefgh'[Math.min(n, 7)]}) `; n++; return o; });
  return [s, hits ? n : expect];
}
// Find a white gutter between two columns, so each column can be read on its own (figures beside the text confuse the engine otherwise).
function gutter(canvas) {
  const w = 400, h = Math.round(canvas.height * w / canvas.width), c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(canvas, 0, 0, w, h); const d = g.getImageData(0, 0, w, h).data;
  const ink = new Array(w).fill(0); let total = 0;
  for (let y = Math.round(h * .08); y < h * .95; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (d[i] + d[i + 1] + d[i + 2] < 400) { ink[x]++; total++; } }
  let best = null;
  for (let x = Math.round(w * .3); x < w * .7; x++) { if (ink[x] > h * .012) continue; let e = x; while (e < w * .7 && ink[e] <= h * .012) e++; if (!best || e - x > best[1] - best[0]) best = [x, e]; x = e; }
  if (!best || best[1] - best[0] < 4) return 0;
  const mid = (best[0] + best[1]) / 2, left = ink.slice(0, best[0]).reduce((a, b) => a + b, 0);
  return left > total * .2 && left < total * .8 ? Math.round(mid * canvas.width / w) : 0;
}
const part = (canvas, x, w) => { const c = document.createElement('canvas'); c.width = w; c.height = canvas.height; c.getContext('2d').drawImage(canvas, -x, 0); return c; };
export async function ocrPage(canvas, page) {
  worker ||= start(); const w = await worker; const W = canvas.width, gx = gutter(canvas);
  let ls = [];
  for (const [x0, cw, c] of gx ? [[0, gx, 0], [gx, W - gx, 1]] : [[0, W, 0]]) {
    const { data } = await w.recognize(gx ? part(canvas, x0, cw) : canvas, {}, { blocks: true, text: false });
    const got = (data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines)).filter(l => l.text.trim() && !(l.confidence < 25 && l.text.trim().length < 12));
    const xs = got.map(l => l.bbox.x1 - l.bbox.x0).sort((a, b) => a - b), wide = xs[Math.floor(xs.length * .9)] || cw;
    for (const l of got) ls.push({ text: l.text, bbox: l.bbox, c, wide });
  }
  const col = l => l.c; ls.sort((a, b) => a.c - b.c || a.bbox.y0 - b.bbox.y0);
  const chap = (() => { const c = {}; for (const l of ls) { const m = /^(\d{1,2})\.\d{1,2}\s/.exec(l.text.trim()); if (m) c[m[1]] = (c[m[1]] || 0) + 1; } const e = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return e && e[1] >= 2 ? e[0] : ''; })();
  const out = []; let expect = 0, prev = null;
  for (const l of ls) {
    let t = l.text.trim();
    const a = /Answers?\s*[:;.]/i.exec(t);
    if (a || (prev && prev.key && /^[\d.,;¢©a-f\s]+$/i.test(t))) {
      t = (a ? 'Answers: ' + t.slice(a.index + a[0].length) : t).replace(/¢c|c¢|[¢©]/g, 'c').replace(/(\d)\s*[.,]\s*(\d)/g, '$1.$2').replace(/(\d)([a-f]),(?=\d)/g, '$1$2, ').replace(/\s*[.;]\s*$/, '');
      if (!a) t = 'Answers: ' + t;
    } else {
      if (chap) t = t.replace(new RegExp('^' + chap + '[.,:;]?\\s?(\\d{1,2})\\s*(?=[A-Z(])'), chap + '.$1 ');
      t = t.replace(/^(\d{1,2}\.\d{1,2})(?=[A-Z])/, '$1 ').replace(/^(\d{1,2}\.\d{1,2} )(In|An|At|A)(the|electric|node)/, '$1$2 $3');
      if (/^\d{1,2}\.\d{1,2}\s/.test(t)) expect = 0;
      t = t.replace(/(\d\s?[kKMmµ]?)Q(?![A-Za-z])/g, '$1Ω');   // the engine reads Ω after a number as Q
      [t, expect] = fixLabels(t, expect); if (expect > 7) expect = 0;
    }
    const o = mk(guard(t), 0, { page, para: true, key: !!a || (prev && prev.key && t.startsWith('Answers')), full: l.bbox.x1 - l.bbox.x0 > l.wide * .85, gap: !!prev && col(l) === prev.c && l.bbox.y0 - prev.y1 > (l.bbox.y1 - l.bbox.y0) * 1.2 });
    o.c = col(l); o.y1 = l.bbox.y1; out.push(o); prev = o;
  }
  return out;
}
