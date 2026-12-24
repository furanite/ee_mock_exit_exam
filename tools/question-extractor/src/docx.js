// Word (.docx) -> lines. Reads the document's own XML, so bold, lists, equations and pictures are exact.
import JSZip from 'jszip';
import { BOLD, HILITE, COLOUR, UNDER, SUBO, SUBC, SUPO, SUPC, imgChar, push, mk, guard, symbolFont, tex, hasImg } from './text.js';

const kids = (n, name) => n ? [...n.children].filter(c => !name || c.localName === name) : [];
const kid = (n, name) => n ? [...n.children].find(c => c.localName === name) || null : null;
const at = (n, name) => { if (!n) return null; for (const a of n.attributes) if (a.localName === name) return a.value; return null; };
const on = n => n && !['0', 'false', 'off', 'none'].includes(at(n, 'val'));
const roman = n => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']].reduce((o, [v, s]) => { while (n >= v) { o += s; n -= v; } return o; }, '');
const letters = n => String.fromCharCode(97 + (n - 1) % 26).repeat(Math.ceil(n / 26));
const fmtNum = (n, f) => f === 'lowerLetter' ? letters(n) : f === 'upperLetter' ? letters(n).toUpperCase() : f === 'lowerRoman' ? roman(n) : f === 'upperRoman' ? roman(n).toUpperCase() : f === 'decimalZero' ? String(n).padStart(2, '0') : String(n);

/* ---------- equations ---------- */
const ACC = { '\u0302': 'hat', '^': 'hat', '\u0303': 'tilde', '\u0304': 'bar', '\u0305': 'overline', '¯': 'bar', '\u20D7': 'vec', '→': 'vec', '\u0307': 'dot', '\u0308': 'ddot' };
const FN = /^(sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|log|ln|exp|lim|max|min|det|arg|arcsin|arccos|arctan)$/;
const delim = c => c === '' ? '.' : ({ '{': '\\{', '}': '\\}', '|': '|', '‖': '\\|', '⟨': '\\langle ', '⟩': '\\rangle ', '⌊': '\\lfloor ', '⌋': '\\rfloor ', '⌈': '\\lceil ', '⌉': '\\rceil ' })[c] || c;
const NL = '\u0000';
function mathRun(r) {
  let s = '';
  for (const c of r.children) { if (c.localName === 't') s += c.textContent; else if (c.localName === 'br') s += NL; }
  const upright = at(kid(kid(r, 'rPr'), 'sty'), 'val') === 'p' || kid(kid(r, 'rPr'), 'nor');
  return s.split(NL).map(x => {
    const lead = /^\s/.test(x) ? '\\ ' : '', trail = /\s$/.test(x) && x.trim() ? '\\ ' : '';
    const y = tex(x.trim()).replace(/ {2,}/g, ' ')
      .replace(/(?<![\\A-Za-z])(arcsin|arccos|arctan|sinh|cosh|tanh|sin|cos|tan|cot|sec|csc|log|ln|exp|lim|max|min)(?![A-Za-z])/g, '\\$1 ')
      .replace(/(?<![\\A-Za-z])([A-Za-z]{4,}|and|for|if|rad|Hz|kHz|MHz|mA|kV)(?![A-Za-z])/g, w => '\\text{' + w + '}');
    return lead + y + trail;
  }).join(NL);
}
function omml(n) {
  const g = x => x ? [...x.children].map(omml).join('') : '';
  const pr = kid(n, n.localName + 'Pr'), v = (name, d) => { const e = kid(pr, name); return e ? (at(e, 'val') ?? '') : d; };
  switch (n.localName) {
    case 'r': return mathRun(n);
    case 'f': return v('type') === 'lin' ? g(kid(n, 'num')) + '/' + g(kid(n, 'den')) : `\\frac{${g(kid(n, 'num')).trim()}}{${g(kid(n, 'den')).trim()}}`;
    case 'sSup': return `{${g(kid(n, 'e'))}}^{${g(kid(n, 'sup'))}}`;
    case 'sSub': return `{${g(kid(n, 'e'))}}_{${g(kid(n, 'sub'))}}`;
    case 'sSubSup': return `{${g(kid(n, 'e'))}}_{${g(kid(n, 'sub'))}}^{${g(kid(n, 'sup'))}}`;
    case 'sPre': return `{}_{${g(kid(n, 'sub'))}}^{${g(kid(n, 'sup'))}}{${g(kid(n, 'e'))}}`;
    case 'rad': { const d = g(kid(n, 'deg')); return `\\sqrt${d ? '[' + d + ']' : ''}{${g(kid(n, 'e'))}}`; }
    case 'nary': { const a = g(kid(n, 'sub')), b = g(kid(n, 'sup')); return tex(v('chr', '∫')) + (a ? `_{${a}}` : '') + (b ? `^{${b}}` : '') + `{${g(kid(n, 'e'))}}`; }
    case 'd': return `\\left${delim(v('begChr', '('))}${kids(n, 'e').map(g).join(tex(v('sepChr', '|')))}\\right${delim(v('endChr', ')'))}`;
    case 'func': return g(kid(n, 'fName')).trim() + ' ' + `{${g(kid(n, 'e'))}}`;
    case 'fName': case 'e': case 'num': case 'den': case 'sub': case 'sup': case 'oMath': case 'box': case 'phant': return g(n);
    case 'limLow': { const b = g(kid(n, 'e')).trim(); return (/^\\(lim|max|min)$/.test(b) ? b : `\\underset{}{${b}}`) + `_{${g(kid(n, 'lim'))}}`; }
    case 'limUpp': return `\\overset{${g(kid(n, 'lim'))}}{${g(kid(n, 'e'))}}`;
    case 'acc': return `\\${ACC[v('chr', '\u0302')] || 'hat'}{${g(kid(n, 'e'))}}`;
    case 'bar': return `\\${v('pos') === 'top' ? 'overline' : 'underline'}{${g(kid(n, 'e'))}}`;
    case 'groupChr': return `\\underbrace{${g(kid(n, 'e'))}}`;
    case 'borderBox': return `\\boxed{${g(kid(n, 'e'))}}`;
    case 'm': return `\\begin{matrix}${kids(n, 'mr').map(r => kids(r, 'e').map(g).join('&')).join('\\\\')}\\end{matrix}`;
    case 'eqArr': return `\\begin{aligned}${kids(n, 'e').map(g).join('\\\\')}\\end{aligned}`;
    case 'ins': return g(n);
    default: return n.localName.endsWith('Pr') || n.localName === 'del' ? '' : g(n);
  }
}
// Split at line breaks only when the break is not inside a brace group.
function mathPieces(s) {
  const out = ['']; let d = 0;
  for (const c of s) { if (c === '{') d++; if (c === '}') d--; if (c === NL) { if (d <= 0) out.push(''); else out[out.length - 1] += ' '; } else out[out.length - 1] += c; }
  return out;
}
const wrapMath = s => {
  const x = s.replace(/^(\\ |\s)+|(\\ |\s)+$/g, '').replace(/\\text\{(sin|cos|tan|exp|log)\}/g, '\\$1 ');
  const lead = /^(\\ |\s)/.test(s) ? ' ' : '', tail = /(\\ |\s)$/.test(s) ? ' ' : '';
  return x ? lead + '$' + x + '$' + tail : lead;
};

/* ---------- document ---------- */
export async function readDocx(bytes, addImage) {
  const zip = await JSZip.loadAsync(bytes);
  if (!zip.file('word/document.xml')) throw new Error('This is not a Word document. If it is an old .doc file, open it in Word and choose Save As, Word Document (.docx).');
  const xml = async p => { const f = zip.file(p); if (!f) return null; const d = new DOMParser().parseFromString(await f.async('string'), 'application/xml'); return d.querySelector('parsererror') ? null : d.documentElement; };
  const [doc, styles, numbering, rels] = await Promise.all(['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels'].map(xml));
  if (!doc) throw new Error('The document inside this file is damaged. Open it in Word, save it again and retry.');
  const relMap = {}; for (const r of kids(rels)) relMap[at(r, 'Id')] = at(r, 'Target');
  const styleMap = {}; for (const s of kids(styles, 'style')) styleMap[at(s, 'styleId')] = s;
  const defaultP = kids(styles, 'style').find(s => at(s, 'type') === 'paragraph' && at(s, 'default') === '1');
  const chain = id => { const o = []; let s = styleMap[id]; while (s && !o.includes(s)) { o.push(s); s = styleMap[at(kid(s, 'basedOn'), 'val')]; } return o; };

  const abs = {}, nums = {}; const counters = {}, started = {};
  for (const a of kids(numbering, 'abstractNum')) abs[at(a, 'abstractNumId')] = a;
  for (const n of kids(numbering, 'num')) nums[at(n, 'numId')] = n;
  function label(numPrs) {
    let numId = null, lvl = null;
    for (const p of numPrs) { if (numId === null) numId = at(kid(p, 'numId'), 'val'); if (lvl === null) lvl = at(kid(p, 'ilvl'), 'val'); }
    if (!numId || numId === '0' || !nums[numId]) return '';
    lvl = +(lvl || 0);
    const absId = at(kid(nums[numId], 'abstractNumId'), 'val'), a = abs[absId]; if (!a) return '';
    const over = l => kids(nums[numId], 'lvlOverride').find(o => +at(o, 'ilvl') === l);
    const level = l => kid(over(l), 'lvl') || kids(a, 'lvl').find(x => +at(x, 'ilvl') === l);
    const L = level(lvl); if (!L) return '';
    const fmt = at(kid(L, 'numFmt'), 'val') || 'decimal';
    if (fmt === 'none') return '';
    const c = counters[absId] ||= {};
    const startOf = l => +(at(kid(level(l), 'start'), 'val') ?? 1);
    if (!started[numId]) { started[numId] = 1; for (const o of kids(nums[numId], 'lvlOverride')) { const s = at(kid(o, 'startOverride'), 'val'); if (s !== null) c[+at(o, 'ilvl')] = +s - 1; } }
    c[lvl] = c[lvl] === undefined ? startOf(lvl) : c[lvl] + 1;
    for (const k of Object.keys(c)) if (+k > lvl) delete c[k];
    if (fmt === 'bullet') return '• ';
    return (at(kid(L, 'lvlText'), 'val') || '').replace(/%(\d)/g, (m, d) => fmtNum(c[d - 1] ?? startOf(d - 1), at(kid(level(d - 1), 'numFmt'), 'val'))) + ' ';
  }

  async function picture(rid, w, h, alt) {
    const t = relMap[rid]; const f = t && zip.file(t.startsWith('/') ? t.slice(1) : 'word/' + t.replace(/^\.\//, ''));
    return addImage(f ? await f.async('uint8array') : null, { name: t || '', alt, w, h });
  }
  const size = s => { const m = /([\d.]+)\s*(pt|in|cm|mm|px)?/.exec(s || ''); return m ? m[1] * ({ pt: 4 / 3, in: 96, cm: 37.8, mm: 3.78, px: 1 }[m[2] || 'pt']) : 0; };
  async function drawing(n) { // DrawingML or VML -> picture characters, or a marker for shapes Word draws itself
    let out = '';
    const ext = [...n.getElementsByTagName('*')].find(e => e.localName === 'extent');
    const w = ext ? at(ext, 'cx') / 9525 : 0, h = ext ? at(ext, 'cy') / 9525 : 0;
    const alt = at([...n.getElementsByTagName('*')].find(e => e.localName === 'docPr' || e.localName === 'cNvPr'), 'descr') || '';
    const all = [...n.getElementsByTagName('*')];
    const blips = all.filter(e => e.localName === 'blip' && at(e, 'embed'));
    if (blips.length) for (const b of blips) out += imgChar(await picture(at(b, 'embed'), blips.length === 1 ? w : 0, blips.length === 1 ? h : 0, alt));
    const vml = all.filter(e => e.localName === 'imagedata');
    if (!blips.length) for (const v of vml) { const st = at(v.parentElement, 'style') || ''; out += imgChar(await picture(at(v, 'id'), size(/(?:^|;)width:([^;]+)/.exec(st)?.[1]), size(/(?:^|;)height:([^;]+)/.exec(st)?.[1]), at(v, 'title') || '')); }
    const boxes = all.filter(e => e.localName === 'txbxContent');
    if (!out && !boxes.length && (w > 40 || h > 40)) out = imgChar(await addImage(null, { name: 'Word drawing', alt, w, h }));
    return { out, boxes };
  }

  const lines = [];
  async function para(p, sink) {
    const pPr = kid(p, 'pPr'); const sty = chain(at(kid(pPr, 'pStyle'), 'val') || (defaultP && at(defaultP, 'styleId')));
    const styName = sty.map(s => at(kid(s, 'name'), 'val') || '').join('|');
    const lab = label([pPr, ...sty.map(s => kid(s, 'pPr'))].map(x => kid(x, 'numPr')).filter(Boolean));
    const head = /heading|title/i.test(styName);
    let line = mk('', 0, { para: true, head }); const out = [line]; const later = [];
    if (lab) push(line, lab, 0);
    const nl = () => { line = mk('', 0, { para: false, head: false }); out.push(line); };
    const pStyR = sty.map(s => kid(s, 'rPr'));
    async function run(r) {
      const rPr = kid(r, 'rPr'); const rs = [rPr, ...chain(at(kid(rPr, 'rStyle'), 'val')).map(s => kid(s, 'rPr')), ...(head ? [] : pStyR)].filter(Boolean);
      const first = n => { for (const x of rs) { const e = kid(x, n); if (e) return e; } return null; };
      let bits = 0;
      if (on(first('b'))) bits |= BOLD;
      const hl = at(first('highlight'), 'val'), shd = at(kid(rPr, 'shd'), 'fill');
      if ((hl && hl !== 'none' && hl !== 'white') || (shd && !/^(auto|ffffff)$/i.test(shd))) bits |= HILITE;
      const col = at(kid(rPr, 'color'), 'val');
      if (col && col !== 'auto') { const n = parseInt(col, 16), c = [n >> 16, n >> 8 & 255, n & 255]; if (Math.max(...c) - Math.min(...c) > 70) bits |= COLOUR; }
      if (on(first('u'))) bits |= UNDER;
      const va = at(first('vertAlign'), 'val'), [so, sc] = va === 'subscript' ? [SUBO, SUBC] : va === 'superscript' ? [SUPO, SUPC] : ['', ''];
      const symFont = /^symbol$/i.test(at(first('rFonts'), 'ascii') || '');
      const add = s => { if (s) push(line, so + s + sc, bits); };
      for (const c of r.children) {
        const n = c.localName;
        if (n === 't') add(guard(symFont ? symbolFont(c.textContent) : c.textContent.replace(/[\uF020-\uF0FF]/g, symbolFont)));
        else if (n === 'tab') push(line, '\t', bits);
        else if (n === 'br' || n === 'cr') { if (at(c, 'type') !== 'page') nl(); }
        else if (n === 'noBreakHyphen') add('-');
        else if (n === 'sym') { const ch = String.fromCharCode(parseInt(at(c, 'char'), 16)); add(/symbol/i.test(at(c, 'font') || '') ? guard(symbolFont(ch)) : '\uFFFD'); }
        else if (n === 'drawing' || n === 'pict' || n === 'object') await draw(c, bits);
        else if (n === 'AlternateContent') await draw(c, bits);
      }
    }
    async function draw(c, bits) {
      let r = await drawing(c.localName === 'AlternateContent' ? kid(c, 'Choice') || c : c);
      if (r.out) push(line, r.out, bits);
      for (const b of r.boxes) later.push(b);
    }
    async function walk(n) {
      for (const c of n.children) {
        const k = c.localName;
        if (k === 'r') await run(c);
        else if (k === 'oMath' || k === 'oMathPara') {
          for (const m of k === 'oMath' ? [c] : kids(c, 'oMath')) mathPieces(omml(m)).forEach((s, i) => { if (i) nl(); push(line, wrapMath(s), 0); });
        } else if (['hyperlink', 'smartTag', 'ins', 'fldSimple', 'sdt', 'sdtContent', 'moveTo', 'dir', 'bdo'].includes(k)) await walk(c);
      }
    }
    await walk(p);
    sink.push(...out);
    for (const b of later) await blocks(b, sink);
  }
  async function table(t, sink) {
    const rows = [];
    for (const tr of [...kids(t, 'tr'), ...kids(t, 'sdt').flatMap(s => kids(kid(s, 'sdtContent'), 'tr'))]) {
      const cells = [];
      for (const tc of kids(tr, 'tc')) { const c = []; await blocks(tc, c); cells.push(c.filter(l => l.t.trim())); }
      rows.push(cells);
    }
    sink.push({ ...mk(''), table: rows });
  }
  async function blocks(n, sink) {
    for (const c of n.children) {
      if (c.localName === 'p') await para(c, sink);
      else if (c.localName === 'tbl') await table(c, sink);
      else if (['sdt', 'sdtContent', 'ins', 'customXml'].includes(c.localName)) await blocks(c, sink);
    }
  }
  await blocks(kid(doc, 'body'), lines);
  const notes = [];
  if (doc.getElementsByTagName('w:del').length) notes.push('This file has tracked changes. Deleted text was left out and inserted text was kept.');
  return { lines, notes, kind: 'docx' };
}
