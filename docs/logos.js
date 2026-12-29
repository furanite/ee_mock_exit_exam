/* Product logo options for the demo (A, C, D, E, G, H, O, R from the logo gallery).
   Demo only: picked from the "Logo" chips in the demo controls bar.
   Navy parts use currentColor (the header text colour), so each mark suits light and dark themes. */
(function(){
  const O = '#F26B1F';
  function arc(cx, cy, r, a0, a1){
    const p = a => [cx + r*Math.cos(a), cy + r*Math.sin(a)].map(v => v.toFixed(2));
    const [x0,y0] = p(a0), [x1,y1] = p(a1);
    return `M${x0} ${y0} A${r} ${r} 0 ${a1-a0 > Math.PI ? 1 : 0} 1 ${x1} ${y1}`;
  }
  function ring(){
    const w = [25,25,20,15,15], soft = [0,1,0,1,2], gap = .09;
    let a = -Math.PI/2, out = '';
    w.forEach((v,i) => {
      const d = v/100*Math.PI*2;
      const stroke = soft[i] === 2 ? O : 'currentColor';
      out += `<path d="${arc(60,60,46,a+gap/2,a+d-gap/2)}" fill="none" stroke="${stroke}" stroke-width="14"${soft[i] === 1 ? ' opacity=".45"' : ''}/>`;
      a += d;
    });
    return out + `<text x="60" y="71" text-anchor="middle" style="font-family:var(--display),sans-serif" font-weight="800" font-size="32" fill="currentColor" letter-spacing="-1">EE</text>`;
  }
  function segment(){
    const on = 'adefg'; let s = '';
    [26, 64].forEach(x => {
      const g = {a:[x+5,30,x+27,30], b:[x+32,35,x+32,55], c:[x+32,65,x+32,85], d:[x+5,90,x+27,90], e:[x,65,x,85], f:[x,35,x,55], g:[x+5,60,x+27,60]};
      Object.entries(g).forEach(([k,p]) => { s += `<line x1="${p[0]}" y1="${p[1]}" x2="${p[2]}" y2="${p[3]}" stroke="${O}" stroke-width="7" stroke-linecap="round" opacity="${on.includes(k) ? 1 : .16}"/>`; });
    });
    return `<rect x="6" y="14" width="108" height="92" rx="16" fill="#0C2A4D" stroke="currentColor" stroke-width="3"/>${s}<circle cx="104" cy="96" r="3" fill="${O}"/>`;
  }
  function chip(){
    let p = '';
    [42,54,66,78].forEach(v => { p += `<path d="M${v} 16 V30 M${v} 90 V104 M16 ${v} H30 M90 ${v} H104" stroke="currentColor" stroke-width="5" stroke-linecap="round"/>`; });
    return p + `<rect x="28" y="28" width="64" height="64" rx="10" fill="currentColor"/><circle cx="39" cy="39" r="3.5" fill="var(--hdr-bg)"/>
       <path d="M44 61 L55 72 L77 48" fill="none" stroke="${O}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  const LOGOS = [
    {id:'none', name:'No logo', svg:''},
    {id:'A', name:'A. Pulse check', svg:
      `<rect x="4" y="4" width="112" height="112" rx="28" fill="currentColor"/>
       <path d="M18 62 Q29 30 40 62 T62 62" fill="none" stroke="var(--hdr-bg)" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
       <path d="M62 62 L75 78 L102 42" fill="none" stroke="${O}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`},
    {id:'C', name:'C. Five-section ring', svg: ring()},
    {id:'D', name:'D. Graduation spark', svg:
      `<path d="M60 20 L110 42 L60 64 L10 42 Z" fill="currentColor"/>
       <path d="M30 52 V74 Q60 92 90 74 V52 L60 65 Z" fill="currentColor" opacity=".8"/>
       <path d="M60 42 L98 48 V60" fill="none" stroke="${O}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
       <path d="M101 58 L91 78 H101 L93 100 L111 72 H101 L107 58 Z" fill="${O}"/>
       <circle cx="60" cy="42" r="4.5" fill="${O}"/>`},
    {id:'E', name:'E. Logic gate pass', svg:
      `<path d="M8 44 H28 M8 76 H28" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>
       <path d="M28 24 H62 A36 36 0 0 1 62 96 H28 Z" fill="currentColor"/>
       <path d="M98 60 H112" stroke="${O}" stroke-width="7" stroke-linecap="round"/>
       <circle cx="112" cy="60" r="5" fill="${O}"/>
       <path d="M44 60 L56 72 L78 46" fill="none" stroke="${O}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`},
    {id:'G', name:'G. Monoline resistor', svg:
      `<circle cx="60" cy="60" r="52" fill="none" stroke="currentColor" stroke-width="4"/>
       <path d="M14 60 H32 L37 48 L44 72 L51 48 L58 72 L65 48 L70 60 H76" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
       <path d="M76 60 L84 70 L102 44" fill="none" stroke="${O}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`},
    {id:'H', name:'H. University seal', svg:
      `<circle cx="60" cy="60" r="56" fill="none" stroke="currentColor" stroke-width="3"/>
       <circle cx="60" cy="60" r="38" fill="currentColor"/>
       <path id="sealRim" d="M60 15 A45 45 0 1 1 59.9 15" fill="none"/>
       <text style="font-family:var(--display),sans-serif" font-weight="800" font-size="8.6" fill="currentColor"><textPath href="#sealRim" textLength="276" lengthAdjust="spacing">MOCK EXIT EXAM • ELECTRICAL ENGINEERING •</textPath></text>
       <path d="M65 34 L45 64 H58 L53 88 L76 55 H63 Z" fill="${O}"/>`},
    {id:'O', name:'O. Seven-segment EE', svg: segment()},
    {id:'R', name:'R. Microchip pass', svg: chip()}
  ];
  const slot = document.getElementById('productLogo');
  const chips = document.getElementById('logoChips');
  function applyLogo(id){
    const l = LOGOS.find(x => x.id === id) || LOGOS[1];
    slot.innerHTML = l.svg ? `<svg viewBox="0 0 120 120" role="img" aria-label="Mock Exit Exam logo">${l.svg}</svg>` : '';
    slot.hidden = !l.svg;
    chips.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.id === l.id));
    try { localStorage.setItem('demoLogo', l.id); } catch(e) {}
    if (ready && window.syncLink) window.syncLink({logo: l.id});
  }
  let ready = false;
  window.applyLogo = applyLogo;
  chips.innerHTML = LOGOS.map(l => `<button data-id="${l.id}" aria-pressed="false">${l.name}</button>`).join('');
  chips.addEventListener('click', e => { const b = e.target.closest('button'); if (b) applyLogo(b.dataset.id); });
  let saved = null;
  try { saved = localStorage.getItem('demoLogo'); } catch(e) {}
  const linked = window.linkParams ? window.linkParams().logo : null;
  applyLogo(LOGOS.some(l => l.id === linked) ? linked : saved || 'A');
  ready = true;
  const shown = chips.querySelector('button[aria-pressed=true]');
  if (window.syncLink && shown) window.syncLink({logo: shown.dataset.id});
})();
