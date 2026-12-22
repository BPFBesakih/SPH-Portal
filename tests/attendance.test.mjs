import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,existsSync,readdirSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {resolve,sep} from 'node:path';
import {openDb,insert,one,all,run,tx,now,today} from '../lib/db.mjs';
import {seedPermissions,hashPasswordSync,grants,has,can,digest} from '../lib/auth.mjs';
import {audit} from '../lib/db.mjs';
import {attendanceRoutes} from '../lib/attendance.mjs';
import {attendanceFormRequest,attendanceFormLimits,runAttendanceRetention,attendanceSubmitted,attendanceRetentionDue} from '../lib/attendance-form.mjs';
import {localAttendancePhotos} from '../lib/attendance-photos.mjs';
import {attendanceRules,witaDate,shiftDay,distanceMeters,matchPoint,jumped,dayStatus,buildRecap,signatureMessage,cleanPublicKey,keyThumbprint,verifySignature,parseFlags,checkoutHoursFor,withinCheckout} from '../lib/attendance-rules.mjs';
import {nightShiftPositions,loadFixedSchedules,arrivalTiming} from '../lib/attendance-schedule.mjs';
import {createGpsWindow} from '../public/absen/absen-core.js';
import {createApp} from '../server.mjs';

// Semua nama, nomor, dan koordinat di sini fiktif.
const HOUR=3600000,DAY=24*HOUR,password=hashPasswordSync('fixture123');
const POINT={latitude:-8.3741,longitude:115.4512};
const jpeg=Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(1500,7)]);
// Jam 08:00 WITA kemarin: selalu sudah lewat, apa pun jam tes dijalankan.
const yesterday=()=>shiftDay(today(),-1);
const wita=(day,clock)=>Date.parse(`${day}T${clock}:00+08:00`);

function memoryPhotos(){
 const files=new Map(),log=[];let onPut=null;
 return {files,log,set onPut(fn){onPut=fn;},
  async put(bytes){const key=randomUUID();files.set(key,Buffer.from(bytes));log.push(['put',key]);if(onPut)await onPut(key);return {key};},
  async discard(key){files.delete(key);log.push(['discard',key]);},
  async remove(key){if(!files.has(key)){const e=new Error('Berkas tidak ada.');e.status=404;throw e;}files.delete(key);log.push(['remove',key]);},
  get(key){return files.get(key)||null;}};
}
function fixture(t,db=openDb(':memory:')){
 t.after(()=>{if(db.isOpen)db.close();});seedPermissions(db);
 const unit=(code,name,parent=null)=>insert(db,'org_units',{code,name,parent_id:parent,is_active:1});
 const office=unit('U0','Kantor Fiktif'),field=unit('U1','Pos Fiktif',office.id),other=unit('U2','Unit Lain Fiktif');
 const position=(code,name,u)=>insert(db,'positions',{code,name,org_unit_id:u.id,is_active:1});
 const positions={boss:position('P0','Kepala Fiktif',office),staff:position('P1','Staf Fiktif',office),guard:position('P2','Petugas Fiktif',field),guard2:position('P3','Petugas Dua',field),other:position('P4','Staf Lain',other)};
 const employee=(key,name,pos,boss=null)=>{const e=insert(db,'employees',{employee_no:`FX-${key}`,full_name:name,employment_status:'Tetap',joined_on:'2020-01-01',is_active:1});insert(db,'employee_placements',{employee_id:e.id,position_id:pos.id,supervisor_employee_id:boss?.id||null,valid_from:'2020-01-01',is_primary:1});return e;};
 const e={};
 e.boss=employee('boss','Atasan Fiktif',positions.boss);
 e.staff=employee('staff','Staf Fiktif',positions.staff,e.boss);
 e.guard=employee('guard','Petugas Fiktif',positions.guard,e.staff);
 e.guard2=employee('guard2','Petugas Dua Fiktif',positions.guard2,e.staff);
 e.other=employee('other','Pegawai Lain Fiktif',positions.other);
 e.thl=employee('thl','Pekerja Harian Fiktif',positions.guard,e.staff);
 const account=(username,employee_id=null,role=null,scope_kind='ALL',units=[])=>{
  const u=insert(db,'users',{username,password_hash:password,status:'ACTIVE',employee_id,must_change_password:0,failed_login_count:0,password_changed_at:now()});
  if(role){const g=insert(db,'user_roles',{user_id:u.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',role).id,scope_kind});for(const [id,descendants] of units)run(db,'INSERT INTO user_role_units(user_role_id,org_unit_id,include_descendants) VALUES(?,?,?)',g.id,id,descendants?1:0);}
  return u;
 };
 const reader=insert(db,'roles',{code:'ABSENSI_PEMBACA_FIXTURE',name:'Pembaca absen',is_system:0,is_active:1});
 run(db,"INSERT INTO role_permissions(role_id,permission_id) SELECT ?,id FROM permissions WHERE code='hr.attendance.read'",reader.id);
 const itRole=insert(db,'roles',{code:'IT_ADMIN_FIXTURE',name:'IT admin',is_system:0,is_active:1});
 for(const p of all(db,"SELECT id FROM permissions WHERE module_code='admin'"))run(db,'INSERT INTO role_permissions(role_id,permission_id) VALUES(?,?)',itRole.id,p.id);
 const users={boss:account('atasan',e.boss.id),staff:account('staf',e.staff.id),guard:account('petugas',e.guard.id),other:account('lain',e.other.id),
  manager:account('pengelola',null,'ABSENSI_PENGELOLA'),coordinator:account('koordinator',e.guard2.id,'ABSENSI_KOORDINATOR','ASSIGNED_UNITS',[[field.id,false]]),
  reader:account('pembaca',null,'ABSENSI_PEMBACA_FIXTURE','ASSIGNED_UNITS',[[office.id,true]]),admin:account('superadmin',null,'SUPER_ADMIN'),it:account('itadmin',null,'IT_ADMIN_FIXTURE'),hr:account('sdm',null,'SDM')};
 const photos=memoryPhotos(),locks=[];
 const deps={has,can,audit,readPhoto:key=>photos.get(key)};
 const route=(user,path='',method='GET',body={},query='')=>attendanceRoutes({db,user,p:['attendance',...path.split('/').filter(Boolean)],method,body,url:new URL('https://portal.test/?'+query)},deps);
 const runTx=(work,options={})=>{if(options.lock)locks.push(options.lock);return tx(db,()=>work(db));};
 const form=(action,body,{ip='192.0.2.10',nowMs=Date.now()}={})=>attendanceFormRequest({action,body,clientIp:ip,runTx,photos,nowMs,requestId:randomUUID()});
 return {db,units:{office,field,other},positions,e,users,photos,locks,route,form,runTx,deps};
}
async function newKeys(){
 const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const jwk=await crypto.subtle.exportKey('jwk',keys.publicKey);
 return {keys,public_key:{kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y,ext:true,key_ops:['verify']}};
}
async function sign(device,action,payload,ts=Date.now()){
 const raw=typeof payload==='string'?payload:JSON.stringify(payload);
 const bytes=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},device.keys.privateKey,new TextEncoder().encode(signatureMessage(action,device.id,ts,raw)));
 return {device_id:device.id,ts,sig:Buffer.from(bytes).toString('base64url'),payload:raw};
}
async function registerDevice(f,{owner,actor=f.users.manager}={}){
 const created=await f.route(actor,'devices','POST',{kind:'PERSONAL',owner_employee_id:owner.id});
 const device=await newKeys();
 const r=await f.form('register',{token:created.token,public_key:device.public_key,client_info:'HP fiktif'});
 device.id=r.device_id;device.row=created.device;
 return device;
}
// HP bersama yang terdaftar sebelum 27 Nov 2026 (portal tidak bisa membuatnya lagi):
// baris aktif dengan kunci HP, atau tautan pendaftaran yang belum dibuka.
async function legacySharedDevice(f,{unit=f.units.field,label='HP Pos Lama',token=null}={}){
 if(token){
  const row=insert(f.db,'attendance_devices',{kind:'SHARED',org_unit_id:unit.id,label,status:'PENDING',registration_token_hash:digest(token),
   registration_expires_at:new Date(Date.now()+DAY).toISOString(),created_by:null});
  return {row};
 }
 const device=await newKeys(),key=cleanPublicKey(device.public_key);
 const row=insert(f.db,'attendance_devices',{kind:'SHARED',org_unit_id:unit.id,label,status:'ACTIVE',public_key:JSON.stringify(key),key_thumbprint:keyThumbprint(key),
  activated_at:now(),created_by:null});
 device.id=row.id;device.row=row;
 return device;
}
const submission=(employee,kind='IN',extra={})=>({client_key:randomUUID(),employee_id:employee.id,kind,location:{...POINT,accuracy:12,age_ms:1500},photo:{mime_type:'image/jpeg',data:jpeg.toString('base64'),age_ms:2000},...extra});
const submit=async(f,device,body,nowMs=Date.now())=>f.form('submit',await sign(device,'submit',body,nowMs),{nowMs});
const addPoint=(f,extra={})=>f.route(f.users.manager,'points','POST',{name:'Titik Kantor Fiktif',...POINT,radius_m:100,...extra});
const errorWith=(status,code)=>e=>e.status===status&&(!code||e.details?.code===code);

/* ---------- Aturan murni ---------- */
test('GPS memilih titik terbaik yang masih berumur maksimal 30 detik saat dibaca',()=>{
 let time=100000;
 const gps=createGpsWindow(()=>time);
 const first={at:time,accuracy:5};
 const second={at:time+20000,accuracy:12};
 assert.equal(gps.add(first),first);
 time+=20000;assert.equal(gps.add(second),first);
 time+=10000;assert.equal(gps.best(),first);
 time+=1000;assert.equal(gps.add({at:time,accuracy:350}),second);
 const newest={at:time,accuracy:12};
 assert.equal(gps.add(newest),newest);
 assert.equal(gps.add({at:time-5000,accuracy:12}),newest);
 time+=30001;assert.equal(gps.best(),null);
 assert.equal(gps.add(first),null);
});

test('rules: distance, point matching, jumps, WITA dates and flag parsing',()=>{
 assert(Math.abs(distanceMeters(-8.3741,115.4512,-8.3741,115.4512))<0.001);
 const north=distanceMeters(-8.3741,115.4512,-8.3732,115.4512);assert(north>99&&north<101,String(north));
 const points=[{id:'a',name:'A',...POINT,radius_m:100},{id:'b',name:'B',latitude:-8.3641,longitude:115.4512,radius_m:50}];
 assert.deepEqual(matchPoint(points,-8.3742,115.4512),{point:points[0],distance:11,within:true});
 const outside=matchPoint(points,-8.3700,115.4512);assert.equal(outside.within,false);assert.equal(outside.point.id,'a');
 assert.equal(matchPoint([],0,0),null);
 // Titik yang memuat lokasi dipilih meskipun pusat titik lain lebih dekat.
 const nested=[{id:'small',name:'Kecil',...POINT,radius_m:20},{id:'big',name:'Besar',latitude:-8.3747,longitude:115.4512,radius_m:1000}];
 assert.deepEqual([matchPoint(nested,-8.37435,115.4512).point.id,matchPoint(nested,-8.37435,115.4512).within],['big',true]);
 assert.equal(matchPoint(nested,-8.37412,115.4512).point.id,'small','dua titik memuat lokasi: yang pusatnya terdekat');
 const base={recorded_at:'2026-11-04T00:00:00.000Z',...POINT,accuracy_m:10};
 assert.equal(jumped(base,{recorded_at:'2026-11-04T00:10:00.000Z',latitude:-8.8,longitude:115.4512,accuracy_m:10}),true);
 assert.equal(jumped(base,{recorded_at:'2026-11-04T05:00:00.000Z',latitude:-8.8,longitude:115.4512,accuracy_m:10}),false,'47 km dalam 5 jam masih wajar');
 assert.equal(jumped(base,{recorded_at:'2026-11-04T00:01:00.000Z',latitude:-8.3780,longitude:115.4512,accuracy_m:10}),false,'di bawah 1 km tidak dihitung melompat');
 assert.equal(jumped(null,base),false);
 assert.equal(witaDate(Date.parse('2026-11-04T16:30:00.000Z')),'2026-11-05');assert.equal(shiftDay('2026-03-01',-1),'2026-02-28');
 assert.deepEqual(parseFlags('["DI_LUAR_TITIK","BUKAN_TANDA"]'),['DI_LUAR_TITIK']);assert.deepEqual(parseFlags('rusak'),[]);
});
test('rules: checkout limit is 9 hours from check-in, per minute; anywhere access and Keamanan night check-ins keep 16 hours',()=>{
 const at=(day,clock)=>new Date(wita(day,clock)).toISOString(),day='2026-12-01';
 assert.equal(checkoutHoursFor({since:at(day,'08:00')}),9);
 assert.equal(checkoutHoursFor({anywhere:true,since:at(day,'08:00')}),16);
 assert.equal(checkoutHoursFor({nightShiftPosition:true,since:at(day,'17:59')}),9,'Keamanan Wilayah siang/sore tetap 9 jam');
 assert.equal(checkoutHoursFor({nightShiftPosition:true,since:at(day,'18:00')}),16);
 assert.equal(checkoutHoursFor({nightShiftPosition:true,since:at(day,'23:59')}),16);
 assert.equal(checkoutHoursFor({nightShiftPosition:true,since:at(day,'00:30')}),9,'sesudah tengah malam batas 9 jam sudah cukup');
 assert.deepEqual(nightShiftPositions,['BPB_PLK_P048','BPB_PLK_P049','BPB_PLK_P074','BPB_PLK_P075','BPB_PLK_P076','BPB_PLK_P077']);
 const since=at(day,'08:00');
 assert.deepEqual([wita(day,'17:00')+59000,wita(day,'17:01')].map(now=>withinCheckout(since,9,now)),[true,false]);
 assert.equal(withinCheckout(since,9,wita(day,'07:59')),false,'belum masuk');
 const events=[{id:'1',employee_id:'e',kind:'IN',recorded_at:since,work_date:day,flags:'[]'}];
 assert.equal(dayStatus({events,nowMs:wita(day,'17:30')}).status,'BELUM_PULANG','bawaan tetap 16 jam');
 assert.equal(dayStatus({events,nowMs:wita(day,'17:30'),checkoutHours:()=>9}).status,'TANPA_PULANG');
 assert.equal(dayStatus({events,nowMs:wita(day,'16:59'),checkoutHours:()=>9}).status,'BELUM_PULANG');
 // Batas dihitung dari jam masuk yang berlaku (koreksi), sama dengan Edge.
 const corrected=dayStatus({events,corrections:[{in_at:at(day,'09:00'),created_at:at(day,'10:00')}],nowMs:wita(day,'17:30'),checkoutHours:()=>9});
 assert.equal(corrected.status,'BELUM_PULANG');
 const recap=buildRecap({employees:[{id:'e'},{id:'x'}],events:[...events,{...events[0],id:'2',employee_id:'x'}],from:day,to:day,nowMs:wita(day,'17:30'),checkoutLimit:id=>id==='x'?16:9});
 assert.deepEqual(recap.map(r=>r.days[0].status),['TANPA_PULANG','BELUM_PULANG']);
});
test('rules: day status from raw events, corrections, notes and leave; recap counts every day once',()=>{
 const day='2026-11-03',t=c=>new Date(wita(day,c)).toISOString(),later=wita(day,'23:00')+30*DAY;
 const ev=(id,kind,clock,flags=[])=>({id,employee_id:'e',kind,recorded_at:t(clock),work_date:day,flags:JSON.stringify(flags)});
 const full=dayStatus({events:[ev('1','IN','07:55'),ev('2','OUT','16:05')],nowMs:later});
 assert.deepEqual([full.status,full.minutes,full.corrected],['HADIR',490,false]);
 assert.equal(dayStatus({events:[ev('1','IN','07:55')],nowMs:wita(day,'12:00')}).status,'BELUM_PULANG');
 const missing=dayStatus({events:[ev('1','IN','07:55')],nowMs:later});assert.equal(missing.status,'TANPA_PULANG');assert(missing.flags.includes('TANPA_PULANG'));
 assert.equal(dayStatus({events:[ev('2','OUT','16:05')],nowMs:later}).status,'TANPA_MASUK');
 const fixed=dayStatus({events:[ev('1','IN','07:55')],corrections:[{out_at:t('16:00'),created_at:t('17:00')}],nowMs:later});
 assert.deepEqual([fixed.status,fixed.minutes,fixed.corrected],['HADIR',485,true]);
 const voided=dayStatus({events:[ev('1','IN','07:55'),ev('2','OUT','16:05')],corrections:[{void_event_id:'1',created_at:t('17:00')}],nowMs:later});
 assert.deepEqual([voided.status,voided.event_ids],['TANPA_MASUK',['2']]);
 assert.equal(dayStatus({note:{id:'n',kind:'SAKIT',note:''},nowMs:later}).status,'SAKIT');
 assert.equal(dayStatus({leave:{leave_type:'ANNUAL'},note:{kind:'IZIN'},nowMs:later}).status,'CUTI');
 const onLeave=dayStatus({events:[ev('1','IN','07:55'),ev('2','OUT','16:05')],leave:{leave_type:'ANNUAL'},nowMs:later});
 assert.equal(onLeave.status,'HADIR');assert(onLeave.flags.includes('SAAT_CUTI'));
 assert.equal(dayStatus({nowMs:later}).status,'TIDAK_ADA_CATATAN');
 const recap=buildRecap({employees:[{id:'e'}],events:[ev('1','IN','07:55',['DI_LUAR_TITIK']),ev('2','OUT','16:05')],notes:[{employee_id:'e',work_date:'2026-11-04',kind:'IZIN'}],
  leaveDays:[{employee_id:'e',work_date:'2026-11-05',leave_type:'ANNUAL'}],from:'2026-11-02',to:'2026-11-05',nowMs:later});
 assert.deepEqual(recap[0].summary,{hadir:1,tanpa_pulang:0,tanpa_masuk:0,belum_pulang:0,cuti:1,izin:1,sakit:0,dinas_luar:0,tanpa_catatan:1,ditandai:1,menit:490});
 assert.deepEqual(recap[0].days.map(d=>[d.date,d.status]),[['2026-11-03','HADIR'],['2026-11-04','IZIN'],['2026-11-05','CUTI']]);
});
test('rules: device keys are cleaned to public P-256 JWK and signatures bind action, device, time and payload',async()=>{
 const device=await newKeys();device.id=randomUUID();
 const key=cleanPublicKey(device.public_key);assert.deepEqual(Object.keys(key),['crv','kty','x','y']);
 assert.equal(cleanPublicKey({...device.public_key,d:'x'.repeat(43)}),null,'kunci privat tidak pernah diterima');
 assert.equal(cleanPublicKey({...device.public_key,crv:'P-384'}),null);
 assert.match(keyThumbprint(key),/^[a-f0-9]{64}$/);
 const signed=await sign(device,'context',{a:1},1000);
 assert(await verifySignature(JSON.stringify(key),signatureMessage('context',device.id,1000,signed.payload),signed.sig));
 for(const [action,id,ts,payload] of [['submit',device.id,1000,signed.payload],['context',randomUUID(),1000,signed.payload],['context',device.id,1001,signed.payload],['context',device.id,1000,'{"a":2}']])
  assert.equal(await verifySignature(JSON.stringify(key),signatureMessage(action,id,ts,payload),signed.sig),false);
});

/* ---------- Role dan izin ---------- */
test('role templates: Pengelola Absensi holds four permissions, Koordinator only devices; SDM and IT admin hold none',t=>{
 const f=fixture(t),codes=user=>new Set(grants(f.db,user).map(g=>g.code).filter(c=>c.startsWith('hr.attendance.')));
 assert.deepEqual([...codes(f.users.manager)].sort(),['hr.attendance.devices','hr.attendance.manage','hr.attendance.read','hr.attendance.settings']);
 assert.deepEqual([...codes(f.users.coordinator)],['hr.attendance.devices']);
 assert.equal(codes(f.users.admin).size,4);
 for(const user of [f.users.hr,f.users.it,f.users.boss])assert.equal(codes(user).size,0);
 assert.equal(one(f.db,"SELECT name FROM roles WHERE code='ABSENSI_PENGELOLA'").name,'Pengelola Absensi');
});
test('accounts must change a temporary password before using Absensi',async t=>{
 const f=fixture(t);run(f.db,'UPDATE users SET must_change_password=1 WHERE id=?',f.users.staff.id);
 await assert.rejects(f.route({...f.users.staff,must_change_password:1},'overview'),errorWith(428));
});

/* ---------- Pendaftaran HP ---------- */
test('personal phone: single-use WhatsApp link, owner phone for wa.me, coordinator limited to own unit',async t=>{
 const f=fixture(t);run(f.db,"UPDATE employees SET phone='0812-3456-7890' WHERE id=?",f.e.guard.id);
 await assert.rejects(f.route(f.users.coordinator,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.other.id}),errorWith(403));
 await assert.rejects(f.route(f.users.boss,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.staff.id}),errorWith(403));
 const created=await f.route(f.users.coordinator,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.guard.id});
 assert.match(created.token,/^[a-f0-9]{64}$/);assert.equal(created.phone,'6281234567890');assert.equal(created.device.status,'PENDING');
 assert(!JSON.stringify(one(f.db,'SELECT * FROM attendance_devices WHERE id=?',created.device.id)).includes(created.token),'token hanya disimpan sebagai hash');
 const preview=await f.form('registration',{token:created.token});
 assert.deepEqual([preview.kind,preview.owner.name,preview.unit.name],['PERSONAL','Petugas Fiktif','Pos Fiktif']);
 const keys=await newKeys(),registered=await f.form('register',{token:created.token,public_key:keys.public_key,client_info:'Android fiktif'});
 assert.equal(registered.status,'ACTIVE');assert.equal(registered.device_id,created.device.id);
 await assert.rejects(f.form('register',{token:created.token,public_key:(await newKeys()).public_key}),errorWith(404),'tautan sekali pakai');
 await assert.rejects(f.form('registration',{token:'f'.repeat(64)}),errorWith(404));
 const second=await f.route(f.users.manager,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.staff.id});
 assert.equal(second.phone,'','nomor tidak tercatat');
 await assert.rejects(f.form('register',{token:second.token,public_key:keys.public_key}),errorWith(409),'satu kunci untuk satu pendaftaran');
 await assert.rejects(f.form('register',{token:second.token,public_key:{...keys.public_key,x:'bukan'}}),errorWith(422));
 for(const actor of [f.users.coordinator,f.users.manager,f.users.admin])
  await assert.rejects(f.route(actor,'devices','POST',{kind:'SHARED',org_unit_id:f.units.field.id,label:'HP Pos Fiktif 3'}),e=>e.status===422&&/HP bersama tidak dipakai lagi/.test(e.message),'HP bersama tidak bisa didaftarkan lagi');
 await assert.rejects(f.route(f.users.manager,'devices','POST',{kind:'LAIN',owner_employee_id:f.e.guard.id}),errorWith(422));
 const list=await f.route(f.users.coordinator,'devices');
 assert.deepEqual(list.devices.map(d=>d.label).sort(),['HP pribadi Petugas Fiktif'],'koordinator hanya melihat HP unitnya');
 assert.equal((await f.route(f.users.manager,'devices')).devices.length,2);
 const audits=all(f.db,"SELECT action FROM audit_events WHERE object_type='attendance_devices' ORDER BY occurred_at").map(a=>a.action);
 assert(audits.includes('ACTIVATE')&&audits.filter(a=>a==='CREATE').length===2);
 assert.equal(one(f.db,"SELECT count(*) n FROM attendance_devices WHERE kind='SHARED'").n,0);
});
test('signed requests: unknown devices, bad signatures and clock skew are refused; CLOCK carries server time',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});
 const good=await sign(device,'context',{});
 const context=await f.form('context',good);assert.equal(context.device.status,'ACTIVE');
 await assert.rejects(f.form('context',{...good,sig:good.sig.slice(0,-2)+'AA'}),errorWith(401));
 await assert.rejects(f.form('context',{...good,device_id:randomUUID()}),errorWith(401));
 await assert.rejects(f.form('search',{...good}),errorWith(401),'tanda tangan terikat ke tindakan');
 const skewed=await sign(device,'context',{},Date.now()-11*60000);
 await assert.rejects(f.form('context',skewed),e=>e.status===401&&e.details?.code==='CLOCK'&&Number.isFinite(Date.parse(e.details.server_time)));
 const other=await newKeys();other.id=device.id;
 await assert.rejects(f.form('context',await sign(other,'context',{})),errorWith(401),'kunci lain untuk ID yang sama');
});
test('names on a personal phone: the owner, then only the owner’s direct reports; search stays inside that list',async t=>{
 const f=fixture(t),guardPhone=await registerDevice(f,{owner:f.e.guard}),staffPhone=await registerDevice(f,{owner:f.e.staff}),bossPhone=await registerDevice(f,{owner:f.e.boss});
 const context=async (device,payload={people_format:'direct-reports'})=>f.form('context',await sign(device,'context',payload));
 const names=result=>result.people.map(p=>[p.name,p.group]);
 const mine=await context(guardPhone);
 assert.deepEqual(mine.people,[{id:f.e.guard.id,name:'Petugas Fiktif',position:'Petugas Fiktif',unit:'Pos Fiktif',group:'owner'}],'tanpa bawahan: hanya pemilik');
 assert(!JSON.stringify(mine).includes('FX-'),'nomor pegawai tidak dikirim ke HP');
 assert.equal(mine.points_ready,false);
 assert.deepEqual(names(await context(staffPhone)),[['Staf Fiktif','owner'],['Pekerja Harian Fiktif','team'],['Petugas Dua Fiktif','team'],['Petugas Fiktif','team']]);
 assert.deepEqual(names(await context(bossPhone)),[['Atasan Fiktif','owner'],['Staf Fiktif','team']],'bawahan tidak langsung tidak ikut');
 assert.deepEqual(names(await context(staffPhone,{})),[['Staf Fiktif','owner'],['Pekerja Harian Fiktif','unit'],['Petugas Dua Fiktif','unit'],['Petugas Fiktif','unit']],'pemilih lama hanya merender grup owner, recent, dan unit');
 // Pencarian (dipakai HP versi lama) hanya mengembalikan nama dari daftar itu.
 await assert.rejects(f.form('search',await sign(staffPhone,'search',{query:'pe'})),errorWith(422));
 assert.deepEqual((await f.form('search',await sign(staffPhone,'search',{query:'fiktif'}))).people.map(p=>p.name),['Pekerja Harian Fiktif','Petugas Dua Fiktif','Petugas Fiktif','Staf Fiktif']);
 assert.deepEqual((await f.form('search',await sign(staffPhone,'search',{query:'lain'}))).people,[],'pegawai lain tidak bisa dicari');
 assert.deepEqual((await f.form('search',await sign(guardPhone,'search',{query:'petugas'}))).people.map(p=>p.name),['Petugas Fiktif'],'rekan satu unit tidak bisa dicari');
 // Daftar mengikuti penempatan utama yang berlaku: pindah atasan, nonaktif, dan penempatan ganda.
 run(f.db,'UPDATE employee_placements SET supervisor_employee_id=? WHERE employee_id=?',f.e.boss.id,f.e.guard2.id);
 run(f.db,'UPDATE employees SET is_active=0 WHERE id=?',f.e.guard.id);
 insert(f.db,'employee_placements',{employee_id:f.e.thl.id,position_id:f.positions.guard2.id,supervisor_employee_id:f.e.staff.id,valid_from:'2020-01-01',is_primary:1});
 assert.deepEqual(names(await context(staffPhone)),[['Staf Fiktif','owner']]);
 assert.deepEqual(names(await context(bossPhone)),[['Atasan Fiktif','owner'],['Petugas Dua Fiktif','team'],['Staf Fiktif','team']]);
});
test('registration session: many phones at once, approval by coordinator, duplicates visible, closing rejects the rest',async t=>{
 const f=fixture(t);
 await assert.rejects(f.route(f.users.coordinator,'sessions','POST',{org_unit_id:f.units.other.id,minutes:10}),errorWith(403));
 await assert.rejects(f.route(f.users.coordinator,'sessions','POST',{org_unit_id:f.units.field.id,minutes:31}),errorWith(422));
 const opened=await f.route(f.users.coordinator,'sessions','POST',{org_unit_id:f.units.field.id,minutes:10});
 const preview=await f.form('session',{token:opened.token});assert.deepEqual(preview.people.map(p=>p.name).sort(),['Pekerja Harian Fiktif','Petugas Dua Fiktif','Petugas Fiktif']);
 const phone=async employee=>{const keys=await newKeys(),r=await f.form('session-register',{token:opened.token,employee_id:employee.id,public_key:keys.public_key});keys.id=r.device_id;assert.equal(r.status,'PENDING');return keys;};
 await assert.rejects(f.form('session-register',{token:opened.token,employee_id:f.e.other.id,public_key:(await newKeys()).public_key}),errorWith(422),'nama di luar unit sesi');
 const a=await phone(f.e.guard),b=await phone(f.e.thl),c=await phone(f.e.guard);
 const waiting=await f.form('context',await sign(a,'context',{}));assert.equal(waiting.device.status,'PENDING');assert.equal(waiting.people,undefined);
 await assert.rejects(submit(f,a,submission(f.e.guard)),errorWith(403));
 const view=(await f.route(f.users.coordinator,`sessions/${opened.session.id}`)).session;
 assert.deepEqual(view.devices.map(d=>[d.owner.name,d.duplicate_name]),[['Petugas Fiktif',true],['Pekerja Harian Fiktif',false],['Petugas Fiktif',true]]);
 const pending=id=>view.devices.find(d=>d.id===id);
 await f.route(f.users.coordinator,`devices/${a.id}/approve`,'POST',{row_version:pending(a.id).row_version});
 await f.route(f.users.coordinator,`devices/${c.id}/reject`,'POST',{row_version:pending(c.id).row_version});
 assert.equal((await f.form('context',await sign(a,'context',{}))).people[0].group,'owner');
 const fresh=(await f.route(f.users.coordinator,`sessions/${opened.session.id}`)).session;
 await f.route(f.users.coordinator,`sessions/${opened.session.id}/close`,'POST',{row_version:fresh.row_version});
 assert.equal(one(f.db,'SELECT status FROM attendance_devices WHERE id=?',b.id).status,'REJECTED');
 await assert.rejects(f.form('session',{token:opened.token}),errorWith(404));
 assert.equal((await f.route(f.users.coordinator,'devices')).sessions.length,0);
});
test('re-registering the same phone revokes the old registration only with proof of the old key',async t=>{
 const f=fixture(t),old=await registerDevice(f,{owner:f.e.guard});
 const next=await f.route(f.users.manager,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.staff.id});
 const keys=await newKeys();
 await assert.rejects(f.form('register',{token:next.token,public_key:keys.public_key,replaces:await sign(old,'replace',{token:'0'.repeat(64)})}),errorWith(400),'bukti terikat ke tautan baru');
 const r=await f.form('register',{token:next.token,public_key:keys.public_key,replaces:await sign(old,'replace',{token:next.token})});
 assert.equal(r.status,'ACTIVE');assert.equal(one(f.db,'SELECT status FROM attendance_devices WHERE id=?',old.id).status,'REVOKED');
 await assert.rejects(f.form('context',await sign(old,'context',{})).then(c=>{if(c.device.status!=='ACTIVE')throw Object.assign(new Error('inactive'),{status:403});}),errorWith(403));
});
test('lost replies: the same link and the same key give the same phone back; other keys stay refused',async t=>{
 const f=fixture(t);
 const created=await f.route(f.users.manager,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.guard.id});
 const keys=await newKeys();
 const first=await f.form('register',{token:created.token,public_key:keys.public_key});
 // Sinyal putus sesudah server menyimpan: HP mengirim ulang dengan kunci yang sama.
 const again=await f.form('register',{token:created.token,public_key:keys.public_key});
 assert.deepEqual([again.device_id,again.status,again.recovered],[first.device_id,'ACTIVE',true]);
 await assert.rejects(f.form('register',{token:created.token,public_key:(await newKeys()).public_key}),errorWith(404),'tautan tetap sekali pakai untuk kunci lain');
 assert.equal(all(f.db,"SELECT id FROM audit_events WHERE action='ACTIVATE' AND object_key=?",first.device_id).length,1);
 // HP yang sudah dinonaktifkan tidak hidup lagi lewat tautan lama.
 const row=one(f.db,'SELECT row_version FROM attendance_devices WHERE id=?',first.device_id);
 await f.route(f.users.manager,`devices/${first.device_id}/revoke`,'POST',{row_version:row.row_version,reason:'HP hilang di pos'});
 await assert.rejects(f.form('register',{token:created.token,public_key:keys.public_key}),errorWith(404));
 // Sesi pendaftaran: sesi, kunci, dan nama yang sama → HP yang sama, tidak tercatat dua kali.
 const opened=await f.route(f.users.manager,'sessions','POST',{org_unit_id:f.units.field.id,minutes:10});
 const phone=await newKeys();
 const a=await f.form('session-register',{token:opened.token,employee_id:f.e.thl.id,public_key:phone.public_key});
 const b=await f.form('session-register',{token:opened.token,employee_id:f.e.thl.id,public_key:phone.public_key});
 assert.deepEqual([b.device_id,b.status,b.recovered],[a.device_id,'PENDING',true]);
 assert.equal(one(f.db,'SELECT count(*) n FROM attendance_devices WHERE session_id=?',opened.session.id).n,1);
 await assert.rejects(f.form('session-register',{token:opened.token,employee_id:f.e.guard.id,public_key:phone.public_key}),errorWith(409),'kunci yang sama untuk nama lain');
});
test('re-registering with proof from a phone the server does not know (restored backup) is allowed; known phones still need their key',async t=>{
 const f=fixture(t),known=await registerDevice(f,{owner:f.e.guard});
 const link=await f.route(f.users.manager,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.staff.id});
 const preview=await f.form('registration',{token:link.token});assert(Number.isFinite(Date.parse(preview.server_time)),'jam server untuk menandatangani bukti');
 const ghost=await newKeys();ghost.id=randomUUID();
 const keys=await newKeys(),r=await f.form('register',{token:link.token,public_key:keys.public_key,replaces:await sign(ghost,'replace',{token:link.token})});
 assert.equal(r.status,'ACTIVE');
 const next=await f.route(f.users.manager,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.thl.id});
 const impostor=await newKeys();impostor.id=known.id;
 await assert.rejects(f.form('register',{token:next.token,public_key:(await newKeys()).public_key,replaces:await sign(impostor,'replace',{token:next.token})}),errorWith(401),'ID HP yang dikenal tanpa kuncinya');
 assert.equal(one(f.db,'SELECT status FROM attendance_devices WHERE id=?',known.id).status,'ACTIVE');
 const session=await f.route(f.users.manager,'sessions','POST',{org_unit_id:f.units.field.id,minutes:10});
 assert(Number.isFinite(Date.parse((await f.form('session',{token:session.token})).server_time)));
});
test('person status: times only for the owner on their own phone; a supervisor checking in a direct report sees the state only',async t=>{
 const f=fixture(t),personal=await registerDevice(f,{owner:f.e.guard}),supervisor=await registerDevice(f,{owner:f.e.staff});await addPoint(f);
 const day=yesterday(),inAt=wita(day,'07:58'),outAt=wita(day,'16:03');
 const status=async(device,employee,nowMs)=>f.form('person',await sign(device,'person',{employee_id:employee.id},nowMs),{nowMs});
 await submit(f,supervisor,submission(f.e.guard),inAt);
 const morning=wita(day,'09:00');
 const own=await status(personal,f.e.guard,morning);
 assert.deepEqual([own.suggested,own.state,own.open_since],['OUT','OPEN',new Date(inAt).toISOString()]);
 const byBoss=await status(supervisor,f.e.guard,morning);
 assert.deepEqual([byBoss.suggested,byBoss.state,byBoss.open_since,byBoss.last_today],['OUT','OPEN',null,null]);
 const team=await status(supervisor,f.e.thl,morning);
 assert.deepEqual([team.suggested,team.state,team.open_since,team.last_today],['IN','NONE',null,null]);
 await submit(f,supervisor,submission(f.e.guard,'OUT'),outAt);
 const evening=wita(day,'17:00');
 const after=await status(supervisor,f.e.guard,evening);
 assert.deepEqual([after.suggested,after.state,after.open_since,after.last_today],['IN','DONE',null,null]);
 const mine=await status(personal,f.e.guard,evening);
 assert.deepEqual([mine.state,mine.last_today.kind,mine.last_today.recorded_at],['DONE','OUT',new Date(outAt).toISOString()]);
 await assert.rejects(status(personal,f.e.thl,evening),errorWith(403,'NOT_DIRECT_SUPERVISOR'),'rekan kerja tidak bisa mengabsenkan');
});

/* ---------- Absen untuk bawahan ---------- */
test('only the direct supervisor can check someone else in, from the supervisor’s own phone',async t=>{
 const f=fixture(t),colleague=await registerDevice(f,{owner:f.e.guard}),supervisor=await registerDevice(f,{owner:f.e.staff}),indirect=await registerDevice(f,{owner:f.e.boss});
 await addPoint(f);
 const day=yesterday(),at=c=>wita(day,c);
 const refused=errorWith(403,'NOT_DIRECT_SUPERVISOR');
 const attempts=async(device,employee)=>{
  await assert.rejects(f.form('person',await sign(device,'person',{employee_id:employee.id})),refused);
  await assert.rejects(f.form('check-location',await sign(device,'check-location',{employee_id:employee.id,location:submission(employee).location})),refused);
  await assert.rejects(submit(f,device,submission(employee),at('08:00')),refused);
 };
 await attempts(colleague,f.e.thl);       // rekan satu unit, atasannya sama
 await attempts(indirect,f.e.guard);      // atasan tidak langsung
 await attempts(supervisor,f.e.boss);     // atasan dari pemilik HP
 await attempts(supervisor,f.e.other);    // pegawai unit lain
 assert.equal(f.photos.log.length,0,'selfie tidak diunggah sebelum hak dicek');
 assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events').n,0);
 // Atasan langsung: tercatat atas nama bawahannya, lewat HP atasan.
 const receipt=await submit(f,supervisor,submission(f.e.thl),at('08:05'));
 assert.deepEqual([receipt.employee.name,receipt.kind,receipt.duplicate],['Pekerja Harian Fiktif','IN',false]);
 assert.equal(one(f.db,'SELECT device_id FROM attendance_events WHERE id=?',receipt.event_id).device_id,supervisor.id);
 // Pemilik HP tetap bisa absen untuk dirinya sendiri, termasuk atasan.
 assert.equal((await submit(f,supervisor,submission(f.e.staff),at('08:06'))).employee.name,'Staf Fiktif');
 assert.equal((await submit(f,colleague,submission(f.e.guard),at('08:07'))).employee.name,'Petugas Fiktif');
 // Penempatan utama ganda: atasan langsung tidak pasti, jadi tidak bisa diabsenkan dari HP orang lain.
 insert(f.db,'employee_placements',{employee_id:f.e.guard2.id,position_id:f.positions.guard.id,supervisor_employee_id:f.e.staff.id,valid_from:'2020-01-01',is_primary:1});
 await assert.rejects(submit(f,supervisor,submission(f.e.guard2),at('08:10')),refused);
 // Hak diperiksa ulang saat absen dicatat: atasan berganti selagi selfie diunggah → ditolak, selfie dibuang.
 const moving=submission(f.e.guard,'OUT');
 f.photos.onPut=()=>{run(f.db,'UPDATE employee_placements SET supervisor_employee_id=? WHERE employee_id=?',f.e.boss.id,f.e.guard.id);};
 await assert.rejects(submit(f,supervisor,moving,at('08:15')),refused);
 f.photos.onPut=null;
 assert.deepEqual(f.photos.log.slice(-2).map(([op])=>op),['put','discard']);
 assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events').n,3);
 // Absen yang sudah tercatat tetap dikenali bila kirimannya diulang sesudah atasan berganti.
 run(f.db,'UPDATE employee_placements SET supervisor_employee_id=? WHERE employee_id=?',f.e.boss.id,f.e.thl.id);
 const thlIn=one(f.db,'SELECT client_key FROM attendance_events WHERE id=?',receipt.event_id).client_key;
 const again=await submit(f,supervisor,{...submission(f.e.thl),client_key:thlIn},at('08:20'));
 assert.deepEqual([again.event_id,again.duplicate],[receipt.event_id,true]);
 await assert.rejects(submit(f,supervisor,submission(f.e.thl,'OUT'),at('16:00')),refused,'absen baru mengikuti atasan yang berlaku');
});
test('Kepala Urusan can record every level of their own reporting chain from their personal phone',async t=>{
 const f=fixture(t),chief=await registerDevice(f,{owner:f.e.boss});
 await addPoint(f);
 run(f.db,'UPDATE positions SET name=? WHERE id=?','Kepala Urusan Fiktif',f.positions.boss.id);
 run(f.db,'UPDATE positions SET org_unit_id=? WHERE id=?',f.units.office.id,f.positions.other.id);
 run(f.db,'UPDATE employee_placements SET supervisor_employee_id=? WHERE employee_id=?',f.e.guard.id,f.e.guard2.id);
 const call=async(action,payload)=>f.form(action,await sign(chief,action,payload));
 const context=()=>call('context',{people_format:'direct-reports'});
 const refused=errorWith(403,'NOT_DIRECT_SUPERVISOR');
 const at=time=>wita(yesterday(),time);
 const team=await context();
 assert.equal(team.indirect_reports,true);
 assert.deepEqual(team.people.map(p=>p.id),[f.e.boss.id,f.e.thl.id,f.e.guard2.id,f.e.guard.id,f.e.staff.id]);
 assert.deepEqual((await call('search',{query:'fiktif'})).people.map(p=>p.id).sort(),team.people.map(p=>p.id).sort());
 assert.equal((await call('person',{employee_id:f.e.guard2.id})).employee.id,f.e.guard2.id);
 await assert.rejects(call('person',{employee_id:f.e.other.id}),refused,'pegawai di unit yang sama tetapi di luar rantai');
 const entry=submission(f.e.guard2);
 assert.equal((await call('check-location',{employee_id:entry.employee_id,location:entry.location})).allowed,true);
 const inEvent=await submit(f,chief,entry,at('08:00'));
 const outEvent=await submit(f,chief,submission(f.e.guard2,'OUT'),at('16:00'));
 assert.deepEqual([inEvent.employee.id,outEvent.employee.id,outEvent.kind],[f.e.guard2.id,f.e.guard2.id,'OUT']);
 assert.equal(one(f.db,'SELECT pair_event_id FROM attendance_events WHERE id=?',outEvent.event_id).pair_event_id,inEvent.event_id);

 f.photos.onPut=()=>run(f.db,'UPDATE employee_placements SET supervisor_employee_id=? WHERE employee_id=?',f.e.other.id,f.e.staff.id);
 await assert.rejects(submit(f,chief,submission(f.e.guard),at('08:15')),refused,'rantai diperiksa ulang sesudah unggah');
 f.photos.onPut=null;
 assert.deepEqual(f.photos.log.slice(-2).map(([action])=>action),['put','discard']);
 assert.deepEqual((await context()).people.map(p=>p.id),[f.e.boss.id]);

 run(f.db,'UPDATE employee_placements SET supervisor_employee_id=? WHERE employee_id=?',f.e.boss.id,f.e.staff.id);
 const duplicate=insert(f.db,'employee_placements',{employee_id:f.e.staff.id,position_id:f.positions.staff.id,supervisor_employee_id:f.e.boss.id,valid_from:'2020-01-01',is_primary:1});
 await assert.rejects(call('person',{employee_id:f.e.guard.id}),refused,'penempatan ganda di tengah rantai');
 run(f.db,'UPDATE employee_placements SET valid_to=? WHERE id=?','2020-01-02',duplicate.id);
 run(f.db,'UPDATE positions SET is_active=0 WHERE id=?',f.positions.boss.id);
 const directOnly=await context();
 assert.equal(directOnly.indirect_reports,false);
 assert.deepEqual(directOnly.people.map(p=>p.id),[f.e.boss.id,f.e.staff.id]);
 await assert.rejects(call('person',{employee_id:f.e.guard.id}),refused,'jabatan Kepala Urusan nonaktif');
});

test('shared phones are retired: no use, no new registrations or links; the phone can be re-registered as a personal phone',async t=>{
 const f=fixture(t),shared=await legacySharedDevice(f);await addPoint(f);
 const retired=errorWith(403,'SHARED_RETIRED');
 const context=await f.form('context',await sign(shared,'context',{}));
 assert.deepEqual([context.device.kind,context.device.status,context.device.retired,context.people],['SHARED','REVOKED',true,undefined]);
 assert.equal(attendanceRetentionDue('context',context),false);
 await assert.rejects(f.form('person',await sign(shared,'person',{employee_id:f.e.guard.id})),retired);
 await assert.rejects(f.form('search',await sign(shared,'search',{query:'fiktif'})),retired);
 await assert.rejects(f.form('check-location',await sign(shared,'check-location',{employee_id:f.e.guard.id,location:submission(f.e.guard).location})),retired);
 await assert.rejects(submit(f,shared,submission(f.e.guard)),retired);
 assert.equal(f.photos.log.length,0);assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events').n,0);
 // Tautan HP bersama yang dibuat sebelumnya tidak bisa dipakai mendaftar.
 const token='c'.repeat(64),{row:pending}=await legacySharedDevice(f,{label:'HP Pos Belum Dibuka',token});
 await assert.rejects(f.form('registration',{token}),e=>e.status===404&&/HP bersama/.test(e.message));
 await assert.rejects(f.form('register',{token,public_key:(await newKeys()).public_key}),e=>e.status===404&&/HP bersama/.test(e.message));
 assert.equal(one(f.db,'SELECT status FROM attendance_devices WHERE id=?',pending.id).status,'PENDING');
 // Portal: tetap tampil (riwayat), ditandai tidak dipakai, tanpa tautan baru, tetap bisa dinonaktifkan.
 const list=(await f.route(f.users.manager,'devices')).devices,row=id=>list.find(d=>d.id===id);
 assert.deepEqual([row(shared.id).retired,row(pending.id).retired],[true,true]);
 await assert.rejects(f.route(f.users.manager,`devices/${pending.id}/link`,'POST',{row_version:row(pending.id).row_version}),e=>e.status===409&&/HP bersama/.test(e.message));
 await f.route(f.users.manager,`devices/${pending.id}/revoke`,'POST',{row_version:row(pending.id).row_version,reason:'HP bersama tidak dipakai lagi'});
 // HP yang sama didaftarkan ulang sebagai HP pribadi koordinator: pendaftaran bersama dicabut.
 const link=await f.route(f.users.manager,'devices','POST',{kind:'PERSONAL',owner_employee_id:f.e.staff.id});
 const keys=await newKeys(),r=await f.form('register',{token:link.token,public_key:keys.public_key,replaces:await sign(shared,'replace',{token:link.token})});
 keys.id=r.device_id;
 assert.equal(one(f.db,'SELECT status FROM attendance_devices WHERE id=?',shared.id).status,'REVOKED');
 assert.equal((await submit(f,keys,submission(f.e.guard))).employee.name,'Petugas Fiktif','bawahan langsung koordinator');
});

/* ---------- Absen ---------- */
test('check-in and check-out: inside the point, paired by the server, selfie stored once, duplicates idempotent',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});await addPoint(f);
 const day=yesterday(),inAt=wita(day,'07:58'),outAt=wita(day,'16:03');
 const first=submission(f.e.guard);const receipt=await submit(f,device,first,inAt);
 assert.deepEqual([receipt.kind,receipt.work_date,receipt.point_name,receipt.within_point,receipt.duplicate],['IN',day,'Titik Kantor Fiktif',true,false]);
 assert(attendanceSubmitted('submit',receipt));assert.deepEqual(f.locks,[`portal.attendance:${f.e.guard.id}`],'kunci per pegawai, bukan kunci global');
 const again=await submit(f,device,first,inAt+5000);assert.equal(again.duplicate,true);assert.equal(again.event_id,receipt.event_id);assert(!attendanceSubmitted('submit',again));
 assert.equal(f.photos.log.filter(([op])=>op==='put').length,1,'kiriman ulang tidak mengunggah selfie lagi');
 await assert.rejects(submit(f,device,{...first,kind:'OUT'},inAt+6000),errorWith(409));
 const person=await f.form('person',await sign(device,'person',{employee_id:f.e.guard.id},inAt+3600000),{nowMs:inAt+3600000});
 assert.deepEqual([person.suggested,person.open_since],['OUT',new Date(inAt).toISOString()]);
 const out=await submit(f,device,submission(f.e.guard,'OUT'),outAt);assert.equal(out.work_date,day);
 const rows=all(f.db,'SELECT * FROM attendance_events ORDER BY recorded_at');
 assert.equal(rows[1].pair_event_id,rows[0].id);assert.deepEqual(parseFlags(rows[0].flags),['TANPA_FOTO_ACUAN']);assert.deepEqual(parseFlags(rows[1].flags),[]);
 assert.equal(rows[0].photo_size,jpeg.length);assert.match(rows[0].photo_checksum,/^[a-f0-9]{64}$/);
 assert.equal(f.photos.files.get(rows[0].photo_storage_key).length,jpeg.length);
 assert.equal(one(f.db,'SELECT last_seen_at FROM attendance_devices WHERE id=?',device.id).last_seen_at,new Date(outAt).toISOString());
});
test('order (1 Des 2026): MASUK once per work day, PULANG only after MASUK, only once and within 9 hours; refusals never upload a selfie',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard}),boss=await registerDevice(f,{owner:f.e.staff});await addPoint(f);
 const day=shiftDay(today(),-3),next=shiftDay(day,1),at=(d,c)=>wita(d,c);
 const status=async(nowMs,phone=device)=>f.form('person',await sign(phone,'person',{employee_id:f.e.guard.id},nowMs),{nowMs});
 const check=async(kind,nowMs)=>f.form('check-location',await sign(device,'check-location',{employee_id:f.e.guard.id,kind,location:submission(f.e.guard).location},nowMs),{nowMs});
 const uploads=()=>f.photos.log.filter(([op])=>op==='put').length;
 const view=s=>[s.state,s.allowed.IN,s.allowed.OUT,s.suggested,s.checked_out];
 // Belum masuk: hanya MASUK. PULANG ditolak di cek lokasi dan saat dikirim, sebelum selfie diunggah.
 assert.deepEqual(view(await status(at(day,'07:00'))),['NONE',true,false,'IN',false]);
 await assert.rejects(check('OUT',at(day,'07:00')),errorWith(409,'NOT_CHECKED_IN'));
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),at(day,'07:00')),errorWith(409,'NOT_CHECKED_IN'));
 assert.deepEqual(await check('IN',at(day,'07:00')),{allowed:true});
 assert.equal(uploads(),0);
 const entry=await submit(f,device,submission(f.e.guard),at(day,'07:55'));
 // Sudah masuk: hanya PULANG. MASUK kedua ditolak, juga dengan konfirmasi dari halaman lama dan dari HP atasan.
 const open=await status(at(day,'09:00'));
 assert.deepEqual([...view(open),open.open_since],['OPEN',false,true,'OUT',false,new Date(at(day,'07:55')).toISOString()]);
 await assert.rejects(check('IN',at(day,'09:00')),errorWith(409,'ALREADY_CHECKED_IN'));
 await assert.rejects(submit(f,device,submission(f.e.guard,'IN',{confirmed_order:true}),at(day,'09:00')),errorWith(409,'ALREADY_CHECKED_IN'));
 await assert.rejects(submit(f,boss,submission(f.e.guard),at(day,'09:05')),errorWith(409,'ALREADY_CHECKED_IN'));
 assert.equal(uploads(),1);
 const exit=await submit(f,device,submission(f.e.guard,'OUT'),at(day,'16:05'));
 assert.equal(one(f.db,'SELECT pair_event_id FROM attendance_events WHERE id=?',exit.event_id).pair_event_id,entry.event_id);
 // Sudah pulang: hari itu selesai. PULANG kedua dan MASUK lagi sama-sama ditolak.
 assert.deepEqual(view(await status(at(day,'17:00'))),['DONE',false,false,'IN',true]);
 assert.deepEqual(view(await status(at(day,'17:00'),boss)),['DONE',false,false,'IN',true],'atasan melihat keadaan yang sama');
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),at(day,'17:00')),errorWith(409,'ALREADY_CHECKED_OUT'));
 await assert.rejects(submit(f,device,submission(f.e.guard),at(day,'18:00')),errorWith(409,'ALREADY_CHECKED_IN'));
 assert.equal(uploads(),2);
 // Kiriman ulang absen yang sudah tercatat tetap dikenali (balasan hilang), bukan ditolak.
 const replay=await submit(f,device,{...submission(f.e.guard),client_key:one(f.db,'SELECT client_key FROM attendance_events WHERE id=?',entry.event_id).client_key},at(day,'18:01'));
 assert.deepEqual([replay.event_id,replay.duplicate],[entry.event_id,true]);
 // Tanggal kerja berikutnya: MASUK lagi.
 assert.deepEqual(view(await status(at(next,'07:00'))),['NONE',true,false,'IN',false]);
 // Batas PULANG 9 jam sejak masuk, dihitung per menit: masuk 08.00 → paling lambat 17.00 (17.00.59 masih boleh).
 await submit(f,device,submission(f.e.guard),at(next,'08:00'));
 const last=await status(at(next,'17:00')+59000);
 assert.deepEqual([...view(last),last.checkout_hours,last.checkout_until],['OPEN',false,true,'OUT',false,9,new Date(at(next,'17:00')).toISOString()]);
 const byBoss=await status(at(next,'12:00'),boss);
 assert.deepEqual([byBoss.checkout_hours,byBoss.checkout_until,byBoss.open_since],[9,null,null],'atasan melihat lamanya batas, bukan jam masuk bawahan');
 // Lewat batas: PULANG ditolak (atasan mencatat jam pulang), MASUK tetap sekali sehari.
 const late=await status(at(next,'17:01'));
 assert.deepEqual([...view(late),late.expired,late.checkout_until],['DONE',false,false,'IN',false,true,null]);
 await assert.rejects(check('OUT',at(next,'17:01')),errorWith(409,'CHECKOUT_EXPIRED'));
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),at(next,'17:01')),errorWith(409,'CHECKOUT_EXPIRED'));
 await assert.rejects(submit(f,device,submission(f.e.guard),at(next,'17:02')),errorWith(409,'ALREADY_CHECKED_IN'));
 assert.equal(uploads(),3);
 // Pegawai dengan izin absen di luar area kantor (absen dari mana saja) tetap memakai batas 16 jam.
 await f.route(f.users.manager,'outside-access/'+f.e.guard.id,'PATCH',{version:0,allowed:true});
 const anywhere=await status(at(next,'17:01'));
 assert.deepEqual([anywhere.state,anywhere.allowed.OUT,anywhere.expired,anywhere.checkout_hours,anywhere.checkout_until],['OPEN',true,false,16,new Date(at(next,'08:00')+16*HOUR).toISOString()]);
 const exitLate=await submit(f,device,submission(f.e.guard,'OUT'),at(next,'23:59'));
 assert.equal(exitLate.work_date,next);
 assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events').n,4);
});
test('order: night shift closes yesterday’s session; corrections by the supervisor count as check-in, check-out, or a voided check-in',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});await addPoint(f);
 const status=async nowMs=>f.form('person',await sign(device,'person',{employee_id:f.e.guard.id},nowMs),{nowMs});
 const correct=body=>f.route(f.users.staff,'corrections','POST',{employee_id:f.e.guard.id,reason:'Koreksi uji',...body});
 // Shift malam: masuk 21.00, sesudah tengah malam hanya PULANG; pulangnya ikut tanggal masuk.
 const night=shiftDay(today(),-5),morning=shiftDay(night,1);
 await submit(f,device,submission(f.e.guard),wita(night,'21:00'));
 const early=await status(wita(morning,'05:00'));
 assert.deepEqual([early.state,early.allowed,early.open_since],['OPEN',{IN:false,OUT:true},new Date(wita(night,'21:00')).toISOString()]);
 await assert.rejects(submit(f,device,submission(f.e.guard),wita(morning,'05:10')),errorWith(409,'ALREADY_CHECKED_IN'),'sesi kemarin masih terbuka');
 assert.equal((await submit(f,device,submission(f.e.guard,'OUT'),wita(morning,'05:30'))).work_date,night);
 assert.equal((await submit(f,device,submission(f.e.guard),wita(morning,'21:00'))).work_date,morning,'masuk lagi pada tanggal kerja baru');
 // Batas 9 jam juga untuk shift malam: masuk 21.00 → paling lambat 06.00. Sesudahnya PULANG ditolak,
 // sedangkan MASUK pada tanggal itu tetap bisa.
 const after=shiftDay(morning,1);
 assert.equal((await status(wita(after,'06:00'))).allowed.OUT,true);
 const carried=await status(wita(after,'06:01'));
 assert.deepEqual([carried.state,carried.allowed,carried.expired],['NONE',{IN:true,OUT:false},true]);
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),wita(after,'06:01')),errorWith(409,'CHECKOUT_EXPIRED'));
 // Lupa absen masuk: atasan langsung mencatat jam masuk hari itu, lalu pegawai bisa absen pulang.
 const forgot=shiftDay(today(),-2);
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),wita(forgot,'16:00')),errorWith(409,'NOT_CHECKED_IN'));
 await correct({work_date:forgot,in_at:new Date(wita(forgot,'08:00')).toISOString()});
 const corrected=await status(wita(forgot,'16:00'));
 assert.deepEqual([corrected.state,corrected.allowed,corrected.open_since,corrected.checkout_until],['OPEN',{IN:false,OUT:true},new Date(wita(forgot,'08:00')).toISOString(),new Date(wita(forgot,'17:00')).toISOString()],'batas dari jam masuk koreksi');
 await assert.rejects(submit(f,device,submission(f.e.guard),wita(forgot,'16:01')),errorWith(409,'ALREADY_CHECKED_IN'),'jam masuk koreksi dihitung sudah masuk');
 const out=await submit(f,device,submission(f.e.guard,'OUT'),wita(forgot,'16:02'));
 const row=one(f.db,'SELECT work_date,pair_event_id,flags FROM attendance_events WHERE id=?',out.event_id);
 assert.deepEqual([row.work_date,row.pair_event_id,parseFlags(row.flags).includes('TANPA_MASUK')],[forgot,null,false]);
 const recap=await f.route(f.users.manager,`recap/${f.e.guard.id}`,'GET',{},`from=${forgot}&to=${forgot}`);
 assert.deepEqual([recap.days[0].status,recap.days[0].minutes,recap.days[0].flags.includes('TANPA_MASUK')],['HADIR',482,false]);
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),wita(forgot,'16:30')),errorWith(409,'ALREADY_CHECKED_OUT'));
 // Jam pulang dicatat atasan selagi sesi masih terbuka: PULANG dari HP tidak dibutuhkan lagi.
 const left=shiftDay(today(),-1);
 await submit(f,device,submission(f.e.guard),wita(left,'08:00'));
 await correct({work_date:left,out_at:new Date(wita(left,'12:00')).toISOString()});
 assert.deepEqual((await status(wita(left,'13:00'))).allowed,{IN:false,OUT:false});
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),wita(left,'13:00')),errorWith(409,'ALREADY_CHECKED_OUT'));
 // MASUK salah nama yang disisihkan atasan tidak dihitung: orangnya bisa absen MASUK sendiri.
 const wrong=await submit(f,device,submission(f.e.guard),wita(today(),'00:01'));
 await correct({work_date:today(),void_event_id:wrong.event_id});
 assert.deepEqual((await status(wita(today(),'00:02'))).allowed,{IN:true,OUT:false});
 assert.equal((await submit(f,device,submission(f.e.guard),wita(today(),'00:03'))).kind,'IN');
});
test('an overnight check-in entered by a supervisor can be closed from the phone after midnight',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const night=shiftDay(today(),-3),morning=shiftDay(night,1),at=wita(morning,'05:00');
 await f.route(f.users.staff,'corrections','POST',{employee_id:person.id,work_date:night,
  in_at:new Date(wita(night,'21:00')).toISOString(),reason:'Lupa absen masuk'});
 const status=await f.form('person',await sign(device,'person',{employee_id:person.id},at),{nowMs:at});
 assert.deepEqual(status.allowed,{IN:false,OUT:true});
 assert.equal(status.checkout_until,new Date(wita(morning,'06:00')).toISOString());
 const checkout=await submit(f,device,submission(person,'OUT'),at);
 assert.equal(checkout.work_date,night);
 assert.equal((await submit(f,device,submission(person),at+60000)).work_date,morning);
});
test('the original check-in may be older than 16 hours when its corrected time is still in range',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const day=shiftDay(today(),-2);
 const entry=await submit(f,device,submission(person),wita(day,'00:10'));
 await f.route(f.users.staff,'corrections','POST',{employee_id:person.id,work_date:day,
  in_at:new Date(wita(day,'10:00')).toISOString(),reason:'Jam masuk sebenarnya'});
 const checkout=await submit(f,device,submission(person,'OUT'),wita(day,'18:00'));
 assert.equal(one(f.db,'SELECT pair_event_id FROM attendance_events WHERE id=?',checkout.event_id).pair_event_id,entry.event_id);
});
test('only one effective checkout can close a work date with multiple legacy check-ins',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const day=shiftDay(today(),-2),entry=await submit(f,device,submission(person),wita(day,'08:00'));
 const legacy=one(f.db,'SELECT * FROM attendance_events WHERE id=?',entry.event_id);
 insert(f.db,'attendance_events',{...legacy,id:randomUUID(),client_key:randomUUID(),
  recorded_at:new Date(wita(day,'08:02')).toISOString()});
 await submit(f,device,submission(person,'OUT'),wita(day,'15:00'));
 await assert.rejects(submit(f,device,submission(person,'OUT'),wita(day,'15:05')),errorWith(409,'ALREADY_CHECKED_OUT'));
 assert.equal(one(f.db,"SELECT count(*) n FROM attendance_events WHERE kind='OUT'").n,1);
});
test('review follows recap when a supervisor records checkout or revokes a check-in correction',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const day=shiftDay(today(),-4),nextDay=shiftDay(day,1);
 const correct=(work_date,times)=>f.route(f.users.staff,'corrections','POST',
  {employee_id:person.id,work_date,...times,reason:'Koreksi uji'});
 const entry=await submit(f,device,submission(person),wita(day,'08:00'));
 await f.route(f.users.manager,'references','POST',{employee_id:person.id,event_id:entry.event_id});
 await correct(day,{out_at:new Date(wita(day,'16:00')).toISOString()});
 const review=async date=>(await f.route(f.users.manager,'review','GET',{},`from=${date}&to=${date}`)).items;
 assert.deepEqual(await review(day),[]);
 const correction=await correct(nextDay,{in_at:new Date(wita(nextDay,'08:00')).toISOString()});
 const checkout=await submit(f,device,submission(person,'OUT'),wita(nextDay,'16:00'));
 assert.deepEqual(await review(nextDay),[]);
 await f.route(f.users.staff,`corrections/${correction.id}/revoke`,'POST',{row_version:correction.row_version});
 const recap=await f.route(f.users.manager,`recap/${person.id}`,'GET',{},`from=${nextDay}&to=${nextDay}`);
 assert.equal(recap.days[0].status,'TANPA_MASUK');
 assert.deepEqual((await review(nextDay)).map(item=>[item.id,item.flags]),[[checkout.event_id,['TANPA_MASUK']]]);
});
test('review drops “without check-in” once a supervisor records the check-in time, like the recap',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const day=shiftDay(today(),-3),legacyDay=shiftDay(today(),-2);
 const correct=(work_date,body)=>f.route(f.users.staff,'corrections','POST',{employee_id:person.id,work_date,...body,reason:'Koreksi uji'});
 const review=async date=>(await f.route(f.users.manager,'review','GET',{},`from=${date}&to=${date}`)).items.map(item=>[item.id,item.flags]);
 const status=async date=>(await f.route(f.users.manager,`recap/${person.id}`,'GET',{},`from=${date}&to=${date}`)).days[0].status;
 // Absen masuk salah nama disisihkan: absen pulangnya tanpa absen masuk sampai atasan mencatat jam masuk.
 const entry=await submit(f,device,submission(person),wita(day,'08:00'));
 await f.route(f.users.manager,'references','POST',{employee_id:person.id,event_id:entry.event_id});
 const checkout=await submit(f,device,submission(person,'OUT'),wita(day,'16:00'));
 await correct(day,{void_event_id:entry.event_id});
 assert.deepEqual(await review(day),[[checkout.event_id,['TANPA_MASUK']]]);
 await correct(day,{in_at:new Date(wita(day,'08:00')).toISOString()});
 assert.equal(await status(day),'HADIR');
 assert.deepEqual(await review(day),[]);
 // Absen pulang lama yang menyimpan tanda itu ikut bersih sesudah jam masuknya dicatat.
 const legacy=insert(f.db,'attendance_events',{...one(f.db,'SELECT * FROM attendance_events WHERE id=?',checkout.event_id),id:randomUUID(),client_key:randomUUID(),
  work_date:legacyDay,recorded_at:new Date(wita(legacyDay,'16:00')).toISOString(),pair_event_id:null,flags:JSON.stringify(['TANPA_MASUK'])});
 assert.deepEqual(await review(legacyDay),[[legacy.id,['TANPA_MASUK']]]);
 await correct(legacyDay,{in_at:new Date(wita(legacyDay,'08:00')).toISOString()});
 assert.equal(await status(legacyDay),'HADIR');
 assert.deepEqual(await review(legacyDay),[]);
});
test('a check-in time corrected to after an early checkout does not reopen the day',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const day=shiftDay(today(),-3),at=wita(day,'16:00');
 await submit(f,device,submission(person),wita(day,'08:00'));
 await submit(f,device,submission(person,'OUT'),wita(day,'09:00'));
 await f.route(f.users.staff,'corrections','POST',{employee_id:person.id,work_date:day,
  in_at:new Date(wita(day,'10:00')).toISOString(),reason:'Jam masuk sebenarnya'});
 const status=await f.form('person',await sign(device,'person',{employee_id:person.id},at),{nowMs:at});
 assert.deepEqual([status.state,status.checked_out,status.allowed],['DONE',true,{IN:false,OUT:false}]);
 // Tanpa penjagaan ini, PULANG kedua bentrok dengan pasangan yang sudah ada (galat server).
 await assert.rejects(submit(f,device,submission(person,'OUT'),at),errorWith(409,'ALREADY_CHECKED_OUT'));
 assert.equal(one(f.db,"SELECT count(*) n FROM attendance_events WHERE kind='OUT'").n,1);
});
test('yesterday’s missing checkout counts as past the limit only within 16 hours of the check-in',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const status=async nowMs=>f.form('person',await sign(device,'person',{employee_id:person.id},nowMs),{nowMs});
 // Shift pagi kemarin tanpa pulang: hari ini cukup "Belum absen masuk", tanpa pesan lewat batas.
 const morning=shiftDay(today(),-4),afterMorning=shiftDay(morning,1);
 await submit(f,device,submission(person),wita(morning,'08:00'));
 const fresh=await status(wita(afterMorning,'07:00'));
 assert.deepEqual([fresh.state,fresh.expired,fresh.allowed],['NONE',false,{IN:true,OUT:false}]);
 await assert.rejects(submit(f,device,submission(person,'OUT'),wita(afterMorning,'07:00')),errorWith(409,'NOT_CHECKED_IN'));
 // Masuk malam pukul 20.00 (batas 9 jam, pukul 05.00): pagi berikutnya PULANG ditolak karena lewat batas.
 const evening=shiftDay(today(),-2),afterEvening=shiftDay(evening,1);
 await submit(f,device,submission(person),wita(evening,'20:00'));
 const late=await status(wita(afterEvening,'06:00'));
 assert.deepEqual([late.state,late.expired,late.checkout_hours,late.allowed],['NONE',true,9,{IN:true,OUT:false}]);
 await assert.rejects(submit(f,device,submission(person,'OUT'),wita(afterEvening,'06:00')),errorWith(409,'CHECKOUT_EXPIRED'));
});
test('a legacy checkout recorded before the check-in does not close the session',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const day=shiftDay(today(),-3),at=wita(day,'15:00');
 const entry=await submit(f,device,submission(person),wita(day,'07:01'));
 await f.route(f.users.manager,'references','POST',{employee_id:person.id,event_id:entry.event_id});
 // PULANG lama dari sebelum aturan urutan: tercatat sebelum MASUK, tanpa pasangan.
 const legacy=insert(f.db,'attendance_events',{...one(f.db,'SELECT * FROM attendance_events WHERE id=?',entry.event_id),id:randomUUID(),client_key:randomUUID(),
  kind:'OUT',recorded_at:new Date(wita(day,'07:00')).toISOString(),pair_event_id:null,flags:JSON.stringify(['TANPA_MASUK'])});
 const status=await f.form('person',await sign(device,'person',{employee_id:person.id},at),{nowMs:at});
 assert.deepEqual([status.state,status.allowed],['OPEN',{IN:false,OUT:true}]);
 const checkout=await submit(f,device,submission(person,'OUT'),at);
 assert.equal(one(f.db,'SELECT pair_event_id FROM attendance_events WHERE id=?',checkout.event_id).pair_event_id,entry.event_id);
 // Perlu dicek tetap menandai PULANG lama yang tercatat sebelum jam masuk; PULANG yang baru tidak.
 const review=(await f.route(f.users.manager,'review','GET',{},`from=${day}&to=${day}`)).items;
 assert.deepEqual(review.map(item=>[item.id,item.flags]),[[legacy.id,['TANPA_MASUK']]]);
});
test('checkout limit: Keamanan Wilayah night check-ins (Shift 3) keep 16 hours; the limit counts from the corrected check-in time',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});await addPoint(f);
 const status=async nowMs=>f.form('person',await sign(device,'person',{employee_id:f.e.guard.id},nowMs),{nowMs});
 run(f.db,"UPDATE positions SET code='BPB_PLK_P074',name='Staf Keamanan Wilayah I' WHERE id=?",f.positions.guard.id);
 // Shift 3: masuk 21.50, pulang 07.05 keesokan harinya (lebih dari 9 jam) tetap boleh.
 // Tanggal berurutan supaya sesi terbuka selalu yang terakhir dicatat.
 const night=shiftDay(today(),-5),morning=shiftDay(night,1);
 await submit(f,device,submission(f.e.guard),wita(night,'21:50'));
 const late=await status(wita(morning,'07:05'));
 assert.deepEqual([late.state,late.allowed.OUT,late.checkout_hours,late.checkout_until],['OPEN',true,16,new Date(wita(night,'21:50')+16*HOUR).toISOString()]);
 assert.equal((await submit(f,device,submission(f.e.guard,'OUT'),wita(morning,'07:05'))).work_date,night);
 // Shift pagi oleh posisi yang sama tetap 9 jam.
 const day=shiftDay(today(),-3);
 await submit(f,device,submission(f.e.guard),wita(day,'07:00'));
 const after=await status(wita(day,'16:01'));
 assert.deepEqual([after.state,after.expired,after.checkout_hours],['DONE',true,9]);
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),wita(day,'16:01')),errorWith(409,'CHECKOUT_EXPIRED'));
 // Penempatan utama ganda: posisinya tidak pasti, jadi masuk malam tetap 9 jam.
 const other=shiftDay(today(),-2);
 const extra=insert(f.db,'employee_placements',{employee_id:f.e.guard.id,position_id:f.positions.guard2.id,supervisor_employee_id:f.e.staff.id,valid_from:'2020-01-01',is_primary:1});
 await submit(f,device,submission(f.e.guard),wita(other,'21:00'));
 const unsure=await status(wita(other,'22:00'));
 assert.deepEqual([unsure.state,unsure.checkout_hours],['OPEN',9]);
 await submit(f,device,submission(f.e.guard,'OUT'),wita(other,'22:01'));
 run(f.db,'DELETE FROM employee_placements WHERE id=?',extra.id);
 // Batas dihitung dari jam masuk yang berlaku: absen 08.20 dikoreksi atasan menjadi 08.00 → paling lambat 17.00.
 const fixedDay=shiftDay(today(),-1);
 await submit(f,device,submission(f.e.guard),wita(fixedDay,'08:20'));
 await f.route(f.users.staff,'corrections','POST',{employee_id:f.e.guard.id,work_date:fixedDay,in_at:new Date(wita(fixedDay,'08:00')).toISOString(),reason:'Jam masuk sebenarnya'});
 const before=await status(wita(fixedDay,'16:59'));
 assert.deepEqual([before.open_since,before.checkout_until],[new Date(wita(fixedDay,'08:00')).toISOString(),new Date(wita(fixedDay,'17:00')).toISOString()]);
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT'),wita(fixedDay,'17:10')),errorWith(409,'CHECKOUT_EXPIRED'));
});
test('portal: Hari ini, Rekap and Perlu dicek mark a check-in past 9 hours as without check-out; anywhere access keeps 16 hours',async t=>{
 const f=fixture(t),boss=await registerDevice(f,{owner:f.e.staff});await addPoint(f);
 const entered=Date.now()-10*HOUR,day=witaDate(entered),q=`from=${day}&to=${day}`;
 await submit(f,boss,submission(f.e.guard),entered);
 await submit(f,boss,submission(f.e.thl),entered);
 await f.route(f.users.manager,'outside-access/'+f.e.thl.id,'PATCH',{version:0,allowed:true});
 const recap=await f.route(f.users.manager,'recap','GET',{},q+'&detail=1');
 const statusOf=id=>recap.employees.find(r=>r.employee.id===id).days[0].status;
 assert.deepEqual([statusOf(f.e.guard.id),statusOf(f.e.thl.id)],['TANPA_PULANG','BELUM_PULANG']);
 assert.equal((await f.route(f.users.manager,`recap/${f.e.guard.id}`,'GET',{},q)).days[0].status,'TANPA_PULANG');
 assert.equal((await f.route(f.users.manager,`recap/${f.e.thl.id}`,'GET',{},q)).days[0].status,'BELUM_PULANG');
 const review=await f.route(f.users.manager,'review','GET',{},q);
 const flagged=id=>review.items.find(i=>i.employee.id===id)?.flags.includes('TANPA_PULANG')??false;
 assert.deepEqual([flagged(f.e.guard.id),flagged(f.e.thl.id)],[true,false]);
 // Hari ini memakai aturan yang sama (bila 10 jam lalu masih tanggal yang sama).
 if(day===today()){
  const rows=(await f.route(f.users.manager,'today')).rows,row=id=>rows.find(r=>r.employee.id===id).status;
  assert.deepEqual([row(f.e.guard.id),row(f.e.thl.id)],['TANPA_PULANG','BELUM_PULANG']);
 }
});
test('order is checked again under the per-employee lock: two phones sending MASUK together record only one',async t=>{
 const f=fixture(t),own=await registerDevice(f,{owner:f.e.guard}),boss=await registerDevice(f,{owner:f.e.staff});await addPoint(f);
 const at=wita(yesterday(),'07:58');
 f.photos.onPut=async()=>{f.photos.onPut=null;await submit(f,own,submission(f.e.guard),at);};
 await assert.rejects(submit(f,boss,submission(f.e.guard),at+1000),errorWith(409,'ALREADY_CHECKED_IN'));
 assert.deepEqual(f.photos.log.map(([op])=>op),['put','put','discard'],'selfie yang kalah dibuang');
 assert.deepEqual(all(f.db,'SELECT device_id FROM attendance_events').map(r=>r.device_id),[own.id]);
});
test('a voided checkout releases its check-in for a replacement without changing either raw checkout',async t=>{
 const f=fixture(t),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const day=shiftDay(today(),-2),start=wita(day,'08:00'),end=wita(day,'16:00');
 const first=await submit(f,device,submission(person),start);
 const original=await submit(f,device,submission(person,'OUT'),end);
 const voidOut=id=>f.route(f.users.manager,'corrections','POST',{employee_id:person.id,work_date:day,void_event_id:id,reason:'Jam pulang keliru'});
 const revoke=correction=>f.route(f.users.manager,`corrections/${correction.id}/revoke`,'POST',{row_version:correction.row_version});
 const current=()=>one(f.db,'SELECT out_event_id FROM attendance_current_pairs WHERE in_event_id=?',first.event_id)?.out_event_id;
 const correction=await voidOut(original.event_id);
 assert.equal(current(),undefined);
 const open=await f.form('person',await sign(device,'person',{employee_id:person.id},end+60000),{nowMs:end+60000});
 assert.deepEqual([open.state,open.suggested],['OPEN','OUT']);
 const review=await f.route(f.users.manager,'review','GET',{},`from=${day}&to=${day}`);
 assert(review.items.find(i=>i.id===first.event_id)?.flags.includes('TANPA_PULANG'));
 const replacementBody=submission(person,'OUT');
 const replacement=await submit(f,device,replacementBody,end+120000);
 assert.equal((await submit(f,device,replacementBody,end+123000)).event_id,replacement.event_id);
 assert.equal(current(),replacement.event_id);
 const replacementEvent=one(f.db,'SELECT pair_event_id,flags FROM attendance_events WHERE id=?',replacement.event_id);
 assert.equal(replacementEvent.pair_event_id,first.event_id);
 assert(!parseFlags(replacementEvent.flags).includes('TANPA_MASUK'));
 const recap=await f.route(f.users.manager,`recap/${person.id}`,'GET',{},`from=${day}&to=${day}`);
 assert.deepEqual(recap.days[0].event_ids,[first.event_id,replacement.event_id]);
 assert.equal(recap.days[0].minutes,482);
 await assert.rejects(revoke(correction),errorWith(409));
 assert.equal(one(f.db,'SELECT revoked_at FROM attendance_corrections WHERE id=?',correction.id).revoked_at,null);
 await voidOut(replacement.event_id);
 await revoke(correction);
 assert.equal(current(),original.event_id);
 assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events WHERE pair_event_id=?',first.event_id).n,2);
 const raw=await f.form('context',await sign(device,'context',{},end+180000),{nowMs:end+180000});
 assert.deepEqual(raw.history.map(e=>e.kind),['OUT','OUT','IN']);
});

test('SQLite upgrade backfills only effective historic pairs and preserves the existing Kunjungan migration',async t=>{
 const dir=mkdtempSync(resolve(tmpdir(),'absen-pairs-')),path=resolve(dir,'portal.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const f=fixture(t,openDb(path)),person=f.e.guard,device=await registerDevice(f,{owner:person});
 await addPoint(f);
 const days=[shiftDay(today(),-3),shiftDay(today(),-2)],pairs=[];
 for(const day of days){
  const start=await submit(f,device,submission(person),wita(day,'08:00'));
  const end=await submit(f,device,submission(person,'OUT'),wita(day,'16:00'));
  pairs.push([start.event_id,end.event_id]);
 }
 await f.route(f.users.manager,'corrections','POST',{employee_id:person.id,work_date:days[1],void_event_id:pairs[1][1],reason:'Jam keliru'});
 f.db.exec(`DROP TRIGGER attendance_claim_pair; DROP TRIGGER attendance_void_pair;
  DROP TRIGGER attendance_update_pair; DROP TRIGGER attendance_restore_pair; DROP TABLE attendance_current_pairs;
  CREATE UNIQUE INDEX attendance_events_one_pair ON attendance_events(pair_event_id) WHERE pair_event_id IS NOT NULL;
  DELETE FROM schema_migrations WHERE version=12;`);
 assert(one(f.db,'SELECT 1 FROM schema_migrations WHERE version=8'));
 f.db.close();
 for(let boot=0;boot<2;boot++){
  const upgraded=openDb(path);
  try{
   assert.deepEqual(all(upgraded,'SELECT in_event_id,out_event_id FROM attendance_current_pairs').map(Object.values),[pairs[0]]);
   assert.equal(one(upgraded,'SELECT count(*) n FROM attendance_events').n,4);
   assert(!one(upgraded,"SELECT 1 FROM sqlite_master WHERE name='attendance_events_one_pair'"));
  }finally{upgraded.close();}
 }
});

test('night shift: check-out after midnight belongs to the check-in work date',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});await addPoint(f);
 const day=shiftDay(today(),-2),inAt=wita(day,'21:00'),outAt=wita(shiftDay(day,1),'05:30');
 await submit(f,device,submission(f.e.guard),inAt);const out=await submit(f,device,submission(f.e.guard,'OUT'),outAt);
 assert.equal(out.work_date,day);
 const recap=await f.route(f.users.staff,`recap/${f.e.guard.id}`,'GET',{},`from=${day}&to=${shiftDay(day,1)}`);
 assert.deepEqual(recap.days.map(d=>[d.date,d.status,d.minutes]),[[day,'HADIR',510]]);
});
test('Sekretariat 07:30 WITA is accepted inside the point and uses actual time for attendance duration',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.staff});await addPoint(f);
 const day='2026-11-24';
 run(f.db,'INSERT INTO attendance_schedule_units VALUES (?,?)',f.units.office.id,day);
 run(f.db,"INSERT INTO attendance_schedule_weekdays VALUES (?,2,'10000')",f.units.office.id);
 const schedule=await f.route(f.users.staff,'schedule','GET',{},'date='+day);
 const {shift}=schedule.rows.find(r=>r.employee.id===f.e.staff.id);
 assert.deepEqual([shift.code,shift.start_time,shift.end_time,shift.late_time],['10000','08:00','16:00','08:16']);
 const start=await submit(f,device,submission(f.e.staff),wita(day,'07:30'));
 const end=await submit(f,device,submission(f.e.staff,'OUT'),wita(day,'16:00'));
 assert.deepEqual([start.work_date,end.work_date,Date.parse(start.recorded_at),Date.parse(end.recorded_at)],[day,day,wita(day,'07:30'),wita(day,'16:00')]);
 const recap=await f.route(f.users.staff,`recap/${f.e.staff.id}`,'GET',{},`from=${day}&to=${day}`);
 assert.deepEqual([recap.days[0].status,recap.days[0].minutes],['HADIR',510]);
});
test('keterangan telat mengikuti batas WITA, jam masuk efektif dan jadwal pada tanggal absen',async t=>{
 const f=fixture(t),staff=f.e.staff,device=await registerDevice(f,{owner:staff});
 await addPoint(f);
 const day='2026-11-24',query=`from=${day}&to=${day}`;
 run(f.db,'INSERT INTO attendance_schedule_units VALUES (?,?)',f.units.office.id,day);
 run(f.db,"INSERT INTO attendance_schedule_weekdays VALUES (?,2,'10000')",f.units.office.id);
 const input=submission(staff),arrival=wita(day,'08:16');
 const late={late:true,minutes:16,start_time:'08:00',late_time:'08:16'};
 assert.deepEqual((await submit(f,device,input,arrival)).timing,late);
 assert.deepEqual((await submit(f,device,input,arrival+60000)).timing,late);
 const status=async()=> (await f.route(f.users.staff,`recap/${staff.id}`,'GET',{},query)).days[0].timing;
 assert.deepEqual(await status(),late);
 const context=await f.form('context',await sign(device,'context',{},arrival),{nowMs:arrival});
 assert.deepEqual(context.history[0].timing,late);
 const repeated=submission(staff,'IN',{confirmed_order:true});
 await assert.rejects(submit(f,device,repeated,arrival+3600000),errorWith(409,'ALREADY_CHECKED_IN'),'MASUK hanya sekali sehari, juga dengan konfirmasi halaman lama');
 await f.route(f.users.manager,'corrections','POST',{employee_id:staff.id,work_date:day,
  in_at:new Date(wita(day,'08:15')+59000).toISOString(),reason:'Jam masuk dikonfirmasi'});
 assert.equal((await status()).late,false);
 const exported=await f.route(f.users.manager,'recap','GET',{},query+'&detail=1');
 assert.deepEqual(exported.employees.find(row=>row.employee.id===staff.id).days[0].timing,await status());
 assert.equal((await submit(f,device,submission(staff,'OUT'),wita(day,'16:00'))).timing,null);
 run(f.db,"INSERT INTO attendance_schedule_holidays VALUES (?,'Hari libur uji')",day);
 assert.equal(await status(),null);
 run(f.db,'DELETE FROM attendance_schedule_holidays WHERE work_date=?',day);
 run(f.db,"UPDATE positions SET code='BPB_S_P056' WHERE id=?",f.positions.staff.id);
 // Posisi beracuan shift: jadwal tetap tidak berlaku, shift diperkirakan dari jam pulang 16.00
 // (50001 07.00–15.00 lebih dekat daripada 50002 10.00–18.00). Jam masuk efektif 08.15.59.
 assert.deepEqual(await status(),{late:true,minutes:75,start_time:'07:00',late_time:'07:16',estimated:true,
  shift_code:'50001',shift_name:'Sekretariat Umum Shift 1',end_time:'15:00',end_day_offset:0,
  target_minutes:480,worked_minutes:465,short_minutes:15});
});
test('shift perkiraan dari jam pulang untuk pegawai beracuan shift (keputusan 2 Des 2026)',t=>{
 const f=fixture(t),day='2026-11-24',next=shiftDay(day,1);
 const placeAt=(code,name)=>{
  const position=insert(f.db,'positions',{code,name,org_unit_id:f.units.office.id,is_active:1});
  const worker=insert(f.db,'employees',{employee_no:'FX-'+code,full_name:name+' Fiktif',employment_status:'Tetap',joined_on:'2020-01-01',is_active:1});
  insert(f.db,'employee_placements',{employee_id:worker.id,position_id:position.id,supervisor_employee_id:f.e.boss.id,valid_from:'2020-01-01',is_primary:1});
  return worker.id;
 };
 const ticket=placeAt('BPB_OP_P066','Staf Penjualan Tiket'),parking=placeAt('BPB_OP_P070','Staf Parkir'),guard=placeAt('BPB_PLK_P074','Staf Keamanan');
 const calendar=loadFixedSchedules(f.db,day,next);
 const at=(date,clock)=>new Date(wita(date,clock)).toISOString();
 const timing=(id,inClock,outClock,outDay=day)=>arrivalTiming(calendar,id,day,at(day,inClock),outClock&&at(outDay,outClock));
 const brief=x=>x&&[x.shift_code,x.late,x.minutes,x.target_minutes,x.worked_minutes,x.short_minutes];
 // Masuk 09.30: shift dipilih dari jam pulang.
 assert.deepEqual(brief(timing(ticket,'09:30','12:00')),['22003',true,150,300,150,150]);
 assert.deepEqual(brief(timing(ticket,'09:30','15:00')),['22001',true,150,480,330,150]);
 assert.deepEqual(brief(timing(ticket,'09:30','16:30')),['22002',false,0,480,420,60]);
 assert.deepEqual(brief(timing(ticket,'09:30','18:00')),['22002',false,0,480,510,0]);
 // 22002 (10–18) dan 22004 (13–18) selesai bersamaan: jam masuk menentukan.
 assert.deepEqual(brief(timing(ticket,'13:05','18:00')),['22004',false,0,300,295,5]);
 // Batas terlambat menit ke-16 dari jam mulai shift perkiraan.
 assert.deepEqual(brief(timing(ticket,'10:15','18:00')),['22002',false,0,480,465,15]);
 assert.deepEqual(brief(timing(ticket,'10:16','18:00')),['22002',true,16,480,464,16]);
 // Tepat di tengah 12.00 dan 15.00 dengan jam mulai sama: shift yang lebih panjang.
 assert.deepEqual(brief(timing(parking,'07:00','13:30')),['21001',false,0,480,390,90]);
 // Keamanan: target mengikuti panjang shift; shift malam selesai esok hari.
 assert.deepEqual(brief(timing(guard,'15:00','22:00')),['30002',false,0,420,420,0]);
 assert.deepEqual(brief(timing(guard,'22:00','07:00',next)),['30003',false,0,540,540,0]);
 // Jam dan panjang sama persis (30001 dan 70000): kode terkecil.
 assert.equal(timing(guard,'07:00','15:00').shift_code,'30001');
 // Tanpa jam pulang: shift tidak diperkirakan.
 assert.equal(timing(ticket,'09:30',null),null);
 assert.equal(arrivalTiming(calendar,ticket,day,at(day,'09:30')),null);
 // Posisi tanpa acuan shift tetap tanpa keterangan.
 assert.equal(arrivalTiming(calendar,f.e.guard.id,day,at(day,'09:30'),at(day,'18:00')),null);
});
test('master shift SQLite sama dengan migrasi dan mengikuti jawaban SDM 26 Nov 2026',t=>{
 const f=fixture(t);
 const sql=readFileSync(new URL('../supabase/migrations/20261125132221_attendance_fixed_schedules.sql',import.meta.url),'utf8');
 const block=sql.slice(sql.indexOf('INSERT INTO portal.attendance_schedule_shifts'),sql.indexOf('INSERT INTO portal.attendance_schedule_holidays'));
 const migration=[...block.matchAll(/\('(\d+)', '([^']+)', '(\d\d:\d\d)', '(\d\d:\d\d)', '(\d\d:\d\d)', ([01])\)/g)]
  .map(([,code,name,start_time,end_time,late_time,offset])=>({code,name,start_time,end_time,late_time,end_day_offset:Number(offset)}));
 const local=all(f.db,'SELECT code,name,start_time,end_time,late_time,end_day_offset FROM attendance_schedule_shifts ORDER BY code').map(row=>({...row}));
 assert.equal(migration.length,41);assert.deepEqual(local,migration);
 const minutes=clock=>Number(clock.slice(0,2))*60+Number(clock.slice(3,5));
 assert.deepEqual(local.filter(s=>minutes(s.late_time)!==minutes(s.start_time)+16).map(s=>s.code),[],'mulai terlambat = jam masuk + 16 menit');
 assert.deepEqual(['21001','61001','61002'].map(code=>local.find(s=>s.code===code)).map(s=>[s.name,s.start_time,s.end_time]),
  [['Ops. Parkir Shift 1','07:00','15:00'],['Kebersihan Parahyangan','08:00','16:00'],['Kebersihan Parahyangan 1/2 Shift','08:00','13:00']]);
 assert.equal(local.some(s=>s.code==='71001'),false,'71001 tidak dipakai');
});
test('pilot SQLite memuat kalender dan jadwal untuk Sekretariat lama maupun yang baru diimpor',t=>{
 const dir=mkdtempSync(resolve(tmpdir(),'absen-pilot-')),path=resolve(dir,'portal.sqlite');
 let db=new DatabaseSync(path);
 t.after(()=>{if(db.isOpen)db.close();rmSync(dir,{recursive:true,force:true});});
 db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
 const office=insert(db,'org_units',{code:'BPB_S',name:'Sekretariat',is_active:1});
 db.close();
 db=openDb(path);
 const pattern=(conn,id)=>all(conn,'SELECT weekday_no,shift_code FROM attendance_schedule_weekdays WHERE org_unit_id=? ORDER BY weekday_no',id).map(row=>[row.weekday_no,row.shift_code]);
 const expected=[[1,'10000'],[2,'10000'],[3,'10000'],[4,'10000'],[5,'10000'],[6,'10001']];
 assert.deepEqual(pattern(db,office.id),expected);
 assert.equal(one(db,'SELECT starts_on FROM attendance_schedule_units WHERE org_unit_id=?',office.id).starts_on,today());
 const migration=readFileSync(new URL('../supabase/migrations/20261125132221_attendance_fixed_schedules.sql',import.meta.url),'utf8');
 const holidays=[...migration.matchAll(/\('(\d{4}-\d\d-\d\d)', '([^']+)'\)/g)].map(([,date,name])=>[date,name]).sort();
 assert.equal(holidays.length,61);
 assert.deepEqual(all(db,'SELECT work_date,name FROM attendance_schedule_holidays ORDER BY work_date').map(r=>[r.work_date,r.name]),holidays);
 run(db,'DELETE FROM attendance_schedule_weekdays WHERE org_unit_id=? AND weekday_no=6',office.id);
 run(db,"UPDATE attendance_schedule_holidays SET name='Nama lokal' WHERE work_date='2026-12-25'");
 db.close();
 db=openDb(path);
 assert.deepEqual(pattern(db,office.id),expected.slice(0,5));
 assert.equal(one(db,"SELECT name FROM attendance_schedule_holidays WHERE work_date='2026-12-25'").name,'Nama lokal');

 const imported=openDb(':memory:');
 try{
  const other=insert(imported,'org_units',{code:'LAIN',name:'Unit lain',is_active:1});
  const inactive=insert(imported,'org_units',{code:'BPB_S',name:'Sekretariat',is_active:0});
  assert.deepEqual(pattern(imported,other.id),[]);
  assert.deepEqual(pattern(imported,inactive.id),[]);
  run(imported,'UPDATE org_units SET is_active=1 WHERE id=?',inactive.id);
  assert.deepEqual(pattern(imported,inactive.id),expected);
 }finally{imported.close();}
});
test('DB lokal lama ikut terkoreksi saat skema dipasang ulang',t=>{
 const dir=mkdtempSync(resolve(tmpdir(),'absen-shift-'));
 const path=resolve(dir,'portal.sqlite');
 let db;
 t.after(()=>{
  if(db?.isOpen)db.close();
  rmSync(dir,{recursive:true,force:true});
 });
 db=openDb(path);
 run(db,"UPDATE attendance_schedule_shifts SET end_time='12:00',late_time='07:15' WHERE code='21001'");
 run(db,"UPDATE attendance_schedule_shifts SET name='Kebersihan Pahryangan' WHERE code='61001'");db.close();
 db=openDb(path);
 assert.deepEqual(all(db,"SELECT code,name,end_time,late_time FROM attendance_schedule_shifts WHERE code IN('21001','61001') ORDER BY code").map(row=>({...row})),
  [{code:'21001',name:'Ops. Parkir Shift 1',end_time:'15:00',late_time:'07:16'},{code:'61001',name:'Kebersihan Parahyangan',end_time:'16:00',late_time:'08:16'}]);
});
test('Pelayanan Internal: kepala urusan dan koordinator mengikuti kalender Sekretariat, staf mendapat dua acuan shift',async t=>{
 const f=fixture(t),day='2026-11-24',galungan='2027-01-12';
 run(f.db,'INSERT INTO attendance_schedule_units VALUES (?,?)',f.units.office.id,day);
 run(f.db,"INSERT INTO attendance_schedule_weekdays VALUES (?,2,'10000')",f.units.office.id);
 run(f.db,'UPDATE positions SET code=?,name=? WHERE id=?','BPB_S_P011','Kepala Urusan Pengadaan & Pelayanan Internal',f.positions.boss.id);
 run(f.db,'UPDATE positions SET code=?,name=? WHERE id=?','BPB_S_P025','Koordinator Pelayanan Internal',f.positions.staff.id);
 const shiftPosition=insert(f.db,'positions',{code:'BPB_S_P056',name:'Staf Pelayanan Internal',org_unit_id:f.units.office.id,is_active:1});
 const shiftWorker=insert(f.db,'employees',{employee_no:'FX-shift',full_name:'Petugas Shift Fiktif',employment_status:'Tetap',joined_on:'2020-01-01',is_active:1});
 insert(f.db,'employee_placements',{employee_id:shiftWorker.id,position_id:shiftPosition.id,supervisor_employee_id:f.e.boss.id,valid_from:'2020-01-01',is_primary:1});
 const names=rows=>rows.map(row=>row.employee.name);
 const work=await f.route(f.users.manager,'schedule','GET',{},'date='+day);
 assert.deepEqual(names(work.rows),['Atasan Fiktif','Staf Fiktif']);
 assert(work.rows.every(row=>row.day_type==='WORK'&&row.shift.code==='10000'));
 const holiday=await f.route(f.users.manager,'schedule','GET',{},'date='+galungan);
 assert.deepEqual(holiday.rows.map(row=>[row.employee.name,row.day_type,row.holiday_name,row.shift]),
  [['Atasan Fiktif','HOLIDAY','Penampahan Galungan',null],['Staf Fiktif','HOLIDAY','Penampahan Galungan',null]]);
 const options=await f.route(f.users.manager,'shift-options');
 assert.deepEqual(options.positions.map(position=>position.code),['BPB_S_P056']);
 assert.deepEqual(options.positions[0].shifts.map(shift=>[shift.code,shift.start_time,shift.end_time]),[
  ['50001','07:00','15:00'],['50002','10:00','18:00']
 ]);
});
test('outside access is explicit per employee, applies to both directions, and can be revoked',async t=>{
 // HP atasan langsung: izin mengikuti pegawai yang diabsenkan, bukan pemilik HP.
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.staff});await addPoint(f);
 const far={latitude:-8.3700,longitude:115.4512,accuracy:15,age_ms:1000},outside={reason:'TUGAS_LAPANGAN',note:'Patroli fiktif'};
 const access=(actor,employee,allowed,version)=>f.route(actor,'outside-access/'+employee.id,'PATCH',{allowed,version});
 const check=async(employee,location)=>f.form('check-location',await sign(device,'check-location',{employee_id:employee.id,location}));
 assert.deepEqual(await check(f.e.guard,submission(f.e.guard).location),{allowed:true});
 await assert.rejects(check(f.e.guard,{...far,age_ms:180000}),errorWith(422));
 assert.equal((await f.route(f.users.coordinator,'points')).outside_access,undefined);
 assert.equal((await f.route(f.users.manager,'points')).outside_access.version,0);
 for(const actor of [f.users.guard,f.users.staff,f.users.coordinator,f.users.it]){
  await assert.rejects(access(actor,f.e.guard,true,0),errorWith(403));
 }
 await access(f.users.manager,f.e.staff,true,0);
 await assert.rejects(check(f.e.guard,far),errorWith(403,'OUTSIDE_FORBIDDEN'));
 for(const reason of [undefined,{reason:'DINAS_LUAR'},outside,{reason:'LAINNYA',note:'Alasan uji'}]){
  await assert.rejects(submit(f,device,submission(f.e.guard,'IN',{location:far,outside:reason})),errorWith(403,'OUTSIDE_FORBIDDEN'));
 }
 // PULANG sebelum MASUK ditolak lebih dulu karena urutannya, di mana pun lokasinya.
 await assert.rejects(submit(f,device,submission(f.e.guard,'OUT',{location:far})),errorWith(409,'NOT_CHECKED_IN'));
 assert.equal(f.photos.log.length,0);assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events').n,0);
 await assert.rejects(access(f.users.manager,f.e.guard,true,0),errorWith(409));
 await access(f.users.manager,f.e.guard,true,1);
 const body=submission(f.e.guard,'IN',{location:far});
 assert.deepEqual(await check(f.e.guard,far),{allowed:true});assert.equal(f.photos.log.length,0);
 const receipt=await submit(f,device,body);
 const row=one(f.db,'SELECT * FROM attendance_events WHERE id=?',receipt.event_id);
 assert.deepEqual([receipt.within_point,row.outside_reason,row.outside_note],[false,'IZIN_LUAR_AREA',null]);assert(parseFlags(row.flags).includes('DI_LUAR_TITIK'));
 const out=submission(f.e.guard,'OUT',{location:far,outside});
 f.photos.onPut=()=>access(f.users.manager,f.e.guard,false,2);
 await assert.rejects(submit(f,device,out),errorWith(403,'OUTSIDE_FORBIDDEN'));
 assert.deepEqual(f.photos.log.map(([op])=>op),['put','put','discard']);
 assert.equal((await submit(f,device,{...body,outside})).event_id,receipt.event_id);
 await assert.rejects(check(f.e.guard,far),errorWith(403,'OUTSIDE_FORBIDDEN'));
 await assert.rejects(submit(f,device,out),errorWith(403,'OUTSIDE_FORBIDDEN'));
 assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events').n,1);
 assert.deepEqual(all(f.db,"SELECT action FROM audit_events WHERE object_key=? AND action LIKE '%OUTSIDE_OFFICE' ORDER BY rowid",f.e.guard.id).map(r=>r.action),['GRANT_OUTSIDE_OFFICE','REVOKE_OUTSIDE_OFFICE']);
});
test('existing installations preserve earlier reasons when permitting the system-assigned outside access code',async t=>{
 const dir=mkdtempSync(resolve(tmpdir(),'attendance-basis-')),path=resolve(dir,'portal.sqlite');
 const legacy=new DatabaseSync(path);
 t.after(()=>{if(legacy.isOpen)legacy.close();rmSync(dir,{recursive:true,force:true});});
 const schema=readFileSync(new URL('../schema.sql',import.meta.url),'utf8');
 legacy.exec(schema.replace("'LAINNYA','IZIN_LUAR_AREA'","'LAINNYA'"));
 const f=fixture(t,legacy),device=await registerDevice(f,{owner:f.e.guard});await addPoint(f);
 const receipt=await submit(f,device,submission(f.e.guard));
 const sample=one(legacy,'SELECT * FROM attendance_events WHERE id=?',receipt.event_id);
 const historical={...sample,id:randomUUID(),client_key:randomUUID(),within_point:0,outside_reason:'LAINNYA',outside_note:'Keterangan historis',flags:'["DI_LUAR_TITIK"]'};
 insert(legacy,'attendance_events',historical);
 const authorized={...historical,id:randomUUID(),client_key:randomUUID(),outside_reason:'IZIN_LUAR_AREA',outside_note:null};
 assert.throws(()=>insert(legacy,'attendance_events',authorized),/CHECK/);
 legacy.close();
 const upgraded=openDb(path);
 try{
  insert(upgraded,'attendance_events',authorized);
  assert.deepEqual([...Object.values(one(upgraded,'SELECT outside_reason,outside_note FROM attendance_events WHERE id=?',historical.id))],['LAINNYA','Keterangan historis']);
  assert.throws(()=>run(upgraded,'UPDATE attendance_events SET outside_reason=NULL WHERE id=?',authorized.id),/tidak boleh diubah/);
  assert.equal(upgraded.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 }finally{upgraded.close();}
});
test('flags: no point yet, weak GPS, impossible jump; check-out without check-in is refused; a supervisor checking in the team is not flagged as crowded',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.staff}),own=await registerDevice(f,{owner:f.e.other});
 const day=yesterday(),at=c=>wita(day,c);
 const outside={reason:'DINAS_LUAR'};
 await assert.rejects(submit(f,device,submission(f.e.guard,'IN',{outside})),errorWith(403,'NO_ACTIVE_POINT'));
 await f.route(f.users.manager,'outside-access/'+f.e.guard.id,'PATCH',{version:0,allowed:true});
 const r1=await submit(f,device,{...submission(f.e.guard),location:{...POINT,accuracy:150,age_ms:1000}},at('07:00'));
 assert.equal(one(f.db,'SELECT outside_reason FROM attendance_events WHERE id=?',r1.event_id).outside_reason,'IZIN_LUAR_AREA');
 assert.deepEqual(parseFlags(one(f.db,'SELECT flags FROM attendance_events WHERE id=?',r1.event_id).flags).sort(),['GPS_KURANG_AKURAT','TANPA_FOTO_ACUAN','TITIK_BELUM_ADA']);
 await addPoint(f);
 const r2=await submit(f,device,{...submission(f.e.guard,'OUT'),outside,location:{latitude:-8.80,longitude:115.4512,accuracy:20,age_ms:1000}},at('07:10'));
 assert.equal(one(f.db,'SELECT outside_reason FROM attendance_events WHERE id=?',r2.event_id).outside_reason,'IZIN_LUAR_AREA','isian alasan dari klien lama diabaikan');
 assert(parseFlags(one(f.db,'SELECT flags FROM attendance_events WHERE id=?',r2.event_id).flags).includes('LOKASI_MELOMPAT'));
 // Atasan mengabsenkan dirinya dan tiga bawahan langsung dalam 10 menit: tidak ada tanda ramai.
 // Hari sebelumnya, karena Petugas Fiktif sudah masuk dan pulang pada `day`.
 const before=c=>wita(shiftDay(day,-1),c);
 const team=[];for(const [i,e] of [f.e.staff,f.e.guard2,f.e.thl,f.e.guard].entries())team.push(await submit(f,device,submission(e),before(`08:0${i}`)));
 for(const r of team)assert(!parseFlags(one(f.db,'SELECT flags FROM attendance_events WHERE id=?',r.event_id).flags).includes('HP_PRIBADI_RAMAI'),r.employee.name);
 // Sejak 1 Des 2026 PULANG tanpa MASUK ditolak, jadi tanda TANPA_MASUK tidak dibuat lagi.
 await assert.rejects(submit(f,own,submission(f.e.other,'OUT'),at('17:00')),errorWith(409,'NOT_CHECKED_IN'));
 assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events WHERE employee_id=?',f.e.other.id).n,0);
});
test('submission checks: camera JPEG only, fresh selfie and location, size limit',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard}),base=submission(f.e.guard);
 const bad=[{photo:{...base.photo,mime_type:'image/png'}},{photo:{...base.photo,data:Buffer.from('bukan foto').toString('base64')}},{photo:{...base.photo,age_ms:6*60000}},
  {location:{...base.location,age_ms:3*60000}},{location:{latitude:'x'}},{kind:'ISTIRAHAT'},{client_key:'bukan-uuid'}];
 for(const extra of bad)await assert.rejects(submit(f,device,{...base,...extra}),e=>[400,422].includes(e.status),JSON.stringify(Object.keys(extra)));
 await assert.rejects(submit(f,device,{...base,photo:{...base.photo,data:Buffer.concat([jpeg,Buffer.alloc(attendanceRules.photoMaxBytes)]).toString('base64')}}),errorWith(413));
 assert.equal(f.photos.log.length,0);
});
test('a failure after the selfie upload removes the uploaded file',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});await addPoint(f);
 f.photos.onPut=()=>{run(f.db,"UPDATE attendance_devices SET status='REVOKED',revoked_at=?,revoke_reason='uji' WHERE id=?",now(),device.id);};
 await assert.rejects(submit(f,device,submission(f.e.guard)),errorWith(403));
 assert.deepEqual(f.photos.log.map(([op])=>op),['put','discard']);assert.equal(f.photos.files.size,0);
 assert.equal(one(f.db,'SELECT count(*) n FROM attendance_events').n,0);
});
test('attendance events are append-only except selfie removal',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});await addPoint(f);
 const r=await submit(f,device,submission(f.e.guard));
 assert.throws(()=>run(f.db,'UPDATE attendance_events SET employee_id=? WHERE id=?',f.e.other.id,r.event_id));
 assert.throws(()=>run(f.db,"UPDATE attendance_events SET recorded_at='2020-01-01T00:00:00.000Z' WHERE id=?",r.event_id));
 assert.throws(()=>run(f.db,'DELETE FROM attendance_events WHERE id=?',r.event_id));
 run(f.db,'UPDATE attendance_events SET photo_storage_key=NULL,photo_deleted_at=?,updated_at=?,row_version=row_version+1 WHERE id=?',now(),now(),r.event_id);
 assert.throws(()=>run(f.db,"UPDATE attendance_events SET photo_storage_key='kembali',photo_deleted_at=NULL WHERE id=?",r.event_id),'selfie yang dihapus tidak bisa dipulihkan');
});
test('inactive owners and revoked phones stop immediately',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});
 run(f.db,'UPDATE employees SET is_active=0 WHERE id=?',f.e.guard.id);
 assert.equal((await f.form('context',await sign(device,'context',{}))).device.status,'REVOKED');
 await assert.rejects(submit(f,device,submission(f.e.staff)),errorWith(403));
 run(f.db,'UPDATE employees SET is_active=1 WHERE id=?',f.e.guard.id);
 const row=(await f.route(f.users.manager,'devices')).devices.find(d=>d.id===device.id);
 await assert.rejects(f.route(f.users.manager,`devices/${device.id}/revoke`,'POST',{row_version:row.row_version,reason:''}),errorWith(422));
 await assert.rejects(f.route(f.users.manager,`devices/${device.id}/revoke`,'POST',{row_version:row.row_version+1,reason:'HP hilang'}),errorWith(409));
 await f.route(f.users.manager,`devices/${device.id}/revoke`,'POST',{row_version:row.row_version,reason:'HP hilang'});
 await assert.rejects(submit(f,device,submission(f.e.guard)),errorWith(403));
 await assert.rejects(f.form('search',await sign(device,'search',{query:'fiktif'})),errorWith(403));
});
test('rate limits per IP and per phone',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});
 for(let i=0;i<attendanceFormLimits.ip.registration;i++)await assert.rejects(f.form('registration',{token:'e'.repeat(64)},{ip:'198.51.100.7'}),errorWith(404));
 await assert.rejects(f.form('registration',{token:'e'.repeat(64)},{ip:'198.51.100.7'}),errorWith(429));
 for(let i=0;i<attendanceFormLimits.device.search;i++)await f.form('search',await sign(device,'search',{query:'fiktif'}),{ip:`203.0.113.${i%200}`});
 await assert.rejects(f.form('search',await sign(device,'search',{query:'fiktif'}),{ip:'203.0.113.250'}),errorWith(429));
 await assert.rejects(f.form('submit',{},{ip:'bukan ip'}),errorWith(400));
});

/* ---------- Portal: cakupan, rekap, koreksi ---------- */
// Satu hari kerja: atasan langsung (Staf) mengabsenkan dua bawahannya dari HP-nya,
// pegawai unit lain absen di HP-nya sendiri.
async function attendanceDay(f){
 const device=await registerDevice(f,{owner:f.e.staff}),own=await registerDevice(f,{owner:f.e.other});await addPoint(f);
 const day=yesterday();
 await submit(f,device,submission(f.e.guard),wita(day,'07:50'));await submit(f,device,submission(f.e.guard,'OUT'),wita(day,'16:10'));
 await submit(f,device,submission(f.e.thl),wita(day,'08:20'));
 await submit(f,own,submission(f.e.other),wita(day,'08:00'));
 return {device,day};
}
test('scope: employees see themselves, supervisors their reporting line, unit readers their units, managers everyone',async t=>{
 const f=fixture(t),{day}=await attendanceDay(f),q=`from=${day}&to=${day}`;
 const names=async user=>(await f.route(user,'recap','GET',{},q)).employees.map(r=>r.employee.name).sort();
 assert.deepEqual(await names(f.users.guard),['Petugas Fiktif']);
 assert.deepEqual(await names(f.users.staff),['Pekerja Harian Fiktif','Petugas Dua Fiktif','Petugas Fiktif','Staf Fiktif']);
 assert.deepEqual(await names(f.users.boss),['Atasan Fiktif','Pekerja Harian Fiktif','Petugas Dua Fiktif','Petugas Fiktif','Staf Fiktif'],'atasan tidak langsung ikut melihat');
 assert.deepEqual(await names(f.users.reader),['Atasan Fiktif','Pekerja Harian Fiktif','Petugas Dua Fiktif','Petugas Fiktif','Staf Fiktif'],'cakupan unit termasuk sub-unit');
 assert.equal((await names(f.users.manager)).length,6);assert.equal((await names(f.users.it)).length,0);
 const overview=await f.route(f.users.boss,'overview');
 assert.deepEqual([overview.self,overview.subordinates,overview.manage,overview.devices,overview.settings],[true,4,true,false,false]);
 const it=await f.route(f.users.it,'overview');assert.deepEqual([it.self,it.readable,it.manage],[false,0,false]);
 await assert.rejects(f.route(f.users.guard,`recap/${f.e.other.id}`,'GET',{},q),errorWith(403));
 const unit=await f.route(f.users.manager,'recap','GET',{},`${q}&unit=${f.units.field.id}`);
 assert.deepEqual(unit.employees.map(r=>r.employee.name).sort(),['Pekerja Harian Fiktif','Petugas Dua Fiktif','Petugas Fiktif']);
 const guard=unit.employees.find(r=>r.employee.id===f.e.guard.id);
 assert.deepEqual([guard.summary.hadir,guard.summary.menit,guard.days],[1,500,undefined]);
 const detail=await f.route(f.users.manager,'recap','GET',{},`${q}&unit=${f.units.field.id}&detail=1`);
 assert.equal(detail.employees.find(r=>r.employee.id===f.e.thl.id).days[0].status,'TANPA_PULANG');
 await assert.rejects(f.route(f.users.manager,'recap','GET',{},`from=${shiftDay(day,-70)}&to=${day}`),errorWith(422));
});
test('today: live status for the reporting line, check-ins from the supervisor’s phone visible',async t=>{
 const f=fixture(t),supervisor=await registerDevice(f,{owner:f.e.staff});await addPoint(f);
 await submit(f,supervisor,submission(f.e.guard));
 const rows=(await f.route(f.users.staff,'today')).rows;
 const guard=rows.find(r=>r.employee.id===f.e.guard.id);
 assert.equal(guard.status,'BELUM_PULANG');assert.equal(guard.last_event.device.borrowed,true);assert.equal(guard.last_event.device.label,'HP pribadi Staf Fiktif');
 assert.equal(rows.find(r=>r.employee.id===f.e.thl.id).status,'TIDAK_ADA_CATATAN');
 assert.equal(guard.can_manage,true);assert.equal(rows.find(r=>r.employee.id===f.e.staff.id).can_manage,false,'tidak mengoreksi absen sendiri');
});
test('corrections: direct supervisor within 7 days, manager any time; originals stay and can be set aside',async t=>{
 const f=fixture(t),{day}=await attendanceDay(f);
 const out=new Date(wita(day,'16:30')).toISOString();
 await assert.rejects(f.route(f.users.boss,'corrections','POST',{employee_id:f.e.thl.id,work_date:day,out_at:out,reason:'Lupa absen pulang'}),errorWith(403),'atasan tidak langsung tidak mengoreksi');
 await assert.rejects(f.route(f.users.guard,'corrections','POST',{employee_id:f.e.guard.id,work_date:day,out_at:out,reason:'Sendiri'}),errorWith(403));
 await assert.rejects(f.route(f.users.staff,'corrections','POST',{employee_id:f.e.thl.id,work_date:day,out_at:out,reason:''}),errorWith(422));
 await assert.rejects(f.route(f.users.staff,'corrections','POST',{employee_id:f.e.thl.id,work_date:day,out_at:'2026-11-04 16:30',reason:'Format'}),errorWith(422));
 const c=await f.route(f.users.staff,'corrections','POST',{employee_id:f.e.thl.id,work_date:day,out_at:out,reason:'Lupa absen pulang'});
 let detail=await f.route(f.users.staff,`recap/${f.e.thl.id}`,'GET',{},`from=${day}&to=${day}`);
 assert.deepEqual([detail.days[0].status,detail.days[0].corrected,detail.can_manage,detail.manager],['HADIR',true,true,false]);
 assert.equal(detail.correction_from,shiftDay(today(),-7));assert.equal(detail.corrections[0].created_by,'staf');
 const old=shiftDay(today(),-8),oldIn=new Date(wita(old,'08:00')).toISOString();
 await assert.rejects(f.route(f.users.staff,'corrections','POST',{employee_id:f.e.thl.id,work_date:old,in_at:oldIn,reason:'Terlambat dikoreksi'}),errorWith(403));
 await f.route(f.users.manager,'corrections','POST',{employee_id:f.e.thl.id,work_date:old,in_at:oldIn,reason:'Dikoreksi pengelola'});
 await assert.rejects(f.route(f.users.manager,'corrections','POST',{employee_id:f.e.thl.id,work_date:day,in_at:new Date(wita(shiftDay(day,1),'08:00')).toISOString(),reason:'Hari lain'}),errorWith(422));
 const event=one(f.db,'SELECT * FROM attendance_events WHERE employee_id=? AND work_date=?',f.e.other.id,day);
 await f.route(f.users.manager,'corrections','POST',{employee_id:f.e.other.id,work_date:day,void_event_id:event.id,reason:'Salah pilih nama'});
 await assert.rejects(f.route(f.users.manager,'corrections','POST',{employee_id:f.e.other.id,work_date:day,void_event_id:event.id,reason:'Lagi'}),errorWith(409));
 assert.equal((await f.route(f.users.manager,`recap/${f.e.other.id}`,'GET',{},`from=${day}&to=${day}`)).days.length,0,'absen yang disisihkan tidak dihitung');
 assert(one(f.db,'SELECT id FROM attendance_events WHERE id=?',event.id),'catatan asli tetap ada');
 await f.route(f.users.staff,`corrections/${c.id}/revoke`,'POST',{row_version:c.row_version});
 detail=await f.route(f.users.staff,`recap/${f.e.thl.id}`,'GET',{},`from=${day}&to=${day}`);assert.equal(detail.days[0].status,'TANPA_PULANG');
 assert(all(f.db,"SELECT action FROM audit_events WHERE object_type='attendance_corrections'").some(a=>a.action==='REVOKE'));
});
test('day notes: izin, sakit and dinas luar by supervisor or manager; one active note per day',async t=>{
 const f=fixture(t),day=yesterday();
 const n=await f.route(f.users.staff,'notes','POST',{employee_id:f.e.guard.id,work_date:day,kind:'SAKIT',note:'Surat menyusul'});
 await assert.rejects(f.route(f.users.staff,'notes','POST',{employee_id:f.e.guard.id,work_date:day,kind:'IZIN'}),errorWith(409));
 await assert.rejects(f.route(f.users.guard,'notes','POST',{employee_id:f.e.guard.id,work_date:day,kind:'IZIN'}),errorWith(403));
 await assert.rejects(f.route(f.users.staff,'notes','POST',{employee_id:f.e.guard.id,work_date:day,kind:'ALPA'}),errorWith(422));
 assert.equal((await f.route(f.users.guard,`recap/${f.e.guard.id}`,'GET',{},`from=${day}&to=${day}`)).days[0].status,'SAKIT');
 await f.route(f.users.manager,`notes/${n.id}/revoke`,'POST',{row_version:n.row_version});
 await f.route(f.users.staff,'notes','POST',{employee_id:f.e.guard.id,work_date:day,kind:'DINAS_LUAR'});
});
test('registered personal phone requests izin as its owner; only the current direct supervisor decides',async t=>{
 const f=fixture(t),day=today();
 const device=await registerDevice(f,{owner:f.e.guard});
 const other=await registerDevice(f,{owner:f.e.other});
 const form=async(action,body,phone=device)=>f.form(action,await sign(phone,action,body));
 const payload={client_key:randomUUID(),employee_id:f.e.other.id,work_date:day,reason:'Keperluan keluarga'};
 const request=await form('request-permit',payload);
 assert.equal(request.status,'PENDING');
 assert.equal(one(f.db,'SELECT employee_id FROM attendance_permit_requests WHERE id=?',request.id).employee_id,f.e.guard.id);
 assert.equal((await form('request-permit',payload)).id,request.id);
 await assert.rejects(form('request-permit',{...payload,reason:'Isi berbeda'}),errorWith(409));
 await assert.rejects(form('request-permit',{...payload,client_key:randomUUID()}),errorWith(409));
 assert.equal(all(f.db,'SELECT * FROM attendance_day_notes').length,0);
 assert.deepEqual((await form('permits',{employee_id:f.e.guard.id},other)).items,[]);
 assert.equal((await f.route(f.users.boss,'permits')).items.length,0);
 assert.equal((await f.route(f.users.staff,'overview')).permit_approvals,true);
 const queue=(await f.route(f.users.staff,'permits')).items;
 assert.deepEqual(queue.map(r=>r.id),[request.id]);
 const decisionPath=`permits/${request.id}/decision`,decision={status:'APPROVED',row_version:queue[0].row_version};
 for(const user of [f.users.guard,f.users.boss,f.users.manager,f.users.other])await assert.rejects(f.route(user,decisionPath,'POST',decision),errorWith(403));
 await assert.rejects(f.route(f.users.staff,decisionPath,'POST',{...decision,row_version:999}),errorWith(409));
 assert.equal(all(f.db,'SELECT * FROM attendance_day_notes').length,0);
 await f.route(f.users.staff,decisionPath,'POST',decision);
 await assert.rejects(f.route(f.users.staff,decisionPath,'POST',decision),errorWith(409));
 assert.equal((await form('permits',{})).items[0].status,'APPROVED');
 assert.equal((await f.route(f.users.guard,`recap/${f.e.guard.id}`,'GET',{},`from=${day}&to=${day}`)).days[0].status,'IZIN');
 assert.equal((await f.route(f.users.staff,'permits')).items.length,0);
 const note=one(f.db,'SELECT * FROM attendance_day_notes WHERE employee_id=?',f.e.guard.id);
 await f.route(f.users.staff,`notes/${note.id}/revoke`,'POST',{row_version:note.row_version});
 assert((await form('permits',{})).items[0].revoked_at);
 const rejected=await form('request-permit',{...payload,client_key:randomUUID()});
 const pending=(await f.route(f.users.staff,'permits')).items[0];
 await f.route(f.users.staff,`permits/${rejected.id}/decision`,'POST',{status:'REJECTED',row_version:pending.row_version});
 assert((await form('permits',{})).items.some(item=>item.id===rejected.id&&item.status==='REJECTED'));
 assert.equal(all(f.db,'SELECT * FROM attendance_day_notes WHERE revoked_at IS NULL').length,0);
 await assert.rejects(form('request-permit',{...payload,client_key:randomUUID()},other),errorWith(409),'atasan belum ditetapkan');
 run(f.db,"UPDATE attendance_devices SET status='REVOKED' WHERE id=?",device.id);
 await assert.rejects(form('permits',{}),errorWith(403));
});
test('approval of izin does not replace an existing manual note',async t=>{
 const f=fixture(t),day=today(),device=await registerDevice(f,{owner:f.e.guard});
 const pending=await f.form('request-permit',await sign(device,'request-permit',{client_key:randomUUID(),work_date:day,reason:'Keperluan'}));
 await f.route(f.users.staff,'notes','POST',{employee_id:f.e.guard.id,work_date:day,kind:'SAKIT'});
 await assert.rejects(f.route(f.users.staff,`permits/${pending.id}/decision`,'POST',{status:'APPROVED',row_version:1}),errorWith(409));
 assert.equal(one(f.db,'SELECT status FROM attendance_permit_requests WHERE id=?',pending.id).status,'PENDING');
 assert.equal(one(f.db,'SELECT kind FROM attendance_day_notes WHERE employee_id=?',f.e.guard.id).kind,'SAKIT');
});
test('izin from the phone: 7 days back, 31 ahead; older dates are recorded by the supervisor',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard}),day=offset=>shiftDay(today(),offset);
 const form=async(action,body)=>f.form(action,await sign(device,action,body));
 const ask=(offset,client_key=randomUUID())=>form('request-permit',{client_key,work_date:day(offset),reason:'Keperluan keluarga'});
 const page=await form('permits',{});
 assert.deepEqual([page.earliest_date,page.latest_date],[day(-attendanceRules.permitPastDays),day(attendanceRules.permitFutureDays)]);
 assert.equal(attendanceRules.permitPastDays,attendanceRules.correctionDays,'sama dengan batas koreksi atasan');
 await assert.rejects(ask(-8),e=>errorWith(422)(e)&&/paling lambat diajukan 7 hari.*atasan langsung/.test(e.message));
 await assert.rejects(ask(32),errorWith(422));
 const key=randomUUID(),first=await ask(-7,key);
 assert.equal((await ask(31)).status,'PENDING');
 // Kiriman ulang yang balasannya hilang tetap dikenali walau tanggalnya baru saja lewat batas.
 run(f.db,'UPDATE attendance_permit_requests SET work_date=? WHERE id=?',day(-8),first.id);
 assert.equal((await ask(-8,key)).id,first.id);
 const note=await f.route(f.users.staff,'notes','POST',{employee_id:f.e.guard.id,work_date:day(-9),kind:'IZIN'});
 assert.equal(note.kind,'IZIN');
});
test('izin and cuti never share a date: request, approval and manual note',async t=>{
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard}),day=today();
 // Tabel hari cuti hanya ada di PostgreSQL; di sini cukup kolom yang dibaca Absensi.
 f.db.exec('CREATE TABLE leave_request_days(request_id TEXT,employee_id TEXT,work_date TEXT,leave_type TEXT,state TEXT)');
 const leave=state=>{run(f.db,'DELETE FROM leave_request_days');run(f.db,"INSERT INTO leave_request_days VALUES('cuti',?,?,'ANNUAL',?)",f.e.guard.id,day,state);};
 const ask=async()=>f.form('request-permit',await sign(device,'request-permit',{client_key:randomUUID(),work_date:day,reason:'Keperluan'}));
 const cuti=e=>errorWith(409)(e)&&/cuti/.test(e.message);
 for(const state of ['PENDING','APPROVED']){leave(state);await assert.rejects(ask(),cuti,state);}
 leave('RELEASED');const request=await ask();
 for(const state of ['PENDING','APPROVED']){
  leave(state);
  await assert.rejects(f.route(f.users.staff,`permits/${request.id}/decision`,'POST',{status:'APPROVED',row_version:1}),cuti,state);
  await assert.rejects(f.route(f.users.staff,'notes','POST',{employee_id:f.e.guard.id,work_date:day,kind:'IZIN'}),cuti,state);
 }
 assert.equal(one(f.db,'SELECT status FROM attendance_permit_requests WHERE id=?',request.id).status,'PENDING');
 assert.equal(all(f.db,'SELECT * FROM attendance_day_notes').length,0);
 // Menolak izin dan mencatat sakit atau dinas luar tetap boleh pada hari cuti.
 await f.route(f.users.staff,`permits/${request.id}/decision`,'POST',{status:'REJECTED',row_version:1});
 await f.route(f.users.staff,'notes','POST',{employee_id:f.e.guard.id,work_date:day,kind:'SAKIT'});
});
test('review queue and reference photos: flagged check-ins, decisions, selfie viewing audited',async t=>{
 const f=fixture(t),{day}=await attendanceDay(f),q=`from=${day}&to=${day}`;
 let review=await f.route(f.users.staff,'review','GET',{},q);
 const thlItem=review.items.find(i=>i.employee.id===f.e.thl.id&&i.kind==='IN');
 assert(thlItem.flags.includes('TANPA_FOTO_ACUAN')&&thlItem.flags.includes('TANPA_PULANG'));assert.equal(thlItem.can_review,true);
 assert(review.missing_reference.some(m=>m.employee.id===f.e.thl.id&&m.can_set));
 assert(!(await f.route(f.users.guard,'review','GET',{},q)).items.some(i=>i.employee.id!==f.e.guard.id));
 await assert.rejects(f.route(f.users.staff,'reviews','POST',{event_id:thlItem.id,decision:'KLARIFIKASI',note:''}),errorWith(422));
 await assert.rejects(f.route(f.users.boss,'reviews','POST',{event_id:thlItem.id,decision:'SESUAI'}),errorWith(403));
 await f.route(f.users.staff,'reviews','POST',{event_id:thlItem.id,decision:'SESUAI'});
 review=await f.route(f.users.staff,'review','GET',{},q);assert(!review.items.some(i=>i.id===thlItem.id));
 assert.equal((await f.route(f.users.staff,'review','GET',{},`${q}&status=all`)).items.find(i=>i.id===thlItem.id).review.decision,'SESUAI');
 const photo=await f.route(f.users.staff,`photos/${thlItem.id}`);assert.equal(Buffer.from(photo.data,'base64').toString('hex'),jpeg.toString('hex'));
 assert.equal(one(f.db,"SELECT count(*) n FROM audit_events WHERE action='VIEW_PHOTO' AND object_key=?",thlItem.id).n,1);
 await assert.rejects(f.route(f.users.other,`photos/${thlItem.id}`),errorWith(403));
 await assert.rejects(f.route(f.users.staff,`references/${f.e.thl.id}`),errorWith(404));
 await assert.rejects(f.route(f.users.staff,'references','POST',{employee_id:f.e.guard.id,event_id:thlItem.id}),errorWith(422),'selfie harus milik pegawai yang sama');
 await f.route(f.users.staff,'references','POST',{employee_id:f.e.thl.id,event_id:thlItem.id});
 assert.equal((await f.route(f.users.staff,`references/${f.e.thl.id}`)).event_id,thlItem.id);
 review=await f.route(f.users.staff,'review','GET',{},`${q}&status=all`);
 assert(!review.items.find(i=>i.id===thlItem.id).flags.includes('TANPA_FOTO_ACUAN'));assert(!review.missing_reference.some(m=>m.employee.id===f.e.thl.id));
 assert.equal((await f.route(f.users.staff,`recap/${f.e.thl.id}`,'GET',{},q)).reference.event_id,thlItem.id);
});
test('points: only the organisation-wide manager edits; validation and optimistic locking',async t=>{
 const f=fixture(t);
 await assert.rejects(f.route(f.users.coordinator,'points','POST',{name:'X',...POINT}),errorWith(403));
 await assert.rejects(addPoint(f,{radius_m:10}),errorWith(422));await assert.rejects(addPoint(f,{latitude:91}),errorWith(422));
 const p=await addPoint(f);assert.equal(p.radius_m,100);
 assert.equal((await f.route(f.users.coordinator,'points')).can_manage,false);
 await assert.rejects(f.route(f.users.guard,'points'),errorWith(403));
 await assert.rejects(f.route(f.users.manager,`points/${p.id}`,'PATCH',{radius_m:150,row_version:p.row_version+1}),errorWith(409));
 const edited=await f.route(f.users.manager,`points/${p.id}`,'PATCH',{radius_m:150,is_active:false,row_version:p.row_version});
 assert.deepEqual([edited.radius_m,edited.is_active],[150,false]);
 assert.equal((await f.route(f.users.manager,'overview')).points_ready,false);
});
test('exports are audited with the row count only',async t=>{
 const f=fixture(t),day=yesterday();
 await f.route(f.users.staff,'exports','POST',{kind:'detail',from:day,to:day,rows:12});
 const row=one(f.db,"SELECT * FROM audit_events WHERE action='EXPORT'");assert.equal(row.object_type,'attendance_detail');assert.equal(JSON.parse(row.change_summary).row_count,12);
 await assert.rejects(f.route(f.users.it,'exports','POST',{kind:'recap',from:day,to:day,rows:1}),errorWith(403));
});

/* ---------- Retensi selfie ---------- */
test('retention: selfies older than 90 days are removed, reference photos kept, runs throttled and leased',async t=>{
 const f=fixture(t),{day}=await attendanceDay(f);
 const ref=one(f.db,'SELECT * FROM attendance_events WHERE employee_id=? ORDER BY recorded_at LIMIT 1',f.e.guard.id);
 await f.route(f.users.manager,'references','POST',{employee_id:f.e.guard.id,event_id:ref.id});
 const soon=await runAttendanceRetention({runTx:f.runTx,photos:f.photos,nowMs:Date.now()});assert.deepEqual([soon.skipped,soon.deleted],[false,0]);
 assert.equal((await runAttendanceRetention({runTx:f.runTx,photos:f.photos,nowMs:Date.now()+HOUR})).skipped,true,'paling sering 6 jam sekali');
 const later=Date.now()+91*DAY,result=await runAttendanceRetention({runTx:f.runTx,photos:f.photos,nowMs:later,force:true});
 assert.deepEqual([result.skipped,result.deleted,result.error],[false,3,null],'empat selfie, satu menjadi foto acuan');
 const rows=all(f.db,'SELECT id,photo_storage_key,photo_deleted_at FROM attendance_events');
 assert.deepEqual(rows.filter(r=>r.photo_storage_key).map(r=>r.id),[ref.id]);assert(rows.filter(r=>r.id!==ref.id).every(r=>r.photo_deleted_at));
 assert.equal(f.photos.files.size,1);
 const state=one(f.db,'SELECT * FROM attendance_state WHERE id=1');assert.equal(state.deleted_photos,3);assert.equal(state.lease_owner,null);
 const gone=rows.find(r=>r.id!==ref.id);await assert.rejects(f.route(f.users.manager,`photos/${gone.id}`),errorWith(404));
 assert.equal((await f.route(f.users.manager,`recap/${f.e.guard.id}`,'GET',{},`from=${day}&to=${day}`)).events.find(e=>e.id===gone.id)?.photo_deleted??true,true);
 // Pegawai yang sudah lama nonaktif: foto acuannya ikut dilepas sesudah masa simpan.
 run(f.db,"UPDATE employees SET is_active=0,ended_on='2026-01-01' WHERE id=?",f.e.guard.id);
 const final=await runAttendanceRetention({runTx:f.runTx,photos:f.photos,nowMs:later+DAY,force:true});
 assert.equal(final.deleted,1);assert.equal(one(f.db,'SELECT count(*) n FROM attendance_reference_photos').n,0);
 // Lease yang masih berlaku menahan proses kedua.
 run(f.db,"UPDATE attendance_state SET lease_owner='lain',lease_until=? WHERE id=1",new Date(later+2*DAY+60000).toISOString());
 assert.equal((await runAttendanceRetention({runTx:f.runTx,photos:f.photos,nowMs:later+2*DAY,force:true})).skipped,true);
});
test('retention runs after new check-ins and when the absen page opens on an active phone; overdue selfies are visible to managers',async t=>{
 assert.equal(attendanceRetentionDue('submit',{duplicate:false}),true);
 assert.equal(attendanceRetentionDue('submit',{duplicate:true}),false);
 assert.equal(attendanceRetentionDue('context',{device:{status:'ACTIVE'}}),true);
 for(const status of ['PENDING','REVOKED','REJECTED'])assert.equal(attendanceRetentionDue('context',{device:{status}}),false,status);
 for(const action of ['person','search','registration','register'])assert.equal(attendanceRetentionDue(action,{device:{status:'ACTIVE'},duplicate:false}),false,action);
 const f=fixture(t),device=await registerDevice(f,{owner:f.e.guard});await addPoint(f);
 const old=Date.now()-91*DAY;await submit(f,device,submission(f.e.guard),old);
 let overview=await f.route(f.users.manager,'overview');
 assert.deepEqual([overview.retention.due_photos,overview.retention.deleted_photos,overview.retention.last_run_at],[1,0,null]);
 assert.equal((await f.route(f.users.staff,'overview')).retention,null,'hanya pemegang pengaturan absensi');
 await runAttendanceRetention({runTx:f.runTx,photos:f.photos});
 overview=await f.route(f.users.manager,'overview');
 assert.deepEqual([overview.retention.due_photos,overview.retention.deleted_photos],[0,1]);assert(overview.retention.last_run_at);
});
test('local photo store keeps selfies inside the data directory and rejects foreign keys',async t=>{
 const dir=mkdtempSync(resolve(tmpdir(),'besakih-absen-'));t.after(()=>{assert(dir.startsWith(resolve(tmpdir())+sep));rmSync(dir,{recursive:true,force:true});});
 const store=localAttendancePhotos(dir),{key}=await store.put(jpeg);
 assert.deepEqual(readdirSync(resolve(dir,'attendance')),[key]);assert.equal(store.get(key).length,jpeg.length);
 for(const bad of ['../secret','bukan',null])assert.throws(()=>store.get(bad),e=>e.status===404);
 await store.remove(key);assert(!existsSync(resolve(dir,'attendance',key)));
});

/* ---------- Server lokal ---------- */
test('local server: /absen/ is not indexed, the public form checks origin, the portal routes need a session',async t=>{
 const dir=mkdtempSync(resolve(tmpdir(),'besakih-absen-app-'));
 const db=openDb(':memory:'),origin='https://portal.test',app=createApp({db,dataDir:dir,origin});
 t.after(async()=>{await new Promise(done=>app.server.close(done));db.close();assert(dir.startsWith(resolve(tmpdir())+sep));rmSync(dir,{recursive:true,force:true});});
 await new Promise(done=>app.server.listen(0,'127.0.0.1',done));const base=`http://127.0.0.1:${app.server.address().port}`;
 const page=await fetch(`${base}/absen/`);assert.equal(page.status,200);assert.equal(page.headers.get('x-robots-tag'),'noindex, nofollow');assert.equal(page.headers.get('referrer-policy'),'no-referrer');
 assert.match(await page.text(),/manifest\.webmanifest/);
 const post=(path,headers={})=>fetch(`${base}/api/attendance-form/${path}`,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...headers},body:JSON.stringify({token:'a'.repeat(64)})});
 assert.equal((await post('registration')).status,404);
 assert.equal((await post('registration',{Origin:'https://attacker.test'})).status,403);
 assert.equal((await post('bukan')).status,404);
 assert.equal((await fetch(`${base}/api/attendance/overview`)).status,401);
 assert.equal((await fetch(`${base}/assets/vendor/leaflet/leaflet.js`)).status,200);
});
