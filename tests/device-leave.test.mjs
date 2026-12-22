import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createLeaveFixture} from './helpers/leave-fixture.mjs';
import {insert,today} from '../supabase/functions/_shared/portal/db.mjs';
import {deviceLeave} from '../supabase/functions/_shared/portal/device-leaves.mjs';
import {attendanceFormRequest} from '../supabase/functions/_shared/portal/attendance-form.mjs';
import {signatureMessage} from '../supabase/functions/_shared/portal/attendance-rules.mjs';
let f,owner,peer,thl;
async function phone(employee){
 const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const jwk=await crypto.subtle.exportKey('jwk',keys.publicKey),id=randomUUID();
 await insert(f.db,'attendance_devices',{id,kind:'PERSONAL',owner_employee_id:'employee-'+employee,status:'ACTIVE',public_key:JSON.stringify(jwk)});
 return {id,keys};
}
async function call(phone,action,payload={},override={}){
 const raw=JSON.stringify(payload),ts=Date.now(),sig=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},phone.keys.privateKey,new TextEncoder().encode(signatureMessage(action,phone.id,ts,raw)))).toString('base64url');
 return attendanceFormRequest({action,body:{device_id:phone.id,ts,sig,payload:raw,...override},clientIp:'203.0.113.2',runTx:f.atomic,requestId:randomUUID(),deviceLeave});
}
const payload=(type='ANNUAL')=>({leave_type:type,dates:[today()],reason:'Pengajuan dari HP pengujian',client_key:randomUUID()});
test.before(async()=>{
 const source=readFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),'utf8');
 const start=source.indexOf('// BEGIN SPECIAL LEAVE MODULE'),end=source.indexOf('// END SPECIAL LEAVE MODULE');
 assert(start>=0&&end>start);
 const shipped=new Function('crypto',source.slice(start,end)+';return __specialLeave.leaveRoutes;')(webcrypto);
 f=await createLeaveFixture(shipped);owner=await phone('employee');peer=await phone('peer');thl=await phone('thl');});
test.beforeEach(async()=>{await f.reset();await f.db.query("UPDATE attendance_devices SET status='ACTIVE' WHERE id=$1",[owner.id]);const year=Number(today().slice(0,4));await f.db.query("DELETE FROM leave_year_balances WHERE employee_id='employee-employee'");await f.db.query("INSERT INTO leave_year_balances(employee_id,balance_year,origin,granted_days,remaining_days,consumed_days,effective_from,expires_on) VALUES('employee-employee',$1,'ANNUAL_GRANT',12,12,0,$2,$3)",[year,year+'-01-01',(year+1)+'-04-01']);});
test.after(async()=>{await f?.pg.close();});
test('signed personal device uses own identity, reserves annual balance and approves twice using existing portal',async()=>{
 const ctx=await call(owner,'leave-context',{employee_id:'employee-peer'});assert.equal(ctx.available_days,12);assert.equal(ctx.items.length,0);assert(ctx.can_request);assert.equal(ctx.approvers.length,2);
 const input={...payload(),employee_id:'employee-peer'};
 const preview=await call(owner,'leave-preview',input);assert.equal(preview.day_count,1);
 const r=await call(owner,'leave-submit',input);assert.equal(r.status,'PENDING');assert((await call(owner,'leave-submit',input)).duplicate);
 const row=await f.row(r.id);assert.equal(row.employee_id,'employee-employee');assert.equal(row.created_by,null);assert.equal(row.submission_source,'DEVICE');assert.equal(row.source_attendance_device_id,owner.id);
 const events=await f.db.query("SELECT actor_user_id,change_summary FROM audit_events WHERE object_key=$1 AND action='LEAVE_SUBMITTED'",[r.id]);assert.equal(events[0].actor_user_id,null);assert.match(JSON.stringify(events[0].change_summary),/DEVICE/);
 assert.match(JSON.stringify(events[0].change_summary),new RegExp(owner.id));
 assert.equal((await call(owner,'leave-context')).reserved_days,1);assert.equal((await call(peer,'leave-context',{employee_id:'employee-employee'})).items.length,0);
 await assert.rejects(()=>f.decide('director',r.id),e=>e.status===403);await f.decide('boss',r.id);assert.equal((await f.row(r.id)).status,'PENDING');assert.equal((await call(owner,'leave-context')).items[0].current_step,2);
 await f.decide('director',r.id);assert.equal((await call(owner,'leave-context')).items[0].status,'APPROVED');assert.equal((await call(owner,'leave-context')).available_days,11);
});
test('special leave leaves balance untouched, and retry with different payload is blocked',async()=>{
 const input=payload('MARRIAGE'),r=await call(owner,'leave-submit',input);
 await assert.rejects(()=>call(owner,'leave-submit',{...input,reason:'different'}),e=>e.status===409);
 assert.equal((await call(owner,'leave-context')).reserved_days,0);await f.decide('boss',r.id);await f.decide('director',r.id);
 assert.equal((await call(owner,'leave-context')).available_days,12);
});
test('rejection releases the reservation and blocks duplicate active dates across channels',async()=>{
 const input=payload(),r=await call(owner,'leave-submit',input);
 await assert.rejects(()=>f.route('employee','','POST',{...input,client_key:randomUUID()}),/sudah memiliki/);
 await f.decide('boss',r.id,'reject');
 const ctx=await call(owner,'leave-context');assert.equal(ctx.available_days,12);assert.equal(ctx.reserved_days,0);assert.equal(ctx.items[0].status,'REJECTED');
});
test('invalid signature, revoked device, and ineligible THL cannot submit or read another owner',async()=>{
 await assert.rejects(()=>call(owner,'leave-context',{}, {sig:'A'.repeat(86)}),e=>e.status===401);
 await f.db.query("UPDATE attendance_devices SET status='REVOKED' WHERE id=$1",[owner.id]);await assert.rejects(()=>call(owner,'leave-context'),e=>e.status===403);
 assert.equal((await call(thl,'leave-context')).can_request,false);
 await assert.rejects(()=>call(thl,'leave-submit',payload('MARRIAGE')),e=>e.status===403);
});

test('an active registered employee without a portal account can apply for special leave',async()=>{
 await insert(f.db,'employees',{id:'employee-deviceonly',employee_no:'TEST-DEVICEONLY',full_name:'No account',employment_status:'Pegawai Kontrak (PKWT)',is_active:1,joined_on:'2020-01-01'});
 await insert(f.db,'employee_placements',{employee_id:'employee-deviceonly',position_id:'position-peer',supervisor_employee_id:'employee-boss',valid_from:'2020-01-01',is_primary:1});
 const device=await phone('deviceonly');const ctx=await call(device,'leave-context');assert(ctx.can_request);assert.equal(ctx.available_days,0);
 const result=await call(device,'leave-submit',payload('MARRIAGE'));assert.equal((await f.row(result.id)).employee_id,'employee-deviceonly');
 await f.decide('boss',result.id);await f.decide('director',result.id);assert.equal((await call(device,'leave-context')).items[0].status,'APPROVED');
});

test('izin and cuti on one date: either request is refused, and the last approval checks again',async()=>{
 const day=today(),notes=()=>f.db.query("SELECT id FROM attendance_day_notes WHERE employee_id='employee-employee' AND revoked_at IS NULL");
 const note=()=>insert(f.db,'attendance_day_notes',{employee_id:'employee-employee',work_date:day,kind:'IZIN',note:'Keperluan',created_by:f.actors.boss.id});
 const revoke=id=>f.db.query("UPDATE attendance_day_notes SET revoked_at=$2,revoked_by=$3 WHERE id=$1",[id,new Date().toISOString(),f.actors.boss.id]);
 const izin=e=>e.status===409&&/sudah tercatat izin di Absensi/.test(e.message);
 const permit=()=>call(owner,'request-permit',{client_key:randomUUID(),work_date:day,reason:'Keperluan'});
 const recorded=await note();
 try{
  await assert.rejects(()=>call(owner,'leave-preview',payload()),izin);
  await assert.rejects(()=>call(owner,'leave-submit',payload()),izin);
  await assert.rejects(()=>f.route('employee','','POST',payload()),izin,'pengajuan dari portal ikut diperiksa');
 }finally{await revoke(recorded.id);}
 const leave=await call(owner,'leave-submit',payload());
 await assert.rejects(permit,e=>e.status===409&&/pengajuan cuti/.test(e.message));
 // Formulir cuti lama dan pengajuan bersamaan bisa melewati pemeriksaan awal, jadi keputusan memeriksa lagi.
 const late=await note();
 await assert.rejects(()=>f.decide('boss',leave.id),izin);assert.equal((await f.row(leave.id)).status,'PENDING');
 await revoke(late.id);await f.decide('boss',leave.id);
 const later=await note();
 await assert.rejects(()=>f.decide('director',leave.id),izin);
 await f.decide('director',leave.id,'reject');assert.equal((await f.row(leave.id)).status,'REJECTED','menolak cuti selalu boleh');
 assert.equal((await call(owner,'leave-context')).available_days,12);
 await revoke(later.id);assert.equal((await notes()).length,0);
 assert.equal((await permit()).status,'PENDING','cuti yang ditolak membebaskan tanggalnya');
 await f.db.query('DELETE FROM attendance_permit_requests');
});
test('sakit or dinas luar on the same date does not stop a leave request',async()=>{
 const {id}=await insert(f.db,'attendance_day_notes',{employee_id:'employee-employee',work_date:today(),kind:'DINAS_LUAR',created_by:f.actors.boss.id});
 try{assert.equal((await call(owner,'leave-submit',payload())).status,'PENDING');}
 finally{await f.db.query("UPDATE attendance_day_notes SET revoked_at=$2,revoked_by=$3 WHERE id=$1",[id,new Date().toISOString(),f.actors.boss.id]);}
});

test('all approvers need active portal accounts before a request, including stage two and the old form',async()=>{
 const user=f.actors.director.id,token=await f.link(false);
 await f.db.query('UPDATE public.app_users SET employee_id=NULL WHERE id=$1',[user]);
 try{
  const ctx=await call(owner,'leave-context');
  assert.equal(ctx.can_request,false);assert.match(ctx.request_block_reason,/Akun portal atasan/);
  // Formulir lama ikut menerima alasannya, baik tautan pribadi maupun tautan bersama.
  const shared=(await f.form('context',{token:await f.link()})).employees.find(e=>e.id==='employee-employee');
  for(const view of [await f.form('context',{token}),shared]){assert.equal(view.can_request,false);assert.match(view.request_block_reason,/Akun portal atasan/);}
  const missing=e=>e.status===409&&/Akun portal atasan/.test(e.message);
  await assert.rejects(()=>call(owner,'leave-preview',payload()),missing);
  await assert.rejects(()=>call(owner,'leave-submit',payload()),missing);
  await assert.rejects(()=>f.route('employee','','POST',payload()),missing);
  await assert.rejects(()=>f.form('submit',{token,...payload()}),missing);
  assert.equal((await call(owner,'leave-context')).reserved_days,0);
 }finally{await f.db.query("UPDATE public.app_users SET employee_id='employee-director' WHERE id=$1",[user]);}
});

test('disabled next approver blocks advancing but does not prevent rejection',async()=>{
 const result=await call(owner,'leave-submit',payload()),user=f.actors.director.id;
 await f.db.query('UPDATE public.app_users SET employee_id=NULL WHERE id=$1',[user]);
 try{
  await assert.rejects(()=>f.decide('boss',result.id),e=>e.status===409&&/Akun portal atasan/.test(e.message));
  assert.equal((await f.row(result.id)).approver_employee_id,'employee-boss');
  await f.decide('boss',result.id,'reject');
  assert.equal((await call(owner,'leave-context')).reserved_days,0);
 }finally{await f.db.query("UPDATE public.app_users SET employee_id='employee-director' WHERE id=$1",[user]);}
});

test('signed owner cancellation releases a pending reservation, with ownership and version enforced',async()=>{
 const result=await call(owner,'leave-submit',payload()),ctx=await call(owner,'leave-context'),item=ctx.items[0];
 assert.equal(item.can_cancel,true);assert(Number.isInteger(item.row_version));
 const input={request_id:result.id,row_version:item.row_version,note:'Tidak jadi cuti'};
 await assert.rejects(()=>call(peer,'leave-cancel',input),e=>e.status===403);
 await assert.rejects(()=>call(owner,'leave-cancel',{...input,row_version:item.row_version+1}),e=>e.status===409);
 assert.equal((await call(owner,'leave-cancel',input)).status,'CANCELLED');
 assert.equal((await call(owner,'leave-context')).reserved_days,0);
 assert.equal((await call(owner,'leave-context')).available_days,12);
 await assert.rejects(()=>call(owner,'leave-cancel',input),e=>e.status===409);
});

test('cancellation after approval follows both existing approval stages and returns balance only at the end',async()=>{
 const result=await call(owner,'leave-submit',payload());
 await f.decide('boss',result.id);await f.decide('director',result.id);
 const item=(await call(owner,'leave-context')).items[0];
 assert.equal(item.can_cancel,true);
 const cancelled=await call(owner,'leave-cancel',{request_id:result.id,row_version:item.row_version,note:'Ubah rencana'});
 assert.equal(cancelled.status,'CANCELLATION_PENDING');
 assert.equal((await call(owner,'leave-context')).available_days,11);
 await f.decide('boss',result.id,'approve-cancel');
 assert.equal((await call(owner,'leave-context')).available_days,11);
 await f.decide('director',result.id,'approve-cancel');
 assert.equal((await call(owner,'leave-context')).available_days,12);
 assert.equal((await call(owner,'leave-context')).items[0].status,'CANCELLED');
});

test('pending permit blocks a new leave preview and submission on all channels',async()=>{
 // Satu pegawai hanya punya satu tautan pribadi aktif; tautan dari uji sebelumnya dicabut dulu.
 await f.db.query('UPDATE leave_form_links SET revoked_at=now() WHERE revoked_at IS NULL');
 const token=await f.link(false);
 await call(owner,'request-permit',{client_key:randomUUID(),work_date:today(),reason:'Keperluan'});
 try{
  const conflict=e=>e.status===409&&/pengajuan izin/.test(e.message);
  await assert.rejects(()=>call(owner,'leave-preview',payload()),conflict);
  await assert.rejects(()=>call(owner,'leave-submit',payload()),conflict);
  await assert.rejects(()=>f.route('employee','','POST',payload()),conflict);
  await assert.rejects(()=>f.form('submit',{token,...payload()}),conflict);
  assert.equal((await call(owner,'leave-context')).reserved_days,0);
 }finally{await f.db.query('DELETE FROM attendance_permit_requests');}
});

test('manual izin in the portal and a phone leave sent together: exactly one is stored',async()=>{
 // Paket yang dideploy. Yang pertama disela tepat sesudah membaca tanggalnya, waktu paling rawan. PGlite hanya
 // punya satu sesi, jadi pg_advisory_xact_lock ditiru: antre per kunci, dilepas saat transaksinya selesai.
 const load=(name,exports)=>import('data:text/javascript;base64,'+Buffer.from(readFileSync(new URL(`../supabase/deploy/${name}/index.ts`,import.meta.url),'utf8')
  .replace('import { withSupabase } from "npm:@supabase/server@1";','const withSupabase=(_,handler)=>handler;')
  .replace('import postgres from "npm:postgres@3.4.7";','const postgres=()=>{throw new Error("Basis data luar tidak dipakai.");};')+`\nexport {${exports}};`).toString('base64'));
 const gateway=await load('portal-api','routeOperation'),edge=await load('attendance-form','deviceLeave'),day=today();
 const locks=new Map();let waiting;
 async function transaction(work,onRead){
  let end;const ended=new Promise(resolve=>end=resolve);
  const query=async(sql,args=[])=>{
   if(!sql.includes('pg_advisory_xact_lock')){const rows=await f.db.query(sql,args);await onRead?.(sql);return rows;}
   const key=String(args[0]??sql),ahead=locks.get(key);
   if(ahead!==ended){locks.set(key,ended);if(ahead){waiting();await ahead;}}
   return [];
  };
  try{return await work({inTransaction:true,query});}
  finally{for(const [key,last] of locks)if(last===ended)locks.delete(key);end();}
 }
 const izin=onRead=>transaction(async db=>{
  await db.query('SELECT pg_advisory_xact_lock(734829610160009)');
  return gateway.routeOperation({db,user:f.actors.boss,path:'attendance/notes',method:'POST',body:{employee_id:'employee-employee',work_date:day,kind:'IZIN',note:'Dicatat atasan'},query:''});
 },onRead);
 const cuti=onRead=>transaction(db=>edge.deviceLeave(db,'leave-submit',payload(),{deviceId:owner.id,employeeId:'employee-employee',requestId:randomUUID()}),onRead);
 const outcome=work=>work.then(()=>'tersimpan',error=>`${error.status} ${error.message}`);
 for(const [first,table,second,refusal] of [[izin,'FROM leave_request_days',cuti,/^409 .*sudah tercatat izin/],[cuti,'FROM attendance_day_notes',izin,/^409 .*sudah punya cuti/]]){
  const blocked=new Promise(resolve=>waiting=resolve);let other;
  const kept=await outcome(first(async sql=>{if(!other&&sql.includes(table)){other=outcome(second());await Promise.race([other,blocked]);}}));
  assert.equal(kept,'tersimpan');assert.match(await other,refusal);
  await f.reset();await f.db.query('DELETE FROM attendance_day_notes');
  await f.db.query("UPDATE leave_year_balances SET remaining_days=12,consumed_days=0 WHERE employee_id='employee-employee'");
 }
});

test('leave dated next year stays in the phone history after the decision, with its reason and cancel button',async()=>{
 const input=()=>({...payload(),dates:[(Number(today().slice(0,4))+1)+'-01-04']});
 const phoneItem=async()=>(await call(owner,'leave-context')).items[0];
 const portalItem=async()=>(await f.route('employee','','GET')).requests[0];
 const refused=await call(owner,'leave-submit',input());await f.decide('boss',refused.id,'reject',{note:'Bentrok kegiatan'});
 let item=await phoneItem();assert.deepEqual([item?.status,item?.decision_note,item?.can_cancel],['REJECTED','Bentrok kegiatan',false]);
 const approved=await call(owner,'leave-submit',input());await f.decide('boss',approved.id);await f.decide('director',approved.id);
 item=await phoneItem();assert.deepEqual([item?.id,item?.status,item?.can_cancel],[approved.id,'APPROVED',true]);
 assert.equal((await portalItem())?.id,approved.id,'Pengajuan saya di portal ikut menampilkannya');
 assert.equal((await call(owner,'leave-cancel',{request_id:item.id,row_version:item.row_version,note:'Ubah rencana'})).status,'CANCELLATION_PENDING');
 await f.decide('boss',item.id,'approve-cancel');await f.decide('director',item.id,'approve-cancel');
 item=await phoneItem();assert.deepEqual([item?.id,item?.status],[approved.id,'CANCELLED']);
 assert.equal((await call(owner,'leave-context')).available_days,12);
});
