-- Hak akses ruang kerja Aset. Penugasan akun dilakukan oleh pengelola Portal.
BEGIN;
WITH resources(resource,actions) AS (VALUES
  ('assets.registry',ARRAY['read','manage','values','void']),
  ('assets.events',ARRAY['read','record','approve']),
  ('assets.depreciation',ARRAY['read','close','adjust']),
  ('assets.labels',ARRAY['print']),
  ('assets.reports',ARRAY['read','export']),
  ('inventory.items',ARRAY['read','manage']),
  ('inventory.stock',ARRAY['read','record','adjust']),
  ('inventory.reports',ARRAY['read','export'])
)
INSERT INTO public.app_permissions(code,module_code,resource,action)
SELECT resource||'.'||action,split_part(resource,'.',1),resource,action
FROM resources CROSS JOIN LATERAL unnest(actions) AS a(action)
ON CONFLICT(code) DO NOTHING;

INSERT INTO public.app_roles(code,name) VALUES
  ('ASET_PENGELOLA','Pengelola Aset'),
  ('ASET_PETUGAS','Petugas Aset'),
  ('ASET_KEUANGAN','Keuangan Aset'),
  ('ASET_PIMPINAN','Pimpinan Aset'),
  ('PERSEDIAAN_PENGELOLA','Pengelola Persediaan'),
  ('PERSEDIAAN_PETUGAS','Petugas Persediaan')
ON CONFLICT(code) DO NOTHING;

WITH templates(role_code,codes) AS (VALUES
  ('ASET_PENGELOLA',ARRAY['assets.registry.read','assets.registry.manage','assets.registry.values','assets.registry.void','assets.events.read','assets.events.record','assets.events.approve','assets.depreciation.read','assets.depreciation.adjust','assets.labels.print','assets.reports.read','assets.reports.export']),
  ('ASET_PETUGAS',ARRAY['assets.registry.read','assets.events.read','assets.events.record','assets.depreciation.read','assets.labels.print']),
  ('ASET_KEUANGAN',ARRAY['assets.registry.read','assets.registry.values','assets.events.read','assets.depreciation.read','assets.depreciation.close','assets.depreciation.adjust','assets.reports.read','assets.reports.export','inventory.reports.read','inventory.reports.export']),
  ('ASET_PIMPINAN',ARRAY['assets.registry.read','assets.registry.values','assets.events.read','assets.depreciation.read','assets.reports.read','assets.reports.export']),
  ('PERSEDIAAN_PENGELOLA',ARRAY['inventory.items.read','inventory.items.manage','inventory.stock.read','inventory.stock.record','inventory.stock.adjust','inventory.reports.read','inventory.reports.export']),
  ('PERSEDIAAN_PETUGAS',ARRAY['inventory.items.read','inventory.stock.read','inventory.stock.record'])
)
INSERT INTO public.app_role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM templates t JOIN public.app_roles r ON r.code=t.role_code JOIN public.app_permissions p ON p.code=ANY(t.codes)
UNION ALL
SELECT r.id,p.id FROM public.app_roles r CROSS JOIN public.app_permissions p WHERE r.code='SUPER_ADMIN' AND p.module_code IN ('assets','inventory')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS portal.asset_import_batches (
  source_hash text PRIMARY KEY, approved_by text NOT NULL, cutoff_month text NOT NULL,
  totals jsonb NOT NULL, imported_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS portal.asset_import_rows (
  entity text NOT NULL, source_key text NOT NULL, payload_hash text NOT NULL,
  source_hash text NOT NULL REFERENCES portal.asset_import_batches(source_hash),
  PRIMARY KEY(entity,source_key)
);
ALTER TABLE portal.asset_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal.asset_import_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_import_batches,portal.asset_import_rows FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
