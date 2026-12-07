import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb,insert,one,all,now} from '../lib/db.mjs';
import {seedPermissions} from '../lib/auth.mjs';
import {assetFinanceRoutes,monthlyDepreciation} from '../lib/inventory.mjs';

function fixture(t) {
  const db=openDb(':memory:');
  t.after(()=>db.close());
  seedPermissions(db);
  const users={};
  for(const [key,role] of Object.entries({finance:'ASET_KEUANGAN',warehouse:'PERSEDIAAN_PENGELOLA',clerk:'PERSEDIAAN_PETUGAS',officer:'ASET_PETUGAS'})) {
    const user=insert(db,'users',{username:key,password_hash:'test',password_changed_at:now(),status:'ACTIVE',must_change_password:0,failed_login_count:0});
    insert(db,'user_roles',{user_id:user.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',role).id,scope_kind:'ALL'});
    users[key]=user;
  }
  function call(key,path,method='GET',body={},query='') {
    return assetFinanceRoutes({db,user:users[key],p:path.split('/'),method,body,url:new URL('http://local/?'+query)});
  }
  return {db,call};
}
function itemFixture(call) {
  const group=call('warehouse','inventory/groups','POST',{name:'Umum'});
  const category=call('warehouse','inventory/categories','POST',{name:'ATK',group_id:group.id});
  const unit=call('warehouse','inventory/units','POST',{name:'Rim'});
  return call('warehouse','inventory/items','POST',{code:'0019',name:'Kertas',category_id:category.id,unit_id:unit.id,low_stock_threshold:4});
}
function assetFixture(db) {
  const category=insert(db,'asset_categories',{ownership:'REGULER',code:'06',name:'Peralatan',life_months:4});
  const sub=insert(db,'asset_subcategories',{ownership:'REGULER',category_id:category.id,code:'03',name:'Printer'});
  return insert(db,'assets',{ownership:'REGULER',code:'BP.06.03.01.2020.002',barcode:'BP.06.03.01.2020.002',
    category_id:category.id,subcategory_id:sub.id,acquired_on:'2020-01-28',acquisition_cost:401,life_months:4,
    name:'Printer',status:'Tersedia',condition:'Baik'});
}

test('mutasi persediaan idempoten, memeriksa saldo kronologis dan menjaga kartu stok',t=>{
  const {call}=fixture(t),item=itemFixture(call);
  function movement(kind,quantity,day,extra={}) {
    return {item_id:item.id,kind,quantity,occurred_on:'2020-01-'+day,request_id:randomUUID(),...extra};
  }
  const incoming=movement('IN',10,'01');
  assert.equal(call('clerk','inventory/movements','POST',incoming).balance_after,10);
  assert.equal(call('clerk','inventory/movements','POST',incoming).balance_after,10);
  assert.throws(()=>call('clerk','inventory/movements','POST',{...incoming,quantity:1}),/sudah dipakai/);
  const out=call('clerk','inventory/movements','POST',movement('OUT',8,'04'));
  assert.equal(out.balance_after,2);
  assert.throws(()=>call('clerk','inventory/movements','POST',movement('OUT',3,'02')),/tidak mencukupi/);
  call('clerk','inventory/movements','POST',movement('IN',2,'02'));
  const ledger=call('finance','inventory/reports','GET',{},'item_id='+item.id+'&limit=1&export=1');
  assert.deepEqual(ledger.items.map(r=>[r.delta,r.balance_before,r.balance_after]),[[10,0,10],[2,10,12],[-8,12,4]]);
  assert.equal(call('warehouse','inventory/items','GET',{},'low=1').total,1);
  assert.equal(call('warehouse','inventory/items/'+item.id).balance,4);
  assert.throws(()=>call('clerk','inventory/movements','POST',movement('ADJUST',4,'05',{note:'Koreksi'})),/akses/i);
  assert.throws(()=>call('warehouse','inventory/movements','POST',movement('OPNAME',1,'05')),/Alasan/);
  call('warehouse','inventory/movements','POST',movement('OPNAME',3,'05',{note:'Hitung fisik'}));
  assert.throws(()=>call('clerk','inventory/movements','POST',movement('IN',1,'04')),/opname/);
  const reversal={note:'Pencatatan keluar keliru',request_id:randomUUID()};
  const reversed=call('warehouse','inventory/movements/'+out.id+'/reverse','POST',reversal);
  assert.equal(reversed.balance_after,11);
  assert.equal(call('warehouse','inventory/movements/'+out.id+'/reverse','POST',reversal).id,reversed.id);
  assert.throws(()=>call('warehouse','inventory/movements/'+out.id+'/reverse','POST',{...reversal,request_id:randomUUID()}),/sudah dibalik/);
  assert.throws(()=>call('clerk','inventory/movements','GET',{},'export=1'),/akses/i);
});
test('satuan barang terkunci setelah mutasi, termasuk ketika saldo kembali nol',t=>{
  const {call}=fixture(t),item=itemFixture(call),path='inventory/items/'+item.id;
  const unit=call('warehouse','inventory/units','POST',{name:'Lembar'});
  assert.equal(Boolean(call('warehouse',path).unit_locked),false);
  assert.equal(call('warehouse',path,'PATCH',{unit_id:unit.id,row_version:item.row_version}).unit_id,unit.id);
  for(const kind of ['IN','OUT']) {
    call('clerk','inventory/movements','POST',{item_id:item.id,kind,quantity:10,request_id:randomUUID()});
    const current=call('warehouse',path);
    assert.equal(current.balance,kind==='IN'?10:0);
    assert.equal(Boolean(current.unit_locked),true);
    assert.throws(()=>call('warehouse',path,'PATCH',{unit_id:item.unit_id,row_version:current.row_version}),{status:409,message:/Satuan/});
  }
  const current=call('warehouse',path);
  const saved=call('warehouse',path,'PATCH',{unit_id:unit.id,name:'Kertas A4',row_version:current.row_version});
  assert.equal(saved.name,'Kertas A4');
  assert.equal(saved.unit_id,unit.id);
  assert.equal(saved.balance,0);
});
test('barang bersaldo tanpa riwayat juga mempertahankan satuan',t=>{
  const {db,call}=fixture(t),item=itemFixture(call),path='inventory/items/'+item.id;
  const unit=call('warehouse','inventory/units','POST',{name:'Lembar'});
  db.prepare('UPDATE inventory_items SET balance=? WHERE id=?').run(10,item.id);
  assert.equal(Boolean(call('warehouse',path).unit_locked),true);
  assert.throws(()=>call('warehouse',path,'PATCH',{unit_id:unit.id,row_version:item.row_version}),{status:409,message:/Satuan/});
  assert.equal(call('warehouse',path).balance,10);
});
test('penyusutan bulanan mempertahankan pembulatan rupiah, usia ekonomis, dan tanggal keluar',()=>{
  const asset={acquired_on:'2020-01-28',life_months:3,cost:100};
  const periods=['2020-01','2020-02','2020-03','2020-04'];
  assert.deepEqual(periods.map(month=>monthlyDepreciation(asset,month).expense),[33,34,33,0]);
  assert.equal(monthlyDepreciation({...asset,retired_on:'2020-03-11'},'2020-04').book_value,33);
  assert.equal(monthlyDepreciation({...asset,cost:0},'2020-01').expense,0);
  assert.equal(monthlyDepreciation({...asset,opening_month:'2021-01',opening_accumulated:85},'2021-02').book_value,15);
  const gap={...asset,opening_month:'2020-01',opening_accumulated:13};
  assert.deepEqual(periods.map(month=>monthlyDepreciation(gap,month).expense),[0,34,33,0]);
  assert.equal(monthlyDepreciation(gap,'2020-04').book_value,20);
  const nearCap={...gap,opening_accumulated:94};
  assert.deepEqual(periods.map(month=>monthlyDepreciation(nearCap,month).expense),[0,6,0,0]);
});
test('saldo awal disetujui Keuangan, snapshot per aset tetap sesudah perubahan register, dan nilai dibatasi izin',t=>{
  const {db,call}=fixture(t),asset=assetFixture(db);
  const query=month=>'month='+month+'&asset_id='+asset.id;
  const opening=call('finance','assets/depreciation/openings','POST',{month:'2020-01',asset_id:asset.id,accumulated:41,note:'Disetujui Keuangan'});
  assert.equal(opening.accumulated,41);
  const first=call('finance','assets/depreciation','GET',{},query('2020-02'));
  assert.equal(first.items[0].expense,101);
  const grouped=call('finance','assets/reports','GET',{},'month=2020-02&export=1');
  assert.equal(grouped.items[0].asset_count,1);
  assert.equal(grouped.items[0].book_value,259);
  assert.equal('cost' in call('officer','assets/depreciation','GET',{},query('2020-02')).items[0],false);
  assert.throws(()=>call('officer','assets/depreciation/close','POST',{month:'2020-02'}),/akses/i);
  call('finance','assets/depreciation/close','POST',{month:'2020-02'});
  call('finance','assets/depreciation/close','POST',{month:'2020-02'});
  db.prepare('UPDATE assets SET acquisition_cost=501,name=? WHERE id=?').run('Printer baru',asset.id);
  const frozen=call('finance','assets/reports','GET',{},'month=2020-02&export=1');
  assert.equal(frozen.closed,true);
  assert.deepEqual(frozen.items,grouped.items);
  assert.equal(call('finance','assets/depreciation','GET',{},query('2020-02')).items[0].name,'Printer');
  assert.equal(call('finance','assets/depreciation','GET',{},query('2020-03')).items[0].expense,125);
  assert.throws(()=>call('finance','assets/depreciation/openings','POST',{month:'2020-02',asset_id:asset.id,accumulated:10,note:'Lama'}),/ditutup/);
});
test('laporan dan tutup bulan memuat aset yang tercatat pada akhir bulan: salah input tidak pernah, aset hilang keluar sejak bulan keluarnya',t=>{
  const {db,call}=fixture(t),asset=assetFixture(db);
  const another=(code,fields)=>insert(db,'assets',{ownership:'REGULER',code,barcode:code,category_id:asset.category_id,subcategory_id:asset.subcategory_id,
    acquired_on:'2020-01-28',acquisition_cost:401,life_months:4,name:'Printer lain',status:'Tersedia',condition:'Baik',...fields});
  const lost=another('BP.06.03.01.2020.003',{status:'Hilang',retired_on:'2020-03-11'});
  // Entered in February by mistake and voided after February had ended, before its close.
  const mistake=another('BP.06.03.02.2020.004',{acquired_on:'2020-02-03',voided_at:'2020-04-02T01:00:00.000Z',void_reason:'Salah input'});
  const report=month=>{const [row]=call('finance','assets/reports','GET',{},'month='+month).items;return [row.asset_count,row.cost,row.book_value];};
  const listed=month=>call('finance','assets/depreciation','GET',{},'month='+month+'&limit=10').items.map(r=>r.asset_id).sort();
  assert.deepEqual(report('2020-02'),[2,802,400]);
  assert.deepEqual(listed('2020-02'),[asset.id,lost.id].sort());
  assert.deepEqual(report('2020-03'),[1,401,100]);
  assert.deepEqual(listed('2020-03'),[asset.id]);
  call('finance','assets/depreciation/close','POST',{month:'2020-02'});
  call('finance','assets/depreciation/close','POST',{month:'2020-03'});
  const frozen=month=>all(db,'SELECT asset_id FROM asset_depreciation_snapshots WHERE month=? ORDER BY asset_id',month).map(r=>r.asset_id);
  assert.deepEqual(frozen('2020-02'),[asset.id,lost.id].sort());
  assert.deepEqual(frozen('2020-03'),[asset.id]);
  assert(!frozen('2020-02').includes(mistake.id));
  assert.deepEqual(report('2020-03'),[1,401,100]);
});

test('tutup bulan berlanjut setelah satu periode tanpa aset',t=>{
  const {db,call}=fixture(t),asset=assetFixture(db);
  const close=month=>call('finance','assets/depreciation/close','POST',{month});
  close('2020-01');
  db.prepare('UPDATE assets SET status=?,retired_on=? WHERE id=?').run('Hilang','2020-02-04',asset.id);
  const replacement=insert(db,'assets',{ownership:'REGULER',code:'Pengganti',barcode:'Pengganti',category_id:asset.category_id,
    subcategory_id:asset.subcategory_id,acquired_on:'2020-03-01',acquisition_cost:100,life_months:4,name:'Printer pengganti',
    status:'Tersedia',condition:'Baik'});
  assert.throws(()=>close('2020-03'),{status:409});
  const empty=close('2020-02');
  assert.equal(close('2020-02').id,empty.id);
  assert.deepEqual(call('finance','assets/reports','GET',{},'month=2020-02'),{month:'2020-02',closed:true,items:[],total:0});
  assert.equal(close('2020-03').month,'2020-03');
  assert.equal(one(db,'SELECT asset_id FROM asset_depreciation_snapshots WHERE month=?','2020-03').asset_id,replacement.id);
});

test('Daftar Inventory dapat diurutkan dari barang yang terakhir diinput',t=>{
  const {db,call}=fixture(t),item=itemFixture(call);
  const newer=call('warehouse','inventory/items','POST',{code:'0020',name:'Amplop',category_id:item.category_id,unit_id:item.unit_id,low_stock_threshold:1});
  db.prepare('UPDATE inventory_items SET created_at=? WHERE id=?').run('2026-11-01T00:00:00.000Z',item.id);
  db.prepare('UPDATE inventory_items SET created_at=? WHERE id=?').run('2026-12-07T03:00:00.000Z',newer.id);
  assert.deepEqual(call('clerk','inventory/items').items.map(r=>r.name),['Amplop','Kertas']);
  call('warehouse','inventory/items/'+newer.id,'PATCH',{name:'Zigzag',row_version:newer.row_version,code:'0020',category_id:item.category_id,unit_id:item.unit_id,low_stock_threshold:1});
  assert.deepEqual(call('clerk','inventory/items').items.map(r=>r.name),['Kertas','Zigzag']);
  assert.deepEqual(call('clerk','inventory/items','GET',{},'sort=latest').items.map(r=>r.name),['Zigzag','Kertas']);
  assert.throws(()=>call('clerk','inventory/items','GET',{},'sort=nama'),/Urutan tidak valid/);
  // Barang impor tanpa waktu input dari platform lama mendapat waktu impor (teks PostgreSQL now()::text).
  // Waktunya tidak tercatat, jadi tidak tampil sebagai barang terbaru; barang impor dengan waktu asli tetap diurutkan.
  const imported=call('warehouse','inventory/items','POST',{code:'0030',name:'Map',category_id:item.category_id,unit_id:item.unit_id,low_stock_threshold:1});
  const vendor=call('warehouse','inventory/items','POST',{code:'0040',name:'Lakban',category_id:item.category_id,unit_id:item.unit_id,low_stock_threshold:1});
  db.prepare('UPDATE inventory_items SET legacy_id=?,created_at=? WHERE id=?').run('77','2026-12-07 02:55:12.123456+00',imported.id);
  db.prepare('UPDATE inventory_items SET legacy_id=?,created_at=? WHERE id=?').run('78','2026-11-15T01:00:00.000000Z',vendor.id);
  const latest=call('clerk','inventory/items','GET',{},'sort=latest').items;
  assert.deepEqual(latest.map(r=>r.name),['Zigzag','Lakban','Kertas','Map']);
  assert.deepEqual(latest.map(r=>r.input_at),['2026-12-07T03:00:00.000Z','2026-11-15T01:00:00.000000Z','2026-11-01T00:00:00.000Z',null]);
});
