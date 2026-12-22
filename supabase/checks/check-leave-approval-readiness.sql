-- Read-only release preflight for PR #67. Run in SQL Editor as an authorized SDM/IT operator.
-- Lists affected active employees; no user account, placement, device or leave is modified.
WITH params AS (
 SELECT (now() AT TIME ZONE 'Asia/Makassar')::date::text AS day
), accounts AS (
 SELECT DISTINCT employee_id FROM public.app_users
 WHERE status='ACTIVE' AND employee_id IS NOT NULL
), people AS (
 SELECT e.id,e.employee_no,e.full_name,e.employment_status,e.is_active,
        count(ep.id) AS placements,
        min(ep.supervisor_employee_id) AS boss_id,min(p.name) AS position_name
 FROM portal.employees e CROSS JOIN params t
 LEFT JOIN portal.employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1
   AND ep.valid_from<=t.day AND (ep.valid_to IS NULL OR ep.valid_to>=t.day)
 LEFT JOIN portal.positions p ON p.id=ep.position_id
 GROUP BY e.id,e.employee_no,e.full_name,e.employment_status,e.is_active
), route AS (
 SELECT e.id,e.employee_no,e.full_name,e.employment_status,
   EXISTS(SELECT 1 FROM portal.attendance_devices d WHERE d.owner_employee_id=e.id AND d.kind='PERSONAL' AND d.status='ACTIVE') AS registered_phone,
   (e.employment_status IN ('Pegawai Kontrak (PKWT)','Pegawai Probation')) AS leave_eligible,
   b.id AS first_id,b.full_name AS first_name,(a.employee_id IS NOT NULL) AS first_account_active,
   c.id AS second_id,c.full_name AS second_name,(ac.employee_id IS NOT NULL) AS second_account_active,
   COALESCE(b.position_name ~* '^(Kepala Badan|Pimpinan)([^[:alnum:]_]|$)',false) AS first_is_leader,
   COALESCE(e.position_name ~* '^Kepala Bidang([^[:alnum:]_]|$)',false) AS employee_is_head,
   COALESCE(e.placements=1 AND b.is_active=1 AND b.placements<=1 AND b.id<>e.id,false) AS valid_first,
   COALESCE(c.is_active=1 AND c.placements<=1 AND c.id<>b.id AND c.id<>e.id,false) AS valid_second
 FROM people e LEFT JOIN people b ON b.id=e.boss_id
 LEFT JOIN people c ON c.id=b.boss_id
 LEFT JOIN accounts a ON a.employee_id=b.id
 LEFT JOIN accounts ac ON ac.employee_id=c.id
 WHERE e.is_active=1
), readiness AS (
 SELECT *,
   valid_first AND (NOT employee_is_head OR first_is_leader) AND (first_is_leader OR valid_second) AS valid_leave_route,
   valid_first AND first_account_active AS permit_ready,
   valid_first AND first_account_active AND (NOT employee_is_head OR first_is_leader)
     AND (first_is_leader OR (valid_second AND second_account_active)) AS leave_ready
 FROM route
)
SELECT employee_no,full_name,employment_status,registered_phone,
 first_name,first_account_active,
 CASE WHEN NOT first_is_leader AND NOT employee_is_head THEN second_name END AS second_name,
 CASE WHEN NOT first_is_leader AND NOT employee_is_head THEN second_account_active END AS second_account_active,
 permit_ready,leave_eligible,leave_ready,
 CASE WHEN NOT valid_first THEN 'Periksa penempatan/atasan langsung'
      WHEN leave_eligible AND NOT valid_leave_route THEN 'Periksa jenjang cuti'
      WHEN NOT first_account_active THEN 'Aktifkan akun atasan langsung'
      WHEN leave_eligible AND NOT leave_ready THEN 'Aktifkan akun atasan tahap berikutnya' END AS tindak_lanjut
FROM readiness
WHERE (registered_phone AND NOT permit_ready) OR (leave_eligible AND NOT leave_ready)
ORDER BY first_name NULLS LAST,full_name;
