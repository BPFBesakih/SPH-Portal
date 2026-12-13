import {api,post,permitted,refresh,state} from './api.js';
import {esc,icon,toast,dialog,formDialog,localToday,formatDate,formatTime,number} from './ui.js';
import {createXlsx} from './xlsx-export.js';
import {encodeQR} from './vendor/qr.js';
import {readGuideFile,readHistoryFile,historyParts} from './visit-import.js';
import {mountTrend,rangeLabel} from './visit-trend.js';

// Ruang kerja Pengelolaan Kunjungan. Penilaian guide masuk dari tautan pos ke basis
// data portal, lalu disalin otomatis ke spreadsheet tahunan di Google Drive portal.
// Rincian penilaian disimpan 6 minggu; periode lebih lama dihitung dari rekap harian,
// rinciannya di spreadsheet. Riwayat NilaiGuide masuk sekali lewat migrasi awal
// (kartu di Laporan & Ekspor); aplikasi dan spreadsheet NilaiGuide tidak disentuh.
// Nilai pengantaran = 100 − potongan (keputusan pemilik 11 November 2026): petugas pos
// mencatat fakta, bobot potongan diatur per bulan di Aturan Nilai, dan laporan
// pelanggaran berat/apresiasi diputuskan Pengelola di Verifikasi.
// Review wisatawan & komplain (23 November 2026, diperbarui 14 Desember 2026): dicatat petugas
// lewat menu HP pos atau diisi staff di menu Review, lalu diputuskan Pengelola di sana. Review
// positif menambah nilai akhir bulan itu, review negatif memotongnya, dan komplain menghapus
// perolehan nilai pada minggu tanggal kejadian. Pelanggaran berat terverifikasi tetap menghapus
// nilai satu bulan penuh dan mengeluarkan guide dari peringkat. Ambang layak reward ditiadakan:
// peringkat memakai nilai akhir, syarat yang tersisa hanya minimal pengantaran.
export const visitTitles={
 visits:'Dashboard Kunjungan',
 'visits-guides':'Data Guide',
 'visits-records':'Penilaian Guide',
 'visits-flags':'Verifikasi Laporan',
 'visits-reviews':'Review Guide & Komplain',
 'visits-links':'Tautan Pos',
 'visits-scoring':'Aturan Nilai',
 'visits-reports':'Laporan & Ekspor Kunjungan'
};
export const visitRoutes=Object.keys(visitTitles);
export const visitNav=[
 ['visits','Dashboard','dashboard','visits.dashboard.read'],
 ['visits-guides','Data Guide','idcard','visits.guides.read'],
 ['visits-records','Penilaian','star','visits.records.read'],
 ['visits-flags','Verifikasi','flag','visits.dashboard.read'],
 ['visits-reviews','Review','spark','visits.dashboard.read'],
 ['visits-links','Tautan Pos','link','visits.forms.read'],
 ['visits-scoring','Aturan Nilai','sliders','visits.dashboard.read'],
 ['visits-reports','Laporan & Ekspor','chart','visits.reports.read']
];
const firstOfMonth=()=>localToday().slice(0,8)+'01';
const shiftDay=(day,days)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
const M={from:firstOfMonth(),to:localToday(),month:localToday().slice(0,7),overview:null,activity:null,sheet:null,guides:[],guideQuery:'',guideKategori:'',guideRegu:'',guideAktif:'1',
 records:[],recordsMore:false,recordsTotal:0,recordsFolded:null,recordFilter:{pos:'',regu:'',status:''},links:null,report:null,reportMode:null,reportDay:null,reportWeek:null,trendScope:'hari',
 flags:null,guestReports:null,flagFrom:shiftDay(localToday(),-90),flagTo:localToday(),flagStatus:'menunggu',flagJenis:'',scoring:null,
 reviewFrom:shiftDay(localToday(),-90),reviewTo:localToday(),reviewStatus:'',reviewJenis:''};
const regu=['A1','A2','D1','D2'];
const head=(title,note,actions='')=>`<div class="page-heading"><div><h1>${esc(title)}</h1><p>${esc(note)}</p></div><div class="actions">${actions}</div></div>`;
const btn=(label,visit,ico='plus',kind='primary',extra='')=>`<button type="button" class="button ${kind}" data-visit="${visit}" ${extra}>${icon(ico)}<span>${esc(label)}</span></button>`;
const card=(title,sub,body,actions='')=>`<section class="card"><header class="card-header"><div><h2>${esc(title)}</h2>${sub?`<p>${esc(sub)}</p>`:''}</div>${actions?`<div class="actions">${actions}</div>`:''}</header>${body}</section>`;
const table=(heads,rows,empty='Belum ada data sesuai saringan.')=>`<div class="table-wrap"><table><thead><tr>${heads.map(h=>`<th scope="col">${h?esc(h):'<span class="sr-only">Aksi</span>'}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.join(''):`<tr><td colspan="${heads.length}" class="muted">${esc(empty)}</td></tr>`}</tbody></table></div>`;
const stat=(label,value,detail='')=>`<section class="stat-card visit-stat"><div class="stat-top"><span>${esc(label)}</span></div><div class="stat-value">${value==null?'—':esc(String(value))}</div>${detail?`<div class="stat-bottom"><span>${esc(detail)}</span></div>`:''}</section>`;
const pct=v=>v==null?'—':`${(v*100).toLocaleString('id-ID',{maximumFractionDigits:1})}%`;
const dec=(v,d=2)=>v==null?'—':Number(v).toLocaleString('id-ID',{minimumFractionDigits:d,maximumFractionDigits:d});
const signed=v=>v>0?`+${v}`:String(v);
// Etika: jumlah dengan tanda (+3, −2, 0) dan rata-rata per pengantaran (+0,15).
const etikaSum=v=>v==null?'—':v>0?`+${number(v)}`:v<0?`−${number(-v)}`:'0';
const etikaAvg=v=>v==null?'—':`${v>0?'+':v<0?'−':''}${Math.abs(v).toLocaleString('id-ID',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const uniformLabel={'-1':'Tidak sesuai','1':'Sesuai','2':'Bagus'};
// Dua pilihan sejak 14 Desember 2026; 'kurang' hanya muncul pada penilaian sebelum itu.
const seragamLabel={lengkap:'Sesuai',kurang:'Kurang lengkap',tidak:'Tidak sesuai'};
const score=v=>v==null?'—':Number(v).toLocaleString('id-ID',{maximumFractionDigits:1});
const rewardBadge={layak:['positive','Masuk peringkat'],gugur:['negative','Gugur'],bawah:['warm','Di bawah ambang'],kurang:['neutral','Belum cukup data']};
// Gugur karena komplain atau pelanggaran berat (keduanya menghapus nilai bulan itu). portal-api
// sebelum 23 November tidak mengirim `sebab`; saat itu gugur hanya karena pelanggaran berat.
const gugurLabel={komplain:'Gugur — komplain',berat:'Gugur — pelanggaran berat'};
const rewardLabel=g=>g.status==='gugur'?gugurLabel[g.sebab]||gugurLabel.berat:(rewardBadge[g.status]||[null,g.status])[1];
const pendingNote=g=>[g.beratMenunggu?`${number(g.beratMenunggu)} laporan berat`:'',g.komplainMenunggu?`${number(g.komplainMenunggu)} komplain`:'',g.reviewMenunggu?`${number(g.reviewMenunggu)} review negatif`:'',g.positifMenunggu?`${number(g.positifMenunggu)} review positif`:''].filter(Boolean).join(', ');
const rewardCell=g=>{if(!g.status)return '—';const [kind]=rewardBadge[g.status]||['neutral'];const wait=pendingNote(g);return `<span class="badge ${kind}" title="${esc(g.alasan||'')}">${esc(rewardLabel(g))}</span>${wait?`<br><span class="muted text-small">${esc(wait)} menunggu</span>`:''}`;};
// Jumlah yang mungkin belum dikirim portal-api versi sebelumnya: tampil "—", bukan NaN.
const count=v=>v==null?'—':number(v);
const positifCell=g=>g.positif==null?'—':`${number(g.positif)}${g.poinPositif?` <span class="muted text-small">(+${number(g.poinPositif)})</span>`:''}${g.positifMenunggu?`<br><span class="muted text-small">${number(g.positifMenunggu)} menunggu</span>`:''}`;
const reviewCell=g=>g.review==null?'—':`${number(g.review)}${g.potonganReview?` <span class="muted text-small">(−${number(g.potonganReview)})</span>`:''}${g.reviewMenunggu?`<br><span class="muted text-small">${number(g.reviewMenunggu)} menunggu</span>`:''}`;
const komplainCell=g=>g.komplain==null?'—':`${number(g.komplain)}${g.hariDihapus?`<br><span class="muted text-small">perolehan ${number(g.hariDihapus)} hari dihapus</span>`:''}${g.komplainMenunggu?`<br><span class="muted text-small">${number(g.komplainMenunggu)} menunggu</span>`:''}`;
const rankCell=r=>r.peringkat==null?'<span class="muted" title="Nilai bulan ini dihapus karena pelanggaran berat terverifikasi">—</span>':number(r.peringkat);
// Ringkasan potongan yang dipakai, mis. "tanpa ID −20 · kurang lengkap −10 · …". Etika
// ditambahkan langsung ke nilai (Etika menggantikan teguran sejak 17 November 2026). Rentang
// Etika tidak ditulis per bulan: sejak 6 Desember 2026 hanya 0…−10, tetapi plus yang
// tersimpan sebelumnya tetap dihitung, jadi laporan bulan lama masih bisa memuatnya.
// Patokan Etika (pemilik, 18 November 2026, tanpa plus sejak 6 Desember 2026); teks yang
// sama tampil di formulir HP pos.
const etikaPatokan='0 = standar (tertib, tidak ada catatan khusus). Minus hanya untuk perilaku yang perlu ditegur, bukan untuk seragam atau ID-Card yang sudah dinilai sendiri. Tidak ada plus: perilaku yang benar-benar menonjol, mis. menolong wisatawan, dicatat lewat Apresiasi.';
const ruleLine=r=>r?`tanpa ID −${r.pot_id} · seragam tidak sesuai −${r.pot_tidak}`:'';
const monthLabel=m=>formatDate(m+'-01',{month:'long',year:'numeric'});
const when=t=>t?`${formatDate(t)} ${formatTime(t)}`:'—';
const range=()=>`from=${M.from}&to=${M.to}`;
const filters=(extra='')=>`<div class="toolbar"><label class="field"><span>Dari tanggal</span><input type="date" data-visit-field="from" value="${esc(M.from)}" max="${localToday()}"></label><label class="field"><span>Sampai tanggal</span><input type="date" data-visit-field="to" value="${esc(M.to)}" max="${localToday()}"></label>${extra}${btn('Terapkan','apply','filter','outlined')}</div>`;
function unavailable(title,error,periodControls=filters){
 const denied=error?.status===403,period=error?.status===422;
 return `${head(title,'Penilaian guide dari tautan pos, tersimpan di portal.')}<div class="notice ${period?'':'warning'}">${icon(period?'calendar':'incident')}<div><strong>${esc(denied?'Akses ditolak':period?'Periode perlu disesuaikan':'Data kunjungan belum dapat dimuat')}</strong><p>${esc(error?.message||'Coba lagi beberapa saat lagi.')}</p></div></div>${period?periodControls():`<div class="actions">${btn('Coba lagi','retry','refresh','outlined')}</div>`}`;
}
// Ringkasan status salinan spreadsheet untuk Dashboard dan Tautan Pos.
function sheetLine(s){
 if(!s)return '';
 const pending=s.pending+s.dirty;
 if(s.last_error)return `<div class="notice warning">${icon('incident')}<div><strong>Salinan spreadsheet tertunda</strong><p>${esc(s.last_error)}</p><p class="muted">${number(pending)} baris menunggu disalin. Penilaian tetap aman di portal dan tidak ada yang dihapus sampai tersalin.</p></div></div>`;
 return `<p class="muted visit-note">${icon('document')} Salinan spreadsheet: ${s.last_success_at?`terakhir tersinkron ${esc(when(s.last_success_at))}`:'belum pernah tersinkron'}${pending?` · ${number(pending)} baris menunggu`:' · semua baris sudah tersalin'}.</p>`;
}

/* ---------- Dashboard ---------- */
const rankMetric={
 // Satu bulan: nilai akhir (sesudah potongan review negatif); rentang lain: nilai pengantaran.
 nilai:['Nilai',r=>score(r.nilaiAkhir??r.nilai)],
 komplain:['Komplain',r=>`${number(r.komplain)}${r.hariDihapus?` (perolehan ${number(r.hariDihapus)} hari dihapus)`:''}`],
 review:['Potongan review',r=>`−${number(r.potonganReview)} (${number(r.review)} review)`],
 positif:['Poin review positif',r=>`+${number(r.poinPositif)} (${number(r.positif)} review)`],
 tanpaId:['Tanpa ID',r=>`${number(r.tanpaId)} (${pct(r.porsiTanpaId)})`],
 seragam:['Seragam bermasalah',r=>`${number(r.kurangLengkap+r.tidakBerseragam)} (${pct(r.porsiSeragam)})`],
 etika:['Etika rata-rata',r=>`${etikaAvg(r.etikaRata)} (jumlah ${etikaSum(r.etika)})`],
 berat:['Pelanggaran berat',r=>number(r.berat)]};
function rankTable(title,rows,metric,note=''){
 const [label,value]=rankMetric[metric];
 return card(title,note,table(['#','Guide','Regu','Pengantaran',label],rows.map(r=>`<tr><td>${number(r.peringkat)}</td><td><strong>${esc(r.nama)}</strong><br><span class="muted text-small">${esc(r.guideId)}</span></td><td>${esc(r.regu)}</td><td>${number(r.antar)}</td><td><strong>${value(r)}</strong></td></tr>`),'Belum ada guide yang memenuhi.'));
}
const figureCells=r=>`<td>${number(r.pengantaran)}</td><td><strong>${score(r.nilai)}</strong></td><td>${pct(r.persenId)}</td><td>${pct(r.persenSeragam)}</td><td>${etikaAvg(r.etikaRata)}</td>`;
const figureHeads=['Pengantaran','Nilai','% ID terpasang','% seragam lengkap','Etika rata-rata'];
// Per petugas: angka penilaian pos + review negatif/komplain yang dicatat (termasuk yang ditolak).
const assessorHasReports=rows=>rows.some(r=>r.review!==undefined);
const assessorReportCells=r=>`<td>${count(r.review)}</td><td>${count(r.komplain)}</td><td>${count(r.laporanDitolak)}</td>`;
const assessorReportHeads=['Review dicatat','Komplain dicatat','Ditolak Pengelola'];
const periodNote=d=>d.periode?.bulan_ringkasan?.length?` Bulan ${d.periode.bulan_ringkasan.map(m=>formatDate(m+'-01',{month:'long',year:'numeric'})).join(', ')} memakai ringkasan bulanan; rincian sampai ${formatDate(d.periode.folded_through)} ada di spreadsheet.`:'';
function ruleNote(d){
 const a=d.aturan;if(!a)return '';
 const months=a.per_bulan||[],same=months.every(m=>ruleLine(m)===ruleLine(a));
 return same?`Nilai pengantaran = 100 − potongan + Etika (${ruleLine(a)}).`:`Nilai pengantaran = 100 − potongan + Etika, dengan aturan bulan masing-masing: ${months.map(m=>`${monthLabel(m.bulan)}: ${ruleLine(m)}`).join('; ')}.`;
}
// Catatan review/komplain yang menunggu, untuk pemberitahuan di Dashboard dan Laporan.
const reportWaiting=s=>({positif:s.laporan?.positif?.menunggu||0,review:s.laporan?.review.menunggu||0,komplain:s.laporan?.komplain.menunggu||0});
function waitingText(s){
 const w=reportWaiting(s);
 return [s.berat.menunggu?`${number(s.berat.menunggu)} pelanggaran berat`:'',s.apresiasi?.menunggu?`${number(s.apresiasi.menunggu)} apresiasi`:'',
  w.komplain?`${number(w.komplain)} komplain`:'',w.review?`${number(w.review)} review negatif`:'',w.positif?`${number(w.positif)} review positif`:''].filter(Boolean).join(', ');
}
function reportStatsCards(s,statCard){
 if(!s.laporan)return '';
 const p=s.laporan.positif,r=s.laporan.review,k=s.laporan.komplain;
 return (p?statCard('Review positif disetujui',number(p.disetujui),`tambahan nilai akhir ${number(p.tambahan)} poin${p.menunggu?` · ${number(p.menunggu)} menunggu`:''}`):'')+
  statCard('Review negatif disetujui',number(r.disetujui),`potongan nilai akhir ${number(r.potongan)} poin${r.menunggu?` · ${number(r.menunggu)} menunggu`:''}`)+
  statCard('Komplain disetujui',number(k.disetujui),`perolehan satu minggu dihapus${k.menunggu?` · ${number(k.menunggu)} menunggu`:''}`);
}
function dashboard(){
 const d=M.overview,s=d.ringkasan,p=d.peringkat,a=d.aturan;
 const activity=(M.activity?.items||[]).map(x=>`<tr><td>${esc(x.label)}</td><td>${x.last_received_at?when(x.last_received_at):'Belum ada kiriman'}</td><td>${number(x.accepted_24h)}</td><td>${number(x.rejected_24h)}</td></tr>`);
 const w=reportWaiting(s),waiting=s.berat.menunggu+s.apresiasi.menunggu+w.review+w.komplain,withReports=assessorHasReports(d.perPetugas||[]);
 const petugas=(d.perPetugas||[]).map(r=>`<tr><td>${r.petugas?esc(r.petugas):'<span class="muted">Tanpa nama petugas</span>'}</td><td>${esc(r.pos.map(x=>'Pos '+x).join(', '))}</td>${figureCells(r)}${withReports?assessorReportCells(r):''}</tr>`);
 return `${head('Dashboard Kunjungan',`Penilaian guide ${formatDate(d.from)} – ${formatDate(d.to)}. ${ruleNote(d)}`)}${filters()}
 ${waiting?`<div class="notice warning">${icon('incident')}<div><strong>${number(waiting)} laporan menunggu keputusan</strong><p>${esc(waitingText(s))} belum diputuskan Pengelola Kunjungan. Semuanya baru berdampak setelah disetujui: pelanggaran berat menghapus nilai bulan itu, komplain menghapus perolehan satu minggu, review positif menambah dan review negatif memotong nilai akhir.</p><p><a href="#visits-flags">Buka Verifikasi</a> · <a href="#visits-reviews">Buka Review</a></p></div></div>`:''}
 <div class="stats-grid balance-last">${stat('Pengantaran',number(s.pengantaran),`${number(s.hariDinilai)} hari berpenilaian`)}${stat('Guide dinilai',number(s.guideDinilai),`dari ${number(s.guideAktif)} guide aktif`)}${stat('Nilai rata-rata',score(s.nilai),'100 − potongan + Etika per pengantaran')}${stat('ID terpasang',pct(s.persenId),`${number(s.tanpaId)} kali tanpa ID`)}${stat('Seragam lengkap',pct(s.persenSeragam),`${number(s.kurangLengkap)} kurang · ${number(s.tidakBerseragam)} tidak`)}${stat('Etika rata-rata',etikaAvg(s.etikaRata),`jumlah ${etikaSum(s.etika)} · ${number(s.berat.disetujui)} pelanggaran berat terverifikasi`)}${reportStatsCards(s,stat)}${a?.satu_bulan?stat('Masuk peringkat',number(s.layak),`≥ ${a.minimal} pengantaran dan tanpa pelanggaran berat terverifikasi`):''}</div>
 <div class="visit-grid visit-grid-wide">${card('Per pos','Pos 1 dan Pos 3 dihitung masing-masing. Selisih besar biasanya tanda patokan antarpos belum sama.',table(['Pos','Guide',...figureHeads],d.perPos.map(r=>`<tr><td>Pos ${esc(r.pos)}</td><td>${number(r.guideDinilai)}</td>${figureCells(r)}</tr>`)))}
 ${card('Per regu','',table(['Regu','Kategori',...figureHeads],d.perRegu.map(r=>`<tr><td>${esc(r.regu)}</td><td>${esc(r.kategori)}</td>${figureCells(r)}</tr>`)))}</div>
 ${petugas.length?card('Per petugas penilai',`Penilaian dari rincian 6 minggu terakhir. Petugas yang jauh lebih longgar atau ketat dari yang lain perlu dikalibrasi, termasuk patokan Etika (rata-rata jauh dari 0)${withReports?'; begitu juga yang jauh lebih sering mencatat review negatif atau komplain, atau sering ditolak':''}.`,`<div class="visit-wrap-heads">${table(['Petugas','Pos',...figureHeads,...(withReports?assessorReportHeads:[])],petugas)}</div>`):''}
 ${M.activity?card('Kiriman dari HP pos','Kiriman terakhir yang diterima tiap pos dan jumlahnya dalam 24 jam terakhir.',table(['Pos','Kiriman terakhir','Diterima 24 jam','Ditolak 24 jam'],activity)):''}
 <p class="muted visit-note">Peringkat memakai rata-rata nilai per pengantaran${a?.satu_bulan&&s.laporan?' dikurangi potongan review negatif (nilai akhir)':''}, minimal ${number(d.minimalPengantaran)} pengantaran (${number(d.diperingkat)} guide diperingkat, ${number(d.belumCukup)} belum cukup).${s.laporan?' Guide dengan komplain atau pelanggaran berat yang disetujui nilainya dihapus dan tidak diperingkat.':''} Nilai sama mendapat peringkat sama; apresiasi terverifikasi menjadi penentu, bukan jumlah pengantaran. Guide nonaktif ikut di total, tidak di peringkat.${esc(periodNote(d))} Diperbarui ${when(d.diperbarui)}.</p>
 ${sheetLine(M.sheet)}
 <div class="visit-grid">${rankTable('Nilai tertinggi',p.nilaiTertinggi,'nilai')}${rankTable('Nilai terendah',p.nilaiTerendah,'nilai')}${rankTable('Paling sering tanpa ID',p.tanpaIdTerbanyak,'tanpaId')}${rankTable('Paling sering seragam bermasalah',p.seragamTerbanyak,'seragam')}${rankTable('Etika rata-rata terendah',p.etikaTerendah||[],'etika','Hanya guide dengan Etika rata-rata di bawah 0.')}${rankTable('Pelanggaran berat terverifikasi',p.beratTerverifikasi,'berat','Nilai bulan itu dihapus dan keluar dari peringkat.')}${p.reviewPositif?rankTable('Review positif disetujui',p.reviewPositif,'positif','Jumlah poin yang ditambahkan ke nilai akhir.'):''}${p.komplainDisetujui?rankTable('Komplain disetujui',p.komplainDisetujui,'komplain','Perolehan nilai pada minggu tanggal kejadian dihapus.'):''}${p.reviewNegatif?rankTable('Review negatif disetujui',p.reviewNegatif,'review','Jumlah potongan nilai akhir.'):''}${rankTable(`Belum cukup pengantaran (< ${d.minimalPengantaran})`,p.belumCukup,'nilai')}</div>`;
}

/* ---------- Data Guide ---------- */
function guidesPage(){
 const manage=permitted('visits.guides.manage'),q=M.guideQuery.toLocaleLowerCase('id');
 const rows=M.guides.filter(g=>(!q||g.guideName.toLocaleLowerCase('id').includes(q)||g.guideId.toLowerCase().includes(q))&&(!M.guideKategori||g.kategori===M.guideKategori)&&(!M.guideRegu||g.regu.split(',').map(x=>x.trim()).includes(M.guideRegu))&&(M.guideAktif===''||String(Number(g.aktif))===M.guideAktif));
 const aktif=M.guides.filter(g=>g.aktif).length;
 const empty=!M.guides.length;
 return `${head('Data Guide',`${number(aktif)} guide aktif dari ${number(M.guides.length)}. Guide tidak dihapus, hanya dinonaktifkan; HP pos hanya menampilkan guide aktif.`,manage?`${btn('Impor berkas','guide-import','upload','outlined')}${btn('Tambah guide','guide-new')}`:'')}
 ${empty&&manage?`<div class="notice">${icon('upload')}<div><strong>Mulai dari daftar guide lama</strong><p>Buka spreadsheet NilaiGuide, pilih tab <strong>Guides</strong>, lalu <em>File → Download → Microsoft Excel (.xlsx)</em> atau <em>CSV</em>. Impor berkas itu di sini supaya ID guide (G-001 …) sama dengan data lama. Spreadsheet lama tidak diubah.</p></div></div>`:''}
 <div class="toolbar"><label class="field"><span>Cari</span><input data-visit-field="guideQuery" value="${esc(M.guideQuery)}" placeholder="Nama atau ID guide"></label>
 <label class="field"><span>Kategori</span><select data-visit-field="guideKategori"><option value="">Semua</option>${['Asing','Domestik'].map(k=>`<option ${M.guideKategori===k?'selected':''}>${k}</option>`).join('')}</select></label>
 <label class="field"><span>Regu</span><select data-visit-field="guideRegu"><option value="">Semua</option>${regu.map(r=>`<option ${M.guideRegu===r?'selected':''}>${r}</option>`).join('')}</select></label>
 <label class="field"><span>Status</span><select data-visit-field="guideAktif"><option value="" ${M.guideAktif===''?'selected':''}>Semua</option><option value="1" ${M.guideAktif==='1'?'selected':''}>Aktif</option><option value="0" ${M.guideAktif==='0'?'selected':''}>Nonaktif</option></select></label></div>
 ${table(['ID','Nama','Kategori','Regu','Status',...(manage?['']:[])],rows.map(g=>`<tr class="${g.aktif?'':'visit-dim'}"><td>${esc(g.guideId)}</td><td><strong>${esc(g.guideName)}</strong></td><td>${esc(g.kategori)}</td><td>${esc(g.regu)}</td><td>${g.aktif?'<span class="badge positive"><span class="status-dot"></span>Aktif</span>':'<span class="badge negative"><span class="status-dot"></span>Nonaktif</span>'}</td>${manage?`<td>${btn('Ubah','guide-edit','settings','text',`data-id="${esc(g.guideId)}"`)}</td>`:''}</tr>`),empty?'Belum ada guide. Impor daftar guide lebih dulu.':'Tidak ada guide yang cocok.')}`;
}
function guideForm(g){
 const current=g?.regu?g.regu.split(',').map(x=>x.trim()):[];
 const fields=`<label class="field full"><span>Nama guide</span><input name="guideName" maxlength="120" required value="${esc(g?.guideName||'')}"></label>
 <label class="field"><span>Kategori</span><select name="kategori">${['Asing','Domestik'].map(k=>`<option ${g?.kategori===k?'selected':''}>${k}</option>`).join('')}</select></label>
 <fieldset class="field visit-regu"><span>Regu (paling banyak dua)</span><div>${regu.map(r=>`<label class="check-field"><input type="checkbox" name="regu[]" value="${r}" ${current.includes(r)?'checked':''}><span>${r}</span></label>`).join('')}</div></fieldset>
 <label class="check-field full"><input type="checkbox" name="aktif" ${!g||g.aktif?'checked':''}><span>Aktif — tampil di formulir pos</span></label>
 <p class="form-note full" data-guide-twin hidden></p>`;
 const el=formDialog(g?`Ubah ${g.guideId}`:'Tambah guide',fields,async data=>{
  const saved=await post('visits/guides',{...(g?{guideId:g.guideId,row_version:g.row_version}:{}),guideName:data.guideName,kategori:data.kategori,regu:data.regu||[],aktif:data.aktif===true});
  toast(saved.created?`Guide ${saved.guideId} ditambahkan. Muncul di HP pos saat daftar guide diperbarui.`:`Guide ${saved.guideId} disimpan.`);refresh();
 },{note:g?'ID guide tidak berubah. Penilaian lama tetap memakai nama saat dinilai.':'ID guide diberi otomatis (G- berikutnya) dan tidak pernah dipakai ulang.'});
 const name=el.querySelector('[name=guideName]'),twin=el.querySelector('[data-guide-twin]'),boxes=[...el.querySelectorAll('[name="regu[]"]')];
 const checkTwin=()=>{const n=name.value.trim().toLocaleLowerCase('id'),picked=boxes.filter(b=>b.checked).map(b=>b.value);
  const other=M.guides.find(x=>x.guideId!==g?.guideId&&x.guideName.toLocaleLowerCase('id')===n&&x.regu.split(',').map(y=>y.trim()).some(r=>picked.includes(r)));
  twin.hidden=!other;twin.textContent=other?`Nama ini sudah dipakai ${other.guideId} di regu ${other.regu}. Beri pembeda dalam kurung, misalnya "${name.value.trim()} (2)".`:'';};
 for(const box of boxes)box.addEventListener('change',()=>{if(boxes.filter(b=>b.checked).length>2)box.checked=false;checkTwin();});
 name.addEventListener('input',checkTwin);checkTwin();
}
function importDialog(){
 const el=dialog('Impor daftar guide',`<p>Pilih tab <strong>Guides</strong> yang diunduh dari spreadsheet NilaiGuide lama (<em>File → Download → .xlsx</em> atau <em>.csv</em>). Berkas dibaca di peramban ini; yang dikirim ke portal hanya isi kolomnya.</p>
 <p class="muted">Kolom yang dibaca: guideId, guideName, kategori, regu, aktif. Guide yang tidak ada di berkas tidak diubah. Baris tanpa guideId mendapat ID baru.</p>
 <label class="field full visit-import-file"><span>Berkas .xlsx atau .csv</span><input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" data-import-file></label>
 <div data-import-result></div>
 <div class="form-actions"><button type="button" class="button outlined" data-close>Tutup</button><button type="button" class="button primary" data-import-apply disabled>${icon('upload')}<span>Terapkan impor</span></button></div>`,{wide:true});
 const input=el.querySelector('[data-import-file]'),result=el.querySelector('[data-import-result]'),apply=el.querySelector('[data-import-apply]');let rows=null;
 const list=(title,items)=>items.length?`<h3 class="visit-import-title">${esc(title)}</h3>${table(['Baris','Keterangan'],items.map(x=>`<tr><td>${number(x.line)}</td><td>${esc(x.message)}</td></tr>`))}`:'';
 input.addEventListener('change',async()=>{
  rows=null;apply.disabled=true;result.innerHTML=`<p class="muted">Membaca berkas…</p>`;
  try{
   const file=await readGuideFile(input.files[0]);
   const preview=await post('visits/guides/import',{rows:file.rows});rows=file.rows;
   result.innerHTML=`<div class="notice ${preview.error_count?'error':''}">${icon(preview.error_count?'incident':'check')}<div><strong>${number(preview.total)} baris${file.sheet?` dari sheet "${esc(file.sheet)}"`:''}</strong><p>${number(preview.create)} guide baru · ${number(preview.update)} berubah · ${number(preview.unchanged)} tetap${preview.error_count?` · ${number(preview.error_count)} baris belum valid — perbaiki berkasnya lalu pilih ulang`:''}</p></div></div>
    ${list(`Baris belum valid (${number(preview.error_count)})`,preview.errors)}${list(`Perlu dicek (${number(preview.warning_count)})`,preview.warnings)}`;
   apply.disabled=Boolean(preview.error_count)||!(preview.create+preview.update);
  }catch(error){result.innerHTML=`<div class="notice error">${icon('incident')}<div><strong>Berkas belum dapat diimpor</strong><p>${esc(error.message)}</p></div></div>`;}
 });
 apply.addEventListener('click',async()=>{
  if(!rows)return;apply.disabled=true;
  try{const done=await post('visits/guides/import',{rows,apply:true});toast(`${number(done.create)} guide ditambahkan, ${number(done.update)} diperbarui.`);el.close();refresh();}
  catch(error){toast(error.message,true);apply.disabled=false;}
 });
}

/* ---------- Migrasi awal riwayat NilaiGuide ---------- */
const historyReasonOrder=['MASUK','DIGANTI','POS2','BENTROK','DUPLIKAT','ID','TANGGAL','POS','GUIDE','ID_PORTAL'];
function confirmDialog(title,message,action,kind='primary'){
 return new Promise(resolve=>{
  const el=dialog(title,`<p>${message}</p><div class="form-actions"><button type="button" class="button outlined" data-close>Kembali</button><button type="button" class="button ${kind}" data-confirm>${esc(action)}</button></div>`);
  let ok=false;el.querySelector('[data-confirm]').addEventListener('click',()=>{ok=true;el.close();});el.addEventListener('close',()=>resolve(ok),{once:true});
 });
}
// Gabungan hasil per bagian: jumlah per alasan dan tabel per bulan.
function mergeHistory(parts,duplicates=0){
 const counts=Object.fromEntries(historyReasonOrder.map(k=>[k,0])),months=new Map(),problems=[];let first=null,last=null;
 counts.DUPLIKAT+=duplicates;
 for(const p of parts){
  for(const k of historyReasonOrder)counts[k]+=p.counts?.[k]||0;
  for(const m of p.months||[]){const t=months.get(m.month)||{month:m.month,antar:0,uniform:0,uniform_patuh:0,id_card:0,etika:0,diganti:0,pos2:0,lainnya:0};for(const k of Object.keys(t))if(k!=='month')t[k]+=m[k]||0;months.set(m.month,t);}
  if(p.first&&(!first||p.first<first))first=p.first;if(p.last&&(!last||p.last>last))last=p.last;
  for(const x of p.problems||[])if(problems.length<200)problems.push(x);
 }
 return {counts,months:[...months.values()].sort((a,b)=>a.month<b.month?-1:1),first,last,problems};
}
const monthName=m=>formatDate(m+'-01',{month:'long',year:'numeric'});
function historySummary(s,reasons){
 const skipped=['DIGANTI','POS2','BENTROK','DUPLIKAT'].reduce((n,k)=>n+s.counts[k],0),rejected=['ID','TANGGAL','POS','GUIDE','ID_PORTAL'].reduce((n,k)=>n+s.counts[k],0);
 const countRows=historyReasonOrder.filter(k=>k==='MASUK'||s.counts[k]).map(k=>`<tr><td>${esc(reasons?.[k]||k)}</td><td><strong>${number(s.counts[k])}</strong></td></tr>`);
 const monthRows=s.months.filter(m=>m.antar||m.pos2||m.diganti||m.lainnya).map(m=>`<tr><td>${esc(monthName(m.month))}</td><td><strong>${number(m.antar)}</strong></td><td>${pct(m.antar?m.uniform_patuh/m.antar:null)}</td><td>${pct(m.antar?m.id_card/m.antar:null)}</td><td>${dec(m.antar?m.etika/m.antar:null)}</td><td>${number(m.pos2)}</td><td>${number(m.diganti)}</td><td>${number(m.lainnya)}</td></tr>`);
 return `<div class="notice ${rejected?'warning':''}">${icon(rejected?'incident':'check')}<div><strong>${number(s.counts.MASUK)} penilaian masuk ke rekap${s.first?`, ${esc(formatDate(s.first))} – ${esc(formatDate(s.last))}`:''}</strong><p>${number(skipped)} dilewati · ${number(rejected)} ditolak. Penilaian diringkas per hari; catatan dan nama petugas tetap di spreadsheet NilaiGuide.</p></div></div>
  <h3 class="visit-import-title">Cocokkan dengan tab Dasbor NilaiGuide</h3>
  <p class="muted text-small">Angka per bulan dari baris yang masuk. Bandingkan dengan baris TOTAL tab Dasbor NilaiGuide bulan yang sama: selisih pengantaran seharusnya hanya kolom Pos 2 dan Lainnya (ditolak atau bentrok). Nilai REVIEW tidak diimpor.</p>
  ${table(['Bulan','Pengantaran','% Uniform','% ID-Card','Rata Etika','Pos 2','Dikoreksi','Lainnya'],monthRows,'Tidak ada baris yang masuk.')}
  <h3 class="visit-import-title">Rincian per alasan</h3>${table(['Keterangan','Baris'],countRows)}
  ${s.problems.length?`<h3 class="visit-import-title">Baris yang perlu dicek (${number(s.problems.length)}${s.problems.length>=200?' pertama':''})</h3>${table(['Baris berkas','Keterangan'],s.problems.map(x=>`<tr><td>${number(x.line)}</td><td>${esc(reasons?.[x.reason]||x.reason)}</td></tr>`))}`:''}`;
}
function historyCard(h){
 if(!h?.can_manage)return '';
 const c=h.current,note='Sekali saja, setelah semua HP pos memakai tautan portal. Spreadsheet NilaiGuide tidak diubah dan tetap menjadi arsip.';
 if(!c)return card('Migrasi awal NilaiGuide',note,`<div class="card-body"><p>Unduh spreadsheet NilaiGuide lewat <em>File → Download → Microsoft Excel (.xlsx)</em>, lalu pilih berkasnya di sini. Pratinjau tidak menyimpan apa pun; angka per bulan bisa dicocokkan dulu dengan tab Dasbor NilaiGuide.</p></div>`,btn('Mulai migrasi awal','history-start','upload','primary'));
 const meta=`<p class="muted text-small">Berkas <strong>${esc(c.file_name)}</strong> · ${number(c.rows_total)} baris · dimulai ${esc(when(c.created_at))}</p>`;
 if(c.status==='menyusun')return card('Migrasi awal NilaiGuide belum selesai',`${number(c.parts_done.length)} dari ${number(c.parts_total)} bagian sudah diterima. Belum dihitung di Dashboard maupun Laporan.`,`<div class="card-body">${meta}<p>Lanjutkan dengan memilih berkas yang <strong>sama</strong>, atau batalkan untuk mulai dari awal.</p></div>`,`${btn('Lanjutkan','history-start','upload','primary')}${btn('Batalkan','history-cancel','close','outlined')}`);
 const counts=c.ringkasan?.counts||{},skipped=['DIGANTI','POS2','BENTROK','DUPLIKAT'].reduce((n,k)=>n+(counts[k]||0),0),rejected=['ID','TANGGAL','POS','GUIDE','ID_PORTAL'].reduce((n,k)=>n+(counts[k]||0),0);
 return card('Migrasi awal NilaiGuide',`Diterapkan ${when(c.finished_at)}. Riwayat ${c.first_day?`${formatDate(c.first_day)} – ${formatDate(c.last_day)}`:''} ikut dihitung di Dashboard dan Laporan.`,
  `<div class="card-body">${meta}<div class="visit-sheet-grid"><div><span class="muted">Masuk ke rekap</span><strong>${number(counts.MASUK||0)}</strong></div><div><span class="muted">Dilewati</span><strong>${number(skipped)}</strong></div><div><span class="muted">Ditolak</span><strong>${number(rejected)}</strong></div></div>
  <p class="muted text-small">Ada yang janggal? Batalkan migrasi: seluruh hasilnya dihapus dan angka kembali seperti sebelum impor. Setelah itu berkas bisa diimpor ulang.</p></div>`,btn('Batalkan migrasi','history-cancel','close','outlined'));
}
function historyDialog(h){
 const current=h.current?.status==='menyusun'?h.current:null;
 const el=dialog(current?'Lanjutkan migrasi awal NilaiGuide':'Migrasi awal NilaiGuide',`<p>Pilih <strong>unduhan seluruh spreadsheet NilaiGuide</strong> (.xlsx), atau .csv tab <strong>Evaluations</strong>. Berkas dibaca di peramban ini; yang dikirim ke portal hanya ID penilaian, waktu, pos, guide, dan nilainya.</p>
 <p class="muted">Lakukan setelah HP terakhir pindah ke tautan portal: penilaian yang masuk ke aplikasi lama sesudah berkas diunduh tidak ikut. Data Guide harus sudah diimpor, karena guide dicocokkan lewat ID G-….</p>
 ${current?`<div class="notice">${icon('document')}<div><strong>Pilih berkas yang sama: ${esc(current.file_name)}</strong><p>${number(current.parts_done.length)} dari ${number(current.parts_total)} bagian sudah diterima; sisanya akan dikirim.</p></div></div>`:''}
 <label class="field full visit-import-file"><span>Berkas .xlsx atau .csv</span><input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" data-history-file></label>
 <p class="muted" data-history-progress role="status"></p><div data-history-result></div>
 <div class="form-actions"><button type="button" class="button outlined" data-close>Tutup</button><button type="button" class="button primary" data-history-apply disabled>${icon('upload')}<span>${current?'Lanjutkan migrasi':'Terapkan migrasi'}</span></button></div>`,{wide:true});
 const input=el.querySelector('[data-history-file]'),result=el.querySelector('[data-history-result]'),progress=el.querySelector('[data-history-progress]'),applyButton=el.querySelector('[data-history-apply]');
 let file=null,parts=null,busy=false;
 const meta=()=>({name:file.fileName,sha256:file.sha256,rows_total:file.rowsTotal,parts_total:parts.length});
 input.addEventListener('change',async()=>{
  file=null;parts=null;applyButton.disabled=true;result.innerHTML='';progress.textContent='Membaca berkas…';
  try{
   const read=await readHistoryFile(input.files[0]);
   if(current&&read.sha256!==current.file_sha256)throw new Error(`Berkas ini berbeda dengan ${current.file_name} yang sedang dimigrasikan. Pilih berkas yang sama, atau tutup lalu batalkan migrasi itu.`);
   const split=historyParts(read.rows);if(!split.length)throw new Error('Sheet Evaluations tidak berisi penilaian.');
   if(current&&split.length!==current.parts_total)throw new Error('Pembagian berkas berbeda dengan migrasi yang sedang berjalan. Batalkan migrasi itu lalu mulai ulang.');
   const checked=[];
   for(let i=0;i<split.length;i++){progress.textContent=`Memeriksa bagian ${i+1} dari ${split.length}…`;checked.push(await post('visits/history/import',{mode:'preview',file:{name:read.fileName,sha256:read.sha256,rows_total:read.rowsTotal,parts_total:split.length},part:i,rows:split[i]}));}
   const summary=mergeHistory(checked,read.duplicates);
   progress.textContent=`${number(read.rowsTotal)} baris dari sheet ${read.sheet?`"${read.sheet}"`:'berkas'}. Pratinjau — belum ada yang disimpan.`;
   result.innerHTML=historySummary(summary,h.reasons);
   // Saat melanjutkan, baris yang sudah tersimpan dibaca sebagai duplikat oleh
   // pratinjau. Tetap izinkan bagian tersisa (meski semuanya dilewati) dan tahap
   // selesai, berdasarkan jumlah yang sudah diterima dalam migrasi ini.
   const saved=current?.ringkasan?.counts?.MASUK||0;
   if(saved)result.insertAdjacentHTML('afterbegin',`<div class="notice">${icon('document')}<div><strong>${number(saved)} penilaian sudah tersimpan dari pengiriman sebelumnya.</strong><p>Lanjutkan untuk menyelesaikan migrasi. Baris tersebut tidak ditambahkan lagi.</p></div></div>`);
   file=read;parts=split;applyButton.disabled=!(summary.counts.MASUK||saved);
  }catch(error){progress.textContent='';result.innerHTML=`<div class="notice error">${icon('incident')}<div><strong>Berkas belum dapat dipakai</strong><p>${esc(error.message)}</p></div></div>`;}
 });
 applyButton.addEventListener('click',async()=>{
  if(!file||!parts||busy)return;
  if(!current&&!await confirmDialog('Terapkan migrasi awal?',`Riwayat dari <strong>${esc(file.fileName)}</strong> akan ikut dihitung di Dashboard dan Laporan. Migrasi hanya bisa dilakukan sekali; bila ada yang salah, batalkan lalu impor ulang.`,'Terapkan'))return;
  busy=true;applyButton.disabled=true;input.disabled=true;
  try{
   let importId=current?.id||null,done=new Set(current?.parts_done||[]);
   for(let i=0;i<parts.length;i++){
    if(done.has(i))continue;
    progress.textContent=`Mengirim bagian ${i+1} dari ${parts.length}…`;
    const r=await post('visits/history/import',{mode:'apply',file:meta(),part:i,rows:parts[i],...(importId?{import_id:importId}:{})});
    importId=r.import.id;done=new Set(r.import.parts_done);
   }
   progress.textContent='Menyelesaikan migrasi…';
   const finished=await post('visits/history/finish',{import_id:importId});
   toast(`Migrasi awal selesai: ${number(finished.import.ringkasan.counts.MASUK)} penilaian NilaiGuide masuk ke rekap.`);el.close();refresh();
  }catch(error){
   busy=false;input.disabled=false;progress.textContent='';
   result.insertAdjacentHTML('afterbegin',`<div class="notice error">${icon('incident')}<div><strong>Migrasi terhenti</strong><p>${esc(error.message)} Bagian yang sudah terkirim tersimpan; tutup jendela ini lalu pilih <em>Lanjutkan</em> dengan berkas yang sama, atau batalkan.</p></div></div>`);
   refresh();
  }
 });
}
async function cancelHistory(){
 const c=M.history?.current;if(!c)return;
 if(!await confirmDialog('Batalkan migrasi awal?',`Seluruh rekap dari <strong>${esc(c.file_name)}</strong> dihapus dari portal, sehingga Dashboard dan Laporan kembali seperti sebelum impor. Spreadsheet NilaiGuide tidak terpengaruh. Setelah itu migrasi bisa diulang.`,'Batalkan migrasi','danger'))return;
 await post('visits/history/cancel',{import_id:c.id});toast('Migrasi awal dibatalkan.');refresh();
}

/* ---------- Penilaian ---------- */
function recordRow(r){
 const replaced=r.status==='diganti',v2=r.versi===2;
 // Penilaian cara lama ditampilkan dengan pemetaannya, plus Uniform aslinya. Etika semua
 // bentuk ada di kolom Etika; penilaian formulir 2.2 menyebut jenis tegurannya (−1 per teguran).
 const lama=v2?'':`<br><span class="muted text-small">cara lama: Uniform ${esc(uniformLabel[String(r.uniform)]||r.uniform)}</span>`;
 const teguran=v2&&r.teguran.length?`<br><span class="muted text-small">dari teguran: ${r.teguran.map(k=>esc(typeLabel(k))).join(', ')}</span>`:'';
 const etika=`<strong>${esc(signed(r.etika))}</strong>${teguran}`;
 const laporan=[r.berat?`<span class="badge negative">Pelanggaran berat</span><br><span class="text-small">${esc(typeLabel(r.berat))}</span>`:'',r.apresiasi?`<span class="badge positive">Apresiasi</span><br><span class="text-small">${esc(typeLabel(r.apresiasi))}</span>`:''].filter(Boolean).join('<br>')||'—';
 return `<tr class="${replaced?'visit-dim':''}"><td class="nowrap">${when(r.timestamp)}</td><td class="nowrap">Pos ${esc(r.pos)}</td><td class="visit-guide-cell"><strong>${esc(r.guideName)}</strong><br><span class="muted text-small nowrap">${esc(r.guideId)} · ${esc(r.regu||'—')}</span></td><td>${r.idCard?'Terpasang':'<strong>Tidak</strong>'}</td><td>${esc(seragamLabel[r.seragam]||r.seragam)}${lama}</td><td>${etika}</td><td>${laporan}</td><td>${esc(r.petugas||'—')}</td><td><strong>${score(r.nilai)}</strong></td><td>${esc(r.catatan||'')}</td><td>${replaced?`Diganti${r.digantiOleh?`<br><span class="muted text-small">oleh ${esc(r.digantiOleh.slice(0,8))}</span>`:''}`:r.koreksiDari?`Koreksi<br><span class="muted text-small">dari ${esc(r.koreksiDari.slice(0,8))}</span>`:'Aktif'}</td></tr>`;
}
// Label jenis temuan dari Aturan Nilai (dimuat bersama halaman), atau kodenya.
const typeLabel=code=>(M.scoring?.jenis||[]).find(t=>t.kode===code)?.label||code;
function recordsPage(){
 const f=M.recordFilter,sel=(key,label,opts)=>`<label class="field"><span>${label}</span><select data-visit-filter="${key}"><option value="">Semua</option>${opts.map(([v,t])=>`<option value="${v}" ${f[key]===v?'selected':''}>${t}</option>`).join('')}</select></label>`;
 const exportButton=permitted('visits.reports.export')?btn('Ekspor Excel','export-records','download','outlined'):'';
 const folded=M.recordsFolded&&M.from<=M.recordsFolded?`<div class="notice">${icon('document')}<div><strong>Rincian lama ada di spreadsheet</strong><p>Portal menyimpan rincian penilaian 6 minggu terakhir. Penilaian sampai ${esc(formatDate(M.recordsFolded))} dibuka di spreadsheet tahunan (Tautan Pos → Salinan spreadsheet).</p></div></div>`:'';
 return `${head('Penilaian Guide',`${number(M.recordsTotal)} penilaian ${formatDate(M.from)} – ${formatDate(M.to)}, terbaru dulu. Hanya baca; salah pencet hari ini dibetulkan dari HP pos.`,exportButton)}
 ${filters(sel('pos','Pos',[['1','Pos 1'],['3','Pos 3']])+sel('regu','Regu',regu.map(r=>[r,r]))+sel('status','Status',[['aktif','Aktif'],['diganti','Diganti koreksi']]))}
 ${folded}${table(['Waktu WITA','Pos','Guide','ID-Card','Seragam','Etika','Laporan','Petugas','Nilai','Catatan','Status'],M.records.map(recordRow))}
 ${M.recordsMore?`<div class="actions visit-more"><span class="muted">Menampilkan ${number(M.records.length)} dari ${number(M.recordsTotal)} penilaian</span>${btn(`Muat ${number(Math.min(RECORDS_PAGE,M.recordsTotal-M.records.length))} berikutnya`,'records-more','arrow','outlined')}</div>`:''}`;
}
// Penilaian dimuat 100 baris per halaman; sebulan bisa ratusan sampai ribuan baris dan
// semuanya sekaligus membuat halaman sangat panjang dan berat di HP. Ekspor tetap mengambil semua.
const RECORDS_PAGE=100,EXPORT_PAGE=1000;
const recordQuery=(offset,limit=RECORDS_PAGE)=>{const f=M.recordFilter,q=new URLSearchParams({from:M.from,to:M.to,limit:String(limit),offset:String(offset)});for(const k of ['pos','regu','status'])if(f[k])q.set(k,f[k]);return q.toString();};
// Bekukan saringan dan periksa integritas daftar sebelum menulis berkas Excel.
export async function recordsForExport(read=api,filters=recordQuery(0,EXPORT_PAGE)){
 const query=new URLSearchParams(filters),rows=[],ids=new Set();
 const changed=()=>new Error('Daftar penilaian berubah saat diekspor. Muat ulang lalu ekspor kembali.');
 let total;
 query.set('limit',String(EXPORT_PAGE));
 do{
  query.set('offset',String(rows.length));
  const page=await read(`visits/records?${query}`);
  total??=page.total;
  if(!Number.isSafeInteger(total)||total<0||page.total!==total||!Array.isArray(page.items))throw changed();
  if(total>50000)throw new Error('Lebih dari 50.000 baris. Persempit rentang tanggal.');
  for(const row of page.items){
   if(!row.evaluationId||ids.has(row.evaluationId))throw changed();
   ids.add(row.evaluationId);rows.push(row);
  }
  if(rows.length>total||page.more!==(rows.length<total)||(!page.items.length&&page.more))throw changed();
 }while(rows.length<total);
 return rows;
}
async function loadRecords(append=false){
 const data=await api(`visits/records?${recordQuery(append?M.records.length:0)}`);
 M.records=append?[...M.records,...data.items]:data.items;M.recordsMore=data.more;M.recordsTotal=data.total;M.recordsFolded=data.folded_through;
}

/* ---------- Tautan Pos ---------- */
const linkUrl=token=>`${location.origin}/penilaian-guide/#${token}`;
function sheetCard(s){
 if(!s)return '';
 const files=s.files.length?s.files.map(f=>f.url?`<a class="button outlined" href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">${icon('document')}<span>Penilaian Guide ${esc(f.year)}</span></a>`:`<span class="badge neutral">Penilaian Guide ${esc(f.year)}</span>`).join(''):'<span class="muted">Spreadsheet tahun berjalan dibuat saat penilaian pertama disalin.</span>';
 const actions=s.can_sync?`${btn('Sinkronkan sekarang','sheet-sync','refresh','outlined')}${btn('Periksa koneksi','sheet-check','shield','text')}`:'';
 return card('Salinan spreadsheet',`Folder SPH-Portal-Kunjungan di Google Drive portal · satu file per tahun, satu tab per bulan. Rincian di portal disimpan ${number(s.retention_days/7)} minggu, lalu hanya di spreadsheet.`,`<div class="card-body">
  ${s.last_error?`<div class="notice warning">${icon('incident')}<div><strong>Penyalinan tertunda</strong><p>${esc(s.last_error)}</p><p class="muted">Sejak ${esc(when(s.last_error_at))}. Penilaian tetap tersimpan di portal; tidak ada yang dihapus sampai tersalin dan dicocokkan.</p></div></div>`:''}
  <div class="visit-sheet-grid"><div><span class="muted">Menunggu disalin</span><strong>${number(s.pending+s.dirty)}</strong></div><div><span class="muted">Terakhir tersinkron</span><strong>${s.last_success_at?esc(when(s.last_success_at)):'belum pernah'}</strong></div><div><span class="muted">Rincian tersimpan di portal</span><strong>${number(s.rows)} baris</strong></div><div><span class="muted">Sudah hanya di spreadsheet</span><strong>${s.folded_through?`sampai ${esc(formatDate(s.folded_through))}`:'belum ada'}</strong></div></div>
  <div class="actions visit-sheet-files">${files}${s.folder_url?`<a class="button text" href="${esc(s.folder_url)}" target="_blank" rel="noopener noreferrer">${icon('folder')}<span>Buka folder</span></a>`:''}</div>
  <p class="muted visit-note">Penilaian yang tertahan di HP lebih dari ${number(s.max_age_days)} hari tidak diterima lagi, supaya kiriman ulang yang sangat terlambat tidak tercatat dua kali.</p></div>`,actions);
}
function linksPage(){
 const manage=M.links.can_manage;
 const cards=M.links.items.map(item=>{
  const l=item.link;
  const actions=manage?(l?`${btn('Salin tautan','link-copy','document','outlined',`data-pos="${item.pos}"`)}${btn('Tampilkan QR','link-qr','eye','outlined',`data-pos="${item.pos}"`)}${btn('Ganti','link-rotate','refresh','outlined',`data-pos="${item.pos}"`)}${btn('Cabut','link-revoke','close','text',`data-pos="${item.pos}"`)}`:btn('Buat tautan','link-create','plus','primary',`data-pos="${item.pos}"`)):'';
  return card(item.label,l?`Aktif sejak ${when(l.created_at)}${l.created_by_name?` · dibuat ${l.created_by_name}`:''}`:'Belum ada tautan aktif.',`<div class="card-body"><div class="visit-link-row"><div><p>Kiriman terakhir: <strong>${item.last_received_at?when(item.last_received_at):'belum ada'}</strong></p><p class="muted">24 jam terakhir: ${number(item.accepted_24h)} diterima · ${number(item.rejected_24h)} ditolak</p></div><div class="actions">${actions}</div></div></div>`);
 }).join('');
 const recent=table(['Waktu','Pos','Hasil','Alasan'],M.links.recent.map(r=>`<tr><td>${when(r.received_at)}</td><td>Pos ${esc(r.pos)}</td><td>${esc({ACCEPTED:'Diterima',DUPLICATE:'Kiriman ulang',REJECTED:'Ditolak'}[r.outcome]||r.outcome)}</td><td>${esc({JEDA:'Jeda < 15 menit',KOREKSI:'Koreksi tidak sah',GUIDE:'Guide tidak terdaftar',WAKTU:'Tertahan di HP > 30 hari',POS:'Pos tidak sesuai',VALIDASI:'Isian tidak valid'}[r.reason]||'—')}</td></tr>`),'Belum ada kiriman.');
 return `${head('Tautan Pos','Satu tautan aktif per pos. HP pos menyimpan tautan saat pertama dibuka; petugas tidak perlu login dan tidak dicatat namanya.')}
 <div class="notice">${icon('shield')}<div><strong>Perlakukan tautan pos seperti kunci</strong><p>Siapa pun yang memegang tautan bisa mengirim penilaian untuk pos itu. Bila tautan tersebar ke luar petugas pos, tekan Ganti. Penilaian yang masih tersimpan di HP menunggu sampai HP membuka tautan baru, tidak hilang.</p><p>Pindahkan HP satu per satu: HP yang belum memakai tautan portal tetap memakai aplikasi lama seperti biasa.</p></div></div>
 <div class="visit-grid">${cards}</div><div class="visit-stack">${sheetCard(M.sheet)}${card('Catatan kiriman terbaru','Tanpa nama guide, nilai, atau catatan. Disimpan 90 hari.',recent)}</div>`;
}
async function linkAction(action,pos){
 const item=M.links.items.find(i=>i.pos===pos),l=item?.link;
 if(action==='link-create'){const r=await post('visits/links',{action:'create',pos});showLink(item.label,r.token,'Tautan baru dibuat. Kirim ke HP pos lewat WhatsApp atau minta petugas memindai QR.');refresh();return;}
 if(action==='link-rotate'){if(!confirm(`Ganti tautan ${item.label}? Tautan lama langsung tidak berlaku; HP pos harus membuka tautan baru. Penilaian yang masih di HP tetap menunggu dan terkirim setelah tautan baru dibuka.`))return;const r=await post('visits/links',{action:'rotate',pos,id:l.id,row_version:l.row_version});showLink(item.label,r.token,'Tautan diganti. Kirim tautan baru ini ke HP pos.');refresh();return;}
 if(action==='link-revoke'){if(!confirm(`Cabut tautan ${item.label}? HP pos tidak bisa mengirim sampai ada tautan baru.`))return;await post('visits/links',{action:'revoke',pos,id:l.id,row_version:l.row_version});toast('Tautan dicabut.');refresh();return;}
 const r=await post('visits/links',{action:'copy',pos,id:l.id,row_version:l.row_version});
 if(action==='link-copy'){try{await navigator.clipboard.writeText(linkUrl(r.token));toast('Tautan disalin. Kirim hanya ke HP pos.');}catch{showLink(item.label,r.token,'Salin tautan di bawah secara manual.');}return;}
 showLink(item.label,r.token,'Pindai QR ini dengan kamera HP pos, lalu buka tautannya.');
}
function showLink(label,token,note){
 let svg='';try{svg=encodeQR(linkUrl(token),'svg',{ecc:'medium'});}catch{}
 const el=dialog(`Tautan ${label}`,`<p>${esc(note)}</p><div class="visit-qr">${svg}</div><label class="field full"><span>Tautan</span><input readonly value="${esc(linkUrl(token))}" data-link-value></label><div class="form-actions"><button type="button" class="button outlined" data-close>Tutup</button><button type="button" class="button primary" data-link-copy>${icon('document')}<span>Salin</span></button></div>`);
 el.querySelector('[data-link-copy]').addEventListener('click',async()=>{const input=el.querySelector('[data-link-value]');try{await navigator.clipboard.writeText(input.value);toast('Tautan disalin.');}catch{input.select();toast('Tekan salin di keyboard untuk menyalin.',true);}});
}
async function sheetAction(action){
 if(action==='sheet-sync'){
  const r=await post('visits/sheet/sync',{});
  if(r.busy){toast('Penyalinan sedang berjalan. Coba lagi sebentar.');return;}
  if(!r.ok)throw new Error(r.error||'Penyalinan belum berhasil.');
  toast(`${number(r.written)} baris baru disalin${r.rewritten?`, ${number(r.rewritten)} diperbarui`:''}${r.deleted?`, ${number(r.deleted)} baris lama kini hanya di spreadsheet`:''}.`);refresh();return;
 }
 const r=await post('visits/sheet/check',{});
 dialog('Periksa koneksi spreadsheet',`<ol class="visit-check">${r.steps.map(s=>`<li class="${s.ok?'ok':'fail'}">${icon(s.ok?'check':'incident')}<div><strong>${esc(s.label)}</strong><p>${esc(s.message)}</p></div></li>`).join('')}</ol>
  ${r.ok?'<p>Koneksi siap. Tidak ada berkas yang dibuat atau diubah oleh pemeriksaan ini.</p>':'<p>Perbaiki langkah yang gagal di pengaturan Google Cloud/Supabase, lalu periksa lagi. Penilaian tetap tersimpan di portal selama koneksi belum siap.</p>'}
  <div class="form-actions"><button type="button" class="button primary" data-close>Tutup</button></div>`);
}

/* ---------- Laporan & Ekspor ---------- */
// Laporan mingguan (Senin–Minggu WITA, untuk memantau) dan bulanan (bulan kalender, dasar
// reward dan arsip), dengan pembanding periode sebelumnya dan grafik tren. Datanya dari rute
// visits/report. portal-api versi sebelumnya hanya punya visits/overview: laporan tetap tampil
// dari situ, tanpa pembanding dan grafik, sampai portal-api diperbarui.
const weekStartOf=day=>shiftDay(day,-((new Date(day+'T00:00:00Z').getUTCDay()+6)%7));
const addMonth=(month,n)=>new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7))-1+n,1)).toISOString().slice(0,7);
const lastDayOf=month=>new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
const reportModes=[['hari','Harian'],['minggu','Mingguan'],['bulan','Bulanan']];
const reportModeKey='sph-kunjungan-laporan';
function rememberMode(mode){try{localStorage.setItem(reportModeKey,mode);}catch{}}
function rememberedMode(){try{const mode=localStorage.getItem(reportModeKey);return mode==='hari'||mode==='minggu'?mode:'bulan';}catch{return 'bulan';}}
const dayTitle=day=>formatDate(day,{weekday:'long',day:'numeric',month:'long',year:'numeric'});
const clock=t=>t?t.replace(':','.'):'';
const hourLabel=h=>{const hh=String(h.jam).padStart(2,'0');return `${hh}.00–${hh}.59`;};
function reportPeriod(){
 if(M.reportMode==='hari')return {from:M.reportDay,to:M.reportDay};
 if(M.reportMode==='minggu')return {from:M.reportWeek,to:shiftDay(M.reportWeek,6)};
 return {from:`${M.month}-01`,to:lastDayOf(M.month)};
}
async function loadReport(){
 const mode=M.reportMode,{from,to}=reportPeriod();
 const query=M.reportMode==='bulan'?`jenis=bulan&bulan=${M.month}`:`jenis=${M.reportMode}&tanggal=${M.reportMode==='hari'?M.reportDay:M.reportWeek}`;
 try{return await api(`visits/report?${query}`);}
 catch(error){
  if(error.status!==404)throw error;
  return {...await api(`visits/overview?from=${from}&to=${to>localToday()?localToday():to}`),laporan:null,jenis:mode};
 }
}
// Pilihan bulan: Januari 2026 (awal data) sampai bulan berjalan, terbaru dulu.
function monthChoices(){
 const current=localToday().slice(0,7),out=[];
 for(let m=current;m>=(M.month<'2026-01'?M.month:'2026-01');m=addMonth(m,-1))out.push(`<option value="${m}" ${m===M.month?'selected':''}>${esc(monthLabel(m))}</option>`);
 return out.join('');
}
function periodBar(){
 const mode=M.reportMode,{from,to}=reportPeriod(),today=localToday(),unit={hari:'Hari',minggu:'Minggu',bulan:'Bulan'}[mode];
 const next=mode==='hari'?shiftDay(from,1):mode==='minggu'?shiftDay(from,7):`${addMonth(M.month,1)}-01`;
 const current=mode==='hari'?from===today:mode==='minggu'?from===weekStartOf(today):M.month===today.slice(0,7);
 const periodControl=mode==='bulan'
  ? `<div class="field"><select aria-label="Bulan laporan" data-visit-field="month">${monthChoices()}</select></div>`
  : `<strong aria-live="polite">${esc(mode==='hari'?formatDate(from,{weekday:'short',day:'numeric',month:'short',year:'numeric'}):rangeLabel(from,to))}</strong>`;
 const datePicker=mode==='bulan'?'':`<label class="field"><span>${mode==='hari'?'Tanggal':'Minggu yang memuat tanggal'}</span><input type="date" data-visit-field="${mode==='hari'?'reportDayPick':'reportWeekPick'}" value="${esc(from)}" min="2025-01-01" max="${today}"></label>`;
 return `<div class="toolbar visit-period">
 <div class="visit-mode" role="group" aria-label="Jenis laporan">${reportModes.map(([key,text])=>`<button type="button" class="chip ${mode===key?'active':''}" data-visit="report-mode" data-mode="${key}" aria-pressed="${mode===key}">${text}</button>`).join('')}</div>
 <div class="visit-stepper"><button type="button" class="icon-button" data-visit="report-prev" aria-label="${unit} sebelumnya" title="${unit} sebelumnya">${icon('chevron','flip')}</button>${periodControl}<button type="button" class="icon-button" data-visit="report-next" aria-label="${unit} berikutnya" title="${unit} berikutnya" ${next>today?'disabled':''}>${icon('chevron')}</button></div>
 ${datePicker}
 ${current?'':btn(`${unit} ini`,'report-current','calendar','outlined')}</div>`;
}
// Pembanding: periode sebelumnya yang utuh, atau — bila periode ini masih berjalan — periode lalu
// sampai jam yang sama (kemarin s.d. 10.16; 9–12 Nov s.d. 10.16).
function comparison(L){
 const p=L.sebelumnya,jam=p.sampaiJam?` s.d. ${clock(p.sampaiJam)}`:'';
 if(L.jenis==='hari')return p.utuh?'hari sebelumnya':`kemarin${jam}`;
 if(p.utuh)return L.jenis==='minggu'?'minggu sebelumnya':'bulan sebelumnya';
 return `${rangeLabel(p.from,p.to)}${jam}`;
}
function runningNote(L){
 const jam=L.sebelumnya.sampaiJam?`pukul ${clock(L.sebelumnya.sampaiJam)}`:'';
 if(L.jenis==='hari')return `Hari berjalan: angka sampai ${jam||'saat ini'}, dibanding ${comparison(L)}.`;
 return `${L.jenis==='minggu'?'Minggu':'Bulan'} berjalan: angka sampai ${formatDate(L.sampai,{weekday:'long',day:'numeric',month:'long'})}${jam?` ${jam}`:''}, dibanding periode yang sama ${L.jenis==='minggu'?'minggu':'bulan'} lalu (${comparison(L)}).`;
}
// Selisih dengan pembanding. Untuk ukuran mutu naik = membaik (hijau), turun = memburuk (merah);
// jumlah tidak diberi warna. Panah dan teks tetap ada, jadi arti tidak bergantung pada warna.
function deltaLine(current,previous,kind){
 if(current==null||previous==null)return '<span class="visit-delta flat">tanpa pembanding</span>';
 const factor=kind==='count'?1:kind==='etika'?100:10,diff=Math.round((kind==='pct'?(current-previous)*100:current-previous)*factor)/factor;
 if(!diff)return '<span class="visit-delta flat">sama</span>';
 const up=diff>0,size=Math.abs(diff),tone=kind==='count'?'flat':up?'good':'bad';
 const text=kind==='count'?number(size):kind==='etika'?size.toLocaleString('id-ID',{minimumFractionDigits:2,maximumFractionDigits:2}):`${size.toLocaleString('id-ID',{maximumFractionDigits:1})} ${kind==='pct'?'poin %':'poin'}`;
 return `<span class="visit-delta ${tone}"><span aria-hidden="true">${up?'▲':'▼'}</span><span class="sr-only">${up?'naik':'turun'}</span> ${text}</span>`;
}
const reportStat=(label,value,delta,detail)=>`<section class="stat-card visit-stat"><div class="stat-top"><span>${esc(label)}</span></div><div class="stat-value">${value==null?'—':esc(String(value))}</div>${delta?`<div class="stat-bottom visit-stat-delta">${delta}</div>`:''}${detail?`<div class="stat-bottom"><span>${esc(detail)}</span></div>`:''}</section>`;
function reportStats(d,mode){
 const s=d.ringkasan,L=d.laporan,p=d.sebelumnya,a=d.aturan;
 const vs=L?` <span>vs ${esc(comparison(L))}</span>`:'',delta=(key,kind)=>!L?'':s[key]==null||p[key]==null?deltaLine(null,null,kind):deltaLine(s[key],p[key],kind)+vs;
 return [reportStat('Pengantaran',number(s.pengantaran),delta('pengantaran','count'),mode==='hari'?d.perPos.map(r=>`Pos ${r.pos}: ${number(r.pengantaran)}`).join(' · '):`${number(s.hariDinilai)} hari berpenilaian`),
  reportStat('Guide dinilai',number(s.guideDinilai),delta('guideDinilai','count'),`dari ${number(s.guideAktif)} guide aktif`),
  reportStat('Nilai rata-rata',score(s.nilai),delta('nilai','nilai'),'100 − potongan + Etika per pengantaran'),
  reportStat('ID terpasang',pct(s.persenId),delta('persenId','pct'),`${number(s.tanpaId)} kali tanpa ID`),
  reportStat('Seragam lengkap',pct(s.persenSeragam),delta('persenSeragam','pct'),`${number(s.kurangLengkap)} kurang · ${number(s.tidakBerseragam)} tidak`),
  reportStat('Etika rata-rata',etikaAvg(s.etikaRata),delta('etikaRata','etika'),`jumlah ${etikaSum(s.etika)}`),
  reportStatsCards(s,(label,value,detail)=>reportStat(label,value,'',detail)),
  ...(mode==='bulan'?[reportStat('Masuk peringkat',s.layak==null?'-':number(s.layak),delta('layak','count'),a?`minimal ${a.minimal} pengantaran dan tanpa pelanggaran berat terverifikasi`:'')]:[])].join('');
}
// Rentang grafik per jenis laporan. Laporan harian: per jam (dari rincian ±6 minggu terakhir) dan 30 hari.
function trendScopes(mode,d){
 if(mode==='hari')return [...(d.perJam?[['jam','Per jam']]:[]),['tren','30 hari']];
 if(mode==='minggu')return [['hari','Per hari'],['tren','12 minggu']];
 return [['hari','Per hari'],['minggu','Per minggu'],['tren','12 bulan']];
}
// Titik grafik untuk rentang yang dipilih. Sisa periode yang belum berjalan tetap ada di sumbu
// (kosong), dan titik periode yang masih berjalan ditandai.
function trendSlots(d,mode,scope){
 const L=d.laporan,today=localToday();
 if(scope==='jam'){
  // Jam 07.00–17.59 selalu tampil; jam lain hanya bila ada penilaian.
  const filled=d.perJam.filter(h=>h.pengantaran).map(h=>h.jam),first=Math.min(7,...filled),last=Math.max(17,...filled);
  const hour=L.berjalan?Number(new Date(Date.now()+8*3600000).toISOString().slice(11,13)):24;
  return {unit:'jam',slots:d.perJam.slice(first,last+1).map(h=>({...h,mendatang:h.jam>hour,berjalan:h.jam===hour}))};
 }
 if(scope==='tren')return {unit:mode,slots:d.tren.map((b,i,list)=>({...b,berjalan:L.berjalan&&i===list.length-1}))};
 const unit=scope==='minggu'?'minggu':'hari',slots=(unit==='minggu'?d.perMinggu:d.perHari).map(b=>({...b}));
 let resume=shiftDay(L.sampai,1);
 const last=slots.at(-1);
 if(last&&L.berjalan){
  const end=unit==='minggu'?[shiftDay(weekStartOf(last.mulai),6),L.to].sort()[0]:last.mulai;
  last.berjalan=last.sampai===today||last.sampai<end;resume=shiftDay(end,1);
 }
 for(let day=resume;day<=L.to;){const end=unit==='hari'?day:[shiftDay(weekStartOf(day),6),L.to].sort()[0];slots.push({mulai:day,sampai:end,mendatang:true});day=shiftDay(end,1);}
 return {unit,slots};
}
const slotRowLabel=(s,unit)=>unit==='jam'?hourLabel(s):unit==='hari'?formatDate(s.mulai,{weekday:'short',day:'numeric',month:'short',year:'numeric'}):unit==='bulan'?monthLabel(s.mulai.slice(0,7)):rangeLabel(s.mulai,s.sampai);
function trendCard(d,mode){
 const scopes=trendScopes(mode,d);if(!scopes.some(([key])=>key===M.trendScope))M.trendScope=scopes[0][0];
 const L=d.laporan,{unit,slots}=trendSlots(d,mode,M.trendScope);
 const period=mode==='hari'?formatDate(L.from,{weekday:'long',day:'numeric',month:'long',year:'numeric'}):mode==='minggu'?rangeLabel(L.from,L.to):monthLabel(M.month);
 const span={hari:'30 hari',minggu:'12 minggu',bulan:'12 bulan'}[mode],each={hari:'hari',minggu:'minggu',bulan:'bulan'}[mode];
 const sub={jam:`Per jam (WITA), ${period}.`,hari:`Per hari, ${period}.`,minggu:`Per minggu (Senin–Minggu) di ${period}.`,tren:`${span} terakhir sampai ${period}.`}[M.trendScope];
 const filled=slots.filter(s=>!s.mendatang&&s.pengantaran).length;
 // Tren yang masih jarang: jelaskan kenapa, termasuk riwayat NilaiGuide yang belum dimigrasikan.
 const migrated=M.history?.current?.status==='aktif',history=migrated?'':M.history?.can_manage?' Riwayat NilaiGuide sebelum peralihan ikut tampil setelah migrasi awal diterapkan (kartu Migrasi awal di bawah).':' Riwayat NilaiGuide sebelum peralihan ikut tampil setelah Pengelola Kunjungan menjalankan migrasi awal.';
 const sparse=M.trendScope==='tren'&&filled<2?`<p class="muted visit-note">${icon('help')} Tren antar${each} terbaca setelah ada data minimal dua ${each}.${history}</p>`:'';
 const noHours=mode==='hari'&&!d.perJam?`<p class="muted visit-note">${icon('help')} Rincian per jam hanya ada untuk ±6 minggu terakhir; penilaian tanggal ini sudah diringkas per hari.</p>`:'';
 const rows=slots.filter(s=>!s.mendatang&&(unit!=='jam'||s.pengantaran)).map(s=>`<tr><td>${esc(slotRowLabel(s,unit))}${s.berjalan?' <span class="muted text-small">(berjalan)</span>':''}</td><td>${number(s.pengantaran)}</td><td>${number(s.guideDinilai)}</td><td><strong>${score(s.nilai)}</strong></td><td>${pct(s.persenId)}</td><td>${pct(s.persenSeragam)}</td><td>${etikaAvg(s.etikaRata)}</td></tr>`);
 return card('Grafik tren',`${sub} Arahkan kursor, ketuk, atau pakai panah kiri/kanan untuk melihat angka tiap titik.`,`<div class="card-body visit-trend-body">
 <div class="chips visit-scope" role="group" aria-label="Rentang grafik">${scopes.map(([key,label])=>`<button type="button" class="chip ${M.trendScope===key?'active':''}" data-visit="trend-scope" data-scope="${key}" aria-pressed="${M.trendScope===key}">${label}</button>`).join('')}</div>
 ${noHours}<div class="visit-trend" data-trend></div>${sparse}
 <details class="visit-trend-table"><summary>Lihat angka dalam tabel</summary>${table([{jam:'Jam',hari:'Tanggal',minggu:'Minggu',bulan:'Bulan'}[unit],'Pengantaran','Guide dinilai','Nilai rata-rata','% ID terpasang','% seragam lengkap','Etika rata-rata'],rows)}</details></div>`);
}
function mountReportChart(){
 const el=document.querySelector('#main [data-trend]');if(!el||!M.report?.laporan)return;
 const {slots,unit}=trendSlots(M.report,M.reportMode,M.trendScope);mountTrend(el,slots,unit);
}
const petugasRow=(r,withReports)=>`<tr><td>${r.petugas?esc(r.petugas):'<span class="muted">Tanpa nama petugas</span>'}</td><td>${esc(r.pos.map(x=>'Pos '+x).join(', '))}</td>${figureCells(r)}${withReports?assessorReportCells(r):''}</tr>`;
function reportsPage(){
 const d=M.report,mode=M.reportMode,daily=mode==='hari',monthly=mode==='bulan',canExport=permitted('visits.reports.export'),s=d.ringkasan,L=d.laporan,{from,to}=reportPeriod();
 const intro=daily?`Laporan harian ${dayTitle(from)} untuk memantau pos; reward memakai laporan bulanan.`
  :mode==='minggu'?`Laporan mingguan ${rangeLabel(from,to)} (Senin–Minggu WITA) untuk memantau; reward memakai laporan bulanan.`:'Laporan bulanan per guide untuk penetapan reward dan arsip.';
 // Kolom review negatif & komplain hanya bila portal-api sudah mengirimnya (23 November 2026).
 const reports=Boolean(s.laporan),finalScore=monthly&&reports;
 const perGuide=d.perGuide.map(g=>`<tr class="${g.peringkat==null?'visit-dim':''}"><td>${rankCell(g)}</td><td><strong>${esc(g.nama)}</strong><br><span class="muted text-small">${esc(g.guideId)}</span></td><td>${esc(g.regu)}</td><td>${number(g.antar)}</td><td>${finalScore?score(g.nilai):`<strong>${score(g.nilai)}</strong>`}</td>${reports?`<td>${positifCell(g)}</td><td>${reviewCell(g)}</td><td>${komplainCell(g)}</td>`:''}${finalScore?`<td><strong>${score(g.nilaiAkhir)}</strong></td>`:''}${monthly?`<td>${rewardCell(g)}</td>`:''}<td>${pct(g.persenId)}</td><td>${pct(g.persenSeragam)}</td><td>${etikaAvg(g.etikaRata)}</td><td>${number(g.berat)}</td><td>${number(g.apresiasi)}</td></tr>`);
 const guideHeads=['#','Guide','Regu','Antar',finalScore?'Nilai pengantaran':'Nilai',...(reports?['Review positif','Review negatif','Komplain']:[]),...(finalScore?['Nilai akhir']:[]),...(monthly?['Status reward']:[]),'% ID','% seragam','Etika rata-rata','Berat','Apresiasi'];
 const guideNote=monthly?`Diurut menurut ${finalScore?'nilai akhir (nilai pengantaran + poin review positif − potongan review negatif, paling rendah 0; perolehan pada minggu berkomplain sudah dihapus). Guide dengan pelanggaran berat terverifikasi nilainya dihapus (0) dan tidak diperingkat. ':'nilai. '}Tidak ada ambang nilai: bila reward terbatas, nilai lebih tinggi didahulukan, lalu apresiasi terverifikasi; selebihnya setara. Jumlah hari dan rincian temuan ada di Ekspor Excel.`
  :`Diurut menurut nilai ${daily?'hari':'minggu'} ini. Status reward dan nilai akhir hanya di laporan bulanan. ${daily?'Rincian tiap penilaian ada di halaman Penilaian dan di Ekspor Excel.':'Jumlah hari dan rincian temuan ada di Ekspor Excel.'}`;
 const records=daily&&permitted('visits.records.read')?btn('Rincian penilaian','report-records','log','outlined'):'';
 return `${head('Laporan & Ekspor',`${intro} ${ruleNote(d)}`,canExport?btn('Ekspor Excel','export-report','download','primary'):'')}
 ${periodBar()}
 ${L?.berjalan?`<p class="muted visit-note">${icon('clock')} ${esc(runningNote(L))}</p>`:''}
 ${L?'':`<div class="notice">${icon('incident')}<div><strong>Grafik tren dan pembanding belum tersedia</strong><p>Server portal belum diperbarui untuk laporan harian, mingguan, dan bulanan. Angka di bawah tetap benar.</p></div></div>`}
 <div class="stats-grid">${reportStats(d,mode)}</div>
 ${s.berat.menunggu+reportWaiting(s).review+reportWaiting(s).komplain+reportWaiting(s).positif?`<div class="notice warning">${icon('incident')}<div><strong>${esc(waitingText(s))} belum diputuskan</strong><p>${monthly?'Putuskan di Verifikasi dan Review sebelum reward bulan ini dibagikan.':'Putuskan di Verifikasi dan Review; yang disetujui berdampak pada nilai bulan kejadiannya.'}</p><p><a href="#visits-flags">Buka Verifikasi</a> · <a href="#visits-reviews">Buka Review</a></p></div></div>`:''}
 ${L?trendCard(d,mode):''}
 <div class="visit-stack">${card('Per pos','Pos 1 dan Pos 3 dihitung masing-masing. Selisih besar biasanya tanda patokan antarpos belum sama.',table(['Pos','Guide',...figureHeads],d.perPos.map(r=>`<tr><td>Pos ${esc(r.pos)}</td><td>${number(r.guideDinilai)}</td>${figureCells(r)}</tr>`)))}
 ${card('Per regu','',table(['Regu','Kategori','Guide',...figureHeads],d.perRegu.map(r=>`<tr><td>${esc(r.regu)}</td><td>${esc(r.kategori)}</td><td>${number(r.guideDinilai)}</td>${figureCells(r)}</tr>`)))}
 ${daily&&d.perPetugas?.length?card('Per petugas penilai','Dari rincian penilaian. Petugas yang jauh lebih longgar atau ketat dari yang lain perlu dikalibrasi, termasuk patokan Etika (rata-rata jauh dari 0).',table(['Petugas','Pos',...figureHeads,...(assessorHasReports(d.perPetugas)?assessorReportHeads:[])],d.perPetugas.map(r=>petugasRow(r,assessorHasReports(d.perPetugas))))):''}
 ${card('Ringkasan per guide',guideNote,table(guideHeads,perGuide),records)}
 ${historyCard(M.history)}</div>
 <p class="muted visit-note">${esc(periodNote(d).trim())} Diperbarui ${when(d.diperbarui)}.</p>`;
}
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
const guideColumns=[{header:'Peringkat',key:'peringkat',kind:'number'},{header:'guideId',key:'guideId'},{header:'Nama',key:'nama',width:30},{header:'Regu',key:'regu'},{header:'Kategori',key:'kategori'},{header:'Pengantaran',key:'antar',kind:'number'},{header:'Hari',key:'hari',kind:'number'},
 {header:'Nilai (100 − potongan + Etika)',key:'nilai',kind:'number'},
 {header:'Review positif disetujui',key:'positif',kind:'number'},{header:'Poin review positif',key:'poinPositif',kind:'number'},{header:'Review positif menunggu',key:'positifMenunggu',kind:'number'},
 {header:'Review negatif disetujui',key:'review',kind:'number'},{header:'Potongan review negatif',key:'potonganReview',kind:'number'},{header:'Review negatif menunggu',key:'reviewMenunggu',kind:'number'},
 {header:'Komplain disetujui',key:'komplain',kind:'number'},{header:'Komplain menunggu',key:'komplainMenunggu',kind:'number'},{header:'Hari perolehan dihapus',key:'hariDihapus',kind:'number'},{header:'Nilai akhir',key:'nilaiAkhir',kind:'number'},
 {header:'Tanpa ID',key:'tanpaId',kind:'number'},{header:'Kurang lengkap (cara lama)',key:'kurangLengkap',kind:'number'},{header:'Seragam tidak sesuai',key:'tidakBerseragam',kind:'number'},
 {header:'Jumlah Etika',key:'etika',kind:'number'},{header:'Etika rata-rata',key:'etikaRata',kind:'number'},
 {header:'% ID terpasang',key:'persenId',kind:'percent'},{header:'% seragam lengkap',key:'persenSeragam',kind:'percent'},{header:'Pelanggaran berat terverifikasi',key:'berat',kind:'number'},{header:'Laporan berat menunggu',key:'beratMenunggu',kind:'number'},{header:'Apresiasi terverifikasi',key:'apresiasi',kind:'number'},{header:'Status reward',key:'statusReward',width:28}];
const rewardText=g=>{if(!g.status)return '';const wait=pendingNote(g);return `${rewardLabel(g)}${wait?` (${wait} menunggu)`:''}`;};
const round2=v=>v==null?null:Math.round(v*100)/100;
const guideRows=list=>list.map(g=>({...g,nilai:round2(g.nilai),nilaiAkhir:round2(g.nilaiAkhir),etikaRata:round2(g.etikaRata),statusReward:rewardText(g)}));
// Kolom per guide sesuai jenis laporan dan versi portal-api: nilai akhir dan status reward hanya bulanan.
const guideColumnsFor=(monthly,reports)=>guideColumns.filter(c=>(monthly||!['statusReward','nilaiAkhir'].includes(c.key))&&(reports||!['positif','poinPositif','positifMenunggu','review','potonganReview','reviewMenunggu','komplain','komplainMenunggu','hariDihapus','nilaiAkhir'].includes(c.key)));
// Lembar review & komplain di Ekspor Excel, tanpa data wisatawan (nama/asal/kontak).
const guestReportLabel={positif:'Review positif',review:'Review negatif',komplain:'Komplain'};
const guestStatusText={menunggu:'Menunggu',disetujui:'Disetujui',ditolak:'Ditolak'};
const guestColumns=[{header:'Tanggal kejadian',key:'tanggal',kind:'date'},{header:'Dicatat',key:'waktu'},{header:'Pos',key:'pos',kind:'number'},{header:'guideId',key:'guideId'},{header:'Guide',key:'guideName',width:28},
 {header:'Jenis',key:'jenisLabel'},{header:'Jenis keluhan',key:'label',width:30},{header:'Apa kata wisatawan',key:'keterangan',kind:'notes',width:40},{header:'Kronologi',key:'kronologi',kind:'notes',width:40},
 {header:'Dicatat oleh',key:'petugas',width:24},{header:'Sumber',key:'sumberLabel'},{header:'Status',key:'statusLabel'},{header:'Poin ditambahkan',key:'tambahan',kind:'number'},{header:'Potongan',key:'potongan',kind:'number'},{header:'Klarifikasi guide',key:'klarifikasi',kind:'notes',width:40},
 {header:'Catatan keputusan',key:'keputusanCatatan',kind:'notes',width:36},{header:'Diputuskan oleh',key:'diputuskanOleh'},{header:'Diputuskan pada',key:'diputuskanPada'}];
const guestExportRow=r=>({...r,jenisLabel:`${guestReportLabel[r.jenis]}${r.jenisAwal!==r.jenis?` (dipindah dari ${guestReportLabel[r.jenisAwal].toLowerCase()})`:''}`,
 sumberLabel:r.sumber==='portal'?'Portal':'HP pos',statusLabel:guestStatusText[r.status]||r.status});
// Kolom tren dan ringkasan periode di Ekspor Excel; persen disimpan sebagai pecahan berformat %.
const trendColumns=[{header:'Periode',key:'periode',width:30},{header:'Dari',key:'mulai',kind:'date'},{header:'Sampai',key:'sampai',kind:'date'},{header:'Pengantaran',key:'pengantaran',kind:'number'},{header:'Guide dinilai',key:'guideDinilai',kind:'number'},{header:'Hari berpenilaian',key:'hariDinilai',kind:'number'},
 {header:'Nilai rata-rata (100 − potongan + Etika)',key:'nilai',kind:'number'},{header:'% ID terpasang',key:'persenId',kind:'percent'},{header:'% seragam lengkap',key:'persenSeragam',kind:'percent'},{header:'Etika rata-rata',key:'etikaRata',kind:'number'},
 {header:'Tanpa ID',key:'tanpaId',kind:'number'},{header:'Kurang lengkap (cara lama)',key:'kurangLengkap',kind:'number'},{header:'Seragam tidak sesuai',key:'tidakBerseragam',kind:'number'},{header:'Jumlah Etika',key:'etika',kind:'number'},{header:'Jumlah potongan',key:'potongan',kind:'number'}];
const trendRow=(b,label)=>({...b,periode:label,nilai:round2(b.nilai),etikaRata:round2(b.etikaRata)});
const figureColumns=first=>[...first,{header:'Guide dinilai',key:'guideDinilai',kind:'number'},{header:'Pengantaran',key:'pengantaran',kind:'number'},{header:'Nilai rata-rata',key:'nilai',kind:'number'},{header:'% ID terpasang',key:'persenId',kind:'percent'},{header:'% seragam lengkap',key:'persenSeragam',kind:'percent'},
 {header:'Etika rata-rata',key:'etikaRata',kind:'number'},{header:'Tanpa ID',key:'tanpaId',kind:'number'},{header:'Kurang lengkap (cara lama)',key:'kurangLengkap',kind:'number'},{header:'Seragam tidak sesuai',key:'tidakBerseragam',kind:'number'}];
function summaryRows(d,mode){
 const L=d.laporan,s=d.ringkasan,label=mode==='hari'?`Hari ${dayTitle(L.from)}`:mode==='minggu'?`Minggu ${rangeLabel(L.from,L.to)}`:monthLabel(L.from.slice(0,7));
 const rows=[trendRow({...s,mulai:L.from,sampai:L.sampai,layak:mode==='bulan'?s.layak:null},`${label}${L.berjalan?' (berjalan)':''}`)];
 const p=d.sebelumnya;rows.push(trendRow({...p,mulai:L.sebelumnya.from,sampai:L.sebelumnya.to},`Pembanding: ${comparison(L)}`));
 const diff={};for(const key of ['pengantaran','guideDinilai','hariDinilai','nilai','persenId','persenSeragam','etikaRata','tanpaId','kurangLengkap','tidakBerseragam','etika','potongan','layak'])diff[key]=s[key]==null||p[key]==null?null:s[key]-p[key];
 rows.push(trendRow(diff,'Selisih (periode laporan − pembanding)'));
 return rows;
}
// Kolom rincian penilaian (Ekspor di halaman Penilaian dan laporan harian). Etika untuk semua
// bentuk; kolom teguran hanya terisi pada penilaian formulir 2.2.
const recordColumns=['evaluationId','timestamp','tanggal','pos','guideId','guideName','regu','versi','idCard','seragam','etika','teguran','berat','apresiasi','petugas','nilai','uniform','catatan','receivedAt','koreksiDari','status','digantiOleh'].map(key=>({header:key,key,kind:['pos','versi','uniform','idCard','etika','nilai'].includes(key)?'number':key==='catatan'?'notes':'text',width:key==='catatan'?40:undefined}));
const recordExportRow=r=>({...r,teguran:r.teguran.join(', ')});
async function exportRecords(){
 const {from,to}=M;
 const rows=await recordsForExport();
 if(!rows.length)throw new Error('Tidak ada penilaian pada saringan ini.');
 // Rentang yang memotong data lama (422) tetap bisa diekspor rinciannya, tanpa ringkasan.
 const summary=await api(`visits/overview?${new URLSearchParams({from,to})}`).catch(error=>{if(error.status===422)return null;throw error;});
 download(createXlsx([{name:'Penilaian',columns:recordColumns,rows:rows.map(recordExportRow)},...(summary?[{name:'Ringkasan per guide',columns:guideColumnsFor(summary.aturan?.satu_bulan,Boolean(summary.ringkasan.laporan)),rows:guideRows(summary.perGuide)}]:[])]),`penilaian-guide-${from}-sd-${to}.xlsx`);
 await post('visits/exports',{kind:'records',from,to,rows:rows.length});
 toast(`${number(rows.length)} penilaian diekspor.`);
}
// Check the same period and version as the summary on every page. A decision
// taken during export can move a record between pages or change a reward.
export async function guestRowsForReport(report,read=api){
 const expected=report.rincian_laporan,rows=[],ids=new Set();
 const changed=()=>new Error('Rincian review dan komplain belum cocok dengan ringkasan. Muat ulang laporan lalu ekspor kembali.');
 if(!Number.isSafeInteger(expected?.jumlah)||!Number.isSafeInteger(expected?.versi))throw changed();
 let versions=0;
 do {
  const query=new URLSearchParams({from:report.from,to:report.to,limit:'500',offset:String(rows.length)});
  const page=await read(`visits/guest-reports?${query}`);
  if(page.total!==expected.jumlah||page.versi!==expected.versi||!Array.isArray(page.items))throw changed();
  for(const row of page.items){
   if(!row.id||ids.has(row.id)||!Number.isSafeInteger(row.row_version))throw changed();
   ids.add(row.id);versions+=row.row_version;rows.push(row);
  }
  if(page.more!==(rows.length<page.total)||(!page.items.length&&page.more)||rows.length>page.total)throw changed();
 }while(rows.length<expected.jumlah);
 if(versions!==expected.versi)throw changed();
 const summary=report.ringkasan.laporan;
 for(const kind of ['review','komplain']){
  for(const status of ['disetujui','menunggu']){
   if(rows.filter(r=>r.jenis===kind&&r.status===status).length!==summary[kind][status])throw changed();
  }
 }
 return rows;
}

async function exportReport(){
 const d=M.report,L=d.laporan,mode=L?.jenis||d.jenis,daily=mode==='hari',monthly=mode==='bulan',sheets=[];
 if(L){
  sheets.push({name:'Ringkasan',columns:monthly?[...trendColumns,{header:'Masuk peringkat',key:'layak',kind:'number'}]:trendColumns,rows:summaryRows(d,mode)});
  if(daily){
   if(d.perJam)sheets.push({name:'Per jam',columns:trendColumns,rows:d.perJam.filter(h=>h.pengantaran).map(h=>trendRow(h,hourLabel(h)))});
   sheets.push({name:'Tren 30 hari',columns:trendColumns,rows:d.tren.map(b=>trendRow(b,slotRowLabel(b,'hari')))});
  }else{
   sheets.push({name:'Per hari',columns:trendColumns,rows:d.perHari.map(b=>trendRow(b,slotRowLabel(b,'hari')))});
   if(d.perMinggu)sheets.push({name:'Per minggu',columns:trendColumns,rows:d.perMinggu.map(b=>trendRow(b,rangeLabel(b.mulai,b.sampai)))});
   sheets.push({name:monthly?'Tren 12 bulan':'Tren 12 minggu',columns:trendColumns,rows:d.tren.map(b=>trendRow(b,monthly?monthLabel(b.mulai.slice(0,7)):`Minggu ${rangeLabel(b.mulai,b.sampai)}`))});
  }
 }
 sheets.push({name:'Per pos',columns:figureColumns([{header:'Pos',key:'pos',kind:'number'}]),rows:d.perPos.map(r=>trendRow(r,''))});
 sheets.push({name:'Per regu',columns:figureColumns([{header:'Regu',key:'regu'},{header:'Kategori',key:'kategori'}]),rows:d.perRegu.map(r=>trendRow(r,''))});
 if(daily&&d.perPetugas?.length)sheets.push({name:'Per petugas',columns:[...figureColumns([{header:'Petugas',key:'petugas',width:28},{header:'Pos',key:'posList'}]).filter(c=>c.key!=='guideDinilai'),
  ...(assessorHasReports(d.perPetugas)?[{header:'Review negatif dicatat',key:'review',kind:'number'},{header:'Komplain dicatat',key:'komplain',kind:'number'},{header:'Ditolak Pengelola',key:'laporanDitolak',kind:'number'}]:[])],
  rows:d.perPetugas.map(r=>trendRow({...r,petugas:r.petugas||'Tanpa nama petugas',posList:r.pos.map(x=>'Pos '+x).join(', ')},''))});
 sheets.push({name:'Ringkasan per guide',columns:guideColumnsFor(monthly,Boolean(d.ringkasan.laporan)),rows:guideRows(d.perGuide)});
 // Review negatif & komplain periode ini beserta keputusannya (arsip dasar reward).
 if(d.ringkasan.laporan){
  const guest=await guestRowsForReport(d);
  if(guest.length)sheets.push({name:'Review & komplain',columns:guestColumns,rows:guest.map(guestExportRow)});
 }
 // Laporan harian ikut memuat rincian tiap penilaian hari itu (selama rinciannya masih ada).
 if(daily&&permitted('visits.records.read')){
  const rows=await recordsForExport(api,{from:d.from,to:d.to});
  if(rows.length)sheets.push({name:'Penilaian',columns:recordColumns,rows:rows.map(recordExportRow)});
 }
 const from=d.from;
 download(createXlsx(sheets),daily?`laporan-harian-penilaian-guide-${from}.xlsx`:monthly?`laporan-bulanan-penilaian-guide-${from.slice(0,7)}.xlsx`:`laporan-mingguan-penilaian-guide-${from}-sd-${L?.to||shiftDay(from,6)}.xlsx`);
 await post('visits/exports',{kind:'summary',from:d.from,to:d.to,rows:d.perGuide.length});
 toast(`Laporan ${daily?'harian':monthly?'bulanan':'mingguan'} diekspor.`);
}

/* ---------- Verifikasi laporan pelanggaran berat & apresiasi ---------- */
const flagStatusLabel={menunggu:['warm','Menunggu'],disetujui:['positive','Disetujui'],ditolak:['neutral','Ditolak'],dibatalkan:['neutral','Dibatalkan (penilaian dikoreksi)']};
function flagRow(f,manage){
 const [kind,label]=flagStatusLabel[f.status]||['neutral',f.status];
 const actions=!manage?'':f.status==='menunggu'?`${btn('Setujui','flag-approve','check','primary',`data-id="${esc(f.id)}"`)}${btn('Tolak','flag-reject','close','outlined',`data-id="${esc(f.id)}"`)}`:['disetujui','ditolak'].includes(f.status)?btn('Buka kembali','flag-reopen','refresh','text',`data-id="${esc(f.id)}"`):'';
 return `<tr><td>${esc(formatDate(f.tanggal))}<br><span class="muted text-small">${esc(formatTime(f.waktu))} · Pos ${esc(f.pos)}</span></td><td><strong>${esc(f.guideName)}</strong><br><span class="muted text-small">${esc(f.guideId)} · ${esc(f.regu||'—')}</span></td>
  <td><span class="badge ${f.jenis==='berat'?'negative':'positive'}">${f.jenis==='berat'?'Pelanggaran berat':'Apresiasi'}</span><br>${esc(f.label)}</td><td>${esc(f.catatan)}</td><td>${esc(f.petugas||'—')}</td>
  <td><span class="badge ${kind}">${esc(label)}</span>${f.diputuskanPada?`<br><span class="muted text-small">${esc(f.diputuskanOleh)} · ${esc(when(f.diputuskanPada))}</span>`:''}${f.keputusanCatatan?`<br><span class="muted text-small">${esc(f.keputusanCatatan)}</span>`:''}</td>${manage?`<td><div class="actions">${actions}</div></td>`:''}</tr>`;
}
function flagsPage(){
 const d=M.flags,g=M.guestReports,manage=d?.can_decide;
 const sel=(key,label,opts)=>`<label class="field"><span>${label}</span><select data-visit-field="${key}"><option value="">Semua</option>${opts.map(([v,t])=>`<option value="${v}" ${M[key]===v?'selected':''}>${t}</option>`).join('')}</select></label>`;
 // Review wisatawan dan komplain punya halamannya sendiri (menu Review) sejak 14 Desember 2026.
 const rows=(d?.items||[]).map(f=>flagRow(f,manage));
 const waiting=d?.menunggu_semua||0,waitingGuest=g?.menunggu_semua||0;
 const limited=d&&d.items.length>=d.batas;
 return `${head('Verifikasi Laporan','Pelanggaran berat dan apresiasi dari penilaian pos. Pelanggaran berat yang disetujui menghapus nilai guide bulan itu (gugur reward dan keluar dari peringkat); apresiasi yang disetujui menjadi penentu bila nilai sama.')}
 ${waiting?`<div class="notice warning">${icon('incident')}<div><strong>${number(waiting)} laporan menunggu keputusan</strong><p>${manage?'Periksa catatannya, lalu setujui atau tolak. Setiap keputusan diaudit dan bisa dibuka kembali bila salah pilih.':'Keputusan diambil Pengelola Kunjungan.'}</p></div></div>`:`<p class="muted visit-note">Tidak ada laporan yang menunggu keputusan.</p>`}
 ${waitingGuest?`<div class="notice">${icon('spark')}<div><strong>${number(waitingGuest)} review atau komplain wisatawan menunggu</strong><p>Keduanya diputuskan di menu Review.</p><p><a href="#visits-reviews">Buka Review</a></p></div></div>`:''}
 <div class="toolbar"><label class="field"><span>Dari tanggal</span><input type="date" data-visit-field="flagFrom" value="${esc(M.flagFrom)}" max="${localToday()}"></label><label class="field"><span>Sampai tanggal</span><input type="date" data-visit-field="flagTo" value="${esc(M.flagTo)}" max="${localToday()}"></label>
 ${sel('flagStatus','Status',[['menunggu','Menunggu'],['disetujui','Disetujui'],['ditolak','Ditolak'],['dibatalkan','Dibatalkan']])}${sel('flagJenis','Jenis',[['berat','Pelanggaran berat'],['apresiasi','Apresiasi']])}${btn('Terapkan','apply','filter','outlined')}</div>
 ${table(['Tanggal','Guide','Laporan','Catatan','Petugas','Status',...(manage?['']:[])],rows,'Tidak ada laporan pada saringan ini.')}
 ${limited?`<p class="muted visit-note">Sebagian laporan tidak ditampilkan karena terlalu banyak. Persempit rentang tanggal.</p>`:''}`;
}
const flagKinds=['berat','apresiasi'];
const flagQuery=()=>{const q=new URLSearchParams({from:M.flagFrom,to:M.flagTo});if(M.flagStatus)q.set('status',M.flagStatus);if(flagKinds.includes(M.flagJenis))q.set('jenis',M.flagJenis);return q.toString();};
// Laporan pos sesuai saringan, ditambah cacah review/komplain yang menunggu untuk penunjuk arah.
// portal-api sebelum 23 November tidak punya rute guest-reports: penunjuk itu dilewati (null).
async function loadVerification(){
 const [flags,guest]=await Promise.all([api(`visits/flags?${flagQuery()}`),
  api(`visits/guest-reports?${new URLSearchParams({from:M.flagFrom,to:M.flagTo,status:'menunggu',limit:'1'})}`).catch(error=>{if(error.status===404)return null;throw error;})]);
 M.flags=flags;M.guestReports=guest;
}
/* ---------- Review wisatawan (positif & negatif) dan komplain ---------- */
// Dicatat petugas pos lewat menu HP (23 November 2026) atau diisi manual staff Pengelolaan
// Kunjungan di halaman ini (14 Desember 2026): review dari kartu QR di tiap pos, pengaduan
// langsung wisatawan kepada petugas, dan komplain yang tercatat petugas. Keduanya satu daftar
// dan sama-sama baru berdampak setelah disetujui Pengelola.
const guestStatusLabel={menunggu:['warm','Menunggu'],disetujui:['positive','Disetujui'],ditolak:['neutral','Ditolak']};
const guestKindBadge={positif:['positive','Review positif'],review:['warm','Review negatif'],komplain:['negative','Komplain']};
const guestKindName=k=>guestKindBadge[k]?.[1]||k;
// Dampak setelah disetujui, memakai angka yang dibekukan di catatan masing-masing.
function guestEffect(r){
 if(r.status!=='disetujui')return '';
 if(r.jenis==='positif')return `<br><span class="muted text-small">Nilai akhir +${number(r.tambahan)}</span>`;
 if(r.jenis==='review')return `<br><span class="muted text-small">Nilai akhir −${number(r.potongan)}</span>`;
 return '<br><span class="muted text-small">Perolehan nilai satu minggu dihapus</span>';
}
function guestRow(r,manage){
 const [kind,label]=guestStatusLabel[r.status]||['neutral',r.status];
 const [badge,jenisLabel]=guestKindBadge[r.jenis]||['neutral',r.jenis];
 const actions=!manage?'':r.status==='menunggu'?`${btn('Setujui','guest-approve','check','primary',`data-id="${esc(r.id)}"`)}${btn('Tolak','guest-reject','close','outlined',`data-id="${esc(r.id)}"`)}${btn('Pindah jenis','guest-move','refresh','text',`data-id="${esc(r.id)}"`)}`:btn('Buka kembali','guest-reopen','refresh','text',`data-id="${esc(r.id)}"`);
 const w=r.wisatawan,tourist=w&&(w.nama||w.asal||w.kontak)?`<br><span class="muted text-small">Wisatawan: ${esc([w.nama,w.asal,w.kontak].filter(Boolean).join(' · '))}</span>`:'';
 const sumber=r.sumber==='portal'?'portal':'HP pos';
 return `<tr><td>${esc(formatDate(r.tanggal))}<br><span class="muted text-small">dicatat ${esc(when(r.waktu))} · Pos ${esc(r.pos)} · ${esc(sumber)}</span></td><td><strong>${esc(r.guideName)}</strong><br><span class="muted text-small">${esc(r.guideId)} · ${esc(r.regu||'—')}</span></td>
  <td><span class="badge ${badge}">${esc(jenisLabel)}</span><br>${esc(r.label)}${r.jenisAwal!==r.jenis?`<br><span class="muted text-small">dipindah dari ${esc(guestKindName(r.jenisAwal).toLowerCase())}</span>`:''}</td>
  <td>${esc(r.keterangan)}${r.kronologi?`<br><span class="muted text-small">Kronologi: ${esc(r.kronologi)}</span>`:''}${tourist}${r.klarifikasi?`<br><span class="muted text-small">Klarifikasi guide: ${esc(r.klarifikasi)}</span>`:''}</td><td>${esc(r.petugas||'—')}</td>
  <td><span class="badge ${kind}">${esc(label)}</span>${guestEffect(r)}${r.diputuskanPada?`<br><span class="muted text-small">${esc(r.diputuskanOleh)} · ${esc(when(r.diputuskanPada))}</span>`:''}${r.keputusanCatatan?`<br><span class="muted text-small">${esc(r.keputusanCatatan)}</span>`:''}</td>${manage?`<td><div class="actions">${actions}</div></td>`:''}</tr>`;
}
const guestKinds=['positif','review','komplain'];
const guestQuery=()=>{const q=new URLSearchParams({from:M.reviewFrom,to:M.reviewTo});if(M.reviewStatus)q.set('status',M.reviewStatus);if(guestKinds.includes(M.reviewJenis))q.set('jenis',M.reviewJenis);return q.toString();};
// Catatan wisatawan sesuai saringan, ditambah Data Guide untuk isian manual staff.
async function loadReviews(){
 const [list,guides]=await Promise.all([api(`visits/guest-reports?${guestQuery()}`),
  permitted('visits.guides.read')?api('visits/guides').catch(()=>null):null]);
 M.guestReports=list;
 if(guides)M.guides=guides.items;
}
function reviewsPage(){
 const g=M.guestReports;
 if(!g)return unavailable(visitTitles['visits-reviews']);
 const manage=g.can_decide,menunggu=g.menunggu_jenis||{};
 const sel=(key,label,opts)=>`<label class="field"><span>${label}</span><select data-visit-field="${key}"><option value="">Semua</option>${opts.map(([v,t])=>`<option value="${v}" ${M[key]===v?'selected':''}>${t}</option>`).join('')}</select></label>`;
 const rows=jenis=>g.items.filter(r=>jenis.includes(r.jenis)).map(r=>guestRow(r,manage));
 const heads=['Tanggal pengantaran','Guide','Jenis','Isi','Dicatat oleh','Status',...(manage?['']:[])];
 const waiting=(menunggu.positif||0)+(menunggu.review||0)+(menunggu.komplain||0);
 const waitingParts=[menunggu.positif?`${number(menunggu.positif)} review positif`:'',menunggu.review?`${number(menunggu.review)} review negatif`:'',menunggu.komplain?`${number(menunggu.komplain)} komplain`:''].filter(Boolean).join(', ');
 const limited=g.items.length>=g.batas;
 return `${head('Review Guide & Komplain','Review wisatawan dari kartu QR di pos atau pengaduan langsung kepada petugas, dan komplain yang tercatat petugas. Semuanya baru berdampak pada nilai guide setelah disetujui Pengelola Kunjungan.',
  manage?`${btn('Catat review','guest-new','plus','primary','data-jenis="positif"')}${btn('Catat komplain','guest-new','incident','outlined','data-jenis="komplain"')}`:'')}
 ${waiting?`<div class="notice warning">${icon('incident')}<div><strong>${number(waiting)} menunggu keputusan</strong><p>${esc(waitingParts)}. ${manage?'Periksa isinya, lalu setujui atau tolak. Setiap keputusan diaudit dan bisa dibuka kembali bila salah pilih.':'Keputusan diambil Pengelola Kunjungan.'}</p></div></div>`:'<p class="muted visit-note">Tidak ada review atau komplain yang menunggu keputusan.</p>'}
 <div class="stats-grid">${stat('Review positif',`+${number(g.poin_positif)}`,'poin pada nilai akhir bulan kejadian, bila disetujui')}${stat('Review negatif',`−${number(g.pot_review)}`,'poin dari nilai akhir bulan kejadian, bila disetujui')}${stat('Komplain','perolehan 1 minggu',"nilai yang diperoleh guide pada minggu Senin–Minggu tanggal kejadian dihapus")}</div>
 <div class="toolbar"><label class="field"><span>Dari tanggal</span><input type="date" data-visit-field="reviewFrom" value="${esc(M.reviewFrom)}" max="${localToday()}"></label><label class="field"><span>Sampai tanggal</span><input type="date" data-visit-field="reviewTo" value="${esc(M.reviewTo)}" max="${localToday()}"></label>
 ${sel('reviewStatus','Status',[['menunggu','Menunggu'],['disetujui','Disetujui'],['ditolak','Ditolak']])}${sel('reviewJenis','Jenis',guestKinds.map(k=>[k,guestKindName(k)]))}${btn('Terapkan','apply','filter','outlined')}</div>
 ${card('Review Guide','Pujian dan keluhan pelayanan dari wisatawan. Review positif menambah nilai akhir, review negatif memotongnya.',table(heads,rows(['positif','review']),'Tidak ada review pada saringan ini.'))}
 ${card('Komplain','Dugaan pelanggaran serius yang tercatat petugas, baik di Pos 1/3 maupun lewat portal. Baru bisa disetujui setelah klarifikasi guide dicatat.',table(heads,rows(['komplain']),'Tidak ada komplain pada saringan ini.'))}
 ${limited?'<p class="muted visit-note">Sebagian catatan tidak ditampilkan karena terlalu banyak. Persempit rentang tanggal.</p>':''}
 <p class="muted visit-note">Tanggal = tanggal pengantaran yang direview, paling lama ${number(g.mundur_hari||90)} hari ke belakang untuk isian manual. Catatan yang keliru jenisnya bisa dipindah selama masih menunggu.${manage?' Nama dan kontak wisatawan hanya terlihat oleh Pengelola Kunjungan.':''}</p>`;
}
// Isian manual staff: guide, tanggal pengantaran, pos, jenis, dan isinya.
function guestNewDialog(jenisAwal){
 const g=M.guestReports,pilihan=g?.jenis||{};
 const guides=(M.guides||[]).filter(x=>x.aktif!==false);
 if(!guides.length){toast('Data Guide belum dimuat. Muat ulang halaman.',true);return;}
 const kindOptions=guestKinds.filter(k=>(pilihan[k]||[]).length);
 if(!kindOptions.length){toast('Belum ada jenis review atau komplain yang aktif di Aturan Nilai.',true);return;}
 const jenis=kindOptions.includes(jenisAwal)?jenisAwal:kindOptions[0];
 const kodeOptions=k=>(pilihan[k]||[]).map(t=>`<option value="${esc(t.kode)}" data-jenis="${esc(k)}">${esc(t.label)}</option>`).join('');
 const dialogEl=formDialog('Catat review atau komplain',
  `<label class="field"><span>Jenis</span><select name="jenis" data-guest-kind required>${kindOptions.map(k=>`<option value="${esc(k)}" ${k===jenis?'selected':''}>${esc(guestKindName(k))}</option>`).join('')}</select></label>
   <label class="field"><span>Jenis keluhan atau pujian</span><select name="kode" data-guest-code required>${guestKinds.map(kodeOptions).join('')}</select></label>
   <label class="field"><span>Guide</span><select name="guideId" required>${guides.map(x=>`<option value="${esc(x.guideId)}">${esc(x.guideName)} — ${esc(x.guideId)}</option>`).join('')}</select></label>
   <label class="field"><span>Tanggal pengantaran</span><input type="date" name="tanggal" required value="${localToday()}" max="${localToday()}"></label>
   <label class="field"><span>Pos</span><select name="pos" required><option value="1">Pos 1</option><option value="3" selected>Pos 3</option></select></label>
   <label class="field full"><span>Isi review atau keluhan</span><textarea name="keterangan" rows="3" maxlength="500" required placeholder="Tulis apa kata wisatawan."></textarea></label>
   <label class="field full" data-guest-kronologi><span>Kronologi (wajib untuk komplain)</span><textarea name="kronologi" rows="3" maxlength="1000" placeholder="Urutan kejadian menurut petugas."></textarea></label>
   <label class="field"><span>Nama wisatawan (boleh kosong)</span><input name="wisatawanNama" maxlength="120"></label>
   <label class="field"><span>Asal (boleh kosong)</span><input name="wisatawanAsal" maxlength="120"></label>
   <label class="field"><span>Kontak (boleh kosong)</span><input name="wisatawanKontak" maxlength="120"></label>`,
  async data=>{
   await post('visits/guest-reports',{jenis:data.jenis,kode:data.kode,guideId:data.guideId,pos:Number(data.pos),tanggal:data.tanggal,
    keterangan:data.keterangan,kronologi:data.kronologi,
    wisatawan:{nama:data.wisatawanNama,asal:data.wisatawanAsal,kontak:data.wisatawanKontak}});
   toast('Catatan tersimpan dan menunggu keputusan.');refresh();
  },
  {submit:'Simpan catatan',note:'Catatan masuk sebagai menunggu, sama seperti dari HP pos, dan baru berdampak setelah disetujui.'});
 // Daftar jenis keluhan mengikuti jenis yang dipilih, dan kronologi hanya wajib untuk komplain.
 const kind=dialogEl.querySelector('[data-guest-kind]'),code=dialogEl.querySelector('[data-guest-code]'),kronologi=dialogEl.querySelector('[data-guest-kronologi]');
 const sync=()=>{
  const pilih=kind.value;
  let pertama=null;
  for(const opt of code.options){const cocok=opt.dataset.jenis===pilih;opt.hidden=!cocok;opt.disabled=!cocok;if(cocok&&!pertama)pertama=opt;}
  if(code.selectedOptions[0]?.dataset.jenis!==pilih&&pertama)code.value=pertama.value;
  if(kronologi){kronologi.hidden=pilih!=='komplain';kronologi.querySelector('textarea').required=pilih==='komplain';}
 };
 kind.addEventListener('change',sync);sync();
}
async function guestAction(action,id,el){
 if(action==='guest-new'){guestNewDialog(el?.dataset.jenis);return;}
 const r=M.guestReports?.items.find(x=>x.id===id);if(!r)return;
 const send=async body=>{await post('visits/guest-reports/decide',{id:r.id,row_version:r.row_version,...body});};
 const who=`<p class="full">${esc(r.label)} — <strong>${esc(r.guideName)}</strong>, ${esc(formatDate(r.tanggal))}. ${esc(r.keterangan)}</p>`;
 const month=esc(monthLabel(r.tanggal.slice(0,7)));
 const clarify=(required,hint)=>`<label class="field full"><span>Klarifikasi guide${required?'':' (boleh kosong)'}</span><textarea name="klarifikasi" rows="3" maxlength="1000"${required?' required':''} placeholder="${esc(hint)}">${esc(r.klarifikasi||'')}</textarea></label>`;
 const decisionNote=label=>`<label class="field full"><span>${label}</span><textarea name="catatan" rows="2" maxlength="500"></textarea></label>`;
 if(action==='guest-reopen'){await send({action:'buka'});toast('Catatan dibuka kembali.');refresh();return;}
 if(action==='guest-approve'&&r.jenis!=='komplain'){
  const positif=r.jenis==='positif',poin=positif?M.guestReports.poin_positif:M.guestReports.pot_review;
  formDialog(positif?'Setujui review positif':'Setujui review negatif',`${who}${clarify(false,'Tanggapan guide, bila ada.')}${decisionNote('Catatan keputusan (boleh kosong)')}`,
   async data=>{await send({action:'setujui',klarifikasi:data.klarifikasi,catatan:data.catatan});toast(positif?'Review positif disetujui.':'Review negatif disetujui.');refresh();},
   {submit:'Setujui',note:`Nilai akhir ${r.guideName} bulan ${monthLabel(r.tanggal.slice(0,7))} ${positif?'ditambah':'dipotong'} ${poin} poin, sesuai Aturan Nilai saat ini. Keputusan diaudit dan bisa dibuka kembali.`});
  return;
 }
 if(action==='guest-approve'){
  formDialog('Setujui komplain',`${who}${r.kronologi?`<p class="full muted text-small">Kronologi: ${esc(r.kronologi)}</p>`:''}${clarify(true,'Tanggapan guide setelah dihubungi, atau tulis bahwa guide tidak menanggapi.')}${decisionNote('Catatan keputusan (boleh kosong)')}`,
   async data=>{await send({action:'setujui',klarifikasi:data.klarifikasi,catatan:data.catatan});toast('Komplain disetujui.');refresh();},
   {submit:'Setujui komplain',note:`Seluruh nilai yang diperoleh ${r.guideName} pada minggu Senin–Minggu tanggal ${formatDate(r.tanggal)} dihapus, termasuk review positif bertanggal minggu itu. Pengantarannya tetap dihitung sebagai pembagi. Keputusan diaudit dan bisa dibuka kembali.`});
  return;
 }
 if(action==='guest-reject'){
  formDialog(`Tolak ${guestKindName(r.jenis).toLowerCase()}`,`${who}<label class="field full"><span>Alasan penolakan</span><textarea name="catatan" rows="3" maxlength="500" required></textarea></label>${r.jenis==='komplain'?clarify(false,'Tanggapan guide, bila ada.'):''}`,
   async data=>{await send({action:'tolak',catatan:data.catatan,...(r.jenis==='komplain'?{klarifikasi:data.klarifikasi}:{})});toast('Catatan ditolak.');refresh();},{submit:'Tolak'});
  return;
 }
 if(action==='guest-move'){
  const targets=guestKinds.filter(k=>k!==r.jenis&&(M.guestReports.jenis?.[k]||[]).length);
  if(!targets.length){toast('Belum ada jenis tujuan yang aktif di Aturan Nilai.',true);return;}
  const kodeOptions=k=>(M.guestReports.jenis?.[k]||[]).map(t=>`<option value="${esc(t.kode)}" data-jenis="${esc(k)}">${esc(t.label)}</option>`).join('');
  const dialogEl=formDialog('Pindahkan ke jenis lain',
   `${who}<label class="field"><span>Jenis tujuan</span><select name="jenis" data-guest-kind required>${targets.map(k=>`<option value="${esc(k)}">${esc(guestKindName(k))}</option>`).join('')}</select></label>
    <label class="field"><span>Jenis keluhan atau pujian</span><select name="kode" data-guest-code required>${targets.map(kodeOptions).join('')}</select></label>${decisionNote('Alasan dipindah (boleh kosong)')}`,
   async data=>{await send({action:'pindah',jenis:data.jenis,kode:data.kode,catatan:data.catatan});toast(`Catatan dipindah ke ${guestKindName(data.jenis).toLowerCase()}.`);refresh();},
   {submit:'Pindahkan',note:'Dampaknya mengikuti jenis barunya saat nanti disetujui.'});
  const kind=dialogEl.querySelector('[data-guest-kind]'),code=dialogEl.querySelector('[data-guest-code]');
  const sync=()=>{let pertama=null;for(const opt of code.options){const cocok=opt.dataset.jenis===kind.value;opt.hidden=!cocok;opt.disabled=!cocok;if(cocok&&!pertama)pertama=opt;}
   if(code.selectedOptions[0]?.dataset.jenis!==kind.value&&pertama)code.value=pertama.value;};
  kind.addEventListener('change',sync);sync();
 }
}
async function flagAction(action,id){
 const f=M.flags.items.find(x=>x.id===id);if(!f)return;
 const send=async(tindakan,catatan='')=>{await post('visits/flags/decide',{id:f.id,row_version:f.row_version,action:tindakan,catatan});};
 if(action==='flag-approve'){
  if(!await confirmDialog(f.jenis==='berat'?'Setujui pelanggaran berat?':'Setujui apresiasi?',f.jenis==='berat'?`<strong>${esc(f.guideName)}</strong> gugur reward bulan ${esc(monthLabel(f.tanggal.slice(0,7)))}. Keputusan diaudit dan bisa dibuka kembali.`:`Apresiasi untuk <strong>${esc(f.guideName)}</strong> dipakai sebagai penentu bila nilainya sama dengan guide lain.`,'Setujui'))return;
  await send('setujui');toast('Laporan disetujui.');refresh();return;
 }
 if(action==='flag-reopen'){await send('buka');toast('Laporan dibuka kembali.');refresh();return;}
 formDialog('Tolak laporan',`<p class="full">${esc(f.label)} — <strong>${esc(f.guideName)}</strong>, ${esc(formatDate(f.tanggal))}.</p><label class="field full"><span>Alasan penolakan</span><textarea name="catatan" rows="3" maxlength="500" required></textarea></label>`,
  async data=>{await send('tolak',data.catatan);toast('Laporan ditolak.');refresh();},{submit:'Tolak laporan'});
}

/* ---------- Aturan nilai, jenis temuan, petugas, petunjuk ---------- */
const kindLabel={teguran:'Teguran',berat:'Pelanggaran berat',apresiasi:'Apresiasi',positif:'Review positif',review:'Review negatif',komplain:'Komplain'};
// Keterangan tiap daftar jenis (diperbarui 14 Desember 2026: review positif menambah nilai
// akhir, review negatif memotongnya, dan komplain menghapus perolehan satu minggu).
const kindNote=(k,reports)=>({berat:reports?'Dilihat sendiri oleh petugas pos. Bila disetujui Pengelola, nilai guide bulan itu dihapus (0) dan keluar dari peringkat.':'Tidak dirata-rata. Bila disetujui Pengelola, guide gugur reward bulan itu.',
 apresiasi:'Tidak masuk nilai. Bila disetujui, menjadi penentu saat nilai sama.',
 komplain:'Dugaan pelanggaran serius yang tercatat petugas, di Pos 1/3 maupun lewat portal. Bila disetujui, seluruh perolehan nilai guide pada minggu tanggal kejadian dihapus.',
 review:'Keluhan pelayanan dari wisatawan, lewat kartu QR di pos atau pengaduan langsung. Bila disetujui, nilai akhir bulan itu dipotong.',
 positif:'Pujian wisatawan, lewat kartu QR di pos atau disampaikan langsung kepada petugas. Bila disetujui, nilai akhir bulan itu ditambah.'})[k];
function scoringPage(){
 const d=M.scoring,manage=d.can_manage,a=d.aturan,now=a.berlaku,next=a.bulan_depan_aturan,reports=d.petunjuk.pot_review!==undefined;
 const ruleRow=r=>`<tr><td>${esc(monthLabel(r.berlaku_mulai))}</td><td>−${number(r.pot_id)}</td><td>−${number(r.pot_tidak)}</td><td>0 … ${etikaSum(r.etika_min)}</td><td>${number(r.minimal)}</td><td>${r.berlaku_mulai>a.bulan_ini?`<span class="badge warm">Rencana</span>${manage?` ${btn('Batalkan','rule-delete','close','text',`data-month="${esc(r.berlaku_mulai)}"`)}`:''}`:r.berlaku_mulai===now.berlaku_mulai?'<span class="badge positive">Berlaku</span>':'<span class="muted">Riwayat</span>'}</td></tr>`;
 const types=k=>d.jenis.filter(t=>t.jenis===k).map(t=>`<tr class="${t.aktif?'':'visit-dim'}"><td>${esc(t.label)}<br><span class="muted text-small">${esc(t.kode)}</span></td><td>${t.perlu_catatan?'Wajib':'Tidak'}</td><td>${t.aktif?'Aktif':'Nonaktif'}</td>${manage?`<td>${btn('Ubah','type-edit','settings','text',`data-kode="${esc(t.kode)}"`)}</td>`:''}</tr>`);
 const typeCard=k=>card(kindLabel[k],kindNote(k,reports),
  table(['Jenis','Catatan','Status',...(manage?['']:[])],types(k)),manage?btn('Tambah','type-new','plus','outlined',`data-jenis="${k}"`):'');
 // Teguran perilaku diganti Etika sejak 17 November 2026 (hanya 0…−10 sejak 6 Desember); jenis teguran lama
 // tetap tersimpan untuk label penilaian formulir 2.2, tetapi tidak lagi diatur di sini.
 return `${head('Aturan Nilai',`Nilai pengantaran = 100 − potongan + Etika. Petugas pos mencatat ID-Card, seragam, dan Etika; besar potongan ditetapkan di sini. Perubahan berlaku mulai bulan depan dan diaudit. Tidak ada ambang nilai: peringkat memakai nilai akhir.${reports?' Review dan komplain yang disetujui ikut menentukan nilai akhir bulanan.':''}`)}
 <div class="stats-grid">${stat('Tanpa ID-Card',`−${now.pot_id}`)}${stat('Seragam Tidak Sesuai',`−${now.pot_tidak}`,'dua pilihan: Sesuai atau Tidak Sesuai')}${stat('Etika',`0 … ${etikaSum(now.etika_min)}`,'hanya pengurangan; 0 = standar')}${stat('Minimal pengantaran',number(now.minimal),'di bawahnya: belum cukup data')}${reports?`${stat('Review positif',`+${d.petunjuk.poin_positif??200}`,'poin pada nilai akhir bulan kejadian')}${stat('Review negatif',`−${d.petunjuk.pot_review}`,'poin dari nilai akhir bulan kejadian')}${stat('Komplain','perolehan 1 minggu','nilai minggu tanggal kejadian dihapus')}`:''}</div>
 <div class="visit-stack">${card(`Aturan bulan ${monthLabel(a.bulan_ini)} dan sesudahnya`,`${monthLabel(a.bulan_depan)}: ${ruleLine(next)}, Etika 0 … ${etikaSum(next.etika_min)}, minimal ${next.minimal} pengantaran. Aturan bulan berjalan tidak bisa diubah.`,
  table(['Berlaku mulai','Tanpa ID','Seragam tidak sesuai','Etika','Minimal','Status'],a.riwayat.slice().reverse().map(ruleRow)),manage?btn(`Atur ${monthLabel(a.bulan_depan)}`,'rule-edit','settings','primary'):'')}
 <div class="visit-grid">${typeCard('berat')}${typeCard('apresiasi')}</div>
 ${reports?card('Review wisatawan dan komplain','Dicatat petugas pos lewat menu HP, atau diisi staff di menu Review. Keduanya diputuskan Pengelola; yang menunggu belum berdampak. Nilai akhir bulanan = nilai pengantaran (sesudah perolehan minggu berkomplain dihapus) + poin review positif − potongan review negatif, paling rendah 0.',
  `<div class="card-body"><p><strong>Review positif:</strong> +${esc(String(d.petunjuk.poin_positif??200))} poin per review yang disetujui.</p><p><strong>Review negatif:</strong> −${esc(String(d.petunjuk.pot_review))} poin per review yang disetujui.</p><p><strong>Komplain:</strong> menghapus seluruh perolehan nilai guide pada minggu Senin–Minggu tanggal kejadian, dan baru bisa disetujui setelah klarifikasi guide dicatat.</p><p class="muted text-small">Angkanya dibekukan di tiap catatan saat disetujui, jadi keputusan lama tidak ikut berubah.</p></div>`,manage?btn('Ubah besar dampak','report-settings','settings','outlined'):''):''}
 ${reports?`<div class="visit-grid">${typeCard('positif')}${typeCard('review')}${typeCard('komplain')}</div>`:''}
 ${manage?card('Petugas penilai','Dipilih petugas sekali per shift di HP pos (berlaku 8 jam). Nama yang dinonaktifkan tidak muncul lagi di HP.',table(['Nama','Keterangan','Status',''],d.petugas.map(p=>`<tr class="${p.aktif?'':'visit-dim'}"><td><strong>${esc(p.nama)}</strong></td><td>${esc(p.keterangan||'—')}</td><td>${p.aktif?'Aktif':'Nonaktif'}</td><td>${btn('Ubah','assessor-edit','settings','text',`data-id="${esc(p.id)}"`)}</td></tr>`),'Belum ada petugas. Tanpa daftar ini, HP pos menyimpan penilaian tanpa nama petugas.'),btn('Tambah petugas','assessor-new','plus','outlined')):''}
 ${card('Petunjuk di formulir pos','Tampil di bawah tombol masing-masing, supaya Pos 1 dan Pos 3 memakai patokan yang sama. Patokan Etika berlaku untuk semua pos dan tidak diubah di sini.',`<div class="card-body"><p><strong>ID-Card:</strong> ${esc(d.petunjuk.petunjuk_id)}</p><p><strong>Seragam:</strong> ${esc(d.petunjuk.petunjuk_seragam)}</p><p><strong>Etika:</strong> ${esc(etikaPatokan)}</p></div>`,manage?btn('Ubah petunjuk','form-edit','settings','outlined'):'')}</div>
 <p class="muted visit-note">HP pos memperbarui daftar jenis, petugas, dan petunjuk bersama daftar guide (paling lama 10 menit, atau lewat Pengaturan → Tes Koneksi).</p>`;
}
function ruleDialog(){
 const a=M.scoring.aturan,r=a.bulan_depan_aturan,num=(name,label,min,max)=>`<label class="field"><span>${label}</span><input type="number" name="${name}" min="${min}" max="${max}" step="1" required value="${esc(r[name])}"></label>`;
 const batas=M.scoring.aturan.batas||{};
 formDialog(`Aturan mulai ${monthLabel(a.bulan_depan)}`,`${num('pot_id','Potongan tanpa ID-Card',0,50)}${num('pot_tidak','Potongan seragam tidak sesuai',0,50)}${num('etika_min','Potongan Etika paling banyak (angka minus)',batas.etika_min??-50,0)}${num('minimal','Minimal pengantaran sebulan',1,60)}`,
  async data=>{await post('visits/scoring/rule',{...data,berlaku_mulai:a.bulan_depan});toast(`Aturan ${monthLabel(a.bulan_depan)} disimpan.`);refresh();},
  {note:'Tanpa ID + seragam tidak sesuai + potongan Etika terbesar paling banyak 100, supaya nilai pengantaran tidak pernah di bawah 0. Etika ditambahkan langsung ke nilai (tidak ada plus). Bulan berjalan tetap memakai aturannya.'});
}
function typeDialog(t,jenis){
 const k=t?t.jenis:jenis;
 formDialog(t?`Ubah ${kindLabel[k].toLowerCase()}`:`Tambah ${kindLabel[k].toLowerCase()}`,`<label class="field full"><span>Nama jenis</span><input name="label" maxlength="80" required value="${esc(t?.label||'')}"></label>
  ${k==='teguran'?`<label class="check-field full"><input type="checkbox" name="perlu_catatan" ${t?.perlu_catatan?'checked':''}><span>Wajib disertai catatan (mis. "teguran lain")</span></label>`:''}
  <label class="check-field full"><input type="checkbox" name="aktif" ${!t||t.aktif?'checked':''}><span>Aktif — tampil di HP pos</span></label>`,
  async data=>{await post('visits/scoring/types',{...(t?{kode:t.kode,row_version:t.row_version}:{jenis:k}),label:data.label,perlu_catatan:data.perlu_catatan===true,aktif:data.aktif===true});toast('Jenis temuan disimpan.');refresh();},
  {note:t?'Kode tidak berubah, jadi penilaian lama tetap merujuk jenis ini. Jenis tidak dihapus, hanya dinonaktifkan.':'Kode dibentuk dari nama dan tidak pernah dipakai ulang.'});
}
function assessorDialog(p){
 formDialog(p?'Ubah petugas':'Tambah petugas',`<label class="field full"><span>Nama petugas</span><input name="nama" maxlength="120" required value="${esc(p?.nama||'')}"></label><label class="field full"><span>Keterangan (mis. pos atau unit)</span><input name="keterangan" maxlength="80" value="${esc(p?.keterangan||'')}"></label>
  <label class="check-field full"><input type="checkbox" name="aktif" ${!p||p.aktif?'checked':''}><span>Aktif — bisa dipilih di HP pos</span></label>`,
  async data=>{await post('visits/scoring/assessors',{...(p?{id:p.id,row_version:p.row_version}:{}),nama:data.nama,keterangan:data.keterangan,aktif:data.aktif===true});toast('Petugas disimpan.');refresh();});
}
function reportSettingsDialog(){
 const f=M.scoring.petunjuk;
 formDialog('Besar dampak review',`<label class="field"><span>Poin review positif</span><input type="number" name="poin_positif" min="1" max="1000" step="1" required value="${esc(f.poin_positif??200)}"></label>
  <label class="field"><span>Potongan review negatif</span><input type="number" name="pot_review" min="1" max="100" step="1" required value="${esc(f.pot_review)}"></label>`,
  async data=>{await post('visits/scoring/reports',{poin_positif:Number(data.poin_positif),pot_review:Number(data.pot_review),row_version:f.row_version});toast('Besar dampak review disimpan.');refresh();},
  {note:'Dipakai saat Pengelola menyetujui review. Angkanya dibekukan di tiap catatan, jadi keputusan yang sudah diambil tidak ikut berubah.'});
}
function formSettingsDialog(){
 const f=M.scoring.petunjuk;
 formDialog('Petunjuk di formulir pos',`<label class="field full"><span>ID-Card</span><textarea name="petunjuk_id" rows="2" maxlength="300" required>${esc(f.petunjuk_id)}</textarea></label><label class="field full"><span>Seragam (daftar atribut wajib)</span><textarea name="petunjuk_seragam" rows="4" maxlength="500" required>${esc(f.petunjuk_seragam)}</textarea></label>`,
  async data=>{await post('visits/scoring/form',{...data,row_version:f.row_version});toast('Petunjuk disimpan. HP pos memakainya setelah daftar diperbarui.');refresh();},{wide:true});
}

export async function loadVisitsPage(route){
 try{
  if(route==='visits'){
   const [overview,activity,sheet]=await Promise.all([api(`visits/overview?${range()}`),api('visits/activity').catch(()=>null),api('visits/sheet').catch(()=>null)]);
   M.overview=overview;M.activity=activity;M.sheet=sheet;return dashboard();
  }
  if(route==='visits-guides'){M.guides=(await api('visits/guides')).items;return guidesPage();}
  if(route==='visits-records'){const [,scoring]=await Promise.all([loadRecords(),api('visits/scoring').catch(()=>null)]);M.scoring=scoring;return recordsPage();}
  if(route==='visits-flags'){await loadVerification();return flagsPage();}
  if(route==='visits-reviews'){await loadReviews();return reviewsPage();}
  if(route==='visits-scoring'){M.scoring=await api('visits/scoring');return scoringPage();}
  if(route==='visits-links'){const [links,sheet]=await Promise.all([api('visits/links'),api('visits/sheet').catch(()=>null)]);M.links=links;M.sheet=sheet;return linksPage();}
  if(route==='visits-reports'){
   M.reportMode||=rememberedMode();M.reportDay||=localToday();M.reportWeek||=weekStartOf(localToday());
   const [report,history]=await Promise.all([loadReport(),permitted('visits.settings.manage')?api('visits/history').catch(()=>null):null]);M.report=report;M.history=history;return reportsPage();
  }
 }catch(error){if(error.name==='AbortError')throw error;return unavailable(visitTitles[route],error,route==='visits-reports'?periodBar:filters);}
 return unavailable(visitTitles[route]);
}

export function bindVisitsPage(route){
 if(route==='visits-reports')mountReportChart();
 const root=document.querySelector('#main');if(!root||root.dataset.visitBound)return;root.dataset.visitBound='1';
 root.addEventListener('input',e=>{const key=e.target.dataset?.visitField;if(!key)return;M[key]=e.target.value;if(['guideQuery','guideKategori','guideRegu','guideAktif'].includes(key)&&state.route==='visits-guides')rerender(guidesPage,e.target);});
 root.addEventListener('change',e=>{const key=e.target.dataset?.visitFilter;if(key)M.recordFilter[key]=e.target.value;const field=e.target.dataset?.visitField;if(field&&e.target.tagName==='SELECT')M[field]=e.target.value;
  // Laporan: bulan dan tanggal langsung diterapkan. Tanggal setengah diketik (tahun 0002) diabaikan.
  if(state.route!=='visits-reports')return;
  if(field==='month')refresh();
  const day=e.target.value;if(!(day>='2025-01-01'&&day<=localToday()))return;
  if(field==='reportDayPick'){M.reportDay=day;refresh();}
  if(field==='reportWeekPick'){M.reportWeek=weekStartOf(day);refresh();}
 });
 root.addEventListener('click',async e=>{
  const el=e.target.closest('[data-visit]');if(!el||!visitRoutes.includes(state.route))return;
  const action=el.dataset.visit;el.disabled=true;
  try{
   if(action==='apply'||action==='retry'){if(M.from>M.to||M.flagFrom>M.flagTo||M.reviewFrom>M.reviewTo)throw new Error('Tanggal mulai harus sebelum tanggal akhir.');refresh();return;}
   // Ganti jenis laporan: grafik kembali ke rentang bawaannya (per jam untuk harian, per hari lainnya).
   if(action==='report-mode'){M.reportMode=['hari','minggu'].includes(el.dataset.mode)?el.dataset.mode:'bulan';M.trendScope='';rememberMode(M.reportMode);refresh();return;}
   if(action==='report-prev'||action==='report-next'){const step=action==='report-prev'?-1:1;
    if(M.reportMode==='hari')M.reportDay=shiftDay(M.reportDay,step);else if(M.reportMode==='minggu')M.reportWeek=shiftDay(M.reportWeek,7*step);else M.month=addMonth(M.month,step);refresh();return;}
   if(action==='report-current'){M.reportDay=localToday();M.reportWeek=weekStartOf(localToday());M.month=localToday().slice(0,7);refresh();return;}
   if(action==='report-records'){M.from=M.to=M.reportDay;M.recordFilter={pos:'',regu:'',status:''};location.hash='#visits-records';return;}
   if(action==='trend-scope'){M.trendScope=el.dataset.scope;root.innerHTML=reportsPage();mountReportChart();root.querySelector(`[data-visit="trend-scope"][data-scope="${M.trendScope}"]`)?.focus();return;}
   if(action==='guide-new'){guideForm(null);return;}
   if(action==='guide-import'){importDialog();return;}
   if(action==='guide-edit'){guideForm(M.guides.find(g=>g.guideId===el.dataset.id));return;}
   if(action==='records-more'){await loadRecords(true);root.innerHTML=recordsPage();return;}
   if(action==='export-records'){await exportRecords();return;}
   if(action==='export-report'){await exportReport();return;}
   if(action==='history-start'){historyDialog(M.history);return;}
   if(action==='history-cancel'){await cancelHistory();return;}
   if(action.startsWith('sheet-')){await sheetAction(action);return;}
   if(action.startsWith('link-')){await linkAction(action,Number(el.dataset.pos));return;}
   if(action.startsWith('flag-')){await flagAction(action,el.dataset.id);return;}
   if(action.startsWith('guest-')){await guestAction(action,el.dataset.id,el);return;}
   if(action==='report-settings'){reportSettingsDialog();return;}
   if(action==='rule-edit'){ruleDialog();return;}
   if(action==='rule-delete'){if(!await confirmDialog('Batalkan rencana aturan?',`Aturan ${esc(monthLabel(el.dataset.month))} kembali memakai aturan sebelumnya.`,'Batalkan rencana','danger'))return;await post('visits/scoring/rule-delete',{berlaku_mulai:el.dataset.month});toast('Rencana aturan dibatalkan.');refresh();return;}
   if(action==='type-new'){typeDialog(null,el.dataset.jenis);return;}
   if(action==='type-edit'){typeDialog(M.scoring.jenis.find(t=>t.kode===el.dataset.kode));return;}
   if(action==='assessor-new'){assessorDialog(null);return;}
   if(action==='assessor-edit'){assessorDialog(M.scoring.petugas.find(p=>p.id===el.dataset.id));return;}
   if(action==='form-edit'){formSettingsDialog();return;}
  }catch(error){toast(error.message,true);}
  finally{el.disabled=false;}
 });
}
// Saringan Data Guide digambar ulang tanpa memuat ulang data; fokus ketikan dipertahankan.
function rerender(render,target){const root=document.querySelector('#main'),key=target.dataset.visitField,pos=target.selectionStart;root.innerHTML=render();const next=root.querySelector(`[data-visit-field="${key}"]`);if(next){next.focus();if(pos!=null&&next.setSelectionRange)try{next.setSelectionRange(pos,pos);}catch{}}}
