// Uji UI Playwright modul Absensi, sepenuhnya lokal.
//
//   PLAYWRIGHT_MODULE=/path/ke/playwright node scripts/verify-attendance-ui.mjs [folder-tangkapan-layar]
//
// Portal SQLite di memori, data pegawai fiktif, kamera dan GPS tiruan Chromium, ubin peta
// OpenStreetMap diganti gambar kosong (tidak ada panggilan jaringan keluar). Memeriksa:
// titik absen di peta, pendaftaran HP pribadi lewat tautan WhatsApp (QR opsional), atasan
// mengabsenkan bawahan langsungnya dari HP-nya (selfie + lokasi), HP rekan kerja tanpa
// pilihan nama lain, HP bersama lama yang tidak dipakai lagi, akses absen di luar area,
// sesi pendaftaran banyak HP dengan persetujuan, serta Hari ini, Perlu dicek (selfie,
// foto acuan, penilaian), Rekap + ekspor Excel di portal. Tidak boleh ada pelanggaran CSP.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,readFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {openDb,insert,one,all,run,now} from '../lib/db.mjs';
import {seedPermissions,hashPasswordSync,digest} from '../lib/auth.mjs';
import {createApp} from '../server.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const shots=process.argv[2]?resolve(process.argv[2]):null;if(shots)mkdirSync(shots,{recursive:true});
const freePort=()=>new Promise(r=>{const probe=createServer().listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>r(port));});});
// Ekspor Excel memakai ZIP "store" (tanpa kompresi), jadi XML tiap sheet terbaca langsung dari berkas.
// Hasilnya baris data sebagai objek {judul kolom: nilai}; angka menjadi Number.
function xlsxRows(file,index){
 const text=readFileSync(file,'utf8'),from=text.indexOf(`xl/worksheets/sheet${index}.xml<?xml`);
 assert(from>=0,`sheet ${index} tidak ditemukan`);
 const sheet=text.slice(from,text.indexOf('</worksheet>',from));
 const [head,...body]=[...sheet.matchAll(/<row r="\d+"[^>]*>(.*?)<\/row>/g)].map(([,row])=>Object.fromEntries(
  [...row.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/g)].map(([,column,text,value])=>[column,text??Number(value)])));
 return body.map(row=>Object.fromEntries(Object.entries(head).map(([column,header])=>[header,row[column]])));
}
const db=openDb(':memory:');seedPermissions(db);
const office=insert(db,'org_units',{code:'BPB_S',name:'Kantor Uji',is_active:1}),post=insert(db,'org_units',{code:'UJI-U1',name:'Pos Uji',parent_id:office.id,is_active:1});
const position=(code,name,unit)=>insert(db,'positions',{code,name,org_unit_id:unit.id,is_active:1});
position('BPB_PLK_P081_STAF','Staf Kebersihan Bangunan',post);
position('BPB_PLK_P082_THL','THL Pertamanan',post);
position('BPB_OP_P070','Staf Pelayanan Parkir',post);
position('BPB_PLK_P074','Staf Keamanan Wilayah I',post);
const employee=(no,name,pos,boss=null,phone=null)=>{const e=insert(db,'employees',{employee_no:no,full_name:name,employment_status:'Tetap',joined_on:'2020-01-01',is_active:1,phone});insert(db,'employee_placements',{employee_id:e.id,position_id:pos.id,supervisor_employee_id:boss?.id||null,valid_from:'2020-01-01',is_primary:1});return e;};
const head=employee('UJI-001','Kepala Uji',position('UJI-P1','Kepala Kantor Uji',office));
const guard=employee('UJI-002','Petugas Uji Satu',position('UJI-P2','Petugas Pos Uji',post),head,'0812-3456-7890');
const helper=employee('UJI-003','Pekerja Harian Uji',position('UJI-P3','THL Pos Uji',post),head);
const user=insert(db,'users',{username:'absensi.uji',password_hash:hashPasswordSync('UjiAbsensi!2026'),employee_id:head.id,status:'ACTIVE',must_change_password:0,failed_login_count:0,password_changed_at:now()});
insert(db,'user_roles',{user_id:user.id,role_id:one(db,"SELECT id FROM roles WHERE code='ABSENSI_PENGELOLA'").id,scope_kind:'ALL'});
// Tanggal uji tetap bisa dibuka kapan pun suite dijalankan.
run(db,"UPDATE attendance_schedule_units SET starts_on='2026-01-01' WHERE org_unit_id=?",office.id);
const port=await freePort(),base=`http://127.0.0.1:${port}`,dataDir=mkdtempSync(resolve(tmpdir(),'attendance-ui-'));
const app=createApp({db,dataDir,origin:base});
await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
const browser=await chromium.launch({args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
const tile=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX5kAAAAASUVORK5CYII=','base64');
let checks=0;const check=async(name,work)=>{await work();console.log('PASS '+name);checks++;};
const shot=async(page,name)=>{if(shots)await page.screenshot({path:resolve(shots,name+'.png'),fullPage:false});};
async function watch(context){
 await context.route('https://tile.openstreetmap.org/**',r=>r.fulfill({status:200,contentType:'image/png',body:tile}));
 await context.route(url=>!url.href.startsWith(base)&&!url.href.startsWith('https://tile.openstreetmap.org/')&&!url.href.startsWith('data:')&&!url.href.startsWith('blob:'),r=>{throw new Error('Unexpected request '+r.request().url());});
 await context.addInitScript(()=>{window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));});
}
const phoneContext=async(location={latitude:-8.37412,longitude:115.45121,accuracy:8})=>{
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2,permissions:['geolocation','camera'],geolocation:location,locale:'id-ID',timezoneId:'Asia/Makassar',
  userAgent:'Mozilla/5.0 (Linux; Android 13; HP Uji) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36'});
 await watch(context);return context;
};
try{
 const portalContext=await browser.newContext({viewport:{width:1366,height:900},acceptDownloads:true,locale:'id-ID',timezoneId:'Asia/Makassar',permissions:['geolocation'],geolocation:{latitude:-8.3741,longitude:115.4512,accuracy:20}});
 await watch(portalContext);
 const portal=await portalContext.newPage();
 const errors=[];portal.on('pageerror',e=>errors.push(e.message));
 const dialog=()=>portal.locator('dialog[open]').last();
 const menu=portal.getByRole('navigation',{name:'Menu absensi'});
 const tab=async name=>{
  await menu.getByRole('link',{name,exact:true}).click();
  await menu.getByRole('link',{name,exact:true}).and(menu.locator('[aria-current=page]')).waitFor();
 };

 await check('release gate: without the attendance routes on the server the Absensi menu stays hidden',async()=>{
  const context=await browser.newContext({viewport:{width:1366,height:900}});await watch(context);
  // Seperti produksi sebelum migrasi dan tambalan portal-api: rute absensi menjawab 404.
  await context.route(`${base}/api/attendance/**`,r=>r.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'Halaman tidak ditemukan.'})}));
  const page=await context.newPage(),problems=[];page.on('pageerror',e=>problems.push(e.message));
  await page.goto(base+'/');await page.fill('#login-form [name=username]','absensi.uji');await page.fill('#login-form [name=password]','UjiAbsensi!2026');
  // Ditunggu sebelum login dikirim: pemeriksaan menu bisa selesai sebelum navigasi tampil.
  const probed=page.waitForResponse(r=>r.url().includes('/api/attendance/overview'));
  await page.click('#login-form [type=submit]');
  await page.locator('.nav-link',{hasText:'Cuti'}).waitFor();
  await probed;await page.waitForTimeout(300);
  assert.equal(await page.locator('.nav-link',{hasText:'Absensi'}).count(),0,'menu Absensi tersembunyi');
  await page.goto(base+'/#attendance?tab=today');await page.locator('.nav-link',{hasText:'Cuti'}).waitFor();await page.waitForTimeout(300);
  assert.notEqual(await page.evaluate(()=>location.hash.split('?')[0]),'#attendance','rute Absensi tidak dibuka');
  assert.equal(await page.getByRole('heading',{name:'Absensi',exact:true}).count(),0);
  assert.deepEqual(problems,[]);await context.close();
 });
 await check('release gate: a temporary error does not hide the Absensi menu for the rest of the session',async()=>{
  const context=await browser.newContext({viewport:{width:1366,height:900}});await watch(context);
  let calls=0;
  await context.route(`${base}/api/attendance/overview`,r=>++calls===1?r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Layanan sedang sibuk.'})}):r.continue());
  const page=await context.newPage(),problems=[];page.on('pageerror',e=>problems.push(e.message));
  await page.goto(base+'/');await page.fill('#login-form [name=username]','absensi.uji');await page.fill('#login-form [name=password]','UjiAbsensi!2026');
  const failed=page.waitForResponse(r=>r.url().includes('/api/attendance/overview')&&r.status()===503);
  await page.click('#login-form [type=submit]');
  await page.locator('.nav-link',{hasText:'Cuti'}).waitFor();
  await failed;await page.waitForTimeout(300);
  assert.equal(await page.locator('.nav-link',{hasText:'Absensi'}).count(),0);
  // Berpindah halaman memeriksa ulang; menu muncul tanpa memuat ulang atau masuk lagi.
  await page.locator('.nav-link',{hasText:'Informasi Internal'}).click();
  await page.locator('.nav-link',{hasText:'Absensi'}).waitFor({timeout:10000});
  assert(calls>=2);assert.deepEqual(problems,[]);await context.close();
 });
 await check('portal: Absensi menu and tabs follow the account capabilities',async()=>{
  await portal.goto(base+'/');await portal.fill('#login-form [name=username]','absensi.uji');await portal.fill('#login-form [name=password]','UjiAbsensi!2026');await portal.click('#login-form [type=submit]');
  await portal.locator('.nav-link',{hasText:'Absensi'}).click();
  await portal.getByRole('heading',{name:'Absensi',exact:true}).waitFor();
  const labels=['Hari ini','Rekap','Perlu dicek','Persetujuan Izin','Absen saya','Jadwal Kerja','Acuan Shift','HP Absen','Titik Absen'];
  assert.deepEqual(await menu.getByRole('link').allTextContents(),labels);
  await portal.setViewportSize({width:390,height:844});
  const picker=menu.getByRole('combobox',{name:'Menu absensi'});
  await picker.waitFor();
  assert.deepEqual(await picker.locator('option').allTextContents(),labels);
  assert.equal(await menu.getByRole('link').count(),0);
  assert(await portal.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await picker.selectOption('schedule');
  await portal.locator('[data-att-schedule-form]').waitFor();
  await portal.goBack();
  await portal.locator('.attendance-today').waitFor();
  assert.equal(await picker.inputValue(),'today');
  await portal.setViewportSize({width:1366,height:900});
 });
 await check('portal: Jadwal Kerja shows the unit shift and holidays for the selected date',async()=>{
  await tab('Jadwal Kerja');
  const dateInput=portal.getByLabel('Tanggal jadwal');
  const result=portal.locator('#attendance-content tbody tr');
  const chooseDate=async date=>{
   const response=portal.waitForResponse(r=>r.url().includes('/api/attendance/schedule?date='+date)&&r.ok());
   await dateInput.fill(date);
   await portal.locator('[data-att-schedule-form]').getByRole('button',{name:'Terapkan'}).click();
   await response;
  };
  await chooseDate('2026-11-28');
  await result.getByText('10001',{exact:true}).waitFor();
  assert.equal(await result.count(),1);
  await result.getByText('13:00',{exact:true}).waitFor();
  await result.getByText('08:16',{exact:true}).waitFor();
  assert((await result.textContent()).includes('Kepala Uji'));
  await chooseDate('2026-11-29');
  await result.getByText('Libur mingguan',{exact:true}).waitFor();
  await chooseDate('2026-12-25');
  await result.getByText('Hari libur',{exact:true}).waitFor();
  await result.getByText('Natal',{exact:true}).waitFor();
 });
 await check('portal: Acuan Shift shows all options for the selected position without assigning a shift',async()=>{
  await tab('Acuan Shift');
  const positionInput=portal.getByLabel('Posisi',{exact:true});
  const rows=portal.locator('#attendance-content tbody tr');
  await positionInput.selectOption('BPB_PLK_P081_STAF');
  assert.equal(await rows.count(),6);
  assert.deepEqual(await rows.last().locator('td').allTextContents(),['63006','Kebersihan Gedung C 1/2 Shift','08:00','13:00','08:16']);
  await positionInput.selectOption('BPB_PLK_P082_THL');
  await portal.getByRole('heading',{name:'THL Pertamanan',exact:true}).waitFor();
  assert.deepEqual(await rows.first().locator('td').allTextContents(),['62001','Pertamanan','08:00','16:00','08:16']);
  assert.equal(await rows.count(),2);
  await positionInput.selectOption('BPB_OP_P070');
  assert.deepEqual(await rows.locator('td:first-child').allTextContents(),['21001','21002','21003']);
  assert.deepEqual(await rows.first().locator('td').allTextContents(),['21001','Ops. Parkir Shift 1','07:00','15:00','07:16']);
  await positionInput.selectOption('BPB_PLK_P074');
  assert.equal(await rows.count(),12);
  await rows.getByText('07:00 (esok hari)',{exact:true}).waitFor();
  assert.deepEqual(await rows.last().locator('td').allTextContents(),['73000','Keamanan Malam 0','22:00','06:00 (esok hari)','22:16']);
  assert.equal(await portal.getByLabel('Tanggal jadwal').count(),0);
 });
 await check('portal: a point is placed with pasted Google Maps coordinates and drawn on the map with its radius',async()=>{
  await tab('Titik Absen');
  await portal.locator('.notice',{hasText:'Belum ada titik absen aktif'}).waitFor();
  await portal.locator('#attendance-map.leaflet-container').waitFor();
  await portal.locator('[data-att=point-new]').click();
  const d=dialog();await d.locator('[name=name]').fill('Kantor Uji');
  await d.locator('[data-paste]').fill('https://www.google.com/maps/place/@-8.3741000,115.4512000,17z');
  assert.equal(await d.locator('[name=latitude]').inputValue(),'-8.3741000');assert.equal(await d.locator('[name=longitude]').inputValue(),'115.4512000');
  await d.locator('[data-map].leaflet-container path.leaflet-interactive').first().waitFor();
  await d.locator('[name=radius_m]').fill('100');
  await d.getByRole('button',{name:'Simpan'}).click();
  await portal.locator('#attendance-content td',{hasText:'Kantor Uji'}).waitFor();
  assert.equal(await portal.locator('#attendance-content td',{hasText:'100 m'}).count(),1);
  await portal.locator('#attendance-map path.leaflet-interactive').first().waitFor();
  assert.equal(await portal.locator('#attendance-map .leaflet-control-attribution').textContent(),'Leaflet | © OpenStreetMap');
  await shot(portal,'portal-titik-absen');
 });
 const shareLink=async()=>{const d=dialog();const link=await d.locator('[data-link]').inputValue();const wa=await d.locator('a',{hasText:'Kirim lewat WhatsApp'}).getAttribute('href');await d.locator('summary').click();await d.locator('.attendance-qr svg').waitFor();return {link,wa,d};};
 // Tautan HP pribadi baru dari menu HP Absen untuk pegawai yang dicari dengan `query`.
 const personalPhoneLink=async(query,name)=>{
  await tab('HP Absen');await portal.locator('[data-att=device-personal]').click();
  const d=dialog();await d.locator('[role=combobox]').fill(query);await d.locator('[role=option]',{hasText:name}).click();await d.getByRole('button',{name:'Simpan'}).click();
  return shareLink();
 };
 const deviceOf=link=>one(db,'SELECT * FROM attendance_devices WHERE registration_token_hash=?',digest(link.split('#daftar=')[1]));
 let supervisorLink,personalLink;
 await check('portal: personal phones get single-use WhatsApp links (QR optional); shared phones can no longer be registered',async()=>{
  await tab('HP Absen');
  assert.equal(await portal.locator('[data-att=device-shared]').count(),0,'tombol Daftarkan HP bersama tidak ada lagi');
  let share=await personalPhoneLink('kepala','Kepala Uji');supervisorLink=share.link;
  assert.match(supervisorLink,new RegExp(`^${base.replace(/[.]/g,'\\.')}/absen/#daftar=[a-f0-9]{64}$`));assert.match(share.wa,/^https:\/\/wa\.me\/\?text=/);
  assert.match(await share.d.textContent(),/Kepala Uji/);
  await shot(portal,'portal-tautan-hp');
  await share.d.locator('[data-close]').first().click();
  await portal.locator('#attendance-content td',{hasText:'HP pribadi Kepala Uji'}).waitFor();
  share=await personalPhoneLink('petugas','Petugas Uji Satu');personalLink=share.link;
  assert.match(share.wa,/^https:\/\/wa\.me\/6281234567890\?text=/,'nomor HP pegawai dipakai untuk WhatsApp');
  await share.d.locator('[data-close]').first().click();
 });
 const phone=await phoneContext(),hp=await phone.newPage();
 const phoneLog=[];hp.on('console',m=>phoneLog.push(`${m.type()}: ${m.text()}`));hp.on('pageerror',e=>phoneLog.push('pageerror: '+e.message));hp.on('requestfailed',r=>phoneLog.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
 const screen=async text=>{try{await hp.locator('#app h1',{hasText:text}).waitFor({timeout:15000});}catch(error){console.error('PHONE SCREEN:',await hp.locator('#app').innerText().catch(()=>'?'),'\nLOG:',phoneLog.join('\n'));throw error;}};
 await check('supervisor phone: registration link, then the supervisor checks in a direct report with a selfie inside the point',async()=>{
  await hp.goto(supervisorLink);await screen('Daftarkan HP ini untuk absen');
  assert.equal(await hp.evaluate(()=>location.hash),'','token dihapus dari alamat');
  await hp.locator('#app',{hasText:'HP pribadi milik Kepala Uji'}).waitFor();
  await hp.getByRole('button',{name:'Ya, daftarkan'}).click();await screen('HP berhasil didaftarkan');
  await hp.getByRole('button',{name:'Mulai absen'}).click();
  await hp.locator('.person .name',{hasText:'Kepala Uji'}).waitFor();
  const headerHeight=()=>hp.locator('header.top').evaluate(el=>Math.round(el.getBoundingClientRect().height));
  assert(await hp.locator('#back').isHidden());const plainHeader=await headerHeight();
  await shot(hp,'hp-pemilik-atasan');
  await hp.getByRole('button',{name:'Absen untuk bawahan'}).click();await screen('Absen untuk siapa?');
  assert.deepEqual(await hp.locator('[data-lists] .group').allTextContents(),['Saya','Bawahan langsung']);
  assert.deepEqual(await hp.locator('[data-lists] [data-action=choose]').evaluateAll(list=>list.map(b=>b.firstChild.textContent)),['Kepala Uji','Pekerja Harian Uji','Petugas Uji Satu']);
  assert.equal(await hp.locator('[data-search]').count(),0,'tanpa pencarian nama di luar bawahan langsung');
  await shot(hp,'hp-pilih-nama');
  await hp.locator('[data-action=choose]',{hasText:'Pekerja Harian Uji'}).click();await screen('Absen untuk bawahan langsung');
  assert(await hp.locator('#back').isVisible());
  assert.equal(await headerHeight(),plainHeader,'kepala halaman tidak berubah tinggi saat tombol Kembali tampil');
  await hp.getByRole('button',{name:'Ya, benar'}).click();
  await hp.locator('.status',{hasText:'Belum absen masuk hari ini.'}).waitFor();
  await hp.locator('.person .muted',{hasText:'Absen untuk bawahan langsung'}).waitFor();
  assert.match(await hp.locator('#device-label').textContent(),/^HP pribadi Kepala Uji$/);
  await shot(hp,'hp-masuk-pulang');
  await hp.locator('[data-action=kind][data-kind=IN]').click();await screen('Selfie untuk absen MASUK');
  await hp.locator('[data-action=shoot]:not([disabled])').waitFor({timeout:15000});
  await hp.locator('[data-location]',{hasText:'Lokasi didapat'}).waitFor({timeout:15000});
  await hp.locator('[data-action=shoot]').click();
  await screen('Periksa foto absen MASUK');
  assert(await hp.getByAltText('Selfie yang akan dikirim').evaluate(img=>img.decode().then(()=>img.naturalWidth>0)));
  assert.equal(one(db,'SELECT count(*) n FROM attendance_events').n,0);
  // Ambil ulang dan Kembali dari pratinjau langsung membuka kamera: lokasi tidak dicari dan radius tidak dicek ulang.
  let locationChecks=0;const countCheck=req=>{if(req.url().endsWith('/api/attendance-form/check-location'))locationChecks++;};
  hp.on('request',countCheck);
  await hp.getByRole('button',{name:'Ambil ulang foto'}).click();
  await screen('Selfie untuk absen MASUK');assert.match(await hp.locator('[data-location]').textContent(),/^Lokasi didapat/);
  await hp.locator('[data-action=shoot]:enabled').click();
  await screen('Periksa foto absen MASUK');
  await hp.locator('header').getByRole('button',{name:'Kembali'}).click();
  await screen('Selfie untuk absen MASUK');
  hp.off('request',countCheck);assert.equal(locationChecks,0);
  assert.equal(one(db,'SELECT count(*) n FROM attendance_events').n,0);
  await hp.locator('[data-action=shoot]:enabled').click();
  const preview=await hp.getByAltText('Selfie yang akan dikirim').getAttribute('src');
  // Selama pratinjau GPS masih berjalan. Titik baru yang lebih kasar dan jauh (±500 m, 2 km ke timur)
  // tidak menggantikan titik akurat dalam 30 detik terakhir. Lalu kiriman ditolak sesudah foto
  // dikonfirmasi (titik absen dipindah sementara 0,01° ke utara): jarak di pesan dihitung dari titik
  // akurat (±1,1 km, bukan ±2,5 km), dan "Cek lokasi lagi" mengirim ulang foto yang sama dengan
  // kunci kiriman yang sama, tanpa membuka kamera lagi.
  await phone.setGeolocation({latitude:-8.37412,longitude:115.47121,accuracy:500});await hp.waitForTimeout(1000);
  const sentKeys=[];const keepKey=req=>{if(req.url().endsWith('/api/attendance-form/submit'))sentKeys.push(JSON.parse(JSON.parse(req.postData()).payload).client_key);};
  hp.on('request',keepKey);
  await hp.evaluate(()=>{window.__resendCameraCalls=0;const devices=navigator.mediaDevices,open=devices.getUserMedia.bind(devices);window.__realGetUserMedia=open;devices.getUserMedia=constraints=>{window.__resendCameraCalls++;return open(constraints);};});
  run(db,'UPDATE attendance_points SET latitude=latitude+0.01');
  await hp.getByRole('button',{name:'Kirim absen'}).click();await screen('Absen ditolak');
  const rejected=await hp.locator('.status.bad').textContent();
  assert.match(rejected,/di luar radius absen/);
  const distance=Number(rejected.match(/Lokasi Anda (\d+) m/)?.[1]);assert(distance>1000&&distance<1500,`jarak dari titik akurat: ${rejected}`);
  assert.match(await hp.locator('#app').innerText(),/Foto tadi dikirim ulang\./);
  assert.equal(one(db,'SELECT count(*) n FROM attendance_events').n,0);
  run(db,'UPDATE attendance_points SET latitude=latitude-0.01');
  await phone.setGeolocation({latitude:-8.37412,longitude:115.45121,accuracy:8});
  await hp.getByRole('button',{name:'Cek lokasi lagi'}).click();
  await hp.locator('.success .kind',{hasText:'MASUK TERCATAT'}).waitFor({timeout:20000});
  hp.off('request',keepKey);
  assert.equal(sentKeys.length,2);assert.equal(sentKeys[0],sentKeys[1]);
  assert.equal(await hp.evaluate(()=>window.__resendCameraCalls),0);
  await hp.evaluate(()=>{navigator.mediaDevices.getUserMedia=window.__realGetUserMedia;});
  assert.match(await hp.locator('.success .where').textContent(),/^Kantor Uji \(\d+ m\)$/);
  assert.equal(await hp.locator('.success .who').textContent(),'Pekerja Harian Uji');
  await shot(hp,'hp-tercatat');
  const row=one(db,'SELECT * FROM attendance_events WHERE employee_id=?',helper.id);
  assert.deepEqual(readFileSync(resolve(dataDir,'attendance',row.photo_storage_key)),Buffer.from(preview.split(',')[1],'base64'));
  assert.equal(row.kind,'IN');assert.equal(row.within_point,1);assert(row.photo_size>1000&&row.photo_size<=300*1024);
  assert.deepEqual(readdirSync(resolve(dataDir,'attendance')),[row.photo_storage_key]);
  assert.deepEqual(readFileSync(resolve(dataDir,'attendance',row.photo_storage_key)).subarray(0,3),Buffer.from([0xff,0xd8,0xff]));
 });
 await check('supervisor phone: back to the owner after each check-in; the portal controls who can submit outside the radius',async()=>{
  await hp.getByRole('button',{name:'Selesai'}).click();
  await hp.locator('.person .name',{hasText:'Kepala Uji'}).waitFor();
  await phone.setGeolocation({latitude:-8.3700,longitude:115.4512,accuracy:10});
  await hp.getByRole('button',{name:'Absen untuk bawahan'}).click();await screen('Absen untuk siapa?');
  await hp.locator('[data-action=choose]',{hasText:'Petugas Uji Satu'}).first().click();await hp.getByRole('button',{name:'Ya, benar'}).click();
  let submissions=0;
  const countSubmit=req=>{if(req.url().endsWith('/api/attendance-form/submit'))submissions++;};
  hp.on('request',countSubmit);
  await hp.evaluate(()=>{
   window.__cameraCalls=0;
   const devices=navigator.mediaDevices,open=devices.getUserMedia.bind(devices);
   devices.getUserMedia=constraints=>{window.__cameraCalls++;return open(constraints);};
  });
  await hp.locator('[data-action=kind][data-kind=IN]').click();await screen('Absen ditolak');
  assert.match(await hp.locator('.status.bad').textContent(),/di luar radius absen/);
  assert.equal(await hp.evaluate(()=>window.__cameraCalls),0);assert.equal(submissions,0);
  assert.equal(await hp.locator('[data-action=reason]').count(),0);
  assert.equal(one(db,'SELECT count(*) n FROM attendance_events WHERE employee_id=?',guard.id).n,0);
  await tab('Titik Absen');
  const access=portal.locator('section.card').filter({has:portal.getByRole('heading',{name:'Absen di luar area kantor',exact:true})});
  await access.getByRole('button',{name:'Beri akses'}).click();
  const grant=dialog();await grant.getByRole('combobox').fill('Petugas Uji Satu');
  await grant.getByRole('option',{name:/Petugas Uji Satu/}).click();
  await grant.getByRole('button',{name:'Beri akses'}).click();
  await access.getByText('Petugas Uji Satu',{exact:true}).waitFor();
  await hp.getByRole('button',{name:'Kembali'}).click();
  await hp.locator('[data-action=kind][data-kind=IN]').click();await screen('Selfie untuk absen MASUK');
  await hp.locator('[data-action=shoot]:not([disabled])').click();
  await screen('Periksa foto absen MASUK');
  assert.equal(submissions,0);
  await hp.getByRole('button',{name:'Kirim absen'}).click();
  await hp.locator('.success .where',{hasText:'Di luar titik'}).waitFor({timeout:20000});
  const row=one(db,'SELECT * FROM attendance_events WHERE employee_id=?',guard.id);
  assert.deepEqual([row.within_point,row.outside_reason,row.outside_note,JSON.parse(row.flags).includes('DI_LUAR_TITIK')],[0,'IZIN_LUAR_AREA',null,true]);
  assert.equal(await hp.evaluate(()=>window.__cameraCalls),1);assert.equal(submissions,1);hp.off('request',countSubmit);
  portal.once('dialog',d=>d.accept());
  await access.getByRole('button',{name:'Cabut akses'}).click();
  await access.getByText('Belum ada pegawai yang diberi akses.').waitFor();
  await tab('HP Absen');
  assert.deepEqual(await hp.evaluate(()=>window.__csp),[]);
 });
 await check('personal phone without direct reports: the owner opens straight to MASUK/PULANG and cannot pick another name',async()=>{
  const own=await phoneContext(),page=await own.newPage();
  await page.goto(personalLink);await page.locator('#app',{hasText:'HP pribadi milik Petugas Uji Satu'}).waitFor();
  await page.getByRole('button',{name:'Ya, daftarkan'}).click();await page.getByRole('button',{name:'Mulai absen'}).click();
  await page.locator('.person .name',{hasText:'Petugas Uji Satu'}).waitFor();
  await page.locator('.status',{hasText:'Sudah absen masuk pukul'}).waitFor();
  assert.equal(await page.locator('[data-action=kind][data-kind=OUT]').getAttribute('class'),'suggested','PULANG disarankan karena sudah diabsenkan masuk oleh atasannya');
  assert(await page.locator('[data-action=kind][data-kind=IN]').isDisabled(),'MASUK hanya sekali sehari');
  assert.equal(await page.locator('[data-action=kind][data-kind=IN] small').textContent(),'Sudah tercatat');
  assert.equal(await page.locator('[data-action=pick]').count(),0,'tanpa tombol absen untuk orang lain');
  await shot(page,'hp-pemilik-tanpa-bawahan');
  const navigation=page.getByRole('navigation',{name:'Menu pegawai'});
  assert.deepEqual(await navigation.locator('button > span:not(#notification-badge)').allTextContents(),['Absensi','Cuti','Izin','Notifikasi']);
  // Cuti is a cloud-only workflow; exercise its mobile UI against a fake owner-only transport.
  let leaveSent=false,leaveCancelled=null;
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  await page.route('**/api/attendance-form/leave-*',async route=>{
   const action=route.request().url().split('/').at(-1),body=JSON.parse(route.request().postDataJSON().payload);
   assert(!('employee_id' in body),'the device—not the form—identifies the applicant');
   const result=action==='leave-context'?{today,eligible:true,can_request:true,available_days:leaveSent?7:8,reserved_days:leaveSent?1:0,approvers:['Atasan Uji','Pimpinan Uji'],leave_types:[{code:'ANNUAL',name:'Cuti tahunan',max_days:366,calendar_days:false,deducts_balance:true,note:'Pilih hari kerja.'}],items:leaveSent?[{id:'leave-ui',leave_type:'ANNUAL',dates:[today],day_count:1,reason:'Cuti uji',status:leaveCancelled?'CANCELLED':'PENDING',row_version:1,can_cancel:!leaveCancelled,current_step:1,total_steps:2,approver_name:'Atasan Uji'}]:[]}:action==='leave-preview'?{dates:body.dates,day_count:body.dates.length,approvers:['Atasan Uji','Pimpinan Uji'],conflicts:[]}:action==='leave-cancel'?(leaveCancelled=body,{id:'leave-ui',status:'CANCELLED'}):(leaveSent=true,{id:'leave-ui',status:'PENDING'});
   await route.fulfill({json:result});
  });
  await navigation.getByRole('button',{name:'Cuti'}).click();
  await page.getByRole('heading',{name:'Ajukan cuti'}).waitFor();
  await page.getByRole('button',{name:'Pilih tanggal'}).click();
  await page.locator('[name=leave_date]').check();
  await page.getByLabel('Alasan cuti').fill('Cuti uji');
  await page.getByRole('button',{name:'Periksa pengajuan'}).click();
  await page.getByRole('button',{name:'Kirim pengajuan'}).click();
  await page.getByText('Menunggu persetujuan',{exact:true}).waitFor();
  await shot(page,'hp-cuti');
  // Pembatalan dari riwayat: versi pengajuan ikut dikirim, lalu daftar dimuat ulang.
  const cancelling=page.locator('[data-leave-cancel]'),opener=page.locator('summary',{hasText:'Batalkan pengajuan'});
  assert(await opener.evaluate(el=>el.getBoundingClientRect().height)>=44,'cukup besar untuk jari');
  await opener.click();await cancelling.getByLabel('Alasan pembatalan').fill('Tidak jadi');
  await shot(page,'hp-cuti-batal');
  await cancelling.getByRole('button',{name:'Batalkan pengajuan'}).click();
  await page.getByText('Pengajuan cuti dibatalkan.',{exact:true}).waitFor();
  assert.deepEqual(leaveCancelled,{request_id:'leave-ui',row_version:1,note:'Tidak jadi'});
  await page.getByText('Dibatalkan',{exact:true}).waitFor();assert.equal(await cancelling.count(),0);
  assert(leaveSent);await page.unroute('**/api/attendance-form/leave-*');
  await navigation.getByRole('button',{name:'Izin'}).click();
  await page.getByRole('heading',{name:'Ajukan izin'}).waitFor();
  const dayFromNow=days=>new Date(Date.now()+8*3600000+days*86400000).toISOString().slice(0,10);
  assert.deepEqual(await page.getByLabel('Tanggal izin').evaluate(el=>[el.min,el.max]),[dayFromNow(-7),dayFromNow(31)],'batas tanggal dari server');
  await page.getByText('Tanggalnya paling lama 7 hari ke belakang.').waitFor();
  await page.getByLabel('Tanggal izin').fill(dayFromNow(1));
  await page.getByLabel('Alasan izin').fill('Keperluan izin uji');
  await page.getByRole('button',{name:'Kirim pengajuan'}).click();
  await page.getByText('Menunggu persetujuan',{exact:true}).waitFor();
  await shot(page,'hp-izin');
  // Lonceng portal atasan memuat izin yang menunggu tanpa memuat ulang halaman, dan hilang sesudah diputuskan.
  const bellCount=count=>portal.waitForFunction(text=>[...document.querySelectorAll('[data-bell-count]')].every(el=>text?!el.hidden&&el.textContent===text:el.hidden),count);
  await bellCount('');
  await portal.evaluate(()=>window.dispatchEvent(new Event('focus')));await bellCount('1');
  await portal.getByRole('button',{name:'Buka notifikasi'}).click();
  await shot(portal,'portal-lonceng-izin');
  await portal.locator('.bell-panel a',{hasText:'Izin menunggu persetujuan Anda'}).click();
  await menu.getByRole('link',{name:'Persetujuan Izin',exact:true}).and(menu.locator('[aria-current=page]')).waitFor();
  const request=portal.locator('tr',{hasText:'Keperluan izin uji'});
  await request.getByRole('button',{name:'Setujui'}).click();
  await dialog().getByRole('button',{name:'Setujui izin'}).click();
  await portal.getByText('Izin disetujui.',{exact:true}).waitFor();await bellCount('');
  await page.getByRole('button',{name:'Perbarui status izin'}).click();
  await page.getByText('Disetujui',{exact:true}).waitFor();
  await navigation.getByRole('button',{name:'Absensi'}).click();
  await page.locator('.person .name',{hasText:'Petugas Uji Satu'}).waitFor();
  assert.equal(await navigation.locator('[aria-current=page]').innerText(),'Absensi');

  await own.setGeolocation({latitude:-8.3700,longitude:115.4512,accuracy:10});
  await page.locator('[data-action=kind][data-kind=OUT]').click();await page.getByRole('heading',{name:'Absen ditolak'}).waitFor();
  assert.equal(await page.locator('video,[data-action=reason]').count(),0);
  await page.getByRole('button',{name:'Kembali'}).click();
  await page.locator('.person .name',{hasText:'Petugas Uji Satu'}).waitFor();
  assert.equal(await page.locator('[data-action=pick]').count(),0);
  assert.deepEqual(await page.evaluate(()=>window.__csp),[]);
  await own.close();
 });
 await check('phone inbox: the bell follows when the app returns; a tapped alert opens at once, after asking about a draft, or after the check-in',async()=>{
  // Kotak notifikasi hanya ada di cloud, jadi balasannya tiruan. Push yang diketuk dikirim lewat pesan service worker.
  let unread=1;
  await hp.route('**/api/attendance-form/notification*',route=>route.fulfill({json:route.request().url().endsWith('/notification-count')?{unread}:
   {unread,items:[{id:'uji',kind:'permit-approval',state:'PENDING',created_at:new Date().toISOString(),read_at:null}],next:null,subscribed:false,public_key:null}}));
  const nav=name=>hp.getByRole('navigation',{name:'Menu pegawai'}).getByRole('button',{name:new RegExp('^'+name)}).click();
  const tap=()=>hp.evaluate(()=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data:{type:'open-inbox'}})));
  const resume=()=>hp.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  const badge=count=>hp.locator('#notification-badge',{hasText:new RegExp(`^${count}$`)}).waitFor();
  const inbox=()=>hp.locator('[data-inbox] .notice-row').waitFor(),bar=hp.locator('[data-push-bar]');
  await phone.setGeolocation({latitude:-8.37412,longitude:115.45121,accuracy:8});
  await hp.reload();await hp.locator('.person .name',{hasText:'Kepala Uji'}).waitFor();
  await resume();await badge(1);unread=2;await resume();await badge(2);
  // Daftar yang sedang terbuka ikut dimuat ulang.
  await nav('Notifikasi');await inbox();unread=3;await resume();await hp.getByText('Belum dibaca (3)',{exact:true}).waitFor();await badge(3);
  // Layar biasa dan formulir kosong: langsung dibuka.
  await nav('Izin');await hp.getByRole('heading',{name:'Ajukan izin'}).waitFor();await tap();await inbox();
  // Layar yang masih dimuat: dibuka begitu siap.
  await hp.route('**/api/attendance-form/permits',async route=>{await tap();await route.fallback();},{times:1});
  await nav('Izin');await inbox();
  // Isian yang belum dikirim tidak hilang tanpa bertanya.
  await nav('Izin');await hp.getByLabel('Alasan izin').fill('Belum dikirim');await tap();
  await bar.getByText('Isian yang belum dikirim akan hilang bila dibuka sekarang.').waitFor();
  await shot(hp,'hp-pemberitahuan-saat-mengisi');
  await bar.getByRole('button',{name:'Tutup'}).click();
  assert.deepEqual([await bar.count(),await hp.getByLabel('Alasan izin').inputValue()],[0,'Belum dikirim']);
  await tap();await bar.getByRole('button',{name:'Buka'}).click();await inbox();
  // Absen yang sedang berjalan diselesaikan dulu, lalu pemberitahuannya terbuka sendiri.
  await nav('Absensi');await hp.locator('[data-action=kind][data-kind=IN]').click();await screen('Selfie untuk absen MASUK');
  await hp.locator('[data-action=shoot]:not([disabled])').waitFor({timeout:15000});
  await tap();await bar.getByText('Akan terbuka sesudah absen selesai.').waitFor();
  assert.deepEqual([await bar.getByRole('button').allTextContents(),await hp.locator('[data-action=shoot]').isEnabled()],[['Tutup'],true]);
  await shot(hp,'hp-pemberitahuan-saat-absen');
  await hp.locator('header').getByRole('button',{name:'Kembali'}).click();await inbox();
  // Pemberitahuan lama tidak muncul lagi saat pindah tab.
  await nav('Absensi');await hp.locator('.person .name',{hasText:'Kepala Uji'}).waitFor();
  await nav('Izin');await hp.getByRole('heading',{name:'Ajukan izin'}).waitFor();
  assert.equal(await hp.locator('[data-inbox],[data-push-bar]').count(),0);
  assert.equal(one(db,'SELECT count(*) n FROM attendance_events WHERE employee_id=?',head.id).n,0);
  await hp.unroute('**/api/attendance-form/notification*');
  assert.deepEqual(await hp.evaluate(()=>window.__csp),[]);
 });
 await check('order on the phone: MASUK once a day, PULANG only after MASUK; a change made elsewhere is refused before the camera',async()=>{
  // HP atasan kembali ke pemiliknya, Kepala Uji, yang belum absen hari ini.
  await phone.setGeolocation({latitude:-8.37412,longitude:115.45121,accuracy:8});
  await hp.reload();await hp.locator('.person .name',{hasText:'Kepala Uji'}).waitFor();
  await hp.locator('.status',{hasText:'Belum absen masuk hari ini.'}).waitFor();
  const button=kind=>hp.locator(`[data-action=kind][data-kind=${kind}]`);
  assert.deepEqual([await button('IN').isEnabled(),await button('OUT').isDisabled(),await button('OUT').locator('small').textContent()],[true,true,'Sesudah masuk']);
  // Selagi layar ini terbuka, jam masuk Kepala Uji dicatat atasan di portal (lupa absen masuk).
  const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  insert(db,'attendance_corrections',{employee_id:head.id,work_date:day,in_at:new Date(Date.now()-60000).toISOString(),reason:'Uji urutan absen',created_by:user.id});
  const kinds=[];const keepKind=req=>{if(req.url().endsWith('/api/attendance-form/check-location'))kinds.push(JSON.parse(JSON.parse(req.postData()).payload).kind);};
  hp.on('request',keepKind);
  await hp.evaluate(()=>{window.__orderCameraCalls=0;const devices=navigator.mediaDevices,open=devices.getUserMedia.bind(devices);window.__orderGetUserMedia=open;devices.getUserMedia=constraints=>{window.__orderCameraCalls++;return open(constraints);};});
  await button('IN').click();await screen('Absen tidak dicatat');
  assert.match(await hp.locator('.status.warn').textContent(),/Absen MASUK sudah tercatat dan belum pulang/);
  assert.equal(await hp.evaluate(()=>window.__orderCameraCalls),0,'kamera tidak dibuka');
  await shot(hp,'hp-urutan-ditolak');
  await hp.getByRole('button',{name:'Lihat status terbaru'}).click();
  // Batas absen pulang 9 jam sejak jam masuk yang dicatat atasan.
  const entered=new Date(Date.parse(one(db,'SELECT in_at FROM attendance_corrections WHERE employee_id=? ORDER BY created_at DESC LIMIT 1',head.id).in_at));
  const clock=d=>new Intl.DateTimeFormat('id-ID',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Makassar'}).format(d);
  await hp.locator('.status',{hasText:`Sudah absen masuk pukul ${clock(entered)}. Absen pulang paling lambat pukul ${clock(new Date(entered.getTime()+9*3600000))}.`}).waitFor();
  assert.deepEqual([await button('IN').isDisabled(),await button('IN').locator('small').textContent(),await button('OUT').isEnabled()],[true,'Sudah tercatat',true]);
  // PULANG sesudah jam masuk dari koreksi, lalu hari itu selesai: kedua tombol nonaktif.
  await button('OUT').click();await screen('Selfie untuk absen PULANG');
  await hp.evaluate(()=>{navigator.mediaDevices.getUserMedia=window.__orderGetUserMedia;});
  await hp.locator('[data-action=shoot]:not([disabled])').click();await screen('Periksa foto absen PULANG');
  await hp.getByRole('button',{name:'Kirim absen'}).click();
  await hp.locator('.success .kind',{hasText:'PULANG TERCATAT'}).waitFor({timeout:20000});
  hp.off('request',keepKind);assert.deepEqual(kinds,['IN','OUT'],'cek lokasi menyertakan MASUK/PULANG');
  const latestStatus=hp.waitForResponse(response=>response.url().endsWith('/api/attendance-form/person')&&response.ok());
  await hp.getByRole('button',{name:'Selesai'}).click();
  await hp.locator('.status',{hasText:/^Sudah absen pulang pukul \d\d\.\d\d\. Absen hari ini selesai\.$/}).waitFor();
  assert.deepEqual([await button('IN').isDisabled(),await button('OUT').isDisabled()],[true,true]);
  await hp.getByText('Absen MASUK dan PULANG masing-masing hanya sekali sehari.').waitFor();
  await shot(hp,'hp-absen-selesai');
  const row=one(db,'SELECT kind,work_date,pair_event_id,flags FROM attendance_events WHERE employee_id=? AND work_date=?',head.id,day);
  assert.deepEqual([row.kind,row.pair_event_id,JSON.parse(row.flags).includes('TANPA_MASUK')],['OUT',null,false]);
  const donePayload=await (await latestStatus).json();
  const midnight=Date.parse(day+'T00:00:00+08:00')+86400000;
  await hp.clock.install();
  let serverTime=midnight-10000,reloads=0;
  await hp.route('**/api/attendance-form/person',async route=>{
   reloads++;
   const person={...donePayload,server_time:new Date(serverTime).toISOString()};
   if(serverTime>=midnight)Object.assign(person,{state:'NONE',last_today:null,checked_out:false,allowed:{IN:true,OUT:false}});
   await route.fulfill({json:person});
  });
  const refreshed=hp.waitForResponse(response=>response.url().endsWith('/api/attendance-form/person')&&response.ok());
  await hp.getByRole('button',{name:'Perbarui status'}).click();
  await refreshed;
  await hp.getByRole('button',{name:'Perbarui status'}).and(hp.locator(':enabled')).waitFor();
  serverTime=midnight+1000;
  await hp.clock.fastForward(11000);
  await hp.locator('.status',{hasText:'Belum absen masuk hari ini.'}).waitFor();
  assert.deepEqual([await button('IN').isEnabled(),await button('OUT').isDisabled(),reloads],[true,true,2]);
  const foreground=hp.waitForResponse(response=>response.url().endsWith('/api/attendance-form/person')&&response.ok());
  await hp.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await foreground;
  assert.equal(reloads,3);
  await hp.unroute('**/api/attendance-form/person');
  // Muat ulang otomatis yang gagal (misalnya sinyal hilang) tidak menutup layar; status lama tetap
  // tampil dengan catatan. Tombol Perbarui status tetap membuka layar galat dengan Coba lagi.
  await hp.route('**/api/attendance-form/person',route=>route.abort());
  await hp.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await hp.locator('[data-stale-status]',{hasText:'Status belum bisa diperbarui. Server belum dapat dihubungi. Coba lagi.'}).waitFor();
  assert.deepEqual([await hp.locator('[data-person-home]').getAttribute('aria-busy'),await button('IN').isEnabled(),
   await hp.getByRole('button',{name:'Perbarui status'}).isEnabled()],[null,true,true]);
  await shot(hp,'hp-status-belum-diperbarui');
  await hp.getByRole('button',{name:'Perbarui status'}).click();
  await hp.getByRole('heading',{name:'Belum berhasil'}).waitFor();
  await hp.unroute('**/api/attendance-form/person');
  await hp.getByRole('button',{name:'Coba lagi'}).click();
  await hp.locator('[data-person-home] .status',{hasText:'Belum absen masuk hari ini.'}).or(hp.locator('[data-person-home] .status',{hasText:'Absen hari ini selesai.'})).waitFor();
  assert.equal(await hp.locator('[data-stale-status]').count(),0);
  assert.deepEqual(await hp.evaluate(()=>window.__csp),[]);
 });
 await check('shared phone registered earlier: a dedicated screen, no check-ins, and re-registration as a personal phone',async()=>{
  // Portal tidak bisa membuat HP bersama lagi. Untuk meniru HP bersama lama, HP ini didaftarkan
  // sebagai HP pribadi lalu barisnya diubah menjadi HP bersama di basis data.
  const old=await personalPhoneLink('pekerja','Pekerja Harian Uji');await old.d.locator('[data-close]').first().click();
  const context=await phoneContext(),page=await context.newPage();
  await page.goto(old.link);await page.getByRole('button',{name:'Ya, daftarkan'}).click();await page.getByRole('button',{name:'Mulai absen'}).click();
  await page.locator('.person .name',{hasText:'Pekerja Harian Uji'}).waitFor();
  const legacy=deviceOf(old.link);
  run(db,"UPDATE attendance_devices SET kind='SHARED',owner_employee_id=NULL,org_unit_id=?,label='HP Pos Lama' WHERE id=?",post.id,legacy.id);
  const before=one(db,'SELECT count(*) n FROM attendance_events').n;
  await page.reload();await page.locator('#app h1',{hasText:'HP bersama tidak dipakai lagi'}).waitFor();
  assert.match(await page.locator('#device-label').textContent(),/HP bersama · HP Pos Lama/);
  assert.equal(await page.locator('[data-action=kind]').count(),0,'tanpa tombol MASUK/PULANG');
  await shot(page,'hp-bersama-tidak-dipakai');
  await tab('HP Absen');
  const row=portal.locator('#attendance-content tr',{hasText:'HP Pos Lama'});
  await row.locator('.badge',{hasText:'Tidak dipakai lagi'}).waitFor();
  assert.equal(await row.locator('[data-att=device-link]').count(),0);
  await shot(portal,'portal-hp-bersama-lama');
  // Didaftarkan ulang sebagai HP pribadi pemegangnya: pendaftaran HP bersama dicabut.
  const fresh=await personalPhoneLink('pekerja','Pekerja Harian Uji');await fresh.d.locator('[data-close]').first().click();
  await page.locator('[data-paste] input').fill(fresh.link);await page.getByRole('button',{name:'Buka tautan'}).click();
  await page.locator('#app h1',{hasText:'Daftarkan HP ini untuk absen'}).waitFor();
  await page.locator('.status.warn',{hasText:'Pendaftaran lama akan diganti'}).waitFor();
  await page.getByRole('button',{name:'Ya, daftarkan'}).click();await page.getByRole('button',{name:'Mulai absen'}).click();
  await page.locator('.person .name',{hasText:'Pekerja Harian Uji'}).waitFor();
  assert.equal(one(db,'SELECT status FROM attendance_devices WHERE id=?',legacy.id).status,'REVOKED');
  assert.equal(one(db,'SELECT count(*) n FROM attendance_events').n,before);
  assert.deepEqual(await page.evaluate(()=>window.__csp),[]);
  await context.close();
 });
 await check('registration session: phones register at once and start after approval in the portal',async()=>{
  await portal.locator('[data-att=session-open]').click();
  const d=dialog();await d.locator('[name=org_unit_id]').selectOption({label:'Pos Uji'});await d.locator('[name=minutes]').fill('10');await d.getByRole('button',{name:'Simpan'}).click();
  const {link,d:share}=await shareLink();assert.match(link,/\/absen\/#sesi=[a-f0-9]{64}$/);await share.locator('[data-close]').first().click();
  const other=await phoneContext(),page=await other.newPage();
  await page.goto(link);await page.locator('#app h1',{hasText:'Pilih nama Anda'}).waitFor();
  await page.locator('[data-action=session-person]',{hasText:'Pekerja Harian Uji'}).click();await page.getByRole('button',{name:'Ya, ini HP saya'}).click();
  await page.locator('#app h1',{hasText:'Menunggu persetujuan SDM'}).waitFor();
  await portal.locator('[data-sessions] td',{hasText:'Pekerja Harian Uji'}).waitFor({timeout:15000});
  await portal.locator('[data-sessions] [data-att=approve]').click();
  await page.locator('#app h1',{hasText:'HP berhasil didaftarkan'}).waitFor({timeout:20000});
  await page.getByRole('button',{name:'Mulai absen'}).click();await page.locator('.person .name',{hasText:'Pekerja Harian Uji'}).waitFor();
  await other.close();
 });
 await check('lost reply: registration that reached the server is recovered with the same key, by "Coba lagi" or on reopening',async()=>{
  const phoneLink=async(query,name)=>{const share=await personalPhoneLink(query,name);await share.d.locator('[data-close]').first().click();return share.link;};
  // Balasan pertama dibuang SESUDAH server menyimpan, seperti sinyal putus di lapangan.
  const lossyPhone=async()=>{
   const context=await phoneContext();let dropped=0;
   await context.addInitScript(()=>{window.__persist=0;const s=navigator.storage;if(s){s.persisted=()=>Promise.resolve(false);s.persist=()=>{window.__persist++;return Promise.resolve(true);};}});
   await context.route(`${base}/api/attendance-form/register`,async r=>{if(dropped++===0){await r.fetch();await r.abort('connectionreset');return;}await r.continue();});
   return context;
  };
  // Satu tautan = satu baris HP (hash tautan tetap tersimpan sesudah dipakai).
  const registered=link=>{const rows=all(db,'SELECT * FROM attendance_devices WHERE registration_token_hash=?',digest(link.split('#daftar=')[1]));assert.equal(rows.length,1);return rows[0];};
  // 1. Tombol "Coba lagi" (HP cadangan atasan: daftar bawahan langsungnya ikut tampil).
  let link=await phoneLink('kepala','Kepala Uji'),context=await lossyPhone(),page=await context.newPage();
  await page.goto(link);await page.locator('#app h1',{hasText:'Daftarkan HP ini untuk absen'}).waitFor();
  await page.getByRole('button',{name:'Ya, daftarkan'}).click();await page.locator('#app h1',{hasText:'Belum berhasil'}).waitFor({timeout:15000});
  let row=registered(link);assert.equal(row.status,'ACTIVE','server sudah menyimpan walau balasan hilang');
  await page.getByRole('button',{name:'Coba lagi'}).click();await page.locator('#app h1',{hasText:'HP berhasil didaftarkan'}).waitFor({timeout:15000});
  assert.equal(registered(link).id,row.id);assert.equal(one(db,"SELECT count(*) n FROM audit_events WHERE action='ACTIVATE' AND object_key=?",row.id).n,1);
  await page.getByRole('button',{name:'Mulai absen'}).click();await page.locator('.person .name',{hasText:'Kepala Uji'}).waitFor();
  await page.getByRole('button',{name:'Absen untuk bawahan'}).waitFor();
  assert(await page.evaluate(()=>window.__persist)>=1,'penyimpanan permanen diminta sesudah pendaftaran');
  await context.close();
  // 2. HP ditutup sebelum mencoba lagi: saat dibuka kembali, pendaftaran dilanjutkan sendiri.
  link=await phoneLink('petugas','Petugas Uji Satu');context=await lossyPhone();page=await context.newPage();
  await page.goto(link);await page.getByRole('button',{name:'Ya, daftarkan'}).click();await page.locator('#app h1',{hasText:'Belum berhasil'}).waitFor({timeout:15000});
  row=registered(link);assert.equal(row.status,'ACTIVE');
  await page.goto(base+'/absen/');await page.locator('#app h1',{hasText:'HP berhasil didaftarkan'}).waitFor({timeout:15000});
  assert.equal(registered(link).id,row.id);
  await page.getByRole('button',{name:'Mulai absen'}).click();await page.locator('.person .name',{hasText:'Petugas Uji Satu'}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.__csp),[]);
  await context.close();
 });
 await check('portal: Hari ini shows who checked in where; Perlu dicek compares the selfie and sets the reference photo',async()=>{
  await tab('Hari ini');
  const row=portal.locator('#attendance-content tr',{hasText:'Petugas Uji Satu'});
  await row.locator('.badge',{hasText:'Masuk, belum pulang'}).waitFor();await row.locator('.badge',{hasText:'Di luar titik'}).waitFor();
  assert.match(await portal.locator('#attendance-content tr',{hasText:'Pekerja Harian Uji'}).textContent(),/lewat HP pribadi Kepala Uji \(menumpang\)/);
  await shot(portal,'portal-hari-ini');
  await tab('Perlu dicek');
  const item=portal.locator('#attendance-content tr',{hasText:'Petugas Uji Satu'});await item.locator('[data-att=review]').click();
  const d=dialog();await d.locator('[data-photo=event] img[src^="blob:"]').waitFor();
  await d.locator('[data-photo=reference]',{hasText:'Belum ada foto acuan'}).waitFor();
  assert.equal(await d.locator('a',{hasText:'lokasi di peta'}).count(),1);
  await shot(portal,'portal-perlu-dicek');
  await d.getByRole('button',{name:'Jadikan foto acuan'}).click();
  await portal.locator('.toast',{hasText:'Foto acuan tersimpan.'}).waitFor();
  await item.locator('[data-att=review]').click();
  const again=dialog();await again.locator('[data-photo=reference] img[src^="blob:"]').waitFor();
  await again.getByRole('button',{name:'Sesuai'}).click();await portal.locator('.toast',{hasText:'Ditandai sesuai.'}).waitFor();
  assert.equal(one(db,"SELECT decision FROM attendance_reviews").decision,'SESUAI');
  assert.equal(one(db,"SELECT count(*) n FROM audit_events WHERE action='VIEW_PHOTO'").n,2);
 });
 await check('portal: pressing the active menu again reloads that section',async()=>{
  await tab('Hari ini');
  const reload=portal.waitForResponse(r=>new URL(r.url()).pathname==='/api/attendance/today'&&r.request().method()==='GET');
  await menu.getByRole('link',{name:'Hari ini',exact:true}).click();
  await reload;
  assert.equal(new URL(portal.url()).hash,'#attendance?tab=today');
  await menu.getByRole('link',{name:'Hari ini',exact:true}).and(menu.locator('[aria-current=page]')).waitFor();
 });
 await check('portal: Rekap opens the daily detail and exports Excel with an audit entry',async()=>{
  await tab('Rekap');
  await portal.locator('#attendance-content [data-att=detail]',{hasText:'Pekerja Harian Uji'}).click();
  const d=dialog();await d.locator('h3',{hasText:'Harian'}).waitFor();await d.locator('td',{hasText:'Masuk'}).first().waitFor();
  await d.locator('[data-close]').first().click();
  const [download]=await Promise.all([portal.waitForEvent('download'),portal.locator('[data-att=export]').click()]);
  assert.match(download.suggestedFilename(),/^absensi-\d{4}-\d{2}-\d{2}-sd-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const file=await download.path();assert.equal(readFileSync(file).subarray(0,2).toString(),'PK');
  assert.equal(one(db,"SELECT count(*) n FROM audit_events WHERE action='EXPORT'").n,1);
  // Ringkasan menghitung hari dan menit terlambat. Kepala Uji (jadwal tetap Kantor Uji, 08.00, terlambat
  // mulai 08.16) masuk Senin 23 Nov 08.20 dan Selasa 24 Nov 09.05 WITA: 2 hari, 20 + 65 = 85 menit.
  const device=one(db,'SELECT id FROM attendance_devices ORDER BY created_at LIMIT 1'),point=one(db,'SELECT id,name FROM attendance_points ORDER BY created_at LIMIT 1');
  for(const [who,day,at] of [[head,'2026-11-23','2026-11-23T00:20:00.000Z'],[head,'2026-11-24','2026-11-24T01:05:00.000Z'],
   [guard,'2026-11-23','2026-11-23T00:20:00.000Z']])
   insert(db,'attendance_events',{employee_id:who.id,kind:'IN',recorded_at:at,work_date:day,device_id:device.id,client_key:crypto.randomUUID(),latitude:-8.3741,longitude:115.4512,accuracy_m:8,
    point_id:point.id,point_name:point.name,distance_m:0,within_point:1,photo_mime:'image/jpeg',photo_size:1000,photo_checksum:'0'.repeat(64),photo_deleted_at:at,flags:'[]'});
  // Petugas beracuan shift (Kunjungan): shift diperkirakan dari jam pulang. Masuk 09.30, pulang 15.00
  // → Shift 1 07.00–15.00: terlambat 150 menit, kerja 5 jam 30 menit, kurang 150 menit dari 8 jam.
  const ticket=employee('UJI-004','Petugas Tiket Uji',position('BPB_OP_P066','Staf Penjualan Tiket Uji',post),head);
  for(const [kind,at] of [['IN','2026-11-23T01:30:00.000Z'],['OUT','2026-11-23T07:00:00.000Z']])
   insert(db,'attendance_events',{employee_id:ticket.id,kind,recorded_at:at,work_date:'2026-11-23',device_id:device.id,client_key:crypto.randomUUID(),latitude:-8.3741,longitude:115.4512,accuracy_m:8,
    point_id:point.id,point_name:point.name,distance_m:0,within_point:1,photo_mime:'image/jpeg',photo_size:1000,photo_checksum:'0'.repeat(64),photo_deleted_at:at,flags:'[]'});
  await portal.locator('[data-att-field=from]').fill('2026-11-23');await portal.locator('[data-att-field=to]').fill('2026-11-24');
  await Promise.all([portal.waitForResponse(r=>r.url().includes('attendance/recap?from=2026-11-23&to=2026-11-24')),portal.locator('[data-att=apply]').click()]);
  const [lateDownload]=await Promise.all([portal.waitForEvent('download'),portal.locator('[data-att=export]').click()]);
  const lateFile=await lateDownload.path();
  const summaries=xlsxRows(lateFile,1),summaryFor=name=>summaries.find(r=>r.Nama===name);
  const counts=row=>[row['Penilaian jam masuk'],row['Hari terlambat'],row['Menit terlambat']];
  assert.deepEqual(counts(summaryFor('Kepala Uji')),['2 dari 2 hari dinilai',2,85]);
  assert.deepEqual(counts(summaryFor('Petugas Uji Satu')),['Belum dapat dinilai',undefined,undefined]);
  assert.deepEqual(xlsxRows(lateFile,2).filter(r=>r.Nama==='Kepala Uji').map(r=>r['Ketepatan masuk']).sort(),
   ['Terlambat 1 jam 5 menit dari jam masuk 08.00 WITA','Terlambat 20 menit dari jam masuk 08.00 WITA']);
  const shiftCounts=row=>[row['Hari terlambat'],row['Menit terlambat'],row['Hari kurang jam'],row['Menit kurang jam']];
  assert.deepEqual(shiftCounts(summaryFor('Petugas Tiket Uji')),[1,150,1,150]);
  assert.deepEqual(shiftCounts(summaryFor('Kepala Uji')).slice(2),[undefined,undefined],'jadwal tetap tanpa kurang jam');
  const ticketDay=xlsxRows(lateFile,2).find(r=>r.Nama==='Petugas Tiket Uji'&&r['Shift perkiraan']);
  assert.deepEqual([ticketDay['Shift perkiraan'],ticketDay['Ketepatan masuk'],ticketDay['Kurang jam (menit)']],
   ['Ops. Kunjungan Shift 1 (07.00–15.00)','Terlambat 2 jam 30 menit dari jam masuk 07.00 WITA',150]);
  await portal.locator('#attendance-content [data-att=detail]',{hasText:'Petugas Tiket Uji'}).click();
  const shiftDialog=dialog();
  await shiftDialog.getByText('Perkiraan: Ops. Kunjungan Shift 1 (07.00–15.00)').waitFor();
  await shiftDialog.getByText('Kurang 2 jam 30 menit dari 8 jam').waitFor();
  await shot(portal,'portal-rekap-shift-perkiraan');
  await shiftDialog.locator('[data-close]').first().click();
  assert.deepEqual(await portal.evaluate(()=>window.__csp),[],'tanpa pelanggaran CSP (Leaflet, QR, selfie blob)');
  assert.deepEqual(errors,[]);
 });
 console.log(`${checks} attendance UI checks passed.`);
}finally{await browser.close();await new Promise(r=>app.server.close(r));db.close();rmSync(dataDir,{recursive:true,force:true});}
