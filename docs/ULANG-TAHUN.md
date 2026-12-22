# Ucapan ulang tahun ("paparazzi")

**Status: di PR #67, belum dirilis.** Pegawai yang berulang tahun hari ini disorot di **Informasi Internal** dengan foto dan kilat kamera, dan tampil juga di halaman `/absen/` sesudah absen tercatat. Ucapannya muncul sendiri menurut tanggal WITA; SDM tidak perlu membuat pengumuman.

## Aturan

Keputusan pemilik 21 Desember 2026:

| Hal | Keputusan |
|---|---|
| Tanggal lahir | Dibaca dari **No. KTP** (tanggal pegawai perempuan dikurangi 40). Kolom tanggal lahir hanya cadangan bila No. KTP kosong, tidak 16 digit, atau tanggalnya tidak sah |
| Foto | Satu **selfie absen** dipilih acak |
| Halaman absen | Ucapan tampil di layar "tercatat", di bawah tombol Selesai |

Rincian pelaksanaannya:

- Hanya pegawai aktif. Lahir 29 Februari dirayakan 28 Februari pada tahun biasa.
- Daftar **Ulang tahun berikutnya** memuat 14 hari ke depan.
- Dashboard SDM dan Keamanan menampilkan satu baris di kartu Informasi Internal. Lonceng menampilkan satu butir sampai Informasi Internal dibuka hari itu.
- Foto yang terpilih sama untuk semua orang sepanjang hari. Selfie hari itu tidak ikut dipilih supaya fotonya tidak berganti setelah absen, dan absen yang disisihkan (salah nama) tidak dipakai.
- Pegawai tanpa foto yang memenuhi syarat tampil dengan inisial.
- Di HP, foto dipasang bila yang berulang tahun paling banyak tiga orang; selebihnya inisial.

## Privasi

- Server hanya mengirim nama, jabatan, serta tanggal dan bulan. **No. KTP, tahun lahir, dan umur tidak pernah dikirim**, juga kepada SDM lewat fitur ini.
- Foto hanya bisa dibuka pada hari ulang tahun orangnya, oleh akun portal atau HP absen yang aktif. Pembukaan foto ini tidak dicatat satu per satu di audit, berbeda dengan pembukaan selfie dari modul Absensi.
- Fotonya dipilih dari semua selfie absen yang masih tersimpan (masa simpan 90 hari). Kaki halaman `/absen/` tetap "Selfie dilihat atasan dan pengelola absensi." atas keputusan pemilik 21 Desember 2026; teks itu tidak menyebut pemakaian untuk ulang tahun, jadi pegawai diberi tahu di luar aplikasi bila diperlukan.
- Pegawai yang tidak berkenan memberi tahu SDM. SDM dan Super Admin membuka **Atur ucapan**: ganti foto, pakai inisial saja, atau jangan tampilkan. Pilihannya berlaku juga pada tahun berikutnya dan tercatat di audit (`BIRTHDAY_GREETING`).

## Bagian kode

| Bagian | Berkas |
|---|---|
| Aturan, pemilihan foto, rute portal | `lib/birthdays.mjs` |
| Aksi HP `birthdays` dan `birthday-photo` | `lib/attendance-form.mjs` |
| Kartu, baris dashboard, lonceng, Atur ucapan | `public/birthdays.js`, `public/mvp.css` |
| Ucapan di halaman absen | `public/absen/absen-birthday.js` |
| Tambalan `portal-api` | `scripts/build-birthdays-deploy.mjs` |
| Uji | `tests/birthdays.test.mjs`, `scripts/verify-birthdays-ui.mjs` |

| Metode | Rute | Siapa |
|---|---|---|
| `GET` | `birthdays` | Semua akun; daftar yang disembunyikan hanya untuk SDM/Super Admin |
| `GET` | `birthdays/<id>/photo` | Semua akun, hanya untuk yang berulang tahun hari ini |
| `PATCH` | `birthdays/<id>` | SDM/Super Admin: `{mode:"photo"\|"initials"\|"hidden"}` atau `{shuffle:true}` |

**Tanpa migrasi.** Pengaturannya satu baris `birthday_greetings` di `portal.app_settings`.

## Rilis

Bersama bagian lain PR #67, dengan urutan:

1. Migrasi `20261221120000_attendance_permit_requests.sql` (pengajuan Izin; tidak terkait ulang tahun).
2. Edge `attendance-form`, SHA-256 `43e4d8089977c01da1b0c7ade3502a7670d48cd31ad2c3061f5f2de5d05b6fa8`.
3. Edge `portal-api`, SHA-256 `dc69fd8f1d5b50a36dea2d0b0ce76cedf37bbfb280b298f98b8999536b6f5535`. Paket ini ditambal di atas snapshot PR #67 `7d7223fcea084326ff69373b15449dd3c7bf2068cf3be0c47d72e3abb8e21f24`, lalu modul Absensinya dibangkitkan ulang 22 Desember 2026 (`docs/ABSENSI.md`). Bila versi yang tayang berbeda dari master, tambal ulang dari versi itu.
4. Merge PR (halaman portal dan `/absen/`, cache `sph-absen-v1.8.0`).

Edge lama dengan halaman baru, atau sebaliknya, tetap aman: ucapannya hanya tidak tampil.

**Mematikan tanpa rollback kode:** tidak ada sakelar tunggal; sembunyikan per orang lewat **Atur ucapan**. **Rollback:** kembalikan kedua Edge dan Pages ke versi sebelumnya. Baris `birthday_greetings` boleh dibiarkan.

## Uji

```
node --test tests/birthdays.test.mjs
PLAYWRIGHT_MODULE=/path/ke/playwright node scripts/verify-birthdays-ui.mjs [folder-tangkapan-layar]
```
