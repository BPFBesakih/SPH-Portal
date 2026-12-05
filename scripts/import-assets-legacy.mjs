// Compile a private, normalized vendor export into one atomic PostgreSQL transaction.
// No credentials or network connection required. See docs/ASET.md for the manifest.
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const columns = {
  asset_locations:'id name org_unit_id',
  asset_categories:'id ownership code name life_months legacy_id',
  asset_subcategories:'id ownership category_id code name legacy_id',
  assets:'id ownership code barcode name category_id subcategory_id acquired_on acquisition_cost life_months source budget_line_id order_item_id location_id org_unit_id employee_id legacy_location legacy_unit legacy_employee legacy_id notes status condition last_checked_on retired_on',
  asset_events:'id asset_id kind event_date notes condition from_location_id location_id from_employee_id employee_id decision recorded_by legacy_id possible_duplicate legacy_data',
  inventory_groups:'id name legacy_id',
  inventory_categories:'id name group_id legacy_id',
  inventory_units:'id name legacy_id',
  inventory_items:'id code name category_id unit_id low_stock_threshold balance is_active note legacy_id',
  inventory_movements:'id item_id kind quantity delta balance_before balance_after occurred_on sequence_no note reference legacy_id legacy_actor created_by',
  asset_depreciation_legacy:'legacy_id asset_id month expense accumulated book_value source_json',
  asset_depreciation_openings:'id asset_id month accumulated note approved_by'
};
export const importEntities = Object.keys(columns);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const canon = x => Array.isArray(x)?x.map(canon):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])])):x;
const json = x => JSON.stringify(canon(x));
const asJsonSql = x => "convert_from(decode('"+Buffer.from(json(x)).toString('base64')+"','base64'),'UTF8')::jsonb";
const ym = /^\d{4}-(0[1-9]|1[0-2])$/;
function rupiah(v){assert(Number.isSafeInteger(v)&&v>=0,'Nilai rupiah wajib bilangan bulat positif atau nol');return v;}
const filled = v => typeof v==='string' && v.trim().length>0;
function validDay(value,label){
  assert(typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0,10)===value, label+' harus tanggal kalender YYYY-MM-DD');
}
function uniqueValues(rows,parts,label){
  const keys=new Set();
  for(const row of rows){
    const key=JSON.stringify(parts.map(k=>row[k]));
    assert(!keys.has(key),label+' ganda: '+key);
    keys.add(key);
  }
}
function validateRelations(data,manifest){
  const byId=Object.fromEntries(importEntities.map(e=>[e,new Map(data[e].map(r=>[r.id??r.legacy_id,r]))]));
  function ref(row,field,table){
    const found=byId[table].get(row[field]);
    assert(found,table+' tidak memuat '+field+' untuk '+(row.id??row.legacy_id));
    return found;
  }
  for(const table of ['asset_categories','asset_subcategories']){
    for(const r of data[table])assert(['REGULER','PEMDA'].includes(r.ownership) && /^\d{2}$/.test(r.code) && typeof r.code==='string','Kode kelompok harus teks dua digit untuk '+r.id);
    uniqueValues(data[table],['ownership','legacy_id'],'ID vendor '+table);
  }
  uniqueValues(data.asset_categories,['ownership','code'],'Kode kategori');
  uniqueValues(data.asset_subcategories,['category_id','code'],'Kode subkategori');
  uniqueValues(data.assets,['ownership','legacy_id'],'ID vendor aset');
  uniqueValues(data.assets,['code'],'Kode aset');
  uniqueValues(data.asset_events,['asset_id','legacy_id'],'ID riwayat');
  for(const group of ['inventory_categories','inventory_groups','inventory_units','inventory_items','inventory_movements'])
    uniqueValues(data[group],['legacy_id'],'ID vendor '+group);
  uniqueValues(data.inventory_items,['code'],'Kode barang');
  for(const r of data.asset_subcategories)assert.equal(ref(r,'category_id','asset_categories').ownership,r.ownership);
  for(const r of data.assets){
    const cat=ref(r,'category_id','asset_categories'),sub=ref(r,'subcategory_id','asset_subcategories');
    assert(cat.ownership===r.ownership && sub.category_id===cat.id,'Kelompok aset tidak sesuai untuk '+r.id);
    if(r.location_id)ref(r,'location_id','asset_locations');
  }
  for(const r of data.asset_events){
    ref(r,'asset_id','assets');
    for(const key of ['location_id','from_location_id'])if(r[key])ref(r,key,'asset_locations');
  }
  for(const r of data.inventory_categories)ref(r,'group_id','inventory_groups');
  for(const r of data.inventory_items){ref(r,'category_id','inventory_categories');ref(r,'unit_id','inventory_units');}

  const latest=new Map(),openings=new Map(), corrections=manifest.opening_corrections??{};
  assert(corrections && typeof corrections==='object' && !Array.isArray(corrections),'opening_corrections harus berupa pemetaan alasan per ID aset');
  for(const r of data.asset_depreciation_legacy){
    ref(r,'asset_id','assets');
    assert(ym.test(r.month) && [r.expense,r.book_value,r.accumulated].every(Number.isSafeInteger),'Angka atau bulan arsip penyusutan tidak sah untuk '+r.legacy_id);
    if(r.month>manifest.cutoff_month)continue;
    const last=latest.get(r.asset_id);
    if(!last || last.month<r.month)latest.set(r.asset_id,{month:r.month,accumulated:r.accumulated,book_value:r.book_value});
    else if(last.month===r.month && (last.accumulated!==r.accumulated || last.book_value!==r.book_value))last.ambiguous=true;
  }
  for(const r of data.asset_depreciation_openings){
    const asset=ref(r,'asset_id','assets'), source=latest.get(asset.id);
    assert(!openings.has(asset.id),'Dua saldo awal untuk '+asset.id);
    openings.set(asset.id,r);
    rupiah(r.accumulated);
    if(!source || source.ambiguous || r.accumulated!==source.accumulated || asset.acquisition_cost-r.accumulated!==source.book_value){
      assert(filled(corrections[asset.id]),'Perbedaan saldo awal memerlukan alasan koreksi yang disahkan untuk '+asset.id);
    }
  }
  for(const [id,reason] of Object.entries(corrections))
    assert(openings.has(id) && filled(reason),'Koreksi harus merujuk satu saldo awal yang disahkan: '+id);
  if(manifest.mode==='cutover'){
    for(const asset of data.assets){
      if(asset.acquisition_cost>0 && asset.acquired_on.slice(0,7)<=manifest.cutoff_month)
        assert(openings.has(asset.id),'Saldo awal belum disahkan untuk '+asset.id);
    }
  }
}

export function prepareImport(directory){
  const manifest=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8'));
  assert.equal(manifest.version,1);
  assert(ym.test(manifest.cutoff_month)&&filled(manifest.approved_by),'Isi bulan cutoff dan penanggung jawab pemetaan');
  assert(['preview','cutover'].includes(manifest.mode??'preview'),'mode harus preview atau cutover');
  assert.deepEqual(Object.keys(manifest.files).sort(),[...importEntities].sort(),'Manifest perlu mencakup seluruh entitas');
  const data={},stage=[],counters=new Map(),prices={},balances=new Map(),counts={},eventSignatures=new Set();
  for(const entity of importEntities){
    const bytes=readFileSync(join(directory,entity+'.json')),spec=manifest.files[entity];
    assert.equal(sha(bytes),spec.sha256,'SHA-256 tidak sama untuk '+entity);
    const rows=JSON.parse(bytes);assert(Array.isArray(rows));assert.equal(rows.length,spec.count,'Jumlah berbeda untuk '+entity);
    counts[entity]=rows.length;data[entity]=rows;
    const keys=new Set(),allowed=new Set(columns[entity].split(' '));
    if(entity!=='asset_depreciation_legacy'){allowed.add('created_at');allowed.add('updated_at');}
    // Stable source order keeps duplicate hints identical when an export is reordered.
    const ordered=entity==='asset_events'?[...rows].sort((a,b)=>String(a?.legacy_id).localeCompare(String(b?.legacy_id),'en',{numeric:true})||String(a?.id).localeCompare(String(b?.id))):rows;
    for(const original of ordered){
      assert(original && typeof original==='object' && !Array.isArray(original),'Baris tidak sah di '+entity);
      const row={...original},key=allowed.has('id')?row.id:row.legacy_id;
      assert(filled(key)&&!keys.has(key),'ID kosong atau ganda di '+entity);keys.add(key);
      assert(Object.keys(row).every(k=>allowed.has(k)),'Kolom tidak dikenal di '+entity+' '+key);
      if(allowed.has('legacy_id'))assert(filled(row.legacy_id),'legacy_id kosong di '+entity);
      if(allowed.has('name'))assert(filled(row.name),'Nama kosong di '+entity+' '+key);
      if(allowed.has('life_months'))assert(Number.isInteger(row.life_months)&&row.life_months>=1&&row.life_months<=1200,'Umur ekonomis tidak sah untuk '+key);
      for(const field of ['acquired_on','event_date','occurred_on'])
        if(allowed.has(field))validDay(row[field],entity+'.'+field+' '+key);
      for(const field of ['retired_on','last_checked_on'])if(row[field]!=null)validDay(row[field],entity+'.'+field+' '+key);
      if(entity==='assets'){
        const match=/^(BP|MO)\.(\d{2})\.(\d{2})\.(0[1-9]|1[0-2])[.-](\d{4})\.(\d{3,})$|^(PEMDA)\.(\d{2})\.(\d{2})\.(\d{3,})$/.exec(row.code);
        assert(match&&row.barcode===row.code,'Periksa kode dan barcode '+key);
        const prefix=match[1]||match[7],cat=match[2]||match[8],sub=match[3]||match[9],n=Number(match[6]||match[10]);
        assert(Number.isSafeInteger(n) && n>0 && n<=2147483647,'Nomor urut di luar batas untuk '+row.code);
        assert.equal(row.ownership,prefix==='PEMDA'?'PEMDA':'REGULER');
        const series=[prefix,cat,sub].join('.');counters.set(series,Math.max(n,counters.get(series)||0));
        const group=row.ownership+'/'+row.category_id;prices[group]=(prices[group]||0)+rupiah(row.acquisition_cost);
        assert(Number.isSafeInteger(prices[group]),'Total harga melebihi representasi rupiah yang tepat');
        row.status??=row.employee_id||filled(row.legacy_employee)?'Digunakan':'Tersedia';
        assert(['Tersedia','Digunakan','Perbaikan','Dihapuskan','Hilang'].includes(row.status) && ['Baik','Rusak Ringan','Rusak Berat'].includes(row.condition),'Status atau kondisi tidak sah untuk '+key);
        assert(Boolean(row.retired_on)===['Dihapuskan','Hilang'].includes(row.status),'Periksa tanggal aset keluar register untuk '+key);
      }
      if(entity==='inventory_items'){
        assert(filled(row.code),'Kode barang harus teks dan dipertahankan apa adanya untuk '+key);
        assert(Number.isSafeInteger(row.balance)&&row.balance>=0,'Saldo akhir tidak sah untuk '+key);
        balances.set(key,row.balance);row.balance=0;
        row.note??='';row.low_stock_threshold??=0;
        assert([0,1].includes(row.is_active),'Tentukan status aktif termasuk merchandise historis');
      }
      if(entity==='asset_events'){
        row.decision??='APPROVED';
        assert(filled(row.kind)&&['APPROVED','PENDING','REJECTED'].includes(row.decision),'Riwayat tidak valid untuk '+key);
        const signature=json([row.asset_id,row.kind,row.event_date,row.notes,row.condition,row.from_location_id,row.location_id,row.from_employee_id,row.employee_id,row.recorded_by]);
        row.possible_duplicate??=eventSignatures.has(signature)?1:0;
        eventSignatures.add(signature);
        assert([0,1].includes(row.possible_duplicate),'Tanda kemungkinan ganda harus 0 atau 1');
      }
      if(entity==='asset_depreciation_openings'){
        assert.equal(row.month,manifest.cutoff_month);
        assert(filled(row.note)&&typeof row.approved_by==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(row.approved_by),'Saldo awal memerlukan catatan dan ID akun portal pemberi pengesahan Keuangan');
      }
      if(entity==='asset_depreciation_legacy')assert(typeof row.source_json==='string'&&JSON.parse(row.source_json),'Simpan sumber arsip');
      if(entity==='inventory_movements'){row.reference??='';row.note??='';}
      const digest=sha(json(row));
      stage.push({entity,source_key:key,payload_hash:digest,row});
    }
  }
  validateRelations(data,manifest);
  assert.deepEqual(canon(prices),canon(manifest.cost_by_category),'Harga per kelompok berbeda dari manifest sumber');
  const seq=new Map(),stock=new Map(),stockDay=new Map();
  for(const m of [...data.inventory_movements].sort((a,b)=>a.sequence_no-b.sequence_no)){
    assert(balances.has(m.item_id)&&m.sequence_no===(seq.get(m.item_id)||0)+1,'Urutan mutasi salah');
    assert(!stockDay.has(m.item_id)||m.occurred_on>=stockDay.get(m.item_id),'Urutkan mutasi per barang menurut tanggal WITA dan urutan transaksi sumber');
    assert.equal(m.balance_before,stock.get(m.item_id)||0,'Rantai saldo terputus');
    assert(Number.isSafeInteger(m.quantity)&&m.quantity>0&&['IN','OUT'].includes(m.kind),'Periksa jenis dan jumlah mutasi');
    assert.equal(m.delta,m.kind==='IN'?m.quantity:-m.quantity);assert.equal(m.balance_after,m.balance_before+m.delta);assert(Number.isSafeInteger(m.balance_after)&&m.balance_after>=0);
    stock.set(m.item_id,m.balance_after);seq.set(m.item_id,m.sequence_no);stockDay.set(m.item_id,m.occurred_on);
  }
  for(const [id,balance] of balances)assert.equal(stock.get(id)||0,balance,'Rekap saldo berbeda untuk '+id);
  const sourceHash=sha(json(manifest)),totals={counts,cost_by_category:prices,mode:manifest.mode??'preview',opening_corrections:manifest.opening_corrections??{}};
  const sql=["BEGIN;","SET LOCAL search_path = portal,pg_catalog;",
    "SELECT pg_advisory_xact_lock(734829610160009);","LOCK TABLE asset_import_batches, assets, inventory_items IN SHARE ROW EXCLUSIVE MODE;",
    "CREATE TEMP TABLE asset_stage(entity text,source_key text,payload_hash text,payload jsonb,PRIMARY KEY(entity,source_key)) ON COMMIT DROP;"];
  for(let i=0;i<stage.length;i+=250){
    const batch=stage.slice(i,i+250);
    sql.push("INSERT INTO asset_stage SELECT entity,source_key,payload_hash,row FROM jsonb_to_recordset("+asJsonSql(batch)+") AS x(entity text,source_key text,payload_hash text,row jsonb);");
  }
  sql.push("DO $$ BEGIN IF EXISTS (SELECT 1 FROM asset_import_rows r LEFT JOIN asset_stage s USING(entity,source_key) WHERE s.source_key IS NULL OR s.payload_hash<>r.payload_hash) THEN RAISE EXCEPTION 'Sumber lama berubah atau hilang. Tinjau pemetaan sebelum impor.'; END IF; END $$;",
    "CREATE TEMP TABLE asset_pending ON COMMIT DROP AS SELECT s.* FROM asset_stage s WHERE NOT EXISTS (SELECT 1 FROM asset_import_rows r WHERE r.entity=s.entity AND r.source_key=s.source_key);",
    "DO $$ BEGIN IF EXISTS(SELECT 1 FROM inventory_movements live JOIN asset_pending s ON s.entity='inventory_movements' AND s.payload->>'item_id'=live.item_id WHERE live.legacy_id IS NULL) THEN RAISE EXCEPTION 'Barang telah memiliki mutasi Portal. Rekonsiliasi diperlukan.'; END IF; END $$;",
    "INSERT INTO asset_import_batches(source_hash,approved_by,cutoff_month,totals) SELECT '"+sourceHash+"',meta->>'approved_by',meta->>'cutoff_month',meta->'totals' FROM (SELECT "+asJsonSql({approved_by:manifest.approved_by,cutoff_month:manifest.cutoff_month,totals})+" meta) m ON CONFLICT DO NOTHING;");
  for(const [entity,fields] of Object.entries(columns)){
    const attrs=fields.split(' ');
    if(entity!=='asset_depreciation_legacy')attrs.push('created_at','updated_at','row_version');
    sql.push("INSERT INTO "+entity+" ("+attrs.join(',')+") SELECT "+attrs.map(a=>'r.'+a).join(',')+" FROM asset_pending s CROSS JOIN LATERAL jsonb_populate_record(NULL::"+entity+",jsonb_build_object('created_at',now()::text,'updated_at',now()::text,'row_version',1)||s.payload) r WHERE s.entity='"+entity+"';");
  }
  sql.push("UPDATE inventory_items i SET balance=m.balance_after,row_version=i.row_version+1,updated_at=now()::text FROM (SELECT DISTINCT ON (item_id) item_id,balance_after FROM inventory_movements WHERE item_id IN (SELECT payload->>'item_id' FROM asset_pending WHERE entity='inventory_movements') ORDER BY item_id,sequence_no DESC) m WHERE i.id=m.item_id AND i.balance<>m.balance_after;");
  for(const [series,n] of counters){
    const [prefix,cat,sub]=series.split('.');
    sql.push("INSERT INTO asset_code_counters(prefix,category_code,subcategory_code,last_number) VALUES('"+prefix+"','"+cat+"','"+sub+"',"+n+") ON CONFLICT(prefix,category_code,subcategory_code) DO UPDATE SET last_number=greatest(asset_code_counters.last_number,excluded.last_number);");
  }
  if(manifest.mode==='cutover'){
    // A preview can be inspected before cutover. Require the final database values to
    // agree with the freshly reconciled source, even for rows skipped as already imported.
    for(const entity of importEntities){
      const key=entity==='asset_depreciation_legacy'?'legacy_id':'id';
      const payload="(s.payload - 'created_at' - 'updated_at'"+(entity==='inventory_items'?" - 'balance'":"")+")";
      sql.push("DO $$ BEGIN IF EXISTS(SELECT 1 FROM asset_stage s LEFT JOIN "+entity+" d ON d."+key+"=s.source_key WHERE s.entity='"+entity+"' AND (d."+key+" IS NULL OR NOT to_jsonb(d) @> "+payload+")) THEN RAISE EXCEPTION 'Rekonsiliasi database berbeda untuk "+entity+".'; END IF; END $$;");
    }
    sql.push("DO $$ BEGIN IF EXISTS(SELECT 1 FROM inventory_items i JOIN asset_stage s ON s.entity='inventory_items' AND s.source_key=i.id LEFT JOIN (SELECT payload->>'item_id' item_id,sum((payload->>'delta')::bigint) expected FROM asset_stage WHERE entity='inventory_movements' GROUP BY payload->>'item_id') m ON m.item_id=i.id WHERE i.balance<>coalesce(m.expected,0)) THEN RAISE EXCEPTION 'Rekonsiliasi saldo barang di database berbeda.'; END IF; END $$;");
  }
  sql.push("INSERT INTO asset_import_rows(entity,source_key,payload_hash,source_hash) SELECT entity,source_key,payload_hash,'"+sourceHash+"' FROM asset_pending;","COMMIT;");
  return {sourceHash,totals,sql:sql.join('\n')+'\n'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [dir,flag,path]=process.argv.slice(2);
  if(!dir||(flag&&!(flag==='--sql'&&path)))throw Error('node scripts/import-assets-legacy.mjs <folder-paket> [--sql <berkas-baru.sql>]');
  const {sql,sourceHash,totals}=prepareImport(resolve(dir));
  if(path)writeFileSync(resolve(path),sql,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({sourceHash,totals},null,2));
}
