# Modul Ojek Listrik

**Dibuat 19 Desember 2026, diperbarui 20 Desember 2026 (UTC+8).** Modul operasional ojek listrik di kawasan: pemesanan tamu lewat QR halte, antrean pengemudi per halte, pembayaran QRIS yang dicocokkan petugas, dan rekap bagi hasil. Dibangun pada cabang `codex/ojek-listrik` (PR #66) di atas master `40d811f`. **Belum dirilis.**

## 1. Ruang kerja dan hak akses

Ruang kerja **Ojek Listrik** berisi lima menu:

| Menu | Rute | Izin |
|---|---|---|
| Operasional Halte | `ojek` | `ojek.operations.manage` |
| Perjalanan | `ojek-history` | `ojek.operations.manage` |
| Pengemudi & Armada | `ojek-fleet` | `ojek.settings.manage` |
| Halte, Rute & Tarif | `ojek-settings` | `ojek.settings.manage` |
| Pembayaran & Bagi Hasil | `ojek-finance` | `ojek.finance.manage` |

Role baru: **Pengelola Ojek Listrik** (`OJEK_PENGELOLA`, ketiga izin), **Petugas Halte Ojek Listrik** (`OJEK_PETUGAS`, izin operasional), **Keuangan Ojek Listrik** (`OJEK_KEUANGAN`, izin keuangan). Super Admin menerima ketiganya sesuai keputusan 19 Oktober 2026.

Izin `ojek.*` hanya berlaku pada cakupan **ALL**. Pemberian dengan cakupan lain tidak muncul di `/portal/me` dan ditolak server, supaya menu tidak pernah tampil tanpa akses sebenarnya.

## 2. Data dan aturan

Tabel (semua di skema `portal`, RLS aktif, tanpa grant langsung ke klien): `ojek_stops`, `ojek_routes`, `ojek_units`, `ojek_drivers`, `ojek_orders`, `ojek_moves`, `ojek_booking_quota`.

**Halte.** Dimigrasikan empat: Wantilan Manik Mas dan Padma Bhuana sebagai halte keberangkatan, Batu Madeg dan Pedarman sebagai titik turun. Semua masuk dengan pemesanan **tertutup** (`booking_open=0`). Pemesanan hanya dapat dibuka setelah gambar QRIS resmi dan nama merchant diisi; aturan ini juga dijaga constraint basis data. Menambah halte atau rute baru masih lewat SQL.

**Rute dan tarif.** Manik Mas ↔ Padma Bhuana Rp10.000 aktif; Manik Mas → Batu Madeg dan → Pedarman Rp15.000 satu arah, belum aktif. Tiket menyimpan tarif saat dipesan, jadi perubahan tarif tidak mengubah tiket yang sudah terbit.

**Antrean pengemudi.** Satu pengemudi aktif dipasangkan dengan satu motor. Urutan giliran mengikuti waktu check-in (FIFO) per halte keberangkatan. Setelah tiba di halte tujuan, pengemudi yang siap masuk giliran paling belakang di halte itu. Status lain: Istirahat, Isi daya, Servis, Pindah halte, Selesai bertugas.

**Pemesanan tamu.** Tamu memindai QR halte, memilih tujuan, lalu membayar QRIS. Tiket berlaku 15 menit. Petugas mencocokkan transaksi masuk di akun merchant, mengisi nominal dan referensi; referensi yang sama ditolak. Setelah cocok, tiket menjadi **Menunggu berangkat** dan kode naik enam angka muncul di perangkat tamu.

**Kode naik.** Kode hanya tersimpan di perangkat tamu dan tidak pernah dikirim ke portal. Tiket bertahan di perangkat sampai 12 jam, juga bila tab ditutup. Bila tamu tetap tidak dapat menunjukkannya, petugas dapat memberangkatkan tanpa kode dengan **alasan wajib**, yang tercatat di Riwayat Aktivitas sebagai `DEPART_WITHOUT_CODE`. Urutan tiket lunas paling depan dan giliran pengemudi tetap diperiksa.

**Pembayaran terlambat.** Pembayaran yang masuk setelah tiket kedaluwarsa dicatat lewat menu Perjalanan; tiket menjadi batal dan masuk antrean pengembalian dana.

**Perpindahan motor.** Petugas mencatat perpindahan antar halte keberangkatan. Petugas halte asal maupun halte tujuan dapat **membatalkan** perpindahan dengan alasan (motor mogok atau batal berangkat); motor kembali tercatat di halte asal dengan status Istirahat. Perpindahan yang dibatalkan tidak dihitung pada rekap arah.

**Batas penyalahgunaan.** Kuota per alamat IP per lima menit: context 360, book 30, status 600. Selain itu satu perangkat hanya boleh menahan **dua** tiket yang belum dibayar sekaligus, supaya antrean halte tidak dapat dipenuhi dari satu alamat. Alamat disimpan sebagai sidik jari SHA-256 pada `ojek_orders.booking_ip_hash`.

**Bagi hasil.** Perjalanan **selesai** dibagi 55% Badan Pengelola, 5% Koperasi, 40% mitra pengemudi, dibulatkan ke bawah untuk Koperasi dan mitra sehingga sisanya menjadi bagian Badan Pengelola. Perjalanan yang batal atau dikembalikan dananya tidak dibagi. Ekspor CSV maksimal 10.000 transaksi per periode.

## 3. Halaman tamu `/ojek/`

Halaman tanpa login di `/ojek/?halte=<id>`, diproksikan Cloudflare Pages lewat `site-info/functions/api/ojek-booking/[action].js` ke `portal-api` (`action: ojek-booking`). Header `no-store`, `noindex`, `no-referrer`; permintaan dibatasi 2 KB, hanya POST, hanya dari origin portal. Tiket, kode naik, dan posisi antrean dibaca ulang dengan token acak yang dibuat perangkat tamu.

## 4. Sumber dan pembangunan

Aturan domain modul ini ditulis langsung di `supabase/functions/_shared/portal/ojek.mjs` dan `ojek-booking.mjs` — **tidak** di `lib/`, berbeda dengan modul lain, sehingga keduanya **dirawat manual** dan tidak pernah disentuh `scripts/generate-cloud-modules.mjs`. Akibatnya modul ini hanya ada di jalur cloud; pemasangan lokal Node/SQLite tidak memilikinya. Snapshot `portal-api` dibangun dengan `scripts/build-ojek-deploy.mjs <snapshot> <sha256>` di atas snapshot gateway aktif, dan `scripts/build-cloud-deploy.mjs --frontend-only` membangun aset `/app/` serta halaman `/ojek/`.

## 5. Urutan rilis

1. Terapkan `supabase/migrations/20261219073721_ojek_listrik.sql`. Aman dijalankan lebih dulu karena semua halte masuk dengan pemesanan tertutup. Berkas ini juga aman dijalankan ulang bila versi sebelumnya sempat dicoba di lingkungan uji.
2. Simpan salinan snapshot `portal-api` aktif, lalu deploy `supabase/deploy/portal-api/index.ts`.
3. Terbitkan frontend Pages (merge).

Urutan ini penting. Pages lebih dulu membuat menu Ojek Listrik muncul sementara API masih menolak.

Sesudah deploy, di portal: tetapkan role sesuai tugas, pasangkan tiap mitra dengan satu motor, unggah QRIS resmi dan isi nama merchant serta jam layanan tiap halte, baru buka pemesanan. QR pemesanan dicetak dari menu Halte, Rute & Tarif; QR identitas pengemudi dari menu Pengemudi & Armada. Kios MKP dan RFID menunggu spesifikasi integrasi dan perangkat lapangan.

## 6. Rollback

Menutup layanan tamu cukup dari menu Halte, Rute & Tarif (pemesanan tertutup) tanpa deploy. Rollback penuh: deploy ulang salinan `portal-api` lama, lalu revert merge. Tabel `ojek_*` boleh ditinggal karena tidak ada modul lain yang merujuknya.

## 7. Belum selesai

| Hal | Status |
|---|---|
| Halte dan rute baru dari portal | Belum ada; masih lewat SQL. |
| Service worker `/ojek/` | Belum ada, berbeda dengan `/absen/` dan `/penilaian-guide/`. Manifest menyatakan `display: standalone` yang baru dihormati browser bila ada service worker. |
| Sumber `lib/` | Modul masih ditulis tangan di jalur cloud (bagian 4). |
| Kios MKP dan RFID | Menunggu spesifikasi dan perangkat. |
| Uji lapangan | Antrean, pencocokan QRIS, dan pembatalan perpindahan belum diuji petugas di halte. |
