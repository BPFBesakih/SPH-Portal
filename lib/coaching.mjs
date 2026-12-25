import {all,one,get,insert,update,tx,audit,assert,text,date,instant,integer,enumValue,now} from './db.mjs';
import {can,has,coachingAllowed,employeeContext} from './auth.mjs';
import {linkedFiles} from './files.mjs';

// Isian coaching menurut Peraturan Badan Pengelola No. 15 Tahun 2026. Aturan yang sama dipakai
// formulir tautan (coaching-links.mjs) dan portal. Label pilihan ada di public/coaching-fields.js.
export const coachingFormVersion=2;
export const coachingSessionTypes=['BERKALA','INSIDENTAL'];
export const coachingBasisCodes=['EVALUASI_KINERJA','OBSERVASI_LAPANGAN','MASUKAN_PELANGGAN','KEBUTUHAN_KOMPETENSI','LAINNYA'];
const outdatedCoachingForm='Formulir coaching sudah diperbarui. Muat ulang halaman ini, lalu isi kembali.';

export function coachingSessionFields(b,held){
  // Halaman yang terbuka sejak sebelum pembaruan tidak mengirim jenis sesi sama sekali.
  assert(b.session_type!==undefined,outdatedCoachingForm);
  assert(coachingSessionTypes.includes(b.session_type),'Pilih jenis sesi coaching.');
  const chosen=b.coaching_basis;
  assert(Array.isArray(chosen)&&chosen.length>0&&chosen.every(code=>coachingBasisCodes.includes(code))&&new Set(chosen).size===chosen.length,'Pilih minimal satu dasar coaching.');
  const monitoring=date(b.next_monitoring_on,'Tanggal monitoring berikutnya');
  assert(monitoring>=held,'Tanggal monitoring berikutnya harus pada atau setelah tanggal coaching.');
  return {session_type:b.session_type,
    coaching_basis:JSON.stringify(coachingBasisCodes.filter(code=>chosen.includes(code))),
    coaching_basis_other:chosen.includes('LAINNYA')?text(b.coaching_basis_other,'Dasar coaching lainnya',200):null,
    duration_minutes:integer(b.duration_minutes,'Durasi sesi (menit)',1,480),
    positive_notes:text(b.positive_notes,'Catatan hal positif',3000),next_monitoring_on:monitoring};
}
// Rencana perbaikan: target dan waktu diisi, PIC selalu pegawai yang di-coaching.
export function coachingPlanFields(b,held){
  assert(b.target_text!==undefined,outdatedCoachingForm);
  const due=date(b.due_on,'Tanggal penyelesaian');
  assert(due>=held,'Tanggal penyelesaian harus pada atau setelah tanggal coaching.');
  return {target_text:text(b.target_text,'Target perbaikan',3000),due_on:due};
}
const coachingWitaDay=value=>new Date(Date.parse(value)+8*3600000).toISOString().slice(0,10);
// Sesi sebelum pembaruan tidak punya isian ini; dasar coaching-nya menjadi daftar kosong.
const coachingView=row=>({...row,coaching_basis:row.coaching_basis?JSON.parse(row.coaching_basis):[]});
const coachingNote=value=>typeof value==='string'?value.trim().slice(0,10000)||null:null;

export async function coachingRoutes({db,user,p,method:m,body:b}){
  const id=p[1],action=p[2];
  if(m==='GET'&&!id){
    assert(has(db,user,'hr.coaching.read')||has(db,user,'hr.coaching.manage'),'Akses ditolak.',403);
    const sessions=all(db,`SELECT s.*,e.full_name employee_name,c.full_name coach_name,f.department,f.section,(SELECT count(*) FROM coaching_actions WHERE coaching_session_id=s.id AND status<>'DONE') open_actions FROM coaching_sessions s JOIN employees e ON e.id=s.employee_id JOIN employees c ON c.id=s.coach_employee_id LEFT JOIN coaching_form_submissions f ON f.coaching_session_id=s.id ORDER BY held_at DESC`).filter(s=>coachingAllowed(db,user,'read',s));
    // Tindak lanjut hanya disertakan pada sesi yang memang boleh dibaca pengguna ini.
    const actions=new Map(sessions.map(s=>[s.id,[]]));
    for(const row of all(db,'SELECT a.*,e.full_name responsible_name FROM coaching_actions a JOIN employees e ON e.id=a.responsible_employee_id ORDER BY a.created_at,a.id'))actions.get(row.coaching_session_id)?.push(row);
    return {form_version:coachingFormVersion,can_share_link:can(db,user,'hr.coaching.manage'),items:sessions.map(s=>({...coachingView(s),actions:actions.get(s.id)}))};
  }
  if(m==='POST'&&!id)return tx(db,()=>{
    const context=employeeContext(db,get(db,'employees',b.employee_id).id);get(db,'employees',b.coach_employee_id);
    const people={employee_id:b.employee_id,coach_employee_id:b.coach_employee_id,org_unit_id:context.org_unit_id};
    assert(people.org_unit_id,'Pegawai belum memiliki penempatan utama.');assert(people.employee_id!==people.coach_employee_id,'Pembimbing harus berbeda dari pegawai.');
    assert(coachingAllowed(db,user,'create',people),'Akses pencatatan coaching ditolak.',403);
    const held=instant(b.held_at),day=coachingWitaDay(held),fields=coachingSessionFields(b,day),plan=coachingPlanFields(b,day),agreement=text(b.agreement_notes,'Kesepakatan',3000);
    const row=insert(db,'coaching_sessions',{...people,held_at:held,topic:text(b.topic,'Topik'),constraints_notes:text(b.constraints_notes,'Kendala',10000),guidance_notes:text(b.guidance_notes,'Arahan',10000),agreement_notes:agreement,...fields,created_by:user.id});
    insert(db,'coaching_actions',{coaching_session_id:row.id,responsible_employee_id:row.employee_id,action_text:agreement,...plan,status:'OPEN',created_by:user.id});
    audit(db,user,'CREATE','coaching_sessions',row.id);return coachingView(row);
  });
  if(!id)return undefined;
  const session=get(db,'coaching_sessions',id);
  if(m==='GET'&&!action){
    assert(coachingAllowed(db,user,'read',session),'Akses coaching ditolak.',403);
    return {...coachingView(session),form_version:coachingFormVersion,employee_name:get(db,'employees',session.employee_id).full_name,coach_name:get(db,'employees',session.coach_employee_id).full_name,
      actions:all(db,'SELECT a.*,e.full_name responsible_name FROM coaching_actions a JOIN employees e ON e.id=a.responsible_employee_id WHERE coaching_session_id=? ORDER BY a.created_at',id),
      files:linkedFiles(db,'coaching',id),held_date_only:Boolean(one(db,'SELECT id FROM coaching_form_submissions WHERE coaching_session_id=?',id))};
  }
  if(m==='POST'&&action==='actions')return tx(db,()=>{
    assert(coachingAllowed(db,user,'update',session),'Akses ditolak.',403);
    const plan=coachingPlanFields(b,coachingWitaDay(session.held_at));
    const row=insert(db,'coaching_actions',{coaching_session_id:id,responsible_employee_id:session.employee_id,action_text:text(b.action_text,'Tindak lanjut',3000),...plan,status:'OPEN',created_by:user.id});
    audit(db,user,'ADD_ACTION','coaching_sessions',id);return row;
  });
  if(m==='PATCH'&&action==='actions')return tx(db,()=>{
    assert(coachingAllowed(db,user,'update',session),'Akses ditolak.',403);
    const current=get(db,'coaching_actions',p[3]);assert(current.coaching_session_id===id,'Tindak lanjut tidak sesuai.');
    const status=enumValue(b.status,['OPEN','IN_PROGRESS','DONE']);
    const row=update(db,'coaching_actions',current.id,b.row_version,{status,progress_notes:coachingNote(b.progress_notes),completion_notes:status==='DONE'?text(b.completion_notes,'Hasil penyelesaian',5000):null,completed_at:status==='DONE'?now():null});
    audit(db,user,'ACTION_UPDATED','coaching_actions',current.id,{status});return row;
  });
  return undefined;
}
