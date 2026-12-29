#!/usr/bin/env node
/* A whole exam day in a real browser, against a fresh copy of the server with made-up data:
   host signs in, uploads the sample bank and opens the exam; a student signs in, answers, goes back, submits and
   sees the result; the host sees the attempt (read-only), watches the live monitor, closes the exam and downloads
   the results. GitHub runs this in Chromium, Firefox and WebKit after every change.

     npm install --no-save playwright && npx playwright install chromium
     node tests/browser_smoke.js                  # BROWSER=firefox or webkit to use another engine
*/
'use strict';
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pw = require('playwright');

const ROOT = path.join(__dirname, '..'), PORT = 18000 + Math.floor(Math.random() * 1000), U = `http://127.0.0.1:${PORT}`, PASSWORD = 'smoke test password 41';
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ee-smoke-'));
const step = (ok, what) => { if (!ok) throw new Error(what); console.log('  ok   ', what); };

(async () => {
  execFileSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); from exam_core import Exam; Exam(sys.argv[2]).set_password(sys.argv[3])', path.join(ROOT, 'app'), data, PASSWORD]);
  const server = spawn('python3', [path.join(ROOT, 'app', 'server.py'), '--host', '127.0.0.1', '--port', String(PORT), '--data', data], { stdio: 'ignore' });
  let browser, failed = false;
  try {
    for (let i = 0; i < 50; i++) { try { if ((await fetch(U + '/api/info')).ok) break; } catch (_) {} await new Promise(r => setTimeout(r, 200)); }
    const kind = process.env.BROWSER || 'chromium'; browser = await pw[kind].launch(); console.log(`Exam day walk-through in ${kind} ${browser.version()}`);
    const errors = [], outside = [];
    const open = async () => { const c = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true }); const p = await c.newPage();
      p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error' && !/status of (401|403|409|429)/.test(m.text())) errors.push(m.text()); });
      p.on('request', r => { if (!r.url().startsWith(U) && !/^(data|blob):/.test(r.url())) outside.push(r.url()); }); return p; };

    const host = await open();
    await host.goto(U + '/host'); await host.fill('#hp', 'a wrong password'); await host.click('#hostForm button[type=submit]'); await host.waitForTimeout(600);
    step(await host.locator('.dash').count() === 0, 'a wrong host password is refused');
    await host.fill('#hp', PASSWORD); await host.click('#hostForm button[type=submit]'); await host.waitForSelector('.dash');
    step(true, 'the host signs in');
    await host.click('#bankBtn'); await host.waitForSelector('#bankFile', { state: 'attached' }); await host.setInputFiles('#bankFile', path.join(ROOT, 'app', 'static', 'sample-questions.csv')); await host.waitForFunction(() => state.ov && state.ov.bank.questions > 0);
    const bank = await host.evaluate(() => state.ov.bank.questions); step(bank >= 10, `the sample bank is uploaded (${bank} questions)`);
    await host.keyboard.press('Escape'); await host.waitForSelector('#drawerWrap', { state: 'detached' });
    await host.click('#openBtn'); await host.click('.modal button[type=submit]'); await host.waitForFunction(() => state.ov && state.ov.session.status === 'open');
    step(true, 'the exam is opened');

    const stu = await open();
    await stu.goto(U + '/'); await stu.waitForSelector('#loginForm'); await stu.fill('#sid', '12'); await stu.click('#loginForm button[type=submit]'); await stu.waitForSelector('#loginErr:not([hidden])');
    step(true, 'a student ID that is too short is refused');
    await stu.fill('#sid', '202100417'); await stu.click('#loginForm button[type=submit]'); await stu.waitForSelector('#startForm'); await stu.check('#agree'); await stu.click('#startBtn'); await stu.waitForSelector('#qcard .opt');
    const total = await stu.evaluate(() => state.cur.total); step(total > 0, `the student starts an exam of ${total} questions`);
    step(await stu.evaluate(() => !('correct' in state.cur) && !JSON.stringify(state.cur).includes('"is_correct"')), 'the page is not told the correct answers');
    for (let n = 1; n <= total; n++) { await stu.waitForFunction(k => state.cur.n === k && document.querySelectorAll('#qcard .opt').length === 4, n); await stu.locator('#qcard .opt').nth(n % 4).click(); if (n < total) await stu.click('[data-act=next]'); }
    await stu.click('[data-act=prev]'); await stu.waitForFunction(k => state.cur.n === k, total - 1);
    step(await stu.locator('#qcard .opt.sel').count() === 1, 'going back shows the answer chosen earlier');
    await stu.click('[data-act=next]'); await stu.waitForFunction(k => state.cur.n === k, total); await stu.click('[data-act=next]'); await stu.waitForSelector('.modal'); await stu.click('.modal button[type=submit]'); await stu.waitForSelector('.done');
    step(/\d+\s*%/.test(await stu.locator('#app').innerText()), 'the student submits and sees the result');
    const again = await open(); await again.goto(U + '/'); await again.fill('#sid', '202100417'); await again.click('#loginForm button[type=submit]'); await again.waitForSelector('#startForm'); await again.check('#agree'); await again.click('#startBtn'); await again.waitForFunction(() => /already submitted/i.test(document.body.innerText), null, { timeout: 10000 });
    step(await again.locator('#qcard').count() === 0, 'the same ID cannot start a second attempt');

    await host.reload(); await host.waitForSelector('[data-att]'); await host.click('#liveBtn'); await host.waitForSelector('#liveWrap .ltile');
    step(await host.locator('#liveWrap .ltile').count() === 1, 'live monitoring shows the student'); await host.click('#liveBack');
    await host.locator('[data-att]').first().click(); await host.waitForSelector('.qlist');
    step(await host.locator('.qlist').locator('input, textarea, select, [contenteditable]').count() === 0 && await host.locator('.qlist li').count() === total, 'the attempt opens as a read-only record of every question');
    await host.keyboard.press('Escape'); await host.waitForSelector('#drawerWrap', { state: 'detached' });
    await host.click('#closeBtn'); await host.click('.modal button[type=submit]'); await host.waitForSelector('#newBtn');
    const [zip] = await Promise.all([host.waitForEvent('download'), host.click('#dlBtn')]); const zf = await zip.path();
    step(/\.zip$/.test(zip.suggestedFilename()) && fs.statSync(zf).size > 20000 && fs.readFileSync(zf).subarray(0, 2).toString() === 'PK', `the results download as a ZIP (${zip.suggestedFilename()})`);
    const wide = []; for (const w of [1024, 1366, 1920]) { await host.setViewportSize({ width: w, height: 768 }); await host.waitForTimeout(150); if (await host.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) wide.push(w); }
    step(!wide.length, 'the dashboard does not scroll sideways at 1024, 1366 and 1920 wide');
    step(!errors.length, 'no errors in the pages' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
    step(!outside.length, 'nothing was requested from outside the Pi' + (outside.length ? ': ' + outside[0] : ''));
    console.log('\nAll steps passed.');
  } catch (e) { failed = true; console.log('  FAIL ', String(e.message || e).split('\n').slice(0, 4).join('\n         ')); }
  finally { if (browser) await browser.close(); server.kill(); try { fs.rmSync(data, { recursive: true, force: true }); } catch (_) {} }
  process.exit(failed ? 1 : 0);
})();
