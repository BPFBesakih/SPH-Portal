import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDb, insert, run, one, get, now, today } from '../lib/db.mjs';
import { seedPermissions } from '../lib/auth.mjs';
import { assetRoutes, assetScanToken } from '../lib/assets.mjs';
import { claimFile, fileAllowed } from '../lib/files.mjs';
import { assetFinanceRoutes } from '../lib/inventory.mjs';
import { suggestLocations } from '../public/asset-locations.js';

function fixture(t) {
 const db=openDb(':memory:');
 t.after(()=>db.close());
 seedPermissions(db);
 function person(role) {
  const user=insert(db,'users',{username:role,password_hash:'test',status:'ACTIVE',must_change_password:0,failed_login_count:0,password_changed_at:now()});
  insert(db,'user_roles',{user_id:user.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',role).id,scope_kind:'ALL'});
  return user;
 }
 const manager=person('ASET_PENGELOLA'), officer=person('ASET_PETUGAS'), outsider=person('PERSEDIAAN_PETUGAS'), finance=person('ASET_KEUANGAN'), superadmin=person('SUPER_ADMIN');
 const call=(user,method,path,body={},query={})=>assetRoutes({db,user,p:path.split('/'),method,body,url:new URL('http://local/?'+new URLSearchParams(query))});
 const cat=call(manager,'POST','assets/categories',{code:'06',name:'Aktiva lainnya',life_months:48}).item;
 const sub=call(manager,'POST','assets/subcategories',{category_id:cat.id,code:'27',name:'Penyimpanan data'}).item;
 const location=call(manager,'POST','assets/locations',{name:'Gudang'}).item;
 const body={operation_id:randomUUID(),name:'Flashdisk',acquired_on:'2024-10-12',acquisition_cost:100000,subcategory_id:sub.id,quantity:2,condition:'Baik'};
 const approve=(event,user=manager)=>call(user,'POST','assets/events/'+event.id+'/decision',{decision:'APPROVED',row_version:event.row_version}).event;
 return {db,manager,officer,outsider,finance,superadmin,call,approve,cat,sub,body,location};
}

test('Kode per subkategori berurutan, kekal setelah perubahan dan pembatalan, simpan ulang idempoten',t=>{
 const {db,manager,officer,outsider,call,body}=fixture(t);
 run(db,'INSERT INTO asset_code_counters VALUES(?,?,?,?)','BP','06','27',41);
 const batch=call(manager,'POST','assets/register',body);
 assert.deepEqual(batch.rows.map(r=>r.code),['BP.06.27.10.2024.042','BP.06.27.10.2024.043']);
 assert.deepEqual(call(manager,'POST','assets/register',body),batch);
 assert.throws(()=>call(manager,'POST','assets/register',{...body,name:'Lain'}),{status:409});
 const a=batch.rows[0];
 const edited=call(manager,'PATCH','assets/register/'+a.id,{acquired_on:'2023-01-10',row_version:a.row_version}).asset;
 assert.equal(edited.code,a.code);
 assert.throws(()=>call(manager,'PATCH','assets/register/'+a.id,{name:'Stale',row_version:a.row_version}),{status:409});
 call(manager,'POST','assets/register/'+a.id+'/void',{row_version:edited.row_version,reason:'Salah input'});
 assert.throws(()=>call(officer,'GET','assets/scan',{}, {code:a.code}),{status:404});
 const next=call(manager,'POST','assets/register',{...body,quantity:1,acquired_on:'2025-01-01',operation_id:randomUUID()}).rows[0];
 assert.equal(next.code,'BP.06.27.01.2025.044');
 for(const [path,query,field] of [['assets/scan',{code:next.code},'asset'],['assets/register/'+next.id,{},'asset'],['assets/register',{},'rows']]) {
  const response=call(officer,'GET',path,{},query)[field];
  assert.equal(Object.hasOwn(Array.isArray(response)?response[0]:response,'acquisition_cost'),false);
 }
 assert.throws(()=>call(outsider,'GET','assets/register'),{status:403});
 assert.throws(()=>call(officer,'GET','assets/register',{}, {export:'1'}),{status:403});
 assert.equal(call(manager,'GET','assets/register',{}, {export:'1',page_size:'1'}).rows.length,2);
});

test('Scan mengenali kode lama dan ID tanpa mencocokkan potongan kode',t=>{
 const {db,manager,call,body}=fixture(t);
 const a=call(manager,'POST','assets/register',body).rows[0];
 run(db,'UPDATE assets SET code=?,barcode=?,legacy_id=? WHERE id=?','MO.06.47.01-2017.001','MO.06.47.01-2017.001','92',a.id);
 assert.throws(()=>call(manager,'GET','assets/scan',{}, {code:'MO.06.47'}),{status:404});
 for (const code of ['MO.06.47.01-2017.001','https://vendor.example/aset/92','https://vendor.example/scan?code=MO.06.47.01-2017.001']) {
  assert.equal(call(manager,'GET','assets/scan',{}, {code,ownership:'REGULER'}).asset.id,a.id);
 }
 assert.throws(()=>assetScanToken('https://vendor.example/92?id=97'),{status:422});
 assert.throws(()=>assetScanToken('https://vendor.example/'),{status:422});
});

test('Serah terima atomik, bukti privat dan persetujuan penghapusan terikat pada riwayat',t=>{
 const {db,manager,officer,outsider,call,approve,body,location}=fixture(t);
 const a=call(manager,'POST','assets/register',body).rows[0];
 const employee=insert(db,'employees',{employee_no:'0001',full_name:'Pegawai Uji',employment_status:'AKTIF',joined_on:'2024-01-01'});
 const base={asset_id:a.id,event_date:today(),row_version:1};
 assert.throws(()=>call(officer,'POST','assets/events',{...base,kind:'Penyerahan'}),{status:422});
 assert.equal(one(db,'SELECT count(*) n FROM asset_events').n,0);
 const handover=call(officer,'POST','assets/events',{...base,kind:'Penyerahan',employee_id:employee.id,location_id:location.id});
 assert.equal(handover.event.decision,'PENDING');assert.equal(get(db,'assets',a.id).status,'Tersedia');
 approve(handover.event);
 assert.equal(get(db,'assets',a.id).status,'Digunakan');
 assert.equal(get(db,'assets',a.id).employee_id,employee.id);
 assert.throws(()=>call(officer,'POST','assets/events',{...base,kind:'Pengembalian'}),{status:409});
 assert.throws(()=>call(officer,'POST','assets/events',{...base,row_version:get(db,'assets',a.id).row_version,kind:'Penghapusan'}),{status:422});
 const file=insert(db,'files',{storage_key:randomUUID(),original_name:'berita.pdf',mime_type:'application/pdf',size_bytes:11,checksum:'test',status:'AVAILABLE',uploaded_by:officer.id});
 const request=call(officer,'POST','assets/events',{...base,row_version:get(db,'assets',a.id).row_version,kind:'Penghapusan',file_ids:[file.id]}).event;
 assert.equal(get(db,'assets',a.id).status,'Digunakan');
 assert.equal(fileAllowed(db,officer,file.id),true);
 assert.equal(fileAllowed(db,outsider,file.id),false);
 assert.throws(()=>claimFile(db,officer,file.id),{status:422});
 assert.throws(()=>call(officer,'POST','assets/events/'+request.id+'/decision',{decision:'APPROVED',row_version:1}),{status:403});
 call(manager,'POST','assets/events/'+request.id+'/decision',{decision:'APPROVED',row_version:1});
 assert.equal(get(db,'assets',a.id).status,'Dihapuskan');
 assert.equal(get(db,'assets',a.id).retired_on,today());
 assert.throws(()=>call(manager,'POST','assets/events/'+request.id+'/decision',{decision:'APPROVED',row_version:1}),{status:409});
 assert.equal(call(officer,'GET','assets/events',{}, {asset_id:a.id}).rows.find(r=>r.kind==='Penghapusan').files[0].id,file.id);
});

test('persetujuan kehilangan atau penghapusan menjaga periode penyusutan tertutup dan dapat ditolak',t=>{
 const {db,manager,officer,finance,call,body}=fixture(t);
 const [lost,disposed]=call(manager,'POST','assets/register',body).rows;
 const pending=(asset,event_date,kind)=>insert(db,'asset_events',{
  asset_id:asset.id,event_date,kind,decision:'PENDING',recorded_by:officer.id
 });
 const loss=pending(lost,'2024-11-30','Hilang');
 const disposal=pending(disposed,'2024-12-15','Penghapusan');
 assetFinanceRoutes({db,user:finance,p:['assets','depreciation','close'],method:'POST',body:{month:'2024-12'},url:new URL('http://local/')});
 for (const event of [loss,disposal]) {
  const path='assets/events/'+event.id+'/decision';
  assert.throws(()=>call(manager,'POST',path,{decision:'APPROVED',row_version:event.row_version}),
   {status:409,message:'Tanggal keluar memengaruhi periode penyusutan yang telah ditutup.'});
  assert.equal(get(db,'assets',event.asset_id).retired_on,null);
  assert.equal(get(db,'asset_events',event.id).decision,'PENDING');
  const rejected=call(manager,'POST',path,{decision:'REJECTED',row_version:event.row_version,reason:'Periode telah ditutup'});
  assert.equal(rejected.event.decision,'REJECTED');
 }
 assert.equal(one(db,'SELECT count(*) n FROM asset_depreciation_snapshots WHERE month=?','2024-12').n,2);
});

test('Daftar Aset dapat diurutkan dari yang terakhir diinput, termasuk data impor dengan waktu input platform lama',t=>{
 const {db,manager,officer,call,body}=fixture(t);
 const [first,second]=call(manager,'POST','assets/register',body).rows;
 const late=call(manager,'POST','assets/register',{...body,quantity:1,acquired_on:'2020-01-01',operation_id:randomUUID()}).rows[0];
 run(db,'UPDATE assets SET created_at=? WHERE id IN (?,?)','2026-12-01T02:00:00.000Z',first.id,second.id);
 run(db,'UPDATE assets SET created_at=? WHERE id=?','2026-12-07T01:15:00.000Z',late.id);
 assert.deepEqual(call(officer,'GET','assets/register').rows.map(r=>r.id),[first.id,second.id,late.id].sort((a,b)=>{
  const code=id=>[first,second,late].find(r=>r.id===id).code;return code(a).localeCompare(code(b));
 }));
 const latest=call(officer,'GET','assets/register',{},{sort:'latest'});
 assert.deepEqual(latest.rows.map(r=>r.id),[late.id,second.id,first.id]);
 assert.equal(latest.rows[0].created_at,'2026-12-07T01:15:00.000Z');
 assert.deepEqual(call(officer,'GET','assets/register',{},{sort:'latest',page_size:'1',page:'2'}).rows.map(r=>r.id),[second.id]);
 assert.deepEqual(call(manager,'GET','assets/register',{},{sort:'latest',export:'1'}).rows.map(r=>r.id),[late.id,second.id,first.id]);
 assert.throws(()=>call(officer,'GET','assets/register',{},{sort:'harga'}),/Urutan tidak valid/);
 // Aset impor tanpa waktu input di platform lama mendapat waktu impor (teks PostgreSQL now()::text, tanpa "T").
 // Waktunya tidak tercatat: tampil paling akhir dengan input_at kosong, bukan sebagai aset terbaru.
 run(db,'UPDATE assets SET legacy_id=?,created_at=? WHERE id=?','901','2026-12-07 02:55:12.123456+00',first.id);
 run(db,'UPDATE assets SET legacy_id=?,created_at=? WHERE id=?','902','2026-12-03T08:00:00.000000Z',second.id);
 const imported=call(officer,'GET','assets/register',{},{sort:'latest'}).rows;
 assert.deepEqual(imported.map(r=>r.id),[late.id,second.id,first.id]);
 assert.deepEqual(imported.map(r=>r.input_at),['2026-12-07T01:15:00.000Z','2026-12-03T08:00:00.000000Z',null]);
 assert.equal(call(officer,'GET','assets/register/'+first.id).asset.input_at,null);
 assert.deepEqual(call(manager,'GET','assets/register',{},{sort:'latest',export:'1'}).rows.map(r=>r.id),[late.id,second.id,first.id]);
});

test('Nama Pengguna diketik bebas, ditautkan ke pegawai bila namanya cocok, dan perubahan lewat Edit tercatat di History',t=>{
 const {db,manager,officer,call,body}=fixture(t);
 const employee=insert(db,'employees',{employee_no:'0007',full_name:'Ni Made Ayu',employment_status:'AKTIF',joined_on:'2024-01-01'});
 const histories=id=>call(officer,'GET','assets/events',{},{asset_id:id}).rows;
 // Nama di luar daftar pegawai tetap tersimpan sebagai teks; status awal harus Digunakan.
 assert.throws(()=>call(manager,'POST','assets/register',{...body,quantity:1,holder_name:'Ruang Rapat',status:'Tersedia',operation_id:randomUUID()}),/Nama Pengguna/);
 const free=call(manager,'POST','assets/register',{...body,quantity:1,holder_name:'  Ruang   Rapat ',status:'Digunakan',operation_id:randomUUID()}).rows[0];
 assert.deepEqual([free.employee_id,free.employee_name,free.status],[null,'Ruang Rapat','Digunakan']);
 // Nama yang sama dengan pegawai aktif (tanpa memperhatikan huruf besar) ditautkan ke pegawai tersebut.
 const linked=call(manager,'POST','assets/register',{...body,quantity:1,holder_name:'ni made AYU',status:'Digunakan',operation_id:randomUUID()}).rows[0];
 assert.deepEqual([linked.employee_id,linked.employee_name],[employee.id,'Ni Made Ayu']);
 // Edit: ganti nama → Penyerahan otomatis hari ini dengan catatan dari/ke.
 const moved=call(manager,'PATCH','assets/register/'+free.id,{holder_name:'Ni Made Ayu',row_version:free.row_version}).asset;
 assert.deepEqual([moved.employee_id,moved.employee_name,moved.status],[employee.id,'Ni Made Ayu','Digunakan']);
 let [event]=histories(free.id);
 assert.deepEqual([event.kind,event.event_date,event.notes,event.employee_id],['Penyerahan',today(),'Diubah lewat Edit Data Aset · Pengguna: Ruang Rapat → Ni Made Ayu',employee.id]);
 // Edit tanpa mengubah nama tidak menambah riwayat.
 const same=call(manager,'PATCH','assets/register/'+free.id,{name:'Proyektor',holder_name:'Ni Made Ayu',row_version:moved.row_version}).asset;
 assert.equal(histories(free.id).length,1);
 // Edit: kosongkan nama → Pengembalian, status Tersedia.
 const cleared=call(manager,'PATCH','assets/register/'+free.id,{holder_name:'',row_version:same.row_version}).asset;
 assert.deepEqual([cleared.employee_id,cleared.employee_name,cleared.status],[null,null,'Tersedia']);
 assert.equal(histories(free.id).find(e=>e.kind==='Pengembalian').notes,'Diubah lewat Edit Data Aset · Pengguna: Ni Made Ayu → —');
 // Data lama berupa teks yang sama dengan nama pegawai ditautkan diam-diam saat disimpan ulang, tanpa riwayat baru.
 run(db,"UPDATE assets SET employee_id=NULL,legacy_employee='NI MADE AYU' WHERE id=?",linked.id);
 const relinked=call(manager,'PATCH','assets/register/'+linked.id,{holder_name:'NI MADE AYU',row_version:get(db,'assets',linked.id).row_version}).asset;
 assert.equal(relinked.employee_id,employee.id);
 assert.equal(histories(linked.id).length,0);
 // Tambah Riwayat Penyerahan menerima nama bebas dan tidak mewajibkan lokasi tujuan.
 call(manager,'POST','assets/events',{asset_id:free.id,kind:'Penyerahan',event_date:today(),holder_name:'Tamu Pura',notes:'Dipinjam',row_version:cleared.row_version});
 const handed=get(db,'assets',free.id);
 assert.deepEqual([handed.employee_id,handed.legacy_employee,handed.status],[null,'Tamu Pura','Digunakan']);
 assert(histories(free.id).some(e=>e.kind==='Penyerahan' && e.notes==='Dipinjam · Pengguna: — → Tamu Pura'));
 // Petugas mengajukan perubahan; data resmi tetap.
 const proposed=call(officer,'PATCH','assets/register/'+free.id,{holder_name:'Lain',row_version:handed.row_version});
 assert.equal(proposed.pending,true);assert.equal(get(db,'assets',free.id).legacy_employee,'Tamu Pura');
 call(manager,'POST','assets/events/'+proposed.event.id+'/decision',{decision:'APPROVED',row_version:proposed.event.row_version});
 assert.equal(get(db,'assets',free.id).legacy_employee,'Lain');
});

test('Nama Pengguna: nama pegawai berspasi ganda tetap cocok, tanda strip berarti kosong, dan pengosongan selalu tercatat di History',t=>{
 const {db,manager,officer,call,body}=fixture(t);
 const histories=id=>call(officer,'GET','assets/events',{},{asset_id:id}).rows;
 const create=extra=>call(manager,'POST','assets/register',{...body,quantity:1,operation_id:randomUUID(),...extra}).rows[0];
 // Data pegawai dengan spasi ganda dan spasi di tepi tetap cocok dengan nama yang diketik normal (dan sebaliknya).
 const spaced=insert(db,'employees',{employee_no:'0101',full_name:' I  Wayan   Sudi ',employment_status:'AKTIF',joined_on:'2024-01-01'});
 const linked=create({holder_name:'i wayan sudi',status:'Digunakan'});
 assert.deepEqual([linked.employee_id,linked.status],[spaced.id,'Digunakan']);
 assert.equal(create({holder_name:'I   WAYAN  SUDI',status:'Digunakan'}).employee_id,spaced.id);
 // Dua pegawai aktif yang namanya sama setelah dinormalkan tidak ditautkan otomatis.
 insert(db,'employees',{employee_no:'0102',full_name:'Ketut  Rai',employment_status:'AKTIF',joined_on:'2024-01-01'});
 insert(db,'employees',{employee_no:'0103',full_name:'ketut rai',employment_status:'AKTIF',joined_on:'2024-01-01'});
 const twin=create({holder_name:'Ketut Rai',status:'Digunakan'});
 assert.deepEqual([twin.employee_id,twin.employee_name],[null,'Ketut Rai']);
 // Tanda strip berarti tanpa pengguna, sama di Tambah Aset dan Tambah Riwayat.
 const dash=create({holder_name:' -- ',status:'Tersedia'});
 assert.deepEqual([dash.employee_id,dash.employee_name,dash.status],[null,null,'Tersedia']);
 assert.throws(()=>create({holder_name:'-',status:'Digunakan'}),/Isi Nama Pengguna/);
 assert.throws(()=>call(officer,'POST','assets/events',{asset_id:dash.id,kind:'Penyerahan',event_date:today(),holder_name:'-',row_version:dash.row_version}),/Isi pengguna tujuan/);
 // Data lama bernama pengguna tetapi berstatus Tersedia/Perbaikan: mengosongkan nama lewat Edit tetap mencatat Pengembalian,
 // status tidak diubah.
 for (const status of ['Tersedia','Perbaikan']) {
  const old=create({});
  run(db,"UPDATE assets SET legacy_employee='Ruang Rapat',status=?,row_version=row_version+1 WHERE id=?",status,old.id);
  const cleared=call(manager,'PATCH','assets/register/'+old.id,{holder_name:'',row_version:get(db,'assets',old.id).row_version}).asset;
  assert.deepEqual([cleared.employee_id,cleared.employee_name,cleared.status],[null,null,status]);
  const [event]=histories(old.id);
  assert.deepEqual([event.kind,event.event_date,event.notes,event.employee_id,event.decision],
   ['Pengembalian',today(),'Diubah lewat Edit Data Aset · Pengguna: Ruang Rapat → — · Status tetap '+status,null,'APPROVED']);
  assert.equal(one(db,"SELECT count(*) n FROM audit_events WHERE action='RECORD' AND object_type='asset_events' AND object_key=?",event.id).n,1);
 }
 // Aset Digunakan tetap kembali ke Tersedia seperti sebelumnya.
 const used=create({holder_name:'Tamu',status:'Digunakan'});
 const back=call(manager,'PATCH','assets/register/'+used.id,{holder_name:'-',row_version:used.row_version}).asset;
 assert.deepEqual([back.employee_name,back.status],[null,'Tersedia']);
 assert.equal(histories(used.id)[0].notes,'Diubah lewat Edit Data Aset · Pengguna: Tamu → —');
});

test('Hilang Barcode: laporan terpisah dari aset, foto privat, tindak lanjut hanya Pengelola',t=>{
 const {db,manager,officer,outsider,finance,call,body}=fixture(t);
 const a=call(manager,'POST','assets/register',{...body,quantity:1}).rows[0];
 const file=(owner,mime='image/jpeg')=>insert(db,'files',{storage_key:randomUUID(),original_name:'barang.jpg',mime_type:mime,size_bytes:32,checksum:'test',status:'AVAILABLE',uploaded_by:owner.id});
 const photo=file(officer),path='assets/barcode-reports';
 const b={description:'  Kursi kerja hitam  ',location:'  Sekretariat  ',holder_name:'',file_id:photo.id};
 for(const invalid of [{description:' '},{location:''},{file_id:''},{file_id:file(officer,'application/pdf').id},{holder_name:'a'.repeat(201)}]){
  assert.throws(()=>call(officer,'POST',path,{...b,...invalid}),{status:422});
 }
 assert.throws(()=>call(officer,'POST',path,{...b,file_id:file(manager).id}),{status:403});
 assert.throws(()=>call(outsider,'GET',path),{status:403});
 assert.throws(()=>call(finance,'POST',path,b),{status:403});
 assert.equal(one(db,'SELECT count(*) n FROM asset_barcode_reports').n,0);
 const report=call(officer,'POST',path,b).report;
 assert.equal(report.status,'OPEN');
 assert.deepEqual([report.description,report.location,report.holder_name,report.reported_by],['Kursi kerja hitam','Sekretariat',null,officer.id]);
 assert.equal(call(officer,'POST',path,b).report.id,report.id);
 assert.throws(()=>call(officer,'POST',path,{...b,description:'Lain'}),{status:409});
 assert.equal(fileAllowed(db,manager,photo.id),true);
 assert.equal(fileAllowed(db,officer,photo.id),true);
 assert.equal(fileAllowed(db,outsider,photo.id),false);
 assert.throws(()=>claimFile(db,officer,photo.id),{status:422});
 const list=call(manager,'GET',path,{}, {q:'SEKRETARIAT'});
 assert.deepEqual([list.total,list.open_count,list.rows[0].id,list.rows[0].reporter_name],[1,1,report.id,officer.username]);
 assert.equal(call(manager,'GET',path,{}, {q:'tempat lain'}).total,0);
 assert.throws(()=>call(officer,'POST',path+'/'+report.id+'/resolve',{row_version:1,resolution_note:'Cetak ulang'}),{status:403});
 assert.throws(()=>call(manager,'POST',path+'/'+report.id+'/resolve',{row_version:1,resolution_note:''}),{status:422});
 assert.throws(()=>call(manager,'POST',path+'/'+report.id+'/resolve',{row_version:99,resolution_note:'Cetak ulang'}),{status:409});
 const resolved=call(manager,'POST',path+'/'+report.id+'/resolve',{row_version:1,resolution_note:'Label dicetak dan dipasang'}).report;
 assert.equal(resolved.status,'RESOLVED');assert.equal(resolved.resolved_by,manager.id);assert.ok(resolved.resolved_at);
 assert.equal(call(manager,'GET',path).total,0);
 assert.equal(call(manager,'GET',path,{}, {status:'RESOLVED'}).rows[0].resolution_note,'Label dicetak dan dipasang');
 assert.equal(call(manager,'GET',path,{}, {status:'ALL'}).total,1);
 assert.throws(()=>call(manager,'POST',path+'/'+report.id+'/resolve',{row_version:2,resolution_note:'Ulang'}),{status:409});
 assert.equal(get(db,'assets',a.id).status,a.status);
 assert.equal(get(db,'assets',a.id).row_version,a.row_version);
 assert.equal(one(db,'SELECT count(*) n FROM asset_events').n,0);
 assert.equal(one(db,"SELECT count(*) n FROM audit_events WHERE object_type='asset_barcode_reports'").n,2);
});

test('Hasil inventarisasi memiliki empat pilihan dan kehilangan tetap melalui persetujuan',t=>{
 const {db,manager,officer,call,body,location}=fixture(t);
 const asset=call(manager,'POST','assets/register',{...body,quantity:1,location_id:location.id}).rows[0];
 const detail=()=>call(officer,'GET','assets/register/'+asset.id).asset;
 const list=result=>call(officer,'GET','assets/register',{}, {inspection_result:result}).rows;
 const event=(kind,condition)=>call(kind==='Hilang'?officer:manager,'POST','assets/events',{asset_id:asset.id,kind,condition,event_date:today(),row_version:detail().row_version}).event;
 assert.equal(detail().pending_loss,0);
 assert.equal(list('Baik').length,1);
 event('Pengecekan','Rusak Ringan');assert.equal(detail().condition,'Rusak Ringan');assert.equal(list('Rusak Ringan').length,1);
 event('Pengecekan','Rusak Berat');assert.equal(detail().condition,'Rusak Berat');assert.equal(list('Rusak Berat').length,1);
 const prior=detail();
 const pending=event('Hilang',null);
 assert.equal(pending.decision,'PENDING');assert.equal(pending.condition,null);
 assert.equal(detail().pending_loss,1);
 assert.equal(call(officer,'GET','assets/scan',{}, {code:asset.code}).asset.pending_loss,1);
 assert.deepEqual([detail().status,detail().condition,detail().location_id,detail().retired_on],[prior.status,prior.condition,prior.location_id,prior.retired_on]);
 assert.equal(list('Hilang')[0].id,asset.id);assert.equal(list('Rusak Berat').length,0);
 assert.equal(call(officer,'GET','assets/register',{}, {condition:'Rusak Berat'}).total,1); // filter kondisi fisik lama
 const decide=(h,decision,reason)=>call(manager,'POST','assets/events/'+h.id+'/decision',{decision,reason,row_version:h.row_version});
 assert.throws(()=>call(officer,'POST','assets/events/'+pending.id+'/decision',{decision:'APPROVED',row_version:pending.row_version}),{status:403});
 decide(pending,'REJECTED','Barang ditemukan');
 assert.equal(detail().pending_loss,0);assert.equal(list('Hilang').length,0);assert.equal(list('Rusak Berat').length,1);
 const second=event('Hilang',null);
 decide(second,'APPROVED');
 assert.equal(detail().status,'Hilang');assert.equal(detail().pending_loss,0);assert.equal(list('Hilang').length,1);
 assert.equal(detail().condition,'Rusak Berat'); // histori kondisi fisik tidak disamarkan.
 assert.equal(get(db,'assets',asset.id).retired_on,today());
});

test('Lokasi di Edit Data Aset: mengikuti daftar baku, tercatat di History, dan lokasi baru hanya dari Pengelola',t=>{
 const {db,manager,officer,call,body,location}=fixture(t);
 const histories=id=>call(officer,'GET','assets/events',{},{asset_id:id}).rows;
 const a=call(manager,'POST','assets/register',{...body,quantity:1,location_name:' gudang '}).rows[0];
 assert.deepEqual([a.location_id,a.location_name],[location.id,'Gudang']);
 // Lokasi yang sama tidak menambah riwayat.
 const same=call(manager,'PATCH','assets/register/'+a.id,{location_id:location.id,row_version:a.row_version}).asset;
 assert.equal(histories(a.id).length,0);
 // Nama baru dari Pengelola masuk ke daftar satu kali saja, walau ditulis dengan huruf dan spasi berbeda.
 const moved=call(manager,'PATCH','assets/register/'+a.id,{location_name:'Ruang  Rapat',row_version:same.row_version}).asset;
 assert.equal(moved.location_name,'Ruang Rapat');
 const [event]=histories(a.id);
 assert.deepEqual([event.kind,event.event_date,event.notes,event.from_location_id,event.location_id,event.decision],
  ['Pindah Lokasi',today(),'Diubah lewat Edit Data Aset · Lokasi: Gudang → Ruang Rapat',location.id,moved.location_id,'APPROVED']);
 const other=call(manager,'POST','assets/register',{...body,quantity:1,location_name:'RUANG RAPAT',operation_id:randomUUID()}).rows[0];
 assert.equal(other.location_id,moved.location_id);
 assert.equal(one(db,'SELECT count(*) n FROM asset_locations').n,2);
 assert.throws(()=>call(manager,'POST','assets/locations',{name:'ruang rapat'}),{status:409});
 // Kondisi dan status tetap hanya lewat riwayat; petugas hanya dapat mengajukan lokasi yang dikenal.
 assert.throws(()=>call(manager,'PATCH','assets/register/'+a.id,{condition:'Rusak Berat',row_version:moved.row_version}),/status atau kondisi/);
 assert.throws(()=>call(officer,'PATCH','assets/register/'+a.id,{location_name:'Ruang entah',row_version:moved.row_version}),/belum ada di daftar/);
 // Lokasi dan Nama Pengguna yang diubah bersama menghasilkan dua riwayat; pengosongan lokasi juga tercatat.
 const both=call(manager,'PATCH','assets/register/'+a.id,{location_id:null,holder_name:'Tamu',row_version:moved.row_version}).asset;
 assert.deepEqual([both.location_name,both.employee_name,both.status],[null,'Tamu','Digunakan']);
 assert.deepEqual(histories(a.id).map(e=>e.kind).sort(),['Penyerahan','Pindah Lokasi','Pindah Lokasi']);
 assert(histories(a.id).some(e=>e.notes==='Diubah lewat Edit Data Aset · Lokasi: Ruang Rapat → —'));
 // Selama ada laporan kehilangan yang menunggu, lokasi tidak bisa diubah.
 call(officer,'POST','assets/events',{asset_id:a.id,kind:'Hilang',event_date:today(),row_version:both.row_version});
 assert.throws(()=>call(manager,'PATCH','assets/register/'+a.id,{location_id:location.id,row_version:get(db,'assets',a.id).row_version}),{status:409});
});

test('Cek Cepat: kondisi, lokasi dan pengguna tersimpan sekali kirim, untuk aset BP dan Pemda',t=>{
 const {db,manager,officer,call,approve,body,location}=fixture(t);
 const employee=insert(db,'employees',{employee_no:'0008',full_name:'Ni Luh Sari',employment_status:'AKTIF',joined_on:'2024-01-01'});
 const room=call(manager,'POST','assets/locations',{name:'Ruang Arsip'}).item;
 const a=call(manager,'POST','assets/register',{...body,quantity:1,location_id:location.id}).rows[0];
 const check=(asset,extra)=>{
  const response=call(officer,'POST','assets/events',{asset_id:asset.id,kind:'Pengecekan',event_date:today(),row_version:asset.row_version,...extra});
  assert.equal(response.pending,true);assert.equal(response.asset.condition,asset.condition);
  approve(response.event);
  return {...response,asset:call(officer,'GET','assets/register/'+asset.id).asset};
 };
 const {event,asset}=check(a,{condition:'Rusak Ringan',location_id:room.id,holder_name:'ni luh sari',notes:'Roda patah'});
 assert.deepEqual([asset.condition,asset.location_name,asset.employee_id,asset.status,asset.last_checked_on],['Rusak Ringan','Ruang Arsip',employee.id,'Digunakan',today()]);
 assert.equal(event.notes,'Roda patah · Lokasi: Gudang → Ruang Arsip');
 assert.equal(event.recorded_by,officer.id);
 assert.equal(Object.hasOwn(asset,'acquisition_cost'),false); // petugas tetap tidak menerima harga
 const rows=()=>call(officer,'GET','assets/events',{},{asset_id:a.id}).rows;
 assert.equal(rows().find(e=>e.kind==='Penyerahan').notes,'Diubah lewat Cek Cepat · Pengguna: — → Ni Luh Sari');
 // Kiriman ulang karena sinyal putus ditolak tanpa mencatat dua kali.
 assert.throws(()=>check(a,{condition:'Rusak Ringan',location_id:room.id,holder_name:'ni luh sari'}),{status:409});
 assert.equal(rows().length,2);
 // Tanpa perubahan lokasi dan pengguna, hanya satu Pengecekan tanpa catatan perpindahan.
 const again=check(asset,{condition:'Baik',location_id:room.id});
 assert.deepEqual([again.event.notes,again.asset.location_id,again.asset.employee_id],[null,room.id,employee.id]);
 // Petugas tidak bisa menambah lokasi di luar daftar, dan penolakannya tidak menyimpan apa pun.
 assert.throws(()=>check(again.asset,{condition:'Baik',location_name:'Ruang Entah',holder_name:'Lain'}),/belum ada di daftar/);
 assert.equal(get(db,'assets',a.id).row_version,again.asset.row_version);
 assert.equal(rows().length,3);
 // Barang dalam perbaikan tidak bisa berganti pengguna lewat pengecekan; seluruh kiriman dibatalkan.
 const repair=call(manager,'POST','assets/events',{asset_id:a.id,kind:'Perbaikan',event_date:today(),row_version:again.asset.row_version}).asset;
 assert.throws(()=>check(repair,{condition:'Baik',holder_name:'Tamu'}),/perbaikan/);
 assert.equal(rows().length,4);
 // Aset Pemda hasil impor dipindai tanpa memilih kelompok dan memakai lokasi yang sama.
 const cat=call(manager,'POST','assets/categories',{ownership:'PEMDA',code:'08',name:'Aktiva Pemda',life_months:48}).item;
 const sub=call(manager,'POST','assets/subcategories',{ownership:'PEMDA',category_id:cat.id,code:'22',name:'Lampu'}).item;
 insert(db,'assets',{ownership:'PEMDA',code:'PEMDA.08.22.569',barcode:'PEMDA.08.22.569',name:'Lampu taman',category_id:cat.id,subcategory_id:sub.id,acquired_on:'2020-01-01',acquisition_cost:0,life_months:48,status:'Tersedia',condition:'Baik',legacy_id:'p1',legacy_location:'R. Arsip'});
 const lamp=call(officer,'GET','assets/scan',{}, {code:'PEMDA.08.22.569'}).asset;
 assert.deepEqual([lamp.ownership,lamp.location_id,lamp.location_name],['PEMDA',null,'R. Arsip']);
 const done=check(lamp,{condition:'Baik',location_id:room.id});
 assert.deepEqual([done.asset.location_name,done.event.notes],['Ruang Arsip','Lokasi: R. Arsip → Ruang Arsip']);
});

test('Penulisan lokasi lama dihubungkan ke daftar baku tanpa kehilangan teks asli, dan bisa diperbaiki',t=>{
 const {db,manager,officer,call,cat,sub,location}=fixture(t);
 const imported=(n,text,extra={})=>insert(db,'assets',{ownership:'REGULER',code:'BP.06.27.10-2023.'+n,barcode:'BP.06.27.10-2023.'+n,name:'Kursi '+n,category_id:cat.id,subcategory_id:sub.id,
  acquired_on:'2023-10-01',acquisition_cost:1000,life_months:48,status:'Tersedia',condition:'Baik',legacy_id:'l'+n,legacy_location:text,...extra});
 const ids=['001','002','003','004','005'].map((n,i)=>imported(n,['GUDANG','Gudang ','Ruang Rapat Lt 1','R. Rapat lt.1',null][i]).id);
 imported('006','GUDANG',{voided_at:now(),void_reason:'uji'});
 const texts=(status='OPEN')=>call(manager,'GET','assets/location-texts',{},{status});
 assert.deepEqual(texts().rows.map(r=>[r.text,r.total,r.pemda]),[['GUDANG',1,0],['Gudang ',1,0],['R. Rapat lt.1',1,0],['Ruang Rapat Lt 1',1,0]]);
 assert.deepEqual(texts().totals,{assets:5,linked:0,blank:1});
 assert.throws(()=>call(officer,'GET','assets/location-texts'),{status:403});
 const link=(user,links)=>call(user,'POST','assets/location-links',{links});
 assert.throws(()=>link(officer,[{texts:['GUDANG'],location_id:location.id}]),{status:403});
 assert.throws(()=>link(manager,[]),{status:422});
 assert.throws(()=>link(manager,[{texts:['GUDANG'],name:' '}]),/Isi lokasi baku/);
 assert.throws(()=>link(manager,[{texts:['GUDANG'],location_id:'tidak-ada'}]),{status:409});
 // Satu penulisan yang tidak dikenal membatalkan seluruh kiriman.
 assert.throws(()=>link(manager,[{texts:['GUDANG'],location_id:location.id},{texts:['Tidak ada'],name:'Lain'}]),{status:409});
 assert.equal(texts().totals.linked,0);assert.equal(one(db,'SELECT count(*) n FROM asset_locations').n,1);
 assert.deepEqual(link(manager,[{texts:['GUDANG','Gudang '],location_id:location.id},{texts:['Ruang Rapat Lt 1','R. Rapat lt.1'],name:'Ruang Rapat Lantai 1'}]),{assets:4,created:1});
 assert.equal(texts().rows.length,0);
 // Saringan Lokasi kini menemukan aset impor; perapian bukan perpindahan barang, jadi tidak masuk History.
 assert.equal(call(officer,'GET','assets/register',{}, {location_id:location.id}).total,2);
 assert.equal(one(db,'SELECT count(*) n FROM asset_events').n,0);
 assert.equal(get(db,'assets',ids[0]).legacy_location,'GUDANG');
 assert.equal(one(db,"SELECT count(*) n FROM audit_events WHERE action='LINK'").n,1);
 // Aset yang lokasinya sudah dikonfirmasi di lapangan tidak ikut berpindah saat hubungan diperbaiki.
 const rapat=get(db,'assets',ids[2]);
 call(manager,'POST','assets/events',{asset_id:rapat.id,kind:'Pengecekan',condition:'Baik',event_date:today(),location_id:rapat.location_id,row_version:rapat.row_version});
 assert.deepEqual(link(manager,[{texts:['R. Rapat lt.1'],from_location_id:rapat.location_id,name:'Ruang Rapat Lantai 2'}]),{assets:1,created:1});
 assert.equal(get(db,'assets',ids[2]).location_id,rapat.location_id);
 assert.equal(call(officer,'GET','assets/register/'+ids[3]).asset.location_name,'Ruang Rapat Lantai 2');
 assert.deepEqual(texts('LINKED').rows.map(r=>[r.text,r.location_name]),[['GUDANG','Gudang'],['Gudang ','Gudang'],['R. Rapat lt.1','Ruang Rapat Lantai 2']]);
 // Edit Data Aset yang memilih nama sama dengan teks lama hanya menautkan, tanpa riwayat.
 const plain=imported('007','gudang');
 call(manager,'PATCH','assets/register/'+plain.id,{location_id:location.id,row_version:1});
 assert.deepEqual([get(db,'assets',plain.id).location_id,one(db,'SELECT count(*) n FROM asset_events WHERE asset_id=?',plain.id).n],[location.id,0]);
});

test('Usulan lokasi baku mengelompokkan penulisan yang setara dan memisahkan lantai yang berbeda',()=>{
 const rows=[['GUDANG LT.1',3],['Gudang Lantai 1',5],['Gudang lantai1',1],['Gudang Lantai 2',2],['R. Rapat',4],['Ruangan Rapat',1],['Sekretariat',9],['Sekertariat',1],['-',1]].map(([text,total])=>({text,total,pemda:0}));
 const groups=suggestLocations(rows,[{id:'x',name:'Ruang Rapat'}]);
 const by=name=>groups.find(g=>g.name===name);
 assert.deepEqual(by('Gudang Lantai 1').texts.map(r=>r.text),['Gudang Lantai 1','GUDANG LT.1','Gudang lantai1']);
 assert.equal(by('Gudang Lantai 1').total,9);
 assert.deepEqual(by('Gudang Lantai 2').texts.map(r=>r.text),['Gudang Lantai 2']);
 assert.deepEqual(by('Gudang Lantai 1').similar,[]); // angka lantai berbeda bukan salah ketik
 assert.deepEqual(by('Ruang Rapat').texts.map(r=>r.text),['R. Rapat','Ruangan Rapat']); // memakai nama yang sudah ada di daftar
 assert.deepEqual([by('Sekretariat').similar,by('Sekertariat').similar],[['Sekertariat'],['Sekretariat']]);
 assert.equal(groups.reduce((sum,g)=>sum+g.texts.length,0),rows.length);
});

test('Pengajuan Edit: satu Pengelola atau Super Admin menyetujui; data resmi, izin dan jejak keputusan dijaga',t=>{
 const {db,manager,superadmin,officer,outsider,call,approve,body,location}=fixture(t);
 const a=call(manager,'POST','assets/register',{...body,quantity:1,location_id:location.id}).rows[0];
 const room=call(manager,'POST','assets/locations',{name:'Ruang IT'}).item;
 assert.throws(()=>call(outsider,'PATCH','assets/register/'+a.id,{name:'Tidak sah',row_version:a.row_version}),{status:403});
 assert.throws(()=>call(officer,'PATCH','assets/register/'+a.id,{acquisition_cost:5,row_version:a.row_version}),{status:403});
 assert.throws(()=>call(officer,'POST','assets/register',{...body,operation_id:randomUUID()}),{status:403});
 const proposal=call(officer,'PATCH','assets/register/'+a.id,{name:'Monitor',location_id:room.id,holder_name:'Tim IT',row_version:a.row_version});
 assert.equal(proposal.pending,true);assert.equal(proposal.event.decision,'PENDING');
 assert.deepEqual([proposal.asset.name,proposal.asset.location_id,proposal.asset.employee_name,proposal.asset.pending_change],[a.name,location.id,null,1]);
 assert.throws(()=>call(officer,'PATCH','assets/register/'+a.id,{name:'Ganda',row_version:proposal.asset.row_version}),{status:409});
 assert.throws(()=>call(manager,'PATCH','assets/register/'+a.id,{name:'Konflik',row_version:proposal.asset.row_version}),{status:409});
 assert.throws(()=>approve(proposal.event,officer),{status:403});
 assert.throws(()=>approve(proposal.event,outsider),{status:403});
 const inbox=call(manager,'GET','assets/events',{},{decision:'PENDING'}).rows;
 assert.equal(inbox.length,1);assert.match(inbox[0].proposal_summary,/Lokasi: Gudang → Ruang IT/);
 assert.match(inbox[0].proposal_summary,/Nama: Flashdisk → Monitor/);
 assert.equal(call(officer,'GET','assets/events',{},{mine:1}).total,1);
 approve(proposal.event,superadmin);
 const after=call(officer,'GET','assets/register/'+a.id).asset;
 assert.deepEqual([after.name,after.location_id,after.employee_name,after.pending_change],['Monitor',room.id,'Tim IT',0]);
 assert.equal(get(db,'asset_events',proposal.event.id).decided_by,superadmin.id);
 assert.throws(()=>approve(proposal.event,manager),{status:409});
 const reject=call(officer,'PATCH','assets/register/'+a.id,{name:'Gagal',row_version:after.row_version});
 call(manager,'POST','assets/events/'+reject.event.id+'/decision',{decision:'REJECTED',reason:'Data tidak sesuai',row_version:reject.event.row_version});
 assert.equal(get(db,'assets',a.id).name,'Monitor');
 const direct=call(superadmin,'PATCH','assets/register/'+a.id,{name:'Monitor Baru',row_version:get(db,'assets',a.id).row_version}).asset;
 assert.equal(direct.name,'Monitor Baru');assert.equal(direct.pending_change,0);
 const stale=call(officer,'PATCH','assets/register/'+a.id,{name:'Usulan lama',row_version:direct.row_version});
 run(db,'UPDATE assets SET row_version=row_version+1 WHERE id=?',a.id);
 assert.throws(()=>approve(stale.event),{status:409});
 assert.equal(get(db,'assets',a.id).name,'Monitor Baru');
});

test('Cek petugas yang sama dengan catatan langsung tersimpan; perubahan disetujui sekaligus per ruangan',t=>{
 const {db,manager,officer,outsider,call,body,location}=fixture(t);
 const room=call(manager,'POST','assets/locations',{name:'Ruang Arsip'}).item;
 const [a,b,c,d,e]=call(manager,'POST','assets/register',{...body,quantity:5,location_id:location.id}).rows;
 const check=(asset,extra={})=>call(officer,'POST','assets/events',{asset_id:asset.id,kind:'Pengecekan',condition:'Baik',event_date:today(),row_version:get(db,'assets',asset.id).row_version,...extra});
 // Tanpa perubahan: tersimpan tanpa pengajuan, atas nama petugas, dan boleh memuat catatan.
 const same=check(a,{location_id:location.id,holder_name:'',notes:'Lengkap'});
 assert.deepEqual([same.pending,same.event.decision,same.event.recorded_by,same.event.notes],[false,'APPROVED',officer.id,'Lengkap']);
 assert.deepEqual([same.asset.last_checked_on,same.asset.pending_change,same.asset.condition],[today(),0,'Baik']);
 assert.equal(one(db,'SELECT count(*) n FROM asset_event_proposals').n,0);
 // Kondisi, lokasi, pengguna, atau tanggal mundur tetap menunggu persetujuan.
 const moved=check(b,{location_id:room.id}), broken=check(c,{condition:'Rusak Berat',location_id:location.id}), held=check(d,{holder_name:'Tamu'});
 for(const r of [moved,broken,held])assert.deepEqual([r.pending,r.event.decision],[true,'PENDING']);
 const yesterday=new Date(Date.parse(today()+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 const fresh=call(manager,'POST','assets/register',{...body,quantity:1,location_id:room.id,operation_id:randomUUID()}).rows[0];
 const back=check(fresh,{event_date:yesterday,backdate_reason:'Dicatat di kertas'});
 assert.equal(back.pending,true);
 const lost=check(e,{kind:'Hilang',condition:undefined});
 // Pengelompokan memakai ruangan yang diusulkan; barang hilang terpisah.
 const rooms=()=>call(manager,'GET','assets/events/rooms').rooms.map(r=>[r.room,r.total,r.pemda]);
 assert.deepEqual(rooms(),[['Gudang',2,0],['Ruang Arsip',2,0]]);
 assert.throws(()=>call(officer,'GET','assets/events/rooms'),{status:403});
 const list=params=>call(manager,'GET','assets/events',{},{decision:'PENDING',...params}).rows.map(r=>r.asset_id).sort();
 assert.deepEqual(list({review:'ROOM',room:'Ruang Arsip'}),[b.id,fresh.id].sort());
 assert.deepEqual(list({review:'SOLO'}),[e.id]);
 const approve=(user,events)=>call(user,'POST','assets/events/approve',{events:events.map(({event})=>({id:event.id,row_version:event.row_version}))});
 assert.throws(()=>approve(officer,[moved]),{status:403});assert.throws(()=>approve(outsider,[moved]),{status:403});
 assert.throws(()=>approve(manager,[]),{status:422});assert.throws(()=>approve(manager,[moved,moved]),{status:422});
 // Barang hilang tidak bisa diselipkan; seluruh kiriman dibatalkan.
 assert.throws(()=>approve(manager,[moved,lost]),/satu per satu/);
 assert.equal(get(db,'assets',b.id).location_id,location.id);
 // Usulan yang datanya sudah berubah dilewati beserta alasannya, sisanya tetap tersimpan.
 run(db,'UPDATE assets SET row_version=row_version+1 WHERE id=?',c.id);
 const result=approve(manager,[moved,broken,held]);
 assert.equal(result.approved,2);
 assert.deepEqual(result.skipped.map(s=>[s.id,s.asset_code]),[[broken.event.id,c.code]]);assert.match(result.skipped[0].reason,/ajukan ulang/);
 assert.deepEqual([get(db,'assets',b.id).location_id,get(db,'assets',c.id).condition,get(db,'assets',d.id).legacy_employee,get(db,'assets',d.id).status],[room.id,'Baik','Tamu','Digunakan']);
 assert.equal(one(db,"SELECT decided_by FROM asset_events WHERE asset_id=? AND kind='Penyerahan'",d.id).decided_by,manager.id);
 // Diulang karena sinyal putus: tidak ada yang tercatat dua kali.
 assert.deepEqual(approve(manager,[moved,held]),{approved:0,skipped:[moved,held].map((r,i)=>({id:r.event.id,asset_code:[b,d][i].code,reason:'Riwayat ini sudah diputuskan.'}))});
 assert.equal(one(db,"SELECT count(*) n FROM asset_events WHERE asset_id=? AND kind='Penyerahan'",d.id).n,1);
 // Menolak tetap wajib beralasan; menyetujui satu pengajuan tidak.
 const decide=(event,extra)=>call(manager,'POST','assets/events/'+event.id+'/decision',{row_version:event.row_version,...extra});
 assert.throws(()=>decide(broken.event,{decision:'REJECTED'}),{status:422});
 decide(broken.event,{decision:'REJECTED',reason:'Ajukan ulang'});decide(lost.event,{decision:'APPROVED',reason:''});
 assert.equal(get(db,'assets',e.id).status,'Hilang');
 assert.deepEqual(rooms(),[['Ruang Arsip',1,0]]);
 // Aset tanpa lokasi muncul sebagai kelompok tersendiri.
 run(db,'UPDATE assets SET location_id=NULL WHERE id=?',a.id);check(a,{condition:'Rusak Ringan'});
 assert.deepEqual(list({review:'ROOM',room:'-'}),[a.id]);
});

test('Setiap ruangan di daftar pengajuan bisa dibuka, termasuk lokasi lama berupa strip atau berspasi tepi',t=>{
 const {db,manager,officer,call,sub}=fixture(t);
 const texts=['-',' -- ',null,'Gudang A\n','\u00a0Gudang A ','Pos - 1'];
 const assets=texts.map((legacy_location,i)=>insert(db,'assets',{ownership:'REGULER',category_id:sub.category_id,subcategory_id:sub.id,code:'BP.06.27.10-2023.80'+i,barcode:'BP.06.27.10-2023.80'+i,
  name:'Kursi '+i,acquired_on:'2023-10-01',acquisition_cost:0,life_months:48,status:'Tersedia',condition:'Baik',legacy_id:'ruang-'+i,legacy_location}));
 for(const a of assets)call(officer,'POST','assets/events',{asset_id:a.id,kind:'Pengecekan',condition:'Rusak Ringan',event_date:today(),row_version:a.row_version});
 // Lokasi baku yang terlanjur bernama "-" juga berarti tanpa lokasi.
 const dash=insert(db,'asset_locations',{name:'-',org_unit_id:null});
 run(db,'UPDATE assets SET location_id=? WHERE id=?',dash.id,assets[0].id);
 const rooms=call(manager,'GET','assets/events/rooms').rooms;
 assert.deepEqual(rooms.map(r=>[r.room,r.total]),[['',3],['Gudang A',2],['Pos - 1',1]]);
 for(const r of rooms)assert.equal(call(manager,'GET','assets/events',{},{decision:'PENDING',review:'ROOM',room:r.room||'-'}).total,r.total);
});

test('Aset salah input bisa dibatalkan setelah pengajuannya ditolak, tetapi tidak bila pengajuan masih terbuka atau riwayatnya berlaku',t=>{
 const {db,manager,officer,call,body}=fixture(t);
 const [a,b]=call(manager,'POST','assets/register',{...body,quantity:2}).rows;
 const version=asset=>get(db,'assets',asset.id).row_version;
 const cancel=asset=>call(manager,'POST','assets/register/'+asset.id+'/void',{reason:'Salah input',row_version:version(asset)});
 const {event}=call(officer,'POST','assets/events',{asset_id:a.id,kind:'Pengecekan',condition:'Rusak Berat',event_date:today(),row_version:version(a)});
 assert.throws(()=>cancel(a),/persetujuan yang terbuka/);
 call(manager,'POST','assets/events/'+event.id+'/decision',{decision:'REJECTED',reason:'Aset salah input',row_version:event.row_version});
 cancel(a);assert.ok(get(db,'assets',a.id).voided_at);
 call(officer,'POST','assets/events',{asset_id:b.id,kind:'Pengecekan',condition:'Baik',event_date:today(),row_version:version(b)});
 assert.throws(()=>cancel(b),/usulan penghapusan/);
});
