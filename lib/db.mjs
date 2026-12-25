import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export const now = () => new Date().toISOString();
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar' }).format(new Date());
export const uid = () => randomUUID();
export class AppError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
export const assert = (condition, message, status = 422) => { if (!condition) throw new AppError(status, message); };
export function openDb(path = resolve(process.env.DATA_DIR || 'data', 'portal.sqlite')) {
  if (path !== ':memory:') mkdirSync(resolve(path, '..'), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  const schema=readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  db.exec(schema);
  if(!db.prepare('PRAGMA table_info(coaching_links)').all().some(c=>c.name==='share_token'))db.exec('ALTER TABLE coaching_links ADD COLUMN share_token TEXT CHECK(share_token IS NULL OR length(share_token)=64)');
  // Isian coaching tambahan (Peraturan No. 15 Tahun 2026); sesi lama dibiarkan kosong.
  for(const [table,column,definition] of [
    ['coaching_sessions','session_type',"TEXT CHECK(session_type IS NULL OR session_type IN('BERKALA','INSIDENTAL'))"],
    ['coaching_sessions','coaching_basis','TEXT'],['coaching_sessions','coaching_basis_other','TEXT'],
    ['coaching_sessions','duration_minutes','INTEGER CHECK(duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 480)'],
    ['coaching_sessions','positive_notes','TEXT'],['coaching_sessions','next_monitoring_on','TEXT'],
    ['coaching_actions','target_text','TEXT']
  ])if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name===column))db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  // Version 2 preserves relationship creation times on installations initialized with v1.
  const relationshipParents={role_permissions:['roles','role_id'],user_role_units:['user_roles','user_role_id'],user_role_posts:['user_roles','user_role_id'],document_target_units:['documents','document_id'],scheduling_period_posts:['scheduling_periods','scheduling_period_id']};
  db.exec('BEGIN IMMEDIATE');
  try {
    for(const [table,[parent,key]] of Object.entries(relationshipParents)) {
      if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name==='created_at')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN created_at TEXT`);
        db.exec(`UPDATE ${table} SET created_at=coalesce((SELECT created_at FROM ${parent} WHERE id=${table}.${key}),strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
        db.exec(`CREATE TRIGGER ${table}_creation_time AFTER INSERT ON ${table} WHEN NEW.created_at IS NULL BEGIN UPDATE ${table} SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE rowid=NEW.rowid; END`);
      }
    }
    db.exec("INSERT OR IGNORE INTO schema_migrations VALUES(2,strftime('%Y-%m-%dT%H:%M:%fZ','now')); COMMIT");
  }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  // Rebuild only the two report tables to relax legacy post/initial-action constraints.
  // Keep original table names throughout so existing child foreign keys remain valid.
  if(!db.prepare('SELECT 1 FROM schema_migrations WHERE version=3').get()) {
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    try {
      for(const table of ['logbook_entries','incidents']) {
        const oldColumns=db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
        const ddl=schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?;`))[0];
        db.exec(ddl.replace(`IF NOT EXISTS ${table}`,`${table}_mvp3`));
        db.exec(`INSERT INTO ${table}_mvp3 (${oldColumns.join(',')}) SELECT ${oldColumns.join(',')} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_mvp3 RENAME TO ${table}`);
      }
      for(const table of ['logbook_files','incident_files'])for(const column of ['captured_at','capture_source']) {
        if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name===column))db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
      db.exec("INSERT OR IGNORE INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN ('security.logbook.download','security.incidents.download') WHERE r.code='OFFICER'");
      const violations=db.prepare('PRAGMA foreign_key_check').all();
      if(violations.length)throw new Error('Migrasi laporan gagal: relasi data tidak konsisten.');
      db.exec("INSERT INTO schema_migrations VALUES(3,strftime('%Y-%m-%dT%H:%M:%fZ','now')); COMMIT");
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
    db.exec('PRAGMA foreign_keys=ON');
  }
  // Preserve existing agendas and materials when adding deletion and photo documentation.
  db.exec('BEGIN IMMEDIATE');
  try {
    for(const [table,column,definition] of [
      ['training_events','deleted_at','TEXT'],
      ['training_events','deleted_by','TEXT REFERENCES users(id)'],
      ['training_materials','usage_kind',"TEXT NOT NULL DEFAULT 'MATERIAL' CHECK(usage_kind IN('MATERIAL','DOCUMENTATION') AND (usage_kind='MATERIAL' OR file_id IS NOT NULL))"]
    ])if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name===column))db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    db.exec("INSERT OR IGNORE INTO schema_migrations VALUES(4,strftime('%Y-%m-%dT%H:%M:%fZ','now')); COMMIT");
  }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  db.exec('BEGIN IMMEDIATE');
  try{
    for(const [column,definition] of [['report_source',"TEXT NOT NULL DEFAULT 'PORTAL' CHECK(report_source IN('PORTAL','PUBLIC_LINK'))"],['report_link_id','TEXT REFERENCES quick_report_links(id)']]){
      if(!db.prepare('PRAGMA table_info(logbook_entries)').all().some(c=>c.name===column))db.exec(`ALTER TABLE logbook_entries ADD COLUMN ${column} ${definition}`);
    }
    db.exec("INSERT OR IGNORE INTO schema_migrations VALUES(5,strftime('%Y-%m-%dT%H:%M:%fZ','now')); COMMIT");
  }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  db.exec('BEGIN IMMEDIATE');
  try{
    if(!db.prepare('PRAGMA table_info(logbook_entries)').all().some(c=>c.name==='location_name'))db.exec('ALTER TABLE logbook_entries ADD COLUMN location_name TEXT');
    db.exec("INSERT OR IGNORE INTO schema_migrations VALUES(6,strftime('%Y-%m-%dT%H:%M:%fZ','now'))");
    if(!db.prepare('SELECT 1 FROM schema_migrations WHERE version=7').get()){
      db.exec(readFileSync(new URL('./attendance-pilot.sql',import.meta.url),'utf8'));
      db.exec("INSERT INTO schema_migrations VALUES(7,strftime('%Y-%m-%dT%H:%M:%fZ','now'))");
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  // Penilaian guide "100 − potongan" (migrasi 20261113100000 di Supabase): kolom cara baru
  // dan cacah temuan harian untuk basis data lokal yang dibuat sebelumnya.
  db.exec('BEGIN IMMEDIATE');
  try{
    const has=(table,column)=>db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name===column);
    for(const [column,definition] of [['versi','INTEGER NOT NULL DEFAULT 1 CHECK(versi IN(1,2))'],['seragam',"TEXT CHECK(seragam IS NULL OR seragam IN('lengkap','kurang','tidak'))"],
     ['teguran',"TEXT NOT NULL DEFAULT '' CHECK(length(teguran)<=81)"],['teguran_n','INTEGER NOT NULL DEFAULT 0 CHECK(teguran_n BETWEEN 0 AND 2)'],
     ['berat','TEXT CHECK(berat IS NULL OR length(berat) BETWEEN 2 AND 40)'],['apresiasi','TEXT CHECK(apresiasi IS NULL OR length(apresiasi) BETWEEN 2 AND 40)'],
     ['petugas_id','TEXT CHECK(petugas_id IS NULL OR length(petugas_id)=36)'],['petugas_nama','TEXT CHECK(petugas_nama IS NULL OR length(petugas_nama) BETWEEN 1 AND 120)']])
     if(!has('visit_evaluations',column))db.exec(`ALTER TABLE visit_evaluations ADD COLUMN ${column} ${definition}`);
    if(!has('visit_daily_totals','n_id')){
     for(const column of ['n_id','n_kurang','n_tidak','n_teguran'])db.exec(`ALTER TABLE visit_daily_totals ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0 CHECK(${column}>=0)`);
     // Baris lama berasal dari cara lama: tanpa ID dan tidak berseragam terhitung persis.
     db.exec('UPDATE visit_daily_totals SET n_id=antar-id_card,n_tidak=antar-uniform_patuh');
    }
    if(!has('visit_flags','event_id')){
     db.exec('ALTER TABLE visit_flags ADD COLUMN event_id TEXT CHECK(event_id IS NULL OR length(event_id)=36)');
     db.exec(`WITH RECURSIVE lineage(id,root_id) AS (
      SELECT id,id FROM visit_evaluations WHERE koreksi_dari IS NULL OR NOT EXISTS(SELECT 1 FROM visit_evaluations p WHERE p.id=visit_evaluations.koreksi_dari)
      UNION ALL SELECT e.id,l.root_id FROM visit_evaluations e JOIN lineage l ON e.koreksi_dari=l.id
     ) UPDATE visit_flags SET event_id=coalesce((SELECT root_id FROM lineage WHERE lineage.id=visit_flags.evaluation_id),evaluation_id)`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS visit_flags_event ON visit_flags(event_id)');
    for(const [column,definition] of [['guide_id','TEXT REFERENCES visit_guides(id)'],['pos','INTEGER CHECK(pos IN(1,3))'],['evaluated_at','TEXT']])
     if(!has('visit_history_ids',column))db.exec(`ALTER TABLE visit_history_ids ADD COLUMN ${column} ${definition}`);
    db.exec('CREATE INDEX IF NOT EXISTS visit_history_ids_match ON visit_history_ids(guide_id,pos,evaluated_at)');
    if(!has('visit_sheet_tabs','etika_next_row')){
      db.exec('ALTER TABLE visit_sheet_tabs ADD COLUMN etika_next_row INTEGER NOT NULL DEFAULT 2 CHECK(etika_next_row>=2)');
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  expandColumnCheck(db,'visit_evaluations','etika INTEGER NOT NULL CHECK(etika BETWEEN -5 AND 5)','etika INTEGER NOT NULL CHECK(etika BETWEEN -10 AND 10)');
  // Etika sampai −50 (keputusan pemilik 14 Desember 2026). Semua baris lama tetap memenuhi.
  expandColumnCheck(db,'visit_evaluations','etika INTEGER NOT NULL CHECK(etika BETWEEN -10 AND 10)','etika INTEGER NOT NULL CHECK(etika BETWEEN -50 AND 10)');
  expandColumnCheck(db,'attendance_events',
    "outside_reason IN('DINAS_LUAR','TUGAS_LAPANGAN','LAINNYA')",
    "outside_reason IN('DINAS_LUAR','TUGAS_LAPANGAN','LAINNYA','IZIN_LUAR_AREA')");
  upgradeGuestReports(db,schema);
  upgradeGuestReviews(db,schema);
  upgradeMerchandiseStock(db,schema);
  upgradeMerchandiseUmkm(db,schema);
  for (const file of ['assets-schema.sql','asset-finance-schema.sql']) {
    db.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
  }
  return db;
}
// Review negatif & komplain (migrasi 20261123100000 di Supabase) untuk basis data lokal yang
// dibuat sebelumnya: jenis temuan 'review'/'komplain' (CHECK dilonggarkan di tempat seperti
// batas Etika di atas; semua baris lama tetap memenuhi), daftar jenis awalnya (sempat
// dilewati INSERT OR IGNORE di skema karena CHECK lama), dan potongan bawaan review.
function upgradeGuestReports(db,schema){
  const kindsOld="jenis TEXT NOT NULL CHECK(jenis IN('teguran','berat','apresiasi'))";
  const tableSql=()=>db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='visit_finding_types'").get()?.sql||'';
  const hasPotReview=()=>db.prepare('PRAGMA table_info(visit_form_settings)').all().some(c=>c.name==='pot_review');
  if(!tableSql().includes(kindsOld)&&hasPotReview())return;
  db.exec('BEGIN IMMEDIATE');
  try{
    if(tableSql().includes(kindsOld)){
      const version=Number(db.prepare('PRAGMA schema_version').get().schema_version);
      db.enableDefensive(false);
      try{
        db.exec('PRAGMA writable_schema=ON');
        db.prepare("UPDATE sqlite_schema SET sql=replace(sql,?,?) WHERE type='table' AND name='visit_finding_types'").run(kindsOld,"jenis TEXT NOT NULL CHECK(jenis IN('teguran','berat','apresiasi','review','komplain'))");
        db.exec(`PRAGMA schema_version=${version+1}`);
      }finally{
        try{db.exec('PRAGMA writable_schema=OFF');}finally{db.enableDefensive(true);}
      }
      const check=Object.values(db.prepare('PRAGMA integrity_check').get()||{})[0];
      if(check!=='ok')throw new Error(`Pemeriksaan basis data gagal setelah jenis review/komplain ditambahkan: ${check}`);
      db.exec(schema.match(/INSERT OR IGNORE INTO visit_finding_types\([^)]*\) VALUES\s*\('kurang-ramah'[\s\S]*?\);/)[0]);
    }
    if(!hasPotReview())db.exec('ALTER TABLE visit_form_settings ADD COLUMN pot_review INTEGER NOT NULL DEFAULT 5 CHECK(pot_review BETWEEN 1 AND 100)');
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');db.close();throw error;}
}
// Review positif dan isian manual staff (migrasi 20261214100000 di Supabase) untuk basis data
// lokal yang dibuat sebelumnya: jenis temuan 'positif' (CHECK dilonggarkan di tempat), daftar
// jenis awalnya, poin review positif di petunjuk formulir, dan kolom sumber/tambahan pada
// catatan wisatawan. Tabel catatan dibangun ulang dengan nama tetap karena CHECK jenis dan
// CHECK tingkat tabel ikut berubah; isinya disalin apa adanya (sumber lama = 'pos').
function upgradeGuestReviews(db,schema){
  const tableSql=name=>db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(name)?.sql||'';
  const columns=table=>db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
  expandColumnCheck(db,'visit_finding_types',
    "jenis TEXT NOT NULL CHECK(jenis IN('teguran','berat','apresiasi','review','komplain'))",
    "jenis TEXT NOT NULL CHECK(jenis IN('teguran','berat','apresiasi','positif','review','komplain'))");
  if(!columns('visit_score_rules').includes('etika_min')){
    // Batas bawah Etika per bulan. Aturan yang sudah ada tetap −10, jadi nilai bulan lama
    // dihitung dengan plafon potongan yang sama persis seperti sebelumnya.
    db.exec('ALTER TABLE visit_score_rules ADD COLUMN etika_min INTEGER NOT NULL DEFAULT -10 CHECK(etika_min BETWEEN -50 AND 0)');
  }
  // Aturan Januari 2027 (pemilik, 14 Desember 2026). Hanya dipasang bila belum ada, jadi
  // perubahan yang dibuat Pengelola sendiri tidak pernah tertimpa saat portal dibuka ulang.
  if(!db.prepare("SELECT berlaku_mulai FROM visit_score_rules WHERE berlaku_mulai='2027-01'").get()){
    db.exec("INSERT INTO visit_score_rules(berlaku_mulai,pot_id,pot_kurang,pot_tidak,pot_teguran,etika_min,ambang,minimal,created_at)"
      +" SELECT '2027-01',20,30,30,0,-50,ambang,minimal,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM visit_score_rules"
      +" WHERE berlaku_mulai<='2027-01' ORDER BY berlaku_mulai DESC LIMIT 1");
  }
  const needTypes=!db.prepare("SELECT id FROM visit_finding_types WHERE jenis='positif' LIMIT 1").get();
  const needSettings=!columns('visit_form_settings').includes('poin_positif');
  const needReports=!tableSql('visit_guest_reports').includes("'positif'");
  if(!needTypes&&!needSettings&&!needReports)return;
  db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
  try{
    if(needTypes)db.exec(schema.match(/INSERT OR IGNORE INTO visit_finding_types\([^)]*\) VALUES\s*\('positif-ramah'[\s\S]*?\);/)[0]);
    if(needSettings){
      db.exec('ALTER TABLE visit_form_settings ADD COLUMN poin_positif INTEGER NOT NULL DEFAULT 200 CHECK(poin_positif BETWEEN 1 AND 1000)');
      // Potongan review negatif 50 (pemilik, 14 Desember 2026). Hanya bawaan lama yang diganti,
      // supaya angka yang sudah disetel Pengelola sendiri tidak ikut tertimpa.
      db.exec('UPDATE visit_form_settings SET pot_review=50 WHERE pot_review=5');
    }
    if(needReports){
      const ddl=schema.match(/CREATE TABLE IF NOT EXISTS visit_guest_reports \([\s\S]*?\);/)[0];
      db.exec(ddl.replace('IF NOT EXISTS visit_guest_reports','visit_guest_reports_baru'));
      const fresh=columns('visit_guest_reports_baru'),keep=columns('visit_guest_reports').filter(c=>fresh.includes(c));
      db.exec(`INSERT INTO visit_guest_reports_baru (${keep.join(',')}) SELECT ${keep.join(',')} FROM visit_guest_reports; DROP TABLE visit_guest_reports; ALTER TABLE visit_guest_reports_baru RENAME TO visit_guest_reports`);
      for(const index of schema.match(/CREATE INDEX IF NOT EXISTS visit_guest_reports_\w+ ON [^;]+;/g))db.exec(index);
    }
    if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Migrasi review positif gagal: relasi data tidak konsisten.');
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');db.exec('PRAGMA foreign_keys=ON');db.close();throw error;}
  db.exec('PRAGMA foreign_keys=ON');
}
// Bisnis: barang titipan UMKM (migrasi 20261125090000 di Supabase) untuk basis data lokal
// yang dibuat sebelumnya. Tabel mitra dan dokumen dibuat oleh schema.sql. Kolom baru
// ditambah di tempat; CHECK jenis mutasi (TAKEOUT) memerlukan pembangunan ulang tabel
// mutasi dengan nama tetap, seperti upgradeMerchandiseStock. Indeks kolom baru dibuat di
// sini karena schema.sql dijalankan sebelum kolomnya ada pada basis data lama.
function upgradeMerchandiseUmkm(db,schema){
  const tableSql=name=>db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(name)?.sql||'';
  const columns=table=>db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
  const additions=[
    ['merchandise_products','umkm_partner_id','TEXT REFERENCES merchandise_umkm_partners(id)'],
    ['merchandise_sale_items','umkm_partner_id','TEXT REFERENCES merchandise_umkm_partners(id)'],
    ['merchandise_sale_items','umkm_partner_name','TEXT'],
    ['merchandise_sale_items','umkm_markup_pct','INTEGER CHECK(umkm_markup_pct IS NULL OR umkm_markup_pct BETWEEN 0 AND 100)'],
    ['merchandise_stock_movements','product_stock_version','INTEGER']
  ].filter(([table,column])=>!columns(table).includes(column));
  const rebuild=!tableSql('merchandise_stock_movements').includes("'TAKEOUT'");
  if(additions.length||rebuild){
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    try{
      for(const [table,column,definition] of additions)db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      if(rebuild){
        const table='merchandise_stock_movements',old=columns(table),ddl=schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?;`))[0];
        db.exec(ddl.replace(`IF NOT EXISTS ${table}`,`${table}_umkm`));
        db.exec(`INSERT INTO ${table}_umkm (${old.join(',')}) SELECT ${old.join(',')} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_umkm RENAME TO ${table}`);
        for(const index of schema.match(/CREATE INDEX IF NOT EXISTS merchandise_stock_\w+ ON [^;]+;/g))db.exec(index);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Migrasi barang UMKM gagal: relasi data tidak konsisten.');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.exec('PRAGMA foreign_keys=ON');db.close();throw error;}
    db.exec('PRAGMA foreign_keys=ON');
  }
  for(const sql of ['CREATE INDEX IF NOT EXISTS merchandise_products_umkm_idx ON merchandise_products(umkm_partner_id)',
    'CREATE INDEX IF NOT EXISTS merchandise_sale_items_umkm_idx ON merchandise_sale_items(umkm_partner_id)',
    'CREATE INDEX IF NOT EXISTS merchandise_stock_umkm_doc_idx ON merchandise_stock_movements(umkm_doc_id)'])db.exec(sql);
}
// Perluas CHECK di tempat agar riwayat, indeks, dan pemicu pada instalasi lama terpelihara.
function expandColumnCheck(db,table,previous,expanded){
  const storedSql=db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?");
  if(!storedSql.get(table)?.sql?.includes(previous))return;
  db.exec('BEGIN IMMEDIATE');
  try{
    if(storedSql.get(table).sql.includes(previous)){
      const version=Number(db.prepare('PRAGMA schema_version').get().schema_version);
      db.enableDefensive(false);
      try{
        db.exec('PRAGMA writable_schema=ON');
        db.prepare("UPDATE sqlite_schema SET sql=replace(sql,?,?) WHERE type='table' AND name=?").run(previous,expanded,table);
        db.exec(`PRAGMA schema_version=${version+1}`);
      }finally{
        try{db.exec('PRAGMA writable_schema=OFF');}finally{db.enableDefensive(true);}
      }
      const check=Object.values(db.prepare('PRAGMA integrity_check').get()||{})[0];
      if(check!=='ok')throw new Error(`Pemeriksaan basis data gagal setelah pembaruan ${table}: ${check}`);
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');db.close();throw error;}
}
// Bisnis: stok Display & Gudang, pindah stok, dan pembayaran CARD (migrasi
// 20261120090000 di Supabase) untuk basis data lokal yang dibuat sebelumnya.
// CHECK SQLite tidak dapat diubah langsung, jadi kedua tabel dibangun ulang dengan
// nama tabel tetap (seperti migrasi versi 3) agar relasi tabel anak tetap sah.
// Riwayat lama otomatis berlokasi DISPLAY; stock_qty lama tetap menjadi stok display.
function upgradeMerchandiseStock(db,schema){
  const tableSql=name=>db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(name)?.sql||'';
  const columns=table=>db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
  const outdated=[['merchandise_sales',"'CARD'"],['merchandise_stock_movements',"'TRANSFER'"]].filter(([table,marker])=>!tableSql(table).includes(marker)).map(([table])=>table);
  const addWarehouse=!columns('merchandise_products').includes('warehouse_qty');
  if(!outdated.length&&!addWarehouse)return;
  db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
  try{
    if(addWarehouse)db.exec('ALTER TABLE merchandise_products ADD COLUMN warehouse_qty INTEGER CHECK(warehouse_qty IS NULL OR warehouse_qty>=0)');
    for(const table of outdated){
      const old=columns(table),ddl=schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?;`))[0];
      db.exec(ddl.replace(`IF NOT EXISTS ${table}`,`${table}_bisnis2`));
      db.exec(`INSERT INTO ${table}_bisnis2 (${old.join(',')}) SELECT ${old.join(',')} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_bisnis2 RENAME TO ${table}`);
    }
    for(const index of schema.match(/CREATE INDEX IF NOT EXISTS merchandise_\w+ ON [^;]+;/g))db.exec(index);
    if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Migrasi stok merchandise gagal: relasi data tidak konsisten.');
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');db.exec('PRAGMA foreign_keys=ON');db.close();throw error;}
  db.exec('PRAGMA foreign_keys=ON');
}
export const all = (db, sql, ...args) => db.prepare(sql).all(...args);
export const one = (db, sql, ...args) => db.prepare(sql).get(...args);
export const run = (db, sql, ...args) => db.prepare(sql).run(...args);
const sqlName = n => { if (!/^[a-z_][a-z0-9_]*$/.test(n)) throw new Error('Invalid SQL identifier'); return n; };
export function insert(db, table, values) {
  const row = { id: uid(), created_at: now(), updated_at: now(), row_version: 1, ...values };
  const columns = Object.keys(row).map(sqlName);
  run(db, `INSERT INTO ${sqlName(table)} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`, ...Object.values(row).map(v => typeof v === 'boolean' ? Number(v) : v ?? null));
  return one(db, `SELECT * FROM ${table} WHERE id=?`, row.id);
}
export function update(db, table, id, version, values) {
  assert(Number.isInteger(version), 'Versi data wajib dikirim. Muat ulang data.', 409);
  const row = { ...values, updated_at: now() };
  const changed = run(db, `UPDATE ${sqlName(table)} SET ${Object.keys(row).map(k => `${sqlName(k)}=?`).join(',')},row_version=row_version+1 WHERE id=? AND row_version=?`, ...Object.values(row).map(v => typeof v === 'boolean' ? Number(v) : v ?? null), id, version);
  assert(changed.changes === 1, 'Data sudah berubah. Muat ulang sebelum menyimpan.', 409);
  return one(db, `SELECT * FROM ${table} WHERE id=?`, id);
}
export function tx(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function audit(db, actor, action, type, key, summary = {}, reason = '') {
  insert(db, 'audit_events', { actor_user_id: actor?.id || null, action, object_type: type, object_key: String(key), occurred_at: now(), outcome: 'SUCCESS', request_id: actor?.request_id || uid(), reason, change_summary: JSON.stringify(summary) });
}
export function get(db, table, id) {
  const row = one(db, `SELECT * FROM ${sqlName(table)} WHERE id=?`, id);
  assert(row, 'Data tidak ditemukan.', 404);
  return row;
}
export function text(v, label = 'Isian', max = 500) {
  assert(typeof v === 'string' && v.trim().length > 0 && v.length <= max, `${label} wajib diisi (maksimal ${max} karakter).`);
  return v.trim();
}
export function date(v, label = 'Tanggal') {
  assert(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v, `${label} tidak valid.`); return v;
}
export function instant(v) { assert(typeof v === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(v) && !isNaN(Date.parse(v)), 'Waktu harus menyertakan zona waktu.'); return new Date(v).toISOString(); }
export function integer(v, label, min = 0, max = 100000) { const n = Number(v); assert(v !== '' && v != null && Number.isInteger(n) && n >= min && n <= max, `${label} harus bilangan bulat ${min}–${max}.`); return n; }
export function enumValue(v, choices, label = 'Status') { assert(choices.includes(v), `${label} tidak valid.`); return v; }
