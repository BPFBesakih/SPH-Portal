-- PR #68: jalankan HANYA setelah portal-api baru dan UI baru aktif, dengan persetujuan rilis.
-- Gunakan psql -v manager_one=ID -v manager_two=ID -v sdm_officer=ID -f scripts/assign-asset-team.sql.
-- ID pegawai diberikan saat rilis (jangan simpan identitas/data pegawai di repository publik).
-- Mode baku ROLLBACK; hanya -v apply=true yang memberi akses permanen.
-- Tidak membuat akun baru, tidak mengubah role modul lain; amankan hasil RETURNING untuk rollback.
\set ON_ERROR_STOP on
\if :{?apply}
\else
\set apply false
\endif
BEGIN;
CREATE TEMP TABLE asset_team_target ON COMMIT DROP AS
WITH day AS (SELECT (now() AT TIME ZONE 'Asia/Makassar')::date::text AS wita),
managers AS (
 SELECT e.id FROM portal.employees e
 WHERE e.id IN (:'manager_one',:'manager_two')
), officers AS (
 SELECT e.id FROM portal.employees e
 WHERE e.id=:'sdm_officer'
 UNION
 SELECT ep.employee_id FROM portal.employee_placements ep
 JOIN portal.positions p ON p.id=ep.position_id
 CROSS JOIN day
 WHERE ep.is_primary=1 AND ep.valid_from<=day.wita AND (ep.valid_to IS NULL OR ep.valid_to>=day.wita)
 AND p.is_active=1 AND p.code IN ('BPB_S_P029','BPB_S_P030','BPB_S_P031','BPB_S_P061','BPB_S_P062','BPB_S_P063')
), targets AS (
 SELECT id AS employee_id,'ASET_PENGELOLA' AS role_code FROM managers
 UNION ALL SELECT id,'ASET_PETUGAS' FROM officers WHERE id NOT IN (SELECT id FROM managers)
)
SELECT DISTINCT e.id AS employee_id,e.full_name,u.id AS user_id,t.role_code,r.id AS role_id
 FROM targets t JOIN portal.employees e ON e.id=t.employee_id
 CROSS JOIN day
 LEFT JOIN public.app_users u ON u.employee_id=e.id AND u.status='ACTIVE'
 JOIN public.app_roles r ON r.code=t.role_code AND r.is_active
 WHERE e.is_active=1 AND (e.ended_on IS NULL OR e.ended_on>day.wita);

-- Tampilkan pula pegawai yang belum memiliki akun (tidak akan diberi role).
SELECT full_name,role_code,CASE WHEN user_id IS NULL THEN 'BELUM ADA AKUN AKTIF' ELSE 'AKUN AKTIF' END AS status
 FROM asset_team_target ORDER BY role_code,full_name;
-- Pastikan kedua pengelola dan petugas SDM yang dinominasikan benar-benar siap.
CREATE TEMP TABLE asset_team_expected_sdm ON COMMIT DROP AS SELECT :'sdm_officer'::text AS employee_id;
DO $$ BEGIN
 IF (SELECT count(DISTINCT employee_id) FROM asset_team_target WHERE role_code='ASET_PENGELOLA' AND user_id IS NOT NULL) <> 2
 THEN RAISE EXCEPTION 'Kedua Pengelola Aset harus memiliki akun aktif dan role harus tersedia'; END IF;
 IF NOT EXISTS (SELECT 1 FROM asset_team_target t JOIN asset_team_expected_sdm s ON s.employee_id=t.employee_id WHERE t.role_code='ASET_PETUGAS' AND t.user_id IS NOT NULL)
 THEN RAISE EXCEPTION 'Petugas SDM yang dipilih harus memiliki akun aktif'; END IF;
 IF EXISTS (SELECT employee_id FROM asset_team_target GROUP BY employee_id HAVING count(DISTINCT user_id)>1)
 THEN RAISE EXCEPTION 'Ada lebih dari satu akun aktif untuk pegawai target; verifikasi manual dahulu'; END IF;
END $$;

INSERT INTO public.app_user_roles(user_id,role_id,scope_kind)
SELECT DISTINCT user_id,role_id,'ALL' FROM asset_team_target
WHERE user_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.app_user_roles ur JOIN public.app_roles r ON r.id=ur.role_id
                  WHERE ur.user_id=asset_team_target.user_id AND r.code='SUPER_ADMIN' AND ur.scope_kind='ALL')
ON CONFLICT (user_id,role_id,scope_kind) DO NOTHING
RETURNING id,user_id,role_id,scope_kind;
\if :apply
COMMIT;
\else
ROLLBACK;
\endif
