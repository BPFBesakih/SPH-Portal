# Cuti melalui HP terdaftar (PR #67)

Menu Cuti pada `/absen/` kini menggunakan HP pribadi yang sudah terdaftar, tanpa login portal atau tautan formulir SDM. Pegawai melihat saldo tersedia dan ditahan, jenis cuti tahunan/khusus, rentang tanggal dan pemilihan hari kerja (hari kalender sesuai jenis cuti), alasan, preview, pengiriman, serta maksimum 30 riwayat: pengajuan tahun berjalan, yang masih menunggu, dan yang tanggalnya belum lewat. Cuti untuk tahun berikutnya tetap tampil sesudah diputuskan, lengkap dengan catatan keputusan dan tombol pembatalannya. Tombol Perbarui status cuti memuat ulang keputusan. Pembatalan tersedia dari riwayat HP untuk cuti yang belum berlangsung. Cuti menunggu langsung dibatalkan dan reservasi dilepas; cuti disetujui meminta persetujuan pembatalan berjenjang.

- `leave-context`, `leave-preview`, `leave-submit`, `leave-cancel` diteruskan melalui gateway `attendance-form`. Keempatnya memerlukan tanda tangan perangkat, dan status HP pribadi pemilik yang aktif diperiksa ulang dalam transaksi; tidak ada ID pemohon dari formulir.
- Backend cloud memakai `leaveRoutes` yang sama dengan modul cuti sekarang. Pengajuan ditulis sebagai `DEVICE` dengan ID perangkat asal dan tanpa menyamar sebagai akun portal. Idempotensi per pegawai, reservasi, saldo, aturan jenis cuti, audit dan persetujuan berjenjang tetap berlaku. HP hanya membaca data pemilik, tanpa data bawahan atau nama pegawai yang bentrok cuti.
- Semua atasan pada jenjang wajib memiliki akun portal aktif untuk permohonan baru dan pembatalan cuti yang telah disetujui. Penolakan/pembatalan permohonan menunggu tetap dapat melepas reservasi ketika akun tahap berikutnya tidak aktif. Akun portal pemohon tidak diwajibkan untuk HP terdaftar.
- Persetujuan dan penolakan tetap di Cuti → Persetujuan saya; cuti yang disetujui masuk rekap Absensi dari tabel cuti yang sama. Cuti khusus tidak mengurangi saldo tahunan.
- Tanggal yang sudah tercatat izin di Absensi atau masih memiliki permintaan izin menunggu tidak bisa diajukan cuti, dan sebaliknya. Pengiriman cuti, pengiriman izin, dan keterangan yang dicatat atasan di portal memakai kunci transaksi per pegawai yang sama, jadi cuti dan izin yang masuk bersamaan tidak bisa tersimpan dua-duanya. Pemeriksaan diulang saat atasan menyetujui, di setiap tahap. Untuk memakai cuti, atasan langsung mencabut keterangan izinnya dulu di rekap Absensi. Keterangan Sakit dan Dinas luar tidak menghalangi cuti.

## Rilis dan rollback

Bersama bagian lain PR #67. Urutan, SHA-256, dan versi cache ada di `docs/ABSENSI.md` → **Rilis pembaruan** → **PR #67**. Migrasi yang dipakai bagian ini: `20261221120000_attendance_permit_requests.sql` dan `20261222100000_leave_attendance_device.sql`. Perangkat tidak perlu didaftarkan ulang.

Paket `portal-api` ikut memuat modul cuti yang sama (`scripts/build-special-leave-deploy.mjs`), karena pemeriksaan izin pada tanggal yang sama berjalan saat atasan memutuskan di portal. Fungsi `leave-form` (formulir `/cuti/`) ikut diperbarui; pemeriksaan akun dan konflik tanggal berlaku sejak preview/pengajuan pada ketiga kanal. Jalankan pemeriksaan kesiapan SQL sebelum rilis.

Rollback menggunakan paket API dan Pages sebelumnya; pertahankan migrasi aditif dan riwayat pengajuan, jangan menghapus data cuti. Uji HP fisik dan produksi secara terkendali sebelum rilis. Aplikasi lokal SQLite hanya mendukung mock UI Cuti HP, karena backend Cuti berjalan di cloud.

## Pengujian

```
node --test tests/leave-readiness.test.mjs tests/device-leave.test.mjs tests/attendance-form-transport.test.mjs tests/attendance-camera.test.mjs tests/leave-special.test.mjs tests/attendance.test.mjs
PLAYWRIGHT_MODULE=/path/ke/playwright node scripts/verify-attendance-ui.mjs [folder-tangkapan-layar]
```

Uji memakai data sintetis dan PostgreSQL tertanam. Belum diuji di HP fisik.
