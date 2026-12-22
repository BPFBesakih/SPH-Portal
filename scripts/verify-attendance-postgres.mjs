// Verifikasi modul Absensi di PostgreSQL sementara (PGlite).
//
//   node scripts/verify-attendance-postgres.mjs <pglite/dist/index.js>
//
// Memeriksa: migrasi (RLS, tanpa grant, role & izin, IT admin tanpa absensi, pemicu
// append-only), bundel Edge attendance-form (tanda tangan HP, kunci per pegawai — bukan
// kunci global portal, selfie diunggah ke Drive tiruan DI LUAR transaksi dan dihapus bila
// penyimpanan gagal, retensi lewat EdgeRuntime.waitUntil), snapshot portal-api yang sudah
// ditambal (rute attendance/*, folder Drive `absensi` dikenali saat membaca selfie), dan
// integrasi Cuti (leave_request_days) di rekap. Google tidak pernah dihubungi.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {insert,one,all,run,now,audit} from '../supabase/functions/_shared/portal/db.mjs';
import {has,can} from '../supabase/functions/_shared/portal/auth.mjs';
import {attendanceRoutes} from '../supabase/functions/_shared/portal/attendance.mjs';
import {signatureMessage,witaDate,shiftDay,cleanPublicKey,keyThumbprint} from '../supabase/functions/_shared/portal/attendance-rules.mjs';
import {driveFixture} from '../tests/helpers/drive-fixture.mjs';

const {PGlite}=await import(pathToFileURL(resolve(process.argv[2]||'/tmp/pglite/node_modules/@electric-sql/pglite/dist/index.js')).href);
const pg=new PGlite(),realFetch=globalThis.fetch,priorDeno=globalThis.Deno,priorRuntime=globalThis.EdgeRuntime;let checks=0;
const check=async(name,work)=>{await work();console.log('PASS '+name);checks++;};
const cronShim=`CREATE SCHEMA IF NOT EXISTS cron;CREATE TABLE IF NOT EXISTS cron.job(jobid bigserial PRIMARY KEY,jobname text UNIQUE,schedule text NOT NULL,command text NOT NULL);
CREATE OR REPLACE FUNCTION cron.schedule(job_name text,schedule text,command text) RETURNS bigint LANGUAGE sql AS $shim$ INSERT INTO cron.job(jobname,schedule,command) VALUES(job_name,schedule,command) ON CONFLICT(jobname) DO UPDATE SET schedule=EXCLUDED.schedule,command=EXCLUDED.command RETURNING jobid $shim$;`;
const pgliteSql=sql=>sql.replace(/^\s*CREATE EXTENSION IF NOT EXISTS pg_cron\b[^;]*;\s*$/im,cronShim).replace(/^\s*COMMENT ON EXTENSION pg_cron\b[^;]*;\s*$/im,'');
const tables=['attendance_points','attendance_registration_sessions','attendance_devices','attendance_events','attendance_corrections','attendance_current_pairs','attendance_day_notes','attendance_reviews','attendance_reference_photos','attendance_rate_limits','attendance_state','attendance_schedule_shifts','attendance_schedule_units','attendance_schedule_weekdays','attendance_schedule_holidays'];
const DAY=86400000,globalLock='734829610160009',POINT={latitude:-8.3741,longitude:115.4512};
const jpeg=Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(2048,9)]);
try{
  await pg.exec(`CREATE ROLE anon NOLOGIN;CREATE ROLE authenticated NOLOGIN;CREATE ROLE service_role NOLOGIN BYPASSRLS;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,encrypted_password text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id));CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;GRANT USAGE ON SCHEMA auth TO authenticated;`);
  const directory=new URL('../supabase/migrations/',import.meta.url);
  const pairMigration = '20261129040000_attendance_effective_pairs.sql';
  for(const name of readdirSync(directory).filter(n=>n.endsWith('.sql')).sort()){
    if(name===pairMigration)continue; // Exercise the upgrade after seeding the pre-upgrade schema.
    if(name.endsWith('_attendance_fixed_schedules.sql')){
      await pg.exec("INSERT INTO portal.org_units (id,code,name,is_active,created_at,updated_at,row_version) VALUES ('abs-fixture-sekretariat','BPB_S','Sekretariat',1,now()::text,now()::text,1)");
    }
    await pg.exec(pgliteSql(readFileSync(new URL(name,directory),'utf8')));
  }
  await pg.exec('SET search_path=portal,pg_catalog');
  // Pencatat transaksi: Drive tidak boleh dipanggil saat transaksi basis data terbuka.
  let inTx=false;const statements=[];
  const db={inTransaction:true,query:async(statement,args=[])=>{statements.push(statement);const result=await pg.query(statement,args);return Object.assign(result.rows,{count:result.affectedRows??result.rows.length});}};
  const atomic=async work=>{assert(!inTx,'nested transaction');await pg.exec('BEGIN');inTx=true;try{const result=await work();await pg.exec('COMMIT');return result;}catch(error){await pg.exec('ROLLBACK');throw error;}finally{inTx=false;}};
  const unsafe=async(statement,args=[])=>{statements.push(statement);if(!args.length&&statement.includes(';')){await pg.exec(statement);return [];}const r=await pg.query(statement,args);return Object.assign(r.rows,{count:r.affectedRows??r.rows.length});};
  const client={begin:async work=>atomic(()=>work({unsafe}))};
  const account=async(name,employeeId=null,roleCode=null,scope='ALL',units=[])=>{
    const id=randomUUID();await pg.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
    const user=await insert(db,'users',{id,username:name,employee_id:employeeId,must_change_password:0,status:'ACTIVE',password_changed_at:now()});
    if(roleCode){const role=await one(db,'SELECT * FROM roles WHERE code=?',roleCode);const grant=await insert(db,'user_roles',{user_id:id,role_id:role.id,scope_kind:scope});
      for(const unit of units)await run(db,'INSERT INTO user_role_units(user_role_id,org_unit_id,include_descendants) VALUES(?,?,?)',grant.id,unit,0);}
    return user;
  };
  await pg.exec("INSERT INTO public.app_roles(code,name) VALUES('IT_ADMIN_FIXTURE','IT admin fixture'); INSERT INTO public.app_role_permissions(role_id,permission_id) SELECT r.id,p.id FROM public.app_roles r CROSS JOIN public.app_permissions p WHERE r.code='IT_ADMIN_FIXTURE' AND p.module_code='admin';");
  const office=await insert(db,'org_units',{code:'ABS-U0',name:'Kantor Fiktif'}),field=await insert(db,'org_units',{code:'ABS-U1',name:'Pos Fiktif',parent_id:office.id});
  const people={};
  for(const [key,name,unit,boss] of [['boss','Atasan Fiktif',office,null],['guard','Petugas Fiktif',field,'boss'],['thl','Pekerja Harian Fiktif',field,'boss']]){
    const position=await insert(db,'positions',{code:'ABS-'+key,org_unit_id:unit.id,name:'Jabatan '+name});
    people[key]=await insert(db,'employees',{employee_no:'ABS-'+key,full_name:name,employment_status:'Tetap',is_active:1,joined_on:'2020-01-01',phone:key==='guard'?'0812 3456 7890':null});
    await insert(db,'employee_placements',{employee_id:people[key].id,position_id:position.id,supervisor_employee_id:boss?people[boss].id:null,valid_from:'2020-01-01',is_primary:1});
  }
  const manager=await account('pengelola-absen',null,'ABSENSI_PENGELOLA'),coordinator=await account('koordinator-absen',null,'ABSENSI_KOORDINATOR','ASSIGNED_UNITS',[field.id]);
  const boss=await account('atasan-absen',people.boss.id),guardUser=await account('petugas-absen',people.guard.id),itAdmin=await account('itadmin-absen',null,'IT_ADMIN_FIXTURE');
  const deps={has,can,audit,readPhoto:null};
  const route=(user,path,method='GET',body={},query='')=>atomic(()=>attendanceRoutes({db,user,p:['attendance',...path.split('/').filter(Boolean)],method,body,url:new URL('https://x.invalid/?'+query)},deps));

  await check('historical PostgreSQL supports correction revocation before effective-pair backfill',async()=>{
    const migration=readFileSync(new URL(pairMigration,directory),'utf8');
    const releaseCheck=readFileSync(new URL('../supabase/checks/check-attendance-effective-pairs.sql',import.meta.url),'utf8');
    const pairStatus=async()=>{
      const result=await pg.exec(releaseCheck);
      const row=result.find(statement=>statement.rows[0]?.status)?.rows[0];
      assert(row,'effective-pair release check must return a status row');
      return row;
    };
    const before=await pairStatus();
    assert.deepEqual([before.status,before.pair_mismatches],['SIAP_MIGRASI',null]);
    await pg.exec('BEGIN');
    try{
      const phone=await insert(db,'attendance_devices',{kind:'PERSONAL',owner_employee_id:people.guard.id,status:'PENDING'});
      const rows=[];
      for(const day of ['2026-01-01','2026-01-02']){
        const event={employee_id:people.guard.id,device_id:phone.id,work_date:day,...POINT,accuracy_m:10,within_point:1,
          photo_mime:'image/jpeg',photo_size:jpeg.length,photo_checksum:'0'.repeat(64),photo_deleted_at:now()};
        const entered=await insert(db,'attendance_events',{...event,client_key:randomUUID(),kind:'IN',recorded_at:day+'T00:00:00.000Z'});
        const left=await insert(db,'attendance_events',{...event,client_key:randomUUID(),kind:'OUT',recorded_at:day+'T08:00:00.000Z',pair_event_id:entered.id});
        rows.push([entered,left]);
      }
      const addCorrection=event=>insert(db,'attendance_corrections',{employee_id:people.guard.id,work_date:event.work_date,
        void_event_id:event.id,reason:'Salah waktu',created_by:manager.id});
      const restored=await addCorrection(rows[0][1]);
      await addCorrection(rows[1][1]);
      const rawEvents=()=>all(db,'SELECT id,kind,recorded_at,pair_event_id FROM attendance_events ORDER BY work_date,recorded_at');
      const originalEvents=await rawEvents();
      assert.deepEqual(await one(db,`SELECT to_regclass('portal.attendance_current_pairs') IS NULL AS missing_projection,
        to_regclass('portal.attendance_events_one_pair') IS NOT NULL AS has_legacy_index`),{missing_projection:true,has_legacy_index:true});
      const revoked=await attendanceRoutes({db,user:manager,p:['attendance','corrections',restored.id,'revoke'],method:'POST',
        body:{row_version:restored.row_version},url:new URL('https://x.invalid/')},deps);
      assert.deepEqual(revoked,{id:restored.id,revoked:true});
      const correction=await one(db,'SELECT revoked_at,revoked_by FROM attendance_corrections WHERE id=?',restored.id);
      assert(correction.revoked_at);
      assert.equal(correction.revoked_by,manager.id);
      assert.equal((await one(db,"SELECT count(*)::int n FROM audit_events WHERE action='REVOKE' AND object_type='attendance_corrections' AND object_key=?",restored.id)).n,1);
      await pg.exec(migration.replace(/^BEGIN;\s*/,'').replace(/COMMIT;\s*$/,''));
      assert.deepEqual(Array.from(await all(db,'SELECT * FROM attendance_current_pairs')),[{in_event_id:rows[0][0].id,out_event_id:rows[0][1].id}]);
      assert.deepEqual(Array.from(await rawEvents()),Array.from(originalEvents));
    }finally{await pg.exec('ROLLBACK');}
    await pg.exec(migration);
    const after=await pairStatus();
    assert.deepEqual([after.status,after.lookup_index,after.pair_mismatches],['TERPASANG',true,0]);
  });
  await check('attendance tables use RLS and grant nothing to API roles; state row seeded',async()=>{
    for(const name of tables){
      assert.equal((await pg.query("SELECT rowsecurity FROM pg_tables WHERE schemaname='portal' AND tablename=$1",[name])).rows[0]?.rowsecurity,true,name);
      for(const role of ['anon','authenticated','service_role'])assert.equal((await pg.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') allowed",[role,'portal.'+name])).rows[0].allowed,false,`${role} ${name}`);
    }
    assert.equal((await pg.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='portal' AND NOT rowsecurity")).rows[0].n,0,'gateway health check memerlukan RLS di semua tabel portal');
    assert.equal((await one(db,'SELECT count(*)::int n FROM attendance_state')).n,1);
    assert.equal((await pg.query("SELECT count(*)::int n FROM pg_extension WHERE extname='pg_cron'")).rows[0].n,0,'retensi tidak memakai pg_cron');
  });
  await check('role templates: Pengelola Absensi 4 izin, Koordinator HP Absen 1, Superadmin 4, IT admin dan SDM tanpa absensi',async()=>{
    const codes=async code=>(await pg.query("SELECT p.code FROM public.app_role_permissions rp JOIN public.app_roles r ON r.id=rp.role_id JOIN public.app_permissions p ON p.id=rp.permission_id WHERE r.code=$1 AND p.code LIKE 'hr.attendance.%' ORDER BY 1",[code])).rows.map(r=>r.code);
    assert.deepEqual(await codes('ABSENSI_PENGELOLA'),['hr.attendance.devices','hr.attendance.manage','hr.attendance.read','hr.attendance.settings']);
    assert.deepEqual(await codes('ABSENSI_KOORDINATOR'),['hr.attendance.devices']);
    assert.equal((await codes('SUPER_ADMIN')).length,4);assert.deepEqual(await codes('IT_ADMIN_FIXTURE'),[]);assert.deepEqual(await codes('SDM'),[]);
    assert.equal((await pg.query("SELECT name FROM public.app_roles WHERE code='ABSENSI_PENGELOLA'")).rows[0].name,'Pengelola Absensi');
    await assert.rejects(route(itAdmin,'devices'),e=>e.status===403);
  });

  // Drive tiruan + Edge attendance-form yang sudah dibundel.
  // Edge attendance-form tidak boleh memanggil Drive di dalam transaksi. Portal membaca selfie
  // di transaksi baca permintaan (tanpa kunci global), sama seperti unduhan berkas portal lain.
  const drive=driveFixture(),driveCalls=[];let portalRead=false;
  globalThis.fetch=async(url,init)=>{const host=new URL(url).hostname;if(/googleapis\.com$/.test(host)){assert(!inTx||portalRead,`Drive (${host}) dipanggil di dalam transaksi`);driveCalls.push(`${init?.method||'GET'} ${new URL(url).pathname}`);return drive.fetch(url,{...init,redirect:'manual'});}throw new Error('Unexpected network call '+url);};
  const env={SUPABASE_DB_URL:'postgresql://fixture:fixture@localhost/fixture',...drive.env};
  globalThis.Deno={env:{toObject:()=>({...env})}};
  const background=[];globalThis.EdgeRuntime={waitUntil:task=>background.push(task)};
  globalThis.__attendanceFixture={postgres:()=>client};
  const shim=source=>source.replace('import { withSupabase } from "npm:@supabase/server@1";','const withSupabase=(mode,handler)=>{if(mode.auth!=="secret")throw new Error("Unexpected auth mode");return handler;};').replace('import postgres from "npm:postgres@3.4.7";','const postgres=globalThis.__attendanceFixture.postgres;');
  const edgeSource=shim(readFileSync(new URL('../supabase/deploy/attendance-form/index.ts',import.meta.url),'utf8'));
  assert(edgeSource.includes('globalThis.__attendanceFixture.postgres')&&edgeSource.includes('const withSupabase='),'shim Edge tidak cocok dengan bundel');
  assert(!edgeSource.includes(globalLock),'attendance-form tidak boleh memakai kunci global portal');
  const edge=(await import(`data:text/javascript;base64,${Buffer.from(edgeSource).toString('base64')}`)).default.fetch;
  const invoke=async(operation,body,ip='192.0.2.10')=>{const r=await edge(new Request('https://fixture.supabase.co/functions/v1/attendance-form',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation,client_ip:ip,body})}));return {status:r.status,data:await r.json()};};
  const keysFor=async()=>{const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);const jwk=await crypto.subtle.exportKey('jwk',keys.publicKey);return {keys,public_key:{kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y}};};
  const sign=async(device,action,payload,ts=Date.now())=>{const raw=JSON.stringify(payload);const sig=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},device.keys.privateKey,new TextEncoder().encode(signatureMessage(action,device.id,ts,raw)))).toString('base64url');return {device_id:device.id,ts,sig,payload:raw};};
  const submission=(employee,kind='IN',extra={})=>({client_key:randomUUID(),employee_id:employee.id,kind,location:{...POINT,accuracy:10,age_ms:1000},photo:{mime_type:'image/jpeg',data:jpeg.toString('base64'),age_ms:1000},...extra});

  // HP pribadi atasan: atasan absen untuk dirinya dan mengabsenkan kedua bawahan langsungnya.
  const created=await route(manager,'devices','POST',{kind:'PERSONAL',owner_employee_id:people.boss.id});
  const device=await keysFor();
  await check('registration through the packaged Edge function activates the supervisor’s personal phone once',async()=>{
    let r=await invoke('registration',{token:created.token});assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.result.label,'HP pribadi Atasan Fiktif');
    r=await invoke('register',{token:created.token,public_key:device.public_key,client_info:'Android fiktif'});assert.equal(r.status,200,JSON.stringify(r.data));
    device.id=r.data.result.device_id;assert.equal(r.data.result.status,'ACTIVE');
    // Balasan hilang: kiriman ulang dengan tautan dan kunci yang sama mendapat HP yang sama.
    const again=await invoke('register',{token:created.token,public_key:device.public_key,client_info:'Android fiktif'});
    assert.deepEqual([again.status,again.data.result.device_id,again.data.result.recovered],[200,device.id,true]);
    assert.equal((await invoke('register',{token:created.token,public_key:(await keysFor()).public_key})).status,404);
    const ctx=await invoke('context',await sign(device,'context',{people_format:'direct-reports'}));assert.equal(ctx.status,200);
    assert.deepEqual(ctx.data.result.people.map(p=>[p.name,p.group]),[['Atasan Fiktif','owner'],['Pekerja Harian Fiktif','team'],['Petugas Fiktif','team']]);
    assert.equal(background.length,1,'membuka halaman absen di HP aktif juga menjadwalkan retensi');await Promise.all(background.splice(0));
    const oldClient=await invoke('context',await sign(device,'context',{}));
    assert.equal(oldClient.status,200);
    assert.deepEqual(oldClient.data.result.people.map(p=>[p.name,p.group]),[['Atasan Fiktif','owner'],['Pekerja Harian Fiktif','unit'],['Petugas Fiktif','unit']]);
    await Promise.all(background.splice(0));
    const person=await invoke('person',await sign(device,'person',{employee_id:people.guard.id}));
    assert.deepEqual([person.data.result.state,person.data.result.open_since,person.data.result.last_today],['NONE',null,null],'atasan tanpa jam bawahannya');
    assert.equal(background.length,0);
    const skew=await invoke('context',await sign(device,'context',{},Date.now()-11*60000));
    assert.equal(skew.status,401);assert.equal(skew.data.details.code,'CLOCK');assert(Number.isFinite(Date.parse(skew.data.details.server_time)));
    assert(!statements.some(s=>s.includes(globalLock)));
  });
  await check('packaged Edge: only the direct supervisor checks someone else in; shared phones are refused',async()=>{
    // HP pribadi rekan kerja (bukan atasan): hanya pemiliknya.
    const link=await route(coordinator,'devices','POST',{kind:'PERSONAL',owner_employee_id:people.guard.id});
    const colleague=await keysFor();
    const r=await invoke('register',{token:link.token,public_key:colleague.public_key});assert.equal(r.status,200,JSON.stringify(r.data));colleague.id=r.data.result.device_id;
    const own=await invoke('context',await sign(colleague,'context',{}));
    assert.deepEqual(own.data.result.people.map(p=>[p.name,p.group]),[['Petugas Fiktif','owner']]);
    await Promise.all(background.splice(0));driveCalls.length=0;
    for(const [action,payload] of [['person',{employee_id:people.thl.id}],['check-location',{employee_id:people.thl.id,location:submission(people.thl).location}],['submit',submission(people.thl)]]){
      const refused=await invoke(action,await sign(colleague,action,payload));
      assert.deepEqual([refused.status,refused.data.details?.code],[403,'NOT_DIRECT_SUPERVISOR'],action);
    }
    const search=await invoke('search',await sign(colleague,'search',{query:'fiktif'}));
    assert.deepEqual(search.data.result.people.map(p=>p.name),['Petugas Fiktif'],'pencarian tidak membuka nama lain');
    // HP bersama: tidak bisa didaftarkan lagi; yang lama ditolak tanpa unggah selfie.
    await assert.rejects(route(manager,'devices','POST',{kind:'SHARED',org_unit_id:field.id,label:'HP Pos Fiktif'}),e=>e.status===422);
    const legacy=await keysFor(),key=cleanPublicKey(legacy.public_key);
    legacy.id=(await insert(db,'attendance_devices',{kind:'SHARED',org_unit_id:field.id,label:'HP Pos Lama',status:'ACTIVE',public_key:JSON.stringify(key),key_thumbprint:keyThumbprint(key),activated_at:now(),created_by:null})).id;
    const retired=await invoke('context',await sign(legacy,'context',{}));
    assert.deepEqual([retired.status,retired.data.result.device.status,retired.data.result.device.retired,retired.data.result.people],[200,'REVOKED',true,undefined]);
    assert.equal(background.length,0,'HP bersama tidak menjadwalkan retensi');
    const blocked=await invoke('submit',await sign(legacy,'submit',submission(people.guard)));
    assert.deepEqual([blocked.status,blocked.data.details?.code],[403,'SHARED_RETIRED']);
    assert.equal(driveCalls.length,0,'selfie tidak diunggah');
    assert.equal((await one(db,'SELECT count(*)::int n FROM attendance_events')).n,0);
  });
  await route(manager,'points','POST',{name:'Titik Kantor Fiktif',...POINT,radius_m:100});
  let firstEvent;
  await check('submit: per-employee lock, no global lock, selfie uploaded to Drive outside the transaction',async()=>{
    statements.length=0;driveCalls.length=0;
    const r=await invoke('submit',await sign(device,'submit',submission(people.guard)));assert.equal(r.status,200,JSON.stringify(r.data));
    assert.deepEqual([r.data.result.kind,r.data.result.within_point,r.data.result.duplicate],['IN',true,false]);firstEvent=r.data.result.event_id;
    assert(statements.some(s=>s.includes('pg_advisory_xact_lock(hashtextextended($1,0))')),'penyimpanan diserialkan kunci per pegawai');
    assert(!statements.some(s=>s.includes(globalLock)),'tanpa kunci global portal');
    assert(driveCalls.some(c=>c.startsWith('POST /upload/drive/v3/files')),'selfie diunggah ke Drive');
    const row=await one(db,'SELECT * FROM attendance_events WHERE id=?',firstEvent);
    const file=drive.files.get(row.photo_storage_key);assert(file,'selfie tersimpan di Drive');assert.equal(file.data.toString('hex'),jpeg.toString('hex'));
    const folder=drive.files.get(file.parents[0]);assert.deepEqual([folder.name,folder.appProperties.sph_module],['SPH-Portal-Absensi','absensi']);
    assert.equal(background.length,1,'retensi dijadwalkan di latar belakang');await Promise.all(background.splice(0));
    assert((await one(db,'SELECT last_retention_at FROM attendance_state WHERE id=1')).last_retention_at);
  });
  await check('duplicates are idempotent without a second upload; outside-point refusal never uploads',async()=>{
    const body=submission(people.thl);driveCalls.length=0;
    assert.equal((await invoke('submit',await sign(device,'submit',body))).status,200);
    const again=await invoke('submit',await sign(device,'submit',body));assert.equal(again.data.result.duplicate,true);
    assert.equal(driveCalls.filter(c=>c.startsWith('POST /upload')).length,1);assert.equal(background.length,1);background.splice(0);
    driveCalls.length=0;
    const far=await invoke('submit',await sign(device,'submit',submission(people.boss,'IN',{location:{latitude:-8.3700,longitude:115.4512,accuracy:10,age_ms:1000}})));
    assert.equal(far.status,403);assert.deepEqual(Object.keys(far.data.details).sort(),['code','distance_m','point_name']);assert.equal(far.data.details.code,'OUTSIDE_FORBIDDEN');
    assert.equal(driveCalls.length,0,'absen yang pasti ditolak tidak mengunggah selfie');
  });
  await check('order (1 Des 2026) runs in the packaged Edge before any Drive upload',async()=>{
    driveCalls.length=0;
    const call=async(action,payload)=>invoke(action,await sign(device,action,payload));
    const again=await call('submit',submission(people.guard));
    assert.deepEqual([again.status,again.data.details?.code],[409,'ALREADY_CHECKED_IN'],'MASUK hanya sekali sehari');
    const early=await call('submit',submission(people.boss,'OUT'));
    assert.deepEqual([early.status,early.data.details?.code],[409,'NOT_CHECKED_IN'],'PULANG hanya sesudah MASUK');
    const located=await call('check-location',{employee_id:people.boss.id,kind:'OUT',location:submission(people.boss).location});
    assert.deepEqual([located.status,located.data.details?.code],[409,'NOT_CHECKED_IN'],'ditolak sebelum kamera dibuka');
    const status=await call('person',{employee_id:people.guard.id});
    assert.deepEqual([status.data.result.state,status.data.result.allowed,status.data.result.suggested,status.data.result.checkout_hours],['OPEN',{IN:false,OUT:true},'OUT',9]);
    assert.equal(driveCalls.length,0,'penolakan urutan tidak mengunggah selfie');assert.equal(background.length,0);
  });
  await check('a failure after upload deletes the Drive file again',async()=>{
    await pg.exec(`UPDATE portal.employees SET is_active=0 WHERE id='${people.thl.id}'`);
    const filesBefore=drive.files.size;driveCalls.length=0;
    // Pegawai nonaktif ditolak di pemeriksaan awal (sebelum unggah).
    assert.equal((await invoke('submit',await sign(device,'submit',submission(people.thl)))).status,404);assert.equal(driveCalls.length,0);
    await pg.exec(`UPDATE portal.employees SET is_active=1 WHERE id='${people.thl.id}'`);
    // Benturan saat penyimpanan: pemicu menolak baris; berkas yang sudah diunggah dihapus.
    await pg.exec(`CREATE FUNCTION portal.fixture_reject() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'fixture' USING ERRCODE='40001'; END $f$;
      CREATE TRIGGER fixture_reject BEFORE INSERT ON portal.attendance_events FOR EACH ROW EXECUTE FUNCTION portal.fixture_reject();`);
    try{const r=await invoke('submit',await sign(device,'submit',submission(people.boss)));assert.equal(r.status,503);assert.match(r.data.error,/bersamaan/);}
    finally{await pg.exec('DROP TRIGGER fixture_reject ON portal.attendance_events; DROP FUNCTION portal.fixture_reject();');}
    assert(driveCalls.some(c=>c.startsWith('POST /upload'))&&driveCalls.some(c=>c.startsWith('DELETE ')),JSON.stringify(driveCalls));
    assert.equal(drive.files.size,filesBefore,'selfie yang gagal disimpan dihapus lagi dari Drive');
  });
  await check('append-only trigger in PostgreSQL: only selfie removal may change an event',async()=>{
    await assert.rejects(pg.query("UPDATE portal.attendance_events SET kind='OUT' WHERE id=$1",[firstEvent]));
    await assert.rejects(pg.query('DELETE FROM portal.attendance_events WHERE id=$1',[firstEvent]));
    await assert.rejects(pg.query("UPDATE portal.attendance_events SET latitude=0 WHERE id=$1",[firstEvent]));
    const thl=await one(db,'SELECT id FROM attendance_events WHERE employee_id=? LIMIT 1',people.thl.id);
    await pg.query("UPDATE portal.attendance_events SET photo_storage_key=NULL,photo_deleted_at=$2,updated_at=$2,row_version=row_version+1 WHERE id=$1",[thl.id,now()]);
    await assert.rejects(pg.query("UPDATE portal.attendance_events SET photo_storage_key='x',photo_deleted_at=NULL WHERE id=$1",[thl.id]));
  });

  // Snapshot portal-api hasil build-attendance-deploy.mjs.
  const gateway=shim(readFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),'utf8'));
  assert(gateway.includes('p[0] === "attendance"')&&gateway.includes('absensi: "SPH-Portal-Absensi"'),'Jalankan scripts/build-attendance-deploy.mjs lebih dulu.');
  const api=await import(`data:text/javascript;base64,${Buffer.from(gateway+'\nexport {routeOperation,AppError,createDriveStorage};').toString('base64')}`);
  const storage=api.createDriveStorage(env,undefined,{module:null});
  const portal=(user,path,method='GET',body={},query='')=>atomic(()=>api.routeOperation({db:{...db,storage},user,path,method,body,query}));
  await check('patched gateway serves attendance routes with gateway AppError statuses',async()=>{
    await assert.rejects(portal(itAdmin,'attendance/devices'),e=>e instanceof api.AppError&&e.status===403);
    await assert.rejects(portal(coordinator,'attendance/points','POST',{name:'X',...POINT}),e=>e instanceof api.AppError&&e.status===403);
    const personal=await portal(coordinator,'attendance/devices','POST',{kind:'PERSONAL',owner_employee_id:people.guard.id});
    assert.equal(personal.phone,'6281234567890');assert.match(personal.token,/^[a-f0-9]{64}$/);
    await assert.rejects(portal(manager,'attendance/devices','POST',{kind:'SHARED',org_unit_id:field.id,label:'HP Pos Fiktif'}),e=>e instanceof api.AppError&&e.status===422&&/HP bersama/.test(e.message));
    const listed=(await portal(manager,'attendance/devices')).devices;
    assert.deepEqual(listed.filter(d=>d.kind==='SHARED').map(d=>[d.label,d.retired]),[['HP Pos Lama',true]],'HP bersama lama tetap tampil, ditandai tidak dipakai');
    assert(listed.filter(d=>d.kind==='PERSONAL').every(d=>d.retired===false));
    const overview=await portal(boss,'attendance/overview');assert.deepEqual([overview.self,overview.subordinates,overview.manage],[true,2,true]);
    assert.equal(overview.retention,null);const settings=await portal(manager,'attendance/overview');
    assert.deepEqual([settings.retention.due_photos,typeof settings.retention.deleted_photos],[0,'number'],'jumlah selfie lewat masa simpan dihitung di PostgreSQL');
    const today=await portal(boss,'attendance/today');assert.deepEqual(today.rows.map(r=>[r.employee.name,r.status]),[['Atasan Fiktif','TIDAK_ADA_CATATAN'],['Pekerja Harian Fiktif','BELUM_PULANG'],['Petugas Fiktif','BELUM_PULANG']]);
    const mine=await portal(guardUser,'attendance/recap');assert.deepEqual(mine.employees.map(r=>r.employee.name),['Petugas Fiktif']);
    await assert.rejects(portal(guardUser,`attendance/recap/${people.thl.id}`),e=>e instanceof api.AppError&&e.status===403);
  });
  await check('Sekretariat schedule uses the confirmed master shifts, weekly days, national holidays, and Bali holy days',async()=>{
    const unit=await one(db,"SELECT id FROM org_units WHERE code='BPB_S'");
    const plan=await one(db,'SELECT CAST(starts_on AS TEXT) AS starts_on FROM attendance_schedule_units WHERE org_unit_id=?',unit.id);
    assert.equal(plan.starts_on,witaDate(Date.now()));
    assert.equal((await one(db,'SELECT count(*)::int AS n FROM attendance_schedule_shifts')).n,41);
    assert.deepEqual((await all(db,'SELECT code,end_day_offset FROM attendance_schedule_shifts WHERE end_day_offset=1 ORDER BY code')).map(row=>row.code),['30003','73000']);
    assert.equal((await one(db,"SELECT count(*)::int AS n FROM attendance_schedule_shifts WHERE late_time<>start_time+interval '16 minutes'")).n,0,'mulai terlambat = jam masuk + 16 menit');
    assert.deepEqual(await one(db,"SELECT CAST(start_time AS TEXT) AS start_time,CAST(end_time AS TEXT) AS end_time FROM attendance_schedule_shifts WHERE code='21001'"),{start_time:'07:00:00',end_time:'15:00:00'});
    const holidays=await all(db,'SELECT EXTRACT(YEAR FROM work_date)::int AS year, count(*)::int AS n FROM attendance_schedule_holidays GROUP BY 1 ORDER BY 1');
    assert.deepEqual(holidays.map(row=>[row.year,row.n]),[[2026,27],[2027,34]]);

    const position=await insert(db,'positions',{org_unit_id:unit.id,code:'ABS-PILOT',name:'Sekretariat Uji'});
    const employees=[];
    for(let index=1;index<=42;index++){
      const employee=await insert(db,'employees',{employee_no:'ABS-PILOT-'+index,full_name:'Staf Sekretariat Uji '+String(index).padStart(2,'0'),employment_status:'Tetap',is_active:1,joined_on:'2020-01-01'});
      await insert(db,'employee_placements',{employee_id:employee.id,position_id:position.id,supervisor_employee_id:people.boss.id,valid_from:'2020-01-01',is_primary:1});
      employees.push(employee);
    }
    const self=await account('sekretariat-absen',employees[0].id);
    await run(db,"UPDATE attendance_schedule_units SET starts_on='2026-11-24' WHERE org_unit_id=?",unit.id);
    const schedule=(actor,day)=>portal(actor,'attendance/schedule','GET',{},'date='+day);
    const friday=await schedule(manager,'2026-11-27');
    assert.equal(friday.rows.length,42);
    assert(friday.rows.every(row=>row.employee.unit_id===unit.id&&row.day_type==='WORK'));
    assert.deepEqual(friday.rows[0].shift,{code:'10000',name:'Sekretariat Senin-Jumat',start_time:'08:00',end_time:'16:00',late_time:'08:16',end_day_offset:0});
    const period='from=2026-11-27&to=2026-11-27';
    const correction=await insert(db,'attendance_corrections',{employee_id:employees[0].id,work_date:'2026-11-27',in_at:'2026-11-27T00:16:00.000Z',reason:'Uji batas WITA',created_by:manager.id});
    const detail=await portal(self,`attendance/recap/${employees[0].id}`,'GET',{},period);
    assert.deepEqual(detail.days[0].timing,{late:true,minutes:16,start_time:'08:00',late_time:'08:16'});
    const exportRows=await portal(self,'attendance/recap','GET',{},period+'&detail=1');
    assert.deepEqual(exportRows.employees[0].days[0].timing,detail.days[0].timing);
    await run(db,'UPDATE attendance_corrections SET revoked_at=?,revoked_by=? WHERE id=?',now(),manager.id,correction.id);
    const saturday=await schedule(manager,'2026-11-28');
    assert.equal(saturday.rows.length,42);
    assert(saturday.rows.every(row=>row.shift?.code==='10001'&&row.shift?.end_time==='13:00'&&row.shift?.late_time==='08:16'));
    assert((await schedule(manager,'2026-11-29')).rows.every(row=>row.day_type==='WEEKLY_OFF'&&row.shift===null));
    for(const [day,name] of [['2026-12-25','Natal'],['2027-02-06','Tahun Baru Imlek'],['2027-01-13','Hari Raya Galungan'],['2027-01-23','Hari Raya Kuningan'],['2027-12-25','Natal dan Hari Raya Saraswati']]){
      const {rows}=await schedule(manager,day);
      assert.equal(rows.length,42);
      assert(rows.every(row=>row.day_type==='HOLIDAY'&&row.holiday_name===name&&row.shift===null),day);
    }
    assert((await schedule(manager,'2026-12-24')).rows.every(row=>row.day_type==='WORK'),'cuti bersama memerlukan aturan sendiri');
    assert((await schedule(manager,'2028-01-03')).rows.every(row=>row.day_type==='CALENDAR_PENDING'&&row.shift===null));
    assert.deepEqual((await schedule(manager,'2026-11-23')).rows,[]);
    assert.deepEqual((await schedule(guardUser,'2026-11-27')).rows,[]);
    assert.deepEqual((await schedule(self,'2026-11-27')).rows.map(row=>row.employee.id),[employees[0].id]);
    assert.equal((await schedule(boss,'2026-11-27')).rows.length,42);
    assert.equal((await portal(self,'attendance/overview')).schedule,witaDate(Date.now())>='2026-11-24');
    assert.equal((await portal(guardUser,'attendance/overview')).schedule,false);
    await assert.rejects(schedule(self,'2026-02-30'),error=>error.status===422);

    const last=employees.at(-1);
    await run(db,"UPDATE employee_placements SET valid_to='2026-11-27' WHERE employee_id=?",last.id);
    const differentPosition=await one(db,'SELECT id FROM positions WHERE org_unit_id=? LIMIT 1',field.id);
    await insert(db,'employee_placements',{employee_id:last.id,position_id:differentPosition.id,supervisor_employee_id:people.boss.id,valid_from:'2026-11-28',is_primary:1});
    assert.equal((await schedule(manager,'2026-11-27')).rows.length,42);
    assert.equal((await schedule(manager,'2026-11-28')).rows.length,41);
  });
  await check('position shift references work without personal rosters and respect attendance scope',async()=>{
    const unit=await insert(db,'org_units',{code:'ABS-LING',name:'Lingkungan Uji'});
    const positionGroups=[
      [['BPB_PLK_P052','BPB_PLK_P080_STAF','BPB_PLK_P080_THL'],['60001','60002']],
      [['BPB_PLK_PAR_KOORD'],['61001','61002']],
      [['BPB_PLK_P054','BPB_PLK_P082_STAF','BPB_PLK_P082_THL'],['62001','62002']],
      [['BPB_PLK_P053','BPB_PLK_P081_STAF','BPB_PLK_P081_THL'],['63001','63002','63003','63004','63005','63006']],
    ];
    const positions=new Map();
    for(const code of [...positionGroups.flatMap(([codes])=>codes),'BPB_PLK_P023']){
      positions.set(code,await insert(db,'positions',{org_unit_id:unit.id,code,name:'Posisi uji '+code}));
    }
    const options=async actor=>(await portal(actor,'attendance/shift-options')).positions;
    const scoped=await account('pengelola-lingkungan',null,'ABSENSI_PENGELOLA','ASSIGNED_UNITS',[unit.id]);
    const outside=await account('pengelola-unit-lain',null,'ABSENSI_PENGELOLA','ASSIGNED_UNITS',[field.id]);
    const vacant=await options(scoped);
    assert.equal(vacant.length,10);
    for(const [codes,shifts] of positionGroups)for(const code of codes){
      assert.deepEqual(vacant.find(position=>position.code===code)?.shifts.map(shift=>shift.code),shifts);
    }
    assert.deepEqual(await options(manager),vacant);
    assert.deepEqual(await options(outside),[]);
    assert.deepEqual(await options(guardUser),[]);
    assert.equal((await portal(guardUser,'attendance/overview')).shift_references,false);

    const crew=await insert(db,'employees',{employee_no:'ABS-KEB',full_name:'Petugas Gedung Uji',employment_status:'THL',is_active:1,joined_on:'2020-01-01'});
    const building='BPB_PLK_P081_THL';
    for(const [code,primary] of [[building,1],['BPB_PLK_P082_THL',0]]){
      await insert(db,'employee_placements',{employee_id:crew.id,position_id:positions.get(code).id,supervisor_employee_id:people.boss.id,valid_from:'2020-01-01',is_primary:primary});
    }
    const self=await account('petugas-gedung',crew.id);
    const mine=await options(self);
    assert.deepEqual(mine.map(position=>position.code),[building]);
    assert.deepEqual(await options(boss),mine);
    assert.deepEqual(mine[0].shifts.map(s=>[s.code,s.start_time,s.end_time,s.late_time]),[
      ['63001','06:00','14:00','06:16'],['63002','06:00','11:00','06:16'],
      ['63003','10:00','18:00','10:16'],['63004','10:00','15:00','10:16'],
      ['63005','08:00','16:00','08:16'],['63006','08:00','13:00','08:16'],
    ]);
    const overview=await portal(self,'attendance/overview');
    assert.equal(overview.shift_references,true);
    assert.equal(overview.schedule,false);
    for(const day of ['2026-11-27','2026-11-29','2026-12-25']){
      assert.deepEqual((await portal(self,'attendance/schedule','GET',{},'date='+day)).rows,[]);
    }
    const daily=await portal(self,'attendance/today');
    assert.deepEqual(daily.rows.map(row=>row.status),['TIDAK_ADA_CATATAN']);
    await run(db,'UPDATE positions SET is_active=0 WHERE id=?',positions.get(building).id);
    assert.deepEqual(await options(self),[]);
  });
  await check('shift references follow position codes for Internal Services, operations, regional security and Bankamda',async()=>{
    const sekretariat=await one(db,"SELECT id,code FROM org_units WHERE code='BPB_S'");
    const ops=await insert(db,'org_units',{code:'ABS-OPS',name:'Operasional Uji'});
    const security=await insert(db,'org_units',{code:'ABS-SEC',name:'Keamanan Uji'});
    const groups=[
      [sekretariat,['BPB_S_P056'],['10000','10001','50001','50002']],
      [ops,['BPB_OP_P044','BPB_OP_P069'],['20001','20002','20003','20004']],
      [ops,['BPB_OP_P045','BPB_OP_P070'],['21001','21002','21003']],
      [ops,['BPB_OP_P041','BPB_OP_P042','BPB_OP_P043','BPB_OP_P066','BPB_OP_P067','BPB_OP_P068'],['22001','22002','22003','22004']],
      [security,['BPB_PLK_P048','BPB_PLK_P049','BPB_PLK_P074','BPB_PLK_P075','BPB_PLK_P076','BPB_PLK_P077'],
       ['30001','30002','30003','70000','70001','70002','70003','71000','71002','71003','72001','73000']],
      [security,['BPB_PLK_P051','BPB_PLK_P079'],['40001','40002']],
    ];
    for(const [unit,codes] of groups)for(const code of codes){
      await insert(db,'positions',{org_unit_id:unit.id,code,name:'Posisi uji '+code});
    }
    for(const [unit,codes] of [[sekretariat,['BPB_S_P011','BPB_S_P025']],[ops,['BPB_OP_P018','BPB_OP_P071']],[security,['BPB_PLK_P078','BPB_PLK_P083_STAF']]]){
      for(const code of codes)await insert(db,'positions',{org_unit_id:unit.id,code,name:'Posisi tanpa acuan '+code});
    }
    for(const unit of [sekretariat,ops,security]){
      const actor=await account('pengelola-'+unit.code.toLowerCase(),null,'ABSENSI_PENGELOLA','ASSIGNED_UNITS',[unit.id]);
      const {positions}=await portal(actor,'attendance/shift-options');
      const expected=new Map(groups.filter(([groupUnit])=>groupUnit.id===unit.id)
        .flatMap(([,codes,shifts])=>codes.map(code=>[code,shifts])));
      assert.equal(positions.length,expected.size);
      for(const position of positions)assert.deepEqual(position.shifts.map(shift=>shift.code),expected.get(position.code),position.code);
    }
    const position=await one(db,"SELECT id FROM positions WHERE code='BPB_PLK_P075'");
    const employee=await insert(db,'employees',{employee_no:'ABS-JAGA',full_name:'Petugas Wilayah Uji',employment_status:'Tetap',is_active:1,joined_on:'2020-01-01'});
    await insert(db,'employee_placements',{employee_id:employee.id,position_id:position.id,valid_from:'2020-01-01',is_primary:1});
    const self=await account('petugas-wilayah-uji',employee.id);
    const {positions}=await portal(self,'attendance/shift-options');
    assert.deepEqual(positions.map(p=>p.code),['BPB_PLK_P075']);
    assert.deepEqual(positions[0].shifts.filter(s=>s.end_day_offset===1).map(s=>[s.code,s.end_time]),[['30003','07:00'],['73000','06:00']]);
    const overview=await portal(self,'attendance/overview');
    assert.deepEqual([overview.shift_references,overview.schedule],[true,false]);
    assert.deepEqual((await portal(self,'attendance/schedule','GET',{},'date=2026-12-25')).rows,[]);
  });
  await check('patched gateway reads selfies from the absensi Drive folder and audits each view',async()=>{
    statements.length=0;driveCalls.length=0;portalRead=true;
    const photo=await portal(boss,`attendance/photos/${firstEvent}`);assert.equal(Buffer.from(photo.data,'base64').toString('hex'),jpeg.toString('hex'));
    assert(driveCalls.some(c=>c.includes('/drive/v3/files/')),'selfie dibaca dari Drive');
    assert.equal((await one(db,"SELECT count(*)::int n FROM audit_events WHERE action='VIEW_PHOTO' AND object_key=?",firstEvent)).n,1);
    await assert.rejects(portal(guardUser,`attendance/photos/${(await one(db,'SELECT id FROM attendance_events WHERE employee_id=? LIMIT 1',people.thl.id)).id}`),e=>e.status===403);
    await portal(boss,'attendance/references','POST',{employee_id:people.guard.id,event_id:firstEvent});
    assert.equal((await portal(boss,`attendance/references/${people.guard.id}`)).event_id,firstEvent);
    assert(!statements.some(s=>s.includes(globalLock)));portalRead=false;
  });
  await check('corrections, notes and approved leave are combined at read time in PostgreSQL',async()=>{
    const day=shiftDay(witaDate(Date.now()),-1),out=new Date(Date.parse(`${day}T16:00:00+08:00`)).toISOString(),inAt=new Date(Date.parse(`${day}T08:00:00+08:00`)).toISOString();
    await portal(boss,'attendance/corrections','POST',{employee_id:people.guard.id,work_date:day,in_at:inAt,out_at:out,reason:'Mesin lama dipakai'});
    await portal(boss,'attendance/notes','POST',{employee_id:people.thl.id,work_date:day,kind:'IZIN',note:'Keperluan keluarga'});
    const leaveDay=shiftDay(day,-1);
    await pg.exec("SET session_replication_role=replica");
    try{await pg.query("INSERT INTO portal.leave_request_days(request_id,employee_id,work_date,balance_year,state,leave_type) VALUES('fixture-leave',$1,$2,NULL,'APPROVED','MARRIAGE')",[people.guard.id,leaveDay]);}
    finally{await pg.exec("SET session_replication_role=DEFAULT");}
    const recap=await portal(manager,'attendance/recap','GET',{},`from=${leaveDay}&to=${day}&detail=1`);
    const guard=recap.employees.find(r=>r.employee.id===people.guard.id),thl=recap.employees.find(r=>r.employee.id===people.thl.id);
    assert.deepEqual(guard.days.map(d=>[d.date,d.status,d.minutes,d.corrected,d.leave_type]),[[leaveDay,'CUTI',null,false,'MARRIAGE'],[day,'HADIR',480,true,null]]);
    assert.deepEqual(thl.days.map(d=>[d.date,d.status]),[[day,'IZIN']]);
    assert.deepEqual([guard.summary.hadir,guard.summary.cuti,thl.summary.izin],[1,1,1]);
  });
  await check('retention in PostgreSQL deletes Drive selfies older than 90 days and keeps the reference photo',async()=>{
    const fresh=await invoke('submit',await sign(device,'submit',submission(people.boss)));assert.equal(fresh.status,200,JSON.stringify(fresh.data));
    const freshKey=(await one(db,'SELECT photo_storage_key FROM attendance_events WHERE id=?',fresh.data.result.event_id)).photo_storage_key;assert(drive.files.has(freshKey));
    await Promise.all(background.splice(0));driveCalls.length=0;
    const later=Date.now()+91*DAY;
    const {runAttendanceRetention}=await import('../supabase/functions/_shared/portal/attendance-form.mjs');
    const edgePhotos=(await import('../supabase/functions/_shared/portal/drive.mjs')).createDriveStorage(env,undefined,{module:'absensi'});
    const result=await runAttendanceRetention({runTx:work=>atomic(()=>work(db)),photos:{remove:key=>edgePhotos.remove(key),discard:key=>edgePhotos.remove(key)},nowMs:later,force:true});
    assert.equal(result.error,null);assert.equal(result.deleted,1,'selfie atasan; selfie petugas menjadi foto acuan');assert(!drive.files.has(freshKey));
    const left=await all(db,'SELECT id FROM attendance_events WHERE photo_storage_key IS NOT NULL');assert.deepEqual(left.map(r=>r.id),[firstEvent]);
    assert(driveCalls.some(c=>c.startsWith('DELETE ')),'selfie dihapus dari Drive di luar transaksi');
  });
  await check('scheduled retention operation answers at once and runs in the background (pg_cron + pg_net)',async()=>{
    background.splice(0);
    const r=await invoke('retention',{force:true},'127.0.0.1');
    assert.equal(r.status,200,JSON.stringify(r.data));assert.deepEqual(r.data.result,{started:true});
    assert.equal(background.length,1);const result=await background.splice(0)[0];
    assert.deepEqual([result.skipped,result.error],[false,null]);
    const after=(await one(db,'SELECT last_retention_at,lease_owner FROM attendance_state WHERE id=1'));
    assert(Math.abs(Date.parse(after.last_retention_at)-Date.now())<60000&&after.lease_owner===null,JSON.stringify(after));
    assert(!statements.some(s=>s.includes(globalLock)));
  });
  await check('gateway grants and revokes employee access used by the Edge for outside attendance',async()=>{
    const path='attendance/outside-access/'+people.boss.id;
    const body=submission(people.boss,'OUT',{location:{latitude:-8.3700,longitude:115.4512,accuracy:10,age_ms:1000}});
    const outside={reason:'DINAS_LUAR'};
    const send=async payload=>invoke('submit',await sign(device,'submit',payload));
    const checkLocation=async()=>invoke('check-location',await sign(device,'check-location',{employee_id:people.boss.id,location:body.location}));
    assert.equal((await portal(manager,'attendance/points')).outside_access.version,0);
    assert.equal((await portal(coordinator,'attendance/points')).outside_access,undefined);
    await assert.rejects(portal(coordinator,path,'PATCH',{allowed:true,version:0}),e=>e instanceof api.AppError&&e.status===403);
    driveCalls.length=0;
    const denied=await checkLocation();
    assert.deepEqual([denied.status,denied.data.details.code,driveCalls.length],[403,'OUTSIDE_FORBIDDEN',0]);
    assert.deepEqual(await portal(manager,path,'PATCH',{allowed:true,version:0}),{allowed:true,version:1});
    const permitted=await checkLocation();
    assert.deepEqual([permitted.status,permitted.data.result.allowed,driveCalls.length],[200,true,0]);
    // Atasan sudah MASUK (uji retensi), jadi satu-satunya kiriman yang boleh adalah PULANG:
    // dicabut dulu (ditolak tanpa unggah), lalu diizinkan lagi (tercatat).
    assert.deepEqual(await portal(manager,path,'PATCH',{allowed:false,version:1}),{allowed:false,version:2});
    driveCalls.length=0;
    const blocked=await send({...body,client_key:randomUUID(),outside});
    assert.deepEqual([blocked.status,blocked.data.details.code,driveCalls.length],[403,'OUTSIDE_FORBIDDEN',0]);
    assert.deepEqual(await portal(manager,path,'PATCH',{allowed:true,version:2}),{allowed:true,version:3});
    const receipt=await send(body);
    assert.equal(receipt.status,200,JSON.stringify(receipt.data));
    assert.equal(receipt.data.result.within_point,false);
    assert.deepEqual(await one(db,'SELECT outside_reason,outside_note FROM attendance_events WHERE id=?',receipt.data.result.event_id),{outside_reason:'IZIN_LUAR_AREA',outside_note:null});
    assert(statements.some(s=>s.includes('SELECT value FROM app_settings')&&s.includes('FOR SHARE')));
    await Promise.all(background.splice(0));
    assert.deepEqual(await portal(manager,path,'PATCH',{allowed:false,version:3}),{allowed:false,version:4});
    const after=await checkLocation();
    assert.deepEqual([after.status,after.data.details.code],[403,'OUTSIDE_FORBIDDEN']);
  });
  await check('read-only release check lists retired shared phones and check-ins that the direct-supervisor rule refuses',async()=>{
    const sql=readFileSync(new URL('../supabase/checks/check-attendance-direct-supervisor.sql',import.meta.url),'utf8');
    const namesakes=[];
    for(const suffix of ['A','B']){
      namesakes.push(await insert(db,'employees',{employee_no:'ABS-NAMA-'+suffix,full_name:'Nama Sama Uji',employment_status:'Tetap',is_active:1,joined_on:'2020-01-01'}));
    }
    const link=await route(manager,'devices','POST',{kind:'PERSONAL',owner_employee_id:people.boss.id});
    const secondPhone=await invoke('register',{token:link.token,public_key:(await keysFor()).public_key});
    assert.equal(secondPhone.status,200);
    const recordedAt=now();
    for(const [employee,deviceId] of [[namesakes[0],device.id],[namesakes[0],device.id],[namesakes[1],device.id],[namesakes[0],secondPhone.data.result.device_id]]){
      await insert(db,'attendance_events',{employee_id:employee.id,device_id:deviceId,kind:'IN',recorded_at:recordedAt,work_date:witaDate(Date.parse(recordedAt)),
        client_key:randomUUID(),...POINT,accuracy_m:10,within_point:1,photo_mime:'image/jpeg',photo_size:jpeg.length,photo_checksum:'0'.repeat(64),photo_deleted_at:recordedAt});
    }
    const before=(await one(db,'SELECT count(*)::int n FROM attendance_events')).n;
    const rows=(await pg.exec(sql)).find(r=>r.rows?.length&&'bagian' in r.rows[0]).rows;
    const summary=Object.fromEntries(rows.filter(r=>r.bagian.startsWith('0.')).map(r=>[r.item,r.hasil]));
    assert.equal(summary['HP bersama aktif/menunggu'],'1');
    assert.deepEqual(rows.filter(r=>r.bagian.startsWith('1.')).map(r=>r.item),['HP Pos Lama · Pos Fiktif']);
    assert.equal(summary['Pasangan pegawai · HP pribadi orang lain yang sesudah rilis ditolak (30 hari)'],'3');
    const refusedRows=rows.filter(r=>r.bagian.startsWith('2.'));
    assert.equal(new Set(refusedRows.map(r=>r.item)).size,3);
    assert.equal(refusedRows.filter(r=>r.item.includes('ABS-NAMA-A')).length,2);
    assert.equal(refusedRows.filter(r=>r.item.includes('ABS-NAMA-B')).length,1);
    assert.equal(refusedRows.filter(r=>r.hasil.startsWith('2 absen')).length,1);
    assert(rows.some(r=>r.bagian.startsWith('3.')&&r.item.endsWith('Atasan Fiktif')),'pucuk organisasi tampil tanpa atasan');
    assert.equal((await one(db,'SELECT count(*)::int n FROM attendance_events')).n,before);
  });
  await check('voided checkouts can be replaced through the Edge and restoration conflicts leave audit history intact',async()=>{
    const send=async kind=>{
      const result=await invoke('submit',await sign(device,'submit',submission(people.thl,kind)));
      assert.equal(result.status,200,JSON.stringify(result.data));
      await Promise.all(background.splice(0));
      return result.data.result;
    };
    // Pekerja harian sudah MASUK hari ini (uji kiriman ganda); MASUK kedua ditolak.
    const entered=await one(db,"SELECT id AS event_id FROM attendance_events WHERE employee_id=? AND kind='IN' ORDER BY recorded_at DESC,id DESC LIMIT 1",people.thl.id);
    const second=await invoke('submit',await sign(device,'submit',submission(people.thl)));
    assert.deepEqual([second.status,second.data.details?.code],[409,'ALREADY_CHECKED_IN']);
    const original=await send('OUT');
    const correct=out=>portal(manager,'attendance/corrections','POST',{employee_id:people.thl.id,
      work_date:out.work_date,void_event_id:out.event_id,reason:'Jam pulang keliru'});
    const revoke=c=>portal(manager,`attendance/corrections/${c.id}/revoke`,'POST',{row_version:c.row_version});
    const firstCorrection=await correct(original);
    const status=await invoke('person',await sign(device,'person',{employee_id:people.thl.id}));
    assert.equal(status.data.result.suggested,'OUT');
    const replacement=await send('OUT');
    const paired=()=>one(db,'SELECT out_event_id FROM attendance_current_pairs WHERE in_event_id=?',entered.event_id);
    assert.deepEqual(await paired(),{out_event_id:replacement.event_id});
    assert(!JSON.parse((await one(db,'SELECT flags FROM attendance_events WHERE id=?',replacement.event_id)).flags).includes('TANPA_MASUK'));
    await assert.rejects(revoke(firstCorrection),e=>e.status===409);
    assert.equal((await one(db,'SELECT revoked_at FROM attendance_corrections WHERE id=?',firstCorrection.id)).revoked_at,null);
    await correct(replacement);
    await revoke(firstCorrection);
    assert.deepEqual(await paired(),{out_event_id:original.event_id});
    assert.equal((await one(db,'SELECT count(*)::int n FROM attendance_events WHERE pair_event_id=?',entered.event_id)).n,2);
  });
  await check('packaged Edge: Kepala Urusan can list, search and record an indirect report',async()=>{
    await run(db,'UPDATE positions SET name=? WHERE code=?','Kepala Urusan Fiktif','ABS-boss');
    await run(db,'UPDATE employee_placements SET supervisor_employee_id=? WHERE employee_id=?',people.guard.id,people.thl.id);
    const call=async(action,payload)=>invoke(action,await sign(device,action,payload));
    const context=await call('context',{people_format:'direct-reports'});
    assert.equal(context.status,200);
    assert.equal(context.data.result.indirect_reports,true);
    assert(context.data.result.people.some(p=>p.id===people.thl.id&&p.group==='team'));
    await Promise.all(background.splice(0));
    const search=await call('search',{query:'pekerja harian'});
    assert.deepEqual(search.data.result.people.map(p=>p.id),[people.thl.id]);
    // Pekerja harian sudah masuk dan pulang hari ini: urutan juga berlaku untuk bawahan tidak langsung.
    const done=await call('submit',submission(people.thl));
    assert.deepEqual([done.status,done.data.details?.code],[409,'ALREADY_CHECKED_IN']);
    const position=await one(db,"SELECT id FROM positions WHERE code='ABS-thl'");
    const helper=await insert(db,'employees',{employee_no:'ABS-helper',full_name:'Pembantu Lapangan Fiktif',employment_status:'Tetap',is_active:1,joined_on:'2020-01-01'});
    await insert(db,'employee_placements',{employee_id:helper.id,position_id:position.id,supervisor_employee_id:people.guard.id,valid_from:'2020-01-01',is_primary:1});
    const body=submission(helper);
    const location=await call('check-location',{employee_id:body.employee_id,kind:'IN',location:body.location});
    assert.equal(location.data.result.allowed,true);
    const recorded=await call('submit',body);
    assert.equal(recorded.status,200,JSON.stringify(recorded.data));
    assert.equal(recorded.data.result.employee.id,helper.id);
    await Promise.all(background.splice(0));
    await run(db,'UPDATE employee_placements SET supervisor_employee_id=NULL WHERE employee_id=?',people.guard.id);
    const refused=await call('person',{employee_id:people.thl.id});
    assert.deepEqual([refused.status,refused.data.details?.code],[403,'NOT_DIRECT_SUPERVISOR']);
  });
  await check('patched gateway: a check-in past 9 hours shows as without check-out; anywhere access keeps 16 hours',async()=>{
    const position=await one(db,"SELECT id FROM positions WHERE code='ABS-thl'");
    const late=await insert(db,'employees',{employee_no:'ABS-late',full_name:'Petugas Terlambat Pulang',employment_status:'Tetap',is_active:1,joined_on:'2020-01-01'});
    await insert(db,'employee_placements',{employee_id:late.id,position_id:position.id,supervisor_employee_id:people.boss.id,valid_from:'2020-01-01',is_primary:1});
    const at=new Date(Date.now()-10*3600000).toISOString(),day=witaDate(Date.parse(at));
    await insert(db,'attendance_events',{employee_id:late.id,device_id:device.id,kind:'IN',recorded_at:at,work_date:day,client_key:randomUUID(),...POINT,accuracy_m:10,within_point:1,
      photo_mime:'image/jpeg',photo_size:jpeg.length,photo_checksum:'0'.repeat(64),photo_deleted_at:at});
    const statusOf=async()=>(await portal(manager,`attendance/recap/${late.id}`,'GET',{},`from=${day}&to=${day}`)).days[0].status;
    assert.equal(await statusOf(),'TANPA_PULANG');
    const review=await portal(manager,'attendance/review','GET',{},`from=${day}&to=${day}`);
    assert(review.items.find(i=>i.employee.id===late.id)?.flags.includes('TANPA_PULANG'));
    const version=(await portal(manager,'attendance/points')).outside_access.version;
    await portal(manager,'attendance/outside-access/'+late.id,'PATCH',{allowed:true,version});
    assert.equal(await statusOf(),'BELUM_PULANG');
    await portal(manager,'attendance/outside-access/'+late.id,'PATCH',{allowed:false,version:version+1});
    const corrected=await portal(manager,'attendance/corrections','POST',{employee_id:late.id,work_date:day,
      out_at:new Date(Date.parse(at)+8*3600000).toISOString(),reason:'Jam pulang dikonfirmasi'});
    assert(corrected.id);
    assert.equal(await statusOf(),'HADIR');
    const updatedReview=await portal(manager,'attendance/review','GET',{},`from=${day}&to=${day}`);
    assert(!updatedReview.items.some(i=>i.employee.id===late.id&&i.flags.includes('TANPA_PULANG')));
  });
  await check('patched gateway: an old checkout loses “without check-in” once a supervisor records the check-in time',async()=>{
    const position=await one(db,"SELECT id FROM positions WHERE code='ABS-thl'");
    const person=await insert(db,'employees',{employee_no:'ABS-legacy-out',full_name:'Petugas Pulang Lama',employment_status:'Tetap',is_active:1,joined_on:'2020-01-01'});
    await insert(db,'employee_placements',{employee_id:person.id,position_id:position.id,supervisor_employee_id:people.boss.id,valid_from:'2020-01-01',is_primary:1});
    const day=witaDate(Date.now()-2*86400000),at=time=>new Date(Date.parse(`${day}T${time}:00+08:00`)).toISOString();
    const legacy=await insert(db,'attendance_events',{employee_id:person.id,device_id:device.id,kind:'OUT',recorded_at:at('16:00'),work_date:day,client_key:randomUUID(),...POINT,accuracy_m:10,within_point:1,
      photo_mime:'image/jpeg',photo_size:jpeg.length,photo_checksum:'0'.repeat(64),photo_deleted_at:at('16:00'),flags:JSON.stringify(['TANPA_MASUK'])});
    const flags=async()=>(await portal(manager,'attendance/review','GET',{},`from=${day}&to=${day}`)).items.find(i=>i.id===legacy.id)?.flags||[];
    assert.deepEqual(await flags(),['TANPA_MASUK']);
    await portal(manager,'attendance/corrections','POST',{employee_id:person.id,work_date:day,in_at:at('08:00'),reason:'Jam masuk dikonfirmasi'});
    assert.equal((await portal(manager,`attendance/recap/${person.id}`,'GET',{},`from=${day}&to=${day}`)).days[0].status,'HADIR');
    assert.deepEqual(await flags(),[]);
  });
  await check('patched gateway: shift-reference staff get an estimated shift from the check-out time',async()=>{
    const position=await one(db,"SELECT id FROM positions WHERE code='BPB_OP_P066'");
    const person=await insert(db,'employees',{employee_no:'ABS-tiket',full_name:'Petugas Tiket Uji',employment_status:'Tetap',is_active:1,joined_on:'2020-01-01'});
    await insert(db,'employee_placements',{employee_id:person.id,position_id:position.id,supervisor_employee_id:people.boss.id,valid_from:'2020-01-01',is_primary:1});
    const day=witaDate(Date.now()-3*86400000),at=time=>new Date(Date.parse(`${day}T${time}:00+08:00`)).toISOString();
    const event=(kind,time)=>insert(db,'attendance_events',{employee_id:person.id,device_id:device.id,kind,recorded_at:at(time),work_date:day,client_key:randomUUID(),...POINT,accuracy_m:10,within_point:1,
      photo_mime:'image/jpeg',photo_size:jpeg.length,photo_checksum:'0'.repeat(64),photo_deleted_at:at(time)});
    await event('IN','09:30');
    const timing=async()=>(await portal(manager,`attendance/recap/${person.id}`,'GET',{},`from=${day}&to=${day}`)).days[0].timing;
    assert.equal(await timing(),null,'tanpa jam pulang, shift tidak diperkirakan');
    await event('OUT','15:00');
    assert.deepEqual(await timing(),{late:true,minutes:150,start_time:'07:00',late_time:'07:16',estimated:true,
      shift_code:'22001',shift_name:'Ops. Kunjungan Shift 1',end_time:'15:00',end_day_offset:0,target_minutes:480,worked_minutes:330,short_minutes:150});
    await portal(manager,'attendance/corrections','POST',{employee_id:person.id,work_date:day,out_at:at('18:00'),reason:'Jam pulang dikonfirmasi'});
    const detail=await portal(manager,'attendance/recap','GET',{},`from=${day}&to=${day}&detail=1`);
    const row=detail.employees.find(r=>r.employee.id===person.id).days[0].timing;
    assert.deepEqual([row.shift_code,row.late,row.short_minutes],['22002',false,0]);
    assert.deepEqual(await timing(),row);
  });
  console.log(`${checks} attendance PostgreSQL checks passed.`);
}finally{globalThis.fetch=realFetch;globalThis.Deno=priorDeno;globalThis.EdgeRuntime=priorRuntime;delete globalThis.__attendanceFixture;await pg.close();}
