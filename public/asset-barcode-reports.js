import {api,permitted,post,state,uploadFile} from './api.js';
import {dialog,esc,formDialog,formatDate,formatTime,number,toast} from './ui.js';
import {action,changed,col,display,filterForm,heading,input,navigate,pager,read,section,select,table,textarea} from './asset-ui.js';

const path='assets/barcode-reports',route='asset-barcode-reports';
const allowed=()=>permitted('assets.events.read');
const canReport=()=>allowed()&&permitted('assets.events.record');
const canResolve=()=>allowed()&&permitted('assets.events.approve');
const statusLabel=s=>s==='RESOLVED'?'Selesai':'Menunggu tindak lanjut';
const statusBadge=s=>`<span class="badge ${s==='RESOLVED'?'positive':'warm'}">${statusLabel(s)}</span>`;
const time=v=>v?formatDate(v)+', '+formatTime(v)+' WITA':'—';
const statusItems=[{id:'OPEN',name:'Menunggu tindak lanjut'},{id:'RESOLVED',name:'Selesai'},{id:'ALL',name:'Semua status'}];
const detail=(label,value)=>`<div><dt>${esc(label)}</dt><dd>${display(value)}</dd></div>`;

export async function barcodeReportPage(ctx){
  const p=ctx.params,data=await read(path,{status:p.status||'OPEN',q:p.q,page:p.page,page_size:25});
  ctx.barcodeReports=data.rows;
  return heading('Hilang Barcode','Laporan barang yang ditemukan tanpa label barcode, termasuk aset yang belum teridentifikasi.',canReport()?action('Laporkan barang','barcode-new','','plus','primary'):'')+
    section('Daftar laporan',`<div class="asset-barcode-summary"><span class="badge warm">${number(data.open_count)} menunggu tindak lanjut</span></div>`+
      filterForm(input('Cari barang','q',p.q,'search','placeholder="Nama, tempat, pengguna" maxlength="200"')+select('Status','status',statusItems,p.status||'OPEN',null),route)+
      table([col('Barang','description'),col('Tempat','location'),col('Pengguna','holder_name'),col('Dilaporkan','created_at',r=>esc(time(r.created_at))),col('Petugas','reporter_name'),
        col('Status','status',r=>statusBadge(r.status)),col('Tindakan','',r=>action('Lihat laporan','barcode-detail',r.id,'eye','text'))],
        data.rows,'Tidak ada laporan sesuai saringan.','asset-barcode-table')+pager(ctx,data.total));
}

function reportForm(){
  const session=state.me;
  let uploaded,selected,previewUrl;
  const fields='<label class="field full"><span>Foto barang *</span><input name="photo" type="file" accept="image/jpeg,image/png" capture="environment" required><small>JPEG/PNG, maksimal 10 MB.</small></label>'+
    '<figure class="asset-barcode-photo full" data-photo-preview hidden><img alt="Pratinjau foto barang"></figure>'+
    textarea('Deskripsi nama barang *','description','','required maxlength="500" placeholder="Contoh: Kursi kerja hitam tanpa label"')+
    input('Tempat *','location','','text','required maxlength="200" placeholder="Contoh: Ruang Sekretariat"')+
    input('Nama pengguna (jika ada)','holder_name','','text','maxlength="200" placeholder="Opsional"');
  const modal=formDialog('Laporkan Hilang Barcode',fields,async(d,f)=>{
    const photo=f.elements.photo.files[0];
    if(!photo||!['image/jpeg','image/png'].includes(photo.type))throw new Error('Pilih foto JPEG atau PNG.');
    if(!d.description.trim()||!d.location.trim())throw new Error('Deskripsi dan tempat wajib diisi.');
    if(photo!==selected||!uploaded){uploaded=(await uploadFile(photo)).id;selected=photo;}
    if(!session||state.me!==session)throw new Error('Sesi berubah. Buka kembali formulir.');
    await post(path,{description:d.description,location:d.location,holder_name:d.holder_name,file_id:uploaded});
    toast('Laporan terkirim kepada Pengelola Aset.');
    navigate(route,{status:'OPEN'});
  },{wide:true,submit:'Kirim laporan',note:'Barang tidak akan dihapus atau ditandai hilang dari register. Pengelola Aset akan menindaklanjuti labelnya.'});
  const photo=modal.querySelector('[name="photo"]'),preview=modal.querySelector('[data-photo-preview]');
  const clear=()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;preview.hidden=true;};
  photo.addEventListener('change',()=>{
    clear();uploaded=null;selected=null;
    const file=photo.files[0];
    if(file&&['image/jpeg','image/png'].includes(file.type)&&file.size<=10*1024*1024){previewUrl=URL.createObjectURL(file);preview.querySelector('img').src=previewUrl;preview.hidden=false;}
  });
  const close=()=>modal.close();
  document.addEventListener('session-ended',close);
  modal.addEventListener('close',()=>{clear();document.removeEventListener('session-ended',close);},{once:true});
}

function resolveReport(r){
  formDialog('Selesaikan laporan',textarea('Catatan tindak lanjut *','resolution_note','','required maxlength="1000" placeholder="Contoh: Label dicetak ulang dan ditempel; kode aset BP.…"'),async d=>{
    await post(path+'/'+encodeURIComponent(r.id)+'/resolve',{resolution_note:d.resolution_note,row_version:r.row_version});
    changed('Tindak lanjut tersimpan. Laporan selesai.');
  },{submit:'Tandai selesai',note:'Pastikan label sudah ditangani atau hasil penelusuran dicatat.'});
}
function viewReport(r){
  const modal=dialog('Detail laporan Hilang Barcode',`<p>${statusBadge(r.status)}</p><dl class="asset-facts">
    ${detail('Deskripsi nama barang',r.description)}${detail('Tempat',r.location)}${detail('Nama pengguna',r.holder_name)}
    ${detail('Petugas pelapor',r.reporter_name)}${detail('Waktu laporan',time(r.created_at))}
    ${r.status==='RESOLVED'?detail('Catatan tindak lanjut',r.resolution_note)+detail('Diselesaikan oleh',r.resolver_name)+detail('Waktu penyelesaian',time(r.resolved_at)):''}
    </dl><figure class="asset-barcode-photo"><img data-report-photo alt="Foto barang" hidden><figcaption data-photo-status role="status">Memuat foto…</figcaption></figure>
    <div class="actions"><button type="button" class="button outlined" data-retry-photo hidden>Coba muat foto lagi</button>
    ${r.status==='OPEN'&&canResolve()?'<button type="button" class="button primary" data-resolve-barcode>Tandai selesai</button>':''}</div>`,{wide:true});
  let url;
  const controller=new AbortController(),img=modal.querySelector('[data-report-photo]'),status=modal.querySelector('[data-photo-status]'),retry=modal.querySelector('[data-retry-photo]');
  async function load(){
    retry.hidden=true;status.textContent='Memuat foto…';
    try{
      const blob=await api('files/'+encodeURIComponent(r.file_id)+'?inline=1',{responseType:'blob',signal:controller.signal});
      if(!['image/jpeg','image/png'].includes(blob.type))throw new Error('Berkas foto tidak valid.');
      if(!modal.open)return;
      if(url)URL.revokeObjectURL(url);url=URL.createObjectURL(blob);img.src=url;img.hidden=false;status.textContent='';
    }catch(e){if(modal.open){status.textContent=e.message||'Foto gagal dimuat.';retry.hidden=false;}}
  }
  img.addEventListener('error',()=>{img.hidden=true;status.textContent='Foto gagal dibuka.';retry.hidden=false;});
  retry.addEventListener('click',load);
  modal.querySelector('[data-resolve-barcode]')?.addEventListener('click',()=>{modal.close();resolveReport(r);});
  const close=()=>modal.close();
  document.addEventListener('session-ended',close);
  modal.addEventListener('close',()=>{controller.abort();if(url)URL.revokeObjectURL(url);document.removeEventListener('session-ended',close);},{once:true});
  void load();
}

export function barcodeReportAction(ctx,type,id){
  if(type==='barcode-new'&&canReport())reportForm();
  if(type==='barcode-detail'&&allowed()){
    const r=ctx.barcodeReports?.find(report=>report.id===id);
    if(r)viewReport(r);
  }
}
