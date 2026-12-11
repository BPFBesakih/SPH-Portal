// Build one atomic PostgreSQL transaction that removes a PREVIEW import of vendor
// asset/inventory data, so the cutover import can start from a clean register.
// No credentials or network connection required. See docs/ASET.md ("Hapus impor pratinjau").
//
// The transaction refuses when:
// - any import batch was made in cutover mode,
// - a depreciation month has been closed (snapshots are a financial record),
// - rows created in the Portal itself exist (assets, events, movements, items, ...),
//   unless --termasuk-aktivitas-pratinjau is given, in which case those rows go too.
// The module tables have no seed data, so a purge leaves them as they were right after
// the migrations. Drive files of event attachments stay in Drive; only links are removed.
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// Child tables first. Every table here belongs to the Aset/Inventory module only.
export const purgeTables = [
  'asset_event_files','asset_events','asset_depreciation_openings','asset_depreciation_legacy',
  'inventory_movements','inventory_items','inventory_categories','inventory_units','inventory_groups',
  'assets','asset_creation_batches','asset_subcategories','asset_categories','asset_locations',
  'asset_code_counters','asset_import_rows','asset_import_batches'
];
// Imported entities and the key the import script stores in asset_import_rows.source_key.
const imported = {
  asset_locations:'id',asset_categories:'id',asset_subcategories:'id',assets:'id',asset_events:'id',
  inventory_groups:'id',inventory_categories:'id',inventory_units:'id',inventory_items:'id',
  inventory_movements:'id',asset_depreciation_legacy:'legacy_id',asset_depreciation_openings:'id'
};
// Portal-only tables: any row here is activity made in the Portal during the preview.
const portalOnly = ['asset_event_files','asset_creation_batches'];

export function preparePurge({includePreviewActivity=false}={}){
  const portalRows = [
    ...Object.entries(imported).map(([t,key])=>
      `SELECT '${t}' AS tabel, count(*) AS n FROM ${t} d WHERE NOT EXISTS (SELECT 1 FROM asset_import_rows r WHERE r.entity='${t}' AND r.source_key=d.${key})`),
    ...portalOnly.map(t=>`SELECT '${t}', count(*) FROM ${t}`)
  ].join('\n    UNION ALL ');
  const sql = [
    'BEGIN;',
    'SET LOCAL search_path = portal,pg_catalog;',
    'SELECT pg_advisory_xact_lock(734829610160009);',
    'LOCK TABLE '+purgeTables.join(', ')+', asset_depreciation_periods, asset_depreciation_snapshots IN ACCESS EXCLUSIVE MODE;',
    "DO $$ BEGIN IF EXISTS (SELECT 1 FROM asset_import_batches WHERE totals->>'mode'='cutover') THEN RAISE EXCEPTION 'Ada batch impor cutover. Impor final tidak boleh dihapus dengan skrip ini.'; END IF; END $$;",
    "DO $$ BEGIN IF EXISTS (SELECT 1 FROM asset_depreciation_periods) OR EXISTS (SELECT 1 FROM asset_depreciation_snapshots) THEN RAISE EXCEPTION 'Sudah ada bulan penyusutan yang ditutup. Hapus pratinjau dibatalkan.'; END IF; END $$;",
    `CREATE TEMP TABLE asset_purge_portal ON COMMIT DROP AS SELECT * FROM (\n    ${portalRows}\n  ) x WHERE n>0;`,
    includePreviewActivity
      ? "DO $$ DECLARE r record; BEGIN FOR r IN SELECT * FROM asset_purge_portal LOOP RAISE NOTICE 'Ikut dihapus (dibuat di Portal): % baris %', r.n, r.tabel; END LOOP; END $$;"
      : "DO $$ DECLARE d text; BEGIN SELECT string_agg(n||' '||tabel, ', ' ORDER BY tabel) INTO d FROM asset_purge_portal; IF d IS NOT NULL THEN RAISE EXCEPTION 'Ada data yang dibuat di Portal selama pratinjau: %. Jalankan ulang dengan --termasuk-aktivitas-pratinjau bila memang ikut dihapus.', d; END IF; END $$;",
    "DO $$ DECLARE b record; BEGIN FOR b IN SELECT source_hash, cutoff_month, imported_at FROM asset_import_batches ORDER BY imported_at LOOP RAISE NOTICE 'Batch pratinjau dihapus: % (cutoff %, %)', b.source_hash, b.cutoff_month, b.imported_at; END LOOP; END $$;",
    // reversal_of is a self reference; clearing it first keeps the delete order-independent.
    'UPDATE inventory_movements SET reversal_of=NULL WHERE reversal_of IS NOT NULL;',
    ...purgeTables.map(t=>`DELETE FROM ${t};`),
    'COMMIT;'
  ];
  return sql.join('\n')+'\n';
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const args=process.argv.slice(2), include=args.includes('--termasuk-aktivitas-pratinjau');
  const rest=args.filter(a=>a!=='--termasuk-aktivitas-pratinjau');
  if(rest.length!==2||rest[0]!=='--sql')throw Error('node scripts/purge-assets-preview.mjs --sql <berkas-baru.sql> [--termasuk-aktivitas-pratinjau]');
  writeFileSync(resolve(rest[1]),preparePurge({includePreviewActivity:include}),{flag:'wx',mode:0o600});
  console.log('SQL hapus pratinjau ditulis ke '+rest[1]+(include?' (termasuk data yang dibuat di Portal)':''));
}
