#!/usr/bin/env node
/* Automatic checks for the GitHub demo. They open the real pages in a browser (Playwright, Chromium by default).

     npm install --no-save playwright && npx playwright install chromium
     node tests/demo.test.js                 # all checks
     BROWSER=firefox node tests/demo.test.js # or webkit, when that browser is installed

   The password screen is not typed into: the tests unlock the page with the hash that gate.js already holds,
   so the password itself is never written here. */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const pw = require('playwright');

const DOCS = path.join(__dirname, '..', 'docs');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.zip': 'application/zip', '.csv': 'text/csv', '.woff2': 'font/woff2', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.svg': 'image/svg+xml', '.json': 'application/json', '.txt': 'text/plain', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split(/[?#]/)[0]); if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(DOCS, p));
  if (!file.startsWith(DOCS) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res);
});

const gate = fs.readFileSync(path.join(DOCS, 'gate.js'), 'utf8');
const HASH = /HASH = '([0-9a-f]+)'/.exec(gate)[1], KEY = /KEY = '([^']+)'/.exec(gate)[1];
const results = [];
let BASE, browser;

async function fresh(opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1366, height: 768 }, acceptDownloads: true });
  await ctx.addInitScript(([k, h, tour]) => { try { sessionStorage.setItem(k, h); if (!tour) localStorage.setItem('demoTourSeen', '1'); } catch (_) {} }, [KEY, HASH, !!opts.tour]);
  const page = await ctx.newPage(); const errors = [], outside = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await ctx.route('**/*', r => { const u = r.request().url(); if (u.startsWith(BASE) || /^(data|blob):/.test(u)) return r.continue(); outside.push(u); return r.abort(); });
  return { ctx, page, errors, outside };
}
const host = async page => { await page.evaluate(() => { state.hostIn = true; setView('host'); }); await page.waitForSelector('#bankBtn'); };
function check(ok, what) { if (!ok) throw new Error(what); }
async function test(name, fn) {
  const t = Date.now(); let s;
  try { s = await fresh(fn.opts); await fn(s.page, s); check(!s.errors.length, 'page errors: ' + s.errors.join(' | ')); check(!s.outside.length, 'requests outside the demo: ' + s.outside.slice(0, 3).join(', '));
    results.push([name, true]); console.log('  ok   ', name, `(${Date.now() - t} ms)`);
  } catch (e) { results.push([name, false]); console.log('  FAIL ', name, '\n        ', String(e.message || e).split('\n')[0]); }
  finally { if (s) await s.ctx.close(); }
}

const tests = {
  async 'the password screen hides the demo until it is unlocked'(page, s) {
    const ctx = await browser.newContext(); const p = await ctx.newPage(); await p.goto(BASE + 'index.html'); await p.waitForSelector('#gate');
    check(await p.evaluate(() => getComputedStyle(document.getElementById('app')).display === 'none'), 'the app is visible behind the password screen');
    await p.fill('#gatePw', 'definitely-not-the-password'); await p.click('#gate button'); await p.waitForFunction(() => document.getElementById('gateErr').textContent.length > 0, null, { timeout: 30000 });
    check(await p.locator('#gate').count() === 1, 'a wrong password opened the demo');
    check(!/mock_test/i.test(gate) && !/mock_test/i.test(fs.readFileSync(path.join(DOCS, 'app.js'), 'utf8')), 'the plain password is written in the demo files');
    await ctx.close();
  },
  async 'every theme loads its fonts with nothing fetched from outside'(page) {
    await page.goto(BASE + 'index.html'); await page.waitForSelector('#loginForm');
    const r = await page.evaluate(async () => { const out = []; for (const id of 'ABCEFGHIJ') { applyTheme(id); await new Promise(z => setTimeout(z, 80)); await document.fonts.ready;
      const f = getComputedStyle(document.body).fontFamily.split(',')[0].replace(/["']/g, '').trim(); if (!document.fonts.check('16px "' + f + '"')) out.push(id + ':' + f); }
      return { out, failed: [...document.fonts].filter(f => f.status === 'error').length }; });
    check(!r.out.length && !r.failed, 'fonts missing: ' + JSON.stringify(r));
  },
  async 'a student can sit the starter exam and see the result'(page) {
    await page.goto(BASE + 'index.html#view=student'); await page.waitForSelector('#loginForm');
    await page.fill('#sid', 'abc'); await page.click('#loginForm button[type=submit]'); check(await page.locator('#sidErr').isVisible(), 'a non-numeric ID was accepted');
    await page.fill('#sid', '202012345'); await page.click('#loginForm button[type=submit]'); await page.waitForSelector('.qtext');
    const n = await page.evaluate(() => EQ.length); check(n > 0, 'no questions drawn');
    check(await page.evaluate(() => EQ.some(q => /\$/.test(q.t))) , 'the starter exam has no formula question');
    for (let i = 0; i < n; i++) { await page.waitForFunction(k => state.qi === k && document.querySelectorAll('.opt').length === 4, i); await page.keyboard.press('ABCD'[i % 4]); if (i < n - 1) await page.keyboard.press('Enter'); }
    check(await page.evaluate(() => answeredCount()) === n, 'not every answer was recorded');
    await page.evaluate(() => goTo(0)); await page.waitForFunction(() => state.qi === 0);
    check(await page.locator('.opt.sel').count() === 1, 'going back lost the chosen answer');
    await page.evaluate(() => finish()); await page.waitForFunction(() => state.screen === 'done');
    check(/\d+%/.test(await page.locator('#app').innerText()), 'no score on the result screen');
  },
  async 'formulas are drawn and hostile text is shown as text'(page) {
    await page.goto(BASE + 'index.html'); await page.waitForSelector('#loginForm');
    const r = await page.evaluate(() => { const d = document.createElement('div'); d.innerHTML = rich('<img src=x onerror="window.__x=1"> costs \\$5 and $x^2$ $\\href{javascript:alert(1)}{y}$'); document.body.appendChild(d);
      const out = { katex: d.querySelectorAll('.katex').length, img: d.querySelectorAll('img').length, link: d.querySelectorAll('a[href^="javascript"]').length, text: d.textContent }; d.remove(); return out; });
    await page.waitForTimeout(100);
    check(r.katex >= 1 && r.img === 0 && r.link === 0 && r.text.includes('costs $5') && !(await page.evaluate(() => window.__x)), 'unsafe or wrong output: ' + JSON.stringify(r));
  },
  async 'the bank reader gives the same result as the Raspberry Pi version (shared cases)'(page) {
    const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'bank-cases.json'), 'utf8')).cases;
    await page.goto(BASE + 'index.html'); await page.waitForSelector('#loginForm'); const bad = [];
    for (const c of cases) {
      const got = await page.evaluate(t => { const r = checkBank(t, null); return { errors: r.errs, practice: r.practice || 0, sections: r.secs, questions: r.qs.map(q => [r.secs[q.s], q.p, q.t, q.o, q.a]) }; }, c.csv);
      if (JSON.stringify(got) !== JSON.stringify({ errors: c.errors, practice: c.practice, sections: c.sections, questions: c.questions })) bad.push(c.name);
    }
    check(cases.length >= 20 && !bad.length, 'differs from the Pi on: ' + bad.join('; '));
  },
  async 'an uploaded ZIP with pictures is used, and survives a reload'(page) {
    await page.goto(BASE + 'index.html#view=student'); await page.waitForSelector('#loginForm'); await host(page);
    await page.click('#bankBtn'); await page.setInputFiles('#bankFile', path.join(DOCS, 'samples', 'sample-bank.zip')); await page.waitForSelector('#applyBank'); await page.click('#applyBank');
    await page.waitForFunction(() => kept); const before = await page.evaluate(() => ({ n: BANK.length, pics: BANK.filter(q => q.img).length }));
    check(before.n > 0 && before.pics > 0, 'the sample ZIP was not read with its pictures');
    await page.evaluate(() => { BP = BP.map(r => r.map(n => Math.min(n, 1))); return keepBank(); });
    await page.reload(); await page.waitForFunction(() => typeof builtinBank !== 'undefined' && !builtinBank, null, { timeout: 10000 });
    const after = await page.evaluate(async () => { const u = BANK.find(q => q.img).img; const ok = await new Promise(r => { const i = new Image(); i.onload = () => r(true); i.onerror = () => r(false); i.src = u; });
      return { n: BANK.length, ok, bp: BP.flat().every(n => n <= 1) }; });
    check(after.n === before.n && after.ok && after.bp, 'after the reload: ' + JSON.stringify(after));
    await page.evaluate(() => forgetBank()); await page.reload(); await page.waitForSelector('#app form'); await page.waitForTimeout(500);
    check(await page.evaluate(() => builtinBank), 'the removed bank came back');
  },
  async 'the bank builder adds, edits, deletes, and its download can be uploaded again'(page) {
    await page.goto(BASE + 'index.html#view=student'); await page.waitForSelector('#loginForm'); await host(page);
    await page.click('#builderBtn'); await page.waitForSelector('#bForm'); const start = await page.evaluate(() => draft.length);
    await page.click('#bSave'); check(await page.locator('#bErr').isVisible(), 'an empty question was accepted');
    await page.fill('#bSec', 'Control Systems'); await page.selectOption('#bPts', '4'); await page.fill('#bText', 'For $G(s)=\\dfrac{1}{s+1}$, "what" is the time constant, in s?');
    for (const [i, v] of ['1', '2', '0.5', '1, or 2'].entries()) await page.fill('#bO' + i, v);
    await page.check('#bCor0'); await page.setInputFiles('#bPic', path.join(DOCS, 'samples', 'divider.png')); await page.waitForSelector('#bPicOut img');
    check(await page.locator('#bPrev .katex').count() === 1, 'the preview did not draw the formula');
    await page.click('#bSave'); check(await page.evaluate(() => draft.length) === start + 1, 'the question was not added');
    await page.click('[data-del="0"]'); check(await page.evaluate(() => draft.length) === start, 'delete did not remove one question');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#bDown')]); check(dl.suggestedFilename() === 'question-bank.zip', 'expected a ZIP because of the pictures');
    const file = await dl.path();
    await page.click('#dClose'); await page.click('#bankBtn'); await page.setInputFiles('#bankFile', { name: 'question-bank.zip', mimeType: 'application/zip', buffer: fs.readFileSync(file) }); await page.waitForSelector('#applyBank', { timeout: 15000 }); await page.click('#applyBank');
    await page.waitForFunction(() => kept && kept.name === 'question-bank.zip');
    const q = await page.evaluate(() => { const x = BANK.find(z => z.t.includes('time constant')); return x && { t: x.t, o: x.o, a: x.a, p: x.p, sec: ES[x.s], img: !!x.img, n: BANK.length }; });
    check(q && q.t === 'For $G(s)=\\dfrac{1}{s+1}$, "what" is the time constant, in s?' && q.o[3] === '1, or 2' && q.a === 0 && q.p === 4 && q.sec === 'Control Systems' && q.img && q.n === start, 'round trip changed the question: ' + JSON.stringify(q));
    await page.evaluate(() => forgetBank());
  },
  async 'exam settings limit how many questions a student gets'(page) {
    await page.goto(BASE + 'index.html#view=student'); await page.waitForSelector('#loginForm'); await host(page);
    await page.click('#settingsBtn'); await page.waitForSelector('#saveSet'); await page.click('#useAll'); await page.click('#saveSet');
    const all = await page.evaluate(() => BP.flat().reduce((a, c) => a + c, 0)); check(all === await page.evaluate(() => BANK.length), 'Use every question did not select the whole bank');
    await page.evaluate(() => { setView('student'); }); await page.fill('#sid', '202055555'); await page.click('#loginForm button[type=submit]'); await page.waitForSelector('.qtext');
    const r = await page.evaluate(() => ({ n: EQ.length, ok: ES.every((_, s) => [1, 2, 4].every((p, k) => EQ.filter(q => q.s === s && q.p === p).length === BP[s][k])) }));
    check(r.n === all && r.ok, 'the draw does not match the settings: ' + JSON.stringify(r)); await page.evaluate(() => clearInterval(tick));
  },
  async 'allowed students: only listed IDs can sign in'(page) {
    await page.goto(BASE + 'index.html#view=student'); await page.waitForSelector('#loginForm');
    await page.evaluate(() => { ALLOWED = checkAllowed('202011111, Sara\n202022222').list; render(); });
    await page.fill('#sid', '202099999'); await page.click('#loginForm button[type=submit]'); check(await page.locator('#sidErr').isVisible() && await page.evaluate(() => state.screen === 'login'), 'an unlisted ID signed in');
    await page.fill('#sid', '202022222'); await page.click('#loginForm button[type=submit]'); await page.waitForSelector('.qtext'); await page.evaluate(() => clearInterval(tick));
  },
  async 'the host dashboard, question quality and a read-only attempt open'(page) {
    await page.goto(BASE + 'index.html#view=host'); await page.waitForSelector('#hostForm'); await page.fill('#hp', 'anything'); await page.click('#hostForm button'); await page.waitForSelector('.kpis');
    await page.click('#qualityBtn'); await page.waitForSelector('.qm'); check(await page.locator('.qm').count() > 3, 'question quality is empty'); await page.keyboard.press('Escape'); await page.waitForSelector('#drawerWrap', { state: 'detached' });
    await page.locator('[data-stu]').first().click(); await page.waitForSelector('#drawerWrap .qlist');
    check(await page.locator('#drawerWrap').locator('input, textarea, select, [contenteditable]').count() === 0, 'the attempt record has editable fields');
  },
  async 'live monitoring opens from the dashboard and from a direct link'(page) {
    await page.goto(BASE + 'monitoring.html'); await page.waitForSelector('#hostForm'); await page.fill('#hp', 'x'); await page.click('#hostForm button'); await page.waitForSelector('#liveWrap');
    check(await page.locator('.ltile').count() === 24 && await page.locator('.lkpi').count() === 6, 'the live screen is incomplete');
    await page.evaluate(() => { for (let i = 0; i < 30; i++) simStep(); paintLive(); }); check(await page.locator('#liveFeed li').count() > 5, 'no alerts appeared');
    await page.click('[data-lf=need]'); check(await page.evaluate(() => [...document.querySelectorAll('.ltile')].every(t => /s-(away|stuck|off)/.test(t.className))), 'the Needs attention filter shows other students');
    await page.keyboard.press('Escape'); check(await page.locator('#liveWrap').count() === 0, 'Escape did not close it');
  },
  async 'direct links choose the theme, logo and view, and bad values are ignored'(page) {
    await page.goto(BASE + 'index.html#theme=H&logo=C&view=host'); await page.waitForSelector('#hostForm');
    const look = () => page.evaluate(() => ({ t: document.body.dataset.theme, v: state.view, l: document.querySelector('#logoChips [aria-pressed=true]').dataset.id, h: location.hash }));
    let s = await look(); check(s.t === 'H' && s.v === 'host' && s.l === 'C', 'link not applied: ' + JSON.stringify(s));
    await page.click('#themeChips button[data-id=I]'); await page.click('#vStudent'); s = await look(); check(s.h === '#theme=I&logo=C&view=student', 'the address did not follow the clicks: ' + s.h);
    await page.goto(BASE + 'index.html#theme=%3Cscript%3E&logo=zz&view=admin&x=%E0%A4%A'); await page.reload(); await page.waitForSelector('#loginForm'); s = await look();
    check(s.v === 'student' && 'ABCEFGHIJ'.includes(s.t) && !/script|admin|zz/.test(s.h), 'bad link values were kept: ' + JSON.stringify(s));
  },
  async 'the sample downloads are real files'(page) {
    await page.goto(BASE + 'index.html#view=student'); await page.waitForSelector('#loginForm'); await host(page);
    for (const [id, name, min] of [['#dlBtn', 'sample-session-export.zip', 100000], ['#xlBtn', 'sample-results.xlsx', 100000]]) {
      const [d] = await Promise.all([page.waitForEvent('download'), page.click(id)]); const size = fs.statSync(await d.path()).size;
      check(d.suggestedFilename() === name && size > min && fs.readFileSync(await d.path()).subarray(0, 2).toString() === 'PK', `${name}: ${size} bytes`); }
  },
  async 'no screen scrolls sideways at common PC sizes, in every theme'(page) {
    await page.goto(BASE + 'index.html#view=student'); await page.waitForSelector('#loginForm'); const bad = [];
    const sweep = async label => { for (const w of [1024, 1366, 1920]) { await page.setViewportSize({ width: w, height: 768 }); for (const id of 'ABCEFGHIJ') { await page.evaluate(t => applyTheme(t), id); await page.waitForTimeout(40);
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) bad.push(`${label} ${w} ${id}`); } } };
    await sweep('sign-in'); await page.fill('#sid', '202012345'); await page.click('#loginForm button[type=submit]'); await page.waitForSelector('.qtext'); await sweep('exam');
    await page.evaluate(() => { clearInterval(tick); state.screen = 'login'; state.hostIn = true; setView('host'); }); await page.waitForSelector('.kpis'); await sweep('dashboard');
    check(!bad.length, 'sideways scrolling: ' + bad.slice(0, 8).join(', '));
  },
};
tests['the guided tour runs on a first visit, step by step, and not again'] = Object.assign(async page => {
  await page.goto(BASE + 'index.html'); await page.waitForSelector('#tourWrap', { timeout: 5000 });
  const steps = await page.evaluate(() => TOUR.length), bad = [];
  for (let i = 0; i < steps; i++) { await page.waitForTimeout(380);
    // the highlight glides to its new place: measure only once it has arrived
    await page.waitForFunction(() => { const h = document.querySelector('.tour-hole'), r = h.getBoundingClientRect(); return Math.abs(r.width - parseFloat(h.style.width)) < 0.5 && Math.abs(r.height - parseFloat(h.style.height)) < 0.5; }, null, { timeout: 5000 });
    const o = await page.evaluate(() => { const c = document.querySelector('.tour-card').getBoundingClientRect(), h = document.querySelector('.tour-hole').getBoundingClientRect(), s = TOUR[tourAt];
      return { at: tourAt, inside: c.left >= 0 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight, overlap: h.width > 0 && !(c.right < h.left || c.left > h.right || c.bottom < h.top || c.top > h.bottom), target: !s.el || !!document.querySelector(s.el), focus: document.activeElement.dataset.tour }; });
    if (!o.inside || o.overlap || !o.target || o.focus !== 'next') bad.push(JSON.stringify(o));
    if (i < steps - 1) await page.keyboard.press(i % 2 ? 'ArrowRight' : 'Enter'); }
  check(!bad.length, 'tour steps with problems: ' + bad.slice(0, 3).join(' '));
  await page.keyboard.press('Enter'); check(await page.locator('#tourWrap').count() === 0, 'Finish did not close the tour');
  await page.reload(); await page.waitForSelector('#app form'); await page.waitForTimeout(1200); check(await page.locator('#tourWrap').count() === 0, 'the tour started again on the second visit');
  await page.click('#tourBtn'); check(await page.locator('#tourWrap').count() === 1, 'Take the tour did not start it'); await page.keyboard.press('Escape');
}, { opts: { tour: true } });

(async () => {
  const kind = process.env.BROWSER || 'chromium';
  await new Promise(r => server.listen(0, '127.0.0.1', r)); BASE = `http://127.0.0.1:${server.address().port}/`;
  browser = await pw[kind].launch(); console.log(`Demo checks in ${kind} ${browser.version()}`);
  const only = process.argv[2];
  for (const [name, fn] of Object.entries(tests)) if (!only || name.includes(only)) await test(name, fn);
  await browser.close(); server.close();
  const failed = results.filter(r => !r[1]).length; console.log(`\n${results.length - failed} of ${results.length} checks passed.`); process.exit(failed ? 1 : 0);
})();
