import { createHash } from 'node:crypto';
import { all, one, insert, update, run, tx, get, audit, assert, text, integer, enumValue, date, today, now } from './db.mjs';
import { can } from './auth.mjs';
import { claimFile } from './files.mjs';

const owners = ['REGULER', 'PEMDA'];
const conditions = ['Baik', 'Rusak Ringan', 'Rusak Berat'];
// Selalu ditinjau satu per satu karena mengeluarkan aset dari register.
const soloKinds = ['Hilang','Penghapusan'];
const eventKinds = ['Pengecekan','Penyerahan','Pengembalian','Perbaikan','Selesai Perbaikan','Penghapusan','Hilang'];
const assetFrom = ` FROM assets a
 JOIN asset_categories c ON c.id=a.category_id JOIN asset_subcategories s ON s.id=a.subcategory_id
 LEFT JOIN asset_locations l ON l.id=a.location_id LEFT JOIN employees e ON e.id=a.employee_id LEFT JOIN org_units u ON u.id=a.org_unit_id`;
// Waktu input asli. Portal dan platform lama menulis waktu ISO ("…T…Z"). Baris impor yang tidak membawa
// waktu input dari platform lama memakai waktu impor (teks PostgreSQL tanpa "T"), jadi waktunya tidak tercatat.
const assetInputAt = `CASE WHEN a.legacy_id IS NOT NULL AND a.created_at NOT LIKE '____-__-__T%' THEN NULL ELSE a.created_at END`;
// Kehilangan sementara ditandai dari riwayat yang menunggu persetujuan, bukan mengubah
// kondisi fisik/status atau nilai buku aset sebelum keputusan Pengelola.
const pendingLoss = "EXISTS (SELECT 1 FROM asset_events loss WHERE loss.asset_id=a.id AND loss.kind='Hilang' AND loss.decision='PENDING')";
const missingAsset = `(a.status='Hilang' OR ${pendingLoss})`;
const assetFields = `a.id,a.ownership,a.code,a.barcode,a.name,a.category_id,c.name category_name,a.subcategory_id,s.name subcategory_name,
 a.acquired_on,a.life_months,a.source,a.location_id,coalesce(l.name,a.legacy_location) location_name,
 a.org_unit_id,coalesce(u.name,a.legacy_unit) unit_name,a.employee_id,coalesce(e.full_name,a.legacy_employee) employee_name,
 e.ended_on employee_ended_on,a.status,a.condition,a.last_checked_on,a.retired_on,a.notes,a.created_at,${assetInputAt} input_at,a.row_version,
 (SELECT count(*) FROM asset_events h WHERE h.asset_id=a.id) histories_count,
 CASE WHEN ${pendingLoss} THEN 1 ELSE 0 END pending_loss,
 CASE WHEN EXISTS (SELECT 1 FROM asset_events pending WHERE pending.asset_id=a.id AND pending.decision='PENDING') THEN 1 ELSE 0 END pending_change`;
const masterTables = Object.freeze({categories:'asset_categories', subcategories:'asset_subcategories', locations:'asset_locations'});
const pageSettings = q => ({
 page:integer(q.get('page') || 1,'Halaman',1,1000000),
 page_size:integer(q.get('page_size') || 25,'Jumlah per halaman',1,200)
});
const optionalText = (v, label, max) => v == null || v === '' ? null : text(v,label,max);
const shiftedDay = (day, days) => new Date(Date.parse(day) + days*86400000).toISOString().slice(0,10);
function inspectionCutoff() {
 const anniversary=new Date(today()+'T00:00:00Z');
 anniversary.setUTCFullYear(anniversary.getUTCFullYear()-1);
 return anniversary.toISOString().slice(0,10);
}

function requireAsset(db,user,permission) {
 assert(can(db,user,permission),'Anda tidak memiliki izin untuk tindakan ini.',403);
}
function assetActiveReference(db,table,id,label) {
 if (!id) return null;
 const row = get(db,table,text(id,label,100));
 assert(row.is_active !== 0 && (!row.ended_on || row.ended_on > today()), label+' sudah tidak aktif.');
 return row.id;
}
const holderKey = name => String(name ?? '').trim().replace(/\s+/g,' ').toLowerCase();
// Nama Pengguna diketik bebas seperti platform lama. Bila sama dengan nama satu pegawai aktif, aset ditautkan ke pegawai itu.
function assetHolder(db,b) {
 if (b.employee_id) {
  const id = assetActiveReference(db,'employees',b.employee_id,'Pengguna');
  return {employee_id:id,legacy_employee:null,name:get(db,'employees',id).full_name};
 }
 const typed = optionalText(typeof b.holder_name==='string' ? b.holder_name.trim().replace(/\s+/g,' ') : b.holder_name,'Nama pengguna',200);
 if (!typed || /^-+$/.test(typed)) return {employee_id:null,legacy_employee:null,name:''};
 // Nama pegawai dinormalkan dengan aturan yang sama (spasi ganda, spasi di tepi, huruf besar/kecil) sebelum dibandingkan.
 const key = holderKey(typed);
 const active = all(db,'SELECT id,full_name FROM employees WHERE is_active=1 AND (ended_on IS NULL OR ended_on>?)',today());
 const found = active.filter(e => holderKey(e.full_name)===key);
 return found.length===1 ? {employee_id:found[0].id,legacy_employee:null,name:found[0].full_name} : {employee_id:null,legacy_employee:typed,name:typed};
}
function holderName(db,a) {
 return a.employee_id ? (one(db,'SELECT full_name FROM employees WHERE id=?',a.employee_id)?.full_name ?? '') : (a.legacy_employee ?? '');
}
const transferNote = (from,to) => 'Pengguna: '+(from || '—')+' → '+(to || '—');
const locationNote = (from,to) => 'Lokasi: '+(from || '—')+' → '+(to || '—');
// Lokasi selalu merujuk daftar baku (asset_locations). Nama yang diketik dicocokkan tanpa memperhatikan huruf besar/kecil
// dan spasi ganda; nama yang belum ada hanya bisa ditambahkan pemegang izin kelola, supaya daftarnya tidak kembali beragam.
// Hasil undefined berarti isian lokasi tidak dikirim, id null berarti dikosongkan.
function assetLocationInput(db,user,b,label='Lokasi') {
 if (b.location_id) {
  const id = assetActiveReference(db,'asset_locations',b.location_id,label);
  return {id,name:get(db,'asset_locations',id).name};
 }
 const typed = optionalText(typeof b.location_name==='string' ? b.location_name.trim().replace(/\s+/g,' ') : b.location_name,label,180);
 if (!typed) return b.location_id===undefined && b.location_name===undefined ? undefined : {id:null,name:''};
 return assetLocationNamed(db,user,typed,label);
}
function assetLocationFind(db,name) {
 return all(db,'SELECT id,name FROM asset_locations ORDER BY name').find(row => holderKey(row.name)===holderKey(name));
}
function assetLocationNamed(db,user,name,label='Lokasi') {
 const found = assetLocationFind(db,name);
 if (found) return {id:found.id,name:found.name};
 assert(can(db,user,'assets.registry.manage'),label+' "'+name+'" belum ada di daftar. Pilih dari daftar atau minta Pengelola Aset menambahkannya.');
 const row = insert(db,'asset_locations',{name,org_unit_id:null});
 audit(db,user,'CREATE','asset_locations',row.id,{name});
 return {id:row.id,name:row.name};
}
function locationName(db,a) {
 return a.location_id ? (one(db,'SELECT name FROM asset_locations WHERE id=?',a.location_id)?.name ?? '') : (a.legacy_location ?? '');
}
const joinNotes = (...parts) => parts.filter(Boolean).join(' · ') || null;
function assetMasters(db,owner) {
 const where = owner ? ' WHERE ownership=?' : '', args = owner ? [enumValue(owner,owners,'Kepemilikan')] : [];
 return {
  categories:all(db,'SELECT * FROM asset_categories'+where+' ORDER BY code',...args),
  subcategories:all(db,'SELECT * FROM asset_subcategories'+where+' ORDER BY category_id,code',...args),
  locations:all(db,'SELECT * FROM asset_locations ORDER BY name'),
  units:all(db,'SELECT id,name FROM org_units WHERE is_active=1 ORDER BY name'),
  employees:all(db,'SELECT id,full_name AS name FROM employees WHERE is_active=1 AND (ended_on IS NULL OR ended_on>?) ORDER BY full_name',today())
 };
}
function assetSaveMaster(db,user,resource,id,b) {
 const table = masterTables[resource], old = id ? get(db,table,id) : {};
 const fields = {name:text(b.name ?? old.name,'Nama',180)};
 if (resource === 'locations') {
  fields.name = fields.name.replace(/\s+/g,' ');
  const same = assetLocationFind(db,fields.name);
  assert(!same || same.id===id,'Lokasi "'+(same?.name ?? '')+'" sudah ada di daftar.',409);
  fields.org_unit_id = assetActiveReference(db,'org_units', b.org_unit_id === undefined ? old.org_unit_id : b.org_unit_id,'Bidang');
 } else {
  fields.ownership = enumValue(b.ownership ?? old.ownership ?? 'REGULER',owners,'Kepemilikan');
  fields.code = text(b.code ?? old.code,'Kode',2);
  assert(/^\d{2}$/.test(fields.code),'Kode harus dua digit.');
  if (resource === 'categories') fields.life_months = integer(b.life_months ?? old.life_months ?? 48,'Umur ekonomis (bulan)',1,1200);
  else {
   const parent = get(db,'asset_categories',text(b.category_id ?? old.category_id,'Kategori',100));
   assert(parent.ownership===fields.ownership,'Kepemilikan kategori tidak sesuai.');
   fields.category_id = parent.id;
  }
  if (id) assert(fields.code===old.code && fields.ownership===old.ownership && fields.category_id===old.category_id,'Kode, kepemilikan, dan kelompok induk sudah ditetapkan.');
 }
 const result = id ? update(db,table,id,b.row_version,fields) : insert(db,table,fields);
 audit(db,user,id?'UPDATE':'CREATE',table,result.id);
 return {item:result};
}
// Penulisan lokasi dari platform lama (legacy_location) dirapikan Pengelola ke daftar baku. Teks aslinya tetap disimpan
// sampai lokasi aset itu dikonfirmasi lewat pengecekan atau diubah, sehingga hubungan yang keliru masih bisa diperbaiki.
function assetLocationTexts(db,q) {
 const linked=enumValue(q.get('status') || 'OPEN',['OPEN','LINKED'],'Status')==='LINKED';
 const rows=all(db,`SELECT a.legacy_location AS text,a.location_id,l.name AS location_name,count(*) AS total,
  count(CASE WHEN a.ownership='PEMDA' THEN 1 END) AS pemda FROM assets a LEFT JOIN asset_locations l ON l.id=a.location_id
  WHERE a.voided_at IS NULL AND trim(coalesce(a.legacy_location,''))<>'' AND a.location_id IS `+(linked?'NOT NULL':'NULL')+`
  GROUP BY a.legacy_location,a.location_id,l.name ORDER BY a.legacy_location,l.name`);
 const totals=one(db,`SELECT count(*) AS assets,count(a.location_id) AS linked,
  count(CASE WHEN a.location_id IS NULL AND trim(coalesce(a.legacy_location,''))='' THEN 1 END) AS blank FROM assets a WHERE a.voided_at IS NULL`);
 const count=row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,Number(value)]));
 return {rows:rows.map(row=>({...row,total:Number(row.total),pemda:Number(row.pemda)})),totals:count(totals)};
}
function assetLinkLocations(db,user,b) {
 const links=b.links;
 assert(Array.isArray(links) && links.length && links.length<=300,'Pilih 1 sampai 300 lokasi.');
 // Daftar lokasi dibaca sekali; satu kiriman bisa memuat ratusan penulisan.
 const known=new Map(all(db,'SELECT id,name FROM asset_locations').map(row=>[holderKey(row.name),row])), done=[];
 const ids=new Set([...known.values()].map(row=>row.id));
 let assets=0,created=0;
 for (const link of links) {
  const texts=link?.texts;
  assert(Array.isArray(texts) && texts.length && texts.length<=100 && texts.every(v=>typeof v==='string' && v.trim() && v.length<=2000),'Penulisan lama tidak valid.');
  let target=link.location_id;
  if (target) assert(ids.has(target),'Lokasi tidak ditemukan. Muat ulang halaman.',409);
  else {
   assert(typeof link.name==='string' && link.name.trim(),'Isi lokasi baku untuk "'+texts[0]+'".');
   const name=text(link.name,'Lokasi',180).replace(/\s+/g,' ');
   let row=known.get(holderKey(name));
   if (!row) {
    row=insert(db,'asset_locations',{name,org_unit_id:null});
    audit(db,user,'CREATE','asset_locations',row.id,{name});
    known.set(holderKey(name),row); created++;
   }
   target=row.id;
  }
  // Hanya aset yang keadaannya masih sama dengan yang dilihat Pengelola yang diubah.
  const previous=link.from_location_id ? text(link.from_location_id,'Lokasi sebelumnya',100) : null;
  const selection=' FROM assets WHERE voided_at IS NULL AND location_id '+(previous?'=?':'IS NULL')+
   ' AND legacy_location IN ('+texts.map(()=>'?').join(',')+')';
  const selectionArgs=[...(previous?[previous]:[]),...texts];
  assert(!one(db,"SELECT id"+selection+" AND EXISTS (SELECT 1 FROM asset_events h WHERE h.asset_id=assets.id AND h.decision='PENDING') LIMIT 1",...selectionArgs),
   'Ada aset menunggu persetujuan pada lokasi ini. Selesaikan usulan terlebih dahulu.',409);
  const result=run(db,'UPDATE assets SET location_id=?,updated_at=?,row_version=row_version+1 WHERE voided_at IS NULL AND location_id '+(previous?'=?':'IS NULL')+
   ' AND legacy_location IN ('+texts.map(()=>'?').join(',')+')',target,now(),...(previous?[previous]:[]),...texts);
  const changed=Number(result.changes);
  assert(changed>0,'Penulisan "'+texts[0]+'" sudah dihubungkan. Muat ulang halaman.',409);
  assets+=changed;
  done.push({location_id:target,texts,assets:changed,...(previous?{from_location_id:previous}:{})});
 }
 audit(db,user,'LINK','asset_locations','legacy',{links:done});
 return {assets,created};
}
function assetColumns(db,user) {
 return assetFields + (can(db,user,'assets.registry.values') ? ',a.acquisition_cost' : '');
}
function assetDetail(db,user,id) {
 const asset = one(db,'SELECT '+assetColumns(db,user)+assetFrom+' WHERE a.id=? AND a.voided_at IS NULL',id);
 assert(asset,'Aset tidak ditemukan.',404);
 return {asset};
}

export function assetScanToken(raw) {
 const input = text(raw,'Isi kode QR',2048);
 const code = /^(?:BP|MO)\.\d{2}\.\d{2}\.\d{2}[.-]\d{4}\.\d{3,}$|^PEMDA\.\d{2}\.\d{2}\.\d{3,}$/i;
 if (!/^https?:\/\//i.test(input)) return {code:input};
 let link;
 try { link = new URL(input); } catch { assert(false,'Alamat pada label tidak valid.'); }
 let parts;
 try { parts = link.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { assert(false,'Alamat pada label tidak valid.'); }
 const tail = parts.at(-1);
 const candidates = [link.searchParams.get('code'), link.searchParams.get('asset_code'), link.searchParams.get('barcode'),...parts].filter(v=>v && code.test(v));
 if (candidates.length) {
  assert(new Set(candidates).size===1,'Alamat memuat lebih dari satu kode aset.');
  return {code:candidates[0]};
 }
 const ids = [link.searchParams.get('id'),link.searchParams.get('asset_id'),tail].filter(v=>v && /^(?:\d+|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.test(v));
 assert(ids.length && new Set(ids).size===1,'Alamat label tidak memuat kode atau ID aset yang dapat dikenali.');
 return {legacy_id:ids[0]};
}
function assetScan(db,user,q) {
 const token = assetScanToken(q.get('code')), where = [token.code ? 'a.code=?' : 'a.legacy_id=?','a.voided_at IS NULL'];
 const args = [token.code ?? token.legacy_id];
 if (q.get('ownership')) { where.push('a.ownership=?'); args.push(enumValue(q.get('ownership'),owners,'Kepemilikan')); }
 const rows = all(db,'SELECT '+assetColumns(db,user)+assetFrom+' WHERE '+where.join(' AND ')+' LIMIT 2',...args);
 assert(rows.length,'Aset tidak ditemukan.',404);
 assert(rows.length===1,'Pilih kelompok Asset atau Aset Pemda untuk memindai ID ini.',409);
 return {asset:rows[0]};
}

function assetRegister(db,user,q) {
 const {page,page_size} = pageSettings(q);
 const where = ['a.voided_at IS NULL'], args = [];
 if (q.get('damaged')==='1') where.push("a.condition<>'Baik' AND a.retired_on IS NULL");
 if (q.get('overdue')==='1') {
  where.push('coalesce(a.last_checked_on,a.acquired_on)<=? AND a.retired_on IS NULL');
  args.push(inspectionCutoff());
 }
 if (q.get('return_due')==='1') {
  where.push('EXISTS (SELECT 1 FROM employees holder WHERE holder.id=a.employee_id AND holder.ended_on<=?) AND a.retired_on IS NULL');
  args.push(today());
 }
 for (const key of ['ownership','category_id','subcategory_id','status','condition','location_id','org_unit_id']) {
  if (q.get(key)) { where.push('a.'+key+'=?'); args.push(text(q.get(key),'Filter',100)); }
 }
 // Filter hasil inventarisasi berbeda dari filter kondisi fisik lama yang masih didukung.
 if(q.get('inspection_result')){
  const result=enumValue(q.get('inspection_result'),[...conditions,'Hilang'],'Hasil inventarisasi');
  if(result==='Hilang') where.push(missingAsset);
  else {where.push('NOT '+missingAsset,'a.condition=?');args.push(result);}
 }
 if (q.get('q')) {
  const term = '%'+text(q.get('q'),'Pencarian',150).toLowerCase().replace(/[!%_]/g,v=>'!'+v)+'%';
  where.push("(lower(a.code) LIKE ? ESCAPE '!' OR lower(a.name) LIKE ? ESCAPE '!')"); args.push(term,term);
 }
 const filter = ' WHERE '+where.join(' AND '), exporting = q.get('export')==='1';
 // "Terakhir diinput" memakai waktu pencatatan: waktu input di platform lama untuk data impor, waktu simpan Portal untuk aset baru.
 // Aset impor tanpa waktu input asli ditaruh paling akhir, bukan dianggap terbaru karena waktu impornya.
 const order = q.get('sort') && enumValue(q.get('sort'),['latest'],'Urutan')==='latest' ? `(${assetInputAt}) IS NULL,${assetInputAt} DESC,a.code DESC,a.id DESC` : 'a.code,a.id';
 if (exporting) requireAsset(db,user,'assets.reports.export');
 const total = Number(one(db,'SELECT count(*) AS n FROM assets a'+filter,...args).n);
 const rows = all(db,'SELECT '+assetColumns(db,user)+assetFrom+filter+' ORDER BY '+order+(exporting?'':' LIMIT ? OFFSET ?'),
  ...args,...(exporting?[]:[page_size,(page-1)*page_size]));
 if (exporting) audit(db,user,'EXPORT','assets','register',{row_count:rows.length});
 return {rows,total,page:exporting?1:page,page_size:exporting?rows.length:page_size};
}
function assetMetadata(db,user,b,old) {
 const creating = !old, ownership = old?.ownership ?? enumValue(b.ownership ?? 'REGULER',owners,'Kepemilikan');
 assert(!creating || ownership==='REGULER','Aset Pemda hanya ditambahkan melalui impor.');
 const sub = get(db,'asset_subcategories', text(b.subcategory_id ?? old?.subcategory_id,'Subkategori',100));
 const cat = get(db,'asset_categories',sub.category_id);
 assert(cat.ownership===ownership && (!b.category_id || b.category_id===cat.id),'Kategori dan subkategori tidak cocok.');
 const fields = {
  ownership,subcategory_id:sub.id,category_id:cat.id,name:text(b.name ?? old?.name,'Nama aset',200),
  acquired_on:date(b.acquired_on ?? old?.acquired_on,'Tanggal perolehan'),
  life_months:integer(b.life_months ?? old?.life_months ?? cat.life_months,'Umur ekonomis (bulan)',1,1200),
  source:optionalText(b.source===undefined?old?.source:b.source,'Sumber',250),
  notes:optionalText(b.notes===undefined?old?.notes:b.notes,'Catatan',2000)
 };
 assert(fields.acquired_on<=today(),'Tanggal perolehan belum terjadi.');
 if (creating || b.acquisition_cost!==undefined) {
  if (b.acquisition_cost!==undefined) requireAsset(db,user,'assets.registry.values');
  fields.acquisition_cost=integer(b.acquisition_cost ?? 0,'Harga perolehan',0,Number.MAX_SAFE_INTEGER);
 }
 if (creating) {
  fields.status = enumValue(b.status || 'Tersedia',['Tersedia','Digunakan'],'Status awal');
  fields.condition = enumValue(b.condition || 'Baik',conditions,'Kondisi');
  const holder = assetHolder(db,b);
  fields.employee_id = holder.employee_id; fields.legacy_employee = holder.legacy_employee;
  assert((fields.status==='Digunakan')===Boolean(holder.name),'Isi Nama Pengguna untuk aset Digunakan. Aset Tersedia harus tanpa pengguna.');
  fields.location_id = assetLocationInput(db,user,b)?.id ?? null;
  fields.org_unit_id = assetActiveReference(db,'org_units',b.org_unit_id,'Bidang');
 } else {
  // Condition and status have an auditable lifecycle. Nama Pengguna dan Lokasi diubah di assetEdit dengan riwayat otomatis.
  for (const key of ['status','condition']) {
   assert(b[key]===undefined || (b[key] || null)===(old[key] || null),'Gunakan Tambah Riwayat untuk mengubah status atau kondisi.');
  }
  if (b.org_unit_id!==undefined) fields.org_unit_id=assetActiveReference(db,'org_units',b.org_unit_id,'Bidang');
 }
 return {fields,cat,sub};
}
function assetCreate(db,user,b) {
 const quantity=integer(b.quantity ?? 1,'Jumlah unit',1,100);
 const operationId=text(b.operation_id,'ID penyimpanan',100);
 const hash = createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(b).sort(([a],[c])=>a.localeCompare(c))))).digest('hex');
 let batch=one(db,'SELECT id,payload_hash FROM asset_creation_batches WHERE user_id=? AND operation_id=?',user.id,operationId);
 if (batch) assert(batch.payload_hash===hash,'ID penyimpanan telah digunakan untuk data lain.',409);
 else {
  const {fields,cat,sub}=assetMetadata(db,user,b,null);
  batch=insert(db,'asset_creation_batches',{user_id:user.id,operation_id:operationId,payload_hash:hash});
  run(db,`INSERT INTO asset_code_counters(prefix,category_code,subcategory_code,last_number) VALUES('BP',?,?,?)
    ON CONFLICT(prefix,category_code,subcategory_code) DO UPDATE SET last_number=asset_code_counters.last_number+excluded.last_number`,cat.code,sub.code,quantity);
  const last=one(db,"SELECT last_number FROM asset_code_counters WHERE prefix='BP' AND category_code=? AND subcategory_code=?",cat.code,sub.code).last_number;
  for(let sequence=last-quantity+1;sequence<=last;sequence++) {
   const code=['BP',cat.code,sub.code,fields.acquired_on.slice(5,7),fields.acquired_on.slice(0,4),String(sequence).padStart(3,'0')].join('.');
   const row=insert(db,'assets',{...fields,creation_batch_id:batch.id,code,barcode:code});
   audit(db,user,'CREATE','assets',row.id,{code});
  }
 }
 return {rows:all(db,'SELECT '+assetColumns(db,user)+assetFrom+' WHERE a.creation_batch_id=? ORDER BY a.code',batch.id)};
}
function assetEdit(db,user,id,b,voiding) {
 const old=get(db,'assets',id);
 assert(!old.voided_at,'Aset telah dibatalkan.',409);
 if (voiding) {
  assertNoPending(db,id);
  // Pengajuan yang ditolak tidak pernah berlaku, jadi tidak menghalangi pembatalan aset yang salah input.
  assert(!one(db,"SELECT id FROM asset_events WHERE asset_id=? AND decision<>'REJECTED' LIMIT 1",id),'Aset yang memiliki riwayat harus melalui usulan penghapusan.',409);
  const reason=text(b.reason,'Alasan pembatalan',1000);
  update(db,'assets',id,b.row_version,{voided_at:now(),void_reason:reason});
  audit(db,user,'VOID','assets',id,{},reason);
  return {ok:true};
 }
 assertNoPending(db,id);
 assert(!old.retired_on && !['Hilang','Dihapuskan'].includes(old.status),'Aset sudah keluar dari register.',409);
 const pending=!can(db,user,'assets.registry.manage');
 if(pending) assert(b.acquisition_cost===undefined,'Harga perolehan hanya dapat diubah Pengelola Aset.',403);
 const {fields}=assetMetadata(db,user,b,old);
 const first=one(db,'SELECT min(event_date) AS first_date FROM asset_events WHERE asset_id=?',id);
 assert(!first?.first_date || fields.acquired_on<=first.first_date,'Tanggal perolehan melampaui riwayat pertama.');
 assert(old.row_version===b.row_version,'Data sudah berubah. Muat ulang sebelum menyimpan.',409);
 const deferred=pending?[]:null;
 const extra={...assetLocationChange(db,user,old,b,deferred),...assetHolderChange(db,user,old,b,'Diubah lewat Edit Data Aset',deferred)};
 const changes={...fields,...extra};
 if(pending){
  const summary=assetChangeSummary(db,old,changes);
  if(!summary)return {...assetDetail(db,user,id),pending:false};
  const event=insert(db,'asset_events',{asset_id:id,kind:'Edit Data Aset',event_date:today(),notes:'Usulan pembaruan data aset',
   from_location_id:old.location_id,location_id:changes.location_id??null,from_employee_id:old.employee_id,employee_id:changes.employee_id??null,decision:'PENDING',recorded_by:user.id});
  saveAssetProposal(db,user,old,event,changes,deferred,summary);
  return {...assetDetail(db,user,id),event,pending:true};
 }
 update(db,'assets',id,b.row_version,changes);
 audit(db,user,'UPDATE','assets',id,{fields:[...Object.keys(fields),...Object.keys(extra)]});
 return assetDetail(db,user,id);
}
function assertNoPending(db,id) {
 assert(!one(db,"SELECT id FROM asset_events WHERE asset_id=? AND decision='PENDING'",id),'Selesaikan persetujuan yang terbuka untuk aset ini.',409);
}

// Perubahan Lokasi lewat Edit Data Aset tercatat sebagai Pindah Lokasi hari ini. Teks lokasi platform lama yang sama
// dengan nama di daftar baku hanya ditautkan, tanpa riwayat, karena barangnya tidak berpindah.
function assetLocationChange(db,user,a,b,deferred=null) {
 const next=assetLocationInput(db,user,b);
 if (!next || (next.id===a.location_id && (next.id || !a.legacy_location))) return {};
 const from=locationName(db,a), changes={location_id:next.id,legacy_location:null};
 if (holderKey(from)===holderKey(next.name)) return changes;
 assertNoPending(db,a.id);
 assert(!a.retired_on && !['Hilang','Dihapuskan'].includes(a.status),'Aset sudah keluar dari register.',409);
 const h={asset_id:a.id,kind:'Pindah Lokasi',event_date:today(),backdate_reason:null,
  notes:joinNotes('Diubah lewat Edit Data Aset',locationNote(from,next.name)),condition:null,
  from_location_id:a.location_id,from_employee_id:a.employee_id,location_id:next.id,employee_id:null,decision:'APPROVED',recorded_by:user.id};
 recordAssetHistory(db,user,h,deferred);
 return changes;
}
function assetHolderChange(db,user,a,b,source,deferred=null) {
 if (b.holder_name===undefined && b.employee_id===undefined) return {};
 const next=assetHolder(db,b);
 const changed=next.employee_id && a.employee_id ? next.employee_id!==a.employee_id : holderKey(next.name)!==holderKey(holderName(db,a));
 if (changed) return assetHolderEvent(db,user,a,next,source,deferred);
 return next.employee_id && !a.employee_id ? {employee_id:next.employee_id,legacy_employee:null} : {};
}

// Perubahan Nama Pengguna lewat Edit Data Aset atau Cek Cepat tercatat sebagai Penyerahan atau Pengembalian hari ini.
function assetHolderEvent(db,user,a,holder,source,deferred=null) {
 assertNoPending(db,a.id);
 const kind=holder.name?'Penyerahan':'Pengembalian';
 // Data lama bisa bernama pengguna tanpa status Digunakan. Mengosongkannya tetap dicatat sebagai Pengembalian, tetapi statusnya tidak diubah.
 const keepStatus=kind==='Pengembalian' && a.status!=='Digunakan';
 const h={asset_id:a.id,kind,event_date:today(),backdate_reason:null,
  notes:joinNotes(source,transferNote(holderName(db,a),holder.name),keepStatus&&'Status tetap '+a.status),
  condition:null,from_location_id:a.location_id,from_employee_id:a.employee_id,location_id:null,employee_id:holder.employee_id,
  decision:'APPROVED',recorded_by:user.id};
 const changes=assetEventChanges(a,h,holder,keepStatus);
 recordAssetHistory(db,user,h,deferred);
 return changes;
}
function recordAssetHistory(db,user,h,deferred=null) {
 if(deferred){deferred.push(h);return;}
 const event=insert(db,'asset_events',h);
 audit(db,user,'RECORD','asset_events',event.id,{asset_id:h.asset_id,kind:h.kind});
}
function assetChangeSummary(db,old,changes) {
 const next={...old,...changes},parts=[];
 const add=(label,from,to)=>{
  if(String(from??'')!==String(to??''))parts.push(label+': '+(from??'—')+' → '+(to??'—'));
 };
 for(const [key,label] of [['name','Nama'],['acquired_on','Tanggal perolehan'],['life_months','Umur ekonomis (bulan)'],['source','Sumber'],['notes','Catatan'],['status','Status'],['condition','Kondisi'],['last_checked_on','Terakhir dicek']])
  add(label,old[key],next[key]);
 if(old.subcategory_id!==next.subcategory_id){
  const previous=get(db,'asset_subcategories',old.subcategory_id),current=get(db,'asset_subcategories',next.subcategory_id);
  const previousCat=get(db,'asset_categories',previous.category_id),currentCat=get(db,'asset_categories',current.category_id);
  add('Subkategori',previousCat.code+'.'+previous.code+' '+previous.name,currentCat.code+'.'+current.code+' '+current.name);
 }
 if(old.org_unit_id!==next.org_unit_id){
  const from=old.org_unit_id?get(db,'org_units',old.org_unit_id).name:old.legacy_unit,to=next.org_unit_id?get(db,'org_units',next.org_unit_id).name:next.legacy_unit;
  add('Bidang',from,to);
  if(from===to)parts.push('Konfirmasi bidang: '+(to||'—'));
 }
 if(old.location_id!==next.location_id || old.legacy_location!==next.legacy_location){
  const from=locationName(db,old),to=locationName(db,next);
  add('Lokasi',from,to);
  if(from===to)parts.push('Konfirmasi lokasi baku: '+(to||'—'));
 }
 if(old.employee_id!==next.employee_id || old.legacy_employee!==next.legacy_employee){
  const from=holderName(db,old),to=holderName(db,next);
  add('Nama Pengguna',from,to);
  if(from===to)parts.push('Konfirmasi pengguna terdaftar: '+(to||'—'));
 }
 return parts.join('\n');
}
function saveAssetProposal(db,user,a,event,changes,history,summary){
 insert(db,'asset_event_proposals',{id:event.id,asset_version:a.row_version+1,
  changes_json:JSON.stringify(changes),history_json:JSON.stringify(history),summary:summary||'Konfirmasi '+event.kind});
 update(db,'assets',a.id,a.row_version,{});
 audit(db,user,'SUBMIT','asset_events',event.id,{asset_id:a.id,kind:event.kind},event.backdate_reason||'');

}
// Ruangan sebuah pengajuan: lokasi yang diusulkan, atau lokasi tercatat bila pengajuannya tidak memindahkan barang.
// Teks lama yang hanya berisi strip atau spasi berarti tanpa lokasi, sama seperti Nama Pengguna.
const blanks = ' \t\r\n\u00a0';
const roomLabel = column => `CASE WHEN trim(${column},'-${blanks}')='' THEN NULL ELSE trim(${column},'${blanks}') END`;
const eventRoom = `coalesce(${['room_target.name','room_now.name','a.legacy_location'].map(roomLabel).join(',')},'')`;
const eventRoomFrom = ' LEFT JOIN asset_locations room_target ON room_target.id=h.location_id LEFT JOIN asset_locations room_now ON room_now.id=a.location_id';
const soloFilter = "h.kind IN ('"+soloKinds.join("','")+"')";
function assetPendingRooms(db) {
 const rows=all(db,`SELECT ${eventRoom} AS room,count(*) AS total,count(CASE WHEN a.ownership='PEMDA' THEN 1 END) AS pemda,min(h.created_at) AS oldest
  FROM asset_events h JOIN assets a ON a.id=h.asset_id${eventRoomFrom}
  WHERE h.decision='PENDING' AND NOT ${soloFilter} GROUP BY ${eventRoom} ORDER BY ${eventRoom}`);
 return {rooms:rows.map(row=>({...row,total:Number(row.total),pemda:Number(row.pemda)}))};
}
function assetEventList(db,user,q) {
 const where = [], args=[];
 if(q.get('review'))where.push((enumValue(q.get('review'),['SOLO','ROOM'],'Peninjauan')==='SOLO'?'':'NOT ')+soloFilter);
 // Tanda "-" mewakili pengajuan yang asetnya belum punya lokasi. Nama ruangan dibandingkan apa adanya dengan hasil assetPendingRooms.
 const room=q.get('room');
 if(room){assert(room.length<=2000,'Ruangan tidak valid.');where.push(eventRoom+'=?');args.push(room==='-'?'':room);}
 for (const [param,column] of [['ownership','a.ownership'],['asset_id','h.asset_id'],['decision','h.decision']]) {
  if(q.get(param)){where.push(column+'=?'); args.push(text(q.get(param),'Filter',100));}
 }
 if(q.get('mine')==='1'){where.push('h.recorded_by=?');args.push(user.id);}
 const {page,page_size}=pageSettings(q);
 const from=' FROM asset_events h JOIN assets a ON a.id=h.asset_id LEFT JOIN asset_event_proposals proposal ON proposal.id=h.id LEFT JOIN users recorder ON recorder.id=h.recorded_by LEFT JOIN employees reporter ON reporter.id=recorder.employee_id LEFT JOIN users decider ON decider.id=h.decided_by LEFT JOIN employees reviewer ON reviewer.id=decider.employee_id'+eventRoomFrom+(where.length?' WHERE '+where.join(' AND '):'');
 const total=Number(one(db,'SELECT count(*) AS n'+from,...args).n);
 const rows=all(db,`SELECT h.id,h.asset_id,a.code asset_code,a.name asset_name,a.ownership,h.kind,h.event_date,h.notes,h.condition,
  h.from_location_id,h.location_id,h.from_employee_id,h.employee_id,h.decision,h.decision_reason,h.decided_at,h.backdate_reason,h.possible_duplicate,h.row_version,proposal.summary proposal_summary,
  coalesce(reporter.full_name,recorder.username) reporter_name,coalesce(reviewer.full_name,decider.username) reviewer_name`+
  from+' ORDER BY h.event_date DESC,h.created_at DESC,h.id DESC LIMIT ? OFFSET ?',...args,page_size,(page-1)*page_size);
 const files=rows.length?all(db,`SELECT x.event_id,f.id,f.original_name,f.size_bytes,f.mime_type FROM asset_event_files x JOIN files f ON x.file_id=f.id
  WHERE x.event_id IN (__IDS__) AND f.status='AVAILABLE' ORDER BY x.created_at,x.id`.replace('__IDS__',rows.map(()=>'?').join(',')),...rows.map(r=>r.id)):[];
 for (const row of rows) row.files=files.filter(f=>f.event_id===row.id);
 return {rows,total,page,page_size};
}
function assetEventChanges(a,h,holder,keepStatus=false) {
 assert(!a.voided_at && !a.retired_on && !['Hilang','Dihapuskan'].includes(a.status),'Aset sudah keluar dari register.',409);
 const changes={};
 if(h.condition) changes.condition=h.condition;
 if(h.location_id) {changes.location_id=h.location_id; changes.legacy_location=null;}
 if(h.kind==='Pengecekan') changes.last_checked_on=h.event_date;
 if(h.kind==='Penyerahan') {
  assert(['Tersedia','Digunakan'].includes(a.status),'Aset sedang dalam perbaikan.');
  assert(holder?.name,'Isi pengguna tujuan penyerahan.');
  Object.assign(changes,{status:'Digunakan',employee_id:holder.employee_id,legacy_employee:holder.legacy_employee});
 }
 if(h.kind==='Pengembalian') {
  // keepStatus hanya dari Edit Data Aset: pengguna data lama dikosongkan tanpa mengubah status bukan-Digunakan.
  assert(keepStatus || a.status==='Digunakan','Aset ini belum diserahkan.');
  Object.assign(changes,keepStatus?{employee_id:null,legacy_employee:null}:{status:'Tersedia',employee_id:null,legacy_employee:null});
 }
 if (h.kind==='Perbaikan' || h.kind==='Selesai Perbaikan') {
  const start=h.kind==='Perbaikan';
  assert(start?a.status!=='Perbaikan':a.status==='Perbaikan',start?'Aset sudah dalam perbaikan.':'Aset belum dalam perbaikan.');
  Object.assign(changes,{status:start?'Perbaikan':'Tersedia',employee_id:null,legacy_employee:null});
 }
 if(h.kind==='Penghapusan' || h.kind==='Hilang') {
  Object.assign(changes,{status:h.kind==='Hilang'?'Hilang':'Dihapuskan',retired_on:h.event_date,employee_id:null,legacy_employee:null});
 }
 return changes;
}
function assetRecordEvent(db,user,b) {
 const a=get(db,'assets',text(b.asset_id,'Aset',100)), kind=enumValue(b.kind,eventKinds,'Jenis riwayat');
 assert(a.row_version===b.row_version,'Data aset sudah berubah. Muat ulang aset.',409);
 const day=date(b.event_date,'Tanggal kejadian'), current=today();
 assert(day<=current && day>=shiftedDay(current,-30) && day>=a.acquired_on,'Tanggal kejadian harus sejak perolehan dan dalam 30 hari terakhir.');
 const backdate_reason=day<current?text(b.backdate_reason,'Alasan tanggal mundur',500):null;
 const latest=one(db,"SELECT max(event_date) last_date FROM asset_events WHERE asset_id=? AND decision='APPROVED'",a.id);
 assert(!latest?.last_date || latest.last_date<=day,'Tanggal mendahului riwayat terakhir. Periksa kembali riwayat aset.');
 assertNoPending(db,a.id);
 const files=b.file_ids ?? [];
 assert(Array.isArray(files) && files.length<=8 && files.every(id=>typeof id==='string') && new Set(files).size===files.length,'Daftar lampiran tidak valid.');
 assert(kind!=='Penghapusan' || files.length,'Berita acara wajib dilampirkan untuk penghapusan.');
 const official=can(db,user,'assets.registry.manage');
 const holder=kind==='Penyerahan'?assetHolder(db,b):kind==='Pengembalian'?{employee_id:null,legacy_employee:null,name:''}:null;
 // Cek Cepat mengirim Nama Pengguna bersama Pengecekan hari ini; perubahannya menjadi riwayat Penyerahan atau Pengembalian tersendiri.
 const checking=kind==='Pengecekan' && (b.holder_name!==undefined || b.employee_id!==undefined);
 assert(!checking || day===current,'Nama Pengguna hanya bisa diubah pada pengecekan hari ini.');
 // Lokasi kosong berarti barang tidak berpindah.
 const location=kind==='Hilang'?undefined:assetLocationInput(db,user,b,'Lokasi tujuan'), from=locationName(db,a);
 const moved=location?.id && holderKey(location.name)!==holderKey(from);
 const h={asset_id:a.id,kind,event_date:day,backdate_reason,
  notes:joinNotes(optionalText(b.notes,'Catatan',2000),holder&&transferNote(holderName(db,a),holder.name),moved&&locationNote(from,location.name)),
  condition:kind!=='Hilang'&&b.condition?enumValue(b.condition,conditions,'Kondisi'):null,
  from_location_id:a.location_id,from_employee_id:a.employee_id,
  location_id:location?.id ?? null,
  employee_id:holder?.employee_id ?? null,
  recorded_by:user.id};
 assert(kind!=='Pengecekan'||h.condition,'Pilih kondisi hasil pengecekan.');
 const changes=assetEventChanges(a,h,holder);
 const deferred=official?null:[];
 const holderChanges=checking?assetHolderChange(db,user,a,b,'Diubah lewat Cek Cepat',deferred):{};
 const combined={...changes,...holderChanges};
 // Pengecekan petugas hari ini yang sama dengan catatan resmi langsung tersimpan: hanya tanggal ceknya yang bertambah.
 const confirms=kind==='Pengecekan' && day===current && h.condition===a.condition && !moved && !deferred?.length;
 const pending=soloKinds.includes(kind) || (!official && !confirms);
 h.decision=pending?'PENDING':'APPROVED';
 const event=insert(db,'asset_events',h);
 for (const id of files) {
  const file=claimFile(db,user,id);
  db.storage?.claim(file.storage_key);
  insert(db,'asset_event_files',{event_id:event.id,file_id:id});
 }
 if(pending)saveAssetProposal(db,user,a,event,combined,deferred ?? [],assetChangeSummary(db,a,combined));
 else {
  update(db,'assets',a.id,b.row_version,combined);
  audit(db,user,'RECORD','asset_events',event.id,{asset_id:a.id,kind},backdate_reason||'');
 }
 return {event,asset:assetDetail(db,user,a.id).asset,pending};
}
// Memeriksa apakah usulan masih bisa disetujui, tanpa menulis apa pun, sehingga satu usulan yang bermasalah
// bisa dilewati saat menyetujui banyak pengajuan sekaligus.
function assetApprovalPlan(db,event,rowVersion) {
 assert(event.decision==='PENDING','Riwayat ini sudah diputuskan.',409);
 assert(event.row_version===rowVersion,'Pengajuan sudah berubah. Muat ulang halaman.',409);
 const a=get(db,'assets',event.asset_id), proposal=one(db,'SELECT * FROM asset_event_proposals WHERE id=?',event.id);
 if(proposal)assert(a.row_version===proposal.asset_version,'Aset berubah sejak usulan dibuat. Tolak dan ajukan ulang.',409);
 assert(!a.voided_at && !a.retired_on && !['Hilang','Dihapuskan'].includes(a.status),'Aset sudah keluar dari register.',409);
 const changes=proposal?JSON.parse(proposal.changes_json):assetEventChanges(a,event);
 // References must still be active at approval; otherwise reject and resubmit.
 if(changes.employee_id)assetActiveReference(db,'employees',changes.employee_id,'Pengguna');
 if(changes.location_id)assetActiveReference(db,'asset_locations',changes.location_id,'Lokasi');
 if(changes.org_unit_id)assetActiveReference(db,'org_units',changes.org_unit_id,'Bidang');
 if (changes.retired_on) {
  const month=changes.retired_on.slice(0,7);
  const closed=one(db,`SELECT p.month FROM asset_depreciation_periods p
   LEFT JOIN asset_depreciation_snapshots s ON s.month=p.month AND s.asset_id=?
   WHERE p.month>=? AND (p.month=? OR s.asset_id IS NOT NULL) LIMIT 1`,a.id,month,month);
  assert(!closed,'Tanggal keluar memengaruhi periode penyusutan yang telah ditutup.',409);
 }
 return {a,changes,history:proposal?JSON.parse(proposal.history_json):[]};
}
function assetSaveDecision(db,user,event,decision,reason) {
 const updated=update(db,'asset_events',event.id,event.row_version,{decision,decided_by:user.id,decided_at:now(),decision_reason:reason});
 audit(db,user,decision,'asset_events',event.id,{asset_id:event.asset_id,kind:event.kind},reason||'');
 return updated;
}
function assetApprove(db,user,event,plan,reason) {
 update(db,'assets',plan.a.id,plan.a.row_version,plan.changes);
 for(const h of plan.history)
  recordAssetHistory(db,user,{...h,decision:'APPROVED',decided_by:user.id,decided_at:now(),decision_reason:reason});
 return assetSaveDecision(db,user,event,'APPROVED',reason);
}
function assetDecide(db,user,id,b) {
 const event=get(db,'asset_events',id);
 assert(event.decision==='PENDING','Riwayat ini sudah diputuskan.',409);
 const decision=enumValue(b.decision,['APPROVED','REJECTED'],'Keputusan');
 if(decision==='APPROVED')
  return {event:assetApprove(db,user,event,assetApprovalPlan(db,event,b.row_version),optionalText(b.reason,'Catatan keputusan',1000))};
 assert(event.row_version===b.row_version,'Pengajuan sudah berubah. Muat ulang halaman.',409);
 return {event:assetSaveDecision(db,user,event,decision,text(b.reason,'Alasan penolakan',1000))};
}
// Persetujuan per ruangan. Pengajuan yang tidak bisa disetujui dilewati beserta alasannya; sisanya tetap tersimpan.
function assetApproveMany(db,user,b) {
 const items=b.events, skipped=[];
 assert(Array.isArray(items) && items.length && items.length<=50 && new Set(items.map(item=>item?.id)).size===items.length,'Centang 1 sampai 50 pengajuan.');
 let approved=0;
 for (const item of items) {
  const event=get(db,'asset_events',text(item?.id,'Pengajuan',100));
  assert(!soloKinds.includes(event.kind),'Barang hilang dan penghapusan ditinjau satu per satu.');
  let plan;
  try { plan=assetApprovalPlan(db,event,item.row_version); }
  catch(error) {
   if(!error.status || error.status>=500) throw error;
   skipped.push({id:event.id,asset_code:get(db,'assets',event.asset_id).code,reason:error.message});
   continue;
  }
  assetApprove(db,user,event,plan,null);
  approved++;
 }
 return {approved,skipped};
}
function assetOverview(db,ownership) {
 const args=[inspectionCutoff(),today()];
 if(ownership) args.push(enumValue(ownership,owners,'Kepemilikan'));
 return one(db,`SELECT count(*) AS total,count(CASE WHEN a.ownership='REGULER' THEN 1 END) AS regular,
  count(CASE WHEN a.ownership='PEMDA' THEN 1 END) AS pemda,count(CASE WHEN a.condition<>'Baik' AND a.retired_on IS NULL THEN 1 END) AS damaged,
  count(CASE WHEN coalesce(a.last_checked_on,a.acquired_on)<=? AND a.retired_on IS NULL THEN 1 END) AS overdue,
  count(CASE WHEN e.ended_on<=? AND a.retired_on IS NULL THEN 1 END) AS return_due FROM assets a LEFT JOIN employees e ON e.id=a.employee_id
  WHERE a.voided_at IS NULL`+(ownership?' AND a.ownership=?':''),...args);
}
function assetLabels(db,user,ids) {
 assert(Array.isArray(ids) && ids.length && ids.length<=200 && ids.every(id=>typeof id==='string' && id.length<=100),'Pilih 1 sampai 200 label.');
 const selected=[...new Set(ids)];
 const rows=all(db,'SELECT id,code,barcode,name FROM assets WHERE voided_at IS NULL AND id IN ('+selected.map(()=>'?').join(',')+')',...selected);
 assert(rows.length===selected.length,'Sebagian aset tidak tersedia. Muat ulang daftar.',409);
 const byId=new Map(rows.map(row=>[row.id,row]));
 audit(db,user,'PRINT_LABELS','assets','labels',{asset_ids:selected});
 return {rows:selected.map(id=>byId.get(id))};
}

// Barang tanpa barcode mungkin belum teridentifikasi. Jangan pernah menentukan
// kepemilikan, mengubah register, atau menandai aset fisik hilang dari laporan ini.
const barcodeReportTable='asset_barcode_reports';
function barcodeReportList(db,q) {
 const {page,page_size}=pageSettings(q),status=q.get('status')||'OPEN';
 const where=[],args=[];
 if(status!=='ALL'){where.push('r.status=?');args.push(enumValue(status,['OPEN','RESOLVED'],'Status laporan'));}
 const search=q.get('q')?.trim();
 if(search){
  const pattern='%'+text(search,'Pencarian',200).toLowerCase()+'%';
  where.push("(lower(r.description) LIKE ? OR lower(r.location) LIKE ? OR lower(coalesce(r.holder_name,'')) LIKE ?)");
  args.push(pattern,pattern,pattern);
 }
 const filter=where.length?' WHERE '+where.join(' AND '):'';
 const total=Number(one(db,'SELECT count(*) n FROM asset_barcode_reports r'+filter,...args).n);
 const open_count=Number(one(db,"SELECT count(*) n FROM asset_barcode_reports WHERE status='OPEN'").n);
 const rows=all(db,`SELECT r.*,coalesce(e.full_name,u.username) reporter_name,coalesce(re.full_name,ru.username) resolver_name
  FROM asset_barcode_reports r JOIN users u ON u.id=r.reported_by LEFT JOIN employees e ON e.id=u.employee_id
  LEFT JOIN users ru ON ru.id=r.resolved_by LEFT JOIN employees re ON re.id=ru.employee_id`+filter+
  ' ORDER BY r.created_at DESC,r.id DESC LIMIT ? OFFSET ?',...args,page_size,(page-1)*page_size);
 return {rows,total,open_count};
}
function barcodeReportCreate(db,user,b) {
 const fields={description:text(b.description,'Deskripsi nama barang',500),location:text(b.location,'Tempat',200),
  holder_name:optionalText(typeof b.holder_name==='string'?b.holder_name.trim():b.holder_name,'Nama pengguna',200),
  file_id:text(b.file_id,'Foto barang',100)};
 // Pengiriman ulang setelah koneksi terputus tidak membuat laporan ganda untuk foto yang sama.
 const previous=one(db,'SELECT * FROM asset_barcode_reports WHERE file_id=?',fields.file_id);
 if(previous){
  assert(previous.reported_by===user.id,'Foto sudah digunakan.',403);
  assert(Object.keys(fields).every(k=>previous[k]===fields[k]),'Foto sudah digunakan untuk laporan lain.',409);
  return {report:previous};
 }
 const photo=claimFile(db,user,fields.file_id);
 assert(['image/jpeg','image/png'].includes(photo.mime_type),'Foto wajib berupa JPEG atau PNG.');
 db.storage?.claim(photo.storage_key);
 const report=insert(db,barcodeReportTable,{...fields,status:'OPEN',reported_by:user.id});
 audit(db,user,'CREATE',barcodeReportTable,report.id);
 return {report};
}
function barcodeReportResolve(db,user,id,b) {
 const report=get(db,barcodeReportTable,id);
 assert(report.status==='OPEN','Laporan sudah diselesaikan.',409);
 const resolution_note=text(b.resolution_note,'Catatan tindak lanjut',1000);
 const updated=update(db,barcodeReportTable,id,b.row_version,{status:'RESOLVED',resolution_note,resolved_by:user.id,resolved_at:now()});
 audit(db,user,'RESOLVE',barcodeReportTable,id,{},resolution_note);
 return {report:updated};
}

export function assetRoutes({db,user,p,method,body={},url}) {
 if (p[0]!=='assets') return;
 const [,resource,id,action]=p, q=url.searchParams;
 if(resource==='barcode-reports'){
  if(method==='GET'&&p.length===2){
   requireAsset(db,user,'assets.events.read');return barcodeReportList(db,q);
  }
  if(method==='POST'&&p.length===2){
   requireAsset(db,user,'assets.events.read');requireAsset(db,user,'assets.events.record');
   return tx(db,()=>barcodeReportCreate(db,user,body));
  }
  if(method==='POST'&&p.length===4&&action==='resolve'){
   requireAsset(db,user,'assets.events.read');requireAsset(db,user,'assets.events.approve');
   return tx(db,()=>barcodeReportResolve(db,user,id,body));
  }
 }
 if (method==='GET' && p.length===2 && resource==='masters') {
  requireAsset(db,user,'assets.registry.read');
  return assetMasters(db,q.get('ownership'));
 }
 if (resource==='location-texts' && method==='GET' && p.length===2) {
  requireAsset(db,user,'assets.registry.manage');
  return assetLocationTexts(db,q);
 }
 if (resource==='location-links' && method==='POST' && p.length===2) {
  requireAsset(db,user,'assets.registry.manage');
  return tx(db,()=>assetLinkLocations(db,user,body));
 }
 if (method==='GET' && p.length===2 && resource==='overview') {
  requireAsset(db,user,'assets.registry.read');
  return assetOverview(db,q.get('ownership'));
 }
 if (method==='POST' && p.length===2 && resource==='labels') {
  requireAsset(db,user,'assets.registry.read');
  requireAsset(db,user,'assets.labels.print');
  return tx(db,()=>assetLabels(db,user,body.asset_ids));
 }
 if (Object.hasOwn(masterTables,resource) && ((method==='POST' && p.length===2) || (method==='PATCH' && p.length===3))) {
  requireAsset(db,user,'assets.registry.manage');
  return tx(db,()=>assetSaveMaster(db,user,resource,id,body));
 }
 if(method==='GET' && resource==='scan' && p.length===2) {
  requireAsset(db,user,'assets.registry.read');
  return assetScan(db,user,q);
 }
 if (resource==='register') {
  if (method==='GET' && p.length<=3) {
   requireAsset(db,user,'assets.registry.read');
   return id?assetDetail(db,user,id):assetRegister(db,user,q);
  }
  if (method==='POST' && p.length===2) {
   requireAsset(db,user,'assets.registry.manage');
   return tx(db,()=>assetCreate(db,user,body));
  }
  const voiding=method==='POST' && action==='void' && p.length===4;
  if ((method==='PATCH' && p.length===3) || voiding) {
   if(voiding)requireAsset(db,user,'assets.registry.void');
   else if(!can(db,user,'assets.registry.manage')){
    requireAsset(db,user,'assets.registry.read');
    requireAsset(db,user,'assets.events.record');
   }
   return tx(db,()=>assetEdit(db,user,id,body,voiding));
  }
 }
 if (resource==='events') {
  if (method==='GET' && p.length===2) {
   requireAsset(db,user,'assets.events.read');
   return assetEventList(db,user,q);
  }
  if (method==='POST' && p.length===2) {
   requireAsset(db,user,'assets.events.record');
   return tx(db,()=>assetRecordEvent(db,user,body));
  }
  if (method==='POST' && action==='decision' && p.length===4) {
   requireAsset(db,user,'assets.events.approve');
   return tx(db,()=>assetDecide(db,user,id,body));
  }
  if (method==='POST' && id==='approve' && p.length===3) {
   requireAsset(db,user,'assets.events.approve');
   return tx(db,()=>assetApproveMany(db,user,body));
  }
  if (method==='GET' && id==='rooms' && p.length===3) {
   requireAsset(db,user,'assets.events.approve');
   return assetPendingRooms(db);
  }
 }
}
