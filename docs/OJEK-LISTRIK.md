# Modul Ojek Listrik

**Dibuat 19 Desember 2026; alur diubah 20 Desember 2026 (UTC+8).** Layanan ojek motor listrik kawasan: 15 motor, masing-masing dipegang satu staf kantor sebagai pengemudi. Pengemudi masuk antrean dengan memindai QR di layar halte Manik Mas, penumpang membeli tiket lewat QR tetap, tiket lunas langsung mendapat pengemudi terdepan, dan perjalanan selesai dengan pindai QR di Padma Bhuana yang hanya sah di lokasi itu. Dibangun pada cabang `codex/ojek-listrik` (PR #66) di atas master `40d811f`. **Belum dirilis.**

## 1. Alur

**Pengemudi (staf kantor, akun SPH-Portal sendiri)**

1. Buka SPH-Portal → Ojek Listrik → **Mode Pengemudi** → **Masuk antrean**, lalu pindai QR antre di layar halte Manik Mas. QR itu berganti otomatis tiap pukul 00.00 WITA. Server memeriksa QR hari ini, lokasi HP dalam radius halte, dan motor aktif. Urutan mengantar = urutan pindai. Ini terpisah dari Absensi pegawai.
2. Begitu ada tiket lunas, pengemudi terdepan langsung ditugaskan. Nama dan nomor pelatnya tampil di HP penumpang dan di layar halte; HP pengemudi bergetar.
3. Pengemudi memindai **QR tiket** di HP penumpang (cadangan: ketik nomor tiket + kode naik 6 angka). Server memeriksa tiket lunas, belum dipakai, dan memang ditugaskan kepadanya. QR tiket hanya sekali pakai.
4. Di Padma Bhuana pengemudi memindai **QR selesai** yang ditempel di halte. Selesai hanya sah bila QR benar **dan** lokasi HP dalam radius halte; jarak dan akurasinya tercatat.
5. Pengemudi kembali ke Manik Mas lalu memindai QR antre lagi. Ia tidak otomatis masuk antrean saat selesai, supaya penumpang tidak ditugaskan ke pengemudi yang masih di jalan.
6. Pengemudi dapat mengubah statusnya sendiri: Istirahat, Isi daya, Servis, Selesai bertugas (keluar antrean).

**Penumpang (tanpa login, `/ojek/`)**

1. Memindai QR tetap pemesanan di self-kiosk dan titik strategis. QR ini tidak berganti.
2. Melihat satu kartu rute: Manik Mas → Padma Bhuana, tarif, perkiraan waktu, titik jemput dan turun, jumlah motor siap, dan aturan singkat. Halaman dwibahasa (Indonesia/Inggris, otomatis mengikuti bahasa HP).
3. Membayar. **Sementara** masih QRIS statis yang dicocokkan petugas (bagian 3); integrasi pembayaran otomatis menyusul (bagian 9).
4. Setelah lunas: QR sekali pakai, kode naik, nama pengemudi, dan nomor pelat. Satu tiket untuk satu penumpang dan satu motor; rombongan membeli tiket masing-masing.

**Layar halte dan dasbor**

- **Layar halte** (`/ojek/layar.html`, tablet/TV di Manik Mas, tanpa login): QR antre hari ini, antrean pengemudi, penjemputan, perjalanan, pengemudi yang kembali, dan QR pemesanan untuk penumpang. Tanpa data uang. Dimuat ulang tiap 10 detik dan menjaga layar tetap menyala.
- **Dasbor** (portal): jumlah motor per status, antrean per halte, penjemputan dengan batas waktu, perjalanan berjalan dengan durasi, tiket lunas tanpa pengemudi, rekap pengemudi hari ini, dan peringatan. Angka uang (tarif selesai dan bagi hasil hari ini) hanya untuk akun dengan izin keuangan. Dimuat ulang tiap 10 detik.

## 2. Ruang kerja dan hak akses

| Menu | Rute | Izin |
|---|---|---|
| Dasbor | `ojek-dashboard` | `ojek.operations.manage` atau `ojek.finance.manage` |
| Mode Pengemudi | `ojek-driver` | `ojek.driver.use` |
| Operasional Halte | `ojek` | `ojek.operations.manage` |
| Perjalanan | `ojek-history` | `ojek.operations.manage` |
| Pengemudi & Armada | `ojek-fleet` | `ojek.settings.manage` |
| Halte, Rute & Tarif | `ojek-settings` | `ojek.settings.manage` |
| Pembayaran & Bagi Hasil | `ojek-finance` | `ojek.finance.manage` |

Role: **Pengelola Ojek Listrik** (`OJEK_PENGELOLA`: operasional, pengaturan, keuangan), **Petugas Halte Ojek Listrik** (`OJEK_PETUGAS`: operasional), **Keuangan Ojek Listrik** (`OJEK_KEUANGAN`: keuangan), **Pengemudi Ojek Listrik** (`OJEK_PENGEMUDI`: `ojek.driver.use`). Super Admin menerima keempat izin sesuai keputusan 19 Oktober 2026.

Izin `ojek.*` hanya berlaku pada cakupan **ALL**, kecuali `ojek.driver.use` yang boleh juga **SELF** (Diri sendiri): pengemudi hanya bekerja dengan motor yang dipasangkan ke pegawainya. Pemberian dengan cakupan lain tidak muncul di `/portal/me` dan ditolak server.

## 3. Data dan aturan

Tabel (skema `portal`, RLS aktif, tanpa grant ke klien): `ojek_stops`, `ojek_routes`, `ojek_units`, `ojek_drivers`, `ojek_orders`, `ojek_moves`, `ojek_booking_quota`.

**Halte.** Wantilan Manik Mas = halte keberangkatan; Padma Bhuana, Batu Madeg, Pedarman = titik turun. Setiap halte punya titik lokasi (lintang, bujur) dan radius pindai (bawaan 75 m), diatur di menu Halte, Rute & Tarif → **Titik & jenis** (tombol "Pakai lokasi HP saya sekarang" saat berdiri di halte). Halte keberangkatan juga punya jam layanan, QRIS, kapasitas penumpang menunggu pengemudi, dan **batas waktu menjemput** (bawaan 10 menit). Pemesanan baru bisa dibuka bila QRIS, nama merchant, dan titik lokasi sudah diisi (juga dijaga constraint basis data), dan ada rute aktif yang titik halte tujuannya sudah diatur. Menambah halte atau rute baru masih lewat SQL.

**Rute dan tarif.** Aktif: Manik Mas → Padma Bhuana Rp10.000. Rute balik Padma Bhuana → Manik Mas disimpan nonaktif; Manik Mas → Batu Madeg/Pedarman Rp15.000 nonaktif. Rute hanya bisa aktif bila halte asalnya halte keberangkatan dan titik lokasi halte tujuannya sudah diatur. Rute aktif bawaan menuju Padma Bhuana tidak dijual sebelum titik Padma Bhuana diatur; halaman tamu dan pemesanan juga menyaring rute yang halte tujuannya tanpa titik lokasi. Tiket menyimpan tarif saat dipesan.

**Motor dan pengemudi.** Motor punya kode dan nomor pelat (unik; tampil di tiket). Pengemudi = pegawai portal (satu pegawai satu motor aktif, satu motor satu pengemudi aktif), dengan nama tampil opsional. Pegawai pada data pengemudi **tidak dapat diganti** (dijaga aplikasi dan trigger `ojek_driver_identity`): untuk mengganti orang pada sebuah motor, nonaktifkan pengemudi lama lalu tambahkan pengemudi baru. Dengan begitu rekap bagi hasil per data pengemudi selalu milik satu orang. Pegawai itu juga perlu role Pengemudi Ojek Listrik di Akun Pengguna. Kartu QR identitas pengemudi tetap ada sebagai cadangan bila HP-nya bermasalah.

**QR.** Semua QR berawalan `SPHOJEK|`:

| QR | Isi | Berlaku |
|---|---|---|
| Antre | `SPHOJEK\|ANTRE\|<halte>\|<tanggal WITA>\|<segel>` | hari itu saja; tampil di layar halte |
| Selesai | `SPHOJEK\|SELESAI\|<halte>\|<segel>` | tetap; dicetak dan ditempel di halte tujuan |
| Tiket | `SPHOJEK\|TIKET\|OJ-00001\|<kode naik>` | sekali pakai, hanya untuk pengemudi yang ditugaskan |

Segel = HMAC-SHA256 dari kunci rahasia acak per halte (`qr_secret`, dibuat migrasi) dan versi QR. **Ganti kode QR** menaikkan versi sehingga QR selesai yang tercetak dan QR antre hari ini halte itu langsung tidak berlaku.

**Lokasi.** Pindai antre dan pindai selesai wajib menyertakan lokasi HP: akurasi paling buruk ±100 m, umur lokasi paling lama 2 menit, dan jarak ke titik halte tidak lebih dari radiusnya. Bila GPS tetap gagal, petugas dapat menyelesaikan dengan alasan wajib.

**Antrean dan penugasan.** Setiap perubahan menjalankan penugasan: tiket lunas paling awal (yang belum mendapat pengemudi) dipasangkan dengan pengemudi terdepan di halte keberangkatannya. Pengemudi yang sedang menjemput tetap memegang urutannya.
- **Penumpang tidak datang:** setelah batas waktu menjemput, pengemudi menekan "Penumpang tidak datang". Tiket menunggu penumpang menekan "Saya sudah di titik jemput" (atau petugas), dan pengemudi kembali ke urutan terdepan.
- **Pengemudi tidak ada:** setelah batas waktu yang sama, penumpang dapat menekan "Minta pengemudi lain" (atau petugas: Alihkan pengemudi). Tiket pindah ke pengemudi berikutnya; pengemudi yang tidak ada menjadi Istirahat dan harus memindai QR antre lagi.
- **Pembatalan** tiket yang sudah ditugaskan mengembalikan pengemudi ke urutannya.

**Hari baru.** Tepat pukul 00.00 WITA, pg_cron (job `portal-ojek-daily-reset`) menjalankan fungsi `portal.ojek_reset_stale_day()`: antrean dan status pengemudi kemarin dikosongkan (menjadi Selesai bertugas), dan tiket lunas kemarin yang tidak pernah dijemput dibatalkan lalu masuk antrean pengembalian dana. Bila jadwal itu terlambat, setiap perubahan Ojek (dari menu mana pun, termasuk Pengemudi & Armada, pengaturan, dan pemesanan tamu) menjalankan fungsi yang sama lebih dulu. Sampai pengosongan berjalan pun, semua tampilan sudah memperlakukan data kemarin seperti sesudahnya: pengemudi kemarin tampil Selesai bertugas, dan tiket kemarin tidak dihitung atau ditampilkan di kapasitas, posisi antrean tamu, penugasan, Dasbor, Operasional Halte, maupun layar halte. Versi baris pengemudi tidak berubah karena pengosongan, jadi isian yang dibuka dari tampilan itu (misalnya menonaktifkan pengemudi) tidak ditolak sebagai data berubah. Perjalanan dan perpindahan halte kemarin yang belum selesai tetap tampil sampai diselesaikan petugas.

**Pemesanan tamu.** Tiket berlaku 15 menit untuk dibayar. Kapasitas antrean halte = penumpang yang belum berangkat: tiket yang sedang dibayar (belum kedaluwarsa) dan tiket lunas hari ini, baik yang menunggu pengemudi maupun yang sedang dijemput. Pembayaran, pengalihan ke pengemudi lain, dan penumpang yang tidak datang tidak mengubah jumlah itu; hanya pemesanan baru yang menambahnya, dan pemesanan ditolak bila sudah penuh. Jadi beberapa pembayaran yang berdekatan maupun pengalihan pengemudi tidak membuat penumpang menunggu melebihi kapasitas. Satu jaringan (alamat IP) boleh menahan paling banyak empat tiket belum dibayar.

**Pembayaran (sementara).** Penumpang membayar QRIS statis halte; petugas mencocokkan transaksi di akun merchant dan mengisi nominal serta referensi (referensi ganda ditolak). Pembayaran yang masuk setelah tiket kedaluwarsa dicatat lewat menu Perjalanan dan masuk antrean pengembalian dana.

**Pengecualian petugas** (semua wajib alasan dan tercatat di Riwayat Aktivitas): masukkan antrean dengan kartu QR (`CHECK_IN_BY_OFFICER`), berangkatkan tanpa pindai (`DEPART_WITHOUT_CODE`), selesaikan tanpa pindai (`COMPLETE_WITHOUT_SCAN`), alihkan pengemudi (`REASSIGN`), penumpang sudah di halte (`PASSENGER_PRESENT`). Tindakan pengemudi dan penumpang tercatat sebagai `CHECK_IN`, `ASSIGN`, `DEPART`, `COMPLETE`, `PASSENGER_NO_SHOW`, `DRIVER_NO_SHOW`; pengosongan harian `DAILY_RESET`.

**Perpindahan motor** antar halte keberangkatan tetap tersedia (dan dapat dibatalkan) bila kelak ada lebih dari satu halte keberangkatan.

**Bagi hasil.** Perjalanan **selesai** dibagi 55% Badan Pengelola, 5% Koperasi, 40% mitra pengemudi (rekap per data pengemudi, dengan nama dan nomor pegawai penerimanya), dibulatkan ke bawah untuk Koperasi dan mitra sehingga sisanya menjadi bagian Badan Pengelola. Perjalanan batal atau dikembalikan dananya tidak dibagi. Ekspor CSV (dengan nomor pelat) maksimal 10.000 transaksi per periode.

## 4. Halaman tanpa login

- `/ojek/?halte=<id>` — pemesanan dan tiket. Token tiket dibuat perangkat tamu dan disimpan 12 jam di perangkat.
- `/ojek/layar.html?halte=<id>#k=<kunci>` — layar halte. Kunci dibuat pengelola (menu Halte, Rute & Tarif → **Layar halte**), hanya ditampilkan sekali, dan portal hanya menyimpan sidik jari SHA-256-nya. Membuat tautan baru langsung mematikan tautan lama. Kunci berada setelah `#` sehingga tidak terkirim sebagai alamat; layar menyimpannya di perangkat.

Keduanya diproksikan Cloudflare Pages lewat `site-info/functions/api/ojek-booking/[action].js` (`context`, `book`, `status`, `reassign`, `present`, `display`) ke `portal-api` (`action: ojek-booking`). Header `no-store`, `noindex`, `no-referrer`; hanya POST JSON ≤ 2 KB dari origin portal. Kuota per IP per lima menit: context 720, book 60, status 1200, reassign 30, present 30, display 360.

**Beban permintaan.** Semua panggilan `/api/` lewat Cloudflare Pages Functions. Halaman pemuat ulang: layar halte dan dasbor tiap 10 detik, Mode Pengemudi tiap 15 detik, tiket tamu tiap 10 detik; semuanya berhenti saat layar/tab tidak terlihat. Pada paket gratis Workers, jatah Functions 100.000 permintaan per hari untuk seluruh portal; bila kelak perlu lebih cepat, naikkan paket atau ganti dengan sinyal perubahan.

## 5. Sumber dan pembangunan

Aturan domain ditulis langsung di `supabase/functions/_shared/portal/ojek.mjs` dan `ojek-booking.mjs` — **tidak** di `lib/`, berbeda dengan modul lain, sehingga keduanya **dirawat manual** dan tidak pernah disentuh `scripts/generate-cloud-modules.mjs`. Modul ini hanya ada di jalur cloud; pemasangan lokal Node/SQLite tidak memilikinya. Snapshot `portal-api` dibangun dengan `node scripts/build-ojek-deploy.mjs <snapshot> <sha256>` di atas snapshot gateway aktif; `node scripts/build-cloud-deploy.mjs --frontend-only` membangun aset `/app/` serta halaman `/ojek/`. Uji: `tests/ojek.test.mjs` (PGlite).

## 6. Persiapan sebelum layanan dibuka

1. Rilis (bagian 7).
2. **Pengemudi & Armada:** daftarkan 15 motor dengan nomor pelatnya, lalu pasangkan setiap pegawai pengemudi dengan satu motor.
3. **Akun Pengguna:** berikan role Pengemudi Ojek Listrik (cakupan Diri sendiri) ke akun ke-15 pegawai itu; buat akun bagi yang belum punya.
4. **Halte, Rute & Tarif → Titik & jenis:** berdiri di halte Manik Mas lalu Padma Bhuana, tekan "Pakai lokasi HP saya sekarang", simpan. Uji dengan beberapa HP pengemudi bahwa pindai di sekitar halte lolos; perbesar radius bila perlu.
5. **Ubah rute:** isi perkiraan waktu tempuh dan detail perjalanan Manik Mas → Padma Bhuana.
6. **Layanan Manik Mas:** jam layanan, QRIS resmi dan nama merchant, kapasitas, batas waktu menjemput, petunjuk titik jemput.
7. **Layar halte:** buat tautan, buka sekali di tablet/TV halte (Chrome), tekan "Layar penuh".
8. Cetak **QR pemesanan** untuk self-kiosk dan titik strategis, serta **QR selesai** Padma Bhuana untuk ditempel di halte itu.
9. Uji satu perjalanan penuh, lalu buka pemesanan.

## 7. Urutan rilis

1. Terapkan `supabase/migrations/20261219073721_ojek_listrik.sql`. Aman dijalankan lebih dulu: semua halte masuk dengan pemesanan tertutup. Migrasi ini juga mendaftarkan job pg_cron `portal-ojek-daily-reset` (pukul 16.00 UTC = 00.00 WITA); periksa dengan `SELECT jobname,schedule FROM cron.job WHERE jobname='portal-ojek-daily-reset';`. Bila versi uji lama berkas ini (alur petugas halte, sebelum 20 Desember) pernah dijalankan di lingkungan uji, migrasi berhenti dengan pesan; hapus dulu tabel lama (bagian 8).
2. Simpan salinan snapshot `portal-api` aktif, lalu deploy `supabase/deploy/portal-api/index.ts`.
3. Terbitkan frontend Pages (merge).

Urutan ini penting. Pages lebih dulu membuat menu Ojek Listrik muncul sementara API masih menolak.

## 8. Rollback

Menutup layanan tamu cukup dari menu Halte, Rute & Tarif (pemesanan tertutup) tanpa deploy. Rollback penuh: deploy ulang salinan `portal-api` lama, lalu revert merge. Tabel `ojek_*` boleh ditinggal karena tidak ada modul lain yang merujuknya; job pengosongan harian juga boleh tetap berjalan karena hanya menyentuh tabel itu. Untuk menghentikannya: `SELECT cron.unschedule('portal-ojek-daily-reset');`.

Menghapus tabel versi uji lama (hanya lingkungan uji, data ikut hilang). Hentikan dulu job-nya bila sudah terdaftar:

```sql
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname='portal-ojek-daily-reset';
DROP FUNCTION IF EXISTS portal.ojek_reset_stale_day(uuid);
DROP TABLE IF EXISTS portal.ojek_moves, portal.ojek_orders, portal.ojek_drivers, portal.ojek_units,
  portal.ojek_routes, portal.ojek_booking_quota, portal.ojek_stops;
```

## 9. Belum selesai

| Hal | Status |
|---|---|
| Pembayaran otomatis (merchant/payment gateway atau MKP) | PR terpisah setelah penyedia dipilih. Syarat: QR/tautan bayar per tiket dengan nominal pas, pemberitahuan lunas otomatis (webhook bertanda tangan) dan API cek status, batas waktu bayar ±15 menit, sandbox, pengembalian dana, laporan settlement, metode untuk wisatawan asing. Sesudahnya tiket lunas langsung tanpa petugas. |
| Rombongan (beberapa penumpang dalam satu pembayaran) | Tidak untuk sekarang (keputusan 20 Desember): satu transaksi untuk satu penumpang. |
| Halte dan rute baru dari portal | Belum ada; masih lewat SQL. |
| Service worker `/ojek/` | Belum ada, berbeda dengan `/absen/` dan `/penilaian-guide/`. |
| Sumber `lib/` | Modul masih ditulis tangan di jalur cloud (bagian 5). |
| Uji lapangan | Akurasi GPS di kedua halte, pemindaian QR dengan HP pengemudi, dan layar halte belum diuji di lokasi. |
