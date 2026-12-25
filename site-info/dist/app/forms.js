import {openQuickReportSettings} from './quick-report-management.js';
import {openFieldReport} from './field-reports.js';
import {state,api,post,patch,refresh,permitted,uploadFile} from './api.js';
import {esc,icon,options,choices,field,formDialog,dialog,toast,localToday,localNow,toUTC,toWitaInput,formatDate,labels} from './ui.js';
import {openDetail,closeDetails} from './details.js';
import {employeePickerField,setupEmployeePicker} from './employee-picker.js';
import {trainingParticipantPickerField,setupTrainingParticipantPicker} from './training-participant-picker.js';
import {renderRolePermissionGroups} from './role-permissions.js';
import {coachingFormVersion,coachingUpdating,sessionTypes,coachingBasisField,setupCoachingBasis,setupCoachingDates} from './coaching-fields.js';
const nameOptions=(l,key,selected='',placeholder)=>options(l[key]||[],'id',key==='employees'?'full_name':'name',selected,placeholder);
const optional='optional';
const fileField=(required=true)=>field('Berkas (maksimal 10 MB)','file','file','',`accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx" ${required?'':'optional'}`);
async function lookups(purpose,sessionId){return api(`lookups?purpose=${purpose}${sessionId?`&session_id=${encodeURIComponent(sessionId)}`:''}`);}
async function saved(type,id,message='Data berhasil disimpan.'){toast(message);refresh();if(type&&id)await openDetail(type,id);}
const detail=()=>state.detail?.data;
const fieldTime=(label,name,value=localNow())=>field(`${label} (WITA)`,name,'datetime-local',value);
function accountGrantPayload(grants){return grants.map(g=>({role_id:g.role_id,scope_kind:g.scope_kind,units:g.units,posts:g.posts}));}
export async function handleFormAction(action,el) {
  const d=detail();
  if(action==='quick-report-settings'){await openQuickReportSettings();return true;}
  if(['new-employee','edit-employee','review-import'].includes(action)) {
    const l=await lookups('employees'),edit=action==='edit-employee',candidate=action==='review-import'?state.items.find(i=>i.id===el.dataset.id):null,e=edit?d:{};
    const fields=field('Nomor pegawai','employee_no','text',e.employee_no||'','maxlength="60"')+field('Nama lengkap','full_name','text',e.full_name||candidate?.full_name||'','maxlength="200"')+field('Status kepegawaian','employment_status','text',e.employment_status||'','placeholder="Sesuai status resmi pegawai" maxlength="80"')+field('Tanggal mulai kerja','joined_on','date',e.joined_on||'')+field('Telepon kerja','phone','tel',e.phone||'',optional)+field('Email kerja','email','email',e.email||'',optional)+(edit?field('Tanggal akhir (bila berlaku)','ended_on','date',e.ended_on||'',optional)+field('Pegawai aktif','is_active','checkbox',e.is_active):field('Posisi utama','position_id','select',options(l.positions.map(p=>({...p,label:`${p.name} — ${p.unit_name}`})),'id','label'))+field('Atasan (bila ada)','supervisor_employee_id','select',nameOptions(l,'employees'),optional));
    formDialog(edit?'Ubah profil pegawai':candidate?'Tinjau data pegawai':'Tambah pegawai',fields,async b=>{let row;if(edit)row=await patch(`employees/${d.id}`,{...b,row_version:d.row_version});else if(candidate)row=await post(`imports/${candidate.id}`,{...b,row_version:candidate.row_version});else row=await post('employees',b);await saved('employees',row.id);},{note:candidate?`Sumber: ${candidate.source_name}, ${candidate.source_cell}. Posisi sumber: ${candidate.position_name}.`:'Nomor pegawai dan tanggal mulai harus mengikuti catatan kepegawaian yang sudah diverifikasi.'});return true;
  }
  // Data pribadi pegawai (izin hr.employee_personal.manage). Seluruh isian opsional karena data
  // HRIS lama memang tidak lengkap; status kawin dan pendidikan sengaja teks bebas supaya nilai
  // di luar daftar HRIS tidak terhapus saat disimpan ulang.
  if(action==='edit-personal') {
    const p=d.personal||{};
    const fields=field('Tanggal lahir','birth_date','date',p.birth_date||'',optional)
      +field('Jenis kelamin','gender','select',options([{id:'L',name:'Laki-laki'},{id:'P',name:'Perempuan'}],'id','name',p.gender||'','—'),optional)
      +field('Status kawin','marital_status','text',p.marital_status||'',optional+' maxlength="30" placeholder="Menikah / Belum Kawin / Cerai Hidup / Cerai Mati"')
      +field('Pendidikan','education','text',p.education||'',optional+' maxlength="40" placeholder="SD / SMP / SMU / Diploma 1 / Sarjana (S1)"')
      +field('No. KTP','national_id','text',p.national_id||'',optional+' maxlength="16" inputmode="numeric" placeholder="16 digit"')
      +field('Alamat','address','textarea',p.address||'',optional+' maxlength="300"')
      +field('Kelurahan/Desa','village','text',p.village||'',optional+' maxlength="80"')
      +field('Kecamatan','district','text',p.district||'',optional+' maxlength="80"')
      +field('Kota/Kabupaten','city','text',p.city||'',optional+' maxlength="80"')
      +field('Provinsi','province','text',p.province||'',optional+' maxlength="80"')
      +field('Kode pajak (PTKP)','tax_code','text',p.tax_code||'',optional+' maxlength="5" placeholder="TK/0, K/1, K/2"')
      +field('BPJS Ketenagakerjaan','bpjs_employment','text',p.bpjs_employment||'',optional+' maxlength="20" inputmode="numeric"')
      +field('BPJS Kesehatan','bpjs_health','text',p.bpjs_health||'',optional+' maxlength="20" inputmode="numeric"')
      +field('Bank','bank_name','text',p.bank_name||'',optional+' maxlength="80"')
      +field('No. rekening','bank_account_no','text',p.bank_account_no||'',optional+' maxlength="40" inputmode="numeric"')
      +field('Catatan','notes','textarea',p.notes||'',optional+' maxlength="500"');
    formDialog('Ubah data pribadi',fields,async b=>{await api(`employees/${d.id}/personal`,{method:'PATCH',body:{...b,row_version:p.row_version}});await saved('employees',d.id);},{note:'Hanya Pengelola SDM dan Super Admin yang dapat membuka bagian ini. Setiap perubahan dicatat di audit sebagai nama kolom, tanpa isinya.'});
    return true;
  }
  if(action==='new-placement') {
    const l=await lookups('employees');formDialog('Catat penempatan baru',field('Posisi','position_id','select',options(l.positions.map(p=>({...p,label:`${p.name} — ${p.unit_name}`})),'id','label'))+field('Tanggal efektif','valid_from','date',localToday())+field('Atasan','supervisor_employee_id','select',nameOptions({...l,employees:l.employees.filter(e=>e.id!==d.id)},'employees'),optional),async b=>{await post(`employees/${d.id}/placements`,{...b,row_version:d.row_version});await saved('employees',d.id);},{note:'Penempatan utama sebelumnya ditutup pada hari sebelum tanggal efektif. Riwayat lama tetap disimpan.'});return true;
  }
  if(['new-unit','edit-unit','new-position','edit-position'].includes(action)) {
    const unit=action.includes('unit'),edit=action.startsWith('edit'),items=unit?state.items:state.positions,e=edit?items.find(r=>r.id===el.dataset.id):{};
    const fields=field('Kode','code','text',e.code||'')+field('Nama','name','text',e.name||'')+field(unit?'Unit induk':'Unit organisasi',unit?'parent_id':'org_unit_id','select',options(state.items.filter(u=>u.id!==e.id),'id','name',unit?e.parent_id:e.org_unit_id,unit?'Tanpa induk':'Pilih unit…'),unit?optional:'')+(edit?field('Aktif','is_active','checkbox',e.is_active):'');
    formDialog(unit?'Unit organisasi':'Posisi organisasi',fields,async b=>{edit?await patch(`${unit?'units':'positions'}/${e.id}`,{...b,row_version:e.row_version}):await post(unit?'units':'positions',b);await saved();});return true;
  }
  if(action==='new-contract'){formDialog('Tambah kontrak',field('Nomor kontrak','contract_no')+field('Tanggal mulai','starts_on','date')+field('Tanggal akhir','ends_on','date','',optional)+field('Catatan','notes','textarea','',optional)+fileField(false),async b=>{const file=b.file?.size?await uploadFile(b.file):null;await post(`employees/${d.id}/contracts`,{...b,file:undefined,file_id:file?.id||null});await saved('employees',d.id);});return true;}
  if(action==='attach-file') {const type=el.dataset.type;formDialog('Tambah lampiran',field('Judul / keterangan','title')+fileField(),async b=>{const f=await uploadFile(b.file);await post('attachments',{type,owner_id:d.id,file_id:f.id,title:b.title,category:'LAINNYA',caption:b.title});await saved(state.detail.type,d.id);});return true;}
  if(action==='new-document') {
    const l=await lookups('documents');
    const targets=`<fieldset class="document-targets full" hidden disabled aria-describedby="document-target-hint"><legend>Unit sasaran</legend><p id="document-target-hint" class="muted text-small">Centang satu atau beberapa unit yang menjadi sasaran dokumen.</p><div class="document-target-list">${l.units.map(unit=>`<label class="check-field document-target-option"><input type="checkbox" name="target_units[]" value="${esc(unit.id)}"><span>${esc(unit.name)}</span></label>`).join('')}</div><p class="muted text-small" data-target-count aria-live="polite">0 unit dipilih</p></fieldset>`;
    const el=formDialog('Tambah dokumen',field('Kode dokumen','document_code')+field('Judul','title')+field('Kategori','category','select',choices(['REGULATION','SOP','SOP_SECURITY','SERVICE_STANDARD']))+field('Unit pengelola','owner_org_unit_id','select',nameOptions(l,'units'))+field('Sasaran','audience_kind','select',options([{id:'ALL_UNITS',name:'Seluruh unit'},{id:'SELECTED_UNITS',name:'Unit tertentu'}],'id','name','ALL_UNITS'))+targets+field('Deskripsi','description','textarea','',optional),async b=>{
      const targetUnits=b.audience_kind==='SELECTED_UNITS'?b.target_units||[]:[];
      if(b.audience_kind==='SELECTED_UNITS'&&!targetUnits.length)throw new Error('Pilih minimal satu unit sasaran.');
      const {'target_units[]':unused,...values}=b;
      const row=await post('documents',{...values,target_units:targetUnits});await saved('documents',row.id);
    },{note:'Setelah dokumen dibuat, tambahkan versi berkas dan aktifkan ketika tanggal berlakunya tiba.'});
    const audience=el.querySelector('[name=audience_kind]'),group=el.querySelector('.document-targets');
    const updateTargets=()=>{const selected=audience.value==='SELECTED_UNITS',count=group.querySelectorAll('input:checked').length;group.hidden=!selected;group.disabled=!selected;group.querySelector('[data-target-count]').textContent=`${count} unit dipilih`;const error=el.querySelector('.form-error');if((!selected||count)&&error.textContent==='Pilih minimal satu unit sasaran.')error.textContent='';};
    audience.addEventListener('change',updateTargets);group.addEventListener('change',updateTargets);updateTargets();return true;
  }
  if(action==='delete-document') {
    formDialog('Hapus dokumen?',`<p class="full detail-prose">Hapus dokumen <strong>${esc(d.title)}</strong> (${esc(d.document_code)})? Dokumen akan hilang dari daftar Regulasi &amp; SOP serta SOP Keamanan. Seluruh versi dan berkasnya tidak lagi dapat diakses melalui dokumen ini.</p>`,async()=>{await api(`documents/${d.id}`,{method:'DELETE',body:{row_version:d.row_version}});closeDetails();state.detail=null;await saved(null,null,'Dokumen berhasil dihapus.');},{submit:'Hapus dokumen'});return true;
  }
  if(action==='new-document-version'){formDialog('Tambah versi dokumen',field('Nomor / label versi','version_label','text','','placeholder="Contoh: 1.0"')+field('Tanggal berlaku','effective_on','date',localToday())+field('Ringkasan perubahan','change_notes','textarea','',optional)+fileField(),async b=>{const f=await uploadFile(b.file);await post(`documents/${d.id}/versions`,{...b,file:undefined,file_id:f.id});await saved('documents',d.id);});return true;}
  if(action==='activate-version'){const v=d.versions.find(v=>v.id===el.dataset.id);formDialog('Aktifkan versi dokumen',`<p class="full muted text-small">Versi ${esc(v.version_label)} menjadi satu-satunya versi berlaku. Versi yang sebelumnya aktif akan diarsipkan.</p>`,async()=>{await post(`documents/${d.id}/activate`,{version_id:v.id,row_version:v.row_version});await saved('documents',d.id,'Versi dokumen sudah berlaku.');},{submit:'Aktifkan versi'});return true;}
  if(action==='new-training') {
    const l=await lookups('training');formDialog('Buat kegiatan atau pelatihan',field('Judul kegiatan atau pelatihan','title')+field('Topik','topic')+field('Unit penyelenggara','organizer_org_unit_id','select',nameOptions(l,'units'))+field('Nama penyelenggara','organizer_name','text','',optional)+fieldTime('Mulai','starts_at')+fieldTime('Selesai','ends_at')+field('Lokasi','location')+field('Deskripsi','description','textarea','',optional),async b=>{const t=await post('training',{...b,starts_at:toUTC(b.starts_at),ends_at:toUTC(b.ends_at)});await saved('training',t.id);});return true;
  }
  if(action==='edit-training'){
    if(!d?.can_upload_documentation)throw new Error('Anda tidak memiliki izin mengubah kegiatan ini.');
    formDialog('Ubah rincian kegiatan',field('Judul kegiatan atau pelatihan','title','text',d.title)+fieldTime('Mulai','starts_at',toWitaInput(d.starts_at))+fieldTime('Selesai','ends_at',toWitaInput(d.ends_at))+field('Lokasi','location','text',d.location||'',optional)+field('Deskripsi','description','textarea',d.description||'',optional),async b=>{
      await patch(`training/${d.id}/details`,{...b,starts_at:toUTC(b.starts_at),ends_at:toUTC(b.ends_at),row_version:d.row_version});
      await saved('training',d.id,'Rincian kegiatan berhasil diperbarui.');
    },{note:'Waktu kegiatan menggunakan WITA. Perubahan jadwal tercatat dalam riwayat aktivitas.'});return true;
  }
  if(action==='training-status'){formDialog('Ubah status kegiatan atau pelatihan',field('Status','status','select',choices(['PLANNED','COMPLETED','CANCELLED'],d.status)),async b=>{await patch(`training/${d.id}`,{...b,row_version:d.row_version});await saved('training',d.id);});return true;}
  if(action==='delete-training') {
    formDialog('Hapus kegiatan?',`<p class="full detail-prose">Hapus kegiatan <strong>${esc(d.title)}</strong> dari daftar? Kegiatan beserta peserta, materi, sertifikat, dan dokumentasinya tidak lagi dapat diakses melalui modul ini.</p>`,async()=>{await api(`training/${d.id}`,{method:'DELETE',body:{row_version:d.row_version}});closeDetails();state.detail=null;await saved(null,null,'Kegiatan berhasil dihapus.');},{submit:'Hapus kegiatan'});return true;
  }
  if(action==='new-documentation') {
    formDialog('Tambah dokumentasi',field('Foto kegiatan (JPG/PNG, maksimal 10 MB)','file','file','','accept=".jpg,.jpeg,.png"')+field('Keterangan foto','caption','text','',`${optional} maxlength="500"`),async b=>{if(!/\.(jpe?g|png)$/i.test(b.file?.name||''))throw new Error('Pilih foto JPG atau PNG.');const file=await uploadFile(b.file);await post(`training/${d.id}/documentation`,{file_id:file.id,caption:b.caption});await saved('training',d.id,'Foto dokumentasi berhasil ditambahkan.');});return true;
  }
  if(action==='documentation-photo') {
    const photo=d.documentation?.find(f=>f.id===el.dataset.id);if(!photo||!d.can_view_documentation)return true;
    dialog('Dokumentasi kegiatan',`<img class="image-expanded" src="/api/files/${encodeURIComponent(photo.id)}?inline=1" alt="${esc(photo.caption)}"><p class="detail-prose">${esc(photo.caption)}</p>`,{wide:true});return true;
  }
  if(action==='new-participant'){
    const l=await lookups('training'),registered=new Set(d.participants.map(p=>p.employee_id)),employees=l.employees.filter(e=>!registered.has(e.id));
    const el=formDialog('Tambah peserta',trainingParticipantPickerField(employees),async b=>{
      const employeeIds=b.employee_ids||[];if(!employeeIds.length)throw new Error('Pilih minimal satu peserta.');
      await post(`training/${d.id}/participants`,{employee_ids:employeeIds});await saved('training',d.id,`${employeeIds.length} peserta berhasil ditambahkan.`);
    },{submit:'Tambah peserta',note:'Anda dapat memilih beberapa peserta sekaligus. Pilihan tetap tersimpan saat mencari nama lain.'});
    setupTrainingParticipantPicker(el,employees);return true;
  }
  if(action==='attendance'){const participant=d.participants.find(p=>p.id===el.dataset.id);formDialog(`Kehadiran ${participant.full_name}`,field('Kehadiran','attendance_status','select',choices(['NOT_RECORDED','PRESENT','ABSENT'],participant.attendance_status))+field('Catatan','attendance_notes','textarea',participant.attendance_notes||'',optional),async b=>{await patch(`training/${d.id}/participants/${participant.id}`,{...b,row_version:participant.row_version});await saved('training',d.id);});return true;}
  if(action==='new-material') {
    const docs=permitted('hr.documents.read')?(await api('documents')).items:[];
    formDialog('Tambah materi',field('Judul materi','title')+field('Dokumen pusat (opsional)','document_id','select',options(docs),'optional')+field('Berkas (bila tidak memilih dokumen)','file','file','',`accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx" ${optional}`),async b=>{if(b.document_id){const doc=await api(`documents/${b.document_id}`),version=doc.versions.find(v=>v.state==='ACTIVE');if(!version)throw new Error('Dokumen belum memiliki versi berlaku.');await post(`training/${d.id}/materials`,{title:b.title,document_version_id:version.id});}else{const f=await uploadFile(b.file);await post(`training/${d.id}/materials`,{title:b.title,file_id:f.id});}await saved('training',d.id);},{note:'Pilih dokumen pusat atau unggah berkas. Materi dokumen menyimpan referensi ke versi yang berlaku saat ditambahkan.'});return true;
  }
  if(action==='new-certificate'){formDialog('Tambah sertifikat peserta',field('Peserta','training_participant_id','select',options(d.participants,'id','full_name'))+field('Nomor sertifikat','certificate_no','text','',optional)+field('Tanggal terbit','issued_on','date',localToday())+fileField(),async b=>{const f=await uploadFile(b.file);await post(`training/${d.id}/certificates`,{...b,file:undefined,file_id:f.id});await saved('training',d.id);});return true;}
  // Selama API lama masih aktif, isian baru akan hilang tanpa pesan; lebih baik ditahan dulu.
  if(['new-coaching','new-coaching-action'].includes(action)&&(action==='new-coaching'?state.coachingFormVersion:d.form_version)!==coachingFormVersion){toast(coachingUpdating,true);return true;}
  if(action==='new-coaching') {
    const l=await lookups('coaching'),fields=field('Pegawai yang dibimbing','employee_id','select',nameOptions(l,'employees'))+field('Pembimbing','coach_employee_id','select',nameOptions(l,'employees'))+fieldTime('Waktu sesi','held_at')+field('Durasi sesi (menit)','duration_minutes','number','','min="1" max="480" step="1" placeholder="Contoh: 60"')+field('Jenis sesi','session_type','select',options(sessionTypes))+field('Topik','topic')+coachingBasisField()
      +field('Kendala','constraints_notes','textarea')+field('Arahan pembimbing','guidance_notes','textarea')+field('Catatan hal positif','positive_notes','textarea','','maxlength="3000"')
      +field('Kesepakatan','agreement_notes','textarea','','maxlength="3000"')+field('Target perbaikan','target_text','textarea','','maxlength="3000" placeholder="Tuliskan hasil yang bisa diukur"')+field('Tanggal penyelesaian','due_on','date')+field('Tanggal monitoring berikutnya','next_monitoring_on','date');
    const el=formDialog('Catat sesi coaching',fields,async b=>{const {'coaching_basis[]':ignored,...values}=b;const s=await post('coaching',{...values,held_at:toUTC(b.held_at)});await saved('coaching',s.id);},{wide:true,note:'PIC rencana perbaikan otomatis pegawai yang dibimbing.'});
    setupCoachingBasis(el);setupCoachingDates(el,el.querySelector('[name=held_at]'));return true;
  }
  if(action==='new-coaching-action'){formDialog('Tambah tindak lanjut',field('Uraian tindakan','action_text','textarea','','maxlength="3000"')+field('Target perbaikan','target_text','textarea','','maxlength="3000" placeholder="Tuliskan hasil yang bisa diukur"')+field('Tanggal penyelesaian','due_on','date'),async b=>{await post(`coaching/${d.id}/actions`,b);await saved('coaching',d.id);},{note:`PIC: ${d.employee_name}, pegawai yang dibimbing.`});return true;}
  if(action==='coaching-progress'){const a=d.actions.find(a=>a.id===el.dataset.id);formDialog('Perbarui tindak lanjut',field('Status','status','select',choices(['OPEN','IN_PROGRESS','DONE'],a.status))+field('Catatan progres','progress_notes','textarea',a.progress_notes||'',optional)+field('Hasil penyelesaian (wajib bila selesai)','completion_notes','textarea',a.completion_notes||'',optional),async b=>{await patch(`coaching/${d.id}/actions/${a.id}`,{...b,row_version:a.row_version});await saved('coaching',d.id);});return true;}
  if(['new-logbook','new-incident','incident-from-log'].includes(action)){openFieldReport(action!=='new-logbook',action==='incident-from-log'?d:null);return true;}
  if(action==='edit-logbook'){formDialog('Ubah catatan kegiatan',field('Uraian kegiatan','activity_notes','textarea',d.activity_notes)+(d.latitude==null?field('Temuan historis','findings','textarea',d.findings||'',optional):''),async b=>{await patch(`logbook/${d.id}`,{...b,row_version:d.row_version});await saved('logbook',d.id);});return true;}
  if(action==='incident-update'){const l=await lookups('incidents');const statuses=d.status==='RECORDED'?['RECORDED','IN_PROGRESS']:d.status==='IN_PROGRESS'?['IN_PROGRESS','RESOLVED']:permitted('security.incidents.reopen')?['RESOLVED','IN_PROGRESS']:['RESOLVED'];formDialog('Catat perkembangan kejadian',field('Status berikutnya','status','select',choices(statuses,d.status))+field('Penanggung jawab','responsible_employee_id','select',nameOptions(l,'employees',d.responsible_employee_id),optional)+field('Catatan / alasan / hasil penyelesaian','notes','textarea'),async b=>{await post(`incidents/${d.id}/updates`,{...b,row_version:d.row_version});await saved('incidents',d.id);},{note:'Perubahan tersimpan di riwayat. Penyelesaian dan pembukaan kembali wajib disertai catatan.'});return true;}
  if(action==='new-period'){const l=await lookups('roster');formDialog('Buat periode jadwal',field('Nama periode','name','text','','placeholder="Contoh: Penjagaan November 2026"')+field('Unit pemilik','org_unit_id','select',nameOptions(l,'units'))+field('Tanggal mulai','starts_on','date')+field('Tanggal akhir','ends_on','date')+field('Cakupan pos','post_ids','select',nameOptions(l,'posts'),'multiple'),async b=>{const period=await post('periods',b);state.periodId=period.id;state.revisionId=null;await saved();},{note:'Periode maksimal 93 hari. Satu pos tidak boleh berada dalam dua periode yang bertumpang tindih.'});return true;}
  if(action==='new-revision'){const l=await lookups('roster'),period=state.periods.find(p=>p.id===state.periodId),active=period.revisions.find(r=>r.status==='PUBLISHED');formDialog('Buat draf revisi',field('Versi aturan kerja','rules_version_id','select',options(l.rules.filter(r=>r.org_unit_id===period.org_unit_id).map(r=>({...r,label:`Versi ${r.version_no} · jeda ${r.min_rest_minutes} menit`})),'id','label'))+field('Kunci urutan penyusunan','seed','text','0'),async b=>{const row=await post(`periods/${period.id}/revisions`,{...b,based_on_revision_id:active?.id||null});state.revisionId=row.id;await saved();},{note:'Draf menyalin jadwal terbit sebelumnya. Seluruh cakupan periode dipertahankan dan aturan harus sudah dikonfigurasi.'});return true;}
  if(action==='generate'){const r=state.revision;formDialog('Susun jadwal otomatis',field('Mulai rentang yang disusun ulang','starts_on','date',r.period.starts_on)+field('Akhir rentang yang disusun ulang','ends_on','date',r.period.ends_on),async b=>{await post(`revisions/${r.id}/generate`,{...b,row_version:r.row_version});await saved(null,null,'Draf selesai disusun. Periksa konflik dan kekurangan sebelum menerbitkan.');},{note:'Penugasan terkunci dan penugasan di luar rentang tetap dipertahankan. Rotasi setelah penyesuaian tetap mengikuti anchor asli.'});return true;}
  if(action==='manual-assignment'){const l=await lookups('roster'),r=state.revision;formDialog('Tambah penugasan manual',field('Petugas','employee_id','select',nameOptions(l,'employees'))+field('Pos','post_id','select',nameOptions(l,'posts'))+field('Shift','shift_id','select',nameOptions(l,'shifts'))+field('Tanggal tugas','service_date','date',r.period.starts_on)+field('Kunci penugasan','is_locked','checkbox',false)+field('Alasan perubahan','reason','textarea'),async b=>{await post(`revisions/${r.id}/assign`,{...b,row_version:r.row_version});await saved();});return true;}
  if(['lock-assignment','remove-assignment','acknowledge-gaps','publish-roster'].includes(action)){const r=state.revision,a=r.assignments.find(a=>a.id===el.dataset.id);const endpoint=action==='lock-assignment'?'lock':action==='remove-assignment'?'remove':action==='acknowledge-gaps'?'acknowledge':'publish';formDialog(action==='publish-roster'?'Terbitkan jadwal':action==='acknowledge-gaps'?'Akui kekurangan penjagaan':action==='remove-assignment'?'Hapus penugasan':a.is_locked?'Buka kunci penugasan':'Kunci penugasan',action==='publish-roster'?'<p class="full muted text-small">Jadwal akan terlihat oleh petugas. Sistem memeriksa kembali seluruh penugasan dan revisi periode lain pada transaksi publikasi.</p>':field('Alasan','reason','textarea'),async b=>{await post(`revisions/${r.id}/${endpoint}`,{...b,row_version:r.row_version,assignment_id:a?.id,is_locked:a?!a.is_locked:undefined});await saved(null,null,endpoint==='publish'?'Jadwal berhasil diterbitkan.':'Draf diperbarui.');},{submit:action==='publish-roster'?'Terbitkan':'Simpan'});return true;}
  if(action==='validate-roster'){await post(`revisions/${state.revision.id}/validate`,{row_version:state.revision.row_version});await saved(null,null,'Validasi selesai. Periksa hasil di draf.');return true;}
  if(['new-config','edit-config'].includes(action)){await configForm(action==='edit-config'?state.items.find(r=>r.id===el.dataset.id):null);return true;}
  if(action==='new-account'){const l=await lookups('admin');const el=formDialog('Buat akun pengguna',field('Username','username','text','','autocomplete="off" maxlength="64"')+field('Password sementara (minimal 6 karakter)','password','password','','autocomplete="new-password" minlength="6" maxlength="128"')+employeePickerField(),async b=>{const row=await post('users',b);await saved('users',row.id);},{note:'Berikan role setelah akun dibuat. Pengguna wajib mengganti password pada login awal.'});setupEmployeePicker(el,l.employees);return true;}
  if(action==='toggle-account'){formDialog(d.status==='ACTIVE'?'Nonaktifkan akun':'Aktifkan akun','<p class="full muted text-small">Perubahan berlaku pada permintaan berikutnya. Administrator terakhir yang aktif tetap dilindungi.</p>',async()=>{await patch(`users/${d.id}`,{row_version:d.row_version,status:d.status==='ACTIVE'?'INACTIVE':'ACTIVE'});await saved('users',d.id);});return true;}
  if(action==='reset-account'){formDialog('Buat kredensial pemulihan','<p class="full muted text-small">Verifikasi identitas pemohon sesuai prosedur internal. Seluruh sesi lamanya akan dicabut. Kredensial sekali pakai berlaku 30 menit.</p>',async()=>{const result=await post(`users/${d.id}/reset`,{});dialog('Kredensial pemulihan',`<p class="detail-prose">Sampaikan melalui saluran internal yang telah disepakati. Kredensial ini hanya ditampilkan sekali.</p><div class="detail-item monospace">${esc(result.token)}</div><p class="form-note">Pengguna memilih “Pulihkan password” pada halaman masuk. Berlaku 30 menit.</p>`);toast('Sesi lama sudah dicabut.');});return true;}
  if(action==='new-grant'){
    const l=await lookups('admin'),roles=(await api('roles')).items;
    const modal=formDialog('Berikan role & cakupan',field('Role','role_id','select',options(roles))+field('Cakupan','scope_kind','select',choices(['SELF','ASSIGNED_UNITS','ALL'],'SELF'))+field('Unit (untuk cakupan unit)','units','select',nameOptions(l,'units'),`multiple ${optional}`)+field('Sertakan unit turunan','include_descendants','checkbox',false),async b=>{
      const selected=roles.find(r=>r.id===b.role_id);
      if(selected?.code.startsWith('BISNIS_')&&b.scope_kind!=='ALL')throw new Error('Role Bidang Bisnis memerlukan cakupan Seluruh organisasi (ALL).');
      const existing=accountGrantPayload(d.grants);
      existing.push({role_id:b.role_id,scope_kind:b.scope_kind,units:(b.units||[]).map(id=>({org_unit_id:id,include_descendants:b.include_descendants})),posts:[]});
      await post(`users/${d.id}/grants`,{row_version:d.row_version,grants:existing});await saved('users',d.id);
    },{note:'Role Bidang Bisnis menggunakan cakupan ALL agar izin katalog, stok, penjualan dan laporan dapat digunakan. Cakupan role lain tetap mengikuti kebutuhan unit atau pos.'});
    const roleSelect=modal.querySelector('[name=role_id]'),scopeSelect=modal.querySelector('[name=scope_kind]');
    const applyBusinessScope=()=>{if(roles.find(r=>r.id===roleSelect.value)?.code.startsWith('BISNIS_'))scopeSelect.value='ALL';};
    roleSelect.addEventListener('change',applyBusinessScope);applyBusinessScope();return true;
  }
  if(action==='remove-grant'){formDialog('Cabut pemberian role','<p class="full muted text-small">Izin dari pemberian role ini akan dicabut pada permintaan berikutnya.</p>',async()=>{await post(`users/${d.id}/grants`,{row_version:d.row_version,grants:accountGrantPayload(d.grants.filter(g=>g.id!==el.dataset.id))});await saved('users',d.id);});return true;}
  if(['new-role','edit-role'].includes(action)){await roleForm(action==='edit-role'?state.items.find(r=>r.id===el.dataset.id):null);return true;}
  if(action==='change-policy'){formDialog('Kebijakan publikasi dengan kekurangan',field('Izinkan publikasi dengan pengakuan kekurangan','allow_gap_publication','checkbox',state.settings.allow_gap_publication==='true')+field('Dasar keputusan operasional','reason','textarea'),async b=>{await patch('settings',b);await saved();},{note:'Setiap kekurangan tetap memerlukan pengakuan penerbit berizin dan alasan. Semua pelanggaran penugasan selalu memblokir publikasi.'});return true;}
  return false;
}
async function roleForm(role){
  const permissions=state.allPermissions||(await api('roles')).permissions;
  const module=role?.code.startsWith('BISNIS_')?'merchandise':state.module;
  const groups=renderRolePermissionGroups(permissions,role?.permissions||[],permitted('admin.roles.manage'),module);
  if(role&&!permitted('admin.roles.manage')){dialog(role.name,`<p class="form-note">Akun Anda memiliki akses untuk melihat izin role.</p>${groups}`,{wide:true});return;}
  formDialog(role?'Ubah role':'Buat role',field('Kode','code','text',role?.code||'',role?.is_system?'readonly':'')+field('Nama role','name','text',role?.name||'','maxlength="120"')+field('Deskripsi','description','textarea',role?.description||'',optional)+(role?field('Role aktif','is_active','checkbox',role.is_active):'')+`<div class="full">${groups}</div>`,async b=>{
    const knownCodes=new Set(permissions.map(p=>p.code));
    if(role?.permissions.some(code=>!knownCodes.has(code)))throw new Error('Daftar izin di server tidak lengkap. Muat ulang halaman sebelum menyimpan role.');
    role?await patch(`roles/${role.id}`,{...b,row_version:role.row_version,permissions:b.permissions||[]}):await post('roles',{...b,permissions:b.permissions||[]});
    state.me=await api('auth/me');state.permissions=state.me.permissions;await saved();
  },{wide:true});
}
async function configForm(old){const key=state.configKey,l=await lookups('roster'),v=old||{};let fields='';
  const unit=()=>field('Unit organisasi','org_unit_id','select',nameOptions(l,'units',v.org_unit_id));
  const employee=()=>field('Petugas','employee_id','select',nameOptions(l,'employees',v.employee_id));
  const postField=()=>field('Wilayah / pos','post_id','select',nameOptions(l,'posts',v.post_id));
  const shift=()=>field('Shift','shift_id','select',nameOptions(l,'shifts',v.shift_id));
  const range=()=>field('Berlaku mulai','valid_from','date',v.valid_from||localToday())+field('Berlaku sampai','valid_to','date',v.valid_to||'',optional);
  if(['groups','posts','shifts','rules','patterns'].includes(key))fields+=unit();
  if(['groups','posts','shifts'].includes(key))fields+=field('Kode','code','text',v.code||'')+field('Nama','name','text',v.name||'');
  if(key==='posts')fields+=field('Kelompok pengelola','home_group_id','select',nameOptions(l,'groups',v.home_group_id),optional)+field('Keterangan lokasi','location_notes','textarea',v.location_notes||'',optional);
  if(key==='shifts')fields+=field('Jam mulai','start_time','time',v.start_time||'')+field('Jam selesai','end_time','time',v.end_time||'')+field('Hari selesai','end_day_offset','select',options([{id:0,name:'Hari yang sama'},{id:1,name:'Hari berikutnya'}],'id','name',v.end_day_offset??0));
  if(['members','eligibility','unavailability','bindings'].includes(key))fields+=employee();
  if(key==='members')fields+=field('Kelompok','security_group_id','select',nameOptions(l,'groups',v.security_group_id))+range();
  if(key==='eligibility')fields+=postField()+range();
  if(key==='unavailability')fields+=fieldTime('Mulai tidak tersedia','starts_at',v.starts_at?new Date(Date.parse(v.starts_at)+8*3600000).toISOString().slice(0,16):localNow())+fieldTime('Selesai tidak tersedia','ends_at',v.ends_at?new Date(Date.parse(v.ends_at)+8*3600000).toISOString().slice(0,16):localNow())+field('Alasan operasional','reason','textarea',v.reason||'');
  if(['rules','patterns'].includes(key))fields+=field('Nomor versi','version_no','number','','min="1"');
  if(key==='rules')fields+=field('Jeda minimum (menit)','min_rest_minutes','number','','min="1"')+field('Maksimal hari kerja berturut-turut','max_consecutive_work_days','number','','min="1"')+field('Maksimal menit kerja per hari lokal','max_work_minutes_per_local_day','number','','min="1" max="1440"')+field('Maksimal menit kerja dalam 7 hari','max_work_minutes_rolling_7_days','number','','min="1" max="10080"')+field('Dasar kebijakan','notes','textarea');
  if(key==='patterns')fields+=field('Kode pola','pattern_code')+field('Nama pola','name')+field('Jumlah hari siklus','cycle_length_days','number','3','min="1" max="366"')+field('Urutan siklus (kode shift atau LIBUR, pisahkan koma)','sequence','textarea','','placeholder="PAGI, MALAM, LIBUR"');
  if(key==='bindings')fields+=field('Pola','pattern_version_id','select',nameOptions(l,'patterns'))+field('Tanggal anchor asli','anchor_date','date')+field('Offset fase (dimulai 0)','phase_offset_days','number','0','min="0"')+field('Berlaku mulai','effective_from','date');
  if(['requirements','overrides'].includes(key))fields+=postField()+shift();
  if(key==='requirements')fields+=field('Hari','weekday_no','select',options(['Senin','Selasa','Rabu','Kamis','Jumat','Sabtu','Minggu'].map((name,i)=>({id:i+1,name})),'id','name',v.weekday_no))+field('Jumlah petugas','required_count','number',v.required_count??'','min="0" max="200"')+field('Berlaku mulai','effective_from','date',v.effective_from||localToday())+field('Berlaku sampai','effective_to','date',v.effective_to||'',optional);
  if(key==='overrides')fields+=field('Tanggal mulai','starts_on','date',v.starts_on||'')+field('Tanggal akhir','ends_on','date',v.ends_on||'')+field('Kebutuhan pengganti','replacement_required_count','number',v.replacement_required_count??'','min="0" max="200"')+field('Alasan penyesuaian','reason','textarea',v.reason||'');
  if(old&&['groups','posts','shifts','requirements','overrides'].includes(key))fields+=field('Aktif','is_active','checkbox',old.is_active);
  formDialog(old?'Ubah pengaturan':'Tambah pengaturan',fields,async b=>{
    if(key==='patterns'){b.cycle_length_days=Number(b.cycle_length_days);const sequence=b.sequence.split(',').map(s=>s.trim().toUpperCase()).filter(Boolean);if(sequence.length!==b.cycle_length_days)throw new Error('Jumlah langkah harus sama dengan panjang siklus.');b.steps=sequence.map(code=>{if(code==='LIBUR'||code==='REST')return {step_kind:'REST'};const s=l.shifts.find(s=>s.code.toUpperCase()===code&&s.org_unit_id===b.org_unit_id);if(!s)throw new Error(`Kode shift ${code} tidak ditemukan dalam unit ini.`);return {step_kind:'WORK',shift_id:s.id};});delete b.sequence;}
    if(key==='unavailability'){b.starts_at=toUTC(b.starts_at);b.ends_at=toUTC(b.ends_at);}old?await patch(`config/${key}/${old.id}`,{...b,row_version:old.row_version}):await post(`config/${key}`,b);await saved();
  },{note:key==='overrides'?'Kebutuhan sementara mengganti kebutuhan rutin pada tanggal tersebut. Anchor rotasi tidak berubah.':key==='rules'?'Semua batas harus berdasarkan kebijakan yang sudah disepakati. Penjadwalan tidak menggunakan angka bawaan.':key==='bindings'?'Anchor asli tidak digeser ketika penyesuaian sementara selesai.':key==='patterns'?'Contoh format hanya menunjukkan cara input. Buat shift terlebih dahulu dan gunakan kode shift yang benar.':''});
}
