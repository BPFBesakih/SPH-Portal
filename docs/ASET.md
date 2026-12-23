# Aset dan Persediaan

Ruang kerja **Aset** tersedia di pemilih modul Portal untuk akun dengan izin aset atau persediaan. Menu **Asset**, **Aset Pemda** dan **Inventory** mempertahankan istilah sistem sebelumnya. Beranda menampilkan ringkasan sesuai akses akun.

## Panduan petugas

- **Pengecekan Asset** dan **Pengecekan Aset Pemda** menerima kode yang diketik, scanner yang mengirim Enter, atau kamera HP. Jika kamera meminta izin, izinkan akses saat memakai halaman. Portal mencocokkan kode persis. Untuk QR berupa URL, Portal membaca kode atau ID dari URL tersebut secara lokal. Periksa nama dan kode sebelum menambah riwayat.
- **Daftar Aset** menyediakan pencarian, saringan, detail, pencetakan QR satu atau beberapa unit dan ekspor hasil saringan bagi peran yang berhak. Kode vendor lama dengan titik atau tanda hubung tetap disimpan persis. Aset BP baru mendapat nomor lanjutan per kategori dan subkategori. **Jumlah** menghasilkan satu kode untuk setiap unit. Pilih **Urutan → Terakhir diinput** untuk menampilkan aset yang paling baru dicatat di atas beserta kolom **Diinput** (WITA). Untuk data hasil impor, waktu itu adalah waktu input di platform lama. Data impor yang tidak membawa waktu input dari platform lama tampil **Tidak tercatat** dan diletakkan paling akhir, bukan dianggap terbaru karena waktu impornya. Ekspor mengikuti urutan yang dipilih.
- **Cetak label** membuat satu label QR berukuran 50 × 30 mm per halaman untuk printer label thermal Clabel, tanpa aplikasi Clabel trade. **Susunan label** memilih QR + kode (seperti label yang sudah tertempel) atau QR + nama aset + kode; pilihan diingat di browser itu. Pengaturan sekali per komputer: pasang driver Windows Clabel (unduhan "Print Driver" di situs Clabel) sehingga printer muncul di Printer & scanner, lalu di **Preferensi pencetakan** (Printing preferences) printer itu set ukuran kertas 50 × 30 mm dan jenis kertas label bercelah (gap). Saat mencetak dari Chrome/Edge: pilih printer label, Margin **Default**, Skala **Default**, matikan **Header dan footer**. Cetak satu label uji dulu setiap kali ganti gulungan stiker.
- **Nama Pengguna** diketik bebas seperti platform lama, misalnya nama pegawai, tamu, atau ruangan. Daftar pegawai muncul sebagai saran. Nama yang sama dengan nama satu pegawai aktif otomatis ditautkan ke pegawai itu (huruf besar/kecil, spasi di tepi, dan spasi ganda diabaikan, baik pada nama yang diketik maupun nama di data pegawai); nama lain disimpan sebagai teks. Isian kosong atau hanya tanda strip (`-`, `--`) berarti tanpa pengguna. Di Tambah Aset, mengisi nama mengubah Status menjadi Digunakan. Mengubah atau mengosongkan Nama Pengguna di **Edit Data Aset** otomatis mencatat Penyerahan atau Pengembalian bertanggal hari ini di History, dengan catatan `Pengguna: lama → baru`, dan status ikut Digunakan atau Tersedia. Data lama yang bernama pengguna tetapi statusnya bukan Digunakan (mis. Tersedia atau Perbaikan) tetap mencatat Pengembalian saat namanya dikosongkan; statusnya tidak berubah dan catatannya diberi `Status tetap …`.
- **Lokasi** selalu dipilih dari daftar baku di **Pengaturan → Lokasi**. Huruf besar/kecil dan spasi ganda diabaikan saat dicocokkan. Pengelola Aset dapat mengetik lokasi yang belum ada; layar memberi tahu bahwa nama itu akan ditambahkan sebagai lokasi baru. Petugas hanya dapat memilih yang sudah ada, supaya daftarnya tidak kembali beragam. Mengubah Lokasi di **Edit Data Aset** otomatis mencatat **Pindah Lokasi** bertanggal hari ini di History dengan catatan `Lokasi: lama → baru`. Kondisi dan status tetap diubah lewat Tambah Riwayat/Pengecekan atau Cek Cepat.
- **History** mencatat pengecekan, penyerahan, pengembalian, perbaikan, hilang dan penghapusan. Tanggal mengikuti WITA. Pencatatan mundur hingga 30 hari meminta alasan. Penyerahan mencatat pengguna baru (nama bebas, lokasi tujuan boleh dikosongkan), pengembalian mengosongkan pemegang. Keduanya menambahkan `Pengguna: lama → baru` ke catatan. Setiap riwayat yang memindahkan barang menambahkan `Lokasi: lama → baru`. Laporan hilang dan penghapusan menunggu keputusan pengelola. Persetujuan dengan tanggal keluar yang memengaruhi periode penyusutan tertutup akan ditolak. Tambahkan berita acara untuk penghapusan. Pembatalan pencatatan aset memerlukan alasan.
- **Inventory** memuat data barang, satuan, kategori, group, ambang stok dan kartu stok. Petugas mencatat barang masuk dan keluar. Pengelola dapat melakukan opname, koreksi dan mutasi pembalik. Saldo sesudah mutasi harus nol atau lebih. Satuan terkunci setelah barang memiliki saldo atau riwayat mutasi. Daftar Inventory juga memiliki **Urutan → Terakhir diinput**.
- **Penyusutan** menampilkan perhitungan bulanan mulai bulan perolehan. **Laporan** menampilkan harga perolehan, beban bulan ini, akumulasi, nilai buku dan jumlah aset per kelompok. Angka penyusutan dan laporan menggambarkan posisi akhir bulan: aset yang dibatalkan karena salah input tidak dihitung, dan aset Hilang atau Dihapuskan tidak dihitung lagi mulai bulan keluarnya. Keuangan dapat menyimpan saldo awal yang disahkan dan menutup bulan, termasuk bulan tanpa aset. Angka periode tertutup dibaca kembali dari snapshot. Gunakan ekspor Excel atau **Cetak / PDF** untuk laporan bertanda tangan.

## Inventarisasi ulang

### 1. Rapikan lokasi lama (Pengelola Aset, sekali di awal)

Aset impor menyimpan lokasi sebagai teks bebas (`assets.legacy_location`), sehingga belum muncul di saringan Lokasi. Buka **Pengaturan → Lokasi → Rapikan lokasi lama**.

1. Portal mengelompokkan penulisan yang setara, misalnya `GUDANG LT.1` dan `Gudang Lantai 1`, lalu mengusulkan satu nama. Angka yang berbeda (Lantai 1 dan Lantai 2) tidak pernah digabung. Penulisan yang mirip, misalnya beda satu huruf, hanya diberi keterangan **Mirip dengan**.
2. Centang penulisan yang benar dan perbaiki nama lokasi bakunya. Beri nama yang sama pada dua baris untuk menyatukannya.
3. Tekan **Hubungkan yang dicentang**, periksa ringkasan jumlah aset dan lokasi baru, lalu simpan. Tidak ada yang berubah sebelum langkah ini.

Perapian bukan perpindahan barang, jadi tidak masuk History; jejaknya ada di audit (`LINK`). Teks aslinya tetap disimpan. Hubungan yang keliru diperbaiki di **Sudah dihubungkan**. Aset yang lokasinya sudah dikonfirmasi lewat pengecekan atau diubah lewat Edit tidak ikut berpindah.

### 2. Cek Cepat (petugas, per ruangan)

1. Buka **Cek Cepat** di HP dan pilih **Lokasi sekarang**. Pilihan itu diingat di peramban sampai diganti.
2. Pindai label dengan **Kamera** atau scanner, atau ketik kodenya. Aset BP dan Pemda dicari sekaligus.
3. Pilih hasil: Baik, Rusak ringan, Rusak berat, atau Tidak ketemu/hilang. Periksa Lokasi dan Nama Pengguna. Bila berbeda dari catatan, layar menuliskan perubahan yang akan disimpan.
4. Tekan **Simpan dan lanjut**. Kamera terbuka lagi untuk barang berikutnya dan mengabaikan label yang baru saja diproses.

Satu simpanan mencatat **Pengecekan** dan tanggal terakhir dicek. Perubahan pengguna menjadi riwayat Penyerahan atau Pengembalian tersendiri. Semuanya tersimpan bersama atau tidak sama sekali. Bila sinyal terputus saat menyimpan dan muncul pesan data sudah berubah, tekan **Muat ulang barang ini**; tanda **Sudah dicek hari ini** berarti simpanan sebelumnya sudah masuk. Cek Cepat memerlukan sambungan internet.

- Barang tanpa label atau label rusak: **Hilang Barcode**.
- Barang yang tidak ketemu: ketik kodenya, pilih **Tidak ketemu/hilang**. Status resmi Hilang menunggu persetujuan Pengelola Aset. Pengelola menemukan usulannya di Daftar Aset lewat **Saringan lainnya → Hasil inventarisasi → Tidak ketemu/hilang**, lalu **Lihat usulan kehilangan**.
- Lokasi yang belum ada di daftar: petugas meminta Pengelola Aset menambahkannya.
- Aset berstatus Hilang atau Dihapuskan yang ternyata ditemukan belum bisa dikembalikan ke register lewat layar. Catat kodenya untuk Pengelola.

Data aset di portal adalah data resmi (lihat [Status data](#status-data)), jadi hasil pengecekan langsung berlaku.

## Akses

| Template peran | Tugas utama |
| --- | --- |
| ASET_PETUGAS | Membaca register, mengecek aset (termasuk Cek Cepat), mencatat History dan mencetak label. Memilih lokasi dari daftar, tidak menambah lokasi baru. Nilai perolehan dan nilai buku disembunyikan. |
| ASET_PENGELOLA | Mengelola register dan daftar referensi, merapikan dan menambah lokasi, memeriksa kejadian, menyetujui penghapusan atau kehilangan dan membatalkan kesalahan. |
| ASET_KEUANGAN | Memeriksa nilai, menyetujui saldo awal, menutup bulan serta mengekspor laporan aset dan rekap persediaan. |
| ASET_PIMPINAN | Melihat nilai, register, penyusutan dan laporan aset. |
| PERSEDIAAN_PETUGAS | Membaca barang dan mencatat mutasi masuk atau keluar. |
| PERSEDIAAN_PENGELOLA | Mengelola barang, mutasi, opname, koreksi dan laporan persediaan. |

Migrasi membuat template peran tanpa menetapkan akun. Pilih cakupan **ALL** untuk petugas modul ini. Super Admin menerima semua izin modul. Nama teknis izin mengikuti awalan `assets.*` dan `inventory.*` sesuai aturan tabel izin Portal. Drive menyimpan lampiran kejadian di folder privat `SPH-Portal-Aset`.

## Status data

Diputuskan 23 Desember 2026: impor 7 Desember 2026 dipakai sebagai **data resmi**. Rencana menghapusnya lalu mengimpor ulang dibatalkan. Aplikasi tidak membedakan `mode` impor, jadi tidak ada yang perlu diubah di basis data.

- **Jangan jalankan skrip atau SQL hapus pratinjau** (PR #57). Aset, daftar lokasi, dan hasil pengecekan akan ikut terhapus.
- **Input di platform lama dihentikan.** Aset yang diinput di sana setelah 7 Desember ditambahkan lewat **Tambah Aset**, urut menurut kodenya dan sebelum aset baru lain di subkategori yang sama. Kedua sistem melanjutkan nomor urut yang sama, jadi cocokkan kode yang dibuat portal dengan label yang sudah tertempel.
- **Persediaan** disamakan dengan **opname** di portal pada hari pindah, karena mutasi di platform lama setelah 7 Desember tidak ikut terbawa.
- **Penyusutan:** sampai November 2026 portal memakai arsip platform lama. Mulai Desember 2026 portal menghitung garis lurus sejak bulan perolehan, sehingga akumulasinya bisa berbeda dari arsip. Keuangan menetapkan saldo awal atau menerima hitungan portal **sebelum menutup bulan pertama**; saldo awal tidak bisa diubah untuk bulan yang sudah ditutup.

## Paket migrasi vendor

Bagian ini menjelaskan jalur impor yang dipakai 7 Desember 2026. Mode `cutover` tidak dipakai lagi setelah keputusan di atas.


Siapkan salinan resmi vendor di direktori privat yang diabaikan Git, misalnya `data/imports/aset-uji`. Pertahankan salinan mentah dan buat paket JSON hasil pemetaan terpisah. Pakai ID internal yang stabil pada semua pengambilan data dan simpan ID asli sebagai string `legacy_id`. Referensi dalam paket menunjuk ID internal. Simpan nama lokasi, bidang dan pemegang asli di kolom `legacy_*` sambil mencocokkan referensi dengan data Portal. Tandai riwayat yang diduga ganda dan pertahankan kedua barisnya. Tandai barang merchandise historis dengan `is_active: 0` dan pertahankan riwayatnya.

Setiap entitas dalam `scripts/import-assets-legacy.mjs` memiliki berkas `<nama_tabel>.json` berisi array, termasuk array kosong jika sumber telah diperiksa dan tidak berisi baris. Daftar kolom masukan terdapat di awal skrip. Contoh paket sintetis yang dapat dijalankan ada di `scripts/verify-assets-import-postgres.mjs`.

`manifest.json` mencatat `version: 1`, bulan `cutoff_month` (YYYY-MM), penanggung jawab `approved_by`, serta `files` yang berisi jumlah baris dan SHA-256 berkas per entitas. Isi `cost_by_category` dari rekap sumber dengan kunci `REGULER/<id_kategori>` atau `PEMDA/<id_kategori>`. Untuk penyusutan, simpan arsip asli di `source_json`; saldo awal mencantumkan bulan, nilai akumulasi, akun Keuangan dan dasar persetujuan. Catat koreksi yang disahkan pada `opening_corrections` dengan ID aset dan alasannya.

```sh
node scripts/import-assets-legacy.mjs data/imports/aset-uji
node scripts/import-assets-legacy.mjs data/imports/aset-uji --sql data/imports/aset-uji/preview.sql
```

Perintah pertama memeriksa paket. Perintah kedua juga menghasilkan SQL privat untuk basis data tujuan. Uji SQL di basis data terisolasi lebih dahulu. Impor berjalan dalam satu transaksi, mencatat hash sumber dan baris, serta melanjutkan nomor kode dari angka tertinggi yang pernah dipakai. Pengiriman ulang paket utuh aman. Paket penuh berikutnya dapat menambahkan data. Perubahan pada baris yang sudah diimpor, baris yang hilang dan perbedaan saldo memerlukan rekonsiliasi.

Saat pembekuan disetujui, pakai `mode: "cutover"` pada manifest. Mode ini memeriksa saldo awal, saldo persediaan dan kecocokan database dengan salinan sumber. Cocokkan angka rekap dengan salinan final dan pindai 30 label fisik BP/Pemda dengan petugas. Bulan cutoff, koreksi, pemetaan pegawai, ukuran stiker dan penugasan akun ditetapkan menggunakan data lapangan.

## Pengujian dan paket rilis

```sh
node --test tests/assets.test.mjs tests/asset-finance.test.mjs tests/nav-icons.test.mjs tests/role-permissions.test.mjs
node scripts/verify-assets-import-postgres.mjs
node scripts/verify-assets-ui.mjs <playwright-core/index.mjs> <chromium>
```

Untuk rilis yang disetujui, urutannya migrasi aditif register, persediaan/penyusutan dan akses/impor, lalu `supabase/deploy/portal-api/index.ts` dan paket Pages. Pembangun `scripts/build-assets-deploy.mjs <snapshot> <sha256>` memeriksa snapshot sumber dan menambahkan rute modul ke gateway. Aplikasi lokal memakai skema SQLite di `lib/assets-schema.sql` dan `lib/asset-finance-schema.sql`. Pembuatan PR ini tidak memerlukan akses ke platform vendor atau produksi.

### Rilis PR #56

1. Jalankan migrasi `20261204150401_assets_register.sql`, `20261204150455_asset_inventory_finance.sql`, lalu `20261204201501_asset_access_import.sql`. Migrasi ketiga memberi Super Admin semua izin `assets.*` dan `inventory.*`, sehingga ruang kerja Aset langsung tampil baginya.
2. Segera sesudahnya deploy `portal-api`: snapshot dasar `1787cf27968fa246a30f18ea158d9f6d730346fbc5244a1a2c808995cf569afd` (master `b6ed07c`) → `a3392fcb12c6529070f973b6859dd6f9f0eb2093c7221cfce852c8a8004d9af6` (modul Aset ditambah konstanta Etika Kunjungan). Simpan dulu salinan versi aktif. Bila SHA-256 versi aktif berbeda, jalankan `node scripts/build-assets-deploy.mjs <aktif.ts> <sha256>`, lalu `node scripts/build-visits-update.mjs` pada hasilnya (dengan SHA-256 hasil itu), dan deploy keluaran terakhir. Urutan kedua pembangun tidak mengubah hasil.
3. Pages ikut merge ke `master`. Ruang kerja Aset hanya tampil bagi akun yang memegang izin `assets.*` atau `inventory.*`, jadi merge sebelum migrasi tidak mengubah tampilan akun lain.
4. Pages menayangkan PWA pos 2.5.1 setelah merge. Simpan salinan Edge `guide-form` yang aktif, lalu deploy `supabase/deploy/guide-form/index.ts` dengan SHA-256 `0a6cf402294d98ced975896b0e651bba890986b4a50f64df65faf45bf112c04c`. Gunakan versi dan checksum di langkah ini untuk rilis PR #56. PWA mengirim Etika dalam rentang 0 … −10. Kiriman ulang penilaian pada guide dan pos yang sama tetap memakai nilai tersimpan, termasuk Etika positif lama. Riwayat HP menampilkan nilai yang dikonfirmasi server.

Rollback: deploy kembali salinan `portal-api` dari langkah 2, lalu revert merge bila ruang kerja perlu disembunyikan dari Super Admin. Revert merge juga mengembalikan HP pos ke PWA 2.4.5 (Etika plus), jadi kembalikan `guide-form` bersamanya. Tabel, izin dan template peran bersifat aditif dan boleh dibiarkan; cabut penugasan peran Aset bila sudah diberikan. Batch impor data vendor belum bisa dihapus dengan skrip, jadi tetapkan alur pratinjau dan cutover sebelum mengimpor ke produksi.

### Rilis urutan "Terakhir diinput" dan Nama Pengguna

Tanpa migrasi: nama yang tidak cocok dengan pegawai disimpan di kolom `assets.legacy_employee`, kolom yang sama dengan nama Pengguna hasil impor. Simpan dulu salinan `portal-api` aktif, lalu deploy `supabase/deploy/portal-api/index.ts` SHA-256 `603807a2746899209b10da57842e3aae3c68f9af84f9b517364464c34bcc9787`, dibangun dari snapshot master `481b94a` (`a3392fcb12c6529070f973b6859dd6f9f0eb2093c7221cfce852c8a8004d9af6`). Membangun dari versi PR #59 sebelumnya (`3250935589e57368b6e0c69ee9cbf10f44cfc66cd5b269daac81b48fafd5d081`, bila sudah sempat di-deploy) menghasilkan berkas yang sama. Bila SHA-256 versi aktif lain lagi, jalankan `node scripts/build-assets-deploy.mjs <aktif.ts> <sha256>` dan deploy hasilnya. Deploy `portal-api` sebelum merge: Pages baru dengan API lama tidak menyimpan Nama Pengguna (Tambah Aset bernama pengguna ditolak, Edit Data Aset mengabaikan perubahan nama) dan pilihan urutan belum berpengaruh.

Rollback: deploy kembali salinan `portal-api` dan revert merge. Nama yang sudah tersimpan sebagai teks tetap tampil di kolom Pengguna.

### Rilis label 50 × 30 mm

Hanya Pages (berkas `public/assets.js`, `public/asset-ui.js`, `public/assets.css`); tanpa migrasi dan tanpa deploy `portal-api`. Rollback: revert merge.

### Rilis lokasi baku dan Cek Cepat

Tanpa migrasi: memakai tabel `asset_locations` dan kolom `assets.location_id`/`legacy_location` yang sudah ada.

1. Simpan salinan `portal-api` aktif, lalu deploy `supabase/deploy/portal-api/index.ts` SHA-256 `b2ca58dfc23def30a647eb16539924c02714da5a5be3c7859c6d402abe15ca6f`, dibangun dari snapshot master `c8cdabc` (`de44d78f943de0b75e12cab5a635e9b1e427198da735fbc8805f6f34c1a6bbda`). Bila SHA-256 versi aktif lain, jalankan `node scripts/build-assets-deploy.mjs <aktif.ts> <sha256>` dan deploy hasilnya.
2. Merge ke `master`; Pages menayangkan bundel `portal-98c951da3c7a.js`.

Deploy `portal-api` sebelum merge. Pages baru dengan API lama mengabaikan Nama Pengguna yang diubah di Cek Cepat, menolak perubahan Lokasi di Edit Data Aset, dan tidak menampilkan **Rapikan lokasi lama**. API baru dengan Pages lama aman.

Rollback: deploy kembali salinan `portal-api` dan revert merge. Lokasi yang sudah dihubungkan dan riwayat yang sudah tercatat tetap tampil dengan versi lama. Untuk melepas hubungan yang belum dikonfirmasi: `UPDATE portal.assets SET location_id=NULL,row_version=row_version+1 WHERE location_id IS NOT NULL AND legacy_location IS NOT NULL AND voided_at IS NULL;`

Integrasi penerimaan Pengadaan, Asetku, permintaan barang oleh unit dan cakupan per unit mengikuti tahap setelah operasional awal.
