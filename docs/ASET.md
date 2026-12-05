# Aset dan Persediaan

Ruang kerja **Aset** tersedia di pemilih modul Portal untuk akun dengan izin aset atau persediaan. Menu **Asset**, **Aset Pemda** dan **Inventory** mempertahankan istilah sistem sebelumnya. Beranda menampilkan ringkasan sesuai akses akun.

## Panduan petugas

- **Pengecekan Asset** dan **Pengecekan Aset Pemda** menerima kode yang diketik, scanner yang mengirim Enter, atau kamera HP. Jika kamera meminta izin, izinkan akses saat memakai halaman. Portal mencocokkan kode persis. Untuk QR berupa URL, Portal membaca kode atau ID dari URL tersebut secara lokal. Periksa nama dan kode sebelum menambah riwayat.
- **Daftar Aset** menyediakan pencarian, saringan, detail, pencetakan QR satu atau beberapa unit dan ekspor hasil saringan bagi peran yang berhak. Kode vendor lama dengan titik atau tanda hubung tetap disimpan persis. Aset BP baru mendapat nomor lanjutan per kategori dan subkategori. **Jumlah** menghasilkan satu kode untuk setiap unit.
- **History** mencatat pengecekan, penyerahan, pengembalian, perbaikan, hilang dan penghapusan. Tanggal mengikuti WITA. Pencatatan mundur hingga 30 hari meminta alasan. Penyerahan mencatat pengguna baru, pengembalian mengosongkan pemegang. Laporan hilang dan penghapusan menunggu keputusan pengelola. Tambahkan berita acara untuk penghapusan. Pembatalan pencatatan aset memerlukan alasan.
- **Inventory** memuat data barang, satuan, kategori, group, ambang stok dan kartu stok. Petugas mencatat barang masuk dan keluar. Pengelola dapat melakukan opname, koreksi dan mutasi pembalik. Saldo sesudah mutasi harus nol atau lebih.
- **Penyusutan** menampilkan perhitungan bulanan mulai bulan perolehan. **Laporan** menampilkan harga perolehan, beban bulan ini, akumulasi, nilai buku dan jumlah aset per kelompok. Keuangan dapat menyimpan saldo awal yang disahkan dan menutup bulan. Angka periode tertutup dibaca kembali dari snapshot. Gunakan ekspor Excel atau **Cetak / PDF** untuk laporan bertanda tangan.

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

Saat pembekuan disetujui, pakai `mode: "cutover"` pada manifest. Mode ini memeriksa saldo awal, saldo persediaan dan kecocokan database dengan salinan sumber. Cocokkan angka rekap dengan salinan final dan pindai 30 label fisik BP/Pemda dengan petugas. Bulan cutoff, koreksi, pemetaan pegawai, ukuran stiker dan penugasan akun ditetapkan menggunakan data lapangan.

## Pengujian dan paket rilis

```sh
node --test tests/assets.test.mjs tests/asset-finance.test.mjs tests/nav-icons.test.mjs
node scripts/verify-assets-import-postgres.mjs
```

Untuk rilis yang disetujui, urutannya migrasi aditif register, persediaan/penyusutan dan akses/impor, lalu `supabase/deploy/portal-api/index.ts` dan paket Pages. Pembangun `scripts/build-assets-deploy.mjs <snapshot> <sha256>` memeriksa snapshot sumber dan menambahkan rute modul ke gateway. Aplikasi lokal memakai skema SQLite di `lib/assets-schema.sql` dan `lib/asset-finance-schema.sql`. Pembuatan PR ini tidak memerlukan akses ke platform vendor atau produksi.

Integrasi penerimaan Pengadaan, Asetku, permintaan barang oleh unit dan cakupan per unit mengikuti tahap setelah operasional awal.
