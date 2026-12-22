// Use actual dated primary placements. No role grants or guessed substitute approvers.
export function leaveApprovalRoute(employee,byId,assert){
 const bossOf=e=>{
  const boss=byId.get(e?.supervisor_employee_id);
  assert(e&&!e.placement_ambiguous&&boss?.is_active===1&&!boss.placement_ambiguous&&boss.id!==e.id,'Data jenjang atasan belum lengkap atau tidak tunggal. Hubungi pengelola Kontrol Cuti.');
  return boss;
 };
 const first=bossOf(employee),head=/^Kepala Bidang\b/i.test(employee.position_name||''),leader=/^Kepala Badan\b|^Pimpinan\b/i.test(first.position_name||'');
 if(head)assert(leader,'Atasan kepala bidang harus Pimpinan/Kepala Badan. Periksa master penempatan.');
 const route=head||leader?[first]:[first,bossOf(first)];
 assert(new Set([employee.id,...route.map(e=>e.id)]).size===route.length+1,'Struktur atasan berulang. Periksa master penempatan.');
 return route.map(e=>({id:e.id,name:e.full_name}));
}

// Accounts and dated structure are independent: keep structural approval paths available
// for rejecting/cancelling existing requests, but never start or advance to unavailable approvers.
export async function activeLeaveApproverIds(db){
 const rows=await db.query("SELECT DISTINCT employee_id FROM public.app_users WHERE status='ACTIVE' AND employee_id IS NOT NULL",[]);
 return new Set(rows.map(r=>r.employee_id));
}
export function assertReadyLeaveRoute(route,activeAccounts,assert){
 const unavailable=route.filter(a=>!activeAccounts.has(a.id));
 assert(!unavailable.length,'Akun portal atasan pada jenjang persetujuan belum aktif. Hubungi SDM untuk memeriksa akun atasan.',409);
 return route;
}
