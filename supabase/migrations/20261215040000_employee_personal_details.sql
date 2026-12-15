-- Data pribadi pegawai (SDM) — tabel terpisah dari `employees`.
--
-- Latar: data SDM dari HRIS lama (sdm-bpbesakih.com, PKS berakhir) dipindahkan ke portal supaya
-- portal memuat data pegawai selengkapnya. Dari 46 kolom laporan master pegawai HRIS, hanya
-- kolom di bawah ini yang benar-benar berisi informasi; sisanya kosong seluruhnya (Gelar, Level,
-- Lokasi Kerja, ID Absen, No. Telepon, No. KTP Expired), berisi satu nilai yang sama untuk semua
-- orang (Agama, Kewarganegaraan, Alamat KTP, Nama Bank), atau terisi di bawah 5% (ukuran baju,
-- celana, sepatu). Perbandingan lengkapnya: Project doc claude/perbandingan-data-pegawai-hris-portal.md.
--
-- MENGAPA TABEL TERPISAH, BUKAN KOLOM DI `employees`:
-- peran EMPLOYEE sudah memegang izin `hr.employees.read` (lib/auth.mjs), jadi setiap pegawai
-- berakun dapat membaca baris `employees`. Menaruh No. KTP, alamat, dan nomor rekening di sana
-- akan membuka data pribadi seluruh pegawai kepada semua pengguna portal. Tabel ini dijaga izin
-- `hr.employee_personal.*` yang hanya dipegang Super Admin dan Pengelola SDM.
--
-- Nomor rekening dan BPJS ikut disimpan atas keputusan pemilik portal 15 Desember 2026, meskipun
-- belum ada modul penggajian yang memakainya. Karena itu kolomnya hanya boleh dibaca lewat izin
-- di atas, dan setiap perubahan dicatat di `audit_events` oleh lapisan aplikasi.
--
-- Aditif, satu transaksi, aman dijalankan ulang. Tidak mengubah tabel mana pun yang sudah ada.
-- Cek kesehatan portal-api menuntut SETIAP tabel schema portal memakai RLS, jadi RLS di bawah
-- wajib ada (supabase/functions/portal-api/index.ts: rowsecurity = total).
BEGIN;
SET LOCAL search_path=portal,pg_catalog;

CREATE TABLE IF NOT EXISTS portal.employee_personal_details (
 -- Konvensi portal: setiap tabel memakai kolom `id`, supaya helper insert/update di lib/db.mjs
 -- (termasuk penguncian optimistis row_version) bisa dipakai apa adanya. Satu baris per pegawai
 -- dijaga oleh UNIQUE pada employee_id.
 id TEXT PRIMARY KEY,
 employee_id TEXT NOT NULL UNIQUE REFERENCES portal.employees(id),

 -- Identitas
 birth_date TEXT CHECK(birth_date IS NULL OR birth_date ~ '^\d{4}-\d{2}-\d{2}$'),
 gender TEXT CHECK(gender IS NULL OR gender IN('L','P')),
 marital_status TEXT CHECK(marital_status IS NULL OR length(marital_status) BETWEEN 1 AND 30),
 education TEXT CHECK(education IS NULL OR length(education) BETWEEN 1 AND 40),
 -- No. KTP (NIK kependudukan). HRIS memuat 210 baris 16 digit dan 1 baris 15 digit; yang 15 digit
 -- diterima supaya impor tidak gagal, dan ditandai untuk diperiksa SDM.
 national_id TEXT CHECK(national_id IS NULL OR national_id ~ '^[0-9]{15,16}$'),

 -- Alamat tempat tinggal sekarang. Alamat KTP tidak disimpan: di HRIS isinya satu teks yang sama
 -- untuk seluruh pegawai, dan kolom kelurahan/kecamatan/kota/provinsi KTP-nya kosong semua.
 address TEXT CHECK(address IS NULL OR length(address) BETWEEN 1 AND 300),
 village TEXT CHECK(village IS NULL OR length(village) BETWEEN 1 AND 80),
 district TEXT CHECK(district IS NULL OR length(district) BETWEEN 1 AND 80),
 city TEXT CHECK(city IS NULL OR length(city) BETWEEN 1 AND 80),
 province TEXT CHECK(province IS NULL OR length(province) BETWEEN 1 AND 80),

 -- Keuangan dan jaminan sosial. Belum dipakai fitur portal mana pun.
 tax_code TEXT CHECK(tax_code IS NULL OR tax_code ~ '^(TK|K|HB)/[0-9]$'),
 bpjs_employment TEXT CHECK(bpjs_employment IS NULL OR bpjs_employment ~ '^[0-9]{8,20}$'),
 bpjs_health TEXT CHECK(bpjs_health IS NULL OR bpjs_health ~ '^[0-9]{8,20}$'),
 bank_name TEXT CHECK(bank_name IS NULL OR length(bank_name) BETWEEN 1 AND 80),
 bank_account_no TEXT CHECK(bank_account_no IS NULL OR bank_account_no ~ '^[0-9][0-9.\-]{3,39}$'),

 -- Jejak asal data (mis. "Impor HRIS 15 Des 2026"), supaya isian impor bisa dibedakan dari isian
 -- manual SDM tanpa menambah tabel riwayat.
 notes TEXT CHECK(notes IS NULL OR length(notes) BETWEEN 1 AND 500),

 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL,
 created_by UUID REFERENCES public.app_users(id), updated_by UUID REFERENCES public.app_users(id));

-- Satu No. KTP hanya boleh dipakai satu pegawai. Di HRIS seluruh 211 nomornya memang unik, jadi
-- indeks ini sekaligus menangkap salah ketik yang menduplikasi nomor orang lain.
CREATE UNIQUE INDEX IF NOT EXISTS employee_personal_national_id
 ON portal.employee_personal_details(national_id) WHERE national_id IS NOT NULL;

ALTER TABLE portal.employee_personal_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.employee_personal_details FROM PUBLIC,anon,authenticated,service_role;

-- Katalog izin. Di cloud izin TIDAK diisi seedPermissions() seperti instalasi SQLite, melainkan
-- oleh migrasi seperti ini; tanpa bagian di bawah fiturnya tidak akan aktif di produksi.
INSERT INTO public.app_permissions(code,module_code,resource,action)
SELECT 'hr.employee_personal.'||a.action,'hr','hr.employee_personal',a.action
FROM unnest(ARRAY['read','manage']) AS a(action)
ON CONFLICT(code) DO NOTHING;

-- Pemegang izin: Super Admin (kontrol penuh atas seluruh portal — keputusan pemilik 19 Oktober
-- 2026, ditegaskan lagi 15 Desember 2026) dan Pengelola SDM, yang memang memegang seluruh izin
-- berawalan hr. selain cuti dan absensi. Peran Pegawai sengaja TIDAK diberi izin ini: justru
-- itu alasan data pribadi tidak ditaruh di tabel employees yang bisa dibaca peran tersebut.
INSERT INTO public.app_role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM public.app_roles r CROSS JOIN public.app_permissions p
WHERE r.code IN('SUPER_ADMIN','SDM') AND p.resource='hr.employee_personal'
ON CONFLICT DO NOTHING;

NOTIFY pgrst,'reload schema';
COMMIT;
