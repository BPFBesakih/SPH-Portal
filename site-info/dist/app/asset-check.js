import {permitted,post,state} from './api.js';
import {esc,formatDate,formatTime,icon,number,toast} from './ui.js';
import {action,assetInspectionPill,col,display,heading,holderKey,inspectionChoices,inspectionEvent,inspectionPill,link,pill,read,section,table,textarea,today} from './asset-ui.js';
import {bindLocationField,holderField,holderValue,locationField,locationMatch,locationOptions,locationValue,openCamera} from './asset-fields.js';

// Cek Cepat untuk reinventarisasi: ruangan dipilih sekali, lalu setiap barang dipindai dan disimpan di satu layar.
// Aset BP dan Pemda dicari sekaligus karena keduanya ada di ruangan yang sama.
const roomKey='sph-portal.asset-check-room';
const savedRoom=()=>{try{return localStorage.getItem(roomKey)||'';}catch{return '';}};
const saveRoom=value=>{try{value?localStorage.setItem(roomKey,value):localStorage.removeItem(roomKey);}catch{/* Penyimpanan peramban bisa ditutup; ruangan tetap terisi selama halaman terbuka. */}};
// Barang yang baru dicek pada sesi ini, hanya untuk ditampilkan. Catatan resminya ada di History.
let recent={user:null,rows:[]};
const mine=()=>{const user=state.me?.user?.id||null;if(recent.user!==user)recent={user,rows:[]};return recent.rows;};
const listPrefix=asset=>asset.ownership==='PEMDA'?'pemda':'asset';
const owner=asset=>`<span class="badge neutral">${asset.ownership==='PEMDA'?'Aset Pemda':'Aset BP'}</span>`;

export async function checkPage(ctx) {
  ctx.masters=await read('assets/masters');
  const room=ctx.masters.locations.find(l=>l.id===savedRoom());
  return `<div class="asset-check">${heading('Cek Cepat','Pilih ruangan sekali, lalu pindai barang satu per satu. Aset BP dan Pemda bisa dicek bergantian.')}
    <form class="card asset-check-room" data-check-room>${locationField('Lokasi sekarang','room',ctx.masters.locations,room?.name)}<p class="form-note">Dipakai untuk setiap barang sampai diganti. Bila dikosongkan, lokasi mengikuti catatan tiap barang.</p></form>
    <form class="card asset-check-scan" data-check-scan><label class="field"><span>Kode / barcode aset</span><input name="code" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Kode aset atau isi QR" maxlength="2048" required></label>
      <div class="actions"><button type="button" class="button primary" data-check-camera>${icon('camera')} Kamera</button><button class="button outlined" type="submit">${icon('search')} Cari</button>${permitted('assets.events.read')?link('Hilang Barcode','asset-barcode-reports',{},'tag'):''}</div></form>
    <div data-check-result tabindex="-1" aria-live="polite"></div><div data-check-recent>${recentTable()}</div></div>`;
}
function recentTable() {
  const rows=mine();
  return rows.length?section('Baru dicek · '+number(rows.length)+' barang',table([col('Jam','time'),col('Asset Code','code',r=>`<code>${esc(r.code)}</code>`),col('Nama','name'),
    col('Hasil','result',r=>inspectionPill(r.result,r.result==='Hilang')),col('Lokasi','location'),col('Pengguna','holder'),col('Keputusan','decision')],rows.slice(0,10))):'';
}
function card(ctx,asset) {
  const fact=(label,value)=>`<div data-scan-summary><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
  const checkedToday=asset.last_checked_on===today();
  const head=`<div class="asset-status">${owner(asset)} ${pill(asset.status)} ${assetInspectionPill(asset)}${checkedToday?' <span class="badge positive">Sudah dicek hari ini</span>':''}</div>
    <dl class="asset-facts">${fact('Asset Code',`<code>${esc(asset.code)}</code>`)}${fact('Tercatat di',display(asset.location_name))}${fact('Pengguna',display(asset.employee_name))}${fact('Terakhir dicek',esc(formatDate(asset.last_checked_on)))}</dl>`;
  const detail=link('Lihat Detail',listPrefix(asset)+'-list',{id:asset.id},'eye','text');
  if(Number(asset.pending_loss)===1)return section(asset.name,head+`<p class="asset-check-blocked">Barang ini dilaporkan tidak ketemu dan menunggu persetujuan. Bila barangnya ada di depan Anda, minta Pengelola Aset menolak laporannya di History, lalu pindai lagi.</p><div class="asset-record-actions">${link('Lihat usulan kehilangan',listPrefix(asset)+'-history',{asset_id:asset.id},'log')}${detail}</div>`);
  if(Number(asset.pending_change)===1)return section(asset.name,head+'<p class="asset-check-blocked">Ada pengajuan yang menunggu persetujuan Pengelola. Data resmi belum berubah.</p>'+link('Lihat pengajuan',listPrefix(asset)+'-history',{asset_id:asset.id},'log'));
  if(['Hilang','Dihapuskan'].includes(asset.status))return section(asset.name,head+`<p class="asset-check-blocked">Barang ini sudah keluar dari register (${esc(asset.status)}). Sampaikan temuan ini kepada Pengelola Aset.</p><div class="asset-record-actions">${detail}</div>`);
  // Bidang selalu diisi nilai yang tercatat; ruangan yang sedang dicek menggantikan lokasinya.
  return section(asset.name,head+`<form class="form asset-check-form" data-check-form><div class="form-grid">${inspectionChoices('')}
    <p class="full form-note" data-loss-note hidden>Barang tidak ditemukan. Laporan menunggu persetujuan Pengelola Aset; lokasi dan penggunanya tidak berubah.</p>
    ${locationField('Lokasi','location',ctx.masters.locations,asset.location_name)}${holderField('Nama Pengguna',ctx.masters.employees,asset.employee_name)}
    <p class="full form-note asset-check-move" data-move-note role="status"></p>${textarea('Catatan (opsional)','notes','','maxlength="2000" rows="2"')}</div>
    <p class="form-error" role="alert"></p><div class="asset-record-actions"><button type="submit" class="button primary">${icon('check')} <span>Simpan dan lanjut</span></button><button type="button" class="button outlined" data-check-skip>Lewati</button>${detail}</div></form>`);
}
export function bindCheckPage(ctx,panel) {
  const room=panel.querySelector('[data-check-room]'),scan=panel.querySelector('[data-check-scan]'),result=panel.querySelector('[data-check-result]');
  const roomField=room.elements.room;
  let camera=false,sequence=0,waiting=null,saving=false;
  // Pengelola boleh mengetik ruangan baru; ruangan itu masuk daftar saat barang pertamanya disimpan.
  const currentRoom=()=>locationMatch(roomField)?.value||(permitted('assets.registry.manage')?roomField.value.trim():'');
  bindLocationField(roomField);
  room.addEventListener('submit',e=>e.preventDefault());
  roomField.addEventListener('change',()=>saveRoom(locationMatch(roomField)?.dataset.id));
  const startCamera=options=>{if(saving)return;camera=true;openCamera(scan,options).catch(e=>{camera=false;toast(e.message,true);});};
  panel.querySelector('[data-check-camera]').addEventListener('click',()=>startCamera());
  scan.addEventListener('submit',e=>{e.preventDefault();find(scan.elements.code.value.trim());});
  // Pilihan kamera hanya bertahan selama petugas memindai dengan kamera; mengetik kode mengembalikan fokus ke isian kode.
  scan.elements.code.addEventListener('input',()=>{camera=false;});

  async function find(code) {
    if(!code||saving)return;
    if(roomField.value.trim()&&!locationMatch(roomField)&&!permitted('assets.registry.manage')){
      toast('Pilih ruangan yang terdaftar sebelum memindai.',true);roomField.focus();return;
    }
    if(waiting)toast(waiting.name+' dilewati, belum disimpan.');
    waiting=null;
    const current=++sequence;result.textContent='Mencari aset…';
    try{
      const {asset}=await read('assets/scan',{code});
      if(!panel.isConnected||current!==sequence)return;
      show(asset,code);
    }catch(e){
      if(panel.isConnected&&current===sequence)result.innerHTML=section('',`<p class="asset-empty">${esc(e.status===404?'Aset tidak ditemukan. Periksa kodenya, atau laporkan lewat Hilang Barcode bila labelnya tidak terbaca.':e.message)}</p>`);
    }
  }
  function show(asset,code) {
    result.innerHTML=card(ctx,asset);
    result.focus({preventScroll:true});result.scrollIntoView({block:'start',behavior:'smooth'});
    const form=result.querySelector('[data-check-form]');
    if(!form)return;
    waiting=asset;
    const field=form.elements.location,move=form.querySelector('[data-move-note]'),chosen=currentRoom();
    if(chosen)field.value=chosen;
    bindLocationField(field);
    const lost=()=>form.elements.inspection_result.value==='Hilang';
    const update=()=>{
      const from=asset.location_name||'',to=field.value.trim();
      form.querySelector('[data-loss-note]').hidden=!lost();
      for(const name of ['location','holder_name'])form.elements[name].disabled=lost();
      const parts=[];
      if(!lost()&&to&&holderKey(to)!==holderKey(from))parts.push(from?`Lokasi akan diubah dari ${from} ke ${to}.`:`Lokasi akan diisi ${to}.`);
      if(!lost()&&holderKey(form.elements.holder_name.value)!==holderKey(asset.employee_name))parts.push('Nama Pengguna akan diubah dan dicatat di History.');
      // Petugas tahu sebelum menyimpan apakah hasilnya langsung tersimpan atau menunggu Pengelola (aturannya sama dengan server).
      const outcome=form.elements.inspection_result.value;
      if(!lost()&&!permitted('assets.registry.manage')&&outcome)
        parts.push(parts.length||outcome!==asset.condition?'Perubahan ini menunggu persetujuan Pengelola.':'Sama dengan catatan, langsung tersimpan.');
      move.textContent=parts.join(' ');
    };
    form.addEventListener('input',update);update();
    form.querySelector('[data-check-skip]').addEventListener('click',()=>{waiting=null;clear('',code);});
    form.addEventListener('submit',e=>{e.preventDefault();save(form,asset,code,lost());});
  }
  // Hasil simpan ditulis di halaman dan di layar kamera, bukan notifikasi melayang yang menutupi formulir barang berikutnya.
  function clear(message,code) {
    result.innerHTML=message?`<p class="asset-check-saved">${icon('check')} <span>${esc(message)}</span></p>`:'';scan.elements.code.value='';
    if(camera)startCamera({ignore:code,message});else scan.elements.code.focus();
  }
  async function save(form,asset,code,lost) {
    if(form.dataset.busy||saving)return;
    const error=form.querySelector('.form-error'),button=form.querySelector('[type=submit]'),label=button.querySelector('span'),session=state.me;
    error.textContent='';form.dataset.busy='1';button.disabled=true;label.textContent='Menyimpan…';
    saving=true;const controls=[...scan.querySelectorAll('input,button'),...form.querySelectorAll('input,textarea,select,[data-check-skip]'),roomField];
    const disabled=controls.map(el=>el.disabled);
    const restore=()=>controls.forEach((el,i)=>el.disabled=disabled[i]);
    const submittedLocation=form.elements.location.value,submittedHolder=form.elements.holder_name.value;
    controls.forEach(el=>el.disabled=true);
    try{
      const outcome=inspectionEvent('Pengecekan',form.elements.inspection_result.value,null);
      // Nama Pengguna hanya dikirim bila diubah. Lokasi selalu dikirim karena pengecekan juga mengonfirmasi tempatnya.
      const changedHolder=holderKey(form.elements.holder_name.value)!==holderKey(asset.employee_name);
      const {asset:saved,event,pending}=await post('assets/events',{asset_id:asset.id,row_version:asset.row_version,...outcome,event_date:today(),notes:form.elements.notes.value,
        ...(lost?{}:{...locationValue(form,'location'),...(changedHolder?holderValue(form):{})}),file_ids:[],backdate_reason:''});
      if(state.me!==session)return;
      const awaiting=pending||event?.decision==='PENDING';
      mine().unshift({time:formatTime(new Date().toISOString()),code:asset.code,name:asset.name,result:outcome.kind==='Hilang'?'Hilang':outcome.condition,location:awaiting&&!lost?submittedLocation:(saved?.location_name??asset.location_name),holder:awaiting&&!lost?submittedHolder:(saved?.employee_name??asset.employee_name),decision:awaiting?'Menunggu persetujuan':'Tersimpan'});
      waiting=null;
      if(!panel.isConnected)return;
      // Lokasi baru dari Pengelola langsung tersedia untuk barang berikutnya.
      if(saved?.location_id&&!ctx.masters.locations.some(l=>l.id===saved.location_id)){
        ctx.masters.locations.push({id:saved.location_id,name:saved.location_name});
        roomField.list.innerHTML=locationOptions(ctx.masters.locations);
        roomField.dispatchEvent(new Event('input'));roomField.dispatchEvent(new Event('change'));
      }
      panel.querySelector('[data-check-recent]').innerHTML=recentTable();
      saving=false;restore();
      clear(awaiting?asset.name+' diajukan. Menunggu persetujuan.':asset.name+' tersimpan.',code);
    }catch(e){
      if(!form.isConnected)return;
      error.textContent=e.message;
      // Biasanya karena kiriman pertama sudah tersimpan tetapi jawabannya terputus, atau petugas lain lebih dulu menyimpan.
      if(e.status===409){const retry=document.createElement('button');retry.type='button';retry.className='button text';retry.textContent='Muat ulang barang ini';retry.addEventListener('click',()=>{waiting=null;find(code);});error.append(' ',retry);}
    }finally{
      saving=false;restore();delete form.dataset.busy;button.disabled=false;label.textContent='Simpan dan lanjut';
    }
  }
}
