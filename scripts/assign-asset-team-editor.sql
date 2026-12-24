-- PR #68: versi SQL Editor Supabase dari scripts/assign-asset-team.sql, untuk komputer tanpa psql.
-- Jalankan HANYA setelah portal-api baru dan UI baru aktif, dengan persetujuan rilis.
-- 1. Ganti ketiga isian di bawah dengan nama lengkap, nomor pegawai, atau ID pegawai. Jangan simpan isiannya di repository publik.
-- 2. Tekan Run dengan terapkan = false. Hasilnya hanya pratinjau; tidak ada yang berubah.
-- 3. Bila daftarnya benar, ubah false menjadi true lalu Run sekali lagi. Simpan kolom id_penugasan untuk rollback.
-- Satu perintah, jadi berlaku semua atau tidak sama sekali. Aman diulang. Tidak membuat akun dan tidak mengubah role modul lain.
WITH isian AS (
 SELECT 'ISI PENGELOLA 1'::text AS pengelola_1,
        'ISI PENGELOLA 2'::text AS pengelola_2,
        'ISI PETUGAS SDM'::text AS petugas_sdm,
        false AS terapkan
), hari AS (
 SELECT (now() AT TIME ZONE 'Asia/Makassar')::date::text AS wita
), pegawai AS (
 SELECT e.id,e.employee_no,e.full_name,lower(regexp_replace(btrim(e.full_name),'\s+',' ','g')) AS kunci
 FROM portal.employees e CROSS JOIN hari
 WHERE e.is_active=1 AND (e.ended_on IS NULL OR e.ended_on>hari.wita)
), nominasi AS (
 SELECT n.urut,n.sebagai,n.role_code,btrim(n.dicari) AS dicari,p.id AS employee_id,p.full_name
 FROM isian CROSS JOIN LATERAL (VALUES
  (1,'Pengelola 1','ASET_PENGELOLA',isian.pengelola_1),
  (2,'Pengelola 2','ASET_PENGELOLA',isian.pengelola_2),
  (3,'Petugas SDM','ASET_PETUGAS',isian.petugas_sdm)) AS n(urut,sebagai,role_code,dicari)
 LEFT JOIN pegawai p ON p.id=btrim(n.dicari) OR p.employee_no=btrim(n.dicari)
  OR p.kunci=lower(regexp_replace(btrim(n.dicari),'\s+',' ','g'))
), tim_teknis AS (
 -- Koordinator dan staf Infrastruktur, MEP dan IT dengan penempatan utama yang masih berlaku; sama dengan assign-asset-team.sql.
 SELECT DISTINCT ep.employee_id FROM portal.employee_placements ep
 JOIN portal.positions p ON p.id=ep.position_id CROSS JOIN hari
 WHERE ep.is_primary=1 AND ep.valid_from<=hari.wita AND (ep.valid_to IS NULL OR ep.valid_to>=hari.wita)
  AND p.is_active=1 AND p.code IN ('BPB_S_P029','BPB_S_P030','BPB_S_P031','BPB_S_P061','BPB_S_P062','BPB_S_P063')
), sasaran AS (
 SELECT employee_id,role_code FROM nominasi WHERE role_code='ASET_PENGELOLA' AND employee_id IS NOT NULL
 UNION
 SELECT o.employee_id,'ASET_PETUGAS' FROM (
  SELECT employee_id FROM nominasi WHERE role_code='ASET_PETUGAS' AND employee_id IS NOT NULL
  UNION SELECT employee_id FROM tim_teknis) o
 WHERE NOT EXISTS (SELECT 1 FROM nominasi m WHERE m.role_code='ASET_PENGELOLA' AND m.employee_id=o.employee_id)
), daftar AS (
 SELECT p.id AS employee_id,p.full_name,s.role_code,r.id AS role_id,u.id AS user_id,
  EXISTS (SELECT 1 FROM public.app_user_roles x JOIN public.app_roles y ON y.id=x.role_id
   WHERE x.user_id=u.id AND y.code='SUPER_ADMIN' AND x.scope_kind='ALL') AS super_admin,
  EXISTS (SELECT 1 FROM public.app_user_roles x WHERE x.user_id=u.id AND x.role_id=r.id AND x.scope_kind='ALL') AS sudah_punya
 FROM sasaran s JOIN pegawai p ON p.id=s.employee_id
 LEFT JOIN public.app_users u ON u.employee_id=p.id AND u.status='ACTIVE'
 LEFT JOIN public.app_roles r ON r.code=s.role_code AND r.is_active
), masalah AS (
 SELECT urut,CASE WHEN count(employee_id)=0 THEN sebagai||' "'||dicari||'" tidak ditemukan di pegawai aktif'
   ELSE sebagai||' "'||dicari||'" cocok dengan '||count(employee_id)||' pegawai; pakai nomor pegawainya' END AS pesan
  FROM nominasi GROUP BY urut,sebagai,dicari HAVING count(employee_id)<>1
 UNION ALL
 SELECT 4,full_name||' diisi untuk lebih dari satu peran' FROM nominasi WHERE employee_id IS NOT NULL
  GROUP BY employee_id,full_name HAVING count(DISTINCT urut)>1
 UNION ALL
 SELECT DISTINCT 5,n.sebagai||' '||n.full_name||' belum punya akun portal aktif' FROM nominasi n
  WHERE n.employee_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.app_users u WHERE u.employee_id=n.employee_id AND u.status='ACTIVE')
 UNION ALL
 SELECT 6,full_name||' punya lebih dari satu akun aktif; periksa manual dahulu' FROM daftar
  GROUP BY employee_id,full_name HAVING count(DISTINCT user_id)>1
 UNION ALL
 SELECT 7,'Role '||c.code||' belum tersedia' FROM (VALUES ('ASET_PENGELOLA'),('ASET_PETUGAS')) AS c(code)
  WHERE NOT EXISTS (SELECT 1 FROM public.app_roles r WHERE r.code=c.code AND r.is_active)
), masuk AS (
 INSERT INTO public.app_user_roles(user_id,role_id,scope_kind)
 SELECT d.user_id,d.role_id,'ALL' FROM daftar d
 WHERE (SELECT terapkan FROM isian) AND NOT EXISTS (SELECT 1 FROM masalah)
  AND d.user_id IS NOT NULL AND NOT d.super_admin
 ON CONFLICT (user_id,role_id,scope_kind) DO NOTHING
 RETURNING id,user_id,role_id
)
SELECT hasil,nama,peran,id_penugasan FROM (
 SELECT 0 AS bagian,0 AS urut,CASE
   WHEN EXISTS (SELECT 1 FROM masalah) THEN 'DIBATALKAN: perbaiki isian di bawah. Belum ada yang berubah.'
   WHEN (SELECT terapkan FROM isian) THEN 'SELESAI: '||(SELECT count(*) FROM masuk)||' peran diberikan.'
   ELSE 'PRATINJAU: belum ada yang berubah.' END AS hasil,NULL::text AS nama,NULL::text AS peran,NULL::uuid AS id_penugasan
 UNION ALL
 SELECT 1,urut,pesan,NULL,NULL,NULL FROM masalah
 UNION ALL
 SELECT 2,CASE d.role_code WHEN 'ASET_PENGELOLA' THEN 0 ELSE 1 END,CASE
   WHEN d.user_id IS NULL THEN 'Belum punya akun aktif, dilewati'
   WHEN d.super_admin THEN 'Super Admin, tidak perlu peran tambahan'
   WHEN d.sudah_punya THEN 'Sudah punya peran ini'
   WHEN m.id IS NOT NULL THEN 'Peran diberikan'
   WHEN EXISTS (SELECT 1 FROM masalah) THEN 'Belum diproses'
   ELSE 'Akan diberi peran' END,d.full_name,d.role_code,m.id
  FROM daftar d LEFT JOIN masuk m ON m.user_id=d.user_id AND m.role_id=d.role_id
) laporan ORDER BY bagian,urut,nama;
