// Ucapan ulang tahun di layar "absen tercatat". Dimuat sesudah absen berhasil dan selalu boleh gagal:
// tanpa sinyal, server lama, atau tidak ada yang berulang tahun, layar bukti absen tetap seperti biasa.
// `send(action,payload)` mengirim permintaan bertanda tangan dari HP terdaftar.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const initials=name=>String(name||'?').split(' ').filter(Boolean).slice(0,2).map(s=>s[0]).join('').toUpperCase();
const camera='<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h4l2-3h6l2 3h4v14H3zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0"/></svg>';
// Foto dipasang bila yang berulang tahun paling banyak tiga orang; selebihnya cukup inisial supaya hemat kuota.
const photoLimit=3;
export async function showBirthdays(slot,send){
 let people;
 try{({today:people}=await send('birthdays',{}));}catch{return false;}
 if(!Array.isArray(people)||!people.length||!slot.isConnected)return false;
 slot.innerHTML=`<section class="birthday" aria-label="Ulang tahun hari ini"><span class="birthday-press" aria-hidden="true"><i>${camera}</i><i>${camera}</i></span><h2>Selamat ulang tahun!</h2><ul>${people.map(p=>`<li><span class="birthday-photo" aria-hidden="true">${esc(initials(p.name))}</span><strong>${esc(p.name)}</strong>${p.position?`<span>${esc(p.position)}</span>`:''}</li>`).join('')}</ul></section>`;
 if(people.length<=photoLimit)loadPhotos(slot,people,send);
 return true;
}
async function loadPhotos(slot,people,send){
 for(const [index,person] of people.entries()){
  if(!person.photo||!slot.isConnected)continue;
  try{
   const photo=await send('birthday-photo',{employee_id:person.id});
   const frame=slot.querySelectorAll('.birthday-photo')[index];
   if(!frame||photo.mime_type!=='image/jpeg'||!/^[A-Za-z0-9+/]+={0,2}$/.test(photo.data))continue;
   const image=new Image();image.alt='';image.src=`data:image/jpeg;base64,${photo.data}`;frame.replaceChildren(image);
  }catch{return;}
 }
}
