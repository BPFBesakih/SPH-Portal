BEGIN;
SET LOCAL search_path=portal,pg_catalog;
-- Temuan barang tanpa label fisik; tidak membutuhkan ID dari register.
CREATE TABLE IF NOT EXISTS asset_barcode_reports (
 id TEXT PRIMARY KEY, description TEXT NOT NULL CHECK(length(trim(description)) BETWEEN 1 AND 500),
 location TEXT NOT NULL CHECK(length(trim(location)) BETWEEN 1 AND 200),
 holder_name TEXT CHECK(holder_name IS NULL OR length(trim(holder_name)) BETWEEN 1 AND 200),
 file_id TEXT NOT NULL UNIQUE REFERENCES files(id), reported_by UUID NOT NULL REFERENCES public.app_users(id),
 status TEXT NOT NULL CHECK(status IN ('OPEN','RESOLVED')),
 resolution_note TEXT, resolved_by UUID REFERENCES public.app_users(id), resolved_at TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL,
 CHECK((status='OPEN' AND resolution_note IS NULL AND resolved_by IS NULL AND resolved_at IS NULL)
 OR (status='RESOLVED' AND resolution_note IS NOT NULL AND length(trim(resolution_note)) BETWEEN 1 AND 1000 AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS asset_barcode_reports_status_date ON asset_barcode_reports(status,created_at,id);
ALTER TABLE portal.asset_barcode_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_barcode_reports FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
