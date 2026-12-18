import {permitted,post,patch,uploadFile} from './api.js';
import {dialog,esc,formatDate,formDialog,icon,number,toast} from './ui.js';
import {encodeQR} from './vendor/qr.js';
import {assetInspectionPill,historyInspectionPill,inspectionChoices,inspectionEvent,inspectionOptions,inspectionResult,inspectionText,action,changed,col,display,downloadExcel,filterForm,heading,holderBlank,holderKey,href,input,inputTime,latestFirst,link,money,monthNow,navigate,opts,orderSelect,pager,pill,printPreview,read,section,select,stat,table,textarea,today} from './asset-ui.js';
import {barcodeReportPage,barcodeReportAction} from './asset-barcode-reports.js';
import {stockPage,stockAction} from './asset-stock.js';
import {financePage,financeAction,financialTable} from './asset-finance.js';

const areaMenu=(prefix,pemda)=>[
  [prefix+'-scan',pemda?'Pengecekan Aset Pemda':'Pengecekan Asset','search','assets.registry.read'],
  [prefix+'-list',pemda?'Daftar Aset Pemda':'Daftar Aset','package','assets.registry.read'],
  [prefix+'-history',pemda?'History Pemda':'History','log','assets.events.read'],
  [prefix+'-depreciation',pemda?'Penyusutan Pemda':'Penyusutan','chart','assets.depreciation.read'],
  [prefix+'-categories',pemda?'Kategori Pemda':'Kategori','category','assets.registry.manage'],
  [prefix+'-subcategories',pemda?'Subkategori Pemda':'Subkategori','folder','assets.registry.manage']
];
export const assetNavGroups=[
  ['Aset · Inventory',[['assets','Beranda','dashboard','assets:any'],['asset-reports','Laporan','chart','assets.reports.read']]],
  ['Asset',[...areaMenu('asset',false).slice(0,1),['asset-barcode-reports','Hilang Barcode','tag','assets.events.read'],...areaMenu('asset',false).slice(1)]],['Aset Pemda',areaMenu('pemda',true)],
  ['Inventory',[['inventory-list','Daftar Inventory','package','inventory.items.read'],['inventory-movements','Mutasi','log','inventory.stock.read'],['inventory-recap','Rekap Mutasi','chart','inventory.reports.read'],['inventory-categories','Kategori','category','inventory.items.manage'],['inventory-groups','Group','folder','inventory.items.manage']]],
  ['Pengaturan',[['asset-locations','Lokasi','location','assets.registry.manage']]]
];
export const assetTitles=Object.fromEntries(assetNavGroups.flatMap(([,entries])=>entries.map(([route,title])=>[route,title])));
export const assetRoutes=Object.keys(assetTitles);
const statuses=['Tersedia','Digunakan','Perbaikan','Hilang','Dihapuskan'];
const conditions=['Baik','Rusak Ringan','Rusak Berat'];
const events=['Pengecekan','Penyerahan','Pengembalian','Perbaikan','Selesai Perbaikan','Penghapusan','Hilang'];
const decisionText={PENDING:'Menunggu persetujuan',APPROVED:'Disetujui',REJECTED:'Ditolak',RECORDED:'Tercatat'};
const regRead=()=>permitted('assets.registry.read');
const regManage=()=>permitted('assets.registry.manage');
const values=()=>permitted('assets.registry.values');
const eventWrite=()=>permitted('assets.events.record');
const labels=()=>permitted('assets.labels.print');
const reportExport=()=>permitted('assets.reports.export');
const masterPath=ctx=>ctx.route.endsWith('subcategories')?'subcategories':ctx.route.endsWith('categories')?'categories':'locations';
const activeAsset=a=>a&&!a.voided_at&&!['Hilang','Dihapuskan'].includes(a.status);
const getMasters=ctx=>read('assets/masters',{ownership:ctx.owner});
const getAsset=async id=>(await read('assets/register/'+encodeURIComponent(id))).asset;
const assetPrefix=(ctx,asset)=>asset?.ownership==='PEMDA'?'pemda':asset?.ownership==='REGULER'?'asset':ctx.prefix;
const detailLink=(ctx,id)=>link('Lihat Detail',assetPrefix(ctx,ctx.rows?.find(r=>r.id===id))+'-list',{id},'eye','text');
let latest,sequence=0;

async function dashboard(ctx) {
  const [register,low,finance,recent,stock,barcodeReports]=await Promise.all([
    regRead()?read('assets/overview'):null,
    permitted('inventory.items.read')?read('inventory/items',{low:1,limit:5}):null,
    permitted('assets.reports.read')?read('assets/reports',{month:monthNow()}):null,
    permitted('assets.events.read')?read('assets/events',{page_size:5}):null,
    permitted('inventory.stock.read')?read('inventory/movements',{limit:5}):null,
    permitted('assets.events.read')?read('assets/barcode-reports',{status:'OPEN',page_size:1}).catch(()=>null):null
  ]);
  const cards=[];
  if(register)cards.push(stat('Aset reguler',number(register.regular),'package','asset-list'),stat('Aset Pemda',number(register.pemda),'building','pemda-list'),stat('Belum dicek 12 bulan',number(register.overdue),'clock','asset-list',{overdue:1,scope:'all'}),stat('Aset rusak',number(register.damaged),'incident','asset-list',{damaged:1,scope:'all'}));
  if(barcodeReports)cards.push(stat('Hilang Barcode · Menunggu',number(barcodeReports.open_count),'tag','asset-barcode-reports'));
  if(low)cards.push(stat('Stok menipis',number(low.total),'inbox','inventory-list',{low:1}));
  if(register?.return_due)cards.push(stat('Perlu pengembalian',number(register.return_due),'usercheck','asset-list',{return_due:1,scope:'all'}));
  return heading('Beranda Aset','',regRead()?link('Pengecekan Asset','asset-scan',{},'search','primary'):'')+
    (cards.length?`<div class="stats-grid asset-stats">${cards.join('')}</div>`:'')+
    (finance?section('Laporan Aktiva Tetap · '+monthNow(),financialTable(finance.items),link('Laporan','asset-reports',{},'chart','text')):'')+
    (low?section('Stok menipis',table([col('Kode Barang','code'),col('Nama Barang','name',r=>`<a href="${esc(href('inventory-list',{id:r.id}))}">${esc(r.name)}</a>`),col('Saldo','balance'),col('Satuan','unit_name')],low.items,'Semua barang aktif berada di atas ambang stok.'),link('Daftar Inventory','inventory-list',{low:1},'arrow','text')):'')+
    (recent?section('History terbaru',table([col('Tanggal','event_date',r=>formatDate(r.event_date)),col('Asset Code','asset_code'),col('Nama','asset_name'),col('Jenis','kind'),col('Kondisi','condition',historyInspectionPill),col('Keputusan','decision',r=>pill(decisionText[r.decision]||r.decision||'Tercatat'))],recent.rows,'Belum ada riwayat aset.')):'')+
    (stock?section('Mutasi terbaru',table([col('Tanggal','occurred_on',r=>formatDate(r.occurred_on)),col('Nama Barang','item_name'),col('Jumlah','delta'),col('Balance','balance_after')],stock.items,'Belum ada mutasi persediaan.')):'');
}

function registerColumns(ctx) {
  const page=Number(ctx.params.page)||1;
  return [
    col('No','',(_,i)=>number((page-1)*25+i+1),false),
    col('Actions','',r=>`<div class="asset-row-actions">${detailLink(ctx,r.id)}${labels()?action('Cetak','label',r.id,'tag','text'):''}${regManage()&&activeAsset(r)?action('Edit','asset-edit',r.id,'edit','text'):''}</div>`),
    col('Asset Code','code',r=>`<code>${esc(r.code)}</code>`),...(latestFirst(ctx.params)?[col('Diinput','input_at',r=>esc(inputTime(r.input_at)))]:[]),col('Barcode','barcode',undefined,false),col('Kategori','category_name',undefined,false),col('Sub Kategori','subcategory_name'),col('Nama','name'),col('Jumlah','',()=>'1',false),col('Tgl Perolehan','acquired_on',r=>formatDate(r.acquired_on),false),col('Sumber','source',undefined,false),
    ...(values()?[col('Harga Perolehan','acquisition_cost',r=>esc(money(r.acquisition_cost)),false)]:[]),
    col('Umur Ekonomis (Tahun)','life_months',r=>r.life_months?number(r.life_months/12):'—',false),
    ...(values()?[col('Penyusutan/Bulan','',r=>r.life_months?esc(money(Math.round(r.acquisition_cost/r.life_months))):'—',false)]:[]),
    col('Lokasi','location_name'),col('Bidang','unit_name',undefined,false),col('Pengguna','employee_name'),col('Status','status',r=>pill(r.status)),col('Kondisi Barang','condition',assetInspectionPill),
    ...(permitted('assets.events.read')?[col('Histories','histories_count',r=>`<a href="${esc(href(assetPrefix(ctx,r)+'-history',{asset_id:r.id}))}">${number(r.histories_count)} riwayat</a>`,false)]:[])
  ];
}
async function registerPage(ctx) {
  const p=ctx.params;
  const all=p.scope==='all'&&ctx.prefix==='asset';
  const filters={ownership:all?'':ctx.owner,q:p.q,category_id:p.category_id,subcategory_id:p.subcategory_id,inspection_result:p.inspection_result||p.condition,status:p.status,location_id:p.location_id,org_unit_id:p.org_unit_id,overdue:p.overdue,damaged:p.damaged,return_due:p.return_due,sort:p.sort};
  const [masters,result]=await Promise.all([getMasters(ctx),read('assets/register',{...filters,page:p.page,page_size:25})]);
  ctx.rows=result.rows;ctx.masters=masters;ctx.filter=filters;
  const detailFilters=select('Kategori','category_id',masters.categories,p.category_id,'Semua kategori')+select('Sub Kategori','subcategory_id',masters.subcategories,p.subcategory_id,'Semua subkategori')+
    select('Hasil inventarisasi','inspection_result',inspectionOptions,p.inspection_result||p.condition,'Semua kondisi')+select('Lokasi','location_id',masters.locations,p.location_id,'Semua lokasi')+select('Bidang','org_unit_id',masters.units,p.org_unit_id,'Semua bidang');
  const flags=[['overdue','Belum dicek 12 bulan'],['damaged','Aset rusak'],['return_due','Perlu pengembalian']].filter(([k])=>p[k]==='1');
  const controls=filterForm((all?'<input type="hidden" name="scope" value="all">':'')+input('Cari aset','q',p.q,'search','placeholder="Kode atau nama aset"')+select('Status','status',statuses,p.status,'Semua status')+orderSelect(p.sort,'Kode aset')+
    flags.map(([k,text])=>`<label class="check-field"><input type="checkbox" name="${k}" value="1" checked>${text}</label>`).join(''),ctx.route,detailFilters);
  const actions=(reportExport()?action('Unduh Cepat','register-export','','download')+action('Ekspor','register-options','','sliders'):'')+
    (regManage()&&ctx.owner==='REGULER'?action('Tambah Aset','asset-new','','plus','primary'):'');
  const cols=registerColumns(ctx);
  if(labels())cols.unshift(col('Label','',r=>`<input type="checkbox" data-pick-label="${esc(r.id)}" aria-label="Pilih label ${esc(r.code)}">`));
  return heading(assetTitles[ctx.route],all?'Aset reguler dan Pemda.':'',actions)+section('',controls+(labels()?`<div class="asset-batch"><label class="check-field"><input type="checkbox" data-all-labels> Pilih label halaman ini</label><button type="button" class="button text" data-as-action="labels" disabled>${icon('tag')}Cetak label terpilih</button></div>`:'')+
    table(cols,result.rows,'Tidak ada aset yang sesuai dengan saringan.','asset-register')+pager(ctx,result.total));
}

function facts(asset) {
  const fields=[['Nama',asset.name],['Asset Code',asset.code],['Kategori',asset.category_name],['Sub Kategori',asset.subcategory_name],['Tgl Perolehan',formatDate(asset.acquired_on)],['Sumber',asset.source],
    ...(values()?[['Harga Perolehan',money(asset.acquisition_cost)]]:[]),['Umur Ekonomis',asset.life_months?number(asset.life_months)+' bulan':'—'],['Lokasi',asset.location_name],['Bidang',asset.unit_name],['Pengguna',asset.employee_name],['Terakhir dicek',formatDate(asset.last_checked_on)],['Catatan',asset.notes]];
  return `<dl class="asset-facts">${fields.map(([title,value])=>`<div${['Nama','Asset Code','Lokasi','Pengguna'].includes(title)?' data-scan-summary':''}><dt>${esc(title)}</dt><dd>${display(value)}</dd></div>`).join('')}</dl>`;
}
function assetActions(ctx,asset,scanning=false) {
  return (eventWrite()&&activeAsset(asset)&&Number(asset.pending_loss)!==1?action('Tambah Riwayat/Pengecekan','event-new',asset.id,'plus','primary'):Number(asset.pending_loss)===1&&permitted('assets.events.read')?link('Lihat usulan kehilangan',assetPrefix(ctx,asset)+'-history',{asset_id:asset.id},'log','primary'):'')+
    (scanning?detailLink(ctx,asset.id):'')+(regManage()&&activeAsset(asset)?action('Edit Data Aset','asset-edit',asset.id,'edit'):'')+
    (permitted('assets.depreciation.read')?link('Lihat Penyusutan',ctx.prefix+'-depreciation',{asset_id:asset.id},'chart'):'')+
    (labels()?action('Cetak Label','label',asset.id,'tag'):'')+(permitted('assets.registry.void')&&activeAsset(asset)?action('Batalkan aset','asset-void',asset.id,'filex','text'):'');
}
function eventTable(ctx,rows) {
  const files=r=>(r.files||[]).map(f=>`<a href="/api/files/${encodeURIComponent(f.id)}" download>${esc(f.original_name||'Unduh lampiran')}</a>`).join('<br>')||'—';
  return table([col('Tanggal','event_date',r=>formatDate(r.event_date)),col('Asset Code','asset_code'),col('Nama','asset_name'),col('Jenis','kind',r=>esc(r.kind)+(r.possible_duplicate?' <span class="badge warm">Kemungkinan ganda</span>':'')),col('Kondisi','condition',historyInspectionPill),col('Catatan','notes'),col('Lampiran','files',files),col('Keputusan','decision',r=>pill(decisionText[r.decision]||r.decision||'Tercatat')),
    ...(permitted('assets.events.approve')?[col('Actions','',r=>r.decision==='PENDING'?action('Tinjau','event-decide',r.id,'audit','text'):'—')]:[])],rows,'Belum ada riwayat.');
}
async function detailPage(ctx) {
  const asset=await getAsset(ctx.params.id);
  if(asset.ownership!==ctx.owner)throw new Error('Aset berada di register kepemilikan lain.');
  ctx.rows=[asset];
  const data=permitted('assets.events.read')?await read('assets/events',{asset_id:asset.id,page_size:5}):null;ctx.events=data?.rows||[];
  return heading(asset.name,asset.code,link('Kembali ke daftar',ctx.prefix+'-list',{},'package'))+
    section('Detail Aset',`<div class="asset-status">${pill(asset.status)} ${assetInspectionPill(asset)}</div>${facts(asset)}<div class="asset-record-actions">${assetActions(ctx,asset)}</div>`)+
    (data?section('History',eventTable(ctx,ctx.events),link('Semua riwayat',ctx.prefix+'-history',{asset_id:asset.id},'arrow','text')):'');
}
function scanPage(ctx) {
  return `<div class="asset-scan">${heading(assetTitles[ctx.route],'Pindai label atau masukkan kode untuk membuka informasi aset.')}<form data-scan class="card"><label class="field"><span>Kode / barcode aset</span><input name="code" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Kode aset atau isi QR" maxlength="2048" required></label><div class="actions"><button class="button primary" type="submit">${icon('search')} Cari</button>${action('Kamera','camera','','camera')}${eventWrite()&&permitted('assets.events.read')?link('Hilang Barcode','asset-barcode-reports',{},'tag'):''}</div><p class="form-note">Scanner USB/Bluetooth dapat langsung digunakan. Tekan Enter setelah memasukkan kode.</p></form></div><div data-scan-result aria-live="polite"></div>`;
}
async function runScan(ctx,form) {
  const panel=form.closest('.asset-workspace').querySelector('[data-scan-result]'),code=form.elements.code.value.trim();
  if(!code)return;
  const current=++ctx.scanSequence;ctx.rows=[];panel.textContent='Mencari aset…';
  try {
    const {asset}=await read('assets/scan',{ownership:ctx.owner,code});
    if(!panel.isConnected||current!==ctx.scanSequence)return;
    ctx.rows=[asset];
    panel.innerHTML=section('Aset ditemukan',`<div class="asset-status">${pill(asset.status)} ${assetInspectionPill(asset)}</div>${facts(asset)}<div class="asset-record-actions">${assetActions(ctx,asset,true)}</div>`);
  } catch(e) {
    if(panel.isConnected&&current===ctx.scanSequence)panel.textContent=e.status===404?'Aset tidak ditemukan. Periksa kode dan register BP atau Pemda yang dipilih.':e.message;
  }
  if(form.isConnected&&current===ctx.scanSequence){form.elements.code.focus();form.elements.code.select();}
}
async function historyPage(ctx) {
  const data=await read('assets/events',{ownership:ctx.owner,asset_id:ctx.params.asset_id,page:ctx.params.page,page_size:25});
  ctx.events=data.rows;
  return heading(assetTitles[ctx.route],ctx.params.asset_id?'Riwayat satu aset.':'',ctx.params.asset_id?link('Seluruh History',ctx.route,{},'log'):eventWrite()&&regRead()?link('Pilih aset untuk riwayat',ctx.prefix+'-scan',{},'search','primary'):'')+section('',eventTable(ctx,data.rows)+pager(ctx,data.total));
}
async function masterPage(ctx) {
  const m=ctx.masters=await getMasters(ctx),kind=masterPath(ctx),rows=m[kind];
  const cols=kind==='locations'?[]:[col('Kode','code')];
  cols.push(col('Nama','name'));
  if(kind==='subcategories')cols.push(col('Kategori','category_id',r=>display(m.categories.find(c=>c.id===r.category_id)?.name)));
  if(kind==='categories')cols.push(col('Umur ekonomis (bulan)','life_months'));
  if(kind==='locations') cols.push(col('Bidang','org_unit_id',r=>display(m.units.find(u=>u.id===r.org_unit_id)?.name)));
  cols.push(col('Actions','',r=>action('Edit','master-edit',r.id,'edit','text')));
  return heading(assetTitles[ctx.route],'',action('Tambah '+assetTitles[ctx.route],'master-new','','plus','primary'))+section('',table(cols,rows));
}
export async function loadAssetsPage(route='assets') {
  const request=++sequence;
  const params=Object.fromEntries(new URLSearchParams(location.hash.split('?')[1]||''));
  const ctx={route,params,owner:route.startsWith('pemda-')?'PEMDA':'REGULER',prefix:route.startsWith('pemda-')?'pemda':'asset',scanSequence:0};
  let content;
  if(route==='assets')content=await dashboard(ctx);
  else if(route.startsWith('inventory-'))content=await stockPage(ctx);
  else if(route==='asset-barcode-reports')content=await barcodeReportPage(ctx);
  else if(route==='asset-reports'||route.endsWith('-depreciation'))content=await financePage(ctx);
  else if(route.endsWith('-list'))content=params.id?await detailPage(ctx):await registerPage(ctx);
  else if(route.endsWith('-scan'))content=scanPage(ctx);
  else if(route.endsWith('-history'))content=await historyPage(ctx);
  else content=await masterPage(ctx);
  if(request===sequence)latest=ctx;
  return `<div class="asset-workspace" data-asset-page="${esc(route)}">${content}</div><footer class="page-footer"><span>SPH-Portal · Aset</span><span>Waktu operasional WITA</span></footer>`;
}

// Keep the employee and location labels visible while storing the exact Portal identifier.
function lookup(label,name,rows,selected) {
  const counts=new Map();
  for(const r of rows)counts.set(r.name,(counts.get(r.name)||0)+1);
  const options=rows.map(r=>({id:r.id,label:r.name+(counts.get(r.name)>1?' · '+(r.code||r.id):'')}));
  const list='asset-lookup-'+name;
  const value=options.find(o=>o.id===selected)?.label||'';
  return `<label class="field"><span>${esc(label)}</span><input name="${name}" list="${list}" value="${esc(value)}" autocomplete="off" placeholder="Ketik untuk mencari…"></label><datalist id="${list}">${options.map(o=>`<option value="${esc(o.label)}" data-id="${esc(o.id)}"></option>`).join('')}</datalist>`;
}
// Nama Pengguna diketik bebas. Nama yang dipilih dari daftar pegawai menautkan aset ke pegawai itu; Portal juga mencocokkan nama yang diketik.
function holderField(label,employees,current='') {
  // Nama yang sama setelah dinormalkan (huruf besar/kecil, spasi ganda) diberi penanda agar setiap pilihan tetap unik.
  const counts=new Map();
  for(const r of employees)counts.set(holderKey(r.name),(counts.get(holderKey(r.name))||0)+1);
  const options=employees.map(r=>`<option value="${esc(r.name+(counts.get(holderKey(r.name))>1?' · '+(r.code||r.id):''))}" data-id="${esc(r.id)}"></option>`).join('');
  return `<label class="field"><span>${esc(label)}</span><input name="holder_name" list="asset-holder-names" value="${esc(current||'')}" maxlength="200" autocomplete="off" placeholder="Ketik nama pengguna…"></label><datalist id="asset-holder-names">${options}</datalist>`;
}
function holderValue(form) {
  const field=form.elements.holder_name,value=field.value.trim().replace(/\s+/g,' ');
  if(holderBlank(value))return {holder_name:''};
  // Pilihan daftar dicocokkan dengan aturan yang sama dengan server, termasuk nama pegawai yang memuat spasi ganda.
  const found=[...field.list.options].filter(o=>holderKey(o.value)===holderKey(value));
  return found.length===1?{employee_id:found[0].dataset.id}:{holder_name:value};
}
function lookupId(form,name,label) {
  const field=form.elements[name],value=field.value.trim();
  if(!value)return null;
  const found=[...field.list.options].find(o=>o.value===value);
  if(!found)throw new Error('Pilih '+label+' dari daftar.');
  return found.dataset.id;
}
async function assetForm(ctx,a) {
  const m=a&&a.ownership!==ctx.owner?await read('assets/masters',{ownership:a.ownership}):ctx.masters||await getMasters(ctx),v=a||{},key=crypto.randomUUID();
  const subcategories=category=>m.subcategories.filter(r=>r.category_id===category);
  const fields=input('Nama','name',v.name,'text','required maxlength="200"')+
    select('Kategori','category_id',m.categories,v.category_id,'Pilih kategori','required')+
    select('Sub Kategori','subcategory_id',subcategories(v.category_id),v.subcategory_id,'Pilih subkategori','required')+
    input('Tanggal Perolehan','acquired_on',v.acquired_on||today(),'date','required')+
    (values()?input('Harga Perolehan (Rp)','acquisition_cost',v.acquisition_cost??0,'number','min="0" step="1" required'):'')+
    input('Masa (Tahun)','life_years',v.life_months?v.life_months/12:'','number','min="0.01" step="any" required')+
    input('Sumber','source',v.source)+(!a?input('Jumlah','quantity',1,'number','required min="1" step="1"'):'')+
    (a?input('Lokasi','location_name',v.location_name,'text','readonly'):lookup('Lokasi','location_id',m.locations,v.location_id))+lookup('Bidang','org_unit_id',m.units,v.org_unit_id)+
    (!a?select('Status','status',['Tersedia','Digunakan'],'Tersedia',null):'')+
    (a?input('Kondisi','condition',v.condition,'text','readonly'):select('Kondisi','condition',conditions,v.condition||'Baik',null,'required'))+
    holderField('Nama Pengguna',m.employees,a?v.employee_name:'')+
    textarea('Catatan','notes',v.notes);
  const modal=formDialog(a?'Edit Data Aset · '+a.code:'Tambah Aset',fields,async(d,f)=>{
    const life=Math.round(Number(d.life_years)*12);
    if(life<1||Math.abs(life-Number(d.life_years)*12)>0.001)throw new Error('Masa ekonomis harus setara dengan jumlah bulan utuh.');
    if(!a&&(d.status==='Digunakan')===holderBlank(d.holder_name))throw new Error('Isi Nama Pengguna untuk aset Digunakan. Aset Tersedia harus tanpa pengguna.');
    const body={name:d.name,subcategory_id:d.subcategory_id,acquired_on:d.acquired_on,life_months:life,source:d.source,org_unit_id:lookupId(f,'org_unit_id','bidang'),notes:d.notes,...holderValue(f)};
    if(values())body.acquisition_cost=Number(d.acquisition_cost);
    if(a) await patch('assets/register/'+a.id,{...body,row_version:a.row_version});
    else await post('assets/register',{...body,quantity:Number(d.quantity),status:d.status,condition:d.condition,location_id:lookupId(f,'location_id','lokasi'),operation_id:key});
    changed(a?'Data aset tersimpan.':number(d.quantity)+' aset tersimpan.');
  },{wide:true,note:a?'Perubahan Nama Pengguna tercatat otomatis di History. Lokasi, kondisi, dan status diubah lewat Tambah Riwayat/Pengecekan.':'Setiap unit mendapat satu kode aset. Nomor mengikuti urutan kategori dan subkategori. Isi Nama Pengguna untuk aset yang sedang digunakan.'});
  const f=modal.querySelector('form');
  // Status awal mengikuti Nama Pengguna: terisi berarti Digunakan, kosong atau hanya "-" berarti Tersedia (sama dengan server).
  if(!a)f.elements.holder_name.addEventListener('input',()=>{f.elements.status.value=holderBlank(f.elements.holder_name.value)?'Tersedia':'Digunakan';});
  f.elements.category_id.addEventListener('change',()=>{
    f.elements.subcategory_id.innerHTML=opts(subcategories(f.elements.category_id.value),'','Pilih subkategori');
    const life=m.categories.find(c=>c.id===f.elements.category_id.value)?.life_months;
    if(life)f.elements.life_years.value=life/12;
  });
  f.elements.subcategory_id.addEventListener('change',()=>{
    const life=m.subcategories.find(s=>s.id===f.elements.subcategory_id.value)?.life_months;
    if(life)f.elements.life_years.value=life/12;
  });
}
async function eventForm(ctx,a) {
  if(!a)throw new Error('Pilih aset terlebih dahulu.');
  const m=ctx.masters||await getMasters(ctx);
  const fields=`<p class="full"><strong>${esc(a.name)}</strong><br><code>${esc(a.code)}</code></p>`+
    select('Jenis','kind',events,'Pengecekan',null,'required')+input('Tanggal','event_date',today(),'date','required max="'+today()+'"')+
    inspectionChoices(a.condition)+select('Kondisi','condition',conditions,a.condition,null)+
    '<p class="full form-note" data-loss-note hidden>Barang tidak ditemukan. Laporan akan ditandai merah; status resmi Hilang menunggu persetujuan Pengelola Aset. Kondisi fisik dan lokasi terakhir tetap tercatat.</p>'+
    textarea('Catatan','notes')+
    input('Dari Lokasi','from_location',a.location_name||'—','text','readonly')+lookup('Ke Lokasi','location_id',m.locations,a.location_id)+
    input('Dari Pengguna','from_employee',a.employee_name||'—','text','readonly')+holderField('Ke Pengguna',m.employees)+
    textarea('Alasan tanggal mundur','backdate_reason')+
    '<label class="field full"><span>Lampiran · berita acara untuk Penghapusan</span><input type="file" name="attachment" accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx"></label>';
  let uploaded,file;
  const modal=formDialog('Tambah Riwayat/Pengecekan',fields,async(d,f)=>{
    const event=inspectionEvent(d.kind,d.inspection_result,d.condition);
    if(event.kind==='Penyerahan'&&holderBlank(d.holder_name))throw new Error('Isi Nama Pengguna tujuan penyerahan.');
    const attachment=f.elements.attachment.files[0];
    if(attachment&&file!==attachment){uploaded=(await uploadFile(attachment)).id;file=attachment;}
    await post('assets/events',{asset_id:a.id,row_version:a.row_version,...event,event_date:d.event_date,notes:d.notes,
      location_id:event.kind==='Hilang'?null:lookupId(f,'location_id','lokasi'),...(event.kind==='Penyerahan'?holderValue(f):{}),
      file_ids:attachment?[uploaded]:[],backdate_reason:d.backdate_reason||''});
    changed(event.kind==='Hilang'?'Temuan Tidak ketemu/hilang diajukan untuk disetujui.':event.kind==='Penghapusan'?'Riwayat diajukan untuk disetujui.':'Riwayat dan kondisi aset tersimpan.');
  },{wide:true});
  const f=modal.querySelector('form'),update=()=>{
    const checking=f.elements.kind.value==='Pengecekan',fieldset=f.querySelector('[data-inspection-choices]');
    const missing=f.elements.kind.value==='Hilang'||(checking&&f.elements.inspection_result.value==='Hilang');
    fieldset.hidden=!checking;
    fieldset.disabled=!checking;
    f.elements.condition.closest('label').hidden=checking||missing;
    f.elements.condition.disabled=checking||missing;
    f.elements.location_id.disabled=missing;
    f.querySelector('[data-loss-note]').hidden=!missing;
    f.elements.holder_name.required=f.elements.kind.value==='Penyerahan';
    f.elements.holder_name.disabled=!f.elements.holder_name.required;
    f.elements.attachment.required=f.elements.kind.value==='Penghapusan';
    f.elements.backdate_reason.required=f.elements.event_date.value<today();
    f.elements.backdate_reason.closest('label').hidden=!f.elements.backdate_reason.required;
  };
  update();f.elements.kind.addEventListener('change',update);f.elements.event_date.addEventListener('change',update);f.querySelector('[data-inspection-choices]').addEventListener('change',update);
}
function masterForm(ctx,id) {
  const kind=masterPath(ctx),m=ctx.masters,row=m[kind].find(r=>r.id===id);
  const fields=(kind==='subcategories'?select('Kategori','category_id',m.categories,row?.category_id,'Pilih kategori',row?'disabled':'required'):'')+
    (kind!=='locations'?input('Kode (2 digit)','code',row?.code,'text',(row?'readonly ':'')+'pattern="[0-9]{2}" maxlength="2" inputmode="numeric" required'):'')+
    input('Nama','name',row?.name,'text','required')+(kind==='categories'?input('Umur ekonomis bawaan (bulan)','life_months',row?.life_months??48,'number','min="1" step="1" required'):kind==='locations'?lookup('Bidang','org_unit_id',m.units,row?.org_unit_id):'');
  formDialog((row?'Edit ':'Tambah ')+assetTitles[ctx.route],fields,async(d,f)=>{
    const body={...d,ownership:ctx.owner};if(kind==='categories')body.life_months=Number(d.life_months);if(kind==='locations')body.org_unit_id=lookupId(f,'org_unit_id','bidang');
    const path='assets/'+kind;if(row)await patch(path+'/'+row.id,{...body,row_version:row.row_version});else await post(path,body);
    changed('Data tersimpan.');
  });
}
// Label untuk printer label thermal (Clabel CT221B, stiker 50 × 30 mm) lewat dialog cetak browser:
// satu label satu halaman berukuran 50 × 30 mm (lihat @page asset-label di assets.css).
const labelLayouts=[['kode','QR + kode (seperti label sekarang)'],['nama','QR + nama aset + kode']];
const labelLayoutKey='sph-portal.asset-label-layout';
function savedLabelLayout() {
  try{const value=localStorage.getItem(labelLayoutKey);return labelLayouts.some(([key])=>key===value)?value:'kode';}catch{return 'kode';}
}
// Kode aset dibuat sebaris dan selebar label: ukur lebar teks pada 10 pt, lalu skalakan (5–11 pt).
function fitLabelCodes(sheet) {
  const codes=[...sheet.querySelectorAll('.asset-label code')];
  for(const code of codes)code.style.fontSize='10pt';
  const sizes=codes.map(code=>{const width=code.firstElementChild.getBoundingClientRect().width;return width?Math.min(11,Math.max(5,10*code.clientWidth/width*.97)):10;});
  codes.forEach((code,i)=>{code.style.fontSize=sizes[i].toFixed(2)+'pt';});
}
async function labelPreview(rows) {
  if(!rows.length)throw new Error('Pilih sedikitnya satu aset untuk dicetak.');
  const printed=await post('assets/labels',{asset_ids:rows.map(row=>row.id)});
  const layout=savedLabelLayout();
  const labelsHtml=printed.rows.map(row=>`<article class="asset-label"><div class="asset-label-qr">${encodeQR(row.code,'svg',{ecc:'medium'})}</div><strong>${esc(row.name)}</strong><code><span>${esc(row.code)}</span></code></article>`).join('');
  const controls=`<div class="asset-label-controls">${select('Susunan label','label_layout',labelLayouts.map(([id,name])=>({id,name})),layout,null,'data-label-layout')}
    <p class="form-note">Ukuran stiker 50 × 30 mm, satu label per halaman. Di jendela cetak pilih printer label (Clabel), <b>Margin: Default</b>, <b>Skala: Default</b>, dan matikan <b>Header dan footer</b>.</p></div>`;
  const modal=printPreview('Cetak Label · '+number(rows.length)+' aset',controls+`<div class="asset-label-sheet" data-layout="${esc(layout)}">${labelsHtml}</div>`);
  modal.classList.add('asset-label-dialog');
  const sheet=modal.querySelector('.asset-label-sheet'),home=sheet.parentElement,holder=document.createElement('div');
  fitLabelCodes(sheet);
  // Isi dialog modal tidak mengalir di halaman cetak, sehingga @page asset-label tidak terpakai. Selama
  // mencetak (tombol Cetak atau Ctrl+P), lembar label dipindah ke body lalu dikembalikan.
  holder.className='asset-label-print';
  const beforePrint=()=>{holder.append(sheet);document.body.append(holder);document.body.classList.add('asset-label-printing');};
  const afterPrint=()=>{if(holder.isConnected){home.append(sheet);holder.remove();}document.body.classList.remove('asset-label-printing');};
  addEventListener('beforeprint',beforePrint);addEventListener('afterprint',afterPrint);
  modal.addEventListener('close',()=>{removeEventListener('beforeprint',beforePrint);removeEventListener('afterprint',afterPrint);afterPrint();},{once:true});
  modal.querySelector('[data-label-layout]').addEventListener('change',e=>{
    sheet.dataset.layout=e.target.value;fitLabelCodes(sheet);
    try{localStorage.setItem(labelLayoutKey,e.target.value);}catch{}
  });
}
function registerExportColumns(ctx) {
  return [['No','no','number'],['Asset Code','code'],...(latestFirst(ctx.filter)?[['Diinput','input_at','datetime']]:[]),['Barcode','barcode'],['Kategori','category_name'],['Sub Kategori','subcategory_name'],['Nama','name'],['Jumlah','qty','number'],['Tgl Perolehan','acquired_on','date'],['Sumber','source'],...(values()?[['Harga Perolehan','acquisition_cost','money']]:[]),['Umur Ekonomis (Tahun)','years','number'],...(values()?[['Penyusutan/Bulan','monthly','money']]:[]),['Lokasi','location_name'],['Bidang','unit_name'],['Pengguna','employee_name'],['Status','status'],['Kondisi Barang','condition'],...(permitted('assets.events.read')?[['Histories','histories_count','number']]:[])];
}
async function exportRegister(ctx,columns) {
  const {rows}=await read('assets/register',{...ctx.filter,export:1});
  downloadExcel(assetTitles[ctx.route],columns,rows.map((r,index)=>({...r,condition:inspectionText(inspectionResult(r),r.status!=='Hilang'&&Number(r.pending_loss)===1),no:index+1,qty:1,years:r.life_months/12,monthly:r.life_months?Math.round(r.acquisition_cost/r.life_months):0,input_at:r.input_at||'Tidak tercatat'})));
}
async function camera(form) {
  if(!navigator.mediaDevices?.getUserMedia)throw new Error('Kamera tidak tersedia. Buka Portal melalui HTTPS atau masukkan kode aset langsung.');
  const modal=dialog('Pindai QR aset','<video class="asset-camera" autoplay muted playsinline></video><p data-camera-status role="status">Memulai kamera…</p>');
  const video=modal.querySelector('video'),status=modal.querySelector('[data-camera-status]');
  let stream,timer,closed=false;
  const stop=()=>{closed=true;clearTimeout(timer);stream?.getTracks().forEach(track=>track.stop());};
  const onNavigation=()=>modal.close();
  const onPageHide=()=>{stop();if(modal.open)modal.close();};
  window.addEventListener('hashchange',onNavigation,{once:true});
  window.addEventListener('pagehide',onPageHide,{once:true});
  document.addEventListener('session-ended',onPageHide,{once:true});
  modal.addEventListener('close',()=>{stop();window.removeEventListener('hashchange',onNavigation);window.removeEventListener('pagehide',onPageHide);document.removeEventListener('session-ended',onPageHide);},{once:true});
  try {
    stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    if(closed||!form.isConnected){stop();return;}
    video.srcObject=stream;await video.play();
    const canvas=document.createElement('canvas'),draw=canvas.getContext('2d',{willReadFrequently:true});
    const url=new URL((new URL(import.meta.url).pathname.startsWith('/portal-static/')?'../app/':'./')+'vendor/qr-decode.js',import.meta.url);
    const {decodeQR}=await import(url.href);
    status.textContent='Arahkan kamera ke label QR hingga seluruh kode terlihat.';
    const scan=()=>{
      if(closed||!form.isConnected){stop();return;}
      if(video.readyState>=2&&video.videoWidth>0){
        const scale=Math.min(1,850/Math.max(video.videoWidth,video.videoHeight));
        canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
        draw.drawImage(video,0,0,canvas.width,canvas.height);
        let code;
        try{code=decodeQR(draw.getImageData(0,0,canvas.width,canvas.height));}catch{/* Wait for a complete QR in the next frame. */}
        if(code){stop();modal.close();form.elements.code.value=code;form.requestSubmit();return;}
      }
      timer=setTimeout(scan,180);
    };scan();
  } catch(e) {
    stop();if(modal.isConnected)status.textContent=e.name==='NotAllowedError'?'Izin kamera belum diberikan. Izinkan kamera di peramban atau masukkan kode aset.':'Kamera tidak dapat digunakan. Periksa kamera atau masukkan kode aset.';
  }
}
export function bindAssetsPage(main=document) {
  const panel=main?.querySelector?.('.asset-workspace');
  if(!panel||panel.dataset.bound||!latest||panel.dataset.assetPage!==latest.route)return;
  panel.dataset.bound='1';const ctx=latest;
  const filter=panel.querySelector('[data-asset-filter]');
  filter?.addEventListener('submit',e=>{e.preventDefault();navigate(ctx.route,Object.fromEntries(new FormData(filter)));});
  const scan=panel.querySelector('[data-scan]');
  if(scan){scan.addEventListener('submit',e=>{e.preventDefault();runScan(ctx,scan);});scan.elements.code.focus({preventScroll:true});}
  panel.addEventListener('change',e=>{
    if(!e.target.matches('[data-pick-label],[data-all-labels]'))return;
    const choices=[...panel.querySelectorAll('[data-pick-label]')],all=panel.querySelector('[data-all-labels]');
    if(e.target===all)choices.forEach(c=>{c.checked=all.checked;});
    const total=choices.filter(c=>c.checked).length;
    all.indeterminate=total>0&&total<choices.length;all.checked=total>0&&total===choices.length;
    const print=panel.querySelector('[data-as-action="labels"]');print.disabled=!total;
  });
  panel.addEventListener('click',async e=>{
    const button=e.target.closest('[data-as-action]');if(!button||!panel.contains(button)||button.disabled)return;
    const type=button.dataset.asAction,id=button.dataset.id,asset=ctx.rows?.find(r=>r.id===id);button.disabled=true;
    try{
      if(ctx.route.startsWith('inventory-'))await stockAction(ctx,type,id);
      else if(type.startsWith('barcode-'))await barcodeReportAction(ctx,type,id);
      else if(type.startsWith('finance-'))await financeAction(ctx,type,id);
      else if(type==='camera')await camera(scan);
      else if(type==='asset-new'||type==='asset-edit')await assetForm(ctx,asset);
      else if(type==='asset-void')formDialog('Batalkan aset · '+asset.code,textarea('Alasan pembatalan','reason','','required'),async d=>{
        await post('assets/register/'+asset.id+'/void',{reason:d.reason,row_version:asset.row_version});
        toast('Aset dibatalkan.');navigate(ctx.prefix+'-list');
      },{submit:'Batalkan pencatatan',note:'Gunakan untuk kesalahan input. Untuk aset yang keluar dari register, pilih riwayat Penghapusan.'});
      else if(type==='event-new')await eventForm(ctx,asset);
      else if(type==='event-decide') {
        const row=ctx.events.find(r=>r.id===id);
        formDialog('Tinjau '+row.kind+' · '+row.asset_code,select('Keputusan','decision',[{id:'APPROVED',name:'Setujui'},{id:'REJECTED',name:'Tolak'}],'','Pilih keputusan','required')+textarea('Alasan keputusan','reason','','required'),async d=>{
          await post('assets/events/'+row.id+'/decision',{...d,row_version:row.row_version});changed('Keputusan tersimpan.');
        });
      } else if(type.startsWith('master-'))masterForm(ctx,id);
      else if(type==='label')await labelPreview([asset]);
      else if(type==='labels'){
        const selected=new Set([...panel.querySelectorAll('[data-pick-label]:checked')].map(i=>i.dataset.pickLabel));
        await labelPreview(ctx.rows.filter(r=>selected.has(r.id)));
      } else if(type==='register-export')await exportRegister(ctx,registerExportColumns(ctx));
      else if(type==='register-options'){
        const columns=registerExportColumns(ctx);
        formDialog('Ekspor Daftar Aset',columns.map(([title,key])=>`<label class="check-field"><input type="checkbox" name="${esc(key)}" checked>${esc(title)}</label>`).join(''),async d=>{
          const selected=columns.filter(([,key])=>d[key]);if(!selected.length)throw new Error('Pilih sedikitnya satu kolom.');
          await exportRegister(ctx,selected);
        },{submit:'Unduh Excel',note:'Semua baris yang sesuai dengan saringan akan disertakan.'});
      }
    }catch(error){toast(error.message,true);}finally{button.disabled=false;}
  });
}
