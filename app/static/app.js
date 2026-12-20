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

async function api(method, path, body, raw){
  const h = {'X-Requested-With':'exam'};
  if(state.csrf) h['X-CSRF-Token'] = state.csrf;
  let payload;
  if(raw !== undefined){ h['Content-Type'] = 'text/csv'; payload = raw; }
  else if(body !== undefined){ h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try{ res = await fetch(path, {method, headers:h, body:payload, credentials:'same-origin', cache:'no-store'}); }
  catch(_){ throw Object.assign(new Error('Cannot reach the exam server. Check the connection and try again.'), {status:0}); }
  if(res.ok && path === '/api/host/export') return res;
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

/* ---------- student: sign-in ---------- */
let infoPoll = null;
async function studentBoot(){
  try{ const info = await api('GET','/api/info'); applyTheme(info.theme); state.info = info; }catch(_){ applyTheme('A'); state.info = null; }
  try{ return applyStudent(await api('GET','/api/student/state'), false); }catch(_){}
  renderLogin();
}
function loginStatus(){
  const i = state.info, el = $('#examStatus'); if(!el) return;
  el.innerHTML = !i ? `<span class="chip bad">${ic('x')} Cannot reach the exam server</span>`
    : i.status === 'open' ? `<span class="chip ok">${ic('check')} ${esc(i.session)} is open</span>`
    : i.status === 'draft' ? `<span class="chip pts">${ic('clock')} Waiting for the host to open the exam</span>`
    : `<span class="chip neutral">${ic('lock')} This exam has ended</span>`;
}
function renderLogin(){
  clearInterval(tick); document.body.classList.remove('calc-open');
  app.innerHTML = `<section class="view login"><form class="card" id="loginForm" novalidate>
    <div class="badge-ic">${ic('id')}</div>
    <h1>Sign in to start</h1>
    <div id="examStatus"></div>
    <label for="sid">Student ID<input id="sid" inputmode="numeric" autocomplete="off" placeholder="e.g. 202100417" maxlength="12"></label>
    <p class="formerr" id="loginErr" role="alert" hidden></p>
    <ul class="rules">
      <li>${ic('one')}<span>You see one question at a time.</span></li>
      <li>${ic('noback')}<span>Once you continue, you cannot go back to a question.</span></li>
      <li>${ic('clock')}<span>The timer starts when you begin and does not pause.</span></li>
      <li>${ic('calc')}<span>An on-screen calculator is available throughout.</span></li>
    </ul>
    <button class="btn" type="submit">Begin exam ${ic('arrow','arrow')}</button>
  </form></section>`;
  loginStatus(); $('#sid').focus();
  clearInterval(infoPoll);
  infoPoll = setInterval(async () => { if(!$('#loginForm')) return clearInterval(infoPoll); try{ state.info = await api('GET','/api/info'); applyTheme(state.info.theme); }catch(_){ state.info = null; } loginStatus(); }, 5000);
  let busy = false;
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault(); if(busy) return;
    const v = $('#sid').value.trim(), err = $('#loginErr');
    const fail = m => { err.textContent = m; err.hidden = false; shake($('#loginForm')); $('#sid').focus(); };
    if(!/^\d{5,12}$/.test(v)) return fail('Enter your student ID using digits only.');
    busy = true;
    try{ const st = await api('POST','/api/student/login',{student_id:v}); clearInterval(infoPoll); applyStudent(st, false); }
    catch(x){ fail(x.message); }
    busy = false;
  });
}

/* ---------- student: exam ---------- */
function applyStudent(st, animate){
  if(st.theme) applyTheme(st.theme);
  const first = !state.cur || !$('#qcard');
  state.cur = st;
  if(st.status !== 'active'){ clearInterval(tick); return renderDone(); }
  state.left = st.seconds_left;
  if(first){ renderExam(); startTimer(); } else paintQuestion(animate);
}
function startTimer(){
  clearInterval(tick);
  let n = 0;
  tick = setInterval(async () => {
    if(state.left > 0) state.left--;
    paintTimer();
    if(state.preview){ if(state.left === 0){ clearInterval(tick); state.cur = {...state.cur, status:'submitted'}; renderDone(); } return; }
    // the server keeps the real clock: check in every 30 seconds and when time runs out
    if(state.left === 0 || ++n % 30 === 0){
      try{ const st = await api('GET','/api/student/state');
        if(st.status !== 'active') applyStudent(st, false); else { state.left = st.seconds_left; if(st.n !== state.cur.n) applyStudent(st, false); } }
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
    <button class="btn" data-act="next" disabled>Continue ${ic('arrow','arrow')}${ic('lock','lockic')}</button>
  </div></section>`;
  buildCalc(); paintQuestion(false); paintTimer();
}

function paintQuestion(animate){
  const q = state.cur, card = $('#qcard'); if(!card) return;
  const fill = () => {
    card.innerHTML = `<div class="qmeta"><span class="chip pts">${ic('bolt')} ${q.points} ${q.points>1?'points':'point'}</span><span class="chip neutral">${esc(q.section)}</span></div>
    <h1 class="qtext">${esc(q.text)}</h1>
    <div class="opts" role="radiogroup" aria-label="Answer choices">${q.options.map((o,i)=>`<label class="opt" style="--i:${i}"><input type="radio" name="ans" value="${i}"><span class="letter">${'ABCD'[i]}</span><span class="txt">${esc(o)}</span><kbd>${'ABCD'[i]}</kbd><span class="tick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.500 4.500L19 7.500"/></svg></span></label>`).join('')}</div>
    <div class="qfoot"><span class="note">${ic('lock')} You cannot return to this question after you continue.</span>
    <button class="btn" data-act="next" disabled>${q.n===q.total?'Submit exam':'Continue'} <kbd>Enter</kbd>${ic('arrow','arrow')}${ic('lock','lockic')}</button></div>`;
    card.classList.remove('out'); card.classList.add('in');
    paintMeta();
  };
  if(animate && !reduce.matches){ card.classList.remove('in'); card.classList.add('out'); setTimeout(fill,280); } else fill();
}
function paintMeta(){
  const q = state.cur, si = q.sections.indexOf(q.section);
  const set=(k,v)=>$$(`[data-b=${k}]`).forEach(e=>{ if(e.textContent!==String(v)){e.textContent=v; if(k==='qn'&&e.closest('.big')){e.classList.remove('bump');void e.offsetWidth;e.classList.add('bump');}} });
  set('sid',q.student_id); set('sec',q.section); set('secn',si+1); set('qn',q.n);
  $$('[data-b=bar]').forEach(e=>e.style.width=((q.n-1)/q.total*100)+'%');
  $$('.progress[role=progressbar]').forEach(e=>e.setAttribute('aria-valuenow',q.n-1));
  const rail=$('#rail'); if(rail) rail.innerHTML=q.sections.map((s,i)=>`<li class="${i<si?'done':i===si?'cur':''}"><span class="n">${i<si?ic('check'):i+1}</span>${esc(s)}</li>`).join('');
  $$('[data-act=next]').forEach(b=>b.disabled=true);
}
function selectOpt(i){
  const opts=$$('.opt'); if(!opts[i]) return;
  opts.forEach((o,k)=>{o.classList.toggle('sel',k===i); if(k===i) $('input',o).checked=true;});
  $$('[data-act=next]').forEach(b=>b.disabled=false);
}
let advancing=false;
async function next(){
  const sel=$('.opt.sel input'); if(!sel||advancing) return;
  advancing=true;
  $$('[data-act=next]').forEach(b=>b.classList.add('locking'));
  const wait = sleep(reduce.matches?0:380);
  try{
    const st = state.preview ? previewNext() : await api('POST','/api/student/answer',{n:state.cur.n, choice:+sel.value});
    await wait;
    applyStudent(st, true);
  }catch(x){
    if(x.status === 401){ clearInterval(tick); state.cur = null; renderLogin(); toast('Sign in again to continue your exam.'); }
    else toast(esc(x.message) + ' Your answer was not sent yet. Press Continue again.');
  }
  advancing=false;
  $$('[data-act=next]').forEach(b=>b.classList.remove('locking'));
}

function renderDone(){
  const c = state.cur; document.body.classList.remove('calc-open');
  const answered = c.answered != null ? c.answered : (state.preview ? state.preview.i : 0);
  const used = c.used_seconds != null ? c.used_seconds : (state.preview ? state.preview.duration - state.left : 0);
  app.innerHTML=`<section class="view done">
    <svg class="bigcheck" viewBox="0 0 120 120" role="img" aria-label="Submitted"><circle cx="60" cy="60" r="54"/><path d="M36 62l16 16 32-34"/></svg>
    <h1>${state.preview?'End of the preview':'Your exam is submitted'}</h1>
    <p class="muted donetext">${state.preview?`You went through ${answered} of ${c.total} questions.`:`Student ${esc(c.student_id)}, you answered ${answered} of ${c.total} questions in ${fmt(used)}. Your answers are saved and locked, and are marked automatically.`}</p>
    ${state.preview?`<span class="chip pts">${ic('eye')} Host preview: nothing was recorded</span><button class="btn" data-act="exitpreview">${ic('arrow','arrow')} Back to dashboard</button>`
      :`<div class="chiprow"><span class="chip ok">${ic('shield')} Saved securely</span><span class="chip neutral">${ic('lock')} Attempt closed</span></div><button class="btn ghost" id="leave">Sign out of this computer</button>`}</section>`;
  const lv=$('#leave'); if(lv) lv.onclick=async()=>{ try{ await api('POST','/api/student/leave',{}); }catch(_){} state.cur=null; studentBoot(); };
}

/* ---------- host preview ("View as student"): runs in the browser only, nothing is sent or stored ---------- */
function previewBar(){ return state.preview?`<div class="preview-bar" role="status">${ic('eye')}<span><strong>Host preview.</strong> This is exactly what students see. Nothing here is recorded.</span><button class="btn" data-act="exitpreview">Back to dashboard</button></div>`:''; }
function previewState(){ const p=state.preview, q=p.questions[p.i]; return {status:'active', student_id:'Preview', total:p.questions.length, n:p.i+1, sections:p.sections, section:q.section, points:q.points, text:q.text, options:q.options, seconds_left:state.left}; }
function previewNext(){ const p=state.preview; p.i++; return p.i>=p.questions.length ? {status:'submitted', student_id:'Preview', total:p.questions.length} : previewState(); }
async function startPreview(){
  try{
    const d = await api('GET','/api/host/preview');
    clearInterval(poll); closeDrawer(true);
    state.preview = {questions:d.questions, sections:d.sections, i:0, duration:d.duration_seconds};
    state.left = d.duration_seconds; state.cur = null;
    applyStudent(previewState(), false);
  }catch(x){ hostError(x); }
}
function exitPreview(){ clearInterval(tick); state.preview=null; state.cur=null; document.body.classList.remove('calc-open'); hostBoot(); }

/* ---------- shared events ---------- */
app.addEventListener('click',e=>{
  const a=e.target.closest('[data-act]'); if(!a) return;
  if(a.dataset.act==='next') next();
  if(a.dataset.act==='exitpreview') exitPreview();
  if(a.dataset.act==='calc'){ state.calcOpen=!state.calcOpen; document.body.classList.toggle('calc-open',state.calcOpen); $$('[data-act=calc]').forEach(b=>b.setAttribute('aria-pressed',state.calcOpen)); }
});
app.addEventListener('change',e=>{ if(e.target.name==='ans') selectOpt(+e.target.value); });
addEventListener('keydown',e=>{
  if(!$('#qcard')||e.ctrlKey||e.metaKey||e.altKey) return;
  if(e.target.closest('#calc')||e.target.tagName==='INPUT'&&e.target.type!=='radio') return;
  const i='abcd'.indexOf(e.key.toLowerCase());
  if(i>=0&&e.key.length===1){selectOpt(i);e.preventDefault();}
  else if(e.key==='Enter'&&!e.target.closest('button')){next();e.preventDefault();}
});

/* ---------- calculator (no eval: a small recursive-descent parser) ---------- */
const calc={expr:'',ans:0,deg:true,res:'0'};
function calcEval(src,deg,ans){
  const s=src.replace(/×/g,'*').replace(/÷/g,'/').replace(/−/g,'-').replace(/√/g,'sqrt').replace(/π/g,'pi').replace(/\s+/g,'');
  let i=0;
  const peek=()=>s[i], eat=c=>{if(s[i]===c){i++;return true}return false};
  const isD=c=>c>='0'&&c<='9'||c==='.';
  const toRad=x=>deg?x*Math.PI/180:x;
  const F={sin:x=>Math.sin(toRad(x)),cos:x=>Math.cos(toRad(x)),tan:x=>Math.tan(toRad(x)),log:Math.log10,ln:Math.log,sqrt:Math.sqrt};
  function expr(){let v=term();for(;;){if(eat('+'))v+=term();else if(eat('-'))v-=term();else return v;}}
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
  <div class="keys">${KEYS.map(([l,c,v])=>`<button type="button" class="${c}" data-k="${v}"${v==='deg'?' id="degKey" aria-label="Angle unit"':''}>${l}</button>`).join('')}</div>`;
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
  try{ const info = await api('GET','/api/info'); applyTheme(info.theme); }catch(_){ applyTheme('A'); }
  try{ const me = await api('GET','/api/host/me'); if(me.signed_in){ state.csrf = me.csrf; return loadDash(true); } }catch(_){}
  renderHostLogin();
}
function renderHostLogin(){
  clearInterval(poll);
  app.innerHTML=`<section class="view login"><form class="card" id="hostForm" novalidate>
    <div class="badge-ic">${ic('shield')}</div>
    <h1>Host sign-in</h1>
    <label for="hp">Host password<input id="hp" type="password" autocomplete="current-password"></label>
    <p class="formerr" id="hostErr" role="alert" hidden></p>
    <button class="btn" type="submit">Open dashboard ${ic('arrow','arrow')}</button>
    <span class="muted small">Five wrong passwords lock host sign-in for 15 minutes.</span>
  </form></section>`;
  $('#hp').focus();
  let busy=false;
  $('#hostForm').addEventListener('submit',async e=>{
    e.preventDefault(); if(busy) return;
    const err=$('#hostErr'), fail=m=>{err.textContent=m;err.hidden=false;shake($('#hostForm'));$('#hp').select();};
    if(!$('#hp').value) return fail('Enter the host password.');
    busy=true;
    try{ const r=await api('POST','/api/host/login',{password:$('#hp').value}); state.csrf=r.csrf; await loadDash(true); }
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
    state.ov = ov; state.ovKey = key; applyTheme(ov.session.theme);
    renderDash(animate);
  }catch(x){ hostError(x); }
  clearInterval(poll);
  if(state.csrf) poll = setInterval(()=>{ if(!$('#drawerWrap') && !$('#modalWrap') && !state.preview && !document.hidden) loadDash(false); }, 5000);
}
function renderDash(animate){
  const ov=state.ov, s=ov.stats, ses=ov.session, bank=ov.bank, C=2*Math.PI*49, st=ses.status;
  const kpi=(i,icn,l,v,suf,sub,hero)=>`<div class="card kpi${hero?' hero':''}" style="--i:${i}"><div class="kic">${ic(icn)}</div><div><div class="l">${l}</div><div class="v" ${typeof v==='number'?`data-count="${v}" data-suf="${suf}"`:''}>${typeof v==='number'?0+suf:esc(v)}</div><div class="s">${sub}</div></div></div>`;
  const maxH=Math.max(1,...s.histogram), passBand=Math.floor(ses.pass_mark/10);
  const status = st==='open' ? `<span class="live"><i></i>Open · ${s.in_progress} still writing</span>` : st==='draft' ? `<span class="chip pts">${ic('clock')} Not opened yet</span>` : `<span class="chip neutral">${ic('lock')} Closed</span>`;
  const main = st==='draft' ? `<button class="btn" id="openBtn" ${bank.exam_questions?'':'disabled'}>${ic('bolt')} Open the exam</button>`
    : st==='open' ? `<button class="btn" id="closeBtn">${ic('lock')} Close the exam</button>` : `<button class="btn" id="newBtn">${ic('copy')} New session</button>`;
  const setup = st!=='draft' ? '' : `<div class="card panel setup"><h2>${ic('gear')} Before you open the exam</h2><ol class="steps">
      <li class="${bank.questions?'ready':''}"><span class="n">${bank.questions?ic('check'):1}</span><span><strong>Upload the question bank.</strong> ${bank.questions?`${bank.questions} questions are loaded.`:'No questions yet.'}</span></li>
      <li class="${bank.exam_questions?'ready':''}"><span class="n">${bank.exam_questions?ic('check'):2}</span><span><strong>Check the exam settings.</strong> Each student gets ${bank.exam_questions} questions worth ${bank.exam_points} points, ${ses.duration_min} minutes, pass mark ${ses.pass_mark}%.${bank.exam_questions<bank.questions?' Questions are drawn at random for every student.':''}</span></li>
      <li><span class="n">3</span><span><strong>Try it with View as student,</strong> then open the exam. Students go to <code>${esc(location.origin)}/</code> and enter their ID.</span></li></ol></div>`;
  const hardest = ov.hardest.length ? `<div class="card tablewrap"><h2 class="tabletitle">${ic('target')} Questions students found hardest</h2><table class="small"><thead><tr><th>Question</th><th>Section</th><th>Points</th><th>Answered correctly</th><th>Most picked</th></tr></thead><tbody>${ov.hardest.map(q=>{const top=q.picks.indexOf(Math.max(...q.picks));return `<tr><td class="qcell">${esc(q.text)}</td><td>${esc(q.section)}</td><td>${q.points}</td><td><span class="mini"><i style="width:${q.percent}%"></i></span><b>${q.percent}%</b> <span class="muted">of ${q.shown}</span></td><td>${'ABCD'[top]}${top===q.correct_option?' (correct)':` (correct is ${'ABCD'[q.correct_option]})`}</td></tr>`;}).join('')}</tbody></table></div>` : '';
  app.innerHTML=`<section class="view dash${animate?'':' still'}">
  <div class="dash-top"><h1>${esc(ses.name)}</h1>${status}
    <span class="chip neutral">${ic('lock')} Attempts are read-only</span><span class="sp"></span>
    <button class="btn ghost" id="bankBtn">${ic('upload')} Question bank <span class="chip neutral cnt">${bank.questions}</span></button>
    <button class="btn ghost" id="previewBtn">${ic('eye')} View as student</button>
    <button class="btn ghost" id="settingsBtn">${ic('gear')} Exam settings</button>
    <button class="btn ghost" id="dlBtn" ${s.students?'':'disabled'}>${ic('download')} Download all results (ZIP)</button>
    ${main}
    <button class="btn ghost" id="outBtn" aria-label="Sign out">${ic('x')} Sign out</button></div>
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
  <div class="card tablewrap"><table id="stuTable"><thead><tr><th>Student ID</th><th>Status</th><th>Score</th><th>Right / wrong / blank</th><th>Time used</th><th>Strongest</th><th>Weakest</th><th></th></tr></thead>
    <tbody>${ov.students.length?ov.students.map((x,i)=>{const done=x.status==='submitted';
      return `<tr style="--i:${Math.min(i,20)}"><td class="id">${esc(x.student_id)}</td><td>${done?`<span class="chip ok">${ic('check')} Submitted</span>`:`<span class="chip pts">${ic('clock')} Question ${Math.min(x.progress+1,x.questions)} of ${x.questions}</span>`}</td>
      <td>${done?`<span class="mini"><i style="width:${x.percent}%"></i></span><b>${x.percent}%</b> <span class="muted">${x.points}/${x.total_points}</span>`:'—'}</td><td>${x.correct} / ${x.incorrect} / ${done?x.unanswered:'—'}</td><td>${done?dur(x.seconds_used):'—'}</td><td>${done?esc(x.strongest):'—'}</td><td>${done?esc(x.weakest):'—'}</td>
      <td class="right">${!done&&st==='open'?`<button class="linkbtn" data-resume="${x.id}" data-sid="${esc(x.student_id)}">${x.resume_ok?`${ic('check')} Sign-in allowed`:`${ic('id')} Allow sign-in again`}</button> `:''}<button class="linkbtn" data-att="${x.id}">${ic('eye')} View attempt ${ic('arrow')}</button></td></tr>`;}).join(''):`<tr><td colspan="8" class="muted empty">No students have signed in yet.</td></tr>`}</tbody></table></div>
  </section>`;
  $('#bankBtn').onclick=openBank; $('#previewBtn').onclick=startPreview; $('#settingsBtn').onclick=openSettings; $('#dlBtn').onclick=exportAll;
  $('#outBtn').onclick=async()=>{ try{ await api('POST','/api/host/logout',{}); }catch(_){} state.csrf=null; renderHostLogin(); };
  const act=(id,title,text,ok,path,body,done)=>{ const b=$(id); if(b) b.onclick=async()=>{ const r=await confirmBox(title,text,ok,body); if(r===null) return; try{ await api('POST',path,r||{}); toast(`${ic('check')} ${done}`); await loadDash(true); }catch(x){ hostError(x); } }; };
  act('#openBtn','Open the exam?',`Students will be able to sign in and start. Each gets ${bank.exam_questions} questions and ${ses.duration_min} minutes. After this, the question bank and exam settings cannot be changed for this session.`,'Open the exam','/api/host/open',null,'The exam is open.');
  act('#closeBtn','Close the exam?',`${s.in_progress} student${s.in_progress===1?' is':'s are'} still writing. Closing submits every attempt as it stands and nobody else can sign in. This cannot be undone.`,'Close the exam','/api/host/close',null,'The exam is closed.');
  act('#newBtn','Start a new session?','The current results stay saved on the Pi. Download them first if you have not. The new session keeps the question bank and settings and starts with no students.','Start new session','/api/host/session','name','New session started.');
  $('#stuTable').addEventListener('click',async e=>{
    const b=e.target.closest('[data-att]'); if(b) return openAttempt(+b.dataset.att);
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
async function exportAll(){
  const b=$('#dlBtn'); b.disabled=true;
  try{
    const res=await api('POST','/api/host/export',{}), name=res.headers.get('X-Export-Name')||'results.zip', blob=await res.blob();
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    toast(`${ic('download')} Downloaded ${esc(name)}. The same folder and ZIP are saved on the Pi in data/exports.`);
  }catch(x){ hostError(x); }
  b.disabled=false;
}

/* ---------- drawers, dialogs, toasts ---------- */
function drawer(label, html){
  closeDrawer(true);
  const wrap=document.createElement('div'); wrap.id='drawerWrap';
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(label)}">${html}</aside>`;
  document.body.appendChild(wrap);
  $('#dClose',wrap).focus(); $('#dClose',wrap).onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  wrap.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();});
  return wrap;
}
const dhead=(top,title,sub)=>`<div class="dhead"><div>${top}<h2>${title}</h2><span class="muted">${sub}</span></div><button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>`;
function closeDrawer(now){const w=$('#drawerWrap'); if(!w) return; if(now||reduce.matches){w.remove();return;} w.id='drawerGone'; $('.drawer',w).classList.add('closing'); $('.scrim',w).classList.add('fadeout'); setTimeout(()=>w.remove(),250);}
let toastT; function toast(html){$$('.toast').forEach(t=>t.remove()); const t=document.createElement('div'); t.className='toast'; t.setAttribute('role','status'); t.innerHTML=html; document.body.appendChild(t); clearTimeout(toastT); toastT=setTimeout(()=>t.remove(),5200);}
// resolves to null when cancelled; to {} when confirmed, or {field: value} when the dialog asks for a text value
function confirmBox(title,text,ok,field){
  return new Promise(resolve=>{
    const w=document.createElement('div'); w.id='modalWrap';
    w.innerHTML=`<div class="scrim"></div><form class="modal card" role="alertdialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
      ${field?`<label class="field">Session name<input id="mField" maxlength="80" required></label>`:''}
      <div class="btnrow"><button type="button" class="btn ghost" id="mNo">Cancel</button><button class="btn" type="submit">${esc(ok)}</button></div></form>`;
    document.body.appendChild(w);
    const done=v=>{w.remove();resolve(v);};
    (field?$('#mField',w):$('#mNo',w)).focus();
    $('#mNo',w).onclick=()=>done(null); $('.scrim',w).onclick=()=>done(null);
    w.addEventListener('keydown',e=>{if(e.key==='Escape')done(null);});
    $('form',w).addEventListener('submit',e=>{e.preventDefault(); if(field){const v=$('#mField',w).value.trim(); if(!v) return; done({[field]:v});} else done({});});
  });
}

/* ---------- host: one student's attempt (read-only: there is nothing here that can change it) ---------- */
async function openAttempt(id){
  let a; try{ a=await api('GET','/api/host/attempt/'+id); }catch(x){ return hostError(x); }
  const C=2*Math.PI*49, done=a.status==='submitted', pm=state.ov.session.pass_mark, sc=Math.round(a.percent);
  const when=t=>t?new Date(t*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'';
  const wrap=drawer(`Attempt for student ${a.student_id}`, dhead(`<span class="chip neutral">${ic('lock')} Read-only record</span>`,`Student ${esc(a.student_id)}`,
      `${done?'Submitted':'In progress'} · started ${when(a.started_at)} · ${dur(a.seconds_used)} used · ${a.points} of ${a.total_points} points · marked automatically`)+`
    <div class="ringrow"><div class="ring"><svg viewBox="0 0 120 120" role="img" aria-label="Score ${sc} percent"><circle class="bg" cx="60" cy="60" r="49"/><circle class="fg" cx="60" cy="60" r="49" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C*(1-a.percent/100)}"/></svg><b>${sc}%</b></div>
      <div class="chipcol">${done?`<span class="chip ${a.passed?'ok':'bad'}">${ic(a.passed?'check':'x')} ${a.passed?'Passed':`Below the ${pm}% pass mark`}</span><span class="chip ok">${ic('trophy')} Strongest: ${esc(a.strongest)}</span><span class="chip bad">${ic('target')} Needs work: ${esc(a.weakest)}</span>`:`<span class="chip pts">${ic('clock')} Still writing: question ${Math.min(a.progress+1,a.questions)} of ${a.questions}</span>`}</div></div>
    <div class="tiers"><div>Correct<b>${a.correct}</b>of ${a.questions}</div><div>Incorrect<b>${a.incorrect}</b>answered wrong</div><div>Unanswered<b>${a.unanswered}</b>${done?'ran out of time':'so far'}</div></div>
    <div><h3 class="h3 mb12">By section</h3><div class="sbars">${a.sections.map((x,i)=>`<div class="sbar"><span>${esc(x.section)}</span><div class="tr"><i style="--i:${i}" data-w="${x.percent}"></i></div><b>${x.percent}%</b></div>`).join('')}</div></div>
    <div><h3 class="h3 mb12">By question weight</h3><div class="tiers">${a.levels.map(l=>`<div>${l.points}-point<b>${pct(l.percent)}</b>${l.correct} of ${l.count} correct</div>`).join('')}</div></div>
    <div><h3 class="h3 mb12">Question by question</h3><ol class="qlist">${a.items.map((q,i)=>{const ans=q.choice!==null;
      return `<li style="--i:${Math.min(i,12)}"><span class="st ${q.is_correct?'ok':ans?'bad':'none'}">${ic(q.is_correct?'check':ans?'x':'clock')}</span><span><strong>Q${q.n}</strong> · ${esc(q.section)} · ${q.points} pt · ${q.awarded} awarded</span><span class="muted">${q.seconds==null?'':`${Math.floor(q.seconds/60)}m ${Math.round(q.seconds%60)}s`}</span>
        <div class="qd"><p>${esc(q.text)}</p>${ans?`<span class="${q.is_correct?'good':'wrong'}">Chose ${'ABCD'[q.choice]}. ${esc(q.options[q.choice])}</span>`:`<span class="muted">Not answered</span>`}${q.is_correct?'':`<span class="good">Correct: ${'ABCD'[q.correct]}. ${esc(q.options[q.correct])}</span>`}</div></li>`;}).join('')}</ol></div>`);
  requestAnimationFrame(()=>requestAnimationFrame(()=>{$$('.sbar i',wrap).forEach(e=>e.style.width=e.dataset.w+'%');const fg=$('.fg',wrap);fg.style.strokeDashoffset=fg.dataset.off;}));
}

/* ---------- host: question bank upload ---------- */
const CSV_HEAD='section,points,question,option_a,option_b,option_c,option_d,correct';
function openBank(){
  const draft=state.ov.session.status==='draft', bp=state.ov.bank.blueprint;
  const cur=bp.length?`<div class="tablewrap flat"><table class="small"><thead><tr><th>Section</th><th>1 pt</th><th>2 pt</th><th>4 pt</th><th>Total</th></tr></thead><tbody>${bp.map(b=>`<tr><td>${esc(b.section)}</td><td>${b.available[0]}</td><td>${b.available[1]}</td><td>${b.available[2]}</td><td><b>${b.available.reduce((x,y)=>x+y,0)}</b></td></tr>`).join('')}</tbody></table></div>`:`<p class="muted">No questions have been uploaded yet.</p>`;
  const wrap=drawer('Question bank', dhead('','Question bank','Upload the questions before the exam starts. The bank locks when the exam is opened.')+`
    <div><h3 class="h3 mb12">In the bank now: ${state.ov.bank.questions} questions</h3>${cur}</div>
    ${draft?`<div><h3 class="h3">1. Prepare a CSV file</h3><p class="muted helptext">One question per row, with these columns. Points must be 1, 2 or 4, and correct is A, B, C or D. Excel can save as "CSV UTF-8".</p>
      <pre class="code" id="tpl"></pre><a class="linkbtn" href="/sample-questions.csv" download>${ic('download')} Download a sample file</a></div>
    <div><h3 class="h3">2. Upload it</h3><p class="muted helptext">The file is checked first. If every row is valid it replaces the whole bank; if not, nothing changes and you get a list of rows to fix.</p>
      <label class="drop" id="drop"><input type="file" id="bankFile" accept=".csv,text/csv">${ic('upload')}<span><strong>Choose a CSV file</strong> or drop it here</span></label></div>
    <div id="bankOut" aria-live="polite"></div>`:`<span class="chip neutral">${ic('lock')} Locked: this session has been opened. Start a new session to change the bank.</span>`}`);
  if(!draft) return;
  $('#tpl').textContent=CSV_HEAD+'\nCircuits,2,"Question text",Option A,Option B,Option C,Option D,B';
  const out=$('#bankOut');
  const send=async f=>{
    if(!f) return;
    if(f.size>3*1024*1024){ out.innerHTML=`<span class="chip bad">${ic('x')} The file is larger than 3 MB.</span>`; return; }
    out.innerHTML=`<span class="chip neutral">${ic('clock')} Checking ${esc(f.name)}…</span>`;
    try{
      const r=await api('POST','/api/host/bank',undefined,await f.text());
      if(r.ok){ closeDrawer(); await loadDash(true); toast(`${ic('check')} Question bank replaced: ${r.count} questions. Set how many to use in Exam settings.`); }
      else out.innerHTML=`<div class="bankres"><span class="chip bad">${ic('x')} ${esc(f.name)} needs fixing. Nothing was changed.</span><ul class="errs">${r.errors.slice(0,12).map(e=>`<li>${esc(e)}</li>`).join('')}${r.errors.length>12?`<li>and ${r.errors.length-12} more</li>`:''}</ul></div>`;
    }catch(x){ if(x.status===401) return hostError(x); out.innerHTML=`<span class="chip bad">${ic('x')} ${esc(x.message)}</span>`; }
    $('#bankFile').value='';
  };
  $('#bankFile').onchange=e=>send(e.target.files[0]);
  const drop=$('#drop');
  ['dragover','dragenter'].forEach(n=>drop.addEventListener(n,e=>{e.preventDefault();drop.classList.add('over');}));
  ['dragleave','drop'].forEach(n=>drop.addEventListener(n,e=>{e.preventDefault();drop.classList.remove('over');}));
  drop.addEventListener('drop',e=>send(e.dataTransfer.files[0]));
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
    </div>
    <div><h3 class="h3">Questions per section</h3><p class="muted helptext">Choose how many 1, 2 and 4 point questions each section has. When the bank holds more than you ask for, every student gets a different random pick.</p>
    ${bp.length?`<div class="tablewrap flat"><table class="small"><thead><tr><th>Section</th><th>1 pt</th><th>2 pt</th><th>4 pt</th><th>Share of exam</th></tr></thead><tbody>${bp.map(row).join('')}</tbody></table></div>
    <div class="tiers mt12" id="setTotals"></div>`:`<p class="muted">Upload a question bank first.</p>`}</div>
    ${bp.length&&draft?`<details class="pctbox"><summary>${ic('target')} Fill in the table from percentages</summary>
      <p class="muted helptext">Give the exam length, each section's share of the questions, and the mix of 1, 2 and 4 point questions. The table above is filled in as closely as the bank allows.</p>
      <div class="fields"><label class="field wide">Questions in the exam<input id="pN" type="number" min="1" max="2000" value="${Math.max(1,state.ov.bank.exam_questions)}"></label>
      ${bp.map((b,s)=>`<label class="field">${esc(b.section)} (%)<input type="number" min="0" max="100" value="${share[s]}" data-ps="${s}"></label>`).join('')}</div>
      <div class="fields three">${[30,50,20].map((v,k)=>`<label class="field">${[1,2,4][k]}-point (%)<input type="number" min="0" max="100" value="${v}" data-pm="${k}"></label>`).join('')}</div>
      <button type="button" class="btn ghost" id="pApply">${ic('bolt')} Fill in the table</button><p class="formerr" id="pMsg" role="status" hidden></p></details>`:''}
    <div class="btnrow"><button class="btn" id="saveSet">${ic('check')} Save settings</button>${bp.length&&draft?`<button class="btn ghost" id="useAll">Use every question in the bank</button>`:''}</div>
    <details class="pctbox"><summary>${ic('shield')} Change the host password</summary>
      <div class="fields"><label class="field wide">Current password<input id="pwOld" type="password" autocomplete="current-password"></label><label class="field wide">New password (at least 10 characters)<input id="pwNew" type="password" autocomplete="new-password"></label></div>
      <button type="button" class="btn ghost" id="pwSave">Change password</button></details>`);
  const inp=(s,k)=>$(`input[data-s="${s}"][data-k="${k}"]`,wrap);
  const read=()=>bp.map((_,s)=>[0,1,2].map(k=>{const e=inp(s,k);return Math.max(0,Math.min(+e.max,Math.floor(+e.value||0)));}));
  const paint=()=>{ if(!bp.length) return; const b=read(),pts=b.map(r=>r[0]+2*r[1]+4*r[2]),tot=pts.reduce((a,c)=>a+c,0),nq=b.flat().reduce((a,c)=>a+c,0);
    bp.forEach((_,s)=>$(`[data-share="${s}"]`,wrap).innerHTML=`<span class="mini"><i style="width:${tot?pts[s]/tot*100:0}%"></i></span>${tot?Math.round(pts[s]/tot*100):0}% <span class="muted">of points</span>`);
    $('#setTotals').innerHTML=`<div>Questions<b>${nq}</b>per student</div><div>Total points<b>${tot}</b>per student</div><div>In the bank<b>${state.ov.bank.questions}</b>questions</div>`;};
  wrap.addEventListener('input',paint); paint();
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
    const data={theme:$('#sTheme').value};
    if(draft){ data.name=$('#sName').value.trim(); data.duration_min=Math.floor(+$('#sDur').value); data.pass_mark=Math.floor(+$('#sPass').value);
      if(bp.length) data.blueprint=bp.map((b,s)=>({section:b.section,counts:read()[s]})); }
    try{ await api('POST','/api/host/settings',data); closeDrawer(); await loadDash(true); toast(`${ic('check')} Settings saved.`); }catch(x){ hostError(x); }
  };
  $('#pwSave').onclick=async()=>{
    try{ await api('POST','/api/host/password',{current:$('#pwOld').value,new:$('#pwNew').value}); state.csrf=null; closeDrawer(true); renderHostLogin(); toast(`${ic('check')} Password changed. Sign in with the new password.`); }
    catch(x){ toast(esc(x.message)); }
  };
}

/* ---------- start ---------- */
if(HOST){ document.title='Host · EE Mock Exit Exam'; hostBoot(); } else studentBoot();
