import {loadFixedSchedules,arrivalTiming,nightShiftPositions} from './attendance-schedule.mjs';
import {Buffer} from 'node:buffer';
import {createHash,randomUUID} from 'node:crypto';
import {all,one,run,insert,update,audit,assert,date,now,AppError} from './db.mjs';
import {digest} from './auth.mjs';
import {birthdaysToday,birthdayPhoto,photoResponse} from './birthdays.mjs';
import {attendanceRules,witaDate,shiftDay,matchPoint,jumped,signatureMessage,cleanPublicKey,keyThumbprint,importPublicKey,verifySignature,checkoutHoursFor,withinCheckout,effectiveAttendance} from './attendance-rules.mjs';

// Halaman absen /absen/ (tanpa login). Yang didaftarkan adalah HP: setiap HP terdaftar
// memegang kunci privat yang tidak bisa diekspor, dan setiap permintaan ditandatangani.
// Untuk mencegah titip absen (keputusan pemilik 27 Nov 2026), absen hanya dari HP pribadi:
//   - pemilik HP absen untuk dirinya sendiri;
//   - atasan bisa mengabsenkan bawahan langsungnya dari HP pribadi;
//   - Kepala Urusan juga bisa mengabsenkan bawahan tidak langsung dalam rantainya;
//   - HP bersama (HP pos/koordinator tanpa pemilik) tidak dipakai lagi untuk absen.
// Atasan langsung mengikuti penempatan utama yang berlaku hari ini (WITA), sama dengan
// hak koreksi dan keterangan di portal.
//
// Setiap permintaan memakai beberapa transaksi pendek TANPA kunci global portal:
//   1. batas frekuensi per IP dan per HP;
//   2. pemeriksaan HP + tanda tangan (WebCrypto, di luar transaksi);
//   3. absen: pemeriksaan awal → unggah selfie DI LUAR transaksi → simpan di bawah kunci
//      per pegawai (pemanggil mengunci 'portal.attendance:<employee_id>').
export const attendanceFormActions=Object.freeze(['registration','register','session','session-register','context','search','person','check-location','submit','permits','request-permit','leave-context','leave-preview','leave-submit','leave-cancel','notification-count','notifications','notifications-read','push-subscribe','push-unsubscribe','birthdays','birthday-photo']);
const signedActions=new Set(['context','search','person','check-location','submit','permits','request-permit','leave-context','leave-preview','leave-submit','leave-cancel','notification-count','notifications','notifications-read','push-subscribe','push-unsubscribe','birthdays','birthday-photo']);
export const attendanceFormLimits=Object.freeze({windowMinutes:10,
 ip:{registration:60,register:30,session:300,'session-register':120,context:1500,search:800,person:2000,'check-location':800,submit:800,permits:800,'request-permit':300,'leave-context':300,'leave-preview':120,'leave-submit':60,'leave-cancel':60,'notification-count':800,notifications:800,'notifications-read':800,'push-subscribe':120,'push-unsubscribe':120,birthdays:800,'birthday-photo':2000},
 device:{context:120,search:120,person:300,'check-location':120,submit:60,permits:120,'request-permit':30,'leave-context':60,'leave-preview':60,'leave-submit':15,'leave-cancel':15,'notification-count':120,notifications:90,'notifications-read':120,'push-subscribe':12,'push-unsubscribe':12,birthdays:60,'birthday-photo':120},sharedDevice:{context:300,search:300,person:900,'check-location':300,submit:150,permits:120,'request-permit':30,'leave-context':60,'leave-preview':60,'leave-submit':15,'leave-cancel':15,'notification-count':120,notifications:90,'notifications-read':120,'push-subscribe':12,'push-unsubscribe':12,birthdays:60,'birthday-photo':120}});
export const invalidRegistration='Tautan pendaftaran tidak aktif atau sudah dipakai. Minta tautan baru kepada SDM atau koordinator.';
export const invalidSession='Sesi pendaftaran sudah ditutup. Minta tautan sesi yang baru kepada SDM.';
export const unknownDevice='HP ini belum terdaftar untuk absen. Minta SDM atau koordinator mendaftarkannya.';
export const sharedRetired='HP bersama tidak dipakai lagi untuk absen. Absen di HP sendiri, atau minta atasan langsung mengabsenkan Anda dari HP pribadinya.';
export const sharedRetiredLink='Tautan ini untuk HP bersama, yang tidak dipakai lagi untuk absen. Minta SDM atau koordinator membuat tautan HP pribadi.';
const outsideReportingScope='Pegawai ini berada di luar daftar bawahan yang bisa Anda absenkan. Minta pegawai absen di HP sendiri atau melalui atasan yang berwenang.';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tokenPattern=/^[a-f0-9]{64}$/;
const HOUR=3600000;

// Satu pernyataan atomik di SQLite dan PostgreSQL: aman tanpa kunci global.
function takeSlot(db,key,limit){
 const stamp=now(),cutoff=new Date(Date.now()-attendanceFormLimits.windowMinutes*60000).toISOString();
 const row=one(db,`INSERT INTO attendance_rate_limits(id,window_start,hits) VALUES(?,?,1)
  ON CONFLICT(id) DO UPDATE SET hits=CASE WHEN attendance_rate_limits.window_start<? THEN 1 ELSE attendance_rate_limits.hits+1 END,
  window_start=CASE WHEN attendance_rate_limits.window_start<? THEN excluded.window_start ELSE attendance_rate_limits.window_start END
  RETURNING hits`,digest(key),stamp,cutoff,cutoff);
 return Number(row.hits)<=limit;
}
export function takeAttendanceIpSlot(db,action,clientIp){
 assert(attendanceFormActions.includes(action),'Alamat tidak ditemukan.',404);
 assert(typeof clientIp==='string'&&clientIp.length<=45&&/^[a-f0-9:.]+$/i.test(clientIp),'Permintaan tidak valid.',400);
 run(db,'DELETE FROM attendance_rate_limits WHERE window_start<?',new Date(Date.now()-24*HOUR).toISOString());
 return takeSlot(db,`absen\0${action}\0ip\0${clientIp}`,attendanceFormLimits.ip[action]);
}
function takeDeviceSlot(db,action,device){
 const limits=device.kind==='SHARED'?attendanceFormLimits.sharedDevice:attendanceFormLimits.device;
 return takeSlot(db,`absen\0${action}\0device\0${device.id}`,limits[action]);
}

/* ---------- Data pegawai untuk HP absen (nama, jabatan, unit saja) ---------- */
const peopleSql=`SELECT e.id,e.full_name,e.is_active,ep.supervisor_employee_id,p.org_unit_id,p.name position_name,p.is_active position_active,u.name unit_name
 FROM employees e
 LEFT JOIN employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1 AND ep.valid_from<=? AND (ep.valid_to IS NULL OR ep.valid_to>=?)
 LEFT JOIN positions p ON p.id=ep.position_id LEFT JOIN org_units u ON u.id=p.org_unit_id`;
function groupPeople(rows){
 const map=new Map();
 for(const r of rows){const list=map.get(r.id)||[];list.push(r);map.set(r.id,list);}
 return [...map.values()].map(list=>({...list[0],ambiguous:list.length!==1}));
}
export function attendancePeople(db,where='',...args){
 const day=witaDate(Date.now());
 return groupPeople(all(db,`${peopleSql} WHERE e.is_active=1${where?` AND ${where}`:''} ORDER BY e.full_name,e.id`,day,day,...args));
}
export const personView=p=>p&&({id:p.id,name:p.full_name,position:p.position_name||'',unit:p.unit_name||''});
const canRecordIndirectReports=owner=>Boolean(owner&&!owner.ambiguous&&Number(owner.position_active)===1&&/^kepala\s+urusan(?:\s|$)/i.test(owner.position_name));
const indexPeople=people=>new Map(people.map(person=>[person.id,person]));
function mayRecordFor(owner,person,directory){
 if(!owner||!person)return false;
 if(person.id===owner.id)return true;
 if(person.ambiguous)return false;
 if(person.supervisor_employee_id===owner.id)return true;
 if(!directory||!canRecordIndirectReports(owner))return false;
 // Rantai hanya melewati pegawai aktif dengan satu penempatan utama yang berlaku.
 const visited=new Set([person.id]);
 let supervisorId=person.supervisor_employee_id;
 while(supervisorId&&!visited.has(supervisorId)){
  if(supervisorId===owner.id)return true;
  const supervisor=directory.get(supervisorId);
  if(!supervisor||supervisor.ambiguous)return false;
  visited.add(supervisorId);
  supervisorId=supervisor.supervisor_employee_id;
 }
 return false;
}
function recordablePerson(db,owner,employeeId){
 const person=attendancePeople(db,'e.id=?',employeeId)[0];
 assert(person,'Nama tidak ditemukan atau pegawai tidak aktif.',404);
 if(mayRecordFor(owner,person))return person;
 if(canRecordIndirectReports(owner)&&!person.ambiguous&&person.supervisor_employee_id){
  const directory=indexPeople(attendancePeople(db)),current=directory.get(employeeId);
  if(mayRecordFor(directory.get(owner.id),current,directory))return current;
 }
 throw new AppError(403,outsideReportingScope,{code:'NOT_DIRECT_SUPERVISOR'});
}
export function unitTree(db,unitId){
 return all(db,'WITH RECURSIVE tree(id) AS (SELECT id FROM org_units WHERE id=? UNION ALL SELECT o.id FROM org_units o JOIN tree t ON o.parent_id=t.id) SELECT id FROM tree',unitId).map(r=>r.id);
}
function unitPeople(db,unitId){
 const units=new Set(unitTree(db,unitId));
 return attendancePeople(db).filter(p=>units.has(p.org_unit_id));
}
const unitName=(db,id)=>id?one(db,'SELECT name FROM org_units WHERE id=?',id)?.name||'':'';
export function deviceView(db,d){
 const owner=d.owner_employee_id?attendancePeople(db,'e.id=?',d.owner_employee_id)[0]||null:null;
 const ownerName=owner?owner.full_name:d.owner_employee_id?(one(db,'SELECT full_name FROM employees WHERE id=?',d.owner_employee_id)?.full_name||''):'';
 return {id:d.id,kind:d.kind,status:d.status,label:d.kind==='SHARED'?d.label:`HP pribadi ${ownerName}`.trim(),
  owner:owner?personView(owner):d.owner_employee_id?{id:d.owner_employee_id,name:ownerName,position:'',unit:''}:null,
  unit:d.kind==='SHARED'?{id:d.org_unit_id,name:unitName(db,d.org_unit_id)}:owner?.org_unit_id?{id:owner.org_unit_id,name:owner.unit_name}:null};
}

/* ---------- Pendaftaran HP ---------- */
function pendingByToken(db,token){
 assert(typeof token==='string'&&tokenPattern.test(token),invalidRegistration,404);
 const d=one(db,"SELECT * FROM attendance_devices WHERE registration_token_hash=? AND status='PENDING'",digest(token));
 assert(d&&d.registration_expires_at>now(),invalidRegistration,404);
 return d;
}
export function registrationPreview(db,b){
 const d=pendingByToken(db,b?.token),view=deviceView(db,d);
 assert(d.kind!=='SHARED',sharedRetiredLink,404);
 if(view.kind==='PERSONAL')assert(view.owner&&attendancePeople(db,'e.id=?',view.owner.id).length,'Pemilik HP ini tidak aktif. Minta tautan baru kepada SDM.',409);
 // Jam server ikut dikirim supaya bukti pengganti (replaces) ditandatangani dengan jam yang benar.
 return {kind:view.kind,label:view.label,owner:view.owner,unit:view.unit,expires_at:d.registration_expires_at,server_time:now()};
}
// Pemeriksaan bentuk kunci publik (di luar transaksi, karena importKey asinkron).
export async function checkRegistrationKey(b){
 const key=cleanPublicKey(b?.public_key);
 assert(key,'Kunci HP tidak valid. Muat ulang halaman lalu coba lagi.',422);
 assert(await importPublicKey(key),'Kunci HP tidak valid. Muat ulang halaman lalu coba lagi.',422);
 const info=typeof b.client_info==='string'?b.client_info.replace(/[\u0000-\u001f]/g,' ').slice(0,200):null;
 return {text:JSON.stringify(key),thumbprint:keyThumbprint(key),info};
}
function revokeReplaced(db,replacedId,newId){
 if(!replacedId)return;
 const old=one(db,"SELECT * FROM attendance_devices WHERE id=? AND status IN('ACTIVE','PENDING')",replacedId);
 if(!old||old.id===newId)return;
 run(db,"UPDATE attendance_devices SET status='REVOKED',revoked_at=?,revoke_reason=?,registration_token_hash=NULL,updated_at=?,row_version=row_version+1 WHERE id=?",now(),'Diganti pendaftaran baru di HP yang sama',now(),old.id);
}
export function activateDevice(db,b,key,replacedId,requestId){
 assert(typeof b?.token==='string'&&tokenPattern.test(b.token),invalidRegistration,404);
 // Kiriman ulang sesudah balasan hilang (sinyal putus setelah server menyimpan): tautan yang
 // sama DAN kunci HP yang sama berarti HP yang sama. Kunci lain tetap ditolak (sekali pakai).
 const again=one(db,"SELECT * FROM attendance_devices WHERE registration_token_hash=? AND key_thumbprint=? AND status='ACTIVE'",digest(b.token),key.thumbprint);
 if(again)return {device_id:again.id,status:again.status,server_time:now(),recovered:true};
 const d=pendingByToken(db,b.token);
 assert(!d.public_key,invalidRegistration,404);
 assert(d.kind!=='SHARED',sharedRetiredLink,404);
 assert(!one(db,'SELECT id FROM attendance_devices WHERE key_thumbprint=?',key.thumbprint),'HP ini sudah terdaftar. Muat ulang halaman absen.',409);
 if(d.kind==='PERSONAL')assert(attendancePeople(db,'e.id=?',d.owner_employee_id).length,'Pemilik HP ini tidak aktif. Minta tautan baru kepada SDM.',409);
 const stamp=now();
 // Hash tautan tetap disimpan (hanya untuk mengenali kiriman ulang di atas); tautan tidak bisa
 // dipakai lagi karena pendaftaran hanya menerima HP berstatus PENDING.
 const row=update(db,'attendance_devices',d.id,d.row_version,{status:'ACTIVE',public_key:key.text,key_thumbprint:key.thumbprint,activated_at:stamp,registration_expires_at:null,client_info:key.info});
 revokeReplaced(db,replacedId,row.id);
 audit(db,{id:null,request_id:requestId||randomUUID()},'ACTIVATE','attendance_devices',row.id,{kind:row.kind,replaced:replacedId||null});
 return {device_id:row.id,status:row.status,server_time:stamp};
}
function openSession(db,token){
 assert(typeof token==='string'&&tokenPattern.test(token),invalidSession,404);
 const s=one(db,'SELECT * FROM attendance_registration_sessions WHERE token_hash=? AND closed_at IS NULL',digest(token));
 assert(s&&s.expires_at>now(),invalidSession,404);
 return s;
}
export function sessionPreview(db,b){
 const s=openSession(db,b?.token);
 return {unit:{id:s.org_unit_id,name:unitName(db,s.org_unit_id)},expires_at:s.expires_at,people:unitPeople(db,s.org_unit_id).map(personView),server_time:now()};
}
export function sessionRegister(db,b,key,replacedId,requestId){
 const s=openSession(db,b?.token);
 assert(typeof b.employee_id==='string'&&b.employee_id.length<=100,'Pilih nama Anda terlebih dahulu.',422);
 // Kiriman ulang sesudah balasan hilang: sesi, kunci HP, dan nama yang sama → HP yang sama.
 const again=one(db,'SELECT * FROM attendance_devices WHERE session_id=? AND key_thumbprint=? AND owner_employee_id=?',s.id,key.thumbprint,b.employee_id);
 if(again)return {device_id:again.id,status:again.status,server_time:now(),recovered:true};
 const person=unitPeople(db,s.org_unit_id).find(p=>p.id===b.employee_id);
 assert(person,'Nama tidak ada di unit sesi ini. Tanyakan kepada SDM.',422);
 assert(!one(db,'SELECT id FROM attendance_devices WHERE key_thumbprint=?',key.thumbprint),'HP ini sudah terdaftar. Muat ulang halaman absen.',409);
 const row=insert(db,'attendance_devices',{kind:'PERSONAL',owner_employee_id:person.id,status:'PENDING',session_id:s.id,public_key:key.text,key_thumbprint:key.thumbprint,client_info:key.info,created_by:null});
 revokeReplaced(db,replacedId,row.id);
 audit(db,{id:null,request_id:requestId||randomUUID()},'SESSION_REGISTER','attendance_devices',row.id,{session_id:s.id,replaced:replacedId||null});
 return {device_id:row.id,status:row.status,server_time:now()};
}

/* ---------- Permintaan bertanda tangan dari HP terdaftar ---------- */
export function parseSignedRequest(body){
 assert(body&&typeof body==='object'&&!Array.isArray(body),'Permintaan tidak valid.',400);
 assert(typeof body.device_id==='string'&&uuid.test(body.device_id),unknownDevice,401);
 assert(Number.isSafeInteger(body.ts)&&body.ts>0,'Waktu permintaan tidak valid.',400);
 assert(typeof body.sig==='string'&&/^[A-Za-z0-9_-]{86}$/.test(body.sig),unknownDevice,401);
 assert(typeof body.payload==='string'&&body.payload.length<=430000,'Permintaan terlalu besar.',413);
 let payload;try{payload=JSON.parse(body.payload);}catch{throw new AppError(400,'Permintaan tidak valid.');}
 assert(payload&&typeof payload==='object'&&!Array.isArray(payload),'Permintaan tidak valid.',400);
 return {deviceId:body.device_id.toLowerCase(),ts:body.ts,sig:body.sig,raw:body.payload,payload};
}
export function signingDevice(db,deviceId){return one(db,'SELECT id,kind,status,owner_employee_id,public_key FROM attendance_devices WHERE id=?',deviceId)||null;}
export async function verifySignedRequest(action,auth,device,nowMs=Date.now()){
 assert(device&&device.public_key,unknownDevice,401);
 if(Math.abs(nowMs-auth.ts)>attendanceRules.signatureSkewMinutes*60000)throw new AppError(401,'Jam HP berbeda jauh dari jam server. Halaman akan mencoba lagi.',{code:'CLOCK',server_time:new Date(nowMs).toISOString()});
 assert(await verifySignature(device.public_key,signatureMessage(action,auth.deviceId,auth.ts,auth.raw),auth.sig),unknownDevice,401);
 return true;
}
function activeDevice(db,deviceId){
 const d=one(db,'SELECT * FROM attendance_devices WHERE id=?',deviceId);
 assert(d,unknownDevice,401);
 assert(d.status==='ACTIVE',d.status==='PENDING'?'HP ini menunggu persetujuan SDM.':'HP ini sudah tidak aktif untuk absen. Minta SDM mendaftarkannya lagi.',403);
 if(d.kind==='SHARED')throw new AppError(403,sharedRetired,{code:'SHARED_RETIRED'});
 const owner=attendancePeople(db,'e.id=?',d.owner_employee_id)[0];
 assert(owner,'Pemilik HP ini tidak aktif. Minta SDM mendaftarkan HP ini lagi.',403);
 return {device:d,owner};
}
// Rentang tanggal izin dari HP (keputusan pemilik 22 Des 2026: 7 hari ke belakang, sama dengan
// batas koreksi atasan). Dikirim ke HP supaya pemilih tanggalnya memakai batas yang sama.
function permitRange(nowMs=Date.now()){
 const day=witaDate(nowMs);
 return {earliest_date:shiftDay(day,-attendanceRules.permitPastDays),latest_date:shiftDay(day,attendanceRules.permitFutureDays)};
}
// Cuti yang menunggu atau disetujui pada tanggal itu, supaya satu hari tidak tercatat izin sekaligus
// memotong saldo cuti. Modul Cuti hanya ada di PostgreSQL; server lokal (SQLite) tidak memilikinya.
export function activeLeaveOn(db,employeeId,day){
 if(typeof db.query!=='function'&&!one(db,"SELECT name FROM sqlite_master WHERE type='table' AND name='leave_request_days'"))return false;
 return Boolean(one(db,"SELECT request_id FROM leave_request_days WHERE employee_id=? AND work_date=? AND state IN ('PENDING','APPROVED') LIMIT 1",employeeId,day));
}
function ownerPermits(db,deviceId){
 const {owner}=activeDevice(db,deviceId);
 return {...permitRange(),items:all(db,'SELECT r.id,r.work_date,r.reason,r.status,n.revoked_at FROM attendance_permit_requests r LEFT JOIN attendance_day_notes n ON n.id=r.day_note_id WHERE r.employee_id=? ORDER BY r.created_at DESC,r.id DESC LIMIT 30',owner.id)};
}
function requestPermit(db,deviceId,payload,requestId){
 const {owner}=activeDevice(db,deviceId);
 const day=date(payload.work_date),reason=typeof payload.reason==='string'?payload.reason.trim():'';
 assert(typeof payload.client_key==='string'&&uuid.test(payload.client_key)&&reason.length>0&&reason.length<=500,'Isi tanggal dan alasan izin (maksimal 500 karakter).');
 const prior=one(db,'SELECT id,work_date,reason,status FROM attendance_permit_requests WHERE device_id=? AND client_key=?',deviceId,payload.client_key);
 if(prior){
  assert(prior.work_date===day&&prior.reason===reason,'Isi kiriman ulang berbeda.',409);
  return {id:prior.id,status:prior.status};
 }
 const {earliest_date,latest_date}=permitRange();
 assert(day<=latest_date,`Izin paling jauh ${attendanceRules.permitFutureDays} hari ke depan.`);
 assert(day>=earliest_date,`Izin paling lambat diajukan ${attendanceRules.permitPastDays} hari sesudah tanggalnya. Untuk tanggal yang lebih lama, minta atasan langsung mencatatnya di portal.`);
 assert(!owner.ambiguous&&owner.supervisor_employee_id&&owner.supervisor_employee_id!==owner.id&&
  one(db,"SELECT u.id FROM users u JOIN employees e ON e.id=u.employee_id WHERE u.employee_id=? AND u.status='ACTIVE' AND e.is_active=1 LIMIT 1",owner.supervisor_employee_id),
  'Atasan langsung belum tersedia di portal. Hubungi SDM untuk memeriksa penempatan dan akun atasan.',409);
 assert(!one(db,"SELECT id FROM attendance_permit_requests WHERE employee_id=? AND work_date=? AND status='PENDING'",owner.id,day),'Pengajuan tanggal ini sedang menunggu persetujuan.',409);
 assert(!one(db,'SELECT id FROM attendance_day_notes WHERE employee_id=? AND work_date=? AND revoked_at IS NULL',owner.id,day),'Tanggal ini sudah memiliki keterangan absensi.',409);
 assert(!activeLeaveOn(db,owner.id,day),'Tanggal ini sudah punya pengajuan cuti. Lihat statusnya di menu Cuti.',409);
 const row=insert(db,'attendance_permit_requests',{employee_id:owner.id,device_id:deviceId,client_key:payload.client_key,work_date:day,reason,status:'PENDING'});
 audit(db,{request_id:requestId},'SUBMIT','attendance_permit_requests',row.id,{employee_id:owner.id,device_id:deviceId,work_date:day});
 return {id:row.id,status:row.status};
}
export function admitDeviceAction(db,action,deviceId){
 const d=one(db,'SELECT * FROM attendance_devices WHERE id=?',deviceId);
 assert(d,unknownDevice,401);
 return {allowed:takeDeviceSlot(db,action,d)};
}
const effectiveEvent=alias=>`NOT EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.void_event_id=${alias}.id AND c.revoked_at IS NULL)`;
// Batas absen pulang per pegawai dan jam masuk: (employeeId, since) → jam. Dipakai Edge saat absen
// dan portal untuk status Hari ini/Rekap/Perlu dicek. Posisi dibaca dari penempatan utama yang
// berlaku pada tanggal masuk (WITA); penempatan utama ganda tidak dianggap Keamanan Wilayah.
export function checkoutLimits(db,{lock=false,employeeId=null}={}){
 const anywhere=new Set(outsideOfficePolicy(db,lock).employee_ids);
 const codes=nightShiftPositions.map(()=>'?').join(',');
 const placements=all(db,`SELECT ep.employee_id,p.code,CAST(ep.valid_from AS TEXT) AS valid_from,CAST(ep.valid_to AS TEXT) AS valid_to
  FROM employee_placements ep JOIN positions p ON p.id=ep.position_id
  WHERE ep.is_primary=1 AND ep.employee_id IN (SELECT n.employee_id FROM employee_placements n JOIN positions np ON np.id=n.position_id
   WHERE n.is_primary=1 AND np.code IN (${codes})${employeeId?' AND n.employee_id=?':''})`,...nightShiftPositions,...(employeeId?[employeeId]:[]));
 const night=new Set(nightShiftPositions);
 return (id,since)=>{
  const day=witaDate(Date.parse(since));
  const current=placements.filter(p=>p.employee_id===id&&p.valid_from<=day&&(!p.valid_to||p.valid_to>=day));
  return checkoutHoursFor({anywhere:anywhere.has(id),nightShiftPosition:current.length===1&&night.has(current[0].code),since});
 };
}
// Urutan absen (keputusan pemilik 1 Des 2026):
//   - MASUK hanya sekali per hari kerja (tanggal WITA), juga sesudah PULANG;
//   - PULANG hanya untuk sesi masuk yang masih terbuka dan hanya sekali;
//   - batas PULANG 9 jam sejak absen masuk (misalnya masuk 08.00 → paling lambat 17.00), dihitung
//     per menit; pengecualian (batas sesi 16 jam) ada di checkoutHoursFor: izin absen di luar area
//     kantor dan Keamanan Wilayah yang absen masuk malam (Shift 3).
// Absen yang disisihkan atasan tidak dihitung. Jam masuk/pulang dari koreksi atasan ikut
// dihitung, sehingga pegawai yang lupa absen masuk tetap bisa absen pulang sesudah atasannya
// mencatat jam masuk. Batas dihitung dari jam masuk yang berlaku (koreksi bila ada), sama dengan
// status di portal. Shift malam: PULANG sesudah tengah malam menutup sesi kemarin, dan MASUK pada
// tanggal baru tetap boleh.
function attendanceOrder(db,employeeId,nowMs,lock=false){
 const today=witaDate(nowMs),days=[today,shiftDay(today,-1)];
 const events=all(db,`SELECT id,kind,work_date,recorded_at FROM attendance_events
  WHERE employee_id=? AND work_date IN (?,?) ORDER BY recorded_at,id`,employeeId,...days);
 const corrections=all(db,`SELECT work_date,in_at,out_at,void_event_id,created_at FROM attendance_corrections
  WHERE employee_id=? AND work_date IN (?,?) AND revoked_at IS NULL ORDER BY created_at,id`,employeeId,...days);
 const limit=checkoutLimits(db,{lock,employeeId});
 const [current,previous]=days.map(day=>{
  const {firstIn,lastOut,inAt,correctedOut}=effectiveAttendance(events.filter(e=>e.work_date===day),
   corrections.filter(c=>c.work_date===day));
  // PULANG lama yang tercatat sebelum MASUK tetap mengizinkan sesi yang baru ditutup.
  // Koreksi MASUK ke jam yang lebih siang tidak membuka kembali sesi yang sudah ditutup.
  const checkedOut=Boolean(correctedOut||(lastOut&&inAt&&
   (lastOut.recorded_at>=inAt||(firstIn&&lastOut.recorded_at>=firstIn.recorded_at))));
  return {work_date:day,since:inAt,in_event_id:firstIn?.id||null,checkedOut};
 });
 const pending=[current,previous].filter(day=>day.since&&!day.checkedOut);
 const session=pending.find(day=>withinCheckout(day.since,limit(employeeId,day.since),nowMs))||null;
 const state=session?'OPEN':current.since?'DONE':'NONE';
 const expiredDay=!session&&!current.checkedOut&&pending.find(day=>Date.parse(day.since)<=nowMs&&
  (day===current||withinCheckout(day.since,attendanceRules.sessionHours,nowMs)));
 const expired=Boolean(expiredDay);
 const basis=session?.since||expiredDay?.since||current.since||new Date(nowMs).toISOString();
 const checkoutHours=limit(employeeId,basis);
 return {state,session,checked_out:state==='DONE'&&current.checkedOut,expired,checkout_hours:checkoutHours,
  checkout_until:session?new Date(Date.parse(session.since)+checkoutHours*HOUR).toISOString():null,allowed:{IN:state==='NONE',OUT:state==='OPEN'}};
}
// Pesan memakai kata netral, karena atasan juga bisa mengabsenkan bawahannya dari HP-nya.
function assertAttendanceOrder(order,kind){
 if(order.allowed[kind])return;
 if(kind==='IN')throw new AppError(409,order.state==='OPEN'?'Absen MASUK sudah tercatat dan belum pulang. Yang bisa dilakukan sekarang absen PULANG.':'Absen MASUK hari ini sudah tercatat. Absen MASUK hanya sekali sehari.',{code:'ALREADY_CHECKED_IN'});
 if(order.checked_out)throw new AppError(409,'Absen PULANG hari ini sudah tercatat. Bila jamnya keliru, minta atasan langsung mengoreksinya di portal.',{code:'ALREADY_CHECKED_OUT'});
 if(order.expired)throw new AppError(409,`Batas absen PULANG (${order.checkout_hours} jam sejak absen masuk) sudah lewat. Minta atasan langsung mencatat jam pulang di portal.`,{code:'CHECKOUT_EXPIRED'});
 throw new AppError(409,'Belum absen MASUK hari ini, jadi absen PULANG belum bisa. Bila lupa absen masuk, minta atasan langsung mencatat jam masuk di portal.',{code:'NOT_CHECKED_IN'});
}
const attendanceKind=kind=>kind==='IN'||kind==='OUT'?kind:null;
// Nilai jam masuk pertama yang masih berlaku. Masuk tambahan (catatan lama sebelum aturan
// urutan 1 Des 2026) tidak memperoleh label telat tersendiri.
const firstCheckInSql=(employee,day)=>`SELECT i.id FROM attendance_events i
 WHERE i.employee_id=${employee} AND i.work_date=${day} AND i.kind='IN'
 AND ${effectiveEvent('i')}
 ORDER BY i.recorded_at,i.id LIMIT 1`;
export function deviceContext(db,deviceId,nowMs=Date.now(),peopleFormat){
 const d=one(db,'SELECT * FROM attendance_devices WHERE id=?',deviceId);assert(d,unknownDevice,401);
 const view=deviceView(db,d),base={server_time:new Date(nowMs).toISOString(),device:view};
 if(d.status!=='ACTIVE')return base;
 // HP bersama tidak dipakai lagi: HP lama menampilkan layar "tidak aktif", HP baru layar khusus.
 if(d.kind==='SHARED')return {...base,device:{...view,status:'REVOKED',retired:true}};
 const everyone=attendancePeople(db),owner=everyone.find(p=>p.id===d.owner_employee_id);
 if(!owner)return {...base,device:{...view,status:'REVOKED'}};
 // Pemilih nama versi lama menampilkan grup "unit" untuk daftar yang sama.
 const reportGroup=peopleFormat==='direct-reports'?'team':'unit';
 const indirectReports=canRecordIndirectReports(owner);
 const directory=indirectReports?indexPeople(everyone):null;
 const people=[{...personView(owner),group:'owner'},
  ...everyone.filter(p=>p.id!==owner.id&&mayRecordFor(owner,p,directory)).map(p=>({...personView(p),group:reportGroup}))];
 const since=new Date(nowMs-30*24*HOUR).toISOString();
 const history=all(db,`SELECT e.kind,e.recorded_at,e.work_date,e.point_name,e.within_point,
 CASE WHEN e.kind='IN' AND e.id=(${firstCheckInSql('e.employee_id','e.work_date')}) THEN 1 ELSE 0 END AS first_in
 FROM attendance_events e WHERE e.employee_id=? AND e.recorded_at>=? ORDER BY e.recorded_at DESC,e.id DESC LIMIT 80`,d.owner_employee_id,since).map(r=>({...r,within_point:Number(r.within_point)===1}));
 if(history.some(event=>event.kind==='IN')) {
  const calendar=loadFixedSchedules(db,witaDate(Date.parse(since)),witaDate(nowMs),d.owner_employee_id);
  for(const event of history) if(Number(event.first_in)===1) event.timing=arrivalTiming(calendar,d.owner_employee_id,event.work_date,event.recorded_at);
 }
 const points=Number(one(db,'SELECT count(*) n FROM attendance_points WHERE is_active=1')?.n||0);
 return {...base,people,history,indirect_reports:indirectReports,points_ready:points>0};
}
// Pencarian nama hanya untuk HP lama yang masih memakainya: hasilnya dibatasi ke nama yang
// boleh diabsenkan dari HP ini, yang semuanya sudah ada di daftar `context`.
export function searchPeople(db,deviceId,query){
 const {owner}=activeDevice(db,deviceId);
 const q=typeof query==='string'?query.toLowerCase().replace(/[%_\\]/g,' ').replace(/\s+/g,' ').trim():'';
 assert(q.length>=3&&q.length<=40,'Ketik minimal 3 huruf nama.',422);
 const matches=attendancePeople(db,'lower(e.full_name) LIKE ?',`%${q}%`);
 const directory=canRecordIndirectReports(owner)?indexPeople(attendancePeople(db)):null;
 const currentOwner=directory?directory.get(owner.id):owner;
 return {people:matches.filter(p=>mayRecordFor(currentOwner,directory?directory.get(p.id):p,directory)).slice(0,15).map(personView)};
}
export function personStatus(db,deviceId,employeeId,nowMs=Date.now()){
 const {owner}=activeDevice(db,deviceId);
 assert(typeof employeeId==='string'&&employeeId.length<=100,'Pilih nama terlebih dahulu.',422);
 const person=recordablePerson(db,owner,employeeId);
 const order=attendanceOrder(db,employeeId,nowMs);
 const last=one(db,`SELECT kind,recorded_at FROM attendance_events e WHERE employee_id=? AND work_date=? AND ${effectiveEvent('e')} ORDER BY recorded_at DESC,id DESC LIMIT 1`,employeeId,witaDate(nowMs));
 // Jam masuk/pulang hari ini hanya untuk pemilik HP pribadi di HP-nya sendiri. Saat atasan
 // mengabsenkan bawahannya, yang dikirim hanya keadaannya (belum/sudah masuk/sudah pulang)
 // supaya hanya tombol yang boleh yang aktif.
 // `allowed` dipakai halaman sejak 1 Des 2026; `suggested` tetap untuk halaman versi lama.
 const own=owner.id===person.id;
 return {employee:personView(person),suggested:order.allowed.OUT?'OUT':'IN',state:order.state,allowed:order.allowed,checked_out:order.checked_out,
  expired:order.expired,checkout_hours:order.checkout_hours,checkout_until:own?order.checkout_until:null,
  open_since:own?order.session?.since||null:null,last_today:own?last||null:null,server_time:new Date(nowMs).toISOString()};
}

/* ---------- Absen ---------- */
const numeric=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
function checkedAttendanceLocation(l){
 assert(l&&typeof l==='object'&&numeric(l.latitude,-90,90)&&numeric(l.longitude,-180,180)&&numeric(l.accuracy,0,100000)&&numeric(l.age_ms,-60000,3600000),'Lokasi HP belum didapat. Nyalakan Lokasi lalu coba lagi.',422);
 assert(l.age_ms<=attendanceRules.locationMaxAgeMinutes*60000,'Lokasi sudah lama diambil. Coba absen lagi.',422);
 return {latitude:l.latitude,longitude:l.longitude,accuracy:l.accuracy,age_ms:Math.max(0,l.age_ms)};
}
export function checkSubmission(payload){
 const p=payload||{};
 assert(typeof p.client_key==='string'&&uuid.test(p.client_key),'Kiriman tidak valid. Muat ulang halaman.',400);
 assert(typeof p.employee_id==='string'&&p.employee_id.length>0&&p.employee_id.length<=100,'Pilih nama terlebih dahulu.',422);
 assert(['IN','OUT'].includes(p.kind),'Pilih MASUK atau PULANG.',422);
 const location=checkedAttendanceLocation(p.location);
 const photo=p.photo;
 assert(photo&&typeof photo==='object'&&photo.mime_type==='image/jpeg'&&typeof photo.data==='string'&&/^[A-Za-z0-9+/]+={0,2}$/.test(photo.data),'Selfie wajib diambil dari kamera.',422);
 assert(numeric(photo.age_ms,-60000,3600000)&&photo.age_ms<=attendanceRules.photoMaxAgeMinutes*60000,'Selfie sudah lama diambil. Ambil selfie lagi.',422);
 const bytes=Buffer.from(photo.data,'base64');
 assert(bytes.length>0&&bytes.length<=attendanceRules.photoMaxBytes,'Ukuran selfie terlalu besar. Coba lagi.',413);
 assert(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff,'Selfie wajib diambil dari kamera.',422);
 return {client_key:p.client_key.toLowerCase(),employee_id:p.employee_id,kind:p.kind,confirmed_order:p.confirmed_order===true,location,bytes,
  checksum:createHash('sha256').update(bytes).digest('hex')};
}
const activePoints=db=>all(db,'SELECT * FROM attendance_points WHERE is_active=1 ORDER BY name,id');
export const outsideOfficePolicyKey='attendance_outside_office';
export function outsideOfficePolicy(db,lock=false){
 const suffix=lock&&typeof db.query==='function'?' FOR SHARE':'';
 const raw=one(db,'SELECT value FROM app_settings WHERE key=?'+suffix,outsideOfficePolicyKey)?.value??null;
 if(raw===null)return {version:0,employee_ids:[],raw};
 const policy=JSON.parse(raw);
 assert(Number.isSafeInteger(policy?.version)&&policy.version>0&&Array.isArray(policy.employee_ids)&&policy.employee_ids.every(id=>typeof id==='string'),'Pengaturan akses luar area belum bisa dibaca. Hubungi Pengelola Absensi.',503);
 return {version:policy.version,employee_ids:policy.employee_ids,raw};
}
function receiptOf(db,e,duplicate=false){
 const person=one(db,'SELECT full_name FROM employees WHERE id=?',e.employee_id);
 const first=e.kind==='IN' && one(db,firstCheckInSql('?','?'),e.employee_id,e.work_date)?.id===e.id;
 const timing=first?arrivalTiming(loadFixedSchedules(db,e.work_date,e.work_date,e.employee_id),e.employee_id,e.work_date,e.recorded_at):null;
 return {event_id:e.id,kind:e.kind,recorded_at:e.recorded_at,work_date:e.work_date,timing,employee:{id:e.employee_id,name:person?.full_name||''},
  point_name:e.point_name||null,distance_m:e.distance_m==null?null:Number(e.distance_m),within_point:Number(e.within_point)===1,duplicate};
}
function checkAttendanceArea(db,input,lock=false){
 const match=matchPoint(activePoints(db),input.location.latitude,input.location.longitude);
 if(match?.within)return match;
 const details={point_name:match?.point.name??null,distance_m:match?.distance??null};
 const location=match?`Lokasi Anda ${match.distance} m dari ${match.point.name}, di luar radius absen.`:'Belum ada titik absen aktif.';
 if(!outsideOfficePolicy(db,lock).employee_ids.includes(input.employee_id)){
  const instruction=match?'Silakan absen dari dalam area yang diizinkan.':'Hubungi Pengelola Absensi untuk mengaktifkan titik absen.';
  throw new AppError(403,`${location} ${instruction}`,{...details,code:match?'OUTSIDE_FORBIDDEN':'NO_ACTIVE_POINT'});
 }
 return match;
}
function checkCaptureLocation(db,deviceId,payload,nowMs=Date.now()){
 const {owner}=activeDevice(db,deviceId);
 const employeeId=payload.employee_id;
 assert(typeof employeeId==='string'&&employeeId.length>0&&employeeId.length<=100,'Pilih nama terlebih dahulu.',422);
 recordablePerson(db,owner,employeeId);
 // Halaman sejak 1 Des 2026 menyertakan MASUK/PULANG supaya urutan ditolak sebelum kamera
 // dibuka. Halaman lama tanpa `kind` tetap ditolak saat absen dikirim, sebelum selfie diunggah.
 const kind=attendanceKind(payload.kind);
 if(kind)assertAttendanceOrder(attendanceOrder(db,employeeId,nowMs),kind);
 checkAttendanceArea(db,{employee_id:employeeId,location:checkedAttendanceLocation(payload.location)});
 return {allowed:true};
}
// Periksa akses sebelum menyimpan selfie, lalu ulangi di transaksi pencatatan.
export function prepareSubmission(db,deviceId,input,nowMs=Date.now()){
 const {owner}=activeDevice(db,deviceId);
 const dup=one(db,'SELECT * FROM attendance_events WHERE device_id=? AND client_key=?',deviceId,input.client_key);
 if(dup){assert(dup.employee_id===input.employee_id&&dup.kind===input.kind,'Kiriman bentrok dengan absen sebelumnya. Muat ulang halaman.',409);return {duplicate:true,receipt:receiptOf(db,dup,true)};}
 recordablePerson(db,owner,input.employee_id);
 assertAttendanceOrder(attendanceOrder(db,input.employee_id,nowMs),input.kind);
 checkAttendanceArea(db,input);
 return {duplicate:false};
}
// Dipanggil di bawah kunci per pegawai, sesudah selfie tersimpan.
export function recordSubmission(db,deviceId,input,stored,nowMs=Date.now()){
 const {device:d,owner}=activeDevice(db,deviceId);
 const dup=one(db,'SELECT * FROM attendance_events WHERE device_id=? AND client_key=?',deviceId,input.client_key);
 if(dup){assert(dup.employee_id===input.employee_id&&dup.kind===input.kind,'Kiriman bentrok dengan absen sebelumnya. Muat ulang halaman.',409);return receiptOf(db,dup,true);}
 const person=recordablePerson(db,owner,input.employee_id);
 // Diulang di bawah kunci per pegawai: dua HP yang mengirim bersamaan tidak bisa sama-sama lolos.
 const order=attendanceOrder(db,person.id,nowMs,true);
 assertAttendanceOrder(order,input.kind);
 const match=checkAttendanceArea(db,input,true);
 const recordedAt=new Date(nowMs).toISOString(),session=input.kind==='OUT'?order.session:null;
 const current={recorded_at:recordedAt,latitude:input.location.latitude,longitude:input.location.longitude,accuracy_m:input.location.accuracy};
 const previous=one(db,`SELECT recorded_at,latitude,longitude,accuracy_m FROM attendance_events e WHERE employee_id=? AND recorded_at>=? AND ${effectiveEvent('e')} ORDER BY recorded_at DESC,id DESC LIMIT 1`,person.id,new Date(nowMs-attendanceRules.jumpWindowHours*HOUR).toISOString());
 const flags=[];
 if(!match)flags.push('TITIK_BELUM_ADA');else if(!match.within)flags.push('DI_LUAR_TITIK');
 if(input.location.accuracy>attendanceRules.accuracyLimit)flags.push('GPS_KURANG_AKURAT');
 if(jumped(previous,current))flags.push('LOKASI_MELOMPAT');
 // Tanda TANPA_MASUK tidak dibuat lagi sejak 1 Des 2026: PULANG tanpa sesi masuk ditolak.
 // Labelnya tetap untuk absen lama dan untuk pulang yang pasangan masuknya disisihkan.
 // Tanda HP_PRIBADI_RAMAI tidak dibuat lagi (keputusan 27 Nov 2026): HP pribadi yang ramai bisa berarti atasan sedang
 // mengabsenkan timnya. Absen lama yang sudah bertanda tetap tampil di Perlu dicek.
 if(!one(db,'SELECT id FROM attendance_reference_photos WHERE employee_id=?',person.id)&&!one(db,'SELECT id FROM attendance_events WHERE employee_id=? LIMIT 1',person.id))flags.push('TANPA_FOTO_ACUAN');
 const row=insert(db,'attendance_events',{employee_id:person.id,kind:input.kind,recorded_at:recordedAt,
  work_date:session?session.work_date:witaDate(nowMs),pair_event_id:session?.in_event_id||null,
  device_id:d.id,client_key:input.client_key,latitude:input.location.latitude,longitude:input.location.longitude,accuracy_m:input.location.accuracy,
  location_captured_at:new Date(nowMs-input.location.age_ms).toISOString(),point_id:match?.point.id||null,point_name:match?.point.name||null,
  distance_m:match?match.distance:null,within_point:match?.within?1:0,outside_reason:match?.within?null:'IZIN_LUAR_AREA',
  outside_note:null,photo_storage_key:stored.key,photo_mime:'image/jpeg',photo_size:input.bytes.length,
  photo_checksum:input.checksum,photo_deleted_at:null,flags:JSON.stringify(flags),confirmed_order:input.confirmed_order?1:0});
 run(db,'UPDATE attendance_devices SET last_seen_at=? WHERE id=?',recordedAt,d.id);
 return receiptOf(db,row);
}

// Alur lengkap satu permintaan /api/attendance-form/<action>. `runTx(work,{lock})` membuka
// transaksi pendek (opsi lock = kunci per pegawai); `photos` menyimpan selfie di luar transaksi.
export async function attendanceFormRequest({action,body,clientIp,runTx,photos,nowMs=Date.now(),requestId,deviceLeave,notifications}){
 assert(attendanceFormActions.includes(action),'Alamat tidak ditemukan.',404);
 assert(await runTx(db=>takeAttendanceIpSlot(db,action,clientIp)),'Terlalu banyak permintaan. Coba lagi beberapa menit kemudian.',429);
 if(action==='registration')return await runTx(db=>registrationPreview(db,body));
 if(action==='session')return await runTx(db=>sessionPreview(db,body));
 if(action==='register'||action==='session-register'){
  const key=await checkRegistrationKey(body);
  // HP yang sudah terdaftar boleh mengganti pendaftarannya sendiri: pendaftaran lama
  // dicabut hanya bila HP membuktikan masih memegang kunci lama.
  let replaced=null;
  if(body.replaces!=null){
   const auth=parseSignedRequest(body.replaces),old=await runTx(db=>signingDevice(db,auth.deviceId));
   const token=typeof body.token==='string'?body.token:'';
   assert(auth.raw===JSON.stringify({token}),'Pendaftaran lama tidak dapat diganti. Muat ulang halaman.',400);
   // Pendaftaran lama yang tidak dikenal server (misalnya sesudah basis data dipulihkan dari
   // backup) tidak perlu dicabut, jadi buktinya diabaikan dan HP tetap bisa mendaftar.
   if(old){await verifySignedRequest('replace',auth,old,nowMs);replaced=auth.deviceId;}
  }
  return await runTx(db=>action==='register'?activateDevice(db,body,key,replaced,requestId):sessionRegister(db,body,key,replaced,requestId));
 }
 const auth=parseSignedRequest(body),device=await runTx(db=>signingDevice(db,auth.deviceId));
 await verifySignedRequest(action,auth,device,nowMs);
 assert((await runTx(db=>admitDeviceAction(db,action,auth.deviceId))).allowed,'Terlalu banyak permintaan dari HP ini. Coba lagi beberapa menit kemudian.',429);
 if(action==='context'){
  const context=await runTx(db=>deviceContext(db,auth.deviceId,nowMs,auth.payload.people_format));
  if(notifications&&auth.payload.notification_count===true&&context.device.status==='ACTIVE'&&context.device.kind==='PERSONAL'){
   // Inbox availability must never block attendance.
   try{context.unread=(await runTx(db=>notifications(db,'notification-count',{},auth.deviceId))).unread;}catch{}
  }
  return context;
 }
 if(['notification-count','notifications','notifications-read','push-subscribe','push-unsubscribe'].includes(action)){
  assert(typeof notifications==='function','Notifikasi belum tersedia pada layanan ini.',503);
  return await runTx(db=>notifications(db,action,auth.payload,auth.deviceId));
 }
 if(action==='permits')return await runTx(db=>ownerPermits(db,auth.deviceId));
 if(action==='request-permit')return await runTx(db=>requestPermit(db,auth.deviceId,auth.payload,requestId),{lock:`portal.permit:${device.owner_employee_id}`});
 if(['leave-context','leave-preview','leave-submit','leave-cancel'].includes(action)){
  assert(typeof deviceLeave==='function','Fitur cuti tersedia pada layanan cloud. Hubungi SDM bila diperlukan.',503);
  return await runTx(db=>{const {device:current,owner}=activeDevice(db,auth.deviceId);return deviceLeave(db,action,auth.payload,{deviceId:current.id,employeeId:owner.id,requestId});});
 }
 if(action==='search')return await runTx(db=>searchPeople(db,auth.deviceId,auth.payload.query));
 if(action==='person')return await runTx(db=>personStatus(db,auth.deviceId,auth.payload.employee_id,nowMs));
 if(action==='check-location')return await runTx(db=>checkCaptureLocation(db,auth.deviceId,auth.payload,nowMs));
 // Ucapan ulang tahun sesudah absen tercatat (lib/birthdays.mjs). Terpisah dari `submit`, jadi
 // kegagalannya tidak pernah memengaruhi absen. Foto dibaca di luar transaksi seperti selfie lain.
 if(action==='birthdays')return await runTx(db=>{activeDevice(db,auth.deviceId);return birthdaysToday(db,nowMs);});
 if(action==='birthday-photo'){
  const photo=await runTx(db=>{activeDevice(db,auth.deviceId);return birthdayPhoto(db,auth.payload.employee_id,nowMs);});
  return photoResponse(photo,await photos.get(photo.key));
 }
 const input=checkSubmission(auth.payload);
 const pre=await runTx(db=>prepareSubmission(db,auth.deviceId,input,nowMs));
 if(pre.duplicate)return pre.receipt;
 const stored=await photos.put(input.bytes,'image/jpeg');
 let receipt;
 try{receipt=await runTx(db=>recordSubmission(db,auth.deviceId,input,stored,nowMs),{lock:`portal.attendance:${input.employee_id}`});}
 catch(error){await photos.discard(stored.key).catch(()=>{});throw error;}
 if(receipt.duplicate)await photos.discard(stored.key).catch(()=>{});
 return receipt;
}
export const attendanceSubmitted=(action,result)=>action==='submit'&&result&&result.duplicate===false;
// Retensi selfie berjalan di latar belakang sesudah absen baru ATAU saat halaman absen dibuka di
// HP aktif (tetap paling sering 6 jam sekali), supaya selfie lama tetap terhapus walau absen sepi.
// Untuk masa tanpa pemakaian sama sekali tersedia operasi terjadwal `retention` di Edge.
export const attendanceRetentionDue=(action,result)=>attendanceSubmitted(action,result)||(action==='context'&&result?.device?.status==='ACTIVE');

/* ---------- Retensi selfie (90 hari) ---------- */
function takeRetentionLease(db,owner,nowMs,throttleHours,force){
 const until=new Date(nowMs+5*60000).toISOString(),stamp=new Date(nowMs).toISOString(),due=new Date(nowMs-throttleHours*HOUR).toISOString();
 const changed=run(db,`UPDATE attendance_state SET lease_owner=?,lease_until=?,updated_at=? WHERE id=1 AND (lease_until IS NULL OR lease_until<?)
  AND (?=1 OR last_retention_at IS NULL OR last_retention_at<?)`,owner,until,stamp,stamp,force?1:0,due);
 return changed.changes===1;
}
function expireReferences(db,nowMs){
 const cutoff=witaDate(nowMs-attendanceRules.referenceRetentionDays*24*HOUR);
 return run(db,"DELETE FROM attendance_reference_photos WHERE employee_id IN (SELECT id FROM employees WHERE is_active=0 AND coalesce(ended_on,substr(updated_at,1,10))<?)",cutoff).changes;
}
function duePhotos(db,nowMs,limit){
 return all(db,`SELECT id,photo_storage_key FROM attendance_events e WHERE photo_storage_key IS NOT NULL AND recorded_at<?
  AND NOT EXISTS(SELECT 1 FROM attendance_reference_photos r WHERE r.event_id=e.id) ORDER BY recorded_at LIMIT ?`,new Date(nowMs-attendanceRules.photoRetentionDays*24*HOUR).toISOString(),limit);
}
function markPhotoDeleted(db,id,key){
 return run(db,'UPDATE attendance_events SET photo_storage_key=NULL,photo_deleted_at=?,updated_at=?,row_version=row_version+1 WHERE id=? AND photo_storage_key=?',now(),now(),id,key).changes;
}
function finishRetention(db,owner,deleted,error,nowMs){
 run(db,`UPDATE attendance_state SET lease_owner=NULL,lease_until=NULL,last_retention_at=?,last_error=?,deleted_photos=deleted_photos+?,updated_at=? WHERE id=1 AND lease_owner=?`,
  new Date(nowMs).toISOString(),error?String(error).slice(0,300):null,deleted,now(),owner);
}
// Berjalan di latar belakang sesudah absen (paling sering 6 jam sekali). Panggilan
// penyimpanan berkas di luar transaksi; baris absen tetap, hanya selfie yang dihapus.
export async function runAttendanceRetention({runTx,photos,nowMs=Date.now(),owner=randomUUID(),limit=200,throttleHours=6,force=false}){
 if(!await runTx(db=>takeRetentionLease(db,owner,nowMs,throttleHours,force)))return {skipped:true,deleted:0};
 let deleted=0,error=null;
 try{
  await runTx(db=>expireReferences(db,nowMs));
  for(const row of await runTx(db=>duePhotos(db,nowMs,limit))){
   try{await photos.remove(row.photo_storage_key);}catch(failure){if(failure?.status!==404)throw failure;}
   deleted+=await runTx(db=>markPhotoDeleted(db,row.id,row.photo_storage_key));
  }
 }catch(failure){error=failure instanceof AppError?failure.message:'Penghapusan selfie lama belum berhasil.';}
 await runTx(db=>finishRetention(db,owner,deleted,error,nowMs));
 return {skipped:false,deleted,error};
}
