import {logbookSummary} from './logbook-read.mjs';
import {all,one,today,assert,date} from './db.mjs';
import {can,has,grants,employeeContext,postContext,reportContext,coachingAllowed,documentAllowed,trainingAllowed} from './auth.mjs';
import {employees} from './hr.mjs';
import {localDate} from './roster.mjs';
export function dashboard(db,user,module='hr',asOf=today()) {
  date(asOf);
  if(module==='hr') {
    assert(grants(db,user).some(g=>g.code.startsWith('hr.')),'Akses SDM ditolak.',403);
    const people=employees(db,asOf).filter(e=>can(db,user,'hr.employees.read',e)),active=people.filter(e=>e.is_active&&e.joined_on<=asOf&&(!e.ended_on||e.ended_on>=asOf));
    const units=all(db,'SELECT * FROM org_units WHERE is_active=1').map(u=>({...u,count:active.filter(e=>e.org_unit_id===u.id).length})).filter(u=>u.count);
    const training=all(db,"SELECT t.*,(SELECT count(*) FROM training_participants WHERE training_event_id=t.id) participant_count FROM training_events t WHERE status='PLANNED' ORDER BY starts_at").filter(t=>localDate(t.starts_at)>=asOf&&trainingAllowed(db,user,'read',t));
    const coaching=all(db,"SELECT s.*,e.full_name employee_name,c.full_name coach_name,(SELECT count(*) FROM coaching_actions WHERE coaching_session_id=s.id AND status<>'DONE') open_actions FROM coaching_sessions s JOIN employees e ON e.id=s.employee_id JOIN employees c ON c.id=s.coach_employee_id").filter(s=>coachingAllowed(db,user,'read',s));
    const docs=all(db,"SELECT d.*,v.version_label,v.effective_on,v.file_id FROM documents d JOIN document_versions v ON v.document_id=d.id AND v.state='ACTIVE' WHERE d.is_archived=0 ORDER BY v.activated_at DESC").filter(d=>documentAllowed(db,user,'read',d));
    return {as_of:asOf,total:people.length,active:active.length,inactive:people.length-active.length,units:units.sort((a,b)=>b.count-a.count),statuses:[...new Set(active.map(e=>e.employment_status))].map(s=>({name:s,count:active.filter(e=>e.employment_status===s).length})),training:training.slice(0,4),training_count:training.length,coaching:coaching.filter(s=>s.open_actions>0).slice(0,4),open_actions:coaching.reduce((sum,s)=>sum+s.open_actions,0),documents:docs.slice(0,4),document_count:docs.length,recent_employees:active.sort((a,b)=>b.joined_on.localeCompare(a.joined_on)).slice(0,5),can_coaching:has(db,user,'hr.coaching.read')||has(db,user,'hr.coaching.manage'),pending_import:can(db,user,'hr.employees.create')?one(db,"SELECT count(*) n FROM import_candidates WHERE status='PENDING'").n:0};
  }
  assert(grants(db,user).some(g=>g.code.startsWith('security.')),'Akses Keamanan ditolak.',403);
  const assignments=all(db,"SELECT a.* FROM roster_assignments a JOIN roster_revisions r ON r.id=a.roster_revision_id WHERE r.status='PUBLISHED' AND a.service_date=?",asOf).filter(a=>can(db,user,'security.roster.read',{...a,...postContext(db,a.post_id)}));
  const gaps=all(db,"SELECT g.*,p.name post_name,s.name shift_name FROM roster_gaps g JOIN roster_revisions r ON r.id=g.roster_revision_id JOIN security_posts p ON p.id=g.post_id JOIN shift_definitions s ON s.id=g.shift_id WHERE r.status='PUBLISHED' AND g.service_date=?",asOf).filter(g=>can(db,user,'security.roster.read',postContext(db,g.post_id)));
  const incidents=all(db,"SELECT i.*,p.name post_name FROM incidents i LEFT JOIN security_posts p ON p.id=i.post_id WHERE i.status<>'RESOLVED' ORDER BY occurred_at DESC").filter(i=>can(db,user,'security.incidents.read',reportContext(db,i)));
  const logbook=logbookSummary(db,user,asOf);
  return {as_of:asOf,scheduled:assignments.length,gaps,gap_count:gaps.reduce((s,g)=>s+g.required_count-g.assigned_count,0),open_incidents:incidents.length,incidents:incidents.slice(0,5),...logbook,assignments:assignments.map(a=>({...a,display:JSON.parse(a.display_snapshot)}))};
}
export function lookups(db,user,purpose='employees',sessionId) {
  const purposePerms={employees:['hr.employees.read','hr.employees.create','hr.employees.update'],organization:['hr.organization.read','hr.organization.manage'],documents:['hr.documents.manage','hr.documents.read'],training:['hr.training.manage','hr.training.participants'],coaching:['hr.coaching.manage','hr.coaching.create','hr.coaching.update'],roster:['security.roster.edit','security.roster.generate','security.config.manage','security.roster.read'],logbook:['security.logbook.create'],incidents:['security.incidents.create','security.incidents.update'],admin:['admin.users.manage','admin.roles.manage']};
  const perms=purposePerms[purpose];assert(perms&&perms.some(p=>has(db,user,p)),'Akses pilihan data ditolak.',403);
  const any=ctx=>perms.some(p=>can(db,user,p,ctx));
  const admin=purpose==='admin'&&any({});
  const session=purpose==='coaching'&&sessionId?one(db,'SELECT * FROM coaching_sessions WHERE id=?',sessionId):null;
  const participants=session&&coachingAllowed(db,user,'read',session)?[session.employee_id,session.coach_employee_id]:[];
  const posts=all(db,'SELECT * FROM security_posts WHERE is_active=1 ORDER BY name').filter(p=>admin||any({...p,post_id:p.id,employee_id:user.employee_id}));
  const units=all(db,'SELECT id,code,name,parent_id FROM org_units WHERE is_active=1 ORDER BY name').filter(u=>admin||any({org_unit_id:u.id})||posts.some(p=>p.org_unit_id===u.id)||(user.employee_id&&employeeContext(db,user.employee_id).org_unit_id===u.id));
  const people=employees(db).filter(e=>e.is_active&&(admin||any(e)||participants.includes(e.id)||(['roster','logbook','incidents'].includes(purpose)&&posts.some(p=>any({...postContext(db,p.id),employee_id:e.id})&&one(db,'SELECT id FROM employee_post_eligibility WHERE employee_id=? AND post_id=? AND (valid_to IS NULL OR valid_to>=?)',e.id,p.id,today())))));
  return {employees:people.map(e=>({id:e.id,full_name:e.full_name,employee_no:e.employee_no,org_unit_id:e.org_unit_id})),units,positions:all(db,'SELECT p.id,p.name,p.org_unit_id,u.name unit_name FROM positions p JOIN org_units u ON u.id=p.org_unit_id WHERE p.is_active=1 ORDER BY p.name').filter(p=>units.some(u=>u.id===p.org_unit_id)),posts:posts.map(p=>({id:p.id,name:p.name,org_unit_id:p.org_unit_id})),shifts:all(db,'SELECT * FROM shift_definitions WHERE is_active=1 ORDER BY start_time').filter(s=>units.some(u=>u.id===s.org_unit_id)),groups:all(db,'SELECT * FROM security_groups WHERE is_active=1 ORDER BY name').filter(g=>any({org_unit_id:g.org_unit_id})),rules:all(db,'SELECT * FROM scheduling_rule_versions WHERE is_active=1 ORDER BY version_no DESC').filter(r=>units.some(u=>u.id===r.org_unit_id)),patterns:all(db,'SELECT id,name,org_unit_id,cycle_length_days FROM roster_pattern_versions WHERE is_active=1').filter(p=>units.some(u=>u.id===p.org_unit_id))};
}
