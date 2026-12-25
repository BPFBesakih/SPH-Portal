# Formulir coaching native

Formulir dibuka langsung pada `https://bpbesakih.com/coaching/#<token>` tanpa akun portal atau Google, seperti laporan patroli. Token harus dibagikan utuh melalui kanal internal; jangan menyimpan nilai token di Git, log, analitik, atau dokumentasi publik. Tautan memungkinkan pengiriman coaching dan pemilihan nama, bukan membaca rekaman coaching.

## Alur dan penyimpanan

- Halaman statis menggunakan pencarian nama karyawan dan coach; Nomor Pegawai tidak ditampilkan. Nama identik pada unit/jabatan yang sama dinonaktifkan agar SDM menyelesaikan data ganda terlebih dahulu.
- Cloudflare Pages `/api/coaching-link/context` dan `/submit` memeriksa asal permintaan, IP ingress, dan ukuran JSON. Kunci server hanya berada di konfigurasi Cloudflare.
- Edge Function `coaching-native` memakai autentikasi kunci server, lalu memeriksa hash token, pegawai aktif, tanggal, isian, foto, batas percobaan, dan idempotensi. Foto JPG/PNG maksimal 10 MB disimpan privat pada folder Drive `SPH-Portal-Coaching`, di dalam `SPH Portal - Foto Laporan`.
- Sesi, tindakan, lampiran, dan sumber kiriman disimpan secara transaksional dalam tabel coaching yang sama dengan portal. Identitas yang dipilih dinyatakan sebagai isian mandiri; tautan ini tidak membuktikan identitas pengisi.
- Tabel `portal.coaching_links` menyimpan hash untuk validasi dan `share_token` privat agar pengelola dapat mengambil kembali link yang sama. RLS aktif tanpa kebijakan akses langsung dan semua hak API dicabut. Endpoint sesi `GET /api/coaching-form-link` hanya mengembalikan link aktif bagi pemegang `hr.coaching.manage` dengan cakupan `ALL`; daftar sesi tidak memuat token. Tidak ada endpoint publik untuk membaca coaching/foto.
- Pada **SDM → Evaluasi & Coaching**, pengelola tersebut melihat tombol **Salin Link Formulir Coaching**. Dialog dapat menyalin link atau membuka formulir. Link tidak disimpan di aset publik, penyimpanan browser, atau log.
- Rekap Google Sheets lama tetap menjadi arsip. Kiriman native disimpan langsung di Supabase dan tidak menambahkan baris ke Sheets lama.

## Isian menurut Peraturan No. 15 Tahun 2026

Permintaan SDM, 25 Desember 2026. Berlaku untuk formulir tautan dan **Catat coaching** di portal; aturannya satu tempat di `lib/coaching.mjs`, pilihannya di `public/coaching-fields.js`.

| Isian | Aturan |
|---|---|
| Jenis sesi | Berkala atau Insidental |
| Dasar coaching | Boleh lebih dari satu: evaluasi kinerja, observasi lapangan, masukan pelanggan, kebutuhan kompetensi, atau Lainnya (wajib disebutkan) |
| Durasi sesi | Bilangan bulat 1–480 menit |
| Catatan hal positif | Teks |
| Rencana perbaikan | Target, PIC, dan tanggal penyelesaian. PIC selalu pegawai yang di-coaching; pilihan PIC lain dari klien diabaikan |
| Tanggal monitoring berikutnya | Pada atau setelah tanggal sesi |

- Semua isian wajib. Di portal, Kendala dan Kesepakatan juga menjadi wajib, dan rencana perbaikan langsung tercatat sebagai tindak lanjut. Topik di portal tetap teks bebas dan foto tetap hanya ada di formulir tautan.
- **Tambah tindakan** juga meminta target dan tanggal penyelesaian, dengan PIC pegawai yang di-coaching.
- Sesi lama tidak diubah; isian barunya tampil sebagai "—" dan kosong di Excel.
- Halaman dan server saling memeriksa versi (`form_version: 2`). Halaman baru menolak dipakai selama server lama masih aktif, dan halaman lama diminta muat ulang, sehingga isian baru tidak hilang diam-diam.

### Urutan rilis

1. Migrasi `20261225100000_coaching_form_fields.sql`. Hanya menambah kolom kosong; fungsi versi lama tetap berjalan sesudahnya.
2. Simpan salinan `portal-api` dan `coaching-native` yang aktif sebagai titik kembali, lalu deploy keduanya dari `supabase/deploy/`.
   - `portal-api`: dasar `a15d98c5132555b9b8e9be2efe034987296e915153e82871a90e5db017a7083f` (master `b06ddc8`) → `ac64a21a227fe76eb96049c31d4b348467a3538921cc9325c6866f1c76d0308c`. Bila versi aktif berbeda, bangun ulang: `node scripts/build-coaching-deploy.mjs <aktif.ts> <sha256>`.
   - `coaching-native`: `05552acae309829ad23cb84b811fe232e25c421fe2a41f412bbc69d7ec4fe347`. Dibangun ulang dari sumber, jadi ikut memuat pembaruan modul Drive bersama; pemeriksaan kunci server dan foto tidak berubah.
3. Merge ke `master` (Pages) segera sesudahnya. Di antara langkah 2 dan 3, kiriman dari halaman lama ditolak dengan pesan muat ulang, jadi pilih jam sepi.

**Kembali ke versi lama:** revert merge, lalu pasang lagi salinan kedua fungsi. Kolom migrasi boleh dibiarkan; data yang sudah masuk tetap tersimpan.

## Aktivasi dan pencabutan

Terapkan migrasi foundation `20261022214727_coaching_custom_form.sql`, lalu `20261023053253_coaching_native_links.sql` dan `20261023125306_coaching_share_link.sql`. Bangun fungsi menggunakan `node scripts/build-native-coaching.mjs`, deploy fungsi terpisah `coaching-native` dengan pemeriksaan kunci server di handler, dan rilis aset Cloudflare. Jangan menimpa `portal-api` dengan bundle lama.

Satu tautan aktif diperbolehkan. Buat token acak kriptografis 32 byte, simpan hash dan `share_token` privat bersama label dan metadata pada `portal.coaching_links`, kemudian bagikan URL dengan token pada fragmen. Untuk mencabut tautan, set `is_active=0`, isi `revoked_at`, dan tingkatkan `row_version`. Untuk mengganti tautan, cabut yang lama terlebih dahulu dalam transaksi, lalu buat token baru. Pencabutan tidak menghapus rekaman atau foto.

Status 23 Oktober 2026: formulir native dan pencarian nama terverifikasi pada domain produksi; satu tautan aktif dibuat tanpa menyimpan token mentah di repositori. Ledger Google lama kosong. Deployment web app lama telah diarsipkan dan URL-nya menampilkan Page Not Found. Semua kode Script diganti pemberitahuan pensiun dan handler `retryCoachingSync_` tanpa operasi (tanpa baca/tulis/upload/jaringan), kemudian proyek dipindahkan ke Sampah Drive. Pemicu tidak dihapus permanen. Folder, foto, dan rekap dipertahankan. Fungsi `coaching-google-sync` versi 2 merespons 410 tanpa akses data dengan gateway JWT aktif.

## Validasi

`node --test tests/*.test.mjs` memeriksa domain, API, transaksi SQLite, foto, idempotensi, pencabutan, batas percobaan dan kompatibilitas portal. `node scripts/verify-native-coaching-postgres.mjs` memeriksa migrasi PostgreSQL dan bundle Edge menggunakan PGlite serta Drive fixture. `node scripts/preview-native-coaching.mjs` menyediakan data contoh lokal untuk uji antarmuka tanpa membuat rekaman SDM produksi.
