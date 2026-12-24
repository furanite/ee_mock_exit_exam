// Lines -> questions. The same rules for every file type. Nothing is dropped silently:
// text that does not end up in a question is returned in `unused`.
import { BOLD, HILITE, COLOUR, UNDER, hasImg, stripImgs, IMG_RE, imgId, finish, squash, cut, mk } from './text.js';

const L2I = c => c.toUpperCase().charCodeAt(0) - 65;
const OPT = /^([*✓✔☑]?)\s*[\(\[]?\s?([A-Ha-h])\s?([).:\]])\s*/;
const NUMQ = /^(?:(Q(?:uestion|n)?)\s*\.?\s*(?:no\.?\s*)?)?(\d{1,3}(?:\.\d{1,3})?)\s*(?:[(\[]\s*([A-Za-z]{1,12})\s*[)\]])?\s*([.):]|[-–—](?=\s))?\s*/i;
const ANS = /^[(\[]?\s*(?:the\s+)?(?:correct\s+)?(?:answers?|ans|key|correct(?:\s+(?:option|choice))?)\b\s*(?:key)?\s*(?:is\b)?\s*[:.\-–=)]*\s*/i;
const EXP = /^(?:explanation|note|hint|solution|reason|rationale|justification|feedback|worked solution)\s*[:.\-–]\s*/i;
const CORRECT = /\s*[(\[]\s*(?:the\s+)?(?:correct|right)(?:\s+(?:answer|option|choice))?\s*[)\]]\s*|\s*[✓✔☑]\s*$/i;
const LEVEL = { e: 'Easy', easy: 'Easy', i: 'Intermediate', m: 'Intermediate', intermediate: 'Intermediate', medium: 'Intermediate', moderate: 'Intermediate', c: 'Challenging', h: 'Challenging', d: 'Challenging', challenging: 'Challenging', hard: 'Challenging', difficult: 'Challenging' };
const HEADW = /^(chapter|section|unit|part|module|topic|quiz|exam|appendix)\s+[\dIVXA-Z]+\b/i;
const FIGREF = /\b(figure|fig\.|diagram|shown|graph|plot|waveform|(?:this|the following|given|above|below) (?:circuit|network|table|curve|characteristic)|circuit (?:below|above)|below:?$|information provided here|transfer curve)\b/i;
export const mentionsFigure = t => FIGREF.test(t);

function matchOpt(line) {
  const m = OPT.exec(line.t); if (!m) return null;
  const rest = line.t.slice(m[0].length), tight = m[0].length && !/\s$/.test(m[0]);
  const open = /[(\[]/.test(m[0]);
  if (!open && m[3] !== ')' && tight && /^[A-Za-z]\./.test(rest)) return null;            // e.g. / a.m.
  if (m[3] === ']' && !open) return null;
  return { i: L2I(m[2]), style: (open ? '(' : '') + m[3] + (m[2] === m[2].toUpperCase() ? 'U' : 'l'), at: m[0].length, star: !!m[1], from: m[0].search(/[A-Ha-h]/) };
}
function matchQ(line) {
  const m = NUMQ.exec(line.t); if (!m) return null;
  const rest = line.t.slice(m[0].length), dotted = m[2].includes('.');
  if (!m[1]) {
    if (!m[4] && !dotted && !m[3]) return null;
    if (!m[4] && !/^[A-Z]/.test(rest)) return null;
    if (m[4] === '.' && !/\s$/.test(m[0]) && !/^[A-Za-z(“"$_]/.test(rest)) return null;      // 3.5 V, 2.(…)
    if (dotted && !/^\S*[A-Za-z_$]/.test(rest)) return null;
  }
  return { no: m[2], num: +(dotted ? m[2].split('.')[1] : m[2]), chap: dotted ? m[2].split('.')[0] : '', strong: !!m[1], diff: m[3] ? LEVEL[m[3].toLowerCase()] || '' : '', tag: m[3] && !LEVEL[m[3].toLowerCase()] ? m[3] : '', at: m[0].length };
}
// "1. B  2. C  3. A" or "2.1c, 2.2d, 2.10b, d."  ->  [[no, 'B'], ...]
function keyRow(t, loose) {
  let s = t.replace(/^\s*(?:correct\s+)?(?:answers?|answer\s*key|ans|key)\s*[:.\-–]?\s*/i, ''); const pre = s !== t; const out = [];
  const re = /^[\s,;|]*Q?(\d{1,3}(?:\.\d{1,3})?)\s*[.)\-–:=]?\s*[(\[]?([A-Ha-h])[)\]]?((?:\s*(?:,|&|and)\s*[(\[]?[a-hA-H][)\]]?(?![A-Za-z0-9]))*)(?=[\s,;|.]|$)\.?/;
  for (let m; (m = re.exec(s));) { out.push([m[1], [m[2], ...(m[3].match(/\b[a-hA-H]\b/g) || [])].map(L2I)]); s = s.slice(m[0].length); }
  return /^[\s.,;|]*$/.test(s) && out.length >= (pre || loose ? 1 : 3) ? out : null;
}
const isRule = t => /^[=\-_–—*~.\s]{4,}$/.test(t) && !/\w/.test(t.replace(/_/g, ''));

/* split one physical line into label-led pieces: stem | a) … | b) … | Answer: … */
function explode(line, next) {
  const out = []; let rest = line;
  const inlineAns = /(?:\s|^)(?=(?:Correct\s+)?(?:Answer|Ans)\s*[:.]\s*[(\[]?[A-Ha-h]\b)/i.exec(rest.t);
  let tail = null;
  if (inlineAns && inlineAns.index > 0) { tail = cut(rest, inlineAns.index); rest = cut(rest, 0, inlineAns.index); }
  const marks = []; const re = /(^|\s|\$|(?<=[.;,?:)]))([(\[]?)([A-Ha-h])([).\]])(?=\s|\S)/g;
  for (let m; (m = re.exec(rest.t));) {
    const s = m.index + m[1].length; if (m[1] === '$') continue;
    const after = rest.t.slice(s + m[0].length - m[1].length);
    if (!m[2] && m[4] === '.' && /^[A-Za-z]\./.test(after)) continue;
    if (!m[2] && m[4] === '.' && after && !/^\s/.test(after)) continue;
    marks.push({ s, i: L2I(m[3]), st: m[2] + m[4] + (m[3] === m[3].toUpperCase()) });
  }
  const first = matchOpt(rest);
  const nextOpt = next && matchOpt(next);
  let cutAt = [];
  const from = first ? marks.findIndex(k => k.i === first.i) : -1;
  if (first && from >= 0) {
    let cur = marks[from]; cutAt = [cur];
    for (const k of marks.slice(from + 1)) {
      if (k.st !== cur.st || k.i <= cutAt[cutAt.length - 1].i) continue;
      const step = k.i - cutAt[cutAt.length - 1].i;
      if (step === 1 && !(nextOpt && nextOpt.i === k.i)) cutAt.push(k);
      else if (step > 1 && nextOpt && nextOpt.i === first.i + 1 && /\s{2,}|\t/.test(rest.t.slice(Math.max(0, k.s - 3), k.s))) cutAt.push(k); // two-column options
    }
  } else if (!first) {
    const a = marks.findIndex((k, n) => k.i === 0 && marks.slice(n).filter(x => x.st === k.st).slice(0, 3).map(x => x.i).join() === '0,1,2');
    if (a >= 0 && !(nextOpt && nextOpt.i === 0)) { cutAt = [marks[a]]; for (const k of marks.slice(a + 1)) if (k.st === marks[a].st && k.i === cutAt[cutAt.length - 1].i + 1) cutAt.push(k); }
  }
  if (cutAt.length > 1) {
    if (cutAt[0].s > 0 && !first) out.push(cut(rest, 0, cutAt[0].s));
    cutAt.forEach((k, n) => out.push({ ...cut(rest, n || !first ? k.s : 0, cutAt[n + 1] ? cutAt[n + 1].s : undefined), para: n === 0 ? line.para : true, inline: true }));
  } else out.push(rest);
  if (tail) out.push({ ...tail, para: true });
  return out;
}

function tidy(lines) { // bullets before labels, equations that swallowed a label, tables, blank lines
  const out = []; let gap = false;
  const add = l => {
    if (!l.t.trim()) { gap = true; return; }
    l = cut(l, 0); let m;
    if ((m = /^[\uFFFD▪●○■□◦·‣⁃∙➢➤✦]\s+(?=\S)/.exec(l.t))) l = { ...l, t: '• ' + l.t.slice(m[0].length), f: [0, 0, ...l.f.slice(m[0].length)] };   // list bullets drawn with a symbol font
    if ((m = /^[•◦▪·o\-–]\s+(?=[(\[]?[A-Ha-h][).:\]]\s*\S|Q?\d+[.)]\s)/.exec(l.t))) l = { ...l, ...pick(cut(l, m[0].length)) };
    const swap = (n, pre) => { l = { ...l, t: pre + l.t.slice(n), f: [...new Array(pre.length).fill(l.f[0] || 0), ...l.f.slice(n)] }; };
    if ((m = /^\$(?:\\ |\s)*([(\[]?[a-hA-H])(\$?)([).])(?:\\ |\s)*/.exec(l.t))) swap(m[0].length, m[1] + m[3] + ' ' + (m[2] ? '' : '$'));   // $a) x$  or  $a$) x
    else if ((m = /^([(\[]?[a-hA-H])\$(?:\\ |\s)*([).])(?:\\ |\s)*/.exec(l.t))) swap(m[0].length, m[1] + m[2] + ' $');                       // a$) x$
    if (m && /^\S+ \$\s*\$/.test(l.t)) swap(l.t.indexOf('$', 2) + 1 + l.t.slice(l.t.indexOf('$', 2) + 1).search(/\S|$/), l.t.slice(0, l.t.indexOf(' ') + 1).replace(/\$/g, ''));
    out.push({ ...l, gap }); gap = false;
  };
  for (const l of lines) {
    if (!l.table) { add(l); continue; }
    const multi = l.table.some(r => r.some(c => c.length > 1 || c.some(x => matchOpt(x) || matchQ(x))));
    const flat = c => c.map(x => x.t.trim()).join(' ');
    const headRow = (l.table[0] || []).map(c => flat(c).toLowerCase());
    if (headRow.some(h => /question|stem/.test(h)) && headRow.filter(h => /^(option|choice)?\s*[(]?[a-f][)]?$/.test(h)).length >= 2) { out.push({ ...mk(' '), grid: l.table, headRow }); continue; }
    if (l.table.length === 2 && l.table[0].length > 2) { // numbers above letters
      const [a, b] = l.table.map(r => r.map(flat)), k = a.map((x, i) => /^\d+$/.test(x) && /^[A-Ha-h]$/.test(b[i] || '') ? x + b[i] : '').filter(Boolean);
      if (k.length >= 3) { add(mk('Answers: ' + k.join(', '), 0, { para: true })); continue; }
    }
    for (const r of l.table) {
      if (multi) for (const c of r) for (const x of c) add({ ...x, tab: true });
      else { const o = mk('', 0, { para: true, tab: true }); r.forEach((c, i) => { const s = (i ? '\t' : '') + flat(c); o.t += s; o.f.push(...new Array(s.length).fill(c[0]?.f[0] || 0)); }); add(o); }
    }
  }
  const pre = out.map(x => x.t); const res = [];
  out.forEach((l, i) => { if (l.grid) res.push(l); else res.push(...explode(l, out[i + 1])); });
  return res;
}
const pick = ({ t, f }) => ({ t, f });

export function parse({ lines, kind }) {
  const L = tidy(lines); const qs = [], unused = [], notes = [];
  let q = null, st = '', loose = [], topic = '', lastNum = 0, lastChap = '', keyMode = false;
  const fresh = (o = {}) => { q = { no: '', topic, diff: '', stem: [], opts: [], ans: [], how: '', exp: [], late: [], extra: [], before: [], flags: [], page: 0, raw: [], ...o }; qs.push(q); st = 'q'; return q; };
  const flushLoose = () => { for (const l of loose) unused.push({ t: l.t, page: l.page || 0, why: l.why || 'outside any question' }); loose = []; };
  const isHead = (l, prev) => { const t = stripImgs(l.t).trim(); if (!t || t.length > 110 || !l.para || /^[a-z]/.test(t)) return false;
    if (kind !== 'docx' && prev && prev.full && !l.gap && !/[.?:]$/.test(prev.t.trim())) return false;   // the wrapped second line of a bold option is not a heading
    if (l.head || HEADW.test(t)) return true;
    const vis = [...l.t].map((c, i) => /\s/.test(c) ? -1 : l.f[i]).filter(x => x >= 0);
    const bold = vis.length && vis.filter(x => x & BOLD).length / vis.length > 0.9;
    return (bold && !/[?]$/.test(t)) || (/^[^a-z]*[A-Z]{3,}[^a-z]*$/.test(t) && t.split(/\s+/).length >= 2 && !/[=+?]/.test(t)); };
  const ahead = i => { for (let j = i, n = 0; j < L.length && n < 30; j++, n++) { if (L[j].grid) return false; const o = matchOpt(L[j]); if (o && o.i === 0) return true; if (/^•/.test(L[j].t) && j > i) return true; if (j > i && (matchQ(L[j]) || (ANS.test(L[j].t) && /^answer/i.test(L[j].t)))) return false; } return false; };
  const applyKey = row => { for (const [no, ans] of row) {
    const c = qs.filter(x => x.no === no); if (!c.length) { notes.push(`The answer list gives an answer for question ${no}, but no such question was found.`); continue; }
    const open = c.filter(x => !x.ans.length); const x = open[open.length - 1] || c[c.length - 1];
    if (c.length > 1 && open.length > 1) x.flags.push(['key-repeat', `Several questions are numbered ${no}. The answer list was matched to the last one.`]);
    if (x.ans.length && x.ans.join() !== ans.join()) { x.flags.push(['key-clash', `The answer beside the question (${x.ans.map(i => 'ABCDEFGH'[i]).join(', ')}) and the answer list (${ans.map(i => 'ABCDEFGH'[i]).join(', ')}) disagree.`]); }
    else { x.ans = ans; x.how = 'answer list'; }
  } };
  const addOpt = (i, line, body) => { q.opts[i] = { lines: [body], lab: line }; st = 'o'; q.raw.push(line.t); };
  const setAns = rest => {
    const m = /^[(\[]?([A-Ha-h])[)\]]?(?=$|\s*[).:;,&\-–]|\s+(?:and|or|&|because|since|as)\s|\s*[A-Z]|\s*\()((?:\s*(?:,|&|and|or)\s*[(\[]?[A-Ha-h][)\]]?(?![A-Za-z]))*)\s*[).:;,\-–]*\s*/.exec(rest);
    const norm = s => squash(finish(s)).toLowerCase().replace(/[\s.]+/g, '');
    const whole = q.opts.findIndex(o => o && norm(o.lines.map(l => l.t).join(' ')) === norm(rest));
    if (whole >= 0 && rest.length > 2) { q.ans = [whole]; q.how = '"Answer" line (matched by its text)'; return ''; }
    if (!m) return null;
    q.ans = [m[1], ...(m[2].match(/\b[A-Ha-h]\b/g) || [])].map(L2I); q.how = '"Answer" line'; return rest.slice(m[0].length);
  };

  for (let i = 0; i < L.length; i++) {
    const l = L[i], t = l.t;
    if (l.grid) { flushLoose(); grid(l); q = null; st = ''; continue; }
    if (isRule(t)) continue;
    // answer lists
    const vertical = () => { let n = 0; for (let j = i; j < L.length && /^Q?\d{1,3}(\.\d+)?\s*[.):\-–\t ]\s*[(\[]?[A-Ha-h][)\].]?$/.test(L[j].t); j++) n++; return n; };
    const kr = keyRow(t, keyMode) || (vertical() >= 3 ? keyRow(t, true) : null);
    if (kr && !(q && st === 'q' && !q.stem.length)) { applyKey(kr); keyMode = true; q = null; st = ''; lastNum = 0; continue; }
    if (/^(the\s+)?(correct\s+)?(answers?|answer\s*key|key|solutions?)\s*:?$/i.test(t) && !matchOpt(L[i + 1] || mk('')) && keyRow((L[i + 1] || mk('')).t, true)) { keyMode = true; q = null; st = ''; continue; }
    { // an answer table flattened by a PDF: a row of question numbers, then a row of letters
      const nums = t.trim().split(/\s+/), lets = ((L[i + 1] || mk('')).t || '').trim().split(/\s+/);
      if (nums.length >= 3 && nums.length === lets.length && nums.every(x => /^\d{1,3}$/.test(x)) && lets.every(x => /^[A-Ha-h]$/.test(x))) { applyKey(nums.map((x, k) => [x, [L2I(lets[k])]])); i++; q = null; st = ''; lastNum = 0; continue; }
    }
    keyMode = false;

    const o = matchOpt(l);
    if (o && !q && o.i === 0 && loose.length) { fresh({ page: l.page }); q.stem = loose.splice(loose.findLastIndex(x => x.gap || x.head || isHead(x)) === loose.length - 1 ? loose.length - 1 : Math.max(0, loose.findLastIndex(x => x.gap))); q.raw = q.stem.map(x => x.t); q.flags.push(['no-number', 'This question has no number in the file. Check that its text starts in the right place.']); flushLoose(); }
    else if (o && q && o.i === 0 && (st === 'e' || (st === 'o' && q.opts.filter(Boolean).length >= 2))) {
      const src = st === 'e' && q.exp.length > (q.expInline ? 1 : 0) && !q.extra.length ? q.exp.splice(q.expInline ? 1 : 0) : q.extra.splice(0);
      if (src.length) { const from = Math.max(0, src.findLastIndex(x => x.gap)); const stem = src.splice(from); (st === 'e' ? q.exp : q.extra).push(...src); const pics = q.late.splice(0); fresh({ page: l.page }); q.stem = stem; q.before = pics; q.raw = stem.map(x => x.t); }
      else { fresh({ page: l.page }); q.flags.push(['no-stem', 'Options were found without a question above them.']); }
      if (q.stem.length) q.flags.push(['no-number', 'This question has no number in the file. Check that its text starts in the right place.']);
    }
    if (o && q && (st === 'q' || st === 'o')) {
      let exp = 0; while (q.opts[exp]) exp++;
      let i2 = o.i; let ok = o.i === exp;
      if (!ok && l.inline && !q.opts[o.i]) ok = true;
      if (!ok && st === 'o' && !q.opts[o.i] && o.i < 8) { const nx = L[i + 1] && matchOpt(L[i + 1]); if (nx && nx.i === exp) ok = true; else { const have = q.opts.filter(Boolean).length; if (o.i - exp <= 2 && have >= 1) { q.flags.push(['label', `An option labelled ${'ABCDEFGH'[o.i]} came where ${'ABCDEFGH'[exp]} was expected.`]); i2 = exp; ok = true; } } }
      else if (!ok && st === 'o' && q.opts[o.i] && exp < 6 && o.i > 0) { q.flags.push(['label', `Two options are labelled ${'ABCDEFGH'[o.i]} in the file.`]); i2 = exp; ok = true; }
      if (ok) {
        let body = cut(l, o.at); const c = CORRECT.exec(body.t);
        if (c) { body = { ...body, t: body.t.slice(0, c.index) + body.t.slice(c.index + c[0].length), f: [...body.f.slice(0, c.index), ...body.f.slice(c.index + c[0].length)] }; q.ans.push(i2); q.how = '"(correct answer)" label'; }
        const s = /^(.*\S)\s*\*$/.exec(body.t); if (o.star || (s && !/\*.*\*$/.test(body.t))) { q.ans.push(i2); q.how = 'star or tick'; if (s && !o.star) body = cut(body, 0, s[1].length); }
        addOpt(i2, { ...l, labBits: l.f[o.from] || 0 }, body); continue;
      }
    }
    if (q && st === 'q' && /^•\s*\S/.test(t)) {
      let n = 0; while (L[i + n] && /^•\s*\S/.test(L[i + n].t)) n++;
      if (n >= 3 && n <= 6) { for (let k = 0; k < n; k++) addOpt(k, { ...L[i + k], labBits: 0 }, cut(L[i + k], 1)); i += n - 1; continue; }
    }
    if (q && CORRECT.test(t) && !t.replace(CORRECT, '').trim() && q.opts.length) { q.ans.push(q.opts.length - 1); q.how = '"(correct answer)" label'; q.raw.push(t); continue; }
    const a = q && ANS.exec(t);
    if (a && a[0].length && /[:.\-–=]|\bis\b/.test(a[0]) && (st !== 'q' || q.opts.length || /^(correct\s+)?ans/i.test(t))) {
      q.raw.push(t); const rest = cut(l, a[0].length); const left = setAns(rest.t);
      if (left === null) q.flags.push(['ans-text', `The answer line was not understood: "${squash(stripImgs(t)).slice(0, 80)}"`]);
      else if (left.trim()) { const e = EXP.exec(left); q.exp.push(mk(e ? left.slice(e[0].length) : left)); q.expInline = true; }
      st = 'e'; continue;
    }
    const e = q && EXP.exec(t);
    if (e && (st === 'o' || st === 'e')) { q.raw.push(t); q.exp.push(cut(l, e[0].length)); q.expInline = true; st = 'e'; continue; }

    const n = matchQ(l);
    if (n) {
      const inSeq = n.num === lastNum + 1 && (!n.chap || n.chap === lastChap || !lastChap);
      const take = n.strong || inSeq || ahead(i);
      if (take) {
        const late = q ? [q, q.late] : null; const pre = loose.length && hasImg(loose[loose.length - 1].t) && !stripImgs(loose[loose.length - 1].t).trim() ? [loose.pop()] : [];
        flushLoose();
        if (n.num > lastNum + 1 && lastNum && (!n.chap || n.chap === lastChap)) notes.push(`The numbering jumps from ${lastNum} to ${n.num}${topic ? ` (${topic})` : ''}. Check that nothing is missing there.`);
        if (q && st === 'q' && !q.opts.length && q.stem.length > 1 && !q.stem.some(x => hasImg(x.t))) q.flags.push(['merged', 'This question has no options, and the next question starts right after it. Check where it ends.']);
        fresh({ no: n.no, diff: n.diff, page: l.page }); q.num = n.num; q.stem.push(cut(l, n.at)); q.raw.push(t); q.before = pre;
        if (n.tag) q.stem[0] = cut(l, l.t.indexOf(n.tag) - 1);
        lastNum = n.num; lastChap = n.chap; continue;
      }
    }
    const picOnly = hasImg(t) && !stripImgs(t).trim();
    if (st !== 'q' && !picOnly && !l.tab && isHead(l, L[i - 1]) && !(st === 'o' && !stripImgs(q.opts[q.opts.length - 1].lines[0].t).trim() && !hasImg(q.opts[q.opts.length - 1].lines[0].t))) {
      flushLoose(); topic = squash(finish(stripImgs(t))).replace(/:$/, ''); unused.push({ t: topic, page: l.page || 0, why: 'heading' }); q = null; st = ''; lastNum = 0; continue;
    }
    if (!q) { loose.push(l); continue; }
    q.raw.push(t);
    if (l.tab && st !== 'q') q.flags.push(['table', 'Part of this question is in a table. Check that the text reads correctly.']);
    if (st === 'q') q.stem.push(l);
    else if (st === 'o') {
      const last = q.opts[q.opts.length - 1]; const empty = !last.lines.some(x => x.t.trim());
      let pi = i - 1; while (pi > 0 && hasImg(L[pi].t) && !stripImgs(L[pi].t).trim()) pi--;
      const prev = L[pi]; const nx = L[i + 1] && matchOpt(L[i + 1]);
      if (picOnly && !empty) q.late.push({ ...l, at: q.opts.length });
      else if (q.extra.length && !(nx && nx.i === q.opts.length)) q.extra.push(l);
      else if (empty || (nx && nx.i === q.opts.length && !l.gap) || (kind === 'docx' ? !l.para && !l.gap : prev && prev.full && !l.gap)) last.lines.push(l);
      else q.extra.push(l);
    } else if (picOnly) q.late.push(l);
    else q.exp.push(l);
  }
  flushLoose();

  function grid({ grid: rows, headRow }) {
    const col = re => headRow.findIndex(h => re.test(h));
    const cq = col(/question|stem/), ca = col(/answer|key|correct/), ce = col(/explan|solution|note/), cn = col(/^(no\.?|#|q\.?|s\.?\s?no\.?|number)$/);
    const co = headRow.map((h, i) => { const m = /^(?:option|choice)?\s*[(]?([a-f])[)]?$/.exec(h); return m ? [L2I(m[1]), i] : null; }).filter(Boolean);
    rows.slice(1).forEach((r, k) => {
      const cell = c => c < 0 || !r[c] ? [] : r[c]; if (!cell(cq).length) return;
      fresh({ no: cn >= 0 && cell(cn)[0] ? cell(cn)[0].t.trim().replace(/\.$/, '') : String(k + 1) });
      q.stem = cell(cq); for (const [x, c] of co) if (cell(c).length) q.opts[x] = { lines: cell(c), lab: { labBits: 0 } };
      if (ca >= 0 && cell(ca).length) { if (setAns(cell(ca).map(x => x.t).join(' ').trim()) === null) q.flags.push(['ans-text', 'The answer cell was not understood.']); else q.how = 'answer column'; }
      q.exp = cell(ce); q.raw = r.map(c => c.map(x => x.t).join('\n'));
    });
  }

  /* ---------- answers shown by formatting: the one option that looks different ---------- */
  const share = (o, bit) => { let n = 0, k = 0; for (const l of o.lines) [...l.t].forEach((c, i) => { if (!/\s/.test(c)) { n++; if (l.f[i] & bit) k++; } }); return n ? k / n : 0; };
  const NAMES = [[HILITE, 'highlighted option'], [COLOUR, 'coloured option'], [BOLD, 'bold option'], [UNDER, 'underlined option']];
  for (const x of qs) {
    const os = x.opts.map((o, i) => o && [o, i]).filter(Boolean); if (os.length < 2) continue;
    for (const [bit, name] of NAMES) {
      let on = os.filter(([o]) => share(o, bit) >= 0.6).map(([, i]) => i), weak = false;
      if (!on.length) { on = os.filter(([o]) => (o.lab.labBits || 0) & bit).map(([, i]) => i); weak = on.length > 0; }
      if (on.length && on.length < os.length && (on.length === 1 || !weak)) { x.fmt = { on, name, weak }; break; }
    }
  }
  const noKey = qs.filter(x => !x.ans.length), byFmt = noKey.filter(x => x.fmt && x.fmt.on.length === 1).length;
  for (const x of qs) {
    x.ans = [...new Set(x.ans)].sort((a, b) => a - b); if (!x.fmt) continue;
    if (!x.ans.length) { x.ans = x.fmt.on; x.how = x.fmt.name; if (x.fmt.weak) x.flags.push(['weak-key', 'Only the letter of this option is marked, not its text. Check the answer.']); else if (byFmt < 3 && qs.length > 5) x.flags.push(['weak-key', `The answer was read from a ${x.fmt.name}, but this file does not usually mark answers that way.`]); }
    else if (byFmt >= 3 && !x.fmt.weak && x.fmt.on.length === 1 && x.fmt.on.join() !== x.ans.join()) x.flags.push(['key-clash', `The file marks ${x.ans.map(i => 'ABCDEFGH'[i]).join(', ')} with ${x.how}, but option ${'ABCDEFGH'[x.fmt.on[0]]} is the ${x.fmt.name}.`]);
  }

  /* ---------- assemble ---------- */
  const join = ls => { let s = ''; ls.forEach((l, i) => { const t = l.t.trim(); if (!t) return; if (kind !== 'docx' && /[A-Za-z]-$/.test(s) && /^[a-z]/.test(t)) { s += t; return; }   /* a compound word broken at the end of a PDF line */ s += s ? ((kind === 'docx' && (/[:.?!;]$/.test(s) || /^([•\-–]|\(?[ivx\d]+[).])\s/.test(t))) || l.tab ? '\n' : ' ') + t : t; }); return s; };
  const symOnly = l => hasImg(l.t) && !stripImgs(l.t).trim();
  const out = qs.map((x, idx) => {
    const figs = [], ids = l => (l.t.match(IMG_RE) || []).map(imgId), mid = l => l.at !== undefined && l.at < x.opts.length;
    const late = [...x.late.filter(l => !mid(l)), ...x.extra.filter(symOnly)].flatMap(ids);
    figs.push(...x.late.filter(mid).flatMap(ids)); const extra = x.extra.filter(l => !symOnly(l));
    const stem = x.stem.filter(l => { if (symOnly(l)) { figs.unshift(...l.t.match(IMG_RE).map(imgId)); return false; } return true; });
    const r = { no: x.no, topic: x.topic, diff: x.diff, page: x.page || 0, text: squash(finish(join(stem))), options: [], correct: x.ans, how: x.how, explanation: '', figs, late, flags: x.flags, raw: x.raw.map(s => squash(finish(s))), before: x.before.flatMap(l => l.t ? (l.t.match(IMG_RE) || []).map(imgId) : []) };
    for (let i = 0; i < x.opts.length; i++) r.options.push(x.opts[i] ? squash(finish(join(x.opts[i].lines))) : '');
    const ex = x.exp.filter(l => { if (symOnly(l)) { late.push(...l.t.match(IMG_RE).map(imgId)); return false; } return true; });
    r.explanation = squash(finish(join(ex)));
    if (extra.length) { const s = squash(finish(join(extra))); r.flags.push(['extra', `Text after the last option was not used: "${stripImgs(s).slice(0, 160)}"`]); for (const l of extra) unused.push({ t: squash(finish(l.t)), page: l.page || 0, why: `after the options of question ${x.no || idx + 1}` }); }
    return r;
  });
  // a figure that sits just before a question, or after its options
  out.forEach((r, i) => {
    const need = FIGREF.test(r.text) && !r.figs.length;
    if (need && r.before.length) { r.figs = r.before; r.flags.push(['fig-place', 'The picture above this question was attached to it. Check that it belongs here.']); }
    else if (need && r.late.length && !/^(Explanation|Answer)/.test(r.how)) { r.figs = r.late.splice(0, 1); r.flags.push(['fig-place', 'The picture after the options was attached to this question. Check that it belongs here.']); }
    else if (need && i && out[i - 1].late.length) { r.figs = out[i - 1].late.splice(0); r.flags.push(['fig-place', 'The picture above this question was attached to it. Check that it belongs here.']); }
    delete r.before;
  });
  return { questions: out, unused: unused.filter(u => u.t.trim()), notes: [...new Set(notes)] };
}
