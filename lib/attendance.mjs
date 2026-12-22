import {scheduleTablesReady,shiftFields,positionShiftPairs,loadFixedSchedules,fixedScheduleOn,arrivalTiming} from './attendance-schedule.mjs';
import {Buffer} from 'node:buffer';
import {randomBytes} from 'node:crypto';
import {all,one,run,insert,update,tx,audit as localAudit,assert,date,instant,now,today} from './db.mjs';
import {digest,has as localHas,can as localCan} from './auth.mjs';
import {attendanceRules,witaDate,shiftDay,parseFlags,buildRecap,dayStatus} from './attendance-rules.mjs';
import {deviceView,unitTree,outsideOfficePolicy,outsideOfficePolicyKey,checkoutLimits,activeLeaveOn} from './attendance-form.mjs';

// Ruang kerja Absensi di portal (menu bersama, seperti Cuti). Siapa melihat apa:
//   - pegawai: riwayatnya sendiri;
//   - atasan: bawahan langsung dan tidak langsung menurut penempatan utama;
//   - hr.attendance.read/manage: sesuai cakupan unit role;
//   - atasan langsung dan hr.attendance.manage: keterangan, koreksi, tinjauan, foto acuan.
// Di produksi, gateway portal-api menyuntikkan `has`, `can`, `audit` miliknya dan
// `readPhoto` (Drive) lewat deps, sehingga tambalan izin produksi tetap berlaku.
const localDeps={has:localHas,can:localCan,audit:localAudit,readPhoto:null};
const DAY=86400000;
const peopleSql=`SELECT e.id,e.employee_no,e.full_name,e.is_active,e.employment_status,ep.supervisor_employee_id,p.id position_id,p.org_unit_id,p.name position_name,u.name unit_name
 FROM employees e
 LEFT JOIN employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1 AND ep.valid_from<=? AND (ep.valid_to IS NULL OR ep.valid_to>=?)
 LEFT JOIN positions p ON p.id=ep.position_id LEFT JOIN org_units u ON u.id=p.org_unit_id`;
function directory(db,employeeId=null,day=today()){
 const map=new Map();
 const rows=employeeId?all(db,`${peopleSql} WHERE e.id=?`,day,day,employeeId):all(db,`${peopleSql} ORDER BY e.full_name,e.id`,day,day);
 for(const r of rows){const list=map.get(r.id)||[];list.push(r);map.set(r.id,list);}
 return [...map.values()].map(list=>({...list[0],is_active:Number(list[0].is_active)===1,ambiguous:list.length!==1}));
}
const view=p=>({id:p.id,name:p.full_name,employee_no:p.employee_no||'',position:p.position_name||'',unit:p.unit_name||'',unit_id:p.org_unit_id||null,active:p.is_active,ambiguous:p.ambiguous});

// Cakupan pengguna terhadap setiap pegawai. `can` dipanggil per pegawai hanya bila
// pengguna memegang izin dengan cakupan unit (izin cakupan semua cukup sekali).
async function scopeOf(db,user,deps){
 const {has,can}=deps;
 const people=directory(db),byId=new Map(people.map(p=>[p.id,p]));
 const subordinates=new Set(),direct=new Set(),queue=user.employee_id?[user.employee_id]:[];
 while(queue.length){
  const parent=queue.shift();
  for(const e of people)if(!e.ambiguous&&e.supervisor_employee_id===parent&&!subordinates.has(e.id)&&e.id!==user.employee_id){subordinates.add(e.id);queue.push(e.id);if(parent===user.employee_id)direct.add(e.id);}
 }
 const hasRead=has(db,user,'hr.attendance.read'),hasManage=has(db,user,'hr.attendance.manage');
 const allRead=hasRead&&can(db,user,'hr.attendance.read',{}),allManage=hasManage&&can(db,user,'hr.attendance.manage',{});
 const readable=new Set(),managed=new Set();
 for(const e of people){
  const context={employee_id:e.id,org_unit_id:e.org_unit_id};
  const manage=allManage||(hasManage&&can(db,user,'hr.attendance.manage',context));
  if(manage)managed.add(e.id);
  if(e.id===user.employee_id||subordinates.has(e.id)||manage||allRead||(hasRead&&can(db,user,'hr.attendance.read',context)))readable.add(e.id);
 }
 return {people,byId,subordinates,direct,readable,managed,hasRead,hasManage,allRead};
}
// Hak tulis atas data absen pegawai: atasan langsung (koreksi ≤ 7 hari) atau pengelola.
function writeAccess(scope,employeeId){
 if(scope.managed.has(employeeId))return {allowed:true,manager:true};
 if(scope.direct.has(employeeId))return {allowed:true,manager:false};
 return {allowed:false,manager:false};
}
// Untuk permintaan tulis: hanya satu pegawai yang diperiksa, supaya transaksi tulis
// (tanpa cache otorisasi) tidak memanggil `can` untuk seluruh pegawai.
async function targetAccess(db,user,deps,employeeId,message='Hanya atasan langsung atau Pengelola Absensi yang dapat mengubah data absen pegawai ini.'){
 const {has,can}=deps;
 assert(typeof employeeId==='string'&&employeeId.length<=100,'Pegawai tidak ditemukan.',404);
 const [person]=directory(db,employeeId);assert(person,'Pegawai tidak ditemukan.',404);
 const direct=Boolean(user.employee_id)&&!person.ambiguous&&person.supervisor_employee_id===user.employee_id&&person.id!==user.employee_id;
 const manager=has(db,user,'hr.attendance.manage')&&can(db,user,'hr.attendance.manage',{employee_id:person.id,org_unit_id:person.org_unit_id});
 assert(manager||direct,message,403);
 return {person,allowed:true,manager};
}
function range(url,{maxDays=attendanceRules.recapMaxDays,defaultFrom}={}){
 const end=today(),from=date(url?.searchParams.get('from')||defaultFrom||end.slice(0,8)+'01','Tanggal mulai'),to=date(url?.searchParams.get('to')||end,'Tanggal akhir');
 assert(from<=to,'Tanggal mulai harus sebelum tanggal akhir.');
 assert((Date.parse(to)-Date.parse(from))/DAY<maxDays,`Rentang maksimal ${maxDays} hari.`);
 return {from,to};
}
const eventSql=`SELECT e.id,e.employee_id,e.kind,e.recorded_at,e.work_date,e.pair_event_id,e.flags,e.within_point,e.point_name,e.distance_m,e.outside_reason,e.outside_note,
 e.accuracy_m,e.latitude,e.longitude,e.device_id,e.photo_storage_key,e.photo_deleted_at,e.confirmed_order,d.kind device_kind,d.label device_label,d.owner_employee_id device_owner
 FROM attendance_events e JOIN attendance_devices d ON d.id=e.device_id`;
function leaveDays(db,from,to){
 // Modul Cuti hanya ada di PostgreSQL; server lokal (SQLite) tidak memilikinya.
 if(typeof db.query!=='function'&&!one(db,"SELECT name FROM sqlite_master WHERE type='table' AND name='leave_request_days'"))return [];
 return all(db,"SELECT employee_id,CAST(work_date AS TEXT) work_date,leave_type FROM leave_request_days WHERE state='APPROVED' AND work_date>=? AND work_date<=?",from,to);
}
function loadRange(db,from,to,ids){
 const keep=r=>ids.has(r.employee_id);
 const events=all(db,`${eventSql} WHERE e.work_date>=? AND e.work_date<=? ORDER BY e.recorded_at,e.id`,from,to).filter(keep);
 const corrections=all(db,'SELECT * FROM attendance_corrections WHERE revoked_at IS NULL AND work_date>=? AND work_date<=? ORDER BY created_at,id',from,to).filter(keep);
 const voided=new Set(corrections.map(c=>c.void_event_id));
 const paired=new Set();
 for(const e of events){
  if(e.pair_event_id&&!voided.has(e.id)&&!voided.has(e.pair_event_id)){paired.add(e.id);paired.add(e.pair_event_id);}
 }
 for(const e of events){
  e.paired=paired.has(e.id);
  if(e.kind==='OUT'&&e.pair_event_id&&!e.paired&&!voided.has(e.id))e.flags=[...new Set([...parseFlags(e.flags),'TANPA_MASUK'])];
 }
 return {events,corrections,
  notes:all(db,'SELECT * FROM attendance_day_notes WHERE revoked_at IS NULL AND work_date>=? AND work_date<=?',from,to).filter(keep),
  leaveDays:leaveDays(db,from,to).filter(keep)};
}
function ownerNames(db,events){
 const ids=[...new Set(events.map(e=>e.device_owner).filter(Boolean))],names=new Map();
 for(const id of ids)names.set(id,one(db,'SELECT full_name FROM employees WHERE id=?',id)?.full_name||'');
 return names;
}
function eventView(e,owners){
 return {id:e.id,employee_id:e.employee_id,kind:e.kind,recorded_at:e.recorded_at,work_date:e.work_date,paired:e.paired,
  flags:parseFlags(e.flags),within_point:Number(e.within_point)===1,point_name:e.point_name||null,distance_m:e.distance_m==null?null:Number(e.distance_m),
  outside_reason:e.outside_reason||null,outside_note:e.outside_note||'',accuracy_m:Math.round(Number(e.accuracy_m)),
  latitude:Number(e.latitude),longitude:Number(e.longitude),has_photo:Boolean(e.photo_storage_key),photo_deleted:Boolean(e.photo_deleted_at),
  device:{id:e.device_id,kind:e.device_kind,label:e.device_kind==='SHARED'?e.device_label:`HP pribadi ${owners.get(e.device_owner)||''}`.trim(),
   borrowed:e.device_kind==='PERSONAL'&&e.device_owner!==e.employee_id}};
}
function filterUnit(db,scope,url){
 const unit=url?.searchParams.get('unit')||'';
 const ids=new Set(scope.readable);
 if(unit){const units=new Set(unitTree(db,unit));for(const id of [...ids])if(!units.has(scope.byId.get(id)?.org_unit_id))ids.delete(id);}
 return ids;
}
async function photoOf(db,user,deps,event,scope,kind){
 const {audit,readPhoto}=deps;
 assert(event&&scope.readable.has(event.employee_id),'Akses foto ditolak.',403);
 assert(event.photo_storage_key,'Selfie ini sudah dihapus sesuai masa simpan 90 hari.',404);
 assert(typeof readPhoto==='function','Penyimpanan selfie belum tersedia.',503);
 const data=await readPhoto(event.photo_storage_key);
 assert(data&&data.length===Number(event.photo_size),'Selfie belum dapat dibaca. Coba lagi.',503);
 audit(db,user,kind==='reference'?'VIEW_REFERENCE_PHOTO':'VIEW_PHOTO','attendance_events',event.id,{employee_id:event.employee_id});
 return {event_id:event.id,mime_type:'image/jpeg',data:Buffer.from(data).toString('base64')};
}
function tokenPair(){const token=randomBytes(32).toString('hex');return {token,hash:digest(token)};}
const sharedDeviceRetired='HP bersama tidak dipakai lagi untuk absen. Daftarkan HP itu sebagai HP pribadi pemegangnya (misalnya koordinator); bawahan langsungnya bisa diabsenkan dari HP tersebut.';
const units=db=>all(db,'SELECT id,name FROM org_units WHERE is_active=1 ORDER BY name,id');
function deviceScope(db,user,deps,device,byId=null){
 const {can}=deps;
 if(device.kind==='SHARED')return can(db,user,'hr.attendance.devices',{org_unit_id:device.org_unit_id});
 const owner=byId?byId.get(device.owner_employee_id):directory(db,device.owner_employee_id)[0];
 return can(db,user,'hr.attendance.devices',{employee_id:device.owner_employee_id,org_unit_id:owner?.org_unit_id||null});
}
function sessionView(db,s){
 const devices=all(db,'SELECT * FROM attendance_devices WHERE session_id=? ORDER BY created_at',s.id).map(d=>({...deviceView(db,d),row_version:d.row_version,created_at:d.created_at}));
 const counts=new Map();for(const d of devices)if(d.status!=='REJECTED'&&d.owner)counts.set(d.owner.id,(counts.get(d.owner.id)||0)+1);
 return {id:s.id,unit:{id:s.org_unit_id,name:one(db,'SELECT name FROM org_units WHERE id=?',s.org_unit_id)?.name||''},expires_at:s.expires_at,closed_at:s.closed_at,
  open:!s.closed_at&&s.expires_at>now(),row_version:s.row_version,
  devices:devices.map(d=>({...d,duplicate_name:Boolean(d.owner&&counts.get(d.owner.id)>1)}))};
}
function deviceRow(db,d,stats){
 const v=deviceView(db,d),usage=stats.get(d.id)||{events:0,people:0,last:null};
 const ownerActive=d.kind!=='PERSONAL'||Boolean(one(db,'SELECT id FROM employees WHERE id=? AND is_active=1',d.owner_employee_id));
 // HP bersama tidak dipakai lagi untuk absen sejak 27 Nov 2026. Barisnya tetap tampil supaya
 // riwayat absen lama tetap bisa ditelusuri dan HP-nya bisa dinonaktifkan.
 return {...v,row_version:d.row_version,registered:Boolean(d.public_key),activated_at:d.activated_at||d.approved_at||null,expires_at:d.registration_expires_at||null,
  session_id:d.session_id||null,revoked_at:d.revoked_at||null,revoke_reason:d.revoke_reason||'',last_seen_at:d.last_seen_at||null,created_at:d.created_at,
  owner_active:ownerActive,retired:d.kind==='SHARED',events_7d:usage.events,people_7d:usage.people};
}
// Nomor HP pemilik (dari data pegawai) hanya dikirim saat tautan dibuat, untuk tombol WhatsApp.
function ownerPhone(db,d){
 if(d.kind!=='PERSONAL')return '';
 const digits=String(one(db,'SELECT phone FROM employees WHERE id=?',d.owner_employee_id)?.phone||'').replace(/\D/g,'');
 const phone=digits.startsWith('0')?'62'+digits.slice(1):digits.startsWith('8')?'62'+digits:digits;
 return /^62\d{8,13}$/.test(phone)?phone:'';
}
function validatePoint(b,old={}){
 const name=typeof b.name==='string'?b.name.trim().replace(/\s+/g,' '):old.name;
 assert(typeof name==='string'&&name.length>=1&&name.length<=80,'Nama titik wajib diisi (maksimal 80 karakter).');
 const lat=b.latitude===undefined?old.latitude:Number(b.latitude),lon=b.longitude===undefined?old.longitude:Number(b.longitude);
 assert(Number.isFinite(lat)&&lat>=-90&&lat<=90&&Number.isFinite(lon)&&lon>=-180&&lon<=180,'Koordinat titik tidak valid.');
 const radius=b.radius_m===undefined?(old.radius_m??attendanceRules.radiusDefault):Number(b.radius_m);
 assert(Number.isInteger(radius)&&radius>=attendanceRules.radiusMin&&radius<=attendanceRules.radiusMax,`Radius harus ${attendanceRules.radiusMin}–${attendanceRules.radiusMax} meter.`);
 const active=b.is_active===undefined?(old.is_active??1):(b.is_active===true||b.is_active===1||b.is_active==='1'?1:0);
 return {name,latitude:Math.round(lat*1e7)/1e7,longitude:Math.round(lon*1e7)/1e7,radius_m:radius,is_active:active};
}
const pointView=p=>({id:p.id,name:p.name,latitude:Number(p.latitude),longitude:Number(p.longitude),radius_m:Number(p.radius_m),is_active:Number(p.is_active)===1,row_version:p.row_version,updated_at:p.updated_at});
function workDate(value,label='Tanggal kerja'){return date(value,label);}
function reviewItems(db,scope,from,to,nowMs){
 const ids=new Set(scope.readable),data=loadRange(db,from,to,ids),owners=ownerNames(db,data.events);
 const voided=new Set(data.corrections.filter(c=>c.void_event_id).map(c=>c.void_event_id));
 const leave=new Set(data.leaveDays.map(l=>`${l.employee_id}\0${l.work_date}`));
 const reviews=new Map(all(db,'SELECT r.*,u.username reviewer FROM attendance_reviews r JOIN attendance_events e ON e.id=r.event_id LEFT JOIN users u ON u.id=r.reviewed_by WHERE e.work_date>=? AND e.work_date<=?',from,to).map(r=>[r.event_id,r]));
 const references=new Set(all(db,'SELECT employee_id FROM attendance_reference_photos').map(r=>r.employee_id));
 const limit=checkoutLimits(db);
 const byDay=new Map();
 const dayKey=row=>`${row.employee_id}\0${row.work_date}`;
 for(const event of data.events){
  const key=dayKey(event);
  if(!byDay.has(key))byDay.set(key,{events:[],corrections:[]});
  byDay.get(key).events.push(event);
 }
 for(const correction of data.corrections)byDay.get(dayKey(correction))?.corrections.push(correction);
 for(const day of byDay.values()){
  const id=day.events[0].employee_id;
  const result=dayStatus({...day,nowMs,checkoutHours:inAt=>limit(id,inAt)});
  day.status=result.status;day.inAt=result.in_at;
 }
 const items=[];
 for(const e of data.events){
  if(voided.has(e.id))continue;
  const flags=new Set(parseFlags(e.flags));
  const {status,inAt}=byDay.get(dayKey(e));
  if(e.kind==='IN'&&status==='TANPA_PULANG')flags.add('TANPA_PULANG');
  // Sama dengan Rekap: absen pulang sesudah jam masuk yang berlaku (termasuk jam masuk dari koreksi
  // atasan) tidak bertanda Tanpa absen masuk, walaupun absen masuk pasangannya disisihkan atau absen
  // lama menyimpan tanda itu. Absen pulang lama yang tercatat sebelum jam masuk tetap ditandai.
  if(e.kind==='OUT'){
   if(status==='TANPA_MASUK')flags.add('TANPA_MASUK');
   else if(inAt&&String(e.recorded_at)>inAt)flags.delete('TANPA_MASUK');
  }
  if(leave.has(`${e.employee_id}\0${e.work_date}`))flags.add('SAAT_CUTI');
  if(references.has(e.employee_id))flags.delete('TANPA_FOTO_ACUAN');
  if(!flags.size)continue;
  const review=reviews.get(e.id),person=scope.byId.get(e.employee_id);
  items.push({...eventView(e,owners),flags:[...flags],employee:view(person),has_reference:references.has(e.employee_id),
   can_review:writeAccess(scope,e.employee_id).allowed,review:review?{decision:review.decision,note:review.note||'',reviewed_at:review.reviewed_at,reviewer:review.reviewer||''}:null});
 }
 items.sort((a,b)=>b.recorded_at.localeCompare(a.recorded_at));
 // Pegawai yang sudah punya selfie tetapi belum punya foto acuan.
 const latest=new Map();for(const e of data.events)if(e.photo_storage_key&&!voided.has(e.id)&&!references.has(e.employee_id))latest.set(e.employee_id,e);
 const missing=[...latest.values()].map(e=>({employee:view(scope.byId.get(e.employee_id)),event_id:e.id,recorded_at:e.recorded_at,can_set:writeAccess(scope,e.employee_id).allowed}))
  .sort((a,b)=>a.employee.name.localeCompare(b.employee.name,'id'));
 return {items,missing_reference:missing};
}

const shiftReferenceSql = `WITH options(position_code,shift_code) AS (VALUES ${positionShiftPairs.map(() => '(?,?)').join(',')})
 SELECT p.id AS position_id, p.code AS position_code, p.name AS position_name, p.org_unit_id, ${shiftFields}
 FROM options o JOIN positions p ON p.code=o.position_code JOIN org_units u ON u.id=p.org_unit_id
 JOIN attendance_schedule_shifts s ON s.code=o.shift_code
 WHERE p.is_active=1 AND u.is_active=1 ORDER BY p.name, p.code, s.code`;
const shiftReferenceParams = positionShiftPairs.flat();

function positionShiftReferences(db, scope, user, {can}) {
 const rows = all(db, shiftReferenceSql, ...shiftReferenceParams);
 const visiblePositions = new Set(scope.people.filter(person =>
  person.is_active && !person.ambiguous && scope.readable.has(person.id)).map(person => person.position_id));
 const visibleUnits = new Set();
 for (const org_unit_id of new Set(rows.map(row => row.org_unit_id))) {
  const context = {org_unit_id};
  if ((scope.hasRead && can(db,user,'hr.attendance.read',context)) ||
      (scope.hasManage && can(db,user,'hr.attendance.manage',context))) visibleUnits.add(org_unit_id);
 }
 const positions = new Map();
 for (const {position_id,position_code,position_name,org_unit_id,...shift} of rows) {
  if (!visiblePositions.has(position_id) && !visibleUnits.has(org_unit_id)) continue;
  if (!positions.has(position_id)) positions.set(position_id,{code:position_code,name:position_name,shifts:[]});
  positions.get(position_id).shifts.push(shift);
 }
 return [...positions.values()];
}

function activeScheduleUnits(db, day) {
 return new Set(all(db, `SELECT s.org_unit_id FROM attendance_schedule_units s
  JOIN org_units u ON u.id=s.org_unit_id WHERE u.is_active=1 AND s.starts_on<=?`, day).map(row => row.org_unit_id));
}

// Posisi yang punya acuan shift tidak ikut jadwal tetap unitnya, termasuk kalender liburnya.
// Jawaban SDM 26 Nov 2026: pegawai yang memakai shift tetap masuk pada hari raya Bali.
const shiftPositionCodes = [...new Set(positionShiftPairs.map(([position]) => position))];
const shiftPositionSql = `SELECT id FROM positions WHERE code IN (${shiftPositionCodes.map(() => '?').join(',')})`;

function scheduledPeople(db, scope, units, people=scope.people) {
 const shiftPositions = new Set(all(db, shiftPositionSql, ...shiftPositionCodes).map(row => row.id));
 return people.filter(person => person.is_active && !person.ambiguous && scope.readable.has(person.id)
  && units.has(person.org_unit_id) && !shiftPositions.has(person.position_id));
}

function scheduleForDate(db, scope, day, todayDate) {
 const calendar=loadFixedSchedules(db,day,day);
 const people=day===todayDate?scope.people:directory(db,null,day);
 const rows=[];
 for (const person of people) {
  if (!person.is_active || !scope.readable.has(person.id)) continue;
  const schedule=fixedScheduleOn(calendar,person.id,day);
  if (schedule) rows.push({employee:view(person),...schedule});
 }
 rows.sort((a,b) => a.employee.name.localeCompare(b.employee.name,'id'));
 return {date:day, rows};
}

export async function attendanceRoutes({db,user,p,method,body:b={},url},deps=localDeps){
 if(p[0]!=='attendance')return undefined;
 const {has,can,audit}=deps;
 assert(!user.must_change_password,'Anda wajib mengganti password sementara terlebih dahulu.',428);
 const nowMs=Date.now();

 /* ----- Ringkasan kemampuan untuk menu ----- */
 if(p[1]==='overview'&&p.length===2&&method==='GET'){
  const scope=await scopeOf(db,user,deps);
  const canDevices=has(db,user,'hr.attendance.devices'),canSettings=can(db,user,'hr.attendance.settings',{});
  const state=one(db,'SELECT last_retention_at,last_error,deleted_photos FROM attendance_state WHERE id=1');
  // Selfie yang sudah lewat masa simpan tetapi belum terhapus (ditampilkan di Titik Absen supaya
  // pengelola tahu bila penghapusan otomatis tidak berjalan).
  const due=canSettings?Number(one(db,`SELECT count(*) n FROM attendance_events e WHERE e.photo_storage_key IS NOT NULL AND e.recorded_at<?
   AND NOT EXISTS(SELECT 1 FROM attendance_reference_photos r WHERE r.event_id=e.id)`,new Date(nowMs-attendanceRules.photoRetentionDays*DAY).toISOString())?.n||0):0;
  const todayDate=today();
  const hasScheduleTables=scheduleTablesReady(db);
  const schedule=hasScheduleTables&&scheduledPeople(db,scope,activeScheduleUnits(db,todayDate)).length>0;
  const shiftReferences=hasScheduleTables&&positionShiftReferences(db,scope,user,deps).length>0;
  return {today:todayDate,self:Boolean(user.employee_id&&scope.byId.has(user.employee_id)),employee_id:user.employee_id||null,subordinates:scope.subordinates.size,permit_approvals:Boolean(user.employee_id&&scope.byId.get(user.employee_id)?.is_active&&scope.direct.size>0),schedule,shift_references:shiftReferences,
   readable:scope.readable.size,read_scope:scope.hasRead,manage:scope.hasManage||scope.direct.size>0,devices:canDevices,settings:canSettings,
   points_ready:Number(one(db,'SELECT count(*) n FROM attendance_points WHERE is_active=1')?.n||0)>0,units:units(db),
   retention:canSettings?{last_run_at:state?.last_retention_at||null,last_error:state?.last_error||null,deleted_photos:Number(state?.deleted_photos||0),due_photos:due}:null};
 }

 /* ----- Jadwal kerja per tanggal ----- */
 if(p[1]==='schedule'&&p.length===2&&method==='GET'){
  assert(scheduleTablesReady(db),'Jadwal kerja belum tersedia.',404);
  const todayDate=today(),day=workDate(url?.searchParams.get('date')||todayDate);
  return scheduleForDate(db,await scopeOf(db,user,deps),day,todayDate);
 }
 if(p[1]==='shift-options'&&p.length===2&&method==='GET'){
  assert(scheduleTablesReady(db),'Acuan shift belum tersedia.',404);
  return {positions:positionShiftReferences(db,await scopeOf(db,user,deps),user,deps)};
 }

 /* ----- Hari ini ----- */
 if(p[1]==='today'&&p.length===2&&method==='GET'){
  const scope=await scopeOf(db,user,deps);
  const day=today(),ids=filterUnit(db,scope,url),data=loadRange(db,day,day,ids),owners=ownerNames(db,data.events);
  const calendar=loadFixedSchedules(db,day,day),limit=checkoutLimits(db);
  const rows=[];
  for(const id of ids){
   const person=scope.byId.get(id);if(!person?.is_active)continue;
   const events=data.events.filter(e=>e.employee_id===id),result=dayStatus({events,corrections:data.corrections.filter(c=>c.employee_id===id),
    note:data.notes.find(n=>n.employee_id===id)||null,leave:data.leaveDays.find(l=>l.employee_id===id)||null,nowMs,checkoutHours:inAt=>limit(id,inAt)});
   const last=events.find(e=>e.id===result.event_ids.at(-1));
   rows.push({employee:view(person),...result,timing:arrivalTiming(calendar,id,day,result.in_at,result.out_at),last_event:last?eventView(last,owners):null,can_manage:writeAccess(scope,id).allowed,self:id===user.employee_id});
  }
  rows.sort((a,b)=>a.employee.name.localeCompare(b.employee.name,'id'));
  return {date:day,rows};
 }

 /* ----- Rekap rentang tanggal ----- */
 if(p[1]==='recap'&&p.length===2&&method==='GET'){
  const scope=await scopeOf(db,user,deps);
  const r=range(url),ids=filterUnit(db,scope,url),data=loadRange(db,r.from,r.to,ids);
  const withEvents=new Set(data.events.map(x=>x.employee_id));
  const people=[...ids].map(id=>scope.byId.get(id)).filter(e=>e&&(e.is_active||withEvents.has(e.id)));
  const recap=buildRecap({employees:people,...data,from:r.from,to:r.to,nowMs,checkoutLimit:checkoutLimits(db)});
  const detail=url?.searchParams.get('detail')==='1';
  if(detail) {
   const calendar=loadFixedSchedules(db,r.from,r.to);
   for(const person of recap) for(const day of person.days) day.timing=arrivalTiming(calendar,person.employee_id,day.date,day.in_at,day.out_at);
  }
  return {from:r.from,to:r.to,employees:recap.map(x=>({employee:view(scope.byId.get(x.employee_id)),summary:x.summary,can_manage:writeAccess(scope,x.employee_id).allowed,...(detail?{days:x.days}:{})}))
   .sort((a,b)=>a.employee.name.localeCompare(b.employee.name,'id'))};
 }
 if(p[1]==='recap'&&p.length===3&&method==='GET'){
  const scope=await scopeOf(db,user,deps),id=p[2];
  assert(scope.readable.has(id),'Akses data absen pegawai ini ditolak.',403);
  const r=range(url),person=scope.byId.get(id),data=loadRange(db,r.from,r.to,new Set([id])),owners=ownerNames(db,data.events);
  const [recap]=buildRecap({employees:[person],...data,from:r.from,to:r.to,nowMs,checkoutLimit:checkoutLimits(db,{employeeId:id})});
  const calendar=loadFixedSchedules(db,r.from,r.to,id);
  for(const day of recap.days) day.timing=arrivalTiming(calendar,id,day.date,day.in_at,day.out_at);
  const access=writeAccess(scope,id),names=new Map();
  for(const uid of new Set([...data.corrections,...data.notes].map(x=>x.created_by)))names.set(uid,one(db,'SELECT username FROM users WHERE id=?',uid)?.username||'');
  const reference=one(db,'SELECT event_id,set_at FROM attendance_reference_photos WHERE employee_id=?',id);
  return {employee:view(person),from:r.from,to:r.to,days:recap.days,summary:recap.summary,
   events:data.events.map(e=>eventView(e,owners)),
   corrections:data.corrections.map(c=>({id:c.id,work_date:c.work_date,in_at:c.in_at,out_at:c.out_at,void_event_id:c.void_event_id,reason:c.reason,created_at:c.created_at,created_by:names.get(c.created_by)||'',row_version:c.row_version})),
   notes:data.notes.map(n=>({id:n.id,work_date:n.work_date,kind:n.kind,note:n.note||'',created_at:n.created_at,created_by:names.get(n.created_by)||'',row_version:n.row_version})),
   reference:reference?{event_id:reference.event_id,set_at:reference.set_at}:null,
   can_manage:access.allowed,manager:access.manager,correction_from:access.manager?null:shiftDay(today(),-attendanceRules.correctionDays)};
 }

 /* ----- Perlu dicek ----- */
 if(p[1]==='review'&&p.length===2&&method==='GET'){
  const scope=await scopeOf(db,user,deps);
  const r=range(url,{maxDays:attendanceRules.reviewDays,defaultFrom:shiftDay(today(),-13)});
  const status=url?.searchParams.get('status')||'open';
  assert(['open','all'].includes(status),'Saringan tidak valid.');
  const result=reviewItems(db,scope,r.from,r.to,nowMs);
  return {from:r.from,to:r.to,items:status==='open'?result.items.filter(i=>!i.review):result.items,missing_reference:result.missing_reference};
 }

 /* ----- Selfie dan foto acuan (satu per satu, lewat antrean API) ----- */
 if(p[1]==='photos'&&p.length===3&&method==='GET'){
  const scope=await scopeOf(db,user,deps);
  return await photoOf(db,user,deps,one(db,'SELECT * FROM attendance_events WHERE id=?',p[2]),scope,'event');
 }
 if(p[1]==='references'&&p.length===3&&method==='GET'){
  const scope=await scopeOf(db,user,deps);
  assert(scope.readable.has(p[2]),'Akses foto ditolak.',403);
  const ref=one(db,'SELECT event_id FROM attendance_reference_photos WHERE employee_id=?',p[2]);
  assert(ref,'Pegawai ini belum punya foto acuan.',404);
  return await photoOf(db,user,deps,one(db,'SELECT * FROM attendance_events WHERE id=?',ref.event_id),scope,'reference');
 }
 if(p[1]==='references'&&p.length===2&&method==='POST'){
  const event=one(db,'SELECT * FROM attendance_events WHERE id=?',typeof b.event_id==='string'?b.event_id:'');
  assert(event&&event.employee_id===b.employee_id,'Selfie tidak sesuai dengan pegawai.',422);
  await targetAccess(db,user,deps,event.employee_id);
  assert(event.photo_storage_key,'Selfie ini sudah dihapus. Pilih selfie lain.',409);
  return tx(db,()=>{
   const old=one(db,'SELECT * FROM attendance_reference_photos WHERE employee_id=?',event.employee_id);
   const row=old?update(db,'attendance_reference_photos',old.id,old.row_version,{event_id:event.id,set_by:user.id,set_at:now()}):insert(db,'attendance_reference_photos',{employee_id:event.employee_id,event_id:event.id,set_by:user.id,set_at:now()});
   audit(db,user,old?'REPLACE_REFERENCE':'SET_REFERENCE','attendance_reference_photos',row.id,{employee_id:event.employee_id,event_id:event.id});
   return {employee_id:row.employee_id,event_id:row.event_id,set_at:row.set_at};
  });
 }

 /* ----- Tinjauan absen bertanda ----- */
 if(p[1]==='reviews'&&p.length===2&&method==='POST'){
  const event=one(db,'SELECT * FROM attendance_events WHERE id=?',typeof b.event_id==='string'?b.event_id:'');assert(event,'Absen tidak ditemukan.',404);
  await targetAccess(db,user,deps,event.employee_id,'Hanya atasan langsung atau Pengelola Absensi yang dapat menilai absen ini.');
  assert(['SESUAI','KLARIFIKASI'].includes(b.decision),'Pilih Sesuai atau Perlu klarifikasi.');
  const note=typeof b.note==='string'?b.note.trim().slice(0,500):'';
  assert(b.decision!=='KLARIFIKASI'||note.length>=3,'Tuliskan hal yang perlu diklarifikasi.');
  return tx(db,()=>{
   const old=one(db,'SELECT * FROM attendance_reviews WHERE event_id=?',event.id);
   const values={decision:b.decision,note:note||null,reviewed_by:user.id,reviewed_at:now()};
   const row=old?update(db,'attendance_reviews',old.id,old.row_version,values):insert(db,'attendance_reviews',{event_id:event.id,...values});
   audit(db,user,'REVIEW','attendance_events',event.id,{decision:b.decision});
   return {event_id:event.id,decision:row.decision,note:row.note||'',reviewed_at:row.reviewed_at};
  });
 }

 /* ----- Persetujuan izin oleh atasan langsung yang berlaku saat ini ----- */
 if(p[1]==='permits'&&p.length===2&&method==='GET'){
  const scope=await scopeOf(db,user,deps);
  const ids=scope.byId.get(user.employee_id)?.is_active?[...scope.direct].filter(id=>scope.byId.get(id)?.is_active):[];
  if(!ids.length)return {items:[]};
  const placeholders=ids.map(()=>'?').join(',');
  const rows=all(db,`SELECT id,employee_id,work_date,reason,row_version FROM attendance_permit_requests WHERE status='PENDING' AND employee_id IN (${placeholders}) ORDER BY created_at,id`,...ids);
  return {items:rows.map(row=>({...row,employee:view(scope.byId.get(row.employee_id))}))};
 }
 if(p[1]==='permits'&&p.length===4&&p[3]==='decision'&&method==='POST'){
  assert(['APPROVED','REJECTED'].includes(b.status),'Pilih Setujui atau Tolak.');
  return tx(db,()=>{
   const row=one(db,'SELECT * FROM attendance_permit_requests WHERE id=?',p[2]);
   const person=row&&directory(db,row.employee_id)[0];
   assert(person?.is_active&&!person.ambiguous&&user.employee_id&&directory(db,user.employee_id)[0]?.is_active&&person.id!==user.employee_id&&person.supervisor_employee_id===user.employee_id,'Pengajuan tidak tersedia untuk akun ini.',403);
   assert(row.status==='PENDING','Pengajuan ini sudah diputuskan.',409);
   let noteId=null;
   if(b.status==='APPROVED'){
    assert(!one(db,'SELECT id FROM attendance_day_notes WHERE employee_id=? AND work_date=? AND revoked_at IS NULL',person.id,row.work_date),'Tanggal ini sudah memiliki keterangan absensi.',409);
    assert(!activeLeaveOn(db,person.id,row.work_date),'Pegawai ini sudah punya cuti pada tanggal itu, menunggu atau disetujui. Tolak izin ini, atau tolak/batalkan cutinya lebih dulu.',409);
    noteId=insert(db,'attendance_day_notes',{employee_id:person.id,work_date:row.work_date,kind:'IZIN',note:row.reason,created_by:user.id}).id;
   }
   update(db,'attendance_permit_requests',row.id,b.row_version,{status:b.status,decided_by:user.id,decided_at:now(),day_note_id:noteId});
   audit(db,user,b.status,'attendance_permit_requests',row.id,{employee_id:person.id,work_date:row.work_date,day_note_id:noteId});
   return {id:row.id,status:b.status};
  });
 }

 /* ----- Keterangan harian ----- */
 if(p[1]==='notes'&&p.length===2&&method==='POST'){
  await targetAccess(db,user,deps,b.employee_id);
  const day=workDate(b.work_date);
  assert(day<=shiftDay(today(),31),'Keterangan paling jauh 31 hari ke depan.');
  assert(['IZIN','SAKIT','DINAS_LUAR'].includes(b.kind),'Pilih Izin, Sakit, atau Dinas luar.');
  const note=typeof b.note==='string'?b.note.trim().slice(0,500):'';
  return tx(db,()=>{
   // Kunci yang sama dengan pengajuan cuti dan izin dari HP, yang tidak memakai kunci global portal.
   // Tanpa ini, keduanya bisa lolos pemeriksaan di bawah pada saat yang sama.
   if(typeof db.query==='function')one(db,'SELECT pg_advisory_xact_lock(hashtextextended(?,0))',`portal.permit:${b.employee_id}`);
   assert(!one(db,'SELECT id FROM attendance_day_notes WHERE employee_id=? AND work_date=? AND revoked_at IS NULL',b.employee_id,day),'Tanggal ini sudah punya keterangan. Cabut dulu bila ingin mengganti.',409);
   assert(b.kind!=='IZIN'||!activeLeaveOn(db,b.employee_id,day),'Pegawai ini sudah punya cuti pada tanggal itu, menunggu atau disetujui. Tolak atau batalkan cutinya dulu bila ingin mencatat izin.',409);
   const row=insert(db,'attendance_day_notes',{employee_id:b.employee_id,work_date:day,kind:b.kind,note:note||null,created_by:user.id});
   audit(db,user,'CREATE','attendance_day_notes',row.id,{employee_id:b.employee_id,work_date:day,kind:b.kind});
   return {id:row.id,work_date:row.work_date,kind:row.kind,note:row.note||'',row_version:row.row_version};
  });
 }
 if(p[1]==='notes'&&p.length===4&&p[3]==='revoke'&&method==='POST'){
  const row=one(db,'SELECT * FROM attendance_day_notes WHERE id=?',p[2]);assert(row&&!row.revoked_at,'Keterangan tidak ditemukan.',404);
  await targetAccess(db,user,deps,row.employee_id);
  return tx(db,()=>{const next=update(db,'attendance_day_notes',row.id,b.row_version,{revoked_at:now(),revoked_by:user.id});audit(db,user,'REVOKE','attendance_day_notes',row.id,{employee_id:row.employee_id,work_date:row.work_date});return {id:next.id,revoked:true};});
 }

 /* ----- Koreksi jam ----- */
 if(p[1]==='corrections'&&p.length===2&&method==='POST'){
  const access=await targetAccess(db,user,deps,b.employee_id);
  const day=workDate(b.work_date);
  assert(day<=today(),'Koreksi hanya untuk tanggal yang sudah lewat atau hari ini.');
  if(!access.manager)assert(day>=shiftDay(today(),-attendanceRules.correctionDays),`Atasan dapat mengoreksi paling lambat ${attendanceRules.correctionDays} hari setelah tanggal kerja. Setelah itu hubungi Pengelola Absensi.`,403);
  const reason=typeof b.reason==='string'?b.reason.trim():'';
  assert(reason.length>=3&&reason.length<=500,'Alasan koreksi wajib diisi (3–500 karakter).');
  const inAt=b.in_at?instant(b.in_at):null,outAt=b.out_at?instant(b.out_at):null;
  if(inAt)assert(witaDate(Date.parse(inAt))===day,'Jam masuk harus pada tanggal kerja yang sama.');
  if(outAt)assert([day,shiftDay(day,1)].includes(witaDate(Date.parse(outAt))),'Jam pulang harus pada tanggal kerja atau sehari sesudahnya.');
  assert(!inAt||!outAt||inAt<outAt,'Jam pulang harus sesudah jam masuk.');
  assert(!inAt||Date.parse(inAt)<=nowMs+5*60000,'Jam masuk belum terjadi.');
  assert(!outAt||Date.parse(outAt)<=nowMs+5*60000,'Jam pulang belum terjadi.');
  let voidId=null;
  if(b.void_event_id){
   const event=one(db,'SELECT * FROM attendance_events WHERE id=?',String(b.void_event_id));
   assert(event&&event.employee_id===b.employee_id&&event.work_date===day,'Absen yang disisihkan harus milik pegawai ini pada tanggal yang sama.',422);
   voidId=event.id;
  }
  assert(inAt||outAt||voidId,'Isi jam masuk, jam pulang, atau pilih absen yang disisihkan.');
  return tx(db,()=>{
   if(typeof db.query==='function')one(db,'SELECT pg_advisory_xact_lock(hashtextextended(?,0))',`portal.attendance:${b.employee_id}`);
   if(voidId)assert(!one(db,'SELECT id FROM attendance_corrections WHERE void_event_id=? AND revoked_at IS NULL',voidId),'Absen ini sudah disisihkan.',409);
   const row=insert(db,'attendance_corrections',{employee_id:b.employee_id,work_date:day,in_at:inAt,out_at:outAt,void_event_id:voidId,reason,created_by:user.id});
   audit(db,user,'CREATE','attendance_corrections',row.id,{employee_id:b.employee_id,work_date:day,in_at:inAt,out_at:outAt,void_event_id:voidId},reason);
   return {id:row.id,work_date:row.work_date,row_version:row.row_version};
  });
 }
 if(p[1]==='corrections'&&p.length===4&&p[3]==='revoke'&&method==='POST'){
  const row=one(db,'SELECT * FROM attendance_corrections WHERE id=?',p[2]);assert(row&&!row.revoked_at,'Koreksi tidak ditemukan.',404);
  const access=await targetAccess(db,user,deps,row.employee_id);
  if(!access.manager)assert(row.work_date>=shiftDay(today(),-attendanceRules.correctionDays),'Koreksi lama hanya dapat dicabut Pengelola Absensi.',403);
  return tx(db,()=>{
   if(typeof db.query==='function')one(db,'SELECT pg_advisory_xact_lock(hashtextextended(?,0))',`portal.attendance:${row.employee_id}`);
   if(row.void_event_id){
    // The event history is available before the migration that adds attendance_current_pairs.
    const replacement=one(db,`SELECT replacement.id FROM attendance_events original
     JOIN attendance_events replacement ON replacement.pair_event_id=original.pair_event_id AND replacement.id<>original.id
     WHERE original.id=?
      AND NOT EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.void_event_id=replacement.id AND c.revoked_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.void_event_id=original.id AND c.id<>? AND c.revoked_at IS NULL)
     LIMIT 1`,row.void_event_id,row.id);
    assert(!replacement,'Absen masuk ini sudah memiliki absen pulang pengganti. Sisihkan absen pengganti sebelum mencabut koreksi.',409);
   }
   const next=update(db,'attendance_corrections',row.id,b.row_version,{revoked_at:now(),revoked_by:user.id});
   audit(db,user,'REVOKE','attendance_corrections',row.id,{employee_id:row.employee_id,work_date:row.work_date});
   return {id:next.id,revoked:true};
  });
 }

 /* ----- Ekspor (Excel dibuat di peramban; server mencatat audit) ----- */
 if(p[1]==='exports'&&p.length===2&&method==='POST'){
  assert(['recap','detail'].includes(b.kind),'Jenis ekspor tidak valid.');
  const from=date(b.from,'Tanggal mulai'),to=date(b.to,'Tanggal akhir');assert(from<=to,'Rentang tanggal tidak valid.');
  const rows=Number(b.rows);assert(Number.isInteger(rows)&&rows>=0&&rows<=200000,'Jumlah baris tidak valid.');
  const allowed=Boolean(user.employee_id)||has(db,user,'hr.attendance.read')||has(db,user,'hr.attendance.manage');
  assert(allowed,'Akses ekspor absensi ditolak.',403);
  return tx(db,()=>{audit(db,user,'EXPORT','attendance_'+b.kind,`${from}..${to}`,{row_count:rows});return {ok:true};});
 }

 /* ----- Titik absen ----- */
 if(p[1]==='outside-access'&&p.length===3&&method==='PATCH'){
  assert(can(db,user,'hr.attendance.settings',{}),'Hanya Pengelola Absensi dengan cakupan seluruh organisasi yang dapat mengubah akses luar area.',403);
  assert(typeof b.allowed==='boolean','Pilih status akses luar area.');
  const changedMessage='Daftar akses sudah berubah. Muat ulang sebelum menyimpan.';
  return tx(db,()=>{
   const employee=one(db,'SELECT id,is_active FROM employees WHERE id=?',p[2]);
   assert(employee,'Pegawai tidak ditemukan.',404);
   assert(!b.allowed||Number(employee.is_active)===1,'Akses hanya dapat diberikan kepada pegawai aktif.');
   const current=outsideOfficePolicy(db);
   assert(b.version===current.version,changedMessage,409);
   const ids=new Set(current.employee_ids);
   if(ids.has(employee.id)===b.allowed)return {version:current.version,allowed:b.allowed};
   if(b.allowed)ids.add(employee.id);else ids.delete(employee.id);
   const version=current.version+1,value=JSON.stringify({version,employee_ids:[...ids].sort()});
   const result=current.raw===null
    ?run(db,'INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING',outsideOfficePolicyKey,value)
    :run(db,'UPDATE app_settings SET value=? WHERE key=? AND value=?',value,outsideOfficePolicyKey,current.raw);
   assert(result.changes===1,changedMessage,409);
   audit(db,user,b.allowed?'GRANT_OUTSIDE_OFFICE':'REVOKE_OUTSIDE_OFFICE','employees',employee.id,{allowed:b.allowed});
   return {version,allowed:b.allowed};
  });
 }
 if(p[1]==='points'){
  const manage=can(db,user,'hr.attendance.settings',{});
  if(p.length===2&&method==='GET'){
   assert(manage||has(db,user,'hr.attendance.devices')||has(db,user,'hr.attendance.read')||has(db,user,'hr.attendance.manage'),'Akses titik absen ditolak.',403);
   const result={points:all(db,'SELECT * FROM attendance_points ORDER BY is_active DESC,name,id').map(pointView),can_manage:manage};
   if(manage){
    const policy=outsideOfficePolicy(db),grants=new Set(policy.employee_ids);
    result.outside_access={version:policy.version,people:directory(db).filter(e=>e.is_active||grants.has(e.id)).map(e=>({...view(e),allowed:grants.has(e.id)}))};
   }
   return result;
  }
  assert(manage,'Hanya Pengelola Absensi (cakupan seluruh organisasi) yang dapat mengubah titik absen.',403);
  if(p.length===2&&method==='POST')return tx(db,()=>{const row=insert(db,'attendance_points',{...validatePoint(b),created_by:user.id});audit(db,user,'CREATE','attendance_points',row.id,{name:row.name,radius_m:row.radius_m});return pointView(row);});
  if(p.length===3&&method==='PATCH'){
   const old=one(db,'SELECT * FROM attendance_points WHERE id=?',p[2]);assert(old,'Titik tidak ditemukan.',404);
   return tx(db,()=>{const row=update(db,'attendance_points',old.id,b.row_version,validatePoint(b,old));audit(db,user,'UPDATE','attendance_points',row.id,{name:row.name,radius_m:row.radius_m,is_active:row.is_active});return pointView(row);});
  }
 }

 /* ----- HP Absen dan sesi pendaftaran ----- */
 if(['devices','sessions','people'].includes(p[1])){
  assert(has(db,user,'hr.attendance.devices'),'Akses pendaftaran HP absen ditolak.',403);
  if(p[1]==='people'&&p.length===2&&method==='GET'){
   const list=[],everyone=can(db,user,'hr.attendance.devices',{});
   for(const e of directory(db))if(e.is_active&&(everyone||can(db,user,'hr.attendance.devices',{employee_id:e.id,org_unit_id:e.org_unit_id})))list.push(view(e));
   return {people:list};
  }
  if(p[1]==='devices'&&p.length===2&&method==='GET'){
   const since=new Date(nowMs-7*DAY).toISOString(),byId=new Map(directory(db).map(e=>[e.id,e]));
   const stats=new Map(all(db,'SELECT device_id,count(*) events,count(DISTINCT employee_id) people,max(recorded_at) last FROM attendance_events WHERE recorded_at>=? GROUP BY device_id',since).map(r=>[r.device_id,{events:Number(r.events),people:Number(r.people),last:r.last}]));
   const devices=[];
   for(const d of all(db,"SELECT * FROM attendance_devices WHERE session_id IS NULL OR status<>'PENDING' ORDER BY created_at DESC"))if(deviceScope(db,user,deps,d,byId))devices.push(deviceRow(db,d,stats));
   const sessions=[];
   for(const s of all(db,'SELECT * FROM attendance_registration_sessions WHERE closed_at IS NULL AND expires_at>? ORDER BY created_at DESC',now()))if(can(db,user,'hr.attendance.devices',{org_unit_id:s.org_unit_id}))sessions.push(sessionView(db,s));
   return {devices,sessions,units:units(db)};
  }
  if(p[1]==='devices'&&p.length===2&&method==='POST'){
   // Hanya HP pribadi (keputusan 27 Nov 2026): HP koordinator/pos didaftarkan sebagai HP
   // pribadi pemegangnya, sehingga bawahan langsungnya bisa diabsenkan dari HP itu.
   assert(b.kind!=='SHARED',sharedDeviceRetired,422);
   assert(b.kind==='PERSONAL','Pilih HP pribadi.');
   const [owner]=typeof b.owner_employee_id==='string'?directory(db,b.owner_employee_id):[];
   assert(owner&&owner.is_active,'Pilih pemilik HP dari pegawai aktif.',422);
   assert(can(db,user,'hr.attendance.devices',{employee_id:owner.id,org_unit_id:owner.org_unit_id}),'Pegawai ini di luar cakupan unit Anda.',403);
   const values={kind:'PERSONAL',owner_employee_id:owner.id,org_unit_id:null,label:null};
   const {token,hash}=tokenPair(),expires=new Date(nowMs+attendanceRules.registrationDays*DAY).toISOString();
   return tx(db,()=>{
    const row=insert(db,'attendance_devices',{...values,status:'PENDING',registration_token_hash:hash,registration_expires_at:expires,created_by:user.id});
    audit(db,user,'CREATE','attendance_devices',row.id,{kind:row.kind,owner_employee_id:row.owner_employee_id,org_unit_id:row.org_unit_id});
    return {device:deviceRow(db,row,new Map()),token,expires_at:expires,phone:ownerPhone(db,row)};
   });
  }
  if(p[1]==='devices'&&p.length===4&&method==='POST'){
   const d=one(db,'SELECT * FROM attendance_devices WHERE id=?',p[2]);assert(d,'HP tidak ditemukan.',404);
   assert(deviceScope(db,user,deps,d),'HP ini di luar cakupan unit Anda.',403);
   assert(b.row_version===d.row_version,'Data HP sudah berubah. Muat ulang halaman HP Absen.',409);
   if(p[3]==='link'){
    assert(d.kind!=='SHARED',sharedDeviceRetired,409);
    assert(d.status==='PENDING'&&!d.public_key&&!d.session_id,'Tautan baru hanya untuk HP yang belum mendaftar.',409);
    const {token,hash}=tokenPair(),expires=new Date(nowMs+attendanceRules.registrationDays*DAY).toISOString();
    return tx(db,()=>{const row=update(db,'attendance_devices',d.id,d.row_version,{registration_token_hash:hash,registration_expires_at:expires});audit(db,user,'ROTATE_LINK','attendance_devices',d.id);return {device:deviceRow(db,row,new Map()),token,expires_at:expires,phone:ownerPhone(db,row)};});
   }
   if(p[3]==='approve'||p[3]==='reject'){
    assert(d.status==='PENDING'&&d.session_id&&d.public_key,'HP ini tidak sedang menunggu persetujuan.',409);
    const session=one(db,'SELECT * FROM attendance_registration_sessions WHERE id=?',d.session_id);
    if(p[3]==='approve')assert(session&&!session.closed_at&&session.expires_at>now(),'Sesi pendaftaran sudah berakhir. Buka sesi baru.',409);
    return tx(db,()=>{
     const row=update(db,'attendance_devices',d.id,d.row_version,p[3]==='approve'?{status:'ACTIVE',approved_by:user.id,approved_at:now()}:{status:'REJECTED',revoked_by:user.id,revoked_at:now(),revoke_reason:'Ditolak saat sesi pendaftaran'});
     audit(db,user,p[3]==='approve'?'APPROVE':'REJECT','attendance_devices',d.id,{session_id:d.session_id});
     return {device:deviceRow(db,row,new Map())};
    });
   }
   if(p[3]==='revoke'){
    assert(['PENDING','ACTIVE'].includes(d.status),'HP ini sudah tidak aktif.',409);
    const reason=typeof b.reason==='string'?b.reason.trim():'';assert(reason.length>=3&&reason.length<=300,'Tuliskan alasan menonaktifkan HP (misalnya HP hilang).');
    return tx(db,()=>{const row=update(db,'attendance_devices',d.id,d.row_version,{status:'REVOKED',revoked_by:user.id,revoked_at:now(),revoke_reason:reason,registration_token_hash:null});audit(db,user,'REVOKE','attendance_devices',d.id,{},reason);return {device:deviceRow(db,row,new Map())};});
   }
  }
  if(p[1]==='sessions'&&p.length===2&&method==='POST'){
   const unit=one(db,'SELECT id FROM org_units WHERE id=? AND is_active=1',typeof b.org_unit_id==='string'?b.org_unit_id:'');assert(unit,'Pilih unit untuk sesi pendaftaran.',422);
   assert(can(db,user,'hr.attendance.devices',{org_unit_id:unit.id}),'Unit ini di luar cakupan Anda.',403);
   const minutes=b.minutes===undefined?attendanceRules.sessionMinutesMax:Number(b.minutes);
   assert(Number.isInteger(minutes)&&minutes>=5&&minutes<=attendanceRules.sessionMinutesMax,`Lama sesi 5–${attendanceRules.sessionMinutesMax} menit.`);
   const {token,hash}=tokenPair();
   return tx(db,()=>{
    const row=insert(db,'attendance_registration_sessions',{org_unit_id:unit.id,token_hash:hash,expires_at:new Date(nowMs+minutes*60000).toISOString(),created_by:user.id});
    audit(db,user,'OPEN_SESSION','attendance_registration_sessions',row.id,{org_unit_id:unit.id,minutes});
    return {session:sessionView(db,row),token};
   });
  }
  if(p[1]==='sessions'&&p.length>=3){
   const s=one(db,'SELECT * FROM attendance_registration_sessions WHERE id=?',p[2]);assert(s,'Sesi tidak ditemukan.',404);
   assert(can(db,user,'hr.attendance.devices',{org_unit_id:s.org_unit_id}),'Sesi ini di luar cakupan Anda.',403);
   if(p.length===3&&method==='GET')return {session:sessionView(db,s)};
   if(p.length===4&&p[3]==='close'&&method==='POST'){
    assert(!s.closed_at,'Sesi sudah ditutup.',409);
    return tx(db,()=>{
     const row=update(db,'attendance_registration_sessions',s.id,b.row_version,{closed_at:now(),closed_by:user.id});
     const rejected=run(db,"UPDATE attendance_devices SET status='REJECTED',revoked_by=?,revoked_at=?,revoke_reason=?,updated_at=?,row_version=row_version+1 WHERE session_id=? AND status='PENDING'",user.id,now(),'Sesi ditutup sebelum disetujui',now(),s.id).changes;
     audit(db,user,'CLOSE_SESSION','attendance_registration_sessions',s.id,{rejected});
     return {session:sessionView(db,row)};
    });
   }
  }
 }
 assert(false,'Alamat API tidak ditemukan.',404);
}
