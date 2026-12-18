import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync,rmSync,mkdtempSync} from 'node:fs';
import {resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {openDb,insert,one,now} from '../lib/db.mjs';
import {seedPermissions,hashPasswordSync} from '../lib/auth.mjs';
import {quickReportManagement} from '../lib/quick-reports.mjs';
import {createApp} from '../server.mjs';

const [playwrightPath,executablePath]=process.argv.slice(2);if(!playwrightPath||!executablePath)throw new Error('Supply Playwright and Chromium executable paths.');
const {chromium}=await import(pathToFileURL(resolve(playwrightPath)).href);
const directory=mkdtempSync(resolve(tmpdir(),'besakih-quick-ui-')),output=resolve('test-results/quick-report-ui');mkdirSync(output,{recursive:true});
const db=openDb(':memory:');seedPermissions(db);
const unit=insert(db,'org_units',{code:'QUICK',name:'Keamanan',is_active:1});
const positions=['Staf Keamanan Wilayah I','THL Bankamda','Staf Kebersihan'].map((name,i)=>insert(db,'positions',{code:`P${i}`,name,org_unit_id:unit.id,is_active:1}));
const employees=positions.map((position,i)=>{const employee=insert(db,'employees',{employee_no:`Q${i}`,full_name:i===2?'Pegawai di luar Keamanan':'I Made Petugas',employment_status:'Tetap',joined_on:'2020-01-01',is_active:1});insert(db,'employee_placements',{employee_id:employee.id,position_id:position.id,is_primary:1,valid_from:'2020-01-01'});return employee;});
const password='FixturePassword!2026',user=insert(db,'users',{username:'coordinator',password_hash:hashPasswordSync(password),status:'ACTIVE',must_change_password:0,failed_login_count:0,password_changed_at:now()});insert(db,'user_roles',{user_id:user.id,role_id:one(db,"SELECT id FROM roles WHERE code='COORDINATOR'").id,scope_kind:'ALL'});
const manage=(method='GET',body={},path='report-links')=>quickReportManagement({db,user,p:path.split('/'),method,body});
const link=manage('POST',{position_ids:positions.slice(0,2).map(p=>p.id)});
const reservation=createServer();await new Promise(done=>reservation.listen(0,'127.0.0.1',done));const port=reservation.address().port;await new Promise(done=>reservation.close(done));
const origin=`http://127.0.0.1:${port}`,app=createApp({db,dataDir:directory,origin});await new Promise(done=>app.server.listen(port,'127.0.0.1',done));
let browser=await chromium.launch({executablePath,headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});const contexts=[],errors=[];let checks=0;
const check=async(name,fn)=>{try{await fn();}catch(error){for(const context of contexts)for(const page of context.pages()){console.log('CAMERA DIAGNOSTIC',await page.locator('[data-camera-status]').textContent().catch(()=>''));await page.screenshot({path:resolve(output,'failure.png'),fullPage:true}).catch(()=>{});}throw error;}for(const context of contexts.splice(0))await context.close();await browser.close();browser=await chromium.launch({executablePath,headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});checks++;console.log(`PASS ${name}`);};
async function pageFixture(viewport={width:390,height:844}){const context=await browser.newContext({viewport,geolocation:{latitude:-8.37,longitude:115.45,accuracy:8},permissions:['geolocation','camera']});contexts.push(context);const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));const calls=[];page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/'))calls.push(r);});await page.goto(`${origin}/laporan-cepat/#${link.token}`);await page.getByRole('combobox',{name:'Nama petugas',exact:true}).waitFor();return {page,context,calls};}
async function choose(page){await page.getByRole('combobox',{name:'Nama petugas',exact:true}).fill('made');await page.getByRole('option',{name:'I Made Petugas Staf Keamanan Wilayah I',exact:true}).click();await page.getByRole('textbox',{name:'Ceritakan kegiatan Anda',exact:true}).fill('Patroli area parkir. Kondisi aman.');await page.getByRole('textbox',{name:'Nama tempat / lokasi patroli',exact:true}).fill('Parkir Kedungdung');}
async function evidence(page,gps=true){if(gps){await page.getByRole('button',{name:'Ambil lokasi GPS (opsional)',exact:true}).click();await page.getByText(/Lokasi berhasil diambil/).waitFor();}await page.getByRole('button',{name:'Buka kamera',exact:true}).click();await page.getByRole('button',{name:'Ambil foto',exact:true}).waitFor();await page.getByRole('button',{name:'Ambil foto',exact:true}).click();await page.getByRole('img',{name:'Foto kegiatan 1',exact:true}).waitFor();await page.getByRole('button',{name:'Tutup kamera',exact:true}).click();}
try{
 await check('shared form starts without login, contains only security employees and supports same-name disambiguation',async()=>{const f=await pageFixture();assert.equal(f.calls.length,1);assert(f.calls[0].url().endsWith('/api/quick-report/context'));assert.equal(new URL(f.calls[0].url()).hash,'');await f.page.getByRole('combobox',{name:'Nama petugas',exact:true}).fill('made');assert.equal(await f.page.getByRole('listbox').getByRole('option').count(),2);assert.equal(await f.page.getByText('Pegawai di luar Keamanan',{exact:true}).count(),0);await f.page.screenshot({path:resolve(output,'search-mobile.png'),fullPage:true});});
 await check('missing selection or location cannot submit and mobile layout fits 320 pixels',async()=>{const f=await pageFixture({width:320,height:844});await f.page.getByRole('combobox',{name:'Nama petugas',exact:true}).fill('made');await f.page.getByRole('textbox',{name:'Ceritakan kegiatan Anda',exact:true}).fill('Uji');await f.page.getByRole('button',{name:'Kirim laporan',exact:true}).click();assert.equal(f.calls.some(r=>r.url().endsWith('/submit')),false);await choose(f.page);await f.page.getByRole('textbox',{name:'Nama tempat / lokasi patroli',exact:true}).fill('   ');await f.page.getByRole('button',{name:'Kirim laporan',exact:true}).click();await f.page.getByRole('alert').filter({hasText:'Isi nama tempat / lokasi patroli terlebih dahulu.'}).waitFor();assert.equal(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await f.page.screenshot({path:resolve(output,'form-320.png'),fullPage:true});});
 await check('camera photo and location submit through the real unauthenticated HTTP flow into private logbook storage',async()=>{const f=await pageFixture();await choose(f.page);await evidence(f.page);await f.page.screenshot({path:resolve(output,'evidence-mobile.png'),fullPage:true});await f.page.getByRole('button',{name:'Kirim laporan',exact:true}).click();await f.page.getByRole('heading',{name:'Laporan berhasil dikirim',exact:true}).waitFor();const report=one(db,'SELECT * FROM logbook_entries');assert.equal(report.employee_id,employees[0].id);assert.equal(report.report_source,'PUBLIC_LINK');assert.equal(report.created_by,null);assert.equal(report.location_name,'Parkir Kedungdung');assert.equal(one(db,'SELECT count(*) n FROM logbook_files').n,1);const file=one(db,'SELECT * FROM files');assert.equal((await fetch(`${origin}/api/files/${file.id}`)).status,401);await f.page.screenshot({path:resolve(output,'receipt-mobile.png'),fullPage:true});});
 await check('retry after a committed but lost response preserves the payload and creates one report and one photo',async()=>{const before=one(db,'SELECT count(*) n FROM logbook_entries').n,files=one(db,'SELECT count(*) n FROM files').n,f=await pageFixture();await choose(f.page);await evidence(f.page);const path=`${origin}/api/quick-report/submit`;let dropped=false;await f.page.route(path,async route=>{if(!dropped){dropped=true;await route.fetch();await route.abort('failed');}else await route.continue();});await f.page.getByRole('button',{name:'Kirim laporan',exact:true}).click();await f.page.getByRole('alert').filter({hasText:'Pengiriman belum dapat dikonfirmasi.'}).waitFor();assert.equal(one(db,'SELECT count(*) n FROM logbook_entries').n,before+1);assert.equal(await f.page.getByRole('img',{name:'Foto kegiatan 1',exact:true}).count(),1);await f.page.getByRole('button',{name:'Kirim laporan',exact:true}).click();await f.page.getByRole('heading',{name:'Laporan berhasil dikirim',exact:true}).waitFor();assert.equal(one(db,'SELECT count(*) n FROM logbook_entries').n,before+1);assert.equal(one(db,'SELECT count(*) n FROM files').n,files+1);});
 await check('denied GPS still submits a named location with camera evidence and preserves place on retry',async()=>{const f=await pageFixture();await f.context.clearPermissions();await f.context.grantPermissions(['camera']);await choose(f.page);await f.page.getByRole('button',{name:'Ambil lokasi GPS (opsional)',exact:true}).click();await f.page.getByText('Izin GPS belum diberikan. Anda tetap bisa mengirim dengan mengisi nama tempat.',{exact:true}).waitFor();await evidence(f.page,false);await f.page.screenshot({path:resolve(output,'manual-place-mobile.png'),fullPage:true});const sent=f.page.waitForRequest(r=>r.url().endsWith('/submit'));await f.page.getByRole('button',{name:'Kirim laporan',exact:true}).click();const payload=(await sent).postDataJSON();assert.equal(payload.location,null);assert.equal(payload.location_name,'Parkir Kedungdung');await f.page.getByRole('heading',{name:'Laporan berhasil dikirim',exact:true}).waitFor();const row=one(db,'SELECT * FROM logbook_entries WHERE idempotency_key=?',payload.idempotency_key);assert.equal(row.location_name,'Parkir Kedungdung');assert.equal(row.latitude,null);});
 await check('desktop form fits and missing or revoked links show a useful message without a login page',async()=>{const f=await pageFixture({width:1280,height:960});await f.page.screenshot({path:resolve(output,'form-desktop.png'),fullPage:true});await f.page.goto(origin+'/laporan-cepat/');await f.page.getByRole('heading',{name:'Tautan belum lengkap',exact:true}).waitFor();manage('POST',{row_version:link.row_version},`report-links/${link.id}/revoke`);await f.page.goto(`${origin}/laporan-cepat/#${link.token}`);await f.page.getByRole('heading',{name:'Formulir belum dapat dibuka',exact:true}).waitFor();await f.page.getByText('Tautan laporan tidak aktif. Minta tautan terbaru kepada koordinator.',{exact:true}).waitFor();});
 await check('coordinator creates and disables the shared link through the portal and sees public identity provenance',async()=>{const context=await browser.newContext({viewport:{width:1440,height:960}});contexts.push(context);await context.request.post(origin+'/api/auth/login',{headers:{Origin:origin},data:{username:user.username,password}});const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/#logbook');await page.getByRole('heading',{name:'Logbook & Patroli',exact:true}).waitFor();await page.getByRole('button',{name:'Tautan laporan cepat',exact:true}).click();const settings=page.getByRole('dialog',{name:'Tautan laporan cepat',exact:true});await settings.waitFor();assert.equal(await settings.getByRole('checkbox').count(),2);await settings.getByRole('button',{name:'Buat tautan',exact:true}).click();const share=page.getByRole('dialog',{name:'Tautan laporan siap dibagikan',exact:true});await share.waitFor();const shared=await share.getByRole('textbox',{name:'Tautan Laporan Cepat',exact:true}).inputValue();assert.match(shared,/\/laporan-cepat\/#([a-f0-9]{64})$/);await page.screenshot({path:resolve(output,'share-link-desktop.png'),fullPage:true});await share.getByRole('button',{name:'Tutup',exact:true}).click();await page.getByRole('button',{name:'Lihat detail',exact:true}).first().click();await page.getByText('Laporan melalui tautan bersama. Nama petugas dipilih oleh pengirim dan tidak diverifikasi melalui login.',{exact:true}).waitFor();await page.getByRole('dialog').getByText('Parkir Kedungdung',{exact:true}).waitFor();await page.getByRole('dialog').getByRole('button',{name:'Tutup',exact:true}).click();await page.getByRole('button',{name:'Tautan laporan cepat',exact:true}).click();await page.getByRole('dialog',{name:'Tautan laporan cepat',exact:true}).getByRole('button',{name:'Nonaktifkan tautan',exact:true}).click();const confirmation=page.getByRole('dialog',{name:'Nonaktifkan tautan laporan?',exact:true});await confirmation.getByRole('button',{name:'Nonaktifkan tautan',exact:true}).click();await confirmation.waitFor({state:'hidden'});assert.equal(one(db,'SELECT count(*) n FROM quick_report_links WHERE is_active=1').n,0);});
 await check('patrol gallery loads all five photos and recovers from a busy session',async()=>{
   const report=one(db,"SELECT id FROM logbook_entries WHERE activity_type='PATROLI' ORDER BY created_at DESC LIMIT 1");
   const files=Array.from({length:5},(_,i)=>({id:'fixture-photo-'+i,mime_type:'image/png'}));
   const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJWQAAAAASUVORK5CYII=','base64');
   for(const width of [390,1280]){
     const context=await browser.newContext({viewport:{width,height:900}});
     contexts.push(context);
     await context.request.post(origin+'/api/auth/login',{headers:{Origin:origin},data:{username:user.username,password}});
     const page=await context.newPage();
     page.on('pageerror',error=>errors.push(error.message));
     await page.route('**/api/logbook/*',async route=>{
       const response=await route.fetch();
       await route.fulfill({response,json:{...await response.json(),activity_type:'PATROLI',files}});
     });
     let active=0,peak=0;
     const requests=[];
     await page.route('**/api/files/fixture-photo-*',async route=>{
       const id=new URL(route.request().url()).pathname.split('/').pop();
       const busy=id===files[1].id&&!requests.includes(id);
       requests.push(id);
       peak=Math.max(peak,++active);
       await new Promise(resolve=>setTimeout(resolve,60));
       active--;
       if(busy)await route.fulfill({status:409,json:{error:'SESSION_BUSY'}});
       else await route.fulfill({contentType:'image/png',body:png});
     });
     await page.goto(origin+'/#logbook');
     await page.locator('[data-action="detail"][data-id="'+report.id+'"]').first().click();
     await page.waitForFunction(()=>[...document.querySelectorAll('[data-patrol-gallery] img')].filter(img=>img.naturalWidth>0).length===5);
     await page.getByRole('button',{name:'Perbesar foto 1',exact:true}).click();
     const viewer=page.getByRole('dialog',{name:'Foto patroli',exact:true});
     assert(await viewer.getByText('Foto 1 dari 5',{exact:true}).isVisible());
     for(let i=1;i<5;i++)await viewer.getByRole('button',{name:'Berikutnya'}).click();
     assert(await viewer.getByText('Foto 5 dari 5',{exact:true}).isVisible());
     assert(await viewer.getByRole('button',{name:'Berikutnya'}).isDisabled());
     await viewer.getByRole('button',{name:'Sebelumnya'}).click();
     assert(await viewer.getByText('Foto 4 dari 5',{exact:true}).isVisible());
     assert.deepEqual(requests,[files[0].id,files[1].id,files[1].id,...files.slice(2).map(file=>file.id)]);
     assert.equal(peak,1);
     await page.close();
   }
 });
 assert.deepEqual(errors,[]);console.log(`${checks} isolated quick-report browser checks passed.`);
}finally{for(const context of contexts)await context.close();await browser.close();await new Promise(done=>app.server.close(done));db.close();assert(directory.startsWith(resolve(tmpdir())+sep)&&directory.split(sep).at(-1).startsWith('besakih-quick-ui-'));rmSync(directory,{recursive:true,force:true});}
