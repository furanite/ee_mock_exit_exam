'use strict';
/* EE Mock Exit Exam: browser side. Talks only to this server; nothing is loaded from the internet.
   The server decides everything that matters (question order, timer, marking). This file only draws. */
const THEMES = [
  {id:'A', name:'Campus Classic', meta:'strip', calc:'dock', opts:'list'},
  {id:'B', name:'Night Console',  meta:'strip', calc:'dock', opts:'grid', side:'rail', banner:'light'},
  {id:'C', name:'Quiet Paper',    meta:'strip', calc:'float',opts:'list'},
  {id:'E', name:'Sunburst',       meta:'side',  calc:'dock', opts:'list', side:'big'},
  {id:'F', name:'Swiss Grid',     meta:'side',  calc:'dock', opts:'list', side:'big'},
  {id:'G', name:'Soft Bento',     meta:'side',  calc:'dock', opts:'grid', side:'big'},
  {id:'H', name:'Crisp',          meta:'strip', calc:'dock', opts:'list'},
  {id:'I', name:'Graphite',       meta:'strip', calc:'dock', opts:'grid', banner:'light'},
  {id:'J', name:'Focus',          meta:'dock',  calc:'float',opts:'grid'},
];
const esc = v => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ic = (n,cls='') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const $ = (s,r=document) => r.querySelector(s);
const $$ = (s,r=document) => [...r.querySelectorAll(s)];
const app = $('#app');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const HOST = location.pathname === '/host';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const state = {theme:'', csrf:null, calcOpen:innerWidth>=1200, // on a narrow screen the calculator starts hidden so it does not cover the answers
   preview:null, cur:null, left:0, ov:null, ovKey:''};
let tick = null, poll = null;

const paintVersion = v => { const e = document.getElementById('ver'); if(e && v) e.textContent = 'Version ' + v; };
async function api(method, path, body, raw){
  const h = {'X-Requested-With':'exam'};
  if(state.csrf) h['X-CSRF-Token'] = state.csrf;
  let payload;
  if(raw !== undefined){ h['Content-Type'] = typeof raw === 'string' ? 'text/csv' : 'application/octet-stream'; payload = raw; }
  else if(body !== undefined){ h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try{ res = await fetch(path, {method, headers:h, body:payload, credentials:'same-origin', cache:'no-store'}); }
  catch(_){ throw Object.assign(new Error('Cannot reach the exam server. Check the connection and try again.'), {status:0}); }
  if(res.ok && (path === '/api/host/export' || path === '/api/host/excel')) return res;
  let data = null; try{ data = await res.json(); }catch(_){}
  if(!res.ok) throw Object.assign(new Error(data && data.error || 'Something went wrong.'), {status:res.status});
  return data;
}

function applyTheme(id){
  const t = THEMES.find(x => x.id === id) || THEMES[0];
  if(state.theme === t.id) return;
  state.theme = t.id;
  const b = document.body;
  b.dataset.theme = t.id; b.dataset.meta = t.meta; b.dataset.calc = t.calc; b.dataset.opts = t.opts;
  t.side ? b.dataset.side = t.side : delete b.dataset.side;
  t.banner ? b.dataset.banner = t.banner : delete b.dataset.banner;
}
const shake = el => { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); };
function fmt(s){const h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60;return [h,m,x].map(n=>String(n).padStart(2,'0')).join(':');}
const dur = s => s == null ? '—' : s >= 3600 ? `${Math.floor(s/3600)}:${String(Math.floor(s%3600/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}` : `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
const pct = v => v == null ? '—' : `${v}%`;
const PAGE = location.pathname.replace(/^\//,'') || 'exam';
// text with formulas: anything between $...$ is typeset by the bundled KaTeX; everything else is escaped
function rich(t){
  const parts = String(t == null ? '' : t).replace(/\\\$/g,'\u0001').split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g);
  return parts.map((p,i) => {
    if(i % 2 && window.katex){ const d = p.startsWith('$$');
      try{ return katex.renderToString(p.slice(d?2:1, d?-2:-1).replace(/\u0001/g,'\\$'), {throwOnError:false, displayMode:d, trust:false, strict:'ignore', maxExpand:300}); }catch(_){} }
    return esc(p).replace(/\u0001/g,'$').replace(/\n/g,'<br>');
  }).join('');
}
const figure = id => id ? `<img class="qimg" src="/api/media/${+id}" alt="Figure for this question">` : '';
// an option's text with its optional picture, and an explanation with its optional picture
const optPic = id => id ? `<img class="optimg" src="/api/media/${+id}" alt="Picture for this option">` : '';
const optHtml = (q, i) => rich(q.options[i]) + optPic(q.option_images && q.option_images[i]);
const explainHtml = (text, img, tag) => text || img ? `<${tag||'span'} class="explain">${rich(text||'')}${img ? `<img class="qimg" src="/api/media/${+img}" alt="Picture for the explanation">` : ''}</${tag||'span'}>` : '';
const store = { get(k){ try{ return localStorage.getItem(k); }catch(_){ return null; } }, set(k,v){ try{ localStorage.setItem(k,v); }catch(_){} } };

/* ---------- student: sign-in ---------- */
let infoPoll = null;
async function studentBoot(){
  try{ const info = await api('GET','/api/info'); applyTheme(info.theme); applyLogo(info.logo); paintVersion(info.version); state.info = info; }catch(_){ applyTheme('A'); state.info = null; }
  try{ return applyStudent(await api('GET','/api/student/state'), false); }catch(_){}
  renderLogin();
}
function loginStatus(){
  const i = state.info, el = $('#examStatus'); if(!el) return;
  el.innerHTML = !i ? `<span class="chip bad">${ic('x')} Cannot reach the exam server</span>`
    : i.status === 'open' ? `<span class="chip ok">${ic('check')} ${esc(i.session)} is open</span>`
    : i.status === 'draft' ? `<span class="chip pts">${ic('clock')} Waiting for the host to open the exam</span>`
    : `<span class="chip neutral">${ic('lock')} This exam has ended</span>`;
  // the codes this session asks for; the boxes appear or disappear if the host changes the setting while the page is open
  const cf = $('#codeFields'), want = (i && i.exam_code ? 'e' : '') + (i && i.personal_codes ? 'p' : '');
  if(cf && cf.dataset.want !== want){ cf.dataset.want = want;
    cf.innerHTML = (i && i.exam_code ? `<label for="ecode">Exam code <span class="muted small">shown by the invigilator</span><input id="ecode" class="codein" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="6 characters"></label>` : '')
      + (i && i.personal_codes ? `<label for="pcode">Your personal sign-in code <span class="muted small">on your slip; leave empty if you were not given one</span><input id="pcode" class="codein" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12"></label>` : ''); }
  const l = $('#otherLinks'); if(l) l.innerHTML = (i && i.practice ? `<a class="linkbtn" href="/practice">${ic('bolt')} Practice questions</a>` : '') + (i && i.results ? `<a class="linkbtn" href="/results">${ic('chart')} See my results</a>` : '');
}
// what the students are told about moving between questions; it follows the rule the host chose for this session
function navRuleLines(info){
  const r = info && info.nav_rule || 'free';
  const a = r === 'forward' ? 'You see one question at a time. Once you move on, you cannot go back to a question.'
          : r === 'section' ? 'You can move back and forward inside a section. Once you start the next section, you cannot return.'
          : 'You see one question at a time and can move back and forward freely.';
  const b = r === 'forward' ? 'Choose your answer before you move on; it cannot be changed afterwards.'
          : r === 'section' ? 'You can change answers in the section you are in, until you leave it or submit.'
          : 'You can change any answer until you submit the exam.';
  return `<li>${ic('one')}<span>${a}</span></li><li>${ic('check')}<span>${b}</span></li>${info && info.fullscreen ? `<li>${ic('shield')}<span>The exam runs in full screen. Leaving full screen is reported to the invigilator.</span></li>` : ''}`;
}
function renderLogin(){
  clearInterval(tick); document.body.classList.remove('calc-open');
  app.innerHTML = `<section class="view login"><form class="card" id="loginForm" novalidate>
    <div class="badge-ic">${ic('id')}</div>
    <h1>Sign in to start</h1>
    <div id="examStatus"></div>
    <label for="sid">Student ID<input id="sid" inputmode="numeric" autocomplete="off" placeholder="e.g. 202100417" maxlength="12"></label>
    <div id="codeFields"></div>
    <p class="formerr" id="loginErr" role="alert" hidden></p>
    <ul class="rules">
      ${navRuleLines(state.info)}
      <li>${ic('clock')}<span>The timer starts when you begin and does not pause.</span></li>
      <li>${ic('calc')}<span>An on-screen calculator is available throughout.</span></li>
    </ul>
    <button class="btn" type="submit">Continue ${ic('arrow','arrow')}</button>
    <div class="linkrow" id="otherLinks"></div>
  </form></section>`;
  loginStatus(); $('#sid').focus();
  clearInterval(infoPoll);
  infoPoll = setInterval(async () => { if(!$('#loginForm')) return clearInterval(infoPoll); try{ state.info = await api('GET','/api/info'); applyTheme(state.info.theme); applyLogo(state.info.logo); }catch(_){ state.info = null; } loginStatus(); }, 5000);
  let busy = false;
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault(); if(busy) return;
    const v = $('#sid').value.trim(), err = $('#loginErr');
    const fail = m => { err.textContent = m; err.hidden = false; shake($('#loginForm')); $('#sid').focus(); };
    if(!/^\d{5,12}$/.test(v)) return fail('Enter your student ID using digits only.');
    if(!state.info || state.info.status !== 'open') return fail(!state.info ? 'Cannot reach the exam server.' : state.info.status === 'draft' ? 'The exam is not open yet. Please wait for the host to start it.' : 'This exam has ended.');
    const codes = {exam_code: $('#ecode') ? $('#ecode').value : undefined, personal_code: $('#pcode') ? $('#pcode').value : undefined};
    if($('#ecode') && !codes.exam_code.trim()){ err.textContent = 'Enter the exam code the invigilator shows.'; err.hidden = false; shake($('#loginForm')); return $('#ecode').focus(); }
    busy = true;
    try{ await api('POST','/api/student/check',{student_id:v, ...codes}); }
    catch(x){ busy = false; err.textContent = x.message; err.hidden = false; shake($('#loginForm')); return; }
    busy = false; state.codes = codes;
    clearInterval(infoPoll); renderInstructions(v);
  });
}
// the rules are shown before the clock starts; the attempt begins only when Start is pressed
function renderInstructions(sid, preview){
  const i = preview || state.info, lines = String(i.instructions || '').split('\n').map(x => x.trim()).filter(Boolean);
  const mins = preview ? Math.round(preview.duration_seconds/60) : i.duration_min, nq = preview ? preview.questions.length : i.questions;
  app.innerHTML = `<section class="view login">${previewBar()}<form class="card wide" id="startForm" novalidate>
    <div class="badge-ic">${ic('shield')}</div>
    <h1>Before you start</h1>
    <div class="tiers"><div>Questions<b>${nq}</b>one at a time</div><div>Time allowed<b>${dur(mins*60)}</b>does not pause</div><div>Student ID<b class="monoid">${esc(sid)}</b>check it is yours</div></div>
    <ol class="instr">${lines.map(x => `<li>${rich(x)}</li>`).join('')}</ol>
    <label class="check"><input type="checkbox" id="agree"><span>I have read these instructions and I am ready to begin.</span></label>
    <p class="formerr" id="startErr" role="alert" hidden></p>
    <div class="btnrow"><button class="btn ghost" type="button" id="backBtn">Back</button><button class="btn" type="submit" id="startBtn" disabled>Start the exam ${ic('arrow','arrow')}</button></div>
  </form></section>`;
  $('#agree').onchange = e => $('#startBtn').disabled = !e.target.checked;
  $('#backBtn').onclick = () => preview ? exitPreview() : renderLogin();
  let busy = false;
  $('#startForm').addEventListener('submit', async e => {
    e.preventDefault(); if(busy || !$('#agree').checked) return;
    if(preview){ state.left = preview.duration_seconds; return applyStudent(previewState(), false); }
    busy = true;
    if(i.fullscreen) enterFullscreen();
    try{ applyStudent(await api('POST','/api/student/login',{student_id:sid, ...(state.codes||{})}), false); state.codes = null; }
    catch(x){ const er = $('#startErr'); er.textContent = x.message; er.hidden = false; shake($('#startForm')); }
    busy = false;
  });
}

/* ---------- student: exam ---------- */
function applyStudent(st, animate){
  if(st.theme) applyTheme(st.theme);
  const first = !state.cur || !$('#qcard');
  state.cur = st;
  if(st.status !== 'active'){ clearInterval(tick); paintBlockers(); if(document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(()=>{}); return renderDone(); }
  state.left = st.seconds_left;
  if(first){ state.warned = WARN_AT.filter(t => st.seconds_left <= t || (st.duration_seconds || 0) < t * 1.5); renderExam(); startTimer(); } else paintQuestion(animate);
  paintBlockers();
}
/* two things can cover the exam: the host has paused it for everyone, or this session requires full screen and the page is not in it */
function enterFullscreen(){ const el = document.documentElement; try{ const r = el.requestFullscreen && el.requestFullscreen({navigationUI:'hide'}); if(r && r.catch) r.catch(()=>{}); }catch(_){} }
function paintBlockers(){
  const c = state.cur, on = c && c.status === 'active' && !state.preview && $('#qcard');
  const paused = on && c.paused, needFs = on && !paused && c.fullscreen && document.fullscreenEnabled && !document.fullscreenElement;
  let w = $('#blockWrap');
  if(!paused && !needFs){ if(w) w.remove(); return; }
  const kind = paused ? 'pause' : 'fs';
  if(w && w.dataset.kind === kind) return;
  if(w) w.remove();
  closeDrawer(true); const m = $('#modalWrap'); if(m) m.remove();
  w = document.createElement('div'); w.id = 'blockWrap'; w.dataset.kind = kind;
  w.innerHTML = paused
    ? `<div class="card blockcard" role="alertdialog" aria-modal="true" aria-label="Exam paused"><div class="badge-ic">${ic('clock')}</div><h2>The exam is paused</h2><p>The invigilator has paused the exam for everyone. Your answers are saved and your timer is stopped. Stay at your seat; the exam continues by itself when it is resumed.</p></div>`
    : `<div class="card blockcard" role="alertdialog" aria-modal="true" aria-label="Full screen needed"><div class="badge-ic">${ic('shield')}</div><h2>Return to full screen</h2><p>This exam is taken in full screen. Leaving it has been reported to the invigilator. Your timer is still running.</p><button class="btn" id="fsBack">Return to full screen ${ic('arrow','arrow')}</button></div>`;
  document.body.appendChild(w);
  const b = $('#fsBack', w); if(b){ b.onclick = enterFullscreen; b.focus(); }
}
document.addEventListener('fullscreenchange', paintBlockers);
function setPaused(p, left){ const c = state.cur; if(!c || c.status !== 'active' || !!c.paused === !!p) return; c.paused = !!p; if(left != null) state.left = left; paintTimer(); paintBlockers(); if(!p) toast(`${ic('check')} The exam has resumed.`); }
const WARN_AT = [1800, 600, 300, 60];
function timeWarning(){
  const t = WARN_AT.find(x => state.left <= x && !state.warned.includes(x)); if(!t) return;
  state.warned.push(t);
  $$('.timewarn').forEach(e => e.remove());
  const w = document.createElement('div'); w.className = 'timewarn'; w.setAttribute('role','alert');
  w.innerHTML = `${ic('clock')}<span><strong>${t >= 120 ? t/60 + ' minutes' : '1 minute'} left.</strong> ${t <= 300 ? 'Answer every question you can; unanswered questions score zero.' : 'Keep an eye on your pace.'}</span>`;
  document.body.appendChild(w); setTimeout(() => w.remove(), 9000);
}
// things the invigilator is told about. Only during a real exam, never in the host preview.
let away = false;
function report(type){ if(state.preview || !state.cur || state.cur.status !== 'active' || !$('#qcard')) return false; api('POST','/api/student/event',{type}).catch(()=>{}); return true; }
function leftWindow(){ if(!away && report('left_window')) away = true; }
function cameBack(){ if(!away) return; away = false; if(report('returned')) toast(`${ic('eye')} You left the exam window. This is reported to the invigilator.`); }
document.addEventListener('visibilitychange', () => document.hidden ? leftWindow() : cameBack());
addEventListener('blur', leftWindow); addEventListener('focus', cameBack);
document.addEventListener('fullscreenchange', () => { if(!document.fullscreenElement) report('fullscreen_exit'); });
['copy','cut','paste'].forEach(n => document.addEventListener(n, e => { if(e.target.closest && e.target.closest('#calc')) return; if(report(n === 'paste' ? 'paste' : 'copy')) e.preventDefault(); }));
document.addEventListener('contextmenu', e => { if(!state.preview && state.cur && state.cur.status === 'active' && e.target.closest('#qcard')) e.preventDefault(); });

function startTimer(){
  clearInterval(tick);
  let n = 0;
  tick = setInterval(async () => {
    const held = state.cur && state.cur.paused && !state.preview;
    if(state.left > 0 && !held) state.left--;
    paintTimer(); if(!held) timeWarning();
    if(state.preview){ if(state.left === 0){ clearInterval(tick); applyStudent(previewSubmit(), false); } return; }
    // tell the server this page is still open, so the host can see who is connected
    if(n % 5 === 4 || (held && n % 2 === 0)) api('POST','/api/student/ping',{away: away || document.hidden}).then(r => { if(r && r.status === 'active') setPaused(r.paused, r.seconds_left); }).catch(()=>{});
    if(held){ n++; return; }
    // the server keeps the real clock: check in every 30 seconds and when time runs out
    if(state.left === 0 || ++n % 30 === 0){
      try{ const st = await api('GET','/api/student/state');
        if(st.status !== 'active') applyStudent(st, false); else { state.left = st.seconds_left; if(st.n !== state.cur.n) applyStudent(st, false); else setPaused(st.paused, st.seconds_left); } }
      catch(x){ if(x.status === 401){ clearInterval(tick); state.cur = null; renderLogin(); toast('This exam was opened in another window. Sign in again to continue here.'); } }
    }
  }, 1000);
}
function paintTimer(){ $$('[data-b=time]').forEach(e=>e.textContent=fmt(state.left)); $$('.timer').forEach(e=>e.classList.toggle('low',state.left<300)); }

function renderExam(){
  const c = state.cur, ns = c.sections.length;
  document.body.classList.toggle('calc-open', state.calcOpen);
  const calcBtn = cls => `<button class="${cls}" data-act="calc" aria-pressed="${state.calcOpen}">${ic('calc')} Calculator</button>`;
  app.innerHTML = `<section class="view">${previewBar()}
  <div class="strip">
    <span><span class="lbl">Student ID</span> <strong data-b="sid"></strong></span>
    <span><span class="lbl">Section <span data-b="secn"></span> of ${ns}</span> · <strong data-b="sec"></strong></span>
    <div class="progress" role="progressbar" aria-label="Exam progress" aria-valuemin="0" aria-valuemax="${c.total}"><i data-b="bar"></i></div>
    <span>Question <strong data-b="qn"></strong> of ${c.total}</span>
    <span class="timer">${ic('clock')}<span data-b="time"></span></span>
    ${calcBtn('btn ghost')}
  </div>
  <div class="exam-grid">
    <aside class="side" aria-label="Exam status">
      <svg class="rays" viewBox="0 0 300 300" aria-hidden="true"><g transform="translate(0,300) scale(1,-1)" stroke="#3A1C08" stroke-width="3">${Array.from({length:11},(_,i)=>`<line x1="0" y1="0" x2="520" y2="0" transform="rotate(${i*9})"/>`).join('')}</g></svg>
      <div class="bigwrap"><span class="slabel">Question</span><div class="big"><span data-b="qn"></span><small> / ${c.total}</small></div></div>
      <div><span class="slabel">Section <span data-b="secn"></span> of ${ns}</span><br><strong class="secname" data-b="sec"></strong><div class="progress mt10"><i data-b="bar"></i></div></div>
      <ol class="rail" id="rail"></ol>
      <div class="idbox"><span class="slabel">Student ID</span><br><strong class="monoid" data-b="sid"></strong></div>
      <div>${calcBtn('btn ghost')}</div>
      <div class="tbox"><span class="slabel">Time left</span><br><span class="timer">${ic('clock')}<span data-b="time"></span></span></div>
    </aside>
    <div class="qwrap"><article class="card qcard in" id="qcard" aria-live="polite"></article></div>
    <aside class="card calc" id="calc" aria-label="Calculator"></aside>
  </div>
  <div class="dock">
    <span>ID <strong data-b="sid"></strong></span>
    <div class="progress"><i data-b="bar"></i></div><span><strong data-b="qn"></strong> / ${c.total}</span>
    <span class="timer">${ic('clock')}<span data-b="time"></span></span>
    ${calcBtn('btn white')}
    <button class="btn white" data-act="nav">${ic('one')} Questions</button>
    <button class="btn white" data-act="prev" aria-label="Previous question">${ic('arrow','flip')}</button>
    <button class="btn" data-act="next"><span data-b="nextlabel">Next</span> ${ic('arrow','arrow')}</button>
  </div></section>`;
  buildCalc(); paintQuestion(false); paintTimer();
}

function paintQuestion(animate){
  const q = state.cur, card = $('#qcard'); if(!card) return;
  const fill = () => {
    card.innerHTML = `<div class="qmeta"><span class="chip pts">${ic('bolt')} ${q.points} ${q.points>1?'points':'point'}</span><span class="chip neutral">${esc(q.section)}</span><span class="sp"></span>
      <button type="button" class="tool marktool${q.marked&&q.marked[q.n-1]?' on':''}" data-act="mark" aria-pressed="${!!(q.marked&&q.marked[q.n-1])}">${ic('flag')} <span class="lbl">${q.marked&&q.marked[q.n-1]?'Marked for review':'Mark for review'}</span></button>
      <button type="button" class="tool navtool" data-act="nav">${ic('one')} <span class="lbl">Questions</span><span class="sr-only"> answered </span> <b data-b="count"></b></button>
      ${q.formulas?`<button type="button" class="tool" data-act="formulas">${ic('book')} Formulas</button>`:''}
      <span class="zoomer" role="group" aria-label="Text size"><button type="button" class="tool" data-act="zoomout" aria-label="A−, smaller text" title="Smaller text">A−</button><button type="button" class="tool" data-act="zoomin" aria-label="A+, larger text" title="Larger text">A+</button></span></div>
    <h1 class="qtext"><span class="qno">${q.n}.</span> ${rich(q.text)}</h1>${figure(q.image)}
    <div class="opts" role="radiogroup" aria-label="Answer choices">${q.options.map((o,i)=>`<label class="opt${q.chosen===i?' sel':''}" style="--i:${i}"><input type="radio" name="ans" value="${i}"${q.chosen===i?' checked':''}><span class="letter">${'ABCD'[i]}</span><span class="txt">${optHtml(q,i)}</span><kbd>${'ABCD'[i]}</kbd><span class="tick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.500 4.500L19 7.500"/></svg></span></label>`).join('')}</div>
    ${q.nav_rule==='forward'?`<p class="rulenote">${ic('lock')} You cannot return to this question after you move on.</p>`:q.nav_rule==='section'&&lastOfSection(q)&&q.n<q.total?`<p class="rulenote">${ic('lock')} This is the last question of ${esc(q.section)}. You cannot return to this section after you continue.</p>`:''}
    <div class="qfoot"><button class="btn ghost" data-act="prev"${canGo(q,q.n-1)?'':' disabled'}>${ic('arrow','flip')} Previous</button>
      <span class="note" aria-live="polite">${ic('check')} <span><strong data-b="answered"></strong> answered · <strong data-b="left"></strong> left</span><span class="saved" data-b="saved"></span></span>
      <button class="btn" data-act="next"><span data-b="nextlabel"></span> <kbd>Enter</kbd>${ic('arrow','arrow')}</button></div>`;
    card.classList.remove('out'); card.classList.add('in');
    paintMeta();
  };
  if(animate && !reduce.matches){ card.classList.remove('in'); card.classList.add('out'); setTimeout(fill,220); } else fill();
}
const canGo = (q, n) => n >= 1 && n <= q.total && (!q.reachable || q.reachable[n-1]);
const lastOfSection = q => q.n === q.total || q.section_of[q.n] !== q.section_of[q.n-1];
function paintMeta(){
  const q = state.cur, si = q.sections.indexOf(q.section), done = q.answered_count, left = q.total - done;
  const set=(k,v)=>$$(`[data-b=${k}]`).forEach(e=>{ if(e.textContent!==String(v)){e.textContent=v; if(k==='qn'&&e.closest('.big')){e.classList.remove('bump');void e.offsetWidth;e.classList.add('bump');}} });
  set('sid',q.student_id); set('sec',q.section); set('secn',si+1); set('qn',q.n);
  set('answered',done); set('left',left); set('count',`${done}/${q.total}`); set('nextlabel', q.n===q.total ? 'Review and submit' : q.nav_rule==='section' && lastOfSection(q) ? 'Next section' : 'Next');
  $$('[data-b=bar]').forEach(e=>e.style.width=(done/q.total*100)+'%');
  $$('.progress[role=progressbar]').forEach(e=>{e.setAttribute('aria-valuenow',done); e.setAttribute('aria-label',`${done} of ${q.total} questions answered`);});
  const secDone = i => q.section_of.every((s,k)=>s!==i||q.answered[k]);
  const rail=$('#rail'); if(rail) rail.innerHTML=q.sections.map((s,i)=>`<li class="${secDone(i)?'done':''}${i===si?' cur':''}"><span class="n">${secDone(i)?ic('check'):i+1}</span>${esc(s)}</li>`).join('');
  $$('[data-act=prev]').forEach(b=>b.disabled=!canGo(q,q.n-1));
  paintNav();
}
/* every change goes to the server straight away; the student can change it again until they submit */
let saving = Promise.resolve(), saveSeq = 0;
function selectOpt(i){
  const q = state.cur, opts=$$('.opt'); if(!opts[i] || !q || q.status!=='active') return;
  if(q.chosen === i) return;
  if(q.saved === undefined) q.saved = q.chosen;
  opts.forEach((o,k)=>{o.classList.toggle('sel',k===i); if(k===i) $('input',o).checked=true;});
  if(q.chosen == null){ q.answered_count++; q.answered[q.n-1] = true; }
  q.chosen = i; paintMeta();
  const n = q.n, seq = ++saveSeq, mark = t => $$('[data-b=saved]').forEach(e=>e.textContent=t);
  mark('Saving…');
  saving = saving.then(async () => {
    try{
      if(state.preview) previewAnswer(n, i); else { const st = await api('POST','/api/student/answer',{n, choice:i}); if(st.status!=='active') return applyStudent(st,false); }
      q.saved = i;
      if(seq === saveSeq) mark('Saved');
    }catch(x){
      if(x.status === 401) return signedOut();
      if(x.status === 409 && /paused/.test(x.message)) setPaused(true);
      if(seq === saveSeq){ mark('Not saved'); toast(esc(x.message) + ' Your answer was not saved yet. Choose it again.'); if(state.cur === q){      // show again what the server holds: the earlier answer, or none
        if(q.saved == null){ q.answered_count--; q.answered[n-1] = false; }
        q.chosen = q.saved; $$('.opt').forEach((o,k)=>{ o.classList.toggle('sel', k===q.saved); $('input',o).checked = k===q.saved; }); paintMeta(); } }
    }
  });
}
function signedOut(){ clearInterval(tick); closeDrawer(true); state.cur = null; renderLogin(); toast('Sign in again to continue your exam.'); }
let moving=false;
async function goTo(n){
  const q = state.cur; if(!q || q.status!=='active' || moving || n<1 || n>q.total || n===q.n || !canGo(q,n)) return;
  moving = true; closeDrawer();
  try{
    await saving;
    const st = state.preview ? previewGoto(n) : await api('POST','/api/student/goto',{n});
    applyStudent(st, true);
  }catch(x){ if(x.status === 401) signedOut(); else if(x.status === 409 && /paused/.test(x.message)) setPaused(true); else toast(esc(x.message)); }
  moving = false;
}
async function next(){
  const q = state.cur; if(!q) return;
  if(q.n === q.total) return askSubmit();
  // under a one-way rule, say what is being left behind before it is too late
  if(q.nav_rule === 'forward' && q.chosen == null){
    if(await confirmBox('Move on without an answer?', 'You have not answered this question. You cannot come back to it, and an unanswered question scores zero.', 'Move on') === null) return;
  } else if(q.nav_rule === 'section' && lastOfSection(q)){
    const open = q.section_of.filter((s,k) => s === q.section_of[q.n-1] && !q.answered[k]).length;
    if(await confirmBox('Start the next section?', `You cannot return to ${q.section} after you continue.` + (open ? ` ${open} ${open===1?'question in this section is':'questions in this section are'} still unanswered and will score zero.` : ' You have answered every question in this section.'), 'Next section') === null) return;
  }
  if(state.cur === q || (state.cur && state.cur.n === q.n)) goTo(q.n+1);
}
async function toggleMark(){
  const q = state.cur; if(!q || q.status!=='active') return;
  const on = !(q.marked && q.marked[q.n-1]), n = q.n;
  q.marked = q.marked || q.answered.map(()=>false); q.marked[n-1] = on;
  $$('.marktool').forEach(b => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); const l = $('.lbl', b); if(l) l.textContent = on ? 'Marked for review' : 'Mark for review'; });
  paintNav();
  if(state.preview){ state.preview.marked = state.preview.marked || {}; state.preview.marked[n-1] = on; return; }
  try{ await api('POST','/api/student/mark',{n, marked:on}); }
  catch(x){ if(x.status === 401) return signedOut(); if(x.status === 409 && /paused/.test(x.message)) setPaused(true); if(state.cur && state.cur.marked){ state.cur.marked[n-1] = !on; if(state.cur.n === n) paintQuestion(false); } }
}
function prev(){ const q = state.cur; if(q) goTo(q.n-1); }
async function askSubmit(){
  const q = state.cur; if(!q || q.status!=='active') return;
  await saving; closeDrawer(true);
  const left = q.total - q.answered_count, mk = (q.marked||[]).filter(Boolean).length;
  const ok = await confirmBox('Submit your exam?', (mk ? `You marked ${mk} ${mk===1?'question':'questions'} for review. ` : '') + (left ? `You have answered ${q.answered_count} of ${q.total} questions. ${left} ${left===1?'question is':'questions are'} still unanswered and will score zero. ` : `You have answered all ${q.total} questions. `) + 'After you submit you cannot change anything.', 'Submit exam');
  if(ok === null || !state.cur || state.cur.status!=='active') return;
  try{ applyStudent(state.preview ? previewSubmit() : await api('POST','/api/student/submit',{}), false); }
  catch(x){ if(x.status === 401) signedOut(); else if(x.status === 409 && /paused/.test(x.message)) setPaused(true); else toast(esc(x.message) + ' Your exam was not submitted yet. Try again.'); }
}
/* the question navigator: every question number, which are answered, and a way to jump to any of them */
function navHtml(){
  const q = state.cur;
  return q.sections.map((sec,si)=>`<div class="navsec"><h3 class="h3">${esc(sec)}</h3><div class="navgrid">${q.section_of.map((s,k)=>s!==si?'':`<button type="button" class="navq${q.answered[k]?' ans':''}${q.marked&&q.marked[k]?' mk':''}${k===q.n-1?' cur':''}" data-goto="${k+1}"${canGo(q,k+1)?'':' disabled'} aria-label="Question ${k+1}, ${q.answered[k]?'answered':'not answered'}${q.marked&&q.marked[k]?', marked for review':''}${k===q.n-1?', current question':''}${canGo(q,k+1)?'':', closed'}">${k+1}</button>`).join('')}</div></div>`).join('');
}
function paintNav(){ const b=$('#navBody'); if(b && state.cur && state.cur.status==='active'){ b.innerHTML=navHtml(); const c=state.cur; $('#navSum').innerHTML=`<div><span>Answered</span><b>${c.answered_count}</b></div><div><span>Not answered</span><b>${c.total-c.answered_count}</b></div><div><span>Marked for review</span><b>${(c.marked||[]).filter(Boolean).length}</b></div>`; } }
function openNav(){
  const q = state.cur; if(!q || q.status!=='active') return;
  const w = drawer('Questions', dhead('', 'Questions', q.nav_rule==='forward' ? 'In this exam you move forward only. This list shows what you have answered.' : q.nav_rule==='section' ? 'Jump to any question in the section you are in. Earlier sections are closed.' : 'Jump to any question. You can change answers until you submit.') + `
    <div class="qm-sum" id="navSum"></div>
    <div class="navkey"><span><i class="navq ans"></i>Answered</span><span><i class="navq"></i>Not answered</span><span><i class="navq mk"></i>Marked for review</span><span><i class="navq cur"></i>You are here</span></div>
    <div id="navBody"></div>
    <button class="btn" id="navSubmit">${ic('check')} Submit exam</button>`);
  paintNav();
  w.addEventListener('click', e => { const g = e.target.closest('[data-goto]'); if(g) goTo(+g.dataset.goto); });
  $('#navSubmit', w).onclick = askSubmit;
}

function renderDone(){
  const c = state.cur; document.body.classList.remove('calc-open');
  const answered = c.answered != null ? c.answered : 0;
  const used = c.used_seconds != null ? c.used_seconds : (state.preview ? state.preview.duration - state.left : 0);
  app.innerHTML=`<section class="view done">
    <svg class="bigcheck" viewBox="0 0 120 120" role="img" aria-label="Submitted"><circle cx="60" cy="60" r="54"/><path d="M36 62l16 16 32-34"/></svg>
    <h1>${state.preview?'End of the preview':'Your exam is submitted'}</h1>
    <p class="muted donetext">${state.preview?`You answered ${answered} of ${c.total} questions. In a real exam the student's result appears here if "Show results right after submitting" is on.`:`Student ${esc(c.student_id)}, you answered ${answered} of ${c.total} questions in ${fmt(used)}. Your answers are saved and locked.`}</p>
    ${c.result?resultCard(c.result):''}
    ${state.preview?`<span class="chip pts">${ic('eye')} Host preview: nothing was recorded</span><button class="btn" data-act="exitpreview">${ic('arrow','arrow')} Back to dashboard</button>`
      :`<div class="chiprow"><span class="chip ok">${ic('shield')} Saved securely</span><span class="chip neutral">${ic('lock')} Attempt closed</span></div>
        ${c.result_code?`<div class="card codebox"><span class="slabel">Your result code</span><strong class="code">${esc(c.result_code.slice(0,4))} ${esc(c.result_code.slice(4))}</strong><span class="muted small">Write this down or take a photo. When the department releases the results, you will need this code with your student ID to see yours.</span></div>`:''}
        <button class="btn ghost" id="leave">Sign out of this computer</button>`}</section>`;
  closeDrawer(true); $$('.timewarn').forEach(e => e.remove());
  const lv=$('#leave'); if(lv) lv.onclick=async()=>{ try{ await api('POST','/api/student/leave',{}); }catch(_){} state.cur=null; studentBoot(); };
}

function resultCard(r){
  const C = 2*Math.PI*49;
  return `<div class="card instant"><h2>${ic('trophy')} Your result</h2>
    <div class="ringrow"><div class="ring"><svg viewBox="0 0 120 120" role="img" aria-label="Score ${r.percent} percent"><circle class="bg" cx="60" cy="60" r="49"/><circle class="fg" cx="60" cy="60" r="49" stroke-dasharray="${C}" stroke-dashoffset="${C*(1-r.percent/100)}"/></svg><b>${r.percent}%</b></div>
      <div class="instant-side"><span class="chip ${r.passed?'ok':'bad'}">${ic(r.passed?'check':'x')} ${r.passed?'Passed':'Not passed'} · pass mark ${r.pass_mark}%</span>
        <strong class="instant-pts">${r.points} of ${r.total_points} points</strong>
        <div class="tiers"><div>Correct<b>${r.correct}</b></div><div>Incorrect<b>${r.incorrect}</b></div><div>Not answered<b>${r.unanswered}</b></div></div></div></div>
    <div><h3 class="h3 mb12">By section</h3><div class="sbars">${r.sections.map((x,i)=>`<div class="sbar"><span>${esc(x.section)}</span><div class="tr"><i style="--i:${i};width:${x.percent}%"></i></div><b>${x.percent}%</b></div>`).join('')}</div></div>
    <p class="muted small nomargin">The questions and correct answers are not shown here, because other students may still be writing.</p></div>`;
}
function setZoom(z){ z = Math.max(0, Math.min(3, z|0)); document.body.dataset.zoom = z; store.set('examZoom', z); }
setZoom(+store.get('examZoom') || 0);
function openFormulas(){
  const f = state.cur && state.cur.formulas; if(!f) return;
  drawer('Formula sheet', dhead('', 'Formula sheet', 'You can keep this open while you read the question.') + (f.text ? `<div class="formulas">${rich(f.text)}</div>` : '') + (f.image ? `<img class="qimg" src="/api/media/${+f.image}" alt="Formula sheet">` : ''));
}

/* ---------- host preview ("View as student"): runs in the browser only, nothing is sent or stored ---------- */
function previewBar(){ return state.preview?`<div class="preview-bar" role="status">${ic('eye')}<span><strong>Host preview.</strong> This is exactly what students see. Nothing here is recorded.</span><button class="btn" data-act="exitpreview">Back to dashboard</button></div>`:''; }
function previewState(){ const p=state.preview, q=p.questions[p.i]; p.answers=p.answers||{};
  return {status:'active', student_id:'Preview', total:p.questions.length, n:p.i+1, sections:p.sections, section:q.section, points:q.points, text:q.text, options:q.options, option_images:q.option_images, image:q.image, formulas:p.formulas, duration_seconds:p.duration, seconds_left:state.left,
    chosen:p.i in p.answers?p.answers[p.i]:null, answered:p.questions.map((_,k)=>k in p.answers), section_of:p.questions.map(x=>p.sections.indexOf(x.section)), answered_count:Object.keys(p.answers).length,
    paused:false, fullscreen:false, nav_rule:p.nav_rule||'free', marked:p.questions.map((_,k)=>!!(p.marked&&p.marked[k])),
    reachable:(()=>{ const so=p.questions.map(x=>p.sections.indexOf(x.section)), r=p.nav_rule||'free', nx=so.findIndex((s,k)=>k>p.i&&s!==so[p.i]); return so.map((s,k)=>r==='forward'?(k===p.i||k===p.i+1):r==='section'?(s===so[p.i]||k===nx):true); })()}; }
function previewAnswer(n,i){ state.preview.answers[n-1]=i; }
function previewGoto(n){ state.preview.i=n-1; return previewState(); }
function previewSubmit(){ const p=state.preview; return {status:'submitted', student_id:'Preview', total:p.questions.length, answered:Object.keys(p.answers||{}).length}; }
async function startPreview(){
  try{
    const d = await api('GET','/api/host/preview');
    clearInterval(poll); closeDrawer(true);
    state.preview = {questions:d.questions, sections:d.sections, i:0, duration:d.duration_seconds, formulas:d.formulas, nav_rule:d.nav_rule};
    state.left = d.duration_seconds; state.cur = null;
    renderInstructions('Preview', d);
  }catch(x){ hostError(x); }
}
function exitPreview(){ clearInterval(tick); closeDrawer(true); $$('.timewarn').forEach(e => e.remove()); state.preview=null; state.cur=null; document.body.classList.remove('calc-open'); hostBoot(); }

/* ---------- shared events ---------- */
app.addEventListener('click',e=>{
  const a=e.target.closest('[data-act]'); if(!a) return;
  if(a.dataset.act==='next') next();
  if(a.dataset.act==='prev') prev();
  if(a.dataset.act==='nav') openNav();
  if(a.dataset.act==='mark') toggleMark();
  if(a.dataset.act==='exitpreview') exitPreview();
  if(a.dataset.act==='formulas') openFormulas();
  if(a.dataset.act==='zoomin'||a.dataset.act==='zoomout') setZoom((+document.body.dataset.zoom||0)+(a.dataset.act==='zoomin'?1:-1));
  if(a.dataset.act==='calc'){ state.calcOpen=!state.calcOpen; document.body.classList.toggle('calc-open',state.calcOpen); $$('[data-act=calc]').forEach(b=>b.setAttribute('aria-pressed',state.calcOpen)); }
});
app.addEventListener('change',e=>{ if(e.target.name==='ans') selectOpt(+e.target.value); });
addEventListener('keydown',e=>{
  if(!$('#qcard')||e.ctrlKey||e.metaKey||e.altKey) return;
  if(e.target.closest('#calc')||e.target.tagName==='INPUT'&&e.target.type!=='radio') return;
  if($('#modalWrap')) return;      // a letter typed while "Submit your exam?" is open must not change an answer
  const i='abcd'.indexOf(e.key.toLowerCase());
  if(i>=0&&e.key.length===1){selectOpt(i);e.preventDefault();}
  else if($('#drawerWrap')) return;
  else if(e.key==='Enter'&&!e.target.closest('button')){next();e.preventDefault();}
  else if(e.key==='ArrowRight'&&state.cur&&state.cur.n<state.cur.total){next();e.preventDefault();}
  else if(e.key==='ArrowLeft'){prev();e.preventDefault();}
});

/* ---------- calculator (no eval: a small recursive-descent parser) ---------- */
const calc={expr:'',ans:0,deg:true,res:'0'};
function calcEval(src,deg,ans){
  const s=src.replace(/×/g,'*').replace(/÷/g,'/').replace(/−/g,'-').replace(/√/g,'sqrt').replace(/π/g,'pi').replace(/\s+/g,'');
  let i=0;
  const peek=()=>s[i], eat=c=>{if(s[i]===c){i++;return true}return false};
  const isD=c=>c>='0'&&c<='9'||c==='.';
  const toRad=x=>deg?x*Math.PI/180:x;
  // Math.sin(Math.PI) is 1.2e-16, not 0: tidy such leftovers so sin 180° is 0 and tan 90° is an error, as on a real calculator
  const tidy=(v,x)=>Math.abs(v)<1e-14&&Math.abs(x)>1?0:v, S=x=>tidy(Math.sin(toRad(x)),x), K=x=>tidy(Math.cos(toRad(x)),x);
  const add=(a,b)=>{const v=a+b;return Math.abs(v)<1e-15*Math.max(Math.abs(a),Math.abs(b))?0:v;};   // 0.1+0.2-0.3 is 0
  const F={sin:S,cos:K,tan:x=>K(x)===0?NaN:S(x)===0?0:Math.tan(toRad(x)),log:Math.log10,ln:Math.log,sqrt:Math.sqrt};
  function expr(){let v=term();for(;;){if(eat('+'))v=add(v,term());else if(eat('-'))v=add(v,-term());else return v;}}
  function term(){let v=unary();for(;;){if(eat('*'))v*=unary();else if(eat('/'))v/=unary();else if(i<s.length&&(peek()==='('||/[a-zA-Z]/.test(peek())||isD(peek())))v*=unary();else return v;}}
  function unary(){if(eat('-'))return -unary();if(eat('+'))return unary();return power();}
  function power(){let b=postfix();if(eat('^'))return Math.pow(b,unary());return b;}
  function postfix(){let v=primary();while(eat('%'))v/=100;return v;}
  function primary(){
    if(eat('(')){const v=expr();eat(')');return v;}
    if(isD(peek()||'')){let j=i;while(isD(s[i]||''))i++;if(s[i]==='E'){i++;if(s[i]==='-'||s[i]==='+')i++;while(s[i]>='0'&&s[i]<='9')i++;}const n=Number(s.slice(j,i).replace('E','e'));if(isNaN(n))throw 0;return n;}
    const m=/^(sin|cos|tan|log|ln|sqrt|pi|Ans|e)/.exec(s.slice(i));
    if(!m) throw 0;
    i+=m[0].length;
    if(m[0]==='pi')return Math.PI; if(m[0]==='e')return Math.E; if(m[0]==='Ans')return ans;
    if(eat('(')){const v=expr();eat(')');return F[m[0]](v);}
    return F[m[0]](unary());
  }
  if(!s) return 0;
  const v=expr(); if(i<s.length||!isFinite(v)) throw 0;
  return v;
}
const fmtNum=v=>{const r=Number(v.toPrecision(10));return Math.abs(r)>=1e10||(r!==0&&Math.abs(r)<1e-6)?r.toExponential(6).replace(/\.?0+e/,'e'):String(r);};
const KEYS=[['DEG','fn','deg'],['sin','fn','sin('],['cos','fn','cos('],['tan','fn','tan('],['π','fn','π'],
 ['x²','fn','^2'],['√','fn','√('],['xʸ','fn','^'],['log','fn','log('],['ln','fn','ln('],
 ['(','fn','('],[')','fn',')'],['EXP','fn','E'],['Ans','fn','Ans'],['DEL','cl','del'],
 ['7','','7'],['8','','8'],['9','','9'],['÷','op','÷'],['AC','cl','ac'],
 ['4','','4'],['5','','5'],['6','','6'],['×','op','×'],['%','op','%'],
 ['1','','1'],['2','','2'],['3','','3'],['−','op','−'],['±','op','neg'],
 ['0','','0'],['.','','.'],['e','fn','e'],['+','op','+'],['=','eq','eq']];
function buildCalc(){
  const el=$('#calc'); if(!el) return;
  el.innerHTML=`<div class="calc-head"><span>${ic('calc')} Calculator</span><button data-act="calc" aria-label="Hide calculator">Hide</button></div>
  <div class="disp" aria-live="polite"><div class="expr"><bdi id="cexpr"></bdi></div><div class="res" id="cres">0</div></div>
  <div class="keys">${KEYS.map(([l,c,v])=>`<button type="button" class="${c}" data-k="${v}"${v==='deg'?' id="degKey" title="Angle unit. Press to switch between degrees and radians."':''}>${l}</button>`).join('')}</div>`;
  el.addEventListener('click',e=>{const b=e.target.closest('[data-k]'); if(b) calcKey(b.dataset.k);});
  el.addEventListener('keydown',e=>{
    const map={'*':'×','/':'÷','-':'−','Enter':'eq','=':'eq','Backspace':'del','Escape':'ac'};
    const k=map[e.key]||(/^[0-9.+()%^]$/.test(e.key)?e.key:null);
    if(k){e.preventDefault();calcKey(k);const b=$(`[data-k="${CSS.escape(k)}"]`,el);if(b){b.classList.add('hit');setTimeout(()=>b.classList.remove('hit'),120);}}
  });
  el.tabIndex=0; paintCalc();
}
function calcKey(k){
  const c=calc;
  if(k==='ac'){c.expr='';c.res='0';}
  else if(k==='del'){c.expr=c.expr.replace(/(sin\(|cos\(|tan\(|log\(|ln\(|√\(|Ans|.)$/,'');}
  else if(k==='deg'){c.deg=!c.deg;}
  else if(k==='neg'){c.expr=c.expr.startsWith('−(')&&c.expr.endsWith(')')?c.expr.slice(2,-1):c.expr?`−(${c.expr})`:'−';}
  else if(k==='eq'){
    try{const v=calcEval(c.expr,c.deg,c.ans);c.ans=v;c.res=fmtNum(v);}catch(_){c.res='Error';}
    const r=$('#cres'); if(r){r.classList.remove('flash');void r.offsetWidth;r.classList.add('flash');}
  }
  else c.expr+=k;
  paintCalc();
}
function paintCalc(){ const e=$('#cexpr'); if(!e) return; e.textContent=calc.expr; $('#cres').textContent=calc.res; $('#degKey').textContent=calc.deg?'DEG':'RAD'; }


/* ---------- host: sign-in ---------- */
function hostError(x){
  if(x.status === 401){ state.csrf = null; clearInterval(poll); closeDrawer(true); renderHostLogin(); toast('Please sign in again.'); }
  else toast(esc(x.message));
}
async function hostBoot(){
  try{ const info = await api('GET','/api/info'); applyTheme(info.theme); applyLogo(info.logo); paintVersion(info.version); }catch(_){ applyTheme('A'); }
  try{ const me = await api('GET','/api/host/me'); if(me.signed_in){ state.csrf = me.csrf; return loadDash(true); } }catch(_){}
  renderHostLogin();
}
function renderHostLogin(){
  clearInterval(poll); clearInterval(livePoll); closeLive(); state.live = null;
  app.innerHTML=`<section class="view login"><form class="card" id="hostForm" novalidate>
    <div class="badge-ic">${ic('shield')}</div>
    <h1>Host sign-in</h1>
    <label for="hu">Username <span class="muted small">leave empty for the main account</span><input id="hu" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="20" placeholder="admin"></label>
    <label for="hp">Password<input id="hp" type="password" autocomplete="current-password"></label>
    <p class="formerr" id="hostErr" role="alert" hidden></p>
    <button class="btn" type="submit">Open dashboard ${ic('arrow','arrow')}</button>
    <span class="muted small">Five wrong passwords lock host sign-in for 15 minutes.</span>
  </form></section>`;
  $('#hp').focus();
  let busy=false;
  $('#hostForm').addEventListener('submit',async e=>{
    e.preventDefault(); if(busy) return;
    const err=$('#hostErr'), fail=m=>{err.textContent=m;err.hidden=false;shake($('#hostForm'));$('#hp').select();};
    if(!$('#hp').value) return fail('Enter the password.');
    busy=true;
    try{ const r=await api('POST','/api/host/login',{password:$('#hp').value, username:$('#hu').value.trim()||undefined}); state.csrf=r.csrf; await loadDash(true); }
    catch(x){ fail(x.message); }
    busy=false;
  });
}

/* ---------- host: dashboard ---------- */
const ovKey = ov => JSON.stringify({...ov, server_time:0, students:ov.students.map(s=>s.status==='active'?{...s,seconds_used:0}:s)});
async function loadDash(animate){
  try{
    const ov = await api('GET','/api/host/overview');
    const key = ovKey(ov);
    if(!animate && key === state.ovKey && $('.dash')) return;
    state.ov = ov; state.ovKey = key; applyTheme(ov.session.theme); applyLogo(ov.logo);
    renderDash(animate);
    const lb=$('#liveBtn'), ls=$('#liveStrip'); if(lb) lb.onclick=openLive; if(ls){ ls.onclick=openLive; paintStrip(); }
  }catch(x){ hostError(x); }
  startLivePoll();
  clearInterval(poll);
  if(state.csrf) poll = setInterval(()=>{ if(!$('#drawerWrap') && !$('#modalWrap') && !state.preview && !document.hidden) loadDash(false); }, 5000);
}
function renderDash(animate){
  const ov=state.ov, s=ov.stats, ses=ov.session, bank=ov.bank, C=2*Math.PI*49, st=ses.status;
  const kpi=(i,icn,l,v,suf,sub,hero)=>`<div class="card kpi${hero?' hero':''}" style="--i:${i}"><div class="kic">${ic(icn)}</div><div><div class="l">${l}</div><div class="v" ${typeof v==='number'?`data-count="${v}" data-suf="${suf}"`:''}>${typeof v==='number'?0+suf:esc(v)}</div><div class="s">${sub}</div></div></div>`;
  const maxH=Math.max(1,...s.histogram), passBand=Math.floor(ses.pass_mark/10);
  const status = st==='open' && ses.paused ? `<span class="chip pts">${ic('clock')} Paused · timers stopped</span>` : st==='open' ? `<span class="live"><i></i>Open · ${s.in_progress} still writing</span>` : st==='draft' ? `<span class="chip pts">${ic('clock')} Not opened yet</span>` : `<span class="chip neutral">${ic('lock')} Closed</span>`;
  const main = st==='draft' ? `<button class="btn" id="openBtn" ${bank.exam_questions?'':'disabled'}>${ic('bolt')} Open the exam</button>`
    : st==='open' ? `<button class="btn ${ses.paused?'':'ghost'}" id="pauseBtn">${ic('clock')} ${ses.paused?'Resume the exam':'Pause for everyone'}</button><button class="btn" id="closeBtn">${ic('lock')} Close the exam</button>` : `<button class="btn" id="newBtn">${ic('copy')} New session</button>`;
  const setup = st!=='draft' ? '' : `<div class="card panel setup"><h2>${ic('gear')} Before you open the exam</h2><ol class="steps">
      <li class="${bank.questions?'ready':''}"><span class="n">${bank.questions?ic('check'):1}</span><span><strong>Build or upload the question bank.</strong> ${bank.questions?`${bank.questions} exam questions are loaded${bank.practice_questions?`, plus ${bank.practice_questions} practice questions`:''}.`:'No questions yet.'} ${ov.roster?`${ov.roster} students are on the student list.`:'Optional: add a student list so only your students can sign in.'}</span></li>
      <li class="${bank.exam_questions?'ready':''}"><span class="n">${bank.exam_questions?ic('check'):2}</span><span><strong>Check the exam settings.</strong> Each student gets ${bank.exam_questions} questions worth ${bank.exam_points} points, ${ses.duration_min} minutes, pass mark ${ses.pass_mark}%. ${bank.exam_questions<bank.questions?(ses.same_set?'The questions are picked at random when you open the exam, and every student gets the same ones.':'Each student gets their own random pick.'):'Every question in the bank is used.'}${ses.shuffle_order?' The order differs per student.':''}</span></li>
      <li><span class="n">3</span><span><strong>Try it with View as student,</strong> then open the exam. Students go to <code>${esc(location.origin)}/</code> and enter their ID.</span></li></ol></div>`;
  const hardest = ov.hardest.length ? `<div class="card tablewrap"><h2 class="tabletitle">${ic('target')} Questions students found hardest</h2><table class="small"><thead><tr><th>Question</th><th>Section</th><th>Points</th><th>Answered correctly</th><th>Most picked</th></tr></thead><tbody>${ov.hardest.map(q=>{const top=q.picks.indexOf(Math.max(...q.picks));return `<tr><td class="qcell">${rich(q.text)}</td><td>${esc(q.section)}</td><td>${q.points}</td><td><span class="mini"><i style="width:${q.percent}%"></i></span><b>${q.percent}%</b> <span class="muted">of ${q.shown}</span></td><td>${'ABCD'[top]}${top===q.correct_option?' (correct)':` (correct is ${'ABCD'[q.correct_option]})`}</td></tr>`;}).join('')}</tbody></table></div>` : '';
  app.innerHTML=`<section class="view dash${animate?'':' still'}">
  <div class="dash-top"><h1>${esc(ses.name)}</h1>${status}
    <span class="chip neutral">${ic('lock')} Attempts are read-only</span><span class="sp"></span>
    <button class="btn ghost" id="bankBtn">${ic('upload')} Question bank <span class="chip neutral cnt">${bank.questions}</span></button>
    <button class="btn ghost" id="rosterBtn">${ic('users')} Allowed students <span class="chip neutral cnt">${ov.roster||'off'}</span></button>
    <button class="btn ghost" id="settingsBtn">${ic('gear')} Exam settings</button>
    <button class="btn ghost" id="previewBtn">${ic('eye')} View as student</button>
    ${st==='open'?`<button class="btn ghost" id="liveBtn">${ic('users')} Live monitoring</button>`:''}
    ${main}
    <button class="btn ghost" id="accBtn">${ic('shield')} Accounts and log</button>
    <button class="btn ghost" id="healthBtn">${ic('gear')} System health</button>
    ${Math.abs(ov.server_time*1000-Date.now())>120000?`<button class="chip bad chipbtn" id="clockWarn">${ic('clock')} The Pi's date and time are wrong. Fix it</button>`:''}
    <button class="btn ghost" id="outBtn" aria-label="Sign out">${ic('x')} Sign out</button></div>
  ${ses.access_code&&st!=='closed'?`<button class="card examcode" id="codeBig" title="Show large for the room"><span class="slabel">Exam code for students</span><strong>${esc(ses.access_code)}</strong><span class="muted small">Students type this with their ID. Click to show it large.</span></button>`:''}
  <div class="toolrow"><span class="slabel">Results</span>
    <button class="btn ghost" id="dlBtn" ${s.students?'':'disabled'}>${ic('download')} Download all results (ZIP)</button>
    <button class="btn ghost" id="xlsBtn" ${s.students?'':'disabled'}>${ic('chart')} Excel report with charts</button>
    <button class="btn ghost" id="printBtn" ${s.submitted?'':'disabled'}>${ic('print')} Print report</button>
    <button class="btn ghost" id="qualityBtn" ${ov.item_analysis.length?'':'disabled'}>${ic('flag')} Question quality${ov.flagged?` <span class="chip pts cnt">${ov.flagged}</span>`:''}</button>
    <button class="btn ghost" id="historyBtn">${ic('history')} Past sessions</button>
    ${ov.backup.configured?`<button class="btn ghost" id="backupBtn">${ic('save')} Back up now</button><span class="chip ${ov.backup.last?(ov.backup.last.ok?'ok':'bad'):'neutral'}">${ov.backup.last?(ov.backup.last.ok?`Backed up ${new Date(ov.backup.last.at*1000).toLocaleString([], {dateStyle:'medium',timeStyle:'short'})}`:'Last backup failed'):'No backup yet'}</span>`:''}
    ${ses.release!=='none'?`<span class="chip ok">${ic('check')} Results released to students</span>`:''}${ses.practice_open?`<span class="chip ${st==='open'?'neutral':'ok'}">${ic('bolt')} Practice ${st==='open'?'paused during the exam':'open'}</span>`:''}</div>
  ${st==='open'?`<button type="button" class="card livestrip" id="liveStrip" title="Open live monitoring"></button>`:''}
  ${setup}
  <div class="kpis">
    ${kpi(0,'target','Average score',s.average ?? '—','%',s.median==null?'No submitted attempts yet':`Median ${s.median}% · spread ±${s.std_dev ?? 0}`,1)}
    ${kpi(1,'trophy','Pass rate',s.pass_rate ?? '—','%',`${s.passed} of ${s.submitted} at ${ses.pass_mark}% or above`)}
    ${kpi(2,'users','Students',s.students,'',`${s.submitted} submitted · ${s.in_progress} in progress`)}
    ${kpi(3,'chart','Score range',s.lowest==null?'—':`${s.lowest}–${s.highest}%`,'','Lowest to highest')}
    ${kpi(4,'clock','Average time',dur(s.average_seconds),'',`of ${dur(ses.duration_min*60)} allowed`)}
  </div>
  <div class="charts">
    <div class="card panel"><h2>${ic('chart')} Score distribution <small>students per 10% band</small></h2>
      <div class="hist" id="hist">${s.histogram.map((v,i)=>`<div class="${i>=passBand?'hi':''}"><span>${v}</span><i style="--i:${i}" data-h="${v/maxH*100}"></i></div>`).join('')}</div>
      <div class="hist-x">${s.histogram.map((_,i)=>`<span>${i*10}</span>`).join('')}</div></div>
    <div class="card panel"><h2>${ic('bolt')} Average by section</h2>
      ${ov.sections.length?`<div class="sbars">${ov.sections.map((x,i)=>`<div class="sbar"><span>${esc(x.section)}</span><div class="tr"><i style="--i:${i}" data-w="${x.percent||0}"></i></div><b>${pct(x.percent)}</b></div>`).join('')}</div>`:`<p class="muted">Section averages appear when students start.</p>`}</div>
    <div class="card panel"><h2>${ic('trophy')} Pass rate and question weight</h2>
      <div class="ringrow"><div class="ring"><svg viewBox="0 0 120 120" role="img" aria-label="Pass rate ${s.pass_rate||0} percent"><circle class="bg" cx="60" cy="60" r="49"/><circle class="fg" cx="60" cy="60" r="49" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C*(1-(s.pass_rate||0)/100)}"/></svg><b>${pct(s.pass_rate)}</b></div>
      <div class="tiers">${ov.levels.map(l=>`<div>${l.points}-point<b>${pct(l.percent)}</b>correct</div>`).join('')}</div></div></div>
  </div>
  ${hardest}
  <div class="card tablewrap"><table id="stuTable"><thead><tr><th>Student</th><th>Status</th><th>Score</th><th>Right / wrong / blank</th><th>Time used</th><th>Strongest</th><th>Weakest</th><th></th></tr></thead>
    <tbody>${ov.students.length?ov.students.map((x,i)=>{const done=x.status==='submitted';
      return `<tr style="--i:${Math.min(i,20)}"><td class="id">${esc(x.student_id)}${x.name?`<span class="sname">${esc(x.name)}</span>`:''}</td><td>${done?`<span class="chip ok">${ic('check')} Submitted</span>`:`<span class="chip pts">${ic('clock')} Answered ${x.progress} of ${x.questions}</span>`}${x.flags.left_window?` <span class="chip flagc" title="Times this student left the exam window">${ic('flag')} Left window ×${x.flags.left_window}</span>`:''}${x.flags.copy_paste?` <span class="chip flagc">Copy/paste ×${x.flags.copy_paste}</span>`:''}${x.extra_minutes?` <span class="chip neutral">+${x.extra_minutes} min</span>`:''}</td>
      <td>${done?`<span class="mini"><i style="width:${x.percent}%"></i></span><b>${x.percent}%</b> <span class="muted">${x.points}/${x.total_points}</span>`:'—'}</td><td>${x.correct} / ${x.incorrect} / ${done?x.unanswered:'—'}</td><td>${done?dur(x.seconds_used):'—'}</td><td>${done?esc(x.strongest):'—'}</td><td>${done?esc(x.weakest):'—'}</td>
      <td class="right">${!done&&st==='open'?`<button class="linkbtn" data-extra="${x.id}" data-sid="${esc(x.student_id)}">${ic('clock')} Extra time</button> <button class="linkbtn" data-resume="${x.id}" data-sid="${esc(x.student_id)}">${x.resume_ok?`${ic('check')} Sign-in allowed`:`${ic('id')} Allow sign-in again`}</button> `:''}<button class="linkbtn" data-att="${x.id}">${ic('eye')} View attempt ${ic('arrow')}</button></td></tr>`;}).join(''):`<tr><td colspan="8" class="muted empty">No students have signed in yet.</td></tr>`}</tbody></table></div>
  </section>`;
  $('#bankBtn').onclick=openBank; $('#previewBtn').onclick=startPreview; $('#settingsBtn').onclick=openSettings; $('#dlBtn').onclick=()=>exportAll(); $('#xlsBtn').onclick=()=>exportAll(null,true);
  $('#healthBtn').onclick=openHealth; if($('#clockWarn')) $('#clockWarn').onclick=openHealth;
  $('#accBtn').onclick=openAccounts; const cb=$('#codeBig'); if(cb) cb.onclick=()=>showExamCode(ses.access_code);
  $('#rosterBtn').onclick=openRoster; $('#qualityBtn').onclick=openQuality; $('#historyBtn').onclick=openHistory; $('#printBtn').onclick=()=>printDoc(sessionReport(state.ov));
  const bb=$('#backupBtn'); if(bb) bb.onclick=async()=>{ bb.disabled=true; try{ const r=await api('POST','/api/host/backup',{}); toast(`${ic(r.ok?'check':'x')} ${esc(r.message)}`); await loadDash(false); }catch(x){ hostError(x); } };
  $('#outBtn').onclick=async()=>{ try{ await api('POST','/api/host/logout',{}); }catch(_){} state.csrf=null; renderHostLogin(); };
  const act=(id,title,text,ok,path,body,done)=>{ const b=$(id); if(b) b.onclick=async()=>{ const r=await confirmBox(title,text,ok,body); if(r===null) return; try{ await api('POST',path,r||{}); toast(`${ic('check')} ${done}`); await loadDash(true); }catch(x){ hostError(x); } }; };
  act('#openBtn','Open the exam?',`Students will be able to sign in and start. Each gets ${bank.exam_questions} questions and ${ses.duration_min} minutes. After this, the question bank and exam settings cannot be changed for this session.`,'Open the exam','/api/host/open',null,'The exam is open.');
  act('#closeBtn','Close the exam?',`${s.in_progress} student${s.in_progress===1?' is':'s are'} still writing. Closing submits every attempt as it stands and nobody else can sign in. This cannot be undone.`,'Close the exam','/api/host/close',null,'The exam is closed.');
  const pb=$('#pauseBtn'); if(pb) pb.onclick=async()=>{
    if(!ses.paused && await confirmBox('Pause the exam for everyone?','Every student sees a "paused" screen and every timer stops. Answers stay saved. Use this for a power or network problem. When you resume, each student has exactly the time they had left.','Pause the exam')===null) return;
    try{ const r=await api('POST',ses.paused?'/api/host/unpause':'/api/host/pause',{}); toast(`${ic('check')} ${ses.paused?`The exam has resumed. It was paused for ${dur(r.paused_seconds||0)}.`:'The exam is paused. No timer is running.'}`); await loadDash(true); }catch(x){ hostError(x); } };
  act('#newBtn','Start a new session?','The current results stay saved on the Pi. Download them first if you have not. The new session keeps the question bank and settings and starts with no students.','Start new session','/api/host/session','name','New session started.');
  $('#stuTable').addEventListener('click',async e=>{
    const b=e.target.closest('[data-att]'); if(b) return openAttempt(+b.dataset.att);
    const xt=e.target.closest('[data-extra]'); if(xt) return extraTime(+xt.dataset.extra, xt.dataset.sid);
    const r=e.target.closest('[data-resume]'); if(!r) return;
    const ok=await confirmBox('Allow this student to sign in again?',`Use this when student ${r.dataset.sid}'s computer or browser has failed. They can sign in once more with the same ID and carry on from the same question with the same clock. The old browser window stops working.`,'Allow sign-in');
    if(ok===null) return;
    try{ await api('POST','/api/host/resume',{id:+r.dataset.resume}); toast(`${ic('check')} Student ${esc(r.dataset.sid)} can sign in again now.`); await loadDash(false); }catch(x){ hostError(x); }
  });
  replayCharts(animate);
}
function replayCharts(animate){
  if(!$('.dash')) return;
  const fg=$('.ring .fg');
  const set=()=>{ $$('#hist i').forEach(e=>e.style.height=e.dataset.h+'%'); $$('.sbar i').forEach(e=>e.style.width=e.dataset.w+'%'); if(fg) fg.style.strokeDashoffset=fg.dataset.off; };
  if(!animate||reduce.matches){ set(); $$('[data-count]').forEach(e=>e.textContent=e.dataset.count+e.dataset.suf); return; }
  $$('#hist i').forEach(e=>e.style.height='0'); $$('.sbar i').forEach(e=>e.style.width='0');
  requestAnimationFrame(()=>requestAnimationFrame(set));
  $$('[data-count]').forEach(e=>{const to=+e.dataset.count,suf=e.dataset.suf;
    const t0=performance.now(); (function step(t){const p=Math.min(1,(t-t0)/900);e.textContent=(p<1?Math.round(to*(1-Math.pow(1-p,3))):to)+suf;if(p<1)requestAnimationFrame(step);})(t0);});
}
async function extraTime(id, sid){
  const r=await confirmBox('Give extra time',`Add minutes to the clock of student ${sid} only, for example after a computer problem. This is recorded with the attempt.`,'Add the time',{name:'minutes',label:'Extra minutes (1 to 120)',type:'number',value:'5'});
  if(r===null) return;
  try{ await api('POST','/api/host/extra-time',{id, minutes:Math.floor(+r.minutes)}); toast(`${ic('check')} Student ${esc(sid)} has ${Math.floor(+r.minutes)} more minutes.`); closeDrawer(true); await loadDash(false); }catch(x){ hostError(x); }
}
function printDoc(html){
  let a=$('#printArea'); if(!a){ a=document.createElement('div'); a.id='printArea'; document.body.appendChild(a); }
  a.innerHTML=`<div class="phead"><img src="/seal.png" alt=""><img src="/coe.png" alt=""><div><strong>Prince Mohammad Bin Fahd University</strong><span>Electrical Engineering Department · Mock Exit Exam</span></div></div>${html}<p class="pfoot">Printed ${new Date().toLocaleString()}</p>`;
  document.body.classList.add('printing');
  const done=()=>{ document.body.classList.remove('printing'); removeEventListener('afterprint',done); };
  addEventListener('afterprint',done);
  window.print();
}
const ptable=(head,rows)=>`<table><thead><tr>${head.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
function sessionReport(ov){
  const s=ov.stats, ses=ov.session, done=ov.students.filter(x=>x.status==='submitted');
  return `<h1>${esc(ses.name)}: session report</h1><p>${new Date(ses.created_at*1000).toLocaleDateString()} · ${s.submitted} submitted of ${s.students} students · ${ov.bank.exam_questions} questions, ${ov.bank.exam_points} points · ${ses.duration_min} minutes · pass mark ${ses.pass_mark}%</p>
    ${ptable(['Average','Median','Lowest','Highest','Spread (SD)','Passed','Pass rate','Average time'],[[pct(s.average),pct(s.median),pct(s.lowest),pct(s.highest),s.std_dev??'—',`${s.passed} of ${s.submitted}`,pct(s.pass_rate),dur(s.average_seconds)]])}
    <h2>Score distribution</h2>${ptable(s.histogram.map((_,i)=>`${i*10}–${i<9?i*10+9:100}%`),[s.histogram])}
    <h2>Average by section</h2>${ptable(['Section','Average'],ov.sections.map(x=>[esc(x.section),pct(x.percent)]))}
    ${ov.outcomes.length?`<h2>Average by learning outcome</h2>${ptable(['Outcome','Average'],ov.outcomes.map(x=>[esc(x.outcome),pct(x.percent)]))}`:''}
    <h2>Accuracy by question weight</h2>${ptable(ov.levels.map(l=>`${l.points}-point`),[ov.levels.map(l=>pct(l.percent))])}
    <h2>Students</h2>${ptable(['Student ID','Name','Score','Points','Result','Time','Strongest','Weakest'],done.map(x=>[esc(x.student_id),esc(x.name),x.percent+'%',`${x.points}/${x.total_points}`,x.passed?'Passed':'Not passed',dur(x.seconds_used),esc(x.strongest||''),esc(x.weakest||'')]))}
    <h2>Hardest questions</h2>${ptable(['Question','Section','Points','Correct','Notes'],ov.item_analysis.slice(0,10).map(q=>[rich(q.text),esc(q.section),q.points,`${q.percent}% of ${q.shown}`,esc(q.flags.join(' '))]))}`;
}
function attemptReport(a){
  return `<h1>Student report: ${esc(a.student_id)}${a.name?' · '+esc(a.name):''}</h1><p>${esc(a.session)} · ${new Date(a.started_at*1000).toLocaleString()} · ${a.status==='submitted'?'submitted':'in progress'}</p>
    ${ptable(['Score','Points','Result','Correct','Incorrect','Unanswered','Time used'],[[a.percent+'%',`${a.points}/${a.total_points}`,a.passed?'Passed':`Below ${a.pass_mark}%`,a.correct,a.incorrect,a.unanswered,dur(a.seconds_used)]])}
    <h2>By section</h2>${ptable(['Section','Points','Score'],a.sections.map(x=>[esc(x.section),`${x.got}/${x.total}`,x.percent+'%']))}
    ${a.outcomes.length?`<h2>By learning outcome</h2>${ptable(['Outcome','Points','Score'],a.outcomes.map(x=>[esc(x.outcome),`${x.got}/${x.total}`,x.percent+'%']))}`:''}
    <h2>By question weight</h2>${ptable(a.levels.map(l=>`${l.points}-point`),[a.levels.map(l=>`${l.correct} of ${l.count}`)])}
    <p><strong>Strongest:</strong> ${esc(a.strongest||'—')} · <strong>Needs work:</strong> ${esc(a.weakest||'—')}</p>
    <h2>Question by question</h2>${ptable(['#','Section','Pts','Question','Chosen','Correct','Result','Time'],a.items.map(q=>[q.n,esc(q.section),q.points,rich(q.text),q.choice===null?'—':`${'ABCD'[q.choice]}. ${rich(q.options[q.choice])||'(picture)'}`,`${'ABCD'[q.correct]}. ${rich(q.options[q.correct])||'(picture)'}`,q.is_correct?'Right':q.choice===null?'Blank':'Wrong',q.seconds==null?'':dur(Math.round(q.seconds))]))}`;
}
async function exportAll(sessionId, excel){
  const b=$(excel?'#xlsBtn':'#dlBtn'); if(b) b.disabled=true;
  try{
    const res=await api('POST',excel?'/api/host/excel':'/api/host/export',sessionId?{session:sessionId}:{}), name=res.headers.get('X-Export-Name')||'results.zip', blob=await res.blob();
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    toast(excel?`${ic('download')} Downloaded ${esc(name)}. Open it in Excel for the dashboard and charts.`:`${ic('download')} Downloaded ${esc(name)}. It includes the Excel workbook, and the same folder and ZIP are saved on the Pi in data/exports.`);
  }catch(x){ hostError(x); }
  if(b) b.disabled=false;
}


/* ---------- keyboard: focus stays inside the open dialog, drawer or full-screen layer, and returns when it closes ---------- */
const LAYERS=['#tourWrap','#modalWrap','#drawerWrap','#liveWrap'];
const focusables=w=>[...w.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])')].filter(e=>e.getClientRects().length);
let lastFocus={el:null,id:''};
document.addEventListener('focusin',e=>{ if(e.target.closest&&!LAYERS.some(s=>e.target.closest(s))) lastFocus={el:e.target,id:e.target.id}; });
document.addEventListener('keydown',e=>{ if(e.key!=='Tab') return; const w=LAYERS.map(s=>document.querySelector(s)).find(Boolean); if(!w) return;
  const f=focusables(w); if(!f.length) return; const first=f[0], last=f[f.length-1], a=document.activeElement;
  if(!w.contains(a)){ e.preventDefault(); first.focus(); } else if(e.shiftKey&&a===first){ e.preventDefault(); last.focus(); } else if(!e.shiftKey&&a===last){ e.preventDefault(); first.focus(); } });
function refocus(wait){ const go=()=>{ if(LAYERS.some(s=>document.querySelector(s))) return; const a=document.activeElement; if(a&&a!==document.body&&document.contains(a)) return;
  const e=lastFocus.el&&document.contains(lastFocus.el)?lastFocus.el:lastFocus.id&&document.getElementById(lastFocus.id); if(e) e.focus({preventScroll:true}); }; go(); setTimeout(go, wait||30); }

/* ---------- drawers, dialogs, toasts ---------- */
function drawer(label, html, cls){
  closeDrawer(true);
  const wrap=document.createElement('div'); wrap.id='drawerWrap';
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer ${cls||''}" role="dialog" aria-modal="true" aria-label="${esc(label)}">${html}</aside>`;
  document.body.appendChild(wrap);
  $('#dClose',wrap).focus(); $('#dClose',wrap).onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  wrap.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();});
  return wrap;
}
const dhead=(top,title,sub)=>`<div class="dhead"><div>${top}<h2>${title}</h2><span class="muted">${sub}</span></div><button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>`;
function closeDrawer(now){const w=$('#drawerWrap'); if(!w) return; if(now||reduce.matches){w.remove();refocus();return;} w.id='drawerGone'; $('.drawer',w).classList.add('closing'); $('.scrim',w).classList.add('fadeout'); setTimeout(()=>{w.remove();refocus();},250);}
let toastT; function toast(html){$$('.toast').forEach(t=>t.remove()); const t=document.createElement('div'); t.className='toast'; t.setAttribute('role','status'); t.innerHTML=html; document.body.appendChild(t); clearTimeout(toastT); toastT=setTimeout(()=>t.remove(),5200);}
// resolves to null when cancelled; to {} when confirmed, or {field: value} when the dialog asks for a text value
function confirmBox(title,text,ok,field){
  if(typeof field==='string') field={name:field};
  return new Promise(resolve=>{
    const w=document.createElement('div'); w.id='modalWrap';
    w.innerHTML=`<div class="scrim"></div><form class="modal card" role="alertdialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
      ${field?`<label class="field">${esc(field.label||'Session name')}<input id="mField" maxlength="80" type="${field.type||'text'}" value="${esc(field.value||'')}" required></label>`:''}
      <div class="btnrow"><button type="button" class="btn ghost" id="mNo">Cancel</button><button class="btn" type="submit">${esc(ok)}</button></div></form>`;
    document.body.appendChild(w);
    const done=v=>{w.remove();refocus();resolve(v);};
    (field?$('#mField',w):$('#mNo',w)).focus();
    $('#mNo',w).onclick=()=>done(null); $('.scrim',w).onclick=()=>done(null);
    w.addEventListener('keydown',e=>{if(e.key==='Escape')done(null);});
    $('form',w).addEventListener('submit',e=>{e.preventDefault(); if(field){const v=$('#mField',w).value.trim(); if(!v) return; done({[field.name||field]:v});} else done({});});
  });
}

/* ---------- host: exam code shown large, accounts, activity log ---------- */
function showExamCode(code){
  const w=document.createElement('div'); w.id='modalWrap';
  w.innerHTML=`<div class="scrim"></div><div class="modal card codeshow" role="dialog" aria-modal="true" aria-label="Exam code"><span class="slabel">Exam code</span><strong>${esc(code)}</strong><p class="muted">Type this code with your student ID to sign in.</p><button class="btn ghost" id="mNo">Close</button></div>`;
  document.body.appendChild(w); const done=()=>w.remove(); $('#mNo',w).onclick=done; $('.scrim',w).onclick=done; w.addEventListener('keydown',e=>{if(e.key==='Escape')done();}); $('#mNo',w).focus();
}
async function openHealth(){
  let d, bk={backups:[]}, me={}; try{ d=await api('GET','/api/host/health'); me=await api('GET','/api/host/me'); if(d.backup.configured) bk=await api('GET','/api/host/backups'); }catch(x){ return hostError(x); }
  const u=d.update, ready=u.staged.filter(v=>v!==u.running).slice(-1)[0], rejected=u.status&&u.status.state==='rejected';
  const mb=b=>b>=1073741824?(b/1073741824).toFixed(1)+' GB':Math.max(0.1,b/1048576).toFixed(1)+' MB';
  const fmt=t=>new Date(t).toLocaleString([], {dateStyle:'full', timeStyle:'medium'});
  const off=Math.round((d.now*1000-Date.now())/1000), clockOk=Math.abs(off)<=120, open=d.session_status==='open';
  const gap=s=>{ s=Math.abs(s); return s<3600?`${Math.round(s/60)} minutes`:s<172800?`${Math.round(s/3600)} hours`:`${Math.round(s/86400)} days`; };
  const up=d.uptime_seconds<3600?`${Math.max(1,Math.round(d.uptime_seconds/60))} minutes`:d.uptime_seconds<172800?`${Math.round(d.uptime_seconds/3600)} hours`:`${Math.round(d.uptime_seconds/86400)} days`;
  const row=(state,title,text,extra)=>`<li class="hrow"><span class="chip ${state==='ok'?'ok':state==='warn'?'warnc':state==='bad'?'bad':'neutral'}">${state==='ok'?'OK':state==='warn'?'Check':state==='bad'?'Problem':'Info'}</span><div><strong>${title}</strong><span class="muted helptext">${text}</span>${extra||''}</div></li>`;
  const freePct=d.disk.free_bytes/d.disk.total_bytes*100, b=d.backup;
  drawer('System health', dhead('','System health','A quick check of the Raspberry Pi before an exam day. Nothing here changes an exam.')+`<ul class="hlist">
    ${row(clockOk?'ok':'bad','Date and time',clockOk?`The Pi's clock agrees with this computer: ${esc(fmt(d.now*1000))}.`:`The Pi thinks it is ${esc(fmt(d.now*1000))}. This computer says ${esc(fmt(Date.now()))}. The Pi is ${gap(off)} ${off<0?'behind':'ahead'}. A Raspberry Pi has no battery clock, so this happens after it has been switched off. Dates in reports will be wrong until it is fixed.`,
      clockOk?'':(open?'<span class="muted helptext">The clock cannot be changed while the exam is open. Timers are not affected by the wrong date.</span>':`<div class="btnrow"><button class="btn" id="clockFix">${ic('clock')} Use this computer's date and time</button></div>`))}
    ${row(d.database.ok?'ok':'bad','Results database',d.database.ok?`No damage found. Size ${mb(d.database.bytes)}: ${d.counts.sessions} sessions, ${d.counts.attempts} attempts, ${d.counts.questions} questions, ${mb(d.counts.picture_bytes)} of pictures.`:`The database check reported: ${esc(d.database.message)}. Stop using this Pi and restore the latest backup.`)}
    ${row(d.disk.free_bytes<200*1048576?'bad':freePct<10?'warn':'ok','Storage',`${mb(d.disk.free_bytes)} free of ${mb(d.disk.total_bytes)}.${d.disk.free_bytes<200*1048576?' Almost full: delete old exports or use a larger card.':''}`)}
    ${row(!b.configured?'warn':b.last&&b.last.ok?'ok':b.last?'bad':'warn','Backup',!b.configured?'No backup folder is set, so results exist only on the memory card. The setup guide shows how to add a USB stick.':b.last?(b.last.ok?`Last backup ${esc(fmt(b.last.at*1000))}.`:esc(b.last.message)):'A backup folder is set but no backup has been made yet. Use "Back up now".')}
    ${row(!d.https?'warn':d.certificate_days_left!==null&&d.certificate_days_left<0?'bad':d.certificate_days_left!==null&&d.certificate_days_left<30?'warn':'ok','Secure connection (HTTPS)',
      !d.https?'Off. On a shared network, passwords could be read by others. Installing with deploy/install.sh turns HTTPS on.'
      :`On. Passwords and answers are encrypted on the network.${d.certificate_days_left===null?'':d.certificate_days_left<0?` The certificate ran out ${-d.certificate_days_left} days ago, so browsers show a warning. On the Pi run: sudo bash /opt/ee_mock_exit_exam/deploy/make-cert.sh, then restart the service.`:d.certificate_days_left<30?` The certificate runs out in ${d.certificate_days_left} days. On the Pi run: sudo bash /opt/ee_mock_exit_exam/deploy/make-cert.sh, then restart the service.`:` The certificate is valid for ${d.certificate_days_left} more days.`}`,
      d.https&&d.ca_download?`<span class="muted helptext">To stop the browser warning on a lab computer, install this Pi's CA certificate on it once: <a class="linkbtn" href="/ca.crt" download>${ic('download')} Download the CA certificate</a></span>`:'')}
    ${d.temperature_c===null?'':row(d.temperature_c>=80?'bad':d.temperature_c>=70?'warn':'ok','Temperature',`${d.temperature_c} °C.${d.temperature_c>=70?' The Pi is hot. Give it air, or add a heat sink or fan.':''}`)}
    ${d.load===null?'':row(d.load>d.cpus*1.5?'warn':'ok','Processor load',`${d.load} on ${d.cpus} ${d.cpus===1?'core':'cores'}.${d.memory_free_bytes!==null?` Free memory ${mb(d.memory_free_bytes)}.`:''}`)}
    ${row('info','Software',`Version ${esc(d.version)}, running for ${up}. Time zone of the Pi: ${esc(d.timezone||'not set')} (UTC${d.utc_offset_min<0?'−':'+'}${String(Math.floor(Math.abs(d.utc_offset_min)/60)).padStart(2,'0')}:${String(Math.abs(d.utc_offset_min)%60).padStart(2,'0')}).${d.utc_offset_min!==-new Date().getTimezoneOffset()?' This differs from this computer, so times inside downloaded reports are shifted. Set the time zone on the Pi (setup guide).':''}`)}
  </ul>
  ${d.backup.configured?`<div><h3 class="h3">${ic('history')} Restore from a backup</h3><p class="muted helptext">Puts back everything as it was when the backup was made: sessions, question banks and results. Host accounts and passwords stay as they are today. The database being replaced is saved first, so a wrong restore can be undone by a technician. Only the main account can restore, and never while an exam is open.</p>
    ${bk.message?`<p class="formerr">${esc(bk.message)}</p>`:''}
    ${bk.backups.length?`<div class="tablewrap flat"><table class="small"><thead><tr><th>Backup made</th><th>Holds</th><th>Size</th><th></th></tr></thead><tbody>${bk.backups.map(x=>`<tr><td class="nowrap">${esc(new Date(x.at*1000).toLocaleString([], {dateStyle:'medium',timeStyle:'short'}))}</td><td>${x.ok?`${x.sessions} ${x.sessions===1?'session':'sessions'}, ${x.attempts} ${x.attempts===1?'attempt':'attempts'}, ${x.questions} questions<span class="muted small"> · latest: ${esc(x.last_session)}</span>`:'<span class="wrong">Damaged or not a backup of this app</span>'}</td><td class="nowrap">${mb(x.bytes)}</td><td class="right">${x.ok&&me.owner&&!open?`<button class="linkbtn" data-restore="${esc(x.name)}">Restore</button>`:''}</td></tr>`).join('')}</tbody></table></div>`:(bk.message?'':'<p class="muted">No backups yet. Use "Back up now" on the dashboard.</p>')}
    ${!me.owner?'<p class="muted helptext">Sign in as the main account (admin) to restore.</p>':open?'<p class="muted helptext">Close the exam to restore.</p>':''}</div>`:''}
  <div><h3 class="h3">${ic('download')} Software update</h3>
    ${!u.enabled?`<p class="muted helptext">Updating by uploading a file is switched off on this Pi, because no update key is installed. The setup guide shows how to turn it on ("Offline updates"). Until then, update by copying the new app folder to the Pi.</p>`:`
    <p class="muted helptext">This Pi runs version ${esc(u.running)}${u.running!==u.installed?` (an update on top of the installed version ${esc(u.installed)})`:''}. An update is one file from the app's maintainer. The Pi accepts it only if it carries the maintainer's signature, so a changed or unofficial file is refused. Results and settings are not touched. The app restarts, which takes a few seconds.</p>
    ${rejected?`<p class="formerr">Update ${esc(u.status.version)} was not used at the last start: ${esc(u.status.reason)}. The installed version is running.</p>`:''}
    ${!me.owner?'<p class="muted helptext">Sign in as the main account (admin) to update.</p>':open?'<p class="muted helptext">Close the exam to update.</p>':`
      ${ready?`<div class="coderow"><div><strong>Version ${esc(ready)} is ready</strong><span class="muted helptext">The signature is correct. Apply it when no exam is running.</span></div><button class="btn" id="upApply" data-v="${esc(ready)}">${ic('check')} Apply and restart</button></div>`:''}
      <label class="drop" id="upDrop"><input type="file" id="upFile" accept=".zip,application/zip">${ic('upload')}<span><strong>Choose the update file</strong> (ee-exam-update-….zip)</span></label><div id="upOut" aria-live="polite"></div>
      ${u.running!==u.installed||u.staged.length?`<button class="btn ghost" id="upRemove">${ic('trash')} Remove updates and go back to version ${esc(u.installed)}</button>`:''}`}`}</div>`,'wide');
  const restarting=async(msg)=>{ closeDrawer(); const w=document.createElement('div'); w.id='modalWrap'; w.innerHTML=`<div class="scrim"></div><div class="modal card" role="alertdialog" aria-modal="true" aria-label="Restarting"><h2>${esc(msg)}</h2><p class="muted">The app is restarting. This page reloads by itself; it takes a few seconds.</p></div>`; document.body.appendChild(w);
    await new Promise(r=>setTimeout(r,2500)); for(let i=0;i<60;i++){ try{ const r=await fetch('/api/info',{cache:'no-store'}); if(r.ok) break; }catch(_){} await new Promise(r=>setTimeout(r,1000)); } location.reload(); };
  const pw=(title,text,ok)=>confirmBox(title,text,ok,{name:'password',label:'Main account password',type:'password'});
  const upFile=$('#upFile'); if(upFile) upFile.onchange=async()=>{ const f=upFile.files[0], out=$('#upOut'); if(!f) return;
    if(f.size>40*1024*1024){ out.innerHTML=`<span class="chip bad">${ic('x')} That file is too large to be an update.</span>`; return; }
    out.innerHTML=`<span class="chip neutral">${ic('clock')} Checking the signature of ${esc(f.name)}…</span>`;
    try{ const r=await api('POST','/api/host/update-upload',undefined,f); toast(`${ic('check')} Version ${esc(r.version)} is checked and ready.`); openHealth(); }
    catch(x){ if(x.status===401) return hostError(x); out.innerHTML=`<p class="formerr">${esc(x.message)}</p>`; upFile.value=''; } };
  const upApply=$('#upApply'); if(upApply) upApply.onclick=async()=>{ const v=await pw('Apply version '+upApply.dataset.v+'?','The app restarts. Students cannot be in an exam while this happens. Type the main account password to go ahead.','Apply and restart'); if(!v) return;
    try{ const r=await api('POST','/api/host/update-apply',{version:upApply.dataset.v,password:v.password}); if(r.restarting) restarting('Applying the update'); else { toast('The update is in place. Restart the app on the Pi to start using it.'); openHealth(); } }catch(x){ if(x.status===401) return hostError(x); toast(esc(x.message)); } };
  const upRemove=$('#upRemove'); if(upRemove) upRemove.onclick=async()=>{ const v=await pw('Remove the updates?','The Pi goes back to the installed version '+u.installed+'. Results and settings stay.','Remove updates'); if(!v) return;
    try{ const r=await api('POST','/api/host/update-remove',{password:v.password}); if(r.restarting&&u.running!==u.installed) restarting('Going back to the installed version'); else { toast(`${ic('check')} Updates removed.`); openHealth(); } }catch(x){ if(x.status===401) return hostError(x); toast(esc(x.message)); } };
  $('#drawerWrap').addEventListener('click',async e=>{ const r=e.target.closest('[data-restore]'); if(!r) return;
    const made=r.closest('tr').cells[0].textContent;
    const v=await confirmBox('Restore the backup of '+made+'?','Everything recorded after that backup disappears from the app: sessions, questions and results. Type the main account password to go ahead.','Restore this backup',{name:'password',label:'Main account password',type:'password'});
    if(!v) return;
    try{ const res=await api('POST','/api/host/restore',{name:r.dataset.restore,password:v.password}); state.ovKey=null; await loadDash(true); toast(`${ic('check')} Restored. The current session is "${esc(res.session)}".`); openHealth(); }catch(x){ if(x.status===401) return hostError(x); toast(esc(x.message)); } });
  const fix=$('#clockFix'); if(fix) fix.onclick=async()=>{ try{ await api('POST','/api/host/clock',{now:Date.now()/1000}); state.ovKey=null; await loadDash(false); toast(`${ic('check')} The Pi's date and time are set.`); openHealth(); }catch(x){ if(x.status===401) return hostError(x); toast(esc(x.message)); } };
}
const ACTIONS={login_ok:'Signed in',login_failed:'Wrong password',password_changed:'Changed password',clock_set:'Set the date and time',restored:'Restored a backup',update_uploaded:'Uploaded an update',update_refused:'Update refused',update_applied:'Applied an update',update_removed:'Removed updates',library_added:'Copied from the library',backup:'Backup',account_added:'Added account',account_removed:'Removed account',account_password_set:'Set a new password for',bank_replaced:'Uploaded the question bank',exam_opened:'Opened the exam',exam_closed:'Closed the exam',exam_paused:'Paused the exam',exam_resumed:'Resumed the exam',exported:'Downloaded all results',excel_exported:'Downloaded the Excel report',roster_replaced:'Saved the allowed students',session_created:'Started a new session',extra_time:'Gave extra time',resume_allowed:'Allowed sign-in again',exam_code_made:'Made an exam code',exam_code_removed:'Removed the exam code',signin_codes_made:'Made personal codes',student_started:'Started the exam',student_submitted:'Submitted',student_resumed:'Signed in again',student_not_on_roster:'Refused: not on the list',student_second_login_refused:'Refused: already signed in',student_wrong_exam_code:'Wrong exam code',student_wrong_personal_code:'Wrong personal code'};
async function openAccounts(){
  let d; try{ d=await api('GET','/api/host/accounts'); }catch(x){ return hostError(x); }
  const when=t=>t?new Date(t*1000).toLocaleString([], {dateStyle:'medium', timeStyle:'short'}):'never';
  drawer('Accounts and log', dhead('','Accounts and log',`You are signed in as <strong>${esc(d.username)}</strong>${d.owner?', the main account':''}.`)+(d.owner?`
    <div><h3 class="h3">Host accounts</h3><p class="muted helptext">Give each invigilator their own account, so the log shows who did what. Only the main account can add or remove accounts.</p>
      <div class="tablewrap flat"><table class="small"><thead><tr><th>Username</th><th>Last sign-in</th><th></th></tr></thead><tbody>${d.accounts.map(a=>`<tr><td><b>${esc(a.username)}</b>${a.owner?' <span class="chip neutral">main account</span>':''}</td><td>${when(a.last_login)}</td><td class="right">${a.owner?'':`<button class="linkbtn" data-pw="${esc(a.username)}">New password</button> <button class="linkbtn" data-rm="${esc(a.username)}">${ic('trash')} Remove</button>`}</td></tr>`).join('')}</tbody></table></div>
      <div class="fields"><label class="field">New username<input id="acName" maxlength="20" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="e.g. dr.ahmed"></label><label class="field">Password (at least 10 characters)<input id="acPw" type="password" autocomplete="new-password" maxlength="200"></label></div>
      <div class="btnrow"><button class="btn" id="acAdd">${ic('plus')} Add account</button></div><p class="formerr" id="acErr" role="alert" hidden></p></div>
    <div><h3 class="h3">Activity log</h3><p class="muted helptext">The latest ${d.activity.length} entries, newest first. Entries cannot be edited.</p>
      <div class="tablewrap flat logwrap"><table class="small"><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead><tbody>${d.activity.map(e=>`<tr><td class="nowrap">${when(e.at)}</td><td><b>${esc(e.actor)}</b></td><td>${esc(ACTIONS[e.action]||e.action.replace(/_/g,' '))}${e.detail?` <span class="muted">${esc(e.detail)}</span>`:''}</td></tr>`).join('')}</tbody></table></div></div>`
    :`<p class="muted">Accounts and the activity log are managed by the main account (admin). You can change your own password under Exam settings.</p>`),'wide');
  if(!d.owner) return;
  const err=m=>{ const e=$('#acErr'); e.textContent=m; e.hidden=false; };
  const save=async(username,password)=>{ try{ const r=await api('POST','/api/host/account',{username,password}); toast(`${ic('check')} ${r.created?'Account added':'Password changed'}: ${esc(username.toLowerCase())}.`); openAccounts(); }catch(x){ if(x.status===401) return hostError(x); err(x.message); } };
  $('#acAdd').onclick=()=>save($('#acName').value.trim(),$('#acPw').value);
  $('#drawerWrap').addEventListener('click',async e=>{
    const pw=e.target.closest('[data-pw]'), rm=e.target.closest('[data-rm]');
    if(pw){ const r=await confirmBox('New password for '+pw.dataset.pw,'They are signed out and must use the new password.','Set password',{name:'password',label:'New password (at least 10 characters)',type:'password'}); if(r) save(pw.dataset.pw,r.password); }
    if(rm){ if(await confirmBox('Remove '+rm.dataset.rm+'?','They are signed out at once. Their entries stay in the log.','Remove account')===null) return;
      try{ await api('POST','/api/host/account-remove',{username:rm.dataset.rm}); toast(`${ic('check')} Account removed.`); openAccounts(); }catch(x){ hostError(x); } }
  });
}

/* ---------- host: one student's attempt (read-only: there is nothing here that can change it) ---------- */
async function openAttempt(id){
  let a; try{ a=await api('GET','/api/host/attempt/'+id); }catch(x){ return hostError(x); }
  const C=2*Math.PI*49, done=a.status==='submitted', pm=a.pass_mark, sc=a.percent;
  const when=t=>t?new Date(t*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'';
  const EV={left_window:'Left the exam window',returned:'Came back to the exam window',fullscreen_exit:'Left full screen',copy:'Tried to copy',paste:'Tried to paste'};
  const wrap=drawer(`Attempt for student ${a.student_id}`, dhead(`<span class="chip neutral">${ic('lock')} Read-only record</span>`,`${a.name?esc(a.name)+' · ':'Student '}${esc(a.student_id)}`,
      `${done?'Submitted':'In progress'} · started ${when(a.started_at)} · ${dur(a.seconds_used)} used · ${a.points} of ${a.total_points} points · marked automatically`)+`
    <div class="ringrow"><div class="ring"><svg viewBox="0 0 120 120" role="img" aria-label="Score ${sc} percent"><circle class="bg" cx="60" cy="60" r="49"/><circle class="fg" cx="60" cy="60" r="49" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C*(1-a.percent/100)}"/></svg><b>${sc}%</b></div>
      <div class="chipcol">${done?`<span class="chip ${a.passed?'ok':'bad'}">${ic(a.passed?'check':'x')} ${a.passed?'Passed':`Below the ${pm}% pass mark`}</span><span class="chip ok">${ic('trophy')} Strongest: ${esc(a.strongest)}</span><span class="chip bad">${ic('target')} Needs work: ${esc(a.weakest)}</span>`:`<span class="chip pts">${ic('clock')} Still writing: on question ${a.position}, answered ${a.progress} of ${a.questions}</span>`}</div></div>
    <div class="tiers"><div>Correct<b>${a.correct}</b>of ${a.questions}</div><div>Incorrect<b>${a.incorrect}</b>answered wrong</div><div>Unanswered<b>${a.unanswered}</b>${done?'left blank':'so far'}</div></div>
    <div class="btnrow"><button class="btn ghost" id="aPrint">${ic('print')} Print or save as PDF</button>${!done&&state.ov.session.status==='open'&&a.session===state.ov.session.name?`<button class="btn ghost" id="aExtra">${ic('clock')} Extra time</button>`:''}</div>
    <p class="muted small nomargin">Result code for this student: <strong class="monoid">${esc(a.result_code)}</strong>${a.extra_minutes?` · ${a.extra_minutes} extra minutes given`:''}</p>
    ${a.events.length?`<div><h3 class="h3 mb12">${ic('flag')} Invigilation log</h3><ol class="evlog">${a.events.map(e=>`<li><time>${new Date(e.at*1000).toLocaleTimeString()}</time>${EV[e.type]||esc(e.type)}</li>`).join('')}</ol></div>`:''}
    <div><h3 class="h3 mb12">By section</h3><div class="sbars">${a.sections.map((x,i)=>`<div class="sbar"><span>${esc(x.section)}</span><div class="tr"><i style="--i:${i}" data-w="${x.percent}"></i></div><b>${x.percent}%</b></div>`).join('')}</div></div>
    ${a.outcomes.length?`<div><h3 class="h3 mb12">By learning outcome</h3><div class="sbars">${a.outcomes.map((x,i)=>`<div class="sbar"><span>${esc(x.outcome)}</span><div class="tr"><i style="--i:${i}" data-w="${x.percent}"></i></div><b>${x.percent}%</b></div>`).join('')}</div></div>`:''}
    <div><h3 class="h3 mb12">By question weight</h3><div class="tiers">${a.levels.map(l=>`<div>${l.points}-point<b>${pct(l.percent)}</b>${l.correct} of ${l.count} correct</div>`).join('')}</div></div>
    <div><h3 class="h3 mb12">Question by question</h3><ol class="qlist">${a.items.map((q,i)=>{const ans=q.choice!==null;
      return `<li style="--i:${Math.min(i,12)}"><span class="st ${q.is_correct?'ok':ans?'bad':'none'}">${ic(q.is_correct?'check':ans?'x':'clock')}</span><span><strong>Q${q.n}</strong> · ${esc(q.section)} · ${q.points} pt · ${q.awarded} awarded${q.outcome?` · ${esc(q.outcome)}`:''}</span><span class="muted">${q.seconds==null?'':`${Math.floor(q.seconds/60)}m ${Math.round(q.seconds%60)}s`}</span>
        <div class="qd"><p>${rich(q.text)}</p>${figure(q.image)}${ans?`<span class="${q.is_correct?'good':'wrong'}">Chose ${'ABCD'[q.choice]}. ${optHtml(q,q.choice)}</span>`:`<span class="muted">Not answered</span>`}${q.is_correct?'':`<span class="good">Correct: ${'ABCD'[q.correct]}. ${optHtml(q,q.correct)}</span>`}</div></li>`;}).join('')}</ol></div>`);
  $('#aPrint').onclick=()=>printDoc(attemptReport(a));
  const ax=$('#aExtra'); if(ax) ax.onclick=()=>extraTime(a.id,a.student_id);
  requestAnimationFrame(()=>requestAnimationFrame(()=>{$$('.sbar i',wrap).forEach(e=>e.style.width=e.dataset.w+'%');const fg=$('.fg',wrap);fg.style.strokeDashoffset=fg.dataset.off;}));
}

/* ---------- host: question bank (build it here, or upload a file) ---------- */
const CSV_HEAD='section,points,question,option_a,option_b,option_c,option_d,correct';
/* ---------- host: question library (every question from every session, with how it did) ---------- */
async function openLibrary(){
  let d; try{ d=await api('GET','/api/host/library'); }catch(x){ return hostError(x); }
  const qs=d.questions, secs=[...new Set(qs.map(q=>q.section))];
  const used=qs.filter(q=>q.answered_by).length;
  drawer('Question library', dhead('','Question library',`Every question this Pi has held, from all ${d.sessions} ${d.sessions===1?'session':'sessions'}, with how students did on it. Pick questions to copy into the current bank.`)+`
    <div class="tiers"><div>Questions<b>${qs.length}</b>in the library</div><div>Used in an exam<b>${used}</b>${qs.length-used} never used</div><div>In the current bank<b>${qs.filter(q=>q.in_bank).length}</b>already there</div></div>
    <div class="fields"><label class="field">Section<select id="lSec"><option value="">All sections</option>${secs.map(x=>`<option>${esc(x)}</option>`).join('')}</select></label>
      <label class="field">Show<select id="lShow"><option value="">All questions</option><option value="new">Not in the current bank</option><option value="never">Never used in an exam</option><option value="hard">Hard: under 40% correct</option><option value="easy">Easy: over 90% correct</option></select></label>
      <label class="field">Points<select id="lPts"><option value="">Any</option><option>1</option><option>2</option><option>4</option></select></label>
      <label class="field">Search<input id="lText" placeholder="words in the question"></label></div>
    <div class="btnrow">${d.editable?`<button class="btn" id="lAdd" disabled>${ic('plus')} Add selected to the bank</button><button class="btn ghost" id="lAll">Select all shown</button>`:'<span class="muted helptext">The bank is locked because this session has been opened. Start a new session to build a bank from the library.</span>'}<button class="btn ghost" id="lBack">Back to the bank</button><span class="muted" id="lCount" aria-live="polite"></span></div>
    <div class="tablewrap flat"><table class="small libtable"><thead><tr><th></th><th>Section</th><th>Pts</th><th>Question</th><th>Sessions</th><th>Answered by</th><th>Correct</th><th>Last used</th></tr></thead><tbody id="lBody"></tbody></table></div>
    <p class="muted helptext">A question counts as the same question when its section, points, text, options and answer all match. Change any of these and it is listed as a new question with its own numbers.</p>`,'wide');
  const picked=new Set();
  const shown=()=>{ const sec=$('#lSec').value, show=$('#lShow').value, pts=$('#lPts').value, t=$('#lText').value.trim().toLowerCase();
    return qs.filter(q=>(!sec||q.section===sec)&&(!pts||q.points===+pts)&&(!t||q.text.toLowerCase().includes(t))&&(show===''||(show==='new'&&!q.in_bank)||(show==='never'&&!q.answered_by)||(show==='hard'&&q.percent!==null&&q.percent<40)||(show==='easy'&&q.percent!==null&&q.percent>90))); };
  const paint=()=>{ const list=shown();
    $('#lBody').innerHTML=list.slice(0,400).map(q=>`<tr><td>${q.in_bank?'<span class="chip neutral">In the bank</span>':d.editable?`<input type="checkbox" data-k="${q.key}" ${picked.has(q.key)?'checked':''} aria-label="Select this question">`:''}</td><td>${esc(q.section)}</td><td>${q.points}</td><td class="libq">${rich(q.text)}<span class="muted small">Answer: ${'ABCD'[q.correct]}. ${rich(q.options[q.correct])||'(picture)'}${q.pictures?` · ${q.pictures} ${q.pictures===1?'picture':'pictures'}`:''}${q.practice?' · practice only':''}</span></td><td>${q.sessions||'—'}</td><td>${q.answered_by||'—'}</td><td>${q.percent===null?'—':`<span class="${q.percent<40?'wrong':q.percent>90?'good':''}">${q.percent}%</span>`}</td><td class="nowrap">${q.last_used?new Date(q.last_used*1000).toLocaleDateString([], {dateStyle:'medium'}):'—'}</td></tr>`).join('')||'<tr><td colspan="8" class="muted">No questions match.</td></tr>';
    $('#lCount').textContent=`${list.length} shown${list.length>400?' (first 400 listed; narrow the filters to see the rest)':''}${picked.size?` · ${picked.size} selected`:''}`;
    const a=$('#lAdd'); if(a) a.disabled=!picked.size; };
  ['#lSec','#lShow','#lPts'].forEach(id=>$(id).onchange=paint); $('#lText').oninput=paint; paint();
  $('#lBody').addEventListener('change',e=>{ const k=e.target.dataset.k; if(!k) return; e.target.checked?picked.add(k):picked.delete(k); paint(); });
  $('#lBack').onclick=()=>openBank();
  if(!d.editable) return;
  $('#lAll').onclick=()=>{ shown().filter(q=>!q.in_bank).forEach(q=>picked.add(q.key)); paint(); };
  $('#lAdd').onclick=async()=>{ try{ const r=await api('POST','/api/host/library-add',{keys:[...picked]}); await loadDash(false); toast(`${ic('check')} ${r.added} ${r.added===1?'question':'questions'} added to the bank.`); openLibrary(); }catch(x){ if(x.status===401) return hostError(x); toast(esc(x.message)); } };
}

async function openBank(){
  let list; try{ list=await api('GET','/api/host/questions'); }catch(x){ return hostError(x); }
  const draft=list.editable, qs=list.questions, secs=[...new Set(qs.map(q=>q.section))];
  const nPrac=qs.filter(q=>q.practice).length, nPic=qs.filter(q=>q.image||q.explanation_image||(q.option_images||[]).some(Boolean)).length;
  const wrap=drawer('Question bank', dhead('','Question bank',draft?'Write questions here one at a time, or upload a file. The bank locks when the exam is opened.':'This session has been opened, so the bank is locked. Start a new session to change it.')+`
    <div class="tiers"><div>Exam questions<b>${qs.length-nPrac}</b>in ${new Set(qs.filter(q=>!q.practice).map(q=>q.section)).size} sections</div><div>Practice questions<b>${nPrac}</b>never used in the exam</div><div>With a picture<b>${nPic}</b>pictures are optional</div></div>
    <div class="btnrow">${draft?`<button class="btn" id="addQ">${ic('plus')} Add a question</button>`:''}<button class="btn ghost" id="libBtn">${ic('book')} Question library</button><a class="btn ghost plainlink" href="/api/host/bank-download" download>${ic('download')} Download the bank (ZIP)</a>${draft?`<a class="btn ghost plainlink" href="/host/extractor/" target="_blank" rel="noopener">${ic('bolt')} Make a bank from Word or PDF papers</a>`:''}</div>
    ${draft?`<p class="muted helptext">The question extractor opens in a new tab. It reads Word and PDF question papers on this computer, lets you check each question, and downloads an "Exam app file" (ZIP) that you upload here.</p>`:''}
    ${draft?`<details class="pctbox" ${qs.length?'':'open'}><summary>${ic('upload')} Upload a file instead</summary>
      <p class="muted helptext">An Excel workbook (.xlsx) or a CSV file with one question per row. Points must be 1, 2 or 4, and correct is A, B, C or D. Optional extra columns: <code>image</code>, <code>outcome</code>, <code>explanation</code>, <code>practice</code> (yes for practice questions), <code>image_a</code> to <code>image_d</code> (a picture for an option) and <code>explanation_image</code>. If any question has a picture, put the Excel or CSV file and the pictures in one ZIP file. A valid file replaces the whole bank; if any row is wrong, nothing changes.</p>
      <pre class="code" id="tpl"></pre><a class="linkbtn" href="/api/host/bank-template" download>${ic('download')} Download the Excel template</a> <a class="linkbtn" href="/sample-questions.csv" download>${ic('download')} Download a sample CSV file</a>
      <label class="drop" id="drop"><input type="file" id="bankFile" accept=".csv,.xlsx,.zip,text/csv,application/zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">${ic('upload')}<span><strong>Choose an Excel, CSV or ZIP file</strong> or drop it here</span></label>
      <div id="bankOut" aria-live="polite"></div></details>`:''}
    ${qs.length?`<div class="fields"><label class="field">Section<select id="fSec"><option value="">All sections</option>${secs.map(x=>`<option>${esc(x)}</option>`).join('')}</select></label><label class="field">Search<input id="fText" placeholder="words in the question"></label></div>
    <ol class="qlist bank" id="bankList"></ol>`:`<p class="muted">The bank is empty. Add your first question or upload a file.</p>`}`,'wide');
  const paint=()=>{ const el=$('#bankList'); if(!el) return; const sec=$('#fSec').value, t=$('#fText').value.trim().toLowerCase();
    const show=qs.filter(q=>(!sec||q.section===sec)&&(!t||q.text.toLowerCase().includes(t)));
    el.innerHTML=show.slice(0,60).map(q=>`<li><span class="st none">${q.points}</span><span><strong>${esc(q.section)}</strong> · ${q.points} pt${q.practice?' · <span class="chip pts cnt">Practice</span>':''}${q.outcome?` · ${esc(q.outcome)}`:''}</span>
      <span>${draft?`<button class="linkbtn" data-edit="${q.id}">${ic('edit')} Edit</button><button class="linkbtn danger" data-del="${q.id}">${ic('trash')} Delete</button>`:''}</span>
      <div class="qd"><p>${rich(q.text)}</p>${figure(q.image)}${q.options.map((o,i)=>`<span class="${i===q.correct?'good':''}">${'ABCD'[i]}. ${optHtml(q,i)}${i===q.correct?' (correct)':''}</span>`).join('')}${explainHtml(q.explanation,q.explanation_image)}</div></li>`).join('')
      +(show.length>60?`<li class="more">Showing 60 of ${show.length}. Use the section filter or search to narrow the list.</li>`:'')+(show.length?'':'<li class="more">No questions match.</li>'); };
  if(qs.length){ $('#fSec').onchange=paint; $('#fText').oninput=paint; paint();
    $('#bankList').addEventListener('click',async e=>{
      const ed=e.target.closest('[data-edit]'); if(ed) return openEditor(qs.find(q=>q.id===+ed.dataset.edit), secs);
      const del=e.target.closest('[data-del]'); if(!del) return;
      if(await confirmBox('Delete this question?','It is removed from the bank. This cannot be undone.','Delete')===null) return;
      try{ await api('POST','/api/host/question',{id:+del.dataset.del,delete:true}); await loadDash(false); openBank(); }catch(x){ hostError(x); } }); }
  if(!draft) return;
  $('#addQ').onclick=()=>openEditor(null, secs);
  $('#tpl').textContent=CSV_HEAD+',image,outcome,explanation,practice\nCircuits,2,"What is $V$ across 2 Ω at 3 A?",6 V,5 V,1.5 V,0.67 V,A,,LO1,"$V = IR$",';
  const out=$('#bankOut');
  const send=async f=>{
    if(!f) return;
    if(f.size>30*1024*1024){ out.innerHTML=`<span class="chip bad">${ic('x')} The file is larger than 30 MB.</span>`; return; }
    out.innerHTML=`<span class="chip neutral">${ic('clock')} Checking ${esc(f.name)}…</span>`;
    try{
      const r=await api('POST','/api/host/bank',undefined,f);
      if(r.ok){ await loadDash(true); openBank(); toast(`${ic('check')} Question bank replaced: ${r.count} exam questions${r.practice?`, ${r.practice} practice questions`:''}${r.images?`, ${r.images} pictures`:''}. Set how many to use in Exam settings.`); }
      else out.innerHTML=`<div class="bankres"><span class="chip bad">${ic('x')} ${esc(f.name)} needs fixing. Nothing was changed.</span><ul class="errs">${r.errors.slice(0,12).map(e=>`<li>${esc(e)}</li>`).join('')}${r.errors.length>12?`<li>and ${r.errors.length-12} more</li>`:''}</ul></div>`;
    }catch(x){ if(x.status===401) return hostError(x); out.innerHTML=`<span class="chip bad">${ic('x')} ${esc(x.message)}</span>`; }
    const bf=$('#bankFile'); if(bf) bf.value='';
  };
  $('#libBtn').onclick=openLibrary;
  $('#bankFile').onchange=e=>send(e.target.files[0]);
  const drop=$('#drop');
  ['dragover','dragenter'].forEach(n=>drop.addEventListener(n,e=>{e.preventDefault();drop.classList.add('over');}));
  ['dragleave','drop'].forEach(n=>drop.addEventListener(n,e=>{e.preventDefault();drop.classList.remove('over');}));
  drop.addEventListener('drop',e=>send(e.dataTransfer.files[0]));
}
function openEditor(q, secs){
  const n=!q; q=q||{section:store.get('lastSection')||secs[0]||'',points:1,text:'',options:['','','',''],correct:0,outcome:'',explanation:'',practice:false,image:null,option_images:[null,null,null,null],explanation_image:null};
  const oi=q.option_images||[], PICS='image/png,image/jpeg,image/gif,image/webp';
  const wrap=drawer(n?'Add a question':'Edit question', dhead('',n?'Add a question':'Edit question','Formulas go between dollar signs, for example <code>$V = IR$</code> or <code>$\\frac{1}{2}CV^2$</code>. The preview shows what students will see.')+`
    <form id="qForm" class="qform" novalidate>
    <div class="fields"><label class="field wide">Section<input id="qSec" list="secList" maxlength="60" value="${esc(q.section)}" placeholder="e.g. Circuits"><datalist id="secList">${secs.map(x=>`<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="field">Points<select id="qPts">${[1,2,4].map(p=>`<option ${p===q.points?'selected':''}>${p}</option>`).join('')}</select></label>
      <label class="field">Used for<select id="qPrac"><option value="0">The exam</option><option value="1" ${q.practice?'selected':''}>Practice only</option></select></label>
      <label class="field wide">Question<textarea id="qText" rows="4" maxlength="2000">${esc(q.text)}</textarea></label></div>
    <fieldset class="optset"><legend>Options. Select the correct one.</legend>${q.options.map((o,i)=>`<label class="optrow"><input type="radio" name="qCor" value="${i}" ${i===q.correct?'checked':''} aria-label="Option ${'ABCD'[i]} is correct"><span class="letter">${'ABCD'[i]}</span><input class="qOpt" maxlength="500" value="${esc(o)}" aria-label="Option ${'ABCD'[i]}"><span class="filebtn btn ghost" title="Add a picture to option ${'ABCD'[i]}">${ic('upload')}<span class="fbl">${oi[i]?'Change picture':'Picture'}</span><input type="file" class="qOptImg" accept="${PICS}" aria-label="Picture for option ${'ABCD'[i]}"></span></label>${oi[i]?`<div class="optcur" data-cur="${i}">${optPic(oi[i])}<label class="check"><input type="checkbox" class="qOptDel"><span>Remove this picture</span></label></div>`:''}`).join('')}<p class="muted helptext">An option can be text, a picture, or both. Pictures are PNG, JPEG, GIF or WebP, up to 2 MB each.</p></fieldset>
    <div class="fields"><label class="field wide">Picture (optional: PNG, JPEG, GIF or WebP, up to 2 MB)<input type="file" id="qImg" accept="image/png,image/jpeg,image/gif,image/webp"></label>
      ${q.image?`<div class="field wide">${figure(q.image)}<label class="check"><input type="checkbox" id="qImgDel"><span>Remove this picture</span></label></div>`:''}
      <label class="field wide">Learning outcome (optional)<input id="qOut" maxlength="80" value="${esc(q.outcome)}" placeholder="e.g. LO2 Circuit analysis"></label>
      <label class="field wide">Explanation (optional; shown in practice mode and in released reviews)<textarea id="qExp" rows="3" maxlength="2000">${esc(q.explanation)}</textarea></label>
      <label class="field wide">Picture for the explanation (optional)<input type="file" id="qExpImg" accept="${PICS}"></label>
      ${q.explanation_image?`<div class="field wide"><img class="qimg" src="/api/media/${+q.explanation_image}" alt="Picture for the explanation"><label class="check"><input type="checkbox" id="qExpDel"><span>Remove this picture</span></label></div>`:''}</div>
    <div><h3 class="h3 mb12">Preview</h3><div class="card qprev" id="qPrev"></div></div>
    <p class="formerr" id="qErr" role="alert" hidden></p>
    <div class="btnrow"><button class="btn" type="submit">${ic('check')} Save</button>${n?`<button class="btn ghost" type="button" id="qMore">Save and add another</button>`:''}<button class="btn ghost" type="button" id="qCancel">Cancel</button></div></form>`,'wide');
  const read=()=>({section:$('#qSec').value.trim(),points:+$('#qPts').value,text:$('#qText').value.trim(),options:$$('.qOpt',wrap).map(e=>e.value.trim()),correct:+($('input[name=qCor]:checked',wrap)||{value:0}).value,outcome:$('#qOut').value.trim(),explanation:$('#qExp').value.trim(),practice:$('#qPrac').value==='1'});
  // which picture each option will have after saving: a newly chosen file, the current one, or none
  const optFile=i=>$$('.qOptImg',wrap)[i].files[0], optGone=i=>{ const c=$(`[data-cur="${i}"] .qOptDel`,wrap); return !!(c&&c.checked); };
  const optWillHave=i=>!!optFile(i)||(!!oi[i]&&!optGone(i));
  const shown={};          // file -> data: address, so the preview can show a picture that is not uploaded yet
  const local=f=>{ if(!f) return ''; const k=f.name+f.size+f.lastModified; if(shown[k]) return shown[k]===1?'':`<img class="optimg" src="${shown[k]}" alt="">`; shown[k]=1; const r=new FileReader(); r.onload=()=>{ shown[k]=/^data:image\/(png|jpeg|gif|webp);base64,/.test(r.result)?r.result:1; prev(); }; r.readAsDataURL(f); return ''; };
  const prev=()=>{ const v=read(); $$('.qOptImg',wrap).forEach((e,i)=>{ $('.fbl',e.parentNode).textContent=e.files[0]?e.files[0].name.slice(0,18):(oi[i]?'Change picture':'Picture'); });
    $('#qPrev').innerHTML=`<h1 class="qtext">${rich(v.text)||'<span class="muted">Your question appears here.</span>'}</h1><div class="opts">${v.options.map((o,i)=>`<div class="opt ${i===v.correct?'right':''}"><span class="letter">${'ABCD'[i]}</span><span class="txt">${rich(o)}${optFile(i)?local(optFile(i)):(optGone(i)?'':optPic(oi[i]))}</span></div>`).join('')}</div>${v.explanation?`<p class="explain">${rich(v.explanation)}</p>`:''}`; };
  wrap.addEventListener('input',prev); wrap.addEventListener('change',prev); prev();
  $('#qCancel').onclick=()=>openBank();
  let busy=false;
  const save=async again=>{
    if(busy) return; const v=read(), er=$('#qErr'), fail=m=>{er.textContent=m;er.hidden=false;er.scrollIntoView({block:'nearest'});};
    if(!v.section) return fail('Give the section a name.');
    if(!v.text) return fail('Write the question.');
    if(v.options.some((o,i)=>!o&&!optWillHave(i))) return fail('Fill in all four options. An option needs text, a picture, or both.');
    const texts=v.options.filter(Boolean); if(new Set(texts).size<texts.length) return fail('Two options are the same.');
    const f=$('#qImg').files[0], fx=$('#qExpImg').files[0];
    if([f,fx,0,1,2,3].some(x=>{ const y=typeof x==='number'?optFile(x):x; return y&&y.size>2*1024*1024; })) return fail('A picture is larger than 2 MB.');
    v.picture_options=[0,1,2,3].map(optWillHave);
    busy=true;
    try{
      const r=await api('POST','/api/host/question',q.id?{id:q.id,question:v}:{question:v}), id=q.id||r.id;
      if(f) await api('POST','/api/host/question-image?id='+id,undefined,f);
      else if($('#qImgDel')&&$('#qImgDel').checked) await api('POST','/api/host/question-image?id='+id,undefined,new Blob([]));
      for(const i of [0,1,2,3]){ const slot='abcd'[i];
        if(optFile(i)) await api('POST',`/api/host/question-image?id=${id}&slot=${slot}`,undefined,optFile(i));
        else if(oi[i]&&optGone(i)) await api('POST',`/api/host/question-image?id=${id}&slot=${slot}`,undefined,new Blob([])); }
      if(fx) await api('POST',`/api/host/question-image?id=${id}&slot=x`,undefined,fx);
      else if($('#qExpDel')&&$('#qExpDel').checked) await api('POST',`/api/host/question-image?id=${id}&slot=x`,undefined,new Blob([]));
      store.set('lastSection',v.section);
      await loadDash(false); toast(`${ic('check')} Question saved.`);
      again?openEditor(null,[...new Set(secs.concat(v.section))]):openBank();
    }catch(x){ busy=false; if(x.status===401) return hostError(x); fail(x.message); }
  };
  $('#qForm').addEventListener('submit',e=>{e.preventDefault();save(false);});
  const more=$('#qMore'); if(more) more.onclick=()=>save(true);
  $('#qSec').focus();
}

/* ---------- host: student list ---------- */
// "12345, Name" lines (comma, tab or space after the ID; the name is optional) become the student_id,name file the server checks
function rosterCsv(text, codes){
  return 'student_id,name,code\n'+text.split(/\r?\n/).map(l=>l.trim()).filter(l=>l&&!/^student_id\b/i.test(l)).map(l=>{
    const m=l.match(/^"?([^",;\t ]+)"?\s*[,;\t ]?\s*(.*)$/)||[l,'?',''], name=(m[2]||'').replace(/^"|"$/g,'').replace(/""/g,'"').trim();
    return m[1]+',"'+name.replace(/"/g,'""')+'",'+((codes&&codes[m[1]])||''); }).join('\n')+'\n';
}
async function openRoster(){
  const n=state.ov.roster, closed=state.ov.session.status==='closed';
  let cur=[]; try{ cur=(await api('GET','/api/host/roster')).students; }catch(x){ return hostError(x); }
  drawer('Allowed students', dhead('','Allowed students','Optional. With a list, only the student IDs on it can sign in to the exam, practice and results, and their names appear in the reports.')+`
    <div class="tiers"><div>Allowed<b>${n||'—'}</b>${n?'student IDs':'no list: any ID can sign in'}</div></div>
    ${closed?`<span class="chip neutral">${ic('lock')} This session is closed. Start a new session to change the list.</span>`:`
    <div><h3 class="h3">Type or paste the IDs</h3><p class="muted helptext">One student per line: the ID, then optionally a comma and the name. You can copy a column straight from Excel. Add a late student during the exam by adding a line and saving again.</p>
      <textarea id="rosterText" class="rostertext" rows="9" spellcheck="false" placeholder="202100417, Sara Ahmed&#10;202100418, Omar Khalid&#10;202100419">${esc(cur.map(r=>r.student_id+(r.name?', '+r.name:'')).join('\n'))}</textarea>
      <div class="btnrow"><button class="btn" id="rosterSave">${ic('check')} Save the list</button><span class="muted helptext" id="rosterCount"></span></div></div>
    <details class="pctbox"><summary>${ic('upload')} Upload a file instead</summary><p class="muted helptext">A CSV file with two columns. It replaces the current list. A third column, <code>code</code>, sets your own personal sign-in codes.</p>
      <pre class="code">student_id,name\n202100417,Sara Ahmed\n202100418,Omar Khalid</pre>
      <label class="drop"><input type="file" id="rosterFile" accept=".csv,text/csv">${ic('upload')}<span><strong>Choose a CSV file</strong></span></label></details>
    <div id="rosterOut" aria-live="polite"></div>
    ${n?`<button class="btn ghost" id="rosterOff">${ic('trash')} Remove the list (any ID can sign in)</button>`:''}
    <div class="codebox2"><h3 class="h3">${ic('shield')} Sign-in codes</h3><p class="muted helptext">A student ID is easy to guess. A code stops one student signing in as another. Both kinds are optional and can be used together.</p>
      <div class="coderow"><div><strong>Exam code</strong><span class="muted helptext">One code for the whole room. The invigilator shows it on the board when the exam starts.</span></div>
        ${state.ov.session.access_code?`<span class="bigcode">${esc(state.ov.session.access_code)}</span><button class="btn ghost" id="ecShow">${ic('eye')} Show large</button><button class="btn ghost" id="ecNew">New code</button><button class="btn ghost" id="ecOff">Turn off</button>`:`<button class="btn" id="ecNew">${ic('plus')} Turn on</button>`}</div>
      <div class="coderow"><div><strong>Personal codes</strong><span class="muted helptext">A different code for each student on the list, printed on a slip. ${cur.filter(r=>r.code).length} of ${cur.length} students have one.</span></div>
        ${!cur.length?'<span class="muted helptext">Save a list first.</span>':cur.some(r=>r.code)?`<button class="btn ghost" id="pcPrint">${ic('print')} Print slips</button>${cur.some(r=>!r.code)?`<button class="btn ghost" id="pcMake">Codes for the rest</button>`:''}<button class="btn ghost" id="pcAll">New codes</button><button class="btn ghost" id="pcNone">Remove</button>`:`<button class="btn" id="pcMake">${ic('plus')} Make codes</button>`}</div></div>`}`);
  if(closed) return;
  const send=async(body,typed)=>{ const out=$('#rosterOut');
    try{ const r=await api('POST','/api/host/roster',undefined,body);
      if(r.ok){ await loadDash(false); await openRoster(); toast(`${ic('check')} ${r.count?`Allowed students saved: ${r.count}. Only these IDs can sign in.`:'List removed. Any ID can sign in.'}`); }
      else out.innerHTML=`<div class="bankres"><span class="chip bad">${ic('x')} The list needs fixing. Nothing was changed.</span><ul class="errs">${r.errors.slice(0,12).map(e=>`<li>${esc(typed?e.replace(/^Row (\d+):/,(m,k)=>'Line '+(k-1)+':'):e)}</li>`).join('')}</ul></div>`;
    }catch(x){ if(x.status===401) return hostError(x); out.innerHTML=`<span class="chip bad">${ic('x')} ${esc(x.message)}</span>`; } };
  const ta=$('#rosterText'), cnt=()=>{ const k=ta.value.split(/\n/).filter(l=>l.trim()).length; $('#rosterCount').textContent=k?`${k} ${k===1?'line':'lines'}`:'Empty: saving removes the list'; };
  ta.oninput=cnt; cnt();
  const codes={}; cur.forEach(r=>{ if(r.code) codes[r.student_id]=r.code; });
  $('#rosterSave').onclick=()=>send(rosterCsv(ta.value,codes),true);       // students keep the personal code they already have
  const code=async(path,body,msg)=>{ try{ const r=await api('POST',path,body); await loadDash(false); await openRoster(); toast(`${ic('check')} ${msg(r)}`); }catch(x){ if(x.status===401) return hostError(x); toast(esc(x.message)); } };
  const on=(id,fn)=>{ const b=$(id); if(b) b.onclick=fn; };
  on('#ecNew',()=>code('/api/host/exam-code',{mode:'new'},r=>`Exam code is now ${r.access_code}. Students need it to sign in.`));
  on('#ecOff',()=>code('/api/host/exam-code',{mode:'off'},()=>'Exam code removed.'));
  on('#ecShow',()=>showExamCode(state.ov.session.access_code));
  on('#pcMake',()=>code('/api/host/roster-codes',{},r=>`${r.made} personal ${r.made===1?'code':'codes'} made.`));
  on('#pcAll',async()=>{ if(await confirmBox('Make new codes for everyone?','Every student on the list gets a new personal code. Slips you already printed stop working.','Make new codes')!==null) code('/api/host/roster-codes',{replace_all:true},r=>`${r.made} new personal codes made.`); });
  on('#pcNone',async()=>{ if(await confirmBox('Remove all personal codes?','Students will sign in without a personal code.','Remove codes')!==null) send(rosterCsv(ta.value,{}),true); });
  on('#pcPrint',()=>printDoc(`<h1>Personal sign-in codes</h1><p>${esc(state.ov.session.name)}. Cut along the lines and give each student their own slip.</p><div class="slips">${cur.filter(r=>r.code).map(r=>`<div class="slip"><span>${esc(r.name||'Student')}</span><b>${esc(r.student_id)}</b><span>Personal sign-in code</span><strong>${esc(r.code)}</strong></div>`).join('')}</div>`));
  $('#rosterFile').onchange=e=>{ if(e.target.files[0]) send(e.target.files[0]); };
  const off=$('#rosterOff'); if(off) off.onclick=()=>send('student_id,name\n');
}

/* ---------- host: question quality ---------- */
function openQuality(){
  const all=state.ov.item_analysis, secs=[...new Set(all.map(q=>q.section))], pts=[...new Set(all.map(q=>q.points))].sort((a,b)=>a-b);
  const row=q=>{ const tot=Math.max(1,q.picks.reduce((a,c)=>a+c,0)); return `<li><span class="st ${q.flags.length?'bad':'ok'}">${ic(q.flags.length?'flag':'check')}</span><span><strong>${q.percent}% correct</strong> of ${q.shown} · ${esc(q.section)} · ${q.points} pt${q.avg_seconds!=null?` · average ${dur(q.avg_seconds)}`:''}</span><span class="muted">${q.discrimination==null?'':`separates ${q.discrimination>0?'+':''}${q.discrimination}`}</span>
      <div class="qd"><p>${rich(q.text)}</p><div class="picks">${q.picks.map((n,i)=>`<span class="${i===q.correct_option?'good':''}">${'ABCD'[i]}<span class="mini"><i style="width:${n/tot*100}%"></i></span>${n}</span>`).join('')}</div>${q.flags.map(f=>`<span class="chip flagc">${ic('flag')} ${esc(f)}</span>`).join('')}</div></li>`; };
  const wrap=drawer('Question quality', dhead('','Question quality','How each question performed in this session. Flags point to questions worth a second look before they are used again.')+`
    <p class="muted small nomargin">"Separates" compares the strongest and weakest quarter of students: a healthy question is answered correctly more often by strong students (above +0.2). It needs at least 6 submitted students.</p>
    <div class="qm-tools"><label>Section<select id="qmSec"><option value="">All sections</option>${secs.map(x=>`<option>${esc(x)}</option>`).join('')}</select></label>
      <label>Points<select id="qmPts"><option value="">All points</option>${pts.map(x=>`<option value="${x}">${x}-point questions</option>`).join('')}</select></label>
      <label>Order<select id="qmSort"><option value="flag">Flagged first</option><option value="hard">Hardest first</option><option value="easy">Easiest first</option><option value="phi">Points, highest first</option><option value="plo">Points, lowest first</option><option value="slow">Slowest first</option></select></label></div>
    <div class="muted small" id="qmCount" aria-live="polite"></div>
    <ol class="qlist bank" id="qmList"></ol>`,'wide');
  const $w=q=>wrap.querySelector(q);
  const paint=()=>{ const sec=$w('#qmSec').value, p=$w('#qmPts').value, o=$w('#qmSort').value;
    const v=all.filter(q=>(!sec||q.section===sec)&&(!p||q.points===+p)).sort((a,b)=>o==='hard'?a.percent-b.percent:o==='easy'?b.percent-a.percent:o==='phi'?(b.points-a.points)||(a.percent-b.percent):o==='plo'?(a.points-b.points)||(a.percent-b.percent):o==='slow'?(b.avg_seconds||0)-(a.avg_seconds||0):(b.flags.length-a.flags.length)||(a.percent-b.percent));
    $w('#qmCount').textContent=v.length?`Showing ${v.length} of ${all.length} questions`:'';
    $w('#qmList').innerHTML=v.map(row).join('')||'<li class="muted">No questions match these filters.</li>'; };
  paint(); ['#qmSec','#qmPts','#qmSort'].forEach(q=>$w(q).onchange=paint);
}

/* ---------- host: live monitoring (read-only; refreshed every few seconds while the exam is open) ---------- */
const LIVE = {writing:['Writing','ok'], away:['Away from window','away'], stuck:['Stuck on a question','stuck'], disconnected:['Disconnected','off'], submitted:['Submitted','done']};
const ALERT = {left_window:'Left the exam window', returned:'Came back to the exam window', fullscreen_exit:'Left full screen', copy:'Tried to copy', paste:'Tried to paste', submitted:'Submitted the exam', disconnected:'Lost the connection', stuck:'Has been on one question for over 4 minutes'};
let livePoll = null, liveFilter = 'all';
function startLivePoll(){
  clearInterval(livePoll);
  if(!state.csrf || !state.ov || state.ov.session.status !== 'open'){ closeLive(); return; }
  const run = async () => {
    if(document.hidden || state.preview || (!$('#liveStrip') && !$('#liveWrap'))) return;
    try{ state.live = await api('GET','/api/host/live'); paintStrip(); paintLive(); }
    catch(x){ if(x.status === 401){ clearInterval(livePoll); closeLive(); } }
  };
  run(); livePoll = setInterval(run, 3000);
}
function paintStrip(){
  const el = $('#liveStrip'), d = state.live; if(!el) return;
  if(!d){ el.innerHTML = `<span class="live"><i></i>Live</span><span class="muted">Loading…</span>`; return; }
  const c = d.counts;
  el.innerHTML = `<span class="live"><i></i>Live now</span>${Object.keys(LIVE).map(k=>`<span class="lchip s-${LIVE[k][1]}${c[k]?'':' zero'}"><i></i>${LIVE[k][0]} <b>${c[k]}</b></span>`).join('')}<span class="sp"></span><span class="linkbtn">Open live monitoring ${ic('arrow')}</span>`;
}
function openLive(){
  if($('#liveWrap')) return;
  const w = document.createElement('div'); w.id = 'liveWrap'; w.setAttribute('role','region'); w.setAttribute('aria-label','Live monitoring');
  w.innerHTML = `<div class="live-top"><button class="btn ghost" id="liveBack">${ic('arrow','flip')} Back to dashboard</button><h1>Live monitoring</h1><span class="live"><i></i>Updating every 3 seconds</span><span class="chip pts" id="livePaused" hidden>${ic('clock')} Exam paused: timers are stopped</span><span class="sp"></span><span class="chip neutral">${ic('lock')} Read-only</span></div>
    <div class="live-kpis" id="liveKpis"></div>
    <div class="live-cols"><div><div class="live-bar"><div class="live-filters" id="liveFilters" role="group" aria-label="Show"></div></div><div class="live-grid" id="liveGrid"></div></div>
      <aside class="card live-feed"><h2>Alerts as they happen</h2><ol id="liveFeed" tabindex="0" aria-label="Alerts, newest first"></ol></aside></div>`;
  document.body.appendChild(w); document.body.classList.add('live-open');
  $('#liveBack', w).onclick = closeLive; $('#liveBack', w).focus();
  w.addEventListener('click', e => {
    const f = e.target.closest('[data-lf]'); if(f){ liveFilter = f.dataset.lf; return paintLive(); }
    const t = e.target.closest('[data-live]'); if(t) openAttempt(+t.dataset.live);
  });
  w.addEventListener('keydown', e => { if(e.key === 'Escape' && !$('#drawerWrap') && !$('#modalWrap')) closeLive(); });
  paintLive(); startLivePoll();
}
function closeLive(){ const w = $('#liveWrap'); if(w){ w.remove(); document.body.classList.remove('live-open'); } }
function paintLive(){
  const lp = $('#livePaused'); if(lp && state.live) lp.hidden = !state.live.session.paused;
  const w = $('#liveWrap'), d = state.live; if(!w || !d) return;
  const c = d.counts, all = d.students, active = all.filter(x=>x.state!=='submitted');
  const avg = active.length ? Math.round(active.reduce((a,x)=>a+x.answered,0)/active.length) : 0, total = all.length ? all[0].total : 0;
  $('#liveKpis').innerHTML = Object.keys(LIVE).map(k=>`<div class="card lkpi s-${LIVE[k][1]}${c[k]?'':' zero'}"><span>${LIVE[k][0]}</span><b>${c[k]}</b></div>`).join('') + `<div class="card lkpi"><span>Average answered</span><b>${avg}<small> of ${total}</small></b></div>`;
  const need = x => ['away','stuck','disconnected'].includes(x.state);
  const filters = [['all','All students',all.length],['need','Needs attention',all.filter(need).length],['writing','Writing',c.writing],['submitted','Submitted',c.submitted]];
  $('#liveFilters').innerHTML = filters.map(([k,l,n])=>`<button type="button" data-lf="${k}" aria-pressed="${liveFilter===k}">${l} <b>${n}</b></button>`).join('');
  const show = all.filter(x => liveFilter==='all' || (liveFilter==='need' ? need(x) : x.state===liveFilter));
  $('#liveGrid').innerHTML = show.map(x => { const L = LIVE[x.state], done = x.state==='submitted';
    return `<button type="button" class="ltile s-${L[1]}" data-live="${x.id}">
      <span class="lrow"><span class="lsid">${esc(x.student_id)}</span><span class="ldot" title="${L[0]}"></span></span>${x.name?`<span class="lname">${esc(x.name)}</span>`:''}
      <span class="lq">${done?`Submitted · ${x.answered} of ${x.total} answered`:`<b>Question ${x.question} of ${x.total}</b> · ${esc(x.section||'')}`}</span>
      <span class="lbar"><i style="width:${x.total?x.answered/x.total*100:0}%"></i></span>
      <span class="lstats"><span>${done?'Time used':'On this question'}<b>${dur(done?x.used_seconds:x.on_question_seconds)}</b></span><span>Answered<b>${x.answered}</b></span><span>Score so far<b>${x.score_so_far==null?'—':x.score_so_far+'%'}</b></span></span>
      <span class="lchips">${done?'':`<span class="lchip s-${L[1]}"><i></i>${L[0]}</span>`}${x.left_window?`<span class="lchip s-away plain">Left window ×${x.left_window}</span>`:''}${x.extra_minutes?`<span class="lchip plain">+${x.extra_minutes} min</span>`:''}</span></button>`; }).join('')
    || `<p class="muted">${all.length?'No students match this filter.':'No student has signed in yet.'}</p>`;
  $('#liveFeed').innerHTML = d.alerts.map(a=>`<li class="a-${a.type}"><time>${new Date(a.at*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time><span><b>${esc(a.student_id)}</b> ${ALERT[a.type]||esc(a.type)}</span></li>`).join('') || '<li class="muted">Nothing to report yet.</li>';
}

/* ---------- host: past sessions ---------- */
async function openHistory(){
  let d; try{ d=await api('GET','/api/host/history'); }catch(x){ return hostError(x); }
  const ss=d.sessions, secs=[...new Set(ss.flatMap(x=>x.sections.map(y=>y.section)))];
  const wrap=drawer('Past sessions', dhead('','Past sessions','Compare cohorts over time. Every session stays saved on the Pi.')+`
    <div><h3 class="h3 mb12">Average score by session</h3><div class="sbars">${ss.map((x,i)=>`<div class="sbar"><span>${esc(x.name)}</span><div class="tr"><i style="--i:${i};width:${x.stats.average||0}%"></i></div><b>${pct(x.stats.average)}</b></div>`).join('')}</div></div>
    <div class="tablewrap flat"><table class="small"><thead><tr><th>Session</th><th>Date</th><th>Students</th><th>Average</th><th>Median</th><th>Pass rate</th><th></th></tr></thead><tbody>${ss.map(x=>`<tr><td>${esc(x.name)}</td><td>${new Date(x.created_at*1000).toLocaleDateString()}</td><td>${x.stats.submitted}</td><td><b>${pct(x.stats.average)}</b></td><td>${pct(x.stats.median)}</td><td>${pct(x.stats.pass_rate)}</td><td class="right">${x.stats.students?`<button class="linkbtn" data-exp="${x.id}">${ic('download')} ZIP</button><button class="linkbtn" data-xls="${x.id}">${ic('chart')} Excel</button><button class="linkbtn" data-prt="${x.id}">${ic('print')} Print</button>`:''}</td></tr>`).join('')}</tbody></table></div>
    ${secs.length?`<div><h3 class="h3 mb12">Section averages by session</h3><div class="tablewrap flat"><table class="small"><thead><tr><th>Section</th>${ss.map(x=>`<th>${esc(x.name)}</th>`).join('')}</tr></thead><tbody>${secs.map(sec=>`<tr><td>${esc(sec)}</td>${ss.map(x=>{const v=x.sections.find(y=>y.section===sec);return `<td>${v?pct(v.percent):'—'}</td>`;}).join('')}</tr>`).join('')}</tbody></table></div></div>`:''}`,'wide');
  wrap.addEventListener('click',async e=>{
    const ex=e.target.closest('[data-exp]'); if(ex) return exportAll(+ex.dataset.exp);
    const xl=e.target.closest('[data-xls]'); if(xl) return exportAll(+xl.dataset.xls,true);
    const pr=e.target.closest('[data-prt]'); if(pr){ try{ printDoc(sessionReport(await api('GET','/api/host/session-overview?id='+pr.dataset.prt))); }catch(x){ hostError(x); } } });
}

/* ---------- host: exam settings ---------- */
const DEFAULT_SHARE=[[/circuit/i,25],[/electronic/i,25],[/signal/i,20],[/magnet/i,15],[/digital/i,15]];
function openSettings(){
  const ses=state.ov.session, bp=state.ov.bank.blueprint, draft=ses.status==='draft', dis=draft?'':'disabled';
  const guess=bp.map(b=>(DEFAULT_SHARE.find(d=>d[0].test(b.section))||[])[1]);
  const share=guess.every(v=>v)&&guess.reduce((x,y)=>x+y,0)===100?guess:bp.map((_,i)=>Math.floor(100/bp.length)+(i<100%bp.length?1:0));
  const row=(b,s)=>`<tr><td>${esc(b.section)}</td>${[1,2,4].map((p,k)=>`<td><input class="num" type="number" min="0" max="${b.available[k]}" value="${Math.min(b.counts[k],b.available[k])}" data-s="${s}" data-k="${k}" aria-label="${esc(b.section)}, ${p} point questions" ${b.available[k]&&draft?'':'disabled'}><span class="muted"> of ${b.available[k]}</span></td>`).join('')}<td data-share="${s}"></td></tr>`;
  const wrap=drawer('Exam settings', dhead('','Exam settings',draft?'Everything here can be changed until the exam is opened.':'This session has been opened, so only the look can still be changed.')+`
    <div class="fields">
      <label class="field wide">Session name<input id="sName" maxlength="80" value="${esc(ses.name)}" ${dis}></label>
      <label class="field">Time allowed (minutes)<input id="sDur" type="number" min="5" max="600" value="${ses.duration_min}" ${dis}></label>
      <label class="field">Pass mark (%)<input id="sPass" type="number" min="0" max="100" value="${ses.pass_mark}" ${dis}></label>
      <label class="field wide">Look (theme)<select id="sTheme">${THEMES.map(t=>`<option value="${t.id}" ${t.id===ses.theme?'selected':''}>${t.name}</option>`).join('')}</select></label>
      <label class="field wide">Logo in the header<select id="sLogo"><option value="">No logo</option>${LOGOS.map(l=>`<option value="${l.id}" ${l.id===state.ov.logo?'selected':''}>${esc(l.name)}</option>`).join('')}</select></label>
    </div>
    <label class="field">Moving between questions<select id="sNav" ${dis}>
      <option value="free"${ses.nav_rule==='free'?' selected':''}>Free: back and forward anywhere, answers can change until submitting</option>
      <option value="section"${ses.nav_rule==='section'?' selected':''}>By section: free inside a section, no return to an earlier section</option>
      <option value="forward"${ses.nav_rule==='forward'?' selected':''}>Forward only: no going back, an answer is final once the student moves on</option></select></label>
    <div class="checks">
      <label class="check"><input type="checkbox" id="sSame" ${ses.same_set?'checked':''} ${dis}><span><strong>Every student gets the same questions.</strong> One random pick per section and point level is made when the exam opens. Turn this off to give each student their own random pick.</span></label>
      <label class="check"><input type="checkbox" id="sOrder" ${ses.shuffle_order?'checked':''} ${dis}><span><strong>Question order differs per student.</strong> Questions stay grouped by section; the order inside each section is shuffled for each student.</span></label>
      <label class="check"><input type="checkbox" id="sFull" ${ses.fullscreen?'checked':''} ${dis}><span><strong>Students take the exam in full screen.</strong> The exam fills the screen when it starts. If a student leaves full screen, the exam is covered until they return, and you are told.</span></label>
      <label class="check"><input type="checkbox" id="sShuffle" ${ses.shuffle?'checked':''} ${dis}><span><strong>Shuffle the A to D options per student.</strong> Turn this off if any question says "all of the above" or refers to an option by its letter.</span></label>
    </div>
    <div><h3 class="h3">Questions per section</h3><p class="muted helptext">Choose how many 1, 2 and 4 point questions each section has. When the bank holds more than you ask for, the questions are picked at random.</p>
    ${bp.length?`<div class="tablewrap flat"><table class="small"><thead><tr><th>Section</th><th>1 pt</th><th>2 pt</th><th>4 pt</th><th>Share of exam</th></tr></thead><tbody>${bp.map(row).join('')}</tbody></table></div>
    <div class="tiers mt12" id="setTotals"></div>`:`<p class="muted">Upload a question bank first.</p>`}</div>
    ${bp.length&&draft?`<details class="pctbox"><summary>${ic('target')} Fill in the table from percentages</summary>
      <p class="muted helptext">Give the exam length, each section's share of the questions, and the mix of 1, 2 and 4 point questions. The table above is filled in as closely as the bank allows.</p>
      <div class="fields"><label class="field wide">Questions in the exam<input id="pN" type="number" min="1" max="2000" value="${Math.max(1,state.ov.bank.exam_questions)}"></label>
      ${bp.map((b,s)=>`<label class="field">${esc(b.section)} (%)<input type="number" min="0" max="100" value="${share[s]}" data-ps="${s}"></label>`).join('')}</div>
      <div class="fields three">${[30,50,20].map((v,k)=>`<label class="field">${[1,2,4][k]}-point (%)<input type="number" min="0" max="100" value="${v}" data-pm="${k}"></label>`).join('')}</div>
      <button type="button" class="btn ghost" id="pApply">${ic('bolt')} Fill in the table</button><p class="formerr" id="pMsg" role="status" hidden></p></details>`:''}
    <div class="btnrow"><button class="btn" id="saveSet">${ic('check')} Save settings</button>${bp.length&&draft?`<button class="btn ghost" id="useAll">Use every question in the bank</button>`:''}</div>
    <details class="pctbox"><summary>${ic('one')} Instructions shown before the exam starts</summary>
      <p class="muted helptext">One instruction per line. Students must tick a box to confirm they have read them before the clock starts.</p>
      <label class="field wide"><textarea id="sInstr" rows="8" maxlength="4000" aria-label="Instructions" ${dis}>${esc(ses.instructions)}</textarea></label></details>
    <details class="pctbox"><summary>${ic('book')} Formula sheet</summary>
      <p class="muted helptext">Students open this from a Formulas button during the exam. Type formulas between dollar signs, for example <code>$P = VI$</code>, and/or add a picture of your sheet.</p>
      <label class="field wide"><textarea id="sFormula" rows="7" maxlength="20000" aria-label="Formula sheet text" ${dis}>${esc(ses.formula_text)}</textarea></label>
      <div class="formulas" id="sFormulaPrev"></div>
      ${ses.formula_image?figure(ses.formula_image):''}
      ${draft?`<div class="btnrow"><label class="btn ghost filebtn">${ic('upload')} ${ses.formula_image?'Replace the picture':'Add a picture'}<input type="file" id="sFormulaImg" accept="image/png,image/jpeg,image/gif,image/webp"></label>${ses.formula_image?`<button type="button" class="btn ghost" id="sFormulaDel">${ic('trash')} Remove the picture</button>`:''}</div>`:''}</details>
    <details class="pctbox" ${ses.status==='closed'?'open':''}><summary>${ic('chart')} After the exam: results and practice</summary>
      <div class="fields"><label class="field wide">What students can see with their result code<select id="sRelease" ${ses.status==='closed'?'':'disabled'}>
        <option value="none" ${ses.release==='none'?'selected':''}>Nothing yet</option><option value="summary" ${ses.release==='summary'?'selected':''}>Their report: scores, strong and weak areas, pacing (no questions shown)</option><option value="review" ${ses.release==='review'?'selected':''}>Their report plus every question, the correct answers and explanations</option></select></label></div>
      <p class="muted helptext">${ses.status==='closed'?'Students go to the results page with their ID and the code shown when they submitted. You can find any student\'s code in their attempt.':'This unlocks when the exam is closed.'} Choose the second option only if you do not plan to reuse these questions.</p>
      <label class="check"><input type="checkbox" id="sInstant" ${ses.instant_results?'checked':''}><span><strong>Show results right after submitting.</strong> Each student sees their own score, pass or not, and section scores as soon as they submit. The questions and correct answers are never shown at that point, because other students may still be writing.</span></label>
      <label class="check"><input type="checkbox" id="sPractice" ${ses.practice_open?'checked':''}><span><strong>Open practice mode.</strong> Students can work through the ${state.ov.bank.practice_questions} practice questions with answers and explanations. It pauses by itself while an exam is running.</span></label></details>
    <details class="pctbox"><summary>${ic('shield')} Change the host password</summary>
      <div class="fields"><label class="field wide">Current password<input id="pwOld" type="password" autocomplete="current-password"></label><label class="field wide">New password (at least 10 characters)<input id="pwNew" type="password" autocomplete="new-password"></label></div>
      <button type="button" class="btn ghost" id="pwSave">Change password</button></details>`);
  const inp=(s,k)=>$(`input[data-s="${s}"][data-k="${k}"]`,wrap);
  const read=()=>bp.map((_,s)=>[0,1,2].map(k=>{const e=inp(s,k);return Math.max(0,Math.min(+e.max,Math.floor(+e.value||0)));}));
  const paint=()=>{ if(!bp.length) return; const b=read(),pts=b.map(r=>r[0]+2*r[1]+4*r[2]),tot=pts.reduce((a,c)=>a+c,0),nq=b.flat().reduce((a,c)=>a+c,0);
    bp.forEach((_,s)=>$(`[data-share="${s}"]`,wrap).innerHTML=`<span class="mini"><i style="width:${tot?pts[s]/tot*100:0}%"></i></span>${tot?Math.round(pts[s]/tot*100):0}% <span class="muted">of points</span>`);
    $('#setTotals').innerHTML=`<div>Questions<b>${nq}</b>per student</div><div>Total points<b>${tot}</b>per student</div><div>In the bank<b>${state.ov.bank.questions}</b>questions</div>`;};
  wrap.addEventListener('input',paint); paint();
  const fprev=()=>{ $('#sFormulaPrev').innerHTML=rich($('#sFormula').value); }; $('#sFormula').addEventListener('input',fprev); fprev();
  const fimg=async body=>{ try{ await api('POST','/api/host/formula-image',undefined,body); await loadDash(false); openSettings(); toast(`${ic('check')} Formula sheet picture updated.`); }catch(x){ hostError(x); } };
  const fi=$('#sFormulaImg'); if(fi) fi.onchange=e=>{ const f=e.target.files[0]; if(!f) return; if(f.size>3*1024*1024) return toast('The picture is larger than 3 MB.'); fimg(f); };
  const fd=$('#sFormulaDel'); if(fd) fd.onclick=()=>fimg(new Blob([]));
  const ua=$('#useAll'); if(ua) ua.onclick=()=>{bp.forEach((_,s)=>[0,1,2].forEach(k=>{inp(s,k).value=inp(s,k).max;}));paint();};
  const pa=$('#pApply'); if(pa) pa.onclick=()=>{
    const N=Math.max(1,Math.floor(+$('#pN').value||0)), ws=bp.map((_,s)=>Math.max(0,+$(`[data-ps="${s}"]`,wrap).value||0)), mix=[0,1,2].map(k=>Math.max(0,+$(`[data-pm="${k}"]`,wrap).value||0));
    const msg=$('#pMsg'), say=m=>{msg.textContent=m;msg.hidden=false;};
    if(Math.round(ws.reduce((a,c)=>a+c,0))!==100) return say('The section percentages must add up to 100.');
    if(Math.round(mix.reduce((a,c)=>a+c,0))!==100) return say('The 1, 2 and 4 point percentages must add up to 100.');
    let short=0, total=0;
    bp.forEach((b,s)=>{ const n=Math.round(N*ws[s]/100), c1=Math.round(n*mix[0]/100), c4=Math.round(n*mix[2]/100), want=[c1,Math.max(0,n-c1-c4),c4];
      want.forEach((w,k)=>{const v=Math.min(w,b.available[k]); short+=w-v; total+=v; inp(s,k).value=v;}); });
    paint();
    say(short?`Filled in ${total} questions. The bank is ${short} short of what the percentages ask for; add questions or adjust the numbers.`:`Filled in ${total} questions. Check the table, then save.`);
  };
  $('#saveSet').onclick=async()=>{
    const data={theme:$('#sTheme').value, logo:$('#sLogo').value, practice_open:$('#sPractice').checked, instant_results:$('#sInstant').checked};
    if(ses.status==='closed'&&$('#sRelease').value!==ses.release) data.release=$('#sRelease').value;
    if(draft){ data.name=$('#sName').value.trim(); data.duration_min=Math.floor(+$('#sDur').value); data.pass_mark=Math.floor(+$('#sPass').value);
      Object.assign(data,{nav_rule:$('#sNav').value, fullscreen:$('#sFull').checked, same_set:$('#sSame').checked, shuffle_order:$('#sOrder').checked, shuffle:$('#sShuffle').checked, instructions:$('#sInstr').value, formula_text:$('#sFormula').value});
      if(bp.length) data.blueprint=bp.map((b,s)=>({section:b.section,counts:read()[s]})); }
    try{ await api('POST','/api/host/settings',data); closeDrawer(); await loadDash(true); toast(`${ic('check')} Settings saved.`); }catch(x){ hostError(x); }
  };
  $('#pwSave').onclick=async()=>{
    try{ await api('POST','/api/host/password',{current:$('#pwOld').value,new:$('#pwNew').value}); state.csrf=null; closeDrawer(true); renderHostLogin(); toast(`${ic('check')} Password changed. Sign in with the new password.`); }
    catch(x){ toast(esc(x.message)); }
  };
}

/* ---------- student: results (released by the host) ---------- */
async function pageTheme(){ try{ state.info = await api('GET','/api/info'); applyTheme(state.info.theme); }catch(_){ applyTheme('A'); } }
async function resultsBoot(){
  document.title = 'My results · EE Mock Exit Exam'; await pageTheme();
  try{ return renderResults(await api('GET','/api/results')); }catch(_){}
  app.innerHTML = `<section class="view login"><form class="card" id="resForm" novalidate>
    <div class="badge-ic">${ic('chart')}</div><h1>See my results</h1>
    <label for="rid">Student ID<input id="rid" inputmode="numeric" autocomplete="off" maxlength="12"></label>
    <label for="rcode">Result code<input id="rcode" autocomplete="off" maxlength="12" placeholder="shown when you submitted" class="upper"></label>
    <p class="formerr" id="resErr" role="alert" hidden></p>
    <button class="btn" type="submit">Show my results ${ic('arrow','arrow')}</button>
    <span class="muted small">Lost your code? The department can look it up for you.</span>
    <div class="linkrow"><a class="linkbtn" href="/">${ic('arrow')} Back to the exam sign-in</a></div></form></section>`;
  $('#rid').focus();
  $('#resForm').addEventListener('submit', async e => { e.preventDefault();
    try{ renderResults(await api('POST','/api/results/login',{student_id:$('#rid').value.trim(), code:$('#rcode').value.trim()})); }
    catch(x){ const er=$('#resErr'); er.textContent=x.message; er.hidden=false; shake($('#resForm')); } });
}
function renderResults(d){
  const r = d.report, C = 2*Math.PI*49, who = `${d.name ? esc(d.name) + ' · ' : ''}${esc(d.student_id)}`;
  const bars = (rows, key, cohort) => `<div class="sbars">${rows.map((x,i) => { const c = cohort && cohort.find(y => y.section === x.section); return `<div class="sbar"><span>${esc(x[key])}</span><div class="tr"><i style="--i:${i}" data-w="${x.percent}"></i></div><b>${x.percent}%</b>${c && c.percent != null ? `<small class="muted">class ${c.percent}%</small>` : ''}</div>`; }).join('')}</div>`;
  const top = `<div class="dash-top"><h1>My results</h1><span class="muted">${who}</span><span class="sp"></span>${r?`<button class="btn ghost" id="printBtn">${ic('print')} Print or save as PDF</button>`:''}<a class="btn ghost plainlink" href="/practice">${ic('bolt')} Practice</a><button class="btn ghost" id="resOut">${ic('x')} Sign out</button></div>`;
  let body = `<div class="card panel"><h2>${ic('clock')} Nothing to show yet</h2><p class="muted">Your results have not been released. Check again after the department announces them.</p></div>`;
  if(r){
    const ans = r.items.filter(i => i.seconds != null), pace = r.duration_seconds / r.questions, avg = ans.length ? ans.reduce((a,i) => a + i.seconds, 0) / ans.length : 0;
    const slow = ans.filter(i => i.seconds > 2 * pace).length, slowWrong = ans.filter(i => i.seconds > 2 * pace && !i.is_correct).length;
    const fast = ans.filter(i => i.seconds < pace / 4 && !i.is_correct).length;
    const slowest = ans.slice().sort((a,b) => b.seconds - a.seconds).slice(0,5);
    const tips = [];
    if(r.unanswered) tips.push(`You ran out of time with ${r.unanswered} question${r.unanswered>1?'s':''} unanswered. Those score zero, so pace matters as much as accuracy.`);
    if(slow) tips.push(`You spent more than twice the target time on ${slow} question${slow>1?'s':''}${slowWrong?`, and ${slowWrong} of them still came out wrong`:''}. In the exam, make your best choice and move on when a question drags.`);
    if(fast >= 3) tips.push(`${fast} wrong answers took you under ${Math.max(5,Math.round(pace/4))} seconds each. Slow down enough to read every option.`);
    if(!tips.length) tips.push('Your pacing was steady: no question took more than twice the target time.');
    const weakest = r.sections.slice().sort((a,b) => a.percent - b.percent)[0];
    body = `<div class="kpis">
      <div class="card kpi hero"><div class="kic">${ic('target')}</div><div><div class="l">Score</div><div class="v">${r.percent}%</div><div class="s">${r.points} of ${r.total_points} points</div></div></div>
      <div class="card kpi"><div class="kic">${ic('trophy')}</div><div><div class="l">Result</div><div class="v">${r.passed?'Passed':'Not yet'}</div><div class="s">Pass mark ${r.pass_mark}%</div></div></div>
      <div class="card kpi"><div class="kic">${ic('users')}</div><div><div class="l">Class average</div><div class="v">${pct(r.cohort.average)}</div><div class="s">${r.cohort.students} students</div></div></div>
      <div class="card kpi"><div class="kic">${ic('check')}</div><div><div class="l">Right / wrong / blank</div><div class="v">${r.correct} / ${r.incorrect} / ${r.unanswered}</div><div class="s">of ${r.questions} questions</div></div></div>
      <div class="card kpi"><div class="kic">${ic('clock')}</div><div><div class="l">Time used</div><div class="v">${dur(r.seconds_used)}</div><div class="s">of ${dur(r.duration_seconds)}</div></div></div></div>
    <div class="charts">
      <div class="card panel"><h2>${ic('bolt')} By section</h2>${bars(r.sections,'section',r.cohort.sections)}
        <p class="muted small">Strongest: <strong>${esc(r.strongest)}</strong>. Study first: <strong>${esc(r.weakest)}</strong>${weakest?` (${weakest.percent}%)`:''}.</p></div>
      <div class="card panel"><h2>${ic('chart')} By question weight</h2><div class="tiers">${r.levels.map(l => `<div>${l.points}-point<b>${pct(l.percent)}</b>${l.correct} of ${l.count} correct</div>`).join('')}</div>
        ${r.outcomes.length?`<h2 class="mt12">${ic('target')} By learning outcome</h2>${bars(r.outcomes,'outcome')}`:''}</div>
      <div class="card panel"><h2>${ic('clock')} Pacing</h2>
        <div class="tiers"><div>Target<b>${dur(Math.round(pace))}</b>per question</div><div>Your average<b>${dur(Math.round(avg))}</b>per question</div><div>Over 2× target<b>${slow}</b>questions</div></div>
        <ul class="tips">${tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
        ${slowest.length?`<table class="small"><thead><tr><th>Slowest questions</th><th>You</th><th>Class</th><th></th></tr></thead><tbody>${slowest.map(i => `<tr><td>Q${i.n} · ${esc(i.section)} · ${i.points} pt</td><td>${dur(Math.round(i.seconds))}</td><td>${i.cohort_seconds==null?'—':dur(i.cohort_seconds)}</td><td>${i.is_correct?'<span class="chip ok">Right</span>':'<span class="chip bad">Wrong</span>'}</td></tr>`).join('')}</tbody></table>`:''}</div>
    </div>
    <div class="card panel"><h2>${ic('one')} Question by question${r.review?'':' <small>the questions themselves are not shown</small>'}</h2>
      ${r.review?`<ol class="qlist">${r.items.map(q => `<li><span class="st ${q.is_correct?'ok':q.answered?'bad':'none'}">${ic(q.is_correct?'check':q.answered?'x':'clock')}</span><span><strong>Q${q.n}</strong> · ${esc(q.section)} · ${q.points} pt</span><span class="muted">${q.seconds==null?'':dur(Math.round(q.seconds))}</span>
        <div class="qd"><p>${rich(q.text)}</p>${figure(q.image)}${q.answered?`<span class="${q.is_correct?'good':'wrong'}">You chose ${'ABCD'[q.choice]}. ${optHtml(q,q.choice)}</span>`:`<span class="muted">Not answered</span>`}${q.is_correct?'':`<span class="good">Correct: ${'ABCD'[q.correct]}. ${optHtml(q,q.correct)}</span>`}${explainHtml(q.explanation,q.explanation_image)}</div></li>`).join('')}</ol>`
      :`<div class="qdots">${r.items.map(q => `<span class="${q.is_correct?'ok':q.answered?'bad':'none'}" title="Q${q.n}, ${esc(q.section)}, ${q.points} pt">${q.n}</span>`).join('')}</div><p class="muted small">Green is right, red is wrong, grey is unanswered.</p>`}</div>`;
  }
  const hist = d.history.length > 1 ? `<div class="card panel"><h2>${ic('chart')} My progress across mock exams</h2><div class="sbars">${d.history.map((h,i) => `<div class="sbar"><span>${esc(h.session)}</span><div class="tr"><i style="--i:${i}" data-w="${h.percent}"></i></div><b>${h.percent}%</b></div>`).join('')}</div>
      <p class="muted small">${(() => { const a = d.history[d.history.length-2].percent, b = d.history[d.history.length-1].percent, x = Math.round((b-a)*10)/10; return x > 0 ? `Up ${x} points since the previous mock.` : x < 0 ? `Down ${-x} points since the previous mock.` : 'Level with the previous mock.'; })()}</p></div>` : '';
  const prac = d.practice.length ? `<div class="card panel"><h2>${ic('bolt')} My practice so far</h2>${bars(d.practice.map(x => ({...x, section:`${x.section} (${x.answered} answered)`})),'section')}</div>` : '';
  app.innerHTML = `<section class="view dash">${top}${r?`<p class="muted sessline">${esc(r.session)} · ${new Date(r.date*1000).toLocaleDateString()}</p>`:''}${body}${hist}${prac}</section>`;
  requestAnimationFrame(() => requestAnimationFrame(() => $$('.sbar i').forEach(e => e.style.width = e.dataset.w + '%')));
  $('#resOut').onclick = async () => { try{ await api('POST','/api/results/leave',{}); }catch(_){} resultsBoot(); };
  const pb = $('#printBtn'); if(pb) pb.onclick = () => window.print();
}

/* ---------- student: practice (separate practice questions, with the answer and explanation after each one) ---------- */
const prac = {sid:'', qs:[], i:0, right:0, log:[]};
async function practiceBoot(){
  document.title = 'Practice · EE Mock Exit Exam'; await pageTheme();
  app.innerHTML = `<section class="view login"><form class="card" id="pForm" novalidate>
    <div class="badge-ic">${ic('bolt')}</div><h1>Practice</h1>
    <p class="muted nomargin">Untimed questions with the answer and an explanation after each one. Nothing here counts toward the exam.</p>
    <label for="pid">Student ID<input id="pid" inputmode="numeric" autocomplete="off" maxlength="12" value="${esc(prac.sid)}"></label>
    <p class="formerr" id="pErr" role="alert" hidden></p>
    <button class="btn" type="submit">Continue ${ic('arrow','arrow')}</button>
    <div class="linkrow"><a class="linkbtn" href="/">${ic('arrow')} Back to the exam sign-in</a></div></form></section>`;
  $('#pid').focus();
  $('#pForm').addEventListener('submit', async e => { e.preventDefault();
    try{ const info = await api('POST','/api/practice/info',{student_id:$('#pid').value.trim()}); prac.sid = info.student_id; practiceMenu(info); }
    catch(x){ const er=$('#pErr'); er.textContent=x.message; er.hidden=false; shake($('#pForm')); } });
}
function practiceMenu(info){
  const done = s => info.summary.find(x => x.section === s), total = info.sections.reduce((a,s) => a + s.count, 0);
  const tile = (name, count, sec) => { const d = sec != null && done(sec); return `<button class="card drill" data-sec="${sec==null?'':esc(sec)}" data-all="${sec==null?1:''}"><strong>${esc(name)}</strong><span class="muted small">${count} questions available</span>${d?`<span class="mini"><i style="width:${d.percent}%"></i></span><span class="small">${d.percent}% right of ${d.answered} answered</span>`:`<span class="small muted">${sec==null?'A mix from every section':'Not tried yet'}</span>`}</button>`; };
  app.innerHTML = `<section class="view dash"><div class="dash-top"><h1>Practice</h1><span class="muted">Student ${esc(prac.sid)}</span><span class="sp"></span>
      <label class="field inline">Questions per round<select id="pCount"><option>5</option><option selected>10</option><option>20</option></select></label><a class="btn ghost plainlink" href="/">${ic('x')} Leave</a></div>
    <p class="muted nomargin">Pick a section to drill, or mix them all. Start with the section where your score is lowest.</p>
    <div class="drills">${tile('All sections', total, null)}${info.sections.map(s => tile(s.section, s.count, s.section)).join('')}</div></section>`;
  $('.drills').addEventListener('click', async e => { const b = e.target.closest('.drill'); if(!b) return;
    try{ const d = await api('POST','/api/practice/start',{student_id:prac.sid, section:b.dataset.all?null:b.dataset.sec, count:+$('#pCount').value}); Object.assign(prac,{qs:d.questions,i:0,right:0,log:[]}); practiceQuestion(); }
    catch(x){ toast(esc(x.message)); } });
}
function practiceQuestion(){
  const q = prac.qs[prac.i];
  app.innerHTML = `<section class="view practice"><div class="strip"><span><span class="lbl">Practice</span> · <strong>${esc(q.section)}</strong></span><div class="progress"><i style="width:${prac.i/prac.qs.length*100}%"></i></div><span>Question <strong>${prac.i+1}</strong> of ${prac.qs.length}</span><span>${prac.right} right so far</span></div>
    <div class="qwrap solo"><article class="card qcard in" id="pcard"><div class="qmeta"><span class="chip pts">${ic('bolt')} ${q.points} ${q.points>1?'points':'point'}</span><span class="chip neutral">${esc(q.section)}</span></div>
      <h1 class="qtext">${rich(q.text)}</h1>${figure(q.image)}
      <div class="opts" role="radiogroup" aria-label="Answer choices">${q.options.map((o,i) => `<label class="opt" style="--i:${i}"><input type="radio" name="pans" value="${i}"><span class="letter">${'ABCD'[i]}</span><span class="txt">${optHtml(q,i)}</span><span class="tick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.500 4.500L19 7.500"/></svg></span></label>`).join('')}</div>
      <div id="pFeedback" aria-live="polite"></div>
      <div class="qfoot"><span class="note">${ic('bolt')} Practice only. Nothing here is recorded against the exam.</span><button class="btn" id="pCheck" disabled>Check answer</button></div></article></div></section>`;
  let checked = false;
  $('#pcard').addEventListener('change', e => { if(checked || e.target.name !== 'pans') return; $$('#pcard .opt').forEach((o,k) => o.classList.toggle('sel', k === +e.target.value)); $('#pCheck').disabled = false; });
  $('#pCheck').onclick = async () => {
    if(checked){ prac.i++; return prac.i < prac.qs.length ? practiceQuestion() : practiceDone(); }
    const sel = $('#pcard .opt.sel input'); if(!sel) return;
    try{
      const r = await api('POST','/api/practice/check',{student_id:prac.sid, id:q.id, choice:+sel.value});
      checked = true; if(r.is_correct) prac.right++; prac.log.push({section:q.section, ok:r.is_correct});
      $$('#pcard .opt').forEach((o,k) => { o.classList.remove('sel'); o.classList.toggle('right', k === r.correct); o.classList.toggle('wrongpick', k === +sel.value && !r.is_correct); $('input',o).disabled = true; });
      $('#pFeedback').innerHTML = `<div class="feedback ${r.is_correct?'ok':'bad'}"><strong>${ic(r.is_correct?'check':'x')} ${r.is_correct?'Correct.':`Not quite. The answer is ${'ABCD'[r.correct]}.`}</strong>${r.explanation?`<p>${rich(r.explanation)}</p>`:''}${r.explanation_image?`<img class="qimg" src="/api/media/${+r.explanation_image}" alt="Picture for the explanation">`:''}</div>`;
      $('#pCheck').textContent = prac.i === prac.qs.length - 1 ? 'See my summary' : 'Next question'; $('#pCheck').focus();
    }catch(x){ toast(esc(x.message)); }
  };
}
async function practiceDone(){
  const secs = [...new Set(prac.log.map(l => l.section))].map(s => { const m = prac.log.filter(l => l.section === s), c = m.filter(l => l.ok).length; return {section:s, percent:Math.round(c/m.length*100), n:m.length, c}; });
  const p = Math.round(prac.right/prac.qs.length*100);
  app.innerHTML = `<section class="view done"><svg class="bigcheck" viewBox="0 0 120 120" role="img" aria-label="Round finished"><circle cx="60" cy="60" r="54"/><path d="M36 62l16 16 32-34"/></svg>
    <h1>${prac.right} of ${prac.qs.length} correct (${p}%)</h1>
    <div class="card panel roundsum"><div class="sbars">${secs.map((x,i) => `<div class="sbar"><span>${esc(x.section)}</span><div class="tr"><i style="--i:${i};width:${x.percent}%"></i></div><b>${x.c}/${x.n}</b></div>`).join('')}</div></div>
    <div class="btnrow"><button class="btn" id="pAgain">${ic('bolt')} Practise more</button><a class="btn ghost plainlink" href="/">Finish</a></div></section>`;
  $('#pAgain').onclick = async () => { try{ practiceMenu(await api('POST','/api/practice/info',{student_id:prac.sid})); }catch(x){ practiceBoot(); } };
}

/* ---------- start ---------- */
if(HOST){ document.title='Host · EE Mock Exit Exam'; hostBoot(); }
else if(PAGE === 'results') resultsBoot();
else if(PAGE === 'practice') practiceBoot();
else studentBoot();
