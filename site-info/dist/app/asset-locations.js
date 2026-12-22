import {post} from './api.js';
import {esc,formDialog,number} from './ui.js';
import {action,changed,heading,holderKey,href,link,read,section} from './asset-ui.js';
import {bindLocationField,locationMatch,locationOptions} from './asset-fields.js';

// Merapikan penulisan lokasi dari platform lama ke daftar lokasi baku. Usulan di bawah hanya membantu mengelompokkan;
// tidak ada yang tersimpan sebelum Pengelola mencentang dan menyetujuinya.
const words={lt:'lantai',lnt:'lantai',r:'ruang',rg:'ruang',ruangan:'ruang'};
export const locationGroupKey=text=>String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ')
  .replace(/(\p{L})(\p{N})/gu,'$1 $2').replace(/(\p{N})(\p{L})/gu,'$1 $2').trim().split(' ').map(w=>words[w]||w).join(' ');
function distance(a,b,limit) {
  if(Math.abs(a.length-b.length)>limit)return limit+1;
  let row=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const next=[i];
    for(let j=1;j<=b.length;j++)next[j]=Math.min(row[j]+1,next[j-1]+1,row[j-1]+(a[i-1]===b[j-1]?0:1));
    row=next;
  }
  return row[b.length];
}
// Kemungkinan salah ketik: beda paling banyak dua huruf. Angka harus sama persis, karena Lantai 1 dan Lantai 2 tempat yang berbeda.
const digits=key=>(key.match(/\p{N}+/gu)||[]).join('.');
const looksAlike=(a,b)=>a!==b&&digits(a)===digits(b)&&Math.min(a.length,b.length)>=6&&distance(a,b,2)<=2;

// rows: penulisan lama yang belum dihubungkan; locations: daftar baku. Hasil: satu kelompok per usulan lokasi.
export function suggestLocations(rows,locations) {
  const groups=new Map(),known=locations.map(l=>({name:l.name,key:locationGroupKey(l.name)}));
  for(const row of rows){
    const key=locationGroupKey(row.text)||row.text;
    if(!groups.has(key))groups.set(key,{key,texts:[],total:0,pemda:0});
    const group=groups.get(key);
    group.texts.push(row);group.total+=row.total;group.pemda+=row.pemda;
  }
  const list=[...groups.values()].sort((a,b)=>a.key.localeCompare(b.key,'id',{numeric:true}));
  for(const group of list){
    group.texts.sort((a,b)=>b.total-a.total);
    group.name=known.find(l=>l.key===group.key)?.name||group.texts[0].text.trim().replace(/\s+/g,' ').slice(0,180);
  }
  for(const group of list)group.similar=[...new Set([...known.filter(l=>looksAlike(l.key,group.key)),...list.filter(g=>looksAlike(g.key,group.key))].map(x=>x.name))].slice(0,3);
  return list;
}
// Yang sudah dihubungkan dikelompokkan menurut lokasi bakunya, untuk memperbaiki hubungan yang keliru.
function linkedGroups(rows) {
  const groups=new Map();
  for(const row of rows){
    if(!groups.has(row.location_id))groups.set(row.location_id,{from:row.location_id,name:row.location_name,texts:[],total:0,pemda:0,similar:[]});
    const group=groups.get(row.location_id);
    group.texts.push(row);group.total+=row.total;group.pemda+=row.pemda;
  }
  return [...groups.values()].sort((a,b)=>a.name.localeCompare(b.name,'id',{numeric:true}));
}

const route='asset-locations';
// Kartu di menu Lokasi. API yang belum diperbarui (404) tidak menghalangi daftar lokasinya.
export async function locationTextsNotice() {
  const data=await read('assets/location-texts').catch(()=>null);
  if(!data||(!data.rows.length&&!data.totals.linked))return '';
  const waiting=data.rows.reduce((sum,row)=>sum+row.total,0);
  return section('Lokasi dari platform lama',`<div class="asset-status"><span>${data.rows.length?`<strong>${number(data.rows.length)}</strong> penulisan lokasi pada <strong>${number(waiting)}</strong> aset belum dihubungkan ke daftar ini. Selama belum dihubungkan, aset itu tidak muncul di saringan Lokasi.`:'Semua penulisan lokasi lama sudah dihubungkan.'}</span></div>`,
    link('Rapikan lokasi lama',route,{view:data.rows.length?'lama':'terhubung'},'edit',data.rows.length?'primary':'outlined'));
}
export async function locationTextsPage(ctx,getMasters) {
  const linked=ctx.params.view==='terhubung';
  const [masters,data]=await Promise.all([getMasters(ctx),read('assets/location-texts',{status:linked?'LINKED':'OPEN'})]);
  ctx.masters=masters;
  const groups=ctx.locationGroups=linked?linkedGroups(data.rows):suggestLocations(data.rows,masters.locations);
  const totals=data.totals;
  const tab=(label,view)=>`<a class="chip ${linked===(view==='terhubung')?'active':''}" href="${esc(href(route,{view}))}" ${linked===(view==='terhubung')?'aria-current="page"':''}>${label}</a>`;
  const rows=groups.map((g,i)=>`<tr data-group="${i}"><td data-label="Penulisan lama"><div class="asset-location-texts">${g.texts.map((t,j)=>
    `<label class="check-field"><input type="checkbox" data-text="${j}"><span>${esc(t.text)} <small>${number(t.total)} aset</small></span></label>`).join('')}</div></td>`+
    `<td data-label="Jumlah aset">${number(g.total)}<small class="asset-location-split">${number(g.total-g.pemda)} BP · ${number(g.pemda)} Pemda</small></td>`+
    `<td data-label="Lokasi baku"><label class="field"><input data-location list="asset-location-names" value="${esc(g.name)}" data-recorded="" maxlength="180" autocomplete="off" aria-label="Lokasi baku untuk ${esc(g.texts[0].text)}"><small data-location-hint role="status"></small></label>${g.similar.length?`<p class="asset-location-similar">Mirip dengan: ${g.similar.map(esc).join(', ')}. Samakan namanya bila tempatnya sama.</p>`:''}</td></tr>`).join('');
  return heading('Rapikan lokasi lama','Centang penulisan yang benar, periksa nama lokasi bakunya, lalu hubungkan. Belum ada yang berubah sebelum Anda menekan Hubungkan.',link('Daftar lokasi',route,{},'location'))+
    section('',`<div class="asset-status"><nav class="asset-location-tabs" aria-label="Status penulisan">${tab('Belum dihubungkan','lama')}${tab('Sudah dihubungkan','terhubung')}</nav>
      <span class="badge neutral">${number(totals.linked)} dari ${number(totals.assets)} aset memakai lokasi baku</span>${totals.blank?`<span class="badge neutral">${number(totals.blank)} aset tanpa lokasi</span>`:''}</div>`+
      (groups.length?`<div class="asset-batch"><label class="check-field"><input type="checkbox" data-all-texts> Centang semua</label>${action(linked?'Pindahkan yang dicentang':'Hubungkan yang dicentang','location-link','','link','primary')}<span data-location-count role="status"></span></div>
      <datalist id="asset-location-names">${locationOptions(masters.locations)}</datalist>
      <div class="table-wrap asset-table asset-location-table" tabindex="0" aria-label="Penulisan lokasi lama"><table><thead><tr><th scope="col">Penulisan lama</th><th scope="col">Jumlah aset</th><th scope="col">Lokasi baku</th></tr></thead><tbody>${rows}</tbody></table></div>`
      :`<p class="asset-empty">${linked?'Belum ada penulisan lama yang dihubungkan.':'Tidak ada penulisan lokasi lama yang perlu dirapikan.'}</p>`));
}
function picked(ctx,panel) {
  return [...panel.querySelectorAll('[data-group]')].map(row=>{
    const group=ctx.locationGroups[Number(row.dataset.group)];
    return {group,field:row.querySelector('[data-location]'),texts:[...row.querySelectorAll('[data-text]:checked')].map(box=>group.texts[Number(box.dataset.text)])};
  }).filter(item=>item.texts.length);
}
export function bindLocationTexts(ctx,panel) {
  const all=panel.querySelector('[data-all-texts]');
  if(!all)return;
  const boxes=()=>[...panel.querySelectorAll('[data-text]')];
  const update=()=>{
    const list=picked(ctx,panel).flatMap(item=>item.texts),total=boxes().length;
    all.checked=list.length===total;all.indeterminate=list.length>0&&list.length<total;
    panel.querySelector('[data-location-count]').textContent=list.length?`${number(list.length)} penulisan, ${number(list.reduce((sum,t)=>sum+t.total,0))} aset dicentang`:'';
    panel.querySelector('[data-as-action="location-link"]').disabled=!list.length;
  };
  panel.addEventListener('change',e=>{
    if(e.target===all)boxes().forEach(box=>{box.checked=all.checked;});
    if(e.target===all||e.target.matches('[data-text]'))update();
  });
  panel.querySelectorAll('[data-location]').forEach(field=>bindLocationField(field,'Lokasi baru'));
  update();
}
export function locationTextsAction(ctx,panel) {
  const items=picked(ctx,panel),links=[],fresh=new Map(),targets=new Set();
  for(const {group,field,texts} of items){
    const name=field.value.trim().replace(/\s+/g,' ');
    if(!name)throw new Error('Isi lokasi baku untuk "'+texts[0].text+'".');
    const found=locationMatch(field);
    if(group.from&&found?.dataset.id===group.from)throw new Error('Ganti lokasi baku untuk "'+texts[0].text+'", atau hapus centangnya.');
    if(!found&&!fresh.has(holderKey(name)))fresh.set(holderKey(name),name);
    targets.add(found?found.dataset.id:holderKey(name));
    // Server membatasi 100 penulisan per kiriman; kelompok sebesar itu dipecah.
    for(let i=0;i<texts.length;i+=100)links.push({texts:texts.slice(i,i+100).map(t=>t.text),...(found?{location_id:found.dataset.id}:{name}),...(group.from?{from_location_id:group.from}:{})});
  }
  if(links.length>300)throw new Error('Hubungkan paling banyak 300 lokasi sekaligus.');
  const assets=items.reduce((sum,item)=>sum+item.texts.reduce((n,t)=>n+t.total,0),0);
  const summary=`<p class="full"><strong>${number(assets)} aset</strong> akan memakai <strong>${number(targets.size)} lokasi baku</strong>.</p>`+
    (fresh.size?`<div class="full"><p>${number(fresh.size)} lokasi baru ditambahkan ke daftar:</p><ul class="asset-location-new">${[...fresh.values()].map(name=>`<li>${esc(name)}</li>`).join('')}</ul></div>`:'');
  formDialog('Hubungkan lokasi',summary,async()=>{
    const result=await post('assets/location-links',{links});
    changed(`${number(result.assets)} aset dihubungkan. ${number(result.created)} lokasi baru ditambahkan.`);
  },{wide:true,submit:'Hubungkan',note:'Penulisan aslinya tetap disimpan. Hubungan yang keliru bisa diperbaiki di Sudah dihubungkan, selama lokasi aset itu belum dikonfirmasi lewat pengecekan.'});
}
