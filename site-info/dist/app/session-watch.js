// Sesi portal berlaku mutlak sejak masuk (bawaan 8 jam). Modul ini:
// - memperingatkan 5 menit sebelum sesi berakhir, juga saat formulir dalam dialog sedang terbuka;
// - saat sesi berakhir, meminta password lagi lewat dialog tanpa menutup halaman atau isian.
// Sisa waktu selalu dari server (sessionExpiresIn, dalam detik), sehingga jam HP yang melenceng
// tidak membuat sesi dianggap habis lebih awal. Sebelum memperingatkan dan saat waktunya habis,
// sisa sesi dicek ulang ke server.
import {api,clearEndedSession,state} from './api.js';
import {esc,formDialog,formatTime,icon,toast} from './ui.js';

const WARN_MS=5*60000,TICK_MS=15000;
let endsAt=0,timer=0,warned=false,checking=false,box=null,observer=null,relogin=null;
let sessionLock=null,previousFocus=null;

export function watchSession(me){
  stopSessionWatch();
  const seconds=Number(me?.sessionExpiresIn);
  if(!Number.isFinite(seconds)||seconds<=0)return;
  endsAt=Date.now()+seconds*1000;
  timer=setInterval(check,TICK_MS);
  document.addEventListener('visibilitychange',check);
  check();
}

export function stopSessionWatch(){
  clearInterval(timer);timer=0;endsAt=0;warned=false;
  document.removeEventListener('visibilitychange',check);
  hideWarning();
}

async function check(){
  if(!endsAt||checking||!state.me)return;
  const left=endsAt-Date.now();
  if(left>WARN_MS||(warned&&left>0))return;
  checking=true;let me;
  // 401 sudah ditangani api.js (session-ended); galat jaringan dicoba lagi pada putaran berikutnya.
  try{me=await api('auth/me',{background:true});}catch{return;}finally{checking=false;}
  if(!endsAt||!state.me)return;
  // Akun lain masuk dari tab lain: muat ulang agar tidak bekerja dengan identitas yang tertukar.
  if(me.user?.id!==state.me.user?.id){location.reload();return;}
  if(me.csrfToken)state.me.csrfToken=me.csrfToken;
  const seconds=Number(me.sessionExpiresIn);
  if(!Number.isFinite(seconds)){stopSessionWatch();return;}
  endsAt=Date.now()+seconds*1000;
  if(seconds*1000>WARN_MS){warned=false;hideWarning();return;}
  if(!warned){warned=true;showWarning();}
}

function showWarning(){
  hideWarning();
  box=document.createElement('div');box.className='session-warning';box.setAttribute('role','alert');box.setAttribute('aria-label','Peringatan sesi');
  box.innerHTML=`${icon('clock')}<p><strong>Sesi berakhir pukul ${esc(formatTime(endsAt))}.</strong> Simpan pekerjaan Anda. Setelah itu cukup masukkan password lagi; isian yang masih terbuka tidak hilang.</p><div class="actions"><button type="button" class="button text" data-session-renew>Masuk ulang sekarang</button><button type="button" class="icon-button" data-session-dismiss aria-label="Tutup peringatan sesi">${icon('close')}</button></div>`;
  box.addEventListener('click',event=>{
    if(event.target.closest('[data-session-dismiss]'))hideWarning();
    else if(event.target.closest('[data-session-renew]')&&state.me)openRelogin(state.me.user,{ended:false});
  });
  // Diumumkan sekali; setelah itu tetap bisa ditemukan sebagai wilayah berlabel tanpa diulang saat berpindah.
  setTimeout(()=>box?.setAttribute('role','region'),2000);
  // Dialog modal membuat bagian lain halaman tidak bisa diklik, jadi peringatan ikut pindah ke
  // kepala dialog teratas yang sedang terbuka.
  observer=new MutationObserver(place);observer.observe(document.body,{attributes:true,attributeFilter:['open'],subtree:true});
  place();
}
function place(){
  if(!box)return;
  const top=[...document.querySelectorAll('dialog[open]')].pop();
  const host=top?.querySelector('.dialog-header')||document.body;
  if(box.parentElement!==host)host.append(box);
}
function hideWarning(){observer?.disconnect();observer=null;box?.remove();box=null;}

// Masuk langsung, bukan lewat api(): password salah saat memperpanjang sesi tidak boleh dianggap sesi berakhir.
async function signIn(username,password){
  const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({username,password})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message||data.error||'Masuk gagal. Coba lagi.');
}

function lockPage(){
  if(document.body.hasAttribute('data-session-locked'))return;
  previousFocus=document.activeElement;
  document.body.setAttribute('data-session-locked','');
  holdDialogs();
}

// Dialog yang sudah terbuka di bawah layar kunci (misalnya formulir) tidak boleh ikut tertutup oleh Esc
// atau tombol Kembali di HP. Dialog kunci yang dibuka tanpa klik pengguna bisa digabung browser dengan
// formulir di bawahnya, dan close request menembus dialog closedby="none" ke dialog berikutnya.
const holdCancel=event=>event.preventDefault();
function holdDialogs(){
  for(const d of document.querySelectorAll('dialog[open]:not([data-relogin],[data-session-lock])')){
    if(d.dataset.lockClosedby!==undefined)continue;
    d.dataset.lockClosedby=d.getAttribute('closedby')??'';
    d.setAttribute('closedby','none');
    d.addEventListener('cancel',holdCancel);
  }
}
function releaseDialogs(){
  for(const d of document.querySelectorAll('dialog[data-lock-closedby]')){
    const previous=d.dataset.lockClosedby;delete d.dataset.lockClosedby;
    if(previous)d.setAttribute('closedby',previous);else d.removeAttribute('closedby');
    d.removeEventListener('cancel',holdCancel);
  }
}

function showSessionLock(account,onLeave){
  if(sessionLock?.open)return;
  sessionLock?.remove();
  const el=document.createElement('dialog');
  el.dataset.sessionLock='';
  el.className='dialog';
  el.setAttribute('aria-labelledby','session-lock-title');
  el.setAttribute('closedby','none');
  el.innerHTML=`<header class="dialog-header"><h2 id="session-lock-title">Portal terkunci</h2></header><div class="dialog-body"><p>Sesi berakhir. Masuk kembali untuk melanjutkan pekerjaan Anda.</p><div class="form-actions"><button type="button" class="button outlined" data-session-leave>Keluar</button><button type="button" class="button primary" data-session-unlock autofocus>Masuk kembali</button></div></div>`;
  el.querySelector('[data-session-unlock]').addEventListener('click',()=>openRelogin(account,{onLeave}));
  el.querySelector('[data-session-leave]').addEventListener('click',()=>onLeave?.());
  el.addEventListener('cancel',event=>event.preventDefault());
  el.addEventListener('close',()=>{
    if(sessionLock===el&&!state.me&&!relogin?.open&&!el.open)el.showModal();
  });
  sessionLock=el;
  document.body.append(el);
  el.showModal();
}

export function clearSessionLock(){
  const el=sessionLock;
  sessionLock=null;previousFocus=null;
  el?.close();el?.remove();
  document.body.removeAttribute('data-session-locked');
  releaseDialogs();
  clearEndedSession();
}

/**
 * Dialog masuk ulang untuk akun yang sama. Halaman, dialog lain, dan isiannya tidak disentuh.
 * Ketika sesi habis, layar tetap terkunci meskipun browser menutup dialog password.
 */
export function openRelogin(account,{ended=true,onLeave}={}){
  hideWarning();
  if(ended)lockPage();
  if(relogin?.open){if(ended)lock(relogin,account,onLeave);return;}
  if(ended)showSessionLock(account,onLeave);
  const el=formDialog('Masuk ulang',`<p class="full relogin-note">${ended?'Sesi masuk sudah berakhir. ':'Masuk ulang sekarang agar sesi diperpanjang. '}Halaman dan isian yang sedang terbuka tidak hilang.</p><label class="field full"><span>Username</span><input name="username" autocomplete="username" readonly value="${esc(account.username)}"></label><label class="field full"><span>Password</span><input name="password" type="password" autocomplete="current-password" required maxlength="128"></label>`,async(data,form)=>{
    form.querySelector('[name=password]').value='';
    await signIn(data.username,data.password);
    const me=await api('auth/me');
    if(me.user?.id!==account.id||me.user?.must_change_password){el.dataset.left='true';location.reload();return;}
    const focus=previousFocus;
    if(el.dataset.ended)el.addEventListener('close',()=>focus?.focus(),{once:true});
    state.me=me;state.permissions=me.permissions;
    clearSessionLock();
    watchSession(me);
    // Formulir yang tadi gagal karena sesi habis: ganti pesannya dengan langkah berikutnya.
    for(const error of document.querySelectorAll('.form-error[data-session-ended]')){
      const label=error.closest('form')?.querySelector('[type=submit]')?.textContent.trim()||'Simpan';
      error.textContent=`Anda sudah masuk lagi. Tekan "${label}" sekali lagi.`;error.removeAttribute('data-session-ended');
    }
    toast(el.dataset.ended?'Anda sudah masuk lagi. Bila isian tadi belum tersimpan, tekan Simpan sekali lagi.':endsAt?`Sesi diperpanjang sampai pukul ${formatTime(endsAt)}.`:'Sesi diperpanjang.');
    document.dispatchEvent(new Event('session-restored'));
  },{submit:'Masuk'});
  el.dataset.relogin='true';relogin=el;
  el.addEventListener('close',()=>{
    if(relogin===el)relogin=null;
    // Batal memperpanjang: peringatan tampil lagi karena sesi tetap akan berakhir.
    if(state.me&&warned&&!box)showWarning();
  },{once:true});
  if(ended)lock(el,account,onLeave);
  el.querySelector('[name=password]').focus();
}
function lock(el,account,onLeave){
  if(el.dataset.ended)return;
  el.dataset.ended='true';
  el.querySelector('.dialog-header h2').textContent='Sesi berakhir';el.setAttribute('aria-label','Sesi berakhir');
  el.querySelector('.relogin-note').textContent='Sesi masuk sudah berakhir. Halaman dan isian yang sedang terbuka tidak hilang.';
  el.querySelector('.dialog-header [data-close]')?.remove();
  el.addEventListener('cancel',event=>event.preventDefault());
  el.addEventListener('close',()=>{
    if(!state.me&&!el.dataset.left&&document.body.hasAttribute('data-session-locked'))showSessionLock(account,onLeave);
  },{once:true});
  const leave=el.querySelector('.form-actions [data-close]');
  if(leave){leave.removeAttribute('data-close');leave.textContent='Keluar';leave.addEventListener('click',()=>{el.dataset.left='true';onLeave?.();});}
}
