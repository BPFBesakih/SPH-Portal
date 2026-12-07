BEGIN;
SET LOCAL search_path=portal,pg_catalog;
-- Tabel operasional dan arsip untuk persediaan dan penyusutan.
CREATE TABLE IF NOT EXISTS inventory_groups (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, legacy_id TEXT UNIQUE,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inventory_categories (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES inventory_groups(id), legacy_id TEXT UNIQUE,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL, UNIQUE(group_id,name)
);
CREATE TABLE IF NOT EXISTS inventory_units (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, legacy_id TEXT UNIQUE,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inventory_items (
 id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 category_id TEXT NOT NULL REFERENCES inventory_categories(id), unit_id TEXT NOT NULL REFERENCES inventory_units(id),
 low_stock_threshold INTEGER NOT NULL DEFAULT 0 CHECK(low_stock_threshold>=0), balance INTEGER NOT NULL DEFAULT 0 CHECK(balance>=0),
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)), note TEXT NOT NULL DEFAULT '', legacy_id TEXT UNIQUE,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS inventory_items_category ON inventory_items(category_id,name);
CREATE TABLE IF NOT EXISTS inventory_movements (
 id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES inventory_items(id), kind TEXT NOT NULL CHECK(kind IN ('IN','OUT','OPNAME','ADJUST','REVERSE')),
 quantity INTEGER NOT NULL, delta INTEGER NOT NULL, balance_before INTEGER NOT NULL CHECK(balance_before>=0),
 balance_after INTEGER NOT NULL CHECK(balance_after>=0 AND balance_after=balance_before+delta),
 occurred_on TEXT NOT NULL, sequence_no INTEGER NOT NULL, note TEXT NOT NULL, reference TEXT NOT NULL DEFAULT '',
 reversal_of TEXT UNIQUE REFERENCES inventory_movements(id), request_id TEXT, request_payload TEXT, legacy_id TEXT UNIQUE,
 created_by UUID REFERENCES public.app_users(id), legacy_actor TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL,
 UNIQUE(item_id,sequence_no), UNIQUE(created_by,request_id)
);
CREATE INDEX IF NOT EXISTS inventory_movements_item_date ON inventory_movements(item_id,occurred_on,sequence_no);
CREATE INDEX IF NOT EXISTS inventory_movements_date ON inventory_movements(occurred_on,created_at,id);
CREATE TABLE IF NOT EXISTS asset_depreciation_openings (
 id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id), month TEXT NOT NULL,
 accumulated BIGINT NOT NULL CHECK(accumulated>=0), note TEXT NOT NULL, approved_by UUID REFERENCES public.app_users(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL, UNIQUE(asset_id,month)
);
CREATE TABLE IF NOT EXISTS asset_depreciation_periods (
 id TEXT PRIMARY KEY, month TEXT NOT NULL UNIQUE, closed_by UUID NOT NULL REFERENCES public.app_users(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS asset_depreciation_snapshots (
 month TEXT NOT NULL REFERENCES asset_depreciation_periods(month), asset_id TEXT NOT NULL REFERENCES assets(id),
 code TEXT NOT NULL, name TEXT NOT NULL, ownership TEXT NOT NULL, category_name TEXT NOT NULL,
 cost BIGINT NOT NULL, expense BIGINT NOT NULL, accumulated BIGINT NOT NULL CHECK(accumulated>=0),
 book_value BIGINT NOT NULL CHECK(book_value>=0), PRIMARY KEY(month,asset_id)
);
CREATE INDEX IF NOT EXISTS asset_depreciation_snapshot_register ON asset_depreciation_snapshots(month,ownership,code);
CREATE TABLE IF NOT EXISTS asset_depreciation_legacy (
 legacy_id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id), month TEXT NOT NULL,
 expense BIGINT NOT NULL, accumulated BIGINT NOT NULL, book_value BIGINT NOT NULL, source_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS asset_depreciation_legacy_asset ON asset_depreciation_legacy(asset_id,month);

DO $rls$
DECLARE table_name text;
BEGIN
 FOREACH table_name IN ARRAY ARRAY['inventory_groups','inventory_categories','inventory_units','inventory_items','inventory_movements','asset_depreciation_openings','asset_depreciation_periods','asset_depreciation_snapshots','asset_depreciation_legacy'] LOOP
  EXECUTE format('ALTER TABLE portal.%I ENABLE ROW LEVEL SECURITY',table_name);
  EXECUTE format('REVOKE ALL ON TABLE portal.%I FROM PUBLIC,anon,authenticated,service_role',table_name);
 END LOOP;
END $rls$;
COMMIT;
