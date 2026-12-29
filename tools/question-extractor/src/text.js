// Shared text helpers. A "line" is {t, f, ...}: text plus one format bitmask per character.
// Pictures inside text are single private-use characters (IMG0 + picture number).
export const BOLD = 1, HILITE = 2, COLOUR = 4, UNDER = 8;
export const IMG0 = 0xE000, IMG_MAX = 0xEFEF - 0xE000;
export const SUBO = '\uEFF0', SUBC = '\uEFF1', SUPO = '\uEFF2', SUPC = '\uEFF3';
export const IMG_RE = /[\uE000-\uEFEF]/g;
export const imgChar = id => String.fromCharCode(IMG0 + id);
export const imgId = ch => ch.charCodeAt(0) - IMG0;
export const hasImg = t => /[\uE000-\uEFEF]/.test(t);
export const stripImgs = t => t.replace(IMG_RE, '');

const SUB = { ...zip('0123456789+-−=()', '₀₁₂₃₄₅₆₇₈₉₊₋₋₌₍₎') };
const SUP = { ...zip('0123456789+-−–=()n', '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁻⁼⁽⁾ⁿ') };
function zip(a, b) { const o = {}, B = [...b]; [...a].forEach((c, i) => { o[c] = B[i]; }); return o; }

// Characters stored with the old "Symbol" font (Greek letters and maths signs).
const SYMBOL = zip('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ', 'αβχδεφγηιϕκλμνοπθρστυϖωξψζΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ');
Object.assign(SYMBOL, { '\xA3': '≤', '\xA5': '∞', '\xB0': '°', '\xB1': '±', '\xB3': '≥', '\xB4': '×', '\xB6': '∂', '\xB7': '•', '\xB8': '÷', '\xB9': '≠', '\xBA': '≡', '\xBB': '≈', '\xC5': '⊕', '\xD1': '∇', '\xD6': '√', '\xD7': '⋅', '\xF2': '∫', '\xE5': '∑', '\xD0': '∠', '\xAE': '→', '\xDE': '⇒', '-': '−' });
export function symbolFont(s) {
  return [...s].map(c => { const n = c.charCodeAt(0); const k = n >= 0xF000 && n <= 0xF0FF ? String.fromCharCode(n - 0xF000) : c; return SYMBOL[k] || (n >= 0xF000 && n <= 0xF0FF && n - 0xF000 < 0x7F ? k : c); }).join('');
}
// A private-use character in the source would be mistaken for a picture; show it as unreadable instead.
export const guard = s => s.replace(/[\uF020-\uF0FF]/g, c => { const m = symbolFont(c); return m === c ? '\uFFFD' : m; }).replace(/[\uE000-\uEFFF]/g, '\uFFFD').replace(/[\u200B\u200C\u200D\u2060\uFEFF\u00AD]/g, '').replace(/[\u00A0\u2000-\u200A\u202F\u205F]/g, ' ').replace(/\$/g, '\\$');

const TEX = { 'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'ε': 'varepsilon', 'ϵ': 'epsilon', 'ζ': 'zeta', 'η': 'eta', 'θ': 'theta', 'κ': 'kappa', 'λ': 'lambda', 'μ': 'mu', 'µ': 'mu', 'ν': 'nu', 'ξ': 'xi', 'π': 'pi', 'ρ': 'rho', 'σ': 'sigma', 'τ': 'tau', 'φ': 'varphi', 'ϕ': 'phi', 'χ': 'chi', 'ψ': 'psi', 'ω': 'omega', 'Γ': 'Gamma', 'Δ': 'Delta', 'Θ': 'Theta', 'Λ': 'Lambda', 'Π': 'Pi', 'Σ': 'Sigma', 'Φ': 'Phi', 'Ψ': 'Psi', 'Ω': 'Omega', '×': 'times', '·': 'cdot', '⋅': 'cdot', '∙': 'cdot', '∞': 'infty', '≤': 'le', '≥': 'ge', '≠': 'ne', '≈': 'approx', '±': 'pm', '∂': 'partial', '∇': 'nabla', '→': 'to', '⇒': 'Rightarrow', '⟺': 'Leftrightarrow', '∫': 'int', '∬': 'iint', '∭': 'iiint', '∮': 'oint', '∑': 'sum', '∏': 'prod', '∠': 'angle', '⊕': 'oplus', '∈': 'in', '÷': 'div', '√': 'surd', '∝': 'propto', '⋯': 'cdots', '…': 'ldots', '∗': 'ast', '∘': 'circ' };
export function tex(s) {
  return [...s.normalize('NFKC')].map(c => TEX[c] ? '\\' + TEX[c] + ' ' : c === '\\' ? '\\backslash ' : '#%&_{}$'.includes(c) ? '\\' + c : c === '^' ? '\\hat{}' : c === '~' ? '\\sim ' : c === '−' ? '-' : c === '°' ? '^{\\circ}' : c === "'" ? "'" : c).join('');
}
const plain = s => s.replace(/\\\$/g, '$');

// Turn sub/superscript markers into Unicode where it reads well, otherwise into $...$.
export function finish(t) {
  t = t.replace(/\uEFF1\uEFF0|\uEFF3\uEFF2/g, '');
  t = t.replace(/([\uEFF0\uEFF2])(\s*)([^\uEFF0-\uEFF3]*?)(\s*)([\uEFF1\uEFF3])/g, (m, o, a, x, b, c) => x ? a + o + x + c + b : a + b);
  t = t.replace(/((?<![A-Za-z\u0370-\u03FF])[A-Za-z\u0370-\u03FF]{1,3})?((?:\uEFF0[^\uEFF1]*\uEFF1|\uEFF2[^\uEFF3]*\uEFF3)+)/g, (m, base = '', parts) => {
    const list = [...parts.matchAll(/([\uEFF0\uEFF2])([^\uEFF1\uEFF3]*)/g)].map(p => [p[1] === SUBO, p[2]]);
    if (list.some(([, x]) => hasImg(x))) return base + list.map(([sub, x]) => (sub ? '_' : '^') + '(' + x + ')').join('');
    if (list.every(([sub, x]) => [...x].every(c => (sub ? SUB : SUP)[c]))) return base + list.map(([sub, x]) => [...x].map(c => (sub ? SUB : SUP)[c]).join('')).join('');
    return '$' + tex(base).trim() + list.map(([sub, x]) => {
      const inner = x.replace(/(?<!\\)\$/g, ''), isTex = inner !== x;
      return (sub ? '_' : '^') + '{' + (isTex ? inner : sub && /[A-Za-z]{2}/.test(x) ? '\\text{' + plain(x).replace(/[#%&_{}$^~\\]/g, '') + '}' : tex(plain(x)).trim()) + '}';
    }).join('') + '$';
  });
  return t.replace(/[\uEFF0-\uEFF3]/g, '').replace(/¹[⁄/]?₂/g, '½').replace(/¹[⁄/]?₄/g, '¼').replace(/³[⁄/]?₄/g, '¾');
}
export const squash = t => t.replace(/[ \t\u00A0]+/g, ' ').replace(/ *\n */g, '\n').trim();

export const mk = (t, bits = 0, extra = {}) => ({ t, f: new Array(t.length).fill(bits), ...extra });
export function push(line, t, bits = 0) { line.t += t; for (let i = 0; i < t.length; i++) line.f.push(bits); }
export function cut(line, a, b = line.t.length) {
  while (a < b && /\s/.test(line.t[a])) a++;
  while (b > a && /\s/.test(line.t[b - 1])) b--;
  return { ...line, t: line.t.slice(a, b), f: line.f.slice(a, b) };
}
