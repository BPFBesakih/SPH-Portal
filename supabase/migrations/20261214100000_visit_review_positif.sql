-- Pengelolaan Kunjungan — potongan baru dan menu Review (keputusan pemilik 14 Desember 2026).
--
--   1. Potongan: ID-Card −20, Seragam −30 dengan DUA pilihan saja (Seragam Sesuai / Seragam
--      Tidak Sesuai), Etika sampai −50. Jumlah ketiganya tepat 100, jadi nilai pengantaran
--      terendah tetap 0. Aturan baru dipasang berlaku Januari 2027 karena aturan bulan berjalan
--      tidak boleh bergeser di tengah jalan. "Kurang lengkap" tidak ditawarkan lagi di HP pos,
--      tetapi tetap diterima dari HP yang belum diperbarui; mulai aturan baru potongannya
--      disamakan dengan "tidak sesuai" (pot_kurang = pot_tidak = 30).
--   2. Ambang layak reward ditiadakan. Kolom `ambang` TIDAK dihapus supaya riwayat dan rollback
--      tetap utuh; portal hanya berhenti memakainya.
--   3. Menu Review di portal: review positif (+200 poin bila disetujui) dan review negatif
--      (−50) dari kartu QR di pos atau pengaduan langsung wisatawan, plus komplain. Diisi
--      manual staff Pengelolaan Kunjungan (sumber 'portal') dan masuk satu daftar dengan
--      catatan dari HP pos; keduanya tetap diputuskan Pengelola sebelum berdampak ke nilai.
--   4. Komplain yang disetujui menghapus PEROLEHAN NILAI guide pada minggu Senin–Minggu tanggal
--      kejadian (sebelumnya: nilai satu bulan penuh dihapus). Tidak ada kolom baru untuk ini —
--      portal menghitungnya dari tanggal kejadian komplain yang disetujui.
--
-- Aditif dan aman dijalankan ulang. Jalankan SESUDAH 20261123100000_visit_guest_reports.sql.
-- guide-form dan portal-api versi sebelumnya tetap berjalan: kolom baru punya DEFAULT, dan
-- CHECK yang dilonggarkan tetap dipenuhi setiap baris lama.
BEGIN;
SET LOCAL search_path=portal,pg_catalog;

-- 1. Etika sampai −50. CHECK bernama sejak migrasi 20261117090000; yang tanpa nama (instalasi
-- lebih lama) dicari lewat kolomnya, seperti migrasi itu.
ALTER TABLE portal.visit_evaluations DROP CONSTRAINT IF EXISTS visit_evaluations_etika_range;
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT con.conname FROM pg_constraint con
  JOIN pg_attribute att ON att.attrelid=con.conrelid AND att.attname='etika'
  WHERE con.conrelid='portal.visit_evaluations'::regclass AND con.contype='c' AND con.conkey=ARRAY[att.attnum]
 LOOP
  EXECUTE format('ALTER TABLE portal.visit_evaluations DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE portal.visit_evaluations ADD CONSTRAINT visit_evaluations_etika_range CHECK(etika BETWEEN -50 AND 10);

-- 1b. Batas bawah Etika disimpan per bulan berlaku, supaya pelonggaran menjadi −50 tidak
-- menggeser plafon potongan (dan karenanya nilai) bulan-bulan sebelumnya.
ALTER TABLE portal.visit_score_rules ADD COLUMN IF NOT EXISTS etika_min INTEGER NOT NULL DEFAULT -10;
ALTER TABLE portal.visit_score_rules DROP CONSTRAINT IF EXISTS visit_score_rules_etika_min;
ALTER TABLE portal.visit_score_rules ADD CONSTRAINT visit_score_rules_etika_min CHECK(etika_min BETWEEN -50 AND 0);
-- Plafon gabungan ikut memakai etika_min. CHECK lama tanpa nama dicari dari definisinya.
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT conname FROM pg_constraint
  WHERE conrelid='portal.visit_score_rules'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%pot_teguran%' AND pg_get_constraintdef(oid) LIKE '%100%'
 LOOP
  EXECUTE format('ALTER TABLE portal.visit_score_rules DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE portal.visit_score_rules DROP CONSTRAINT IF EXISTS visit_score_rules_plafon;
ALTER TABLE portal.visit_score_rules ADD CONSTRAINT visit_score_rules_plafon
 CHECK(pot_id+pot_tidak+2*pot_teguran-etika_min<=100);

-- 2. Jenis temuan: tambah 'positif' (review positif wisatawan).
ALTER TABLE portal.visit_finding_types DROP CONSTRAINT IF EXISTS visit_finding_types_jenis;
ALTER TABLE portal.visit_finding_types ADD CONSTRAINT visit_finding_types_jenis
 CHECK(jenis IN('teguran','berat','apresiasi','positif','review','komplain'));

INSERT INTO portal.visit_finding_types(id,jenis,label,urut,perlu_catatan,created_at,updated_at,row_version)
SELECT t.id,t.jenis,t.label,t.urut,1,s.stamp,s.stamp,1
FROM (VALUES
 ('positif-ramah','positif','Ramah dan sopan',10),
 ('positif-penjelasan','positif','Penjelasan jelas dan menarik',20),
 ('positif-membantu','positif','Sangat membantu wisatawan',30),
 ('positif-tepat-waktu','positif','Tepat waktu dan tertib',40),
 ('positif-lain','positif','Pujian lain (tulis di keterangan)',90)) AS t(id,jenis,label,urut)
CROSS JOIN (SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS stamp) AS s
ON CONFLICT(id) DO NOTHING;

-- 3. Besar dampak review: potongan negatif 50, poin positif 200. Hanya bawaan lama (5) yang
-- diganti, supaya angka yang sudah disetel Pengelola sendiri tidak ikut tertimpa.
ALTER TABLE portal.visit_form_settings ADD COLUMN IF NOT EXISTS poin_positif INTEGER NOT NULL DEFAULT 200 CHECK(poin_positif BETWEEN 1 AND 1000);
ALTER TABLE portal.visit_form_settings ALTER COLUMN pot_review SET DEFAULT 50;
UPDATE portal.visit_form_settings SET pot_review=50 WHERE id=1 AND pot_review=5;
-- Petunjuk seragam ikut dua pilihan. Hanya teks bawaan lama yang diganti.
UPDATE portal.visit_form_settings SET petunjuk_seragam=
 'Seragam Sesuai = semua atribut seragam guide sesuai aturan. Seragam Tidak Sesuai = ada atribut yang kurang atau tidak memakai seragam guide (mis. baju kaos). Dicek dengan cara yang sama di Pos 1 dan Pos 3.'
 WHERE id=1 AND petunjuk_seragam LIKE 'Lengkap = semua atribut seragam guide sesuai aturan.%';

-- 4. Catatan wisatawan: sumber isian, poin review positif, dan jenis 'positif'.
ALTER TABLE portal.visit_guest_reports ADD COLUMN IF NOT EXISTS sumber TEXT NOT NULL DEFAULT 'pos';
ALTER TABLE portal.visit_guest_reports ADD COLUMN IF NOT EXISTS tambahan INTEGER;
ALTER TABLE portal.visit_guest_reports DROP CONSTRAINT IF EXISTS visit_guest_reports_sumber;
ALTER TABLE portal.visit_guest_reports ADD CONSTRAINT visit_guest_reports_sumber CHECK(sumber IN('pos','portal'));
ALTER TABLE portal.visit_guest_reports DROP CONSTRAINT IF EXISTS visit_guest_reports_tambahan;
ALTER TABLE portal.visit_guest_reports ADD CONSTRAINT visit_guest_reports_tambahan CHECK(tambahan IS NULL OR tambahan BETWEEN 1 AND 1000);
-- Isian manual staff tidak datang dari tautan pos, jadi link_id boleh kosong.

-- CHECK jenis dan jenis_awal tanpa nama (nama buatan PostgreSQL): cari lewat kolomnya.
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT con.conname FROM pg_constraint con
  JOIN pg_attribute att ON att.attrelid=con.conrelid AND att.attname IN('jenis','jenis_awal')
  WHERE con.conrelid='portal.visit_guest_reports'::regclass AND con.contype='c' AND con.conkey=ARRAY[att.attnum]
 LOOP
  EXECUTE format('ALTER TABLE portal.visit_guest_reports DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE portal.visit_guest_reports DROP CONSTRAINT IF EXISTS visit_guest_reports_jenis;
ALTER TABLE portal.visit_guest_reports DROP CONSTRAINT IF EXISTS visit_guest_reports_jenis_awal;
ALTER TABLE portal.visit_guest_reports ADD CONSTRAINT visit_guest_reports_jenis CHECK(jenis IN('positif','review','komplain'));
ALTER TABLE portal.visit_guest_reports ADD CONSTRAINT visit_guest_reports_jenis_awal CHECK(jenis_awal IN('positif','review','komplain'));

-- CHECK gabungan "review yang disetujui wajib punya potongan": dicari dari definisinya, lalu
-- dipasang ulang bersama pasangannya untuk review positif.
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT conname FROM pg_constraint
  WHERE conrelid='portal.visit_guest_reports'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%potongan IS NOT NULL%'
 LOOP
  EXECUTE format('ALTER TABLE portal.visit_guest_reports DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE portal.visit_guest_reports DROP CONSTRAINT IF EXISTS visit_guest_reports_potongan_wajib;
ALTER TABLE portal.visit_guest_reports DROP CONSTRAINT IF EXISTS visit_guest_reports_tambahan_wajib;
ALTER TABLE portal.visit_guest_reports ADD CONSTRAINT visit_guest_reports_potongan_wajib
 CHECK((status='disetujui' AND jenis='review')=(potongan IS NOT NULL));
ALTER TABLE portal.visit_guest_reports ADD CONSTRAINT visit_guest_reports_tambahan_wajib
 CHECK((status='disetujui' AND jenis='positif')=(tambahan IS NOT NULL));

-- 5. Aturan nilai baru, berlaku mulai Januari 2027. `ambang` dibawa dari aturan sebelumnya
-- karena kolomnya NOT NULL dan tidak dipakai lagi.
INSERT INTO portal.visit_score_rules(berlaku_mulai,pot_id,pot_kurang,pot_tidak,pot_teguran,etika_min,ambang,minimal,created_at)
SELECT '2027-01',20,30,30,0,-50,
 coalesce((SELECT ambang FROM portal.visit_score_rules WHERE berlaku_mulai<='2027-01' ORDER BY berlaku_mulai DESC LIMIT 1),95),
 coalesce((SELECT minimal FROM portal.visit_score_rules WHERE berlaku_mulai<='2027-01' ORDER BY berlaku_mulai DESC LIMIT 1),10),
 to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
ON CONFLICT(berlaku_mulai) DO NOTHING;

COMMENT ON COLUMN portal.visit_guest_reports.sumber IS 'pos = recorded on the pos phone app; portal = entered by Kunjungan staff in the portal Review menu.';
COMMENT ON COLUMN portal.visit_guest_reports.tambahan IS 'Points added to the guide month score when a positive review is approved; frozen at decision time.';
COMMENT ON COLUMN portal.visit_score_rules.ambang IS 'No longer used since 14 December 2026 (reward threshold dropped); kept for history and rollback.';

NOTIFY pgrst,'reload schema';
COMMIT;
