import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {openDb,insert,one,run,now,tx,audit} from '../lib/db.mjs';
import {seedPermissions,hashPasswordSync,announcementsManager} from '../lib/auth.mjs';
import {birthMonthDay,celebratedOn,birthdayRoutes,birthdaySettingsKey} from '../lib/birthdays.mjs';
import {attendanceFormRequest} from '../lib/attendance-form.mjs';
import {signatureMessage} from '../lib/attendance-rules.mjs';
import {createLeaveFixture} from './helpers/leave-fixture.mjs';
import {insert as pgInsert,one as pgOne} from '../supabase/functions/_shared/portal/db.mjs';

// Semua nama dan nomor di sini fiktif. "Sekarang" dipatok 23 Des 2026 pukul 09.00 WITA.
const NOW=Date.parse('2026-12-23T09:00:00+08:00'),hash=hashPasswordSync('fixture123');
const ktp=(day,month,year='90',female=false)=>`510701${String(day+(female?40:0)).padStart(2,'0')}${String(month).padStart(2,'0')}${year}0001`;
const jpeg=seed=>Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(200,seed)]);

test('tanggal lahir dibaca dari No. KTP; kolom tanggal lahir hanya cadangan',()=>{
  assert.equal(birthMonthDay(ktp(23,12),'1990-05-01'),'12-23');
  assert.equal(birthMonthDay(ktp(23,12,'90',true),null),'12-23','tanggal pegawai perempuan ditambah 40');
  assert.equal(birthMonthDay(ktp(29,2),null),'02-29');
  for(const broken of [null,'',ktp(31,2),ktp(0,5),ktp(10,13),'510701231290000'])assert.equal(birthMonthDay(broken,'1990-05-01'),'05-01',String(broken));
  assert.equal(birthMonthDay(null,null),null);assert.equal(birthMonthDay(null,'1990-02-31'),null);
});
test('lahir 29 Februari dirayakan 28 Februari pada tahun biasa',()=>{
  assert.equal(celebratedOn('02-29','2027-02-28'),true);assert.equal(celebratedOn('02-29','2028-02-28'),false);
  assert.equal(celebratedOn('02-29','2028-02-29'),true);assert.equal(celebratedOn('02-28','2027-02-28'),true);
});

function fixture(t){
  const db=openDb(':memory:');t.after(()=>db.close());seedPermissions(db);
  const unit=insert(db,'org_units',{code:'A',name:'Unit Fiktif',is_active:1}),position=insert(db,'positions',{code:'A1',name:'Staf Fiktif',org_unit_id:unit.id,is_active:1});
  const employee=(name,personal,active=1)=>{
    const e=insert(db,'employees',{employee_no:randomUUID(),full_name:name,employment_status:'Kontrak',joined_on:'2020-01-01',is_active:active});
    insert(db,'employee_placements',{employee_id:e.id,position_id:position.id,valid_from:'2020-01-01',is_primary:1});
    if(personal)insert(db,'employee_personal_details',{employee_id:e.id,...personal});
    return e;
  };
  const account=(username,role,employeeId=null)=>{
    const u=insert(db,'users',{username,password_hash:hash,status:'ACTIVE',employee_id:employeeId,must_change_password:0,failed_login_count:0,password_changed_at:now()});
    insert(db,'user_roles',{user_id:u.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',role).id,scope_kind:'ALL'});return u;
  };
  const star=employee('Bintang Fiktif',{national_id:ktp(23,12),birth_date:'1990-05-01'});
  const next=employee('Berikut Fiktif',{national_id:ktp(24,12,'91',true)}),later=employee('Tahun Baru Fiktif',{birth_date:'1992-01-05'});
  employee('Jauh Fiktif',{national_id:ktp(20,1,'93')});employee('Nonaktif Fiktif',{national_id:ktp(23,12,'94')},0);employee('Tanpa Data Fiktif',null);
  employee('Beda Fiktif',{national_id:ktp(2,7,'95'),birth_date:'1995-12-23'});
  const staff=account('pegawai','EMPLOYEE',next.id),sdm=account('sdm','SDM');
  const files=new Map(),deps={announcementsManager,audit,readPhoto:key=>files.get(key)||null};
  const device=insert(db,'attendance_devices',{kind:'PERSONAL',owner_employee_id:star.id,label:'HP Fiktif',status:'ACTIVE',public_key:'{}'});
  const selfie=(at,seed,employeeId=star.id)=>{
    const key=randomUUID(),bytes=jpeg(seed);files.set(key,bytes);
    return insert(db,'attendance_events',{employee_id:employeeId,kind:'IN',recorded_at:new Date(at).toISOString(),work_date:new Date(at+8*3600000).toISOString().slice(0,10),device_id:device.id,client_key:randomUUID(),
      latitude:-8.37,longitude:115.45,accuracy_m:5,location_captured_at:new Date(at).toISOString(),within_point:1,photo_storage_key:key,photo_mime:'image/jpeg',photo_size:bytes.length,
      photo_checksum:createHash('sha256').update(bytes).digest('hex'),flags:'[]',confirmed_order:0});
  };
  const call=(user,path='',method='GET',body={},at=NOW)=>birthdayRoutes({db,user,p:['birthdays',...path.split('/').filter(Boolean)],method,body},deps,at);
  return {db,star,next,later,staff,sdm,files,selfie,call,deps,device};
}
const DAY=86400000,status=code=>error=>error.status===code;

test('daftar hanya memuat nama, jabatan, dan tanggal-bulan pegawai aktif',async t=>{
  const f=fixture(t),result=await f.call(f.staff);
  assert.deepEqual(result,{date:'2026-12-23',today:[{id:f.star.id,name:'Bintang Fiktif',position:'Staf Fiktif',photo:null}],can_manage:false,
    upcoming:[{id:f.next.id,name:'Berikut Fiktif',position:'Staf Fiktif',date:'2026-12-24'},{id:f.later.id,name:'Tahun Baru Fiktif',position:'Staf Fiktif',date:'2027-01-05'}]});
  assert.doesNotMatch(JSON.stringify(result),/510701|199[0-9]/,'No. KTP dan tahun lahir tidak boleh terkirim');
});
test('foto: selfie sebelum pemberitahuan tayang dan selfie hari ini tidak dipakai; pilihannya tetap sepanjang hari',async t=>{
  const f=fixture(t);
  f.selfie(NOW-20*DAY,1);
  await f.call(f.staff,'','GET',{},NOW-10*DAY); // halaman baru tayang 13 Des
  assert.equal((await f.call(f.staff)).today[0].photo,null,'selfie sebelum pemberitahuan tidak dipakai');
  f.selfie(NOW-1000,2);
  assert.equal((await f.call(f.staff)).today[0].photo,null,'selfie hari ini tidak dipakai');
  for(let i=1;i<=6;i++)f.selfie(NOW-i*DAY,10+i);
  const first=(await f.call(f.staff)).today[0].photo;assert.match(first,/^[a-f0-9]{16}$/);
  f.selfie(NOW+3600000,3);
  assert.equal((await f.call(f.staff,'','GET',{},NOW+2*3600000)).today[0].photo,first);
  const photo=await f.call(f.staff,`${f.star.id}/photo`),bytes=Buffer.from(photo.data,'base64');
  assert.equal(photo.mime_type,'image/jpeg');assert(bytes[10]>10&&bytes[10]<=16);
  const chosen=new Set();for(let i=0;i<12;i++){await f.call(f.sdm,f.star.id,'PATCH',{shuffle:true});chosen.add((await f.call(f.staff,`${f.star.id}/photo`)).data);}
  assert(chosen.size>1,'Ganti foto memilih foto lain');
});
test('foto hanya terbuka untuk yang berulang tahun hari ini, dan absen yang disisihkan tidak dipakai',async t=>{
  const f=fixture(t);await f.call(f.staff,'','GET',{},NOW-10*DAY);
  f.selfie(NOW-2*DAY,1,f.next.id);
  await assert.rejects(f.call(f.sdm,`${f.next.id}/photo`),status(404));
  assert.equal((await f.call(f.staff,`${f.next.id}/photo`,'GET',{},NOW+DAY)).mime_type,'image/jpeg');
  await assert.rejects(f.call(f.staff,`${f.next.id}/photo`,'GET',{},NOW+2*DAY),status(404));
  const event=f.selfie(NOW-2*DAY,2);
  insert(f.db,'attendance_corrections',{employee_id:f.star.id,work_date:event.work_date,void_event_id:event.id,reason:'Salah nama',created_by:f.sdm.id});
  await assert.rejects(f.call(f.staff,`${f.star.id}/photo`),status(404));
});
test('hanya SDM/Super Admin yang mengatur; pilihan inisial dan sembunyikan berlaku di portal dan HP',async t=>{
  const f=fixture(t);await f.call(f.staff,'','GET',{},NOW-10*DAY);f.selfie(NOW-DAY,1);
  await assert.rejects(f.call(f.staff,f.star.id,'PATCH',{mode:'hidden'}),status(403));
  await assert.rejects(f.call(f.sdm,f.star.id,'PATCH',{mode:'lain'}),status(422));
  await assert.rejects(f.call(f.sdm,'tidak-ada','PATCH',{mode:'hidden'}),status(404));
  await f.call(f.sdm,f.star.id,'PATCH',{mode:'initials'});
  assert.equal((await f.call(f.staff)).today[0].photo,null);await assert.rejects(f.call(f.staff,`${f.star.id}/photo`),status(404));
  await f.call(f.sdm,f.star.id,'PATCH',{mode:'hidden'});await f.call(f.sdm,f.next.id,'PATCH',{mode:'hidden'});
  const plain=await f.call(f.staff),manager=await f.call(f.sdm);
  assert.deepEqual([plain.today,plain.hidden,plain.upcoming.length],[[],undefined,1]);
  assert.deepEqual(manager.hidden.map(p=>[p.name,p.date]),[['Bintang Fiktif','2026-12-23'],['Berikut Fiktif','2026-12-24']]);
  await assert.rejects(f.call(f.sdm,`${f.star.id}/photo`),status(404));
  await f.call(f.sdm,f.star.id,'PATCH',{mode:'photo'});assert((await f.call(f.staff)).today[0].photo);
  assert.equal(one(f.db,"SELECT count(*) n FROM audit_events WHERE action='BIRTHDAY_GREETING'").n,4);
});

async function phone(db,ownerId){
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']),jwk=await crypto.subtle.exportKey('jwk',keys.publicKey);
  const device={id:randomUUID(),public_key:JSON.stringify({kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y})};
  const signed=async(action,payload,ts)=>{const raw=JSON.stringify(payload);const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,new TextEncoder().encode(signatureMessage(action,device.id,ts,raw)));
    return {device_id:device.id,ts,sig:Buffer.from(sig).toString('base64url'),payload:raw};};
  return {...device,signed,row:{id:device.id,kind:'PERSONAL',owner_employee_id:ownerId,label:'HP Fiktif',status:'ACTIVE',public_key:device.public_key}};
}
test('HP absen: ucapan dan foto hanya untuk HP aktif yang bertanda tangan',async t=>{
  const f=fixture(t);await f.call(f.staff,'','GET',{},NOW-10*DAY);f.selfie(NOW-DAY,7);
  const hp=await phone(f.db,f.next.id);insert(f.db,'attendance_devices',hp.row);
  const runTx=work=>tx(f.db,()=>work(f.db)),photos={get:key=>f.files.get(key)};
  const form=async(action,payload)=>attendanceFormRequest({action,body:await hp.signed(action,payload,NOW),clientIp:'192.0.2.4',runTx,photos,nowMs:NOW});
  const list=await form('birthdays',{});
  assert.deepEqual(Object.keys(list),['date','today']);assert.equal(list.today[0].name,'Bintang Fiktif');
  assert.equal(Buffer.from((await form('birthday-photo',{employee_id:f.star.id})).data,'base64')[10],7);
  await assert.rejects(form('birthday-photo',{employee_id:f.next.id}),status(404));
  const forged=await hp.signed('context',{},NOW);
  await assert.rejects(attendanceFormRequest({action:'birthdays',body:forged,clientIp:'192.0.2.4',runTx,photos,nowMs:NOW}),status(401));
  run(f.db,"UPDATE attendance_devices SET status='REVOKED' WHERE id=?",hp.id);
  await assert.rejects(form('birthdays',{}),status(403));
});

test('paket portal-api dan attendance-form yang dideploy melayani ucapan di PostgreSQL',async()=>{
  const gateway=readFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),'utf8')
    .replace(/import \{ withSupabase \} from "npm:[^"]+";/,'const withSupabase=(_options,handler)=>handler;')
    .replace(/import postgres from "npm:[^"]+";/,'const postgres=()=>{throw new Error("no remote database")};');
  const {routeOperation}=await import('data:text/javascript;base64,'+Buffer.from(gateway+'\nexport {routeOperation};').toString('base64'));
  const edge=readFileSync(new URL('../supabase/deploy/attendance-form/index.ts',import.meta.url),'utf8')
    .replace(/import \{ withSupabase \} from "npm:[^"]+";/,'const withSupabase=(_options,handler)=>handler;')
    .replace(/import postgres from "npm:[^"]+";/,'const postgres=()=>{throw new Error("no remote database")};');
  const deployed=await import('data:text/javascript;base64,'+Buffer.from(edge+'\nexport {attendanceFormRequest};').toString('base64'));
  const {pg,db,atomic,actors}=await createLeaveFixture();
  try{
    const wita=new Date(Date.now()+8*3600000),today=wita.toISOString().slice(0,10);
    await pgInsert(db,'employee_personal_details',{employee_id:'employee-peer',national_id:ktp(wita.getUTCDate(),wita.getUTCMonth()+1),birth_date:'1990-05-01'});
    const manager=actors.boss;await pgInsert(db,'user_roles',{user_id:manager.id,role_id:(await pgOne(db,"SELECT id FROM roles WHERE code='SDM'")).id,scope_kind:'ALL'});
    const files=new Map(),call=(user,path,method='GET',body={})=>atomic(tx=>routeOperation({db:{...tx,storage:{get:async key=>files.get(key)}},user,path,method,body}));
    assert.deepEqual((await call(actors.employee,'birthdays')).today.map(p=>[p.name,p.photo]),[['Rekan',null]]);
    // Mundurkan batas foto supaya selfie kemarin memenuhi syarat.
    await pg.query("UPDATE portal.app_settings SET value=jsonb_set(value::jsonb,'{photos_from}','\"2020-01-01T00:00:00.000Z\"')::text WHERE key=$1",[birthdaySettingsKey]);
    const hp=await phone(null,'employee-employee');await pgInsert(db,'attendance_devices',hp.row);
    const at=new Date(Date.now()-2*DAY).toISOString(),bytes=jpeg(9);files.set('drive-file-1',bytes);
    await pgInsert(db,'attendance_events',{employee_id:'employee-peer',kind:'IN',recorded_at:at,work_date:at.slice(0,10),device_id:hp.id,client_key:randomUUID(),latitude:-8.37,longitude:115.45,accuracy_m:5,location_captured_at:at,
      within_point:1,photo_storage_key:'drive-file-1',photo_mime:'image/jpeg',photo_size:bytes.length,photo_checksum:createHash('sha256').update(bytes).digest('hex'),flags:'[]',confirmed_order:0});
    const listed=await call(actors.employee,'birthdays');assert.equal(listed.date,today);assert.equal(listed.can_manage,false);assert(listed.today[0].photo);
    assert.equal(Buffer.from((await call(actors.employee,'birthdays/employee-peer/photo')).data,'base64')[10],9);
    await assert.rejects(call(actors.employee,'birthdays/employee-thl/photo'),status(404));
    await assert.rejects(call(actors.employee,'birthdays/employee-peer','PATCH',{mode:'hidden'}),status(403));
    await assert.rejects(call(actors.employee,'birthdays/employee-peer','DELETE'),status(404));
    const form=async(action,payload)=>deployed.attendanceFormRequest({action,body:await hp.signed(action,payload,Date.now()),clientIp:'192.0.2.9',runTx:work=>atomic(work),photos:{get:async key=>files.get(key)}});
    assert.deepEqual((await form('birthdays',{})).today.map(p=>p.name),['Rekan']);
    assert.equal(Buffer.from((await form('birthday-photo',{employee_id:'employee-peer'})).data,'base64')[10],9);
    await call(manager,'birthdays/employee-peer','PATCH',{mode:'hidden'});
    assert.deepEqual((await form('birthdays',{})).today,[]);
    assert.deepEqual((await call(manager,'birthdays')).hidden.map(p=>p.name),['Rekan']);
  }finally{await pg.close();}
});
