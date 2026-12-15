# Data pribadi pegawai

Bagian **Data pribadi** di profil pegawai menyimpan data kependudukan, alamat, dan data keuangan
pegawai yang sebelumnya hanya ada di HRIS lama (`sdm-bpbesakih.com`, PKS berakhir November 2026).

## Mengapa tabel terpisah

Peran **Pegawai** (`EMPLOYEE`) memegang izin `hr.employees.read`, jadi setiap pegawai berakun dapat
membaca baris tabel `employees`. Kalau No. KTP, alamat, dan nomor rekening ditaruh di sana, data
pribadi seluruh pegawai terbuka bagi semua pengguna portal.

Karena itu data ini berada di tabel `employee_personal_details` (satu baris per pegawai) dan dijaga
izin tersendiri, `hr.employee_personal.*`. Rute profil pegawai hanya menyertakan bidang `personal`
bila pengguna memegang `hr.employee_personal.read`; bila tidak, bidang itu **tidak dikirim sama
sekali**, bukan dikirim kosong.

## Izin

| Izin | Keterangan |
|---|---|
| `hr.employee_personal.read` | Melihat bagian Data pribadi di profil pegawai |
| `hr.employee_personal.manage` | Mengubah isinya |

Pemegangnya: **Super Admin** (kontrol penuh atas seluruh portal — keputusan pemilik 19 Oktober 2026,
ditegaskan lagi 15 Desember 2026) dan **Pengelola SDM** (`SDM`), yang memang menerima seluruh izin
berawalan `hr.` selain cuti dan absensi. Peran Pegawai, Koordinator, dan Petugas tidak menerimanya.

Di instalasi SQLite izin dibuat `seedPermissions()` dari `resourceActions` di `lib/auth.mjs`. Di
cloud, izin dibuat migrasi `20261215040000_employee_personal_details.sql`; tanpa bagian itu fiturnya
tidak aktif di produksi.

## Kolom

| Kelompok | Kolom | Catatan |
|---|---|---|
| Identitas | `birth_date`, `gender`, `marital_status`, `education`, `national_id` | `gender` hanya `L`/`P`; `national_id` 15–16 digit dan unik antarpegawai |
| Alamat | `address`, `village`, `district`, `city`, `province` | Alamat tempat tinggal sekarang |
| Keuangan | `tax_code`, `bpjs_employment`, `bpjs_health`, `bank_name`, `bank_account_no` | Belum dipakai fitur portal mana pun; disimpan atas keputusan pemilik 15 Desember 2026 |
| Jejak | `notes` | Mis. "Impor HRIS 15 Des 2026", untuk membedakan isian impor dari isian manual |

Seluruh kolom boleh kosong: data HRIS lama memang tidak lengkap. `marital_status` dan `education`
sengaja teks bebas, bukan daftar pilihan, supaya nilai di luar daftar HRIS tidak terhapus saat
disimpan ulang.

### Yang sengaja tidak disimpan

Dari 46 kolom laporan master pegawai HRIS, hanya kolom di atas yang berisi informasi. Yang tidak
diambil, dengan alasannya:

- **kosong seluruhnya di HRIS**: Gelar Depan, Gelar Belakang, Level Code, Level Name, Lokasi Kerja,
  ID Absen, No. Telepon, No. KTP Expired, serta kelurahan/kecamatan/kota/provinsi KTP;
- **satu nilai yang sama untuk semua pegawai** (nol informasi): Agama, Kewarganegaraan, Alamat KTP,
  Nama Bank;
- **terisi di bawah 5%**: Ukuran Baju (8 dari 211), Ukuran Celana (9), Ukuran Sepatu (5);
- **turunan**, dihitung bukan disimpan: Umur, Masa Kerja;
- **lebih kasar daripada data portal**: Jabatan dan Bagian HRIS. Penempatan portal jauh lebih rinci
  dan sudah dipakai Cuti, Absensi, dan Pengadaan.

Perbandingan lengkapnya ada di Project doc `claude/perbandingan-data-pegawai-hris-portal.md`.

## Jejak audit dan privasi

Setiap penyimpanan mencatat `PERSONAL_CREATED` atau `PERSONAL_UPDATED` di `audit_events` berisi
**nama kolom yang berubah saja, tanpa isinya** — nomor KTP dan nomor rekening tidak pernah masuk
jejak audit.

Ekspor Excel daftar pegawai (`hr.employees.export`) dibangun di sisi klien dari rute daftar
`GET /employees`, yang tidak menyentuh tabel ini, jadi data pribadi tidak ikut terekspor.

## Rute

| Metode | Rute | Izin |
|---|---|---|
| `GET` | `employees/<id>` | `hr.employees.read`; bidang `personal` ikut bila `hr.employee_personal.read` |
| `PATCH` | `employees/<id>/personal` | `hr.employee_personal.manage` |

`PATCH` bersifat sebagian: kolom yang tidak dikirim tidak berubah. Baris dibuat saat pertama kali
disimpan; pembaruan berikutnya wajib menyertakan `row_version` supaya dua penyunting tidak saling
menimpa.
Respons simpan berisi `id` dan `row_version`. Untuk membaca nilai, gunakan rute profil dengan izin baca.
Kirim nomor identitas, BPJS, dan rekening sebagai teks agar nol di depan tersimpan. Nilai JSON `null` mengosongkan kolom.

## Pengujian

- `tests/employee-personal.test.mjs` — SQLite: hak akses, validasi, No. KTP ganda, isi audit,
  penguncian versi.
- `scripts/verify-employee-personal-postgres.mjs` — PostgreSQL sementara (PGlite) dengan seluruh
  migrasi: RLS tanpa grant, katalog izin dan pemberiannya, migrasi dijalankan dua kali, CHECK,
  keunikan, serta rute lewat modul `hr.mjs` hasil generator yang dipakai portal-api.

```
node scripts/verify-employee-personal-postgres.mjs
```
