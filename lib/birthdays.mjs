import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {all,one,run,assert,enumValue} from './db.mjs';
import {witaDate,shiftDay} from './attendance-rules.mjs';

// Ucapan ulang tahun pegawai: kartu "paparazzi" di Informasi Internal dan di halaman /absen/.
//
// Keputusan pemilik 21 Des 2026:
//   - tanggal lahir dibaca dari No. KTP; kolom tanggal lahir hanya cadangan bila No. KTP kosong
//     atau tidak bisa dibaca;
//   - fotonya diambil acak dari selfie absen pegawai itu;
//   - ucapan juga tampil di /absen/ sesudah absen tercatat.
//
// Yang keluar dari server hanya nama, jabatan, dan tanggal-bulannya. No. KTP, tahun lahir, dan umur
// tidak pernah dikirim. Foto hanya bisa dibuka pada hari ulang tahun orangnya.
export const birthdayRules=Object.freeze({upcomingDays:14});
export const birthdayModes=Object.freeze(['photo','initials','hidden']);
export const birthdaySettingsKey='birthday_greetings';

const validMonthDay=(month,day)=>{
 const probe=new Date(Date.UTC(2000,month-1,day)); // 2000 kabisat, jadi 29 Februari sah
 return month>=1&&month<=12&&day>=1&&probe.getUTCMonth()===month-1&&probe.getUTCDate()===day;
};
const key=(month,day)=>`${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
// No. KTP: digit 7–12 = tanggal, bulan, tahun lahir; tanggal pegawai perempuan ditambah 40.
export function birthMonthDay(nationalId,birthDate){
 const id=String(nationalId??'');
 if(/^\d{16}$/.test(id)){
  const written=Number(id.slice(6,8)),day=written>40?written-40:written,month=Number(id.slice(8,10));
  if(validMonthDay(month,day))return key(month,day);
 }
 const fallback=/^\d{4}-(\d{2})-(\d{2})$/.exec(String(birthDate??''));
 return fallback&&validMonthDay(Number(fallback[1]),Number(fallback[2]))?`${fallback[1]}-${fallback[2]}`:null;
}
const leapYear=year=>year%4===0&&(year%100!==0||year%400===0);
// Yang lahir 29 Februari dirayakan 28 Februari pada tahun biasa.
export function celebratedOn(monthDay,day){
 return monthDay==='02-29'&&!leapYear(Number(day.slice(0,4)))?day.slice(5)==='02-28':day.slice(5)===monthDay;
}

function birthdayPeople(db,today){
 const rows=all(db,`SELECT e.id,e.full_name,d.national_id,d.birth_date,p.name position_name
  FROM employees e JOIN employee_personal_details d ON d.employee_id=e.id
  LEFT JOIN employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1 AND ep.valid_from<=? AND (ep.valid_to IS NULL OR ep.valid_to>=?)
  LEFT JOIN positions p ON p.id=ep.position_id
  WHERE e.is_active=1 ORDER BY e.full_name,e.id,p.name`,today,today);
 const people=new Map();
 for(const r of rows){
  const monthDay=birthMonthDay(r.national_id,r.birth_date);
  if(monthDay&&!people.has(r.id))people.set(r.id,{id:r.id,name:r.full_name,position:r.position_name||'',monthDay});
 }
 return [...people.values()];
}

/* ---------- Pengaturan (app_settings, satu baris JSON) ----------
   photos_from : hanya selfie sesudah saat ini yang boleh dipakai. Diisi sendiri pada pemakaian
                 pertama, yaitu saat halaman baru (yang memuat pemberitahuan pemakaian foto) tayang,
                 sehingga selfie yang diambil sebelum pegawai diberi tahu tidak ikut ditampilkan.
   people      : pilihan pengelola per pegawai {mode, shuffle}. */
function readSettings(db){
 const raw=one(db,'SELECT value FROM app_settings WHERE key=?',birthdaySettingsKey)?.value;
 if(!raw)return null;
 const settings=JSON.parse(raw);
 return {photos_from:settings.photos_from,people:settings.people||{}};
}
function birthdaySettings(db,nowMs){
 const saved=readSettings(db);
 if(saved)return saved;
 run(db,'INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING',birthdaySettingsKey,JSON.stringify({photos_from:new Date(nowMs).toISOString(),people:{}}));
 return readSettings(db);
}
const choiceOf=(settings,id)=>{
 const saved=settings.people[id]||{};
 return {mode:birthdayModes.includes(saved.mode)?saved.mode:'photo',shuffle:Number.isSafeInteger(saved.shuffle)?saved.shuffle:0};
};

// Foto acak yang sama sepanjang hari untuk semua orang: selfie dengan sidik terkecil untuk tanggal,
// orang, dan kocokan ini. Selfie hari ini tidak ikut supaya pilihannya tidak berganti setelah absen.
function pickPhoto(db,settings,id,today){
 const events=all(db,`SELECT e.id,e.photo_storage_key,e.photo_size FROM attendance_events e
  WHERE e.employee_id=? AND e.photo_storage_key IS NOT NULL AND e.recorded_at>=? AND e.recorded_at<?
  AND NOT EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.void_event_id=e.id AND c.revoked_at IS NULL)`,
  id,settings.photos_from,new Date(Date.parse(`${today}T00:00:00+08:00`)).toISOString());
 const {shuffle}=choiceOf(settings,id);
 let chosen=null;
 for(const event of events){
  const rank=createHash('sha256').update(`${today}\0${shuffle}\0${event.id}`).digest('hex');
  if(!chosen||rank<chosen.rank)chosen={rank,key:event.photo_storage_key,size:Number(event.photo_size)};
 }
 return chosen;
}
function todayView(db,settings,person,today){
 const photo=choiceOf(settings,person.id).mode==='photo'?pickPhoto(db,settings,person.id,today):null;
 return {id:person.id,name:person.name,position:person.position,photo:photo?photo.rank.slice(0,16):null};
}
export function birthdaysToday(db,nowMs=Date.now()){
 const today=witaDate(nowMs),settings=birthdaySettings(db,nowMs);
 const people=birthdayPeople(db,today).filter(p=>celebratedOn(p.monthDay,today)&&choiceOf(settings,p.id).mode!=='hidden');
 return {date:today,today:people.map(p=>todayView(db,settings,p,today))};
}
// Kunci berkas foto ulang tahun; hanya untuk yang berulang tahun hari ini dan memakai mode foto.
export function birthdayPhoto(db,employeeId,nowMs=Date.now()){
 const today=witaDate(nowMs),settings=birthdaySettings(db,nowMs);
 const person=birthdayPeople(db,today).find(p=>p.id===employeeId&&celebratedOn(p.monthDay,today));
 const photo=person&&choiceOf(settings,person.id).mode==='photo'?pickPhoto(db,settings,person.id,today):null;
 assert(photo,'Foto ulang tahun tidak tersedia.',404);
 return photo;
}
export function photoResponse(photo,data){
 assert(data&&data.length===photo.size,'Foto belum dapat dibaca. Coba lagi.',503);
 return {mime_type:'image/jpeg',data:Buffer.from(data).toString('base64')};
}

/* ---------- Rute portal ----------
   Semua akun yang masuk boleh membaca; mengatur foto dan menyembunyikan hanya untuk
   pengelola Informasi Internal (SDM dan Super Admin). */
export async function birthdayRoutes({db,user,p,method:m,body:b},deps,nowMs=Date.now()){
 if(p[0]!=='birthdays')return;
 const {announcementsManager,audit,readPhoto}=deps,id=p[1];
 if(m==='GET'&&!id){
  const today=witaDate(nowMs),settings=birthdaySettings(db,nowMs),manager=announcementsManager(db,user);
  const list=birthdaysToday(db,nowMs),people=birthdayPeople(db,today),upcoming=[],hidden=[];
  for(let offset=0;offset<=birthdayRules.upcomingDays;offset++){
   const day=shiftDay(today,offset);
   for(const person of people)if(celebratedOn(person.monthDay,day)){
    const item={id:person.id,name:person.name,position:person.position,date:day};
    if(choiceOf(settings,person.id).mode==='hidden')hidden.push(item);else if(offset>0)upcoming.push(item);
   }
  }
  if(!manager)return {...list,can_manage:false,upcoming};
  return {...list,today:list.today.map(person=>({...person,mode:choiceOf(settings,person.id).mode})),can_manage:true,upcoming,hidden};
 }
 if(m==='GET'&&p[2]==='photo'&&p.length===3){
  const photo=birthdayPhoto(db,id,nowMs);
  return photoResponse(photo,await readPhoto(photo.key));
 }
 if(m==='PATCH'&&id&&p.length===2){
  assert(announcementsManager(db,user),'Hanya Admin atau SDM yang dapat mengatur ucapan ulang tahun.',403);
  assert(one(db,'SELECT id FROM employees WHERE id=?',id),'Pegawai tidak ditemukan.',404);
  const settings=birthdaySettings(db,nowMs),before=choiceOf(settings,id);
  const mode=b.mode===undefined?before.mode:enumValue(b.mode,birthdayModes,'Tampilan ucapan');
  const next={mode,shuffle:before.shuffle+(b.shuffle===true?1:0)};
  settings.people[id]=next;
  run(db,'UPDATE app_settings SET value=? WHERE key=?',JSON.stringify(settings),birthdaySettingsKey);
  audit(db,user,'BIRTHDAY_GREETING','employees',id,{mode:next.mode,photo_changed:next.shuffle!==before.shuffle});
  return {ok:true};
 }
}
