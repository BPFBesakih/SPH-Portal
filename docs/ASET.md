# Aset dan Persediaan

Ruang kerja **Aset** tersedia di pemilih modul Portal untuk akun dengan izin aset atau persediaan. Menu **Asset**, **Aset Pemda** dan **Inventory** mempertahankan istilah sistem sebelumnya. Beranda menampilkan ringkasan sesuai akses akun.

## Panduan petugas

- **Pengecekan Asset** dan **Pengecekan Aset Pemda** menerima kode yang diketik, scanner yang mengirim Enter, atau kamera HP. Jika kamera meminta izin, izinkan akses saat memakai halaman. Portal mencocokkan kode persis. Untuk QR berupa URL, Portal membaca kode atau ID dari URL tersebut secara lokal. Periksa nama dan kode sebelum menambah riwayat.
- **Daftar Aset** menyediakan pencarian, saringan, detail, pencetakan QR satu atau beberapa unit dan ekspor hasil saringan bagi peran yang berhak. Kode vendor lama dengan titik atau tanda hubung tetap disimpan persis. Aset BP baru mendapat nomor lanjutan per kategori dan subkategori. **Jumlah** menghasilkan satu kode untuk setiap unit. Pilih **Urutan → Terakhir diinput** untuk menampilkan aset yang paling baru dicatat di atas beserta kolom **Diinput** (WITA). Untuk data hasil impor, waktu itu adalah waktu input di platform lama. Data impor yang tidak membawa waktu input dari platform lama tampil **Tidak tercatat** dan diletakkan paling akhir, bukan dianggap terbaru karena waktu impornya. Ekspor mengikuti urutan yang dipilih.
- **Cetak label** membuat satu label QR berukuran 50 × 30 mm per halaman untuk printer label thermal Clabel, tanpa aplikasi Clabel trade. **Susunan label** memilih QR + kode (seperti label yang sudah tertempel) atau QR + nama aset + kode; pilihan diingat di browser itu. Pengaturan sekali per komputer: pasang driver Windows Clabel (unduhan "Print Driver" di situs Clabel) sehingga printer muncul di Printer & scanner, lalu di **Preferensi pencetakan** (Printing preferences) printer itu set ukuran kertas 50 × 30 mm dan jenis kertas label bercelah (gap). Saat mencetak dari Chrome/Edge: pilih printer label, Margin **Default**, Skala **Default**, matikan **Header dan footer**. Cetak satu label uji dulu setiap kali ganti gulungan stiker.
- **Nama Pengguna** diketik bebas seperti platform lama, misalnya nama pegawai, tamu, atau ruangan. Daftar pegawai muncul sebagai saran. Nama yang sama dengan nama satu pegawai aktif otomatis ditautkan ke pegawai itu (huruf besar/kecil, spasi di tepi, dan spasi ganda diabaikan, baik pada nama yang diketik maupun nama di data pegawai); nama lain disimpan sebagai teks. Isian kosong atau hanya tanda strip (`-`, `--`) berarti tanpa pengguna. Di Tambah Aset, mengisi nama mengubah Status menjadi Digunakan. Mengubah atau mengosongkan Nama Pengguna di **Edit Data Aset** otomatis mencatat Penyerahan atau Pengembalian bertanggal hari ini di History, dengan catatan `Pengguna: lama → baru`, dan status ikut Digunakan atau Tersedia. Data lama yang bernama pengguna tetapi statusnya bukan Digunakan (mis. Tersedia atau Perbaikan) tetap mencatat Pengembalian saat namanya dikosongkan; statusnya tidak berubah dan catatannya diberi `Status tetap …`.
- **Lokasi** selalu dipilih dari daftar baku di **Pengaturan → Lokasi**. Huruf besar/kecil dan spasi ganda diabaikan saat dicocokkan. Pengelola Aset dapat mengetik lokasi yang belum ada; layar memberi tahu bahwa nama itu akan ditambahkan sebagai lokasi baru. Petugas hanya dapat memilih yang sudah ada, supaya daftarnya tidak kembali beragam. Mengubah Lokasi di **Edit Data Aset** otomatis mencatat **Pindah Lokasi** bertanggal hari ini di History dengan catatan `Lokasi: lama → baru`. Kondisi dan status tetap diubah lewat Tambah Riwayat/Pengecekan atau Cek Cepat.
- **History** mencatat pengecekan, penyerahan, pengembalian, perbaikan, hilang dan penghapusan. Tanggal mengikuti WITA. Pencatatan mundur hingga 30 hari meminta alasan. Penyerahan mencatat pengguna baru (nama bebas, lokasi tujuan boleh dikosongkan), pengembalian mengosongkan pemegang. Keduanya menambahkan `Pengguna: lama → baru` ke catatan. Setiap riwayat yang memindahkan barang menambahkan `Lokasi: lama → baru`. Laporan hilang dan penghapusan menunggu keputusan pengelola. Persetujuan dengan tanggal keluar yang memengaruhi periode penyusutan tertutup akan ditolak. Tambahkan berita acara untuk penghapusan. Pembatalan pencatatan aset memerlukan alasan dan hanya untuk aset tanpa riwayat yang berlaku; pengajuan yang sudah ditolak tidak menghalanginya, pengajuan yang masih terbuka harus diputuskan dulu.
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

Hasil yang sama dengan catatan resmi (kondisi, lokasi dan Nama Pengguna tidak berubah) **langsung tersimpan** dan tanggal terakhir dicek diperbarui. Bila ada yang berubah, simpanan petugas menjadi pengajuan **Pengecekan** dengan usulan kondisi, lokasi dan Nama Pengguna; layar memberi tahu mana yang berlaku sebelum disimpan. Kondisi harus dipilih secara aktif, ruangan yang tidak terdaftar ditolak untuk petugas, dan pencarian dikunci selama pengiriman. Setelah disetujui oleh salah satu Pengelola atau Super Admin, tanggal terakhir dicek dan data resmi diperbarui secara atomik; perubahan pengguna menjadi riwayat Penyerahan atau Pengembalian tersendiri. Bila sinyal putus, tekan **Muat ulang barang ini**: status menunggu persetujuan menunjukkan pengajuan sudah diterima, bukan data resmi sudah berubah. Cek Cepat memerlukan internet.

- Barang tanpa label atau label rusak: **Hilang Barcode**.
- Barang yang tidak ketemu: ketik kodenya, pilih **Tidak ketemu/hilang**. Status resmi Hilang menunggu persetujuan Pengelola Aset. Pengelola menemukan usulannya di Daftar Aset lewat **Saringan lainnya → Hasil inventarisasi → Tidak ketemu/hilang**, lalu **Lihat usulan kehilangan**.
- Lokasi yang belum ada di daftar: petugas meminta Pengelola Aset menambahkannya.
- Aset berstatus Hilang atau Dihapuskan yang ternyata ditemukan belum bisa dikembalikan ke register lewat layar. Catat kodenya untuk Pengelola.

### 3. Pengajuan & Persetujuan

- **Tanpa persetujuan:** pengecekan petugas bertanggal hari ini yang hasilnya sama dengan catatan resmi. Yang bertambah hanya riwayat dan tanggal ceknya. Pengecekan bertanggal mundur tetap diajukan.
- Petugas dapat mengajukan **Edit Data Aset**, **Cek Cepat**, serta perubahan lewat **Tambah Riwayat/Pengecekan**. Data resmi tidak berubah saat pengajuan; hanya versi data dan jejak usulan dicatat.
- Pengelola Aset dan Super Admin dapat mengedit atau mencatat pengecekan langsung tanpa persetujuan tambahan. Untuk kehilangan dan penghapusan, tahap persetujuan yang sudah ada tetap dipertahankan.
- Buka **Asset → Pengajuan & Persetujuan**. Petugas melihat pengajuan sendiri. Pengelola melihat pengajuan BP dan Pemda **per ruangan** (ruangan yang diusulkan, atau lokasi tercatat bila barang tidak pindah; lokasi lama yang hanya berisi strip masuk ke **Tanpa lokasi**): buka satu ruangan, periksa perubahannya, hapus centang yang meragukan, lalu tekan **Setujui** sekali untuk paling banyak 50 pengajuan. Cukup satu pengelola atau Super Admin menyetujui.
- Pengajuan yang datanya sudah berubah dilewati dan alasannya ditampilkan; pengajuan lain tetap tersimpan. Menolak dilakukan lewat **Tinjau** dan wajib beralasan; menyetujui tidak perlu alasan. Penolakan tidak mengubah data resmi.
- **Barang hilang dan penghapusan** tampil terpisah dan selalu ditinjau satu per satu.
- Satu aset hanya boleh memiliki satu pengajuan terbuka. Perubahan lain, termasuk perapian lokasi, diblokir sampai pengajuan selesai. Versi data diverifikasi saat persetujuan agar usulan lama tidak menimpa data baru.
- Lokasi baru, tambah/batalkan aset, nilai perolehan dan konfigurasi tetap bukan kewenangan petugas. Pengajuan bukan izin untuk menghapus atau mengubah harga.

Data di portal adalah data resmi (lihat [Status data](#status-data)); hanya pembaruan langsung Pengelola dan pengajuan yang telah disetujui yang berlaku.

## Akses

| Template peran | Tugas utama |
| --- | --- |
| ASET_PETUGAS | Membaca register, mengajukan edit dan cek aset (termasuk Cek Cepat) serta riwayat, memantau keputusan, mencetak label. Memilih lokasi dari daftar, tidak menambah lokasi baru. Nilai perolehan dan nilai buku disembunyikan. |
| ASET_PENGELOLA | Mengelola register dan daftar referensi, merapikan dan menambah lokasi, menyetujui/menolak seluruh pengajuan petugas, mengubah data langsung dan membatalkan kesalahan. |
| ASET_KEUANGAN | Memeriksa nilai, menyetujui saldo awal, menutup bulan serta mengekspor laporan aset dan rekap persediaan. |
| ASET_PIMPINAN | Melihat nilai, register, penyusutan dan laporan aset. |
| PERSEDIAAN_PETUGAS | Membaca barang dan mencatat mutasi masuk atau keluar. |
| PERSEDIAAN_PENGELOLA | Mengelola barang, mutasi, opname, koreksi dan laporan persediaan. |

Gunakan cakupan **ALL** untuk peran Aset. Super Admin terhitung sebagai Pengelola. Penugasan awal: dua pegawai pengelola yang dinominasikan; petugas dari posisi koordinator/staf Infrastruktur, MEP dan IT, serta hanya satu pegawai SDM yang dinominasikan. Skrip `scripts/assign-asset-team.sql` memilih penempatan primer aktif dan akun portal aktif; tidak membuat akun, tidak mengubah role modul lain, dan tidak menambah role redundan pada Super Admin. ID pegawai kedua pengelola dan petugas SDM dimasukkan saat rilis secara privat, bukan disimpan dalam repository. Jalankan ulang setelah akun tim yang belum tersedia dibuat dan daftar terbaru diverifikasi. Nama teknis izin mengikuti awalan `assets.*` dan `inventory.*` sesuai aturan tabel izin Portal. Drive menyimpan lampiran kejadian di folder privat `SPH-Portal-Aset`.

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

### Rilis lokasi baku, Cek Cepat dan persetujuan petugas

Migrasi aditif `20261223005748_asset_officer_approval.sql` membuat tabel privat `portal.asset_event_proposals` (RLS aktif, akses langsung dicabut) dan indeks pengajuan tertunda. Tidak mengubah data aset yang sudah ada.

1. Hentikan sementara penulisan Aset selama rilis. Simpan salinan `portal-api` aktif dan periksa SHA-256 terhadap snapshot master `c8cdabc` (`de44d78f943de0b75e12cab5a635e9b1e427198da735fbc8805f6f34c1a6bbda`).
2. Terapkan migrasi sebelum deploy. Deploy `supabase/deploy/portal-api/index.ts`; bila snapshot produksi berubah, bangun ulang dari salinan aktif dengan `node scripts/build-assets-deploy.mjs <aktif.ts> <sha256>` agar modul lain tidak mundur.
3. Merge ke master setelah API sehat. Pages menayangkan bundel sesuai `site-info/dist/portal-static/manifest.json`. Uji regresi, pengajuan petugas, keputusan Pengelola dan Super Admin, serta kamera HP fisik.
4. Preview penugasan role dengan `psql -v manager_one=ID -v manager_two=ID -v sdm_officer=ID -f scripts/assign-asset-team.sql` (default ROLLBACK). Verifikasi ID pegawai, daftar penempatan, dan akun yang belum aktif. Hanya setelah persetujuan rilis jalankan lagi dengan `-v apply=true`. Simpan ID role assignment dari RETURNING untuk rollback. Tanpa `psql`, pakai `scripts/assign-asset-team-editor.sql` di SQL Editor Supabase: isi nama, nomor, atau ID ketiga pegawai, Run untuk pratinjau, lalu ubah `terapkan` menjadi `true` dan Run sekali lagi. Aturan penugasannya sama. Buat akun yang belum tersedia melalui alur Admin biasa bila disetujui.
5. Standardisasi lokasi dalam batch kecil, lalu buka kembali operasi Aset.

**Rollback:** hentikan penulisan Aset. Sebelum mengembalikan API lama, selesaikan pengajuan yang masih tertunda dengan API baru atau nonaktifkan akses tulis/approval sementara (API lama tidak memahami jenis proposal baru). Cabut hanya role assignment yang baru dibuat jika perlu; jangan cabut Super Admin atau role modul lain. Deploy salinan API aktif sebelumnya dan revert merge; pertahankan tabel proposal/riwayat dan data yang sudah disetujui. Jika rollback darurat, jangan gunakan History approval versi lama untuk memutus pengajuan baru. Jangan menghapus seluruh relasi lokasi atau proposal secara massal.

Integrasi penerimaan Pengadaan, Asetku, permintaan barang oleh unit dan cakupan per unit mengikuti tahap setelah operasional awal.
