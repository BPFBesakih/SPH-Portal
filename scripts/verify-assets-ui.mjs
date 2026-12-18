// node scripts/verify-assets-ui.mjs <playwright-core/index.mjs> <chromium>
// Login fiktif pada SQLite lokal. Tidak memerlukan layanan vendor atau data produksi.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openDb,insert,one,now} from '../lib/db.mjs';
import {seedPermissions,hashPasswordSync} from '../lib/auth.mjs';
import {createApp} from '../server.mjs';
import {encodeQR} from '../public/vendor/qr.js';

const [library,executablePath]=process.argv.slice(2);
if(!library||!executablePath)throw new Error('Berikan path playwright-core/index.mjs dan Chromium.');
const {chromium}=await import(pathToFileURL(resolve(library)).href);
const db=openDb(':memory:');seedPermissions(db);
const password=randomUUID();
for(const [username,roles] of [['pengelola',['ASET_PENGELOLA','PERSEDIAAN_PENGELOLA','ASET_KEUANGAN']],['petugas',['ASET_PETUGAS']]]) {
  const u=insert(db,'users',{username,password_hash:hashPasswordSync(password),status:'ACTIVE',must_change_password:0,failed_login_count:0,password_changed_at:now()});
  for(const role of roles)insert(db,'user_roles',{user_id:u.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',role).id,scope_kind:'ALL'});
}
const category=insert(db,'asset_categories',{ownership:'REGULER',code:'06',name:'Aktiva lainnya',life_months:48});
insert(db,'asset_subcategories',{ownership:'REGULER',code:'27',name:'Penyimpanan data',category_id:category.id});
// Dua pegawai aktif yang namanya sama setelah dinormalkan (spasi ganda, huruf besar/kecil).
const ketut=insert(db,'employees',{employee_no:'0102',full_name:'Ketut  Rai',employment_status:'AKTIF',joined_on:'2024-01-01'});
insert(db,'employees',{employee_no:'0103',full_name:'ketut rai',employment_status:'AKTIF',joined_on:'2024-01-01'});
const group=insert(db,'inventory_groups',{name:'Operasional'});
insert(db,'inventory_categories',{name:'ATK',group_id:group.id});insert(db,'inventory_units',{name:'Buah'});
const dir=mkdtempSync(join(tmpdir(),'portal-aset-ui-'));
const port=await new Promise(done=>{const probe=createServer();probe.listen(0,'127.0.0.1',()=>{const p=probe.address().port;probe.close(()=>done(p));});});
const base='http://127.0.0.1:'+port,{server}=createApp({db,dataDir:dir,origin:base});
await new Promise(done=>server.listen(port,'127.0.0.1',done));
let browser;
try {
  browser=await chromium.launch({executablePath,headless:true});
  const failures=[];
  async function login(username,viewport) {
    const ctx=await browser.newContext({baseURL:base,viewport}),page=await ctx.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror',err=>failures.push(err.message));
    await page.goto('/');await page.getByLabel('Username').fill(username);await page.getByLabel('Password').fill(password);
    await page.getByRole('button',{name:'Masuk ke portal'}).click();await page.locator('.sidebar').waitFor({state:'attached'});
    return page;
  }
  async function go(page,route) {
    await page.evaluate(route=>{location.hash=route;},route);
    await page.locator('[data-asset-page="'+route.split('?')[0]+'"][data-bound]').waitFor();
  }
  const manager=await login('pengelola',{width:1400,height:900});
  const dialog=manager.locator('dialog[open]');
  async function submit(label='Simpan') {
    await dialog.getByRole('button',{name:label,exact:true}).click();
    try{await dialog.waitFor({state:'detached',timeout:5000});}catch(err){throw new Error((await dialog.locator('.form-error').textContent())||String(err));}
  }
  await go(manager,'assets');
  await go(manager,'asset-list');
  await manager.getByRole('button',{name:'Tambah Aset',exact:true}).click();
  await dialog.getByLabel('Nama',{exact:true}).fill('Flashdisk uji');
  await dialog.getByLabel('Kategori',{exact:true}).selectOption({label:'Aktiva lainnya'});
  await dialog.getByLabel('Sub Kategori').selectOption({label:'Penyimpanan data'});
  await dialog.getByLabel('Harga Perolehan').fill('25000');await dialog.getByLabel('Jumlah').fill('2');
  await submit();await manager.getByText('Flashdisk uji',{exact:true}).first().waitFor();
  const asset=one(db,'SELECT * FROM assets ORDER BY code LIMIT 1');
  await manager.locator('[data-all-labels]').check();
  await manager.getByRole('button',{name:'Cetak label terpilih'}).click();await dialog.locator('.asset-label').first().waitFor();
  assert.equal(await dialog.locator('.asset-label svg').count(),2);
  // Label printer thermal 50 × 30 mm: kotak label seukuran stiker, kode aset sebaris tanpa terpotong.
  const labelBox=await dialog.locator('.asset-label').first().boundingBox();
  assert(Math.abs(labelBox.width-50*96/25.4)<1&&Math.abs(labelBox.height-30*96/25.4)<1,JSON.stringify(labelBox));
  const codeFit=()=>dialog.locator('.asset-label code').evaluateAll(codes=>codes.map(code=>code.firstElementChild.getBoundingClientRect().width<=code.clientWidth+.5&&code.textContent.length>0));
  assert.deepEqual(await codeFit(),[true,true]);
  assert.equal(await dialog.locator('.asset-label strong').first().isVisible(),false);
  const labelPdf=async()=>[...(await manager.pdf({preferCSSPageSize:true})).toString('latin1').matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map(m=>[Math.round(+m[1]*25.4/72),Math.round(+m[2]*25.4/72)]);
  await manager.emulateMedia({media:'print'});
  assert(await dialog.locator('.asset-label').first().isVisible());
  assert.equal(await manager.locator('.sidebar').isVisible(),false);
  assert.equal(await dialog.getByLabel('Susunan label').isVisible(),false);
  // Satu halaman 50 × 30 mm per label, tanpa halaman kosong di akhir.
  assert.deepEqual(await labelPdf(),[[50,30],[50,30]]);
  await manager.emulateMedia({media:'screen'});
  await dialog.getByLabel('Susunan label').selectOption('nama');
  assert(await dialog.locator('.asset-label strong').first().isVisible());
  assert.equal(await dialog.locator('.asset-label strong').first().textContent(),'Flashdisk uji');
  assert.deepEqual(await codeFit(),[true,true]);
  await manager.emulateMedia({media:null});assert.deepEqual(await labelPdf(),[[50,30],[50,30]]);
  // Setelah mencetak, lembar label kembali ke dialog.
  assert.equal(await dialog.locator('.asset-label').count(),2);
  await dialog.getByRole('button',{name:'Tutup'}).click();
  // Pilihan susunan diingat di browser ini.
  await manager.getByRole('button',{name:'Cetak label terpilih'}).click();
  assert.equal(await dialog.getByLabel('Susunan label').inputValue(),'nama');
  await dialog.getByLabel('Susunan label').selectOption('kode');
  await dialog.getByRole('button',{name:'Tutup'}).click();
  const [download]=await Promise.all([manager.waitForEvent('download'),manager.getByRole('button',{name:'Unduh Cepat'}).click()]);
  assert(download.suggestedFilename().endsWith('.xlsx'));
  // Aset impor tanpa waktu input asli mendapat waktu impor berformat teks PostgreSQL. Dibuat jauh di masa depan
  // agar urutan lama (created_at mentah) pasti salah menaruhnya paling atas.
  const legacyCode='BP.06.27.01.2019.001';
  insert(db,'assets',{ownership:'REGULER',code:legacyCode,barcode:legacyCode,name:'Lemari impor',category_id:category.id,subcategory_id:one(db,"SELECT id FROM asset_subcategories WHERE code='27'").id,
    acquired_on:'2019-01-10',acquisition_cost:1000000,life_months:48,status:'Tersedia',condition:'Baik',legacy_id:'gts-asset-ui-1',created_at:'2099-01-01 00:00:00+00'});
  // Urutan "Terakhir diinput" tetap terbawa ke halaman berikutnya dan ekspor.
  await manager.getByLabel('Urutan').selectOption({label:'Terakhir diinput'});
  await manager.getByRole('button',{name:'Terapkan'}).click();
  await manager.locator('[data-asset-page="asset-list"] th',{hasText:'Diinput'}).waitFor();
  assert.match(await manager.evaluate(()=>location.hash),/sort=latest/);
  assert.equal(await manager.getByLabel('Urutan').inputValue(),'latest');
  assert.equal(await manager.locator('td[data-label="Asset Code"]').first().textContent(),one(db,'SELECT code FROM assets WHERE legacy_id IS NULL ORDER BY created_at DESC,code DESC LIMIT 1').code);
  assert.match(await manager.locator('td[data-label="Diinput"]').first().textContent(),/\d{4}, \d{2}\.\d{2}$/);
  assert.equal(await manager.locator('td[data-label="Asset Code"]').last().textContent(),legacyCode);
  assert.equal(await manager.locator('td[data-label="Diinput"]').last().textContent(),'Tidak tercatat');
  const [sorted]=await Promise.all([manager.waitForEvent('download'),manager.getByRole('button',{name:'Unduh Cepat'}).click()]);
  assert(sorted.suggestedFilename().endsWith('.xlsx'));
  if(process.env.ASSET_UI_SHOTS)await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/desktop-aset.png',fullPage:true});
  // Nama Pengguna diketik bebas: Tambah Aset menyesuaikan status, Edit Data Aset mencatat Penyerahan di History.
  await manager.getByRole('button',{name:'Tambah Aset',exact:true}).click();
  await dialog.getByLabel('Nama Pengguna').fill('Ruang Rapat');
  assert.equal(await dialog.getByLabel('Status').inputValue(),'Digunakan');
  if(process.env.ASSET_UI_SHOTS)await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/tambah-aset.png'});
  // Tanda strip berarti tanpa pengguna, sama dengan server: status kembali Tersedia dan aset tersimpan.
  await dialog.getByLabel('Nama Pengguna').fill(' - ');
  assert.equal(await dialog.getByLabel('Status').inputValue(),'Tersedia');
  await dialog.getByLabel('Nama',{exact:true}).fill('Kursi tanpa pengguna');
  await dialog.getByLabel('Kategori',{exact:true}).selectOption({label:'Aktiva lainnya'});
  await dialog.getByLabel('Sub Kategori').selectOption({label:'Penyimpanan data'});
  await submit();
  const dashAsset=one(db,"SELECT status,employee_id,legacy_employee FROM assets WHERE name='Kursi tanpa pengguna'");
  assert.deepEqual([dashAsset.status,dashAsset.employee_id,dashAsset.legacy_employee],['Tersedia',null,null]);
  // Status Digunakan tanpa nama ditolak sebelum dikirim.
  await manager.getByRole('button',{name:'Tambah Aset',exact:true}).click();
  await dialog.getByLabel('Nama',{exact:true}).fill('Meja uji');
  await dialog.getByLabel('Kategori',{exact:true}).selectOption({label:'Aktiva lainnya'});
  await dialog.getByLabel('Sub Kategori').selectOption({label:'Penyimpanan data'});
  await dialog.getByLabel('Nama Pengguna').fill('-');await dialog.getByLabel('Status').selectOption('Digunakan');
  await dialog.getByRole('button',{name:'Simpan',exact:true}).click();
  await dialog.locator('.form-error',{hasText:'Isi Nama Pengguna untuk aset Digunakan'}).waitFor();
  assert.equal(one(db,"SELECT count(*) n FROM assets WHERE name='Meja uji'").n,0);
  await dialog.getByRole('button',{name:'Batal'}).click();
  const editedCode=await manager.locator('td[data-label="Asset Code"]').first().textContent();
  await manager.getByRole('button',{name:'Edit',exact:true}).first().click();
  await dialog.getByLabel('Nama Pengguna').fill('Ruang Rapat');
  if(process.env.ASSET_UI_SHOTS)await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/edit-aset.png'});
  await submit();
  await manager.locator('td[data-label="Pengguna"]',{hasText:'Ruang Rapat'}).first().waitFor();
  assert.equal(one(db,'SELECT legacy_employee FROM assets WHERE code=?',editedCode).legacy_employee,'Ruang Rapat');
  assert.equal(one(db,"SELECT notes FROM asset_events WHERE kind='Penyerahan'").notes,'Diubah lewat Edit Data Aset · Pengguna: — → Ruang Rapat');
  // Nama pegawai yang sama setelah dinormalkan diberi penanda di saran; memilih salah satunya menautkan pegawai itu.
  await manager.getByRole('button',{name:'Edit',exact:true}).first().click();
  const holderOptions=await dialog.locator('datalist#asset-holder-names option').evaluateAll(list=>list.map(o=>o.value));
  const ketutOptions=holderOptions.filter(v=>/^ketut\s+rai/i.test(v));
  assert.equal(ketutOptions.length,2);
  assert(ketutOptions.every(v=>v.includes(' · ')),'Pilihan nama kembar harus diberi penanda.');
  await dialog.getByLabel('Nama Pengguna').fill(ketutOptions.find(v=>v.startsWith('Ketut  Rai')));
  await submit();
  await manager.locator('td[data-label="Pengguna"]',{hasText:'Ketut'}).first().waitFor();
  assert.equal(one(db,'SELECT employee_id FROM assets WHERE code=?',editedCode).employee_id,ketut.id);

  await go(manager,'asset-scan');await manager.getByLabel('Kode / barcode aset').fill(asset.code);
  await manager.getByLabel('Kode / barcode aset').press('Enter');await manager.getByRole('heading',{name:'Aset ditemukan'}).waitFor();
  await manager.getByRole('button',{name:'Tambah Riwayat/Pengecekan'}).click();await dialog.getByLabel('Catatan').fill('Kondisi diperiksa');await submit();
  await go(manager,'asset-history');await manager.getByText('Kondisi diperiksa').waitFor();
  await go(manager,'inventory-list');await manager.getByRole('button',{name:'Tambah Barang'}).click();
  await dialog.getByLabel('Nama',{exact:true}).fill('Pensil uji');await dialog.getByLabel('Kode Barang').fill('388');
  await dialog.getByLabel('Satuan').selectOption({label:'Buah'});await dialog.getByLabel('Kategori').selectOption({label:'ATK'});
  await submit();await manager.getByRole('link',{name:'Pensil uji'}).click();
  await manager.getByRole('button',{name:'Catat Mutasi'}).click();await dialog.getByLabel('Jumlah',{exact:true}).fill('7');await submit();
  assert.equal(one(db,'SELECT balance FROM inventory_items WHERE code=?','388').balance,7);
  await manager.getByRole('button',{name:'Edit Barang'}).click();
  await dialog.getByText('Satuan terkunci', {exact:false}).waitFor();
  assert(await dialog.getByLabel('Satuan').isDisabled());
  await dialog.getByLabel('Catatan').fill('Catatan sesudah mutasi');await submit();
  await manager.getByText('Catatan sesudah mutasi').waitFor();
  insert(db,'inventory_items',{code:'0001',name:'Map impor',category_id:one(db,"SELECT id FROM inventory_categories WHERE name='ATK'").id,
    unit_id:one(db,"SELECT id FROM inventory_units WHERE name='Buah'").id,legacy_id:'gts-item-ui-1',created_at:'2099-01-01 00:00:00+00'});
  await go(manager,'inventory-list?sort=latest');
  await manager.locator('[data-asset-page="inventory-list"] th',{hasText:'Diinput'}).waitFor();
  assert.equal(await manager.locator('td[data-label="Nama Barang"]').first().textContent(),'Pensil uji');
  assert.equal(await manager.locator('td[data-label="Nama Barang"]').last().textContent(),'Map impor');
  assert.equal(await manager.locator('[data-asset-page="inventory-list"] td[data-label="Diinput"]').last().textContent(),'Tidak tercatat');
  await go(manager,'inventory-recap');
  await manager.locator('[data-asset-page="inventory-recap"] td[data-label="Nama Barang"]').filter({hasText:'Pensil uji'}).waitFor();
  await go(manager,'asset-reports');await manager.getByRole('button',{name:'Cetak / PDF'}).click();
  await dialog.getByText('Disusun oleh').waitFor();await dialog.getByRole('button',{name:'Tutup'}).click();
  for(const route of ['pemda-list','pemda-history','pemda-depreciation','pemda-categories','pemda-subcategories','asset-categories','asset-subcategories','asset-locations','inventory-categories','inventory-groups'])await go(manager,route);

  const mobile=await login('petugas',{width:390,height:844});
  await go(mobile,'asset-list');assert.equal(await mobile.locator('#main').getByText('Harga Perolehan',{exact:true}).count(),0);
  assert.equal(await mobile.getByRole('button',{name:'Tambah Aset',exact:true}).count(),0);
  assert(await mobile.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth),'Lebar tabel melampaui layar HP.');
  await go(mobile,'asset-list?sort=latest');
  assert(await mobile.locator('td[data-label="Diinput"]').first().isVisible());
  assert(await mobile.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth),'Lebar tabel urutan terakhir diinput melampaui layar HP.');
  if(process.env.ASSET_UI_SHOTS)await mobile.screenshot({path:process.env.ASSET_UI_SHOTS+'/hp-aset.png',fullPage:true});
  await go(mobile,'asset-scan');
  // Petugas menemukan barang tanpa label ketika sedang inventarisasi dari HP.
  await mobile.locator('#main').getByRole('link',{name:'Hilang Barcode'}).click();
  await mobile.locator('[data-asset-page="asset-barcode-reports"][data-bound]').waitFor();
  await mobile.getByRole('button',{name:'Laporkan barang'}).click();
  const finding=mobile.locator('dialog[open]');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=','base64');
  await finding.locator('[name=photo]').setInputFiles({name:'barang.png',mimeType:'image/png',buffer:png});
  await finding.locator('[data-photo-preview]').waitFor();
  await finding.locator('[name=description]').fill('Kursi tanpa label');
  await finding.locator('[name=location]').fill('Ruang inventaris');
  await finding.getByRole('button',{name:'Kirim laporan'}).click();
  await finding.waitFor({state:'detached'});
  await mobile.getByText('Kursi tanpa label',{exact:true}).waitFor();
  await mobile.getByRole('button',{name:'Lihat laporan'}).click();
  await finding.locator('[data-report-photo]').waitFor();
  assert.equal(await finding.getByRole('button',{name:'Tandai selesai'}).count(),0);
  assert(await finding.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Dialog laporan melampaui layar HP.');
  await finding.getByRole('button',{name:'Tutup'}).click();
  await go(manager,'assets');
  await manager.getByText('Hilang Barcode · Menunggu',{exact:true}).waitFor();
  await go(manager,'asset-barcode-reports');
  await manager.getByRole('button',{name:'Lihat laporan'}).click();
  await dialog.locator('[data-report-photo]').waitFor();
  await dialog.getByRole('button',{name:'Tandai selesai'}).click();
  await dialog.locator('[name=resolution_note]').fill('Barcode sudah dicetak ulang');
  await submit('Tandai selesai');
  await manager.getByLabel('Status',{exact:true}).selectOption('RESOLVED');
  await manager.getByRole('button',{name:'Terapkan'}).click();
  await manager.getByText('Kursi tanpa label',{exact:true}).waitFor();
  assert.equal(one(db,'SELECT status FROM asset_barcode_reports').status,'RESOLVED');
  await go(mobile,'asset-scan');
  // Feed an actual QR into a synthetic local camera stream; exercise the same decoder used by phones.
  await mobile.evaluate(async image=>{
    const canvas=document.createElement('canvas');canvas.width=360;canvas.height=360;
    const frame=new Image();frame.src='data:image/svg+xml,'+encodeURIComponent(image);
    await frame.decode();const draw=canvas.getContext('2d');draw.fillStyle='white';draw.fillRect(0,0,360,360);draw.drawImage(frame,30,30,300,300);
    const stream=canvas.captureStream(8);navigator.mediaDevices.getUserMedia=async()=>stream;
    const timer=setInterval(()=>{draw.fillRect(0,0,1,1);if(stream.getTracks()[0].readyState==='ended')clearInterval(timer);},100);
  },encodeQR(asset.code,'svg',{ecc:'medium'}));
  await mobile.getByRole('button',{name:'Kamera'}).click();
  await mobile.getByRole('heading',{name:'Aset ditemukan'}).waitFor();assert.equal(await mobile.getByLabel('Kode / barcode aset').inputValue(),asset.code);
  assert.equal(await mobile.getByText('Harga Perolehan',{exact:true}).count(),0);
  await mobile.getByLabel('Kode / barcode aset').fill('BP.06.27');await mobile.getByLabel('Kode / barcode aset').press('Enter');
  await mobile.getByText('Aset tidak ditemukan.',{exact:false}).waitFor();
  assert.equal(await mobile.getByRole('heading',{name:'Aset ditemukan'}).count(),0);
  assert.deepEqual(failures,[]);
  console.log('Lulus: desktop dan HP, register, cetak QR massal, ekspor, History, mutasi, laporan, kamera QR sintetis, dan batas izin.');
} finally {
  await browser?.close();await new Promise(done=>server.close(done));db.close();rmSync(dir,{recursive:true,force:true});
}
