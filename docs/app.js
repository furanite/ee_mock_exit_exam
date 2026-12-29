'use strict';
/* ---------- themes ---------- */
const VERSION = '1.6.0'; // shown in the header; describe each change in CHANGELOG.md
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
const SECTIONS = ['Circuits','Electronics','Signals and Systems','Electromagnetics','Digital Systems'];
const WEIGHTS = [25,25,20,15,15];
const QUESTIONS = [
  {s:0,p:1,t:'Two 10 Ω resistors are connected in parallel. What is the equivalent resistance?',o:['20 Ω','10 Ω','5 Ω','2.5 Ω'],a:2},
  {s:0,p:2,t:'In the circuit shown, what is the voltage across R2 (between a and b)?',o:['4 V','6 V','8 V','12 V'],a:2,img:'samples/divider.png'},
  {s:0,p:2,t:'A 10 Ω resistor, a 20 mH inductor and a 50 µF capacitor are connected in series across a 120 V, 60 Hz supply. What is the magnitude of the current drawn from the supply?',o:['1.85 A','2.58 A','3.96 A','12.0 A'],a:1},
  {s:1,p:1,t:'What is the approximate forward voltage drop of a conducting silicon diode?',o:['0.3 V','0.7 V','1.4 V','5 V'],a:1},
  {s:1,p:2,t:'An ideal inverting op-amp amplifier has $R_f = 100\\,\\text{k}\\Omega$ and $R_{in} = 10\\,\\text{k}\\Omega$. What is its voltage gain $A_v = -\\dfrac{R_f}{R_{in}}$?',o:['−10','−0.1','+10','+11'],a:0},
  {s:2,p:2,t:'A signal contains frequencies up to 4 kHz. What is the minimum sampling rate that avoids aliasing?',o:['2 kHz','4 kHz','8 kHz','16 kHz'],a:2},
  {s:3,p:1,t:'Which is the SI unit of magnetic flux density?',o:['Weber','Tesla','Henry','Ampere per metre'],a:1},
  {s:4,p:4,t:'What is the 8-bit two\'s complement representation of −37?',o:['1101 1011','1010 0101','1101 1010','0010 0101'],a:0},
];
let ALLOWED = new Map(); // student IDs the host allows to sign in (empty = any ID)
let BANK = QUESTIONS, EQ = QUESTIONS, ES = SECTIONS.slice(), BP = null;
const sysRand = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = sysRand(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const avail = (s, p) => BANK.filter(q => q.s === s && q.p === p).length;
// blueprint: for each section, how many 1, 2 and 4 point questions the exam uses
function defaultBP(half){ return ES.map((_, s) => [1, 2, 4].map(p => { const n = avail(s, p); return half ? Math.ceil(n / 2) : n; })); }
// draw the exam: a random pick per section and point level, shuffled inside each section
let builtinBank = true;
function drawExam(){
  const out = [];
  ES.forEach((_, s) => { let sec = []; [1, 2, 4].forEach((p, k) => { let pool = shuffle(BANK.filter(q => q.s === s && q.p === p)); if (builtinBank) pool.sort((a, b) => !!b.img - !!a.img); /* demo only: the starter bank always shows its picture question */ sec = sec.concat(pool.slice(0, BP[s][k])); }); out.push(...shuffle(sec)); });
  EQ = out;
}
const esc = v => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const EXAM_SECONDS = 120*60;
const ic = (n,cls='') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const $ = (s,r=document) => r.querySelector(s);
const $$ = (s,r=document) => [...r.querySelectorAll(s)];
const app = $('#app');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');

const state = {theme:'A', view:'student', screen:'login', sid:'', qi:0, answers:[], left:EXAM_SECONDS, calcOpen:true, hostIn:false, preview:false};
let tick = null;

/* ---------- direct links: #theme=H&logo=C&view=host opens the demo that way ---------- */
function linkParams(){ const out={}; location.hash.replace(/^#/,'').split('&').forEach(kv=>{ const i=kv.indexOf('='); if(i>0) try{ out[kv.slice(0,i)]=decodeURIComponent(kv.slice(i+1)); }catch(_){} }); return out; }
let linkReady=false;
function syncLink(patch){
  if(!linkReady) return;
  const p=Object.assign(linkParams(),{theme:state.theme,view:state.view},patch||{});
  const h='#'+['theme','logo','view','show'].filter(k=>p[k]).map(k=>k+'='+encodeURIComponent(p[k])).join('&');
  try{ history.replaceState(null,'',h); }catch(_){}
}
window.syncLink=syncLink; window.linkParams=linkParams;
window.addEventListener('hashchange',()=>{ const p=linkParams();
  if(p.theme&&p.theme!==state.theme&&THEMES.some(t=>t.id===p.theme)){applyTheme(p.theme);replayCharts();}
  if(p.logo&&window.applyLogo) applyLogo(p.logo);
  if((p.view==='host'||p.view==='student')&&p.view!==state.view&&!(state.view==='student'&&state.screen==='exam')) setView(p.view); });
$('#copyLink').onclick=()=>{ syncLink(); const u=location.href;
  (navigator.clipboard?navigator.clipboard.writeText(u):Promise.reject()).then(()=>toast(`${ic('check')} Link copied. It opens the demo with this theme, logo and view.`),()=>toast('Copy was blocked. Copy the address from the address bar instead.')); };

/* ---------- theme + view switching ---------- */
function applyTheme(id){
  const t = THEMES.find(x=>x.id===id) || THEMES[0];
  state.theme = t.id;
  const b = document.body;
  b.dataset.theme = t.id; b.dataset.meta = t.meta; b.dataset.calc = t.calc; b.dataset.opts = t.opts;
  t.side ? b.dataset.side = t.side : delete b.dataset.side;
  t.banner ? b.dataset.banner = t.banner : delete b.dataset.banner;
  $$('#themeChips button').forEach(x=>x.setAttribute('aria-pressed', x.dataset.id===t.id));
  syncLink();
}
$('#themeChips').innerHTML = THEMES.map(t=>`<button data-id="${t.id}" aria-pressed="false">${t.name}</button>`).join('');
$('#themeChips').addEventListener('click',e=>{const b=e.target.closest('button'); if(b){applyTheme(b.dataset.id); replayCharts();}});
function setView(v){
  if(v!=='host'&&document.getElementById('liveWrap')) closeLive();
  if(state.preview){state.preview=false;state.screen='login';clearInterval(tick);}
  state.view=v;
  $('#vStudent').setAttribute('aria-pressed',v==='student'); $('#vHost').setAttribute('aria-pressed',v==='host');
  syncLink();
  render();
}
$('#vStudent').onclick=()=>setView('student'); $('#vHost').onclick=()=>setView('host');

/* ---------- render ---------- */
function render(){
  document.body.classList.toggle('calc-open', state.view==='student' && state.screen==='exam' && state.calcOpen);
  if(state.view==='host') return state.hostIn ? renderDash() : renderHostLogin();
  if(state.screen==='login') return renderLogin();
  if(state.screen==='done') return renderDone();
  renderExam();
}

function renderLogin(){
  app.innerHTML = `<section class="view login"><form class="card" id="loginForm" novalidate>
    <div class="badge-ic">${ic('id')}</div>
    <h1>Sign in to start</h1>
    <label for="sid">Student ID<input id="sid" inputmode="numeric" autocomplete="off" placeholder="e.g. 202100417" maxlength="12"></label>
    <ul class="rules">
      <li>${ic('one')}<span>You see one question at a time and can move back and forward freely.</span></li>
      <li>${ic('check')}<span>You can change any answer until you submit the exam.</span></li>
      <li>${ic('clock')}<span>The timer starts when you begin and does not pause.</span></li>
      <li>${ic('calc')}<span>An on-screen calculator is available throughout.</span></li>
    </ul>
    <button class="btn" type="submit">Begin exam ${ic('arrow','arrow')}</button>
    <span class="bad-note" id="sidErr" role="alert" hidden></span>
    <span class="muted" style="font-size:13px">${ALLOWED.size?`Only the ${ALLOWED.size} student IDs allowed by the host can sign in.`:'Demo: any ID of 5 to 12 digits works. The host can limit sign-in to a list of IDs.'}</span>
  </form></section>`;
  $('#loginForm').addEventListener('submit',e=>{
    e.preventDefault();
    const v=$('#sid').value.trim();
    const refuse=m=>{const c=$('#loginForm'),er=$('#sidErr');c.classList.remove('shake');void c.offsetWidth;c.classList.add('shake');er.textContent=m;er.hidden=false;$('#sid').focus();};
    if(!/^\d{5,12}$/.test(v)) return refuse('Enter your student ID using digits only.');
    if(ALLOWED.size&&!ALLOWED.has(v)) return refuse('This student ID is not on the list for this exam. Check the number, or ask the invigilator.');
    if(!BP.flat().some(n=>n>0)){toast('The exam has no questions yet. Set them in the Host view.');return;}
    drawExam(); state.times=[]; state.qStart=Date.now();
    Object.assign(state,{sid:v,screen:'exam',qi:0,answers:[],left:EXAM_SECONDS});
    startTimer(); render();
  });
}

function fmt(s){const h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60;return [h,m,x].map(n=>String(n).padStart(2,'0')).join(':');}
function startTimer(){
  clearInterval(tick); const endAt=Date.now()+state.left*1000;   // from the clock: browsers slow down timers in background tabs
  tick=setInterval(()=>{ state.left=Math.max(0,Math.round((endAt-Date.now())/1000)); paintTimer(); if(state.left===0){clearInterval(tick);finish();} },1000);
}
function paintTimer(){ $$('[data-b=time]').forEach(e=>e.textContent=fmt(state.left)); $$('.timer').forEach(e=>e.classList.toggle('low',state.left<300)); }

function renderExam(){
  const calcBtn = cls => `<button class="${cls}" data-act="calc" aria-pressed="${state.calcOpen}">${ic('calc')} Calculator</button>`;
  app.innerHTML = `<section class="view">${previewBar()}
  <div class="strip">
    <span><span class="lbl">Student ID</span> <strong data-b="sid"></strong></span>
    <span><span class="lbl">Section <span data-b="secn"></span> of ${ES.length}</span> · <strong data-b="sec"></strong></span>
    <div class="progress" role="progressbar" aria-label="Exam progress" aria-valuemin="0" aria-valuemax="${EQ.length}"><i data-b="bar"></i></div>
    <span>Question <strong data-b="qn"></strong> of ${EQ.length}</span>
    <span class="timer">${ic('clock')}<span data-b="time"></span></span>
    ${calcBtn('btn ghost')}
  </div>
  <div class="exam-grid">
    <aside class="side" aria-label="Exam status">
      <svg class="rays" viewBox="0 0 300 300" aria-hidden="true"><g transform="translate(0,300) scale(1,-1)" stroke="#3A1C08" stroke-width="3">${Array.from({length:11},(_,i)=>`<line x1="0" y1="0" x2="520" y2="0" transform="rotate(${i*9})"/>`).join('')}</g></svg>
      <div class="bigwrap"><span class="slabel">Question</span><div class="big"><span data-b="qn"></span><small> / ${EQ.length}</small></div></div>
      <div><span class="slabel">Section <span data-b="secn"></span> of ${ES.length}</span><br><strong style="font-size:18px" data-b="sec"></strong><div class="progress" style="margin-top:10px"><i data-b="bar"></i></div></div>
      <ol class="rail" id="rail"></ol>
      <div class="idbox"><span class="slabel">Student ID</span><br><strong data-b="sid" style="font-family:var(--mono)"></strong></div>
      <div>${calcBtn('btn ghost')}</div>
      <div class="tbox"><span class="slabel">Time left</span><br><span class="timer">${ic('clock')}<span data-b="time"></span></span></div>
    </aside>
    <div class="qwrap"><article class="card qcard in" id="qcard" aria-live="polite"></article></div>
    <aside class="card calc" id="calc" aria-label="Calculator"></aside>
  </div>
  <div class="dock">
    <span>ID <strong data-b="sid"></strong></span>
    <div class="progress"><i data-b="bar"></i></div><span><strong data-b="qn"></strong> / ${EQ.length}</span>
    <span class="timer">${ic('clock')}<span data-b="time"></span></span>
    ${calcBtn('btn white')}
    <button class="btn white" data-act="nav">${ic('one')} Questions</button>
    <button class="btn white" data-act="prev" aria-label="Previous question">${ic('arrow','flip')}</button>
    <button class="btn" data-act="next"><span data-b="nextlabel">Next</span> ${ic('arrow','arrow')}</button>
  </div></section>`;
  buildCalc(); paintQuestion(false); paintTimer();
}

// a question's optional picture: a file that ships with the demo, or one read from an uploaded ZIP (kept in this tab only)
// text with formulas: anything between $...$ is typeset by the bundled KaTeX; everything else is escaped
function rich(t){
  const parts = String(t == null ? '' : t).replace(/\\\$/g,'\u0001').split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g);
  return parts.map((p,i) => {
    if(i % 2 && window.katex){ const d = p.startsWith('$$');
      try{ return katex.renderToString(p.slice(d?2:1, d?-2:-1).replace(/\u0001/g,'\\$'), {throwOnError:false, displayMode:d, trust:false, strict:'ignore', maxExpand:300}); }catch(_){} }
    return esc(p).replace(/\u0001/g,'$').replace(/\n/g,'<br>');
  }).join('');
}
const optPic=(q,i)=>q.oi&&q.oi[i]?`<img class="optimg" src="${esc(q.oi[i])}" alt="Picture for this option">`:'';
const figure=q=>q.img?`<img class="qimg" src="${esc(q.img)}" alt="Figure for this question">`:'';
function paintQuestion(animate){
  const q=EQ[state.qi], card=$('#qcard'), mine=state.answers[state.qi]; if(!card) return;
  const fill=()=>{
    card.innerHTML = `<div class="qmeta"><span class="chip pts">${ic('bolt')} ${q.p} ${q.p>1?'points':'point'}</span><span class="chip neutral">${esc(ES[q.s])}</span><span class="sp"></span>
      <button type="button" class="tool navtool" data-act="nav">${ic('one')} <span class="lbl">Questions</span><span class="sr-only"> answered </span> <b data-b="count"></b></button></div>
    <h1 class="qtext"><span class="qno">${state.qi+1}.</span> ${rich(q.t)}</h1>${figure(q)}
    <div class="opts" role="radiogroup" aria-label="Answer choices">${q.o.map((o,i)=>`<label class="opt${mine===i?' sel':''}" style="--i:${i}"><input type="radio" name="ans" value="${i}"${mine===i?' checked':''}><span class="letter">${'ABCD'[i]}</span><span class="txt">${rich(o)}${optPic(q,i)}</span><kbd>${'ABCD'[i]}</kbd><span class="tick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.500 4.500L19 7.500"/></svg></span></label>`).join('')}</div>
    <div class="qfoot"><button class="btn ghost" data-act="prev">${ic('arrow','flip')} Previous</button>
      <span class="note" aria-live="polite">${ic('check')} <span><strong data-b="answered"></strong> answered · <strong data-b="left"></strong> left</span></span>
      <button class="btn" data-act="next"><span data-b="nextlabel"></span> <kbd>Enter</kbd>${ic('arrow','arrow')}</button></div>`;
    card.classList.remove('out'); card.classList.add('in');
    paintMeta();
  };
  if(animate && !reduce.matches){ card.classList.remove('in'); card.classList.add('out'); setTimeout(fill,220); } else fill();
}
const answeredCount=()=>EQ.filter((_,i)=>state.answers[i]!==undefined).length;
function paintMeta(){
  const q=EQ[state.qi], n=state.qi+1, done=answeredCount();
  const set=(k,v)=>$$(`[data-b=${k}]`).forEach(e=>{ if(e.textContent!==String(v)){e.textContent=v; if(k==='qn'&&e.closest('.big')){e.classList.remove('bump');void e.offsetWidth;e.classList.add('bump');}} });
  set('sid',state.sid); set('sec',ES[q.s]); set('secn',q.s+1); set('qn',n);
  set('answered',done); set('left',EQ.length-done); set('count',`${done}/${EQ.length}`); set('nextlabel',n===EQ.length?'Review and submit':'Next');
  $$('[data-b=bar]').forEach(e=>e.style.width=(done/EQ.length*100)+'%');
  $$('.progress[role=progressbar]').forEach(e=>{e.setAttribute('aria-valuenow',done);e.setAttribute('aria-label',`${done} of ${EQ.length} questions answered`);});
  const secDone=i=>EQ.every((x,k)=>x.s!==i||state.answers[k]!==undefined);
  const rail=$('#rail'); if(rail) rail.innerHTML=ES.map((s,i)=>`<li class="${secDone(i)?'done':''}${i===q.s?' cur':''}"><span class="n">${secDone(i)?ic('check'):i+1}</span>${esc(s)}</li>`).join('');
  $$('[data-act=prev]').forEach(b=>b.disabled=state.qi===0);
  paintNav();
}
// an answer is saved the moment it is chosen and can be changed until the exam is submitted
function selectOpt(i){
  const opts=$$('.opt'); if(!opts[i]) return;
  opts.forEach((o,k)=>{o.classList.toggle('sel',k===i); if(k===i) $('input',o).checked=true;});
  state.answers[state.qi]=i; paintMeta();
}
function leaveQuestion(){ state.times[state.qi]=(state.times[state.qi]||0)+Math.max(0,Math.round((Date.now()-state.qStart)/1000)); state.qStart=Date.now(); }
function goTo(k){ if(k<0||k>=EQ.length||k===state.qi) return; closeDrawer(); leaveQuestion(); state.qi=k; paintQuestion(true); }
function next(){ state.qi===EQ.length-1 ? askSubmit() : goTo(state.qi+1); }
function prev(){ goTo(state.qi-1); }
function askSubmit(){
  closeDrawer(true); const old=$('#modalWrap'); if(old) old.remove();
  const done=answeredCount(), left=EQ.length-done;
  const w=document.createElement('div'); w.id='modalWrap';
  w.innerHTML=`<div class="scrim"></div><form class="modal card" role="alertdialog" aria-modal="true" aria-label="Submit your exam?"><h2>Submit your exam?</h2>
    <p class="muted">${left?`You have answered ${done} of ${EQ.length} questions. ${left} ${left===1?'question is':'questions are'} still unanswered and will score zero. `:`You have answered all ${EQ.length} questions. `}After you submit you cannot change anything.</p>
    <div class="btnrow"><button type="button" class="btn ghost" id="mNo">Cancel</button><button class="btn" type="submit">Submit exam</button></div></form>`;
  document.body.appendChild(w); $('#mNo',w).focus();
  const close=()=>{ w.remove(); refocus(); };
  $('#mNo',w).onclick=close; $('.scrim',w).onclick=close;
  w.addEventListener('keydown',e=>{if(e.key==='Escape')close();});
  $('form',w).addEventListener('submit',e=>{e.preventDefault(); close(); finish();});
}
// the question navigator: every question number, which are answered, and a way to jump to any of them
function navHtml(){
  return ES.map((sec,si)=>EQ.some(q=>q.s===si)?`<div class="navsec"><h3 class="h3">${esc(sec)}</h3><div class="navgrid">${EQ.map((q,k)=>q.s!==si?'':`<button type="button" class="navq${state.answers[k]!==undefined?' ans':''}${k===state.qi?' cur':''}" data-goto="${k}" aria-label="Question ${k+1}, ${state.answers[k]!==undefined?'answered':'not answered'}${k===state.qi?', current question':''}">${k+1}</button>`).join('')}</div></div>`:'').join('');
}
function paintNav(){ const b=$('#navBody'); if(!b) return; const done=answeredCount(); b.innerHTML=navHtml();
  $('#navSum').innerHTML=`<div><span>Answered</span><b>${done}</b></div><div><span>Not answered</span><b>${EQ.length-done}</b></div><div><span>Questions</span><b>${EQ.length}</b></div>`; }
function openNav(){
  closeDrawer(true);
  const wrap=document.createElement('div'); wrap.id='drawerWrap';
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Questions">
    <div class="dhead"><div><h2>Questions</h2><span class="muted">Jump to any question. You can change answers until you submit.</span></div><button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>
    <div class="qm-sum" id="navSum"></div>
    <div class="navkey"><span><i class="navq ans"></i>Answered</span><span><i class="navq"></i>Not answered</span><span><i class="navq cur"></i>You are here</span></div>
    <div id="navBody"></div>
    <button class="btn" id="navSubmit">${ic('check')} Submit exam</button></aside>`;
  document.body.appendChild(wrap); paintNav();
  $('#dClose').focus(); $('#dClose').onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  wrap.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();});
  wrap.addEventListener('click',e=>{const g=e.target.closest('[data-goto]'); if(g) goTo(+g.dataset.goto);});
  $('#navSubmit').onclick=askSubmit;
}
function finish(){ clearInterval(tick); closeDrawer(true); const m=$('#modalWrap'); if(m) m.remove(); leaveQuestion(); state.result=markAttempt(); if(!state.preview) recordAttempt(state.result); state.screen='done'; render(); }
// automatic marking: compare each answer with the bank's correct option; an unanswered question scores zero
function markAttempt(){
  const qs=EQ.map((q,i)=>({ok:state.answers[i]===q.a,blank:state.answers[i]===undefined,t:state.times[i]||0,s:q.s,p:q.p}));
  const total=EQ.reduce((a,q)=>a+q.p,0), got=qs.reduce((a,q)=>a+(q.ok?q.p:0),0);
  const secPct=ES.map((_,s)=>{const m=qs.filter(q=>q.s===s),t=m.reduce((a,q)=>a+q.p,0);return t?Math.round(m.reduce((a,q)=>a+(q.ok?q.p:0),0)/t*100):null;});
  const names=ES.filter((_,s)=>secPct[s]!==null), pcts=secPct.filter(v=>v!==null);
  return {id:state.sid,real:true,done:true,score:total?Math.round(got/total*1000)/10:0,got,total,time:Math.max(1,Math.round((EXAM_SECONDS-state.left)/60)),
    correct:qs.filter(q=>q.ok).length,blank:qs.filter(q=>q.blank).length,
    secNames:names,secPct:pcts,sec:SECTIONS.map(n=>{const k=names.indexOf(n);return k<0?null:pcts[k];}),qs,qmeta:qs.map(q=>({s:names.indexOf(ES[q.s]),p:q.p}))};
}
function recordAttempt(st){
  const old=STUDENTS.findIndex(x=>x.real&&x.id===st.id); if(old>=0) STUDENTS.splice(old,1);
  STUDENTS.unshift(st);
}

function renderDone(){
  const answered=answeredCount(), used=EXAM_SECONDS-state.left, r=state.result, C=2*Math.PI*49, pass=r&&r.score>=60;
  app.innerHTML=`<section class="view done">
    <svg class="bigcheck" viewBox="0 0 120 120" role="img" aria-label="Submitted"><circle cx="60" cy="60" r="54"/><path d="M36 62l16 16 32-34"/></svg>
    <h1>Your exam is submitted</h1>
    <p class="muted" style="margin:0;max-width:460px">Student ${esc(state.sid)}, you answered ${answered} of ${EQ.length} questions in ${fmt(used)}. Your answers are saved and locked.${state.preview?'':' Open the Host view to see this attempt.'}</p>
    ${r?`<div class="card instant"><h2>${ic('trophy')} Your result</h2>
      <div class="ringrow"><div class="ring"><svg viewBox="0 0 120 120" role="img" aria-label="Score ${r.score} percent"><circle class="bg" cx="60" cy="60" r="49"/><circle class="fg" cx="60" cy="60" r="49" stroke-dasharray="${C}" stroke-dashoffset="${C*(1-r.score/100)}"/></svg><b>${r.score}%</b></div>
        <div class="instant-side"><span class="chip ${pass?'ok':'bad'}">${ic(pass?'check':'x')} ${pass?'Passed':'Not passed'} · pass mark 60%</span>
          <strong class="instant-pts">${r.got} of ${r.total} points</strong>
          <div class="tiers"><div>Correct<b>${r.correct}</b></div><div>Incorrect<b>${EQ.length-r.correct-r.blank}</b></div><div>Not answered<b>${r.blank}</b></div></div></div></div>
      <div><h3 class="h3" style="margin-bottom:12px">By section</h3><div class="sbars">${r.secNames.map((n,i)=>`<div class="sbar"><span>${esc(n)}</span><div class="tr"><i style="--i:${i};width:${r.secPct[i]}%"></i></div><b>${r.secPct[i]}%</b></div>`).join('')}</div></div>
      <p class="muted" style="font-size:13px;margin:0">The questions and correct answers are not shown here, because other students may still be writing.</p></div>`:''}
    <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center"><span class="chip ok">${ic('shield')} Saved securely</span><span class="chip neutral">${ic('lock')} Attempt closed</span></div>
    ${state.preview?`<span class="chip pts">${ic('eye')} Host preview: nothing was recorded</span><button class="btn" data-act="exitpreview">${ic('arrow','arrow')} Back to dashboard</button>`:`<button class="btn ghost" id="again">Restart the demo</button>`}</section>`;
  const ag=$('#again'); if(ag) ag.onclick=()=>{state.screen='login';render();};
}

function previewBar(){ return state.preview?`<div class="preview-bar" role="status">${ic('eye')}<span><strong>Host preview.</strong> This is exactly what students see. Nothing here is recorded.</span><button class="btn" data-act="exitpreview">Back to dashboard</button></div>`:''; }
function startPreview(){ if(!BP.flat().some(n=>n>0)){toast('Set the number of questions in Exam settings first.');return;} drawExam(); state.times=[]; state.qStart=Date.now(); Object.assign(state,{preview:true,view:'student',screen:'exam',sid:'Preview',qi:0,answers:[],left:EXAM_SECONDS}); $('#vStudent').setAttribute('aria-pressed',true); $('#vHost').setAttribute('aria-pressed',false); startTimer(); render(); }
function exitPreview(){ clearInterval(tick); Object.assign(state,{preview:false,view:'host',screen:'login'}); $('#vStudent').setAttribute('aria-pressed',false); $('#vHost').setAttribute('aria-pressed',true); render(); }

/* ---------- global events ---------- */
app.addEventListener('click',e=>{
  const a=e.target.closest('[data-act]'); if(!a) return;
  if(a.dataset.act==='next') next();
  if(a.dataset.act==='prev') prev();
  if(a.dataset.act==='nav') openNav();
  if(a.dataset.act==='exitpreview') exitPreview();
  if(a.dataset.act==='calc'){ state.calcOpen=!state.calcOpen; document.body.classList.toggle('calc-open',state.calcOpen); $$('[data-act=calc]').forEach(b=>b.setAttribute('aria-pressed',state.calcOpen)); }
});
app.addEventListener('change',e=>{ if(e.target.name==='ans') selectOpt(+e.target.value); });
addEventListener('keydown',e=>{
  if(state.view!=='student'||state.screen!=='exam'||e.ctrlKey||e.metaKey||e.altKey) return;
  if(e.target.closest('#calc')||e.target.tagName==='INPUT'&&e.target.type!=='radio') return;
  if($('#modalWrap')) return;      // a letter typed while "Submit your exam?" is open must not change an answer
  const i='abcd'.indexOf(e.key.toLowerCase());
  if(i>=0&&e.key.length===1){selectOpt(i);e.preventDefault();}
  else if($('#drawerWrap')) return;
  else if(e.key==='Enter'&&!e.target.closest('button')){next();e.preventDefault();}
  else if(e.key==='ArrowRight'&&state.qi<EQ.length-1){next();e.preventDefault();}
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

/* ---------- host ---------- */
function renderHostLogin(){
  app.innerHTML=`<section class="view login"><form class="card" id="hostForm" novalidate>
    <div class="badge-ic">${ic('shield')}</div>
    <h1>Host sign-in</h1>
    <label for="hp">Host password<input id="hp" type="password" autocomplete="off"></label>
    <button class="btn" type="submit">Open dashboard ${ic('arrow','arrow')}</button>
    <span class="muted" style="font-size:13px">Demo: type anything. The real app checks a hashed password and locks out repeated wrong attempts.</span>
  </form></section>`;
  $('#hostForm').addEventListener('submit',e=>{e.preventDefault(); if(!$('#hp').value){const c=$('#hostForm');c.classList.remove('shake');void c.offsetWidth;c.classList.add('shake');return;} state.hostIn=true; render(); if(linkParams().show==='live') openLive();});
}
// deterministic sample data
function rng(seed){return()=>(seed=(seed*1664525+1013904223)%4294967296)/4294967296;}
const STUDENTS=(()=>{const r=rng(7),out=[];
  for(let k=0;k<16;k++){const base=35+r()*50;const sec=SECTIONS.map(()=>Math.max(8,Math.min(100,Math.round(base+(r()-.5)*40))));
    const score=Math.round(sec.reduce((a,v,i)=>a+v*WEIGHTS[i],0)/100);
    out.push({id:String(202000100+Math.floor(r()*190000)),sec,score,time:Math.round(70+r()*49),done:k>1,
      qs:QUESTIONS.map((q,i)=>({ok:r()*100<sec[q.s],t:Math.round(40+r()*260)}))});}
  return out.sort((a,b)=>(a.done-b.done)||(b.score-a.score));})();
function stats(){
  const d=STUDENTS.filter(s=>s.done), sc=d.map(s=>s.score).sort((a,b)=>a-b);
  const avg=Math.round(sc.reduce((a,b)=>a+b,0)/sc.length), pass=d.filter(s=>s.score>=60).length;
  const hist=Array(10).fill(0); sc.forEach(v=>hist[Math.min(9,Math.floor(v/10))]++);
  const secAvg=SECTIONS.map((_,i)=>{const v=d.map(s=>s.sec[i]).filter(x=>x!==null&&x!==undefined);return v.length?Math.round(v.reduce((a,b)=>a+b,0)/v.length):0;});
  const tm=Math.round(d.reduce((a,s)=>a+s.time,0)/d.length);
  return {n:STUDENTS.length,done:d.length,avg,median:sc[Math.floor(sc.length/2)],pass,passPct:Math.round(pass/d.length*100),hist,secAvg,tm,min:sc[0],max:sc[sc.length-1]};
}
const hm=m=>`${Math.floor(m/60)}:${String(m%60).padStart(2,'0')}`;
function renderDash(){
  const s=stats(), C=2*Math.PI*49;
  const kpi=(i,icn,l,v,sub,hero)=>`<div class="card kpi${hero?' hero':''}" style="--i:${i}"><div class="kic">${ic(icn)}</div><div><div class="l">${l}</div><div class="v" ${typeof v==='number'?`data-count="${v}" data-suf="${hero===2?'':'%'}"`:''}>${typeof v==='number'?0:v}</div><div class="s">${sub}</div></div></div>`;
  app.innerHTML=`<section class="view dash">
  <div class="dash-top"><h1>Session overview</h1><span class="muted">Fall mock · 20 Dec 2026</span><span class="live"><i></i>Live · ${s.n-s.done} still writing</span>
    <span class="chip neutral">${ic('lock')} Attempts are read-only</span><span class="sp"></span>
    <button class="btn ghost" id="bankBtn">${ic('upload')} Question bank <span class="chip neutral" style="padding:2px 8px">${BANK.length}</span></button>
    <button class="btn ghost" id="builderBtn">${ic('copy')} Bank builder</button>
    <button class="btn ghost" id="allowBtn">${ic('id')} Allowed students <span class="chip neutral" style="padding:2px 8px">${ALLOWED.size||'off'}</span></button>
    <button class="btn ghost" id="previewBtn">${ic('eye')} View as student</button>
    <button class="btn ghost" id="settingsBtn">${ic('gear')} Exam settings</button>
    <button class="btn ghost" id="qualityBtn">${ic('target')} Question quality</button>
    <button class="btn ghost" id="liveBtn">${ic('users')} Live monitoring</button>
    <a class="btn ghost" id="xlBtn" href="samples/sample-results.xlsx" download style="text-decoration:none">${ic('download')} Excel report (sample)</a>
    <a class="btn" id="dlBtn" href="samples/sample-session-export.zip" download style="text-decoration:none">${ic('download')} Download all results (sample ZIP)</a></div>
  <div class="kpis">
    ${kpi(0,'target','Average score',s.avg,`Median ${s.median}%`,1)}
    ${kpi(1,'trophy','Pass rate',s.passPct,`${s.pass} of ${s.done} at 60% or above`)}
    <div class="card kpi" style="--i:2"><div class="kic">${ic('users')}</div><div><div class="l">Students</div><div class="v" data-count="${s.n}" data-suf="">0</div><div class="s">${s.done} submitted</div></div></div>
    ${kpi(3,'chart','Score range',`${s.min}–${s.max}%`,'Lowest to highest')}
    ${kpi(4,'clock','Average time',hm(s.tm),'of 2:00 allowed')}
  </div>
  <div class="charts">
    <div class="card panel"><h2>${ic('chart')} Score distribution <small>students per 10% band</small></h2>
      <div class="hist" id="hist">${s.hist.map((v,i)=>`<div class="${i>=6?'hi':''}"><span>${v}</span><i style="--i:${i}" data-h="${v/Math.max(...s.hist)*100}"></i></div>`).join('')}</div>
      <div class="hist-x">${s.hist.map((_,i)=>`<span>${i*10}</span>`).join('')}</div></div>
    <div class="card panel"><h2>${ic('bolt')} Average by section</h2>
      <div class="sbars">${SECTIONS.map((n,i)=>`<div class="sbar"><span>${n}</span><div class="tr"><i style="--i:${i}" data-w="${s.secAvg[i]}"></i></div><b>${s.secAvg[i]}%</b></div>`).join('')}</div></div>
    <div class="card panel"><h2>${ic('trophy')} Pass rate and question weight</h2>
      <div class="ringrow"><div class="ring"><svg viewBox="0 0 120 120" role="img" aria-label="Pass rate ${s.passPct} percent"><circle class="bg" cx="60" cy="60" r="49"/><circle class="fg" cx="60" cy="60" r="49" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C*(1-s.passPct/100)}"/></svg><b>${s.passPct}%</b></div>
      <div class="tiers"><div>1-point<b>74%</b>correct</div><div>2-point<b>61%</b>correct</div><div>4-point<b>47%</b>correct</div></div></div>
      <span class="muted" style="font-size:13px">${(h=>h?`Hardest question: Q${h.n}, ${esc(h.sec)}, ${h.p} ${h.p===1?'point':'points'}.`:'')(qStats().slice().sort((a,b)=>a.pct-b.pct)[0])}</span></div>
  </div>
  <div class="card tablewrap qhard"><div class="qhard-head"><h2>${ic('target')} Questions students found hardest</h2><button class="linkbtn" id="qualityAll">See every question ${ic('arrow')}</button></div>
    <table><thead><tr><th>Question</th><th>Section</th><th>Points</th><th>Answered correctly</th><th>Most picked</th><th>Average time</th></tr></thead>
    <tbody>${qStats().slice().sort((a,b)=>a.pct-b.pct).slice(0,5).map((q,i)=>`<tr style="--i:${i}"><td class="qcell"><b>Q${q.n}</b> ${rich(q.t)}</td><td>${esc(q.sec)}</td><td>${q.p}</td>
      <td><span class="mini"><i style="width:${q.pct}%"></i></span><b>${q.pct}%</b> <span class="muted">of ${q.shown}</span></td><td>${'ABCD'[q.top]}${q.top===q.a?' (correct)':` (correct is ${'ABCD'[q.a]})`}</td><td>${ms(q.secs)}</td></tr>`).join('')}</tbody></table></div>
  <div class="card tablewrap"><table><thead><tr><th>Student ID</th><th>Status</th><th>Score</th><th>Time used</th><th>Strongest</th><th>Weakest</th><th></th></tr></thead>
    <tbody>${STUDENTS.map((st,i)=>{const SN=st.secNames||SECTIONS,SP=st.secPct||st.sec,hi=SP.indexOf(Math.max(...SP)),lo=SP.indexOf(Math.min(...SP));
      return `<tr style="--i:${i}"><td class="id">${esc(st.id)}${st.real?' <span class="chip pts" style="padding:2px 8px">You</span>':''}${ALLOWED.get(st.id)?` <span class="muted" style="font-family:var(--font);font-weight:500">${esc(ALLOWED.get(st.id))}</span>`:''}</td><td>${st.done?`<span class="chip ok">${ic('check')} Submitted</span>`:`<span class="chip pts">${ic('clock')} In progress</span>`}</td>
      <td>${st.done?`<span class="mini"><i style="width:${st.score}%"></i></span><b>${st.score}%</b>`:'—'}</td><td>${st.done?hm(st.time):'—'}</td><td>${st.done?esc(SN[hi]):'—'}</td><td>${st.done?esc(SN[lo]):'—'}</td>
      <td style="text-align:right">${st.done?`<button class="linkbtn" data-stu="${i}">${ic('eye')} View attempt ${ic('arrow')}</button>`:''}</td></tr>`;}).join('')}</tbody></table></div>
  </section>`;
  $('#builderBtn').onclick=openBuilder; $('#liveBtn').onclick=openLive;
  $('#dlBtn').onclick=()=>toast(`${ic('download')} This is a real export made by the Raspberry Pi version from a made-up session of 32 pretend students: a folder with the Excel report, the metric files and every attempt, zipped.`);
  $('#xlBtn').onclick=()=>toast(`${ic('download')} This is the Excel workbook the Raspberry Pi version makes after a session, with its dashboard and charts. The data is made up.`);
  $('#bankBtn').onclick=openBank; $('#allowBtn').onclick=openAllowed; $('#previewBtn').onclick=startPreview;
  $('#settingsBtn').onclick=openSettings;
  $('#qualityBtn').onclick=openQuality; $('#qualityAll').onclick=openQuality;
  $$('table').forEach(t=>t.addEventListener('click',e=>{const b=e.target.closest('[data-stu]'); if(b) openDrawer(STUDENTS[+b.dataset.stu]);}));
  replayCharts();
}
/* ---------- question by question metrics (sample numbers built from the current exam questions) ---------- */
const ms=x=>`${Math.floor(x/60)}:${String(x%60).padStart(2,'0')}`;
function qStats(){
  const shown=STUDENTS.filter(x=>x.done).length;
  return EQ.map((q,i)=>{
    const r=rng(911+i*37+q.p), odd=EQ.length>=6&&i===4;   // one question shows what a faulty answer key looks like
    let pct=Math.round(Math.max(12,Math.min(96,({1:76,2:62,4:46}[q.p]||60)+(r()-.5)*34)));
    if(odd) pct=24;
    const right=Math.round(shown*pct/100); let left=shown-right;
    const picks=[0,0,0,0], wrong=[0,1,2,3].filter(k=>k!==q.a), w=wrong.map(()=>.2+r()); if(odd) w[0]=6;
    const tot=w.reduce((a,b)=>a+b,0);
    wrong.forEach((k,j)=>{const n=j===wrong.length-1?left:Math.min(left,Math.round((shown-right)*w[j]/tot)); picks[k]=n; left-=n;});
    picks[q.a]=right;
    const top=picks.indexOf(Math.max(...picks)), disc=odd?-.12:Math.round((.08+r()*.5)*100)/100;
    const secs=Math.round(({1:48,2:96,4:172}[q.p]||90)*(.7+r()*.6));
    const flags=[]; if(top!==q.a) flags.push('Check the answer key'); if(disc<.1) flags.push('Does not separate strong and weak students'); if(pct>=92) flags.push('Very easy'); else if(pct<30&&top===q.a) flags.push('Very hard');
    return {n:i+1,t:q.t,o:q.o,a:q.a,p:q.p,sec:(ES[q.s]||SECTIONS[q.s]||''),shown,pct:Math.round(right/Math.max(1,shown)*100),picks,top,disc,secs,flags};
  });
}
function openQuality(){
  closeDrawer(true);
  const qs=qStats(), flagged=qs.filter(q=>q.flags.length).length, avg=Math.round(qs.reduce((a,q)=>a+q.pct,0)/Math.max(1,qs.length));
  const wrap=document.createElement('div'); wrap.id='drawerWrap';
  const card=q=>`<article class="qm${q.flags.length?' flagged':''}" data-sec="${esc(q.sec)}" data-pct="${q.pct}" data-n="${q.n}" data-flag="${q.flags.length?1:0}">
    <div class="qm-top"><span class="qm-n">Q${q.n}</span><span class="chip neutral">${esc(q.sec)}</span><span class="chip pts">${q.p} ${q.p===1?'point':'points'}</span>${q.flags.map(f=>`<span class="chip bad">${esc(f)}</span>`).join('')}</div>
    <p class="qm-t">${rich(q.t)}</p>
    <div class="qm-opts">${q.o.map((o,k)=>`<div class="qm-opt${k===q.a?' right':''}"><b>${'ABCD'[k]}</b><span class="qm-ot">${rich(o)}${optPic(q,k)}${k===q.a?' <em>correct</em>':''}</span><span class="qm-bar"><i style="width:${Math.round(q.picks[k]/Math.max(1,q.shown)*100)}%"></i></span><span class="qm-c">${q.picks[k]}</span></div>`).join('')}</div>
    <div class="qm-stats"><div><span>Answered correctly</span><b>${q.pct}%</b></div><div><span>Students</span><b>${q.shown}</b></div><div><span>Average time</span><b>${ms(q.secs)}</b></div><div><span>Strong vs weak</span><b>${q.disc>0?'+':''}${q.disc.toFixed(2)}</b></div></div></article>`;
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer wide" role="dialog" aria-modal="true" aria-label="Question quality">
    <div class="dhead"><div><h2>Question quality</h2><span class="muted">How every question performed in this session. Sample numbers in this demo.</span></div>
      <button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>
    <div class="qm-sum"><div><span>Questions</span><b>${qs.length}</b></div><div><span>Average correct</span><b>${avg}%</b></div><div><span>Need a look</span><b>${flagged}</b></div></div>
    <div class="qm-tools"><label>Section<select id="qmSec"><option value="">All sections</option>${[...new Set(qs.map(q=>q.sec))].map(x=>`<option>${esc(x)}</option>`).join('')}</select></label>
      <label>Points<select id="qmPts"><option value="">All points</option>${[...new Set(qs.map(q=>q.p))].sort((a,b)=>a-b).map(x=>`<option value="${x}">${x}-point questions</option>`).join('')}</select></label>
      <label>Order<select id="qmSort"><option value="n">Exam order</option><option value="hard">Hardest first</option><option value="easy">Easiest first</option><option value="flag">Flagged first</option><option value="phi">Points, highest first</option><option value="plo">Points, lowest first</option><option value="slow">Slowest first</option></select></label></div>
    <div class="muted qm-count" id="qmCount" aria-live="polite"></div>
    <div class="qm-list" id="qmList"></div>
    <p class="muted qm-note">"Strong vs weak" is the share of the strongest 27% of students who answered correctly minus the share of the weakest 27%. Above 0.20 is healthy. Below 0 means stronger students did worse, so the question or its answer key should be checked.</p></aside>`;
  document.body.appendChild(wrap);
  const paint=()=>{ const sec=$('#qmSec').value, pts=$('#qmPts').value, o=$('#qmSort').value; let v=qs.filter(q=>(!sec||q.sec===sec)&&(!pts||q.p===+pts));
    v=v.slice().sort((a,b)=>o==='hard'?a.pct-b.pct:o==='easy'?b.pct-a.pct:o==='flag'?(b.flags.length-a.flags.length)||a.n-b.n:o==='phi'?(b.p-a.p)||a.n-b.n:o==='plo'?(a.p-b.p)||a.n-b.n:o==='slow'?b.secs-a.secs:a.n-b.n);
    $('#qmCount').textContent=v.length?`Showing ${v.length} of ${qs.length} questions · ${Math.round(v.reduce((a,q)=>a+q.pct,0)/v.length)}% answered correctly on average`:'';
    $('#qmList').innerHTML=v.map(card).join('')||'<p class="muted">No questions match these filters.</p>'; };
  paint(); $('#qmSec').onchange=paint; $('#qmPts').onchange=paint; $('#qmSort').onchange=paint;
  $('#dClose').focus(); $('#dClose').onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  wrap.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();});
}
function replayCharts(){
  if(!$('.dash')) return;
  $$('#hist i').forEach(e=>e.style.height='0'); $$('.sbar i').forEach(e=>e.style.width='0');
  const fg=$('.ring .fg'); if(fg) fg.style.strokeDashoffset=fg.getAttribute('stroke-dasharray');
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    $$('#hist i').forEach(e=>e.style.height=e.dataset.h+'%'); $$('.sbar i').forEach(e=>e.style.width=e.dataset.w+'%');
    if(fg) fg.style.strokeDashoffset=fg.dataset.off;
  }));
  $$('[data-count]').forEach(e=>{const to=+e.dataset.count,suf=e.dataset.suf; if(reduce.matches){e.textContent=to+suf;return;}
    const t0=performance.now(); (function step(t){const p=Math.min(1,(t-t0)/900),v=Math.round(to*(1-Math.pow(1-p,3)));e.textContent=v+suf;if(p<1)requestAnimationFrame(step);})(t0);});
}
function openDrawer(st){
  closeDrawer(true);
  const SN=st.secNames||SECTIONS,SP=st.secPct||st.sec,QM=st.qmeta||QUESTIONS,hi=SP.indexOf(Math.max(...SP)),lo=SP.indexOf(Math.min(...SP)), C=2*Math.PI*49;
  const wrap=document.createElement('div'); wrap.id='drawerWrap';
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Attempt for student ${esc(st.id)}">
    <div class="dhead"><div><span class="chip neutral">${ic('lock')} Read-only record</span><h2 style="margin-top:10px">Student ${esc(st.id)}</h2><span class="muted">Submitted · ${hm(st.time)} used${st.real?` · ${st.got} of ${st.total} points · marked automatically`:''}</span></div>
      <button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>
    <div class="ringrow"><div class="ring"><svg viewBox="0 0 120 120" role="img" aria-label="Score ${st.score} percent"><circle class="bg" cx="60" cy="60" r="49"/><circle class="fg" cx="60" cy="60" r="49" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C*(1-st.score/100)}"/></svg><b>${st.score}%</b></div>
      <div style="display:flex;flex-direction:column;gap:8px"><span class="chip ${st.score>=60?'ok':'bad'}">${ic(st.score>=60?'check':'x')} ${st.score>=60?'Passed':'Below the 60% pass mark'}</span><span class="chip ok">${ic('trophy')} Strongest: ${esc(SN[hi])}</span><span class="chip bad">${ic('target')} Needs work: ${esc(SN[lo])}</span></div></div>
    <div><h2 style="font-size:15px;margin-bottom:12px;font-family:var(--font)">By section</h2><div class="sbars">${SN.map((n,i)=>`<div class="sbar"><span>${esc(n)}</span><div class="tr"><i style="--i:${i}" data-w="${SP[i]}"></i></div><b>${SP[i]}%</b></div>`).join('')}</div></div>
    <div><h2 style="font-size:15px;margin-bottom:12px;font-family:var(--font)">Question by question</h2><ol class="qlist">${st.qs.map((q,i)=>`<li style="--i:${i}"><span class="st ${q.ok?'ok':'bad'}">${ic(q.ok?'check':'x')}</span><span><strong>Q${i+1}</strong> · ${esc(SN[QM[i].s])} · ${QM[i].p} pt${q.blank?' · not answered':''}</span><span class="muted">${Math.floor(q.t/60)}m ${q.t%60}s</span></li>`).join('')}</ol></div>
    <button class="btn ghost" id="dDl">${ic('download')} Download this attempt</button></aside>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(()=>requestAnimationFrame(()=>{$$('.sbar i',wrap).forEach(e=>e.style.width=e.dataset.w+'%');const fg=$('.fg',wrap);fg.style.strokeDashoffset=fg.dataset.off;}));
  $('#dClose').focus();
  $('#dClose').onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  $('#dDl').onclick=()=>toast(`${ic('download')} The real app saves this attempt as a file in the results folder.`);
  wrap.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();});
}
function closeDrawer(now){const w=$('#drawerWrap'); if(!w) return; if(now||reduce.matches){w.remove();refocus();return;} w.id='drawerGone'; $('.drawer',w).classList.add('closing'); $('.scrim',w).style.opacity='0'; $('.scrim',w).style.transition='opacity .25s'; setTimeout(()=>{w.remove();refocus();},250);}
let toastT; function toast(html){$$('.toast').forEach(t=>t.remove()); const t=document.createElement('div'); t.className='toast'; t.setAttribute('role','status'); t.innerHTML=html; document.body.appendChild(t); clearTimeout(toastT); toastT=setTimeout(()=>t.remove(),4200);}


/* ---------- question bank upload ---------- */
const CSV_HEAD='section,points,question,option_a,option_b,option_c,option_d,correct';
const CSV_SAMPLE=CSV_HEAD+`
Circuits,1,"What is the unit of electrical resistance?",Volt,Ohm,Farad,Henry,B
Circuits,2,"A 12 V source feeds two 6 Ω resistors in series. What current flows?",0.5 A,1 A,2 A,4 A,B
Electronics,1,"Which device is used as a voltage-controlled switch in digital logic?",MOSFET,Thermistor,Inductor,Varistor,A
Electronics,4,"A common-emitter stage has gm = 40 mS and RC = 2 kΩ. What is the magnitude of its voltage gain?",20,40,80,160,C
Signals and Systems,2,"What is the Laplace transform of a unit step?",1,s,1/s,1/s²,C
Digital Systems,1,"How many select lines does an 8-to-1 multiplexer need?",2,3,4,8,B
Electromagnetics,2,"Which law gives the EMF induced by a changing magnetic flux?","Faraday's law","Ohm's law","Coulomb's law","Gauss's law",A`;
function parseCSV(text){
  const rows=[]; let row=[],cell='',q=false;
  text=text.replace(/^\uFEFF/,'');
  for(let i=0;i<text.length;i++){const c=text[i];
    if(q){ if(c==='"'){ if(text[i+1]==='"'){cell+='"';i++;} else q=false; } else cell+=c; }
    else if(c==='"') q=true;
    else if(c===','){row.push(cell);cell='';}
    else if(c==='\n'||c==='\r'){ if(c==='\r'&&text[i+1]==='\n')i++; row.push(cell);cell=''; if(row.some(x=>x.trim()!=='')) rows.push(row); row=[]; }
    else cell+=c; }
  row.push(cell); if(row.some(x=>x.trim()!=='')) rows.push(row);
  return rows;
}
const CSV_OPTIONAL=['image','outcome','explanation','practice','image_a','image_b','image_c','image_d','explanation_image'];
const OPT_PICS=['image_a','image_b','image_c','image_d'];
const yes=v=>['yes','y','true','1','practice'].includes(String(v||'').trim().toLowerCase());
// Same rules as the Raspberry Pi version: eight required columns, then any of image, outcome, explanation, practice.
// `pics` maps picture file names (lower case) to their address, or is null when a plain CSV was uploaded.
function checkBank(text,pics){
  const rows=parseCSV(text), errs=[], qs=[], secs=[]; let practice=0;
  if(!rows.length) return {errs:['The file is empty.'],qs,secs};
  if(text.includes('\uFFFD')) return {errs:['Save the file as CSV UTF-8 and upload it again. Some characters, such as Ω, could not be read.'],qs,secs};
  const head=rows[0].map(h=>h.trim().toLowerCase()); while(head.length&&!head[head.length-1]) head.pop();
  const extra=head.slice(8);
  if(head.slice(0,8).join(',')!==CSV_HEAD||extra.some(c=>!CSV_OPTIONAL.includes(c))||new Set(extra).size!==extra.length)
    return {errs:['Row 1: the header row must start with: '+CSV_HEAD+' and may then have any of: '+CSV_OPTIONAL.join(', ')+'.'],qs,secs};
  rows.slice(1).forEach((r,k)=>{ const n=k+2, c=r.map(x=>(x||'').trim());
    while(c.length>8&&c.length>head.length&&!c[c.length-1]) c.pop();
    if(c.length<8||c.length>head.length){errs.push(`Row ${n}: expected ${head.length} columns, found ${c.length}.`);return;}
    const [sec,pts,t,a,b,cc,d,cor]=c; const p=['1','2','4'].includes(pts)?+pts:NaN, ai='ABCD'.indexOf(cor.toUpperCase());
    const opt={}; extra.forEach((h,i)=>opt[h]=c[8+i]||'');
    if(!sec||sec.length>60){errs.push(`Row ${n}: section is empty or longer than 60 characters.`);return;}
    if(![1,2,4].includes(p)){errs.push(`Row ${n}: points must be 1, 2 or 4.`);return;}
    // an option may be only a picture (image_a to image_d)
    if(!t||[a,b,cc,d].some((x,i)=>!x&&!opt[OPT_PICS[i]])){errs.push(`Row ${n}: the question and all four options are required.`);return;}
    if(cor.length!==1||ai<0){errs.push(`Row ${n}: correct must be A, B, C or D.`);return;}
    if(t.length>2000||[a,b,cc,d].some(x=>x.length>500)||(opt.explanation||'').length>2000||(opt.outcome||'').length>80){errs.push(`Row ${n}: text is too long.`);return;}
    const q={p,t,o:[a,b,cc,d],a:ai};
    // pictures: one for the question, one for each option, one for the explanation (the demo checks that one but does not show explanations)
    let bad=false; const pic=col=>{ if(bad||!opt[col]) return ''; const name=opt[col].split(/[\\/]/).pop().toLowerCase();
      if(!pics){errs.push(`Row ${n}: this question names a picture (${opt[col]}). Put the CSV and the pictures in one ZIP file and upload the ZIP.`);bad=true;return '';}
      if(!pics[name]){errs.push(`Row ${n}: the picture ${opt[col]} is not in the ZIP file.`);bad=true;return '';}
      return pics[name]; };
    const qi=pic('image'), oi=OPT_PICS.map(pic); pic('explanation_image'); if(bad) return;
    if(qi) q.img=qi; if(oi.some(Boolean)) q.oi=oi;
    if(yes(opt.practice)){practice++;return;} // practice-only questions are never drawn for the exam
    let si=secs.indexOf(sec); if(si<0){secs.push(sec);si=secs.length-1;}
    q.s=si; qs.push(q); });
  if(qs.length+practice>2000) errs.push('A bank can hold at most 2000 questions.');
  if(!qs.length&&!practice&&!errs.length) errs.push('The file has a header but no questions.');
  return {errs,qs,secs,practice,pics:new Set(qs.flatMap(q=>[q.img,...(q.oi||[])]).filter(Boolean)).size};
}
/* ---------- reading a ZIP (one CSV plus pictures) in the browser, no library ---------- */
const PIC_TYPES=[[[0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A],'image/png'],[[0xFF,0xD8,0xFF],'image/jpeg'],[[0x47,0x49,0x46,0x38,0x37,0x61],'image/gif'],[[0x47,0x49,0x46,0x38,0x39,0x61],'image/gif']];
function picType(u){
  for(const [sig,mime] of PIC_TYPES) if(sig.every((b,i)=>u[i]===b)) return mime;
  if(u.length>12&&String.fromCharCode(...u.slice(0,4))==='RIFF'&&String.fromCharCode(...u.slice(8,12))==='WEBP') return 'image/webp';
  return null;
}
async function inflate(u){ const out=new Blob([u]).stream().pipeThrough(new DecompressionStream('deflate-raw')); return new Uint8Array(await new Response(out).arrayBuffer()); }
async function unzip(buf){
  const u=new Uint8Array(buf), dv=new DataView(buf); let e=-1;
  for(let i=u.length-22;i>=Math.max(0,u.length-65558);i--) if(dv.getUint32(i,true)===0x06054b50){e=i;break;}
  if(e<0) throw new Error('The ZIP file is damaged.');
  const count=dv.getUint16(e+10,true); let o=dv.getUint32(e+16,true), total=0; const files=[];
  if(count>2500) throw new Error('The ZIP file holds too many files.');
  for(let k=0;k<count;k++){
    if(o+46>u.length||dv.getUint32(o,true)!==0x02014b50) throw new Error('The ZIP file is damaged.');
    const flags=dv.getUint16(o+8,true), method=dv.getUint16(o+10,true), csize=dv.getUint32(o+20,true), usize=dv.getUint32(o+24,true),
      nl=dv.getUint16(o+28,true), xl=dv.getUint16(o+30,true), cl=dv.getUint16(o+32,true), lo=dv.getUint32(o+42,true);
    const name=new TextDecoder(flags&0x800?'utf-8':'latin1').decode(u.subarray(o+46,o+46+nl)); o+=46+nl+xl+cl;
    if(name.endsWith('/')||name.startsWith('__MACOSX/')||name.split('/').pop().startsWith('.')) continue;
    if(flags&1) throw new Error('The ZIP file is protected with a password. Remove the password and try again.');
    total+=usize; if(total>60*1024*1024) throw new Error('The ZIP file holds too much. Keep it under 60 MB unpacked.');
    if(lo+30>u.length||dv.getUint32(lo,true)!==0x04034b50) throw new Error('The ZIP file is damaged.');
    const start=lo+30+dv.getUint16(lo+26,true)+dv.getUint16(lo+28,true), raw=u.subarray(start,start+csize);
    if(method!==0&&method!==8) throw new Error(`The file ${name} in the ZIP uses a kind of compression this page cannot read.`);
    files.push({name,read:()=>method===0?Promise.resolve(raw):inflate(raw)});
  }
  return files;
}
let bankUrls=[];
const blobOf=new Map(); // picture address -> the picture itself
const picUrl=b=>{ const u=URL.createObjectURL(b); blobOf.set(u,b); return u; };
const dropUrl=u=>{ URL.revokeObjectURL(u); blobOf.delete(u); };
const blobAt=async u=>blobOf.get(u)||(await fetch(u)).blob();
// returns the same result shape as checkBank; pictures become addresses that live only in this browser tab
async function readBankZip(buf){
  const fail=m=>({errs:[m],qs:[],secs:[]}), made=[];
  if(!('DecompressionStream' in window)) return fail('This browser is too old to read ZIP files. Use a current Chrome, Edge, Firefox or Safari.');
  try{
    const files=await unzip(buf), csvs=files.filter(f=>/\.csv$/i.test(f.name));
    if(csvs.length!==1) return fail(`The ZIP file must hold exactly one CSV file; this one holds ${csvs.length}.`);
    const text=new TextDecoder('utf-8').decode(await csvs[0].read()), pics={}, errs=[], low=text.toLowerCase();
    for(const f of files){ if(f===csvs[0]) continue; const base=f.name.split('/').pop().toLowerCase(), data=await f.read(), mime=picType(data);
      if(!low.includes(base)) continue; // files the CSV does not name are ignored, as on the Pi
      if(!mime){ errs.push(`The picture ${f.name} is not a PNG, JPEG, GIF or WebP image.`); continue; }
      if(data.length>2*1024*1024){ errs.push(`The picture ${f.name} is larger than 2 MB.`); continue; }
      const url=picUrl(new Blob([data],{type:mime})); made.push(url); pics[base]=url; }
    const res=checkBank(text,pics); res.errs=errs.concat(res.errs); res.urls=made; return res;
  }catch(err){ made.forEach(dropUrl); return fail(/ZIP/.test(err.message)?err.message:'The ZIP file is damaged.'); }
}
/* ---------- the uploaded bank is kept in this browser (IndexedDB), so reloading the page does not lose it ---------- */
const keep = {
  db(){ return new Promise((res,rej)=>{ const r=indexedDB.open('ee-mock-demo',1); r.onupgradeneeded=()=>r.result.createObjectStore('kv'); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); },
  async run(mode,fn){ const db=await this.db(); return new Promise((res,rej)=>{ const t=db.transaction('kv',mode), q=fn(t.objectStore('kv')); t.oncomplete=()=>{db.close();res(q.result);}; t.onabort=t.onerror=()=>{db.close();rej(t.error);}; }); },
  get(k){ return this.run('readonly',s=>s.get(k)); }, set(k,v){ return this.run('readwrite',s=>s.put(v,k)); }, del(k){ return this.run('readwrite',s=>s.delete(k)); }
};
let kept=null, keptBlobs={};  // kept = {name, saved} when the bank in use is stored in this browser
const picUrls=qs=>[...new Set(qs.flatMap(q=>[q.img,...(q.oi||[])]).filter(u=>typeof u==='string'&&u.startsWith('blob:')))];
async function keepBank(name){
  if(builtinBank) return false;
  try{
    // pictures are stored as plain bytes plus their type: some browsers (Safari) cannot always store a Blob
    const blobs={}, bytes={}; for(const u of picUrls(BANK)){ const b=keptBlobs[u]||await blobAt(u); blobs[u]=b; bytes[u]={type:b.type,data:await b.arrayBuffer()}; }
    const rec={v:1,name:name||(kept&&kept.name)||'uploaded file',saved:Date.now(),secs:ES,qs:BANK,bp:BP,blobs:bytes};
    await keep.set('bank',rec); keptBlobs=blobs; kept={name:rec.name,saved:rec.saved}; return true;
  }catch(_){ kept=null; return false; }
}
async function restoreBank(){
  let rec; try{ rec=await keep.get('bank'); }catch(_){ return false; }
  const okQ=q=>q&&Number.isInteger(q.s)&&[1,2,4].includes(q.p)&&typeof q.t==='string'&&Array.isArray(q.o)&&q.o.length===4&&[0,1,2,3].includes(q.a);
  if(!rec||rec.v!==1||!Array.isArray(rec.secs)||!rec.secs.length||!Array.isArray(rec.qs)||!rec.qs.length||!rec.qs.every(okQ)||rec.qs.some(q=>q.s<0||q.s>=rec.secs.length)) return false;
  const map={}, blobs={}; for(const [old,v] of Object.entries(rec.blobs||{})){ const b=v instanceof Blob?v:v&&v.data instanceof ArrayBuffer&&PIC_EXT[v.type]?new Blob([v.data],{type:v.type}):null; if(b){ const u=picUrl(b); map[old]=u; blobs[u]=b; } }
  const swap=u=>u&&u.startsWith('blob:')?(map[u]||''):u;
  bankUrls.forEach(dropUrl); bankUrls=Object.values(map); keptBlobs=blobs;
  BANK=rec.qs.map(q=>Object.assign({},q,q.img?{img:swap(q.img)}:{},q.oi?{oi:q.oi.map(swap)}:{})); ES=rec.secs.map(String); builtinBank=false;
  const full=defaultBP(false), bp=rec.bp;
  BP=Array.isArray(bp)&&bp.length===ES.length&&bp.every((r,s)=>Array.isArray(r)&&r.length===3&&r.every((n,k)=>Number.isInteger(n)&&n>=0&&n<=full[s][k]))&&bp.flat().some(n=>n>0)?bp:full;
  kept={name:String(rec.name||'uploaded file'),saved:+rec.saved||Date.now()}; return true;
}
async function forgetBank(){
  try{ await keep.del('bank'); }catch(_){}
  bankUrls.forEach(dropUrl); bankUrls=[]; keptBlobs={}; kept=null; builtinBank=true; ES=SECTIONS.slice(); initBank();
}
/* ---------- host: allowed students (only these IDs can sign in) ---------- */
let ALLOWED_TEXT='';
// one student per line: the ID, then optionally a comma, tab or space and the name; the same rules as the Raspberry Pi version
function checkAllowed(text){
  const list=new Map(), errs=[];
  text.split(/\r?\n/).map(l=>l.trim()).filter(l=>l&&!/^student_id\b/i.test(l)).forEach((l,k)=>{
    const m=l.match(/^"?([^",;\t ]+)"?\s*[,;\t ]?\s*(.*)$/)||[l,'',''], id=m[1], name=(m[2]||'').replace(/^"|"$/g,'').replace(/""/g,'"').trim();
    if(!/^\d{5,12}$/.test(id)) errs.push(`Line ${k+1}: the student ID must be 5 to 12 digits.`);
    else if(list.has(id)) errs.push(`Line ${k+1}: student ID ${id} appears twice.`);
    else if(name.length>80) errs.push(`Line ${k+1}: the name is too long.`);
    else list.set(id,name); });
  if(list.size>5000) errs.push('A list can hold at most 5000 students.');
  return {list,errs};
}
function openAllowed(){
  closeDrawer(true);
  const wrap=document.createElement('div'), n=ALLOWED.size; wrap.id='drawerWrap';
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Allowed students">
    <div class="dhead"><div><h2>Allowed students</h2><span class="muted">Optional. With a list, only the student IDs on it can sign in, and their names appear in the results.</span></div>
      <button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>
    <div class="tiers" style="flex:none;grid-template-columns:1fr"><div>Allowed<b>${n||'—'}</b>${n?'student IDs':'no list: any ID can sign in'}</div></div>
    <div><h3 class="h3">Type or paste the IDs</h3><p class="muted" style="margin:4px 0 8px;font-size:14px">One student per line: the ID, then optionally a comma and the name. You can copy a column straight from Excel, or choose a CSV file with the columns <code>student_id,name</code>.</p>
      <textarea id="allowText" class="rostertext" rows="9" spellcheck="false" placeholder="202100417, Sara Ahmed&#10;202100418, Omar Khalid&#10;202100419">${esc(ALLOWED_TEXT)}</textarea></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><button class="btn" id="allowSave">${ic('check')} Save the list</button>
      <label class="btn ghost" style="cursor:pointer">${ic('upload')} Choose a CSV file<input type="file" id="allowFile" accept=".csv,.txt,text/csv,text/plain" hidden></label>
      <button class="linkbtn" id="allowSample">${ic('bolt')} Fill in a sample list</button></div>
    <div id="allowOut" aria-live="polite"></div>
    ${n?`<button class="btn ghost" id="allowOff">${ic('x')} Remove the list (any ID can sign in)</button>`:''}
    <p class="muted" style="font-size:13px;margin:0">In this demo the list lasts until the page is reloaded. In the Raspberry Pi version it is saved with the session and checked by the server.</p></aside>`;
  document.body.appendChild(wrap);
  const ta=$('#allowText'); $('#dClose').focus();
  $('#dClose').onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  wrap.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();});
  const set=(list,text)=>{ ALLOWED=list; ALLOWED_TEXT=text; closeDrawer(); renderDash(); toast(`${ic('check')} ${list.size?`Allowed students saved: ${list.size}. Only these IDs can sign in.`:'List removed. Any ID can sign in.'}`); };
  $('#allowSave').onclick=()=>{ const r=checkAllowed(ta.value);
    if(r.errs.length){ $('#allowOut').innerHTML=`<div class="bankres"><span class="chip bad">${ic('x')} The list needs fixing. Nothing was changed.</span><ul class="errs">${r.errs.slice(0,8).map(e=>`<li>${esc(e)}</li>`).join('')}${r.errs.length>8?`<li>and ${r.errs.length-8} more</li>`:''}</ul></div>`; return; }
    set(r.list,[...r.list].map(([id,nm])=>id+(nm?', '+nm:'')).join('\n')); };
  $('#allowFile').onchange=e=>{ const f=e.target.files[0]; if(!f) return; if(f.size>1e6){ $('#allowOut').innerHTML=`<span class="chip bad">${ic('x')} The file is larger than 1 MB.</span>`; return; }
    const r=new FileReader(); r.onload=()=>{ ta.value=String(r.result).replace(/^\uFEFF/,'').split(/\r?\n/).filter(l=>l.trim()&&!/^\s*student_id\b/i.test(l)).join('\n'); toast('File read. Check the list, then save it.'); }; r.readAsText(f); };
  $('#allowSample').onclick=()=>{ ta.value='202100417, Sara Ahmed\n202100418, Omar Khalid\n202100419, Lina Hassan\n202100420'; ta.focus(); };
  const off=$('#allowOff'); if(off) off.onclick=()=>set(new Map(),'');
}
let pending=null;
function openBank(){
  closeDrawer(true); pending=null;
  const wrap=document.createElement('div'); wrap.id='drawerWrap';
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Question bank">
    <div class="dhead"><div><h2>Question bank</h2><span class="muted">Upload the questions before the exam starts. The bank locks once the first student signs in.</span></div>
      <button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>
    ${builtinBank?'':`<div class="keptnote" id="keptNote">${ic('lock')}<span><strong>In use: ${BANK.length} questions${kept?` from ${esc(kept.name)}`:''}.</strong> ${kept?`They are kept in this browser on this computer, so they are still here after the page is reloaded. Nothing is sent anywhere. On a shared computer, remove them when you finish.`:'This browser could not keep them, so they will be gone when the page is reloaded.'}</span><button class="btn ghost" id="forgetBank">Remove and use the starter questions</button></div>`}
    <a class="extlink" href="question-extractor/" target="_blank" rel="noopener">${ic('bolt')}<span><strong>Have the questions in Word or PDF papers?</strong> Open the question extractor. It reads the papers on your computer, lets you check each question, and downloads an "Exam app file" (ZIP) to upload in step 2.</span>${ic('arrow')}</a>
    <button class="linkbtn" id="toBuilder">${ic('copy')} No file yet? Write the questions on screen with the bank builder</button>
    <div><h3 class="h3">1. Prepare a CSV file</h3><p class="muted" style="margin:4px 0 8px;font-size:14px">One question per row, with these columns. Points must be 1, 2 or 4, and correct is A, B, C or D. Excel and Google Sheets can both save as CSV.</p>
      <pre class="code" id="tpl"></pre><button class="btn ghost" id="copyTpl">${ic('copy')} Copy the header row</button>
      <p class="muted" style="margin:12px 0 0;font-size:14px"><strong>Pictures are optional.</strong> To give a question a picture, add a column called <code>image</code> after <code>correct</code> and write the picture's file name in it, for example <code>fig1.png</code>. Then put the CSV and the pictures together in one ZIP file and upload the ZIP. PNG, JPEG, GIF and WebP pictures work, up to 2 MB each.</p></div>
    <div><h3 class="h3">2. Upload it</h3>
      <label class="drop" id="drop"><input type="file" id="bankFile" accept=".csv,.zip,text/csv,application/zip">${ic('upload')}<span><strong>Choose a CSV file, or a ZIP with pictures,</strong> or drop it here</span></label>
      <button class="linkbtn" id="useSample">${ic('bolt')} Try it with a sample file that has pictures</button>
      <a class="linkbtn" href="samples/sample-bank.zip" download>${ic('download')} Download the sample ZIP</a>
      <a class="linkbtn" href="samples/sample-questions-40.csv" download>${ic('download')} Download a 40-question sample CSV with formulas</a></div>
    <div id="bankOut" aria-live="polite"></div></aside>`;
  document.body.appendChild(wrap);
  $('#tpl').textContent=CSV_HEAD+'\nCircuits,2,"Question text",Option A,Option B,Option C,Option D,B';
  $('#dClose').focus();
  $('#dClose').onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  wrap.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();});
  $('#toBuilder').onclick=openBuilder;
  const fb=$('#forgetBank'); if(fb) fb.onclick=async()=>{ await forgetBank(); closeDrawer(); renderDash(); toast(`${ic('check')} The uploaded questions were removed from this browser. The starter questions are in use again.`); };
  $('#copyTpl').onclick=()=>navigator.clipboard.writeText(CSV_HEAD).then(()=>toast(`${ic('check')} Header row copied.`),()=>toast('Copy was blocked. Select the text above and copy it.'));
  const take=(name,text)=>showBank(name,checkBank(text));
  const bad=(n,m)=>showBank(n,{errs:[m],qs:[],secs:[]});
  const takeZip=async(name,buf)=>{ const o=$('#bankOut'); if(o) o.innerHTML='<p class="muted">Reading the ZIP file…</p>'; showBank(name,await readBankZip(buf)); };
  const read=f=>{ if(!f) return; const zip=/\.zip$/i.test(f.name);
    if(zip){ if(f.size>30*1024*1024) return bad(f.name,'The ZIP file is larger than 30 MB.'); f.arrayBuffer().then(b=>takeZip(f.name,b),()=>bad(f.name,'The file could not be read.')); return; }
    if(f.size>2e6) return bad(f.name,'The file is larger than 2 MB.');
    const r=new FileReader(); r.onload=()=>take(f.name,String(r.result)); r.readAsText(f); };
  $('#bankFile').onchange=e=>read(e.target.files[0]);
  const drop=$('#drop');
  ['dragover','dragenter'].forEach(n=>drop.addEventListener(n,e=>{e.preventDefault();drop.classList.add('over');}));
  ['dragleave','drop'].forEach(n=>drop.addEventListener(n,e=>{e.preventDefault();drop.classList.remove('over');}));
  drop.addEventListener('drop',e=>read(e.dataTransfer.files[0]));
  $('#useSample').onclick=()=>fetch('samples/sample-bank.zip').then(r=>{if(!r.ok) throw 0; return r.arrayBuffer();}).then(b=>takeZip('sample-bank.zip',b)).catch(()=>take('sample-questions.csv',CSV_SAMPLE));
}
function showBank(name,res){
  const out=$('#bankOut'); if(!out) return;
  const ok=!res.errs.length&&res.qs.length>0, total=res.qs.reduce((a,q)=>a+q.p,0);
  const rows=res.secs.map((s,i)=>{const q=res.qs.filter(x=>x.s===i),n=p=>q.filter(x=>x.p===p).length,pts=q.reduce((a,x)=>a+x.p,0);
    return `<tr><td>${esc(s)}</td><td>${n(1)}</td><td>${n(2)}</td><td>${n(4)}</td><td><b>${pts}</b></td><td><span class="mini"><i style="width:${total?pts/total*100:0}%"></i></span>${total?Math.round(pts/total*100):0}%</td></tr>`;}).join('');
  out.innerHTML=`<h3 class="h3">3. Check and confirm</h3>
    <div class="bankres"><span class="chip ${ok?'ok':'bad'}">${ic(ok?'check':'x')} ${ok?`${res.qs.length} questions read from ${esc(name)}`:`${esc(name)} needs fixing`}</span>
    ${ok&&res.pics?`<span class="chip neutral">${ic('eye')} ${res.pics} ${res.pics===1?'picture':'pictures'} on ${res.qs.filter(q=>q.img||q.oi).length} ${res.qs.filter(q=>q.img||q.oi).length===1?'question':'questions'}</span>`:''}
    ${ok&&res.practice?`<span class="chip neutral">${res.practice} practice-only ${res.practice===1?'question':'questions'} left out of the exam</span>`:''}
    ${ok&&res.pics?`<div class="picstrip">${[...new Set(res.qs.flatMap(q=>[q.img,...(q.oi||[])]).filter(Boolean))].slice(0,6).map(u=>`<img src="${esc(u)}" alt="Picture from the uploaded file">`).join('')}</div>`:''}
    ${res.errs.length?`<ul class="errs">${res.errs.slice(0,8).map(e=>`<li>${esc(e)}</li>`).join('')}${res.errs.length>8?`<li>and ${res.errs.length-8} more</li>`:''}</ul>`:''}
    ${res.qs.length?`<div class="tablewrap" style="padding:0"><table class="small"><thead><tr><th>Section</th><th>1 pt</th><th>2 pt</th><th>4 pt</th><th>Points</th><th>Share of exam</th></tr></thead><tbody>${rows}</tbody></table></div>`:''}
    ${ok?`<button class="btn" id="applyBank">${ic('check')} Use these ${res.qs.length} questions</button>`:''}</div>`;
  const ap=$('#applyBank'); if(ap) ap.onclick=()=>{ bankUrls.forEach(dropUrl); bankUrls=res.urls||[]; builtinBank=false; BANK=res.qs; ES=res.secs; BP=defaultBP(false); keptBlobs={}; kept=null; closeDrawer(); renderDash();
    keepBank(name).then(ok=>toast(`${ic('check')} Question bank updated: ${BANK.length} questions in ${ES.length} sections. ${ok?'It is kept in this browser, so a reload does not lose it.':'This browser could not keep it, so it will be gone after a reload.'} Set how many to use in Exam settings.`)); };
}

/* ---------- host: live monitoring, the same screen as the Raspberry Pi version, driven by pretend students ---------- */
const LIVE = {writing:['Writing','ok'], away:['Away from window','away'], stuck:['Stuck on a question','stuck'], disconnected:['Disconnected','off'], submitted:['Submitted','done']};
const ALERT = {left_window:'Left the exam window', returned:'Came back to the exam window', copy:'Tried to copy', submitted:'Submitted the exam', disconnected:'Lost the connection', reconnected:'Reconnected and carried on', stuck:'Has been on one question for over 4 minutes'};
let liveTick = null, liveFilter = 'all', sim = null;
const dur = s => s >= 3600 ? `${Math.floor(s/3600)}:${String(Math.floor(s%3600/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}` : `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
// 24 pretend students part-way through the exam that Exam settings describes; each step moves the clock on by 15 seconds
function newSim(){
  const r = rng(11), total = Math.max(5, BP.flat().reduce((a,c)=>a+c,0)), bounds = []; let run = 0;
  ES.forEach((_, s) => { run += BP[s].reduce((a,c)=>a+c,0); bounds.push(run); });
  const students = Array.from({length:24}, (_, k) => { const q = Math.max(1, Math.min(total, Math.round(total*(.15+r()*.45))));
    return {id:k+1, student_id:String(202100100+Math.floor(r()*900)+k*1000), question:q, answered:q-1, right:Math.round((q-1)*(.45+r()*.4)), on:Math.floor(r()*90), pace:45+r()*80, used:(q-1)*70+Math.floor(r()*300), st:'on', away:false, awayFor:0, left_window:0, stuckTold:false}; });
  const a = students[5], b = students[9], c = students[14];
  a.away = true; a.left_window = 1; b.st = 'off'; c.on = 275; c.pace = 900; c.stuckTold = true;
  const now = Math.floor(Date.now()/1000);
  return {r, total, bounds, students, now, alerts:[{at:now-4,student_id:c.student_id,type:'stuck'},{at:now-9,student_id:b.student_id,type:'disconnected'},{at:now-15,student_id:a.student_id,type:'left_window'}]};
}
function simStep(){
  const S = sim, r = S.r; S.now += 15;
  const tell = (x, type) => { S.alerts.unshift({at:S.now, student_id:x.student_id, type}); if(S.alerts.length > 40) S.alerts.pop(); };
  S.students.forEach(x => {
    if(x.st === 'done') return;
    x.used += 15;
    if(x.st === 'off'){ if(r() < .12){ x.st = 'on'; tell(x, 'reconnected'); } return; }
    if(x.away){ x.awayFor += 15; if(r() < .4){ x.away = false; x.awayFor = 0; tell(x, 'returned'); } return; }
    x.on += 15;
    if(x.on >= x.pace*(.5+r())){ x.answered = Math.min(S.total, x.answered+1); if(r() < .64) x.right++; x.on = 0; x.stuckTold = false;
      if(x.question >= S.total){ x.st = 'done'; tell(x, 'submitted'); return; } x.question++; }
    if(x.on > 240 && !x.stuckTold){ x.stuckTold = true; tell(x, 'stuck'); }
    const k = r();
    if(k < .025){ x.away = true; x.left_window++; tell(x, 'left_window'); }
    else if(k < .032) tell(x, 'copy');
    else if(k < .038){ x.st = 'off'; tell(x, 'disconnected'); }
  });
  if(S.students.every(x => x.st === 'done')) sim = newSim(); // everyone finished: start the pretend session again
}
function liveData(){
  const S = sim, stateOf = x => x.st === 'done' ? 'submitted' : x.st === 'off' ? 'disconnected' : x.away ? 'away' : x.on > 240 ? 'stuck' : 'writing';
  const students = S.students.map(x => ({id:x.id, student_id:x.student_id, state:stateOf(x), question:x.question, total:S.total, answered:x.answered, section:ES[Math.max(0, S.bounds.findIndex(b => x.question <= b))] || '',
    on_question_seconds:x.on, used_seconds:x.used, score_so_far:x.answered ? Math.round(x.right/x.answered*100) : null, left_window:x.left_window}));
  const counts = {writing:0, away:0, stuck:0, disconnected:0, submitted:0}; students.forEach(x => counts[x.state]++);
  return {students, counts, alerts:S.alerts};
}
function openLive(){
  if($('#liveWrap')) return;
  closeDrawer(true); if(!sim) sim = newSim();
  const w = document.createElement('div'); w.id = 'liveWrap'; w.setAttribute('role','region'); w.setAttribute('aria-label','Live monitoring');
  w.innerHTML = `<div class="live-top"><button class="btn ghost" id="liveBack">${ic('arrow','flip')} Back to dashboard</button><h1>Live monitoring</h1><span class="live"><i></i>Updating every 3 seconds</span><span class="sp"></span><span class="chip pts">Demo: pretend students, and the clock runs five times faster</span><span class="chip neutral">${ic('lock')} Read-only</span></div>
    <div class="live-kpis" id="liveKpis"></div>
    <div class="live-cols"><div><div class="live-bar"><div class="live-filters" id="liveFilters" role="group" aria-label="Show"></div></div><div class="live-grid" id="liveGrid"></div></div>
      <aside class="card live-feed"><h2>Alerts as they happen</h2><ol id="liveFeed" tabindex="0" aria-label="Alerts, newest first"></ol></aside></div>`;
  document.body.appendChild(w); document.body.classList.add('live-open');
  window.scrollTo(0,0); liveFit(); // the demo controls stay visible above it, so the theme can be changed while watching
  $('#liveBack', w).onclick = closeLive; $('#liveBack', w).focus();
  w.addEventListener('click', e => {
    const f = e.target.closest('[data-lf]'); if(f){ liveFilter = f.dataset.lf; paintLive(); const b = $(`[data-lf="${liveFilter}"]`, w); if(b) b.focus(); return; }
    const t = e.target.closest('[data-live]'); if(t) toast(`${ic('lock')} On the Raspberry Pi, this opens the student's read-only attempt, where the host can also give extra time or allow a new sign-in.`);
  });
  paintLive(); clearInterval(liveTick); liveTick = setInterval(() => { if(!$('#liveWrap')) return clearInterval(liveTick); if(document.hidden) return; simStep(); paintLive(); }, 3000);
  syncLink({show:'live'});
}
function liveFit(){ const w=$('#liveWrap'), b=$('.demobar'); if(w&&b) w.style.top=b.offsetHeight+'px'; }
window.addEventListener('resize',liveFit);
document.addEventListener('keydown', e => { if(e.key === 'Escape' && $('#liveWrap') && !$('#drawerWrap') && !$('#modalWrap')) closeLive(); });
function closeLive(){ const w = $('#liveWrap'); clearInterval(liveTick); if(w){ w.remove(); document.body.classList.remove('live-open'); const b = $('#liveBtn'); if(b) b.focus(); } syncLink({show:''}); }
function paintLive(){
  const w = $('#liveWrap'); if(!w || !sim) return;
  const d = liveData(), c = d.counts, all = d.students, active = all.filter(x => x.state !== 'submitted');
  const avg = active.length ? Math.round(active.reduce((a,x) => a+x.answered, 0)/active.length) : 0, total = all[0].total;
  $('#liveKpis').innerHTML = Object.keys(LIVE).map(k => `<div class="card lkpi s-${LIVE[k][1]}${c[k]?'':' zero'}"><span>${LIVE[k][0]}</span><b>${c[k]}</b></div>`).join('') + `<div class="card lkpi"><span>Average answered</span><b>${avg}<small> of ${total}</small></b></div>`;
  const need = x => ['away','stuck','disconnected'].includes(x.state);
  const filters = [['all','All students',all.length],['need','Needs attention',all.filter(need).length],['writing','Writing',c.writing],['submitted','Submitted',c.submitted]];
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.live : null;
  $('#liveFilters').innerHTML = filters.map(([k,l,n]) => `<button type="button" data-lf="${k}" aria-pressed="${liveFilter===k}">${l} <b>${n}</b></button>`).join('');
  const show = all.filter(x => liveFilter === 'all' || (liveFilter === 'need' ? need(x) : x.state === liveFilter));
  $('#liveGrid').innerHTML = show.map(x => { const L = LIVE[x.state], done = x.state === 'submitted';
    return `<button type="button" class="ltile s-${L[1]}" data-live="${x.id}">
      <span class="lrow"><span class="lsid">${esc(x.student_id)}</span><span class="ldot" title="${L[0]}"></span></span>
      <span class="lq">${done ? `Submitted · ${x.answered} of ${x.total} answered` : `<b>Question ${x.question} of ${x.total}</b> · ${esc(x.section)}`}</span>
      <span class="lbar"><i style="width:${x.total ? x.answered/x.total*100 : 0}%"></i></span>
      <span class="lstats"><span>${done ? 'Time used' : 'On this question'}<b>${dur(done ? x.used_seconds : x.on_question_seconds)}</b></span><span>Answered<b>${x.answered}</b></span><span>Score so far<b>${x.score_so_far == null ? '—' : x.score_so_far+'%'}</b></span></span>
      <span class="lchips">${done ? '' : `<span class="lchip s-${L[1]}"><i></i>${L[0]}</span>`}${x.left_window ? `<span class="lchip s-away plain">Left window ×${x.left_window}</span>` : ''}</span></button>`; }).join('')
    || '<p class="muted">No students match this filter.</p>';
  if(focused){ const b = $(`[data-live="${focused}"]`, w); if(b) b.focus({preventScroll:true}); }
  $('#liveFeed').innerHTML = d.alerts.map(a => `<li class="a-${a.type}"><time>${new Date(a.at*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time><span><b>${esc(a.student_id)}</b> ${ALERT[a.type]}</span></li>`).join('') || '<li class="muted">Nothing to report yet.</li>';
}

/* ---------- host: question bank builder (write questions on screen, then use them or download the file) ---------- */
const csvCell=v=>{ v=String(v==null?'':v); return /[",\r\n]/.test(v)||/^\s|\s$/.test(v)?'"'+v.replace(/"/g,'""')+'"':v; };
const PIC_EXT={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp'};
// turns the builder's list into the same CSV (and picture names) that an upload would hold, so one set of rules checks both
function draftToBank(list){
  const names=new Map(); const nameOf=u=>{ if(!u) return ''; if(!names.has(u.url)) names.set(u.url,`picture-${names.size+1}.${PIC_EXT[u.mime]||'png'}`); return names.get(u.url); };
  const optPics=list.some(q=>q.oi&&q.oi.some(Boolean)), anyPic=list.some(q=>q.img);
  const head=CSV_HEAD.split(',').concat(anyPic||optPics?['image']:[],optPics?OPT_PICS:[]);
  const rows=list.map(q=>[q.sec,q.p,q.t,...q.o,'ABCD'[q.a]].concat(anyPic||optPics?[nameOf(q.img)]:[],optPics?[0,1,2,3].map(i=>nameOf(q.oi&&q.oi[i])):[]));
  const pics={}; names.forEach((n,url)=>pics[n]=url);
  return {text:[head].concat(rows).map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n',pics,count:names.size};
}
const CRC_T=(()=>{ const t=new Uint32Array(256); for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; t[n]=c>>>0; } return t; })();
const crc32=u=>{ let c=0xFFFFFFFF; for(let i=0;i<u.length;i++) c=CRC_T[(c^u[i])&255]^(c>>>8); return (c^0xFFFFFFFF)>>>0; };
// a plain ZIP (files stored without compression), enough for a CSV and its pictures
function makeZip(files){
  const enc=new TextEncoder(), parts=[], central=[]; let off=0;
  const d=new Date(), time=(d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1), date=((d.getFullYear()-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate();
  for(const f of files){ const name=enc.encode(f.name), crc=crc32(f.data), h=new DataView(new ArrayBuffer(30));
    h.setUint32(0,0x04034b50,true); h.setUint16(4,20,true); h.setUint16(6,0x0800,true); h.setUint16(8,0,true); h.setUint16(10,time,true); h.setUint16(12,date,true);
    h.setUint32(14,crc,true); h.setUint32(18,f.data.length,true); h.setUint32(22,f.data.length,true); h.setUint16(26,name.length,true); h.setUint16(28,0,true);
    const c=new DataView(new ArrayBuffer(46)); c.setUint32(0,0x02014b50,true); c.setUint16(4,20,true); c.setUint16(6,20,true); c.setUint16(8,0x0800,true); c.setUint16(10,0,true); c.setUint16(12,time,true); c.setUint16(14,date,true);
    c.setUint32(16,crc,true); c.setUint32(20,f.data.length,true); c.setUint32(24,f.data.length,true); c.setUint16(28,name.length,true); c.setUint32(42,off,true);
    parts.push(h.buffer,name,f.data); central.push(c.buffer,name); off+=30+name.length+f.data.length; }
  const size=central.reduce((a,x)=>a+(x.byteLength||x.length),0), e=new DataView(new ArrayBuffer(22));
  e.setUint32(0,0x06054b50,true); e.setUint16(8,files.length,true); e.setUint16(10,files.length,true); e.setUint32(12,size,true); e.setUint32(16,off,true);
  return new Blob(parts.concat(central,[e.buffer]),{type:'application/zip'});
}
function saveFile(blob,name){ const a=document.createElement('a'), u=URL.createObjectURL(blob); a.href=u; a.download=name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(u),4000); }
let draft=null, draftFor=null, draftUrls=[];
function openBuilder(){
  closeDrawer(true);
  if(!draft||draftFor!==BANK){ draftFor=BANK; draft=BANK.map(q=>({sec:ES[q.s],p:q.p,t:q.t,o:q.o.slice(),a:q.a,img:q.img?{url:q.img,mime:''}:null,oi:q.oi?q.oi.map(u=>u?{url:u,mime:''}:null):null})); }
  let editing=-1, pic=null, keepOi=null;
  const wrap=document.createElement('div'); wrap.id='drawerWrap';
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer wide" role="dialog" aria-modal="true" aria-label="Question bank builder">
    <div class="dhead"><div><h2>Question bank builder</h2><span class="muted">Write the questions here instead of preparing a file. Use them in the demo straight away, or download the file to upload on the Raspberry Pi later.</span></div>
      <button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>
    <form class="bform" id="bForm" novalidate>
      <h3 class="h3" id="bTitle">Add a question</h3>
      <div class="brow"><label>Section<input id="bSec" list="bSecs" maxlength="60" autocomplete="off" placeholder="e.g. Circuits"><datalist id="bSecs"></datalist></label>
        <label>Points<select id="bPts"><option value="1">1 point</option><option value="2">2 points</option><option value="4">4 points</option></select></label></div>
      <label>Question<textarea id="bText" rows="3" maxlength="2000" placeholder="Type the question. Put a formula between dollar signs, for example $V = IR$."></textarea></label>
      <fieldset class="bopts"><legend>Answer options. Select the correct one.</legend>
        ${[0,1,2,3].map(i=>`<div class="bopt"><input type="radio" name="bCor" value="${i}" id="bCor${i}" aria-label="Option ${'ABCD'[i]} is the correct answer"><label for="bO${i}" class="letter">${'ABCD'[i]}</label><input id="bO${i}" maxlength="500" autocomplete="off" aria-label="Option ${'ABCD'[i]}" placeholder="Option ${'ABCD'[i]}"></div>`).join('')}</fieldset>
      <div class="bpic"><label class="linkbtn" for="bPic">${ic('upload')} Add a picture (optional)</label><input type="file" id="bPic" accept="image/png,image/jpeg,image/gif,image/webp" hidden><span id="bPicOut" class="muted"></span></div>
      <div class="bprev" aria-live="polite"><span class="muted" style="font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase">Preview</span><div id="bPrev"></div></div>
      <span class="bad-note" id="bErr" role="alert" hidden></span>
      <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn" type="submit" id="bSave">${ic('check')} Add question</button><button class="btn ghost" type="button" id="bCancel" hidden>Cancel the edit</button></div>
    </form>
    <div><h3 class="h3" id="bCount"></h3><div class="tablewrap" style="padding:0"><table class="small btable"><thead><tr><th>#</th><th>Section</th><th>Pts</th><th>Question</th><th>Answer</th><th></th></tr></thead><tbody id="bList"></tbody></table></div></div>
    <div class="bfoot"><button class="btn" id="bUse">${ic('check')} Use these questions in the demo</button><button class="btn ghost" id="bDown">${ic('download')} Download as a file</button><button class="btn ghost" id="bClear">Remove all</button></div>
  </aside>`;
  document.body.appendChild(wrap);
  const f=id=>$('#'+id,wrap), err=m=>{ const e=f('bErr'); e.textContent=m||''; e.hidden=!m; };
  const paintPic=()=>{ f('bPicOut').innerHTML=pic?`<img src="${esc(pic.url)}" alt="Picture for this question"> <button type="button" class="linkbtn" id="bPicDel">Remove the picture</button>`:'PNG, JPEG, GIF or WebP, up to 2 MB.'; const d=f('bPicDel'); if(d) d.onclick=()=>{pic=null;paintPic();preview();}; };
  const preview=()=>{ const cor=+((wrap.querySelector('input[name=bCor]:checked')||{}).value??-1);
    f('bPrev').innerHTML=`<p class="qtext" style="font-size:17px;margin:6px 0">${rich(f('bText').value)||'<span class="muted">Your question appears here.</span>'}</p>${pic?`<img class="qimg" src="${esc(pic.url)}" alt="Picture for this question">`:''}
      <div class="qm-opts">${[0,1,2,3].map(i=>`<div class="qm-opt${i===cor?' right':''}"><b>${'ABCD'[i]}</b><span class="qm-ot">${rich(f('bO'+i).value)}${i===cor?' <em>correct</em>':''}</span></div>`).join('')}</div>`; };
  const fill=q=>{ f('bSec').value=q?q.sec:f('bSec').value; f('bPts').value=q?q.p:f('bPts').value; f('bText').value=q?q.t:''; [0,1,2,3].forEach(i=>{f('bO'+i).value=q?q.o[i]:''; f('bCor'+i).checked=!!q&&q.a===i;});
    pic=q?q.img:null; keepOi=q?q.oi:null; f('bTitle').textContent=q?`Edit question ${editing+1}`:'Add a question'; f('bSave').innerHTML=`${ic('check')} ${q?'Save the changes':'Add question'}`; f('bCancel').hidden=!q; err(''); paintPic(); preview(); };
  const list=()=>{ const secs=[...new Set(draft.map(q=>q.sec))];
    f('bSecs').innerHTML=[...new Set(secs.concat(SECTIONS))].map(s=>`<option value="${esc(s)}">`).join('');
    f('bCount').textContent=draft.length?`${draft.length} ${draft.length===1?'question':'questions'} in ${secs.length} ${secs.length===1?'section':'sections'}, ${draft.reduce((a,q)=>a+q.p,0)} points`:'No questions yet';
    f('bList').innerHTML=draft.map((q,i)=>`<tr${i===editing?' class="on"':''}><td>${i+1}</td><td>${esc(q.sec)}</td><td>${q.p}</td><td class="qcell">${q.img||(q.oi&&q.oi.some(Boolean))?ic('eye')+' ':''}${esc(q.t.length>90?q.t.slice(0,90)+'…':q.t)}</td><td>${'ABCD'[q.a]}</td>
      <td class="bact"><button type="button" class="linkbtn" data-edit="${i}" aria-label="Edit question ${i+1}">Edit</button><button type="button" class="linkbtn" data-del="${i}" aria-label="Delete question ${i+1}">Delete</button></td></tr>`).join('')||'<tr><td colspan="6" class="muted">Add the first question with the form above.</td></tr>';
    [f('bUse'),f('bDown'),f('bClear')].forEach(b=>b.disabled=!draft.length); };
  wrap.addEventListener('input',e=>{ if(e.target.closest('#bForm')) preview(); }); wrap.addEventListener('change',e=>{ if(e.target.name==='bCor') preview(); });
  f('bPic').onchange=async e=>{ const file=e.target.files[0]; e.target.value=''; if(!file) return;
    if(file.size>2*1024*1024) return err('The picture is larger than 2 MB.');
    const mime=picType(new Uint8Array(await file.slice(0,16).arrayBuffer())); if(!mime) return err('The picture must be a PNG, JPEG, GIF or WebP image.');
    const url=picUrl(new Blob([await file.arrayBuffer()],{type:mime})); draftUrls.push(url); pic={url,mime}; err(''); paintPic(); preview(); };
  f('bForm').addEventListener('submit',e=>{ e.preventDefault();
    const cor=wrap.querySelector('input[name=bCor]:checked'), q={sec:f('bSec').value.trim(),p:+f('bPts').value,t:f('bText').value.trim(),o:[0,1,2,3].map(i=>f('bO'+i).value.trim()),a:cor?+cor.value:-1,img:pic,oi:keepOi};
    if(!q.sec) return err('Type the section this question belongs to.'), f('bSec').focus();
    if(!q.t) return err('Type the question.'), f('bText').focus();
    const empty=q.o.findIndex((x,i)=>!x&&!(q.oi&&q.oi[i])); if(empty>=0) return err(`Type option ${'ABCD'[empty]}. All four options are needed.`), f('bO'+empty).focus();
    if(q.a<0) return err('Select which option is the correct answer.');
    if(new Set(q.o.filter(Boolean).map(x=>x.toLowerCase())).size<q.o.filter(Boolean).length) return err('Two options have the same text.');
    if(draft.length>=2000&&editing<0) return err('A bank can hold at most 2000 questions.');
    if(editing>=0) draft[editing]=q; else draft.push(q);
    const was=editing; editing=-1; fill(null); list(); toast(`${ic('check')} ${was>=0?`Question ${was+1} saved.`:`Question ${draft.length} added.`}`); f('bText').focus(); });
  f('bCancel').onclick=()=>{ editing=-1; fill(null); list(); };
  f('bList').addEventListener('click',e=>{ const ed=e.target.closest('[data-edit]'), del=e.target.closest('[data-del]');
    if(ed){ editing=+ed.dataset.edit; fill(draft[editing]); list(); f('bForm').scrollIntoView({block:'start',behavior:reduce.matches?'auto':'smooth'}); f('bText').focus({preventScroll:true}); }
    if(del){ const i=+del.dataset.del; draft.splice(i,1); if(editing===i){editing=-1;fill(null);} else if(editing>i) editing--; list(); toast(`Question ${i+1} deleted.`); } });
  f('bClear').onclick=()=>{ if(f('bClear').dataset.sure){ draft=[]; editing=-1; fill(null); list(); delete f('bClear').dataset.sure; f('bClear').textContent='Remove all'; } else { f('bClear').dataset.sure='1'; f('bClear').textContent='Press again to remove all questions'; setTimeout(()=>{ const b=$('#bClear'); if(b){ delete b.dataset.sure; b.textContent='Remove all'; } },4000); } };
  f('bUse').onclick=()=>{ const b=draftToBank(draft), res=checkBank(b.text,b.pics);
    if(res.errs.length||!res.qs.length) return toast(esc(res.errs[0]||'Add at least one question.'));
    builtinBank=false; BANK=res.qs; ES=res.secs; BP=defaultBP(false); kept=null; draftFor=BANK; closeDrawer(); renderDash();
    keepBank('the bank builder').then(ok=>toast(`${ic('check')} ${BANK.length} questions from the builder are now the exam's bank. ${ok?'They are kept in this browser.':''} Set how many to use in Exam settings.`)); };
  f('bDown').onclick=async()=>{
    // pictures that came from an uploaded bank: find out their type, so the file names end correctly
    for(const u of draft.flatMap(q=>[q.img,...(q.oi||[])]).filter(x=>x&&!x.mime)){ try{ u.mime=(await blobAt(u.url)).type; }catch(_){} }
    const b=draftToBank(draft), res=checkBank(b.text,b.pics);
    if(res.errs.length) return toast(esc(res.errs[0]));
    const csv=new TextEncoder().encode('\uFEFF'+b.text);
    if(!b.count){ saveFile(new Blob([csv],{type:'text/csv'}),'question-bank.csv'); return toast(`${ic('download')} question-bank.csv downloaded. Upload it on the Question bank screen of the demo or the Raspberry Pi.`); }
    try{ const files=[{name:'question-bank.csv',data:csv}]; for(const [name,url] of Object.entries(b.pics)) files.push({name,data:new Uint8Array(await (await blobAt(url)).arrayBuffer())});
      saveFile(makeZip(files),'question-bank.zip'); toast(`${ic('download')} question-bank.zip downloaded, with the CSV and ${b.count} ${b.count===1?'picture':'pictures'}.`);
    }catch(_){ toast('A picture could not be read. Add it again and retry.'); } };
  $('#dClose').focus(); $('#dClose').onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  wrap.addEventListener('keydown',e=>{ if(e.key==='Escape') closeDrawer(); });
  fill(null); list();
}

/* ---------- exam settings: how many questions of each point level per section ---------- */
function openSettings(){
  closeDrawer(true);
  const wrap=document.createElement('div'); wrap.id='drawerWrap';
  const row=(n,s)=>`<tr><td>${esc(n)}</td>${[1,2,4].map((p,k)=>{const a=avail(s,p);return `<td><input class="num" type="number" min="0" max="${a}" value="${Math.min(BP[s][k],a)}" data-s="${s}" data-k="${k}" aria-label="${esc(n)}, ${p} point questions" ${a?'':'disabled'}><span class="muted"> of ${a}</span></td>`;}).join('')}<td data-share="${s}"></td></tr>`;
  wrap.innerHTML=`<div class="scrim"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Exam settings">
    <div class="dhead"><div><h2>Exam settings</h2><span class="muted">Choose how many 1, 2 and 4 point questions each section has. When the bank holds more than you ask for, every student gets a different random pick.</span></div>
      <button class="btn ghost" id="dClose" aria-label="Close">${ic('x')}</button></div>
    <div class="tablewrap" style="padding:0"><table class="small"><thead><tr><th>Section</th><th>1 pt</th><th>2 pt</th><th>4 pt</th><th>Share of exam</th></tr></thead><tbody>${ES.map(row).join('')}</tbody></table></div>
    <div class="tiers" id="setTotals"></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn" id="saveSet">${ic('check')} Save settings</button><button class="btn ghost" id="useAll">Use every question in the bank</button></div>
  </aside>`;
  document.body.appendChild(wrap);
  const read=()=>ES.map((_,s)=>[0,1,2].map(k=>{const e=$(`input[data-s="${s}"][data-k="${k}"]`,wrap);return Math.max(0,Math.min(+e.max,Math.floor(+e.value||0)));}));
  const paint=()=>{const b=read(),pts=b.map(r=>r[0]+2*r[1]+4*r[2]),tot=pts.reduce((a,c)=>a+c,0),nq=b.flat().reduce((a,c)=>a+c,0);
    ES.forEach((_,s)=>$(`[data-share="${s}"]`,wrap).innerHTML=`<span class="mini"><i style="width:${tot?pts[s]/tot*100:0}%"></i></span>${tot?Math.round(pts[s]/tot*100):0}%`);
    $('#setTotals').innerHTML=`<div>Questions<b>${nq}</b>per student</div><div>Total points<b>${tot}</b>per student</div><div>In the bank<b>${BANK.length}</b>questions</div>`;};
  wrap.addEventListener('input',paint); paint();
  $('#dClose').focus(); $('#dClose').onclick=()=>closeDrawer(); $('.scrim',wrap).onclick=()=>closeDrawer();
  wrap.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer();});
  $('#useAll').onclick=()=>{ES.forEach((_,s)=>[0,1,2].forEach(k=>{const e=$(`input[data-s="${s}"][data-k="${k}"]`,wrap);e.value=e.max;}));paint();};
  $('#saveSet').onclick=()=>{const b=read(); if(!b.flat().some(n=>n>0)){toast('Choose at least one question.');return;} BP=b; keepBank(); closeDrawer(); toast(`${ic('check')} Saved: ${b.flat().reduce((a,c)=>a+c,0)} questions per student, drawn at random from ${BANK.length}.`);};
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

/* ---------- guided tour: offered on the first visit, and from "Take the tour" in the demo controls at any time ---------- */
const TOUR = [
  {t:'Welcome to the demo', x:'This is a working preview of the Mock Exit Exam that runs on the department\'s Raspberry Pi. The students and scores here are made up, and nothing you do is sent anywhere. The tour takes about a minute.'},
  {el:'#themeChips', t:'Nine looks', x:'Pick any of the nine designs. The whole app changes at once, and the host chooses one for the real exam.', go:()=>{}},
  {el:'#logoChips', t:'A logo for the exam', x:'Try the logo options, or none. The chosen one sits beside the department name in the header.'},
  {el:'#vStudent', pad:'#vHost', t:'Two sides: student and host', x:'Student is what a student sees in the lab. Host is the department\'s screen, behind a password.', go:()=>{ if(state.view!=='student'||state.screen!=='login'){ state.preview=false; state.screen='login'; clearInterval(tick); setView('student'); } }},
  {el:'#sid', t:'Students sign in with their ID', x:'One question at a time, a timer, an on-screen calculator, and free movement back and forward until they submit. You can sit the sample exam yourself after the tour.', go:()=>{ if(state.view!=='student'||state.screen!=='login'){ state.screen='login'; setView('student'); } }},
  {el:'.kpis', t:'The host dashboard', x:'Average score, pass rate, the score spread and each section at a glance. Every student\'s attempt opens from the table below as a read-only record.', go:()=>{ state.hostIn=true; if(state.view!=='host') setView('host'); else render(); }},
  {el:'#bankBtn', pad:'#builderBtn', t:'The question bank', x:'Upload the questions as a CSV file, or a ZIP with pictures. No file yet? The bank builder lets you write questions on screen with a live preview, then download the file for the Raspberry Pi.'},
  {el:'#settingsBtn', t:'Exam settings', x:'Choose how many 1, 2 and 4 point questions each section has. When the bank holds more, the questions are picked at random.'},
  {el:'#previewBtn', t:'View as student', x:'Sit the exam exactly as a student would, without recording anything.'},
  {el:'#qualityBtn', t:'Question by question', x:'See how each question performed: who chose which option, with filters by section and by points, and flags for questions that may need a second look.'},
  {el:'#liveBtn', t:'Live monitoring', x:'Watch every student during the exam: who is writing, away from the window, stuck or disconnected, with alerts as they happen.'},
  {el:'#xlBtn', pad:'#dlBtn', t:'Results to keep', x:'Download a sample of what the department receives after a session: the Excel report with charts, and a ZIP with every attempt and metric.'},
  {t:'That is the tour', x:'Explore freely from here. "Copy link to this view" shares exactly what you are looking at, and "Take the tour" starts this again.'}
];
let tourAt = -1, tourBack = null;
function tourBox(){ const s = TOUR[tourAt], a = s.el && $(s.el), b = s.pad && $(s.pad); if(!a) return null;
  const r = a.getBoundingClientRect(), q = b ? b.getBoundingClientRect() : r;
  const x0 = Math.min(r.left, q.left) - 8, y0 = Math.min(r.top, q.top) - 8, x1 = Math.max(r.right, q.right) + 8, y1 = Math.max(r.bottom, q.bottom) + 8;
  return {left:Math.max(4, x0), top:Math.max(4, y0), width:Math.min(innerWidth - 4, x1) - Math.max(4, x0), height:Math.min(innerHeight - 4, y1) - Math.max(4, y0)}; }
function tourPlace(){
  const w = $('#tourWrap'); if(!w) return;
  const hole = $('.tour-hole', w), card = $('.tour-card', w), b = tourBox();
  if(!b){ hole.style.cssText = 'left:50%;top:50%;width:0;height:0'; card.style.left = Math.max(12, (innerWidth - card.offsetWidth)/2) + 'px'; card.style.top = Math.max(12, (innerHeight - card.offsetHeight)/2) + 'px'; return; }
  hole.style.cssText = `left:${b.left}px;top:${b.top}px;width:${b.width}px;height:${b.height}px`;
  const ch = card.offsetHeight, cw = card.offsetWidth, below = b.top + b.height + 14, above = b.top - ch - 14;
  if(below + ch > innerHeight - 12 && above < 12){ // a tall target: put the card beside it
    const right = b.left + b.width + 14, left = b.left - cw - 14, side = right + cw <= innerWidth - 12 ? right : left >= 12 ? left : null;
    if(side !== null){ card.style.left = side + 'px'; card.style.top = Math.max(12, Math.min(innerHeight - ch - 12, b.top + b.height/2 - ch/2)) + 'px'; return; } }
  const top = below + ch <= innerHeight - 12 ? below : above >= 12 ? above : Math.max(12, innerHeight - ch - 12);
  card.style.top = top + 'px'; card.style.left = Math.max(12, Math.min(innerWidth - cw - 12, b.left + b.width/2 - cw/2)) + 'px';
}
function tourShow(i){
  tourAt = i; const s = TOUR[i], w = $('#tourWrap'); if(!w) return;
  closeDrawer(true); if($('#liveWrap')) closeLive(); const m = $('#modalWrap'); if(m) m.remove();
  if(s.go) s.go(); else if(s.el && !$(s.el)){ state.hostIn = true; setView('host'); }
  const el = s.el && $(s.el); if(el) el.scrollIntoView({block:'center', behavior:'auto'}); else window.scrollTo(0, 0);
  $('.tour-card', w).innerHTML = `<span class="tour-n">${i ? `Step ${i} of ${TOUR.length - 1}` : 'Guided tour'}</span><h2 id="tourT">${esc(s.t)}</h2><p id="tourX">${esc(s.x)}</p>
    <div class="tour-btns">${i < TOUR.length - 1 ? `<button type="button" class="btn ghost" data-tour="end">${i ? 'End the tour' : 'Skip the tour'}</button>` : ''}<span class="sp"></span>${i ? `<button type="button" class="btn ghost" data-tour="back">${ic('arrow','flip')} Back</button>` : ''}<button type="button" class="btn" data-tour="next">${i === 0 ? 'Start the tour' : i === TOUR.length - 1 ? 'Finish' : 'Next'} ${i < TOUR.length - 1 ? ic('arrow','arrow') : ic('check')}</button></div>`;
  tourPlace(); requestAnimationFrame(tourPlace); $('[data-tour=next]', w).focus({preventScroll:true});
}
function startTour(){
  if($('#tourWrap')) return;
  if(state.view === 'student' && state.screen === 'exam' && !state.preview){ toast('Finish or leave the exam first, then take the tour.'); return; }
  tourBack = document.activeElement;
  const w = document.createElement('div'); w.id = 'tourWrap';
  w.innerHTML = `<div class="tour-block"></div><div class="tour-hole"></div><div class="tour-card card" role="dialog" aria-modal="true" aria-labelledby="tourT" aria-describedby="tourX"></div>`;
  document.body.appendChild(w);
  w.addEventListener('click', e => { const b = e.target.closest('[data-tour]'); if(!b) return;
    if(b.dataset.tour === 'end' || (b.dataset.tour === 'next' && tourAt === TOUR.length - 1)) return endTour();
    tourShow(tourAt + (b.dataset.tour === 'back' ? -1 : 1)); });
  w.addEventListener('keydown', e => {
    if(e.key === 'Escape'){ e.stopPropagation(); return endTour(); }
    if(e.key === 'ArrowRight' && tourAt < TOUR.length - 1){ e.preventDefault(); return tourShow(tourAt + 1); }
    if(e.key === 'ArrowLeft' && tourAt > 0){ e.preventDefault(); return tourShow(tourAt - 1); }
    if(e.key === 'Tab'){ const f = $$('button', w), first = f[0], last = f[f.length - 1]; // keep the keyboard inside the tour card
      if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); } else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); } } });
  tourShow(0);
}
function endTour(){ const w = $('#tourWrap'); if(!w) return; w.remove(); tourAt = -1; try{ localStorage.setItem('demoTourSeen', '1'); }catch(_){} const b = $('#tourBtn'); (b || tourBack || document.body).focus && (b || tourBack).focus(); }
window.addEventListener('resize', tourPlace); window.addEventListener('scroll', tourPlace, true);
$('#tourBtn').onclick = startTour;

/* ---------- boot (keeps the chosen theme and view across a page update) ---------- */
function initBank(){ // built-in bank = the seven starter questions plus the sample file, so the random draw has something to choose from
  const extra=checkBank(CSV_SAMPLE);
  BANK=QUESTIONS.concat(extra.qs.map(q=>({...q,s:SECTIONS.indexOf(extra.secs[q.s])})).filter(q=>q.s>=0));
  BP=defaultBP(true); EQ=BANK;
}
function start(d){ const ve=document.getElementById('ver'); if(ve) ve.textContent='Demo version '+VERSION; initBank(); const lp=linkParams();
  if(THEMES.some(t=>t.id===lp.theme)) state.theme=lp.theme; if(lp.view==='host'||lp.view==='student') state.view=lp.view;
  if(d&&d.theme) state.theme=d.theme; if(d&&d.view) state.view=d.view; applyTheme(state.theme); setView(state.view); linkReady=true; syncLink(); }
const hot=window.claude&&window.claude.hot;
if(hot&&hot.snapshot) hot.snapshot(()=>({theme:state.theme,view:state.view}));
if(hot&&hot.ready) hot.ready(start); else start({});
function offerTour(){ let seen = true; try{ seen = !!localStorage.getItem('demoTourSeen'); }catch(_){}
  if(seen || linkParams().show || document.documentElement.classList.contains('gate-locked')) return; startTour(); }
if(document.documentElement.classList.contains('gate-locked')) new MutationObserver((_, o) => { if(!document.documentElement.classList.contains('gate-locked')){ o.disconnect(); setTimeout(offerTour, 400); } }).observe(document.documentElement, {attributes:true, attributeFilter:['class']});
else setTimeout(offerTour, 600);
// bring back a bank uploaded earlier in this browser (never while someone is in the middle of the exam)
restoreBank().then(ok=>{ if(ok&&!(state.view==='student'&&state.screen!=='login')){ render(); toast(`${ic('check')} Using the ${BANK.length} questions uploaded earlier${kept?` from ${esc(kept.name)}`:''}. The host can remove them on the Question bank screen.`); } });
