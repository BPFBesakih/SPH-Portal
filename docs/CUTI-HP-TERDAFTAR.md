# Cuti melalui HP terdaftar (PR #67)

Menu Cuti pada `/absen/` kini menggunakan HP pribadi yang sudah terdaftar, tanpa login portal atau tautan formulir SDM. Pegawai melihat saldo tersedia dan ditahan, jenis cuti tahunan/khusus, rentang tanggal dan pemilihan hari kerja (hari kalender sesuai jenis cuti), alasan, preview, pengiriman, serta maksimum 30 riwayat tahun berjalan dan permintaan yang masih menunggu. Tombol Perbarui status cuti memuat ulang keputusan. Pembatalan tetap melalui modul portal; belum disediakan pada HP.

- `leave-context`, `leave-preview`, `leave-submit` diteruskan melalui gateway `attendance-form`. Ketiganya memerlukan tanda tangan perangkat, dan status HP pribadi pemilik yang aktif diperiksa ulang dalam transaksi; tidak ada ID pemohon dari formulir.
- Backend cloud memakai `leaveRoutes` yang sama dengan modul cuti sekarang. Pengajuan ditulis sebagai `DEVICE` dengan ID perangkat asal dan tanpa menyamar sebagai akun portal. Idempotensi per pegawai, reservasi, saldo, aturan jenis cuti, audit dan persetujuan berjenjang tetap berlaku. HP hanya membaca data pemilik, tanpa data bawahan atau nama pegawai yang bentrok cuti.
- Persetujuan dan penolakan tetap di Cuti → Persetujuan saya; cuti yang disetujui masuk rekap Absensi dari tabel cuti yang sama. Cuti khusus tidak mengurangi saldo tahunan.

## Rilis dan rollback

Catatan ini menggantikan versi cache dan SHA paket attendance-form pada dokumentasi rilis PR sebelumnya. Portal-api PR tidak dibangun ulang oleh penambahan Cuti HP; pengujian memakai handler cuti dari paket portal-api yang sudah ada.

1. Terapkan migrasi `20261221120000_attendance_permit_requests.sql` serta `20261222100000_leave_attendance_device.sql` sebelum deploy.
2. Deploy `attendance-form` SHA-256 `15a01e76d76d18a5fb23037a0b5938e0d69daf0e552f4cc10e63cec9491536d6`.
3. Deploy paket `portal-api` PR #67 yang sudah ada, SHA-256 `2f2c4da1856fda5f07a970ef8d1c630ffa295a733f45e689bf13d90f9221990c`.
4. Deploy Pages, cache `/absen/` `sph-absen-v1.9.0`. Tidak perlu mendaftarkan ulang perangkat.

Rollback menggunakan paket API dan Pages sebelumnya; pertahankan migrasi aditif dan riwayat pengajuan, jangan menghapus data cuti. Uji HP fisik dan produksi secara terkendali sebelum rilis. Aplikasi lokal SQLite hanya mendukung mock UI Cuti HP, karena backend Cuti berjalan di cloud.

## Pengujian

`node --test tests/device-leave.test.mjs tests/attendance-form-transport.test.mjs tests/attendance-camera.test.mjs tests/leave-special.test.mjs tests/attendance.test.mjs` — 99/99 lulus menggunakan data sintetis dan PostgreSQL tertanam. Uji UI Playwright diperbarui, belum dijalankan karena executable browser tidak tersedia. Tidak ada pengajuan atau deployment ke produksi dalam pengerjaan ini.
