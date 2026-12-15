// Verifikasi tabel data pribadi pegawai (SDM) di PostgreSQL sementara (PGlite).
//
//   node scripts/verify-employee-personal-postgres.mjs [pglite/dist/index.js]
//
// Memeriksa migrasi 20261215040000_employee_personal_details.sql dan modul hr.mjs hasil generator
// yang benar-benar dipakai portal-api:
//   1. sebelum migrasi tabelnya belum ada;
//   2. sesudah migrasi: tabel ber-RLS tanpa grant ke klien, izin hr.employee_personal.* masuk
//      katalog dan diberikan ke SUPER_ADMIN serta SDM tetapi TIDAK ke EMPLOYEE, dan syarat health
//      portal-api tetap terpenuhi (semua tabel portal ber-RLS);
//   3. migrasi aman dijalankan dua kali;
//   4. CHECK menolak No. KTP, jenis kelamin, kode pajak, BPJS, dan nomor rekening yang tidak sah;
//      satu No. KTP tidak bisa dipakai dua pegawai; satu pegawai hanya punya satu baris;
//   5. lewat rute: SDM bisa menyimpan dan membaca, pegawai biasa TIDAK melihat data pribadi
//      walaupun tetap boleh membuka profil pegawai (karena memegang hr.employees.read).
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {insert,one,all,now} from '../supabase/functions/_shared/portal/db.mjs';
import {hrRoutes} from '../supabase/functions/_shared/portal/hr.mjs';

const MIGRATION='20261215040000_employee_personal_details.sql';
const {PGlite}=await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite');
const pg=new PGlite();let checks=0;
const check=async(name,work)=>{await work();console.log('PASS '+name);checks++;};
const cronShim=`CREATE SCHEMA IF NOT EXISTS cron;CREATE TABLE IF NOT EXISTS cron.job(jobid bigserial PRIMARY KEY,jobname text UNIQUE,schedule text NOT NULL,command text NOT NULL);
CREATE OR REPLACE FUNCTION cron.schedule(job_name text,schedule text,command text) RETURNS bigint LANGUAGE sql AS $shim$ INSERT INTO cron.job(jobname,schedule,command) VALUES(job_name,schedule,command) ON CONFLICT(jobname) DO UPDATE SET schedule=EXCLUDED.schedule,command=EXCLUDED.command RETURNING jobid $shim$;`;
const pgliteSql=sql=>sql.replace(/^\s*CREATE EXTENSION IF NOT EXISTS pg_cron\b[^;]*;\s*$/im,cronShim).replace(/^\s*COMMENT ON EXTENSION pg_cron\b[^;]*;\s*$/im,'');
const bootstrapSql=`CREATE ROLE anon NOLOGIN;CREATE ROLE authenticated NOLOGIN;CREATE ROLE service_role NOLOGIN BYPASSRLS;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,encrypted_password text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id));CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;GRANT USAGE ON SCHEMA auth TO authenticated;`;

try{
  await pg.exec(bootstrapSql);
  const directory=new URL('../supabase/migrations/',import.meta.url);
  const migration=pgliteSql(readFileSync(new URL(MIGRATION,directory),'utf8'));
  for(const name of readdirSync(directory).filter(n=>n.endsWith('.sql')&&n!==MIGRATION).sort())
    await pg.exec(pgliteSql(readFileSync(new URL(name,directory),'utf8')));
  await pg.exec('SET search_path=portal,pg_catalog');

  await check('sebelum migrasi tabelnya belum ada',async()=>{
    const r=await pg.query("SELECT to_regclass('portal.employee_personal_details') AS t");
    assert.equal(r.rows[0].t,null);
  });

  await pg.exec(migration);

  await check('tabel ber-RLS dan tanpa grant ke klien',async()=>{
    const r=await pg.query("SELECT rowsecurity FROM pg_catalog.pg_tables WHERE schemaname='portal' AND tablename='employee_personal_details'");
    assert.equal(r.rows[0].rowsecurity,true);
    const g=await pg.query(`SELECT grantee,privilege_type FROM information_schema.role_table_grants
      WHERE table_schema='portal' AND table_name='employee_personal_details' AND grantee IN('PUBLIC','anon','authenticated','service_role')`);
    assert.deepEqual(g.rows,[],'tidak boleh ada grant ke klien');
  });

  await check('syarat health portal-api tetap terpenuhi: semua tabel portal ber-RLS',async()=>{
    const r=await pg.query("SELECT count(*)::int total,count(*) FILTER(WHERE rowsecurity)::int protected FROM pg_catalog.pg_tables WHERE schemaname='portal'");
    assert.ok(r.rows[0].total>=65,`tabel portal ${r.rows[0].total}, health menuntut >=65`);
    assert.equal(r.rows[0].protected,r.rows[0].total);
  });

  await check('izin masuk katalog dan diberikan ke SUPER_ADMIN dan SDM saja',async()=>{
    const p=await pg.query("SELECT code FROM public.app_permissions WHERE resource='hr.employee_personal' ORDER BY code");
    assert.deepEqual(p.rows.map(r=>r.code),['hr.employee_personal.manage','hr.employee_personal.read']);
    const r=await pg.query(`SELECT DISTINCT ro.code FROM public.app_role_permissions rp
      JOIN public.app_roles ro ON ro.id=rp.role_id JOIN public.app_permissions pe ON pe.id=rp.permission_id
      WHERE pe.resource='hr.employee_personal' ORDER BY ro.code`);
    assert.deepEqual(r.rows.map(x=>x.code),['SDM','SUPER_ADMIN']);
  });

  await check('migrasi aman dijalankan dua kali',async()=>{
    await pg.exec(migration);
    const p=await pg.query("SELECT count(*)::int n FROM public.app_permissions WHERE resource='hr.employee_personal'");
    assert.equal(p.rows[0].n,2);
    const r=await pg.query(`SELECT count(*)::int n FROM public.app_role_permissions rp
      JOIN public.app_permissions pe ON pe.id=rp.permission_id WHERE pe.resource='hr.employee_personal'`);
    assert.equal(r.rows[0].n,4,'2 izin x 2 peran, tanpa duplikat');
  });

  // --- data dan rute ---
  let inTx=false;
  const db={inTransaction:true,query:async(statement,args=[])=>{const result=await pg.query(statement,args);return Object.assign(result.rows,{count:result.affectedRows??result.rows.length});}};
  const atomic=async work=>{assert(!inTx,'nested transaction');await pg.exec('BEGIN');inTx=true;try{const r=await work();await pg.exec('COMMIT');return r;}catch(e){await pg.exec('ROLLBACK');throw e;}finally{inTx=false;}};
  const account=async(name,roleCode)=>{
    const id=randomUUID();await pg.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
    const user=await insert(db,'users',{id,username:name,must_change_password:0,status:'ACTIVE',password_changed_at:now()});
    await insert(db,'user_roles',{user_id:id,role_id:(await one(db,'SELECT id FROM roles WHERE code=?',roleCode)).id,scope_kind:'ALL'});
    return {...user,request_id:randomUUID()};
  };
  const unit=await insert(db,'org_units',{code:'UV',name:'Unit Verifikasi',is_active:1});
  const position=await insert(db,'positions',{code:'UV1',name:'Petugas',org_unit_id:unit.id,is_active:1});
  const employee=async no=>{
    const e=await insert(db,'employees',{employee_no:no,full_name:'Pegawai '+no,employment_status:'Kontrak',joined_on:'2020-01-01',is_active:1});
    await insert(db,'employee_placements',{employee_id:e.id,position_id:position.id,valid_from:'2020-01-01',is_primary:1});
    return e;
  };
  const satu=await employee('V1'),dua=await employee('V2');
  const sdm=await account('sdm-verif','SDM'),staff=await account('pegawai-verif','EMPLOYEE');
  const call=(user,p,method='GET',body={})=>hrRoutes({db,user,p,method,body,url:new URL('http://localhost/api/'+p.join('/'))});
  const isi={birth_date:'1995-02-20',gender:'L',marital_status:'Menikah',education:'SMU',national_id:'5107012002950001',
    address:'Banjar Besakih',village:'Besakih',district:'Rendang',city:'Karangasem',province:'Bali',
    tax_code:'K/2',bpjs_employment:'12345678901',bpjs_health:'98765432101',bank_name:'BPD Bali',bank_account_no:'0123456789'};

  await check('SDM bisa menyimpan lalu membacanya kembali',async()=>{
    const saved=await atomic(()=>call(sdm,['employees',satu.id,'personal'],'PATCH',isi));
    assert.deepEqual(Object.keys(saved).sort(),['id','row_version']);
    await assert.rejects(()=>atomic(()=>call(sdm,['employees',satu.id,'personal'],'PATCH',{row_version:saved.row_version,bank_account_no:12345})),/harus berupa teks/);
    const detail=await call(sdm,['employees',satu.id]);
    assert.equal(detail.personal.bank_account_no,'0123456789');
    assert.equal(detail.can_manage_personal,true);
  });

  await check('pegawai biasa membuka profil tetapi tidak melihat data pribadi',async()=>{
    const detail=await call(staff,['employees',satu.id]);
    assert.equal(detail.employee_no,'V1','profil pegawai tetap terbuka: peran EMPLOYEE memegang hr.employees.read');
    assert.equal(detail.personal,undefined);
    assert.equal(detail.can_manage_personal,false);
    assert.equal(JSON.stringify(detail).includes('5107012002950001'),false);
    await assert.rejects(()=>atomic(()=>call(staff,['employees',satu.id,'personal'],'PATCH',{education:'SMU'})));
  });

  await check('CHECK menolak isian yang tidak sah',async()=>{
    const bad=async(column,value)=>{
      await assert.rejects(()=>pg.query(
        `INSERT INTO portal.employee_personal_details(id,employee_id,${column},created_at,updated_at,row_version) VALUES($1,$2,$3,'x','x',1)`,
        [randomUUID(),dua.id,value]),new RegExp('employee_personal_details'),`${column}=${value} seharusnya ditolak`);
    };
    await bad('national_id','123');
    await bad('national_id','51070120029500011234');
    await bad('gender','X');
    await bad('tax_code','X/9');
    await bad('bpjs_health','abc');
    await bad('bank_account_no','rek saya');
    await bad('birth_date','20-02-1995');
  });

  await check('satu No. KTP hanya untuk satu pegawai, satu pegawai satu baris',async()=>{
    await assert.rejects(()=>pg.query(
      `INSERT INTO portal.employee_personal_details(id,employee_id,national_id,created_at,updated_at,row_version) VALUES($1,$2,$3,'x','x',1)`,
      [randomUUID(),dua.id,isi.national_id]),/employee_personal_national_id/);
    await assert.rejects(()=>pg.query(
      `INSERT INTO portal.employee_personal_details(id,employee_id,created_at,updated_at,row_version) VALUES($1,$2,'x','x',1)`,
      [randomUUID(),satu.id]),/employee_personal_details_employee_id_key/);
  });

  await check('audit mencatat nama kolom, bukan isinya',async()=>{
    const events=await all(db,"SELECT * FROM audit_events WHERE object_key=? AND action LIKE 'PERSONAL%'",satu.id);
    assert.equal(events.length,1);
    const dump=JSON.stringify(events);
    assert.equal(dump.includes('5107012002950001'),false,'No. KTP tidak boleh masuk audit');
    assert.equal(dump.includes('0123456789'),false,'No. rekening tidak boleh masuk audit');
    assert.ok(dump.includes('national_id'),'nama kolom tetap tercatat');
  });

  await check('izin kelola tanpa izin baca hanya menerima bukti simpan',async()=>{
    await pg.query(`DELETE FROM public.app_role_permissions
      WHERE role_id=(SELECT id FROM public.app_roles WHERE code='SDM')
        AND permission_id=(SELECT id FROM public.app_permissions WHERE code='hr.employee_personal.read')`);
    const detail=await call(sdm,['employees',satu.id]);
    assert.equal(detail.personal,undefined);
    assert.equal(detail.can_manage_personal,true);
    const receipt=await atomic(()=>call(sdm,['employees',satu.id,'personal'],'PATCH',{row_version:1,education:'S1'}));
    assert.deepEqual(Object.keys(receipt).sort(),['id','row_version']);
    assert.equal(receipt.row_version,2);
  });

  console.log(`\n${checks} pemeriksaan lulus.`);
}finally{
  await pg.close();
}
