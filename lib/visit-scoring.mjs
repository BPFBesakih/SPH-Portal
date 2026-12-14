import {all,one,run,insert,update,assert,now} from './db.mjs';

// Penilaian guide "100 − potongan + Etika".
//   - 11 November 2026 (pemilik): petugas pos mencatat fakta; besar potongan ditetapkan
//     per bulan (usulan di dokumen project claude/usulan-rumus-nilai-pengantaran.md).
//   - 17 November 2026 (permintaan pemilik): teguran perilaku diganti Etika −10 sampai +10
//     seperti sebelumnya. Penerapan (menunggu konfirmasi pemilik, lihat
//     docs/PENGELOLAAN-KUNJUNGAN.md): bawaan 0 (standar), Etika ditambahkan langsung ke nilai.
//   - 6 Desember 2026 (pemilik): Etika hanya pengurangan, 0 sampai −10. Kiriman baru dari HP
//     pos dengan Etika plus ditolak (etikaMaksKiriman). Etika plus yang sudah tersimpan
//     sebelum rilis ini tetap apa adanya dan tetap dihitung, jadi kolom etika, riwayat, dan
//     rekap harian tetap memakai rentang −10..+10 (etikaMaks).
//   - 14 Desember 2026 (pemilik): potongan baru — ID-Card −20, Seragam −30 dengan dua pilihan
//     saja (Seragam Sesuai / Seragam Tidak Sesuai), Etika sampai −50. Jumlah ketiganya tepat
//     100, jadi nilai pengantaran terendah tetap 0. "Kurang lengkap" tidak ditawarkan lagi di
//     HP pos tetapi tetap diterima dan tetap terbaca untuk data lama; mulai aturan baru
//     potongannya disamakan dengan "tidak berseragam". Ambang layak reward ditiadakan: kolom
//     `ambang` tetap tersimpan apa adanya untuk riwayat dan rollback, tetapi tidak dipakai lagi.
//
// Petugas pos mencatat ID-Card terpasang atau tidak, seragam sesuai atau tidak, Etika,
// serta laporan pelanggaran berat dan apresiasi. Besar potongan, ambang layak reward, dan
// minimal pengantaran ditetapkan per bulan berlaku dan hanya bisa diubah untuk bulan depan,
// supaya aturan bulan berjalan tidak bergeser. Pelanggaran berat dan apresiasi baru
// dihitung setelah diputuskan Pengelola Kunjungan (izin visits.settings.manage).
//
// Nilai pengantaran = 100 − (potongan tanpa ID + seragam) + Etika. Potongan terbesar
// dijaga ≤ 100 − 10, jadi nilai tidak pernah di bawah 0. Penilaian baru paling tinggi 100;
// Etika plus yang tersimpan sebelum 6 Desember 2026 bisa membawa nilai lama sampai 110.
// Rata-rata bulanan dihitung PERSIS dari cacah temuan dan jumlah Etika di rekap harian.
// Teguran (formulir 2.2) tidak dipakai lagi. Penilaian yang memuatnya dihitung sebagai
// Etika −1 per teguran; kolom etika baris itu memang sudah berisi angka tersebut.
export const scoringRules=Object.freeze({teguranMaks:2,etikaMin:-50,etikaMaks:10,etikaMaksKiriman:0,etikaLangkah:5,potonganMaks:50,catatanMin:3,flagLimit:500});
// Pesan untuk HP pos versi lama yang masih mengirim Etika plus. HP versi baru mengirim
// Etika plus yang tertahan di antreannya sebagai 0, jadi "Coba lagi" setelah HP
// diperbarui menyelesaikannya.
export const etikaPlusDitolak='Etika tidak lagi boleh plus: isi 0 sampai −10. Buka ulang aplikasi saat online agar diperbarui, lalu tekan Coba lagi.';
// review & komplain (23 November 2026): jenis keluhan wisatawan untuk menu baru di HP pos.
// positif (14 Desember 2026): jenis review positif wisatawan, dicatat staff di portal.
export const findingKinds=Object.freeze(['teguran','berat','apresiasi','positif','review','komplain']);
// Review negatif dan komplain dari HP pos (keputusan pemilik 23 November 2026):
//   - dicatat petugas pos (nama petugas wajib), baru berdampak setelah disetujui Pengelola;
//   - review: nilai akhir bulan kejadian dipotong sebesar yang ditetapkan Pengelola saat
//     menyetujui (bawaan pot_review), tanpa batas per bulan; nilai akhir paling rendah 0;
//   - komplain: nilai bulan kejadian dihapus (0), gugur reward, keluar dari peringkat;
//     baru bisa disetujui setelah klarifikasi guide dicatat.
// mundurHari: tanggal kejadian paling lama sekian hari sebelum dicatat di pos.
// mundurHari: batas tanggal kejadian di HP pos. mundurHariPortal: batas isian manual staff
// di portal, lebih panjang karena review dari kartu QR sering baru dikumpulkan belakangan.
export const guestReportRules=Object.freeze({keteranganMin:3,keteranganMaks:500,kronologiMin:3,kronologiMaks:1000,wisatawanMaks:120,
 mundurHari:7,mundurHariPortal:90,potonganBawaan:50,potonganMaks:100,poinBawaan:200,poinMaks:1000,klarifikasiMin:3,klarifikasiMaks:1000,listLimit:500});
export const guestReportKinds=Object.freeze(['positif','review','komplain']);
// HP pos hanya mencatat keluhan; review positif diisi staff lewat menu Review di portal.
export const guestReportPosKinds=Object.freeze(['review','komplain']);
export const guestReportStatuses=Object.freeze(['menunggu','disetujui','ditolak']);
export const guestReportSources=Object.freeze(['pos','portal']);
export const guestReportKindLabels=Object.freeze({positif:'Review positif',review:'Review negatif',komplain:'Komplain'});
// 'kurang' tidak ditawarkan lagi di HP pos sejak 14 Desember 2026, tetapi tetap diterima dari
// HP yang belum diperbarui dan tetap terbaca untuk data lama.
export const seragamValues=Object.freeze(['lengkap','kurang','tidak']);
// Label spreadsheet TIDAK diubah: rekonsiliasi retensi mencocokkan sel demi sel, jadi baris
// lama harus tetap cocok. Teks untuk layar ada di seragamTampilan.
export const seragamLabels=Object.freeze({lengkap:'Lengkap',kurang:'Kurang lengkap',tidak:'Tidak berseragam'});
export const seragamTampilan=Object.freeze({lengkap:'Seragam Sesuai',kurang:'Kurang lengkap (cara lama)',tidak:'Seragam Tidak Sesuai'});
export const findingCode=/^[a-z0-9-]{2,40}$/;
const monthPattern=/^\d{4}-(0[1-9]|1[0-2])$/;
const witaMonth=ms=>new Date(ms+8*3600000).toISOString().slice(0,7);
const witaDay=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
const shiftDay=(day,n)=>new Date(Date.parse(`${day}T00:00:00Z`)+n*86400000).toISOString().slice(0,10);
const nextMonthOf=month=>{const [y,m]=month.split('-').map(Number);return m===12?`${y+1}-01`:`${y}-${String(m+1).padStart(2,'0')}`;};
const cleanText=value=>typeof value==='string'?value.trim().replace(/\s+/g,' '):'';
// Bawaan bila tabel aturan kosong (tidak terjadi setelah migrasi; dijaga untuk uji).
export const defaultScoreRule=Object.freeze({berlaku_mulai:'2026-01',pot_id:20,pot_kurang:10,pot_tidak:20,pot_teguran:20,etika_min:-10,ambang:95,minimal:10});

/* ---------------- Aturan nilai per bulan ---------------- */

// etika_min: batas bawah Etika untuk bulan itu. Disimpan per bulan seperti besar potongan,
// supaya pelonggaran menjadi −50 (pemilik, 14 Desember 2026) tidak menggeser nilai bulan lama —
// plafon potongan di effectiveScoreRule ikut bergantung padanya.
const ruleView=r=>({berlaku_mulai:r.berlaku_mulai,pot_id:Number(r.pot_id),pot_kurang:Number(r.pot_kurang),pot_tidak:Number(r.pot_tidak),pot_teguran:Number(r.pot_teguran),
 etika_min:Number(r.etika_min??-10),ambang:Number(r.ambang),minimal:Number(r.minimal),created_at:r.created_at||null});
export const scoreRuleRows=db=>all(db,'SELECT * FROM visit_score_rules ORDER BY berlaku_mulai').map(ruleView);
// Aturan lama bisa menghabiskan 100 poin sebelum Etika. Pertahankan bobot ID dan
// batasi kedua potongan seragam pada sisa plafon, juga untuk rekap yang sudah dilipat.
function effectiveScoreRule(rule){
 const maxUniform=100+Number(rule.etika_min??scoringRules.etikaMin)-rule.pot_id;
 if(rule.pot_tidak<=maxUniform)return rule;
 return {...rule,pot_tidak:maxUniform,pot_kurang:Math.min(rule.pot_kurang,maxUniform)};
}
// Pencari aturan dari baris yang sudah dibaca: aturan bulan M = baris dengan
// berlaku_mulai terbesar yang ≤ M. Tidak menyentuh basis data.
export function ruleFinder(rows){
 const sorted=rows.map(effectiveScoreRule).sort((a,b)=>a.berlaku_mulai<b.berlaku_mulai?-1:1);
 return month=>{let found=null;for(const r of sorted){if(r.berlaku_mulai<=month)found=r;else break;}return found||sorted[0]||defaultScoreRule;};
}
export const scoreRuleFinder=db=>ruleFinder(scoreRuleRows(db));
// n: {nId,nKurang,nTidak} = cacah temuan. Batas potongan per pengantaran dijaga saat aturan
// disimpan (≤ 100 − 10), jadi jumlah potongan sama dengan jumlah potongan setiap
// pengantaran. Etika tidak termasuk potongan: nilai = 100 − potongan + Etika.
// pot_teguran tetap ada di tabel (dibaca portal-api versi sebelumnya), tetapi tidak dipakai.
export const potonganOf=(rule,n)=>n.nId*rule.pot_id+n.nKurang*rule.pot_kurang+n.nTidak*rule.pot_tidak;

export function scoreRuleState(db,nowMs=Date.now()){
 const current=witaMonth(nowMs),next=nextMonthOf(current),rows=scoreRuleRows(db),find=ruleFinder(rows);
 return {bulan_ini:current,bulan_depan:next,berlaku:find(current),bulan_depan_aturan:find(next),riwayat:rows.map(effectiveScoreRule),
  rencana:rows.filter(r=>r.berlaku_mulai>current),batas:{potongan_maks:scoringRules.potonganMaks,teguran_maks:scoringRules.teguranMaks,
   etika_min:scoringRules.etikaMin,etika_maks:scoringRules.etikaMaks,etika_langkah:scoringRules.etikaLangkah,
   potongan_gabungan_maks:100+scoringRules.etikaMin}};
}
export function saveScoreRule(db,user,b,audit,nowMs=Date.now()){
 const month=String(b?.berlaku_mulai||'');
 assert(monthPattern.test(month),'Bulan berlaku tidak valid.');
 assert(month>witaMonth(nowMs),'Aturan hanya bisa diubah untuk bulan depan atau sesudahnya, supaya aturan bulan berjalan tidak berubah di tengah jalan.',409);
 const value=(key,label,min,max)=>{const raw=b[key],n=Number(raw);assert(raw!==''&&raw!=null&&Number.isInteger(n)&&n>=min&&n<=max,`${label} harus bilangan bulat ${min}–${max}.`);return n;};
 const max=scoringRules.potonganMaks;
 // Potongan per teguran tidak lagi diatur (teguran diganti Etika); disimpan 0.
 const row={pot_id:value('pot_id','Potongan tanpa ID-Card',0,max),pot_tidak:value('pot_tidak','Potongan seragam tidak sesuai',0,max),
  pot_teguran:0,minimal:value('minimal','Minimal pengantaran',1,60)};
 // Batas bawah Etika bulan itu; bawaan mengikuti aturan yang berlaku sebelumnya.
 const sebelumnya=ruleFinder(scoreRuleRows(db))(month);
 row.etika_min=b.etika_min===undefined||b.etika_min===null||b.etika_min===''?Number(sebelumnya.etika_min)
  :value('etika_min','Potongan Etika paling banyak',scoringRules.etikaMin,0);
 // Seragam hanya dua pilihan sejak 14 Desember 2026. Potongan "kurang lengkap" (data lama dan
 // HP yang belum diperbarui) disamakan dengan "tidak sesuai", kecuali ruang kerja versi
 // sebelumnya masih mengirim angkanya sendiri.
 row.pot_kurang=b.pot_kurang===undefined||b.pot_kurang===null||b.pot_kurang===''?row.pot_tidak:value('pot_kurang','Potongan seragam kurang lengkap',0,max);
 assert(row.pot_kurang<=row.pot_tidak,'Potongan "kurang lengkap" tidak boleh lebih besar dari "tidak sesuai".');
 const etikaTerendah=-row.etika_min;
 assert(row.pot_id+row.pot_tidak+etikaTerendah<=100,`Potongan tanpa ID + seragam tidak sesuai paling banyak ${100-etikaTerendah}, supaya nilai pengantaran dengan Etika ${row.etika_min} tidak di bawah 0.`);
 const existing=one(db,'SELECT * FROM visit_score_rules WHERE berlaku_mulai=?',month),stamp=now();
 // Ambang layak reward ditiadakan (pemilik, 14 Desember 2026); kolomnya NOT NULL, jadi tetap
 // diisi dengan angka yang sudah tersimpan supaya riwayat dan rollback tidak berubah arti.
 row.ambang=Number(existing?.ambang??sebelumnya.ambang);
 if(existing)run(db,'UPDATE visit_score_rules SET pot_id=?,pot_kurang=?,pot_tidak=?,pot_teguran=?,etika_min=?,ambang=?,minimal=?,created_by=?,created_at=? WHERE berlaku_mulai=?',
  row.pot_id,row.pot_kurang,row.pot_tidak,row.pot_teguran,row.etika_min,row.ambang,row.minimal,user.id,stamp,month);
 else run(db,'INSERT INTO visit_score_rules(berlaku_mulai,pot_id,pot_kurang,pot_tidak,pot_teguran,etika_min,ambang,minimal,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
  month,row.pot_id,row.pot_kurang,row.pot_tidak,row.pot_teguran,row.etika_min,row.ambang,row.minimal,user.id,stamp);
 audit(db,user,existing?'UPDATE':'CREATE','visit_score_rules',month,{...row,sebelumnya:existing?ruleView(existing):null});
 return ruleView(one(db,'SELECT * FROM visit_score_rules WHERE berlaku_mulai=?',month));
}
// Rencana yang belum berlaku boleh dibatalkan; aturan yang sudah berjalan tidak.
export function deleteScoreRule(db,user,b,audit,nowMs=Date.now()){
 const month=String(b?.berlaku_mulai||'');
 assert(monthPattern.test(month),'Bulan berlaku tidak valid.');
 assert(month>witaMonth(nowMs),'Aturan yang sudah berlaku tidak bisa dihapus.',409);
 const existing=one(db,'SELECT * FROM visit_score_rules WHERE berlaku_mulai=?',month);
 assert(existing,'Rencana aturan ini tidak ada.',404);
 run(db,'DELETE FROM visit_score_rules WHERE berlaku_mulai=?',month);
 audit(db,user,'DELETE','visit_score_rules',month,ruleView(existing));
 return {deleted:month};
}

/* ---------------- Jenis temuan ---------------- */

const typeView=t=>({kode:t.id,jenis:t.jenis,label:t.label,urut:Number(t.urut),perlu_catatan:t.jenis!=='teguran'||Number(t.perlu_catatan)===1,aktif:Number(t.is_active)===1,row_version:Number(t.row_version)});
export const findingTypeList=db=>all(db,'SELECT * FROM visit_finding_types ORDER BY jenis,urut,label').map(typeView);
const slugOf=label=>label.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,36).replace(/-+$/,'');
export function saveFindingType(db,user,b,audit){
 const label=cleanText(b?.label);
 assert(label.length>=2&&label.length<=80,'Nama jenis temuan wajib diisi (2–80 huruf).');
 assert(typeof b.aktif==='boolean','Status aktif wajib dipilih.');
 const urut=b.urut===undefined||b.urut===null||b.urut===''?null:Number(b.urut);
 assert(urut===null||(Number.isInteger(urut)&&urut>=0&&urut<=999),'Urutan harus bilangan bulat 0–999.');
 if(b.kode){
  const current=one(db,'SELECT * FROM visit_finding_types WHERE id=?',String(b.kode));
  assert(current,'Jenis temuan tidak ditemukan.',404);
  // Teguran boleh tanpa catatan; pelanggaran berat dan apresiasi selalu wajib catatan.
  const perlu=current.jenis==='teguran'?(b.perlu_catatan===true?1:0):1;
  const saved=update(db,'visit_finding_types',current.id,b.row_version,{label,urut:urut??Number(current.urut),perlu_catatan:perlu,is_active:b.aktif?1:0,updated_by:user.id});
  audit(db,user,'UPDATE','visit_finding_types',current.id,{jenis:current.jenis,label,aktif:b.aktif,perlu_catatan:perlu===1});
  return typeView(saved);
 }
 assert(findingKinds.includes(b.jenis),'Jenis harus teguran, berat, apresiasi, review, atau komplain.');
 assert(!all(db,'SELECT label FROM visit_finding_types WHERE jenis=?',b.jenis).some(t=>t.label.toLocaleLowerCase('id')===label.toLocaleLowerCase('id')),'Nama jenis ini sudah ada.',409);
 let base=slugOf(label);if(base.length<2)base=`${b.jenis}-jenis`;
 // Kode tidak pernah dipakai ulang: penilaian lama tetap merujuk kodenya.
 const taken=new Set(all(db,'SELECT id FROM visit_finding_types').map(t=>t.id));
 let code=base;for(let i=2;taken.has(code);i++)code=`${base}-${i}`;
 assert(findingCode.test(code),'Kode jenis temuan tidak dapat dibentuk dari nama ini.');
 const next=urut??Math.min(989,Number(one(db,'SELECT coalesce(max(urut),0) AS n FROM visit_finding_types WHERE jenis=? AND urut<90',b.jenis).n)+10);
 const saved=insert(db,'visit_finding_types',{id:code,jenis:b.jenis,label,urut:next,perlu_catatan:b.jenis==='teguran'?(b.perlu_catatan===true?1:0):1,is_active:b.aktif?1:0,created_by:user.id,updated_by:user.id});
 audit(db,user,'CREATE','visit_finding_types',saved.id,{jenis:b.jenis,label});
 return typeView(saved);
}

/* ---------------- Petugas penilai ---------------- */

const assessorView=a=>({id:a.id,nama:a.nama,keterangan:a.keterangan||'',aktif:Number(a.is_active)===1,row_version:Number(a.row_version)});
export const assessorList=db=>all(db,'SELECT * FROM visit_assessors ORDER BY is_active DESC,nama').map(assessorView);
export function saveAssessor(db,user,b,audit){
 const nama=cleanText(b?.nama),keterangan=cleanText(b?.keterangan);
 assert(nama.length>=2&&nama.length<=120,'Nama petugas wajib diisi (2–120 huruf).');
 assert(keterangan.length<=80,'Keterangan maksimal 80 huruf.');
 assert(typeof b.aktif==='boolean','Status aktif wajib dipilih.');
 const key=nama.toLocaleLowerCase('id');
 const twin=all(db,'SELECT id,nama FROM visit_assessors WHERE is_active=1').find(a=>a.id!==b.id&&a.nama.toLocaleLowerCase('id')===key);
 assert(!(b.aktif&&twin),'Nama petugas ini sudah ada di daftar. Tambahkan pembeda, misalnya unit atau pos.',409);
 if(b.id){
  const current=one(db,'SELECT * FROM visit_assessors WHERE id=?',String(b.id));assert(current,'Petugas tidak ditemukan.',404);
  const saved=update(db,'visit_assessors',current.id,b.row_version,{nama,keterangan,is_active:b.aktif?1:0,updated_by:user.id});
  audit(db,user,'UPDATE','visit_assessors',current.id,{aktif:b.aktif});
  return assessorView(saved);
 }
 const saved=insert(db,'visit_assessors',{nama,keterangan,is_active:b.aktif?1:0,created_by:user.id,updated_by:user.id});
 audit(db,user,'CREATE','visit_assessors',saved.id,{aktif:b.aktif});
 return assessorView(saved);
}

/* ---------------- Petunjuk formulir pos ---------------- */

export function formSettings(db){
 const s=one(db,'SELECT * FROM visit_form_settings WHERE id=1');
 // pot_review: potongan yang dipakai saat menyetujui review negatif (bawaan 50 sejak
 // 14 Desember 2026). poin_positif: tambahan nilai saat menyetujui review positif (bawaan 200).
 // Keduanya tidak dikirim ke HP pos; besarnya dibekukan di catatan saat diputuskan.
 return {petunjuk_id:s?.petunjuk_id||'',petunjuk_seragam:s?.petunjuk_seragam||'',pot_review:Number(s?.pot_review||guestReportRules.potonganBawaan),
  poin_positif:Number(s?.poin_positif||guestReportRules.poinBawaan),
  row_version:Number(s?.row_version||1),updated_at:s?.updated_at||null};
}
export function saveFormSettings(db,user,b,audit){
 const petunjukId=typeof b?.petunjuk_id==='string'?b.petunjuk_id.trim():'',petunjukSeragam=typeof b?.petunjuk_seragam==='string'?b.petunjuk_seragam.trim():'';
 assert(petunjukId.length>=1&&petunjukId.length<=300,'Petunjuk ID-Card wajib diisi (maksimal 300 huruf).');
 assert(petunjukSeragam.length>=1&&petunjukSeragam.length<=500,'Petunjuk seragam wajib diisi (maksimal 500 huruf).');
 update(db,'visit_form_settings',1,b.row_version,{petunjuk_id:petunjukId,petunjuk_seragam:petunjukSeragam,updated_by:user.id});
 audit(db,user,'UPDATE','visit_form_settings','1',{});
 return formSettings(db);
}

// Bahan formulir pos (dikirim bersama daftar guide lewat tautan pos): jenis temuan
// aktif, petugas aktif, petunjuk, dan rentang Etika. Bobot potongan TIDAK dikirim.
// `etika` menandai bahwa server ini menyimpan Etika; formulir 2.3 menahan kiriman
// selama tanda itu belum ada, supaya Etika tidak hilang di server versi sebelumnya.
// Isinya tetap rentang kolom (−10..+10), bukan batas kiriman baru: proksi Pages versi
// sebelumnya menolak bahan formulir bila `max` tidak positif. Batas kiriman (0) dijaga
// di HP dan di guide-form.
// Daftar teguran tetap dikirim untuk formulir 2.2 yang belum diperbarui.
// `laporan` menandai bahwa server ini menerima review negatif dan komplain (menu HP 2.4);
// tanpanya HP menahan catatan itu, sama seperti tanda `etika`.
export function formScoringContext(db,nowMs=Date.now()){
 const types=all(db,'SELECT id,jenis,label,perlu_catatan FROM visit_finding_types WHERE is_active=1 ORDER BY jenis,urut,label');
 // Rentang Etika mengikuti aturan bulan berjalan, jadi HP pos baru menawarkan sampai −50 pada
 // bulan aturan baru mulai berlaku. Batas mutlak kolom tetap scoringRules.etikaMin.
 const aturan=ruleFinder(scoreRuleRows(db))(witaMonth(nowMs));
 const byKind=jenis=>types.filter(t=>t.jenis===jenis).map(t=>({kode:t.id,label:t.label,perluCatatan:jenis!=='teguran'||Number(t.perlu_catatan)===1}));
 const s=formSettings(db),r=guestReportRules;
 return {versi:2,teguranMaks:scoringRules.teguranMaks,catatanMin:scoringRules.catatanMin,
  etika:{min:Number(aturan.etika_min),max:scoringRules.etikaMaks,langkah:scoringRules.etikaLangkah},
  teguran:byKind('teguran'),berat:byKind('berat'),apresiasi:byKind('apresiasi'),
  petugas:all(db,'SELECT id,nama,keterangan FROM visit_assessors WHERE is_active=1 ORDER BY nama').map(a=>({id:a.id,nama:a.nama,keterangan:a.keterangan||''})),
  petunjuk:{idCard:s.petunjuk_id,seragam:s.petunjuk_seragam},
  laporan:{review:byKind('review'),komplain:byKind('komplain'),keteranganMin:r.keteranganMin,keteranganMaks:r.keteranganMaks,
   kronologiMin:r.kronologiMin,kronologiMaks:r.kronologiMaks,wisatawanMaks:r.wisatawanMaks,mundurHari:r.mundurHari}};
}

/* ---------------- Pelanggaran berat & apresiasi ---------------- */

export const flagStatuses=Object.freeze(['menunggu','disetujui','ditolak','dibatalkan']);
// Satu pengantaran tetap satu kejadian walau penilaiannya beberapa kali dikoreksi.
// Identitas ini disalin ke laporan sebelum rincian penilaian dilipat oleh retensi.
export function flagEventId(db,evaluationId){
 let id=evaluationId;
 const seen=new Set();
 for(;;){
  assert(!seen.has(id),'Rangkaian koreksi penilaian tidak valid.',409);seen.add(id);
  const existing=one(db,'SELECT event_id FROM visit_flags WHERE evaluation_id=? LIMIT 1',id);
  if(existing?.event_id)return existing.event_id;
  const evaluation=one(db,'SELECT koreksi_dari FROM visit_evaluations WHERE id=?',id);
  if(!evaluation?.koreksi_dari)return id;
  id=evaluation.koreksi_dari;
 }
}
// Versi Edge lama masih boleh menerima laporan di sela migrasi dan deployment.
// Telusuri hanya laporan tanpa event_id; UNION menghentikan data bersiklus yang
// mungkin berasal dari data lama. Laporan normal tidak perlu menelusuri rincian.
const flagLineage=where=>`WITH RECURSIVE flag_lineage(flag_id,evaluation_id,koreksi_dari) AS (
 SELECT f.id,f.evaluation_id,e.koreksi_dari FROM visit_flags f
 LEFT JOIN visit_evaluations e ON e.id=f.evaluation_id WHERE f.event_id IS NULL AND ${where}
 UNION
 SELECT l.flag_id,e.id,e.koreksi_dari FROM flag_lineage l JOIN visit_evaluations e ON e.id=l.koreksi_dari
), flag_roots AS (
 SELECT l.flag_id,coalesce(l.koreksi_dari,l.evaluation_id) AS event_id FROM flag_lineage l
 WHERE l.koreksi_dari IS NULL OR NOT EXISTS(SELECT 1 FROM visit_evaluations e WHERE e.id=l.koreksi_dari)
)`;
// Panggil sebelum retensi menghapus rincian agar laporan dari versi Edge lama juga
// mempertahankan identitas kejadian. Tidak mengubah keputusan atau riwayat audit.
export function resolveFlagEvents(db,through){
 return Number(run(db,`${flagLineage('f.wita_date<=?')}
  UPDATE visit_flags SET event_id=(SELECT r.event_id FROM flag_roots r WHERE r.flag_id=visit_flags.id)
  WHERE event_id IS NULL AND id IN(SELECT flag_id FROM flag_roots)`,through).changes);
}
const flagView=f=>({id:f.id,evaluationId:f.evaluation_id,jenis:f.jenis,kode:f.kode,label:f.label||f.kode,guideId:f.guide_id,guideName:f.guide_name,regu:f.regu||'',pos:Number(f.pos),
 tanggal:f.wita_date,waktu:f.evaluated_at,catatan:f.catatan,petugas:f.petugas_nama||'',status:f.status,keputusanCatatan:f.keputusan_catatan||'',
 diputuskanOleh:f.decided_by_name||'',diputuskanPada:f.decided_at||null,row_version:Number(f.row_version)});
const flagSelect=`SELECT f.*,t.label,g.regu,(SELECT username FROM users WHERE id=f.decided_by) AS decided_by_name FROM visit_flags f
 LEFT JOIN visit_finding_types t ON t.id=f.kode LEFT JOIN visit_guides g ON g.id=f.guide_id`;
export function flagList(db,q){
 const where=['f.wita_date>=?','f.wita_date<=?'],args=[q.from,q.to];
 if(q.status){assert(flagStatuses.includes(q.status),'Status laporan tidak valid.');where.push('f.status=?');args.push(q.status);}
 if(q.jenis){assert(['berat','apresiasi'].includes(q.jenis),'Jenis laporan tidak valid.');where.push('f.jenis=?');args.push(q.jenis);}
 const items=all(db,`${flagSelect} WHERE ${where.join(' AND ')} ORDER BY CASE WHEN f.status='menunggu' THEN 0 ELSE 1 END,f.wita_date DESC,f.evaluated_at DESC LIMIT ?`,...args,scoringRules.flagLimit).map(flagView);
 const counts=Object.fromEntries(flagStatuses.map(s=>[s,0]));
 for(const r of all(db,'SELECT status,count(*) AS n FROM visit_flags WHERE wita_date>=? AND wita_date<=? GROUP BY status',q.from,q.to))counts[r.status]=Number(r.n);
 const waiting=Number(one(db,"SELECT count(*) AS n FROM visit_flags WHERE status='menunggu'").n);
 return {items,counts,menunggu_semua:waiting,batas:scoringRules.flagLimit};
}
// Setujui / tolak laporan yang menunggu; "buka" mengembalikan keputusan ke menunggu
// (salah pilih). Semua tercatat di audit.
const decisionSnapshot=f=>({status:f.status,catatan:f.keputusan_catatan||'',diputuskan_oleh:f.decided_by||null,
 diputuskan_pada:f.decided_at||null,diperbarui_pada:f.updated_at,row_version:Number(f.row_version)});
export function decideFlag(db,user,b,audit){
 assert(['setujui','tolak','buka'].includes(b?.action),'Tindakan tidak valid.');
 const f=one(db,'SELECT * FROM visit_flags WHERE id=?',String(b.id||''));
 assert(f,'Laporan tidak ditemukan.',404);
 assert(Number(b.row_version)===Number(f.row_version),'Laporan sudah berubah. Muat ulang halaman.',409);
 const note=typeof b.catatan==='string'?b.catatan.trim():'';
 assert(note.length<=500,'Catatan keputusan maksimal 500 huruf.');
 const stamp=now();
 if(b.action==='buka'){
  assert(['disetujui','ditolak'].includes(f.status),'Laporan ini belum diputuskan.',409);
  run(db,"UPDATE visit_flags SET status='menunggu',decided_by=NULL,decided_at=NULL,keputusan_catatan=?,updated_at=?,row_version=row_version+1 WHERE id=? AND row_version=?",note,stamp,f.id,f.row_version);
 }else{
  assert(f.status==='menunggu',f.status==='dibatalkan'?'Laporan ini dibatalkan karena penilaiannya dikoreksi petugas pos.':'Laporan ini sudah diputuskan.',409);
  assert(b.action==='setujui'||note.length>=scoringRules.catatanMin,'Tulis alasan penolakan.');
  run(db,'UPDATE visit_flags SET status=?,decided_by=?,decided_at=?,keputusan_catatan=?,updated_at=?,row_version=row_version+1 WHERE id=? AND row_version=?',
   b.action==='setujui'?'disetujui':'ditolak',user.id,stamp,note,stamp,f.id,f.row_version);
 }
 const saved=one(db,`${flagSelect} WHERE f.id=?`,f.id);
 audit(db,user,'DECIDE','visit_flags',f.id,{tindakan:b.action,jenis:f.jenis,kode:f.kode,guide:f.guide_id,tanggal:f.wita_date,
  sebelum:decisionSnapshot(f),sesudah:decisionSnapshot(saved)},note);
 return flagView(saved);
}
// Laporan yang belum diputuskan ikut batal bila penilaiannya dikoreksi petugas pos.
export function cancelPendingFlags(db,evaluationId){
 return run(db,"UPDATE visit_flags SET status='dibatalkan',updated_at=?,row_version=row_version+1 WHERE evaluation_id=? AND status='menunggu'",now(),evaluationId).changes;
}
// Cacah KEJADIAN per guide pada rentang tanggal, bukan jumlah versi laporannya.
// Keputusan yang disetujui tetap berlaku saat ada koreksi; versi lain dari kejadian
// itu tidak memberi apresiasi tambahan. Bila belum ada persetujuan, kejadian yang
// punya laporan menunggu dihitung satu kali. event_id tetap ada setelah retensi.
export function flagCounts(db,from,to,until=null){
 const out=new Map();
 const where="f.wita_date>=? AND f.wita_date<=? AND f.status IN('menunggu','disetujui')"+(until?' AND f.evaluated_at<=?':'');
 const args=until?[from,to,until]:[from,to];
 for(const r of all(db,`${flagLineage(where)}
 SELECT guide_id,jenis,status,count(*) AS n FROM (
  SELECT f.guide_id,f.jenis,coalesce(f.event_id,r.event_id,f.evaluation_id) AS event_id,
   CASE WHEN max(CASE WHEN f.status='disetujui' THEN 1 ELSE 0 END)=1 THEN 'disetujui' ELSE 'menunggu' END AS status
  FROM visit_flags f LEFT JOIN flag_roots r ON r.flag_id=f.id
  WHERE ${where}
  GROUP BY f.guide_id,f.jenis,coalesce(f.event_id,r.event_id,f.evaluation_id)
 ) AS events GROUP BY guide_id,jenis,status`,...args,...args)){
  let g=out.get(r.guide_id);if(!g){g={berat:{disetujui:0,menunggu:0},apresiasi:{disetujui:0,menunggu:0}};out.set(r.guide_id,g);}
  g[r.jenis][r.status]=Number(r.n);
 }
 return out;
}

/* ---------------- Review wisatawan (positif & negatif) dan komplain ---------------- */

// Catatan diterima dari HP pos lewat ingestGuestReports (visit-data.mjs) dan, sejak
// 14 Desember 2026, juga diisi manual staff Pengelolaan Kunjungan lewat menu Review di portal
// (sumber 'portal'): review dari kartu QR di pos atau pengaduan langsung wisatawan ke petugas.
// Keduanya masuk satu daftar dan tetap diputuskan Pengelola sebelum berdampak ke nilai.
// Data wisatawan (nama, asal, kontak) hanya untuk Pengelola Kunjungan (`pribadi`).
const guestReportSelect=`SELECT r.*,t.label,g.regu,(SELECT username FROM users WHERE id=r.decided_by) AS decided_by_name FROM visit_guest_reports r
 LEFT JOIN visit_finding_types t ON t.id=r.kode LEFT JOIN visit_guides g ON g.id=r.guide_id`;
const guestReportView=(r,pribadi)=>({id:r.id,jenis:r.jenis,jenisAwal:r.jenis_awal,kode:r.kode,label:r.label||r.kode,guideId:r.guide_id,guideName:r.guide_name,regu:r.regu||'',
 pos:Number(r.pos),sumber:r.sumber||'pos',tanggal:r.wita_date,waktu:r.recorded_at,keterangan:r.keterangan,kronologi:r.kronologi||'',
 wisatawan:pribadi?{nama:r.wisatawan_nama||'',asal:r.wisatawan_asal||'',kontak:r.wisatawan_kontak||''}:null,
 petugas:r.petugas_nama,status:r.status,potongan:r.potongan==null?null:Number(r.potongan),tambahan:r.tambahan==null?null:Number(r.tambahan),klarifikasi:r.klarifikasi||'',
 keputusanCatatan:r.keputusan_catatan||'',diputuskanOleh:r.decided_by_name||'',diputuskanPada:r.decided_at||null,row_version:Number(r.row_version)});
export function guestReportList(db,q,{pribadi=false}={}){
 const where=['r.wita_date>=?','r.wita_date<=?'],args=[q.from,q.to];
 if(q.status){assert(guestReportStatuses.includes(q.status),'Status catatan tidak valid.');where.push('r.status=?');args.push(q.status);}
 if(q.jenis){assert(guestReportKinds.includes(q.jenis),'Jenis catatan tidak valid.');where.push('r.jenis=?');args.push(q.jenis);}
 const limit=q.limit??guestReportRules.listLimit,offset=q.offset??0;
 const items=all(db,`${guestReportSelect} WHERE ${where.join(' AND ')} ORDER BY CASE WHEN r.status='menunggu' THEN 0 ELSE 1 END,r.wita_date DESC,r.recorded_at DESC,r.id LIMIT ? OFFSET ?`,...args,limit,offset)
  .map(r=>guestReportView(r,pribadi));
 const counts=Object.fromEntries(guestReportStatuses.map(s=>[s,0]));
 let versi=0;
 for(const r of all(db,'SELECT status,count(*) AS n,sum(row_version) AS versions FROM visit_guest_reports WHERE wita_date>=? AND wita_date<=? GROUP BY status',q.from,q.to)){
  counts[r.status]=Number(r.n);
  versi+=Number(r.versions);
 }
 const waiting=Object.fromEntries(guestReportKinds.map(k=>[k,0]));
 for(const r of all(db,"SELECT jenis,count(*) AS n FROM visit_guest_reports WHERE status='menunggu' GROUP BY jenis"))if(r.jenis in waiting)waiting[r.jenis]=Number(r.n);
 // Jenis aktif per kelompok, untuk isian manual staff dan untuk memindahkan catatan antarjenis.
 const types=all(db,"SELECT id,jenis,label FROM visit_finding_types WHERE jenis IN('positif','review','komplain') AND is_active=1 ORDER BY jenis,urut,label");
 const jenis=Object.fromEntries(guestReportKinds.map(k=>[k,types.filter(t=>t.jenis===k).map(t=>({kode:t.id,label:t.label}))]));
 const total=q.jenis?Number(one(db,`SELECT count(*) AS n FROM visit_guest_reports r WHERE ${where.join(' AND ')}`,...args).n)
  :q.status?counts[q.status]:Object.values(counts).reduce((sum,n)=>sum+n,0);
 const s=formSettings(db);
 return {items,total,versi,more:offset+items.length<total,counts,menunggu_semua:Object.values(waiting).reduce((sum,n)=>sum+n,0),menunggu_jenis:waiting,
  batas:limit,pot_review:s.pot_review,poin_positif:s.poin_positif,mundur_hari:guestReportRules.mundurHariPortal,jenis};
}
const guestDecisionSnapshot=r=>({status:r.status,jenis:r.jenis,kode:r.kode,potongan:r.potongan==null?null:Number(r.potongan),tambahan:r.tambahan==null?null:Number(r.tambahan),klarifikasi:r.klarifikasi||'',
 catatan:r.keputusan_catatan||'',diputuskan_oleh:r.decided_by||null,diputuskan_pada:r.decided_at||null,diperbarui_pada:r.updated_at,row_version:Number(r.row_version)});
// setujui : besar dampaknya TIDAK lagi diisi Pengelola (pemilik, 14 Desember 2026). Angka
//           diambil dari Aturan Nilai saat keputusan diambil lalu dibekukan di catatan, jadi
//           keputusan lama tidak ikut berubah bila angkanya diubah kemudian:
//             positif  → tambahan = poin_positif (bawaan 200);
//             review   → potongan = pot_review (bawaan 50);
//             komplain → tanpa angka; klarifikasi guide wajib dicatat lebih dulu (atau catatan
//                        bahwa guide tidak menanggapi). Dampaknya menghapus perolehan nilai
//                        guide pada minggu tanggal kejadian (lihat guestReportEffects).
// tolak   : alasan wajib. buka: keputusan kembali menunggu (salah pilih).
// pindah  : antarjenis (positif / review negatif / komplain) selama masih menunggu, dengan
//           jenis keluhan dipilih ulang dari daftar tujuan.
export function decideGuestReport(db,user,b,audit){
 assert(['setujui','tolak','buka','pindah'].includes(b?.action),'Tindakan tidak valid.');
 const r=one(db,'SELECT * FROM visit_guest_reports WHERE id=?',String(b.id||''));
 assert(r,'Catatan tidak ditemukan.',404);
 assert(Number(b.row_version)===Number(r.row_version),'Catatan sudah berubah. Muat ulang halaman.',409);
 const trimText=(value,max,label)=>{const v=typeof value==='string'?value.trim():'';assert(v.length<=max,`${label} maksimal ${max} huruf.`);return v;};
 const note=trimText(b.catatan,500,'Catatan keputusan'),stamp=now(),R=guestReportRules;
 if(b.action==='buka'){
  assert(['disetujui','ditolak'].includes(r.status),'Catatan ini belum diputuskan.',409);
  run(db,"UPDATE visit_guest_reports SET status='menunggu',potongan=NULL,tambahan=NULL,decided_by=NULL,decided_at=NULL,keputusan_catatan=?,updated_at=?,row_version=row_version+1 WHERE id=? AND row_version=?",note,stamp,r.id,r.row_version);
 }else{
  assert(r.status==='menunggu','Catatan ini sudah diputuskan. Buka kembali dulu bila perlu diubah.',409);
  if(b.action==='pindah'){
   const target=String(b.jenis||'');
   assert(guestReportKinds.includes(target)&&target!==r.jenis,`Pilih jenis tujuan: ${guestReportKinds.filter(k=>k!==r.jenis).map(k=>guestReportKindLabels[k].toLowerCase()).join(' atau ')}.`);
   const type=one(db,'SELECT id,jenis FROM visit_finding_types WHERE id=? AND is_active=1',String(b.kode||''));
   assert(type&&type.jenis===target,`Pilih jenis ${guestReportKindLabels[target].toLowerCase()} yang aktif.`);
   run(db,'UPDATE visit_guest_reports SET jenis=?,kode=?,keputusan_catatan=?,updated_at=?,row_version=row_version+1 WHERE id=? AND row_version=?',target,type.id,note,stamp,r.id,r.row_version);
  }else if(b.action==='tolak'){
   assert(note.length>=R.klarifikasiMin,'Tulis alasan penolakan.');
   const klarifikasi=trimText(b.klarifikasi??r.klarifikasi,R.klarifikasiMaks,'Klarifikasi guide');
   run(db,"UPDATE visit_guest_reports SET status='ditolak',potongan=NULL,tambahan=NULL,klarifikasi=?,decided_by=?,decided_at=?,keputusan_catatan=?,updated_at=?,row_version=row_version+1 WHERE id=? AND row_version=?",
    klarifikasi,user.id,stamp,note,stamp,r.id,r.row_version);
  }else{
   // Besarnya diambil dari Aturan Nilai saat ini, bukan dari layar: kiriman `potongan` dari
   // ruang kerja versi sebelumnya sengaja diabaikan supaya angkanya satu sumber.
   const settings=formSettings(db);
   const klarifikasi=trimText(b.klarifikasi??r.klarifikasi,R.klarifikasiMaks,'Klarifikasi guide');
   if(r.jenis==='komplain')assert(klarifikasi.length>=R.klarifikasiMin,'Catat klarifikasi guide dulu (atau tulis bahwa guide tidak menanggapi), lalu setujui komplain.');
   const potongan=r.jenis==='review'?settings.pot_review:null,tambahan=r.jenis==='positif'?settings.poin_positif:null;
   run(db,"UPDATE visit_guest_reports SET status='disetujui',potongan=?,tambahan=?,klarifikasi=?,decided_by=?,decided_at=?,keputusan_catatan=?,updated_at=?,row_version=row_version+1 WHERE id=? AND row_version=?",
    potongan,tambahan,klarifikasi,user.id,stamp,note,stamp,r.id,r.row_version);
  }
 }
 const saved=one(db,`${guestReportSelect} WHERE r.id=?`,r.id);
 audit(db,user,'DECIDE','visit_guest_reports',r.id,{tindakan:b.action,jenis:saved.jenis,guide:r.guide_id,tanggal:r.wita_date,
  sebelum:guestDecisionSnapshot(r),sesudah:guestDecisionSnapshot(saved)},note);
 return guestReportView(saved,true);
}
// Dampak per guide pada rentang tanggal kejadian: review positif, review negatif, dan komplain
// yang disetujui (poin dan potongannya dijumlahkan) serta yang masih menunggu (hanya diberi
// keterangan). `komplain.tanggal` berisi tanggal kejadian komplain yang disetujui: pemanggil
// memakainya untuk menghapus perolehan nilai guide pada minggu Senin–Minggu tanggal itu
// (keputusan pemilik 14 Desember 2026). Minggu yang melewati batas rentang dipotong ke rentang,
// karena seluruh rekap modul ini memang dibatasi tanggal kejadian [from,to].
// `until` (ISO) membatasi pada catatan yang sudah dicatat sampai waktu itu (pembanding laporan).
export const emptyGuestEffect=()=>({positif:{disetujui:0,menunggu:0,tambahan:0},review:{disetujui:0,menunggu:0,potongan:0},komplain:{disetujui:0,menunggu:0,tanggal:[]}});
export function guestReportEffects(db,from,to,until=null){
 const out=new Map();
 const time=until?' AND recorded_at<=?':'';
 const args=until?[from,to,until]:[from,to];
 const effectFor=id=>{let g=out.get(id);if(!g){g=emptyGuestEffect();out.set(id,g);}return g;};
 for(const r of all(db,`SELECT guide_id,jenis,status,count(*) AS n,coalesce(sum(potongan),0) AS potongan,coalesce(sum(tambahan),0) AS tambahan FROM visit_guest_reports
  WHERE wita_date>=? AND wita_date<=? AND status IN('menunggu','disetujui')${time} GROUP BY guide_id,jenis,status`,...args)){
  const g=effectFor(r.guide_id);
  if(!(r.jenis in g))continue;
  g[r.jenis][r.status]=Number(r.n);
  if(r.status!=='disetujui')continue;
  if(r.jenis==='review')g.review.potongan=Number(r.potongan);
  if(r.jenis==='positif')g.positif.tambahan=Number(r.tambahan);
 }
 for(const r of all(db,`SELECT DISTINCT guide_id,wita_date FROM visit_guest_reports
  WHERE jenis='komplain' AND status='disetujui' AND wita_date>=? AND wita_date<=?${time} ORDER BY wita_date`,...args)){
  effectFor(r.guide_id).komplain.tanggal.push(r.wita_date);
 }
 return out;
}
// Catatan per petugas pos pada rentang tanggal kejadian, untuk memantau patokan antarpetugas
// (siapa yang jauh lebih sering mencatat, atau sering ditolak Pengelola).
export function guestReportsByAssessor(db,from,to){
 return all(db,`SELECT petugas_nama AS nama,pos,jenis,status,count(*) AS n FROM visit_guest_reports
  WHERE wita_date>=? AND wita_date<=? AND coalesce(sumber,'pos')='pos' GROUP BY petugas_nama,pos,jenis,status`,from,to);
}
// Besar dampak review yang dipakai saat Pengelola menyetujui: potongan review negatif dan poin
// review positif. Keputusan yang sudah diambil tidak ikut berubah — angkanya dibekukan di
// catatan masing-masing saat disetujui.
export function saveGuestReportSettings(db,user,b,audit){
 const R=guestReportRules,before=formSettings(db);
 const value=(key,label,min,max,fallback)=>{
  const raw=b?.[key];if(raw===undefined)return fallback;
  const n=Number(raw);
  assert(raw!==''&&raw!=null&&Number.isInteger(n)&&n>=min&&n<=max,`${label} harus bilangan bulat ${min}–${max}.`);
  return n;};
 const potReview=value('pot_review','Potongan review negatif',1,R.potonganMaks,before.pot_review);
 const poinPositif=value('poin_positif','Poin review positif',1,R.poinMaks,before.poin_positif);
 update(db,'visit_form_settings',1,b.row_version,{pot_review:potReview,poin_positif:poinPositif,updated_by:user.id});
 audit(db,user,'UPDATE','visit_form_settings','1',{pot_review:potReview,poin_positif:poinPositif,
  sebelumnya:{pot_review:before.pot_review,poin_positif:before.poin_positif}});
 return formSettings(db);
}
// Nama pencatat untuk isian manual staff: nama pegawai bila tertaut, selain itu username.
const portalRecorderName=(db,user)=>{
 const row=one(db,'SELECT e.full_name AS nama,u.username FROM users u LEFT JOIN employees e ON e.id=u.employee_id WHERE u.id=?',user.id);
 return String(row?.nama||row?.username||user.username||'Portal').slice(0,120);
};
// Isian manual staff Pengelolaan Kunjungan lewat menu Review di portal (pemilik, 14 Desember
// 2026): review positif/negatif dari kartu QR yang dipasang di tiap pos atau pengaduan langsung
// wisatawan kepada petugas, dan komplain yang dicatat petugas berakses portal. Masuk sebagai
// `menunggu` persis seperti catatan dari HP pos, jadi tetap diputuskan Pengelola lebih dulu.
export function saveGuestReport(db,user,b,audit,nowMs=Date.now()){
 const R=guestReportRules,jenis=String(b?.jenis||'');
 assert(guestReportKinds.includes(jenis),`Pilih jenis catatan: ${guestReportKinds.map(k=>guestReportKindLabels[k].toLowerCase()).join(', ')}.`);
 const type=one(db,'SELECT id,jenis FROM visit_finding_types WHERE id=? AND is_active=1',String(b.kode||''));
 assert(type&&type.jenis===jenis,`Pilih jenis ${guestReportKindLabels[jenis].toLowerCase()} yang aktif.`);
 const guide=one(db,'SELECT id,name FROM visit_guides WHERE id=?',String(b.guideId||''));
 assert(guide,'Guide tidak ditemukan di Data Guide.',404);
 const pos=Number(b.pos);
 assert(pos===1||pos===3,'Pilih pos tempat review atau komplain itu diterima (Pos 1 atau Pos 3).');
 const day=String(b.tanggal||''),hariIni=witaDay(nowMs);
 assert(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(day),'Tanggal pengantaran tidak valid.');
 assert(day<=hariIni,'Tanggal pengantaran tidak boleh di masa depan.');
 assert(day>=shiftDay(hariIni,-R.mundurHariPortal),`Tanggal pengantaran paling lama ${R.mundurHariPortal} hari ke belakang.`);
 const text=(value,min,max,label)=>{
  const v=typeof value==='string'?value.trim().replace(/\s+/g,' '):'';
  assert(v.length<=max,`${label} maksimal ${max} huruf.`);
  assert(v.length>=min,min?`${label} wajib diisi (${min}–${max} huruf).`:'');
  return v;};
 const keterangan=text(b.keterangan,R.keteranganMin,R.keteranganMaks,jenis==='positif'?'Isi review':'Isi review atau keluhan');
 const kronologi=text(b.kronologi,jenis==='komplain'?R.kronologiMin:0,R.kronologiMaks,'Kronologi');
 const guest=key=>text(b?.wisatawan?.[key],0,R.wisatawanMaks,'Data wisatawan');
 const stamp=now();
 const saved=insert(db,'visit_guest_reports',{jenis,jenis_awal:jenis,kode:type.id,guide_id:guide.id,guide_name:guide.name,pos,sumber:'portal',
  wita_date:day,recorded_at:stamp,received_at:stamp,keterangan,kronologi,
  wisatawan_nama:guest('nama'),wisatawan_asal:guest('asal'),wisatawan_kontak:guest('kontak'),
  petugas_id:user.id,petugas_nama:portalRecorderName(db,user),status:'menunggu'});
 audit(db,user,'CREATE','visit_guest_reports',saved.id,{jenis,kode:type.id,guide:guide.id,tanggal:day,pos,sumber:'portal'});
 return guestReportView(one(db,`${guestReportSelect} WHERE r.id=?`,saved.id),true);
}
