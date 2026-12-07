import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDb, insert, run, one, get, now, today } from '../lib/db.mjs';
import { seedPermissions } from '../lib/auth.mjs';
import { assetRoutes, assetScanToken } from '../lib/assets.mjs';
import { claimFile, fileAllowed } from '../lib/files.mjs';
import { assetFinanceRoutes } from '../lib/inventory.mjs';

function fixture(t) {
 const db=openDb(':memory:');
 t.after(()=>db.close());
 seedPermissions(db);
 function person(role) {
  const user=insert(db,'users',{username:role,password_hash:'test',status:'ACTIVE',must_change_password:0,failed_login_count:0,password_changed_at:now()});
  insert(db,'user_roles',{user_id:user.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',role).id,scope_kind:'ALL'});
  return user;
 }
 const manager=person('ASET_PENGELOLA'), officer=person('ASET_PETUGAS'), outsider=person('PERSEDIAAN_PETUGAS'), finance=person('ASET_KEUANGAN');
 const call=(user,method,path,body={},query={})=>assetRoutes({db,user,p:path.split('/'),method,body,url:new URL('http://local/?'+new URLSearchParams(query))});
 const cat=call(manager,'POST','assets/categories',{code:'06',name:'Aktiva lainnya',life_months:48}).item;
 const sub=call(manager,'POST','assets/subcategories',{category_id:cat.id,code:'27',name:'Penyimpanan data'}).item;
 const location=call(manager,'POST','assets/locations',{name:'Gudang'}).item;
 const body={operation_id:randomUUID(),name:'Flashdisk',acquired_on:'2024-10-12',acquisition_cost:100000,subcategory_id:sub.id,quantity:2,condition:'Baik'};
 return {db,manager,officer,outsider,finance,call,cat,sub,body,location};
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
 const {db,manager,officer,outsider,call,body,location}=fixture(t);
 const a=call(manager,'POST','assets/register',body).rows[0];
 const employee=insert(db,'employees',{employee_no:'0001',full_name:'Pegawai Uji',employment_status:'AKTIF',joined_on:'2024-01-01'});
 const base={asset_id:a.id,event_date:today(),row_version:1};
 assert.throws(()=>call(officer,'POST','assets/events',{...base,kind:'Penyerahan'}),{status:422});
 assert.equal(one(db,'SELECT count(*) n FROM asset_events').n,0);
 call(officer,'POST','assets/events',{...base,kind:'Penyerahan',employee_id:employee.id,location_id:location.id});
 assert.equal(get(db,'assets',a.id).status,'Digunakan');
 assert.equal(get(db,'assets',a.id).employee_id,employee.id);
 assert.throws(()=>call(officer,'POST','assets/events',{...base,kind:'Pengembalian'}),{status:409});
 assert.throws(()=>call(officer,'POST','assets/events',{...base,row_version:2,kind:'Penghapusan'}),{status:422});
 const file=insert(db,'files',{storage_key:randomUUID(),original_name:'berita.pdf',mime_type:'application/pdf',size_bytes:11,checksum:'test',status:'AVAILABLE',uploaded_by:officer.id});
 const request=call(officer,'POST','assets/events',{...base,row_version:2,kind:'Penghapusan',file_ids:[file.id]}).event;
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
});
