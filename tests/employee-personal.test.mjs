import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb,all,one,insert,now} from '../lib/db.mjs';
import {seedPermissions,hashPasswordSync} from '../lib/auth.mjs';
import {hrRoutes} from '../lib/hr.mjs';

const hash=hashPasswordSync('TestPassword!2026');

function fixture(t) {
  const db=openDb(':memory:');t.after(()=>db.close());seedPermissions(db);
  const unit=insert(db,'org_units',{code:'A',name:'Unit A',is_active:1});
  const position=insert(db,'positions',{code:'A1',name:'Petugas',org_unit_id:unit.id,is_active:1});
  const makeUser=(username,roleCode,employeeId)=> {
    const u=insert(db,'users',{username,password_hash:hash,status:'ACTIVE',employee_id:employeeId??null,must_change_password:0,failed_login_count:0,password_changed_at:now()});
    insert(db,'user_roles',{user_id:u.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',roleCode).id,scope_kind:'ALL'});
    return u;
  };
  const makeEmployee=no=> {
    const e=insert(db,'employees',{employee_no:no,full_name:'Pegawai '+no,employment_status:'Kontrak',joined_on:'2020-01-01',is_active:1});
    insert(db,'employee_placements',{employee_id:e.id,position_id:position.id,valid_from:'2020-01-01',is_primary:1});
    return e;
  };
  const emp=makeEmployee('P1'),other=makeEmployee('P2');
  const admin=makeUser('admin','SUPER_ADMIN'),sdm=makeUser('sdm','SDM'),staff=makeUser('pegawai','EMPLOYEE',emp.id);
  const call=(user,p,method='GET',body={})=>hrRoutes({db,user,p,method,body,url:new URL('http://localhost/api/'+p.join('/'))});
  return {db,admin,sdm,staff,emp,other,call};
}

const isi={birth_date:'1995-02-20',gender:'L',marital_status:'Menikah',education:'SMU',national_id:'5107012002950001',
  address:'Banjar Besakih',village:'Besakih',district:'Rendang',city:'Karangasem',province:'Bali',
  tax_code:'K/2',bpjs_employment:'12345678901',bpjs_health:'98765432101',bank_name:'BPD Bali',bank_account_no:'0123456789',
  notes:'Impor HRIS 15 Des 2026'};

test('Super Admin dan Pengelola SDM bisa menyimpan lalu membaca data pribadi', async t => {
  const f=fixture(t);
  const saved=await f.call(f.admin,['employees',f.emp.id,'personal'],'PATCH',isi);
  assert.deepEqual(Object.keys(saved).sort(), ['id','row_version']);
  assert.equal(saved.row_version,1);


  const detail=await f.call(f.sdm,['employees',f.emp.id]);
  assert.equal(detail.personal.national_id,'5107012002950001');
  for(const [k,v] of Object.entries(isi)) assert.equal(detail.personal[k],v,`kolom ${k}`);
  assert.equal(detail.can_manage_personal,true);

  const ubah=await f.call(f.sdm,['employees',f.emp.id,'personal'],'PATCH',{row_version:saved.row_version,education:'Sarjana (S1)'});
  assert.deepEqual(Object.keys(ubah).sort(), ['id','row_version']);
  const refreshed=(await f.call(f.sdm,['employees',f.emp.id])).personal;
  assert.equal(refreshed.education,'Sarjana (S1)');
  assert.equal(ubah.row_version,2);
  assert.equal(refreshed.national_id,'5107012002950001','kolom yang tidak dikirim tidak boleh hilang');
  assert.equal(refreshed.address,'Banjar Besakih','kolom yang tidak dikirim tidak boleh hilang');
});

test('pegawai biasa tidak melihat dan tidak bisa menyimpan data pribadi', async t => {
  const f=fixture(t);
  await f.call(f.admin,['employees',f.emp.id,'personal'],'PATCH',isi);

  // Peran EMPLOYEE memegang hr.employees.read, jadi detail pegawai tetap terbuka untuknya —
  // justru itu alasan data pribadi ditaruh di tabel terpisah.
  const detail=await f.call(f.staff,['employees',f.emp.id]);
  assert.equal(detail.full_name,'Pegawai P1');
  assert.equal(detail.personal,undefined,'data pribadi tidak boleh ikut terkirim');
  assert.equal(detail.can_manage_personal,false);
  assert.equal(JSON.stringify(detail).includes('5107012002950001'),false,'No. KTP tidak boleh bocor lewat payload');

  await assert.rejects(()=>f.call(f.staff,['employees',f.emp.id,'personal'],'PATCH',{education:'SMU'}),/tidak memiliki akses/);
});

test('isian yang tidak sah ditolak dengan pesan Indonesia', async t => {
  const f=fixture(t);
  const put=body=>f.call(f.admin,['employees',f.emp.id,'personal'],'PATCH',body);
  await assert.rejects(()=>put({national_id:'123'}),/No\. KTP harus 15–16 digit angka/);
  await assert.rejects(()=>put({bpjs_health:'123'}),/BPJS Kesehatan harus 8–20 digit angka/);
  await assert.rejects(()=>put({tax_code:'X/9'}),/Kode pajak harus berbentuk/);
  await assert.rejects(()=>put({bank_account_no:'rek-saya'}),/No\. rekening hanya boleh angka/);
  await assert.rejects(()=>put({bank_account_no:'0123456789'}),/Isi nama bank bila nomor rekening diisi/);
  await assert.rejects(()=>put({gender:'X'}),/Jenis kelamin/);
  assert.equal(one(f.db,'SELECT count(*) n FROM employee_personal_details').n,0,'tidak ada baris yang tersimpan sebagian');
});

test('No. KTP tidak boleh dipakai dua pegawai', async t => {
  const f=fixture(t);
  await f.call(f.admin,['employees',f.emp.id,'personal'],'PATCH',isi);
  await assert.rejects(()=>f.call(f.admin,['employees',f.other.id,'personal'],'PATCH',{national_id:isi.national_id}));
  assert.equal(one(f.db,'SELECT count(*) n FROM employee_personal_details').n,1);
});

test('audit mencatat nama kolom yang berubah, bukan isinya', async t => {
  const f=fixture(t);
  const saved=await f.call(f.admin,['employees',f.emp.id,'personal'],'PATCH',isi);
  await f.call(f.admin,['employees',f.emp.id,'personal'],'PATCH',{row_version:saved.row_version,education:'Magister (S2)'});
  const events=all(f.db,"SELECT * FROM audit_events WHERE object_key=? AND action LIKE 'PERSONAL%' ORDER BY occurred_at,id",f.emp.id);
  // Urutan tidak diperiksa: kedua peristiwa bisa berbagi stempel waktu milidetik yang sama,
  // sehingga urutannya ditentukan id acak. Yang penting keduanya tercatat tepat satu kali.
  assert.equal(events.length,2);
  assert.deepEqual(events.map(e=>e.action).sort(),['PERSONAL_CREATED','PERSONAL_UPDATED']);
  const payloads=events.map(e=>JSON.stringify(e)).join(' ');
  assert.equal(payloads.includes('5107012002950001'),false,'No. KTP tidak boleh masuk audit');
  assert.equal(payloads.includes('0123456789'),false,'No. rekening tidak boleh masuk audit');
  assert.equal(payloads.includes('education'),true,'nama kolom yang berubah tetap tercatat');
});

test('versi data salah ditolak supaya dua penyunting tidak saling menimpa', async t => {
  const f=fixture(t);
  await f.call(f.admin,['employees',f.emp.id,'personal'],'PATCH',isi);
  await assert.rejects(()=>f.call(f.admin,['employees',f.emp.id,'personal'],'PATCH',{row_version:99,education:'SMP'}),/Muat ulang/);
});

test('nomor JSON ditolak tanpa menghapus nomor tersimpan', async t => {
  const f=fixture(t);
  const route=['employees',f.emp.id,'personal'];
  const saved=await f.call(f.sdm,route,'PATCH',isi);
  for(const key of ['national_id','bpjs_health','bpjs_employment','bank_account_no']) {
    await assert.rejects(f.call(f.sdm,route,'PATCH',{row_version:saved.row_version,[key]:12345678}), /harus berupa teks/);
  }
  const {personal}=await f.call(f.sdm,['employees',f.emp.id]);
  assert.equal(personal.row_version,saved.row_version);
  assert.equal(personal.bank_account_no,isi.bank_account_no);
});

test('upgrade SQLite memberikan izin sekali pada role lama', t => {
  const {db}=fixture(t);
  db.exec(`DELETE FROM schema_migrations WHERE version=14;
    DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE resource='hr.employee_personal');`);
  const links=()=>all(db,`SELECT r.code role,p.action FROM role_permissions rp JOIN roles r ON r.id=rp.role_id
    JOIN permissions p ON p.id=rp.permission_id WHERE p.resource='hr.employee_personal' ORDER BY r.code,p.action`)
    .map(r=>[r.role,r.action]);
  seedPermissions(db);
  assert.deepEqual(links(),[['SDM','manage'],['SDM','read'],['SUPER_ADMIN','manage'],['SUPER_ADMIN','read']]);
  db.exec("DELETE FROM role_permissions WHERE role_id=(SELECT id FROM roles WHERE code='SDM') AND permission_id=(SELECT id FROM permissions WHERE code='hr.employee_personal.manage')");
  seedPermissions(db);
  assert.equal(links().length,3);
});
