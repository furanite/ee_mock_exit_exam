// The bank being built: files, questions, pictures, and the checks that decide what is safe to export.
import { IMG_RE, imgId } from './text.js';
import { mentionsFigure } from './parse.js';

export const S = { files: [], qs: [], imgs: [], nextId: 1 };
export const SECTIONS = ['Circuits', 'Electronics', 'Signals & systems', 'Electromagnetics', 'Digital'];
const GUESS = [[/electro\s*mag|\bemf?\b|field|wave|antenna/i, 'Electromagnetics'], [/digital|logic|micro/i, 'Digital'], [/signal|system|control|communic/i, 'Signals & systems'], [/electronic|diode|transistor|amplifier/i, 'Electronics'], [/circuit|network/i, 'Circuits']];
export const guessSection = name => (GUESS.find(([re]) => re.test(name)) || [, ''])[1];

/* ---------- pictures ---------- */
const TYPES = [[[0x89, 0x50, 0x4E, 0x47], 'image/png'], [[0xFF, 0xD8, 0xFF], 'image/jpeg'], [[0x47, 0x49, 0x46, 0x38], 'image/gif'], [[0x42, 0x4D], 'image/bmp']];
const sniff = b => b && b.length > 12 ? (TYPES.find(([m]) => m.every((v, i) => b[i] === v)) || [, String.fromCharCode(...b.slice(8, 12)) === 'WEBP' ? 'image/webp' : ''])[1] : '';
const hash = b => { let h = 2166136261; for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + '.' + b.length; };
const NAMES = [[/^o?mega/, 'Ω'], [/^mu\b/, 'μ'], [/^beta/, 'β'], [/^alpha/, 'α'], [/^pi\b/, 'π'], [/^theta/, 'θ'], [/^lambda/, 'λ'], [/^delta/, 'δ'], [/^l?essthanorequal/, '≤'], [/^g?reaterthanorequal/, '≥'], [/^infinity/, '∞'], [/^degree/, '°']];
export function addImage(bytes, meta = {}) {
  const mime = sniff(bytes), im = { id: S.imgs.length, bytes: mime ? bytes : null, mime, url: mime ? URL.createObjectURL(new Blob([bytes], { type: mime })) : '', w: meta.w || 0, h: meta.h || 0, name: meta.name || '', alt: meta.alt || '', hash: mime ? hash(bytes) : 'none' + S.imgs.length, means: null };
  const g = NAMES.find(([re]) => re.test((meta.alt || '').toLowerCase())); im.guess = g ? g[1] : '';
  S.imgs.push(im); return im.id;
}
export const TOKEN = /\[pic (\d+)\]/g;
export const tokens = t => [...String(t).matchAll(TOKEN)].map(m => +m[1]);
const toTokens = t => t.replace(IMG_RE, c => `[pic ${imgId(c)}]`);
export const isSymbol = im => im && im.h > 0 && im.h <= 34 && im.w <= 150;

/* ---------- questions ---------- */
const POINTS = { Easy: 1, Intermediate: 2, Challenging: 4 };
export function addFile(name, r, bytes, base) {
  const f = { id: S.nextId++, name, kind: r.kind, pages: r.pages, scanned: r.scanned, ocrPages: r.ocrPages || [], notes: r.notes, unused: r.unused, section: guessSection(name), points: 1, doc: r.doc || null, bytes: r.kind === 'pdf' ? bytes : null };
  S.files.push(f);
  for (const q of r.questions) {
    const im = i => i + base;
    S.qs.push({ id: S.nextId++, file: f.id, no: q.no, topic: q.topic, diff: q.diff, page: q.page, text: toTokens(q.text), options: q.options.map(toTokens), correct: q.correct.slice(), how: q.how, explanation: toTokens(q.explanation), figs: q.figs.map(im), late: q.late.map(im), found: q.flags.map(([code, msg]) => ({ code, msg })), raw: q.raw.map(toTokens), section: '', points: POINTS[q.diff] || 0, checked: false, skip: false, dup: null, touched: false, scan: f.ocrPages.includes(q.page) });
  }
  // text and option tokens point at this file's pictures
  if (base) for (const q of S.qs.filter(q => q.file === f.id)) { const fix = t => t.replace(TOKEN, (m, n) => `[pic ${+n + base}]`); q.text = fix(q.text); q.options = q.options.map(fix); q.explanation = fix(q.explanation); q.raw = q.raw.map(fix); }
  markDuplicates(); return f;
}
export const fileOf = q => S.files.find(f => f.id === q.file);
export const sectionOf = q => q.section || fileOf(q).section;
export const pointsOf = q => q.points || fileOf(q).points;
// Inside one file, two questions are copies only when their text, options and pictures all match (many questions share wording
// and differ only in the figure). Across files the wording is enough: a PDF made from a Word file has the same pictures in another form.
const pic = n => (S.imgs[n] ? S.imgs[n].hash : n);
const key = q => (q.text + '|' + q.options.join('|')).toLowerCase().normalize('NFKC').replace(TOKEN, (m, n) => 'pic' + pic(n)).replace(/\\[a-z]+|[^a-z0-9α-ω]/g, '');
export function markDuplicates() {
  const seen = new Map();
  for (const q of S.qs) {
    const k = key(q), figs = q.figs.map(pic).join(), list = seen.get(k) || [];
    const first = k.length > 24 ? list.find(e => e.q.file !== q.file ? !q.text.includes('[pic') : e.figs === figs) : null, was = q.dup;
    q.dup = first ? first.q.id : null;
    if (!q.touched) { if (first && was === null) q.skip = true; if (!first && was !== null) q.skip = false; }
    if (!first) { list.push({ q, figs }); seen.set(k, list); }
  }
}
export function removeFile(id) { S.files = S.files.filter(f => f.id !== id); S.qs = S.qs.filter(q => q.file !== id); markDuplicates(); }

/* ---------- checks ---------- */
const L = i => 'ABCDEFGH'[i];
const balanced = t => (t.replace(/\\\$/g, '').match(/\$/g) || []).length % 2 === 0;
// Returns { stop: [...], look: [...] }. "stop" problems keep a question out of the exam file; "look" problems need a person's eye.
export function check(q) {
  const stop = [], look = [], all = [q.text, ...q.options, q.explanation];
  if (!q.text.trim() && !q.figs.length) stop.push('The question has no text.');
  const n = q.options.length;
  if (n !== 4) stop.push(n < 2 ? 'No options were found for this question.' : `This question has ${n} options. The exam app needs exactly four, so add, remove or merge options, or leave the question out.`);
  q.options.forEach((o, i) => { if (!o.trim()) stop.push(`Option ${L(i)} is empty.`); });
  if (!q.correct.length) stop.push(q.late.length ? 'No answer is marked in the text. It may be shown in the picture found after the options (below).' : 'No answer is marked for this question in the file.');
  else if (q.correct.length > 1) stop.push(`The file marks ${q.correct.length} answers (${q.correct.map(L).join(', ')}). The exam app needs exactly one.`);
  else if (q.correct[0] >= n) stop.push(`The answer is ${L(q.correct[0])}, but there is no option ${L(q.correct[0])}.`);
  const pics = [...new Set(all.flatMap(tokens))];
  if (pics.length) stop.push(`${pics.length === 1 ? 'A picture stands' : pics.length + ' pictures stand'} where text should be (shown below as [pic …]). Type what ${pics.length === 1 ? 'it says' : 'they say'}.`);
  if (q.text.length > 2000 || q.explanation.length > 2000 || q.options.some(o => o.length > 500)) stop.push('The text is too long for the exam app (2,000 characters for a question, 500 for an option).');
  if (!sectionOf(q)) stop.push('Choose a section for this file (left side).');
  for (const f of q.found) look.push(f.msg);
  if (q.scan) look.push('This question was read from a scanned page by text recognition. Compare every word, number and symbol with the page.');
  if (all.some(t => /\uFFFD/.test(t))) look.push('A character could not be read (shown as \uFFFD). Replace it.');
  if (!q.figs.length && mentionsFigure(q.text)) look.push('The question refers to a figure or table, but no picture is attached.');
  const figs = q.figs.map(i => S.imgs[i]);
  if (figs.some(i => i && !i.url)) stop.push('A picture in this question is in a format that cannot be shown (for example a Word drawing or EMF). Cut it from the page, or remove it.');
  const seen = q.options.map(o => o.trim().toLowerCase()).filter(Boolean); if (new Set(seen).size < seen.length) look.push('Two options have the same text.');
  if (all.some(t => !balanced(t))) look.push('A formula is not closed properly (an odd number of $ signs). It may not display well.');
  if (q.text.trim() && q.text.trim().length < 12 && !q.figs.length) look.push('The question text is very short. Check that nothing is missing.');
  if (q.late.length && q.correct.length) look.push('A picture was found after the options and is not used (below). Check whether it belongs to this question.');
  if (q.dup && !q.skip) look.push('This question is a copy of an earlier one.');
  return { stop, look };
}
export function status(q) { if (q.skip) return 'out'; const c = check(q); return c.stop.length ? 'fix' : c.look.length && !q.checked ? 'look' : 'ready'; }
export const counts = (qs = S.qs) => { const c = { fix: 0, look: 0, ready: 0, out: 0 }; for (const q of qs) c[status(q)]++; return c; };
