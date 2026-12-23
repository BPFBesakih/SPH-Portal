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
  // Reinventarisasi. Pengelola merapikan penulisan lokasi lama ke daftar baku.
  const sub=one(db,"SELECT id,category_id FROM asset_subcategories WHERE code='27'"),pemda=insert(db,'asset_categories',{ownership:'PEMDA',code:'08',name:'Aktiva Pemda',life_months:48});
  const pemdaSub=insert(db,'asset_subcategories',{ownership:'PEMDA',category_id:pemda.id,code:'22',name:'Lampu'});
  const old=(code,name,legacy_location,extra={})=>insert(db,'assets',{ownership:'REGULER',category_id:sub.category_id,subcategory_id:sub.id,code,barcode:code,name,acquired_on:'2023-10-01',acquisition_cost:0,life_months:48,status:'Tersedia',condition:'Baik',legacy_id:'ui-'+code,legacy_location,...extra});
  old('BP.06.27.10-2023.301','Kursi rapat','GUDANG LT.1');old('BP.06.27.10-2023.302','Meja rapat','Gudang Lantai 1');old('BP.06.27.10-2023.303','Rak arsip','Sekertariat');old('BP.06.27.10-2023.304','Lemari arsip','Sekretariat');old('BP.06.27.10-2023.305','Kipas angin','Pos Jaga Timur');
  old('PEMDA.08.22.569','Lampu taman','gudang lantai 1',{ownership:'PEMDA',category_id:pemda.id,subcategory_id:pemdaSub.id});
  await go(manager,'asset-locations');
  await manager.getByRole('link',{name:'Rapikan lokasi lama'}).click();
  const row=text=>manager.locator('.asset-location-table tbody tr').filter({has:manager.locator('.asset-location-texts',{hasText:text})});
  await row('GUDANG LT.1').waitFor();
  const linkButton=manager.getByRole('button',{name:'Hubungkan yang dicentang'});
  assert(await linkButton.isDisabled(),'Tidak ada yang tersimpan tanpa centang.');
  assert.equal(await row('GUDANG LT.1').locator('[data-text]').count(),3);
  assert.match(await row('Sekertariat').locator('.asset-location-similar').textContent(),/Mirip dengan: Sekretariat/);
  await manager.getByLabel('Centang semua').check();
  await row('Pos Jaga Timur').locator('[data-text]').uncheck();
  await row('GUDANG LT.1').getByRole('combobox').fill('Gudang Lantai 1');
  await row('Sekertariat').getByRole('combobox').fill('Sekretariat');
  await manager.locator('[data-location-count]',{hasText:'5 penulisan, 5 aset dicentang'}).waitFor();
  if(process.env.ASSET_UI_SHOTS){await manager.waitForTimeout(7000);await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/lokasi-lama.png',fullPage:true});}
  await linkButton.click();
  await dialog.getByText('2 lokasi baru ditambahkan ke daftar:').waitFor();
  if(process.env.ASSET_UI_SHOTS)await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/lokasi-konfirmasi.png'});
  assert.equal(one(db,'SELECT count(*) n FROM asset_locations').n,0);
  await submit('Hubungkan');
  await row('Pos Jaga Timur').waitFor();
  assert.equal(await manager.locator('.asset-location-table tbody tr').count(),1);
  assert.deepEqual([one(db,'SELECT count(*) n FROM asset_locations').n,one(db,'SELECT count(*) n FROM assets WHERE location_id IS NOT NULL').n],[2,5]);
  // Hubungan yang keliru diperbaiki dari tab Sudah dihubungkan.
  await manager.getByRole('link',{name:'Sudah dihubungkan'}).click();
  await row('GUDANG LT.1').getByText('GUDANG LT.1').click();
  await manager.getByRole('button',{name:'Pindahkan yang dicentang'}).click();
  await manager.getByText('Ganti lokasi baku untuk "GUDANG LT.1"',{exact:false}).waitFor();
  await row('GUDANG LT.1').getByRole('combobox').fill('Gudang Lantai 2');
  await manager.getByRole('button',{name:'Pindahkan yang dicentang'}).click();await submit('Hubungkan');
  await manager.locator('.asset-location-table tbody tr').nth(2).waitFor();
  // Saringan Lokasi menemukan aset impor yang sudah dihubungkan.
  await go(manager,'asset-list');await manager.getByText('Saringan lainnya').click();
  await manager.getByLabel('Lokasi',{exact:true}).selectOption({label:'Sekretariat'});await manager.getByRole('button',{name:'Terapkan'}).click();
  await manager.getByText('Kursi rapat',{exact:true}).waitFor({state:'detached'});await manager.getByText('Lemari arsip',{exact:true}).waitFor();
  assert.equal(await manager.locator('.asset-register tbody tr').count(),2);
  // Edit Data Aset: lokasi bisa diganti, lokasi baru diberi tahu lebih dulu, perpindahan masuk History.
  await manager.getByRole('button',{name:'Edit',exact:true}).first().click();
  assert.equal(await dialog.getByLabel('Lokasi',{exact:false}).inputValue(),'Sekretariat');
  await dialog.getByLabel('Lokasi',{exact:false}).fill('Ruang Arsip');
  await dialog.getByText('Akan ditambahkan sebagai lokasi baru.',{exact:false}).waitFor();
  if(process.env.ASSET_UI_SHOTS)await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/edit-lokasi.png'});
  await submit();
  assert.equal(one(db,"SELECT notes FROM asset_events WHERE kind='Pindah Lokasi'").notes,'Diubah lewat Edit Data Aset · Lokasi: Sekretariat → Ruang Arsip');

  // Petugas di HP: ruangan dipilih sekali, BP dan Pemda dicek bergantian.
  const widthOk=async label=>assert(await mobile.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth),label+' melampaui layar HP.');
  await go(mobile,'asset-check');
  const room=mobile.getByLabel('Lokasi sekarang'),codeField=mobile.getByLabel('Kode / barcode aset'),form=mobile.locator('[data-check-form]');
  await room.fill('Ruang Entah');await mobile.getByText('minta Pengelola Aset menambahkannya',{exact:false}).waitFor();
  await room.fill('Ruang Arsip');await room.press('Tab');
  await codeField.fill('BP.06.27.10-2023.301');await codeField.press('Enter');await form.waitFor();
  assert.equal(await form.getByLabel('Lokasi',{exact:false}).inputValue(),'Ruang Arsip');
  assert.equal(await mobile.locator('[data-move-note]').textContent(),'Lokasi akan diubah dari Gudang Lantai 2 ke Ruang Arsip.');
  await form.getByText('Rusak ringan').click();await form.getByLabel('Nama Pengguna').fill('Tamu Pura');
  await mobile.locator('[data-move-note]',{hasText:'Perubahan ini menunggu persetujuan Pengelola.'}).waitFor();
  if(process.env.ASSET_UI_SHOTS){await mobile.waitForTimeout(7000);await mobile.screenshot({path:process.env.ASSET_UI_SHOTS+'/hp-cek-cepat.png',fullPage:true});}
  await widthOk('Cek Cepat');
  await form.getByRole('button',{name:'Simpan dan lanjut'}).click();await form.waitFor({state:'detached'});
  await mobile.getByRole('heading',{name:'Baru dicek · 1 barang'}).waitFor();await mobile.getByText('Kursi rapat diajukan. Menunggu persetujuan.').waitFor();
  if(process.env.ASSET_UI_SHOTS)await mobile.screenshot({path:process.env.ASSET_UI_SHOTS+'/hp-cek-tersimpan.png'});
  const beforeChair=one(db,"SELECT a.*,l.name location FROM assets a JOIN asset_locations l ON l.id=a.location_id WHERE a.code='BP.06.27.10-2023.301'");
  assert.equal(beforeChair.location,'Gudang Lantai 2');
  await go(manager,'asset-approvals');
  await manager.locator('tr').filter({hasText:'Ruang Arsip'}).getByRole('link',{name:'Buka'}).click();
  await manager.locator('tr').filter({hasText:'BP.06.27.10-2023.301'}).getByRole('button',{name:'Tinjau'}).click();
  await dialog.getByText('Lokasi: Gudang Lantai 2 → Ruang Arsip',{exact:false}).waitFor();
  // Alasan wajib hanya saat menolak.
  await dialog.getByLabel('Keputusan',{exact:true}).selectOption('REJECTED');
  assert.equal(await dialog.getByLabel('Alasan',{exact:false}).evaluate(el=>el.required),true);
  await dialog.getByLabel('Keputusan',{exact:true}).selectOption('APPROVED');
  await submit();await manager.getByText('Tidak ada lagi pengajuan yang menunggu di ruangan ini.').waitFor();
  const chair=one(db,"SELECT a.*,l.name location FROM assets a JOIN asset_locations l ON l.id=a.location_id WHERE a.code='BP.06.27.10-2023.301'");
  assert.deepEqual([chair.location,chair.condition,chair.legacy_employee,chair.status],['Ruang Arsip','Rusak Ringan','Tamu Pura','Digunakan']);
  assert.equal(await codeField.inputValue(),'');
  // Hasil yang sama dengan catatan langsung tersimpan tanpa pengajuan.
  await codeField.fill('BP.06.27.10-2023.301');await codeField.press('Enter');await form.waitFor();
  await form.getByText('Rusak ringan').click();
  assert.equal(await mobile.locator('[data-move-note]').textContent(),'Sama dengan catatan, langsung tersimpan.');
  if(process.env.ASSET_UI_SHOTS){await mobile.waitForTimeout(7000);await mobile.screenshot({path:process.env.ASSET_UI_SHOTS+'/hp-cek-sama.png',fullPage:true});}
  await form.getByRole('button',{name:'Simpan dan lanjut'}).click();await form.waitFor({state:'detached'});
  await mobile.getByText('Kursi rapat tersimpan.').waitFor();
  assert.equal(one(db,"SELECT count(*) n FROM asset_events WHERE decision='PENDING'").n,0);
  // Label Pemda di halaman yang sama; ruangan tetap terisi setelah halaman dimuat ulang.
  await mobile.reload();await mobile.locator('[data-asset-page="asset-check"][data-bound]').waitFor();
  assert.equal(await room.inputValue(),'Ruang Arsip');
  await codeField.fill('PEMDA.08.22.569');await codeField.press('Enter');await form.waitFor();
  await mobile.locator('[data-check-result]').getByText('Aset Pemda',{exact:true}).waitFor();
  // Bila data lebih dulu diubah petugas lain, simpanan ditolak dan barang bisa dimuat ulang.
  db.prepare("UPDATE assets SET row_version=row_version+1 WHERE code='PEMDA.08.22.569'").run();
  await form.getByText('Baik',{exact:true}).click();
  await form.getByRole('button',{name:'Simpan dan lanjut'}).click();await mobile.getByRole('button',{name:'Muat ulang barang ini'}).click();
  await mobile.locator('[data-check-form] .form-error:empty').waitFor({state:'attached'});
  await form.getByText('Baik',{exact:true}).click();
  await form.getByRole('button',{name:'Simpan dan lanjut'}).click();await form.waitFor({state:'detached'});
  // Barang tidak ketemu: lokasi dan pengguna terkunci, laporannya menunggu persetujuan.
  await codeField.fill('BP.06.27.10-2023.305');await codeField.press('Enter');await form.waitFor();
  await form.getByText('Tidak ketemu/hilang').click();
  assert(await form.getByLabel('Lokasi',{exact:false}).isDisabled());
  await form.getByRole('button',{name:'Simpan dan lanjut'}).click();await form.waitFor({state:'detached'});
  assert.deepEqual(Object.values(one(db,"SELECT h.kind,h.decision,h.location_id FROM asset_events h JOIN assets a ON a.id=h.asset_id WHERE a.code='BP.06.27.10-2023.305'")),['Hilang','PENDING',null]);
  await codeField.fill('BP.06.27.10-2023.305');await codeField.press('Enter');
  await mobile.getByText('dilaporkan tidak ketemu dan menunggu persetujuan',{exact:false}).waitFor();
  assert.equal(await form.count(),0);
  if(process.env.ASSET_UI_SHOTS)await mobile.screenshot({path:process.env.ASSET_UI_SHOTS+'/hp-cek-tertunda.png',fullPage:true});
  await widthOk('Daftar baru dicek');
  // Kamera terbuka lagi setelah menyimpan dan tidak membaca label yang sama dua kali.
  const showQr=code=>mobile.evaluate(async image=>{
    const canvas=window.uiQr||=Object.assign(document.createElement('canvas'),{width:360,height:360}),frame=new Image();
    frame.src='data:image/svg+xml,'+encodeURIComponent(image);await frame.decode();
    const draw=canvas.getContext('2d');draw.fillStyle='white';draw.fillRect(0,0,360,360);draw.drawImage(frame,30,30,300,300);
    navigator.mediaDevices.getUserMedia=async()=>{const stream=canvas.captureStream(8),timer=setInterval(()=>{draw.fillRect(0,0,1,1);if(stream.getTracks()[0].readyState==='ended')clearInterval(timer);},100);return stream;};
  },encodeQR(code,'svg',{ecc:'medium'}));
  await showQr('BP.06.27.10-2023.302');
  await mobile.getByRole('button',{name:'Kamera'}).click();await form.waitFor();
  await form.getByText('Baik',{exact:true}).click();
  await form.getByRole('button',{name:'Simpan dan lanjut'}).click();
  await mobile.locator('[data-camera-status]',{hasText:'Meja rapat diajukan. Menunggu persetujuan. Arahkan kamera ke label berikutnya.'}).waitFor();
  await showQr('BP.06.27.10-2023.304');
  await mobile.locator('[data-check-result]').getByRole('heading',{name:'Lemari arsip'}).waitFor();
  await form.getByRole('button',{name:'Lewati'}).click();await mobile.locator('dialog[open]').waitFor();await mobile.keyboard.press('Escape');
  // Pengelola menyetujui satu ruangan sekaligus. Usulan yang datanya sudah berubah dilewati dan alasannya ditampilkan.
  const lampId=one(db,"SELECT id FROM assets WHERE code='PEMDA.08.22.569'").id;
  await go(manager,'asset-approvals');
  await manager.getByRole('heading',{name:'Barang hilang dan penghapusan · 1 pengajuan'}).waitFor();
  if(process.env.ASSET_UI_SHOTS){await manager.waitForTimeout(7000);await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/setuju-ruangan.png',fullPage:true});}
  await manager.locator('tr').filter({hasText:'Ruang Arsip'}).getByRole('link',{name:'Buka'}).click();
  const approveButton=manager.locator('[data-as-action="approve-room"]');
  await manager.getByText('2 dari 2 dicentang').waitFor();assert.match(await approveButton.textContent(),/Setujui 2 pengajuan/);
  if(process.env.ASSET_UI_SHOTS)await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/setuju-daftar.png',fullPage:true});
  await manager.setViewportSize({width:390,height:844});
  assert(await manager.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth),'Persetujuan ruangan melampaui layar HP.');
  if(process.env.ASSET_UI_SHOTS){await manager.waitForTimeout(700);await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/hp-setuju-daftar.png'});}
  // Tombol Setujui menempel di bawah layar walau daftarnya lebih panjang dari layar.
  await manager.setViewportSize({width:390,height:600});await manager.evaluate(()=>scrollTo(0,0));
  const bar=await approveButton.boundingBox();assert(bar.y+bar.height<=600&&bar.y>450,'Tombol Setujui tidak menempel di bawah layar.');
  await manager.getByLabel('Centang semua').uncheck();assert(await approveButton.isDisabled());
  await manager.getByLabel('Setujui BP.06.27.10-2023.302').check();
  assert.match(await approveButton.textContent(),/Setujui 1 pengajuan/);
  await approveButton.click();await manager.getByText('1 dari 1 dicentang').waitFor();
  assert.equal(one(db,"SELECT l.name FROM assets a JOIN asset_locations l ON l.id=a.location_id WHERE a.code='BP.06.27.10-2023.302'").name,'Ruang Arsip');
  db.prepare('UPDATE assets SET row_version=row_version+1 WHERE id=?').run(lampId);
  await approveButton.click();
  await dialog.getByText('Aset berubah sejak usulan dibuat. Tolak dan ajukan ulang.',{exact:false}).waitFor();
  if(process.env.ASSET_UI_SHOTS)await manager.screenshot({path:process.env.ASSET_UI_SHOTS+'/hp-setuju-dilewati.png'});
  await manager.keyboard.press('Escape');
  assert.equal(one(db,"SELECT count(*) n FROM asset_events WHERE decision='PENDING'").n,2);
  assert.deepEqual(failures,[]);
  console.log('Lulus: desktop dan HP, register, cetak QR massal, ekspor, History, mutasi, laporan, kamera QR sintetis, batas izin, rapikan lokasi lama, Cek Cepat, dan persetujuan per ruangan.');
} finally {
  await browser?.close();await new Promise(done=>server.close(done));db.close();rmSync(dir,{recursive:true,force:true});
}
