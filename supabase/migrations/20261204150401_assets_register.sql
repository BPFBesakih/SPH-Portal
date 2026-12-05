BEGIN;
SET LOCAL search_path=portal,pg_catalog;
CREATE TABLE IF NOT EXISTS asset_categories (
 id TEXT PRIMARY KEY, ownership TEXT NOT NULL CHECK(ownership IN ('REGULER','PEMDA')), code TEXT NOT NULL CHECK(length(code)=2),
 name TEXT NOT NULL, life_months INTEGER NOT NULL CHECK(life_months BETWEEN 1 AND 1200), legacy_id TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL,
 UNIQUE(ownership,code), UNIQUE(ownership,legacy_id), UNIQUE(ownership,id)
);
CREATE TABLE IF NOT EXISTS asset_subcategories (
 id TEXT PRIMARY KEY, ownership TEXT NOT NULL, category_id TEXT NOT NULL, code TEXT NOT NULL CHECK(length(code)=2),
 name TEXT NOT NULL, legacy_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL,
 FOREIGN KEY (ownership,category_id) REFERENCES asset_categories(ownership,id),
 UNIQUE(category_id,code), UNIQUE(ownership,legacy_id), UNIQUE(category_id,id)
);
CREATE TABLE IF NOT EXISTS asset_locations (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, org_unit_id TEXT REFERENCES org_units(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS asset_code_counters (
 prefix TEXT NOT NULL, category_code TEXT NOT NULL, subcategory_code TEXT NOT NULL, last_number INTEGER NOT NULL CHECK(last_number>0),
 PRIMARY KEY(prefix,category_code,subcategory_code)
);
CREATE TABLE IF NOT EXISTS asset_creation_batches (
 id TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES public.app_users(id), operation_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL, UNIQUE(user_id,operation_id)
);
CREATE TABLE IF NOT EXISTS assets (
 id TEXT PRIMARY KEY, ownership TEXT NOT NULL CHECK(ownership IN ('REGULER','PEMDA')), code TEXT NOT NULL UNIQUE,
 barcode TEXT NOT NULL UNIQUE CHECK(barcode=code), name TEXT NOT NULL, category_id TEXT NOT NULL, subcategory_id TEXT NOT NULL,
 acquired_on TEXT NOT NULL, acquisition_cost BIGINT NOT NULL CHECK(acquisition_cost>=0), life_months INTEGER NOT NULL CHECK(life_months BETWEEN 1 AND 1200),
 source TEXT, budget_line_id TEXT REFERENCES budget_lines(id), order_item_id TEXT REFERENCES vendor_order_items(id),
 location_id TEXT REFERENCES asset_locations(id), org_unit_id TEXT REFERENCES org_units(id), employee_id TEXT REFERENCES employees(id),
 legacy_location TEXT, legacy_unit TEXT, legacy_employee TEXT, legacy_id TEXT, notes TEXT,
 status TEXT NOT NULL CHECK(status IN ('Tersedia','Digunakan','Perbaikan','Dihapuskan','Hilang')),
 condition TEXT NOT NULL CHECK(condition IN ('Baik','Rusak Ringan','Rusak Berat')), last_checked_on TEXT, retired_on TEXT,
 voided_at TEXT, void_reason TEXT, creation_batch_id TEXT REFERENCES asset_creation_batches(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL,
 FOREIGN KEY (ownership,category_id) REFERENCES asset_categories(ownership,id),
 FOREIGN KEY (category_id,subcategory_id) REFERENCES asset_subcategories(category_id,id),
 UNIQUE(ownership,legacy_id)
);
CREATE INDEX IF NOT EXISTS assets_ownership_code ON assets(ownership,code);
CREATE INDEX IF NOT EXISTS assets_classification ON assets(ownership,category_id,subcategory_id);
CREATE INDEX IF NOT EXISTS assets_location_status ON assets(location_id,status);
CREATE INDEX IF NOT EXISTS assets_status_checked ON assets(status,last_checked_on);
CREATE INDEX IF NOT EXISTS assets_creation_batch ON assets(creation_batch_id);
CREATE TABLE IF NOT EXISTS asset_events (
 id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id), kind TEXT NOT NULL,
 event_date TEXT NOT NULL, notes TEXT, condition TEXT, from_location_id TEXT REFERENCES asset_locations(id), location_id TEXT REFERENCES asset_locations(id),
 from_employee_id TEXT REFERENCES employees(id), employee_id TEXT REFERENCES employees(id),
 decision TEXT NOT NULL CHECK(decision IN ('PENDING','APPROVED','REJECTED')), backdate_reason TEXT,
 decided_by UUID REFERENCES public.app_users(id), decided_at TEXT, decision_reason TEXT,
 recorded_by UUID REFERENCES public.app_users(id), legacy_id TEXT, possible_duplicate INTEGER NOT NULL DEFAULT 0 CHECK(possible_duplicate IN (0,1)),
 legacy_data TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL, UNIQUE(asset_id,legacy_id)
);
CREATE INDEX IF NOT EXISTS asset_events_asset_date ON asset_events(asset_id,event_date);
CREATE INDEX IF NOT EXISTS asset_events_date ON asset_events(event_date);
CREATE TABLE IF NOT EXISTS asset_event_files (
 id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES asset_events(id), file_id TEXT NOT NULL UNIQUE REFERENCES files(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL
);
ALTER TABLE portal.asset_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_categories FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE portal.asset_subcategories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_subcategories FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE portal.asset_locations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_locations FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE portal.asset_code_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_code_counters FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE portal.asset_creation_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_creation_batches FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE portal.assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.assets FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE portal.asset_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_events FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE portal.asset_event_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_event_files FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
