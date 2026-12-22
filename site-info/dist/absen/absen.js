import {createGpsWindow,cameraFrameReady,startFrontCamera,loadDevice,saveDevice,forgetDevice,loadPending,savePending,clearPending,persistStorage,newKeys,publicKeyOf,request,signedRequest,replacementProof,serverNow,syncClock,uuid,FormError} from './absen-core.js';
import {createInbox,updateBell} from './absen-notifications.js';
import {showBirthdays} from './absen-birthday.js';

// Halaman absen BP Besakih. Alur harian dibuat sesingkat mungkin untuk pegawai yang
// belum terbiasa memakai HP: buka ikon → (pilih nama) → MASUK/PULANG → selfie.
// HP pribadi dipakai untuk absen sendiri dan untuk bawahan yang diizinkan server.
const app=document.querySelector('#app'),live=document.querySelector('#live');
const S={device:null,context:null,person:null,status:null,install:null,camera:null,attempt:null,timers:new Set()};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const witaTime=ms=>new Intl.DateTimeFormat('id-ID',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Makassar'}).format(new Date(ms));
const witaDay=ms=>new Intl.DateTimeFormat('id-ID',{weekday:'long',day:'numeric',month:'long',timeZone:'Asia/Makassar'}).format(new Date(ms));
const kindLabel={IN:'MASUK',OUT:'PULANG'};
const witaDateKey=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
// Sama dengan kode penolakan urutan di lib/attendance-form.mjs.
const orderRefusals=['ALREADY_CHECKED_IN','NOT_CHECKED_IN','ALREADY_CHECKED_OUT','CHECKOUT_EXPIRED'];
const isIos=/iPhone|iPad|iPod/.test(navigator.userAgent);
const needsCameraTap=isIos||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
function say(text){live.textContent='';setTimeout(()=>{live.textContent=text;},30);}
const backButton=document.querySelector('#back'),bottomNav=document.querySelector('#bottom-nav');
function show(html,focus=true,back=null,tab=null){
 if(bottomNav){
  bottomNav.hidden=!tab;
  document.body.classList.toggle('has-bottom-nav',Boolean(tab));
  for(const button of bottomNav.querySelectorAll('button')){
   if(button.dataset.tab===tab)button.setAttribute('aria-current','page');
   else button.removeAttribute('aria-current');
  }
 }
 backButton.hidden=!back;
 backButton.onclick=back?()=>Promise.resolve().then(back).catch(error=>failure(error,null)):null;
 clearTimers();app.innerHTML=html;if(focus)app.focus({preventScroll:true});window.scrollTo(0,0);}
function later(fn,ms){const id=setTimeout(()=>{S.timers.delete(id);fn();},ms);S.timers.add(id);return id;}
function clearTimers(){for(const id of S.timers)clearTimeout(id);S.timers.clear();}
function setLabel(text){document.querySelector('#device-label').textContent=text;}
setInterval(()=>{document.querySelector('#clock').textContent=witaTime(serverNow());},1000);
document.querySelector('#clock').textContent=witaTime(serverNow());
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();S.install=event;document.querySelectorAll('[data-install]').forEach(el=>{el.hidden=false;});});
if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});

/* ---------- Layar umum ---------- */
function message(title,text,{tone='',actions='',back=null}={}){
 show(`<section class="screen"><h1>${esc(title)}</h1>${text?`<div class="status ${tone}">${esc(text)}</div>`:''}${actions}</section>`,true,back);
}
function pasteBox(){
 return `<form class="card screen" data-paste><label class="field">Tempel tautan pendaftaran dari SDM<input type="url" name="link" inputmode="url" autocomplete="off" placeholder="https://bpbesakih.com/absen/#daftar=…" required></label><button class="primary wide" type="submit">Buka tautan</button></form>`;
}
function unregistered(note=''){
 setLabel('HP belum terdaftar');
 show(`<section class="screen">
  <h1>HP ini belum terdaftar untuk absen</h1>
  ${note?`<div class="status warn">${esc(note)}</div>`:''}
  <p class="lead">Minta SDM atau koordinator mengirim <strong>tautan pendaftaran</strong> lewat WhatsApp, lalu buka tautan itu di HP ini.</p>
  <p class="muted small">Pegawai yang tidak punya HP tidak perlu mendaftar. Minta atasan langsung Anda mengabsenkan dari HP-nya yang sudah terdaftar.</p>
  ${isIos?`<p class="muted small">Di iPhone: pasang ikon dulu (Bagikan → Tambahkan ke Layar Utama), buka dari ikon itu, lalu tempel tautan pendaftaran di bawah.</p>`:''}
  ${pasteBox()}
 </section>`);
}
function failure(error,retry){
 const text=error instanceof FormError?error.message:'Terjadi gangguan. Coba lagi.';
 message('Belum berhasil',text,{tone:'bad',back:home,actions:retry?'<button class="primary" data-action="retry">Coba lagi</button>':''});
 S.retry=retry||null;
}

/* ---------- Pendaftaran HP ---------- */
function readFragment(){
 const match=location.hash.match(/^#(daftar|sesi)=([a-f0-9]{64})$/);
 if(match)window.history.replaceState(null,'',location.pathname);
 return match?{kind:match[1],token:match[2]}:null;
}
async function registration(link){
 try{
  if(link.kind==='daftar'){
   const preview=await request('registration',{token:link.token});
   const who=preview.kind==='PERSONAL'?`HP pribadi milik <strong>${esc(preview.owner?.name)}</strong>${preview.owner?.position?`<br><span class="muted">${esc(preview.owner.position)}${preview.owner.unit?` · ${esc(preview.owner.unit)}`:''}</span>`:''}`:`HP bersama <strong>${esc(preview.label)}</strong>${preview.unit?.name?`<br><span class="muted">${esc(preview.unit.name)}</span>`:''}`;
   setLabel('Pendaftaran HP');
   show(`<section class="screen">
    <h1>Daftarkan HP ini untuk absen</h1>
    <div class="card"><p class="lead">HP ini akan didaftarkan sebagai:</p><p class="lead">${who}</p></div>
    ${replaceNote()}
    <button class="primary wide" data-action="register" data-token="${link.token}">Ya, daftarkan</button>
   </section>`,true,home);
   return;
  }
  const preview=await request('session',{token:link.token});
  S.session={token:link.token,preview};
  setLabel(`Sesi pendaftaran · ${preview.unit?.name||''}`);
  sessionPicker();
 }catch(error){
  if(error.status===404)unregistered(error.message);else failure(error,()=>registration(link));
 }
}
function replaceNote(){
 if(!S.device)return '';
 return `<div class="status warn">HP ini sudah terdaftar sebelumnya. Pendaftaran lama akan diganti dengan yang baru.</div>`;
}
function sessionList(query){
 const q=query.trim().toLowerCase(),people=S.session.preview.people.filter(p=>!q||p.name.toLowerCase().includes(q));
 return `<ul class="list">${people.map(p=>`<li><button data-action="session-person" data-id="${esc(p.id)}">${esc(p.name)}<small>${esc([p.position,p.unit].filter(Boolean).join(' · '))}</small></button></li>`).join('')||'<li class="muted">Nama tidak ditemukan di unit ini.</li>'}</ul>`;
}
function sessionPicker(){
 show(`<section class="screen">
  <h1>Pilih nama Anda</h1>
  <p class="muted">Sesi pendaftaran ${esc(S.session.preview.unit?.name||'')}. Pilih nama <strong>pemilik HP ini</strong>.</p>
  <label class="field">Cari nama<input type="search" data-session-search autocomplete="off"></label>
  <div data-session-list>${sessionList('')}</div>
 </section>`,false,home);
}
function sessionConfirm(person){
 show(`<section class="screen">
  <h1>Benar ini Anda?</h1>
  <div class="card person"><span class="name">${esc(person.name)}</span><span class="role">${esc([person.position,person.unit].filter(Boolean).join(' · '))}</span></div>
  ${replaceNote()}
  <button class="primary wide" data-action="session-register" data-id="${esc(person.id)}">Ya, ini HP saya</button>
 </section>`,true,sessionPicker);
}
async function register(action,body){
 show('<section class="screen center"><div class="spinner"></div><p class="lead">Mendaftarkan HP…</p></section>');
 // Kunci baru disimpan di HP SEBELUM dikirim. Bila balasan hilang (sinyal putus sesudah server
 // menyimpan), kiriman ulang memakai kunci yang sama dan server mengenali HP ini lagi.
 const employee=body.employee_id||null;
 let pending=await loadPending().catch(()=>null);
 if(!pending?.keys||pending.action!==action||pending.token!==body.token||pending.employee_id!==employee){
  pending={action,token:body.token,employee_id:employee,keys:await newKeys(),created_at:new Date().toISOString()};
  await savePending(pending);
 }
 const payload={...body,public_key:await publicKeyOf(pending.keys),client_info:navigator.userAgent.slice(0,200)};
 if(S.device?.keys&&S.device?.device_id)payload.replaces=await replacementProof(S.device,body.token);
 const result=await request(action,payload);
 S.device={device_id:result.device_id,keys:pending.keys,registered_at:new Date().toISOString()};
 await saveDevice(S.device);
 await clearPending().catch(()=>{});
 persistStorage();
 return result;
}
// Mendaftar lalu lanjut ke layar yang sesuai. Gangguan jaringan atau server menampilkan
// "Coba lagi" dengan kunci yang sama; tautan yang ditolak membuang kunci yang belum terpakai.
async function registerAndContinue(action,body,clockRetry=true){
 let result;
 try{result=await register(action,body);}
 catch(error){
  if(clockRetry&&error?.status===401&&error.details?.code==='CLOCK'&&error.details.server_time){syncClock(error.details.server_time);return registerAndContinue(action,body,false);}
  const retryable=!(error instanceof FormError)||error.status===0||error.status===429||error.status>=500;
  if(!retryable)await clearPending().catch(()=>{});
  failure(error,retryable?()=>registerAndContinue(action,body):null);
  return;
 }
 if(result.status==='ACTIVE'){installScreen();return;}
 if(result.status==='PENDING'){await waitApproval();return;}
 inactive(result.status);
}
// Pendaftaran sebelumnya terputus sebelum balasan diterima: lanjutkan dengan kunci yang sama.
async function resumeRegistration(pending){
 setLabel('Pendaftaran HP');
 await registerAndContinue(pending.action,{token:pending.token,...(pending.employee_id?{employee_id:pending.employee_id}:{})});
}
function installScreen(){
 const ready=standalone();
 show(`<section class="screen">
  <h1>HP berhasil didaftarkan</h1>
  <div class="status ok">HP ini sekarang bisa dipakai untuk absen.</div>
  ${ready?'':`<div class="card screen"><h2>Pasang ikon di layar utama</h2>
   ${isIos?`<ol class="steps"><li>Tekan tombol <strong>Bagikan</strong> di Safari.</li><li>Pilih <strong>Tambahkan ke Layar Utama</strong>.</li><li>Buka absen dari ikon <strong>Absen</strong>.</li></ol>`:`<button class="primary wide" data-action="install" data-install ${S.install?'':'hidden'}>Pasang ikon</button><ol class="steps"><li>Bila tombol di atas tidak muncul, buka menu <strong>⋮</strong> di Chrome.</li><li>Pilih <strong>Tambahkan ke layar utama</strong> atau <strong>Instal aplikasi</strong>.</li></ol>`}
  </div>`}
  <button class="${ready?'primary':'secondary'} wide" data-action="home">Mulai absen</button>
 </section>`);
}
async function waitApproval(){
 setLabel('Menunggu persetujuan');
 show(`<section class="screen center">
  <div class="spinner"></div>
  <h1>Menunggu persetujuan SDM</h1>
  <p class="lead">Tunjukkan nama Anda kepada petugas SDM. Halaman ini lanjut sendiri setelah disetujui.</p>
  <button class="ghost" data-action="forget">Batalkan pendaftaran di HP ini</button>
 </section>`);
 const poll=async()=>{
  try{
   const context=await signedRequest(S.device,'context',{people_format:'direct-reports'});
   if(context.device.status==='ACTIVE'){S.context=context;installScreen();return;}
   if(context.device.status!=='PENDING'){inactive(context.device.status);return;}
  }catch(error){if(error.status===401){unregistered('Pendaftaran HP ini tidak ditemukan. Minta tautan baru.');return;}}
  later(poll,5000);
 };
 later(poll,4000);
}
function inactive(status){
 setLabel('HP tidak aktif');
 message(status==='REJECTED'?'Pendaftaran HP ditolak':'HP ini tidak aktif untuk absen',status==='REJECTED'?'Pendaftaran tidak disetujui atau sesi sudah berakhir. Minta SDM mendaftarkan HP ini lagi.':'HP ini sudah dinonaktifkan atau pemiliknya tidak aktif. Minta SDM mendaftarkan HP ini lagi.',
  {tone:'warn',actions:`${pasteBox()}<button class="ghost" data-action="forget">Hapus pendaftaran lama dari HP ini</button>`});
}
// HP bersama tidak dipakai lagi. HP ini bisa didaftarkan ulang sebagai HP pribadi pemegangnya
// (misalnya koordinator) lewat tautan HP pribadi; pendaftaran lama otomatis diganti.
function retiredShared(d){
 S.person=null;
 setLabel(d?.label?`HP bersama · ${d.label}`:'HP bersama');
 message('HP bersama tidak dipakai lagi','Absen di HP pribadi Anda, atau minta atasan yang berwenang mengabsenkan dari HP pribadinya.',
  {tone:'warn',actions:`<p class="muted small">Bila HP ini dipegang koordinator, minta SDM membuat tautan HP pribadi atas nama koordinator itu, lalu buka tautannya di HP ini.</p>${pasteBox()}<button class="ghost" data-action="forget">Hapus pendaftaran lama dari HP ini</button>`});
}
function notAllowed(error){
 S.person=null;S.attempt=null;
 message('Tidak bisa absen untuk nama ini',error.message,{tone:'warn',back:home,actions:'<button class="primary wide" data-action="home">Kembali</button>'});
}

/* ---------- Beranda absen ---------- */
async function start(){
 S.device=await loadDevice().catch(()=>null);
 if(S.device?.device_id)persistStorage();
 const link=readFragment();
 if(link){await registration(link);return;}
 const pending=await loadPending().catch(()=>null);
 if(pending?.keys&&pending.token){
  if(Date.now()-Date.parse(pending.created_at)<8*86400000){await resumeRegistration(pending);return;}
  await clearPending().catch(()=>{});
 }
 await home();
}
async function home(){
 stopCapture();S.attempt=null;
 if(!S.device?.device_id){unregistered();return;}
 show('<section class="screen center"><div class="spinner"></div><p class="lead">Memuat…</p></section>',false);
 try{S.context=await signedRequest(S.device,'context',{people_format:'direct-reports',notification_count:true});}
 catch(error){if(error.status===401&&!error.details?.code){unregistered('Pendaftaran HP ini tidak dikenali lagi. Minta tautan baru kepada SDM.');return;}failure(error,home);return;}
 const d=S.context.device;
 if(d.status==='PENDING'){await waitApproval();return;}
 // Server lama masih menjawab HP bersama sebagai ACTIVE; layar yang sama tetap dipakai.
 if(d.retired||d.kind==='SHARED'){retiredShared(d);return;}
 if(d.status!=='ACTIVE'){inactive(d.status);return;}
 setLabel(d.label);
 if(S.person&&!choices().some(p=>p.id===S.person.id))S.person=null;
 if(!S.person&&d.owner)S.person=d.owner;
 if(!S.person){inactive('REVOKED');return;}
 updateBell(S.context.unread);
 if(await openRequestedInbox())return;
 await personHome();
}
// Grup "team" berisi bawahan yang boleh diabsenkan dari HP ini.
const team=()=>(S.context?.people||[]).filter(p=>p.group==='team');
const teamHeading=()=>S.context?.indirect_reports?'Bawahan langsung dan tidak langsung':'Bawahan langsung';
const teamAction=()=>S.context?.indirect_reports?'Absen untuk bawahan':'Absen untuk bawahan langsung';
const choices=()=>{const d=S.context?.device;return [...(d?.owner?[d.owner]:[]),...team()];};
async function personHome(refreshScreen=null,quiet=false){
 // Bila layar asalnya sudah diganti (misalnya pemberitahuan diketuk), balasan yang terlambat diabaikan.
 const d=S.context.device,from=refreshScreen||app.firstElementChild,replaced=()=>Boolean(from&&!from.isConnected);
 let status;
 try{status=await signedRequest(S.device,'person',{employee_id:S.person.id});}
 catch(error){
  if(replaced())return;
  const code=error.details?.code;
  if(error.status===404){S.person=null;await home();return;}
  if(error.status===403&&code==='NOT_DIRECT_SUPERVISOR'){notAllowed(error);return;}
  if(error.status===403&&code==='SHARED_RETIRED'){retiredShared(d);return;}
  // Muat ulang otomatis (aplikasi kembali aktif, tanggal berganti, batas pulang lewat) yang gagal
  // karena sinyal atau server sedang sibuk tidak menutup layar: status lama tetap tampil dengan
  // catatan. Layar galat penuh hanya untuk tombol Perbarui status dan galat lain.
  const transient=!(error instanceof FormError)||error.status===0||error.status===429||error.status>=500;
  if(quiet&&refreshScreen&&transient){staleStatus(refreshScreen,error);return;}
  failure(error,personHome);return;
 }
 if(replaced()||!refreshScreen&&await openRequestedInbox())return;
 S.status=status;
 const p=S.status.employee,suggested=S.status.suggested,open=S.status.open_since,today=S.status.state;
 // Jam hanya dikirim server untuk pemilik HP di HP-nya sendiri; bawahan yang diabsenkan atasan melihat keadaannya saja.
 const done=S.status.last_today?.kind==='OUT'?S.status.last_today:null;
 // Sejak 1 Des 2026 server mengirim `allowed`: MASUK sekali sehari, PULANG hanya sesudah MASUK
 // dan sekali saja. Tombol yang tidak boleh dinonaktifkan. Server lama tanpa `allowed`
 // tetap memakai tombol yang disarankan beserta konfirmasinya.
 // Batas absen pulang (9 jam sejak masuk; 16 jam bagi pemegang izin absen di luar area) dikirim
 // server: `checkout_hours` untuk semua, jam `checkout_until` hanya untuk pemilik HP sendiri.
 const allowed=S.status.allowed||null,hours=S.status.checkout_hours||16,until=S.status.checkout_until;
 const expired=Boolean(allowed)&&!allowed.OUT&&!S.status.checked_out&&(S.status.expired??today==='DONE');
 const since=open?`${witaDateKey(Date.parse(open))===witaDateKey(serverNow())?'':'kemarin '}pukul ${witaTime(Date.parse(open))}`:'';
 const deadline=until?` Absen pulang paling lambat pukul ${witaTime(Date.parse(until))}.`:allowed?` Absen pulang paling lambat ${hours} jam sejak absen masuk.`:' Sekarang absen pulang.';
 const statusText=open?`Sudah absen masuk ${since}.${deadline}`
  :today==='OPEN'?`Sudah absen masuk.${deadline}`
  :expired&&today==='NONE'?`Batas absen pulang (${hours} jam) untuk absen masuk sebelumnya sudah lewat. Minta atasan langsung mencatat jam pulangnya. Absen masuk hari ini tetap bisa.`
  :expired?`Sudah absen masuk hari ini, tetapi batas absen pulang (${hours} jam sejak absen masuk) sudah lewat. Minta atasan langsung mencatat jam pulang di portal.`
  :done?`Sudah absen pulang pukul ${witaTime(Date.parse(done.recorded_at))}. Absen hari ini selesai.`
  :today==='DONE'?'Sudah absen masuk dan pulang hari ini.':'Belum absen masuk hari ini.';
 const button=kind=>{
  if(!allowed)return `<button class="${suggested===kind?'suggested':'other'}" data-action="kind" data-kind="${kind}">${kindLabel[kind]}<small>${suggested===kind?'Disarankan':''}</small></button>`;
  const note=allowed[kind]?'':kind==='IN'||S.status.checked_out?'Sudah tercatat':expired?'Lewat batas':'Sesudah masuk';
  return `<button class="${allowed[kind]?'suggested':'other'}" data-action="kind" data-kind="${kind}"${allowed[kind]?'':' disabled'}>${kindLabel[kind]}<small>${note}</small></button>`;
 };
 const ownerHere=d.owner?.id===p.id,canPick=team().length>0;
 show(`<section class="screen" data-person-home>
  <p class="muted">${esc(witaDay(serverNow()))}</p>
  <div class="card person"><span class="muted small">${ownerHere?'Absen sebagai':teamAction()}</span><span class="name">${esc(p.name)}</span><span class="role">${esc([p.position,p.unit].filter(Boolean).join(' · '))}</span>
   ${canPick?`<button class="ghost" data-action="pick">${ownerHere?'Absen untuk bawahan':'Ganti nama'}</button>`:''}</div>
  <div class="status ${open||today==='OPEN'?'ok':expired?'warn':''}">${esc(statusText)}</div>
  ${S.context.points_ready?'':'<div class="status warn">Belum ada titik absen aktif. Hubungi Pengelola Absensi jika Anda perlu absen dari kantor.</div>'}
  <div class="big-actions">
   ${button('IN')}
   ${button('OUT')}
  </div>
  ${allowed&&!allowed.IN&&!allowed.OUT?'<p class="muted small center">Absen MASUK dan PULANG masing-masing hanya sekali sehari.</p>':''}
  <button class="ghost" data-action="refresh-person">Perbarui status</button>
  ${ownerHere?'<button class="ghost" data-action="history">Riwayat absen saya (30 hari)</button>':''}
  ${standalone()?'':`<button class="ghost" data-action="install" data-install ${S.install?'':'hidden'}>Pasang ikon di layar utama</button>`}
 </section>`,true,ownerHere?null:picker,ownerHere?'absensi':null);
 const clock=serverNow();
 const midnight=Date.parse(witaDateKey(clock+86400000)+'T00:00:00+08:00');
 const expiry=until?(Math.floor(Date.parse(until)/60000)+1)*60000:midnight;
 later(()=>{if(!document.hidden)refreshPersonHome({quiet:true});},Math.max(0,Math.min(midnight,expiry)-clock));
}
// `quiet`: dimuat ulang otomatis, bukan karena tombol Perbarui status ditekan.
function refreshPersonHome({quiet=false}={}){
 const screen=app.querySelector('[data-person-home]');
 if(!screen||screen.hasAttribute('aria-busy'))return;
 screen.setAttribute('aria-busy','true');
 screen.querySelector('[data-action="refresh-person"]').disabled=true;
 return personHome(screen,quiet);
}
function staleStatus(screen,error){
 screen.removeAttribute('aria-busy');
 screen.querySelector('[data-action="refresh-person"]').disabled=false;
 let note=screen.querySelector('[data-stale-status]');
 if(!note){
  note=document.createElement('div');
  note.className='status warn';note.setAttribute('data-stale-status','');note.setAttribute('role','status');
  screen.querySelector('.big-actions').before(note);
 }
 note.textContent=`Status belum bisa diperbarui. ${error instanceof FormError?error.message:'Terjadi gangguan. Coba lagi.'}`;
}
// Daftar nama dari `context` disaring langsung di HP.
function pickerLists(query){
 const q=query.trim().toLowerCase(),owner=S.context.device.owner;
 const section=(title,list)=>list.length?`<p class="group">${esc(title)}</p><ul class="list">${list.map(p=>`<li><button data-action="choose" data-id="${esc(p.id)}">${esc(p.name)}<small>${esc([p.position,p.unit].filter(Boolean).join(' · '))}</small></button></li>`).join('')}</ul>`:'';
 const match=p=>!q||p.name.toLowerCase().includes(q);
 const html=section('Saya',owner&&match(owner)?[owner]:[])+section(teamHeading(),team().filter(match));
 return html||'<p class="muted">Nama tidak ada di daftar bawahan Anda.</p>';
}
function picker(){
 show(`<section class="screen">
  <h1>Absen untuk siapa?</h1>
  <p class="muted small">Dari HP ini Anda bisa absen untuk diri sendiri dan ${S.context.indirect_reports?'seluruh bawahan dalam urusan Anda.':'bawahan langsung Anda.'}</p>
  ${team().length>6?'<label class="field">Cari nama<input type="search" data-search autocomplete="off" placeholder="Ketik nama"></label>':''}
  <div data-lists>${pickerLists('')}</div>
 </section>`,false,home);
}
function confirmPerson(person){
 show(`<section class="screen">
  <h1>${teamAction()}</h1>
  <div class="card person"><span class="name">${esc(person.name)}</span><span class="role">${esc([person.position,person.unit].filter(Boolean).join(' · '))}</span></div>
  <p class="lead">Benar? Pastikan orangnya sendiri yang berfoto.</p>
  <button class="primary wide" data-action="confirm-person" data-id="${esc(person.id)}">Ya, benar</button>
 </section>`,true,picker);
 S.candidate=person;
}
// Jam ditulis 08.00 seperti jam lain di halaman ini; 60 menit ke atas ditulis dalam jam dan menit.
const clockText=value=>String(value||'').replace(':','.');
function durationText(minutes){
 const hours=Math.floor(minutes/60),rest=minutes%60;
 return hours?`${hours} jam${rest?` ${rest} menit`:''}`:`${rest} menit`;
}
function timingText(timing){
 if(!timing)return '';
 return timing.late?`Terlambat ${durationText(timing.minutes)} dari jam masuk ${clockText(timing.start_time)} WITA`:'Tepat waktu';
}
function historyScreen(){
 const items=S.context.history||[];
 show(`<section class="screen"><h1>Riwayat absen saya</h1><p class="muted">30 hari terakhir dari HP ini dan HP lain.</p>
  <div class="history">${items.map(e=>`<div><span>${esc(new Intl.DateTimeFormat('id-ID',{weekday:'short',day:'numeric',month:'short',timeZone:'Asia/Makassar'}).format(new Date(e.recorded_at)))}</span><strong>${kindLabel[e.kind]} ${witaTime(Date.parse(e.recorded_at))}${e.timing?`<small>${esc(timingText(e.timing))}</small>`:''}</strong><span class="muted">${esc(e.point_name||'')}${e.within_point?'':' (di luar titik)'}</span></div>`).join('')||'<p class="muted">Belum ada absen.</p>'}</div>
  </section>`,true,home);
}

/* ---------- Pengajuan pegawai ---------- */
const leaveLabels={PENDING:'Menunggu persetujuan',APPROVED:'Disetujui',REJECTED:'Ditolak',CANCELLED:'Dibatalkan',CANCELLATION_PENDING:'Menunggu pembatalan'};
let leaveTypes=[];
async function cutiScreen(receipt=''){
 const owner=S.context.device.owner;
 show('<section class="screen center"><div class="spinner"></div><p class="lead">Memuat cuti…</p></section>',false);
 let data;
 try{data=await signedRequest(S.device,'leave-context',{});}
 catch(error){message('Cuti belum dapat dimuat',error instanceof FormError?error.message:'Periksa koneksi dan coba lagi.',{tone:'warn',back:home,actions:'<button class="primary" data-action="leave-retry">Coba lagi</button>'});return;}
 if(!receipt&&await openRequestedInbox())return;
 leaveTypes=data.leave_types;
 const today=data.today;
 show(`<section class="screen">
  <h1>Cuti</h1><div class="card person"><span class="muted small">Pemohon</span><span class="name">${esc(owner.name)}</span><span class="role">${esc([owner.position,owner.unit].filter(Boolean).join(' · '))}</span></div>
  <div class="card leave-balance"><span class="muted">Sisa cuti tahunan tersedia</span><strong>${esc(data.available_days)} hari</strong><span class="small muted">${esc(data.reserved_days)} hari ditahan untuk pengajuan yang menunggu persetujuan</span></div>
  ${receipt?`<div class="status ok" role="status">${esc(receipt)}</div>`:''}
  ${data.can_request?`<form class="card permit-form" data-leave>
   <h2>Ajukan cuti</h2>
   <label class="field"><span>Jenis cuti</span><select name="leave_type" required>${leaveTypes.map(t=>`<option value="${esc(t.code)}">${esc(t.name)}</option>`).join('')}</select></label>
   <p class="small muted" data-leave-policy>${esc(leaveTypes[0]?.note)}</p>
   <label class="field"><span>Tanggal mulai</span><input type="date" name="from" value="${esc(today)}" min="${esc(today)}" required></label>
   <label class="field"><span>Tanggal selesai</span><input type="date" name="to" value="${esc(today)}" min="${esc(today)}" required></label>
   <button type="button" class="secondary wide" data-action="leave-dates">Pilih tanggal</button>
   <div class="leave-dates" data-leave-dates></div>
   <label class="field"><span>Alasan cuti</span><textarea name="reason" rows="3" maxlength="2000" required placeholder="Tuliskan alasan cuti Anda"></textarea></label>
   <div class="small muted">Persetujuan: ${esc(data.approvers.join(' → '))}</div>
   <div data-leave-preview aria-live="polite"></div>
   <p class="status bad" data-leave-error role="alert" hidden></p>
   <button type="submit" class="primary wide" data-review>Periksa pengajuan</button>
   <button type="button" data-action="leave-send" class="primary wide" hidden>Kirim pengajuan</button>
  </form>`:`<div class="status warn">${data.eligible?esc(data.request_block_reason||'Data jenjang atasan belum lengkap. Hubungi pengelola Kontrol Cuti.'):'Status pegawai tidak memenuhi syarat pengajuan cuti.'}</div>`}
  <h2>Riwayat cuti saya</h2>
  <div class="permit-list">${data.items.map(item=>`<div class="card"><strong>${esc(leaveTypes.find(t=>t.code===item.leave_type)?.name||item.leave_type)}</strong><span>${esc(permitDate(item.dates[0]))}${item.dates.length>1?' – '+esc(permitDate(item.dates.at(-1))):''} · ${esc(item.day_count)} hari</span><span class="status ${permitTones[item.status]||'warn'}">${esc(leaveLabels[item.status]||item.status)}</span>${item.current_step?`<span class="small muted">Tahap ${esc(item.current_step)}/${esc(item.total_steps)} · ${esc(item.approver_name)}</span>`:''}<span>${esc(item.reason)}</span>${item.decision_note?`<span class="small muted">Catatan: ${esc(item.decision_note)}</span>`:''}${item.can_cancel?leaveCancelForm(item):''}</div>`).join('')||'<p class="muted">Belum ada pengajuan cuti.</p>'}</div>
  <button type="button" class="ghost" data-action="leave-retry">Perbarui status cuti</button>
 </section>`,true,null,'cuti');
 offerRequestedInbox();
}
function leaveCancelForm(item){
 const label=item.status==='PENDING'?'Batalkan pengajuan':'Ajukan pembatalan cuti';
 return `<details><summary>${label}</summary><form class="permit-form" data-leave-cancel data-id="${esc(item.id)}" data-version="${esc(item.row_version)}">
  <p class="small muted">${item.status==='PENDING'?'Pengajuan yang masih menunggu dibatalkan dan saldo yang ditahan dilepas.':'Pembatalan cuti yang sudah disetujui menunggu persetujuan atasan sesuai jenjang.'}</p>
  <label class="field"><span>Alasan pembatalan</span><textarea name="note" rows="2" maxlength="2000" required></textarea></label>
  <p class="status bad" data-leave-error role="alert" hidden></p><button class="secondary wide" type="submit">${label}</button>
 </form></details>`;
}
async function cancelLeave(form){
 if(!form.reportValidity())return;
 const payload={request_id:form.dataset.id,row_version:Number(form.dataset.version),note:form.elements.note.value.trim()};
 if(!payload.note){leaveError(form,'Isi alasan pembatalan.');return;}
 leaveError(form,'');leaveBusy(form,true);
 try{
  const result=await signedRequest(S.device,'leave-cancel',payload);
  await cutiScreen(result.status==='CANCELLED'?'Pengajuan cuti dibatalkan.':'Permintaan pembatalan terkirim. Menunggu persetujuan atasan.');
 }catch(error){leaveError(form,error instanceof FormError?error.message:'Pembatalan belum dapat dikonfirmasi. Perbarui status cuti sebelum mencoba lagi.');}
 finally{leaveBusy(form,false);}
}
function leaveError(form,text){const el=form.querySelector('[data-leave-error]');el.textContent=text||'';el.hidden=!text;}
function invalidateLeave(form,resetDates=false){
 if(resetDates)form.querySelector('[data-leave-dates]').replaceChildren();
 form.querySelector('[data-leave-preview]').replaceChildren();form.querySelector('[data-review]').hidden=false;form.querySelector('[data-action=leave-send]').hidden=true;
 delete form.dataset.planned;leaveError(form,'');
}
function showLeaveDates(form){
 invalidateLeave(form,true);
 const from=form.elements.from.value,to=form.elements.to.value,type=leaveTypes.find(t=>t.code===form.elements.leave_type.value);
 const start=Date.parse(from),end=Date.parse(to),n=(end-start)/86400000+1;
 if(!type||!Number.isInteger(n)||n<1||n>366||from<form.elements.from.min||to<form.elements.to.min){leaveError(form,'Pilih rentang tanggal yang sah (maksimal 366 hari).');return;}
 if(type.calendar_days&&n>type.max_days){leaveError(form,`Cuti ini maksimal ${type.entitlement}.`);return;}
 const dates=Array.from({length:n},(_,i)=>new Date(start+i*86400000).toISOString().slice(0,10));
 form.querySelector('[data-leave-dates]').innerHTML=`<p class="small muted">${type.calendar_days?'Seluruh hari kalender dalam rentang dipilih.':'Centang hanya hari kerja Anda, termasuk akhir pekan jika dijadwalkan bekerja.'}</p>${dates.map(d=>`<label class="leave-date"><input type="checkbox" name="leave_date" value="${esc(d)}" ${type.calendar_days?'checked disabled':''}><span>${esc(permitDate(d))}</span></label>`).join('')}`;
}
function leaveBusy(form,busy){
 form.querySelectorAll('input,textarea,select,button').forEach(el=>{if(busy){if(!el.disabled){el.disabled=true;el.dataset.leaveBusy='1';}}else if(el.dataset.leaveBusy){el.disabled=false;delete el.dataset.leaveBusy;}});
 bottomNav?.querySelectorAll('button').forEach(el=>el.disabled=busy);
}
async function reviewLeave(form){
 invalidateLeave(form);
 const payload={dates:[...form.querySelectorAll('[name=leave_date]:checked')].map(el=>el.value),leave_type:form.elements.leave_type.value,reason:form.elements.reason.value.trim()};
 if(!payload.dates.length||!payload.reason){leaveError(form,'Pilih tanggal cuti dan isi alasan.');return;}
 leaveBusy(form,true);
 try{
  const result=await signedRequest(S.device,'leave-preview',payload),type=leaveTypes.find(t=>t.code===payload.leave_type);
  const canonical=JSON.stringify(payload);if(form.dataset.payload!==canonical){form.dataset.payload=canonical;form.dataset.key=uuid();}
  form.dataset.planned=canonical;
  form.querySelector('[data-leave-preview]').innerHTML=`<div class="card"><strong>${esc(type.name)} · ${esc(result.day_count)} ${type.calendar_days?'hari kalender':'hari kerja'}</strong><p>${result.dates.map(d=>esc(permitDate(d))).join(', ')}</p><p class="small muted">${esc(result.approvers.join(' → '))}</p>${result.conflicts.length?`<p class="status warn">Ada cuti bersamaan di unit Anda: ${result.conflicts.map(d=>esc(permitDate(d))).join(', ')}. Pengajuan tetap diperbolehkan.</p>`:''}<p class="small muted">${type.deducts_balance?'Saldo ditahan dan baru dipotong setelah persetujuan terakhir.':'Cuti khusus tidak mengurangi saldo tahunan.'}</p></div>`;
  form.querySelector('[data-review]').hidden=true;form.querySelector('[data-action=leave-send]').hidden=false;
 }catch(error){leaveError(form,error instanceof FormError?error.message:'Pengajuan belum dapat diperiksa. Coba lagi.');}
 finally{leaveBusy(form,false);}
}
async function sendLeave(form){
 if(!form.dataset.planned||!form.reportValidity())return;
 leaveError(form,'');leaveBusy(form,true);
 try{const result=await signedRequest(S.device,'leave-submit',{...JSON.parse(form.dataset.planned),client_key:form.dataset.key});await cutiScreen(result.status==='PENDING'?'Pengajuan terkirim. Menunggu persetujuan atasan.':leaveLabels[result.status]||'Pengajuan telah tercatat.');}
 catch(error){leaveError(form,error instanceof FormError?error.message:'Pengiriman belum dapat dikonfirmasi. Coba lagi.');}
 finally{leaveBusy(form,false);}
}
const permitLabels={PENDING:'Menunggu persetujuan',APPROVED:'Disetujui',REJECTED:'Ditolak'};
const permitTones={PENDING:'warn',APPROVED:'ok',REJECTED:'bad'};
function permitDate(day){return new Intl.DateTimeFormat('id-ID',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Makassar'}).format(new Date(day+'T00:00:00+08:00'));}
async function permitScreen(receipt=''){
 const owner=S.context.device.owner;
 show('<section class="screen center"><div class="spinner"></div><p class="lead">Memuat izin…</p></section>',false);
 let items,earliest_date,latest_date;
 try{({items,earliest_date,latest_date}=await signedRequest(S.device,'permits',{}));}
 catch(error){message('Izin belum dapat dimuat',error instanceof FormError?error.message:'Periksa koneksi dan coba lagi.',{tone:'warn',back:home,actions:'<button class="primary" data-action="permit-retry">Coba lagi</button>'});return;}
 if(!receipt&&await openRequestedInbox())return;
 // Batas tanggal dikirim server (attendanceRules.permitPastDays), jadi HP tidak menyimpan aturannya sendiri.
 const today=witaDateKey(serverNow()),daysBack=Math.round((Date.parse(today)-Date.parse(earliest_date))/86400000);
 show(`<section class="screen">
  <h1>Izin</h1><div class="card person"><span class="muted small">Pemohon</span><span class="name">${esc(owner.name)}</span><span class="role">${esc([owner.position,owner.unit].filter(Boolean).join(' · '))}</span></div>
  ${receipt?`<div class="status ok" role="status">${esc(receipt)}</div>`:''}
  <form class="card permit-form" data-permit>
   <h2>Ajukan izin</h2>
   <label class="field"><span>Tanggal izin</span><input type="date" name="work_date" value="${today}" min="${esc(earliest_date)}" max="${esc(latest_date)}" required></label>
   <label class="field"><span>Alasan izin</span><textarea name="reason" rows="3" maxlength="500" required placeholder="Tuliskan alasan izin Anda"></textarea></label>
   <p class="small muted">Izin satu hari akan dikirim ke atasan langsung melalui portal.${daysBack>0?` Tanggalnya paling lama ${daysBack} hari ke belakang.`:''}</p>
   <p class="status bad" data-permit-error role="alert" hidden></p>
   <button type="submit" class="primary wide">Kirim pengajuan</button>
  </form>
  <h2>Riwayat izin saya</h2>
  <div class="permit-list">${items.map(item=>`<div class="card"><strong>${esc(permitDate(item.work_date))}</strong><span class="status ${permitTones[item.status]||''}">${esc(item.revoked_at?'Keterangan dicabut':permitLabels[item.status]||item.status)}</span><span>${esc(item.reason)}</span></div>`).join('')||'<p class="muted">Belum ada pengajuan izin.</p>'}</div>
  <button type="button" class="ghost" data-action="permit-retry">Perbarui status izin</button>
 </section>`,true,null,'izin');
 offerRequestedInbox();
}
async function submitPermit(form){
 const button=form.querySelector('button'),errorBox=form.querySelector('[data-permit-error]');
 if(button.disabled)return;
 const data=new FormData(form),payload={work_date:data.get('work_date'),reason:String(data.get('reason')).trim()};
 if(!payload.reason){errorBox.hidden=false;errorBox.textContent='Isi alasan izin.';return;}
 // Gangguan jaringan dapat terjadi setelah server menerima kiriman. Pakai kunci yang sama
 // selama tanggal dan alasan belum berubah.
 const canonical=JSON.stringify(payload);
 if(form.dataset.payload!==canonical){form.dataset.payload=canonical;form.dataset.key=uuid();}
 button.disabled=true;form.querySelectorAll('input,textarea').forEach(el=>el.disabled=true);errorBox.hidden=true;
 if(bottomNav)bottomNav.querySelectorAll('button').forEach(el=>el.disabled=true);
 try{
  const receipt=await signedRequest(S.device,'request-permit',{...payload,client_key:form.dataset.key});
  await permitScreen(receipt.status==='PENDING'?'Pengajuan terkirim. Menunggu keputusan atasan.':permitLabels[receipt.status]);
 }catch(error){
  errorBox.textContent=error instanceof FormError?error.message:'Pengiriman belum dapat dikonfirmasi. Coba lagi.';
  errorBox.hidden=false;button.disabled=false;form.querySelectorAll('input,textarea').forEach(el=>el.disabled=false);
 }finally{if(bottomNav)bottomNav.querySelectorAll('button').forEach(el=>el.disabled=false);}
}
const inbox=createInbox({app,show,call:(action,payload)=>signedRequest(S.device,action,payload),escape:esc,openLeave:cutiScreen,openPermit:permitScreen});
// Pemberitahuan yang diketuk langsung dibuka, kecuali layar sedang dimuat, absen sedang berjalan, atau
// ada isian yang belum dikirim. Yang tertunda (inboxRequested) dibuka begitu layar berikutnya siap.
let inboxRequested=location.hash==='#notifikasi';
async function openRequestedInbox(){
 if(!inboxRequested)return false;
 inboxRequested=false;window.history.replaceState(null,'',location.pathname);
 await openInbox();return true;
}
// Kembali ke pemilik HP supaya absen berikutnya tidak tercatat atas nama bawahan yang tadi dipilih.
function openInbox(){S.person=S.context.device.owner;return inbox(true);}
// Sesudah pengajuan terkirim, bukti kirimnya tampil dulu dan pemberitahuannya ditawarkan.
function offerRequestedInbox(){if(inboxRequested){inboxRequested=false;pushBar('Ada pemberitahuan baru.',true);}}
function pushBar(text,open=false){
 app.querySelector('[data-push-bar]')?.remove();
 const bar=document.createElement('div');bar.className='push-bar';bar.setAttribute('data-push-bar','');
 bar.innerHTML=`<div class="push-box"><span>${esc(text)}</span><div>${open?'<button type="button" class="ghost" data-action="push-open">Buka</button>':''}<button type="button" class="ghost" data-action="push-close">Tutup</button></div></div>`;
 app.querySelector('.screen')?.prepend(bar);say(text);
}
const formTouched=form=>[...form.querySelectorAll('input,textarea,select')].some(el=>el.type==='checkbox'||(el.tagName==='SELECT'?el.selectedIndex>0:el.value!==el.defaultValue));
async function pushTapped(){
 const recording=Boolean(S.camera||S.attempt);
 if(S.context?.device?.status!=='ACTIVE'||recording||app.querySelector('.spinner')){
  inboxRequested=true;
  if(recording)pushBar('Ada pemberitahuan baru. Akan terbuka sesudah absen selesai.');
  return;
 }
 if(app.querySelector('.success')){inboxRequested=true;await done();return;}
 const forms=[...app.querySelectorAll('[data-leave],[data-permit],[data-leave-cancel]')];
 if(forms.some(formTouched)){pushBar('Ada pemberitahuan baru. Isian yang belum dikirim akan hilang bila dibuka sekarang.',true);return;}
 await openInbox();
}
// Lonceng ikut diperbarui saat aplikasi dibuka lagi, status diperbarui, atau pemberitahuan masuk. Layar
// Notifikasi yang sedang terbuka memuat ulang daftarnya. Bila gagal, angka lama tetap tampil.
async function refreshBell(){
 if(S.context?.device?.status!=='ACTIVE')return;
 try{if(!await inbox.refresh())updateBell((await signedRequest(S.device,'notification-count',{})).unread);}catch{}
}
navigator.serviceWorker?.addEventListener('message',event=>{
 if(event.data?.type==='open-inbox')pushTapped().catch(error=>failure(error,home));
 else if(event.data?.type==='inbox-updated')refreshBell();
});
bottomNav?.addEventListener('click',async event=>{
 const button=event.target.closest('[data-tab]');
 // Tab yang sedang terbuka tidak dimuat ulang, kecuali Notifikasi supaya daftarnya bisa disegarkan.
 if(!button||button.disabled||button.getAttribute('aria-current')==='page'&&button.dataset.tab!=='notifications')return;
 try{
  if(button.dataset.tab==='absensi'){await home();return;}
  if(button.dataset.tab==='cuti'){await cutiScreen();return;}
  if(button.dataset.tab==='izin'){await permitScreen();return;}
  if(button.dataset.tab==='notifications'){inboxRequested=false;await inbox(true);}
 }catch(error){failure(error,home);}
});

/* ---------- Absen: kamera depan + lokasi ---------- */
function stopSelfie(camera){
 const session=camera.session;camera.session=null;
 session?.stop();
}
function stopCapture(){
 const c=S.camera;if(!c)return;
 stopSelfie(c);
 if(c.watch!=null)navigator.geolocation.clearWatch(c.watch);
 S.camera=null;
}
function chooseKind(kind){
 const open=S.status?.open_since,suggested=S.status?.suggested,allowed=S.status?.allowed;
 if(allowed){if(allowed[kind])capture(kind,false);return;}
 if(kind!==suggested){
  const text=kind==='OUT'?'Anda belum absen masuk. Tetap absen PULANG?':open?`Anda sudah absen masuk pukul ${witaTime(Date.parse(open))}. Tetap absen MASUK lagi?`:'Anda sudah absen masuk. Tetap absen MASUK lagi?';
  show(`<section class="screen"><h1>Yakin?</h1><div class="status warn">${esc(text)}</div>
   <button class="primary wide" data-action="kind-confirmed" data-kind="${kind}">Ya, absen ${kindLabel[kind]}</button>
   </section>`,true,home);
  return;
 }
 capture(kind,false);
}
async function capture(kind,confirmed){
 S.attempt={client_key:uuid(),kind,confirmed,employee:S.status.employee,photo:null,photoConfirmed:false};
 await locateAttempt();
}
const locationPayload=fix=>({latitude:fix.latitude,longitude:fix.longitude,accuracy:fix.accuracy,age_ms:Math.max(0,Date.now()-fix.at)});
const gpsLabel=fix=>fix?`Lokasi didapat · akurasi ±${Math.round(fix.accuracy)} m`:'Menunggu lokasi terbaru.';
async function locateAttempt(){
 stopCapture();
 const attempt=S.attempt;if(!attempt)return;
 if(!navigator.geolocation){message('Lokasi tidak tersedia','HP ini tidak mendukung lokasi untuk absen.',{tone:'bad',back:home});return;}
 show('<section class="screen center"><h1>Memeriksa lokasi</h1><div class="spinner"></div><p class="lead" data-location>Mencari lokasi HP.</p></section>',true,home);
 const camera={session:null,watch:null,gps:createGpsWindow(),denied:false};S.camera=camera;
 const deadline=Date.now()+20000;
 camera.watch=navigator.geolocation.watchPosition(position=>{
  if(S.camera!==camera)return;
  const at=Number.isFinite(position.timestamp)?Math.min(position.timestamp,Date.now()):Date.now();
  const fix=camera.gps.add({latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy:position.coords.accuracy,at});
  const label=app.querySelector('[data-location]');if(label)label.textContent=gpsLabel(fix);
 },error=>{if(error.code===1)camera.denied=true;},{enableHighAccuracy:true,maximumAge:0,timeout:20000});
 while(S.camera===camera&&!camera.denied&&((camera.gps.best()?.accuracy??Infinity)>100)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,200));
 if(S.camera!==camera)return;
 const fix=camera.gps.best();
 if(camera.denied||!fix){
  stopCapture();
  message('Lokasi belum didapat',camera.denied?'Izinkan akses lokasi untuk halaman absen, lalu coba lagi.':'Nyalakan Lokasi (GPS) di HP, lalu coba lagi.',{tone:'bad',back:home,actions:'<button class="primary wide" data-action="retry-location">Coba lagi</button>'});return;
 }
 // Kiriman ulang memakai selfie dan kunci kiriman yang sama agar balasan yang hilang bisa dipulihkan.
 if(attempt.photoConfirmed){await submit();return;}
 try{
  const result=await signedRequest(S.device,'check-location',{employee_id:attempt.employee.id,kind:attempt.kind,location:locationPayload(fix)});
  if(S.camera!==camera)return;
  if(result.allowed!==true)throw new FormError('Lokasi belum dapat dikonfirmasi. Coba lagi.',503);
 }catch(error){if(S.camera===camera)captureFailure(error);return;}
 await openSelfie(camera,attempt.kind);
}
function captureFailure(error){
 stopCapture();
 const code=error.details?.code;
 if(error.status===403&&code==='NOT_DIRECT_SUPERVISOR'){notAllowed(error);return;}
 if(error.status===403&&code==='SHARED_RETIRED'){S.attempt=null;retiredShared(S.context?.device);return;}
 // Urutan MASUK/PULANG ditolak server (misalnya sudah diabsenkan dari HP atasan saat layar ini terbuka).
 if(error.status===409&&orderRefusals.includes(code)){
  S.attempt=null;
  message('Absen tidak dicatat',error.message,{tone:'warn',back:home,actions:'<button class="primary wide" data-action="home">Lihat status terbaru</button>'});return;
 }
 if(error.status===403&&['OUTSIDE_FORBIDDEN','NO_ACTIVE_POINT'].includes(code)){
  // Di luar radius bisa karena GPS melenceng sesaat. Pegawai boleh mengecek lokasi lagi tanpa
  // mengulang dari awal; selfie yang sudah dikonfirmasi dikirim ulang dengan kunci yang sama.
  const again=code==='OUTSIDE_FORBIDDEN'&&S.attempt?S.attempt:null;
  if(!again)S.attempt=null;
  const hint=again?`<p class="muted small">Bila Anda sudah berada di area kantor, tunggu sebentar lalu tekan Cek lokasi lagi.${again.photoConfirmed?' Foto tadi dikirim ulang.':''}</p><button class="primary wide" data-action="retry-location">Cek lokasi lagi</button>`:'';
  message('Absen ditolak',error.message,{tone:'bad',back:home,actions:hint});return;
 }
 failure(error,error.status===0||error.status===503?locateAttempt:null);
}
async function openSelfie(camera,kind){
 stopSelfie(camera);
 show(`<section class="screen">
  <h1>Selfie untuk absen ${kindLabel[kind]}</h1>
  <div data-camera-start ${needsCameraTap?'':'hidden'}><button class="primary wide" data-action="start-camera">Nyalakan kamera</button></div>
  <div class="camera"><video playsinline webkit-playsinline muted autoplay></video><p class="hint" data-location>${gpsLabel(camera.gps.best())}</p></div>
  <button class="capture" data-action="shoot" aria-label="Ambil foto" disabled></button>
  <p class="center muted small" role="status" data-camera>${needsCameraTap?'Tekan Nyalakan kamera, lalu izinkan kamera jika diminta.':'Menyalakan kamera depan…'}</p>
 </section>`,true,home);
 // Di iPhone, minta kamera dari sentuhan langsung sesudah pemeriksaan lokasi. Android tetap otomatis.
 if(!needsCameraTap)await startSelfieCamera(camera);
}
function cameraFailureText(error){
 switch(error?.name){
  case 'NotAllowedError':case 'SecurityError':return 'Izin kamera belum diberikan. Izinkan Kamera untuk halaman absen di pengaturan Safari/browser, lalu coba lagi.';
  case 'CameraTimeoutError':return 'Kamera belum siap setelah 15 detik. Izinkan kamera jika diminta, atau tutup aplikasi lain yang memakai kamera, lalu coba lagi.';
  case 'NotFoundError':case 'FrontCameraError':return 'Kamera depan tidak ditemukan. Pastikan kamera selfie HP dapat digunakan.';
  case 'UnsupportedCameraError':return 'Kamera tidak tersedia di browser ini. Buka halaman absen melalui browser yang mendukung kamera.';
  default:return 'Kamera depan tidak dapat dinyalakan. Tutup aplikasi lain yang memakai kamera, lalu coba lagi.';
 }
}
function showCameraRetry(text){
 const cameraText=app.querySelector('[data-camera]'),retry=app.querySelector('[data-camera-start] button'),shoot=app.querySelector('[data-action=shoot]');
 if(!cameraText||!retry||!shoot)return;
 cameraText.textContent=text;shoot.disabled=true;
 retry.parentElement.hidden=false;retry.disabled=false;retry.dataset.action='start-camera';retry.textContent='Coba nyalakan kamera lagi';
}
async function startSelfieCamera(camera){
 if(!camera||S.camera!==camera||camera.session)return;
 const cameraText=app.querySelector('[data-camera]');
 const video=app.querySelector('video'),retry=app.querySelector('[data-camera-start] button');
 if(!cameraText||!video||!retry)return;
 retry.parentElement.hidden=true;retry.disabled=true;
 cameraText.textContent='Menyalakan kamera depan…';
 // getUserMedia dipanggil sebelum await pertama agar aktivasi dari tombol iOS tetap berlaku.
 const session=startFrontCamera(video,{simple:needsCameraTap,onPlaybackWait:()=>{
  if(S.camera!==camera||camera.session!==session||!video.isConnected)return;
  cameraText.textContent='Kamera sudah diizinkan, tetapi gambar belum tampil. Tekan Tampilkan kamera.';
  retry.parentElement.hidden=false;retry.disabled=false;retry.dataset.action='resume-camera';retry.textContent='Tampilkan kamera';
 }});camera.session=session;
 try{
  await session.ready;
  if(S.camera!==camera||camera.session!==session||!video.isConnected){session.stop();return;}
  if(document.hidden){stopSelfie(camera);showCameraRetry('Kamera dihentikan saat layar tidak aktif. Coba nyalakan lagi.');return;}
  retry.parentElement.hidden=true;retry.disabled=true;
  cameraText.textContent='Lihat ke kamera, lalu tekan tombol bulat.';
  app.querySelector('[data-action=shoot]').disabled=false;
 }catch(error){
  if(S.camera!==camera||camera.session!==session||!video.isConnected)return;
  stopSelfie(camera);
  showCameraRetry(cameraFailureText(error));
 }
}
async function shoot(){
 const camera=S.camera,attempt=S.attempt;
 const video=app.querySelector('video');
 if(!camera||!attempt)return;
 if(!cameraFrameReady(video)){
  stopSelfie(camera);showCameraRetry('Gambar kamera belum siap. Coba nyalakan lagi.');return;
 }
 const takenAt=Date.now();
 const scale=Math.min(1,640/Math.max(video.videoWidth,video.videoHeight)),canvas=document.createElement('canvas');
 canvas.width=Math.round(video.videoWidth*scale);canvas.height=Math.round(video.videoHeight*scale);
 canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
 let blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.7));
 if(blob&&blob.size>290*1024)blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.5));
 if(S.camera!==camera||S.attempt!==attempt)return;
 if(!blob){stopCapture();failure(new FormError('Foto belum bisa diambil. Coba lagi.'),()=>capture(attempt.kind,attempt.confirmed));return;}
 const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(r.error);r.readAsDataURL(blob);});
 if(S.camera!==camera||S.attempt!==attempt)return;
 stopSelfie(camera);
 attempt.photo={data,at:takenAt};
 show(`<section class="screen">
  <h1>Periksa foto absen ${kindLabel[attempt.kind]}</h1>
  <img class="selfie-preview" src="data:image/jpeg;base64,${data}" alt="Selfie yang akan dikirim">
  <button class="primary wide" data-action="submit-photo">Kirim absen</button>
  <button class="secondary wide" data-action="retake">Ambil ulang foto</button>
 </section>`,true,retake);
}
function retake(){
 const attempt=S.attempt,camera=S.camera;if(!attempt)return;
 attempt.photo=null;
 attempt.photoConfirmed=false;
 // Lokasi sudah didapat dan radius sudah dicek sebelum selfie pertama, dan GPS tetap berjalan.
 // Kamera langsung dibuka lagi tanpa mencari lokasi ulang; server tetap memeriksa lokasi saat
 // absen dicatat. Bila GPS sudah berhenti (misalnya sesudah gangguan), lokasi dicari dari awal.
 if(camera&&camera.watch!=null&&!camera.denied)return openSelfie(camera,attempt.kind);
 return locateAttempt();
}
async function submit(){
 const a=S.attempt,camera=S.camera;
 if(!a?.photo || !a.photoConfirmed)return;
 if(Date.now()-a.photo.at>4.5*60000){message('Selfie sudah lama','Ambil selfie lagi supaya absen bisa dikirim.',{tone:'warn',back:home,actions:'<button class="primary wide" data-action="retake">Ambil selfie lagi</button>'});return;}
 const fix=camera?.gps.best();
 if(!fix||camera.denied){await locateAttempt();return;}
 show(`<section class="screen center"><div class="spinner"></div><p class="lead">Mengirim absen ${kindLabel[a.kind]}…</p></section>`,false);
 const payload={client_key:a.client_key,employee_id:a.employee.id,kind:a.kind,confirmed_order:a.confirmed,
  location:locationPayload(fix),
  photo:{mime_type:'image/jpeg',data:a.photo.data,age_ms:Date.now()-a.photo.at}};
 try{
  const receipt=await signedRequest(S.device,'submit',payload);
  stopCapture();success(receipt);
 }catch(error){captureFailure(error);}
}
function success(receipt){
 S.attempt=null;
 const where=receipt.point_name?(receipt.within_point?`${receipt.point_name} (${receipt.distance_m} m)`:`Di luar titik · ${receipt.distance_m} m dari ${receipt.point_name}`):'';
 navigator.vibrate?.([120,60,120]);
 say(`${kindLabel[receipt.kind]} tercatat pukul ${witaTime(Date.parse(receipt.recorded_at))}`);
 show(`<section class="screen">
  <div class="success"><div class="kind">${kindLabel[receipt.kind]} TERCATAT</div><div class="time">${witaTime(Date.parse(receipt.recorded_at))}</div>
   <div class="who">${esc(receipt.employee.name)}</div>${where?`<div class="where">${esc(where)}</div>`:''}</div>
  ${receipt.timing?`<div class="status ${receipt.timing.late?'warn':'ok'}">${esc(timingText(receipt.timing))}</div>`:''}
  <button class="primary wide" data-action="done">Selesai</button>
  <div data-birthday></div>
 </section>`,true,done);
 later(done,8000);
 // Ucapan ulang tahun muncul di bawah tombol Selesai supaya tombolnya tidak bergeser. Bila ada,
 // layar bukti absen ditahan sedikit lebih lama.
 const slot=app.querySelector('[data-birthday]');
 showBirthdays(slot,(action,payload)=>signedRequest(S.device,action,payload)).then(shown=>{if(shown&&slot.isConnected){clearTimers();later(done,15000);}});
}
function done(){
 const d=S.context?.device;
 // Sesudah atasan mengabsenkan bawahannya, kembali ke pemilik HP supaya absen berikutnya
 // tidak tercatat atas nama yang salah.
 S.person=d?.owner||null;S.status=null;
 return home();
}

/* ---------- Tindakan ---------- */
app.addEventListener('click',async event=>{
 const el=event.target.closest('[data-action]');if(!el)return;
 const action=el.dataset.action;
 try{
  if(action==='home'){S.retry=null;await home();return;}
  if(action==='refresh-person'){refreshBell();await refreshPersonHome();return;}
  if(action==='retry'){const retry=S.retry;S.retry=null;if(retry)await retry();else await home();return;}
  if(action==='install'){if(S.install){S.install.prompt();await S.install.userChoice.catch(()=>{});S.install=null;el.hidden=true;}return;}
  if(action==='register'){el.disabled=true;await registerAndContinue('register',{token:el.dataset.token});return;}
  if(action==='session-person'){sessionConfirm(S.session.preview.people.find(p=>p.id===el.dataset.id));return;}
  if(action==='session-register'){el.disabled=true;await registerAndContinue('session-register',{token:S.session.token,employee_id:el.dataset.id});return;}
  if(action==='forget'){await forgetDevice();S.device=null;S.context=null;S.person=null;unregistered();return;}
  if(action==='pick'){picker();return;}
  if(action==='choose'){
   const person=choices().find(p=>p.id===el.dataset.id);if(!person)return;
   if(S.context.device.owner?.id===person.id){S.person=person;await personHome();return;}
   confirmPerson(person);return;
  }
  if(action==='confirm-person'){S.person=S.candidate;S.candidate=null;await personHome();return;}
  if(action==='history'){historyScreen();return;}
  if(action==='push-open'){await openInbox();return;}
  if(action==='push-close'){el.closest('[data-push-bar]').remove();return;}
  if(action==='leave-retry'){await cutiScreen();return;}
  if(action==='leave-dates'){showLeaveDates(el.closest('[data-leave]'));return;}
  if(action==='leave-send'){await sendLeave(el.closest('[data-leave]'));return;}
  if(action==='permit-retry'){await permitScreen();return;}
  if(action==='kind'){chooseKind(el.dataset.kind);return;}
  if(action==='kind-confirmed'){await capture(el.dataset.kind,true);return;}
  if(action==='start-camera'){await startSelfieCamera(S.camera);return;}
  if(action==='resume-camera'){S.camera?.session?.resume();return;}
  if(action==='shoot'){el.disabled=true;await shoot();return;}
  if(action==='submit-photo'){el.disabled=true;S.attempt.photoConfirmed=true;await submit();return;}
  if(action==='retake'){await retake();return;}
  if(action==='retry-location'){await locateAttempt();return;}
  if(action==='done'){done();return;}
 }catch(error){failure(error,null);}
});
app.addEventListener('input',event=>{
 const cuti=event.target.closest('[data-leave]');if(cuti){const range=['from','to','leave_type'].includes(event.target.name);invalidateLeave(cuti,range);if(event.target.name==='leave_type')cuti.querySelector('[data-leave-policy]').textContent=leaveTypes.find(t=>t.code===event.target.value)?.note||'';return;}
 if(event.target.matches('[data-session-search]')){app.querySelector('[data-session-list]').innerHTML=sessionList(event.target.value);return;}
 if(event.target.matches('[data-search]')){app.querySelector('[data-lists]').innerHTML=pickerLists(event.target.value);}
});
app.addEventListener('submit',async event=>{
 const permit=event.target.closest('[data-permit]');
 if(permit){event.preventDefault();await submitPermit(permit);return;}
 const cancelling=event.target.closest('[data-leave-cancel]');if(cancelling){event.preventDefault();await cancelLeave(cancelling);return;}
 const leave=event.target.closest('[data-leave]');if(leave){event.preventDefault();await reviewLeave(leave);return;}
 const form=event.target.closest('[data-paste]');if(!form)return;event.preventDefault();
 const text=form.querySelector('input').value.trim(),match=text.match(/#(daftar|sesi)=([a-f0-9]{64})/);
 if(!match){form.querySelector('input').setCustomValidity('Tautan tidak dikenali. Salin seluruh tautan dari WhatsApp.');form.reportValidity();form.querySelector('input').setCustomValidity('');return;}
 await registration({kind:match[1],token:match[2]});
});
window.addEventListener('hashchange',()=>{const link=readFragment();if(link)registration(link);});
document.addEventListener('visibilitychange',()=>{
 if(!document.hidden){refreshPersonHome({quiet:true});refreshBell();return;}
 if(S.camera?.session&&app.querySelector('video')?.srcObject&&!S.attempt?.photo){stopCapture();home();}
});
let captureInterrupted=false;
window.addEventListener('pagehide',()=>{captureInterrupted=Boolean(S.camera&&!S.attempt?.photo);stopCapture();});
window.addEventListener('pageshow',event=>{
 if(event.persisted){if(captureInterrupted)home();else{refreshPersonHome({quiet:true});refreshBell();}}
 captureInterrupted=false;
});
start().catch(error=>failure(error,()=>start()));
