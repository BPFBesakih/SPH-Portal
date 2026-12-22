// Native PostgreSQL leave service. The gateway supplies its current auth/audit
// implementation, preserving the active production security patches.
import {leaveControlEligible} from './leave-control.mjs';
import {leaveApprovalRoute,activeLeaveApproverIds,assertReadyLeaveRoute} from './leave-approval.mjs';
import {LEAVE_TYPES,getLeaveType} from '../../../../public/leave-policy.js';
const eligible=e=>Boolean(e?.is_active===1&&['Pegawai Kontrak (PKWT)','Pegawai Probation'].includes(e.employment_status));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function leaveRoutes({db,user,p,method,body={},url},services){
 const {assert,can,has,audit,today,formLink,deviceSubmission}=services;
 db.authorizationCache??=new Map();
 const q=(sql,...values)=>db.query(sql,values),one=async(sql,...values)=>(await q(sql,...values))[0];
 const day=today(),stamp=()=>new Date().toISOString(),id=p[1],action=p[2];
 assert(!user.must_change_password,'Ganti password awal terlebih dahulu.',428);
 const controlEligible=!formLink&&!deviceSubmission&&await leaveControlEligible(db,user);
 const validDate=value=>{
  assert(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value,'Tanggal tidak valid.');
  return value;
 };
 const clean=(value,label,max=2000)=>{assert(typeof value==='string'&&value.trim().length>0&&value.length<=max,`${label} wajib diisi (maksimal ${max} karakter).`);return value.trim();};
 const people=await q(`SELECT e.id,e.employee_no,e.full_name,e.employment_status,e.is_active,e.joined_on,e.ended_on,
   ep.supervisor_employee_id,p.org_unit_id,p.name position_name,u.name unit_name
   FROM employees e LEFT JOIN employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1
     AND ep.valid_from<=$1 AND (ep.valid_to IS NULL OR ep.valid_to>=$1)
   LEFT JOIN positions p ON p.id=ep.position_id LEFT JOIN org_units u ON u.id=p.org_unit_id
   ORDER BY e.full_name,e.id`,day);
 const groups=new Map();
 for(const e of people){const list=groups.get(e.id)||[];list.push(e);groups.set(e.id,list);}
 const employees=[...groups.values()].map(list=>({...list[0],placement_ambiguous:list.length!==1}));
 const byId=new Map(employees.map(e=>[e.id,e])),me=byId.get(user.employee_id);
 const subordinateIds=new Set(),queue=user.employee_id?[user.employee_id]:[];
 while(queue.length){const parent=queue.shift();for(const e of employees)if(!e.placement_ambiguous&&e.supervisor_employee_id===parent&&!subordinateIds.has(e.id)&&e.id!==user.employee_id){subordinateIds.add(e.id);queue.push(e.id);}}
 const reportAccess=new Map();
 for(const e of employees)reportAccess.set(e.id,controlEligible&&await can(db,user,'hr.leaves.read',{employee_id:e.id,org_unit_id:e.org_unit_id}));
 const privateAllowed=e=>Boolean(e&&(e.id===user.employee_id||(!deviceSubmission&&(subordinateIds.has(e.id)||reportAccess.get(e.id)))));
 const calendarAllowed=e=>privateAllowed(e)||(!deviceSubmission&&Boolean(me?.org_unit_id&&e?.org_unit_id===me.org_unit_id));
 const activeApprovers=await activeLeaveApproverIds(db);
 const routeFor=e=>leaveApprovalRoute(e,byId,assert);
 const readyRouteFor=e=>assertReadyLeaveRoute(routeFor(e),activeApprovers,assert),supervisor=e=>readyRouteFor(e)[0];
 const stepRows=requestIds=>requestIds.length?q('SELECT * FROM leave_approval_steps WHERE request_id=ANY($1::text[]) ORDER BY cycle_no,step_no',requestIds):[];
 const progress=(r,allSteps)=>{
  let route;try{route=routeFor(byId.get(r.employee_id));}catch{return {valid:false,steps:allSteps,current:null,total:0};}
  const stored=allSteps.filter(s=>s.cycle_no===r.approval_cycle),legacy=!stored.length;
  if(legacy&&!['PENDING','CANCELLATION_PENDING'].includes(r.status))return {valid:false,steps:[],current:null,total:route.length,legacy:true,route};
  const steps=legacy?route.map((a,i)=>({step_no:i+1,approver_employee_id:a.id,state:i?'WAITING':'PENDING',cycle_no:r.approval_cycle,purpose:r.status==='CANCELLATION_PENDING'?'CANCELLATION':'APPROVAL'})):stored;
  const current=steps.find(s=>s.state==='PENDING');
  const valid=steps.length===route.length&&steps.every((s,i)=>s.approver_employee_id===route[i].id)&&Boolean(current&&current.approver_employee_id===r.approver_employee_id&&steps.filter(s=>s.step_no<current.step_no).every(s=>s.state==='APPROVED')&&steps.filter(s=>s.step_no>current.step_no).every(s=>s.state==='WAITING'));
  return {valid,steps,current,total:route.length,legacy,route};
 };
 const canDecide=(r,steps)=>{const p=progress(r,steps);return Boolean(['PENDING','CANCELLATION_PENDING'].includes(r.status)&&p.valid&&p.current.approver_employee_id===user.employee_id&&r.employee_id!==user.employee_id);};
 const createSteps=async(requestId,cycle,purpose,route)=>{for(let i=0;i<route.length;i++)await q('INSERT INTO leave_approval_steps(request_id,cycle_no,step_no,purpose,approver_employee_id,state) VALUES($1,$2,$3,$4,$5,$6)',requestId,cycle,i+1,purpose,route[i].id,i?'WAITING':'PENDING');};
 if(id==='notifications'&&method==='GET'){
  const raw=user.employee_id?await q("SELECT to_jsonb(r) row FROM leave_requests r WHERE approver_employee_id=$1 AND status IN ('PENDING','CANCELLATION_PENDING') ORDER BY id",user.employee_id):[];
  const steps=await stepRows(raw.map(x=>x.row.id)),rows=raw.map(x=>x.row).filter(r=>canDecide(r,steps.filter(s=>s.request_id===r.id))).map(r=>({id:r.id,status:r.status,row_version:r.row_version}));
  const digest=async v=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v)))].map(x=>x.toString(16).padStart(2,'0')).join('');
  return {total:rows.length,pending:rows.filter(r=>r.status==='PENDING').length,cancellations:rows.filter(r=>r.status==='CANCELLATION_PENDING').length,signature:rows.length?await digest(JSON.stringify(rows)):'',keys:await Promise.all(rows.map(r=>digest(`${r.id}:${r.status}:${r.row_version}`)))};
 }
 const request=async requestId=>{
  const r=(await one('SELECT to_jsonb(r) row FROM leave_requests r WHERE id=$1 FOR UPDATE',requestId))?.row;
  assert(r,'Pengajuan tidak ditemukan.',404);
  assert(privateAllowed(byId.get(r.employee_id)),'Akses pengajuan ditolak.',403);
  return r;
 };
 const requestDays=async requestId=>q('SELECT work_date::text work_date,balance_year,state FROM leave_request_days WHERE request_id=$1 ORDER BY work_date',requestId);
 const balanceRows=async employeeId=>q('SELECT to_jsonb(b) row FROM leave_effective_balances b WHERE employee_id=$1 ORDER BY expires_on',employeeId);
 // Hari yang sudah tercatat izin di Absensi tidak dipakai cuti sekaligus, supaya saldo tidak terpotong
 // untuk hari yang sama. Diperiksa saat mengajukan dan sekali lagi saat menyetujui.
 const longDate=row=>row?new Intl.DateTimeFormat('id-ID',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(row.work_date)):null;
 const izinOn=async(employeeId,dates)=>longDate(await one("SELECT work_date FROM attendance_day_notes WHERE employee_id=$1 AND work_date=ANY($2::text[]) AND kind='IZIN' AND revoked_at IS NULL ORDER BY work_date LIMIT 1",employeeId,dates));
 // A pending permit also reserves its date for an approval decision. The table is optional
 // until the additive PR migration has been installed, so existing portal/form traffic stays safe.
 // Always read this before izinOn: a permit approved between the two reads is then seen as a recorded note.
 const pendingPermitOn=async(employeeId,dates)=>{
  if(!(await one("SELECT to_regclass('portal.attendance_permit_requests') IS NOT NULL AS ready"))?.ready)return null;
  return longDate(await one("SELECT work_date FROM attendance_permit_requests WHERE employee_id=$1 AND work_date=ANY($2::text[]) AND status='PENDING' ORDER BY work_date LIMIT 1",employeeId,dates));
 };
 const heldRows=async employeeId=>q("SELECT balance_year,count(*)::int days FROM leave_request_days WHERE employee_id=$1 AND state='PENDING' AND balance_year IS NOT NULL GROUP BY balance_year",employeeId);
 const conflicts=async dates=>{
  if(!me?.org_unit_id)return [];
  const rows=await q(`SELECT d.employee_id,d.work_date::text work_date FROM leave_request_days d
    JOIN leave_requests r ON r.id=d.request_id WHERE d.state='APPROVED' AND r.status IN ('APPROVED','CANCELLATION_PENDING')
      AND d.work_date=ANY($1::date[]) AND d.employee_id<>$2`,dates,me.id);
  return rows.filter(r=>byId.get(r.employee_id)?.org_unit_id===me.org_unit_id).map(r=>({date:r.work_date,name:byId.get(r.employee_id).full_name}));
 };
 const plan=async (input,code)=>{
  const type=getLeaveType(code);assert(type,'Jenis cuti tidak valid.');
  assert(eligible(me),'Status pegawai tidak memenuhi syarat pengajuan cuti.',403);
  const route=readyRouteFor(me),boss=route[0];
  assert(Array.isArray(input)&&input.length>=1&&input.length<=366,'Pilih minimal satu hari kerja, maksimal 366 hari.');
  const dates=input.map(validDate).sort();
  assert(new Set(dates).size===dates.length,'Tanggal hari kerja tidak boleh berulang.');
  assert(dates.length<=type.max_days,`${type.name} maksimal ${type.entitlement}.`);
  if(type.calendar_days)assert(dates.every((d,i)=>!i||Date.parse(d)-Date.parse(dates[i-1])===86400000),'Cuti ini dihitung dalam hari kalender berurutan, termasuk hari libur.');
  assert(dates.every(d=>d>=day),'Pengajuan baru tidak dapat memakai tanggal yang sudah lewat.');
  assert(!await one("SELECT 1 FROM leave_request_days WHERE employee_id=$1 AND work_date=ANY($2::date[]) AND state IN ('PENDING','APPROVED') LIMIT 1",me.id,dates),'Tanggal tersebut sudah memiliki pengajuan aktif.');
  const pendingPermit=await pendingPermitOn(me.id,dates);
  assert(!pendingPermit,`Tanggal ${pendingPermit} sudah punya pengajuan izin yang menunggu keputusan. Hubungi atasan sebelum mengajukan cuti.`,409);
  const izin=await izinOn(me.id,dates);
  assert(!izin,`Tanggal ${izin} sudah tercatat izin di Absensi. Minta atasan langsung mencabut izinnya dulu bila ingin memakai cuti.`,409);
  if(!type.deducts_balance)return {dates,leave_type:type.code,allocations:dates.map(date=>({date,balance_year:null})),approver:boss,approvers:route,conflicts:await conflicts(dates)};
  const balances=(await balanceRows(me.id)).map(x=>x.row),held=new Map((await heldRows(me.id)).map(r=>[r.balance_year,r.days]));
  const available=balances.map(b=>({...b,left:Math.max(0,b.available_days-(held.get(b.balance_year)||0))}));
  const allocations=[];
  for(const date of dates){
   const b=available.find(b=>b.left>0&&b.effective_from<=date&&b.expires_on>date&&b.closed_at===null);
   assert(b,'Saldo yang berlaku pada tanggal pilihan tidak mencukupi. Saldo tahun mendatang belum dapat dipakai sebelum diberikan.');
   b.left--;allocations.push({date,balance_year:b.balance_year});
  }
  return {dates,leave_type:type.code,allocations,approver:boss,approvers:route,conflicts:await conflicts(dates)};
 };
 const locked=()=>q("SELECT pg_advisory_xact_lock(hashtextextended('portal.leave_year_maintenance',0))");
 const manageLink=async e=>Boolean(controlEligible&&e&&await can(db,user,'hr.leaves.manage',{employee_id:e.id,org_unit_id:e.org_unit_id}));
 const manageShared=Boolean(controlEligible&&await can(db,user,'hr.leaves.manage',{}));
 if(id==='shared-form'){
  assert(manageShared,'Tautan semua pegawai hanya dapat dikelola SDM dengan cakupan seluruh organisasi.',403);
  const current=()=>one('SELECT id,share_token token,expires_at::text expires_at FROM leave_shared_form_links WHERE revoked_at IS NULL AND expires_at>now()');
  if(method==='GET')return {link:await current()||null};
  assert(method==='POST'&&['issue','revoke'].includes(body.action),'Tindakan tautan tidak valid.');await locked();
  await q('UPDATE leave_shared_form_links SET revoked_at=now() WHERE revoked_at IS NULL');
  if(body.action==='revoke'){await audit(db,user,'LEAVE_SHARED_FORM_REVOKED','leave_shared_form_links','all');return {ok:true};}
  const token=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const linkId=crypto.randomUUID();await q("INSERT INTO leave_shared_form_links(id,token_hash,share_token,created_by,expires_at) VALUES($1,$2,$3,$4,now()+interval '90 days')",linkId,hash,token,user.id);
  await audit(db,user,'LEAVE_SHARED_FORM_ISSUED','leave_shared_form_links',linkId,{audience:'ALL_ELIGIBLE_EMPLOYEES'});
  return {link:await current()};
 }
 if(id==='form-links'){
  assert(!formLink,'Akses ditolak.',403);
  if(method==='GET'){
   const allowed=[];for(const e of employees)if(await manageLink(e))allowed.push(e.id);
   assert(allowed.length,'Hanya pengelola data pegawai yang dapat mengelola tautan.',403);
   return {items:allowed.length?await q('SELECT id,employee_id,created_at::text created_at,expires_at::text expires_at FROM leave_form_links WHERE employee_id=ANY($1::text[]) AND revoked_at IS NULL AND expires_at>now()',allowed):[]};
  }
  assert(method==='POST','Alamat tidak ditemukan.',404);
  const e=byId.get(body.employee_id);assert(await manageLink(e),'Hanya pengelola data pegawai yang dapat mengelola tautan.',403);
  await locked();
  assert(['issue','revoke'].includes(body.action),'Tindakan tautan tidak valid.');
  if(body.action==='issue'){assert(eligible(e),'THL atau pegawai nonaktif tidak memperoleh formulir cuti.',403);supervisor(e);}
  await q('UPDATE leave_form_links SET revoked_at=now() WHERE employee_id=$1 AND revoked_at IS NULL',e.id);
  if(body.action==='revoke'){await audit(db,user,'LEAVE_FORM_REVOKED','employees',e.id);return {ok:true};}
  const bytes=crypto.getRandomValues(new Uint8Array(32)),token=[...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');
  const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const linkId=crypto.randomUUID(),link=await one("INSERT INTO leave_form_links(id,employee_id,token_hash,created_by,expires_at) VALUES($1,$2,$3,$4,now()+interval '90 days') RETURNING expires_at::text expires_at",linkId,e.id,digest,user.id);
  await audit(db,user,'LEAVE_FORM_ISSUED','leave_form_links',linkId,{employee_id:e.id,expires_at:link.expires_at});
  return {token,expires_at:link.expires_at,name:e.full_name};
 }
 if(method==='GET'&&!id){
  const year=Number(url.searchParams.get('year')||day.slice(0,4));
  assert(Number.isInteger(year)&&year>=2026&&year<=2100,'Tahun laporan tidak valid.');
  const visibleEmployees=employees.filter(privateAllowed),visibleIds=visibleEmployees.map(e=>e.id);
  const rawBalances=visibleIds.length?await q('SELECT to_jsonb(b) row FROM leave_effective_balances b WHERE employee_id=ANY($1::text[]) ORDER BY balance_year',visibleIds):[];
  const holds=visibleIds.length?await q("SELECT employee_id,balance_year,count(*)::int days FROM leave_request_days WHERE employee_id=ANY($1::text[]) AND state='PENDING' AND balance_year IS NOT NULL GROUP BY employee_id,balance_year",visibleIds):[];
  const balances=visibleEmployees.map(e=>{
   const buckets=rawBalances.map(r=>r.row).filter(b=>b.employee_id===e.id).map(b=>({...b,reserved_days:holds.find(h=>h.employee_id===e.id&&h.balance_year===b.balance_year)?.days||0}));
   const usable=buckets.reduce((n,b)=>n+b.available_days,0),reserved=buckets.filter(b=>b.available_days>0).reduce((n,b)=>n+b.reserved_days,0);
   return {employee_id:e.id,employee_no:e.employee_no,name:e.full_name,unit_id:e.org_unit_id,unit_name:e.unit_name,position_name:e.position_name,
    employment_status:e.employment_status,is_active:e.is_active,eligible:eligible(e),buckets,available_days:Math.max(0,usable-reserved),book_days:usable,reserved_days:reserved,
    used_days:buckets.filter(b=>b.balance_year===year).reduce((n,b)=>n+b.consumed_days,0)};
  });
  for(const b of balances)b.can_manage_form_link=await manageLink(byId.get(b.employee_id));
  // Pengajuan sendiri yang belum lewat selalu ikut, walau tanggalnya di tahun berikutnya: HP tidak punya
  // pilihan tahun, dan alasan penolakan serta tombol pembatalan ada di baris ini.
  const rows=visibleIds.length?await q(`SELECT to_jsonb(r)||jsonb_build_object('dates',
     (SELECT jsonb_agg(work_date::text ORDER BY work_date) FROM leave_request_days WHERE request_id=r.id)) row
    FROM leave_requests r WHERE employee_id=ANY($1::text[])
    AND (first_date<=$3::date AND last_date>=$2::date OR status IN ('PENDING','CANCELLATION_PENDING')
     OR employee_id=$4 AND last_date>=$5::date) ORDER BY created_at DESC`,visibleIds,year+'-01-01',year+'-12-31',user.employee_id,day):[];
  const allSteps=await stepRows(rows.map(x=>x.row.id));
  const requests=rows.map(({row:r})=>{
   const e=byId.get(r.employee_id);
   const history=allSteps.filter(s=>s.request_id===r.id),p=progress(r,history);
   return {...r,employee_name:e.full_name,employee_no:e.employee_no,unit_id:e.org_unit_id,unit_name:e.unit_name,
    approver_name:byId.get(r.approver_employee_id)?.full_name||'Atasan',can_decide:canDecide(r,history),current_step:p.current?.step_no||null,total_steps:p.total,
    approval_steps:(history.length?history:p.steps).map(s=>({...s,approver_name:byId.get(s.approver_employee_id)?.full_name||'Atasan'})),
    can_cancel:r.employee_id===user.employee_id&&['PENDING','APPROVED'].includes(r.status)&&r.dates.every(d=>d>=day),
    supervisor_changed:['PENDING','CANCELLATION_PENDING'].includes(r.status)&&!p.valid};
  });
  const calendarIds=employees.filter(calendarAllowed).map(e=>e.id);
  const calendar=calendarIds.length?await q(`SELECT d.employee_id,d.work_date::text date FROM leave_request_days d JOIN leave_requests r ON r.id=d.request_id
    WHERE d.employee_id=ANY($1::text[]) AND d.state='APPROVED' AND r.status IN ('APPROVED','CANCELLATION_PENDING')
    AND d.work_date BETWEEN $2::date AND $3::date ORDER BY d.work_date`,calendarIds,year+'-01-01',year+'-12-31'):[];
  for(const r of requests)r.conflicts=calendar.filter(c=>c.employee_id!==r.employee_id&&byId.get(c.employee_id)?.org_unit_id===r.unit_id&&r.dates.includes(c.date))
    .map(c=>({date:c.date,name:byId.get(c.employee_id).full_name}));
  let boss=null,myRoute=[],requestBlockReason=null;try{if(me&&eligible(me)){myRoute=readyRouteFor(me);boss=myRoute[0];}}catch(error){requestBlockReason=error.message;}
  return {today:day,year,me:me?{id:me.id,name:me.full_name,eligible:eligible(me),employment_status:me.employment_status}:null,
   approver:boss,approvers:myRoute,request_block_reason:requestBlockReason,balances,requests,leave_types:LEAVE_TYPES,
   calendar:calendar.map(r=>({...r,name:byId.get(r.employee_id)?.full_name,unit_name:byId.get(r.employee_id)?.unit_name})),
   capabilities:{can_request:eligible(me)&&Boolean(boss),can_export:controlEligible&&await has(db,user,'hr.leaves.export'),can_manage_shared_form:manageShared,can_manage_form_links:controlEligible&&await has(db,user,'hr.leaves.manage'),can_manage_reports:visibleEmployees.some(e=>e.id!==user.employee_id&&reportAccess.get(e.id))},
   rules:{annual_credit:12,next_credit_year:Math.max(2027,Number(day.slice(0,4))+1),prior_year_valid_through:'31 Maret',approval:'Atasan langsung → atasan satu tingkat di atasnya; berhenti di Pimpinan'}};
 }
 if(method==='GET'&&id==='history'){
  const employeeId=url.searchParams.get('employee_id')||user.employee_id;
  assert(privateAllowed(byId.get(employeeId)),'Akses riwayat saldo ditolak.',403);
  return {employee_name:byId.get(employeeId).full_name,items:await q(`SELECT event_type,balance_year,delta_days,before_days,after_days,effective_date::text effective_date,created_at::text created_at
    FROM leave_balance_events WHERE employee_id=$1 ORDER BY created_at DESC,id DESC LIMIT 500`,employeeId)};
 }
 if(method==='POST'&&id==='export-audit'){
  assert(controlEligible&&await has(db,user,'hr.leaves.export'),'Akses ekspor ditolak.',403);
  const employeeIds=body.employee_ids;
  assert(Array.isArray(employeeIds)&&employeeIds.length<=1000,'Daftar ekspor tidak valid.');
  for(const employeeId of employeeIds){const e=byId.get(employeeId);assert(e&&await can(db,user,'hr.leaves.export',{employee_id:e.id,org_unit_id:e.org_unit_id})&&privateAllowed(e),'Cakupan ekspor ditolak.',403);}
  await audit(db,user,'EXPORT','leave_requests','report',{employee_count:employeeIds.length,kind:body.kind||'balances'});return {ok:true};
 }
 assert(method==='POST','Alamat cuti tidak ditemukan.',404);
 await locked();
 if(id==='preview')return plan(body.dates,body.leave_type);
 if(!id){
  assert(uuid.test(body.client_key||''),'Kunci pengiriman tidak valid.');
  const reason=clean(body.reason,'Alasan cuti');
  const type=getLeaveType(body.leave_type);assert(type,'Jenis cuti tidak valid.');
  // Preserve hashes for existing annual retries; special types are part of the identity.
  const canonical=JSON.stringify({dates:Array.isArray(body.dates)?[...body.dates].sort():body.dates,reason,...(type.deducts_balance?{}:{leave_type:type.code})});
  const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical)))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const prior=(await (deviceSubmission?one("SELECT to_jsonb(r) row FROM leave_requests r WHERE submission_source='DEVICE' AND employee_id=$1 AND client_key=$2",me?.id,body.client_key):formLink?.shared?one('SELECT to_jsonb(r) row FROM leave_requests r WHERE source_shared_form_link_id=$1 AND employee_id=$2 AND client_key=$3',formLink.id,me?.id,body.client_key):one(formLink?'SELECT to_jsonb(r) row FROM leave_requests r WHERE source_form_link_id=$1 AND client_key=$2':'SELECT to_jsonb(r) row FROM leave_requests r WHERE created_by=$1 AND client_key=$2',formLink?.id||user.id,body.client_key)))?.row;
  if(prior){assert(prior.payload_hash===hash,'Kunci pengiriman sudah dipakai untuk isi berbeda.',409);return {id:prior.id,status:prior.status,duplicate:true};}
   assert(eligible(me),'Status pegawai tidak memenuhi syarat pengajuan cuti.',403);
   // Same lock as attendance-form/request-permit; prevents concurrent submissions from both reserving the date.
   await q("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",`portal.permit:${me.id}`);
  const planned=await plan(body.dates,type.code),requestId=crypto.randomUUID(),now=stamp();
  // Kolom HP hanya disebut untuk pengajuan dari HP; pengajuan portal dan formulir tidak bergantung pada migrasinya.
  const device=deviceSubmission?{column:',source_attendance_device_id',value:',$16',args:[deviceSubmission.deviceId]}:{column:'',value:'',args:[]};
  await q(`INSERT INTO leave_requests(id,employee_id,approver_employee_id,first_date,last_date,day_count,reason,client_key,payload_hash,created_by,created_at,updated_at,submission_source,source_form_link_id,source_shared_form_link_id,leave_type${device.column})
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15${device.value})`,requestId,me.id,planned.approver.id,planned.dates[0],planned.dates.at(-1),planned.dates.length,reason,body.client_key,hash,user.id,now,deviceSubmission?'DEVICE':formLink?'FORM':'PORTAL',formLink&&!formLink.shared?formLink.id:null,formLink?.shared?formLink.id:null,type.code,...device.args);
  for(const a of planned.allocations)await q("INSERT INTO leave_request_days(request_id,employee_id,work_date,balance_year,state,leave_type) VALUES($1,$2,$3,$4,'PENDING',$5)",requestId,me.id,a.date,a.balance_year,type.code);
  await createSteps(requestId,1,'APPROVAL',planned.approvers);
  await audit(db,user,'LEAVE_SUBMITTED','leave_requests',requestId,{days:planned.dates.length,leave_type:type.code,approver_employee_id:planned.approver.id,conflict_days:planned.conflicts.length,submission_source:deviceSubmission?'DEVICE':formLink?'FORM':'PORTAL',source_attendance_device_id:deviceSubmission?.deviceId||null,employee_id:me.id,source_form_link_id:formLink&&!formLink.shared?formLink.id:null,source_shared_form_link_id:formLink?.shared?formLink.id:null});
  return {id:requestId,status:'PENDING',conflicts:planned.conflicts};
 }
 const r=await request(id),dates=await requestDays(id);
 assert(Number.isInteger(body.row_version)&&body.row_version===r.row_version,'Pengajuan sudah berubah. Muat ulang.',409);
 assert(dates.length===r.day_count,'Rincian hari tidak konsisten. Hubungi SDM.',409);
 const type=getLeaveType(r.leave_type);
 assert(type&&dates.every(d=>type.deducts_balance?d.balance_year!==null:d.balance_year===null),'Alokasi jenis cuti tidak konsisten. Hubungi SDM.',409);
 const setStatus=async(status,note,decided=false)=>{
  await q(`UPDATE leave_requests SET status=$1,decision_note=$2,updated_at=$3,row_version=row_version+1,
    decided_by=CASE WHEN $4 THEN $5::uuid ELSE decided_by END,decided_at=CASE WHEN $4 THEN $3 ELSE decided_at END WHERE id=$6`,status,note||null,stamp(),decided,user.id,r.id);
  return {id:r.id,status};
 };
 if(action==='cancel'){
  assert(r.employee_id===user.employee_id,'Hanya pemohon dapat meminta pembatalan.',403);
  assert(['PENDING','APPROVED'].includes(r.status)&&dates.every(d=>d.work_date>=day),'Pengajuan ini tidak dapat dibatalkan melalui proses ini.',409);
  const note=clean(body.note,'Alasan pembatalan'),status=r.status==='PENDING'?'CANCELLED':'CANCELLATION_PENDING';
  if(status==='CANCELLED')await q("UPDATE leave_request_days SET state='RELEASED' WHERE request_id=$1",r.id);
  if(status==='CANCELLED')await q("UPDATE leave_approval_steps SET state='CANCELLED' WHERE request_id=$1 AND state IN ('PENDING','WAITING')",r.id);
  else{
   const route=readyRouteFor(byId.get(r.employee_id)),cycle=r.approval_cycle+1;await createSteps(r.id,cycle,'CANCELLATION',route);
   await q('UPDATE leave_requests SET approval_cycle=$1,approver_employee_id=$2 WHERE id=$3',cycle,route[0].id,r.id);
  }
  await q('UPDATE leave_requests SET cancellation_reason=$1 WHERE id=$2',note,r.id);
  await setStatus(status,null);await audit(db,user,'LEAVE_CANCELLATION_REQUESTED','leave_requests',r.id,{status,...(deviceSubmission?{submission_source:'DEVICE',source_attendance_device_id:deviceSubmission.deviceId,employee_id:r.employee_id}:{})},note);
  return {id:r.id,status};
 }
 const history=await stepRows([r.id]),approval=progress(r,history);
 assert(action==='decision'&&canDecide(r,history),'Hanya pejabat pada tahap persetujuan yang sedang aktif dapat memutuskan.',403);
 if(approval.legacy)await createSteps(r.id,r.approval_cycle,r.status==='CANCELLATION_PENDING'?'CANCELLATION':'APPROVAL',approval.route);
 const decideStep=async(state,note)=>q('UPDATE leave_approval_steps SET state=$1,decided_by=$2,decided_at=now(),note=$3,verified_work_dates=$4,verified_identity=$5 WHERE request_id=$6 AND cycle_no=$7 AND step_no=$8',state,user.id,note,body.verified_work_dates===true,body.verified_identity===true,r.id,r.approval_cycle,approval.current.step_no);
 const decision=body.decision,note=body.note?clean(body.note,'Catatan keputusan'):null,cancellation=r.status==='CANCELLATION_PENDING';
 assert((r.status==='PENDING'&&['approve','reject'].includes(decision))||(cancellation&&['approve-cancel','reject-cancel'].includes(decision)),'Keputusan tidak sesuai status pengajuan.',409);
 if(decision==='reject'||decision==='reject-cancel'){
  assert(note,'Alasan penolakan wajib diisi.');
  if(decision==='reject')await q("UPDATE leave_request_days SET state='RELEASED' WHERE request_id=$1",r.id);
  await decideStep('REJECTED',note);await q("UPDATE leave_approval_steps SET state='CANCELLED' WHERE request_id=$1 AND cycle_no=$2 AND state='WAITING'",r.id,r.approval_cycle);
  const result=await setStatus(cancellation?'APPROVED':'REJECTED',note,true);
  await audit(db,user,cancellation?'LEAVE_CANCELLATION_REJECTED':'LEAVE_REJECTED','leave_requests',r.id,{},note);return result;
 }
 assert(body.verified_work_dates===true,'Atasan wajib memverifikasi tanggal, ketentuan jenis cuti, atau pembatalan sebelum menyetujui.');
 assert(r.submission_source!=='FORM'||body.verified_identity===true,'Atasan wajib memverifikasi identitas pemohon dari formulir sebelum menyetujui.');
 assert(eligible(byId.get(r.employee_id)),'Status pegawai tidak lagi memenuhi syarat.',409);
 if(!cancellation){
  await q("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",`portal.permit:${r.employee_id}`);
  const pendingPermit=await pendingPermitOn(r.employee_id,dates.map(d=>d.work_date));
  assert(!pendingPermit,`Tanggal ${pendingPermit} memiliki pengajuan izin yang masih menunggu. Selesaikan izin terlebih dahulu atau tolak cuti ini.`,409);
  const izin=await izinOn(r.employee_id,dates.map(d=>d.work_date));
  assert(!izin,`Tanggal ${izin} sudah tercatat izin di Absensi. Cabut dulu keterangan izinnya di Absensi, atau tolak cuti ini.`,409);
 }
 if(cancellation)assert(dates.every(d=>d.work_date>=day),'Cuti sudah berlangsung. Pembatalan memerlukan rekonsiliasi SDM.',409);
  // A disabled future approver may not leave a request stranded at the next stage. Rejection stays allowed.
  assertReadyLeaveRoute(approval.steps.filter(s=>s.step_no>=approval.current.step_no).map(s=>({id:s.approver_employee_id})),activeApprovers,assert);
 const next=approval.steps.find(s=>s.step_no===approval.current.step_no+1);
 if(next){
  await decideStep('APPROVED',note);
  await q("UPDATE leave_approval_steps SET state='PENDING' WHERE request_id=$1 AND cycle_no=$2 AND step_no=$3",r.id,r.approval_cycle,next.step_no);
  await q('UPDATE leave_requests SET approver_employee_id=$1,updated_at=$2,row_version=row_version+1 WHERE id=$3',next.approver_employee_id,stamp(),r.id);
  await audit(db,user,'LEAVE_APPROVAL_STAGE_APPROVED','leave_requests',r.id,{cycle:r.approval_cycle,step:approval.current.step_no,next_approver_employee_id:next.approver_employee_id,purpose:cancellation?'CANCELLATION':'APPROVAL'},note||'');
  return {id:r.id,status:r.status,next_step:next.step_no};
 }
 const byYear=new Map();
 if(type.deducts_balance)for(const d of dates)byYear.set(d.balance_year,(byYear.get(d.balance_year)||0)+1);
 for(const [year,count] of byYear){
  const b=await one('SELECT *,expires_on::text expiry,effective_from::text start_day FROM leave_year_balances WHERE employee_id=$1 AND balance_year=$2 FOR UPDATE',r.employee_id,year);
  assert(b&&!b.closed_at&&b.expiry>day,'Saldo asal sudah kedaluwarsa; lakukan rekonsiliasi sebelum keputusan.',409);
  assert(dates.filter(d=>d.balance_year===year).every(d=>d.work_date>=b.start_day&&d.work_date<b.expiry),'Tanggal tidak sesuai masa berlaku saldo.',409);
  const delta=cancellation?count:-count;
  assert(cancellation?b.consumed_days>=count:b.remaining_days>=count,'Saldo berubah atau tidak mencukupi.',409);
  await q('UPDATE leave_year_balances SET remaining_days=remaining_days+$1,consumed_days=consumed_days-$1,updated_at=CURRENT_TIMESTAMP,row_version=row_version+1 WHERE employee_id=$2 AND balance_year=$3',delta,r.employee_id,year);
  await q(`INSERT INTO leave_balance_events(employee_id,balance_year,event_key,event_type,delta_days,before_days,after_days,source_batch_id,effective_date,details)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,r.employee_id,year,`${cancellation?'CANCEL':'APPROVE'}:${r.id}:${year}`,
    cancellation?'REVERSAL':'CONSUMPTION',delta,b.remaining_days,b.remaining_days+delta,b.source_batch_id,day,JSON.stringify({request_id:r.id,decided_by:user.id}));
 }
 await q('UPDATE leave_request_days SET state=$1 WHERE request_id=$2',cancellation?'RELEASED':'APPROVED',r.id);
 await decideStep('APPROVED',note);
 const result=await setStatus(cancellation?'CANCELLED':'APPROVED',note,true);
 await audit(db,user,cancellation?'LEAVE_CANCELLATION_APPROVED':'LEAVE_APPROVED','leave_requests',r.id,{days:r.day_count,work_dates_verified:true,identity_verified:r.submission_source==='FORM'},note||'');
 return result;
}
