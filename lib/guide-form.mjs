import {createHmac} from 'node:crypto';
import {one,run,insert,assert,now} from './db.mjs';
import {digest} from './auth.mjs';
import {formGuideList,ingestGuideEvaluations,ingestGuestReports} from './visit-data.mjs';
import {formScoringContext,scoringRules,etikaPlusDitolak,seragamValues,findingCode,guestReportRules,guestReportPosKinds} from './visit-scoring.mjs';

// Formulir penilaian guide di /penilaian-guide/ (tanpa login, satu tautan per pos).
// Setiap permintaan memakai dua transaksi pendek, tanpa panggilan ke luar:
//   1. takeGuideFormIpSlot  — batas per IP (selalu tercatat, walau kiriman ditolak)
//   2. admitGuideForm → ingest → recordGuideFormResult — token → tautan aktif,
//      batas per tautan, pemeriksaan bentuk, aturan terima (visit-data.mjs), dan
//      catatan kiriman tanpa isi nilai.
// Penyalinan ke spreadsheet berjalan sesudahnya, di luar transaksi (visit-sheets.mjs).
export const guidePosts={1:'Pos 1 — Pintu Masuk',3:'Pos 3 — Pelataran Utama'};
export const guideFormLimits={context:60,submit:300,windowMinutes:10,batch:20,retentionDays:90};
export const invalidGuideLink='Tautan pos tidak aktif. Minta tautan pos terbaru kepada pengelola kunjungan.';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const guideId=/^G-\d{1,7}$/;
const actions=['context','submit'];

// Satu pernyataan atomik di SQLite dan PostgreSQL: aman tanpa kunci global.
function takeSlot(db,key,amount,limit){
 const stamp=now(),cutoff=new Date(Date.now()-guideFormLimits.windowMinutes*60000).toISOString();
 const row=one(db,`INSERT INTO guide_form_rate_limits(id,window_start,hits) VALUES(?,?,?)
  ON CONFLICT(id) DO UPDATE SET hits=CASE WHEN guide_form_rate_limits.window_start<? THEN excluded.hits ELSE guide_form_rate_limits.hits+excluded.hits END,
  window_start=CASE WHEN guide_form_rate_limits.window_start<? THEN excluded.window_start ELSE guide_form_rate_limits.window_start END
  RETURNING hits`,digest(key),stamp,amount,cutoff,cutoff);
 return Number(row.hits)<=limit;
}
// Penilaian dan catatan review negatif/komplain berbagi batas per kiriman dan per 10 menit.
const submitCount=b=>(Array.isArray(b?.evaluations)?b.evaluations.length:0)+(Array.isArray(b?.laporan)?b.laporan.length:0);
function batchSize(action,b){return action==='submit'?Math.min(Math.max(submitCount(b),1),guideFormLimits.batch):1;}

export function takeGuideFormIpSlot(db,action,clientIp,b){
 assert(actions.includes(action),'Alamat tidak ditemukan.',404);
 assert(typeof clientIp==='string'&&clientIp.length<=45&&/^[a-f0-9:.]+$/i.test(clientIp),'Permintaan tidak valid.',400);
 run(db,'DELETE FROM guide_form_rate_limits WHERE window_start<?',new Date(Date.now()-24*3600000).toISOString());
 return takeSlot(db,`guide-form\0${action}\0ip\0${clientIp}`,batchSize(action,b),guideFormLimits[action]);
}

// Pemeriksaan bentuk setiap penilaian. Aturan terima (jeda, koreksi, guide
// terdaftar, umur kiriman, jenis temuan dan petugas terdaftar) ada di
// ingestGuideEvaluations. Sejak 6 Desember 2026 Etika kiriman baru hanya 0 sampai −10;
// plus dari HP yang belum diperbarui ditolak dengan pesan etikaPlusDitolak. Tiga bentuk diterima:
//   formulir 2.3+ : criteria {idCard, seragam, etika (sampai −50 sejak 14 Desember 2026), berat, apresiasi}, petugasId
//   formulir 2.2  : criteria {idCard, seragam, teguran[], berat, apresiasi}, petugasId;
//                   teguran dihitung sebagai Etika −1 per teguran
//   cara lama (HP yang belum diperbarui) : criteria {idCard, uniform, etika −5..0}
const optionalCode=v=>v===undefined||v===null||v===''||(typeof v==='string'&&findingCode.test(v));
function checkNewCriteria(c,errors,etikaMaksKiriman){
 // 'kurang' tidak ditawarkan lagi di HP sejak 14 Desember 2026, tetapi tetap diterima dari HP
 // yang belum diperbarui supaya penilaiannya tidak hilang.
 if(!seragamValues.includes(c.seragam))errors.push('criteria.seragam harus lengkap, kurang, atau tidak');
 const teguran=c.teguran??[];
 if(!Array.isArray(teguran)||teguran.length>scoringRules.teguranMaks||!teguran.every(code=>typeof code==='string'&&findingCode.test(code))||new Set(teguran).size!==teguran.length)
  errors.push(`criteria.teguran berisi paling banyak ${scoringRules.teguranMaks} jenis teguran yang berbeda`);
 if(c.etika!==undefined&&c.etika!==null){
  if(!(Number.isInteger(c.etika)&&c.etika>=scoringRules.etikaMin&&c.etika<=scoringRules.etikaMaks))
   errors.push(`criteria.etika harus bilangan bulat ${scoringRules.etikaMin} sampai ${scoringRules.etikaMaksKiriman}`);
  else if(c.etika>etikaMaksKiriman)errors.push(etikaPlusDitolak);
  else if(Array.isArray(teguran)&&teguran.length)errors.push('criteria.etika dan criteria.teguran tidak boleh diisi bersamaan');
 }
 if(!optionalCode(c.berat))errors.push('criteria.berat tidak valid');
 if(!optionalCode(c.apresiasi))errors.push('criteria.apresiasi tidak valid');
}
export function checkGuideItem(item,pos,etikaMaksKiriman=scoringRules.etikaMaksKiriman){
 const errors=[];
 if(!item||typeof item!=='object'||Array.isArray(item))return ['penilaian tidak valid'];
 if(typeof item.evaluationId!=='string'||!uuid.test(item.evaluationId))errors.push('evaluationId harus UUID');
 if(typeof item.guideId!=='string'||!guideId.test(item.guideId.trim()))errors.push('guideId tidak valid');
 if(typeof item.guideName!=='string'||!item.guideName.trim()||item.guideName.length>200)errors.push('guideName wajib');
 if(Number(item.pos)!==pos)errors.push(`pos penilaian harus sama dengan pos tautan (Pos ${pos})`);
 if(typeof item.timestamp!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(item.timestamp)||isNaN(Date.parse(item.timestamp)))errors.push('timestamp harus ISO8601 dengan zona waktu');
 const c=item.criteria;
 if(!c||typeof c!=='object'||Array.isArray(c))errors.push('criteria wajib');
 else{
  if(typeof c.idCard!=='boolean')errors.push('criteria.idCard harus Ya/Tidak');
  if(c.seragam!==undefined)checkNewCriteria(c,errors,etikaMaksKiriman);
  else{
   if(![-1,1,2].includes(c.uniform))errors.push('criteria.uniform harus -1, 1, atau 2');
   if(c.etika!==undefined&&c.etika!==null){
    if(!(Number.isInteger(c.etika)&&c.etika>=-5&&c.etika<=5))errors.push(`criteria.etika harus bilangan bulat -5 sampai ${scoringRules.etikaMaksKiriman}`);
    else if(c.etika>etikaMaksKiriman)errors.push(etikaPlusDitolak);
   }
  }
 }
 if(item.petugasId!==undefined&&item.petugasId!==null&&item.petugasId!==''&&(typeof item.petugasId!=='string'||!uuid.test(item.petugasId)))errors.push('petugasId tidak valid');
 if(item.catatan!==undefined&&item.catatan!==null&&(typeof item.catatan!=='string'||item.catatan.length>500))errors.push('catatan maksimal 500 huruf');
 if(item.koreksiDari!==undefined&&item.koreksiDari!==null&&item.koreksiDari!==''&&(typeof item.koreksiDari!=='string'||!uuid.test(item.koreksiDari)||item.koreksiDari===item.evaluationId))errors.push('koreksiDari tidak valid');
 return errors;
}
// Review negatif dan komplain dari menu HP (formulir 2.4). Aturan terima (guide terdaftar,
// jenis keluhan dan petugas terdaftar, umur kiriman, tanggal kejadian) ada di ingestGuestReports.
const isoDay=/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const trimmedLength=v=>typeof v==='string'?v.trim().length:-1;
export function checkGuestReportItem(item,pos){
 const errors=[],R=guestReportRules;
 if(!item||typeof item!=='object'||Array.isArray(item))return ['catatan tidak valid'];
 if(typeof item.evaluationId!=='string'||!uuid.test(item.evaluationId))errors.push('evaluationId harus UUID');
 if(!guestReportPosKinds.includes(item.jenis))errors.push('jenis harus review atau komplain');
 if(typeof item.guideId!=='string'||!guideId.test(item.guideId.trim()))errors.push('guideId tidak valid');
 if(typeof item.guideName!=='string'||!item.guideName.trim()||item.guideName.length>200)errors.push('guideName wajib');
 if(Number(item.pos)!==pos)errors.push(`pos catatan harus sama dengan pos tautan (Pos ${pos})`);
 if(typeof item.timestamp!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(item.timestamp)||isNaN(Date.parse(item.timestamp)))errors.push('timestamp harus ISO8601 dengan zona waktu');
 if(typeof item.tanggal!=='string'||!isoDay.test(item.tanggal)||new Date(item.tanggal+'T00:00:00Z').toISOString().slice(0,10)!==item.tanggal)errors.push('tanggal kejadian tidak valid');
 if(typeof item.kode!=='string'||!findingCode.test(item.kode))errors.push('jenis keluhan tidak valid');
 const keterangan=trimmedLength(item.keterangan);
 if(keterangan<R.keteranganMin||item.keterangan.length>R.keteranganMaks)errors.push(`keterangan wajib ${R.keteranganMin}–${R.keteranganMaks} huruf`);
 if(item.jenis==='komplain'){const k=trimmedLength(item.kronologi);if(k<R.kronologiMin||item.kronologi.length>R.kronologiMaks)errors.push(`kronologi komplain wajib ${R.kronologiMin}–${R.kronologiMaks} huruf`);}
 else if(item.kronologi!==undefined&&item.kronologi!==null&&item.kronologi!==''&&(typeof item.kronologi!=='string'||item.kronologi.length>R.kronologiMaks))errors.push('kronologi tidak valid');
 const w=item.wisatawan;
 if(w!==undefined&&w!==null&&(typeof w!=='object'||Array.isArray(w)||!['nama','asal','kontak'].every(k=>w[k]===undefined||w[k]===null||(typeof w[k]==='string'&&w[k].length<=R.wisatawanMaks))))
  errors.push(`data wisatawan maksimal ${R.wisatawanMaks} huruf per isian`);
 if(typeof item.petugasId!=='string'||!uuid.test(item.petugasId))errors.push('nama petugas wajib dipilih');
 return errors;
}
const oneLine=v=>typeof v==='string'?v.trim().replace(/\s+/g,' '):'';
const cleanGuestReport=item=>{
 const w=item.wisatawan||{};
 return {evaluationId:item.evaluationId,jenis:item.jenis,guideId:item.guideId.trim(),guideName:item.guideName.trim(),pos:Number(item.pos),timestamp:item.timestamp,
  tanggal:item.tanggal,kode:item.kode,keterangan:item.keterangan.trim(),kronologi:item.jenis==='komplain'?item.kronologi.trim():'',
  wisatawan:{nama:oneLine(w.nama),asal:oneLine(w.asal),kontak:oneLine(w.kontak)},petugasId:item.petugasId};
};
const cleanItem=item=>{
 const c=item.criteria;
 const criteria=c.seragam!==undefined
  ?{idCard:c.idCard,seragam:c.seragam,teguran:[...(c.teguran||[])],etika:Number.isInteger(c.etika)?c.etika:null,berat:c.berat||null,apresiasi:c.apresiasi||null}
  :{idCard:c.idCard,uniform:c.uniform,etika:c.etika??0};
 const out={evaluationId:item.evaluationId,guideId:item.guideId.trim(),guideName:item.guideName.trim(),pos:Number(item.pos),timestamp:item.timestamp,
  criteria,catatan:typeof item.catatan==='string'?item.catatan:''};
 if(item.koreksiDari)out.koreksiDari=item.koreksiDari;
 if(c.seragam!==undefined&&item.petugasId)out.petugasId=item.petugasId;
 return out;
};

// Mengembalikan {limited:true} alih-alih melempar, supaya hitungan batas tetap tersimpan.
export function admitGuideForm(db,action,b){
 assert(actions.includes(action),'Alamat tidak ditemukan.',404);
 assert(b&&typeof b==='object'&&typeof b.token==='string'&&/^[a-f0-9]{64}$/.test(b.token),invalidGuideLink,404);
 const link=one(db,'SELECT id,pos,label FROM guide_form_links WHERE token_hash=? AND is_active=1 AND revoked_at IS NULL',digest(b.token));
 assert(link,invalidGuideLink,404);
 const pos=Number(link.pos),items=[],laporan=[],rejected=[];
 if(action==='submit'){
  // evaluations dan/atau laporan (review negatif & komplain, formulir 2.4). HP versi lama
  // hanya mengirim evaluations; HP 2.4 hanya mengirim laporan ke server yang menandai
  // `penilaian.laporan` di konteks.
  assert((b.evaluations===undefined||Array.isArray(b.evaluations))&&(b.laporan===undefined||Array.isArray(b.laporan))&&submitCount(b)>0,'Kiriman tidak berisi penilaian.',400);
  assert(submitCount(b)<=guideFormLimits.batch,`Maksimal ${guideFormLimits.batch} penilaian per kiriman.`,413);
  const seen=new Set();
  const local=(item,errors)=>rejected.push({evaluationId:typeof item?.evaluationId==='string'&&uuid.test(item.evaluationId)?item.evaluationId:null,errors,local:true});
  for(const item of b.evaluations||[]){
   // Nilai positif dari HP lama masih bisa menjadi kiriman ulang. Cek batas
   // kiriman baru setelah identitas penilaian dicocokkan di ingest.
   const errors=checkGuideItem(item,pos,scoringRules.etikaMaks);
   if(!errors.length&&seen.has(item.evaluationId))errors.push('evaluationId ganda dalam satu kiriman');
   if(errors.length){local(item,errors);continue;}
   seen.add(item.evaluationId);items.push(cleanItem(item));
  }
  for(const item of b.laporan||[]){
   const errors=checkGuestReportItem(item,pos);
   if(!errors.length&&seen.has(item.evaluationId))errors.push('evaluationId ganda dalam satu kiriman');
   if(errors.length){local(item,errors);continue;}
   seen.add(item.evaluationId);laporan.push(cleanGuestReport(item));
  }
 }
 const allowed=takeSlot(db,`guide-form\0${action}\0link\0${link.id}`,batchSize(action,b),guideFormLimits[action]);
 if(!allowed)return {limited:true};
 return {link:{id:link.id,pos,label:link.label||guidePosts[pos]||`Pos ${pos}`},items,laporan,rejected};
}

// HP versi lama hanya membaca guides; `penilaian` dipakai formulir 2.2+ (jenis temuan, petugas, petunjuk).
export const guideFormContext=(db,link)=>({pos:link.pos,label:link.label,serverTime:now(),guides:formGuideList(db),penilaian:formScoringContext(db)});
// Hasil penerimaan penilaian dan catatan review/komplain digabung; catatan diberi tanda
// `laporan` supaya penyalinan spreadsheet hanya dipicu penilaian baru.
export function submitGuideForm(db,admitted,nowMs=Date.now()){
 const nilai=admitted.items.length?ingestGuideEvaluations(db,admitted.link,admitted.items,nowMs,{etikaMaksKiriman:scoringRules.etikaMaksKiriman}):{accepted:[],rejected:[]};
 const catatan=admitted.laporan?.length?ingestGuestReports(db,admitted.link,admitted.laporan,nowMs):{accepted:[],rejected:[]};
 return {accepted:[...nilai.accepted,...catatan.accepted],rejected:[...nilai.rejected,...catatan.rejected]};
}

// Kode alasan untuk penolakan bentuk; penolakan aturan terima sudah membawa kodenya.
const localReason=errors=>{const text=(errors||[]).join(' ');return /^pos (penilaian|catatan)/.test(text)?'POS':/timestamp/.test(text)?'WAKTU':'VALIDASI';};
export function ipFingerprint(clientIp,key){return typeof key==='string'&&key.length>=32?createHmac('sha256',key).update(String(clientIp)).digest('hex'):null;}

// Hanya hasil, pos, dan waktu yang dicatat — tanpa nama guide, nilai, atau catatan (ATR-KM-06).
export function recordGuideFormResult(db,admitted,result,ipHash){
 const stamp=now(),link=admitted.link;
 run(db,'DELETE FROM guide_form_submissions WHERE received_at<?',new Date(Date.now()-guideFormLimits.retentionDays*86400000).toISOString());
 const rows=[...result.accepted.map(a=>[a.evaluationId,a.duplicate?'DUPLICATE':'ACCEPTED',null]),
  ...admitted.rejected.filter(r=>r.evaluationId).map(r=>[r.evaluationId,'REJECTED',localReason(r.errors)]),
  ...result.rejected.map(r=>[r.evaluationId,'REJECTED',r.reason])];
 for(const [evaluationId,outcome,reason]of rows)if(typeof evaluationId==='string'&&uuid.test(evaluationId))insert(db,'guide_form_submissions',{link_id:link.id,pos:link.pos,evaluation_id:evaluationId.toLowerCase(),outcome,reason,received_at:stamp,ip_hmac:ipHash});
 return rows.length;
}

// Balasan ke HP: ✅ hanya untuk evaluationId yang benar-benar tersimpan.
export function guideFormReceipt(admitted,result){
 return {accepted:result.accepted.map(a=>({evaluationId:a.evaluationId,synced:true,duplicate:a.duplicate===true,...(Number.isInteger(a.etika)?{etika:a.etika}:{})})),
  rejected:[...admitted.rejected.map(({local,...r})=>r),...result.rejected.map(({reason,...r})=>r)],serverTime:now()};
}
