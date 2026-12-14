// Verifikasi modul Pengelolaan Kunjungan di PostgreSQL sementara (PGlite).
//
//   node scripts/verify-visits-postgres.mjs <pglite/dist/index.js>
//
// Memeriksa: migrasi (RLS, tanpa grant, role & izin, IT admin tanpa visits),
// bundel Edge guide-form (aturan terima di PostgreSQL, kunci khusus modul — bukan
// kunci global, salinan spreadsheet di latar belakang lewat EdgeRuntime.waitUntil),
// snapshot portal-api yang sudah ditambal (status galat tetap, penyalinan di luar
// transaksi permintaan dan tanpa kunci global), serta retensi 6 minggu di PostgreSQL
// (UPDATE … FROM VALUES, ON CONFLICT, pelipatan ke rekap harian + ringkasan bulanan),
// migrasi awal riwayat NilaiGuide lewat gateway yang ditambal, migrasi basis data
// yang menolak berjalan bila ringkasan bulanan sudah terisi, dan penilaian
// "100 − potongan" (dua bentuk kiriman, laporan berat/apresiasi, aturan per bulan,
// kolom N–T spreadsheet, cacah temuan di rekap harian, pengisian awal migrasinya), serta
// review negatif & komplain dari menu HP 2.4 (kiriman bercampur, keputusan Pengelola, data
// wisatawan hanya untuk Pengelola, potongan bawaan, nilai akhir, gugur, migrasi yang bisa diulang).
// Google tidak pernah dihubungi: semua panggilan ke Google tiruan (scripts/fake-google-sheets.mjs).
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {insert,one,all,now,audit} from '../supabase/functions/_shared/portal/db.mjs';
import {has} from '../supabase/functions/_shared/portal/auth.mjs';
import {visitRoutes} from '../supabase/functions/_shared/portal/visits.mjs';
import {ingestGuideEvaluations,visitOverview,witaDate,shiftDate} from '../supabase/functions/_shared/portal/visit-data.mjs';
import {runVisitSheetSync} from '../supabase/functions/_shared/portal/visit-sheets.mjs';
import {resolveFlagEvents} from '../supabase/functions/_shared/portal/visit-scoring.mjs';
import {createFakeGoogle} from './fake-google-sheets.mjs';

const {PGlite}=await import(pathToFileURL(resolve(process.argv[2]||'/tmp/pglite/node_modules/@electric-sql/pglite/dist/index.js')).href);
const pg=new PGlite(),realFetch=globalThis.fetch,priorDeno=globalThis.Deno,priorRuntime=globalThis.EdgeRuntime;let checks=0;
const check=async(name,work)=>{await work();console.log('PASS '+name);checks++;};
// PGlite tidak memiliki pg_cron; hanya di sini pendaftaran job diganti schema tiruan.
const cronShim=`CREATE SCHEMA IF NOT EXISTS cron;CREATE TABLE IF NOT EXISTS cron.job(jobid bigserial PRIMARY KEY,jobname text UNIQUE,schedule text NOT NULL,command text NOT NULL);
CREATE OR REPLACE FUNCTION cron.schedule(job_name text,schedule text,command text) RETURNS bigint LANGUAGE sql AS $shim$ INSERT INTO cron.job(jobname,schedule,command) VALUES(job_name,schedule,command) ON CONFLICT(jobname) DO UPDATE SET schedule=EXCLUDED.schedule,command=EXCLUDED.command RETURNING jobid $shim$;`;
const pgliteSql=sql=>sql.replace(/^\s*CREATE EXTENSION IF NOT EXISTS pg_cron\b[^;]*;\s*$/im,cronShim).replace(/^\s*COMMENT ON EXTENSION pg_cron\b[^;]*;\s*$/im,'');
const visitTables=['guide_form_links','guide_form_rate_limits','guide_form_submissions','visit_guides','visit_evaluations','visit_monthly_totals','visit_sheet_files','visit_sheet_tabs','visit_sheet_state','visit_daily_totals','visit_history_import','visit_history_ids',
 'visit_score_rules','visit_finding_types','visit_assessors','visit_flags','visit_form_settings','visit_guest_reports'];
const DAY=86400000,globalLock='734829610160009';
const bootstrapSql=`CREATE ROLE anon NOLOGIN;CREATE ROLE authenticated NOLOGIN;CREATE ROLE service_role NOLOGIN BYPASSRLS;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,encrypted_password text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id));CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;GRANT USAGE ON SCHEMA auth TO authenticated;`;
try{
  await pg.exec(bootstrapSql);
  const directory=new URL('../supabase/migrations/',import.meta.url);
  for(const name of readdirSync(directory).filter(n=>n.endsWith('.sql')).sort())await pg.exec(pgliteSql(readFileSync(new URL(name,directory),'utf8')));
  await pg.exec('SET search_path=portal,pg_catalog');
  // Pencatat transaksi: Google tidak boleh dipanggil saat transaksi basis data terbuka.
  let inTx=false;const statements=[];
  const db={inTransaction:true,query:async(statement,args=[])=>{statements.push(statement);const result=await pg.query(statement,args);return Object.assign(result.rows,{count:result.affectedRows??result.rows.length});}};
  const atomic=async work=>{assert(!inTx,'nested transaction');await pg.exec('BEGIN');inTx=true;try{const result=await work();await pg.exec('COMMIT');return result;}catch(error){await pg.exec('ROLLBACK');throw error;}finally{inTx=false;}};
  const client={begin:async work=>atomic(()=>work({unsafe:async(statement,args=[])=>{statements.push(statement);if(!args.length&&statement.includes(';')){await pg.exec(statement);return [];}const r=await pg.query(statement,args);return Object.assign(r.rows,{count:r.affectedRows??r.rows.length});}}))};
  const runTx=work=>atomic(()=>work(db));
  const account=async(name,roleCode)=>{
    const id=randomUUID();await pg.query('INSERT INTO auth.users(id) VALUES($1)',[id]);const user=await insert(db,'users',{id,username:name,must_change_password:0,status:'ACTIVE',password_changed_at:now()});
    const role=await one(db,'SELECT * FROM roles WHERE code=?',roleCode);await insert(db,'user_roles',{user_id:id,role_id:role.id,scope_kind:'ALL'});return user;
  };
  await pg.exec("INSERT INTO public.app_roles(code,name) VALUES('IT_ADMIN_FIXTURE','IT admin fixture'); INSERT INTO public.app_role_permissions(role_id,permission_id) SELECT r.id,p.id FROM public.app_roles r CROSS JOIN public.app_permissions p WHERE r.code='IT_ADMIN_FIXTURE' AND p.module_code='admin';");
  const manager=await account('kunjungan','KUNJUNGAN_PENGELOLA'),leader=await account('pimpinan','KUNJUNGAN_PIMPINAN'),itAdmin=await account('itadmin','IT_ADMIN_FIXTURE');
  for(const [id,name,kategori,regu,active] of [['G-001','Guide Fiktif Satu','Asing','A1',1],['G-002','Guide Fiktif Dua','Asing','A2',0],['G-003','Guide Fiktif Tiga','Domestik','D1, D2',1]])
    await insert(db,'visit_guides',{id,seq:Number(id.slice(2)),name,kategori,regu,is_active:active});

  await check('visit tables use RLS and grant nothing to API roles',async()=>{
    for(const name of visitTables){
      assert.equal((await pg.query("SELECT rowsecurity FROM pg_tables WHERE schemaname='portal' AND tablename=$1",[name])).rows[0]?.rowsecurity,true,name);
      for(const role of ['anon','authenticated','service_role'])assert.equal((await pg.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') allowed",[role,'portal.'+name])).rows[0].allowed,false);
    }
    assert.equal((await pg.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='portal' AND NOT rowsecurity")).rows[0].n,0,'gateway health check memerlukan RLS di semua tabel portal');
    assert.equal((await one(db,'SELECT count(*)::int n FROM visit_sheet_state')).n,1);
  });
  await check('role templates hold exactly the visits permissions; IT admin holds none',async()=>{
    const codes=async code=>(await pg.query("SELECT p.code FROM public.app_role_permissions rp JOIN public.app_roles r ON r.id=rp.role_id JOIN public.app_permissions p ON p.id=rp.permission_id WHERE r.code=$1 AND p.module_code='visits' ORDER BY 1",[code])).rows.map(r=>r.code);
    assert.equal((await codes('KUNJUNGAN_PENGELOLA')).length,9);assert.equal((await codes('SUPER_ADMIN')).length,9);
    assert.deepEqual(await codes('KUNJUNGAN_PIMPINAN'),['visits.dashboard.read','visits.guides.read','visits.records.read','visits.reports.export','visits.reports.read']);
    assert.deepEqual(await codes('IT_ADMIN_FIXTURE'),[]);
    await assert.rejects(atomic(()=>visitRoutes({db,user:itAdmin,p:['visits','links'],method:'GET',body:{},url:new URL('https://x.invalid/')},{has,audit})),e=>e.status===403);
  });

  // Google tiruan; setiap panggilan ke Google diperiksa: tidak boleh di dalam transaksi.
  const google=createFakeGoogle(),googleCalls=[];
  globalThis.fetch=async(url,init)=>{const host=new URL(url).hostname;if(/googleapis\.com$/.test(host)){assert(!inTx,`Google (${host}) dipanggil di dalam transaksi`);googleCalls.push(host);return google.fetch(url,init);}throw new Error('Unexpected network call '+url);};
  const env={SUPABASE_DB_URL:'postgresql://fixture:fixture@localhost/fixture',VISITS_IP_HMAC_KEY:'h'.repeat(40),...google.env};
  globalThis.Deno={env:{toObject:()=>({...env})}};
  const background=[];globalThis.EdgeRuntime={waitUntil:task=>background.push(task)};
  globalThis.__visitsFixture={postgres:()=>client};
  const shim=source=>source.replace('import { withSupabase } from "npm:@supabase/server@1";','const withSupabase=(mode,handler)=>{if(mode.auth!=="secret")throw new Error("Unexpected auth mode");return handler;};').replace('import postgres from "npm:postgres@3.4.7";','const postgres=globalThis.__visitsFixture.postgres;');
  const edgeSource=shim(readFileSync(new URL('../supabase/deploy/guide-form/index.ts',import.meta.url),'utf8'));
  assert(!edgeSource.includes(globalLock),'guide-form tidak boleh memakai kunci global portal');
  const edge=(await import(`data:text/javascript;base64,${Buffer.from(edgeSource).toString('base64')}`)).default.fetch;
  const invoke=async(operation,body,ip='192.0.2.10')=>{const r=await edge(new Request('https://fixture.supabase.co/functions/v1/guide-form',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation,client_ip:ip,body})}));return {status:r.status,data:await r.json()};};
  const link=await atomic(()=>visitRoutes({db,user:manager,p:['visits','links'],method:'POST',body:{action:'create',pos:1},url:new URL('https://x.invalid/')},{has,audit}));
  const evaluation=(extra={})=>({evaluationId:randomUUID(),guideId:'G-001',guideName:'Nama dari HP',pos:1,timestamp:new Date(Date.now()-600000).toISOString(),criteria:{uniform:2,idCard:true,etika:0},catatan:'',...extra});
  const good=evaluation();

  await check('packaged guide-form serves the active Data Guide list for an active pos link only',async()=>{
    const r=await invoke('context',{token:link.token});assert.equal(r.status,200,JSON.stringify(r.data));
    assert.equal(r.data.result.pos,1);assert.deepEqual(r.data.result.guides.map(g=>g.guideId),['G-001','G-003']);
    assert.equal((await invoke('context',{token:'f'.repeat(64)})).status,404);
    assert(!statements.some(s=>s.includes(globalLock)));
  });
  await check('packaged submit applies the acceptance rules in PostgreSQL under the module lock and logs outcomes without content',async()=>{
    statements.length=0;
    const near=evaluation({timestamp:new Date(Date.parse(good.timestamp)+5*60000).toISOString()}),unknown=evaluation({guideId:'G-999'}),wrong=evaluation({pos:3}),inactive=evaluation({guideId:'G-002'});
    const r=await invoke('submit',{token:link.token,evaluations:[good,near,unknown,wrong,inactive]});assert.equal(r.status,200,JSON.stringify(r.data));
    assert.deepEqual(r.data.result.accepted.map(a=>a.evaluationId),[good.evaluationId,inactive.evaluationId]);
    assert.deepEqual(r.data.result.rejected.map(x=>x.evaluationId).sort(),[near.evaluationId,unknown.evaluationId,wrong.evaluationId].sort());
    assert(statements.some(s=>s.includes("hashtextextended('portal.visits.guide_evaluations',0)")),'penerimaan diserialkan kunci modul');
    assert(!statements.some(s=>s.includes(globalLock)),'tanpa kunci global portal');
    const row=await one(db,'SELECT * FROM visit_evaluations WHERE id=?',good.evaluationId);
    assert.deepEqual([row.guide_name,row.pos,row.uniform,row.id_card,row.status,row.wita_date],['Guide Fiktif Satu',1,2,1,'aktif',witaDate(Date.parse(good.timestamp))]);
    const log=await all(db,'SELECT outcome,reason,ip_hmac,link_id FROM guide_form_submissions ORDER BY outcome,reason');
    assert.deepEqual(log.map(l=>[l.outcome,l.reason]),[['ACCEPTED',null],['ACCEPTED',null],['REJECTED','GUIDE'],['REJECTED','JEDA'],['REJECTED','POS']]);
    assert(log.every(l=>/^[a-f0-9]{64}$/.test(l.ip_hmac)&&l.link_id===link.link.id));
  });
  await check('background copy after submit runs outside the request transaction via EdgeRuntime.waitUntil',async()=>{
    assert.equal(background.length,1,'satu tugas latar belakang');await Promise.all(background.splice(0));
    const month=witaDate(Date.parse(good.timestamp)).slice(0,7);
    assert.deepEqual(google.rows(month).map(r=>r[0]).sort(),[good.evaluationId,(await all(db,"SELECT id FROM visit_evaluations WHERE guide_id='G-002'"))[0].id].sort());
    assert.equal((await one(db,'SELECT count(*)::int n FROM visit_evaluations WHERE sheet_row IS NULL')).n,0);
    assert(googleCalls.length>0);
  });
  await check('duplicates and corrections behave the same in PostgreSQL; rate limits are atomic',async()=>{
    let r=await invoke('submit',{token:link.token,evaluations:[good]});assert.equal(r.data.result.accepted[0].duplicate,true);assert.equal(background.length,0,'kiriman ulang tidak memicu penyalinan');
    await pg.query('UPDATE portal.visit_evaluations SET etika=3 WHERE id=$1',[good.evaluationId]);
    try {
      const previous={...good,criteria:{...good.criteria,etika:3}};
      for(const item of [previous,good]){
        const retry=await invoke('submit',{token:link.token,evaluations:[item]});
        assert.deepEqual(retry.data.result.accepted,[{evaluationId:good.evaluationId,synced:true,duplicate:true,etika:3}]);
      }
    } finally {
      await pg.query('UPDATE portal.visit_evaluations SET etika=0 WHERE id=$1',[good.evaluationId]);
    }
    const fix=evaluation({timestamp:good.timestamp,koreksiDari:good.evaluationId,criteria:{uniform:-1,idCard:false,etika:-2}});
    r=await invoke('submit',{token:link.token,evaluations:[fix]},'192.0.2.11');assert.equal(r.data.result.accepted.length,1);
    assert.deepEqual({...await one(db,'SELECT status,replaced_by,sheet_dirty FROM visit_evaluations WHERE id=?',good.evaluationId)},{status:'diganti',replaced_by:fix.evaluationId,sheet_dirty:1});
    await Promise.all(background.splice(0));
    const month=witaDate(Date.parse(good.timestamp)).slice(0,7);
    assert.equal(google.rows(month).find(x=>x[0]===good.evaluationId)[12],'diganti');
    const second=await atomic(()=>visitRoutes({db,user:manager,p:['visits','links'],method:'POST',body:{action:'create',pos:3},url:new URL('https://x.invalid/')},{has,audit}));
    let last;for(let i=0;i<61;i++)last=await invoke('context',{token:second.token},`198.51.100.${i%250}`);assert.equal(last.status,429);
    for(let i=0;i<60;i++)await invoke('context',{token:'e'.repeat(64)},'203.0.113.99');
    assert.equal((await invoke('context',{token:link.token},'203.0.113.99')).status,429);
  });
  await check('revoked links stop immediately',async()=>{
    const current=await one(db,'SELECT * FROM guide_form_links WHERE id=?',link.link.id);
    await atomic(()=>visitRoutes({db,user:manager,p:['visits','links'],method:'POST',body:{action:'revoke',pos:1,id:current.id,row_version:current.row_version},url:new URL('https://x.invalid/')},{has,audit}));
    assert.equal((await invoke('submit',{token:link.token,evaluations:[evaluation()]},'192.0.2.200')).status,404);
    assert.equal((await one(db,'SELECT share_token FROM guide_form_links WHERE id=?',link.link.id)).share_token,null);
  });

  // Snapshot portal-api hasil build-visits-deploy.mjs.
  const gateway=shim(readFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),'utf8'));
  assert(gateway.includes('visitsSheetRequest')&&!gateway.includes('visitsBridgeRequest'),'Jalankan scripts/build-visits-deploy.mjs lebih dulu.');
  const api=await import(`data:text/javascript;base64,${Buffer.from(gateway+'\nexport {routeOperation,visitsSheetRequest,AppError};').toString('base64')}`);
  const route=(user,path,method='GET',body={},query='')=>atomic(()=>api.routeOperation({db,user,path,method,body,query}));
  await check('patched gateway serves visits database routes with the gateway AppError statuses',async()=>{
    await assert.rejects(route(itAdmin,'visits/links'),e=>e instanceof api.AppError&&e.status===403);
    await assert.rejects(route(manager,'visits/links','POST',{action:'create',pos:2}),e=>e instanceof api.AppError&&e.status===422);
    await assert.rejects(route(leader,'visits/guides/import','POST',{rows:[{guideName:'X',kategori:'Asing',regu:'A1'}]}),e=>e instanceof api.AppError&&e.status===403);
    const imported=await route(manager,'visits/guides/import','POST',{rows:[{guideId:'G-010',guideName:'Guide Impor',kategori:'Domestik',regu:'D2',aktif:'TRUE'}],apply:true});
    assert.deepEqual([imported.applied,imported.create],[true,1]);assert.equal((await one(db,"SELECT action FROM audit_events WHERE object_type='visit_guides' ORDER BY occurred_at DESC LIMIT 1")).action,'IMPORT');
    await assert.rejects(route(manager,'visits/guides','POST',{guideName:'guide impor',kategori:'Domestik',regu:'D2',aktif:true}),e=>e instanceof api.AppError&&e.status===409);
    const guides=await route(leader,'visits/guides');assert.deepEqual(guides.items.map(g=>g.guideId),['G-001','G-002','G-003','G-010']);
    const today=witaDate(Date.now()),overview=await route(leader,'visits/overview','GET',{},`from=${shiftDate(today,-3)}&to=${today}`);
    assert.equal(overview.ringkasan.pengantaran,2);assert.equal(overview.perPos[0].pengantaran,2);
    const records=await route(leader,'visits/records','GET',{},`from=${shiftDate(today,-3)}&to=${today}&status=diganti`);assert.equal(records.total,1);
    const status=await route(leader,'visits/sheet');assert.equal(status.pending,0);assert.equal(status.can_sync,false);
    await assert.rejects(route(manager,'visits/sheet/sync','POST'),e=>e instanceof api.AppError&&e.status===404,'penyalinan tidak pernah lewat transaksi permintaan');
  });
  await check('daily, weekly and monthly reports through the patched gateway: figures equal the overview of the same range, hourly and trend buckets, errors and permissions',async()=>{
    const today=witaDate(Date.now()),weekFrom=shiftDate(today,-((new Date(today+'T00:00:00Z').getUTCDay()+6)%7));
    const week=await route(leader,'visits/report','GET',{},`jenis=minggu&tanggal=${today}`);
    assert.deepEqual([week.laporan.from,week.laporan.to,week.laporan.sampai,week.laporan.sebelumnya.from],[weekFrom,shiftDate(weekFrom,6),today,shiftDate(weekFrom,-7)]);
    const overview=await route(leader,'visits/overview','GET',{},`from=${weekFrom}&to=${today}`);
    for(const key of ['pengantaran','nilai','persenId','persenSeragam','guideDinilai','hariDinilai'])assert.equal(week.ringkasan[key],overview.ringkasan[key],key);
    assert(week.ringkasan.pengantaran>0,'ada penilaian minggu ini');assert.equal(week.ringkasan.layak,null,'status reward hanya bulanan');
    assert.equal(week.perHari.reduce((n,b)=>n+b.pengantaran,0),week.ringkasan.pengantaran);
    assert.deepEqual([week.tren.length,week.tren.at(-1).pengantaran,week.perMinggu],[12,week.ringkasan.pengantaran,null]);
    const month=await route(manager,'visits/report','GET',{},`jenis=bulan&bulan=${today.slice(0,7)}`);
    assert.deepEqual([month.laporan.from,month.aturan.satu_bulan,month.tren.length],[`${today.slice(0,7)}-01`,true,12]);
    assert.equal(month.perMinggu.reduce((n,b)=>n+b.pengantaran,0),month.ringkasan.pengantaran);
    await pg.query("INSERT INTO portal.visit_daily_totals(day,guide_id,pos,sumber,antar,uniform,uniform_patuh,id_card,review,etika,updated_at) VALUES('2026-03-31','G-001',1,'portal',10,10,10,10,0,0,$1)",[now()]);
    const april=await route(manager,'visits/report','GET',{},'jenis=bulan&bulan=2026-04');
    assert.deepEqual([april.laporan.sebelumnya.to,april.sebelumnya.pengantaran,april.sebelumnya.layak],['2026-03-31',10,1]);
    await pg.exec("DELETE FROM portal.visit_daily_totals WHERE day='2026-03-31' AND guide_id='G-001' AND pos=1 AND sumber='portal'");
    // Harian: per jam WITA dari rincian PostgreSQL, tren 30 hari, pembanding kemarin sampai jam yang sama.
    const day=await route(leader,'visits/report','GET',{},`jenis=hari&tanggal=${today}`),dayOverview=await route(leader,'visits/overview','GET',{},`from=${today}&to=${today}`);
    assert.deepEqual([day.laporan.from,day.laporan.to,day.laporan.berjalan,day.tren.length,day.perJam.length,day.ringkasan.pengantaran],[today,today,true,30,24,dayOverview.ringkasan.pengantaran]);
    assert.equal(day.perJam.reduce((n,h)=>n+h.pengantaran,0),day.ringkasan.pengantaran);assert.match(day.laporan.sebelumnya.sampaiJam,/^\d\d:\d\d$/);
    const hours=await all(db,"SELECT evaluated_at FROM visit_evaluations WHERE status='aktif' AND wita_date=?",today);
    for(const h of day.perJam)assert.equal(h.pengantaran,hours.filter(x=>(Number(x.evaluated_at.slice(11,13))+8)%24===h.jam).length,`jam ${h.jam}`);
    await assert.rejects(route(leader,'visits/report','GET',{},'jenis=tahun'),e=>e instanceof api.AppError&&e.status===422);
    await assert.rejects(route(leader,'visits/report','GET',{},`jenis=minggu&tanggal=${shiftDate(weekFrom,7)}`),e=>e instanceof api.AppError&&e.status===422);
    await assert.rejects(route(itAdmin,'visits/report','GET',{},'jenis=minggu'),e=>e instanceof api.AppError&&e.status===403);
  });
  await check('100 − potongan + Etika on PostgreSQL: packaged form takes Etika (2.3), teguran (2.2) and old shapes, flags wait for the manager, rules per month, nilai and sheet columns N–T',async()=>{
    const fresh=await route(manager,'visits/links','POST',{action:'create',pos:1});
    const petugas=await route(manager,'visits/scoring/assessors','POST',{nama:'Petugas Uji',keterangan:'Pos 1',aktif:true});
    const ctx=await invoke('context',{token:fresh.token},'192.0.2.150');assert.equal(ctx.status,200,JSON.stringify(ctx.data));
    // `etika` menandai server yang menyimpan Etika; HP 2.3 menahan kiriman Etika sampai tanda ini ada.
    assert.deepEqual([ctx.data.result.penilaian.teguran.length,ctx.data.result.penilaian.petugas.map(p=>p.nama),ctx.data.result.penilaian.etika],[5,['Petugas Uji'],{min:-10,max:10,langkah:5}],'rentang Etika mengikuti aturan bulan berjalan');
    const v2=evaluation({guideId:'G-010',criteria:{idCard:false,seragam:'kurang',teguran:['antrean'],berat:'pungutan'},petugasId:petugas.id,catatan:'Meminta uang di gerbang.'});
    const v1=evaluation({timestamp:new Date(Date.now()-3600000).toISOString(),criteria:{uniform:1,idCard:true,etika:-1}});
    const noNote=evaluation({guideId:'G-003',timestamp:new Date(Date.now()-7200000).toISOString(),criteria:{idCard:true,seragam:'lengkap',teguran:[],berat:'kasar'}});
    // Formulir 2.3: Etika 0..−10 menggantikan teguran (plus ditolak sejak 6 Desember 2026); di luar
    // rentang, plus, atau bersama teguran, ditolak.
    const v3=evaluation({guideId:'G-003',timestamp:new Date(Date.now()-3*3600000).toISOString(),criteria:{idCard:true,seragam:'kurang',etika:-10,berat:null,apresiasi:null},petugasId:petugas.id});
    const plus=evaluation({guideId:'G-010',timestamp:new Date(Date.now()-6*3600000).toISOString(),criteria:{idCard:true,seragam:'lengkap',etika:2,berat:null,apresiasi:null},petugasId:petugas.id});
    const tooLow=evaluation({guideId:'G-003',timestamp:new Date(Date.now()-4*3600000).toISOString(),criteria:{idCard:true,seragam:'lengkap',etika:-51}});
    const both=evaluation({guideId:'G-003',timestamp:new Date(Date.now()-5*3600000).toISOString(),criteria:{idCard:true,seragam:'lengkap',etika:-1,teguran:['antrean']}});
    const r=await invoke('submit',{token:fresh.token,evaluations:[v2,v1,noNote,v3,tooLow,both,plus]},'192.0.2.151');assert.equal(r.status,200,JSON.stringify(r.data));
    assert.deepEqual(r.data.result.accepted.map(a=>a.evaluationId),[v2.evaluationId,v1.evaluationId,v3.evaluationId]);
    const rejected=Object.fromEntries(r.data.result.rejected.map(x=>[x.evaluationId,x.errors.join(' ')]));
    assert.deepEqual(Object.keys(rejected).sort(),[noNote,tooLow,both,plus].map(x=>x.evaluationId).sort());
    assert.match(rejected[noNote.evaluationId],/Catatan wajib/);assert.match(rejected[tooLow.evaluationId],/etika harus bilangan bulat -50 sampai 0/);assert.match(rejected[both.evaluationId],/tidak boleh diisi bersamaan/);
    assert.match(rejected[plus.evaluationId],/tidak lagi boleh plus/);
    const row=await one(db,'SELECT * FROM visit_evaluations WHERE id=?',v2.evaluationId);
    // Formulir 2.2: tiap teguran dihitung Etika −1.
    assert.deepEqual([row.versi,row.seragam,row.teguran,row.teguran_n,row.uniform,row.etika,row.petugas_nama],[2,'kurang','antrean',1,-1,-1,'Petugas Uji']);
    const row3=await one(db,'SELECT * FROM visit_evaluations WHERE id=?',v3.evaluationId);
    assert.deepEqual([row3.versi,row3.seragam,row3.teguran,row3.teguran_n,row3.uniform,row3.etika,row3.petugas_nama],[2,'kurang','',0,-1,-10,'Petugas Uji']);
    assert.equal((await one(db,'SELECT versi FROM visit_evaluations WHERE id=?',v1.evaluationId)).versi,1);
    await Promise.all(background.splice(0));
    const month=witaDate(Date.parse(v2.timestamp)).slice(0,7),cells=google.rows(month).find(x=>x[0]===v2.evaluationId);
    assert.deepEqual(cells.slice(13),[2,'Kurang lengkap','antrean','pungutan','','Petugas Uji',100-20-10-1]);
    const cells3=google.rows(witaDate(Date.parse(v3.timestamp)).slice(0,7)).find(x=>x[0]===v3.evaluationId);
    assert.equal(cells3[8],-10);assert.deepEqual(cells3.slice(13),[2,'Kurang lengkap','','','','Petugas Uji',100-10-10]);
    // Batasan basis data: bentuk cara lama/baru tidak bisa tercampur, kode teguran dijaga.
    await assert.rejects(pg.query("UPDATE portal.visit_evaluations SET seragam='lengkap' WHERE id=$1",[v1.evaluationId]));
    await assert.rejects(pg.query("UPDATE portal.visit_evaluations SET teguran='a,b,c',teguran_n=3 WHERE id=$1",[v2.evaluationId]));
    // Laporan berat menunggu Pengelola; pimpinan hanya melihat.
    const today=witaDate(Date.now()),q=`from=${shiftDate(today,-3)}&to=${today}`;
    const flags=await route(leader,'visits/flags','GET',{},q+'&status=menunggu');assert.deepEqual([flags.items.length,flags.can_decide],[1,false]);
    await assert.rejects(route(leader,'visits/flags/decide','POST',{id:flags.items[0].id,row_version:flags.items[0].row_version,action:'setujui'}),e=>e instanceof api.AppError&&e.status===403);
    const decided=await route(manager,'visits/flags/decide','POST',{id:flags.items[0].id,row_version:flags.items[0].row_version,action:'setujui'});
    assert.deepEqual([decided.status,decided.diputuskanOleh],['disetujui','kunjungan']);
    const overview=await route(leader,'visits/overview','GET',{},q),g10=overview.perGuide.find(x=>x.guideId==='G-010');
    assert.deepEqual([g10.nilai,g10.tanpaId,g10.kurangLengkap,g10.teguran,g10.etika,g10.berat],[69,1,1,1,-1,1]);assert.equal(overview.ringkasan.berat.disetujui,1);
    // Aturan: hanya bulan depan; bulan berjalan tetap. Potongan per teguran tidak diatur lagi (disimpan 0).
    const rules=await route(manager,'visits/scoring');
    await assert.rejects(route(manager,'visits/scoring/rule','POST',{berlaku_mulai:rules.aturan.bulan_ini,pot_id:10,pot_kurang:10,pot_tidak:20,pot_teguran:20,ambang:95,minimal:10}),e=>e instanceof api.AppError&&e.status===409);
    await assert.rejects(route(manager,'visits/scoring/rule','POST',{berlaku_mulai:rules.aturan.bulan_depan,pot_id:50,pot_kurang:10,pot_tidak:41,minimal:10}),e=>e instanceof api.AppError&&e.status===422&&/paling banyak/.test(e.message));
    const next=await route(manager,'visits/scoring/rule','POST',{berlaku_mulai:rules.aturan.bulan_depan,pot_id:10,pot_tidak:20,etika_min:-50,minimal:10});assert.deepEqual([next.pot_id,next.pot_teguran,next.pot_kurang,next.etika_min],[10,0,20,-50],'seragam satu tingkat; batas Etika per bulan');
    assert.equal((await route(leader,'visits/overview','GET',{},q)).perGuide.find(x=>x.guideId==='G-010').nilai,69);
    await route(manager,'visits/scoring/rule-delete','POST',{berlaku_mulai:rules.aturan.bulan_depan});
    const records=await route(leader,'visits/records','GET',{},q+'&guide=G-010');assert.deepEqual(records.items.map(x=>[x.versi,x.nilai,x.petugas]),[[2,69,'Petugas Uji']]);
    assert.equal((await one(db,"SELECT count(*)::int n FROM audit_events WHERE object_type IN('visit_flags','visit_score_rules','visit_assessors')")).n,4);
  });
  await check('review negatif & komplain on PostgreSQL: packaged form advertises the menus and takes them beside evaluations; gateway decisions, private tourist data, default deduction, nilai akhir and gugur',async()=>{
    await route(manager,'visits/guides/import','POST',{rows:[{guideId:'G-030',guideName:'Guide Review',kategori:'Asing',regu:'A1',aktif:true},{guideId:'G-031',guideName:'Guide Komplain',kategori:'Domestik',regu:'D1',aktif:true}],apply:true});
    const token=(await one(db,"SELECT share_token FROM guide_form_links WHERE pos=1 AND is_active=1")).share_token,petugas=await one(db,"SELECT id FROM visit_assessors WHERE nama='Petugas Uji'");
    // `laporan` di bahan formulir menandai server yang menerima menu Review Negatif dan Komplain.
    const ctx=await invoke('context',{token},'192.0.2.160');assert.equal(ctx.status,200,JSON.stringify(ctx.data));
    const L=ctx.data.result.penilaian.laporan;
    assert.deepEqual([L.review.map(t=>t.kode),L.komplain.map(t=>t.kode)],[['kurang-ramah','penjelasan-kurang','terburu-buru','terlambat','review-lain'],['komplain-pungutan','komplain-memaksa','komplain-kasar','komplain-menelantarkan','komplain-lain']]);
    assert.deepEqual([L.keteranganMin,L.keteranganMaks,L.kronologiMin,L.kronologiMaks,L.wisatawanMaks,L.mundurHari],[3,500,3,1000,120,7]);
    assert(!JSON.stringify(ctx.data.result).includes('pot_review'),'potongan bawaan tidak dikirim ke HP');
    await Promise.all(background.splice(0));
    const stamp=new Date(Date.now()-600000).toISOString(),day=witaDate(Date.parse(stamp));
    const report=(extra={})=>({evaluationId:randomUUID(),jenis:'review',guideId:'G-030',guideName:'Nama dari HP',pos:1,timestamp:stamp,tanggal:day,kode:'kurang-ramah',keterangan:'Tamu bilang guide membentak.',petugasId:petugas.id,...extra});
    const reviewA=report(),reviewB=report({kode:'terburu-buru',keterangan:'Tur dipercepat tanpa penjelasan.'});
    const komplain=report({jenis:'komplain',guideId:'G-031',kode:'komplain-pungutan',keterangan:'Diminta uang parkir.',kronologi:'Di gerbang utama guide meminta Rp50.000 di luar tiket.',wisatawan:{nama:'Tamu Fiktif',asal:'Belanda',kontak:'+31 600 000 000'}});
    const bad={kind:report({kode:'komplain-kasar'}),old:report({tanggal:shiftDate(day,-8)}),future:report({tanggal:shiftDate(day,1)}),guide:report({guideId:'G-999'}),petugas:report({petugasId:randomUUID()}),kronologi:report({jenis:'komplain',kode:'komplain-lain'})};
    const evals=['G-030','G-031'].map(guideId=>evaluation({guideId,timestamp:stamp,criteria:{idCard:true,seragam:'lengkap',etika:0,berat:null,apresiasi:null},petugasId:petugas.id}));
    // Satu kiriman HP bisa membawa penilaian dan catatan sekaligus.
    let r=await invoke('submit',{token,evaluations:evals,laporan:[reviewA,reviewB,komplain,...Object.values(bad)]},'192.0.2.161');assert.equal(r.status,200,JSON.stringify(r.data));
    assert.deepEqual(r.data.result.accepted.map(a=>a.evaluationId).sort(),[...evals,reviewA,reviewB,komplain].map(x=>x.evaluationId).sort());
    const why=Object.fromEntries(r.data.result.rejected.map(x=>[x.evaluationId,x.errors.join(' ')]));
    assert.match(why[bad.kind.evaluationId],/tidak dikenal portal/);assert.match(why[bad.old.evaluationId],/Tanggal kejadian harus antara/);assert.match(why[bad.future.evaluationId],/Tanggal kejadian harus antara/);
    assert.match(why[bad.guide.evaluationId],/tidak terdaftar/);assert.match(why[bad.petugas.evaluationId],/Petugas pos tidak terdaftar/);assert.match(why[bad.kronologi.evaluationId],/kronologi komplain wajib/);
    assert.equal(background.length,1,'penilaian baru memicu penyalinan');await Promise.all(background.splice(0));
    // Kiriman ulang dan kiriman catatan saja: tanpa baris ganda dan tanpa penyalinan spreadsheet.
    const reviewC=report({guideId:'G-031',kode:'terlambat',keterangan:'Tamu menunggu 30 menit.'});
    r=await invoke('submit',{token,laporan:[reviewA,reviewC]},'192.0.2.162');assert.equal(r.status,200,JSON.stringify(r.data));
    assert.deepEqual(r.data.result.accepted.map(a=>[a.evaluationId,a.duplicate]),[[reviewA.evaluationId,true],[reviewC.evaluationId,false]]);assert.equal(background.length,0,'catatan tidak memicu penyalinan');
    // Pengaman rollback Pages: PWA 2.3 mengirim catatan yang masih di antrean sebagai penilaian
    // formulir 2.2 berseragam "laporan" — ditolak, tidak pernah menjadi pengantaran bernilai.
    const stray=evaluation({guideId:'G-030',timestamp:new Date(Date.now()-2*3600000).toISOString(),criteria:{idCard:false,seragam:'laporan',teguran:[],berat:null,apresiasi:null},catatan:''});
    r=await invoke('submit',{token,evaluations:[stray]},'192.0.2.163');assert.equal(r.status,200,JSON.stringify(r.data));
    assert.deepEqual(r.data.result.accepted,[]);assert.match(r.data.result.rejected[0].errors.join(' '),/criteria\.seragam harus lengkap/);
    const row=await one(db,'SELECT * FROM visit_guest_reports WHERE id=?',komplain.evaluationId);
    assert.deepEqual([row.status,row.jenis,row.kode,row.guide_name,row.wita_date,row.wisatawan_kontak,row.petugas_nama,row.potongan],['menunggu','komplain','komplain-pungutan','Guide Komplain',day,'+31 600 000 000','Petugas Uji',null]);
    assert(!JSON.stringify(await all(db,'SELECT * FROM guide_form_submissions')).match(/membentak|Tamu Fiktif|\+31 600/),'log kiriman tanpa isi catatan');
    // Ruang kerja: hanya Pengelola yang memutuskan dan melihat data wisatawan.
    const q=`from=${day.slice(0,7)}-01&to=${day}`,item=async id=>(await route(manager,'visits/guest-reports','GET',{},q)).items.find(i=>i.id===id);
    const seen=await route(leader,'visits/guest-reports','GET',{},q),list=await route(manager,'visits/guest-reports','GET',{},q);
    assert.equal(seen.can_decide,false);assert(seen.items.length===4&&seen.items.every(i=>i.wisatawan===null),'pimpinan tidak melihat data wisatawan');
    assert.deepEqual(list.items.find(i=>i.id===komplain.evaluationId).wisatawan,{nama:'Tamu Fiktif',asal:'Belanda',kontak:'+31 600 000 000'});
    assert.deepEqual([list.can_decide,list.counts.menunggu,list.menunggu_jenis,list.pot_review,list.poin_positif],[true,4,{positif:0,review:3,komplain:1},50,200]);
    await assert.rejects(route(leader,'visits/guest-reports/decide','POST',{id:reviewA.evaluationId,row_version:1,action:'setujui'}),e=>e instanceof api.AppError&&e.status===403);
    // Isian manual staff di portal (14 Desember 2026): hanya Pengelola, dan masuk sebagai menunggu.
    await assert.rejects(route(leader,'visits/guest-reports','POST',{jenis:'positif',kode:'positif-ramah',guideId:'G-030',pos:1,tanggal:day,keterangan:'Uji izin.'}),e=>e instanceof api.AppError&&e.status===403);
    await assert.rejects(route(manager,'visits/guest-reports','POST',{jenis:'positif',kode:'kurang-ramah',guideId:'G-030',pos:1,tanggal:day,keterangan:'Jenis keliru.'}),e=>e instanceof api.AppError&&e.status===422);
    const pujian=await route(manager,'visits/guest-reports','POST',{jenis:'positif',kode:'positif-ramah',guideId:'G-030',pos:1,tanggal:day,keterangan:'Wisatawan memuji lewat kartu QR Pos 1.'});
    assert.deepEqual([pujian.jenis,pujian.sumber,pujian.status,pujian.tambahan],['positif','portal','menunggu',null]);
    // Besar dampak diambil dari Aturan Nilai, bukan dari kiriman layar, lalu dibekukan di catatan.
    let a=await item(reviewA.evaluationId);
    a=await route(manager,'visits/guest-reports/decide','POST',{id:a.id,row_version:a.row_version,action:'setujui',potongan:30});
    assert.deepEqual([a.status,a.potongan,a.diputuskanOleh],['disetujui',50,'kunjungan'],'angka dari layar diabaikan');
    const b=await item(reviewB.evaluationId);await route(manager,'visits/guest-reports/decide','POST',{id:b.id,row_version:b.row_version,action:'setujui'});
    const pujianDisetujui=await route(manager,'visits/guest-reports/decide','POST',{id:pujian.id,row_version:pujian.row_version,action:'setujui'});
    assert.deepEqual([pujianDisetujui.status,pujianDisetujui.tambahan,pujianDisetujui.potongan],['disetujui',200,null]);
    let k=await item(komplain.evaluationId);
    await assert.rejects(route(manager,'visits/guest-reports/decide','POST',{id:k.id,row_version:k.row_version,action:'setujui'}),e=>e instanceof api.AppError&&e.status===422&&/klarifikasi/.test(e.message));
    k=await route(manager,'visits/guest-reports/decide','POST',{id:k.id,row_version:k.row_version,action:'setujui',klarifikasi:'Guide mengakui meminta uang parkir.'});assert.equal(k.status,'disetujui');
    let c=await item(reviewC.evaluationId);
    c=await route(manager,'visits/guest-reports/decide','POST',{id:c.id,row_version:c.row_version,action:'pindah',jenis:'komplain',kode:'komplain-menelantarkan'});assert.deepEqual([c.jenis,c.jenisAwal,c.kode,c.status],['komplain','review','komplain-menelantarkan','menunggu']);
    await assert.rejects(route(manager,'visits/guest-reports/decide','POST',{id:c.id,row_version:c.row_version,action:'tolak'}),e=>e instanceof api.AppError&&e.status===422);
    c=await route(manager,'visits/guest-reports/decide','POST',{id:c.id,row_version:c.row_version,action:'tolak',catatan:'Tamu salah orang.'});assert.equal(c.status,'ditolak');
    await assert.rejects(route(manager,'visits/guest-reports/decide','POST',{id:c.id,row_version:c.row_version-1,action:'buka'}),e=>e instanceof api.AppError&&e.status===409);
    assert.equal((await one(db,"SELECT count(*)::int n FROM audit_events WHERE object_type='visit_guest_reports' AND action='DECIDE'")).n,6);
    assert.equal((await one(db,"SELECT count(*)::int n FROM audit_events WHERE object_type='visit_guest_reports' AND action='CREATE'")).n,1,'isian manual staff diaudit');
    // Nilai akhir bulan itu: 100 + 200 − 50 − 50 → 200. Komplain hanya menghapus perolehan pada
    // minggu tanggal kejadian; guide tetap diperingkat (perubahan 14 Desember 2026).
    const overview=await route(leader,'visits/overview','GET',{},q),g30=overview.perGuide.find(g=>g.guideId==='G-030'),g31=overview.perGuide.find(g=>g.guideId==='G-031');
    assert.deepEqual([g30.nilai,g30.positif,g30.poinPositif,g30.review,g30.potonganReview,g30.nilaiAkhir,g30.gugur],[100,1,200,2,100,200,false]);
    // Status 'kurang' hanya karena pengantarannya baru satu; yang penting gugur=false — komplain
    // tidak lagi menghapus nilai sebulan dan tidak lagi mengeluarkan guide dari peringkat.
    assert.deepEqual([g31.nilai,g31.komplain,g31.nilaiDasar,g31.nilaiAkhir,g31.gugur,g31.hariDihapus,g31.status,g31.sebab],[100,1,0,0,false,1,'kurang',undefined]);
    assert.match(g31.alasan,/Belum cukup data/);
    assert.deepEqual(overview.ringkasan.laporan,{positif:{disetujui:1,menunggu:0,tambahan:200},review:{disetujui:2,menunggu:0,potongan:100},komplain:{disetujui:1,menunggu:0}});
    // Batasan basis data menjaga keputusan, juga lewat SQL langsung.
    await assert.rejects(pg.query('UPDATE portal.visit_guest_reports SET potongan=NULL WHERE id=$1',[reviewA.evaluationId]),'review disetujui wajib berpotongan');
    await assert.rejects(pg.query("UPDATE portal.visit_guest_reports SET klarifikasi='' WHERE id=$1",[komplain.evaluationId]),'komplain disetujui wajib berklarifikasi');
    await assert.rejects(pg.query('UPDATE portal.visit_guest_reports SET tambahan=NULL WHERE id=$1',[pujian.id]),'review positif disetujui wajib berpoin');
    // Besar dampak review: hanya Pengelola, bilangan bulat dalam batas, diaudit.
    const settings=await one(db,'SELECT row_version FROM visit_form_settings WHERE id=1');
    await assert.rejects(route(leader,'visits/scoring/reports','POST',{pot_review:12,row_version:settings.row_version}),e=>e instanceof api.AppError&&e.status===403);
    await assert.rejects(route(manager,'visits/scoring/reports','POST',{pot_review:101,row_version:settings.row_version}),e=>e instanceof api.AppError&&e.status===422);
    await assert.rejects(route(manager,'visits/scoring/reports','POST',{poin_positif:1001,row_version:settings.row_version}),e=>e instanceof api.AppError&&e.status===422);
    const saved=await route(manager,'visits/scoring/reports','POST',{pot_review:12,poin_positif:300,row_version:settings.row_version});
    assert.deepEqual([saved.pot_review,saved.poin_positif],[12,300]);
    assert.equal((await route(manager,'visits/guest-reports','GET',{},q)).pot_review,12);
    assert.equal((await one(db,'SELECT tambahan FROM visit_guest_reports WHERE id=?',pujian.id)).tambahan,200,'keputusan lama dibekukan');
    // Migrasi TERBARU bisa dijalankan ulang di atas data yang sudah ada. Migrasi dijalankan
    // berurutan, jadi yang lebih lama tidak pernah diulang di atas yang lebih baru: menjalankan
    // 20261123100000 lagi sesudah ini justru gagal, karena CHECK jenis-nya belum mengenal
    // 'positif' yang sudah terisi.
    await pg.exec(pgliteSql(readFileSync(new URL('20261214100000_visit_review_positif.sql',directory),'utf8')));
    assert.equal((await one(db,"SELECT count(*)::int n FROM visit_finding_types WHERE jenis IN('positif','review','komplain')")).n,15);
    // 5 catatan: 3 review negatif + 1 komplain dari HP pos, ditambah 1 review positif dari portal.
    assert.deepEqual([(await one(db,'SELECT count(*)::int n FROM visit_guest_reports')).n,(await one(db,'SELECT pot_review FROM visit_form_settings WHERE id=1')).pot_review],[5,12]);
    assert.equal((await one(db,"SELECT etika_min FROM visit_score_rules WHERE berlaku_mulai='2027-01'")).etika_min,-50,'aturan Januari 2027 tidak tertimpa saat migrasi diulang');
  });
  await check('patched gateway runs sheet sync and connection check outside the request transaction and without the global lock',async()=>{
    const identity={},storage={};
    const authorize=user=>async database=>{assert(inTx);return one(database,'SELECT * FROM users WHERE id=?',user.id);};
    await assert.rejects(api.visitsSheetRequest(client,identity,storage,{path:'visits/sheet/sync',method:'POST',body:{},query:''},env,authorize(leader)),e=>e instanceof api.AppError&&e.status===403);
    await assert.rejects(api.visitsSheetRequest(client,identity,storage,{path:'visits/sheet/check',method:'POST',body:{},query:''},env,authorize(itAdmin)),e=>e instanceof api.AppError&&e.status===403);
    statements.length=0;
    const checked=await api.visitsSheetRequest(client,identity,storage,{path:'visits/sheet/check',method:'POST',body:{},query:''},env,authorize(manager));
    assert.equal(checked.ok,true,JSON.stringify(checked.steps));
    await atomic(()=>ingestGuideEvaluations(db,{id:link.link.id,pos:1},[{...evaluation({guideId:'G-003'}),criteria:{uniform:1,idCard:true,etika:0}}].map(i=>({...i,catatan:''}))));
    const synced=await api.visitsSheetRequest(client,identity,storage,{path:'visits/sheet/sync',method:'POST',body:{},query:''},env,authorize(manager));
    assert.equal(synced.ok,true,synced.error);assert.equal(synced.written,1);
    assert(!statements.some(s=>s.includes(globalLock)),'penyalinan tidak memakai kunci global portal');
  });
  await check('retention on PostgreSQL: rescans moved rows, folds verified days into daily and monthly totals, keeps figures identical',async()=>{
    const pos1={id:link.link.id,pos:1},oldNow=Date.now()-50*DAY,oldDay=witaDate(oldNow-DAY),base=Date.parse(`${oldDay}T08:00:00+08:00`);
    const items=[0,1,2,3].map(i=>({evaluationId:randomUUID(),guideId:i%2?'G-003':'G-001',guideName:'x',pos:1,timestamp:new Date(base+i*20*60000).toISOString(),criteria:{uniform:i?1:2,idCard:i!==1,etika:i-1},catatan:''}));
    // Satu penilaian cara baru: cacah temuannya ikut dilipat ke rekap harian.
    items.push({evaluationId:randomUUID(),guideId:'G-003',guideName:'x',pos:1,timestamp:new Date(base+5*20*60000).toISOString(),criteria:{idCard:true,seragam:'tidak',teguran:['antrean','merokok-hp'],berat:null,apresiasi:'menolong'},catatan:'Membantu wisatawan.'});
    const result=await atomic(()=>ingestGuideEvaluations(db,pos1,items,oldNow));assert.equal(result.accepted.length,5);
    // Laporan yang ditulis Edge lama setelah migrasi belum punya identitas kejadian.
    await pg.query('UPDATE portal.visit_flags SET event_id=NULL WHERE evaluation_id=$1',[items.at(-1).evaluationId]);
    // Angka per petugas hanya dari rincian 6 minggu (rekap harian sengaja tanpa identitas petugas).
    const today=witaDate(Date.now()),from=`${oldDay.slice(0,7)}-01`,figures=o=>JSON.stringify({...o,diperbarui:null,periode:null,perPetugas:null});
    const before=await atomic(()=>visitOverview(db,from,today)),beforeDay=await atomic(()=>visitOverview(db,oldDay,oldDay));
    // Laporan mingguan dan bulanan yang memuat hari yang akan dilipat, lewat gateway.
    const reports=[`jenis=minggu&tanggal=${oldDay}`,`jenis=bulan&bulan=${oldDay.slice(0,7)}`],reportsBefore=[];
    for(const q of reports)reportsBefore.push(figures(await route(leader,'visits/report','GET',{},q)));
    let r=await runVisitSheetSync({runTx,env,trigger:'manual',retention:'skip'});assert.equal(r.ok,true,r.error);
    // Pengguna mengurutkan tab lama: posisi dibaca ulang (UPDATE … FROM VALUES) sebelum verifikasi.
    google.sortTab(oldDay.slice(0,7),4);
    // Retensi sudah berjalan hari ini lewat penyalinan sebelumnya, jadi dipaksa di sini.
    statements.length=0;
    r=await runVisitSheetSync({runTx,env,trigger:'manual',retention:'force'});assert.equal(r.ok,true,r.error);
    if(r.retention_blocked)r=await runVisitSheetSync({runTx,env,trigger:'manual',retention:'force'});
    assert(statements.some(s=>s.includes("hashtextextended('portal.visits.guide_evaluations',0)")),'pelipatan diserialkan dengan penerimaan dan migrasi');
    if(r.retention_blocked)r=await runVisitSheetSync({runTx,env,trigger:'manual',retention:'force'});
    assert.equal(r.retention_blocked,false);assert(r.status.folded_through>=oldDay);
    assert.equal((await one(db,'SELECT count(*)::int n FROM visit_evaluations WHERE wita_date<=?',r.status.folded_through)).n,0);
    assert.equal((await one(db,"SELECT antar FROM visit_monthly_totals WHERE month=? AND guide_id='*' AND pos=0",oldDay.slice(0,7))).antar,5);
    assert.equal(figures(await atomic(()=>visitOverview(db,from,today))),figures(before));
    assert.equal((await one(db,"SELECT sum(antar)::int n FROM visit_daily_totals WHERE sumber='portal' AND day=?",oldDay)).n,5,'rekap harian ikut terisi');
    assert.deepEqual({...await one(db,"SELECT sum(n_id)::int n_id,sum(n_tidak)::int n_tidak,sum(n_teguran)::int n_teguran FROM visit_daily_totals WHERE sumber='portal' AND day=?",oldDay)},{n_id:1,n_tidak:1,n_teguran:2+1},'cacah temuan ikut dilipat (Etika −1 dengan seragam sesuai = 1 teguran)');
    assert.equal(figures(await atomic(()=>visitOverview(db,oldDay,oldDay))),figures(beforeDay),'satu hari yang sudah dilipat tetap bisa dihitung');
    for(const [i,q] of reports.entries())assert.equal(figures(await route(leader,'visits/report','GET',{},q)),reportsBefore[i],`laporan ${q} sama sebelum dan sesudah pelipatan`);
    assert.equal(google.rows(oldDay.slice(0,7)).filter(x=>x.length).length,5,'spreadsheet tetap memuat rinciannya');
    assert.equal((await one(db,'SELECT event_id FROM visit_flags WHERE evaluation_id=?',items.at(-1).evaluationId)).event_id,items.at(-1).evaluationId,'retensi mengisi identitas laporan lama sebelum menghapus rincian');
  });
  await check('NilaiGuide history import on PostgreSQL through the patched gateway: preview, resent part, finish, once only, cancel',async()=>{
    const wita=(day,hour)=>new Date(`${day}T${hour}:00+08:00`).toISOString();
    const rows=[[2,randomUUID(),wita('2026-03-02','09:00'),1,'G-001',2,1,3,'aktif'],[3,randomUUID(),wita('2026-03-02','10:00'),3,'G-003','TRUE',true,-2,'aktif'],[4,randomUUID(),wita('2026-03-03','09:00'),2,'G-001',1,1,1,'aktif'],[5,randomUUID(),wita('2026-03-03','11:00'),1,'G-001',1,1,1,'diganti']];
    const second=[[6,randomUUID(),wita('2026-04-01','08:00'),1,'G-003',-1,0,0,'aktif']];
    const file={name:'Basis Data 2026.xlsx',sha256:'c'.repeat(64),rows_total:5,parts_total:2};
    await assert.rejects(route(leader,'visits/history/import','POST',{mode:'preview',file,part:0,rows}),e=>e instanceof api.AppError&&e.status===403);
    const p=await route(manager,'visits/history/import','POST',{mode:'preview',file,part:0,rows});
    assert.deepEqual([p.counts.MASUK,p.counts.POS2,p.counts.DIGANTI],[2,1,1]);
    assert.equal((await one(db,'SELECT count(*)::int n FROM visit_history_import')).n,0,'pratinjau tidak menyimpan');
    const first=await route(manager,'visits/history/import','POST',{mode:'apply',file,part:0,rows});const id=first.import.id;
    assert.equal((await route(manager,'visits/history/import','POST',{mode:'apply',file,part:0,rows,import_id:id})).ulang,true);
    await assert.rejects(route(manager,'visits/history/finish','POST',{import_id:id}),e=>e instanceof api.AppError&&e.status===409);
    await route(manager,'visits/history/import','POST',{mode:'apply',file,part:1,rows:second,import_id:id});
    const done=await route(manager,'visits/history/finish','POST',{import_id:id});assert.equal(done.import.status,'aktif');
    const march=await route(leader,'visits/overview','GET',{},'from=2026-03-01&to=2026-03-31');assert.equal(march.ringkasan.pengantaran,2);assert.equal(march.ringkasan.hariDinilai,1);
    await assert.rejects(route(manager,'visits/history/import','POST',{mode:'apply',file,part:0,rows}),e=>e instanceof api.AppError&&e.status===409,'hanya sekali');
    // Batasan UNIQUE: dua migrasi terbuka tidak mungkin, bahkan lewat SQL langsung.
    await assert.rejects(pg.query("INSERT INTO portal.visit_history_import(id,status,terbuka,file_name,file_sha256,rows_total,parts_total,created_at) VALUES($1,'menyusun',1,'x',$2,1,1,'2026-01-01T00:00:00.000Z')",[randomUUID(),'d'.repeat(64)]));
    const status=await route(leader,'visits/history');assert.equal(status.current.ringkasan.counts.MASUK,3);assert.equal(status.can_manage,false);
    const cancelled=await route(manager,'visits/history/cancel','POST',{import_id:id});assert.equal(cancelled.import.status,'dibatalkan');
    assert.equal((await route(leader,'visits/overview','GET',{},'from=2026-03-01&to=2026-04-30')).ringkasan.pengantaran,0);
    assert.equal((await one(db,"SELECT count(*)::int n FROM visit_daily_totals WHERE sumber='nilaiguide'")).n,0);
    assert.equal((await one(db,"SELECT count(*)::int n FROM audit_events WHERE object_type='visit_history_import' AND action IN('IMPORT_START','IMPORT','IMPORT_CANCEL')")).n,3);
  });

  await check('daily-totals migration refuses to run once monthly totals exist, so no folded month silently loses its figures',async()=>{
    const fresh=new PGlite();
    try{
      await fresh.exec(bootstrapSql);
      const names=readdirSync(directory).filter(n=>n.endsWith('.sql')).sort(),last=names.indexOf('20261104120000_visit_daily_totals_history.sql');
      assert(last>0,'migrasi rekap harian ada');
      for(const name of names.slice(0,last))await fresh.exec(pgliteSql(readFileSync(new URL(name,directory),'utf8')));
      await fresh.exec("INSERT INTO portal.visit_monthly_totals(month,guide_id,pos,antar,uniform,uniform_patuh,id_card,review,etika,hari,updated_at) VALUES('2026-11','*',0,1,1,1,1,0,1,1,'2026-12-20T00:00:00.000Z')");
      await assert.rejects(fresh.exec(pgliteSql(readFileSync(new URL(names[last],directory),'utf8'))),e=>/visit_monthly_totals sudah terisi/.test(e.message));
      await fresh.exec('ROLLBACK');
      assert.equal((await fresh.query("SELECT to_regclass('portal.visit_daily_totals') AS t")).rows[0].t,null,'tidak ada yang dibuat');
    }finally{await fresh.close();}
  });
  await check('scoring migration backfills findings of existing daily totals and keeps every new table locked down',async()=>{
    const fresh=new PGlite();
    try{
      await fresh.exec(bootstrapSql);
      const names=readdirSync(directory).filter(n=>n.endsWith('.sql')).sort(),at=names.indexOf('20261113100000_visit_objective_scoring.sql');
      assert(at>names.indexOf('20261104120000_visit_daily_totals_history.sql'),'berurutan sesudah rekap harian');
      for(const name of names.slice(0,at))await fresh.exec(pgliteSql(readFileSync(new URL(name,directory),'utf8')));
      await fresh.exec("INSERT INTO portal.visit_guides(id,seq,name,kategori,regu,created_at,updated_at,row_version) VALUES('G-001',1,'Guide Fiktif','Asing','A1','x','x',1)");
      await fresh.exec("INSERT INTO portal.visit_daily_totals(day,guide_id,pos,sumber,antar,uniform,uniform_patuh,id_card,review,etika,updated_at) VALUES('2026-03-02','G-001',1,'nilaiguide',3,1,1,2,0,-1,'x')");
      await fresh.exec(pgliteSql(readFileSync(new URL(names[at],directory),'utf8')));
      assert.deepEqual({...(await fresh.query("SELECT n_id,n_kurang,n_tidak,n_teguran FROM portal.visit_daily_totals")).rows[0]},{n_id:1,n_kurang:0,n_tidak:2,n_teguran:0});
      assert.equal((await fresh.query('SELECT count(*)::int n FROM portal.visit_finding_types')).rows[0].n,13);
      assert.deepEqual({...(await fresh.query('SELECT pot_id,pot_kurang,pot_tidak,pot_teguran,ambang,minimal FROM portal.visit_score_rules')).rows[0]},{pot_id:20,pot_kurang:10,pot_tidak:20,pot_teguran:20,ambang:95,minimal:10});
      await assert.rejects(fresh.query("INSERT INTO portal.visit_score_rules(berlaku_mulai,pot_id,pot_kurang,pot_tidak,pot_teguran,ambang,minimal,created_at) VALUES('2027-01',40,10,40,20,95,10,'x')"),'potongan terbesar > 100 ditolak');
    }finally{await fresh.close();}
  });
  await check('Etika migration widens only the etika CHECK to −10…+10, keeps existing rows, and can run again',async()=>{
    const fresh=new PGlite();
    try{
      await fresh.exec(bootstrapSql);
      const names=readdirSync(directory).filter(n=>n.endsWith('.sql')).sort(),at=names.indexOf('20261117090000_visit_etika_range.sql');
      assert(at>names.indexOf('20261113100000_visit_objective_scoring.sql'),'berurutan sesudah cara penilaian 100 − potongan');
      for(const name of names.slice(0,at))await fresh.exec(pgliteSql(readFileSync(new URL(name,directory),'utf8')));
      await fresh.exec("INSERT INTO portal.visit_guides(id,seq,name,kategori,regu,created_at,updated_at,row_version) VALUES('G-001',1,'Guide Uji','Asing','A1','x','x',1)");
      const id=randomUUID(),setEtika=v=>fresh.query('UPDATE portal.visit_evaluations SET etika=$1 WHERE id=$2',[v,id]);
      await fresh.query("INSERT INTO portal.visit_evaluations(id,pos,guide_id,guide_name,uniform,id_card,review,etika,catatan,evaluated_at,wita_date,received_at,status) VALUES($1,1,'G-001','Guide Uji',1,1,0,-5,'x','2026-11-11T01:00:00.000Z','2026-11-11','2026-11-11T01:00:00.000Z','aktif')",[id]);
      await assert.rejects(setEtika(6),'batas lama −5..+5 masih berlaku sebelum migrasi');
      const checkCount=async()=>(await fresh.query("SELECT count(*)::int n FROM pg_constraint WHERE conrelid='portal.visit_evaluations'::regclass AND contype='c'")).rows[0].n,before=await checkCount();
      const migration=pgliteSql(readFileSync(new URL(names[at],directory),'utf8'));
      await fresh.exec(migration);
      assert.equal((await fresh.query('SELECT etika FROM portal.visit_evaluations WHERE id=$1',[id])).rows[0].etika,-5,'baris lama tetap');
      for(const v of [10,-10])await setEtika(v);
      for(const v of [11,-11])await assert.rejects(setEtika(v));
      await fresh.exec(migration);
      const etikaChecks=(await fresh.query("SELECT con.conname FROM pg_constraint con JOIN pg_attribute att ON att.attrelid=con.conrelid AND att.attname='etika' WHERE con.conrelid='portal.visit_evaluations'::regclass AND con.contype='c' AND att.attnum=ANY(con.conkey)")).rows.map(r=>r.conname);
      assert.deepEqual(etikaChecks,['visit_evaluations_etika_range'],'satu batas etika setelah dijalankan ulang');
      await assert.rejects(setEtika(11));
      // CHECK gabungan kolom lain (bentuk cara lama/baru) tidak ikut terhapus.
      await assert.rejects(fresh.query("UPDATE portal.visit_evaluations SET seragam='lengkap' WHERE id=$1",[id]));
      assert.equal(await checkCount(),before,'hanya batas etika yang diganti');
    }finally{await fresh.close();}
  });

  await check('packaged Edge corrections count one verified event; NULL legacy identities and decision reasons survive retention',async()=>{
    await route(manager,'visits/guides/import','POST',{rows:[{guideId:'G-020',guideName:'Guide Koreksi',kategori:'Asing',regu:'A1',aktif:true}],apply:true});
    const token=(await one(db,"SELECT share_token FROM guide_form_links WHERE pos=1 AND is_active=1")).share_token;
    const stamp=new Date(Date.now()-2*DAY).toISOString(),day=witaDate(Date.parse(stamp)),versions=[];
    const savedRefresh=env.GOOGLE_DRIVE_REFRESH_TOKEN;env.GOOGLE_DRIVE_REFRESH_TOKEN='';
    try{
      for(let i=0;i<3;i++){
        const item=evaluation({guideId:'G-020',timestamp:stamp,criteria:{idCard:true,seragam:'lengkap',teguran:[],berat:'kasar',apresiasi:'menolong'},catatan:'Laporan dengan saksi di tangga.',...(i?{koreksiDari:versions.at(-1)}:{})});
        const receipt=await invoke('submit',{token,evaluations:[item]},'192.0.2.180');assert.equal(receipt.status,200,JSON.stringify(receipt.data));
        assert.deepEqual(receipt.data.result.rejected,[]);assert.equal(receipt.data.result.accepted.length,1);versions.push(item.evaluationId);
        await Promise.all(background.splice(0));
        for(const flag of await all(db,'SELECT * FROM visit_flags WHERE evaluation_id=?',item.evaluationId))
          await route(manager,'visits/flags/decide','POST',{id:flag.id,row_version:flag.row_version,action:'setujui',catatan:'Dikonfirmasi saksi.'});
      }
    }finally{env.GOOGLE_DRIVE_REFRESH_TOKEN=savedRefresh;}
    const q=`from=${day}&to=${day}`,guide=async()=>(await route(leader,'visits/overview','GET',{},q)).perGuide.find(g=>g.guideId==='G-020');
    assert.deepEqual([(await guide()).antar,(await guide()).apresiasi,(await guide()).berat],[1,1,1]);
    assert.equal((await one(db,"SELECT count(*)::int n FROM visit_flags WHERE guide_id='G-020' AND status='disetujui'")).n,6,'setiap keputusan tetap tersimpan');
    assert.deepEqual((await all(db,"SELECT DISTINCT event_id FROM visit_flags WHERE guide_id='G-020'")).map(f=>f.event_id),[versions[0]]);
    await pg.query("UPDATE portal.visit_flags SET event_id=NULL WHERE guide_id='G-020'");
    assert.deepEqual([(await guide()).apresiasi,(await guide()).berat],[1,1],'gateway menelusuri identitas lama yang masih NULL');
    const heavy=await one(db,"SELECT * FROM visit_flags WHERE evaluation_id=? AND jenis='berat'",versions[0]);
    await route(manager,'visits/flags/decide','POST',{id:heavy.id,row_version:heavy.row_version,action:'buka',catatan:'Memeriksa ulang saksi.'});
    const reopened=await one(db,'SELECT * FROM visit_flags WHERE id=?',heavy.id),reason='Saksi membuktikan identitas pelaku berbeda.';
    await route(manager,'visits/flags/decide','POST',{id:heavy.id,row_version:reopened.row_version,action:'tolak',catatan:reason});
    const rejected=await one(db,'SELECT * FROM visit_flags WHERE id=?',heavy.id);
    await route(manager,'visits/flags/decide','POST',{id:heavy.id,row_version:rejected.row_version,action:'buka'});
    const events=await all(db,"SELECT change_summary,reason FROM audit_events WHERE object_type='visit_flags' AND object_key=? AND action='DECIDE'",heavy.id);
    const reopen=events.map(e=>JSON.parse(e.change_summary)).find(e=>e.tindakan==='buka'&&e.sebelum?.status==='ditolak');
    assert(reopen);assert.deepEqual([reopen.sebelum.catatan,reopen.sebelum.diputuskan_oleh,reopen.sebelum.diputuskan_pada],[reason,manager.id,rejected.decided_at]);
    assert.deepEqual([reopen.sesudah.status,reopen.sesudah.diputuskan_oleh,reopen.sesudah.diputuskan_pada],['menunggu',null,null]);
    assert(events.some(e=>e.reason===reason),'alasan lama tersimpan dalam audit append-only');
    assert.equal(await atomic(()=>resolveFlagEvents(db,day)),6);assert.equal(await atomic(()=>resolveFlagEvents(db,day)),0);
    const before=await route(leader,'visits/overview','GET',{},q);
    await pg.query("DELETE FROM portal.visit_evaluations WHERE guide_id='G-020'");
    const after=await route(leader,'visits/overview','GET',{},q);
    assert.deepEqual(after.ringkasan.berat,before.ringkasan.berat);assert.deepEqual(after.ringkasan.apresiasi,before.ringkasan.apresiasi);
  });

  await check('packaged Edge holds staged-import clashes, rejects active clashes, and accepts the queue after cancellation',async()=>{
    await route(manager,'visits/guides/import','POST',{rows:[{guideId:'G-021',guideName:'Guide Migrasi',kategori:'Asing',regu:'A1',aktif:true}],apply:true});
    const token=(await one(db,"SELECT share_token FROM guide_form_links WHERE pos=1 AND is_active=1")).share_token;
    const ms=Date.now()-3*DAY,stamp=new Date(ms).toISOString(),day=witaDate(ms),historyId=randomUUID();
    const rows=[[2,historyId,stamp,1,'G-021',1,1,0,'aktif']],file={name:'Riwayat Uji.csv',sha256:'f'.repeat(64),rows_total:1,parts_total:1};
    const mutate=async(path,body)=>{
      statements.length=0;const result=await route(manager,path,'POST',body);
      assert(statements.some(s=>s.includes("hashtextextended('portal.visits.guide_evaluations',0)")),`${path} diserialkan dengan penerimaan HP`);return result;
    };
    statements.length=0;
    assert.equal((await route(manager,'visits/history/import','POST',{mode:'preview',file,part:0,rows})).counts.MASUK,1);
    assert(!statements.some(s=>s.includes("hashtextextended('portal.visits.guide_evaluations',0)")),'pratinjau tidak mengambil kunci tulis');
    const apply=()=>mutate('visits/history/import',{mode:'apply',file,part:0,rows});
    let id=(await apply()).import.id;
    assert.deepEqual({...await one(db,'SELECT guide_id,pos,evaluated_at FROM visit_history_ids WHERE id=?',historyId)},{guide_id:'G-021',pos:1,evaluated_at:stamp});
    const offline=evaluation({guideId:'G-021',timestamp:new Date(ms-10*60000).toISOString()});
    let receipt=await invoke('submit',{token,evaluations:[offline]},'192.0.2.181');assert.equal(receipt.status,503);assert.match(receipt.data.error,/sedang disusun/);
    assert.equal((await one(db,'SELECT count(*)::int n FROM visit_evaluations WHERE id=?',offline.evaluationId)).n,0);
    await mutate('visits/history/finish',{import_id:id});
    receipt=await invoke('submit',{token,evaluations:[offline]},'192.0.2.181');assert.equal(receipt.status,200);assert.equal(receipt.data.result.accepted.length,0);assert.match(receipt.data.result.rejected[0].errors[0],/riwayat NilaiGuide/);
    const direct=await atomic(()=>ingestGuideEvaluations(db,{id:link.link.id,pos:1},[{...offline,catatan:''}]));assert.equal(direct.rejected[0].reason,'JEDA');
    assert.equal((await route(leader,'visits/overview','GET',{},`from=${day}&to=${day}`)).perGuide.find(g=>g.guideId==='G-021').antar,1);
    await mutate('visits/history/cancel',{import_id:id});id=(await apply()).import.id;
    receipt=await invoke('submit',{token,evaluations:[offline]},'192.0.2.181');assert.equal(receipt.status,503);
    await mutate('visits/history/cancel',{import_id:id});
    const savedRefresh=env.GOOGLE_DRIVE_REFRESH_TOKEN;env.GOOGLE_DRIVE_REFRESH_TOKEN='';
    try{receipt=await invoke('submit',{token,evaluations:[offline]},'192.0.2.181');assert.equal(receipt.status,200);assert.equal(receipt.data.result.accepted[0].evaluationId,offline.evaluationId);await Promise.all(background.splice(0));}
    finally{env.GOOGLE_DRIVE_REFRESH_TOKEN=savedRefresh;}
  });

  await check('gateway refuses folded history ambiguity atomically without creating a staged import',async()=>{
    const day='2026-02-15',stamp=`${day}T01:00:00.000Z`;
    await pg.query("INSERT INTO portal.visit_daily_totals(day,guide_id,pos,sumber,antar,uniform,uniform_patuh,id_card,review,etika,updated_at) VALUES($1,'G-021',1,'portal',1,1,1,1,0,0,$2)",[day,now()]);
    const rows=[[2,randomUUID(),stamp,1,'G-021',1,1,0,'aktif']],file={name:'Lipat Uji.csv',sha256:'e'.repeat(64),rows_total:1,parts_total:1};
    const before=(await one(db,'SELECT count(*)::int n FROM visit_history_import')).n;
    for(const mode of ['preview','apply'])await assert.rejects(route(manager,'visits/history/import','POST',{mode,file,part:0,rows}),e=>e instanceof api.AppError&&e.status===409&&/sudah dilipat/.test(e.message));
    assert.equal((await one(db,'SELECT count(*)::int n FROM visit_history_import')).n,before);assert.equal((await one(db,'SELECT count(*)::int n FROM visit_history_ids')).n,0);
    assert.equal((await route(manager,'visits/history/import','POST',{mode:'preview',file,part:0,rows:rows.map(r=>r.map((v,i)=>i===3?3:v))})).counts.MASUK,1,'pos lain tetap dapat diimpor');
  });

  await check('review migration upgrades pre-review scoring data without losing decisions or imported history',async()=>{
    const fresh=new PGlite();
    try{
      await fresh.exec(bootstrapSql);
      const reviewName='20261113034733_visit_review_integrity.sql';
      for(const name of readdirSync(directory).filter(n=>n.endsWith('.sql')&&n!==reviewName).sort()){
        let sql=readFileSync(new URL(name,directory),'utf8');
        if(name==='20261113100000_visit_objective_scoring.sql')sql=sql.replace(/^\s*event_id TEXT[^\n]*\n/m,'').replace(/^CREATE INDEX visit_flags_event[^\n]*\n/m,'');
        await fresh.exec(pgliteSql(sql));
      }
      await fresh.exec("INSERT INTO portal.visit_guides(id,seq,name,kategori,regu,created_at,updated_at,row_version) VALUES('G-001',1,'Guide Uji','Asing','A1','x','x',1)");
      const original=randomUUID(),corrected=randomUUID(),flagA=randomUUID(),flagB=randomUUID(),history=randomUUID(),historyEvaluation=randomUUID();
      for(const [id,parent,status,replaced] of [[original,null,'diganti',corrected],[corrected,original,'aktif',null]])
        await fresh.query("INSERT INTO portal.visit_evaluations(id,pos,guide_id,guide_name,uniform,id_card,review,etika,catatan,evaluated_at,wita_date,received_at,koreksi_dari,status,replaced_by) VALUES($1,1,'G-001','Guide Uji',1,1,0,0,'x','2026-11-11T01:00:00.000Z','2026-11-11','2026-11-11T01:00:00.000Z',$2,$3,$4)",[id,parent,status,replaced]);
      for(const [id,evaluation] of [[flagA,original],[flagB,corrected]])
        await fresh.query("INSERT INTO portal.visit_flags(id,evaluation_id,jenis,kode,guide_id,guide_name,pos,wita_date,evaluated_at,catatan,status,keputusan_catatan,decided_at,created_at,updated_at,row_version) VALUES($1,$2,'apresiasi','menolong','G-001','Guide Uji',1,'2026-11-11','2026-11-11T01:00:00.000Z','Membantu wisatawan','disetujui','Saksi membenarkan','2026-11-11T02:00:00.000Z','x','x',2)",[id,evaluation]);
      await fresh.query("INSERT INTO portal.visit_history_import(id,status,terbuka,file_name,file_sha256,rows_total,parts_total,parts_done,ringkasan,created_at) VALUES($1,'aktif',1,'Riwayat.xlsx',$2,1,1,'[0]','{}','x')",[history,'a'.repeat(64)]);
      await fresh.query('INSERT INTO portal.visit_history_ids(id,import_id) VALUES($1,$2)',[historyEvaluation,history]);
      await fresh.exec(pgliteSql(readFileSync(new URL(reviewName,directory),'utf8')));
      const flags=(await fresh.query('SELECT event_id,status,keputusan_catatan,row_version FROM portal.visit_flags ORDER BY id')).rows;
      assert.equal(flags.length,2);assert(flags.every(f=>f.event_id===original&&f.status==='disetujui'&&f.keputusan_catatan==='Saksi membenarkan'&&f.row_version===2));
      assert.deepEqual({...((await fresh.query('SELECT id,import_id,guide_id,pos,evaluated_at FROM portal.visit_history_ids')).rows[0])},{id:historyEvaluation,import_id:history,guide_id:null,pos:null,evaluated_at:null});
      assert.equal((await fresh.query("SELECT count(*)::int n FROM pg_indexes WHERE schemaname='portal' AND indexname IN('visit_flags_event','visit_history_ids_match')")).rows[0].n,2);
      await assert.rejects(fresh.query('UPDATE portal.visit_flags SET event_id=$1 WHERE id=$2',['not-a-uuid',flagA]));
    }finally{await fresh.close();}
  });
  console.log(`${checks} visits PostgreSQL checks passed.`);
}finally{globalThis.fetch=realFetch;globalThis.Deno=priorDeno;globalThis.EdgeRuntime=priorRuntime;delete globalThis.__visitsFixture;await pg.close();}
