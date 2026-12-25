import {createXlsx} from './xlsx-export.js';
import {api,permitted,state} from './api.js';
import {calendarPeriodEvents,MONTHS} from './training-calendar.js';
import {field,formDialog,labels,localToday,options,toast} from './ui.js';
import {coachingBasisText,sessionTypeText} from './coaching-fields.js';

const witaDay=value=>{
  if(!value)return '';
  if(/^\d{4}-\d{2}-\d{2}$/.test(String(value)))return String(value);
  const milliseconds=Date.parse(value);
  return Number.isFinite(milliseconds)?new Date(milliseconds+8*3600000).toISOString().slice(0,10):'';
};
const within=(value,from,to)=>{const day=witaDay(value);return Boolean(day)&&(!from||day>=from)&&(!to||day<=to);};
const validDate=value=>!value||(/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(`${value}T00:00:00Z`))&&new Date(`${value}T00:00:00Z`).toISOString().slice(0,10)===value);
const text=(header,key,width=24)=>({header,key,width});
const notes=(header,key,width=60)=>({header,key,width,kind:'notes'});
const date=(header,key)=>({header,key,width:20,kind:'date'});
const datetime=(header,key)=>({header,key,width:24,kind:'datetime'});
const number=(header,key)=>({header,key,width:18,kind:'number'});

export function reportWorkbook(type,items,{from='',to=''}={}){
  if(from&&to&&from>to)throw new Error('Tanggal awal tidak boleh melewati tanggal akhir.');
  if(!validDate(from)||!validDate(to))throw new Error('Format tanggal tidak valid.');
  let name,columns,rows,extra=[];
  if(type==='patroli'){
    name='Patroli';
    columns=[datetime('Waktu kegiatan (WITA)','occurred_at'),text('Petugas','employee_name',30),text('Jenis kegiatan','activity_type'),text('Pos','post_name'),text('Lokasi patroli','location_name',35),notes('Uraian kegiatan','activity_notes'),notes('Temuan','findings'),number('Latitude','latitude'),number('Longitude','longitude'),number('Akurasi GPS (meter)','location_accuracy'),text('Sumber laporan','source'),datetime('Waktu dicatat (WITA)','created_at'),text('ID laporan','id',38)];
    rows=items.filter(r=>r.activity_type==='PATROLI'&&within(r.occurred_at,from,to)).map(r=>({...r,source:r.report_source==='PUBLIC_LINK'?'Formulir laporan cepat':'Portal'}));
  }else if(type==='coaching'){
    name='Coaching';
    const sessions=items.filter(r=>within(r.held_at,from,to));
    columns=[datetime('Tanggal sesi (WITA)','held_at'),text('Pegawai','employee_name',32),text('Pembimbing','coach_name',32),text('Bidang','department',32),text('Urusan','section',32),text('Jenis sesi','session_type_text',16),text('Dasar coaching','basis_text',40),number('Durasi (menit)','duration_minutes'),text('Topik','topic',36),notes('Permasalahan / kendala','constraints_notes'),notes('Arahan / solusi','guidance_notes'),notes('Catatan hal positif','positive_notes'),notes('Kesepakatan / komitmen','agreement_notes'),notes('Target perbaikan','target_text'),text('PIC','responsible_name',32),date('Tanggal penyelesaian','due_on'),date('Monitoring berikutnya','next_monitoring_on'),number('Tindak lanjut terbuka','open_actions'),datetime('Waktu dicatat (WITA)','created_at'),text('ID sesi','id',38)];
    // Target, PIC, dan tanggal di sheet utama = rencana perbaikan pertama; seluruh tindak lanjut ada di sheet kedua.
    rows=sessions.map(r=>{const {target_text,responsible_name,due_on}=r.actions?.[0]||{};return {...r,session_type_text:sessionTypeText(r.session_type),basis_text:coachingBasisText(r),target_text,responsible_name,due_on};});
    extra=[{name:'Tindak lanjut',columns:[datetime('Tanggal sesi (WITA)','held_at'),text('Pegawai','employee_name',32),text('Pembimbing','coach_name',32),text('Topik','topic',36),notes('Tindak lanjut','action_text'),notes('Target perbaikan','target_text'),text('PIC','responsible_name',32),date('Tanggal penyelesaian','due_on'),text('Status','status_text',18),notes('Catatan progres','progress_notes'),notes('Hasil penyelesaian','completion_notes'),datetime('Waktu selesai (WITA)','completed_at'),text('ID sesi','coaching_session_id',38)],
      rows:sessions.flatMap(r=>(r.actions||[]).map(a=>({held_at:r.held_at,employee_name:r.employee_name,coach_name:r.coach_name,topic:r.topic,...a,status_text:labels[a.status]||a.status})))}];
  }else if(type==='briefings'){
    name='Wewarah Pagi';
    columns=[date('Tanggal wewarah','held_on'),text('Pemberi briefing','employee_name',32),text('Jabatan','position_name',32),text('Bidang / unit','department',32),text('Bagian / urusan','section',32),notes('Pegawai tidak hadir','absent_notes'),notes('Materi wewarah dan kendala','briefing_notes',75),datetime('Waktu dikirim (WITA)','submitted_at'),text('Status','status'),text('ID briefing','id',38)];
    rows=items.filter(r=>within(r.held_on,from,to)).map(r=>({...r,status:r.deleted_at?'Diarsipkan':'Aktif'}));
  }else throw new Error('Jenis laporan tidak dikenal.');
  const stamp=witaDay(new Date().toISOString()),period=from||to?`-${from||'awal'}_sd_${to||'akhir'}`:`-${stamp}`;
  return {count:rows.length,filename:`${type==='briefings'?'wewarah-pagi':type}${period}.xlsx`,blob:createXlsx([{name,columns,rows},...extra])};
}

const trainingPeriods=[{id:'harian',name:'Harian'},{id:'bulanan',name:'Bulanan'},{id:'tahunan',name:'Tahunan'}];
const validTrainingYear=year=>/^\d{4}$/.test(year)&&Number(year)>=2000&&Number(year)<=2100;
function trainingPeriodRange({period,day,month,year}){
  if(period==='harian'){
    if(!day||!validDate(day)||!validTrainingYear(day.slice(0,4)))throw new Error('Pilih tanggal yang valid.');
    return {from:day,to:day,stamp:day};
  }
  if(!validTrainingYear(year))throw new Error('Pilih tahun antara 2000 dan 2100.');
  if(period==='tahunan')return {from:`${year}-01-01`,to:`${year}-12-31`,stamp:year};
  if(period!=='bulanan'||!/^(?:0[1-9]|1[0-2])$/.test(month))throw new Error('Pilih bulan yang valid.');
  const stamp=`${year}-${month}`;
  const lastDay=new Date(Date.UTC(Number(year),Number(month),0)).getUTCDate();
  return {from:`${stamp}-01`,to:`${stamp}-${lastDay}`,stamp};
}

export function trainingWorkbook(items,values){
  const {from,to,stamp}=trainingPeriodRange(values);
  const rows=calendarPeriodEvents(items,from,to)
    .sort((a,b)=>Date.parse(a.starts_at)-Date.parse(b.starts_at)||a.title.localeCompare(b.title,'id'))
    .map(event=>({...event,status:labels[event.status]||event.status}));
  const columns=[
    text('Nama kegiatan','title',36),text('Topik','topic',30),text('Penyelenggara','organizer_name',30),
    datetime('Mulai (WITA)','starts_at'),datetime('Selesai (WITA)','ends_at'),text('Lokasi','location',30),
    text('Status','status'),number('Jumlah peserta','participant_count'),notes('Keterangan','description')
  ];
  const filename=`pelatihan-${values.period}-${stamp}.xlsx`;
  return {count:rows.length,filename,blob:createXlsx([{name:'Kegiatan & Pelatihan',columns,rows}])};
}

function saveWorkbook({filename,blob,count}){
  if(!count)throw new Error('Tidak ada data dalam rentang tanggal yang dipilih.');
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=filename;link.style.display='none';document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
  toast(`${count} catatan berhasil disiapkan untuk unduhan Excel.`);
}
export function exportBriefings(items){saveWorkbook(reportWorkbook('briefings',items));}

export function openTrainingExport(){
  if(!state.me||state.route!=='training'||!permitted('hr.training.read'))throw new Error('Akses ditolak.');
  const session=state.me,today=localToday();
  const year=state.trainingYear??Number(today.slice(0,4));
  const month=String((state.trainingMonth??Number(today.slice(5,7))-1)+1).padStart(2,'0');
  const day=state.trainingSelectedDay||`${year}-${month}-01`;
  const periods=options(trainingPeriods,'id','name',state.trainingView==='year'?'tahunan':'bulanan');
  const months=options(MONTHS.map((name,index)=>({id:String(index+1).padStart(2,'0'),name})),'id','name',month);
  const fields=field('Periode','period','select',periods)+
    field('Tanggal (WITA)','day','date',day,'min="2000-01-01" max="2100-12-31"')+
    field('Bulan','month','select',months)+
    field('Tahun','year','number',year,'min="2000" max="2100" step="1"');
  const dialog=formDialog('Ekspor Kegiatan & Pelatihan',fields,async (values,form)=>{
    const {items}=await api('training');
    if(state.me!==session||!form.closest('dialog')?.open)return;
    saveWorkbook(trainingWorkbook(items,values));
  },{submit:'Unduh Excel',note:'Kegiatan yang berlangsung pada periode pilihan dihitung satu kali. Waktu kegiatan menggunakan WITA.'});
  const form=dialog.querySelector('form');
  const {period:periodInput,day:dayInput,month:monthInput,year:yearInput}=form.elements;
  const updateFields=()=>{
    const daily=periodInput.value==='harian';
    dayInput.closest('label').hidden=dayInput.disabled=!daily;
    monthInput.closest('label').hidden=monthInput.disabled=periodInput.value!=='bulanan';
    yearInput.closest('label').hidden=yearInput.disabled=daily;
  };
  periodInput.addEventListener('change',updateFields);
  updateFields();
}

export function openReportExport(type){
  if(!['patroli','coaching'].includes(type))throw new Error('Jenis laporan tidak dikenal.');
  const items=type==='coaching'?[...state.items]:null;
  const title=type==='patroli'?'Ekspor Data Patroli':'Ekspor Data Coaching';
  const fields=`<label class="field"><span>Dari tanggal (WITA)</span><input type="date" name="from"></label><label class="field"><span>Sampai tanggal (WITA)</span><input type="date" name="to"></label>`;
  formDialog(title,fields,async values=>saveWorkbook(reportWorkbook(type,items ?? (await api('logbook')).items,values)),{
    submit:'Unduh Excel',
    note:type==='patroli'?'Kosongkan tanggal untuk seluruh laporan berjenis Patroli dalam cakupan akses Anda.':'Kosongkan tanggal untuk seluruh sesi coaching dalam cakupan akses Anda. Foto dan berkas privat tetap tersedia melalui portal.'
  });
}
