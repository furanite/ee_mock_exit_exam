import katex from 'katex';
import { extract } from './core.js';
import { openPdf, renderPage, crop, pngBytes } from './pdf.js';
import { S, SECTIONS, addImage, addFile, removeFile, check, status, counts, fileOf, sectionOf, pointsOf, tokens, TOKEN, isSymbol, markDuplicates } from './model.js';
import { examZip, workbook, saveFile, download, unb64 } from './export.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (s, r = document) => r.querySelector(s);
const L = i => 'ABCDEFGH'[i];
const WORD = { fix: 'Needs fixing', look: 'Needs checking', ready: 'Ready', out: 'Left out' };
const ui = { cur: null, filter: 'all', file: 0, find: '', busy: '', page: 0, msg: '' };

// Text as students will see it: $...$ is drawn as a formula, [pic n] as the picture itself.
function rich(t) {
  return String(t ?? '').replace(/\\\$/g, '\u0001').split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g).map((p, i) => {
    if (i % 2) { const d = p.startsWith('$$'); try { return katex.renderToString(p.slice(d ? 2 : 1, d ? -2 : -1).replace(/\u0001/g, '\\$'), { throwOnError: false, displayMode: d, trust: false, strict: 'ignore', maxExpand: 300 }); } catch { /* fall through */ } }
    return esc(p).replace(/\u0001/g, '$').replace(/\n/g, '<br>').replace(TOKEN, (m, n) => S.imgs[n] && S.imgs[n].url ? `<img class="inl" src="${S.imgs[n].url}" alt="picture ${n}">` : `<b class="bad">${m}</b>`);
  }).join('');
}
const shown = () => S.qs.filter(q => (!ui.file || q.file === ui.file) && (ui.filter === 'all' || status(q) === ui.filter) && (!ui.find || (q.text + ' ' + q.options.join(' ') + ' ' + q.no).toLowerCase().includes(ui.find.toLowerCase())));
const cur = () => S.qs.find(q => q.id === ui.cur) || null;

/* ---------- reading files ---------- */
async function readFiles(list) {
  for (const file of list) {
    if (/\.json$/i.test(file.name)) { await openSaved(file); continue; }
    ui.busy = `Reading ${file.name}`; draw();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer()), base = S.imgs.length;
      const r = await extract(file.name, bytes, async (b, m) => addImage(b, m) - base, m => { ui.busy = `${file.name}: ${m}`; $('#busy') && ($('#busy').textContent = ui.busy); });
      const f = addFile(file.name, r, bytes, base);
      if (!r.questions.length) ui.msg = `No questions were found in ${file.name}. The tool looks for numbered questions followed by options labelled A, B, C, D.`;
      if (!ui.cur) { const first = S.qs.find(q => q.file === f.id); ui.cur = first ? first.id : null; }
    } catch (e) {
      console.error(e); const m = String(e.message || e);
      ui.msg = `${file.name} could not be read. ` + (!file.size ? 'The file is empty.' : /password/i.test(m) || e.name === 'PasswordException' ? 'It is protected by a password. Save a copy without the password and add that.' : /zip|central directory/i.test(m) ? 'The file is damaged or incomplete. Open it in Word, save it again and add the new file.' : /PDF|XRef|stream/i.test(m) && !/Word/.test(m) ? 'This PDF is damaged and cannot be opened. Try saving or printing it to a new PDF.' : m);
    }
  }
  ui.busy = ''; draw();
}
async function openSaved(file) {
  try {
    const d = JSON.parse(await file.text()); if (d.app !== 'question-extractor') throw new Error('This is not a file saved by this tool.');
    S.nextId = d.nextId; S.qs = d.qs; S.imgs = d.imgs.map(i => { const bytes = i.bytes ? unb64(i.bytes) : null; return { ...i, bytes, url: bytes ? URL.createObjectURL(new Blob([bytes], { type: i.mime })) : '' }; });
    S.files = []; for (const f of d.files) { const bytes = f.bytes ? unb64(f.bytes) : null; S.files.push({ ...f, bytes, doc: bytes ? await openPdf(bytes) : null }); }
    ui.cur = S.qs[0] ? S.qs[0].id : null; ui.msg = `Opened ${file.name}: ${S.qs.length} questions.`;
  } catch (e) { ui.msg = `${file.name} could not be opened. ${e.message}`; }
}

/* ---------- drawing the screen ---------- */
function draw() {
  const c = counts(), app = $('#app'), q = cur();
  if (!S.files.length && !ui.busy) { app.innerHTML = home(); bindHome(); return; }
  const list = shown();
  app.innerHTML = `
  <header><div class="brand"><b>Question extractor</b><span>EE mock exit exam</span></div>
    <div class="tally">${['fix', 'look', 'ready', 'out'].map(k => `<button class="pill ${k} ${ui.filter === k ? 'on' : ''}" data-filter="${k}"><i></i>${c[k]} ${WORD[k].toLowerCase()}</button>`).join('')}<button class="pill ${ui.filter === 'all' ? 'on' : ''}" data-filter="all">All ${S.qs.length}</button></div>
    <div class="acts"><button id="add">Add files</button><button id="save">Save my work</button><button id="xlsx">Excel workbook</button><button id="zip" class="main">Exam app file (${c.ready})</button></div></header>
  ${ui.busy ? `<div class="bar busy" id="busy">${esc(ui.busy)}</div>` : ''}${ui.msg ? `<div class="bar note">${esc(ui.msg)} <button data-x="msg">Close</button></div>` : ''}
  <div class="cols"><aside>
    <div class="files">${S.files.map(f => fileCard(f)).join('')}</div>
    <input id="find" placeholder="Search questions" value="${esc(ui.find)}">
    <div class="qlist" id="qlist">${list.map((x, k) => `${!k || list[k - 1].file !== x.file ? `<div class="grp">${esc(fileOf(x).name)}</div>` : ''}<button class="row ${status(x)} ${x.id === ui.cur ? 'on' : ''}" data-q="${x.id}"><i></i><b>${esc(x.no || '?')}</b><span>${esc(x.text.replace(/\$|\\[a-z]+|[{}]/g, '').slice(0, 70) || '(no text)')}</span></button>`).join('') || '<p class="empty">No questions match.</p>'}</div>
  </aside><main>${q ? editor(q, list) : '<p class="empty">Choose a question on the left.</p>'}</main></div>
  <input type="file" id="pick" multiple accept=".docx,.pdf,.json" hidden>`;
  bind();
}
const home = () => `<div class="home"><h1>Question extractor</h1><p class="lead">Turn Word and PDF question papers into a question bank for the mock exit exam app. Everything happens on this computer. No file leaves it and no internet is needed.</p>
  <div class="drop" id="drop"><b>Drop Word (.docx) or PDF files here</b><span>or</span><button id="add" class="main">Choose files</button><input type="file" id="pick" multiple accept=".docx,.pdf,.json" hidden></div>
  ${ui.msg ? `<div class="bar note">${esc(ui.msg)}</div>` : ''}
  <ol class="how"><li><b>Add the files.</b> The tool finds each question, its options, the marked answer, the explanation and the pictures.</li><li><b>Go through what it flags.</b> Anything it is not sure about is marked, with the original shown beside it. Nothing is guessed silently.</li><li><b>Download the exam app file.</b> Only questions that passed every check go in. Upload it on the host screen of the exam app.</li></ol>
  ${location.protocol === 'file:' ? '' : `<p class="fine"><b>Your files stay on this computer.</b> This page reads them inside your browser and is not able to send them anywhere. To use it with no internet at all, <a href="question-extractor-offline.html" download>download the offline copy</a> and open it by double-clicking.</p>`}
  <p class="fine">Use the Word file when you have both Word and PDF: it keeps bold text, formulas and pictures exactly. Scanned pages are read by text recognition, which is only a first draft. The tool checks the form of a question, not whether the marked answer is academically right.</p></div>`;
function fileCard(f) {
  const qs = S.qs.filter(q => q.file === f.id), c = counts(qs), sym = symbols(f);
  return `<div class="file ${ui.file === f.id ? 'on' : ''}"><div class="fh"><button class="fname" data-file="${f.id}" title="Show only this file">${esc(f.name)}</button><button class="x" data-rm="${f.id}" title="Remove this file">×</button></div>
    <div class="fm">${qs.length} questions · ${f.kind === 'docx' ? 'Word' : f.scanned ? 'scanned PDF' : 'PDF'}${c.fix ? ` · <b class="t-fix">${c.fix} to fix</b>` : ''}${c.look ? ` · <b class="t-look">${c.look} to check</b>` : ''}</div>
    <label>Section <select data-sec="${f.id}"><option value="">Choose…</option>${[...new Set([...SECTIONS, f.section].filter(Boolean))].map(s => `<option ${s === f.section ? 'selected' : ''}>${esc(s)}</option>`).join('')}<option value="+">Other…</option></select></label>
    <label>Points when not stated <select data-pts="${f.id}">${[1, 2, 4].map(p => `<option ${p === f.points ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
    ${f.notes.length || f.unused.length || sym.length ? `<div class="flinks">${sym.length ? `<button data-sym="${f.id}" class="warn">${sym.length} symbol pictures to type</button>` : ''}${f.notes.length ? `<button data-notes="${f.id}">${f.notes.length} notes</button>` : ''}${f.unused.length ? `<button data-unused="${f.id}">${f.unused.length} lines not used</button>` : ''}</div>` : ''}</div>`;
}
// small pictures that stand for a symbol inside text, grouped so each kind is typed once
function symbols(f) {
  const m = new Map();
  for (const q of S.qs.filter(q => q.file === f.id)) for (const t of [q.text, ...q.options, q.explanation]) for (const n of tokens(t)) { const im = S.imgs[n]; if (!isSymbol(im)) continue; const e = m.get(im.hash) || { im, n: 0 }; e.n++; m.set(im.hash, e); }
  return [...m.values()];
}
function editor(q, list) {
  const c = check(q), st = status(q), f = fileOf(q), i = list.indexOf(q), pics = [...new Set([q.text, ...q.options, q.explanation].flatMap(tokens))];
  const picHelp = ns => ns.map(n => S.imgs[n] && S.imgs[n].url ? `<span class="pichelp"><code>[pic ${n}]</code> = <img src="${S.imgs[n].url}"></span>` : '').join('');
  return `<div class="ed">
  <div class="top"><span class="chip ${st}">${WORD[st]}</span><h2>Question ${esc(q.no || '?')}</h2><span class="where">${esc(f.name)}${q.page ? ` · page ${q.page}` : ''}${q.topic ? ` · ${esc(q.topic)}` : ''}</span>
    <span class="nav"><button data-go="-1" ${i <= 0 ? 'disabled' : ''}>Previous</button><button data-go="1" ${i < 0 || i >= list.length - 1 ? 'disabled' : ''}>Next</button><button data-go="todo" class="main">Next to deal with</button></span></div>
  ${q.skip ? `<div class="box outb">${q.dup ? (d => `Left out because it is a copy of question ${esc(d ? d.no : '')} in ${esc(d ? fileOf(d).name : 'another file')}.`)(S.qs.find(x => x.id === q.dup)) : 'You left this question out.'} It will not be in the exam app file.</div>` : ''}
  ${c.stop.length ? `<div class="box stop"><b>Fix before this question can be used</b><ul>${c.stop.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>` : ''}
  ${c.look.length ? `<div class="box look ${q.checked ? 'done' : ''}"><b>${q.checked ? 'Checked by you' : 'Check against the original'}</b><ul>${c.look.map(m => `<li>${esc(m)}</li>`).join('')}</ul><label class="tick"><input type="checkbox" id="checked" ${q.checked ? 'checked' : ''}> I compared this question with the original and it is right</label></div>` : ''}
  <div class="split"><div class="form">
    <label class="fld">Question<textarea id="f-text" rows="4">${esc(q.text)}</textarea></label>${picHelp(tokens(q.text))}
    <div class="figs"><span class="lab">Pictures shown with the question</span>${q.figs.map((n, k) => `<span class="fig">${S.imgs[n] && S.imgs[n].url ? `<img src="${S.imgs[n].url}">` : '<em>cannot be shown</em>'}<button data-figrm="${k}">Remove</button><button data-figmv="${k}:-1" title="Give this picture to the previous question">To previous</button><button data-figmv="${k}:1" title="Give this picture to the next question">To next</button></span>`).join('') || '<span class="none">None</span>'}</div>
    ${q.late.length ? `<div class="figs late"><span class="lab">Pictures found after the options (often the answer or its explanation)</span>${q.late.map((n, k) => `<span class="fig">${S.imgs[n] && S.imgs[n].url ? `<img src="${S.imgs[n].url}">` : '<em>cannot be shown</em>'}<button data-lateuse="${k}">Use as the question's picture</button><button data-laterm="${k}">Not needed</button></span>`).join('')}</div>` : ''}
    <div class="opts"><span class="lab">Options. Select the correct one.</span>${q.options.map((o, k) => `<div class="opt ${q.correct.includes(k) ? 'right' : ''}"><label class="pickr"><input type="radio" name="right" value="${k}" ${q.correct.length === 1 && q.correct[0] === k ? 'checked' : ''}>${L(k)}</label><textarea data-opt="${k}" rows="1">${esc(o)}</textarea><button data-optrm="${k}" title="Remove this option">×</button>${picHelp(tokens(o))}</div>`).join('')}
      <div class="optx"><button id="optadd">Add an option</button><span class="how">${q.correct.length ? `Answer ${q.correct.map(L).join(', ')}${q.how ? `, read from: ${esc(q.how)}` : ''}` : 'No answer marked'}</span></div></div>
    <label class="fld">Explanation (optional)<textarea id="f-exp" rows="2">${esc(q.explanation)}</textarea></label>${picHelp(tokens(q.explanation))}
    <div class="meta"><label>Section <input id="f-sec" list="secs" value="${esc(q.section)}" placeholder="${esc(f.section || 'from the file')}"></label><datalist id="secs">${SECTIONS.map(s => `<option>${esc(s)}</option>`).join('')}</datalist>
      <label>Points <select id="f-pts"><option value="0">${f.points} (file setting)</option>${[1, 2, 4].map(p => `<option ${q.points === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>${q.diff ? `<span class="how">Marked ${esc(q.diff)} in the file</span>` : ''}
      <button id="skip" class="${q.skip ? 'main' : ''}">${q.skip ? 'Put back in' : 'Leave this question out'}</button></div>
  </div><div class="side">
    <div class="card"><span class="lab">As students will see it</span><div class="pv"><p>${rich(q.text)}</p><div id="pvfig"></div><ol type="A">${q.options.map((o, k) => `<li class="${q.correct.includes(k) ? 'right' : ''}">${rich(o)}</li>`).join('')}</ol>${q.explanation ? `<p class="pvx"><b>Explanation:</b> ${rich(q.explanation)}</p>` : ''}</div></div>
    <div class="card"><span class="lab">${f.doc ? 'The original page. Drag a box around a diagram to attach it to this question.' : 'The original text in the Word file'}</span>
      ${f.doc ? `<div class="pgnav"><button data-pg="-1">Previous page</button><span id="pgno"></span><button data-pg="1">Next page</button></div><div class="pg" id="pg"><canvas id="pgc"></canvas><div id="sel"></div></div><button id="cropadd" hidden class="main">Attach the boxed area as a picture</button>` : `<pre class="raw">${q.raw.map(r => rich(r)).join('\n')}</pre>`}</div>
  </div></div></div>`;
}

/* ---------- actions ---------- */
function bindHome() {
  const pick = $('#pick'); $('#add').onclick = () => pick.click(); pick.onchange = () => readFiles([...pick.files]);
}
function modal(title, html) { const d = document.createElement('div'); d.className = 'modal'; d.innerHTML = `<div class="mbox"><div class="mh"><b>${esc(title)}</b><button id="mx">Close</button></div><div class="mb">${html}</div></div>`; document.body.append(d); d.onclick = e => { if (e.target === d || e.target.id === 'mx') { d.remove(); draw(); } }; return d; }
let pageCache = new Map(), boxSel = null;
async function showPage(q) {
  const f = fileOf(q), cv = $('#pgc'); if (!f.doc || !cv) return;
  ui.page = Math.min(Math.max(1, ui.page || q.page || 1), f.doc.numPages); $('#pgno').textContent = `Page ${ui.page} of ${f.doc.numPages}`;
  const k = f.id + ':' + ui.page; if (!pageCache.has(k)) { if (pageCache.size > 6) pageCache.clear(); pageCache.set(k, await renderPage(f.doc, ui.page, 2)); }
  const src = pageCache.get(k); if (!$('#pgc')) return; cv.width = src.width; cv.height = src.height; cv.getContext('2d').drawImage(src, 0, 0);
  const sel = $('#sel'), wrap = $('#pg'); let start = null; boxSel = null; sel.style.display = 'none'; $('#cropadd').hidden = true;
  const at = e => { const r = cv.getBoundingClientRect(); return [Math.min(Math.max(0, e.clientX - r.left), r.width), Math.min(Math.max(0, e.clientY - r.top), r.height), r]; };
  cv.onpointerdown = e => { start = at(e); cv.setPointerCapture(e.pointerId); e.preventDefault(); };
  cv.onpointermove = e => { if (!start) return; const [x, y] = at(e), x0 = Math.min(x, start[0]), y0 = Math.min(y, start[1]); Object.assign(sel.style, { display: 'block', left: x0 + cv.offsetLeft + 'px', top: y0 + cv.offsetTop + 'px', width: Math.abs(x - start[0]) + 'px', height: Math.abs(y - start[1]) + 'px' }); };
  cv.onpointerup = e => { if (!start) return; const [x, y, r] = at(e), s = cv.width / r.width; boxSel = [Math.min(x, start[0]) * s, Math.min(y, start[1]) * s, Math.abs(x - start[0]) * s, Math.abs(y - start[1]) * s]; start = null; const ok = boxSel[2] > 12 && boxSel[3] > 12; $('#cropadd').hidden = !ok; if (!ok) sel.style.display = 'none'; };
  $('#cropadd').onclick = async () => { const c = crop(src, ...boxSel); q.figs.push(addImage(await pngBytes(c), { name: `page ${ui.page}`, w: c.width / 2, h: c.height / 2 })); q.touched = true; draw(); };
}
function bind() {
  const q = cur(), pick = $('#pick');
  $('#add').onclick = () => pick.click(); pick.onchange = () => readFiles([...pick.files]);
  document.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { ui.filter = b.dataset.filter; const l = shown(); if (!l.includes(cur())) ui.cur = l[0] ? l[0].id : ui.cur; ui.page = 0; draw(); });
  document.querySelectorAll('[data-q]').forEach(b => b.onclick = () => { ui.cur = +b.dataset.q; ui.page = 0; draw(); });
  document.querySelectorAll('[data-file]').forEach(b => b.onclick = () => { ui.file = ui.file === +b.dataset.file ? 0 : +b.dataset.file; draw(); });
  document.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { const f = S.files.find(f => f.id === +b.dataset.rm); if (confirm(`Remove ${f.name} and its questions from this bank? Your edits to them will be lost.`)) { removeFile(f.id); if (ui.file === f.id) ui.file = 0; ui.cur = S.qs[0] ? S.qs[0].id : null; draw(); } });
  document.querySelectorAll('[data-sec]').forEach(s => s.onchange = () => { const f = S.files.find(f => f.id === +s.dataset.sec); f.section = s.value === '+' ? (prompt('Section name (up to 60 characters)') || '').trim().slice(0, 60) : s.value; draw(); });
  document.querySelectorAll('[data-pts]').forEach(s => s.onchange = () => { S.files.find(f => f.id === +s.dataset.pts).points = +s.value; draw(); });
  document.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { ui.msg = ''; draw(); });
  document.querySelectorAll('[data-notes]').forEach(b => b.onclick = () => { const f = S.files.find(f => f.id === +b.dataset.notes); modal(`Notes on ${f.name}`, `<ul>${f.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>`); });
  document.querySelectorAll('[data-unused]').forEach(b => b.onclick = () => { const f = S.files.find(f => f.id === +b.dataset.unused); modal(`Text in ${f.name} that is not in any question`, `<p>Read through this list once. If a question or an answer appears here, the tool missed it.</p><table><tr><th>Page</th><th>Why</th><th>Text</th></tr>${f.unused.map(u => `<tr><td>${u.page || ''}</td><td>${esc(u.why)}</td><td>${rich(u.t.replace(/[\uE000-\uEFEF]/g, ' [picture] '))}</td></tr>`).join('')}</table>`); });
  document.querySelectorAll('[data-sym]').forEach(b => b.onclick = () => symbolBox(S.files.find(f => f.id === +b.dataset.sym)));
  const f = $('#find'); f.oninput = () => { ui.find = f.value; const l = shown(); $('#qlist').querySelectorAll('.row').forEach(r => { r.hidden = !l.some(x => x.id === +r.dataset.q); }); };
  $('#save').onclick = () => download(saveFile(), 'question-bank-work.json');
  $('#xlsx').onclick = async () => { try { download(await workbook(), 'question-bank-review.xlsx'); } catch (e) { console.error(e); ui.msg = 'The workbook could not be built: ' + (e.message || e); draw(); } };
  $('#zip').onclick = async () => {
    const c = counts(); if (!c.ready) { ui.msg = 'No question is ready yet. Deal with the flagged questions first.'; return draw(); }
    if (c.ready > 2000) { ui.msg = `The exam app takes at most 2,000 questions in one bank, and ${c.ready} are ready. Leave some out, or export one file at a time.`; return draw(); }
    if ((c.fix || c.look) && !confirm(`${c.ready} questions are ready and will go into the file.\n${c.fix + c.look} flagged questions will NOT be included until you deal with them.\n\nDownload the file now?`)) return;
    ui.busy = 'Building the exam app file'; draw(); let r; try { r = await examZip(); } catch (e) { console.error(e); ui.busy = ''; ui.msg = 'The file could not be built: ' + (e.message || e); return draw(); } download(r.blob, 'exam-question-bank.zip'); ui.busy = ''; ui.msg = `Saved exam-question-bank.zip with ${r.count} questions and ${r.pics} pictures. On the exam app's host screen, upload this ZIP as the question bank.`; draw();
  };
  const row = $('.row.on'); if (row) row.scrollIntoView({ block: 'nearest' });
  const grow = t => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };   // show the whole text of each field
  document.querySelectorAll('.form textarea').forEach(t => { grow(t); t.addEventListener('input', () => grow(t)); });
  if (!q) return;
  const edit = fn => { fn(); q.touched = true; };
  const soft = () => { const st = status(q), r = $('.row.on'); if (r) r.className = `row ${st} on`; };   // while typing, do not rebuild the form
  $('#f-text').oninput = e => { edit(() => { q.text = e.target.value; }); soft(); }; $('#f-exp').oninput = e => { edit(() => { q.explanation = e.target.value; }); soft(); };
  document.querySelectorAll('[data-opt]').forEach(t => { t.oninput = () => { edit(() => { q.options[+t.dataset.opt] = t.value; }); soft(); }; });
  document.querySelectorAll('.form textarea, #f-sec').forEach(t => { t.onchange = () => draw(); });
  document.querySelectorAll('[name=right]').forEach(r => r.onchange = () => { edit(() => { q.correct = [+r.value]; q.how = 'chosen by you'; }); draw(); });
  document.querySelectorAll('[data-optrm]').forEach(b => b.onclick = () => { const k = +b.dataset.optrm; edit(() => { q.options.splice(k, 1); q.correct = q.correct.filter(c => c !== k).map(c => c > k ? c - 1 : c); }); draw(); });
  $('#optadd').onclick = () => { edit(() => q.options.push('')); draw(); };
  $('#f-sec').oninput = e => { q.section = e.target.value.trim().slice(0, 60); }; $('#f-pts').onchange = e => { q.points = +e.target.value; draw(); };
  $('#skip').onclick = () => { edit(() => { q.skip = !q.skip; }); draw(); };
  const ck = $('#checked'); if (ck) ck.onchange = () => { q.checked = ck.checked; draw(); };
  document.querySelectorAll('[data-figrm]').forEach(b => b.onclick = () => { edit(() => q.figs.splice(+b.dataset.figrm, 1)); draw(); });
  document.querySelectorAll('[data-figmv]').forEach(b => b.onclick = () => { const [k, d] = b.dataset.figmv.split(':').map(Number), other = S.qs[S.qs.indexOf(q) + d]; if (!other || other.file !== q.file) return; edit(() => other.figs.push(...q.figs.splice(k, 1))); other.touched = true; draw(); });
  document.querySelectorAll('[data-lateuse]').forEach(b => b.onclick = () => { edit(() => q.figs.push(...q.late.splice(+b.dataset.lateuse, 1))); draw(); });
  document.querySelectorAll('[data-laterm]').forEach(b => b.onclick = () => { edit(() => q.late.splice(+b.dataset.laterm, 1)); draw(); });
  document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => {
    const l = shown(), i = l.indexOf(q); let n = null;
    if (b.dataset.go === 'todo') { const all = S.qs, from = all.indexOf(q); n = [...all.slice(from + 1), ...all.slice(0, from)].find(x => ['fix', 'look'].includes(status(x))); if (n && !l.includes(n)) { ui.filter = 'all'; ui.file = 0; } if (!n) ui.msg = 'Nothing left to deal with. Every question is ready or left out.'; }
    else n = l[i + +b.dataset.go];
    if (n) { ui.cur = n.id; ui.page = 0; } draw();
  });
  document.querySelectorAll('[data-pg]').forEach(b => b.onclick = () => { ui.page += +b.dataset.pg; showPage(q); });
  if (!ui.page) ui.page = q.page || 1; showPage(q);
  const pf = $('#pvfig'); if (pf) pf.innerHTML = q.figs.map(n => S.imgs[n] && S.imgs[n].url ? `<img src="${S.imgs[n].url}">` : '').join('');
}
function symbolBox(f) {
  const list = symbols(f);
  const d = modal(`Small pictures used as symbols in ${f.name}`, `<p>In this file some symbols are tiny pictures, not text. Type what each one means once, and it is filled in everywhere it appears. Leave a box empty to decide later.</p><div class="syms">${list.map((s, k) => `<label><img src="${s.im.url}"><input data-k="${k}" value="${esc(s.im.guess)}" placeholder="type it" size="8"><span>${s.n} places${s.im.alt ? ` · ${esc(s.im.alt)}` : ''}</span></label>`).join('')}</div><button id="symgo" class="main">Fill these in</button>`);
  $('#symgo', d).onclick = () => {
    const means = new Map(); d.querySelectorAll('[data-k]').forEach(i => { if (i.value) means.set(list[+i.dataset.k].im.hash, i.value); });
    const fix = t => t.replace(TOKEN, (m, n) => { const im = S.imgs[n]; return im && isSymbol(im) && means.has(im.hash) ? means.get(im.hash) : m; }).replace(/ +([,.;?])/g, '$1');
    for (const q of S.qs.filter(q => q.file === f.id)) { q.text = fix(q.text); q.options = q.options.map(fix); q.explanation = fix(q.explanation); }
    markDuplicates(); d.remove(); draw();
  };
}
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) readFiles([...e.dataTransfer.files]); });
addEventListener('beforeunload', e => { if (S.qs.some(q => q.touched || q.checked)) { e.preventDefault(); e.returnValue = ''; } });
window.QX = { S, status, check, examZip, readFiles };
draw();
