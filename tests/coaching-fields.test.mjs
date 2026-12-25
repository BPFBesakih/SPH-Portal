import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {openDb,insert,one,all,now} from '../lib/db.mjs';
import {seedPermissions,hashPasswordSync} from '../lib/auth.mjs';
import {hrRoutes} from '../lib/hr.mjs';
import * as rules from '../lib/coaching.mjs';
import * as fields from '../public/coaching-fields.js';
import {createLeaveFixture} from './helpers/leave-fixture.mjs';
import {insert as pgInsert,one as pgOne} from '../supabase/functions/_shared/portal/db.mjs';

// Semua nama dan isian fiktif.
const hash=hashPasswordSync('fixture123'),status=code=>error=>error.status===code;
const body=(employee,coach,extra={})=>({employee_id:employee,coach_employee_id:coach,held_at:'2026-12-20T01:00:00.000Z',topic:'Disiplin',session_type:'INSIDENTAL',coaching_basis:['LAINNYA','MASUKAN_PELANGGAN'],coaching_basis_other:'Laporan rekan kerja',duration_minutes:'45',
  constraints_notes:'Kendala contoh.',guidance_notes:'Arahan contoh.',positive_notes:'Hal baik contoh.',agreement_notes:'Kesepakatan contoh.',target_text:'Target contoh.',due_on:'2026-12-31',next_monitoring_on:'2027-01-15',...extra});
function fixture(t){
  const db=openDb(':memory:');t.after(()=>db.close());seedPermissions(db);
  const unit=insert(db,'org_units',{code:'HR',name:'Unit contoh',is_active:1}),position=insert(db,'positions',{code:'HR',name:'Staf contoh',org_unit_id:unit.id,is_active:1});
  const employees=['Karyawan Contoh','Coach Contoh','Karyawan Lain'].map((full_name,i)=>{const e=insert(db,'employees',{full_name,employee_no:`PRIVATE${i}`,employment_status:'Tetap',joined_on:'2020-01-01',is_active:1});insert(db,'employee_placements',{employee_id:e.id,position_id:position.id,is_primary:1,valid_from:'2020-01-01'});return e.id;});
  const account=(username,employee_id,role,scope_kind)=>{const user=insert(db,'users',{username,password_hash:hash,status:'ACTIVE',employee_id,must_change_password:0,failed_login_count:0,password_changed_at:now()});insert(db,'user_roles',{user_id:user.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',role).id,scope_kind});return user;};
  const call=(user,path='coaching',method='GET',b={})=>hrRoutes({db,user,p:path.split('/'),method,body:b,url:new URL('http://fixture')});
  return {db,unit,employees,call,manager:account('sdm',null,'SDM','ALL'),coachee:account('pegawai',employees[0],'EMPLOYEE','SELF'),outsider:account('lain',employees[2],'EMPLOYEE','SELF')};
}

test('pilihan di halaman sama dengan pilihan yang diterima server',()=>{
  assert.equal(fields.coachingFormVersion,rules.coachingFormVersion);
  assert.deepEqual(fields.sessionTypes.map(x=>x.id),rules.coachingSessionTypes);
  assert.deepEqual(fields.coachingBases.map(x=>x.id),rules.coachingBasisCodes);
});

test('Catat coaching di portal menyimpan enam isian baru dan rencana perbaikan dengan PIC pegawai yang di-coaching',async t=>{
  const f=fixture(t),[employee,coach,other]=f.employees;
  const saved=await f.call(f.manager,'coaching','POST',body(employee,coach,{responsible_employee_id:other}));
  const detail=await f.call(f.coachee,`coaching/${saved.id}`);
  assert.deepEqual(detail.coaching_basis,['MASUKAN_PELANGGAN','LAINNYA']);assert.equal(detail.coaching_basis_other,'Laporan rekan kerja');assert.equal(detail.duration_minutes,45);assert.equal(detail.next_monitoring_on,'2027-01-15');assert.equal(detail.positive_notes,'Hal baik contoh.');assert.equal(detail.form_version,2);
  assert.deepEqual(detail.actions.map(a=>[a.action_text,a.target_text,a.due_on,a.responsible_employee_id,a.status]),[['Kesepakatan contoh.','Target contoh.','2026-12-31',employee,'OPEN']]);
  for(const extra of [{session_type:''},{coaching_basis:[]},{coaching_basis_other:''},{duration_minutes:'-1'},{positive_notes:''},{constraints_notes:''},{agreement_notes:''},{target_text:' '},{due_on:'2026-12-19'},{due_on:''},{next_monitoring_on:'2026-12-19'}])
    await assert.rejects(async()=>f.call(f.manager,'coaching','POST',body(employee,coach,extra)),status(422),JSON.stringify(extra));
  assert.equal(one(f.db,'SELECT count(*) n FROM coaching_sessions').n,1);assert.equal(one(f.db,'SELECT count(*) n FROM coaching_actions').n,1);
  await assert.rejects(async()=>f.call(f.coachee,'coaching','POST',body(employee,coach)),status(403));
});

test('tanggal sesi menjelang tengah malam UTC dihitung sebagai hari WITA berikutnya',async t=>{
  const f=fixture(t),[employee,coach]=f.employees,late={held_at:'2026-12-20T17:00:00.000Z',next_monitoring_on:'2026-12-21'};
  await f.call(f.manager,'coaching','POST',body(employee,coach,{...late,due_on:'2026-12-21'}));
  await assert.rejects(async()=>f.call(f.manager,'coaching','POST',body(employee,coach,{...late,due_on:'2026-12-20'})),status(422));
});

test('tindak lanjut tambahan wajib bertarget dan PIC-nya tetap pegawai yang di-coaching',async t=>{
  const f=fixture(t),[employee,coach,other]=f.employees,session=await f.call(f.manager,'coaching','POST',body(employee,coach)),path=`coaching/${session.id}/actions`;
  const action=await f.call(f.manager,path,'POST',{action_text:'Lapor koordinator',target_text:'Laporan tiap Jumat',due_on:'2027-01-08',responsible_employee_id:other});
  assert.equal(action.responsible_employee_id,employee);assert.equal(action.target_text,'Laporan tiap Jumat');
  for(const extra of [{target_text:''},{due_on:''},{due_on:'2026-12-01'},{action_text:''}])await assert.rejects(async()=>f.call(f.manager,path,'POST',{action_text:'A',target_text:'T',due_on:'2027-01-08',...extra}),status(422));
  await assert.rejects(async()=>f.call(f.manager,path,'POST',{action_text:'A',due_on:'2027-01-08'}),/Muat ulang halaman/);
  const done=await f.call(f.manager,`${path}/${action.id}`,'PATCH',{status:'DONE',progress_notes:'  ',completion_notes:'Selesai',row_version:action.row_version});
  assert.equal(done.status,'DONE');assert.equal(done.progress_notes,null);assert.equal(done.target_text,'Laporan tiap Jumat');
});

test('daftar coaching hanya menyertakan tindak lanjut sesi yang boleh dibaca, dan sesi lama tetap terbuka',async t=>{
  const f=fixture(t),[employee,coach,other]=f.employees;
  await f.call(f.manager,'coaching','POST',body(employee,coach));
  const old=insert(f.db,'coaching_sessions',{employee_id:other,coach_employee_id:coach,org_unit_id:f.unit.id,held_at:'2026-11-01T00:00:00.000Z',topic:'Kinerja',guidance_notes:'Arahan lama'});
  insert(f.db,'coaching_actions',{coaching_session_id:old.id,responsible_employee_id:other,action_text:'RAHASIA SESI LAIN',status:'OPEN',due_on:'2026-11-10'});
  const mine=await f.call(f.coachee);assert.equal(mine.items.length,1);assert.equal(mine.items[0].actions.length,1);assert(!JSON.stringify(mine).includes('RAHASIA'));
  const everything=await f.call(f.manager);assert.equal(everything.form_version,2);assert.equal(everything.items.length,2);
  const legacy=await f.call(f.outsider,`coaching/${old.id}`);assert.deepEqual(legacy.coaching_basis,[]);assert.equal(legacy.session_type,null);
  await assert.rejects(async()=>f.call(f.outsider,`coaching/${mine.items[0].id}`),status(403));
});

test('database SQLite lama mendapat kolom baru tanpa mengubah sesi yang sudah ada',t=>{
  const directory=mkdtempSync(resolve(tmpdir(),'besakih-coaching-')),path=resolve(directory,'lama.sqlite');t.after(()=>rmSync(directory,{recursive:true,force:true}));
  let db=openDb(path);
  try{
    db.exec('PRAGMA foreign_keys=OFF');insert(db,'coaching_sessions',{id:'lama',employee_id:'a',coach_employee_id:'b',org_unit_id:'u',held_at:now(),topic:'Kinerja',guidance_notes:'Arahan lama'});
    for(const column of ['session_type','coaching_basis','coaching_basis_other','duration_minutes','positive_notes','next_monitoring_on'])db.exec(`ALTER TABLE coaching_sessions DROP COLUMN ${column}`);
    db.exec('ALTER TABLE coaching_actions DROP COLUMN target_text');
  }finally{db.close();}
  db=openDb(path);
  try{const row=one(db,"SELECT * FROM coaching_sessions WHERE id='lama'");assert.equal(row.guidance_notes,'Arahan lama');assert.equal(row.session_type,null);assert(all(db,'PRAGMA table_info(coaching_actions)').some(c=>c.name==='target_text'));}finally{db.close();}
});

test('paket portal-api yang akan di-deploy melayani coaching di PostgreSQL',async()=>{
  const gateway=readFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),'utf8')
    .replace(/import \{ withSupabase \} from "npm:[^"]+";/,'const withSupabase=(_options,handler)=>handler;')
    .replace(/import postgres from "npm:[^"]+";/,'const postgres=()=>{throw new Error("no remote database")};');
  const {routeOperation}=await import('data:text/javascript;base64,'+Buffer.from(gateway+'\nexport {routeOperation};').toString('base64'));
  const {pg,db,atomic,actors}=await createLeaveFixture();
  try{
    const role=async(user,code,scope_kind)=>pgInsert(db,'user_roles',{user_id:user.id,role_id:(await pgOne(db,'SELECT id FROM roles WHERE code=?',code)).id,scope_kind});
    await role(actors.boss,'SDM','ALL');await role(actors.employee,'EMPLOYEE','SELF');await role(actors.peer,'EMPLOYEE','SELF');
    const old=await pgInsert(db,'coaching_sessions',{employee_id:'employee-peer',coach_employee_id:'employee-boss',org_unit_id:'test-unit',held_at:now(),topic:'Kinerja',guidance_notes:'Arahan lama'});
    const call=(user,path,method='GET',b={})=>atomic(tx=>routeOperation({db:tx,user,path,method,body:b}));
    const saved=await call(actors.boss,'coaching','POST',body('employee-employee','employee-boss',{responsible_employee_id:'employee-peer'}));
    assert.deepEqual(saved.coaching_basis,['MASUKAN_PELANGGAN','LAINNYA']);
    const detail=await call(actors.employee,`coaching/${saved.id}`);assert.equal(detail.duration_minutes,45);assert.equal(detail.actions[0].responsible_name,'Pegawai');assert.equal(detail.actions[0].target_text,'Target contoh.');
    await call(actors.boss,`coaching/${saved.id}/actions`,'POST',{action_text:'Lapor koordinator',target_text:'Laporan tiap Jumat',due_on:'2027-01-08'});
    const updated=await call(actors.boss,`coaching/${saved.id}/actions/${detail.actions[0].id}`,'PATCH',{status:'IN_PROGRESS',progress_notes:'Berjalan',row_version:detail.actions[0].row_version});assert.equal(updated.status,'IN_PROGRESS');
    const list=await call(actors.boss,'coaching');assert.equal(list.form_version,2);assert.equal(list.items.length,2);assert.equal(list.items.find(s=>s.id===saved.id).actions.length,2);assert.deepEqual(list.items.find(s=>s.id===old.id).coaching_basis,[]);
    assert.deepEqual((await call(actors.employee,'coaching')).items.map(s=>s.id),[saved.id]);
    await assert.rejects(call(actors.peer,`coaching/${saved.id}`),status(403));
    await assert.rejects(call(actors.boss,'coaching','POST',body('employee-employee','employee-boss',{duration_minutes:'0'})),status(422));
    assert.equal((await pgOne(db,'SELECT count(*)::int n FROM coaching_sessions')).n,2);
    await assert.rejects(call(actors.employee,'imports'),status(403),'rute setelah coaching tetap terjangkau');
  }finally{await pg.close();}
});
