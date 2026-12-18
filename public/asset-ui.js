import {api, refresh} from './api.js';
import {esc, icon, toast, localToday, number, dialog, formatDate, formatTime} from './ui.js';
import {createXlsx} from './xlsx-export.js';

export const today = localToday;
export const monthNow = () => today().slice(0,7);
export const money = value => value == null ? '—' : 'Rp '+number(value);
export const display = value => esc(value == null || value === '' ? '—' : value);
// Waktu input dalam WITA. Data impor tanpa waktu input asli dari platform lama tidak punya waktu input.
export const inputTime = value => !value ? 'Tidak tercatat' : Number.isFinite(new Date(value).getTime()) ? formatDate(value)+', '+formatTime(value) : value;
// Aturan Nama Pengguna yang sama dengan server: spasi ganda, spasi di tepi, dan huruf besar/kecil diabaikan;
// isian kosong atau hanya tanda strip ("-", "--") berarti tanpa pengguna.
export const holderKey = value => String(value ?? '').trim().replace(/\s+/g,' ').toLowerCase();
export const holderBlank = value => /^-*$/.test(holderKey(value));
export const latestFirst = params => params.sort === 'latest';
export const orderSelect = (value,defaultLabel) => select('Urutan','sort',[{id:'latest',name:'Terakhir diinput'}],value,defaultLabel);
export function query(params) {
  const result = new URLSearchParams();
  for (const [key,value] of Object.entries(params)) if (value != null && value !== '') result.set(key,value);
  return result.toString();
}
export const read = (path,params={}) => api(path+'?'+query(params));
export const href = (route,params={}) => '#'+route+(query(params) ? '?'+query(params) : '');
export function navigate(route,params={}) {
  const hash=href(route,params);
  if(location.hash===hash) refresh(); else location.hash=hash;
}
export const changed = (message) => { toast(message); refresh(); };
export function link(label,route,params={},ico='arrow',kind='outlined') {
  return `<a class="button ${kind}" href="${esc(href(route,params))}">${icon(ico)}<span>${esc(label)}</span></a>`;
}
export function action(label,task,id='',ico='plus',kind='outlined') {
  return `<button type="button" class="button ${kind}" data-as-action="${esc(task)}" data-id="${esc(id)}">${icon(ico)}<span>${esc(label)}</span></button>`;
}
export const heading = (title,description,actions='') => `<header class="page-heading"><div><h1>${esc(title)}</h1>${description?`<p>${esc(description)}</p>`:''}</div><div class="actions">${actions}</div></header>`;
export const section = (title,body,tools='') => `<section class="card">${title || tools ? `<header class="card-header"><h2>${esc(title)}</h2><div class="actions">${tools}</div></header>`:''}${body}</section>`;
export function stat(label,value,ico,route,params={}) {
  return `<a class="stat-card asset-stat" href="${esc(href(route,params))}"><span class="stat-top">${esc(label)}<span class="stat-icon">${icon(ico)}</span></span><strong class="stat-value">${esc(value)}</strong></a>`;
}
export const pill = value => `<span class="badge ${['Baik','Tersedia','Digunakan','Disetujui','Masuk','Aktif'].includes(value)?'positive':['Hilang','Rusak Berat','Ditolak','Dihapuskan'].includes(value)?'negative':['Perbaikan','Rusak Ringan','Menunggu persetujuan','Menipis'].includes(value)?'warm':'neutral'}">${esc(value)}</span>`;
// Kode Hilang hanya untuk hasil pengecekan; kondisi fisik tetap tiga nilai.
export const inspectionOptions = [
  {id:'Baik',name:'Baik',tone:'good'},
  {id:'Rusak Ringan',name:'Rusak ringan',tone:'warning'},
  {id:'Rusak Berat',name:'Rusak berat',tone:'critical'},
  {id:'Hilang',name:'Tidak ketemu/hilang',tone:'critical'}
];
export const inspectionResult = asset => asset.status==='Hilang'||Number(asset.pending_loss)===1?'Hilang':asset.condition;
export function inspectionText(value,pending=false) {
  const option=inspectionOptions.find(x=>x.id===value);
  return option?option.name+(pending&&value==='Hilang'?' · Menunggu persetujuan':''):value||'—';
}
export function inspectionPill(value,pending=false) {
  const option=inspectionOptions.find(x=>x.id===value);
  return option?`<span class="badge asset-condition asset-condition--${option.tone}">${esc(inspectionText(value,pending))}</span>`:display(value);
}
export const assetInspectionPill = asset => inspectionPill(inspectionResult(asset),asset.status!=='Hilang'&&Number(asset.pending_loss)===1);
export const historyInspectionPill = event => inspectionPill(event.kind==='Hilang'?'Hilang':event.condition,event.kind==='Hilang'&&event.decision==='PENDING');
export function inspectionChoices(current) {
  return `<fieldset class="asset-inspection full" data-inspection-choices><legend>Hasil inventarisasi</legend><div class="asset-inspection-options">${inspectionOptions.map(o=>
    `<label class="asset-inspection-option asset-condition--${o.tone}"><input type="radio" name="inspection_result" value="${esc(o.id)}" required ${current===o.id?'checked':''}><span>${esc(o.name)}</span></label>`
  ).join('')}</div></fieldset>`;
}
// Hasil tidak ketemu menjadi usulan kehilangan melalui alur persetujuan yang ada.
export function inspectionEvent(kind,result,condition) {
  if(kind==='Pengecekan'){
    if(!inspectionOptions.some(o=>o.id===result))throw new Error('Pilih hasil inventarisasi.');
    return result==='Hilang'?{kind:'Hilang',condition:null}:{kind,condition:result};
  }
  return {kind,condition:kind==='Hilang'?null:condition};
}
// A cell renderer returns trusted markup. Column values use escaping by default.
export function table(columns,rows,empty='Belum ada data.',className='') {
  if (!rows.length) return `<p class="asset-empty">${esc(empty)}</p>`;
  return `<div class="table-wrap asset-table ${className}" tabindex="0" aria-label="Tabel, geser untuk melihat semua kolom"><table><thead><tr>${columns.map(c=>`<th scope="col">${esc(c.title)}</th>`).join('')}</tr></thead><tbody>${rows.map((r,i)=>`<tr>${columns.map(c=>`<td data-label="${esc(c.title)}" class="${c.compact===false?'asset-desktop-cell':''}">${c.render?c.render(r,i):display(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
export const col = (title,key,render,compact=true) => ({title,key,render,compact});
export function pager(ctx,count,size=25) {
  const page=Number(ctx.params.page)||1, button=(label,target,disabled)=>disabled?`<button class="chip" disabled>${label}</button>`:`<a class="chip" href="${esc(href(ctx.route,{...ctx.params,page:target}))}">${label}</a>`;
  return `<div class="table-footer"><span>${count?`${number((page-1)*size+1)}–${number(Math.min(page*size,count))} dari ${number(count)}`:'0 catatan'}</span><div class="actions">${button('Sebelumnya',page-1,page<=1)}${button('Berikutnya',page+1,page*size>=count)}</div></div>`;
}
export function input(label,name,value='',type='text',attrs='') {
  return `<label class="field"><span>${esc(label)}</span><input type="${type}" name="${esc(name)}" value="${esc(value)}" ${attrs}></label>`;
}
export const textarea = (label,name,value='',attrs='') => `<label class="field full"><span>${esc(label)}</span><textarea name="${esc(name)}" ${attrs}>${esc(value)}</textarea></label>`;
export function opts(items,value='',blank='Pilih…') {
  const option=(id,label)=>`<option value="${esc(id)}" ${String(id)===String(value??'')?'selected':''}>${esc(label)}</option>`;
  return (blank==null?'':option('',blank))+items.map(i=>typeof i==='string'?option(i,i):option(i.id,i.name)).join('');
}
export const select = (label,name,items,value='',blank='Pilih…',attrs='') => `<label class="field"><span>${esc(label)}</span><select name="${esc(name)}" aria-label="${esc(label)}" ${attrs}>${opts(items,value,blank)}</select></label>`;
export const filterForm = (fields,route,details='') => `<form class="asset-filters" data-asset-filter><div class="asset-filter-row">${fields}<button class="button primary" type="submit">${icon('search')} Terapkan</button><a href="#${esc(route)}" class="button text">Reset</a></div>${details?`<details><summary>${icon('filter')} Saringan lainnya</summary><div class="asset-filter-row">${details}</div></details>`:''}</form>`;
export function downloadExcel(name,columns,rows,signature=false) {
  const sheets=[{name:name.slice(0,31),columns:columns.map(([header,key,kind='text'])=>({header,key,kind,width:Math.max(15,header.length+3)})),rows}];
  if(signature) sheets.push({name:'Pengesahan',columns:[{header:'Laporan',key:'report',width:30},{header:'Tanggal',key:'date',kind:'date'},{header:'Disusun oleh',key:'prepared',width:28},{header:'Diperiksa oleh',key:'checked',width:28},{header:'Disahkan oleh',key:'approved',width:28}],rows:[{report:name,date:today()}]});
  const url=URL.createObjectURL(createXlsx(sheets)), a=document.createElement('a');
  a.href=url;a.download=name+'.xlsx';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export function printPreview(title,body) {
  const modal=dialog(title,`<div class="asset-print-body">${body}</div><div class="form-actions"><button class="button primary" type="button" data-print>${icon('document')} Cetak</button></div>`,{wide:true});
  modal.classList.add('asset-print-dialog');
  modal.querySelector('[data-print]').addEventListener('click',()=>window.print());
  return modal;
}
