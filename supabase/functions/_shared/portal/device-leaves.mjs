// Accessible only from the verified PERSONAL attendance-device flow. No portal account is impersonated.
import {assert,audit,today} from './db.mjs';
import {leaveRoutes} from './leaves.mjs';

export async function deviceLeave(db,action,body,identity){
 assert(['leave-context','leave-preview','leave-submit','leave-cancel'].includes(action),'Alamat tidak ditemukan.',404);
 // Revalidate on the same transaction and lock the device against concurrent revocation.
 const [device]=await db.query("SELECT d.id,d.owner_employee_id FROM attendance_devices d JOIN employees e ON e.id=d.owner_employee_id WHERE d.id=$1 AND d.kind='PERSONAL' AND d.status='ACTIVE' AND e.is_active=1 FOR SHARE OF d,e",[identity.deviceId]);
 assert(device&&device.owner_employee_id===identity.employeeId,'HP pemilik tidak aktif. Hubungi SDM.',403);
 // Never use employee_id from the signed payload, even when the owner is a supervisor.
 const user={id:null,employee_id:device.owner_employee_id,must_change_password:0,request_id:identity.requestId};
 const cancelling=action==='leave-cancel';
 if(cancelling)assert(typeof body.request_id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.request_id),'Nomor pengajuan tidak valid.');
 const result=await leaveRoutes({db,user,p:['leaves',...(cancelling?[body.request_id,'cancel']:action==='leave-preview'?['preview']:[])],
  method:action==='leave-context'?'GET':'POST',body:cancelling?{note:body.note,row_version:body.row_version}:{dates:body.dates,reason:body.reason,client_key:body.client_key,leave_type:body.leave_type},
  url:new URL('https://internal.invalid/leaves')},
  {assert,can:async()=>false,has:async()=>false,audit,today,deviceSubmission:{deviceId:device.id}});
 if(action==='leave-context'){
  const own=result.balances.find(b=>b.employee_id===device.owner_employee_id);
  return {today:result.today,eligible:result.me?.eligible===true,can_request:result.capabilities.can_request,request_block_reason:result.request_block_reason,
   available_days:own?.available_days||0,reserved_days:own?.reserved_days||0,approvers:result.approvers.map(a=>a.name),leave_types:result.leave_types,
   items:result.requests.filter(r=>r.employee_id===device.owner_employee_id).slice(0,30).map(r=>({id:r.id,row_version:r.row_version,can_cancel:r.can_cancel,leave_type:r.leave_type,dates:r.dates,day_count:r.day_count,reason:r.reason,status:r.status,decision_note:r.decision_note,current_step:r.current_step,total_steps:r.total_steps,approver_name:r.approver_name}))};
 }
 if(action==='leave-preview')return {dates:result.dates,day_count:result.dates.length,approvers:result.approvers.map(a=>a.name),conflicts:[...new Set(result.conflicts.map(c=>c.date))]};
 return {id:result.id,status:result.status,duplicate:result.duplicate===true};
}
