/* Password screen for the demo. Only a salted PBKDF2-SHA-256 hash of the password is kept here, never the
   password itself. This is a courtesy gate: the demo files are still public in the repository. */
(function(){
  var SALT = '9231b34f314e11823ce9f39ba9dcbae6', HASH = '042f4d2b8ae3684024fb82ad77efb878d324e84e2667beca857497ef3c3f7c22', ROUNDS = 600000, KEY = 'ee-demo-unlocked';
  try{ if(sessionStorage.getItem(KEY) === HASH) return; }catch(_){}
  var root = document.documentElement;
  root.classList.add('gate-locked');
  var css = document.createElement('style');
  css.textContent = 'html.gate-locked body>*:not(#gate){display:none!important}html.gate-locked body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0C2A4D!important;font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif}' +
    '#gate{width:min(400px,calc(100% - 32px));background:#fff;color:#0C2A4D;border-radius:18px;padding:32px;box-shadow:0 24px 60px rgba(0,0,0,.35);display:flex;flex-direction:column;gap:14px;animation:gateIn .45s cubic-bezier(.2,.8,.2,1) both}' +
    '@keyframes gateIn{from{opacity:0;transform:translateY(14px)}}#gate .mark{width:52px;height:52px;border-radius:14px;background:#F26B1F;display:flex;align-items:center;justify-content:center}#gate .mark svg{width:26px;height:26px;stroke:#fff;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '#gate h1{margin:0;font-size:22px;line-height:1.2}#gate p{margin:0;font-size:14px;color:#4A5A70;line-height:1.45}#gate label{font-size:14px;font-weight:600;display:flex;flex-direction:column;gap:6px}' +
    '#gate input{font:inherit;font-size:17px;padding:13px 14px;border:1.5px solid #D5DCE6;border-radius:10px;background:#F3F5F9;color:inherit}#gate input:focus{outline:0;border-color:#F26B1F;box-shadow:0 0 0 4px rgba(242,107,31,.25)}' +
    '#gate button{font:inherit;font-weight:700;font-size:16px;min-height:48px;border:0;border-radius:10px;background:#0C2A4D;color:#fff;cursor:pointer}#gate button:disabled{opacity:.6;cursor:wait}#gate button:hover:not(:disabled){filter:brightness(1.2)}' +
    '#gate .err{color:#9B1C1C;font-size:14px;font-weight:600;min-height:20px}#gate.shake{animation:gateShake .4s}@keyframes gateShake{20%,60%{transform:translateX(-8px)}40%,80%{transform:translateX(8px)}}';
  document.head.appendChild(css);
  function hex(buf){ return Array.prototype.map.call(new Uint8Array(buf), function(b){ return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function bytes(h){ var a = new Uint8Array(h.length / 2); for(var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
  function derive(pw){
    return crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits'])
      .then(function(k){ return crypto.subtle.deriveBits({name:'PBKDF2', salt:bytes(SALT), iterations:ROUNDS, hash:'SHA-256'}, k, 256); }).then(hex);
  }
  function show(){
    var f = document.createElement('form'); f.id = 'gate'; f.noValidate = true;
    f.innerHTML = '<div class="mark"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg></div>' +
      '<h1>EE Mock Exit Exam demo</h1><p>This demo is private. Enter the password to continue.</p>' +
      '<label>Password<input id="gatePw" type="password" autocomplete="current-password" autofocus></label>' +
      '<div class="err" id="gateErr" role="alert"></div><button type="submit">Open the demo</button>';
    document.body.insertBefore(f, document.body.firstChild);
    var pw = f.querySelector('#gatePw'), err = f.querySelector('#gateErr'), btn = f.querySelector('button');
    pw.focus();
    f.addEventListener('submit', function(e){
      e.preventDefault();
      if(!pw.value) return;
      if(!(window.crypto && crypto.subtle)){ err.textContent = 'This browser cannot check the password. Please use a current browser over https.'; return; }
      btn.disabled = true; err.textContent = '';
      derive(pw.value).then(function(h){
        btn.disabled = false;
        if(h === HASH){ try{ sessionStorage.setItem(KEY, HASH); }catch(_){} f.remove(); root.classList.remove('gate-locked'); window.dispatchEvent(new Event('resize')); return; }
        err.textContent = 'That password is not correct.'; pw.value = ''; pw.focus();
        f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake');
      }).catch(function(){ btn.disabled = false; err.textContent = 'The password could not be checked. Please try again.'; });
    });
  }
  if(document.body) show(); else document.addEventListener('DOMContentLoaded', show);
})();
