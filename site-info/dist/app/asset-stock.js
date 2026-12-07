import {permitted,post,patch} from './api.js';
import {esc,formDialog,formatDate,number} from './ui.js';
import {action,changed,col,downloadExcel,filterForm,heading,href,input,inputTime,latestFirst,link,opts,orderSelect,pager,pill,read,section,select,table,textarea,today} from './asset-ui.js';

const itemManage=()=>permitted('inventory.items.manage');
const stockWrite=()=>permitted('inventory.stock.record')||permitted('inventory.stock.adjust');
const kinds={IN:'Masuk',OUT:'Keluar',ADJUST:'Koreksi',OPNAME:'Opname',REVERSE:'Pembalik'};
const kindEntries=Object.entries(kinds).map(([id,name])=>({id,name}));
const stockCols=[
  col('Tanggal','occurred_on',r=>formatDate(r.occurred_on)),col('Nama Barang','item_name'),col('Uraian','note'),
  col('Masuk','in',r=>r.delta>0?number(r.delta):'—'),col('Keluar','out',r=>r.delta<0?number(-r.delta):'—'),
  col('Balance','balance_after',r=>number(r.balance_after)),col('Penanggung Jawab','actor_name')
];
const moveCols=[
  stockCols[0],stockCols[1],col('Jenis','kind',r=>pill(kinds[r.kind]||r.kind)),col('Jumlah','delta',r=>(r.delta>0?'+':'')+number(r.delta)),
  col('Saldo awal','balance_before',r=>number(r.balance_before)),col('Saldo akhir','balance_after',r=>number(r.balance_after)),
  stockCols[2],col('Referensi','reference'),stockCols[6]
];
const mutationActions=()=>permitted('inventory.stock.adjust')?[col('Actions','',r=>r.reversed_by_id||r.reversal_of||r.kind==='REVERSE'?'—':action('Balikkan','stock-reverse',r.id,'refresh','text'))]:[];
const catalog=()=>read('inventory/catalog');
const catalogType=ctx=>ctx.route==='inventory-groups'?'groups':'categories';
const itemLink = r=>`<a href="${esc(href('inventory-list',{id:r.id}))}">${esc(r.name)}</a>`;

export async function stockPage(ctx) {
  const {route,params:p}=ctx;
  if(route==='inventory-list'&&p.id) {
    const results=await Promise.all([read('inventory/items/'+encodeURIComponent(p.id)),permitted('inventory.stock.read')?read('inventory/movements',{item_id:p.id,page:p.page,limit:25}):null]);
    const item=results[0]; ctx.items=[item]; ctx.focus=item;
    const actions=link('Daftar Inventory','inventory-list',{},'package')+(stockWrite()?action('Catat Mutasi','stock-record',item.id,'plus','primary'):'')+(itemManage()?action('Edit Barang','item-edit',item.id,'edit'):'');
    return heading(item.name,`Kode Barang ${item.code} · ${item.category_name||'Tanpa kategori'}`,actions)+
      section('Kartu stok',`<dl class="asset-facts"><div><dt>Saldo sekarang</dt><dd>${number(item.balance)} ${esc(item.unit_name)}</dd></div><div><dt>Ambang Stok Menipis</dt><dd>${number(item.low_stock_threshold)}</dd></div><div><dt>Status</dt><dd>${pill(item.is_active?'Aktif':'Nonaktif')}</dd></div><div><dt>Catatan</dt><dd>${esc(item.note||'—')}</dd></div></dl>`)+
      (results[1]?section('Mutasi barang',table([...moveCols,...mutationActions()],results[1].items)+pager(ctx,results[1].total)):'');
  }
  if(route==='inventory-list') {
    const [masters,result]=await Promise.all([catalog(),read('inventory/items',{q:p.q,category_id:p.category_id,low:p.low,sort:p.sort,page:p.page,limit:25})]);
    ctx.masters=masters;ctx.items=result.items;
    const filters=filterForm(input('Cari barang','q',p.q,'search','placeholder="Kode atau nama barang"')+select('Kategori','category_id',masters.categories,p.category_id,'Semua kategori')+select('Stok','low',[{id:'1',name:'Stok menipis'}],p.low,'Semua stok')+orderSelect(p.sort,'Nama barang'),route);
    const cols=[col('Kode Barang','code'),col('Nama Barang','name',itemLink),...(latestFirst(p)?[col('Diinput','created_at',r=>esc(inputTime(r.created_at)))]:[]),col('Kategori','category_name'),col('Satuan','unit_name'),col('Saldo','balance',r=>number(r.balance)),col('Ambang Stok Menipis','low_stock_threshold'),col('Status','is_active',r=>pill(!r.is_active?'Nonaktif':Number(r.balance)<=Number(r.low_stock_threshold)?'Menipis':'Aktif'))];
    return heading('Daftar Inventory','Buka nama barang untuk melihat kartu stok dan riwayat mutasi.',itemManage()?action('Tambah Barang','item-new','','plus','primary'):'')+section('',filters+table(cols,result.items,'Tidak ada barang yang sesuai.')+pager(ctx,result.total));
  }
  if(route==='inventory-groups'||route==='inventory-categories') {
    ctx.masters=await catalog(); const type=catalogType(ctx),title=type==='groups'?'Group':'Kategori Inventory',items=ctx.masters[type];
    const cols=[col('Nama','name')];
    if(type==='categories')cols.push(col('Group','group_id',r=>esc(ctx.masters.groups.find(g=>g.id===r.group_id)?.name||'—')));
    if(itemManage())cols.push(col('Actions','id',r=>action('Edit','stock-master-edit',r.id,'edit','text')));
    const units=ctx.masters.units;
    return heading(title,'',itemManage()?action('Tambah '+(type==='groups'?'Group':'Kategori'),'stock-master-new','','plus','primary'):'')+section('',table(cols,items))+
      (type==='categories'?section('Satuan',table([col('Nama','name'),...(itemManage()?[col('Actions','id',r=>action('Edit','unit-edit',r.id,'edit','text'))]:[])],units),itemManage()?action('Tambah Satuan','unit-new'):''):'');
  }
  const recap=route==='inventory-recap',path=recap?'inventory/reports':'inventory/movements';
  const from=p.from??today().slice(0,8)+'01',to=p.to??today();
  ctx.reportParams={from,to,q:p.q,kind:p.kind,item_id:p.item_id};ctx.reportPath=path;
  const result=await read(path,{...ctx.reportParams,page:p.page,limit:25});ctx.items=result.items;
  const filter=filterForm(input('Cari barang','q',p.q,'search','placeholder="Nama atau kode barang"')+input('Dari tanggal','from',from,'date')+input('Sampai tanggal','to',to,'date')+select('Jenis','kind',kindEntries,p.kind,'Semua jenis'),route);
  const actions=recap?(permitted('inventory.reports.export')?action('Ekspor Excel','stock-export','','download'):''):(stockWrite()?action('Catat Mutasi','stock-record','','plus','primary'):'');
  return heading(recap?'Rekap Mutasi':'Mutasi','Periode transaksi menggunakan tanggal WITA.',actions)+section('',filter+table(recap?stockCols:[...moveCols,...mutationActions()],result.items,'Belum ada mutasi dalam periode ini.')+pager(ctx,result.total));
}

async function itemForm(ctx,item) {
  const m=ctx.masters||await catalog(),i=item||{};
  const fields=input('Nama','name',i.name,'text','required maxlength="200"')+input('Kode Barang','code',i.code,'text','required')+
    select('Satuan','unit_id',m.units,i.unit_id,'Pilih satuan',i.unit_locked?'disabled':'required')+input('Ambang Stok Menipis','low_stock_threshold',i.low_stock_threshold??0,'number','min="0" step="1" required')+
    select('Kategori','category_id',m.categories,i.category_id,'Pilih kategori','required')+textarea('Catatan','note',i.note)+
    `<label class="check-field"><input name="is_active" type="checkbox" ${(!item||i.is_active)?'checked':''}>Barang aktif</label>`;
  formDialog(item?'Edit Barang':'Tambah Barang',fields,async data=>{
    data.low_stock_threshold=Number(data.low_stock_threshold);
    if(item)await patch('inventory/items/'+item.id,{...data,row_version:item.row_version});else await post('inventory/items',data);
    changed('Barang tersimpan.');
  },{wide:true,note:i.unit_locked?'Satuan terkunci karena barang sudah memiliki saldo atau riwayat mutasi.':''});
}

async function movementForm(item) {
  const choices=kindEntries.filter(k=>['IN','OUT'].includes(k.id)?permitted('inventory.stock.record'):['ADJUST','OPNAME'].includes(k.id)&&permitted('inventory.stock.adjust'));
  const id=crypto.randomUUID();
  const initial=item?{items:[item]}:await read('inventory/items',{active:1,limit:25});
  const itemOptions=(rows,selected)=>opts(rows.map(r=>({id:r.id,name:r.code+' · '+r.name+' ('+number(r.balance)+' '+(r.unit_name||'')+')'})),selected,'Pilih barang');
  const pick=item?`<p class="full"><strong>${esc(item.name)}</strong> · ${esc(item.code)}</p>`:input('Cari barang','item_query','','search','placeholder="Cari kode atau nama…"')+
    `<label class="field"><span>Barang</span><select name="item_id" required>${itemOptions(initial.items)}</select></label>`;
  const modal=formDialog('Catat Mutasi',pick+select('Jenis','kind',choices,choices[0]?.id,null,'required')+
    input('Jumlah','quantity','','number','required step="1" min="1"')+input('Tanggal Transaksi','occurred_on',today(),'date','required max="'+esc(today())+'"')+
    textarea('Uraian','note')+input('Referensi','reference'),async data=>{
      await post('inventory/movements',{item_id:item?.id||data.item_id,kind:data.kind,quantity:Number(data.quantity),occurred_on:data.occurred_on,note:data.note,reference:data.reference,request_id:id});
      changed('Mutasi dan saldo tersimpan.');
    },{wide:true});
  const form=modal.querySelector('form'),quantity=form.elements.quantity;
  const setKind=()=>{
    const kind=form.elements.kind.value;
    quantity.previousElementSibling.textContent=kind==='OPNAME'?'Jumlah fisik hasil opname':kind==='ADJUST'?'Perubahan saldo (+/−)':'Jumlah';
    if(kind==='ADJUST')quantity.removeAttribute('min');else quantity.min=kind==='OPNAME'?'0':'1';
    form.elements.note.required=['OPNAME','ADJUST'].includes(kind);
  };
  setKind();form.elements.kind.addEventListener('change',setKind);
  if(!item) {
    let timer,sequence=0;
    form.elements.item_query.addEventListener('input',()=>{
      clearTimeout(timer);const token=++sequence,selectItem=form.elements.item_id;selectItem.replaceChildren();selectItem.disabled=true;
      timer=setTimeout(async()=>{
        try {
          const r=await read('inventory/items',{q:form.elements.item_query.value,active:1,limit:25});
          if(token===sequence && modal.isConnected)selectItem.innerHTML=itemOptions(r.items);
        } catch(e) {if(token===sequence)form.querySelector('.form-error').textContent=e.message;}
        finally {if(token===sequence)selectItem.disabled=false;}
      },220);
    });
    modal.addEventListener('close',()=>{clearTimeout(timer);sequence++;},{once:true});
  }
}

export async function stockAction(ctx,type,id) {
  if(type==='item-new'||type==='item-edit')return itemForm(ctx,ctx.items?.find(i=>i.id===id));
  if(type==='stock-record')return movementForm(id?ctx.focus:null);
  if(type==='stock-reverse') {
    const request_id=crypto.randomUUID();
    return formDialog('Balikkan mutasi',textarea('Alasan pembalikan','note','','required'),async data=>{
      await post('inventory/movements/'+encodeURIComponent(id)+'/reverse',{note:data.note,request_id});changed('Mutasi pembalik tersimpan.');
    },{submit:'Catat pembalikan',note:'Saldo dikoreksi melalui transaksi pembalik bertanggal hari ini.'});
  }
  if(type==='stock-export') {
    const {items}=await read(ctx.reportPath,{...ctx.reportParams,export:1});
    return downloadExcel('Rekap Mutasi',[
      ['Tanggal','occurred_on','date'],['Nama Barang','item_name'],['Uraian','note'],['Masuk','incoming','number'],['Keluar','outgoing','number'],['Balance','balance_after','number'],['Penanggung Jawab','actor_name']
    ],items.map(r=>({...r,incoming:Math.max(0,r.delta),outgoing:Math.max(0,-r.delta)})));
  }
  const group=type.startsWith('unit-')?'units':catalogType(ctx),name={groups:'Group',categories:'Kategori Inventory',units:'Satuan'}[group];
  const row=ctx.masters[group].find(i=>i.id===id),fields=input('Nama','name',row?.name,'text','required')+(group==='categories'?select('Group','group_id',ctx.masters.groups,row?.group_id,'Pilih group','required'):'');
  return formDialog((row?'Edit ':'Tambah ')+name,fields,async data=>{
    const path='inventory/'+group;
    if(row)await patch(path+'/'+row.id,{...data,row_version:row.row_version});else await post(path,data);
    changed(name+' tersimpan.');
  });
}
