import {all, one, get, run, insert, update, tx, audit, assert, text, integer, date, today, enumValue} from './db.mjs';
import {can, requireAccess} from './auth.mjs';

const catalogTables = {groups:'inventory_groups', categories:'inventory_categories', units:'inventory_units'};
const itemSource = `FROM inventory_items i JOIN inventory_categories c ON c.id=i.category_id
  JOIN inventory_units u ON u.id=i.unit_id JOIN inventory_groups g ON g.id=c.group_id`;
const itemUnitLocked = '(i.balance>0 OR EXISTS (SELECT 1 FROM inventory_movements m WHERE m.item_id=i.id))';
// Waktu input asli, seperti di Daftar Aset: barang impor tanpa waktu input dari platform lama memakai waktu impor
// (teks PostgreSQL tanpa "T"), jadi dianggap tidak tercatat.
const itemInputAt = `CASE WHEN i.legacy_id IS NOT NULL AND i.created_at NOT LIKE '____-__-__T%' THEN NULL ELSE i.created_at END`;
const movementSource = `FROM inventory_movements m JOIN inventory_items i ON i.id=m.item_id
  LEFT JOIN users u ON u.id=m.created_by`;
const movementColumns = `m.id,m.item_id,i.name item_name,i.code,m.kind,m.quantity,m.delta,m.balance_before,m.balance_after,
  m.occurred_on,m.note,m.reference,m.reversal_of,COALESCE(m.legacy_actor,u.username,'') actor_name,
  (SELECT r.id FROM inventory_movements r WHERE r.reversal_of=m.id) reversed_by_id`;

function optional(value,label,max=500) {
  return value == null || value === '' ? '' : text(value,label,max);
}
function paging(params) {
  const page=integer(params.get('page') ?? 1,'Halaman',1,1000000);
  const limit=integer(params.get('limit') ?? 50,'Jumlah baris',1,250);
  return {page,limit};
}
function listPage(db,columns,source,where,values,order,params,exporting=false) {
  const {page,limit}=paging(params);
  const base=source+' WHERE '+where.join(' AND ');
  const total=Number(one(db,'SELECT count(*) total '+base,...values).total);
  const items=all(db,'SELECT '+columns+' '+base+' ORDER BY '+order+(exporting?'':' LIMIT ? OFFSET ?'),...values,...(exporting?[]:[limit,(page-1)*limit]));
  return {items,total,page:exporting?1:page,limit:exporting?total:limit};
}
function inventoryCatalog(db,user) {
  assert(['inventory.items.read','inventory.items.manage','inventory.stock.record','inventory.stock.adjust','inventory.reports.read'].some(permission=>can(db,user,permission)),'Akses persediaan ditolak.',403);
  return {
    groups:all(db,'SELECT id,name,row_version FROM inventory_groups ORDER BY name,id'),
    categories:all(db,'SELECT id,name,group_id,row_version FROM inventory_categories ORDER BY name,id'),
    units:all(db,'SELECT id,name,row_version FROM inventory_units ORDER BY name,id')
  };
}
function inventoryMaster(db,user,resource,id,body) {
  requireAccess(db,user,'inventory.items.manage');
  const table=catalogTables[resource];
  return tx(db,()=>{
    const previous=id?get(db,table,id):{};
    const fields={name:text(body.name ?? previous.name,'Nama',120)};
    if(resource==='categories') fields.group_id=get(db,'inventory_groups',text(body.group_id ?? previous.group_id,'Group',100)).id;
    const same=one(db,'SELECT id FROM '+table+' WHERE lower(name)=lower(?)'+(resource==='categories'?' AND group_id=?':''),fields.name,...(resource==='categories'?[fields.group_id]:[]));
    assert(!same || same.id===id,'Nama sudah dipakai.',409);
    const saved=id?update(db,table,id,body.row_version,fields):insert(db,table,fields);
    audit(db,user,id?'UPDATE':'CREATE',table,saved.id);
    return saved;
  });
}
function inventoryItem(db,user,id,body) {
  requireAccess(db,user,'inventory.items.manage');
  return tx(db,()=>{
    const old=id?get(db,'inventory_items',id):{};
    const values={...old,...body};
    const fields={
      name:text(values.name,'Nama barang',200), code:text(values.code,'Kode Barang',80),
      unit_id:get(db,'inventory_units',text(values.unit_id,'Satuan',100)).id,
      category_id:get(db,'inventory_categories',text(values.category_id,'Kategori',100)).id,
      low_stock_threshold:integer(values.low_stock_threshold ?? 0,'Ambang Stok Menipis',0,1000000000),
      note:optional(values.note,'Catatan'), is_active:integer(values.is_active ?? 1,'Status aktif',0,1)
    };
    if(id && fields.unit_id!==old.unit_id) {
      const {unit_locked}=one(db,'SELECT '+itemUnitLocked+' unit_locked FROM inventory_items i WHERE i.id=?',id);
      assert(!unit_locked,'Satuan tidak dapat diubah setelah barang memiliki saldo atau riwayat mutasi.',409);
    }
    const same=one(db,'SELECT id FROM inventory_items WHERE code=?',fields.code);
    assert(!same || same.id===id,'Kode barang sudah dipakai.',409);
    const saved=id?update(db,'inventory_items',id,body.row_version,fields):insert(db,'inventory_items',fields);
    audit(db,user,id?'UPDATE':'CREATE','inventory_items',saved.id);
    return saved;
  });
}
function listItems(db,user,params) {
  assert(['inventory.items.read','inventory.stock.record','inventory.stock.adjust','inventory.reports.read'].some(permission=>can(db,user,permission)),'Akses barang ditolak.',403);
  const where=['1=1'],args=[];
  if(params.get('q')) {
    where.push("(lower(i.name) LIKE lower(?) ESCAPE '!' OR lower(i.code) LIKE lower(?) ESCAPE '!')");
    const term='%'+text(params.get('q'),'Pencarian',200).replace(/[!%_]/g,'!$&')+'%';
    args.push(term,term);
  }
  if(params.get('category_id')) {where.push('i.category_id=?');args.push(params.get('category_id'));}
  if(params.has('active')) {where.push('i.is_active=?');args.push(integer(params.get('active'),'Aktif',0,1));}
  if(params.get('low')==='1') where.push('i.is_active=1 AND i.balance<=i.low_stock_threshold');
  // Barang impor tanpa waktu input asli ditaruh paling akhir pada urutan "Terakhir diinput".
  const order=params.get('sort') && enumValue(params.get('sort'),['latest'],'Urutan')==='latest' ? `(${itemInputAt}) IS NULL,${itemInputAt} DESC,i.code DESC,i.id DESC` : 'i.name,i.code,i.id';
  return listPage(db,`i.*,${itemInputAt} input_at,c.name category_name,g.name group_name,g.id group_id,u.name unit_name`,itemSource,where,args,order,params);
}
function listMovements(db,user,params,report) {
  requireAccess(db,user,report?'inventory.reports.read':'inventory.stock.read');
  const exporting=params.get('export')==='1';
  if(exporting) requireAccess(db,user,'inventory.reports.export');
  const where=['1=1'],args=[];
  const from=params.get('from'),to=params.get('to');
  if(from) {where.push('m.occurred_on>=?');args.push(date(from));}
  if(to) {where.push('m.occurred_on<=?');args.push(date(to));}
  assert(!from || !to || from<=to,'Periode transaksi terbalik.');
  if(params.get('q')) {
    where.push("(lower(i.name) LIKE lower(?) ESCAPE '!' OR lower(i.code) LIKE lower(?) ESCAPE '!' OR lower(m.note) LIKE lower(?) ESCAPE '!')");
    const term='%'+text(params.get('q'),'Pencarian',200).replace(/[!%_]/g,'!$&')+'%';
    args.push(term,term,term);
  }
  if(params.get('item_id')) {where.push('m.item_id=?');args.push(params.get('item_id'));}
  if(params.get('kind')) {where.push('m.kind=?');args.push(enumValue(params.get('kind'),['IN','OUT','OPNAME','ADJUST','REVERSE'],'Jenis'));}
  const order=report?'m.occurred_on,i.code,m.sequence_no':'m.occurred_on DESC,m.created_at DESC,m.sequence_no DESC,m.id';
  return listPage(db,movementColumns,movementSource,where,args,order,params,exporting);
}
function recordMovement(db,user,body,reverseId) {
  const kind=reverseId?'REVERSE':enumValue(body.kind,['IN','OUT','ADJUST','OPNAME'],'Jenis mutasi');
  requireAccess(db,user,['IN','OUT'].includes(kind)?'inventory.stock.record':'inventory.stock.adjust');
  const note=['ADJUST','OPNAME','REVERSE'].includes(kind)?text(body.note,'Alasan',500):optional(body.note,'Uraian');
  const requestId=text(body.request_id,'Identitas permintaan',80);
  const payload=JSON.stringify([kind,reverseId || body.item_id,body.quantity ?? null,body.occurred_on ?? null,note,body.reference ?? '']);
  return tx(db,()=>{
    const prior=one(db,'SELECT * FROM inventory_movements WHERE created_by=? AND request_id=?',user.id,requestId);
    if(prior) {assert(prior.request_payload===payload,'Identitas permintaan sudah dipakai untuk mutasi lain.',409);return prior;}
    const original=reverseId?get(db,'inventory_movements',reverseId):null;
    if(original) {
      assert(original.kind!=='REVERSE' && !one(db,'SELECT id FROM inventory_movements WHERE reversal_of=?',reverseId),'Mutasi sudah dibalik.',409);
    }
    const item=get(db,'inventory_items',original?.item_id ?? text(body.item_id,'Barang',100));
    assert(original || item.is_active===1,'Barang sudah nonaktif.',409);
    const on=date(body.occurred_on ?? today(),'Tanggal transaksi');
    assert(on<=today() && (!original || on>=original.occurred_on),'Tanggal transaksi di luar periode yang diperbolehkan.');
    const quantity=original?-original.delta:integer(body.quantity,'Jumlah',kind==='ADJUST'?-1000000000:kind==='OPNAME'?0:1,1000000000);
    const later=one(db,`SELECT COALESCE(SUM(delta),0) net,MIN(balance_before) lowest_before,MIN(balance_after) lowest_after,
        SUM(CASE WHEN kind='OPNAME' THEN 1 ELSE 0 END) counts FROM inventory_movements WHERE item_id=? AND occurred_on>?`,item.id,on);
    assert(!Number(later.counts),'Sudah ada opname setelah tanggal ini. Catat koreksi setelah opname.',409);
    const before=item.balance-Number(later.net);
    const delta=kind==='OPNAME'?quantity-before:kind==='OUT'?-quantity:quantity;
    assert(delta!==0 || kind==='OPNAME' || (original && original.delta===0),'Jumlah koreksi harus mengubah saldo.');
    const after=before+delta;
    assert(after>=0 && item.balance+delta>=0 && item.balance+delta<=1000000000 &&
      (later.lowest_before==null || Math.min(Number(later.lowest_before),Number(later.lowest_after))+delta>=0),
      'Saldo barang tidak mencukupi pada tanggal transaksi.',409);
    const sequence=Number(one(db,'SELECT COALESCE(MAX(sequence_no),0) n FROM inventory_movements WHERE item_id=?',item.id).n)+1;
    if(delta && later.lowest_before!=null) run(db,'UPDATE inventory_movements SET balance_before=balance_before+?, balance_after=balance_after+? WHERE item_id=? AND occurred_on>?',delta,delta,item.id,on);
    update(db,'inventory_items',item.id,item.row_version,{balance:item.balance+delta});
    const saved=insert(db,'inventory_movements',{item_id:item.id,kind,quantity,delta,balance_before:before,balance_after:after,
      occurred_on:on,sequence_no:sequence,note,reference:optional(body.reference,'Referensi',200),reversal_of:reverseId || null,
      request_id:requestId,request_payload:payload,created_by:user.id});
    audit(db,user,kind,'inventory_movements',saved.id,{item_id:item.id,delta,balance_after:after,reversal_of:reverseId || null},note);
    return saved;
  });
}


// Rounding cumulative rupiah keeps fractional monthly charges from exceeding cost.
function periodNo(month) {
  return Number(month.slice(0,4))*12+Number(month.slice(5,7))-1;
}
function periodLabel(number) {
  return String(Math.floor(number/12)).padStart(4,'0')+'-'+String(number%12+1).padStart(2,'0');
}
function validMonth(value) {
  assert(typeof value==='string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value),'Bulan harus berformat YYYY-MM.');
  return value;
}
function roundedPortion(amount,numerator,denominator) {
  if(numerator<=0 || denominator<=0) return 0;
  if(numerator>=denominator) return amount;
  // Amounts can be trillions of rupiah. Keep the ratio exact before rounding.
  const den=BigInt(denominator);
  return Number((BigInt(amount)*BigInt(numerator)*2n+den)/(den*2n));
}
export function monthlyDepreciation(row,month) {
  const current=periodNo(month),start=periodNo(row.acquired_on),cost=Number(row.cost);
  const stop=row.retired_on?periodNo(row.retired_on)-1:Infinity;
  let anchor=start-1,base=0;
  if(row.opening_month && row.opening_month<=month) {
    anchor=periodNo(row.opening_month);
    base=Number(row.opening_accumulated);
  }
  const anchoredToClose=row.snapshot_month && row.snapshot_month<=month && periodNo(row.snapshot_month)>anchor;
  if(anchoredToClose) {
    anchor=periodNo(row.snapshot_month);
    base=Number(row.snapshot_accumulated);
  }
  const scheduledAt=at=>roundedPortion(cost,Math.min(at,stop)-start+1,row.life_months);
  function amountAt(at) {
    if(at<anchor) return 0;
    // Preserve the approved balance. Only the contractual monthly instalments
    // after the anchor accrue; finance separately approves any historic gap.
    return Math.min(cost,base+scheduledAt(at)-scheduledAt(anchor));
  }
  let accumulated=amountAt(current);
  let expense=accumulated-amountAt(current-1);
  if(row.opening_month===month) expense=Number(row.legacy_expense ?? 0);
  if(row.snapshot_month && periodNo(row.snapshot_month)===current-1 && row.opening_month!==month)
    expense=accumulated-Number(row.snapshot_accumulated);
  if(!row.snapshot_month && row.prior_period && periodNo(row.prior_period)===current-1 && start<current && row.opening_month!==month)
    expense=accumulated-Number(row.opening_accumulated ?? 0);
  if(row.legacy_accumulated!=null && (!row.opening_month || month<row.opening_month)) {
    accumulated=Number(row.legacy_accumulated);
    return {cost,expense:Number(row.legacy_expense),accumulated,book_value:Number(row.legacy_book)};
  }
  return {cost,expense,accumulated,book_value:cost-accumulated};
}

function financeData(db,params,month,closed,allRows) {
  const where=['1=1'],values=[];
  const field=closed?'s':'a';
  if(params.get('ownership')) {where.push(field+'.ownership=?');values.push(enumValue(params.get('ownership'),['REGULER','PEMDA'],'Kepemilikan'));}
  if(params.get('asset_id')) {where.push((closed?'s.asset_id':'a.id')+'=?');values.push(params.get('asset_id'));}
  if(params.get('q')) {
    where.push('('+field+".code LIKE ? ESCAPE '!' OR lower("+field+".name) LIKE lower(?) ESCAPE '!')");
    const term='%'+text(params.get('q'),'Pencarian',200).replace(/[!%_]/g,'!$&')+'%';
    values.push(term,term);
  }
  if(closed) {
    where.push('s.month=?');values.push(month);
    return listPage(db,'s.asset_id,s.code,s.name,s.category_name,s.ownership,s.cost,s.expense,s.accumulated,s.book_value',
      'FROM asset_depreciation_snapshots s',where,values,'s.code,s.asset_id',params,allRows);
  }
  // No current register or category lookup is used for a closed report.
  // An open month shows the register as at its last day: voided entry errors never
  // count, and an asset reported lost or written off leaves from the month it left.
  where.push('a.acquired_on<?','a.voided_at IS NULL','(a.retired_on IS NULL OR a.retired_on>=?)');
  const nextMonth=periodLabel(periodNo(month)+1)+'-01';
  values.push(nextMonth,nextMonth);
  const priorPeriod=one(db,'SELECT max(month) AS month FROM asset_depreciation_periods WHERE month<?',month).month;
  const source=`FROM assets a JOIN asset_categories c ON c.id=a.category_id
    LEFT JOIN asset_depreciation_snapshots s ON s.asset_id=a.id AND s.month=?
    LEFT JOIN asset_depreciation_openings o ON o.asset_id=a.id AND o.month=(
      SELECT MAX(o2.month) FROM asset_depreciation_openings o2 WHERE o2.asset_id=a.id AND o2.month<=?)
    LEFT JOIN asset_depreciation_legacy l ON l.legacy_id=(SELECT l2.legacy_id FROM asset_depreciation_legacy l2
      WHERE l2.asset_id=a.id AND l2.month=? ORDER BY l2.legacy_id DESC LIMIT 1)`;
  const result=listPage(db,`a.id asset_id,a.code,a.name,c.name category_name,a.ownership,
    a.acquired_on,a.retired_on,a.acquisition_cost cost,a.life_months,o.month opening_month,o.accumulated opening_accumulated,
    s.month snapshot_month,s.accumulated snapshot_accumulated,l.expense legacy_expense,l.accumulated legacy_accumulated,l.book_value legacy_book`,
    source,where,[priorPeriod,month,month,...values],'a.code,a.id',params,allRows);
  result.items=result.items.map(row=>({
    asset_id:row.asset_id,code:row.code,name:row.name,category_name:row.category_name,ownership:row.ownership,
    ...monthlyDepreciation({...row,prior_period:priorPeriod},month)
  }));
  return result;
}
function monthlyReport(db,user,params,report) {
  const month=validMonth(params.get('month') || today().slice(0,7));
  requireAccess(db,user,report?'assets.reports.read':'assets.depreciation.read');
  const exporting=params.get('export')==='1';
  if(exporting) requireAccess(db,user,'assets.reports.export');
  const closed=Boolean(one(db,'SELECT id FROM asset_depreciation_periods WHERE month=?',month));
  const result=financeData(db,params,month,closed,report||exporting);
  const values=can(db,user,'assets.registry.values');
  if(!report) return {...result,month,closed,items:values?result.items:result.items.map(({asset_id,code,name,ownership,category_name})=>({asset_id,code,name,ownership,category_name}))};
  const groups=new Map();
  for(const item of result.items) {
    const key=JSON.stringify([item.ownership,item.category_name]);
    const row=groups.get(key) ?? {ownership:item.ownership,category_name:item.category_name,asset_count:0,...(values?{cost:0,expense:0,accumulated:0,book_value:0}:{})};
    row.asset_count++;
    if(values) for(const field of ['cost','expense','accumulated','book_value']) row[field]+=Number(item[field]);
    groups.set(key,row);
  }
  const items=Array.from(groups.values()).sort((a,b)=>a.ownership.localeCompare(b.ownership)||a.category_name.localeCompare(b.category_name,'id'));
  return {month,closed,items,total:items.length};
}
function closePeriod(db,user,body) {
  requireAccess(db,user,'assets.depreciation.close');
  const month=validMonth(body.month);
  assert(month<today().slice(0,7),'Bulan dapat ditutup setelah hari terakhir bulan tersebut.',409);
  return tx(db,()=>{
    const existing=one(db,'SELECT * FROM asset_depreciation_periods WHERE month=?',month);
    if(existing) return existing;
    const last=one(db,'SELECT MAX(month) AS month FROM asset_depreciation_periods').month;
    assert(!last || periodNo(month)===periodNo(last)+1,'Tutup bulan berikutnya secara berurutan.',409);
    const rows=financeData(db,new URLSearchParams(),month,false,true).items;
    const period=insert(db,'asset_depreciation_periods',{month,closed_by:user.id});
    const columns=['asset_id','code','name','ownership','category_name','cost','expense','accumulated','book_value'];
    // Batch on the same transaction, under the parameter limits of both databases.
    for(let i=0;i<rows.length;i+=90) {
      const batch=rows.slice(i,i+90);
      run(db,'INSERT INTO asset_depreciation_snapshots (month,'+columns.join(',')+') VALUES '+batch.map(()=>'(?,?,?,?,?,?,?,?,?,?)').join(','),
        ...batch.flatMap(row=>[month,...columns.map(key=>row[key])]));
    }
    audit(db,user,'CLOSE','asset_depreciation_periods',period.id,{month,asset_count:rows.length});
    return period;
  });
}
function setOpening(db,user,body) {
  requireAccess(db,user,'assets.depreciation.adjust');
  requireAccess(db,user,'assets.registry.values');
  const month=validMonth(body.month);
  assert(month<=today().slice(0,7),'Saldo awal tidak boleh di masa mendatang.');
  return tx(db,()=>{
    const asset=get(db,'assets',text(body.asset_id,'Aset',100));
    assert(!asset.voided_at && month>=asset.acquired_on.slice(0,7),'Bulan saldo awal di luar masa pencatatan aset.');
    assert(!one(db,'SELECT id FROM asset_depreciation_periods WHERE month>=? LIMIT 1',month),'Periode telah ditutup.',409);
    const fields={accumulated:integer(body.accumulated,'Akumulasi penyusutan',0,asset.acquisition_cost),note:text(body.note,'Dasar persetujuan',500),approved_by:user.id};
    const old=one(db,'SELECT * FROM asset_depreciation_openings WHERE asset_id=? AND month=?',asset.id,month);
    const saved=old?update(db,'asset_depreciation_openings',old.id,body.row_version,fields):insert(db,'asset_depreciation_openings',{asset_id:asset.id,month,...fields});
    audit(db,user,'ADJUST','asset_depreciation_openings',saved.id,{asset_id:asset.id,month,accumulated:fields.accumulated,previous:old?.accumulated ?? null},fields.note);
    return saved;
  });
}
export function assetFinanceRoutes({db,user,p,method,body={},url}) {
  const [module,resource,id,action]=p,params=url.searchParams;
  if(module==='assets') {
    if(!['depreciation','reports'].includes(resource)) return;
    if(p.length===2 && method==='GET') return monthlyReport(db,user,params,resource==='reports');
    if(resource==='depreciation' && id==='openings' && p.length===3 && method==='GET') {
      requireAccess(db,user,'assets.depreciation.adjust');
      requireAccess(db,user,'assets.registry.values');
      const assetId=text(params.get('asset_id'),'Aset',100),month=validMonth(params.get('month'));
      const opening=one(db,'SELECT month,accumulated,note,row_version FROM asset_depreciation_openings WHERE asset_id=? AND month=?',assetId,month);
      return {opening:opening ?? null};
    }
    if(resource==='depreciation' && p.length===3 && method==='POST') {
      if(id==='close') return closePeriod(db,user,body);
      if(id==='openings') return setOpening(db,user,body);
    }
    return;
  }
  if(module!=='inventory') return;
  if(resource==='catalog' && method==='GET' && p.length===2) return inventoryCatalog(db,user);
  if(Object.hasOwn(catalogTables,resource) && ((method==='POST' && p.length===2)||(method==='PATCH' && p.length===3))) return inventoryMaster(db,user,resource,id,body);
  if(resource==='items') {
    if(method==='GET' && p.length===2) return listItems(db,user,params);
    if(method==='GET' && p.length===3) {
      assert(['inventory.items.read','inventory.stock.read','inventory.reports.read'].some(permission=>can(db,user,permission)),'Akses barang ditolak.',403);
      const item=one(db,'SELECT i.*,c.name category_name,g.name group_name,g.id group_id,u.name unit_name,'+itemUnitLocked+' unit_locked '+itemSource+' WHERE i.id=?',id);
      assert(item,'Barang tidak ditemukan.',404);
      return item;
    }
    if((method==='POST' && p.length===2)||(method==='PATCH' && p.length===3)) return inventoryItem(db,user,id,body);
  }
  if(['movements','reports'].includes(resource) && method==='GET' && p.length===2) return listMovements(db,user,params,resource==='reports');
  if(resource==='movements' && method==='POST') {
    if(p.length===2) return recordMovement(db,user,body,null);
    if(p.length===4 && action==='reverse') return recordMovement(db,user,body,id);
  }
}
