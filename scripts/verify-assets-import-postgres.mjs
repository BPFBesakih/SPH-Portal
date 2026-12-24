import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import {prepareImport,importEntities} from './import-assets-legacy.mjs';
import {insert,one,today} from '../supabase/functions/_shared/portal/db.mjs';

const cronShim=`CREATE SCHEMA IF NOT EXISTS cron;CREATE TABLE IF NOT EXISTS cron.job(jobid bigserial PRIMARY KEY,jobname text UNIQUE,schedule text NOT NULL,command text NOT NULL);
CREATE OR REPLACE FUNCTION cron.schedule(job_name text,schedule text,command text) RETURNS bigint LANGUAGE sql AS $shim$ INSERT INTO cron.job(jobname,schedule,command) VALUES(job_name,schedule,command) ON CONFLICT(jobname) DO UPDATE SET schedule=EXCLUDED.schedule,command=EXCLUDED.command RETURNING jobid $shim$;`;
const pgliteSql=sql=>sql.replace(/^\s*CREATE EXTENSION IF NOT EXISTS pg_cron\b[^;]*;\s*$/im,cronShim).replace(/^\s*COMMENT ON EXTENSION pg_cron\b[^;]*;\s*$/im,'');
const bootstrapSql=`CREATE ROLE anon NOLOGIN;CREATE ROLE authenticated NOLOGIN;CREATE ROLE service_role NOLOGIN BYPASSRLS;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,encrypted_password text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id));CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;GRANT USAGE ON SCHEMA auth TO authenticated;`;
const shim=source=>source.replace('import { withSupabase } from "npm:@supabase/server@1";','const withSupabase=(mode,handler)=>handler;').replace('import postgres from "npm:postgres@3.4.7";','const postgres=()=>{throw new Error("no database in fixture")};');
const load=async source=>import(`data:text/javascript;base64,${Buffer.from(shim(source)+'\nexport {routeOperation,AppError};').toString('base64')}`);
const pg=new PGlite(),dir=mkdtempSync(join(tmpdir(),'portal-asset-test-'));
const fixture=Object.fromEntries(importEntities.map(k=>[k,[]]));
const code='BP.05.15.04-2023.020';
fixture.asset_categories.push({id:'cat',ownership:'REGULER',code:'05',name:'Peralatan',life_months:48,legacy_id:'1'});
fixture.asset_subcategories.push({id:'sub',ownership:'REGULER',category_id:'cat',code:'15',name:'Scanner',legacy_id:'1'});
fixture.assets.push({id:'asset-1',legacy_id:'111',ownership:'REGULER',code,barcode:code,name:'Scanner uji',category_id:'cat',subcategory_id:'sub',acquired_on:'2023-04-01',acquisition_cost:48000,life_months:48,legacy_employee:'Pemegang lama',condition:'Baik'});
fixture.asset_events.push({id:'event-1',asset_id:'asset-1',kind:'Pengecekan',event_date:'2024-01-10',legacy_id:'22'});
fixture.asset_depreciation_legacy.push({legacy_id:'10',asset_id:'asset-1',month:'2024-01',expense:1000,accumulated:10000,book_value:38000,source_json:'{"id":10}'});
fixture.inventory_groups.push({id:'group',name:'Gudang',legacy_id:'1'});
fixture.inventory_categories.push({id:'icat',group_id:'group',name:'ATK',legacy_id:'7'});
fixture.inventory_units.push({id:'unit',name:'Buah',legacy_id:'4'});
fixture.inventory_items.push({id:'item',legacy_id:'8',code:'388',category_id:'icat',unit_id:'unit',name:'Kertas',balance:4,is_active:1});
fixture.inventory_movements.push({id:'move-1',item_id:'item',legacy_id:'1',kind:'IN',quantity:4,delta:4,balance_before:0,balance_after:4,occurred_on:'2024-01-10',sequence_no:1});
function compile(meta={}){
  const files={};
  for(const [entity,rows] of Object.entries(fixture)){
    const bytes=JSON.stringify(rows);
    writeFileSync(join(dir,entity+'.json'),bytes);
    files[entity]={count:rows.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  }
  writeFileSync(join(dir,'manifest.json'),JSON.stringify({...meta,version:1,cutoff_month:'2024-01',approved_by:'Petugas uji',files,cost_by_category:{'REGULER/cat':48000}}));
  return prepareImport(dir).sql;
}
const db={inTransaction:true,query:async(sql,args=[])=>{const r=await pg.query(sql,args);return Object.assign(r.rows,{count:r.affectedRows??r.rows.length});}};
try{
  await pg.exec(bootstrapSql);
  const migrations=new URL('../supabase/migrations/',import.meta.url);
  for(const filename of readdirSync(migrations).filter(x=>x.endsWith('.sql')).sort())await pg.exec(pgliteSql(readFileSync(new URL(filename,migrations),'utf8')));
  const sql=compile();
  await pg.exec(sql);await pg.exec(sql);
  await pg.exec('SET search_path=portal,pg_catalog');
  assert.equal(Number((await one(db,'SELECT count(*) n FROM asset_import_batches')).n),1);
  assert.equal((await one(db,'SELECT status FROM assets')).status,'Digunakan');
  assert.equal((await one(db,'SELECT last_number FROM asset_code_counters')).last_number,20);
  assert.equal((await one(db,'SELECT balance FROM inventory_items')).balance,4);
  fixture.inventory_movements.push({id:'move-2',item_id:'item',legacy_id:'2',kind:'OUT',quantity:1,delta:-1,balance_before:4,balance_after:3,occurred_on:'2024-01-11',sequence_no:2});
  fixture.inventory_items[0].balance=3;
  await pg.exec(compile());assert.equal((await one(db,'SELECT balance FROM inventory_items')).balance,3);
  fixture.asset_events[0].notes='Perubahan pada sumber';
  await assert.rejects(pg.exec(compile()),/Sumber lama berubah/);await pg.exec('ROLLBACK');
  assert.equal(Number((await one(db,'SELECT count(*) n FROM asset_import_batches')).n),2);
  console.log('PASS paket penuh, impor ulang, penambahan mutasi, konflik sumber dan rollback');

  const snapshot=readFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),'utf8');
  const module=await load(snapshot);
  const account=async(name,role)=>{
    const id=randomUUID();await pg.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
    const user=await insert(db,'users',{id,username:name,status:'ACTIVE',must_change_password:0});
    await insert(db,'user_roles',{user_id:id,role_id:(await one(db,'SELECT id FROM roles WHERE code=?',role)).id,scope_kind:'ALL'});
    return user;
  };
  const officer=await account('officer','ASET_PETUGAS'),finance=await account('finance','ASET_KEUANGAN'),warehouse=await account('warehouse','PERSEDIAAN_PETUGAS');
  delete fixture.asset_events[0].notes;
  assert.throws(()=>compile({mode:'cutover'}),/saldo awal|opening/i);
  fixture.asset_depreciation_openings.push({id:'open-1',asset_id:'asset-1',month:'2024-01',accumulated:10000,note:'Disahkan untuk pengujian',approved_by:finance.id});
  await pg.exec(compile({mode:'cutover'}));
  await pg.exec("UPDATE assets SET name='Nama yang berubah' WHERE id='asset-1'");
  await assert.rejects(pg.exec(compile({mode:'cutover'})),/Rekonsiliasi database berbeda/);await pg.exec('ROLLBACK');
  console.log('PASS pengesahan saldo awal dan deteksi perubahan data sebelum cutover');
  const route=(user,path,query='',method='GET',body={})=>module.routeOperation({db,user,path,method,body,query});
  assert.equal((await route(officer,'assets/scan','ownership=REGULER&code='+code)).asset.code,code);
  assert(!Object.hasOwn((await route(officer,'assets/register')).rows[0],'acquisition_cost'));
  assert.equal(Number((await route(finance,'assets/register')).rows[0].acquisition_cost),48000);
  await assert.rejects(route(warehouse,'assets/register'),e=>e.status===403);
  assert.equal((await route(warehouse,'inventory/items')).items[0].balance,3);
  await route(finance,'assets/reports','month=2024-01');
  console.log('PASS rute snapshot distribusi, QR lama dan akses tiga peran');

  const manager=await account('asset-manager','ASET_PENGELOLA');
  // New feature uses the same deploy snapshot, private attachment checks and all migrations.
  const barcodePath='assets/barcode-reports',photoBytes=Buffer.from([255,216,255,217]);
  const photo=await insert(db,'files',{storage_key:randomUUID(),original_name:'barang.jpg',mime_type:'image/jpeg',size_bytes:photoBytes.length,checksum:createHash('sha256').update(photoBytes).digest('hex'),status:'AVAILABLE',uploaded_by:officer.id});
  const beforeAsset=await one(db,"SELECT status,row_version FROM assets WHERE id='asset-1'");
  const barcodeBody={description:'Kursi hitam',location:'Sekretariat',holder_name:'',file_id:photo.id};
  const filed=(await route(officer,barcodePath,'','POST',barcodeBody)).report;
  assert.equal(filed.status,'OPEN');
  assert.equal((await route(officer,barcodePath,'','POST',barcodeBody)).report.id,filed.id);
  assert.equal((await route(manager,barcodePath,'q=sekretariat')).rows[0].reporter_name,officer.username);
  await assert.rejects(route(warehouse,barcodePath),e=>e.status===403);
  await assert.rejects(route(officer,barcodePath+'/'+filed.id+'/resolve','','POST',{row_version:1,resolution_note:'Selesai'}),e=>e.status===403);
  db.storage={get:async(key,module)=>{assert.equal(key,photo.storage_key);assert.equal(module,'aset');return photoBytes;},claim:()=>{}};
  assert.equal((await route(manager,'files/'+photo.id,'inline=1')).data,photoBytes.toString('base64'));
  await assert.rejects(route(warehouse,'files/'+photo.id,'inline=1'),e=>e.status===403);
  const closed=(await route(manager,barcodePath+'/'+filed.id+'/resolve','','POST',{row_version:1,resolution_note:'Label dipasang'})).report;
  assert.equal(closed.status,'RESOLVED');
  assert.equal((await route(manager,barcodePath)).open_count,0);
  assert.equal((await route(manager,barcodePath,'status=RESOLVED')).rows[0].resolver_name,manager.username);
  assert.deepEqual(await one(db,"SELECT status,row_version FROM assets WHERE id='asset-1'"),beforeAsset);
  assert.equal((await one(db,"SELECT relrowsecurity FROM pg_class WHERE oid='asset_barcode_reports'::regclass")).relrowsecurity,true);
  assert.equal((await one(db,"SELECT has_table_privilege('authenticated','asset_barcode_reports','SELECT') AS allowed")).allowed,false);
  delete db.storage;
  console.log('PASS Hilang Barcode: snapshot PostgreSQL, laporan terpisah, akses foto privat, tindak lanjut, RLS');

  // Usulan kehilangan tidak mengubah register sebelum disetujui; filter menampilkan temuan merah.
  const registered=(await route(officer,'assets/register/asset-1')).asset;
  assert.equal(registered.pending_loss,0);
  const lost=(await route(officer,'assets/events','','POST',{asset_id:registered.id,kind:'Hilang',condition:null,event_date:today(),row_version:registered.row_version})).event;
  assert.equal(lost.decision,'PENDING');
  assert.equal((await route(officer,'assets/register/asset-1')).asset.pending_loss,1);
  assert.equal((await route(officer,'assets/register','inspection_result=Hilang')).rows[0].id,registered.id);
  assert.equal((await route(officer,'assets/register','inspection_result=Baik')).total,0);
  await route(manager,'assets/events/'+lost.id+'/decision','','POST',{decision:'REJECTED',reason:'Barang ditemukan',row_version:lost.row_version});
  assert.equal((await route(officer,'assets/register/asset-1')).asset.pending_loss,0);
  assert.equal((await route(officer,'assets/register','inspection_result=Hilang')).total,0);
  await pg.query('DELETE FROM portal.asset_event_proposals WHERE id=$1',[lost.id]);
  await pg.query('DELETE FROM portal.asset_events WHERE id=$1',[lost.id]); // fixture only: keep historical sequence for later depreciation checks
  console.log('PASS hasil inventarisasi, penanda kehilangan tertunda dan filter PostgreSQL');
  const close=month=>route(finance,'assets/depreciation/close','','POST',{month});
  const report=month=>route(finance,'assets/reports','month='+month);
  const pending=event_date=>insert(db,'asset_events',{asset_id:'asset-1',kind:'Hilang',event_date,decision:'PENDING',recorded_by:officer.id});
  const decide=(event,decision,reason)=>route(manager,`assets/events/${event.id}/decision`,'','POST',{decision,reason,row_version:event.row_version});
  const oldEvent=await pending('2024-01-20');
  await close('2024-01');
  await assert.rejects(decide(oldEvent,'APPROVED'),e=>e.status===409);
  assert.equal((await one(db,'SELECT decision FROM asset_events WHERE id=?',oldEvent.id)).decision,'PENDING');
  await decide(oldEvent,'REJECTED','Periode sudah ditutup');
  await decide(await pending('2024-02-10'),'APPROVED');
  assert.equal((await report('2024-01')).items[0].asset_count,1);
  const empty=await close('2024-02');
  assert.equal((await close('2024-02')).id,empty.id);
  assert.deepEqual(await report('2024-02'),{month:'2024-02',closed:true,items:[],total:0});
  await close('2024-03');
  console.log('PASS persetujuan kehilangan menjaga laporan yang ditutup; bulan kosong dapat ditutup berurutan');

  const stockManager=await account('stock-manager','PERSEDIAAN_PENGELOLA');
  const item=await route(stockManager,'inventory/items/item');
  assert.equal(Number(item.unit_locked),1);
  const otherUnit=await insert(db,'inventory_units',{name:'Dus'});
  const patchItem=body=>route(stockManager,'inventory/items/item','','PATCH',{row_version:item.row_version,...body});
  await assert.rejects(patchItem({unit_id:otherUnit.id}),e=>e.status===409);
  await patchItem({note:'Metadata tetap bisa disimpan'});
  const saved=await route(stockManager,'inventory/items/item');
  assert.equal(saved.unit_id,item.unit_id);
  assert.equal(saved.balance,3);
  assert.equal(saved.note,'Metadata tetap bisa disimpan');
  console.log('PASS satuan barang impor dengan mutasi terkunci, metadata dapat diperbarui');

  // Urutan "Terakhir diinput": data impor memakai waktu input platform lama, aset baru memakai waktu simpan Portal.
  const imported=(await one(db,"SELECT created_at FROM assets WHERE id='asset-1'")).created_at;
  const fresh=(await route(manager,'assets/register','','POST',{operation_id:randomUUID(),name:'Aset baru Portal',subcategory_id:(await one(db,"SELECT subcategory_id FROM assets WHERE id='asset-1'")).subcategory_id,acquired_on:'2024-03-15',life_months:48,quantity:1})).rows[0];
  await pg.exec("UPDATE assets SET created_at='2020-01-02T03:04:05.000Z' WHERE id='asset-1'");
  const byCode=(await route(officer,'assets/register')).rows.map(r=>r.code),latest=(await route(officer,'assets/register','sort=latest')).rows;
  assert.deepEqual(latest.map(r=>r.id),[fresh.id,'asset-1']);
  assert.equal(latest[1].created_at,'2020-01-02T03:04:05.000Z');
  assert.deepEqual(byCode,[...byCode].sort());
  await pg.exec(`UPDATE assets SET created_at='${imported}' WHERE id='asset-1'`);
  await assert.rejects(route(officer,'assets/register','sort=harga'),/Urutan tidak valid/);
  assert.equal((await route(stockManager,'inventory/items','sort=latest')).items[0].id,'item');
  console.log('PASS urutan terakhir diinput pada Daftar Aset dan Daftar Inventory');

  // Nama Pengguna teks bebas: Edit mencatat Penyerahan/Pengembalian, Tambah Riwayat menerima nama tanpa lokasi.
  const named=(await route(manager,'assets/register/'+fresh.id,'','PATCH',{holder_name:'Ruang  Rapat',row_version:fresh.row_version})).asset;
  assert.deepEqual([named.employee_name,named.status],['Ruang Rapat','Digunakan']);
  const handover=await one(db,"SELECT kind,notes FROM asset_events WHERE asset_id=? ORDER BY created_at DESC LIMIT 1",fresh.id);
  assert.deepEqual([handover.kind,handover.notes],['Penyerahan','Diubah lewat Edit Data Aset · Pengguna: — → Ruang Rapat']);
  const back=(await route(manager,'assets/register/'+fresh.id,'','PATCH',{holder_name:'',row_version:named.row_version})).asset;
  assert.deepEqual([back.employee_name,back.status],[null,'Tersedia']);
  const handoverProposal=await route(officer,'assets/events','','POST',{asset_id:fresh.id,kind:'Penyerahan',event_date:today(),holder_name:'Tamu Pura',row_version:back.row_version});
  assert.equal(handoverProposal.event.decision,'PENDING');
  assert.equal(handoverProposal.asset.employee_name,null);
  await decide(handoverProposal.event,'APPROVED');
  assert.deepEqual(Object.values(await one(db,'SELECT legacy_employee,status FROM assets WHERE id=?',fresh.id)),['Tamu Pura','Digunakan']);
  console.log('PASS Nama Pengguna teks bebas lewat Edit Data Aset dan Penyerahan');

  // Waktu impor (now()::text tanpa "T") berarti waktu input asli tidak tercatat: input_at kosong dan data ditaruh paling akhir.
  assert.match(imported,/^\d{4}-\d{2}-\d{2} /);
  const freshRow=await one(db,'SELECT created_at FROM assets WHERE id=?',fresh.id);
  assert.deepEqual((await route(officer,'assets/register','sort=latest')).rows.map(r=>[r.id,r.input_at]),[[fresh.id,freshRow.created_at],['asset-1',null]]);
  await pg.exec("UPDATE assets SET created_at='2099-01-01 00:00:00+00' WHERE id='asset-1'");
  assert.deepEqual((await route(officer,'assets/register','sort=latest')).rows.map(r=>r.id),[fresh.id,'asset-1']);
  assert.equal((await route(officer,'assets/register/asset-1')).asset.input_at,null);
  await pg.exec(`UPDATE assets SET created_at='${imported}' WHERE id='asset-1'`);
  const pen=await route(stockManager,'inventory/items','','POST',{code:'389',name:'Pena baru',category_id:'icat',unit_id:'unit',low_stock_threshold:1});
  await pg.exec("UPDATE inventory_items SET created_at='2099-01-01 00:00:00+00' WHERE id='item'");
  assert.deepEqual((await route(stockManager,'inventory/items','sort=latest')).items.map(r=>[r.id,r.input_at]),[[pen.id,pen.created_at],['item',null]]);
  console.log('PASS data impor tanpa waktu input asli tidak dianggap terbaru');

  // Nama pegawai berspasi ganda tetap cocok; data lama bernama pengguna tetapi berstatus Tersedia tetap mencatat Pengembalian.
  const spaced=await insert(db,'employees',{employee_no:'9001',full_name:' I  Wayan   Sudi ',employment_status:'AKTIF',joined_on:'2024-01-01'});
  const linked=(await route(manager,'assets/register/'+fresh.id,'','PATCH',{holder_name:'i wayan sudi',row_version:(await one(db,'SELECT row_version FROM assets WHERE id=?',fresh.id)).row_version})).asset;
  assert.equal(linked.employee_id,spaced.id);
  await pg.exec(`UPDATE assets SET employee_id=NULL,legacy_employee='Ruang Rapat',status='Tersedia',row_version=row_version+1 WHERE id='${fresh.id}'`);
  const kept=(await route(manager,'assets/register/'+fresh.id,'','PATCH',{holder_name:'-',row_version:(await one(db,'SELECT row_version FROM assets WHERE id=?',fresh.id)).row_version})).asset;
  assert.deepEqual([kept.employee_name,kept.status],[null,'Tersedia']);
  const returned=await one(db,"SELECT kind,notes FROM asset_events WHERE asset_id=? AND notes LIKE '%Status tetap%'",fresh.id);
  assert.deepEqual([returned.kind,returned.notes],['Pengembalian','Diubah lewat Edit Data Aset · Pengguna: Ruang Rapat → — · Status tetap Tersedia']);
  console.log('PASS pencocokan nama pegawai berspasi ganda dan Pengembalian data lama tercatat');

  // Reinventarisasi: penulisan lokasi lama dihubungkan ke daftar baku, lalu Cek Cepat menyimpan kondisi, lokasi dan pengguna sekaligus.
  const kind=await one(db,"SELECT category_id,subcategory_id,ownership FROM assets WHERE id='asset-1'");
  const old=(n,legacy_location)=>insert(db,'assets',{...kind,code:'BP.06.27.10-2023.'+n,barcode:'BP.06.27.10-2023.'+n,name:'Kursi '+n,acquired_on:'2023-10-01',acquisition_cost:0,life_months:48,status:'Tersedia',condition:'Baik',legacy_id:'lok-'+n,legacy_location});
  const chairs=[await old('901','GUDANG LT.1'),await old('902','Gudang Lantai 1'),await old('903','Pos Jaga')];
  const openTexts=async()=>(await route(manager,'assets/location-texts')).rows.map(r=>[r.text,r.total,r.pemda]);
  const waiting=await openTexts();
  for(const text of ['GUDANG LT.1','Gudang Lantai 1','Pos Jaga'])assert.deepEqual(waiting.find(r=>r[0]===text),[text,1,0]);
  await assert.rejects(route(officer,'assets/location-texts'),e=>e.status===403);
  // Gateway membungkus tiap permintaan dalam satu transaksi, jadi satu baris yang ditolak membatalkan semuanya.
  await pg.exec('BEGIN');
  await assert.rejects(route(manager,'assets/location-links','','POST',{links:[{texts:['GUDANG LT.1'],name:'Gudang Lantai 1'},{texts:['Tidak ada'],name:'Lain'}]}),e=>e.status===409);
  await pg.exec('ROLLBACK');
  assert.equal((await one(db,'SELECT location_id FROM assets WHERE id=?',chairs[0].id)).location_id,null);
  assert.deepEqual(await route(manager,'assets/location-links','','POST',{links:[{texts:['GUDANG LT.1','Gudang Lantai 1'],name:'Gudang Lantai 1'},{texts:['Pos Jaga'],name:'Pos Jaga'}]}),{assets:3,created:2});
  const store=await one(db,"SELECT id FROM asset_locations WHERE name='Gudang Lantai 1'"),guardPost=await one(db,"SELECT id FROM asset_locations WHERE name='Pos Jaga'");
  assert.equal((await route(officer,'assets/register','location_id='+store.id)).total,2);
  const checked=await route(officer,'assets/events','','POST',{asset_id:chairs[0].id,kind:'Pengecekan',condition:'Rusak Ringan',event_date:today(),location_id:guardPost.id,holder_name:'I Wayan Sudi',row_version:2});
  assert.equal(checked.event.decision,'PENDING');
  assert.deepEqual([checked.asset.location_name,checked.asset.condition,checked.asset.employee_id],['Gudang Lantai 1','Baik',null]);
  await assert.rejects(route(officer,'assets/events/'+checked.event.id+'/decision','','POST',{decision:'APPROVED',row_version:checked.event.row_version}),e=>e.status===403);
  await decide(checked.event,'APPROVED');
  const approved=(await route(officer,'assets/register/'+chairs[0].id)).asset;
  assert.deepEqual([approved.location_name,approved.condition,approved.employee_id,approved.status,approved.last_checked_on],['Pos Jaga','Rusak Ringan',spaced.id,'Digunakan',today()]);
  assert.equal(checked.event.notes,'Lokasi: Gudang Lantai 1 → Pos Jaga');
  assert.equal((await one(db,'SELECT count(*) n FROM asset_events WHERE asset_id=?',chairs[0].id)).n,2);
  await assert.rejects(route(officer,'assets/events','','POST',{asset_id:chairs[1].id,kind:'Pengecekan',condition:'Baik',event_date:today(),location_name:'Ruang Entah',row_version:2}),/belum ada di daftar/);
  // Cek petugas yang sama dengan catatan langsung tersimpan; perubahannya disetujui sekaligus per ruangan.
  const confirmed=await route(officer,'assets/events','','POST',{asset_id:chairs[0].id,kind:'Pengecekan',condition:'Rusak Ringan',event_date:today(),location_id:guardPost.id,row_version:approved.row_version});
  assert.deepEqual([confirmed.pending,confirmed.event.decision,confirmed.event.recorded_by],[false,'APPROVED',officer.id]);
  const visitors=[await old('911','Pos Jaga Lama'),await old('912','Pos Jaga Lama')],batch=[];
  for(const v of visitors)batch.push((await route(officer,'assets/events','','POST',{asset_id:v.id,kind:'Pengecekan',condition:'Baik',event_date:today(),location_id:guardPost.id,row_version:1})).event);
  assert.deepEqual((await route(manager,'assets/events/rooms')).rooms.map(r=>[r.room,r.total,r.pemda]),[['Pos Jaga',2,0]]);
  assert.equal((await route(manager,'assets/events','decision=PENDING&review=ROOM&room=Pos+Jaga')).total,2);
  assert.equal((await route(manager,'assets/events','decision=PENDING&review=SOLO')).total,0);
  await assert.rejects(route(officer,'assets/events/rooms'),e=>e.status===403);
  // Lokasi lama berupa strip atau berspasi tepi tetap bisa dibuka dari daftar ruangan.
  const odd=[];
  for(const [n,text] of [['921','-'],['922','Ruang Tepi\n'],['923','\u00a0Ruang Tepi']])odd.push((await route(officer,'assets/events','','POST',{asset_id:(await old(n,text)).id,kind:'Pengecekan',condition:'Rusak Berat',event_date:today(),row_version:1})).event);
  const oddRooms=(await route(manager,'assets/events/rooms')).rooms;
  assert.deepEqual(oddRooms.map(r=>[r.room,r.total]).sort(),[['',1],['Pos Jaga',2],['Ruang Tepi',2]]);
  for(const r of oddRooms)assert.equal((await route(manager,'assets/events',new URLSearchParams({decision:'PENDING',review:'ROOM',room:r.room||'-'}).toString())).total,r.total);
  for(const e of odd)await route(manager,'assets/events/'+e.id+'/decision','','POST',{decision:'REJECTED',reason:'Uji',row_version:e.row_version});
  const send=()=>route(manager,'assets/events/approve','','POST',{events:batch.map(e=>({id:e.id,row_version:e.row_version}))});
  await assert.rejects(route(officer,'assets/events/approve','','POST',{events:[{id:batch[0].id,row_version:1}]}),e=>e.status===403);
  await pg.query('UPDATE portal.assets SET row_version=row_version+1 WHERE id=$1',[visitors[1].id]);
  const outcome=await send();
  assert.deepEqual([outcome.approved,outcome.skipped.map(s=>s.id)],[1,[batch[1].id]]);
  assert.equal((await one(db,'SELECT location_id FROM assets WHERE id=?',visitors[0].id)).location_id,guardPost.id);
  await route(manager,'assets/events/'+batch[1].id+'/decision','','POST',{decision:'REJECTED',reason:'Ajukan ulang',row_version:batch[1].row_version});
  console.log('PASS cek tanpa perubahan langsung tersimpan dan persetujuan per ruangan');
  // Memperbaiki hubungan yang keliru tidak memindahkan barang yang tempatnya sudah dikonfirmasi.
  assert.deepEqual(await route(manager,'assets/location-links','','POST',{links:[{texts:['GUDANG LT.1','Gudang Lantai 1'],from_location_id:store.id,location_id:guardPost.id}]}),{assets:1,created:0});
  const relocated=(await route(manager,'assets/register/'+chairs[2].id,'','PATCH',{location_name:'Ruang Arsip',row_version:2})).asset;
  assert.equal(relocated.location_name,'Ruang Arsip');
  assert.equal((await one(db,'SELECT notes FROM asset_events WHERE asset_id=?',chairs[2].id)).notes,'Diubah lewat Edit Data Aset · Lokasi: Pos Jaga → Ruang Arsip');
  const editProposal=await route(officer,'assets/register/'+chairs[2].id,'','PATCH',{name:'Kursi PTO',location_id:guardPost.id,row_version:relocated.row_version});
  assert.equal(editProposal.pending,true);assert.equal(editProposal.asset.name,relocated.name);
  await decide(editProposal.event,'APPROVED');
  assert.deepEqual(Object.values(await one(db,'SELECT name,location_id FROM assets WHERE id=?',chairs[2].id)),['Kursi PTO',guardPost.id]);
  assert.equal((await one(db,"SELECT rowsecurity FROM pg_tables WHERE schemaname='portal' AND tablename='asset_event_proposals'")).rowsecurity,true);
  console.log('PASS lokasi baku, persetujuan Cek Cepat, edit petugas dan RLS proposal');

  // Verify release role-assignment SQL on fictitious employees (not production identities).
  const teamMember=async (name,role,number,position=null)=>{
    const employee=await insert(db,'employees',{employee_no:number,full_name:name,employment_status:'AKTIF',joined_on:'2024-01-01'});
    const user=await account(name,role);
    await pg.query('UPDATE public.app_users SET employee_id=$1 WHERE id=$2',[employee.id,user.id]);
    if(position)await insert(db,'employee_placements',{employee_id:employee.id,position_id:position.id,valid_from:'2024-01-01',is_primary:1});
    return {employee,user};
  };
  const unit=await insert(db,'org_units',{code:'TEST-AS',name:'Unit Aset Uji'});
  const it=await insert(db,'positions',{org_unit_id:unit.id,code:'BPB_S_P063',name:'Staf IT Uji'});
  const m1=await teamMember('manager-one','ASET_PIMPINAN','9011'),m2=await teamMember('manager-two','ASET_PIMPINAN','9012');
  const hr=await teamMember('nominated-hr','PERSEDIAAN_PETUGAS','9013'),tech=await teamMember('eligible-it','PERSEDIAAN_PETUGAS','9014',it);
  const superTech=await teamMember('super-it','SUPER_ADMIN','9015',it),other=await teamMember('other-hr','PERSEDIAAN_PETUGAS','9016');
  const roleSql=readFileSync(new URL('./assign-asset-team.sql',import.meta.url),'utf8')
    .split('\\if :apply')[0].replace(/^\\.*$/gm,'')
    .replaceAll(":'manager_one'","'"+m1.employee.id+"'").replaceAll(":'manager_two'","'"+m2.employee.id+"'").replaceAll(":'sdm_officer'","'"+hr.employee.id+"'")+'\nCOMMIT;';
  await pg.exec(roleSql);
  const rolesFor=async member=>(await pg.query("SELECT r.code FROM public.app_user_roles ur JOIN public.app_roles r ON r.id=ur.role_id WHERE ur.user_id=$1 ORDER BY r.code",[member.user.id])).rows.map(r=>r.code);
  assert((await rolesFor(m1)).includes('ASET_PENGELOLA'));assert((await rolesFor(m2)).includes('ASET_PENGELOLA'));
  assert((await rolesFor(hr)).includes('ASET_PETUGAS'));assert((await rolesFor(tech)).includes('ASET_PETUGAS'));
  assert.deepEqual(await rolesFor(superTech),['SUPER_ADMIN']);assert.deepEqual(await rolesFor(other),['PERSEDIAAN_PETUGAS']);
  await pg.exec(roleSql); // idempotent
  assert.equal((await rolesFor(m1)).filter(r=>r==='ASET_PENGELOLA').length,1);
  console.log('PASS penugasan rilis: dua pengelola, SDM terpilih, tim teknis, Super Admin, idempoten');

  // Versi SQL Editor (tanpa psql): pratinjau dan isian keliru tidak mengubah apa pun, hasil akhirnya sama dengan versi psql.
  const editorFile=readFileSync(new URL('./assign-asset-team-editor.sql',import.meta.url),'utf8');
  const editor=async (values,apply=false)=>{
    let sql=editorFile;
    for(const [slot,value] of [['ISI PENGELOLA 1',values[0]],['ISI PENGELOLA 2',values[1]],['ISI PETUGAS SDM',values[2]]]){
      assert.equal(sql.split("'"+slot+"'").length,2);
      sql=sql.replace("'"+slot+"'",()=>"'"+value.replaceAll("'","''")+"'");
    }
    assert.equal(sql.split('false AS terapkan').length,2);
    return (await pg.query(apply?sql.replace('false AS terapkan','true AS terapkan'):sql)).rows;
  };
  const team=[m1,m2,hr,tech,superTech,other],rolesNow=async()=>Promise.all(team.map(rolesFor)),expected=await rolesNow();
  await pg.exec("DELETE FROM public.app_user_roles WHERE role_id IN (SELECT id FROM public.app_roles WHERE code IN ('ASET_PENGELOLA','ASET_PETUGAS')) AND user_id IN ("+team.map(p=>"'"+p.user.id+"'").join(',')+")");
  const cleared=await rolesNow();assert.notDeepEqual(cleared,expected);
  const noAccount=await insert(db,'employees',{employee_no:'9017',full_name:'Tanpa Akun',employment_status:'AKTIF',joined_on:'2024-01-01'});
  await insert(db,'employee_placements',{employee_id:noAccount.id,position_id:it.id,valid_from:'2024-01-01',is_primary:1});
  // Nama, nomor pegawai, dan ID sama-sama diterima; huruf besar/kecil dan spasi ganda diabaikan.
  const names=[' Manager-ONE ','9012',hr.employee.id];
  const preview=await editor(names);
  assert.match(preview[0].hasil,/^PRATINJAU/);
  const status=rows=>Object.fromEntries(rows.filter(r=>r.nama).map(r=>[r.nama,[r.peran,r.hasil]]));
  assert.deepEqual(status(preview),{'manager-one':['ASET_PENGELOLA','Akan diberi peran'],'manager-two':['ASET_PENGELOLA','Akan diberi peran'],'nominated-hr':['ASET_PETUGAS','Akan diberi peran'],
    'eligible-it':['ASET_PETUGAS','Akan diberi peran'],'super-it':['ASET_PETUGAS','Super Admin, tidak perlu peran tambahan'],'Tanpa Akun':['ASET_PETUGAS','Belum punya akun aktif, dilewati']});
  await insert(db,'employees',{employee_no:'9018',full_name:'Manager-One ',employment_status:'AKTIF',joined_on:'2024-01-01'});
  for(const [values,message] of [[['ISI PENGELOLA 1','9012','9013'],/tidak ditemukan/],[['manager-one','9012','9013'],/cocok dengan 2 pegawai/],[['9011','9011','9013'],/lebih dari satu peran/],[['9011','9012','9011'],/lebih dari satu peran/],[['9011','9012','9017'],/belum punya akun portal aktif/]]){
    const rows=await editor(values,true);
    assert.match(rows[0].hasil,/^DIBATALKAN/);assert.match(rows[1].hasil,message);assert(rows.every(r=>r.id_penugasan===null));
  }
  assert.deepEqual(await rolesNow(),cleared);
  const applied=await editor(['9011','9012','9013'],true);
  assert.equal(applied[0].hasil,'SELESAI: 4 peran diberikan.');assert.equal(applied.filter(r=>r.id_penugasan).length,4);
  assert.deepEqual(await rolesNow(),expected);
  assert.equal((await editor(['9011','9012','9013'],true))[0].hasil,'SELESAI: 0 peran diberikan.');
  assert.deepEqual(await rolesNow(),expected);
  console.log('PASS penugasan lewat SQL Editor: pratinjau, isian keliru dibatalkan, hasil sama dengan versi psql');
}finally{await pg.close();rmSync(dir,{recursive:true,force:true});}
