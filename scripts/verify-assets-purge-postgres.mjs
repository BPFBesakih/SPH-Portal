// Verifies scripts/purge-assets-preview.mjs against all migrations in PGlite:
// preview import -> purge -> changed source re-imports cleanly; Portal activity,
// cutover batches and closed months are guarded.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import {prepareImport,importEntities} from './import-assets-legacy.mjs';
import {preparePurge,purgeTables} from './purge-assets-preview.mjs';

const cronShim=`CREATE SCHEMA IF NOT EXISTS cron;CREATE TABLE IF NOT EXISTS cron.job(jobid bigserial PRIMARY KEY,jobname text UNIQUE,schedule text NOT NULL,command text NOT NULL);
CREATE OR REPLACE FUNCTION cron.schedule(job_name text,schedule text,command text) RETURNS bigint LANGUAGE sql AS $shim$ INSERT INTO cron.job(jobname,schedule,command) VALUES(job_name,schedule,command) ON CONFLICT(jobname) DO UPDATE SET schedule=EXCLUDED.schedule,command=EXCLUDED.command RETURNING jobid $shim$;`;
const pgliteSql=sql=>sql.replace(/^\s*CREATE EXTENSION IF NOT EXISTS pg_cron\b[^;]*;\s*$/im,cronShim).replace(/^\s*COMMENT ON EXTENSION pg_cron\b[^;]*;\s*$/im,'');
const bootstrapSql=`CREATE ROLE anon NOLOGIN;CREATE ROLE authenticated NOLOGIN;CREATE ROLE service_role NOLOGIN BYPASSRLS;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,encrypted_password text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id));CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;GRANT USAGE ON SCHEMA auth TO authenticated;`;

const pg=new PGlite(),dir=mkdtempSync(join(tmpdir(),'portal-asset-purge-'));
const code='BP.05.15.04-2023.020';
const fixture=()=>{
  const f=Object.fromEntries(importEntities.map(k=>[k,[]]));
  f.asset_locations.push({id:'loc',name:'Gudang Barat'});
  f.asset_categories.push({id:'cat',ownership:'REGULER',code:'05',name:'Peralatan',life_months:48,legacy_id:'1'});
  f.asset_subcategories.push({id:'sub',ownership:'REGULER',category_id:'cat',code:'15',name:'Scanner',legacy_id:'1'});
  f.assets.push({id:'asset-1',legacy_id:'111',ownership:'REGULER',code,barcode:code,name:'Scanner uji',category_id:'cat',subcategory_id:'sub',acquired_on:'2023-04-01',acquisition_cost:48000,life_months:48,location_id:'loc',condition:'Baik'});
  f.asset_events.push({id:'event-1',asset_id:'asset-1',kind:'Pengecekan',event_date:'2024-01-10',legacy_id:'22'});
  f.asset_depreciation_legacy.push({legacy_id:'10',asset_id:'asset-1',month:'2024-01',expense:1000,accumulated:10000,book_value:38000,source_json:'{"id":10}'});
  f.inventory_groups.push({id:'group',name:'Gudang',legacy_id:'1'});
  f.inventory_categories.push({id:'icat',group_id:'group',name:'ATK',legacy_id:'7'});
  f.inventory_units.push({id:'unit',name:'Buah',legacy_id:'4'});
  f.inventory_items.push({id:'item',legacy_id:'8',code:'388',category_id:'icat',unit_id:'unit',name:'Kertas',balance:4,is_active:1});
  f.inventory_movements.push({id:'move-1',item_id:'item',legacy_id:'1',kind:'IN',quantity:4,delta:4,balance_before:0,balance_after:4,occurred_on:'2024-01-10',sequence_no:1});
  return f;
};
function compile(f,meta={}){
  const files={};
  for(const [entity,rows] of Object.entries(f)){
    const bytes=JSON.stringify(rows);
    writeFileSync(join(dir,entity+'.json'),bytes);
    files[entity]={count:rows.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  }
  writeFileSync(join(dir,'manifest.json'),JSON.stringify({version:1,cutoff_month:'2024-01',approved_by:'Petugas uji',...meta,files,cost_by_category:{'REGULER/cat':48000}}));
  return prepareImport(dir).sql;
}
const count=async t=>Number((await pg.query(`SELECT count(*) n FROM portal.${t}`)).rows[0].n);
const empty=async()=>{for(const t of purgeTables)assert.equal(await count(t),0,t+' belum kosong');};
const failing=async(sql,pattern)=>{await assert.rejects(pg.exec(sql),pattern);await pg.exec('ROLLBACK');};

try{
  await pg.exec(bootstrapSql);
  const migrations=new URL('../supabase/migrations/',import.meta.url);
  for(const filename of readdirSync(migrations).filter(x=>x.endsWith('.sql')).sort())await pg.exec(pgliteSql(readFileSync(new URL(filename,migrations),'utf8')));
  const before=JSON.stringify((await pg.query("SELECT table_name, (xpath('/row/n/text()', query_to_xml('SELECT count(*) n FROM portal.'||quote_ident(table_name), false, true, '')))[1]::text n FROM information_schema.tables WHERE table_schema='portal' AND table_type='BASE TABLE' AND table_name NOT LIKE 'asset%' AND table_name NOT LIKE 'inventory%' ORDER BY 1")).rows);

  // 1. Preview import, then the source changes: import is refused (finding 3 of the PR #56 review).
  let f=fixture();
  await pg.exec(compile(f));
  assert.equal(await count('assets'),1);
  f.asset_events[0].notes='Berubah di platform lama selama pratinjau';
  await failing(compile(f),/Sumber lama berubah/);
  // Purge, then the changed source imports cleanly.
  await pg.exec(preparePurge());
  await empty();
  await pg.exec(compile(f));
  assert.equal((await pg.query("SELECT notes FROM portal.asset_events")).rows[0].notes,'Berubah di platform lama selama pratinjau');
  assert.equal(Number((await pg.query('SELECT last_number FROM portal.asset_code_counters')).rows[0].last_number),20);
  console.log('PASS hapus pratinjau lalu impor ulang sumber yang berubah');

  // 2. Activity made in the Portal during the preview needs the explicit flag.
  await pg.exec(`INSERT INTO portal.asset_events SELECT (jsonb_populate_record(NULL::portal.asset_events, to_jsonb(e)||'{"id":"portal-event","legacy_id":null}')).* FROM portal.asset_events e`);
  await pg.exec(`INSERT INTO portal.inventory_movements SELECT (jsonb_populate_record(NULL::portal.inventory_movements, to_jsonb(m)||'{"id":"portal-move","legacy_id":null,"kind":"REVERSE","reversal_of":"move-1","sequence_no":2}')).* FROM portal.inventory_movements m`);
  await failing(preparePurge(),/dibuat di Portal selama pratinjau: 1 asset_events, 1 inventory_movements/);
  assert.equal(await count('assets'),1);
  await pg.exec(preparePurge({includePreviewActivity:true}));
  await empty();
  console.log('PASS aktivitas Portal hanya ikut terhapus dengan --termasuk-aktivitas-pratinjau');

  // 3. A cutover batch is never purged.
  await pg.exec(compile(fixture()));
  // Same marker the import script writes for mode:'cutover' (totals.mode).
  await pg.exec(`UPDATE portal.asset_import_batches SET totals=jsonb_set(totals,'{mode}','"cutover"')`);
  await failing(preparePurge({includePreviewActivity:true}),/batch impor cutover/);
  assert.equal(await count('assets'),1);
  await pg.exec("DELETE FROM portal.asset_import_rows; DELETE FROM portal.asset_import_batches;");
  await pg.exec(preparePurge({includePreviewActivity:true}));
  console.log('PASS batch cutover ditolak');

  // 4. A closed depreciation month blocks the purge.
  await pg.exec(compile(fixture()));
  const user=randomUUID();
  await pg.query('INSERT INTO auth.users(id) VALUES($1)',[user]);
  await pg.query("INSERT INTO portal.users(id,username,status,must_change_password,created_at,updated_at,row_version) VALUES($1,'keuangan','ACTIVE',0,now()::text,now()::text,1)",[user]);
  await pg.query("INSERT INTO portal.asset_depreciation_periods(id,month,closed_by,created_at,updated_at,row_version) VALUES('p1','2024-02',$1,now()::text,now()::text,1)",[user]);
  await failing(preparePurge({includePreviewActivity:true}),/bulan penyusutan yang ditutup/);
  assert.equal(await count('assets'),1);
  console.log('PASS bulan tertutup menahan hapus pratinjau');

  await pg.exec("DELETE FROM portal.asset_depreciation_periods");
  await pg.exec(preparePurge());
  const after=JSON.stringify((await pg.query("SELECT table_name, (xpath('/row/n/text()', query_to_xml('SELECT count(*) n FROM portal.'||quote_ident(table_name), false, true, '')))[1]::text n FROM information_schema.tables WHERE table_schema='portal' AND table_type='BASE TABLE' AND table_name NOT LIKE 'asset%' AND table_name NOT LIKE 'inventory%' AND table_name NOT IN ('users','user_roles') ORDER BY 1")).rows);
  const beforeTrim=JSON.stringify(JSON.parse(before).filter(r=>!['users','user_roles'].includes(r.table_name)));
  assert.equal(after,beforeTrim,'Tabel modul lain berubah');
  console.log('PASS tabel modul lain tidak tersentuh');
}finally{await pg.close();rmSync(dir,{recursive:true,force:true});}
