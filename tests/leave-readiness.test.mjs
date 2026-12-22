import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {leaveRoutes} from '../supabase/functions/_shared/portal/leaves.mjs';
import {assert as serviceAssert} from '../supabase/functions/_shared/portal/db.mjs';
import {deviceLeave} from '../supabase/functions/_shared/portal/device-leaves.mjs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
function snapshot(name){
 const code=read('supabase/deploy/'+name+'/index.ts');
 if(name==='portal-api'){
  const begin=code.indexOf('// BEGIN SPECIAL LEAVE MODULE'),end=code.indexOf('// END SPECIAL LEAVE MODULE');
  return new Function(code.slice(begin,end)+';return __specialLeave.leaveRoutes;')();
 }
 const begin=code.indexOf('// supabase/functions/_shared/portal/leave-control.mjs');
 const end=code.indexOf('// supabase/functions/_shared/portal/'+(name==='attendance-form'?'device-leaves':'leave-form')+'.mjs',begin);
 assert(begin>=0&&end>begin);
 return new Function(code.slice(begin,end)+';return leaveRoutes;')();
}
const day='2026-12-22',employee=(id,boss,position)=>({id,full_name:id,supervisor_employee_id:boss,position_name:position,employment_status:'Pegawai Kontrak (PKWT)',is_active:1});
const employees=[employee('owner','boss','Staf'),employee('boss','director','Koordinator'),employee('director',null,'Pimpinan')];
const input={dates:[day],leave_type:'MARRIAGE',reason:'Pengujian',client_key:'22222222-2222-4222-8222-222222222222'};
function mock({active=['boss','director'],pending=false,table=true}={}){
 const sql=[],db={query:async(q,args=[])=>{
  sql.push([q,args]);
  if(q.includes('FROM employees e LEFT JOIN employee_placements'))return employees;
  if(q.includes('FROM public.app_users'))return active.map(employee_id=>({employee_id}));
  if(q.includes('to_regclass'))return [{ready:table}];
  if(q.includes('FROM attendance_permit_requests'))return pending?[{work_date:day}]:[];
  if(q.includes('pg_advisory_xact_lock')||q.includes('FROM leave_request_days')||q.includes('FROM attendance_day_notes')||q.includes('FROM leave_requests')||q.startsWith('INSERT '))return [];
  throw new Error('Unexpected query '+q);
 }};
 const route=(handler,submit=false)=>handler({db,user:{id:null,employee_id:'owner'},p:['leaves',...(!submit?['preview']:[])],method:'POST',body:input,url:new URL('https://test.invalid/leaves')},
   {assert:serviceAssert,today:()=>day,can:async()=>false,has:async()=>false,audit:async()=>{},deviceSubmission:{deviceId:'test-phone'}});
 return {sql,route};
}
for(const [label,handler] of [['source',leaveRoutes],...['portal-api','attendance-form','leave-form'].map(name=>[name,snapshot(name)])]){
 test(label+': stage two account is mandatory; missing account writes nothing',async()=>{
  const f=mock({active:['boss']});
  await assert.rejects(()=>f.route(handler,true),e=>e.status===409&&e.message.includes('Akun portal atasan'));
  assert(!f.sql.some(([q])=>q.startsWith('INSERT')));
 });
 test(label+': pending permit is checked before reservation',async()=>{
  const f=mock({pending:true});
  await assert.rejects(()=>f.route(handler,true),e=>e.status===409&&e.message.includes('pengajuan izin'));
  assert(!f.sql.some(([q])=>q.startsWith('INSERT')));
  assert(f.sql.some(([q,args])=>q.includes('pg_advisory_xact_lock')&&args[0]==='portal.permit:owner'));
 });
 test(label+': no applicant portal account required; old schema without permit table is compatible',async()=>{
  const f=mock({table:false});
  const p=await f.route(handler);
  assert.deepEqual(p.approvers.map(x=>x.id),['boss','director']);
  assert(!f.sql.some(([q])=>q.includes('FROM attendance_permit_requests')));
 });
 test(label+': successful submission locks both channels and creates both approval steps',async()=>{
  const f=mock();
  const r=await f.route(handler,true);assert.equal(r.status,'PENDING');
  const lock=f.sql.findIndex(([q,args])=>q.includes('pg_advisory_xact_lock')&&args[0]==='portal.permit:owner');
  const check=f.sql.findIndex(([q])=>q.includes('FROM attendance_permit_requests'));
  const note=f.sql.findIndex(([q])=>q.includes('FROM attendance_day_notes'));
  const insert=f.sql.findIndex(([q])=>q.startsWith('INSERT INTO leave_requests'));
  // Izin menunggu dibaca sebelum izin tercatat: izin yang disetujui di sela keduanya tetap ketahuan.
  assert(lock>=0&&lock<check&&check<note&&note<insert);
  const steps=f.sql.filter(([q])=>q.startsWith('INSERT INTO leave_approval_steps'));
  assert.deepEqual(steps.map(([,args])=>[args[4],args[5]]),[['boss','PENDING'],['director','WAITING']]);
 });
}
test('phone, portal and old form show the reason sent by the server',()=>{
 for(const file of ['public/absen/absen.js','public/leaves.js','public/leave-form.js'])assert.match(read(file),/esc\((?:data|ctx)\.request_block_reason\|\|/,file);
});
test('the /cuti/ form locks its link in a way that still lets a phone cancellation check it',()=>{
 // FOR UPDATE di sini saling mengunci dengan pembatalan dari HP untuk cuti yang dulu dikirim lewat tautan itu.
 for(const file of ['supabase/functions/_shared/portal/leave-form.mjs','supabase/deploy/leave-form/index.ts']){
  const locks=[...read(file).matchAll(/FROM (leave_form_links|leave_shared_form_links) WHERE token_hash=\$1 [^'"]*(FOR [A-Z ]+)/g)].map(m=>m.slice(1));
  assert.deepEqual(locks,[['leave_form_links','FOR SHARE'],['leave_shared_form_links','FOR SHARE']],file);
 }
});
test('device cannot cancel for a different identity or forge a request id',async()=>{
 const db={query:async()=>[{id:'phone',owner_employee_id:'owner'}]},identity={deviceId:'phone',employeeId:'other'};
 await assert.rejects(()=>deviceLeave(db,'leave-cancel',{request_id:input.client_key},identity),e=>e.status===403);
 await assert.rejects(()=>deviceLeave(db,'leave-cancel',{request_id:'invalid'},{...identity,employeeId:'owner'}),e=>e.status===422);
});
