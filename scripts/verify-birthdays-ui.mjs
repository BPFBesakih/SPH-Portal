// Uji UI Playwright ucapan ulang tahun, sepenuhnya lokal (SQLite di memori, pegawai fiktif).
//
//   PLAYWRIGHT_MODULE=/path/ke/playwright node scripts/verify-birthdays-ui.mjs [folder-tangkapan-layar]
//
// Memeriksa: server lama tanpa rute birthdays, kartu di Informasi Internal beserta foto absen acak,
// lonceng dan baris di dashboard, Atur ucapan oleh SDM, banyak orang di hari yang sama, tampilan HP,
// tema gelap, gerak dikurangi, serta ucapan di /absen/ sesudah absen. Tanpa pelanggaran CSP.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {randomUUID,createHash} from 'node:crypto';
import {openDb,insert,one,run,now} from '../lib/db.mjs';
import {seedPermissions,hashPasswordSync,digest} from '../lib/auth.mjs';
import {birthdaySettingsKey} from '../lib/birthdays.mjs';
import {createApp} from '../server.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const shots=process.argv[2]?resolve(process.argv[2]):null;if(shots)mkdirSync(shots,{recursive:true});
const freePort=()=>new Promise(r=>{const probe=createServer().listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>r(port));});});
const db=openDb(':memory:');seedPermissions(db);
const office=insert(db,'org_units',{code:'UJI',name:'Kantor Uji',is_active:1});
const jobs=['Kepala Kantor Uji','Staf Pelayanan Uji','Staf Kebersihan Uji'].map((name,i)=>insert(db,'positions',{code:'UJI-'+i,name,org_unit_id:office.id,is_active:1}));
const wita=offset=>new Date(Date.now()+8*3600000+offset*86400000);
const ktp=offset=>{const d=wita(offset);return `510701${String(d.getUTCDate()).padStart(2,'0')}${String(d.getUTCMonth()+1).padStart(2,'0')}90${String(++ktp.serial).padStart(4,'0')}`;};ktp.serial=0;
const employee=(name,job,offset)=>{
 const e=insert(db,'employees',{employee_no:randomUUID(),full_name:name,employment_status:'Tetap',joined_on:'2020-01-01',is_active:1});
 insert(db,'employee_placements',{employee_id:e.id,position_id:jobs[job].id,valid_from:'2020-01-01',is_primary:1});
 if(offset!==null)insert(db,'employee_personal_details',{employee_id:e.id,national_id:ktp(offset)});
 return e;
};
const star=employee('Wayan Contoh',1,0),worker=employee('Made Contoh',2,2);
for(const [i,name] of ['Nyoman Contoh','Ketut Contoh','Putu Contoh','Kadek Contoh'].entries())employee(name,2,3+i*2);
const account=(username,role,employee_id=null)=>{const u=insert(db,'users',{username,password_hash:hashPasswordSync('UjiPortal!2026'),employee_id,status:'ACTIVE',must_change_password:0,failed_login_count:0,password_changed_at:now()});
 insert(db,'user_roles',{user_id:u.id,role_id:one(db,'SELECT id FROM roles WHERE code=?',role).id,scope_kind:'ALL'});return u;};
const sdm=account('sdm.uji','SDM'),staff=account('pegawai.uji','EMPLOYEE',worker.id);
run(db,'INSERT INTO app_settings(key,value) VALUES(?,?)',birthdaySettingsKey,JSON.stringify({photos_from:'2020-01-01T00:00:00.000Z',people:{}}));
insert(db,'attendance_points',{name:'Titik Uji',latitude:-8.3741,longitude:115.4512,radius_m:100,is_active:1,created_by:sdm.id});
const token='ab'.repeat(32);
insert(db,'attendance_devices',{kind:'PERSONAL',owner_employee_id:worker.id,status:'PENDING',registration_token_hash:digest(token),registration_expires_at:new Date(Date.now()+86400000).toISOString()});
const oldDevice=insert(db,'attendance_devices',{kind:'PERSONAL',owner_employee_id:star.id,status:'REVOKED'});

const port=await freePort(),base=`http://127.0.0.1:${port}`,dataDir=mkdtempSync(resolve(tmpdir(),'birthdays-ui-'));
const app=createApp({db,dataDir,origin:base});await new Promise(r=>app.server.listen(port,'127.0.0.1',r));
const browser=await chromium.launch({args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
let checks=0;const check=async(name,work)=>{await work();console.log('PASS '+name);checks++;};
const shot=async(page,name)=>{if(shots)await page.screenshot({path:resolve(shots,name+'.png')});};
const problems=[];
async function open(options={}){
 const context=await browser.newContext({viewport:{width:1366,height:900},locale:'id-ID',timezoneId:'Asia/Makassar',...options});
 await context.route(url=>!url.href.startsWith(base)&&!/^(data|blob):/.test(url.href),r=>{throw new Error('Unexpected request '+r.request().url());});
 await context.addInitScript(()=>document.addEventListener('securitypolicyviolation',e=>console.error('CSP '+e.violatedDirective+' '+e.blockedURI)));
 const page=await context.newPage();page.on('pageerror',e=>problems.push(e.message));page.on('console',m=>{if(m.text().startsWith('CSP '))problems.push(m.text());});
 return {context,page};
}
async function login(page,username){
 await page.goto(base+'/');await page.fill('#login-form [name=username]',username);await page.fill('#login-form [name=password]','UjiPortal!2026');
 await page.click('#login-form [type=submit]');await page.locator('.nav-link',{hasText:'Informasi Internal'}).waitFor();
}
const openInfo=async page=>{await page.goto(base+'/#announcements');await page.getByRole('heading',{name:'Informasi Internal',level:1}).waitFor();};
try{
 // Selfie tiruan: gambar sederhana buatan canvas, bukan foto orang.
 const {context:painter,page:canvas}=await open();await canvas.goto(base+'/absen/');
 const selfie=async(owner,hue,daysAgo)=>{
  const data=await canvas.evaluate(h=>{const c=document.createElement('canvas');c.width=480;c.height=640;const x=c.getContext('2d');x.fillStyle=`hsl(${h} 45% 78%)`;x.fillRect(0,0,480,640);x.fillStyle=`hsl(${h} 40% 34%)`;x.beginPath();x.ellipse(240,620,190,210,0,0,7);x.fill();x.fillStyle='#b98362';x.beginPath();x.ellipse(240,270,105,135,0,0,7);x.fill();x.fillStyle='#2c1c17';x.beginPath();x.ellipse(240,175,112,70,0,3.1,6.3);x.fill();for(const e of [200,280]){x.beginPath();x.arc(e,265,9,0,7);x.fill();}x.lineWidth=7;x.beginPath();x.arc(240,310,40,.3,2.8);x.stroke();return c.toDataURL('image/jpeg',.8).split(',')[1];},hue);
  const bytes=Buffer.from(data,'base64'),key=randomUUID(),at=new Date(Date.now()-daysAgo*86400000);
  mkdirSync(resolve(dataDir,'attendance'),{recursive:true});writeFileSync(resolve(dataDir,'attendance',key),bytes);
  insert(db,'attendance_events',{employee_id:owner.id,kind:'IN',recorded_at:at.toISOString(),work_date:new Date(at.getTime()+8*3600000).toISOString().slice(0,10),device_id:oldDevice.id,client_key:randomUUID(),latitude:-8.37,longitude:115.45,accuracy_m:5,
   location_captured_at:at.toISOString(),within_point:1,photo_storage_key:key,photo_mime:'image/jpeg',photo_size:bytes.length,photo_checksum:createHash('sha256').update(bytes).digest('hex'),flags:'[]',confirmed_order:0});
 };
 for(const [i,hue] of [210,30,140,280].entries())await selfie(star,hue,i+2);
 await painter.close();

 await check('server lama tanpa rute birthdays: Informasi Internal tetap tampil tanpa ucapan',async()=>{
  const {context,page}=await open();await context.route(`${base}/api/birthdays`,r=>r.fulfill({status:404,contentType:'application/json',body:'{"error":"Alamat API tidak ditemukan."}'}));
  await login(page,'sdm.uji');const asked=page.waitForResponse(r=>r.url().endsWith('/api/birthdays'));await openInfo(page);await asked;await page.waitForTimeout(200);
  assert.equal(await page.locator('.birthday-stage,.birthday-list,.birthday-line').count(),0);assert.equal(await page.locator('.toast').count(),0);await context.close();
 });
 const {context,page}=await open();
 await check('dashboard: satu baris ulang tahun dan butir di lonceng sampai Informasi Internal dibuka',async()=>{
  await login(page,'sdm.uji');await page.goto(base+'/#dashboard');
  await page.locator('.birthday-line',{hasText:'Wayan Contoh berulang tahun hari ini'}).waitFor();
  await page.locator('[data-action=notifications]').click();
  await page.locator('.bell-item',{hasText:'Ada yang berulang tahun hari ini'}).waitFor();await shot(page,'dashboard-lonceng');
  await page.locator('.bell-item',{hasText:'Ada yang berulang tahun hari ini'}).click();
  await page.locator('.birthday-stage').waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-bell-count]').hidden);
 });
 await check('kartu: nama, jabatan, foto absen, daftar berikutnya, tanpa tahun lahir',async()=>{
  const stage=page.locator('.birthday-stage');
  await stage.getByRole('heading',{name:'Selamat ulang tahun, Wayan Contoh!'}).waitFor();await stage.getByText('Staf Pelayanan Uji').waitFor();
  assert(await stage.getByAltText('Foto Wayan Contoh').evaluate(img=>img.decode().then(()=>img.naturalWidth===480)));
  assert.equal(await page.locator('.birthday-list li').count(),5);await page.getByText('Lihat 2 lainnya').click();await page.locator('.birthday-list',{hasText:'Kadek Contoh'}).waitFor();
  assert.doesNotMatch(await page.locator('#birthday-section').innerText(),/19\d\d|KTP/);
  await page.waitForTimeout(300);await shot(page,'informasi-internal');
  await stage.getByRole('button',{name:'Jepret lagi'}).click();await page.waitForTimeout(150);await shot(page,'kilat-kamera');
 });
 await check('Atur ucapan: ganti foto, pakai inisial, sembunyikan, tampilkan lagi',async()=>{
  const manage=async choice=>{await page.locator('[data-action=birthday-manage]').first().click();const d=page.locator('dialog[open]');await d.waitFor();if(choice==='Ganti foto')await shot(page,'atur-ucapan');await d.locator('[data-birthday-set]',{hasText:choice}).click();await d.waitFor({state:'detached'});};
  const chosen=async()=>JSON.parse(one(db,'SELECT value FROM app_settings WHERE key=?',birthdaySettingsKey).value).people[star.id];
  await manage('Ganti foto');assert.deepEqual(await chosen(),{mode:'photo',shuffle:1});await page.getByAltText('Foto Wayan Contoh').waitFor();
  await manage('Pakai inisial saja');await page.locator('.birthday-photo',{hasText:'WC'}).waitFor();assert.equal(await page.locator('.birthday-stage img').count(),0);
  await manage('Jangan tampilkan ucapan');await page.locator('.birthday-list',{hasText:'Ucapan disembunyikan'}).waitFor();assert.equal(await page.locator('.birthday-stage').count(),0);
  await page.locator('.birthday-list',{hasText:'Ucapan disembunyikan'}).locator('summary').click();
  await page.getByRole('button',{name:'Atur ucapan Wayan Contoh'}).click();await page.locator('[data-birthday-set]',{hasText:'Tampilkan lagi'}).click();
  await page.getByAltText('Foto Wayan Contoh').waitFor();
 });
 await context.close();
 await check('pegawai biasa di HP: kartu muat di layar 360 px, tanpa tombol Atur ucapan; gerak dikurangi mematikan kilat',async()=>{
  const {context,page}=await open({viewport:{width:360,height:780},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  await page.goto(base+'/');await page.fill('#login-form [name=username]','pegawai.uji');await page.fill('#login-form [name=password]','UjiPortal!2026');await page.click('#login-form [type=submit]');
  await page.locator('.shell').waitFor();await openInfo(page);await page.getByAltText('Foto Wayan Contoh').waitFor();
  assert.equal(await page.locator('[data-action=birthday-manage]').count(),0);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'tidak melebar ke samping');
  assert.equal(await page.locator('.birthday-camera i').first().evaluate(el=>getComputedStyle(el).animationName),'none');
  await shot(page,'informasi-internal-hp');await context.close();
 });
 await check('HP absen: ucapan muncul di layar bukti absen, tombol Selesai tidak bergeser',async()=>{
  const {context,page:hp}=await open({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2,permissions:['geolocation','camera'],geolocation:{latitude:-8.37412,longitude:115.45121,accuracy:8},
   userAgent:'Mozilla/5.0 (Linux; Android 13; HP Uji) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36'});
  let release;const held=new Promise(r=>{release=r;});await context.route(`${base}/api/attendance-form/birthdays`,async r=>{await held;await r.continue();});
  await hp.goto(`${base}/absen/#daftar=${token}`);await hp.getByRole('button',{name:'Ya, daftarkan'}).click();await hp.getByRole('button',{name:'Mulai absen'}).click();
  await hp.locator('footer',{hasText:'Pada hari ulang tahun Anda'}).waitFor();
  await hp.locator('[data-action=kind][data-kind=IN]').click();await hp.locator('[data-action=shoot]:not([disabled])').click({timeout:20000});
  await hp.getByRole('button',{name:'Kirim absen'}).click();await hp.locator('.success',{hasText:'MASUK TERCATAT'}).waitFor();
  const top=()=>hp.getByRole('button',{name:'Selesai'}).evaluate(el=>Math.round(el.getBoundingClientRect().top)),before=await top();release();
  await hp.locator('.birthday',{hasText:'Wayan Contoh'}).waitFor();await hp.waitForFunction(()=>document.querySelector('.birthday-photo img')?.naturalWidth===480);
  assert.equal(await top(),before);assert.equal(one(db,"SELECT count(*) n FROM attendance_events WHERE employee_id=?",worker.id).n,1);
  await hp.waitForTimeout(300);await shot(hp,'hp-absen');await hp.getByRole('button',{name:'Selesai'}).click();await hp.locator('[data-person-home]').waitFor();await context.close();
 });
 await check('enam orang di hari yang sama, tema gelap',async()=>{
  for(const [i,name] of ['Komang Contoh Panjang Sekali Namanya','Gede Contoh','Luh Contoh','Agung Contoh','Dewa Contoh'].entries()){const e=employee(name,i%3,0);if(i<3)await (async()=>{const source=one(db,'SELECT * FROM attendance_events WHERE employee_id=? ORDER BY recorded_at LIMIT 1',star.id);insert(db,'attendance_events',{...source,id:randomUUID(),employee_id:e.id,client_key:randomUUID()});})();}
  const {context,page}=await open();await login(page,'pegawai.uji');await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});await openInfo(page);
  await page.getByRole('heading',{name:'Selamat ulang tahun!',exact:true}).waitFor();assert.equal(await page.locator('.birthday-stage li').count(),6);
  await page.waitForFunction(()=>document.querySelectorAll('.birthday-stage img').length===4);await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});await shot(page,'enam-orang-gelap');await context.close();
 });
 assert.deepEqual(problems,[]);
 console.log(`${checks} birthday UI checks passed.`);
}finally{await browser.close();await new Promise(r=>app.server.close(r));db.close();rmSync(dataDir,{recursive:true,force:true});}
