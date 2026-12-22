import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createLeaveFixture} from './helpers/leave-fixture.mjs';
import {insert} from '../supabase/functions/_shared/portal/db.mjs';
import {deviceNotifications,dispatchNotifications,endpointUrl} from '../supabase/functions/_shared/portal/personal-notifications.mjs';
import {attendanceFormRequest} from '../supabase/functions/_shared/portal/attendance-form.mjs';
import {signatureMessage} from '../lib/attendance-rules.mjs';
import {handleAttendanceForm} from '../site-info/lib/attendance-form.mjs';

let f;
const phones={};
const owner='employee-employee';
const endpoint='https://fcm.googleapis.com/fcm/send/test-device';
const push=(name,action,payload={})=>f.atomic(db=>deviceNotifications(db,action,payload,phones[name].id,'public-key'));
const emit=(tag,who=owner)=>f.db.query("SELECT personal_notice($1,$2,'permit-result','APPROVED')",[who,tag]);
test.before(async()=>{
 f=await createLeaveFixture();
 for(const name of ['employee','boss','director','peer']){
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const key=await crypto.subtle.exportKey('jwk',keys.publicKey);
  const {id}=await insert(f.db,'attendance_devices',{kind:'PERSONAL',owner_employee_id:'employee-'+name,status:'ACTIVE',public_key:JSON.stringify(key)});
  phones[name]={id,keys};
 }
});
test.beforeEach(async()=>{await f.reset();await f.pg.exec("TRUNCATE personal_notifications,personal_push_devices CASCADE;UPDATE attendance_devices SET status='ACTIVE'");});
test.after(async()=>{await f?.pg.close();});

test('leave routes the current approval, next stage, final outcome and cancellation cycle exactly once',async()=>{
 const form={client_key:randomUUID(),leave_type:'MARRIAGE',dates:['2026-12-10'],reason:'Fixture'};
 const r=await f.route('employee','','POST',form);await f.route('employee','','POST',form);
 assert.equal((await push('boss','notifications')).unread,1);
 assert.equal((await push('director','notifications')).unread,0);
 await f.decide('boss',r.id);assert.equal((await push('director','notifications')).items[0].kind,'leave-approval');
 assert.equal((await push('employee','notifications')).unread,0);
 await f.decide('director',r.id);assert.equal((await push('employee','notifications')).items[0].state,'APPROVED');
 await f.route('employee',r.id+'/cancel','POST',{row_version:(await f.row(r.id)).row_version,note:'Batal'});
 assert.equal((await push('boss','notifications')).items[0].state,'CANCELLATION_PENDING');
 assert.equal((await push('director','notifications')).unread,1);
 await f.decide('boss',r.id,'reject-cancel');assert.equal((await push('employee','notifications')).items[0].state,'CANCELLATION_REJECTED');
});

test('permit, purchasing and archive events target their assigned recipients',async()=>{
 const permit=await insert(f.db,'attendance_permit_requests',{employee_id:owner,device_id:phones.employee.id,client_key:randomUUID(),work_date:'2026-12-15',reason:'Fixture',status:'PENDING'});
 assert.equal((await push('boss','notifications')).items[0].kind,'permit-approval');
 await f.db.query("UPDATE attendance_permit_requests SET status='REJECTED',decided_by=$1,decided_at='now' WHERE id=$2",[f.actors.boss.id,permit.id]);
 assert.equal((await push('employee','notifications')).items[0].state,'REJECTED');
 const request=await insert(f.db,'purchase_requests',{request_code:randomUUID(),requester_employee_id:owner,submitted_by:f.actors.employee.id,org_unit_id:'test-unit',requester_name:'Fixture',requester_no:'01',position_name:'Test',unit_name:'Test',request_date:'2026-12-01',needed_on:'2026-12-05',status:'pending_acknowledgement',estimated_total:1});
 await insert(f.db,'purchase_approval_steps',{request_id:request.id,object_type:'REQUEST',object_id:request.id,cycle_no:1,step_kind:'ACKNOWLEDGE',target_kind:'EMPLOYEE',target_employee_id:'employee-boss',target_label:'Fixture',status:'PENDING'});
 assert.equal((await push('boss','notifications')).items[0].kind,'purchase-approval');
 await f.db.query("UPDATE purchase_requests SET status='returned' WHERE id=$1",[request.id]);
 assert.equal((await push('employee','notifications')).items[0].state,'returned');
 await insert(f.db,'archive_notifications',{event_id:randomUUID(),notification_type:'HUMAS_DAILY_SUMMARY',recipient_user_id:f.actors.director.id,summary_date:'2026-12-10'});
 assert.equal((await push('director','notifications')).items[0].kind,'archive');
 assert.equal((await push('peer','notifications')).unread,0);
});

test('a notification failure never blocks leave, permit, purchasing or archive work',async()=>{
 const count=async(table,where='true')=>Number((await f.db.query(`SELECT count(*) n FROM ${table} WHERE ${where}`))[0].n);
 const permit=day=>insert(f.db,'attendance_permit_requests',{employee_id:owner,device_id:phones.employee.id,client_key:randomUUID(),work_date:day,reason:'Fixture',status:'PENDING'});
 const leave=day=>f.route('employee','','POST',{client_key:randomUUID(),leave_type:'MARRIAGE',dates:[day],reason:'Fixture'});
 const breakOn=table=>f.pg.exec(`CREATE FUNCTION fixture_break() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'fixture';END$$;CREATE TRIGGER fixture_break BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION fixture_break()`);
 const repair=()=>f.pg.exec('DROP FUNCTION fixture_break() CASCADE');
 await push('boss','push-subscribe',{endpoint});
 // Antrean push gagal: pengajuan tersimpan dan lonceng tetap terisi.
 await breakOn('personal_push_queue');
 try{
  await permit('2026-12-16');assert.equal((await push('boss','notifications')).items[0].kind,'permit-approval');
  await leave('2026-12-17');assert.equal((await push('boss','notifications')).items[0].kind,'leave-approval');
  assert.equal((await push('boss','notifications')).unread,2);
 }finally{await repair();}
 // Kotak notifikasinya sendiri gagal: pekerjaan utama tetap tersimpan.
 await breakOn('personal_notifications');
 try{
  const request=await permit('2026-12-18');
  await f.db.query("UPDATE attendance_permit_requests SET status='REJECTED',decided_by=$1,decided_at='now' WHERE id=$2",[f.actors.boss.id,request.id]);
  assert.equal(await count('attendance_permit_requests',`id='${request.id}' AND status='REJECTED'`),1);
  const cuti=await leave('2026-12-19');await f.decide('boss',cuti.id);await f.decide('director',cuti.id);
  assert.equal((await f.row(cuti.id)).status,'APPROVED');
  const purchase=await insert(f.db,'purchase_requests',{request_code:randomUUID(),requester_employee_id:owner,submitted_by:f.actors.employee.id,org_unit_id:'test-unit',requester_name:'Fixture',requester_no:'01',position_name:'Test',unit_name:'Test',request_date:'2026-12-01',needed_on:'2026-12-05',status:'pending_acknowledgement',estimated_total:1});
  await insert(f.db,'purchase_approval_steps',{request_id:purchase.id,object_type:'REQUEST',object_id:purchase.id,cycle_no:1,step_kind:'ACKNOWLEDGE',target_kind:'EMPLOYEE',target_employee_id:'employee-boss',target_label:'Fixture',status:'PENDING'});
  await f.db.query("UPDATE purchase_requests SET status='returned' WHERE id=$1",[purchase.id]);
  const archive=await insert(f.db,'archive_notifications',{event_id:randomUUID(),notification_type:'HUMAS_DAILY_SUMMARY',recipient_user_id:f.actors.director.id,summary_date:'2026-12-11'});
  assert.deepEqual([await count('purchase_requests',`id='${purchase.id}' AND status='returned'`),await count('purchase_approval_steps',`request_id='${purchase.id}'`),await count('archive_notifications',`id='${archive.id}'`)],[1,1,1]);
  assert.equal(await count('personal_notifications'),2,'hanya dua pemberitahuan sebelum gangguan');
 }finally{await repair();}
 await permit('2026-12-20');assert.equal((await push('boss','notifications')).unread,3,'normal kembali sesudah gangguan');
 assert.equal(await count('personal_push_queue'),1);
});

test('every notification trigger swallows its own error',async()=>{
 // Pemicu baru pada tabel kerja harus memakai pengaman yang sama.
 const rows=await f.db.query("SELECT DISTINCT p.proname,p.prosrc FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgname LIKE 'personal\\_%' AND NOT t.tgisinternal ORDER BY 1");
 assert.deepEqual(rows.map(r=>r.proname).filter(name=>name.startsWith('notify_')),['notify_archive_recipient','notify_leave_change','notify_permit_change','notify_purchase_change','notify_purchase_step']);
 for(const row of rows.filter(r=>r.proname.startsWith('notify_')))assert.match(row.prosrc,/EXCEPTION WHEN OTHERS THEN RAISE WARNING/,row.proname);
});

test('signed Pages request binds the owner, keyset pagination and mark-through preserve newer and foreign notices',async()=>{
 for(let i=0;i<33;i++)await emit('notice-'+i);
 await emit('peer','employee-peer');
 const call=async(action,payload={})=>{
  const phone=phones.employee,ts=Date.now(),raw=JSON.stringify(payload);
  const sig=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},phone.keys.privateKey,new TextEncoder().encode(signatureMessage(action,phone.id,ts,raw)))).toString('base64url');
  const input={device_id:phone.id,ts,payload:raw,sig};
  const req=new Request('https://portal.test/api/attendance-form/'+action,{method:'POST',headers:{Origin:'https://portal.test','Content-Type':'application/json','CF-Connecting-IP':'203.0.113.12'},body:JSON.stringify(input)});
  const res=await handleAttendanceForm(req,{PORTAL_ORIGIN:'https://portal.test',SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture'},async()=>{
   const result=await attendanceFormRequest({action,body:input,clientIp:'203.0.113.12',runTx:f.atomic,notifications:(db,a,b,id)=>deviceNotifications(db,a,b,id,null)});
   return Response.json({ok:true,result});
  });assert.equal(res.status,200);return res.json();
 };
 const page=await call('notifications',{employee_id:'employee-peer'});assert.equal(page.items.length,30);assert.equal(page.public_key,null);
 assert.equal((await call('notifications',{before:page.next})).items.length,3);
 assert.equal((await call('context',{notification_count:true})).unread,33);
 await emit('newer');await call('notifications-read',{id:page.items[0].id,through:true});assert.equal((await call('notification-count')).unread,1);
 assert.equal((await push('peer','notifications')).unread,1);
 assert.equal((await call('notifications',{unread_only:true})).items.length,1);
});

test('coalesces per device, retries temporary errors and keeps messages arriving during dispatch',async()=>{
 await push('employee','push-subscribe',{endpoint});
 await emit('one');await emit('two');await emit('two');
 let sends=0;const worker=fn=>dispatchNotifications(f.atomic,async url=>{assert.equal(url,endpoint);sends++;return fn();});
 await worker(()=>503);
 const [job]=await f.db.query('SELECT attempts,due_at>now() AS delayed FROM personal_push_queue');assert.equal(job.attempts,1);assert(job.delayed);
 assert.equal((await worker(()=>201)).processed,0);
 await f.pg.exec('UPDATE personal_push_queue SET due_at=now()');
 await worker(async()=>{await emit('during');return 201;});
 await worker(()=>201);assert.equal(sends,3);assert.equal((await worker(()=>201)).processed,0);
 assert.equal((await push('employee','notifications')).unread,3);
 await emit('expired');await worker(()=>410);assert.equal((await push('employee','notifications')).subscribed,false);
});

test('opting out or revoking a device stops queued delivery and preserves private inbox',async()=>{
 await push('employee','push-subscribe',{endpoint});await emit('one');
 await push('employee','push-unsubscribe');assert.equal((await dispatchNotifications(f.atomic,()=>assert.fail())).processed,0);
 assert.equal((await push('employee','notifications')).unread,1);
 await push('employee','push-subscribe',{endpoint});await emit('two');
 await f.db.query("UPDATE attendance_devices SET status='REVOKED' WHERE id=$1",[phones.employee.id]);
 assert.equal((await dispatchNotifications(f.atomic,()=>assert.fail())).processed,0);
 await assert.rejects(push('employee','notifications'),e=>e.status===403);
 assert.equal(endpointUrl('https://unknown.example/push'),null);
 assert.equal(endpointUrl('https://web.push.apple.com/test-id').origin,'https://web.push.apple.com');
});

test('service worker sends a generic alert and opens the existing PWA or the inbox on cold start',async()=>{
 const handlers={},messages=[],alerts=[],opened=[];let windows=[];
 const scope='https://portal.test/absen/';
 const self={addEventListener:(name,fn)=>handlers[name]=fn,registration:{scope,showNotification:async(...args)=>alerts.push(args)},clients:{matchAll:async()=>windows,openWindow:async url=>opened.push(url)}};
 runInNewContext(readFileSync(new URL('../public/absen/sw.js',import.meta.url),'utf8'),{self,URL});
 const fire=name=>new Promise((resolve,reject)=>handlers[name]({notification:{close(){}},waitUntil:p=>p.then(resolve,reject)}));
 await fire('push');assert.equal(alerts[0][1].body,'Ada pemberitahuan baru untuk Anda.');
 await fire('notificationclick');assert.deepEqual(opened,[scope+'#notifikasi']);
 windows=[{url:scope,focus:async()=>{},postMessage:m=>messages.push(m.type)}];
 await fire('notificationclick');assert.deepEqual(messages,['open-inbox']);assert.equal(opened.length,1);
 const shell=readFileSync(new URL('../public/absen/index.html',import.meta.url),'utf8');
 assert.deepEqual([...shell.matchAll(/data-tab="([^"]+)"/g)].map(m=>m[1]),['absensi','cuti','izin','notifications']);
});
