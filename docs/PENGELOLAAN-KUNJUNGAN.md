# Pengelolaan Kunjungan — Penilaian Guide (tahap 1)

Ruang kerja kelima di portal. Penilaian guide di pos pemeriksaan dicatat lewat `bpbesakih.com/penilaian-guide/` (PWA hasil pindahan NilaiGuide) dan **disimpan di basis data portal**. Setiap penilaian disalin otomatis ke **spreadsheet baru** di Google Drive portal: folder `SPH-Portal-Kunjungan`, satu file per tahun (`Penilaian Guide 2026`), satu tab per bulan (`2026-11`). Kolom A–M sama dengan tab Evaluations lama: `evaluationId, timestamp, pos, guideId, guideName, uniform, idCard, review, etika, catatan, receivedAt, koreksiDari, status`. Sejak penilaian "100 − potongan" ditambah kolom N–T: `versi, seragam, teguran, pelanggaranBerat, apresiasi, petugas, nilai` (lihat [Penilaian "100 − potongan"](#penilaian-100--potongan)).

**Aplikasi NilaiGuide (nilaiguide.vercel.app), Apps Script, dan spreadsheet lamanya tidak disentuh.** Repo NilaiGuide hanya dipakai sebagai acuan aturan. HP pos pindah satu per satu; HP yang belum pindah tetap memakai aplikasi lama seperti biasa, dan datanya tetap masuk spreadsheet lama.

> Rancangan sebelumnya (jembatan ke Apps Script NilaiGuide, PR #17) dibatalkan atas permintaan pemilik. Kode jembatan sudah dihapus dari portal dan tidak pernah dipasang di NilaiGuide.

## Alur data

```
HP pos ──► /api/guide-form (Pages) ──► Edge guide-form ──► basis data portal (visit_evaluations)
                                              │ sesudah balasan dikirim (EdgeRuntime.waitUntil)
                                              ▼
                         Google Drive portal / SPH-Portal-Kunjungan / Penilaian Guide 2026 / tab 2026-11
```

- HP baru menerima ✅ setelah penilaian tersimpan di basis data portal. Penyalinan ke spreadsheet berjalan sesudahnya dan tidak memengaruhi kiriman; bila Google sedang bermasalah, baris menunggu di portal.
- Baris ditulis ke **posisi** yang dicatat portal, bukan ditambahkan di bawah. Percobaan ulang setelah gangguan menimpa baris yang sama, sehingga tidak ada baris ganda.
- Koreksi petugas mengubah status baris lama menjadi `diganti` di portal dan di spreadsheet.
- Hanya satu penyalinan berjalan pada satu waktu (lease di `visit_sheet_state`). Semua panggilan Google berjalan **di luar** transaksi basis data dan tidak memakai kunci global portal.
- Pemicu: setiap kiriman pos (dibatasi paling sering 20 detik sekali), dan tombol **Sinkronkan sekarang** di Tautan Pos.

## Aturan terima (dipindah dari `server-gas/03_Ingest.gs`)

| Aturan | Perilaku |
| --- | --- |
| Kiriman ulang | `evaluationId` yang sudah tersimpan diakui sebagai duplikat (✅), tidak disimpan dua kali. |
| Jeda | Guide + pos yang sama < 15 menit (selisih mutlak, lintas HP dan di dalam satu kiriman) ditolak. 15–60 menit diperingatkan aplikasi. |
| Koreksi | Hanya untuk guide, pos, dan tanggal WITA yang sama; baris lama ditandai `diganti`, tidak dihapus; satu baris hanya bisa dikoreksi sekali. |
| Guide | Harus terdaftar di Data Guide portal. Guide nonaktif tetap diterima. Nama diambil dari Data Guide, bukan dari HP. |
| Nilai | **Formulir 2.3+ (versi 2, PWA 2.3.0 ke atas):** ID-Card Terpasang/Tidak, Seragam Sesuai/Tidak Sesuai (PWA 2.6.0; "Kurang lengkap" masih diterima dari HP yang belum diperbarui), Etika bilangan bulat 0 sampai batas aturan bulan berjalan — 0..−10 sejak 6 Desember 2026 dan 0..−50 sejak aturan Januari 2027, sebelumnya −10..+10 (tidak boleh bersamaan dengan teguran; plus dari HP yang belum diperbarui ditolak dengan petunjuk memperbarui aplikasi), pelanggaran berat dan apresiasi masing-masing paling banyak satu kode (catatan wajib ≥ 3 huruf bila dipilih), `petugasId` opsional (harus petugas aktif). **Formulir 2.2** (teguran 0–2 kode berbeda dari daftar aktif, catatan wajib bila jenisnya "perlu catatan") tetap diterima dari HP yang belum diperbarui; tiap teguran disimpan sebagai Etika −1. **Cara lama (versi 1)** tetap diterima: Uniform −1/+1/+2, ID-card Ya/Tidak, Etika −5..+5. Catatan ≤ 500 huruf (disimpan apa adanya; di spreadsheet ditulis sebagai teks, tidak pernah menjadi rumus). |
| Jam HP | Jam yang lebih cepat dari server dipotong ke waktu terima, supaya penilaian tidak jatuh di tanggal yang belum terjadi. |
| Umur kiriman | **Baru:** penilaian yang tertahan di HP lebih dari 30 hari ditolak (pesan jelas di HP). Perlu untuk retensi di bawah. |

## Retensi 6 minggu

Supaya basis data tidak terus membesar, rincian penilaian disimpan 6 minggu (42 hari). Sebagai gambaran, 70–150 penilaian per hari hanya ±3–6 ribu baris per 6 minggu.

1. Sekali sehari (saat penyalinan berjalan), baris yang lebih tua dari 42 hari **dibaca ulang dari spreadsheet dan dicocokkan sel demi sel**.
2. Hari yang seluruh barisnya cocok dilipat ke **`visit_daily_totals`** (jumlah per hari, per guide, per pos) lalu dihapus dari basis data — dalam satu transaksi. `visit_monthly_totals` masih ikut diisi supaya `portal-api` versi sebelumnya tetap benar bila perlu rollback.
3. Baris yang belum tersalin, berbeda isinya (mis. diubah orang di spreadsheet), atau berpindah posisi **tidak dihapus**: baris itu ditulis ulang dulu, dan hari itu serta hari sesudahnya ditahan sampai cocok.
4. Batas umur kiriman 30 hari lebih pendek dari retensi 42 hari, sehingga kiriman ulang dari HP untuk penilaian yang sudah dihapus selalu ditolak, bukan tercatat dua kali.
5. Bila Google tidak bisa dihubungi atau Sheets API belum aktif, tidak ada yang dihapus.

Dashboard dan Laporan bisa dibuka untuk **rentang tanggal mana pun** — juga minggu dan bulan lama: angkanya dari rincian (6 minggu terakhir) ditambah rekap harian, persis sama dengan sebelum dilipat (diuji untuk setiap hari). Rincian per penilaian yang lebih tua dari 6 minggu dibuka di spreadsheet.

> Migrasi `20261104120000_visit_daily_totals_history.sql` harus dijalankan **sebelum pelipatan pertama** (paling cepat ±16 Desember 2026, 42 hari setelah penilaian portal pertama). Migrasi itu menolak berjalan bila `visit_monthly_totals` sudah berisi, supaya tidak ada bulan yang hanya punya ringkasan bulanan.

## Penilaian "100 − potongan + Etika"

> **Pembaruan 14 Desember 2026 (keputusan pemilik), berlaku mulai Januari 2027.** Potongan menjadi
> ID-Card −20, **Seragam −30 dengan dua pilihan saja** (Seragam Sesuai / Seragam Tidak Sesuai), dan
> **Etika sampai −50**. Jumlah ketiganya tepat 100, jadi nilai pengantaran terendah tetap 0.
> **Ambang layak reward ditiadakan** — pengantaran terlalu dinamis untuk satu ambang, jadi peringkat
> memakai nilai akhir dan yang tersisa sebagai syarat hanyalah minimal pengantaran serta tidak adanya
> pelanggaran berat terverifikasi. Rinciannya di [Potongan baru dan menu Review](#potongan-baru-dan-menu-review-14-desember-2026).

Dasar: usulan `usulan-rumus-nilai-pengantaran.md` yang disetujui pemilik 11 November 2026. ID-Card dan seragam dicatat sebagai **fakta**; nilai dihitung portal. Sejak 17 November 2026, atas permintaan pemilik, bagian "Teguran perilaku" diganti **Etika −10 … +10** seperti di aplikasi lama. **Sejak 6 Desember 2026 (keputusan pemilik) Etika hanya pengurangan: 0 … −10.** Etika plus yang sudah tersimpan sebelum rilis itu tetap apa adanya dan tetap dihitung; penilaian baru tidak bisa plus (lihat [Rilis Etika hanya pengurangan](#rilis-etika-hanya-pengurangan-pr-56)). Berbeda dengan ID-Card dan seragam, Etika adalah penilaian petugas, jadi patokannya disamakan untuk semua pos.

**Patokan Etika** (disetujui pemilik 18 November 2026; plus dihapus 6 Desember 2026), tampil di bawah penghitung Etika di HP, di panduan HP, dan di Aturan Nilai → Petunjuk di formulir pos:

- **0 = standar**: tertib dan tidak ada catatan khusus.
- **Minus** hanya untuk perilaku yang perlu ditegur (mis. meninggalkan tamu, main HP saat memandu). Seragam dan ID-Card sudah dinilai sendiri, jadi tidak dikurangi lagi lewat Etika.
- **Tidak ada plus.** Perilaku yang benar-benar menonjol (mis. menolong wisatawan) dicatat lewat **Apresiasi**, yang tidak masuk nilai. Sebelum 6 Desember 2026 patokannya: plus hanya untuk yang benar-benar menonjol.

Alasannya dari data lama (evaluasi 4 November): Pos 1 sebelum pukul 15.00 umumnya mengisi +1, sesudahnya lebih sering 0, dan Pos 3 hampir selalu 0; 97 dari 99 Etika minus jatuh pada penilaian yang seragamnya sudah tidak sesuai. Karena Etika kini langsung masuk nilai, kebiasaan seperti itu bisa mengubah status reward (mis. 10 pengantaran dengan 3 kali tanpa ID = 94, tetapi menjadi 95 bila setiap pengantaran diberi +1). Dashboard menampilkan Etika rata-rata per petugas untuk memantau patokan ini.

| Yang dicatat petugas | Pilihan | Pengaruh pada nilai (aturan awal 2026) | Mulai Januari 2027 |
| --- | --- | --- | --- |
| ID-Card | Terpasang / Tidak | Tidak: −20 | Tidak: −20 |
| Seragam | 2026: Lengkap / Kurang lengkap / Tidak berseragam. Sejak PWA 2.6.0: **Sesuai / Tidak Sesuai** | 0 / −10 / −20 | 0 / −30 ("kurang lengkap" dari HP lama ikut −30) |
| Etika | 0 … batas bulan berjalan, lewat tombol − / + (langkah 5 sejak PWA 2.6.0) dan pintasan angka; bawaan 0 = standar, tanpa catatan wajib; sebelum 6 Desember 2026 −10 … +10 | ditambahkan langsung: Etika −3 → −3 (Etika +2 lama → +2) | sama, dengan batas −50 |
| Pelanggaran berat | paling banyak 1, catatan wajib | tidak dirata-rata; bila **disetujui** Pengelola Kunjungan, guide gugur reward bulan itu |
| Apresiasi | opsional, catatan wajib | tidak masuk nilai; bila disetujui, penentu saat nilai sama |

- **Nilai pengantaran = 100 − potongan + Etika**, rentang 0–100 untuk penilaian baru (data sebelum 6 Desember 2026 bisa sampai 110; dengan batas aturan di bawah, nilai tidak pernah di bawah 0). **Nilai bulanan = rata-rata** nilai pengantaran guide itu = 100 − (jumlah potongan − jumlah Etika) ÷ jumlah pengantaran.
- **Masuk peringkat** (dulu "layak reward"): minimal 10 pengantaran dan tanpa pelanggaran berat terverifikasi. Sejak 14 Desember 2026 **tidak ada ambang nilai**. Status hanya tampil untuk tepat satu bulan kalender. Urutan status: gugur → belum cukup data → masuk peringkat (laporan yang belum diputuskan dan perolehan minggu yang dihapus diberi keterangan).
- **Peringkat**: nilai lebih tinggi didahulukan; bila sama, apresiasi terverifikasi lebih banyak; selebihnya setara. **Jumlah pengantaran tidak pernah menjadi penentu.** Dashboard juga menampilkan guide dengan Etika rata-rata terendah.
- **Aturan Nilai** (Pengelola Kunjungan): besar potongan, **batas bawah Etika** (`etika_min`), dan minimal pengantaran disimpan per bulan berlaku. Perubahan hanya untuk bulan depan atau sesudahnya (bulan berjalan dan bulan lalu tidak bisa diubah) dan diaudit. Batas: potongan 0–50, kurang lengkap ≤ tidak sesuai, **tanpa ID + seragam tidak sesuai + potongan Etika terbesar ≤ 100** (supaya nilai pengantaran tidak pernah di bawah 0), Etika 0 … −50, minimal 1–60. Potongan per teguran tidak diatur lagi (aturan baru menyimpannya 0), dan kolom `ambang` tidak dipakai lagi sejak 14 Desember 2026 — angkanya dibawa apa adanya untuk riwayat dan rollback. Aturan awal berlaku Januari 2026 (−20/−10/−20, Etika −10); aturan Januari 2027 (−20/−30/−30, Etika −50) dipasang migrasi.
- **Daftar jenis** pelanggaran berat/apresiasi bisa ditambah, diubah namanya, atau dinonaktifkan; kodenya tetap (tidak pernah dipakai ulang) sehingga data lama tetap terbaca. Daftar awal masih **contoh** sampai pemilik mengirim daftar resmi. Jenis teguran tetap tersimpan hanya untuk label penilaian formulir 2.2 dan tidak lagi diatur di layar.
- **Petugas penilai**: dipilih sekali per shift di HP pos (berlaku 8 jam), tanpa login. Nama tersimpan bersama penilaian dan tampil di Dashboard (per petugas, termasuk Etika rata-rata, hanya dari rincian 6 minggu terakhir).
- **Petunjuk formulir**: teks patokan ID-Card dan Seragam tampil di bawah tombolnya, supaya Pos 1 dan Pos 3 menilai dengan cara yang sama. HP pos memperbarui daftar jenis, petugas, dan petunjuk bersama daftar guide.
- **Verifikasi**: pelanggaran berat dan apresiasi masuk sebagai *menunggu*. Pengelola menyetujui atau menolak (catatan keputusan wajib), bisa dibuka kembali; semuanya diaudit. Koreksi penilaian dari HP membatalkan laporan yang masih menunggu.
- **Data lama** dihitung dengan rumus yang sama. Cara lama (versi 1): ID 0 → tanpa ID; Uniform −1 → tidak berseragam (selain itu lengkap); Etika −5..+5 apa adanya; REVIEW diabaikan. Formulir 2.2: tiap teguran = Etika −1 (kolom `etika` sudah berisi −jumlah teguran sejak rilis sebelumnya). Riwayat NilaiGuide hasil migrasi awal dihitung dengan aturan yang sama.
- **Rekap harian** (`visit_daily_totals`) menyimpan jumlah temuan (`n_id`, `n_kurang`, `n_tidak`) dan jumlah Etika (`etika`), sehingga nilai bulan lama setelah pelipatan tetap persis sama. `n_teguran` masih diisi supaya versi sebelumnya tetap benar bila rollback, tetapi tidak dipakai lagi untuk nilai.
- **Spreadsheet**: kolom N–T ditambahkan; tab bulan lama yang masih 13 kolom dilebarkan otomatis saat ditulis. Kolom I (`etika`) berisi Etika; kolom `teguran` hanya terisi pada formulir 2.2; kolom `nilai` = 100 − potongan + Etika. Baris versi 1 mengosongkan N–T.
- **PWA 2.3.0**: kartu Etika dengan tombol − / + (−10 … +10, bawaan 0) dan patokan di bawahnya; baris patokan yang sesuai angka sekarang disorot, dan pengingat muncul bila Etika minus diberikan pada pengantaran yang seragam atau ID-Card-nya sudah dipotong (hanya pengingat, tetap bisa disimpan). Riwayat dan CSV HP menampilkan Etika (CSV: kolom JUMLAH ETIKA dan rincian Etika per penilaian). Koreksi dan draf dari versi sebelumnya dibuka sebagai formulir Etika: formulir 2.2 membawa Etika −1 per teguran, cara lama membawa Etika apa adanya — tanpa pertanyaan tambahan. **Pengaman urutan rilis:** HP hanya mengirim penilaian Etika bila server `guide-form` menyatakan menyimpan Etika (tanda `penilaian.etika` pada konteks). Selama belum, penilaian itu menunggu di HP (tidak hilang dan tidak dihitung ditolak), Beranda menampilkan "N penilaian menunggu portal diperbarui", dan HP memeriksa ulang setiap 10 menit atau lewat Tes Koneksi. Penilaian 2.2/cara lama yang masih di antrean tetap terkirim.
- PWA 2.2.2 (rilis sebelumnya) memakai daftar teguran; HP yang belum diperbarui tetap mengirim formulir 2.2 dan tetap diterima.

## Review wisatawan dan komplain

Keputusan pemilik 23 November 2026: keluhan wisatawan tentang guide dicatat lewat **dua menu di HP pos** (**👎 Review Negatif** dan **📢 Komplain**), terpisah dari Penilaian Baru. **Sejak 14 Desember 2026** ditambah **review positif** dan **isian manual staff** lewat menu **Review** di portal. Semuanya baru berdampak setelah **diputuskan Pengelola Kunjungan** (tanpa persetujuan Pimpinan) dan berlaku untuk kejadian **sejak rilis** (tidak surut).

| | Review positif | Review negatif | Komplain |
| --- | --- | --- | --- |
| Untuk | Pujian wisatawan: ramah, penjelasan jelas, sangat membantu | Pelayanan kurang baik: kurang ramah, penjelasan kurang, terburu-buru, terlambat | Dugaan pelanggaran serius: meminta uang di luar tarif, memaksa belanja/donasi, kasar atau mengancam, menelantarkan tamu |
| Dicatat di | Portal (menu Review) | HP pos atau portal | HP pos atau portal |
| Isian | Guide, tanggal pengantaran, pos, jenis pujian, isi review | Sama | Sama, ditambah kronologi (wajib) dan data wisatawan (nama, asal, kontak — boleh kosong) |
| Bila disetujui | **Nilai akhir** bulan kejadian **+200** | **Nilai akhir** bulan kejadian **−50** | **Seluruh perolehan nilai guide pada minggu Senin–Minggu tanggal kejadian dihapus** |
| Syarat menyetujui | — | — | Klarifikasi guide wajib dicatat (atau catatan bahwa guide tidak menanggapi) |

- **Nilai akhir** (hanya laporan tepat satu bulan) = nilai pengantaran sesudah perolehan minggu berkomplain dihapus + poin review positif yang disetujui − potongan review negatif yang disetujui, paling rendah 0; menjadi 0 bila ada pelanggaran berat yang disetujui. Status reward: gugur (pelanggaran berat) → belum cukup data → masuk peringkat; catatan yang masih menunggu hanya diberi keterangan. Peringkat bulanan memakai nilai akhir; guide yang gugur tercantum di bawah tanpa peringkat. Rentang selain satu bulan memakai nilai pengantaran sesudah penghapusan minggu berkomplain.
- **Komplain tidak lagi menggugurkan satu bulan penuh** (perubahan 14 Desember 2026). Yang dihapus hanya perolehan pada minggu Senin–Minggu tanggal kejadian — nilai pengantaran minggu itu maupun review positif bertanggal minggu itu. **Pengantarannya tetap menjadi pembagi**, jadi nilai minggu itu menjadi 0 dan bukan dikeluarkan dari rata-rata. Minggu yang melewati batas rentang laporan dipotong ke rentang, karena seluruh rekap modul ini memang dibatasi tanggal kejadian.
- **Pelanggaran berat terverifikasi** tetap menghapus nilai satu bulan penuh dan mengeluarkan guide dari peringkat.
- **Besar dampak** tidak lagi diketik Pengelola saat menyetujui: diambil dari **Aturan Nilai** (`visit_form_settings.poin_positif` = 200 dan `pot_review` = 50) lalu **dibekukan** di kolom `tambahan`/`potongan` catatan itu, jadi keputusan lama tidak ikut berubah bila angkanya diubah kemudian.
- **Tanggal kejadian** menentukan bulan dan minggu yang terdampak: dari HP pos paling lama 7 hari ke belakang, dari isian manual staff paling lama **90 hari** ke belakang (review kartu QR sering baru dikumpulkan belakangan). Catatan yang tertahan di HP lebih dari 30 hari ditolak, seperti penilaian.
- **Menu Review** (Pengelola): dua bagian — **Review Guide** (positif dan negatif) dan **Komplain** — dengan tombol **Catat review** dan **Catat komplain**. Tindakan: Setujui, Tolak (alasan wajib), **Pindah jenis** antara ketiganya selama masih menunggu (jenis keluhan dipilih ulang), Buka kembali. Semua keputusan diaudit (keadaan sebelum/sesudah), termasuk isian manual (audit `CREATE`). **Nama dan kontak wisatawan hanya terlihat oleh Pengelola**; Pimpinan melihat daftar tanpa data itu dan tidak bisa mencatat atau memutuskan. Verifikasi Laporan kembali hanya memuat pelanggaran berat dan apresiasi.
- **Aturan Nilai**: daftar jenis review positif, review negatif, dan komplain (tambah, ubah nama, nonaktifkan — kode tidak dipakai ulang; daftar awal masih contoh) dan **besar dampak** review (poin positif 1–1000, potongan negatif 1–100, keduanya diaudit).
- **Dashboard dan Laporan**: kartu "Review positif disetujui" (dengan jumlah poin), "Review negatif disetujui" (dengan jumlah potongan) dan "Komplain disetujui", peringkat review positif/negatif/komplain per guide, kolom Nilai pengantaran · Review positif · Review negatif · Komplain · Nilai akhir · Status reward di laporan bulanan, catatan per petugas pos (dicatat/ditolak — isian portal tidak ikut, supaya patokan antarpetugas pos tetap terbaca), dan lembar Excel **Review & komplain** (tanpa data wisatawan, dengan kolom Sumber dan Poin ditambahkan).
- **Penyimpanan**: tabel `visit_guest_reports`, permanen (tidak ikut retensi 6 minggu karena menjadi dasar reward), tidak disalin ke spreadsheet, RLS tanpa grant. Kolom `sumber` membedakan `pos` dan `portal`. Jenis ada di `visit_finding_types` (jenis `positif`/`review`/`komplain`). Tanpa foto bukti (lampiran berkas di luar lingkup tambalan `__visits`).
- **PWA 2.4.0**: dua tombol di Beranda dan dua menu di laci; kedua menu berbagi satu formulir (pindah menu mempertahankan guide dan ketikan). Nama petugas dipilih sekali per shift seperti penilaian, tetapi **wajib** — bila daftar petugas di portal masih kosong, HP memberi tahu dan catatan tidak bisa disimpan. Guide dipilih dari daftar saran (semua guide aktif, tanpa filter regu; tidak pernah ditebak dari ketikan). Draf ikut terenkripsi. Catatan masuk antrean offline yang sama dengan penilaian; Beranda menghitungnya terpisah dari "Penilaian Hari Ini", Riwayat punya penyaring **Review & komplain** (tanpa tombol Perbaiki; catatan keliru ditolak/dipindah Pengelola), CSV memuat bagian terpisah tanpa data wisatawan. Ikon ID-Card diganti 🆔 karena 🪪 tampil kotak kosong di HP Android lama.
- **Pengaman urutan rilis**: HP hanya mengirim catatan bila server `guide-form` mengumumkan daftar `laporan` di konteks. Selama belum, catatan menunggu di HP (tidak hilang, tidak dihitung ditolak) dengan spanduk "N review negatif/komplain menunggu portal diperbarui"; penilaian tetap terkirim. Kiriman dibagi ≤ 20 entri dan ≤ 20 KB (batas gateway 24 KB) karena komplain bisa membawa ±2 KB teks.
- **Pengaman rollback Pages**: catatan disimpan dengan seragam `laporan`. Bila Pages dikembalikan ke PWA 2.3 selagi catatan masih di antrean, versi lama mengirimnya sebagai penilaian formulir 2.2 yang pasti ditolak portal, lalu berhenti setelah 6 kali (Ditahan) — tidak pernah tercatat sebagai pengantaran bernilai. Datanya tetap di HP dan terkirim sebagai catatan setelah PWA 2.4 kembali (Riwayat → Coba lagi).

## Laporan harian, mingguan, dan bulanan, grafik tren

Laporan & Ekspor punya tiga pilihan: **Harian**, **Mingguan**, dan **Bulanan**. Setiap pilihan punya tombol ‹ › untuk pindah periode, pemilih tanggal/bulan, dan tombol kembali ke hari/minggu/bulan ini. Pilihan terakhir diingat di peramban; tampilan pertama tetap Bulanan.

| | Harian | Mingguan | Bulanan |
| --- | --- | --- | --- |
| Periode | Satu tanggal WITA | Senin–Minggu WITA (seperti Rekap Mingguan NilaiGuide), boleh melintasi bulan | Bulan kalender |
| Kegunaan | Memantau pos; **tanpa** status reward | Memantau; **tanpa** status reward | Dasar reward dan arsip; status reward seperti sebelumnya |
| Pembanding (▲/▼) | Hari sebelumnya. Hari ini dibandingkan dengan kemarin sampai jam yang sama | Minggu sebelumnya. Minggu berjalan dibandingkan dengan minggu lalu sampai hari dan jam yang sama | Bulan sebelumnya. Bulan berjalan dibandingkan dengan bulan lalu sampai tanggal dan jam yang sama |
| Grafik tren | Per jam (07.00–17.59, ditambah jam lain yang berisi); 30 hari terakhir | Per hari di minggu itu; 12 minggu terakhir | Per hari; per minggu (Senin–Minggu, dipotong ke bulan); 12 bulan terakhir |

- **Periode pembanding.** Bulan yang sudah selesai dibandingkan dengan seluruh bulan sebelumnya. Untuk periode berjalan, pembanding berhenti pada hari dan jam WITA yang sama selama tanggal itu ada. Pada 30 Oktober pukul 10.00, perbandingan mencakup September sampai tanggal 30 pukul 10.00. Pada 31 Oktober, perbandingan mencakup seluruh September. Bila rincian hari pembanding sudah diringkas, hari itu dihitung penuh.
- **Masuk peringkat.** Kartu bulanan dan lembar Ringkasan Excel menampilkan jumlah guide yang masuk peringkat dan selisihnya. Setiap bulan memakai aturan nilai dan minimal pengantarannya sendiri. Pelanggaran berat terverifikasi diperhitungkan berdasarkan waktu penilaian dalam periode pembanding.
- **Kartu angka**: pengantaran (laporan harian: per pos), guide dinilai, nilai rata-rata, % ID terpasang, % seragam lengkap, Etika rata-rata, ditambah layak reward pada laporan bulanan. Ukuran mutu yang naik berwarna hijau dan yang turun merah; jumlah tanpa warna. Panah dan teks tetap ada, jadi artinya tidak bergantung pada warna.
- **Grafik tren** (`public/visit-trend.js`, SVG tanpa pustaka, sesuai CSP portal): tiga panel bersumbu waktu sama — nilai rata-rata, ketaatan (% ID terpasang dan % seragam lengkap), dan pengantaran.
  - Arahkan kursor, ketuk, atau fokus lalu pakai ← → Home End untuk membaca semua angka di satu titik. Di HP angka titik tampil tetap di bawah grafik.
  - Sisa periode yang belum berjalan tetap di sumbu dan diarsir. Titik periode, hari, atau jam yang masih berjalan digambar berongga.
  - **Lihat angka dalam tabel** memuat angka yang sama.
  - Warna marun–emas lulus validator palet buta warna (protan/deutan) pada tema terang dan gelap.
  - Per jam dihitung dari jam penilaian di rincian, jadi hanya ada untuk ±6 minggu terakhir. Hari yang sudah diringkas hanya menampilkan 30 hari.
- **Di bawah grafik**: per pos, per regu, per petugas penilai (laporan harian), ringkasan per guide (status reward hanya bulanan), dan kartu Migrasi awal NilaiGuide. Laporan harian punya tombol **Rincian penilaian** yang membuka halaman Penilaian untuk tanggal itu.
- **Ekspor Excel**:
  - Harian: Ringkasan (hari itu, pembanding, selisih), Per jam, Tren 30 hari, Per pos, Per regu, Per petugas, Ringkasan per guide, dan Penilaian (rincian tiap penilaian hari itu, bila masih ada dan pengguna boleh melihat Penilaian).
  - Mingguan/bulanan: Ringkasan, Per hari, Per minggu (bulanan), Tren 12 minggu/12 bulan, Per pos, Per regu, Ringkasan per guide.
  - Persen disimpan sebagai pecahan berformat %, juga untuk ekspor Penilaian.
- **Sumber angka**: rute baru `GET visits/report?jenis=hari&tanggal=…`, `jenis=minggu&tanggal=…`, atau `jenis=bulan&bulan=YYYY-MM` (izin sama dengan Dashboard/Laporan).
  - Satu bacaan `visitDayRows` untuk 30 hari/12 minggu/12 bulan terakhir memuat periode, pembanding, dan tren. Karena itu rumus dan aturan potongan per bulan sama persis dengan Dashboard, juga setelah rincian dilipat ke rekap harian dan untuk riwayat NilaiGuide hasil migrasi awal.
  - Per jam dan potongan jam pembanding membaca rincian `visit_evaluations`.
  - Tanpa migrasi basis data dan tanpa perubahan `guide-form`.
- **Urutan rilis bebas**: ruang kerja baru dengan `portal-api` lama tetap menampilkan laporan dari `visits/overview` (tanpa pembanding dan grafik, dengan keterangan). Ruang kerja lama dengan `portal-api` baru tidak berubah.

## Isi modul

| Bagian | Berkas | Keterangan |
| --- | --- | --- |
| Formulir lapangan | `public/penilaian-guide/` → `site-info/dist/penilaian-guide/` | PWA NilaiGuide yang dipindah: offline, tanpa login. Pos ditentukan tautan pos (token di fragmen URL). |
| Gateway publik | `site-info/lib/guide-form.mjs`, `site-info/functions/api/guide-form/[[action]].js` | `POST /api/guide-form/{context,submit}`: origin, `CF-Connecting-IP`, badan ≤ 24 KB, lalu ke Edge `guide-form` dengan secret server. |
| Edge publik | `supabase/functions/guide-form/index.ts` → `supabase/deploy/guide-form/index.ts` (`scripts/build-guide-form.mjs`) | Batas frekuensi, token → tautan aktif, aturan terima di bawah kunci khusus modul, salinan di latar belakang. Tanpa kunci global portal. |
| Aturan & rekap | `lib/visit-data.mjs` | Aturan terima, Data Guide + impor, daftar penilaian, rekap "100 − potongan", peringkat dan status reward, rekap per hari untuk rentang bebas, laporan mingguan/bulanan dan tren (`visitReport`, `visitTrend`), migrasi awal NilaiGuide. |
| Aturan nilai & verifikasi | `lib/visit-scoring.mjs` | Besar potongan dan batas bawah Etika per bulan (`visit_score_rules`), daftar teguran/pelanggaran berat/apresiasi/review positif/review negatif/komplain (`visit_finding_types`), petugas penilai (`visit_assessors`), petunjuk formulir dan besar dampak review (`visit_form_settings`), laporan yang menunggu keputusan (`visit_flags`), review wisatawan & komplain (`visit_guest_reports`, termasuk isian manual staff lewat `saveGuestReport`). |
| Salinan & retensi | `lib/visit-sheets.mjs` | Google Sheets/Drive lewat OAuth yang sama dengan unggah berkas (`GOOGLE_DRIVE_*`), lease, tulis posisional, verifikasi, pelipatan bulanan, pemeriksaan koneksi. |
| Rute pengelolaan | `lib/visits.mjs` → `_shared/portal/*.mjs`, disuntikkan ke snapshot `portal-api` oleh `scripts/build-visits-deploy.mjs` (snapshot sebelum Kunjungan) atau diperbarui oleh `scripts/build-visits-update.mjs` (snapshot yang sudah memuat Kunjungan, misalnya setelah Absensi) | Rute basis data di `routeOperation`; `visits/sheet/sync` dan `visits/sheet/check` dicegat sebelum transaksi permintaan. |
| Formulir pos | `lib/guide-form.mjs` | Pemeriksaan bentuk, batas 60 `context` dan 300 penilaian per 10 menit per tautan dan per IP, catatan kiriman tanpa isi nilai (90 hari). |
| Ruang kerja | `public/visits.js`, `public/visit-import.js`, `public/visit-trend.js` (grafik tren) (+ `app.js`, `pages.js`, `role-permissions.js`, `help-guide.js`, `styles.css`) | Dashboard, Data Guide (impor .xlsx/.csv di peramban), Penilaian, Verifikasi, **Review** (Review Guide + Komplain, dengan isian manual staff), Tautan Pos + Salinan spreadsheet, Aturan Nilai, Laporan & Ekspor (+ kartu Migrasi awal NilaiGuide). |
| Basis data | `supabase/migrations/20261103100000_visit_management.sql`, `…/20261104090000_visit_portal_storage.sql`, `…/20261104120000_visit_daily_totals_history.sql`, `…/20261113100000_visit_objective_scoring.sql`, `…/20261123100000_visit_guest_reports.sql`, `…/20261214100000_visit_review_positif.sql`, `schema.sql` | Tautan pos, batas frekuensi, catatan kiriman; `visit_guides`, `visit_evaluations`, `visit_monthly_totals`, `visit_daily_totals`, `visit_history_import`, `visit_history_ids`, `visit_sheet_files`, `visit_sheet_tabs`, `visit_sheet_state`, `visit_score_rules`, `visit_finding_types`, `visit_assessors`, `visit_flags`, `visit_form_settings`, `visit_guest_reports`. Semua RLS, tanpa grant ke anon/authenticated/service_role. **IT_ADMIN tidak diberi izin visits.** |
| Uji | `tests/visits.test.mjs`, `tests/visit-report.test.mjs`, `tests/visit-history.test.mjs`, `tests/visit-guest-reports.test.mjs`, `tests/guide-form-transport.test.mjs`, `scripts/verify-visits-postgres.mjs`, `scripts/verify-guide-form-ui.mjs`, `scripts/fake-google-sheets.mjs` | Google tiruan yang ketat (batas grid, galat bergaya Google); tidak pernah menghubungi Google. |

## Izin

| Izin | Pengelola | Pimpinan |
| --- | --- | --- |
| `visits.dashboard.read`, `visits.guides.read`, `visits.records.read`, `visits.reports.read`, `visits.reports.export` | ya | ya |
| `visits.guides.manage` (ubah & impor guide), `visits.forms.read`, `visits.forms.manage` (tautan pos), `visits.settings.manage` (sinkronkan, periksa koneksi, migrasi awal NilaiGuide, **Aturan Nilai**, **memutuskan Verifikasi**) | ya | — |

Pimpinan dapat membuka Verifikasi, Review, dan Aturan Nilai untuk melihat saja (tanpa daftar petugas penilai dan tanpa nama/kontak wisatawan). Penilaian "100 − potongan" serta review wisatawan & komplain tidak menambah izin baru: mencatat, memutuskan, dan mengubah besar dampak review memakai `visits.settings.manage`.

Super Admin memegang semua izin `visits.*`. Alamat file spreadsheet hanya tampil bagi pemegang `visits.settings.manage` atau `visits.reports.export`; aksesnya sendiri tetap diatur berbagi Google Drive.

## Data Guide awal

Buka spreadsheet NilaiGuide lama → tab **Guides** → *File → Download → Microsoft Excel (.xlsx)* atau *CSV*. Di portal: Kunjungan → Data Guide → **Impor berkas**. Berkas dibaca di peramban; portal menampilkan pratinjau (baru/berubah/tetap/baris bermasalah) sebelum diterapkan. ID guide (G-001 …) dipertahankan supaya data lama dan baru bisa digabung; baris tanpa ID diberi ID berikutnya. Guide yang tidak ada di berkas tidak diubah. Spreadsheet lama tidak diubah. Daftar guide asli tidak disimpan di repo.

## Uji lokal (Windows)

Tidak perlu folder NilaiGuide dan tidak perlu layanan cloud:

```powershell
cd $HOME\Documents\GitHub\SPH-Portal-uji
node scripts/preview-kunjungan.mjs            # lanjutkan data pratinjau
node scripts/preview-kunjungan.mjs --reset    # mulai dari awal
node scripts/preview-kunjungan.mjs --reset --contoh   # mulai dari awal dengan penilaian fiktif untuk Laporan
```

- Portal: http://127.0.0.1:4615/#visits — akun `kunjungan.preview`, `pimpinan.preview`, `admin.preview`, `sdm.preview` (password `Preview2026!`).
- Formulir Pos 1 dan Pos 3: alamatnya tercetak di terminal (token pratinjau, hanya untuk uji).
- Data Guide awal berisi 40 guide fiktif; daftar asli bisa dicoba lewat Impor berkas (tersimpan hanya di `data/`).
- "Spreadsheet" adalah Google tiruan. Isinya ditulis sebagai CSV per tab di `data/pratinjau-kunjungan/google/` supaya bisa dibuka di Excel.

Yang layak dicoba:

1. Formulir tanpa token (`/penilaian-guide/`): hanya petunjuk dan kotak tempel tautan.
2. Tautan Pos 1: daftar guide termuat, token hilang dari bilah alamat. Isi penilaian, muat ulang (draf pulih), SIMPAN. Lihat CSV tab bulan ini terisi beberapa detik kemudian.
3. Nilai guide yang sama lagi: aplikasi menahan (< 15 menit). *Betulkan penilaian itu*, ubah, SIMPAN: baris lama menjadi `diganti` di Penilaian dan di CSV.
4. Matikan Wi-Fi (DevTools → Offline), simpan beberapa penilaian, nyalakan lagi: ⏳ menjadi ✅.
5. Data Guide → Impor berkas (.xlsx dari Google Sheets atau .csv) → pratinjau → Terapkan.
6. Tautan Pos → **Periksa koneksi** (empat langkah hijau) dan **Sinkronkan sekarang**. Ganti tautan Pos 1: HP dengan tautan lama menunggu tautan baru; antreannya tidak hilang.
7. Dashboard, Penilaian, Laporan: ekspor Excel.
   - Laporan & Ekspor (paling mudah dengan `--reset --contoh`: penilaian fiktif 5 minggu terakhir dan rekap harian sejak Januari):
     - **Harian**, **Mingguan**, dan **Bulanan**, dengan tombol ‹ ›;
     - pembanding ▲/▼ di kartu angka (periode berjalan: sampai jam yang sama);
     - grafik tren (arahkan kursor, ketuk, atau Tab lalu panah ← →) dengan pilihan Per jam / 30 hari, Per hari / Per minggu, dan 12 minggu atau 12 bulan;
     - **Lihat angka dalam tabel**, **Rincian penilaian** (harian), tema gelap, dan tampilan HP (lebar ±390 px).

     Ekspor Excel ketiganya lalu buka sheet-sheetnya.
8. Laporan & Ekspor → **Mulai migrasi awal** → pilih unduhan .xlsx spreadsheet NilaiGuide (atau salinannya) → pratinjau per bulan → Terapkan. Pilih bulan Maret, dll. di Laporan: angka NilaiGuide ikut terhitung. **Batalkan migrasi** mengembalikan angka seperti semula. Data pratinjau tetap di `data/` dan tidak dikirim ke mana pun.
9. Masuk sebagai `pimpinan.preview` (tanpa Tautan Pos, ubah guide, atau sinkronkan) dan `sdm.preview` (tanpa ruang kerja Kunjungan).
10. Penilaian "100 − potongan + Etika": di HP pilih nama petugas, isi ID-Card, Seragam, Etika (tombol − / +, bawaan 0), dan laporan pelanggaran berat/apresiasi (catatan wajib). Lihat nilai di Penilaian (mis. tanpa ID + kurang lengkap + Etika −2 = 68; tanpa temuan + Etika −3 = 97; tombol + berhenti di 0), lalu putuskan laporannya di **Verifikasi** dan lihat status reward di Laporan & Ekspor. Di **Aturan Nilai**, rencanakan potongan bulan depan, tambah petugas atau jenis pelanggaran berat/apresiasi; HP mendapatkannya setelah Pengaturan → Tes Koneksi.

Pemeriksaan otomatis:

```powershell
node --test tests/*.test.mjs                                    # termasuk tests/visits.test.mjs dan tests/visit-report.test.mjs
node scripts/verify-visits-postgres.mjs <pglite\dist\index.js>  # PGlite: migrasi, Edge guide-form, snapshot portal-api, retensi, migrasi awal
node scripts/verify-guide-form-ui.mjs                           # Playwright: HP pos dan ruang kerja (termasuk migrasi awal dan pengaman Etika)
node scripts/verify-visit-resume-ui.mjs                         # Playwright: kelanjutan migrasi awal
```

### Batas uji lokal

- **Google tiruan bukan Google.** Izin token OAuth, status Google Sheets API di project Google Cloud, kuota, dan bentuk galat asli hanya bisa dipastikan di produksi lewat tombol **Periksa koneksi** (tidak membuat atau mengubah berkas).
- Server lokal (SQLite) menjalankan aturan yang sama dari `lib/`, tetapi bukan snapshot `portal-api` produksi. Tambalan produksi diuji lewat `verify-visits-postgres.mjs` di atas snapshot yang sudah ditambal (PGlite), bukan di Supabase sungguhan.
- `EdgeRuntime.waitUntil` disimulasikan; batas waktu latar belakang Supabase (wall clock) tidak diuji. Setiap percobaan penyalinan dibatasi 60 detik (20 detik dari tombol portal) dan berhenti dengan aman bila waktunya habis; total latar belakang paling lama ±2 menit.
- PWA terpasang di layar utama (Android/iPhone), pembaruan service worker, dan kamera QR hanya bisa dicek di HP sungguhan.

## Rilis (oleh pemilik repo)

1. **Google Cloud** (project pemilik OAuth client SPH Portal): APIs & Services → Library → **Google Sheets API → Enable**. Refresh token yang dipakai unggah berkas tidak perlu diganti selama izinnya mencakup Drive (`drive` atau `drive.file`); tombol Periksa koneksi di langkah 7 memastikannya.
2. **Supabase Secrets**: `VISITS_IP_HMAC_KEY` (acak, ≥ 32 karakter). `GOOGLE_DRIVE_FOLDER_ID`, `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN` sudah ada dan otomatis terbaca fungsi baru.
3. **Migrasi** di SQL Editor, berurutan: `20261103100000_visit_management.sql`, lalu `20261104090000_visit_portal_storage.sql`.
4. **Edge Function `guide-form`** (baru): deploy dari `supabase/deploy/guide-form/index.ts`, `verify_jwt=false` seperti fungsi portal lain (autentikasi lewat `withSupabase({auth:'secret'})`). Pages Function `/api/guide-form/*` memakai `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, dan `PORTAL_ORIGIN` yang sudah ada.
5. **Edge Function `portal-api`**: pastikan versi aktif sama dengan snapshot sebelum modul ini (SHA-256 `fd304a9e5a5b3e846bacdb2a428a2b7dc1210133ecd3be683441d4aff6100580`). Bila sama, deploy `supabase/deploy/portal-api/index.ts`. Bila berbeda, unduh versi aktif lalu jalankan `node scripts/build-visits-deploy.mjs <berkas-aktif.ts> <sha256>`.
6. **Merge** PR ke `master`: Pages menayangkan ruang kerja dan formulir versi baru.
7. **Persiapan**: beri role Pengelola/Pimpinan Kunjungan di Role & Izin → impor tab Guides → Tautan Pos → **Periksa koneksi** → buat tautan Pos 1 dan Pos 3.
8. **Pilot**: satu HP di Pos 1 memakai tautan portal selama dua hari, HP lain tetap di aplikasi lama. Cocokkan Dashboard portal dengan spreadsheet `Penilaian Guide 2026`. Setelah itu pindahkan HP satu per satu (di aplikasi lama: Tertunda 0 dan Ditahan 0 sebelum pindah). Aplikasi lama cukup tidak dipakai lagi setelah semua HP pindah; NilaiGuide tidak perlu diubah.

Rollback: HP kembali ke aplikasi lama (masih tayang dan tidak berubah) dan tautan pos dicabut; Pages → deployment sebelumnya; `portal-api` → versi sebelumnya. Migrasi aditif dan tidak dihapus. Spreadsheet baru tetap ada di Drive.

### Rilis rekap harian + migrasi awal (PR `claude/kunjungan-rekap-harian-migrasi`)

Harus selesai **sebelum ±16 Desember 2026** (pelipatan pertama). Urutan:

Diperbarui 11 November 2026 di atas master `b739829` (Absensi PR #31): `portal-api` dibangun ulang dari snapshot yang memuat Absensi, jadi Absensi, Cuti khusus, dan tambalan lain tetap utuh.

1. SQL Editor: `20261104120000_visit_daily_totals_history.sql`. Bila muncul *"visit_monthly_totals sudah terisi"*, berhenti dan laporkan — jangan dipaksa.
2. Edge Function `guide-form`: deploy `supabase/deploy/guide-form/index.ts` (SHA-256 `a2b43df876ed6f0de6c023ecad5085b0091966a42366629211f5e46ea957142b`; pelipatan berjalan dari fungsi ini).
3. Edge Function `portal-api`: unduh versi aktif, simpan salinannya sebagai titik kembali, lalu hitung SHA-256-nya.
   - Bila sama dengan `d3c7448447f92bafc0e93b107c93d9d657166e947fefde32f8755876a50f98b1` (master `b739829`, Absensi), deploy `supabase/deploy/portal-api/index.ts` (SHA-256 `7a301b848978a6052c803e13ddf2fc2da1b36d7d773281ddf6d32345e10833b7`).
   - Bila berbeda, jalankan `node scripts/build-visits-update.mjs <berkas-aktif.ts> <sha256>` dan deploy hasilnya. Skrip ini hanya mengganti lingkup `__visits` dan impor `__visits_*`; isi snapshot lain tidak berubah. Skrip menolak sendiri bila hash tidak cocok atau snapshot belum memuat modul Kunjungan.
4. Merge PR: Pages menayangkan kartu Migrasi awal.

Rollback: `portal-api` → salinan versi aktif yang disimpan di langkah 3 (`d3c7448…98b1`), `guide-form` → versi sebelumnya (`632ca9b2…`; keduanya tetap mengisi/membaca `visit_monthly_totals`), Pages → deployment sebelumnya. Tabel baru dibiarkan. Migrasi awal yang sudah diterapkan bisa dibatalkan dari kartunya kapan pun sebelum rollback.

### Rilis penilaian "100 − potongan" (branch `claude/kunjungan-nilai-pengantaran`)

Branch ini **sudah memuat** rekap harian + migrasi awal (PR #20) dan master `cede9c9` (E-Arsip PR #35), jadi cukup rilis branch ini; PR #20 tidak perlu dirilis terpisah. Urutan penting: formulir HP versi baru (Pages) baru boleh tayang setelah `guide-form` baru aktif, dan `guide-form` baru butuh kolom baru di basis data.

1. SQL Editor, berurutan:
   - `20261104120000_visit_daily_totals_history.sql` (bila belum pernah dijalankan). Bila muncul *"visit_monthly_totals sudah terisi"*, berhenti dan laporkan.
   - `20261113100000_visit_objective_scoring.sql`. Aditif: kolom baru berisi nilai bawaan yang cocok untuk data lama, jadi `guide-form` dan `portal-api` lama tetap berjalan sampai langkah 2–3.
   - `20261113034733_visit_review_integrity.sql`. Menambahkan waktu/guide/pos pada ID riwayat untuk mencegah bentrok dengan antrean offline, dan identitas kejadian lintas koreksi. Jalankan juga bila dua migrasi sebelumnya sudah diterapkan. Timestamp berkas hasil CLI lebih awal daripada timestamp rencana penilaian; berkas mendukung urutan instalasi baru maupun upgrade. Kolom baru tetap menerima nilai kosong dari Edge versi sebelumnya selama pergantian versi.
2. Edge Function `guide-form`: simpan dulu versi aktif sebagai titik kembali, lalu deploy `supabase/deploy/guide-form/index.ts` (SHA-256 `99fa8bfeb69420240e0020c677812897431a2e604d324fa79a0ff44acef6a34b`). Kerjakan segera setelah langkah 1 dan sebelum pelipatan pertama (±16 Desember), karena hanya versi ini yang mengisi jumlah temuan di rekap harian.
3. Edge Function `portal-api`: unduh versi aktif, simpan salinannya, hitung SHA-256-nya.
   - Bila sama dengan `bf81f3229d4b21e287849f811785ebc4f9a63493327547f11dfc656fd5b9fa48` (master `cede9c9`), deploy `supabase/deploy/portal-api/index.ts` (SHA-256 `00d65ac2a1e9d001f494417b0a77d7c78c2a273325e5461db495507c20a54d04`).
   - Bila berbeda, jalankan `node scripts/build-visits-update.mjs <berkas-aktif.ts> <sha256>` dan deploy hasilnya (hanya lingkup `__visits` yang diganti).
4. Merge ke `master`: Pages menayangkan ruang kerja (Verifikasi, Aturan Nilai) dan PWA 2.2.2. HP pos memperbarui diri saat dibuka dalam keadaan online; antrean yang belum terkirim tetap terkirim (dengan cara lama).
5. Persiapan di portal (Pengelola Kunjungan): Aturan Nilai → **Tambah petugas** (nama petugas pos), periksa daftar teguran/pelanggaran berat/apresiasi, sesuaikan **Petunjuk di formulir pos**. Di HP pos: buka tautan, pilih nama petugas.

Rollback: `portal-api` dan `guide-form` → salinan yang disimpan di langkah 2–3 (versi lama membaca kolom lama, yang tetap diisi untuk setiap penilaian baru: ID dari ID-Card, Uniform +1/−1 dari seragam, Etika = −jumlah teguran); Pages → deployment sebelumnya (HP kembali ke formulir lama saat dibuka online). Tabel dan kolom baru dibiarkan. Catatan: bila pelipatan sempat berjalan dengan `guide-form` lama, hari yang dilipat saat itu tidak punya jumlah teguran/kurang lengkap; sebelum rilis ulang jalankan lagi baris `UPDATE … SET n_id=…, n_tidak=…` dari migrasi dengan `WHERE` tanggal hari-hari tersebut saja (jangan untuk hari lain, karena `n_tidak` hari yang dilipat versi baru sudah benar) (teguran dan kurang lengkap hari itu tidak bisa dipulihkan dari rekap; rinciannya ada di spreadsheet).

Bila PR #20 sudah lebih dulu dirilis dan migrasi awal NilaiGuide sudah diterapkan dengan kode lama, rekap riwayat itu belum memuat teguran dari Etika (hanya tanpa ID dan tidak berseragam yang terisi lewat migrasi). Batalkan migrasi awal lalu ulangi setelah rilis ini supaya bulan-bulan lama dihitung dengan pemetaan lengkap.

### Rilis Etika −10…+10 (branch `claude/kunjungan-etika`)

Dibangun di atas master `0025af3` (PR #36 dan #37). Paket `guide-form` di branch ini sudah memuat seluruh isi `guide-form` PR #36, jadi bila `guide-form` PR #36 (`99fa8bfe…`) belum dideploy, cukup deploy paket ini. Urutan:

1. SQL Editor: jalankan dulu migrasi rilis "100 − potongan" yang belum pernah dijalankan (`20261104120000…`, `20261113100000…`, `20261113034733…`, lihat di atas), lalu `20261117090000_visit_etika_range.sql`. Migrasi melonggarkan batas kolom `etika` menjadi −10..+10 dan menambah penanda posisi rekonsiliasi spreadsheet. Aman dijalankan ulang.
2. Edge Function `guide-form`: simpan dulu versi aktif sebagai titik kembali, lalu deploy `supabase/deploy/guide-form/index.ts` (SHA-256 `5dab0844666e02d97c233f77c278264188a9c729534fa9bb863f9626077fc58f`). Wajib sesudah langkah 1 agar basis data menerima Etika di luar −5..+5.
3. Edge Function `portal-api`: unduh versi aktif, simpan salinannya, hitung SHA-256-nya.
   - Bila sama dengan `00d65ac2a1e9d001f494417b0a77d7c78c2a273325e5461db495507c20a54d04` (paket PR #36, master `0025af3`), deploy `supabase/deploy/portal-api/index.ts` (SHA-256 `0a074d2340f3ae393c81d4b8e0aba090bebed5514802cb9defc1d9ea7782f323`).
   - Bila berbeda, jalankan `node scripts/build-visits-update.mjs <berkas-aktif.ts> <sha256>` dan deploy hasilnya (hanya lingkup `__visits` yang diganti).
4. Merge ke `master`: Pages menayangkan PWA 2.3.0 dan ruang kerja dengan Etika. HP pos memperbarui diri saat dibuka dalam keadaan online. Bila Pages sempat tayang sebelum langkah 2, penilaian Etika menunggu di HP (spanduk "menunggu portal diperbarui") dan terkirim sendiri setelah `guide-form` baru aktif; tidak ada Etika yang hilang.
5. Periksa: di HP pos Pengaturan → Tes Koneksi, simpan satu penilaian dengan Etika selain 0, lalu cocokkan Etika dan nilainya di Penilaian portal dan di spreadsheet (kolom I dan kolom `nilai`).

Sinkronisasi menyesuaikan kolom `nilai` di spreadsheet salinan SPH Portal, termasuk baris yang rinciannya sudah dilipat. Jalankan **Sinkronkan** di Tautan Pos jika ingin memulai tanpa menunggu kiriman HP. Pekerjaan berlanjut pada sinkronisasi berikutnya bila tab belum selesai diperiksa. Untuk aturan lama dengan potongan gabungan di atas 90, portal mempertahankan bobot ID dan membatasi bobot seragam pada sisa plafon. Konfigurasi asal tetap tersedia di basis data.

Rollback:

- `guide-form` → salinan langkah 2. Versi lama tidak mengirim tanda `etika`, jadi PWA 2.3.0 otomatis menahan penilaian Etika di HP sampai `guide-form` baru dideploy lagi atau Pages ikut dikembalikan.
- `portal-api` → salinan langkah 3. Versi lama menghitung 100 − potongan tanpa Etika (baris Etika tampil sebagai nilai tanpa Etika). Aturan bulan depan yang disimpan versi ini berisi potongan teguran 0; periksa Aturan Nilai bila rollback berlangsung lama.
- Pages → deployment sebelumnya (HP kembali ke PWA 2.2.2 saat dibuka online). **Sebelumnya pastikan antrean HP kosong** (Beranda: Tertunda 0): PWA 2.2.2 mengirim penilaian Etika yang masih tertahan tanpa Etika-nya (tercatat Etika 0).
- Migrasi dibiarkan; batas −10..+10 menerima semua data lama.

### Rilis laporan harian/mingguan/bulanan + grafik tren (branch `claude/kunjungan-laporan-mingguan-bulanan`)

Dibangun di atas master `fa080f8` (PR #40, sesudah rilis Etika PR #39). **Tanpa migrasi basis data dan tanpa `guide-form` baru**; hanya lingkup `__visits` di `portal-api` dan ruang kerja (Pages). Urutan bebas (lihat di atas), tetapi `portal-api` lebih dulu supaya grafik langsung tampil saat Pages tayang:

1. Pastikan rilis Etika (PR #39) sudah lengkap: migrasi, `guide-form` `5dab0844…`, dan `portal-api`.
2. Edge Function `portal-api`: unduh versi aktif, simpan salinannya sebagai titik kembali, hitung SHA-256-nya.
   - Bila sama dengan `0a074d2340f3ae393c81d4b8e0aba090bebed5514802cb9defc1d9ea7782f323` (paket PR #39), deploy `supabase/deploy/portal-api/index.ts` (SHA-256 `b0e773a6c73cbe3b5b4edfbf56afe1673d567213be368b2f36752bfe03b05bf7`).
   - Bila berbeda, jalankan `node scripts/build-visits-update.mjs <berkas-aktif.ts> <sha256>` dan deploy hasilnya (hanya lingkup `__visits` yang diganti).
3. Merge ke `master`: Pages menayangkan Laporan & Ekspor yang baru (bundel `portal-a0e3c2e88d44.js` + `portal-b47dab8bb9fa.css`).
4. Periksa: buka Laporan & Ekspor → Harian, Mingguan, dan Bulanan. Kartu angka menampilkan "vs …" dan grafik tren tampil; Harian menampilkan grafik per jam. Bila muncul "Grafik tren dan pembanding belum tersedia", `portal-api` baru belum aktif.

Rollback: `portal-api` → salinan langkah 2 (ruang kerja baru otomatis kembali ke laporan tanpa grafik), Pages → deployment sebelumnya. Tidak ada data atau tabel yang berubah.

Validasi (19 November, Node 24.22.3):

- 399/399 tes aplikasi, termasuk pembanding pada akhir bulan, aturan reward bulan sebelumnya, batas waktu WITA serta kesesuaian tren sebelum dan sesudah pelipatan.
- 20/20 pemeriksaan PostgreSQL. Termasuk rute laporan harian/mingguan/bulanan lewat paket `portal-api` dan laporan yang sama sebelum/sesudah retensi.
- 33/33 alur formulir/ruang kerja. Termasuk Laporan harian/mingguan/bulanan, grafik dengan papan ketik, ekspor Excel, Rincian penilaian, dan `portal-api` lama.
- 5/5 kelanjutan migrasi dan 5/5 PWA.

Paket `portal-api` dapat dibangun ulang dengan hash yang sama; `guide-form` tidak berubah.

### Rilis review negatif & komplain (branch `claude/kunjungan-review-komplain`)

Diuji di atas master `43ce351` (PR #45, Barang Titipan UMKM). Urutan penting: `guide-form` baru butuh tabel baru, dan PWA 2.4.0 baru mengirim catatan setelah `guide-form` baru aktif.

1. SQL Editor: `20261123100000_visit_guest_reports.sql`. Aditif (tabel `visit_guest_reports`, 10 jenis keluhan contoh, kolom `pot_review` bawaan 5) dan aman dijalankan ulang; `guide-form` dan `portal-api` yang aktif tetap berjalan.
2. Edge Function `guide-form`: simpan dulu versi aktif (`5dab0844…`) sebagai titik kembali, lalu deploy `supabase/deploy/guide-form/index.ts` (SHA-256 `a69677b73cfa1bd0bf510761043a3bee51e5a3a19ce971c0eb581a0fe49746c1`).
3. Edge Function `portal-api`: unduh versi aktif, simpan salinannya, hitung SHA-256-nya.
   - Bila sama dengan `fca1c65b1d727606edab921c1b0b7131b696aaa086498cbc368fc5cc3b2c16b5` (paket master `43ce351`, PR #45), deploy `supabase/deploy/portal-api/index.ts` (SHA-256 `94eaa33e088d10fdeeeac168739fecfcb2d3591e0285f07ce123fe7a8b35acae`).
   - Bila berbeda, jalankan `node scripts/build-visits-update.mjs <berkas-aktif.ts> <sha256>` dan deploy hasilnya (hanya lingkup `__visits` yang diganti).
4. Merge ke `master`: Pages menayangkan PWA 2.4.0 dan ruang kerja (bundel `portal-d69728d23f8f.js` + `portal-3e51e0376750.css`). HP pos memperbarui diri saat dibuka dalam keadaan online. Bila Pages sempat tayang sebelum langkah 2, catatan menunggu di HP dan terkirim sendiri setelahnya.
5. Persiapan (Pengelola Kunjungan): pastikan **daftar petugas** di Aturan Nilai terisi (nama petugas wajib untuk catatan), periksa daftar jenis review negatif/komplain dan potongan bawaan. Di HP pos: Pengaturan → Tes Koneksi, catat satu review negatif uji, lalu tolak di Verifikasi.

Rollback:

- `portal-api` → salinan langkah 3. Ruang kerja baru otomatis tanpa daftar catatan (Verifikasi hanya laporan pos); nilai kembali tanpa potongan review/komplain, dan pelanggaran berat kembali hanya menggugurkan reward.
- `guide-form` → salinan langkah 2. Versi lama tidak mengumumkan `laporan`, jadi PWA 2.4.0 menahan catatan di HP sampai `guide-form` baru dideploy lagi.
- Pages → deployment sebelumnya (HP kembali ke PWA 2.3.0 saat dibuka online). Sebaiknya antrean HP kosong dulu (Beranda: Menunggu Sync 0). Catatan yang masih tertahan tidak pernah menjadi penilaian (lihat pengaman rollback di atas), tetapi baru terkirim setelah PWA 2.4 kembali.
- Migrasi dan data catatan dibiarkan.

Validasi (23 November, Node 24.22.3): 425/425 tes aplikasi (termasuk `tests/visit-guest-reports.test.mjs` dan upgrade SQLite lama), 21/21 pemeriksaan PostgreSQL (termasuk kiriman bercampur lewat paket `guide-form`, keputusan lewat paket `portal-api`, batasan basis data, migrasi yang dijalankan ulang), 37/37 alur formulir/ruang kerja (termasuk menu baru di HP, catatan yang ditahan saat server belum siap, dan Verifikasi), 5/5 kelanjutan migrasi, dan 5/5 PWA. Paket `guide-form` dan `portal-api` dapat dibangun ulang dengan hash yang sama.

### Rilis Etika hanya pengurangan (PR #56)

Keputusan pemilik 6 Desember 2026: Etika hanya pengurangan, 0 … −10. Etika plus yang sudah tersimpan tetap apa adanya dan tetap dihitung; penilaian baru tidak bisa plus. Masuk PR #56 (cabang `feat/aset-persediaan`) bersama modul Aset. **Tanpa migrasi basis data**: kolom `etika` tetap −10..+10 karena data lama boleh memuat plus. Bahan formulir tetap mengumumkan Etika −10..+10 sebagai tanda server menyimpan Etika, supaya proksi Pages versi sebelumnya tetap menerimanya; batas kiriman 0 dijaga di HP dan di `guide-form`.

1. Merge ke `master`: Pages menayangkan PWA 2.5.0 (tombol + berhenti di 0, patokan tanpa plus, draf dan koreksi berisi plus dibuka sebagai 0, Etika plus yang masih di antrean HP dikirim sebagai 0) dan teks ruang kerja (Aturan Nilai: Etika 0 … −10). HP pos memperbarui diri saat dibuka dalam keadaan online. PWA 2.5.0 hanya mengirim Etika 0 … −10, jadi aman bersama `guide-form` yang masih aktif.
2. Edge Function `guide-form`, **sesudah langkah 1**: simpan dulu versi aktif (`a69677b7…`) sebagai titik kembali, lalu deploy `supabase/deploy/guide-form/index.ts` (SHA-256 `d649d0c50d2efec60aa0b9fc60776d6d7ff7ffe76f7241d6f53370c27c17b8c6`). Sesudahnya kiriman Etika plus ditolak dengan pesan "Etika tidak lagi boleh plus …". HP yang belum diperbarui menahan kiriman itu; setelah HP diperbarui, **Coba lagi** mengirimnya dengan Etika 0.
3. `portal-api`: ikut paket PR #56 (lihat `docs/ASET.md`). Untuk Kunjungan isinya hanya konstanta `etikaMaksKiriman`; penghitungan nilai tidak berubah, jadi urutannya bebas.
4. Periksa: di HP pos layar Tentang menampilkan 2.5.0 dan tombol + terkunci di 0; simpan satu penilaian dengan Etika −1, lalu cocokkan Etika dan nilainya di Penilaian portal.

Rollback:

- `guide-form` → salinan langkah 2 (kiriman plus dari HP versi lama diterima lagi).
- Pages → deployment sebelumnya (HP kembali ke PWA 2.4.5 dengan plus saat dibuka online). Kembalikan `guide-form` bersamanya, supaya penilaian plus dari PWA 2.4.5 tidak tertahan di HP.
- Tidak ada migrasi dan tidak ada data yang diubah.

Validasi (6 Desember 2026, Node 24.22.3): `npm test` 509/511 (dua yang gagal, Cuti khusus dan ringkasan overview Kunjungan, bergantung tanggal dan juga gagal di master `b6ed07c` pada saat yang sama), 21/21 pemeriksaan PostgreSQL Kunjungan (paket `guide-form` menolak plus), 39/39 alur HP pos dan ruang kerja (tombol + terkunci di 0, draf/koreksi plus menjadi 0, antrean plus lama terkirim sebagai 0), 5/5 kelanjutan migrasi. Paket `guide-form`, `portal-api`, dan bundel Pages dibangun ulang dengan hasil identik.

### Potongan baru dan menu Review (14 Desember 2026)

Keputusan pemilik: potongan **ID-Card −20, Seragam −30 (dua pilihan), Etika sampai −50**; **ambang layak reward ditiadakan**; fitur **Review** dengan bagian Review Guide (positif +200, negatif −50) dan Komplain; **komplain menghapus perolehan nilai satu minggu**, bukan satu bulan.

Potongan baru dipasang **berlaku Januari 2027** karena aturan bulan berjalan tidak boleh bergeser di tengah jalan. Teks di portal dan HP pos berubah begitu Pages tayang; angkanya baru berlaku pada bulan itu.

1. **Migrasi** `20261214100000_visit_review_positif.sql` di SQL Editor Supabase, **sebelum** langkah lain: batas Etika kolom menjadi −50..+10, kolom `visit_score_rules.etika_min`, jenis temuan `positif` beserta daftar awalnya, `visit_form_settings.poin_positif` (200) dan `pot_review` (50), kolom `visit_guest_reports.sumber`/`tambahan`, dan aturan Januari 2027 (−20/−30/−30, Etika −50). Aditif dan aman dijalankan ulang.
2. **`portal-api`**, sesudah migrasi: simpan dulu versi aktif (`603807a2…`) sebagai titik kembali, lalu deploy `supabase/deploy/portal-api/index.ts` (SHA-256 `0f04ff18ec783f7d3f68145f66c4f8c81230ceb9790975f3520aa1111e084503`). Sesudah ini rute `visits/guest-reports` menerima POST (isian manual staff) dan nilai akhir memakai rumus baru.
3. **Edge Function `guide-form`**: simpan versi aktif sebagai titik kembali, lalu deploy `supabase/deploy/guide-form/index.ts` (SHA-256 `9279535f8ae165f1a6cc3ea0c788eb54fb8ab143198d4aca7f75eeb03cb8439a`). Yang berubah hanya batas kiriman Etika (sampai −50) dan rentang Etika yang diumumkan ke HP.
4. **Pages** (merge ke `master`): PWA 2.6.0 (Seragam dua pilihan, Etika memakai batas dan langkah dari portal plus pintasan angka) dan ruang kerja dengan menu **Review**.
5. Periksa: di HP pos layar Tentang menampilkan 2.6.0, Seragam hanya dua tombol, dan pintasan Etika muncul sesuai batas bulan berjalan; di portal, Aturan Nilai menampilkan aturan Januari 2027 sebagai **Rencana**, dan menu Review bisa mencatat satu review positif lalu menyetujuinya.

**Pengaman urutan rilis.** HP pos membaca batas Etika dari konteks `penilaian.etika.min` yang dikirim portal, bukan dari angka tetap: selama `guide-form` belum diperbarui, HP tetap menawarkan sampai −10 saja, jadi tidak ada kiriman yang ditolak. Isian manual staff memerlukan langkah 2; sebelum itu tombol **Catat review** mengembalikan galat rute dan daftar tetap tampil.

Rollback:

- Pages → deployment sebelumnya (HP kembali ke PWA 2.5.1 dengan Seragam tiga pilihan saat dibuka online).
- `portal-api` dan `guide-form` → salinan langkah 2 dan 3.
- Migrasi tidak perlu dibalik: kolom baru punya DEFAULT dan CHECK yang dilonggarkan tetap dipenuhi baris lama. Bila aturan Januari 2027 ingin dibatalkan, hapus barisnya di Aturan Nilai (**Batalkan rencana**) selama bulan itu belum berjalan.

**Yang perlu dikonfirmasi pemilik:** komplain kini hanya menghapus perolehan satu minggu dan **tidak lagi menggugurkan guide dari peringkat**; pelanggaran berat terverifikasi masih menggugurkan satu bulan penuh.

## Keputusan yang dipakai

- Penyimpanan: basis data portal + salinan spreadsheet baru (keputusan pemilik, 3 November). Retensi 42 hari, umur kiriman 30 hari, rekap harian untuk periode lama (4 November; sebelumnya ringkasan bulanan).
- Riwayat NilaiGuide: diekspor **sekali** sebagai migrasi awal; sesudahnya penilaian hanya lewat portal. Pos 2 dan REVIEW tidak diimpor (keputusan pemilik, 4 November).
- Satu spreadsheet per tahun, satu tab per bulan (WITA), kolom sama dengan tab Evaluations lama (kolom `review` diisi 0).
- Data Guide awal dari impor berkas tab Guides; ID lama dipertahankan.
- REVIEW belum dipakai (tidak ada di Dashboard, Laporan, dan ekspor).
- Penilaian "100 − potongan" (keputusan pemilik, 11 November): mulai segera setelah siap; bulan peralihan mencampur baris lama yang dipetakan; verifikasi oleh Pengelola Kunjungan dan diaudit; nama petugas dicatat (pilih sekali per shift di HP pos, tanpa login); besar potongan, ambang 95, dan minimal 10 bisa diubah Pengelola, berlaku bulan berikutnya, diaudit.
- Etika −10…+10 menggantikan "Teguran perilaku" di formulir pos (permintaan pemilik, 17 November). Rincian penerapan yang dipilih saat implementasi dan **perlu dikonfirmasi pemilik**: Etika ditambahkan 1:1 ke nilai pengantaran (nilai 0–110), bawaan 0 dan tanpa catatan wajib, batas tanpa ID + tidak berseragam ≤ 90, penilaian formulir 2.2 dihitung Etika −1 per teguran, Etika cara lama dihitung apa adanya. Data tetap versi 2 sehingga rollback tidak memerlukan perubahan skema.
- Patokan Etika untuk petugas (pemilik, 18 November): 0 = standar; minus hanya untuk perilaku yang perlu ditegur, bukan seragam atau ID-Card; plus hanya untuk yang benar-benar menonjol (plus dihapus 6 Desember, lihat butir berikutnya). Ditekankan di formulir HP (disorot, dengan pengingat hukuman ganda), di panduan HP, dan di Aturan Nilai; tanpa catatan wajib.
- Etika hanya pengurangan, 0 … −10 (pemilik, 6 Desember 2026). Plus yang sudah tersimpan tetap dihitung; kiriman baru dengan plus ditolak `guide-form`, dan HP 2.5.0 mengirim plus lama di antreannya sebagai 0. Perilaku yang menonjol dicatat lewat Apresiasi (tidak masuk nilai).
- Review negatif & komplain wisatawan (keputusan pemilik, 23 November): menu baru di HP pos, terpisah dari Penilaian Baru; komplain yang disetujui menghapus nilai guide bulan kejadian; potongan review tanpa batas; cukup Pengelola Kunjungan yang memutuskan; berlaku sejak rilis. Rincian yang dipilih saat implementasi dan **perlu dikonfirmasi pemilik**: (a) potongan ditetapkan Pengelola per review saat menyetujui, isian awal 5, 1–100 per review, tanpa batas per bulan, nilai akhir paling rendah 0; (b) pelanggaran berat terverifikasi ikut menghapus nilai bulan itu, sama dengan komplain; (c) daftar jenis keluhan awal masih contoh; (d) tanggal kejadian paling lama 7 hari ke belakang.
- Nama kembar di regu yang sama ditolak di form satuan; di impor hanya diperingatkan.
- Batas frekuensi formulir: 60 `context` dan 300 penilaian per 10 menit, per tautan dan per IP. Alamat `/penilaian-guide/`, nama ruang kerja "Kunjungan".

## Migrasi awal NilaiGuide

Spreadsheet NilaiGuide lama tetap menjadi arsip dan tidak diubah. Riwayatnya masuk ke portal **sekali** lewat Laporan & Ekspor → kartu **Migrasi awal NilaiGuide** (izin `visits.settings.manage`):

1. Lakukan setelah HP terakhir pindah ke tautan portal dan Data Guide sudah diimpor (guide dicocokkan lewat ID `G-…`).
2. Di spreadsheet NilaiGuide: *File → Download → Microsoft Excel (.xlsx)* (seluruh spreadsheet; portal membuka tab **Evaluations** saja). CSV tab Evaluations juga diterima.
3. Berkas dibaca di peramban. Yang dikirim ke portal hanya `evaluationId`, `timestamp`, `pos`, `guideId`, `uniform`, `idCard`, `etika`, `status` — **tanpa catatan, nama petugas, atau jam terima**. Dikirim per bagian (≤ 800 baris, ≤ 100 KB) karena batas badan permintaan portal 128 KB.
4. **Pratinjau** tidak menyimpan apa pun: jumlah masuk/dilewati/ditolak, tabel per bulan untuk dicocokkan dengan tab Dasbor NilaiGuide, dan nomor baris yang bermasalah.
5. **Terapkan**: portal menyimpan rekap harian per guide per pos (`visit_daily_totals`, sumber `nilaiguide`) dan daftar ID beserta guide, pos, dan waktu yang sudah diimpor (`visit_history_ids`) untuk mencegah hitungan ganda ketika antrean portal menyusul. Bila koneksi putus, bagian yang sudah diterima tersimpan; pilih **Lanjutkan** dengan berkas yang sama (dicek lewat SHA-256), termasuk bila hanya tahap penyelesaian yang belum berhasil. Riwayat baru dihitung di Dashboard dan Laporan setelah semua bagian diterima.
6. **Batalkan migrasi** menghapus seluruh rekap NilaiGuide dan ID-nya; angka kembali seperti sebelum impor, lalu migrasi bisa diulang. Hanya satu migrasi aktif pada satu waktu.

Aturan baca mengikuti NilaiGuide: tanggal seri Sheets dibaca sebagai jam WITA; Uniform seperti `normalUniform_` (TRUE +1, FALSE/0/kosong −1, dibatasi −1..+2); ID-card `Number(x)` → 1/0; Etika dibatasi −5..+5; baris `diganti` dilewati. Selain itu dilewati: Pos 2, ID ganda di berkas, dan baris yang bentrok (< 15 menit, guide + pos sama) dengan penilaian portal. Ditolak: ID bukan UUID, tanggal di luar 1 Januari 2026 – hari ini, pos tidak dikenal, guide tidak ada di Data Guide, ID yang sudah tersimpan di portal. REVIEW tidak diimpor (diisi 0).

Pengaman bentrok juga berlaku bila riwayat masuk lebih dulu: pengantaran portal dalam jeda 15 menit tidak ditambahkan lagi dan HP mendapat penjelasan. Selama migrasi masih disusun, kiriman yang bertumpang tindih menunggu tanpa dianggap ditolak permanen; selesaikan atau batalkan migrasi. Bila riwayat versi sebelumnya tidak memiliki waktu per ID, batalkan dan impor ulang sebelum memproses antrean untuk hari/guide/pos yang sama. Jika rincian portal sudah dilipat dan hanya ada rekap harian, impor yang bertumpang tindih ditahan dengan pesan untuk mencocokkan spreadsheet terlebih dahulu; aplikasi tidak menebak kejadian yang sama.

### Perbaikan hasil assessment PR #36

- Apresiasi/pelanggaran dihitung per kejadian pengantaran, sehingga koreksi berulang tidak menambah apresiasi. Keputusan lama tetap disimpan; identitas kejadian dipertahankan setelah retensi.
- Audit keputusan menyimpan keadaan sebelum/sesudah, alasan, penentu, dan waktu, termasuk saat keputusan dibuka kembali.
- Koreksi cara lama memperlihatkan satu teguran yang perlu ditentukan jenisnya. Menghapusnya perlu konfirmasi eksplisit, termasuk bila koreksi sempat tersimpan sebagai draf. (Sejak PWA 2.3.0 tidak diperlukan lagi: koreksi membawa Etika lama apa adanya.)
- Pilihan pelanggaran/apresiasi nonaktif yang sudah ada pada draf/koreksi tetap terlihat dan dapat dihapus secara eksplisit.
- Kelanjutan migrasi memakai bagian yang sudah tersimpan, bukan hanya jumlah baris baru pada pratinjau ulang.
- Impor, pembatalan, penyelesaian, dan pelipatan di PostgreSQL memakai kunci transaksi modul yang sama dengan kiriman HP untuk mencegah benturan saat bersamaan.

Regresi tambahan: `tests/visit-flag-corrections.test.mjs`, `tests/visit-history-overlap.test.mjs`, tambahan alur di `scripts/verify-guide-form-ui.mjs`, serta `scripts/verify-visit-resume-ui.mjs`. Semua memakai data fiktif dan layanan tiruan.

Validasi ulang setelah perbaikan: 381/381 tes aplikasi, 18/18 pemeriksaan PostgreSQL (termasuk paket Edge dan upgrade skema lama), 29/29 alur formulir/ruang kerja, 5/5 alur kelanjutan migrasi, dan 5/5 pemeriksaan PWA. Isi gateway di luar lingkup Kunjungan tetap identik dengan paket sebelum perbaikan.

Validasi rilis Etika (18 November): 385/385 tes aplikasi (termasuk `tests/visit-etika.test.mjs`: rumus nilai dan upgrade batas SQLite), 19/19 pemeriksaan PostgreSQL (termasuk migrasi `20261117090000` dan kiriman Etika lewat paket Edge), 31/31 alur formulir/ruang kerja (termasuk penilaian Etika yang ditahan saat server belum menyimpan Etika), 5/5 alur kelanjutan migrasi, dan 5/5 pemeriksaan PWA. Paket `guide-form` dan `portal-api` dapat dibangun ulang dengan hash yang sama.

## Tindak lanjut

- Laporan harian, mingguan, dan bulanan dengan pembanding, grafik tren, dan ekspor Excel: branch `claude/kunjungan-laporan-mingguan-bulanan` (lihat Rilis). Berikutnya: Dashboard (rentang preset, pembanding, tren, cakupan guide yang belum dinilai) dan tampilan cetak A4 dengan kop serta tanda tangan jabatan. Format NILAI REWARD rekap regu menunggu revisi pemilik.
- Menunggu pemilik (review negatif & komplain): konfirmasi rincian (a)–(d) di Keputusan, daftar resmi jenis review negatif/komplain, dan apakah perlu foto bukti (butuh perubahan di luar lingkup `__visits`).
- Menunggu pemilik: daftar resmi atribut seragam (untuk petunjuk "Kurang lengkap"), daftar resmi jenis pelanggaran berat/apresiasi (daftar awal masih contoh), jawaban apakah Pos 3 memeriksa ID-Card dengan cara yang sama, dan konfirmasi rincian Etika (lihat Keputusan). Setelah pilot, periksa Etika rata-rata per petugas di Dashboard: rata-rata yang jauh dari 0 berarti patokan petugas itu perlu disamakan lagi.
- Penyalinan terjadwal (pg_cron + pg_net) bila kiriman pos jarang; sekarang penyalinan dipicu kiriman dan tombol portal.
- Layar Pengaturan modul untuk batas frekuensi dan nama pos.
- Kebijakan privasi portal: formulir penilaian guide, nama guide sebagai data pribadi, salinan di Google Drive portal (ATR-KM-10).
- Rekonsiliasi sumber `supabase/functions/portal-api/index.ts` dan `router.mjs` dengan snapshot produksi (temuan T1); rute visits saat ini hanya masuk lewat `build-visits-deploy.mjs`, seperti modul Cuti.
