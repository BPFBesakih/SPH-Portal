const routes={
 'leave-approval':'/app/#leaves?tab=approvals','permit-approval':'/app/#attendance?tab=permits',
 'purchase-approval':'/app/#pr-approvals','purchase-result':'/app/#pr-mine','purchase-assigned':'/app/#pr-queue',archive:'/app/#archives'
};
const results={APPROVED:'disetujui',REJECTED:'ditolak',CANCELLED:'dibatalkan',CANCELLATION_REJECTED:'tetap berlaku. Permintaan pembatalan ditolak'};
function title(item){
 switch(item.kind){
 case 'leave-approval':return item.state==='CANCELLATION_PENDING'?'Pembatalan cuti menunggu persetujuan Anda':'Pengajuan cuti menunggu persetujuan Anda';
 case 'leave-result':return 'Pengajuan cuti Anda '+(results[item.state]||'diperbarui');
 case 'permit-approval':return 'Pengajuan izin menunggu persetujuan Anda';
 case 'permit-result':return 'Pengajuan izin Anda '+(results[item.state]||'diperbarui');
 case 'purchase-approval':return 'Pengadaan menunggu persetujuan Anda';
 case 'purchase-assigned':return 'Anda ditunjuk sebagai PIC pengadaan';
 case 'purchase-result':return ({returned:'Pengadaan Anda dikembalikan untuk perbaikan',pending_requester_confirmation:'Harga pengadaan menunggu konfirmasi Anda',completed:'Pengadaan Anda selesai',rejected:'Pengadaan Anda ditolak',cancelled:'Pengadaan Anda dibatalkan'})[item.state]||'Pengadaan Anda diperbarui';
 case 'archive':return item.state==='HUMAS_DAILY_SUMMARY'?'Ringkasan harian E-Arsip tersedia':'Ada arsip yang dibagikan kepada Anda';
 default:return 'Pemberitahuan baru';
 }
}
const formatTime=new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Makassar',dateStyle:'medium',timeStyle:'short'});
export function updateBell(count){
 const badge=document.querySelector('#notification-badge');
 if(!badge)return;
 badge.hidden=!count;badge.textContent=count>99?'99+':String(count||0);
 badge.closest('button').setAttribute('aria-label',count?'Notifikasi, '+count+' belum dibaca':'Notifikasi');
}
export function createInbox({app,show,call,escape,openLeave,openPermit}){
 let filtered=false,open=null;
 async function screen(initial=false){
  if(initial)filtered=false;
  show('<section class="screen" data-inbox><h1>Notifikasi</h1><p role="status">Memuat notifikasi…</p></section>',true,null,'notifications');
  const root=app.querySelector('[data-inbox]');
  let items=[],next=null,data,registration,subscription,busy=false,turn=0,paged=false;
  const supported='serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
  function draw(message=''){
   if(!root.isConnected)return;
   const enabled=data.subscribed&&subscription&&supported&&Notification.permission==='granted';
   const pushLabel=enabled?'Matikan notifikasi HP':'Aktifkan notifikasi HP';
   const canEnable=supported&&registration&&data.public_key&&Notification.permission!=='denied';
   const hint=enabled?'Aktif di HP ini.':!supported?'Gunakan PWA yang mendukung notifikasi layar HP.':Notification.permission==='denied'?'Izin diblokir. Ubah izin notifikasi di pengaturan HP.':!data.public_key?'Pengiriman ke layar HP belum diaktifkan oleh pengelola.':'Tetap terima pemberitahuan saat aplikasi ditutup.';
   const rows=items.map(item=>{
    const link=routes[item.kind],label=title(item),when=formatTime.format(new Date(item.created_at))+' WITA';
    const content='<strong>'+escape(label)+'</strong><small>'+escape(when)+(item.read_at?'':' · Belum dibaca')+'</small>';
    return link?'<a class="notice-row" href="'+link+'" data-open="'+escape(item.id)+'">'+content+'</a>':'<button class="notice-row" data-open="'+escape(item.id)+'">'+content+'</button>';
   }).join('');
   root.innerHTML='<h1>Notifikasi</h1><div class="notice-controls"><button data-filter="all" aria-pressed="'+!filtered+'">Semua</button><button data-filter="unread" aria-pressed="'+filtered+'">Belum dibaca ('+data.unread+')</button></div>'+
    (data.unread&&items.length?'<button class="ghost" data-mark>Tandai semua dibaca</button>':'')+
    '<div class="card notice-list">'+(rows||'<p>'+(filtered?'Semua notifikasi sudah dibaca.':'Belum ada notifikasi untuk Anda.')+'</p>')+'</div>'+
    (next?'<button class="ghost" data-next>Muat lebih banyak</button>':'')+
    '<section class="card"><h2>Notifikasi di layar HP</h2><p>'+escape(hint)+'</p>'+
    (enabled||canEnable||data.subscribed?'<button class="ghost" data-push="'+(enabled||(!canEnable&&data.subscribed)?'off':'on')+'">'+(enabled||(!canEnable&&data.subscribed)?'Matikan notifikasi HP':pushLabel)+'</button>':'')+
    '</section><p role="status">'+escape(message)+'</p>';
  }
  async function load(before=null){
   const current=++turn,page=await call('notifications',{unread_only:filtered,before});
   if(!root.isConnected||current!==turn)return;
   data=page;next=page.next;items=before?[...items,...page.items]:page.items;paged=Boolean(before);
   updateBell(data.unread);draw();
  }
  async function toggle(on){
   if(!on){
    await call('push-unsubscribe',{});if(subscription)await subscription.unsubscribe();subscription=null;return;
   }
   if(Notification.permission!=='granted'&&await Notification.requestPermission()!=='granted')throw new Error('Izin belum diberikan. Lonceng tetap dapat digunakan.');
   const key=Uint8Array.from(atob(data.public_key.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
   if(subscription&&subscription.options.applicationServerKey&&new Uint8Array(subscription.options.applicationServerKey).join()!==key.join()){
    await subscription.unsubscribe();subscription=null;
   }
   subscription=subscription||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
   await call('push-subscribe',{endpoint:subscription.endpoint});
  }
  root.addEventListener('click',async event=>{
   const el=event.target.closest('button,a');if(!el)return;
   if(el.matches('a')&&(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey))return;
   event.preventDefault();if(busy)return;busy=true;el.setAttribute('aria-busy','true');
   try{
    if(el.hasAttribute('data-filter')){filtered=el.dataset.filter==='unread';await load();}
    else if(el.hasAttribute('data-next'))await load(next);
    else if(el.hasAttribute('data-mark')){await call('notifications-read',{id:items[0].id,through:true});await load();}
    else if(el.hasAttribute('data-push')){await toggle(el.dataset.push==='on');await load();}
    else if(el.hasAttribute('data-retry'))await screen();
    else if(el.hasAttribute('data-open')){
     const item=items.find(r=>r.id===el.dataset.open);
     if(!item.read_at){const result=await call('notifications-read',{id:item.id});if(!root.isConnected)return;updateBell(result.unread);}
     if(!root.isConnected)return;
     if(item.kind==='leave-result')await openLeave();
     else if(item.kind==='permit-result')await openPermit();
     else if(routes[item.kind])location.assign(routes[item.kind]);
     else await load();
    }
   }catch(error){if(root.isConnected&&data)draw(error.message||'Notifikasi belum berhasil diperbarui.');}
   finally{busy=false;el.removeAttribute('aria-busy');}
  });
  // Halaman tambahan yang sudah dibuka tidak dibuang; saat itu cukup angka loncengnya yang diperbarui.
  open={root,reload:async()=>{if(!data||busy||paged)return false;await load();return true;}};
  try{
   await load();
   if(root.isConnected&&supported){
    registration=await navigator.serviceWorker.getRegistration();
    if(registration?.active){subscription=await registration.pushManager.getSubscription();draw();}
    else navigator.serviceWorker.ready.then(async reg=>{if(root.isConnected){registration=reg;subscription=await reg.pushManager.getSubscription();draw();}}).catch(()=>{});
   }
  }catch(error){if(root.isConnected)root.innerHTML='<h1>Notifikasi</h1><p role="status">'+escape(error.message||'Notifikasi belum dapat dimuat.')+'</p><button class="ghost" data-retry>Coba lagi</button>';}
 }
 // Muat ulang daftar bila layar ini sedang terbuka. Bila false, pemanggil memperbarui loncengnya sendiri.
 screen.refresh=async()=>Boolean(open?.root.isConnected&&await open.reload());
 return screen;
}
