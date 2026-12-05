import {permitted,post} from './api.js';
import {esc,formDialog,number} from './ui.js';
import {action,changed,col,downloadExcel,filterForm,heading,input,money,monthNow,pager,pill,printPreview,read,section,select,table,textarea,today} from './asset-ui.js';

const figures=[['Harga Perolehan','cost'],['Penyusutan Bulan Ini','expense'],['Akumulasi Penyusutan','accumulated'],['Nilai Buku','book_value']];
const hasValues=()=>permitted('assets.registry.values');
const reportCols=()=>[col('Kelompok Aset','category_name'),...(hasValues()?figures.map(([name,key])=>col(name,key,r=>esc(money(r[key])))):[]),col('Total Aset','asset_count',r=>number(r.asset_count))];
const amountCols=()=>hasValues()?figures.map(([header,key])=>[header,key,'money']):[];
function totalLine(rows) {
  if(!rows.length)return [];
  const sums={category_name:'Total',asset_count:0};
  for(const [,key] of figures)sums[key]=0;
  for(const row of rows){sums.asset_count+=Number(row.asset_count);for(const [,key] of figures)sums[key]+=Number(row[key]??0);}
  return [...rows,sums];
}
export const financialTable = rows => table(reportCols(),totalLine(rows),'Belum ada aset untuk periode ini.','asset-amounts');
export async function financePage(ctx) {
  const isReport=ctx.route==='asset-reports',month=ctx.params.month||monthNow();
  const ownership=isReport?(ctx.params.ownership||''):ctx.owner;
  const path=isReport?'assets/reports':'assets/depreciation';
  const filter={month,ownership,...(!isReport&&ctx.params.asset_id?{asset_id:ctx.params.asset_id}:{})};
  const result=await read(path,{...filter,page:ctx.params.page,limit:25});
  ctx.finance={path,filter,isReport,result};
  const assetSwitch=isReport?select('Kepemilikan','ownership',[{id:'REGULER',name:'Aset Reguler'},{id:'PEMDA',name:'Aset Pemda'}],ownership,'Semua kepemilikan'):'';
  const hiddenAsset=filter.asset_id?`<input type="hidden" name="asset_id" value="${esc(filter.asset_id)}">`:'';
  const controls=filterForm(input('Periode','month',month,'month','required')+assetSwitch+hiddenAsset,ctx.route);
  const headline=isReport?'Laporan Aktiva Tetap':ctx.owner==='PEMDA'?'Penyusutan Pemda':'Penyusutan';
  const exporter=permitted('assets.reports.export');
  const actions=(exporter?action('Ekspor Excel','finance-xlsx','','download'):'')+(exporter&&isReport?action('Cetak / PDF','finance-print','','document'):'')+
    (isReport&&!result.closed&&month<monthNow()&&permitted('assets.depreciation.close')?action('Tutup bulan','finance-close','','lock','primary'):'');
  const cols=[col('Asset Code','code'),col('Nama','name'),col('Kategori','category_name'),...(hasValues()?figures.map(([name,key])=>col(name,key,r=>esc(money(r[key])))):[])];
  if(!isReport&&!result.closed&&hasValues()&&permitted('assets.depreciation.adjust'))cols.push(col('Actions','',r=>action('Saldo awal','finance-opening',r.asset_id,'edit','text')));
  return heading(headline,'Angka disajikan per bulan perolehan dalam rupiah.',actions)+section('',
    controls+`<div class="asset-period-note">${pill(result.closed?'Bulan ditutup':'Bulan terbuka')}<span>${esc(month)}</span></div>`+
    (isReport?financialTable(result.items):table(cols,result.items,'Belum ada penyusutan untuk periode ini.')+pager(ctx,result.total)));
}
export async function financeAction(ctx,type,id) {
  const {path,filter,isReport,result}=ctx.finance;
  if(type==='finance-close')return formDialog('Tutup bulan '+filter.month,`<p class="full">Angka penyusutan seluruh aset untuk <strong>${esc(filter.month)}</strong> akan dibekukan, termasuk kepemilikan di luar saringan layar.</p>`,async()=>{
    await post('assets/depreciation/close',{month:filter.month});changed('Bulan '+filter.month+' ditutup.');
  },{submit:'Tutup bulan'});
  if(type==='finance-opening') {
    const row=result.items.find(r=>r.asset_id===id);
    const {opening}=await read('assets/depreciation/openings',{asset_id:id,month:filter.month});
    return formDialog('Saldo awal · '+row.code,input('Bulan cutoff','month',filter.month,'month','required readonly')+input('Akumulasi penyusutan','accumulated',opening?.accumulated??'','number','required min="0" step="1"')+textarea('Dasar persetujuan','note',opening?.note,'required'),async d=>{
      await post('assets/depreciation/openings',{asset_id:row.asset_id,month:filter.month,accumulated:Number(d.accumulated),note:d.note,...(opening?{row_version:opening.row_version}:{})});changed('Saldo awal tersimpan.');
    },{note:'Gunakan saldo yang telah disahkan Keuangan.'});
  }
  const {items}=await read(path,{...filter,export:1});
  const title=(isReport?'Laporan Aktiva Tetap ':'Penyusutan ')+filter.month;
  if(type==='finance-print')return printPreview(title,`<h1>${esc(title)}</h1><p>${esc(filter.ownership||'Seluruh kepemilikan')} · ${esc(result.closed?'Bulan ditutup':'Bulan terbuka')} · WITA</p>${financialTable(items)}<div class="asset-signatures">${['Disusun oleh','Diperiksa oleh','Disahkan oleh'].map(label=>`<div>${label}<span>Nama dan tanda tangan</span></div>`).join('')}</div>`);
  const columns=isReport?[['Kelompok Aset','category_name'],...amountCols(),['Total Aset','asset_count','number']]:[['Asset Code','code'],['Nama','name'],['Kategori','category_name'],...amountCols()];
  return downloadExcel(title,columns,isReport?totalLine(items):items,isReport);
}
