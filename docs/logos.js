/* Product logo options for the demo (A, C, D, E from the logo gallery).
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
       <path d="M44 60 L56 72 L78 46" fill="none" stroke="${O}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`}
  ];
  const slot = document.getElementById('productLogo');
  const chips = document.getElementById('logoChips');
  function applyLogo(id){
    const l = LOGOS.find(x => x.id === id) || LOGOS[1];
    slot.innerHTML = l.svg ? `<svg viewBox="0 0 120 120" role="img" aria-label="Mock Exit Exam logo">${l.svg}</svg>` : '';
    slot.hidden = !l.svg;
    chips.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.id === l.id));
    try { localStorage.setItem('demoLogo', l.id); } catch(e) {}
  }
  chips.innerHTML = LOGOS.map(l => `<button data-id="${l.id}" aria-pressed="false">${l.name}</button>`).join('');
  chips.addEventListener('click', e => { const b = e.target.closest('button'); if (b) applyLogo(b.dataset.id); });
  let saved = null;
  try { saved = localStorage.getItem('demoLogo'); } catch(e) {}
  applyLogo(saved || 'A');
})();
