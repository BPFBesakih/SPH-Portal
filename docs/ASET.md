# Aset dan Persediaan

Ruang kerja **Aset** tersedia di pemilih modul Portal untuk akun dengan izin aset atau persediaan. Menu **Asset**, **Aset Pemda** dan **Inventory** mempertahankan istilah sistem sebelumnya. Beranda menampilkan ringkasan sesuai akses akun.

## Panduan petugas

- **Pengecekan Asset** dan **Pengecekan Aset Pemda** menerima kode yang diketik, scanner yang mengirim Enter, atau kamera HP. Jika kamera meminta izin, izinkan akses saat memakai halaman. Portal mencocokkan kode persis. Untuk QR berupa URL, Portal membaca kode atau ID dari URL tersebut secara lokal. Periksa nama dan kode sebelum menambah riwayat.
- **Daftar Aset** menyediakan pencarian, saringan, detail, pencetakan QR satu atau beberapa unit dan ekspor hasil saringan bagi peran yang berhak. Kode vendor lama dengan titik atau tanda hubung tetap disimpan persis. Aset BP baru mendapat nomor lanjutan per kategori dan subkategori. **Jumlah** menghasilkan satu kode untuk setiap unit. Pilih **Urutan → Terakhir diinput** untuk menampilkan aset yang paling baru dicatat di atas beserta kolom **Diinput** (WITA). Untuk data hasil impor, waktu itu adalah waktu input di platform lama. Data impor yang tidak membawa waktu input dari platform lama tampil **Tidak tercatat** dan diletakkan paling akhir, bukan dianggap terbaru karena waktu impornya. Ekspor mengikuti urutan yang dipilih.
- **Cetak label** membuat satu label QR berukuran 50 × 30 mm per halaman untuk printer label thermal Clabel, tanpa aplikasi Clabel trade. **Susunan label** memilih QR + kode (seperti label yang sudah tertempel) atau QR + nama aset + kode; pilihan diingat di browser itu. Pengaturan sekali per komputer: pasang driver Windows Clabel (unduhan "Print Driver" di situs Clabel) sehingga printer muncul di Printer & scanner, lalu di **Preferensi pencetakan** (Printing preferences) printer itu set ukuran kertas 50 × 30 mm dan jenis kertas label bercelah (gap). Saat mencetak dari Chrome/Edge: pilih printer label, Margin **Default**, Skala **Default**, matikan **Header dan footer**. Cetak satu label uji dulu setiap kali ganti gulungan stiker.
- **Nama Pengguna** diketik bebas seperti platform lama, misalnya nama pegawai, tamu, atau ruangan. Daftar pegawai muncul sebagai saran. Nama yang sama dengan nama satu pegawai aktif otomatis ditautkan ke pegawai itu (huruf besar/kecil, spasi di tepi, dan spasi ganda diabaikan, baik pada nama yang diketik maupun nama di data pegawai); nama lain disimpan sebagai teks. Isian kosong atau hanya tanda strip (`-`, `--`) berarti tanpa pengguna. Di Tambah Aset, mengisi nama mengubah Status menjadi Digunakan. Mengubah atau mengosongkan Nama Pengguna di **Edit Data Aset** otomatis mencatat Penyerahan atau Pengembalian bertanggal hari ini di History, dengan catatan `Pengguna: lama → baru`, dan status ikut Digunakan atau Tersedia. Data lama yang bernama pengguna tetapi statusnya bukan Digunakan (mis. Tersedia atau Perbaikan) tetap mencatat Pengembalian saat namanya dikosongkan; statusnya tidak berubah dan catatannya diberi `Status tetap …`.
- **History** mencatat pengecekan, penyerahan, pengembalian, perbaikan, hilang dan penghapusan. Tanggal mengikuti WITA. Pencatatan mundur hingga 30 hari meminta alasan. Penyerahan mencatat pengguna baru (nama bebas, lokasi tujuan boleh dikosongkan), pengembalian mengosongkan pemegang. Keduanya menambahkan `Pengguna: lama → baru` ke catatan. Laporan hilang dan penghapusan menunggu keputusan pengelola. Persetujuan dengan tanggal keluar yang memengaruhi periode penyusutan tertutup akan ditolak. Tambahkan berita acara untuk penghapusan. Pembatalan pencatatan aset memerlukan alasan.
- **Inventory** memuat data barang, satuan, kategori, group, ambang stok dan kartu stok. Petugas mencatat barang masuk dan keluar. Pengelola dapat melakukan opname, koreksi dan mutasi pembalik. Saldo sesudah mutasi harus nol atau lebih. Satuan terkunci setelah barang memiliki saldo atau riwayat mutasi. Daftar Inventory juga memiliki **Urutan → Terakhir diinput**.
- **Penyusutan** menampilkan perhitungan bulanan mulai bulan perolehan. **Laporan** menampilkan harga perolehan, beban bulan ini, akumulasi, nilai buku dan jumlah aset per kelompok. Angka penyusutan dan laporan menggambarkan posisi akhir bulan: aset yang dibatalkan karena salah input tidak dihitung, dan aset Hilang atau Dihapuskan tidak dihitung lagi mulai bulan keluarnya. Keuangan dapat menyimpan saldo awal yang disahkan dan menutup bulan, termasuk bulan tanpa aset. Angka periode tertutup dibaca kembali dari snapshot. Gunakan ekspor Excel atau **Cetak / PDF** untuk laporan bertanda tangan.

## Akses

| Template peran | Tugas utama |
| --- | --- |
| ASET_PETUGAS | Membaca register, mengecek aset, mencatat History dan mencetak label. Nilai perolehan dan nilai buku disembunyikan. |
| ASET_PENGELOLA | Mengelola register dan daftar referensi, memeriksa kejadian, menyetujui penghapusan atau kehilangan dan membatalkan kesalahan. |
| ASET_KEUANGAN | Memeriksa nilai, menyetujui saldo awal, menutup bulan serta mengekspor laporan aset dan rekap persediaan. |
| ASET_PIMPINAN | Melihat nilai, register, penyusutan dan laporan aset. |
| PERSEDIAAN_PETUGAS | Membaca barang dan mencatat mutasi masuk atau keluar. |
| PERSEDIAAN_PENGELOLA | Mengelola barang, mutasi, opname, koreksi dan laporan persediaan. |

Migrasi membuat template peran tanpa menetapkan akun. Pilih cakupan **ALL** untuk petugas modul ini. Super Admin menerima semua izin modul. Nama teknis izin mengikuti awalan `assets.*` dan `inventory.*` sesuai aturan tabel izin Portal. Drive menyimpan lampiran kejadian di folder privat `SPH-Portal-Aset`.

## Paket migrasi vendor

Siapkan salinan resmi vendor di direktori privat yang diabaikan Git, misalnya `data/imports/aset-uji`. Pertahankan salinan mentah dan buat paket JSON hasil pemetaan terpisah. Pakai ID internal yang stabil pada semua pengambilan data dan simpan ID asli sebagai string `legacy_id`. Referensi dalam paket menunjuk ID internal. Simpan nama lokasi, bidang dan pemegang asli di kolom `legacy_*` sambil mencocokkan referensi dengan data Portal. Tandai riwayat yang diduga ganda dan pertahankan kedua barisnya. Tandai barang merchandise historis dengan `is_active: 0` dan pertahankan riwayatnya.

Setiap entitas dalam `scripts/import-assets-legacy.mjs` memiliki berkas `<nama_tabel>.json` berisi array, termasuk array kosong jika sumber telah diperiksa dan tidak berisi baris. Daftar kolom masukan terdapat di awal skrip. Contoh paket sintetis yang dapat dijalankan ada di `scripts/verify-assets-import-postgres.mjs`.

`manifest.json` mencatat `version: 1`, bulan `cutoff_month` (YYYY-MM), penanggung jawab `approved_by`, serta `files` yang berisi jumlah baris dan SHA-256 berkas per entitas. Isi `cost_by_category` dari rekap sumber dengan kunci `REGULER/<id_kategori>` atau `PEMDA/<id_kategori>`. Untuk penyusutan, simpan arsip asli di `source_json`; saldo awal mencantumkan bulan, nilai akumulasi, akun Keuangan dan dasar persetujuan. Catat koreksi yang disahkan pada `opening_corrections` dengan ID aset dan alasannya.

```sh
node scripts/import-assets-legacy.mjs data/imports/aset-uji
node scripts/import-assets-legacy.mjs data/imports/aset-uji --sql data/imports/aset-uji/preview.sql
```

Perintah pertama memeriksa paket. Perintah kedua juga menghasilkan SQL privat untuk basis data tujuan. Uji SQL di basis data terisolasi lebih dahulu. Impor berjalan dalam satu transaksi, mencatat hash sumber dan baris, serta melanjutkan nomor kode dari angka tertinggi yang pernah dipakai. Pengiriman ulang paket utuh aman. Paket penuh berikutnya dapat menambahkan data. Perubahan pada baris yang sudah diimpor, baris yang hilang dan perbedaan saldo memerlukan rekonsiliasi.

### Hapus impor pratinjau

Selama pratinjau platform lama tetap dipakai, jadi sumbernya pasti berubah dan impor ulang paket baru akan ditolak ("Sumber lama berubah atau hilang"). Sebelum cutover, hapus seluruh impor pratinjau lalu impor paket final dari register kosong:

```sh
node scripts/purge-assets-preview.mjs --sql data/imports/hapus-pratinjau.sql
node scripts/purge-assets-preview.mjs --sql data/imports/hapus-pratinjau.sql --termasuk-aktivitas-pratinjau
```

SQL berjalan dalam satu transaksi dan mengosongkan semua tabel modul Aset/Inventory (tabel ini tidak punya data bawaan migrasi). Transaksi ditolak bila ada batch impor `cutover`, bila sudah ada bulan penyusutan yang ditutup, atau bila ada data yang dibuat di Portal selama pratinjau (aset, riwayat, mutasi, barang, lampiran riwayat). Bentuk kedua ikut menghapus data Portal itu dan mencetak jumlahnya sebagai NOTICE; berkas lampiran tetap ada di Drive, hanya tautannya yang hilang. Tabel modul lain, izin dan peran tidak disentuh. Jangan beri peran Keuangan izin Tutup bulan selama pratinjau.

Saat pembekuan disetujui, pakai `mode: "cutover"` pada manifest. Mode ini memeriksa saldo awal, saldo persediaan dan kecocokan database dengan salinan sumber. Cocokkan angka rekap dengan salinan final dan pindai 30 label fisik BP/Pemda dengan petugas. Bulan cutoff, koreksi, pemetaan pegawai, ukuran stiker dan penugasan akun ditetapkan menggunakan data lapangan.

## Pengujian dan paket rilis

```sh
node --test tests/assets.test.mjs tests/asset-finance.test.mjs tests/nav-icons.test.mjs tests/role-permissions.test.mjs
node scripts/verify-assets-import-postgres.mjs
node scripts/verify-assets-purge-postgres.mjs
node scripts/verify-assets-ui.mjs <playwright-core/index.mjs> <chromium>
```

Untuk rilis yang disetujui, urutannya migrasi aditif register, persediaan/penyusutan dan akses/impor, lalu `supabase/deploy/portal-api/index.ts` dan paket Pages. Pembangun `scripts/build-assets-deploy.mjs <snapshot> <sha256>` memeriksa snapshot sumber dan menambahkan rute modul ke gateway. Aplikasi lokal memakai skema SQLite di `lib/assets-schema.sql` dan `lib/asset-finance-schema.sql`. Pembuatan PR ini tidak memerlukan akses ke platform vendor atau produksi.

### Rilis PR #56

1. Jalankan migrasi `20261204150401_assets_register.sql`, `20261204150455_asset_inventory_finance.sql`, lalu `20261204201501_asset_access_import.sql`. Migrasi ketiga memberi Super Admin semua izin `assets.*` dan `inventory.*`, sehingga ruang kerja Aset langsung tampil baginya.
2. Segera sesudahnya deploy `portal-api`: snapshot dasar `1787cf27968fa246a30f18ea158d9f6d730346fbc5244a1a2c808995cf569afd` (master `b6ed07c`) → `a3392fcb12c6529070f973b6859dd6f9f0eb2093c7221cfce852c8a8004d9af6` (modul Aset ditambah konstanta Etika Kunjungan). Simpan dulu salinan versi aktif. Bila SHA-256 versi aktif berbeda, jalankan `node scripts/build-assets-deploy.mjs <aktif.ts> <sha256>`, lalu `node scripts/build-visits-update.mjs` pada hasilnya (dengan SHA-256 hasil itu), dan deploy keluaran terakhir. Urutan kedua pembangun tidak mengubah hasil.
3. Pages ikut merge ke `master`. Ruang kerja Aset hanya tampil bagi akun yang memegang izin `assets.*` atau `inventory.*`, jadi merge sebelum migrasi tidak mengubah tampilan akun lain.
4. Pages menayangkan PWA pos 2.5.1 setelah merge. Simpan salinan Edge `guide-form` yang aktif, lalu deploy `supabase/deploy/guide-form/index.ts` dengan SHA-256 `0a6cf402294d98ced975896b0e651bba890986b4a50f64df65faf45bf112c04c`. Gunakan versi dan checksum di langkah ini untuk rilis PR #56. PWA mengirim Etika dalam rentang 0 … −10. Kiriman ulang penilaian pada guide dan pos yang sama tetap memakai nilai tersimpan, termasuk Etika positif lama. Riwayat HP menampilkan nilai yang dikonfirmasi server.

Rollback: deploy kembali salinan `portal-api` dari langkah 2, lalu revert merge bila ruang kerja perlu disembunyikan dari Super Admin. Revert merge juga mengembalikan HP pos ke PWA 2.4.5 (Etika plus), jadi kembalikan `guide-form` bersamanya. Tabel, izin dan template peran bersifat aditif dan boleh dibiarkan; cabut penugasan peran Aset bila sudah diberikan. Impor pratinjau data vendor dihapus dengan `scripts/purge-assets-preview.mjs` (lihat Hapus impor pratinjau); impor cutover tidak bisa dihapus dengan skrip itu.

### Rilis urutan "Terakhir diinput" dan Nama Pengguna

Tanpa migrasi: nama yang tidak cocok dengan pegawai disimpan di kolom `assets.legacy_employee`, kolom yang sama dengan nama Pengguna hasil impor. Simpan dulu salinan `portal-api` aktif, lalu deploy `supabase/deploy/portal-api/index.ts` SHA-256 `603807a2746899209b10da57842e3aae3c68f9af84f9b517364464c34bcc9787`, dibangun dari snapshot master `481b94a` (`a3392fcb12c6529070f973b6859dd6f9f0eb2093c7221cfce852c8a8004d9af6`). Membangun dari versi PR #59 sebelumnya (`3250935589e57368b6e0c69ee9cbf10f44cfc66cd5b269daac81b48fafd5d081`, bila sudah sempat di-deploy) menghasilkan berkas yang sama. Bila SHA-256 versi aktif lain lagi, jalankan `node scripts/build-assets-deploy.mjs <aktif.ts> <sha256>` dan deploy hasilnya. Deploy `portal-api` sebelum merge: Pages baru dengan API lama tidak menyimpan Nama Pengguna (Tambah Aset bernama pengguna ditolak, Edit Data Aset mengabaikan perubahan nama) dan pilihan urutan belum berpengaruh.

Rollback: deploy kembali salinan `portal-api` dan revert merge. Nama yang sudah tersimpan sebagai teks tetap tampil di kolom Pengguna.

### Rilis label 50 × 30 mm

Hanya Pages (berkas `public/assets.js`, `public/asset-ui.js`, `public/assets.css`); tanpa migrasi dan tanpa deploy `portal-api`. Rollback: revert merge.

Integrasi penerimaan Pengadaan, Asetku, permintaan barang oleh unit dan cakupan per unit mengikuti tahap setelah operasional awal.
