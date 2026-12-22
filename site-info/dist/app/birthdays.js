import {state,api,patch,refresh} from './api.js';
import {createSummaryResource} from './summary-resource.js';
import {esc,icon,initials,formatDate,dialog,toast,localToday} from './ui.js';

// Ucapan ulang tahun di Informasi Internal: pegawai yang berulang tahun disorot seperti selebriti
// yang dikerubungi kamera. Datanya dari GET birthdays (nama, jabatan, tanggal-bulan saja) dan
// fotonya satu selfie absen acak pilihan server. Bila rutenya belum ada atau sedang gagal,
// bagian ini tidak tampil dan pengumuman tetap berjalan seperti biasa.
const summary=createSummaryResource('birthdays',result=>{state.birthdays=result;});
export const loadBirthdays=options=>summary.load(options);
export const invalidateBirthdays=()=>summary.invalidate();
// Foto hanya disimpan di memori halaman, dan dilepas saat akun berganti.
const photos=new Map();
export function resetBirthdays(){
  summary.reset();delete state.birthdays;
  for(const url of photos.values())if(typeof url==='string')URL.revokeObjectURL(url);
  photos.clear();
}

const todays=()=>state.birthdays?.date===localToday()?state.birthdays.today:[];
const names=people=>people.length<=2?people.map(p=>p.name).join(' dan '):`${people[0].name}, ${people[1].name}, dan ${people.length-2} lainnya`;
const seenKey=()=>`besakih-ulang-tahun-${state.me?.user.id}`;
function seenToday(){try{return localStorage.getItem(seenKey())===localToday();}catch{return state.birthdaySeen===localToday();}}
function markSeen(){state.birthdaySeen=localToday();try{localStorage.setItem(seenKey(),localToday());}catch{}}

// Lonceng: satu butir per hari, hilang sesudah Informasi Internal dibuka.
export function birthdayNotices(){
  const people=todays();
  if(!people.length||seenToday())return [];
  return [{route:'announcements',count:people.length,title:'Ada yang berulang tahun hari ini',note:names(people),ico:'camera'}];
}
// Satu baris di kartu Informasi Internal pada dashboard.
export function birthdayLine(){
  const people=todays();
  return people.length?`<a class="birthday-line" href="#announcements">${icon('camera')}<span><strong>${esc(names(people))}</strong> berulang tahun hari ini</span>${icon('chevron')}</a>`:'';
}

const photoKey=person=>`${person.id}:${person.photo}`;
function portrait(person){
  const url=photos.get(photoKey(person));
  return `<span class="birthday-photo" data-birthday-photo="${esc(person.id)}">${typeof url==='string'?`<img src="${url}" alt="Foto ${esc(person.name)}">`:`<span aria-hidden="true">${esc(initials(person.name))}</span>`}</span>`;
}
const role=person=>person.position?`<span class="birthday-role">${esc(person.position)}</span>`:'';
const manageButton=person=>`<button type="button" class="button birthday-button" data-action="birthday-manage" data-id="${esc(person.id)}" aria-label="Atur ucapan ${esc(person.name)}">Atur ucapan</button>`;
function stage(people,manager){
  const only=people.length===1?people[0]:null,date=`<p class="birthday-date">Hari ini, ${formatDate(state.birthdays.date,{day:'numeric',month:'long'})}</p>`;
  const again=`<button type="button" class="button birthday-button" data-action="birthday-flash">${icon('camera')}<span>Jepret lagi</span></button>`;
  const content=only?`${portrait(only)}${date}<h2>Selamat ulang tahun, ${esc(only.name)}!</h2>${role(only)}`
    :`${date}<h2>Selamat ulang tahun!</h2><ul>${people.map(p=>`<li>${portrait(p)}<strong>${esc(p.name)}</strong>${role(p)}${manager?manageButton(p):''}</li>`).join('')}</ul>`;
  return `<section class="birthday-stage birthday-flash ${only?'single':''}" aria-label="Ulang tahun hari ini"><div class="birthday-press" aria-hidden="true">${['a','b','c','d'].map(spot=>`<span class="birthday-camera ${spot}">${icon('camera')}<i></i></span>`).join('')}</div>${content}<div class="actions">${again}${only&&manager?manageButton(only):''}</div></section>`;
}
const row=(person,note,manager)=>`<li><span class="avatar" aria-hidden="true">${esc(initials(person.name))}</span><div class="record-info"><strong>${esc(person.name)}</strong><p>${esc(person.position)}</p></div><span class="birthday-when">${esc(note)}</span>${manager?`<button type="button" class="button text" data-action="birthday-manage" data-id="${esc(person.id)}" aria-label="Atur ucapan ${esc(person.name)}">Atur</button>`:''}</li>`;
const when=day=>formatDate(day,{weekday:'long',day:'numeric',month:'short'});
function list(title,items,note,manager,open=3){
  if(!items.length)return '';
  const rows=items.map(p=>row(p,note(p),manager)),rest=rows.slice(open);
  return `<section class="card birthday-list"><h2>${title}</h2><ul>${rows.slice(0,open).join('')}</ul>${rest.length?`<details><summary>Lihat ${rest.length} lainnya</summary><ul>${rest.join('')}</ul></details>`:''}</section>`;
}
export function birthdaySection(){
  const data=state.birthdays;
  if(!data||data.date!==localToday())return '';
  const manager=data.can_manage===true;
  return `${data.today.length?stage(data.today,manager):''}${list('Ulang tahun berikutnya',data.upcoming,p=>when(p.date),manager)}${manager?list('Ucapan disembunyikan',data.hidden||[],p=>p.date===data.date?'Hari ini':when(p.date),true,0):''}`;
}
export const birthdayPlaceholder=()=>'<div id="birthday-section"></div>';

function render(){const target=document.querySelector('#birthday-section');if(target)target.innerHTML=birthdaySection();}
// Foto diambil satu per satu sesudah halaman tampil; yang gagal tetap memakai inisial.
async function loadPhotos(){
  for(const person of todays()){
    if(!person.photo||photos.has(photoKey(person)))continue;
    photos.set(photoKey(person),null);
    try{
      const session=state.me,photo=await api(`birthdays/${encodeURIComponent(person.id)}/photo`,{background:true});
      if(state.me!==session)return;
      const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(photo.data),c=>c.charCodeAt(0))],{type:photo.mime_type}));
      photos.set(photoKey(person),url);
      const slot=document.querySelector(`[data-birthday-photo="${CSS.escape(person.id)}"]`);
      if(slot){const image=new Image();image.alt=`Foto ${person.name}`;image.src=url;slot.replaceChildren(image);}
    }catch{photos.delete(photoKey(person));}
  }
}
export async function bindBirthdays(){
  if(!document.querySelector('#birthday-section'))return;
  try{await loadBirthdays({force:true,background:true});}catch{return;}
  if(!document.querySelector('#birthday-section'))return;
  markSeen();render();document.dispatchEvent(new Event('badges-changed'));
  await loadPhotos();
}

function manage(id){
  const data=state.birthdays,person=[...data.today,...data.upcoming,...(data.hidden||[])].find(p=>p.id===id);if(!person)return;
  const hidden=(data.hidden||[]).some(p=>p.id===id),today=data.today.find(p=>p.id===id),initialsOnly=today?.mode==='initials';
  const option=(label,note,body)=>`<button type="button" class="record-row" data-birthday-set='${esc(JSON.stringify(body))}'><span class="record-info"><strong>${label}</strong><p>${note}</p></span></button>`;
  const modal=dialog(`Ucapan ulang tahun ${person.name}`,`<p class="muted">Berlaku untuk ucapan di Informasi Internal dan di halaman absen, juga pada tahun berikutnya.</p><div class="record-list">${hidden?option('Tampilkan lagi','Ucapan tampil lagi dengan foto absen acak.',{mode:'photo'}):`${today&&!initialsOnly?option('Ganti foto','Pilih acak satu foto absen yang lain.',{shuffle:true}):''}${initialsOnly||!today?option('Pakai foto absen acak','Foto dipilih acak dari selfie absennya.',{mode:'photo'}):''}${initialsOnly?'':option('Pakai inisial saja','Nama tetap tampil, tanpa foto.',{mode:'initials'})}${option('Jangan tampilkan ucapan','Untuk pegawai yang tidak ingin ulang tahunnya diumumkan.',{mode:'hidden'})}`}</div><p class="form-error" role="alert"></p>`);
  modal.addEventListener('click',async event=>{
    const choice=event.target.closest('[data-birthday-set]');if(!choice)return;
    modal.querySelectorAll('[data-birthday-set]').forEach(b=>{b.disabled=true;});
    try{await patch(`birthdays/${encodeURIComponent(id)}`,JSON.parse(choice.dataset.birthdaySet));modal.close();toast('Ucapan ulang tahun diperbarui.');refresh();}
    catch(error){modal.querySelector('.form-error').textContent=error.message;modal.querySelectorAll('[data-birthday-set]').forEach(b=>{b.disabled=false;});}
  });
}
export function handleBirthdayAction(action,el){
  if(action==='birthday-flash'){const target=el.closest('.birthday-stage');target.classList.remove('birthday-flash');void target.offsetWidth;target.classList.add('birthday-flash');return true;}
  if(action==='birthday-manage'){manage(el.dataset.id);return true;}
  return false;
}
