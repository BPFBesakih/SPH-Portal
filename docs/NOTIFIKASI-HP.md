# Notifikasi di HP pegawai

Lonceng di navigasi Absensi menampilkan notifikasi milik pemilik HP pribadi yang aktif, termasuk saat ia memilih bawahan di halaman absensi. Identitas penerima diambil dari permintaan perangkat yang terverifikasi. Pegawai dapat melihat semua atau hanya yang belum dibaca, menandai daftar sebagai dibaca, dan membuka modul terkait. Persetujuan tetap dilakukan di portal setelah login dengan akun yang berwenang.

Cuti memberi tahu atasan yang sedang mendapat giliran, termasuk pada siklus pembatalan. Izin memberi tahu atasan langsung. Keputusan kembali ke pemohon. Pengadaan mengirim pemberitahuan tahap persetujuan, penunjukan PIC, dan hasil atau permintaan tindakan untuk pemohon. E-Arsip memakai penerima yang tercatat pada notifikasi berbagi atau ringkasan Humas. Riwayat dimulai dari kejadian baru sesudah migrasi.

## Rilis

1. Terapkan migrasi PR sesuai urutan, termasuk `20261222110000_personal_notifications.sql`. Buat sepasang kunci VAPID sekali memakai CLI `web-push` dan simpan kunci privat dalam pengelola rahasia. Gunakan pasangan yang sama pada rilis selanjutnya.
2. Atur secret Edge `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` dan `WEB_PUSH_SUBJECT` (alamat kontak pengelola dalam format `mailto:`). Deploy paket `attendance-form` dari PR dengan konfigurasi autentikasi yang sudah dipakai gateway. Ikuti langkah rilis cuti/izin pada PR untuk paket `portal-api`. Publikasikan Pages dari revisi yang sama.
3. Buat dua secret Vault, `personal_push_edge_url` untuk URL HTTPS lengkap fungsi attendance-form proyek dan `personal_push_edge_key` untuk secret key server pemanggil fungsi. Jalankan `supabase/setup/schedule-personal-notifications.sql`. Jadwal memeriksa antrean setiap menit dan memanggil Edge hanya ketika ada pengiriman. Setiap panggilan memproses maksimal 20 HP. Pembersihan harian menghapus notifikasi yang lebih lama dari 90 hari.
4. Buka ulang PWA yang sudah terpasang pada HP uji. Ketuk **Notifikasi → Aktifkan notifikasi HP** lalu izinkan di sistem. Pada iPhone, gunakan PWA dari Layar Utama di iOS 16.4 atau lebih baru. Uji dengan dua akun: buat pengajuan, tutup PWA penerima, ketuk pemberitahuan, lalu periksa tahap berikutnya dan hasil pemohon. Saat izin push ditolak, lonceng tetap dapat dibuka. Pastikan pada HP fisik sebelum memperluas pemakaian.

Untuk menghentikan pengiriman, nonaktifkan jadwal `personal-notifications-dispatch` melalui Supabase Cron. Untuk rollback aplikasi, pulihkan paket Edge dan Pages dari rilis sebelumnya. Pertahankan data inbox dan registrasi HP. Jadwal retensi dapat terus berjalan. Jangan mencatat nilai endpoint langganan atau kunci privat pada log.
