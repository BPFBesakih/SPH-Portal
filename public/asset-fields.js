import {permitted} from './api.js';
import {dialog,esc} from './ui.js';
import {holderBlank,holderKey} from './asset-ui.js';

// Keep the employee and location labels visible while storing the exact Portal identifier.
export function lookup(label,name,rows,selected) {
  const counts=new Map();
  for(const r of rows)counts.set(r.name,(counts.get(r.name)||0)+1);
  const options=rows.map(r=>({id:r.id,label:r.name+(counts.get(r.name)>1?' · '+(r.code||r.id):'')}));
  const list='asset-lookup-'+name;
  const value=options.find(o=>o.id===selected)?.label||'';
  return `<label class="field"><span>${esc(label)}</span><input name="${name}" list="${list}" value="${esc(value)}" autocomplete="off" placeholder="Ketik untuk mencari…"></label><datalist id="${list}">${options.map(o=>`<option value="${esc(o.label)}" data-id="${esc(o.id)}"></option>`).join('')}</datalist>`;
}
export function lookupId(form,name,label) {
  const field=form.elements[name],value=field.value.trim();
  if(!value)return null;
  const found=[...field.list.options].find(o=>o.value===value);
  if(!found)throw new Error('Pilih '+label+' dari daftar.');
  return found.dataset.id;
}
// Nama Pengguna diketik bebas. Nama yang dipilih dari daftar pegawai menautkan aset ke pegawai itu; Portal juga mencocokkan nama yang diketik.
export function holderField(label,employees,current='') {
  // Nama yang sama setelah dinormalkan (huruf besar/kecil, spasi ganda) diberi penanda agar setiap pilihan tetap unik.
  const counts=new Map();
  for(const r of employees)counts.set(holderKey(r.name),(counts.get(holderKey(r.name))||0)+1);
  const options=employees.map(r=>`<option value="${esc(r.name+(counts.get(holderKey(r.name))>1?' · '+(r.code||r.id):''))}" data-id="${esc(r.id)}"></option>`).join('');
  return `<label class="field"><span>${esc(label)}</span><input name="holder_name" list="asset-holder-names" value="${esc(current||'')}" maxlength="200" autocomplete="off" placeholder="Ketik nama pengguna…"></label><datalist id="asset-holder-names">${options}</datalist>`;
}
export function holderValue(form) {
  const field=form.elements.holder_name,value=field.value.trim().replace(/\s+/g,' ');
  if(holderBlank(value))return {holder_name:''};
  // Pilihan daftar dicocokkan dengan aturan yang sama dengan server, termasuk nama pegawai yang memuat spasi ganda.
  const found=[...field.list.options].filter(o=>holderKey(o.value)===holderKey(value));
  return found.length===1?{employee_id:found[0].dataset.id}:{holder_name:value};
}

// Lokasi dipilih dari daftar baku. Nama yang belum ada hanya bisa ditambahkan pemegang izin kelola aset;
// keterangan di bawah isian memberi tahu sebelum disimpan, supaya salah ketik tidak menjadi lokasi baru.
const canAddLocation=()=>permitted('assets.registry.manage');
export const locationOptions=locations=>locations.map(l=>`<option value="${esc(l.name)}" data-id="${esc(l.id)}"></option>`).join('');
export function locationField(label,name,locations,current='',attrs='') {
  const list='asset-locations-'+name;
  return `<label class="field"><span>${esc(label)}</span><input name="${esc(name)}" data-location list="${list}" value="${esc(current||'')}" data-recorded="${esc(current||'')}" maxlength="180" autocomplete="off" placeholder="Ketik untuk mencari lokasi…" ${attrs}><small data-location-hint role="status"></small></label><datalist id="${list}">${locationOptions(locations)}</datalist>`;
}
export const locationMatch=field=>[...field.list.options].find(o=>holderKey(o.value)===holderKey(field.value));
export function bindLocationField(field,newText='Belum ada di daftar. Akan ditambahkan sebagai lokasi baru.') {
  const hint=field.closest('label').querySelector('[data-location-hint]');
  const update=()=>{
    const typed=holderKey(field.value),known=!typed||typed===holderKey(field.dataset.recorded)||locationMatch(field);
    hint.textContent=known?'':canAddLocation()?newText:'Belum ada di daftar. Pilih lokasi yang ada atau minta Pengelola Aset menambahkannya.';
  };
  field.addEventListener('input',update);update();
}
// Nilai yang dikirim ke server: {} bila teks lokasi lama belum diubah, supaya penulisan lama tidak menjadi lokasi baru.
export function locationValue(form,name) {
  const field=form.elements[name],value=field.value.trim().replace(/\s+/g,' ');
  if(!value)return {location_id:null};
  const found=locationMatch(field);
  if(found)return {location_id:found.dataset.id};
  if(holderKey(value)===holderKey(field.dataset.recorded))return {};
  if(!canAddLocation())throw new Error('Lokasi "'+value+'" belum ada di daftar. Pilih lokasi yang ada atau minta Pengelola Aset menambahkannya.');
  return {location_name:value};
}

// ignore: isi QR yang baru saja diproses, supaya kamera yang dibuka lagi tidak membaca label yang sama.
// message: hasil barang sebelumnya, ditampilkan sebelum petunjuk memindai.
export async function openCamera(form,{ignore='',message=''}={}) {
  if(!navigator.mediaDevices?.getUserMedia)throw new Error('Kamera tidak tersedia. Buka Portal melalui HTTPS atau masukkan kode aset langsung.');
  const modal=dialog('Pindai QR aset','<video class="asset-camera" autoplay muted playsinline></video><p data-camera-status role="status">Memulai kamera…</p>');
  const video=modal.querySelector('video'),status=modal.querySelector('[data-camera-status]');
  let stream,timer,closed=false;
  const stop=()=>{closed=true;clearTimeout(timer);stream?.getTracks().forEach(track=>track.stop());};
  const onNavigation=()=>modal.close();
  const onPageHide=()=>{stop();if(modal.open)modal.close();};
  window.addEventListener('hashchange',onNavigation,{once:true});
  window.addEventListener('pagehide',onPageHide,{once:true});
  document.addEventListener('session-ended',onPageHide,{once:true});
  modal.addEventListener('close',()=>{stop();window.removeEventListener('hashchange',onNavigation);window.removeEventListener('pagehide',onPageHide);document.removeEventListener('session-ended',onPageHide);},{once:true});
  try {
    stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    if(closed||!form.isConnected){stop();return;}
    video.srcObject=stream;await video.play();
    const canvas=document.createElement('canvas'),draw=canvas.getContext('2d',{willReadFrequently:true});
    const url=new URL((new URL(import.meta.url).pathname.startsWith('/portal-static/')?'../app/':'./')+'vendor/qr-decode.js',import.meta.url);
    const {decodeQR}=await import(url.href);
    status.textContent=(message?message+' ':'')+'Arahkan kamera ke label QR hingga seluruh kode terlihat.';
    const scan=()=>{
      if(closed||!form.isConnected){stop();return;}
      if(video.readyState>=2&&video.videoWidth>0){
        const scale=Math.min(1,850/Math.max(video.videoWidth,video.videoHeight));
        canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
        draw.drawImage(video,0,0,canvas.width,canvas.height);
        let code;
        try{code=decodeQR(draw.getImageData(0,0,canvas.width,canvas.height));}catch{/* Wait for a complete QR in the next frame. */}
        if(code&&code===ignore)status.textContent=(message?message+' ':'')+'Arahkan kamera ke label berikutnya.';
        else if(code){stop();modal.close();form.elements.code.value=code;form.requestSubmit();return;}
      }
      timer=setTimeout(scan,180);
    };scan();
  } catch(e) {
    stop();if(modal.isConnected)status.textContent=e.name==='NotAllowedError'?'Izin kamera belum diberikan. Izinkan kamera di peramban atau masukkan kode aset.':'Kamera tidak dapat digunakan. Periksa kamera atau masukkan kode aset.';
  }
}
