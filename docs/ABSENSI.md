# Absensi — absen harian lewat HP terdaftar (tahap 1)

**Status: tahap 1 tayang sejak 11 November (PR #31).** Jadwal pilot Sekretariat dan pemeriksaan radius sebelum selfie masuk lewat PR #46 (di-merge 26 November). Pratinjau selfie dan keterangan ketepatan masuk masuk lewat PR #47 (di-merge 27 November). Pembatasan absen lewat HP pribadi atasan tayang lewat PR #48. Ketentuan Kepala Urusan di bawah ini berlaku setelah pembaruan fungsi `attendance-form` dan halaman `/absen/` dirilis. Aturan urutan MASUK/PULANG dan batas pulang 9 jam (keputusan pemilik 1 Desember) berlaku setelah Edge `attendance-form` versi cabang `claude/absensi-urutan-masuk-pulang` dideploy. Langkah rilis ada di bagian **Rilis pembaruan**. Kebutuhan lengkap ada di PRD Absensi revisi 2 (Project `claude/prd-modul-absensi.md`).

Tahap 1 mencatat jam **MASUK** dan **PULANG** dengan selfie dan lokasi GPS dari HP, untuk pegawai kantor, petugas shift/lapangan, dan THL (guide tidak ikut). Hasilnya rekap untuk atasan dan SDM, belum untuk gaji atau sanksi. Ketepatan masuk dinilai untuk pegawai dengan jadwal tetap pada hari kerja. Hari tanpa absen tampil sebagai **"Tidak ada catatan"**. Ekspor data aplikasi absen lama ditunda sesuai keputusan pemilik.

## Cara kerja singkat

1. **Yang didaftarkan adalah HP pribadi.** Untuk mencegah titip absen (keputusan pemilik 27 November 2026):
   - pemilik HP absen untuk dirinya sendiri;
   - atasan bisa mengabsenkan bawahan langsung dari HP pribadinya. Kepala Urusan juga bisa mengabsenkan bawahan tidak langsung di seluruh rantai bawahannya;
   - jabatan dan rantai atasan mengikuti penempatan utama yang berlaku hari ini (WITA) di Data Pegawai. Setiap mata rantai untuk akses tidak langsung harus memiliki satu penempatan utama yang berlaku. Pegawai tanpa atasan atau dengan penempatan utama ganda hanya bisa absen di HP-nya sendiri;
   - **HP bersama tidak dipakai lagi.** HP bersama yang sudah terdaftar menolak absen dan menampilkan layar "HP bersama tidak dipakai lagi". HP koordinator atau HP pos didaftarkan ulang sebagai HP pribadi pemegangnya: buka tautan HP pribadi di HP itu, dan pendaftaran bersama yang lama dicabut otomatis. Satu pegawai boleh punya lebih dari satu HP pribadi.

   Server memeriksa hak ini setiap kali nama dibuka, lokasi dicek, dan absen dicatat (diulang di bawah kunci per pegawai sesudah selfie diunggah). Penolakan memakai kode `NOT_DIRECT_SUPERVISOR` atau `SHARED_RETIRED` dan tidak pernah mengunggah selfie.
2. **Pendaftaran HP lewat tautan WhatsApp.** Di menu Absensi → HP Absen, SDM atau koordinator membuat tautan sekali pakai (berlaku 7 hari):
   - **HP pribadi**: tautan dikirim ke WhatsApp pemilik (nomor diambil dari data pegawai bila ada). Setiap kali dibuka, HP langsung menampilkan nama pemiliknya. Tombol **Absen untuk bawahan** membuka daftar bawahan yang boleh diabsenkan dari HP tersebut.
   - **HP bersama** tidak bisa didaftarkan lagi (portal menolak, tombolnya dihapus). Tautan HP bersama yang dibuat sebelumnya ditolak saat dibuka.
   - **Sesi pendaftaran** (5–30 menit, misalnya sesudah briefing pagi): satu tautan dikirim ke grup WhatsApp unit. Setiap HP memilih nama pemiliknya lalu menunggu disetujui di portal. Nama yang dipilih lebih dari satu HP ditandai. Menutup sesi menolak HP yang belum disetujui. Karena HP atasan bisa mengabsenkan bawahannya, setujui HP hanya bila pemegangnya memang orang yang namanya dipilih, terutama untuk nama atasan.
   - QR hanya cara lain untuk membuka tautan yang sama di HP tersebut. **Absen harian tidak memakai QR.**
3. Untuk **absen harian**, buka `https://bpbesakih.com/absen/`. Nama pemilik HP langsung tampil. Atasan bisa menekan **Absen untuk bawahan** lalu memilih nama yang tersedia. Tekan **Masuk** atau **Pulang**. HP mencari lokasi GPS dan server memeriksa radius. Jika lokasinya diizinkan, kamera depan terbuka untuk selfie. Pegawai melihat foto, lalu memilih **Ambil ulang foto** atau **Kirim absen**. Tombol **Kembali** di pojok kanan atas pratinjau membuka kamera kembali (di layar di bawah 360 px tombolnya hanya panah ←). **Ambil ulang foto** dan **Kembali** langsung membuka kamera tanpa mencari lokasi ulang; lokasi yang sudah didapat tetap dipakai. Server memeriksa kembali lokasi dan izin saat mencatat absen. Saat mengirim, HP memilih titik GPS terakurat yang berumur maksimal 30 detik. Jika semua titik sudah lebih lama, HP mencari lokasi baru dan tetap memakai foto yang sudah dikonfirmasi selama masih berlaku. Bila server tetap menolak karena di luar radius, tombol **Cek lokasi lagi** mencari lokasi ulang; foto yang sudah dikonfirmasi dikirim ulang dengan kunci kiriman yang sama, tanpa selfie baru, selama umurnya belum 4,5 menit.
4. **Titik absen.** Pengelola mengatur radius per titik pada peta (bawaan 100 m, rentang 20–1000 m). Pegawai yang berada di luar semua titik aktif langsung mendapat pesan penolakan sebelum selfie. Di **Absensi → Titik Absen → Absen di luar area kantor**, pengelola dengan cakupan seluruh organisasi dapat memberi atau mencabut izin per pegawai. Izin mengikuti pegawai yang diabsenkan, termasuk saat diabsenkan atasan dari HP atasan. Pemegang izin cukup mengirim selfie dan lokasi. Rekap menandai catatannya sebagai **Izin absen di luar area kantor**. Saat semua titik nonaktif, hanya pegawai dengan izin tersebut yang dapat absen.
5. **Perlu dicek.** Catatan yang memerlukan peninjauan meliputi absen luar area oleh pemegang akses, GPS kurang akurat (>100 m), lokasi melompat (>120 km/jam), belum ada foto acuan, tanpa absen pulang, tanpa absen masuk (hanya absen lama, lihat nomor 7), absen saat cuti, dan titik belum diatur. Tanda **Banyak pegawai di satu HP pribadi** tidak dibuat lagi sejak aturan atasan langsung (HP pribadi yang ramai kini berarti atasan mengabsenkan timnya); absen lama yang sudah bertanda tetap tampil sampai dinilai. Atasan langsung atau Pengelola Absensi membandingkan selfie dengan **foto acuan**, lalu menilai *Sesuai* atau *Perlu klarifikasi*.
6. **Status harian dihitung saat dibaca** dari catatan asli, koreksi, keterangan (Izin/Sakit/Dinas luar), dan cuti yang disetujui di modul Cuti. Pulang setelah tengah malam ikut tanggal kerja absen masuknya, dengan batas sesuai aturan di bawah.
7. **Urutan MASUK dan PULANG** (keputusan pemilik 1 Desember 2026):
   - **MASUK hanya sekali per hari kerja** (tanggal WITA), juga sesudah PULANG.
   - **PULANG hanya sesudah MASUK**, untuk sesi yang masih terbuka, dan **hanya sekali**.
   - **Batas PULANG 9 jam sejak absen masuk.** Contoh: pegawai Sekretariat yang masuk pukul 08.00 bisa absen pulang paling lambat pukul 17.00; lewat dari itu PULANG ditolak. Batas dihitung per menit seperti jam di HP (pukul 17.00 lewat beberapa detik masih boleh). Dikecualikan dan tetap memakai batas sesi 16 jam:
     - pegawai di daftar **Absen di luar area kantor** ("absen dari mana saja"), mengikuti daftar saat PULANG dikirim;
     - **Keamanan Shift 3** (keputusan pemilik 1 Desember): Shift 3 (`30003`, 22.00–07.00) panjangnya tepat 9 jam, sehingga petugas yang masuk sebelum 22.00 tidak bisa pulang di akhir shift. Karena belum ada penugasan harian, absen masuk pukul **18.00–23.59 WITA** oleh pegawai yang penempatan utamanya (pada tanggal masuk) di posisi beracuan Shift 3 dianggap Shift 3: Keamanan Wilayah `BPB_PLK_P048`, `P049`, `P074`–`P077`. Absen masuk pagi atau siang oleh posisi yang sama tetap 9 jam. Pegawai dengan penempatan utama ganda tidak dikecualikan.

     Batas dihitung dari jam masuk yang berlaku: jam masuk koreksi atasan bila ada, sama dengan status di portal.
   - Di HP, tombol yang tidak boleh dinonaktifkan dengan keterangan singkat (*Sudah tercatat*, *Sesudah masuk*, *Lewat batas*). Sesudah masuk, pemilik HP melihat "Absen pulang paling lambat pukul …"; atasan yang mengabsenkan bawahan melihat lamanya batas saja, tanpa jam masuk bawahannya. Sesudah masuk dan pulang, kedua tombol nonaktif dan layar menulis "Absen hari ini selesai".
   - Server memeriksa urutan saat nama dibuka, saat lokasi dicek (sebelum kamera dibuka), sebelum selfie diunggah, dan sekali lagi di bawah kunci per pegawai saat absen dicatat. Dua HP yang mengirim MASUK bersamaan untuk orang yang sama hanya mencatat satu; selfie yang kalah dibuang. Penolakan memakai status 409 dengan kode `ALREADY_CHECKED_IN`, `NOT_CHECKED_IN`, `ALREADY_CHECKED_OUT`, atau `CHECKOUT_EXPIRED`, dan tidak pernah mengunggah selfie. Kiriman ulang absen yang sudah tercatat tetap dikenali seperti biasa.
   - **Koreksi atasan ikut dihitung.** Absen yang disisihkan atasan dianggap tidak ada, jadi orangnya bisa absen lagi (misalnya MASUK salah nama). Jam masuk dari koreksi untuk hari ini dianggap sudah masuk: pegawai yang lupa absen masuk minta atasan langsungnya mencatat jam masuk di portal, lalu bisa absen PULANG dari HP seperti biasa. Jam pulang dari koreksi untuk sesi itu dianggap sudah pulang.
   - **Shift malam**: sesudah tengah malam hanya PULANG yang bisa (tetap dalam batas 9 jam, misalnya masuk 21.00 → paling lambat 06.00), dan pulangnya ikut tanggal masuk. MASUK pada tanggal kerja berikutnya tetap bisa.
   - Lewat batas tanpa pulang, PULANG ditolak (*CHECKOUT_EXPIRED*) dan MASUK hari itu juga tidak bisa lagi. Atasan langsung mencatat jam pulangnya di portal. Portal memakai batas yang sama: di Hari ini, Rekap, dan ekspor, status **Masuk, belum pulang** berubah menjadi **Hadir, tanpa absen pulang** begitu batasnya lewat, dan absen masuknya muncul di Perlu dicek dengan tanda *Tanpa absen pulang*.
   - HP memuat ulang status saat aplikasi kembali aktif, saat tanggal WITA berganti, dan saat batas pulang pemilik HP lewat. Sesudah atasan memasukkan koreksi, pegawai juga bisa menekan **Perbarui status**. Bila muat ulang otomatis gagal karena sinyal atau server sedang sibuk, status lama tetap tampil dengan catatan "Status belum bisa diperbarui"; layar galat penuh hanya muncul bila tombol **Perbarui status** yang gagal.
   - **Perlu dicek** tetap menandai absen pulang lama yang tanpa absen masuk. Tanda ini juga muncul jika catatan masuk pasangannya disisihkan atau koreksi yang mencatat jam masuk dicabut. Sama dengan Rekap, tanda ini hilang begitu ada jam masuk yang berlaku sebelum absen pulang itu (misalnya atasan mencatat jam masuk); absen pulang lama yang tercatat sebelum jam masuk tetap ditandai.
8. **Absen lebih awal.** Jam masuk yang tercatat mengikuti waktu aktual server. Untuk Sekretariat Senin–Jumat, absen pukul 07.30 WITA diterima di area yang diizinkan. Jadwalnya tetap 08.00–16.00, dengan batas mulai terlambat 08.16. Jika absen pulang pukul 16.00, rentang kehadirannya 8 jam 30 menit. Modul ini belum menghitung lembur.
9. **Izin dari HP** (PR #67). Pemilik HP pribadi mengajukan izin satu hari lewat menu **Izin**. Atasan langsung memutuskan di **Absensi → Persetujuan Izin**; persetujuan mencatat keterangan Izin di rekap.
   - Tanggalnya paling lama **7 hari ke belakang** (sama dengan batas koreksi atasan) dan 31 hari ke depan. Untuk tanggal yang lebih lama, atasan langsung mencatat keterangannya sendiri di portal. Batas ini dikirim server ke HP (`permitPastDays` dan `permitFutureDays` di `lib/attendance-rules.mjs`).
   - **Satu tanggal tidak bisa berisi izin sekaligus cuti.** Izin ditolak bila tanggalnya punya cuti yang menunggu atau disetujui, dan cuti ditolak bila tanggalnya sudah tercatat izin. Keputusan atasan memeriksa sekali lagi, jadi pengajuan yang masuk bersamaan atau lewat formulir `/cuti/` tetap tertahan di tahap persetujuan. Keterangan Izin yang dicatat manual di portal mengikuti aturan yang sama dan memakai kunci per pegawai yang sama (`portal.permit:<id>`); Sakit dan Dinas luar tidak dibatasi.
   - Izin yang menunggu tampil di lonceng portal atasan langsung, dan di lonceng HP-nya sesudah migrasi notifikasi dipasang ([NOTIFIKASI-HP.md](NOTIFIKASI-HP.md)).

## Siapa melihat dan mengubah apa

| Peran | Lihat | Ubah |
|---|---|---|
| Pegawai (akun tertaut) | Absen sendiri (tab *Absen saya*) | — (absen harian di HP mengikuti cakupan pada bagian **Cara kerja singkat**) |
| Atasan (penempatan utama) | Bawahan langsung dan tidak langsung | Hanya bawahan **langsung**: persetujuan izin, keterangan, koreksi jam (≤ 7 hari), menyisihkan absen salah nama, penilaian, foto acuan |
| Pengelola Absensi (`ABSENSI_PENGELOLA`) | Sesuai cakupan role | Semua di atas tanpa batas 7 hari, HP Absen, titik absen (cakupan seluruh organisasi) |
| Koordinator HP Absen (`ABSENSI_KOORDINATOR`) | Absen sendiri | Mendaftarkan/menonaktifkan HP dan membuka sesi untuk unit cakupannya |
| Super Admin | Semua | Semua |
| IT Admin, SDM | Hanya bila diberi role di atas | — |

Izin baru: `hr.attendance.read`, `.manage`, `.devices`, `.settings` (modul `hr`). Koreksi tidak pernah mengubah catatan asli; semua perubahan, ekspor, dan setiap kali selfie dibuka tercatat di audit. Pengecualian: satu selfie yang tampil pada hari ulang tahun pegawai ([ULANG-TAHUN.md](ULANG-TAHUN.md)).

## Arsitektur

| Bagian | Berkas |
|---|---|
| Aturan murni (jarak, titik, status harian, tanda tangan) | `lib/attendance-rules.mjs` |
| Halaman absen tanpa login (pendaftaran, absen, retensi) | `lib/attendance-form.mjs` |
| Rute portal `attendance/*` | `lib/attendance.mjs` |
| Penyimpanan selfie lokal | `lib/attendance-photos.mjs` (`<DATA_DIR>/attendance/`) |
| Versi cloud (async) | `supabase/functions/_shared/portal/attendance*.mjs`, dibuat oleh `node scripts/generate-cloud-modules.mjs --only=attendance-rules,attendance-schedule,attendance-form,attendance` |
| Edge Function halaman absen | `supabase/functions/attendance-form/index.ts` → paket `supabase/deploy/attendance-form/index.ts` (`node scripts/build-attendance-form.mjs`) |
| Gateway Pages `/api/attendance-form/*` | `site-info/lib/attendance-form.mjs`, `site-info/functions/api/attendance-form/[[action]].js` |
| Tambalan `portal-api` | `scripts/build-attendance-deploy.mjs` → `supabase/deploy/portal-api/index.ts` |
| Migrasi | `supabase/migrations/20261105120000_attendance_module.sql` untuk pemasangan awal. `supabase/migrations/20261129040000_attendance_effective_pairs.sql` untuk pasangan MASUK/PULANG setelah koreksi. Padanan SQLite ada di `schema.sql`. |
| Pemeriksaan rilis (baca-saja) | [Kesiapan Absensi](../supabase/checks/check-attendance-readiness.sql), [dampak aturan atasan langsung](../supabase/checks/check-attendance-direct-supervisor.sql), dan [pasangan setelah koreksi](../supabase/checks/check-attendance-effective-pairs.sql) |
| Jadwal retensi selfie (opsional) | `supabase/setup/schedule-attendance-retention.sql` (pg_cron + pg_net → operasi `retention`) |
| Antarmuka | `public/attendance.js` (menu Absensi), `public/absen/` (PWA HP), `public/assets/vendor/leaflet/` (Leaflet 1.9.4, BSD-2) |

Pilihan yang penting untuk produksi:

- **Kunci HP**: saat mendaftar, HP membuat pasangan kunci ECDSA P-256 dengan WebCrypto; kunci privat *tidak bisa diekspor* dan tersimpan di IndexedDB HP. Server hanya menyimpan kunci publik. Setiap permintaan menandatangani tindakan, ID HP, jam, dan isi kiriman. Selisih jam lebih dari 10 menit ditolak dengan jam server, lalu HP otomatis mengulang sekali dengan jam yang disesuaikan.
- **Pendaftaran tahan sinyal putus**: kunci baru disimpan di HP *sebelum* pendaftaran dikirim. Bila balasan hilang padahal server sudah menyimpan, kiriman ulang (tombol *Coba lagi*, atau otomatis saat halaman dibuka lagi) memakai kunci yang sama dan mendapat HP yang sama: tautan + kunci sama, atau sesi + kunci + nama sama. Kunci lain tetap ditolak, dan HP yang sudah dinonaktifkan tidak hidup lagi. Halaman juga meminta penyimpanan permanen (`navigator.storage.persist`) supaya kunci tidak terhapus saat ruang HP sempit.
- **Token** tautan dan sesi hanya disimpan sebagai hash (SHA-256) dan hanya ditampilkan sekali kepada pembuatnya. Mendaftar ulang di HP yang sama mencabut pendaftaran lama hanya bila HP membuktikan masih memegang kunci lama. Bukti dari HP yang tidak dikenal server (misalnya sesudah basis data dipulihkan dari backup) diabaikan, sehingga HP tetap bisa mendaftar.
- **Status di HP**: jam masuk/pulang hari ini hanya dikirim untuk pemilik HP pribadi di HP-nya sendiri. Saat atasan mengabsenkan bawahannya, HP hanya melihat keadaannya (`state`: belum masuk, sudah masuk, selesai) dan tombol yang boleh (`allowed`), cukup untuk menonaktifkan tombol lain tanpa membuka jam orang lain. `checkout_hours` (9, atau 16 untuk izin di luar area) dikirim untuk semua, sedangkan jam batas `checkout_until` hanya untuk pemilik HP di HP-nya sendiri. `suggested` tetap dikirim untuk halaman versi lama. Halaman sejak 1 Desember menyertakan `kind` saat cek lokasi supaya urutan ditolak sebelum kamera dibuka.
- **Daftar nama di HP** mengikuti izin pencatatan (grup `owner` dan `team`). `context` menandai Kepala Urusan dengan `indirect_reports`. Pencarian untuk HP versi lama memakai cakupan nama yang sama.
- **Tanpa kunci global portal.** Edge `attendance-form` memakai transaksi pendek dan mengunci per pegawai (`pg_advisory_xact_lock(hashtextextended('portal.attendance:<id>',0))`), sehingga lonjakan absen pagi tidak menahan transaksi portal lain. Batas frekuensi per IP dan per HP.
- **Selfie** (JPEG ≤ 300 KB, diambil ≤ 5 menit sebelum dikirim) diunggah ke Google Drive folder **SPH-Portal-Absensi** *di luar* transaksi; bila penyimpanan absen gagal, berkasnya dihapus lagi. Kiriman ulang dengan kunci kiriman yang sama tidak mengunggah dua kali. Portal membaca selfie satu per satu lewat `attendance/photos/<id>`.
- **Catatan absen append-only**: pemicu basis data menolak DELETE dan semua UPDATE kecuali penghapusan selfie oleh retensi.
- **Retensi 90 hari**: selfie lebih tua dari 90 hari dihapus dari Drive. Penghapusan berjalan di latar belakang sesudah absen baru atau saat halaman absen dibuka di HP aktif, paling sering 6 jam sekali, dengan lease agar tidak ganda. Baris absen tetap. Selfie yang menjadi foto acuan disimpan selama pegawai aktif; foto acuan pegawai yang sudah nonaktif lebih dari 90 hari ikut dilepas. Untuk masa tanpa pemakaian sama sekali, Edge `attendance-form` menerima operasi terjadwal `retention` (hanya dengan secret key; gateway HP tidak meneruskannya) yang bisa dipanggil pg_cron + pg_net lewat `supabase/setup/schedule-attendance-retention.sql` (opsional). Status penghapusan dan jumlah selfie yang menunggu tampil di tab Titik Absen.
- Semua tabel baru memakai RLS tanpa grant ke `anon`, `authenticated`, maupun `service_role`; hanya fungsi server yang membaca/menulis.
- CSP ditambah `img-src https://tile.openstreetmap.org` untuk ubin peta di halaman Titik Absen. HP absen tidak memuat peta.

## Uji lokal

```bash
node scripts/preview-absensi.mjs            # portal pratinjau + data fiktif (http://127.0.0.1:4625)
node --test tests/attendance.test.mjs tests/attendance-form-transport.test.mjs
node scripts/verify-attendance-postgres.mjs <pglite/dist/index.js>
PLAYWRIGHT_MODULE=<path playwright> node scripts/verify-attendance-ui.mjs [folder-tangkapan-layar]
```

Akun pratinjau (password `Preview2026!`): `pengelola.absen`, `koordinator.absen`, `pegawai.absen`, `admin.preview`. Skrip mencetak tautan HP pribadi contoh milik Koordinator Pos Contoh, atasan langsung tiga petugas: dari HP itu koordinator bisa mengabsenkan ketiganya, sedangkan nama lain tidak tersedia. Kamera dan lokasi hanya jalan di *secure context*: buka `/absen/` di laptop yang sama (Chrome DevTools → Toggle device toolbar, Sensors → Location), atau lewatkan port melalui tunnel HTTPS dan jalankan dengan `PREVIEW_ORIGIN=https://alamat-tunnel`. Di iPhone, ikon layar utama punya penyimpanan sendiri: pasang ikon dulu, buka dari ikon, lalu tempel tautan pendaftaran.

Pengujian SQLite mencakup tanda tangan HP, urutan MASUK/PULANG (termasuk batas pulang 9 jam dan pengecualiannya, shift malam, koreksi atasan, dan dua HP yang mengirim bersamaan), pencatatan waktu aktual, pemberian akses, dan pencabutan izin saat selfie sedang diunggah. Pengujian PostgreSQL memakai seluruh migrasi, Edge terpaket, dan penyimpanan Drive tiruan. Pengujian browser mencakup peta, pendaftaran HP, tombol MASUK/PULANG sesuai urutan, atasan mengabsenkan bawahan langsung, HP tanpa bawahan, HP bersama lama, absen di dalam dan di luar titik, pratinjau selfie dan kirim ulang foto sesudah ditolak di luar radius, pengelolaan akses, tinjauan selfie, dan ekspor Excel. Kamera dan GPS pada HP sungguhan, pemasangan ikon, serta sinyal lemah di lapangan diuji saat pilot.

## Rilis pembaruan

Berlaku untuk pembaruan sesudah pemasangan awal. Jika rilis memuat semua komponen, urutannya migrasi → Edge Function → `portal-api` → merge (Pages).

**`portal-api` selalu ditambal di atas versi yang sedang tayang.** Unduh versi aktif, simpan salinannya sebagai titik kembali, lalu hitung SHA-256-nya. Bila sama dengan snapshot dasar pembaruan itu, deploy `supabase/deploy/portal-api/index.ts` dari repo. Bila berbeda, jalankan `node scripts/build-attendance-deploy.mjs <berkas-aktif.ts> <sha256>` dan deploy hasilnya; skrip hanya membangkitkan ulang lingkup Absensi, sehingga tambalan modul lain tetap utuh. Jangan mendeploy berkas `portal-api` dari rilis atau cabang yang lebih lama, karena kode Absensi yang lebih baru ikut tercabut.

### PR #55 — cabut koreksi dan catat pulang pengganti

Migrasi `20261129040000_attendance_effective_pairs.sql` dari PR #51 memindahkan batas satu catatan PULANG per MASUK ke tabel pasangan efektif. Catatan asli beserta tautan MASUK/PULANG tetap tersimpan. Setelah atasan menyisihkan PULANG yang keliru, pegawai bisa mencatat PULANG pengganti. Untuk memulihkan PULANG asli, sisihkan penggantinya terlebih dahulu.

1. Setelah tabel dasar Absensi terpasang, jalankan [pemeriksaan pasangan Absensi](../supabase/checks/check-attendance-effective-pairs.sql) di SQL Editor. Jika hasilnya `SIAP_MIGRASI`, jalankan hanya [migrasi pasangan efektif](../supabase/migrations/20261129040000_attendance_effective_pairs.sql). Migrasi berjalan dalam satu transaksi. Jika kunci tabel sedang sibuk dan migrasi gagal, periksa status lagi dan ulangi pada waktu trafik rendah. Jika hasil awal `TERPASANG`, lewati penerapan. Status `PERLU_DIPERIKSA` memerlukan pemeriksaan skema sebelum melanjutkan.
2. Jalankan kembali pemeriksaan. Status `TERPASANG` memastikan indeks unik lama sudah dilepas, kedua trigger aktif, tabel tetap privat, dan pasangan tersimpan cocok dengan catatan yang berlaku. Pada lingkungan uji, sisihkan PULANG, catat PULANG pengganti, lalu periksa bahwa pencabutan koreksi pertama menerima `409`. Sisihkan pengganti dan cabut koreksi pertama untuk memastikan PULANG asli pulih.
3. Untuk produksi yang sudah menjalankan `portal-api` v44 dan `attendance-form` v6, migrasi ini cukup untuk memperbaiki alur pasangan. Bila menerbitkan tambahan kompatibilitas PR #55 agar pencabutan koreksi juga berhasil sebelum migrasi, bangun ulang hanya modul Absensi dengan `scripts/build-attendance-deploy.mjs` di atas snapshot `portal-api` aktif yang sudah diverifikasi SHA-256. Simpan snapshot itu untuk rollback dan uji paket hasil tambalan. Build backend penuh dapat menghilangkan rute modul yang sudah tayang.

### PR #46 — jadwal Sekretariat dan cek radius sebelum selfie (di-merge 26 November)

1. Prasyarat: migrasi PR #43–#45 (`20261120090000`, `20261123100000`, `20261125090000`) sudah jalan, karena `portal-api` rilis ini ikut membawa backend ketiganya.
2. Pra-cek: `SELECT id,code,name FROM portal.org_units WHERE code='BPB_S' AND is_active=1;` harus menghasilkan 1 baris. Bila kosong, migrasi tetap sukses tetapi jadwal Sekretariat tidak terisi.
3. Migrasi berurutan: `20261125132221_attendance_fixed_schedules.sql`, lalu `20261125132222_attendance_outside_access_basis.sql`. Cek: `SELECT count(*) FROM portal.attendance_schedule_weekdays;` = 6 dan `SELECT count(*) FROM portal.attendance_schedule_holidays;` = 61. Daftar **Absen di luar area kantor** awalnya kosong.
4. Edge `attendance-form` → SHA-256 `7ee11ac2482369a64388a5f40a26a0fe8ce6dae0fb2cd3cb6450461fdb81aabd`, `verify_jwt` tetap mati. HP versi ini memanggil aksi baru `check-location`, yang dijawab 404 oleh Edge lama; bila semua HP gagal sebelum kamera terbuka, periksa versi Edge ini.
5. `portal-api`: snapshot dasar `94eaa33e088d10fdeeeac168739fecfcb2d3591e0285f07ce123fe7a8b35acae` → `d09d5a36e55660cad27684ee2099bc41286d23fa35efe8e50eff3d090cc4938b` (master `528c778`).
6. Pastikan titik kantor yang dipakai pegawai aktif, lalu uji radiusnya dari dalam gedung dengan HP sungguhan. Di luar radius absen ditolak, kecuali untuk pegawai di daftar **Absen di luar area kantor**.
7. Merge PR (cache `/absen/` `sph-absen-v1.3.0`).

### PR #47 — pratinjau selfie dan keterangan ketepatan masuk

Tanpa migrasi. HP dan portal lama mengabaikan field baru `timing`; HP dan portal baru tetap berjalan tanpa keterangan bila backend belum diperbarui. Jadi urutannya tidak kritis, tetapi backend sebaiknya didahulukan supaya keterangan langsung tampil.

1. Edge `attendance-form` → SHA-256 `9c3db4bc787427dd79543f14cb561f048eaae807c0b990cf2165a8eb0c375507`, `verify_jwt` tetap mati.
2. `portal-api`: snapshot dasar `d09d5a36…` (master `528c778`) → `62c82e429c2f21c1e13c826679de6d1669aaa9b09fa5148f7ca3429d5de633b4`.
3. Uji di HP sungguhan (Android dan iPhone): pratinjau, **Ambil ulang foto**, **Kembali**, **Cek lokasi lagi**, dan keterangan ketepatan masuk untuk pegawai Sekretariat.
4. Merge PR: cache `/absen/` `sph-absen-v1.4.3`, bundel `/app/` `portal-17fe45d1dbb7.js` + `portal-28cfaa1eaf72.css`.

### PR #48 — absen untuk orang lain hanya oleh atasan langsung

Tanpa migrasi dan tanpa mengubah data. Prasyarat: PR #47 sudah dirilis (Edge `9c3db4bc…`, `portal-api` `62c82e42…`).

1. **Sebelum rilis**, jalankan `supabase/checks/check-attendance-direct-supervisor.sql` di SQL Editor (hanya membaca). Hasilnya:
   - HP bersama yang masih aktif atau menunggu. Sesudah rilis HP itu tidak bisa dipakai absen: siapkan tautan HP pribadi untuk pemegangnya, atau nonaktifkan.
   - Absen 30 hari terakhir di HP pribadi orang lain yang bukan atasan langsungnya. Absen seperti ini ditolak sesudah rilis, jadi beri tahu pegawai dan pemilik HP tersebut.
   - Pegawai aktif tanpa atasan langsung yang pasti. Bila pegawai itu tidak punya HP, rapikan atasannya di Data Pegawai lebih dulu.
2. Edge `attendance-form` → SHA-256 `39e2f958f186204e9e397f6b28934ee9534b537c477681ce05ccd2a7c9fe0ac2`, `verify_jwt` tetap mati. Mulai saat ini server menerapkan aturan baru, juga untuk HP yang masih memuat halaman lama.
3. `portal-api`: snapshot dasar `62c82e42…` (master `2e69b61`) → `66d01d558d53ffc50f1fe9951cf1055920e651d5f22984bca7cfe0c9ceb23d6c`. Hanya rute HP Absen yang berubah: HP bersama tidak bisa didaftarkan dan tidak mendapat tautan baru, dan daftar HP menandainya **Tidak dipakai lagi**.
4. Merge PR: cache `/absen/` `sph-absen-v1.5.1`, bundel `/app/` `portal-15dc4ab7e63d.js` + `portal-28cfaa1eaf72.css`.
5. Uji di HP sungguhan:
   - HP pribadi atasan: **Absen untuk bawahan** hanya menampilkan bawahan langsungnya, lalu absen satu bawahan sampai tercatat;
   - HP pegawai tanpa bawahan: tidak ada tombol untuk orang lain;
   - HP bersama lama: tampil layar **HP bersama tidak dipakai lagi**; tempel tautan HP pribadi pemegangnya, lalu pastikan HP itu kembali bisa dipakai dan baris HP bersama berubah **Nonaktif**.

Deploy Edge sebelum Pages agar atasan tetap bisa mengabsenkan bawahan sepanjang pembaruan. Dengan Edge baru, halaman lama tetap menampilkan pemilik HP dan bawahan langsungnya di pemilih nama.

### Akses absen Kepala Urusan

Terbitkan bundel `attendance-form` dan aset `/absen/` untuk menampilkan daftar bawahan langsung dan tidak langsung. Uji pilihan nama dan pencatatan satu bawahan tidak langsung dari HP pribadi Kepala Urusan. Perubahan ini memakai data penempatan yang sudah ada.

### Urutan MASUK/PULANG (cabang `claude/absensi-urutan-masuk-pulang`)

Edge ini sudah memuat perubahan Kepala Urusan (PR #52), jadi bila PR #52 belum dideploy, langkah ini sekaligus merilisnya. Untuk pencabutan koreksi pada `portal-api` rilis ini dan pencatatan PULANG pengganti, siapkan migrasi pasangan efektif sesuai langkah PR #55.

1. Edge `attendance-form` → SHA-256 `7994d5ae33f49ae4a4c5ca0dc2d36370e9576bd72594b5fdc8982350961b3c19`, `verify_jwt` tetap mati. Simpan dulu versi aktif sebagai titik kembali (`527a1fe1942f4dc639f1a8dce43c0beb18cad362c0e180f3dac491bc7b1e20a5` bila PR #52 sudah dideploy). Mulai saat ini server menerapkan urutan, juga untuk HP yang masih memuat halaman lama: halaman lama tetap menampilkan konfirmasi "Tetap absen?", tetapi kiriman yang salah urutan ditolak dengan pesan server sebelum selfie diunggah.
2. `portal-api` (Hari ini, Rekap, ekspor, dan Perlu dicek memakai batas 9 jam): snapshot dasar `669fa2946e4700fe9cfbfb0bc2fd15efccb5ea79ba65d3e2c5bcee7db4e32c8e` (master `9b38bc8`) → `47807440a327707dfa6a60ec3b3f614576cf759a3030fcb3dae408aabb9166db`. Simpan dulu salinan versi aktif. Bila SHA-256 versi aktif berbeda, jalankan `node scripts/build-attendance-deploy.mjs <aktif.ts> <sha256>` dan deploy hasilnya. Bila langkah ini tertunda, aturan di HP tetap berlaku; hanya status portal yang masih memakai 16 jam.
3. Merge PR: cache `/absen/` `sph-absen-v1.6.2`, bundel `/app/` `portal-df19a0f7fba8.js` + `portal-17362bdcfe12.css` (panduan penggunaan Absensi diperbarui; header Absensi dengan foto dari commit `2f5b2d5`). Commit yang sama mengganti tema formulir Penilaian Guide di HP pos menjadi marun (versi 2.4.5, cache `bpb-penilaian-guide-v2.4.5`); HP pos menerimanya sendiri saat halaman dibuka dengan sinyal.
4. Uji di HP sungguhan:
   - belum masuk: PULANG nonaktif (*Sesudah masuk*);
   - sesudah MASUK: MASUK nonaktif (*Sudah tercatat*), PULANG aktif, dan pemilik HP melihat "Absen pulang paling lambat pukul …" (9 jam sesudah masuk);
   - lewat batas 9 jam: PULANG nonaktif (*Lewat batas*); pegawai dengan izin di luar area, dan petugas Keamanan Wilayah yang masuk malam, tetap bisa pulang sampai 16 jam;
   - portal Hari ini: pegawai yang lewat 9 jam tanpa pulang berstatus *Hadir, tanpa absen pulang*;
   - sesudah PULANG: kedua tombol nonaktif, "Absen hari ini selesai";
   - HP atasan: bawahan yang sudah masuk tidak bisa dimasukkan lagi;
   - matikan data seluler, pindah ke aplikasi lain lalu kembali: layar status tetap tampil dengan catatan "Status belum bisa diperbarui"; nyalakan data lalu tekan **Perbarui status**.
5. Beri tahu pegawai: MASUK dan PULANG masing-masing hanya sekali sehari, dan PULANG paling lambat 9 jam sesudah MASUK (Keamanan Shift 3 dikecualikan). Salah tekan PULANG terlalu cepat dikoreksi atasan langsung di portal. Lupa absen masuk: minta atasan mencatat jam masuk dulu, lalu absen pulang dari HP.

Urutan Edge → `portal-api` → Pages dianjurkan. Bila Pages lebih dulu, halaman baru tetap berjalan seperti sebelumnya (tanpa `allowed` dari server, tombol kembali memakai konfirmasi lama).

### Shift perkiraan dari jam pulang (cabang `claude/absensi-shift-perkiraan`)

Tanpa migrasi dan tanpa mengubah data. Hanya portal (Hari ini, Absen saya, rincian rekap, dan ekspor) yang berubah; HP tidak berubah.

1. `portal-api`: snapshot dasar `47807440a327707dfa6a60ec3b3f614576cf759a3030fcb3dae408aabb9166db` (master `62f811e`) → `0b9d8bdad51e9787d949617f175a4de2fafdb751db967817249739e98ee2750b`. Simpan dulu salinan versi aktif. Bila SHA-256 versi aktif berbeda, jalankan `node scripts/build-attendance-deploy.mjs <aktif.ts> <sha256>` dan deploy hasilnya.
2. Edge `attendance-form` → `0db5f339a19f47e2760552003dcab22053548082a0d3605e6e2bed1d23887dc5` **boleh ditunda**. Berkasnya berubah karena ikut membundel `attendance-schedule.mjs`, tetapi perilaku HP sama dengan `7994d5ae…`: bukti MASUK dan riwayat HP tetap hanya menilai pegawai berjadwal tetap.
3. Merge PR: bundel `/app/` `portal-db74b2bf9d3a.js` + `portal-17362bdcfe12.css`. Bila Pages lebih dulu dari `portal-api`, portal hanya belum menampilkan keterangan shift perkiraan.
4. Uji di portal: buka rincian rekap petugas Kunjungan, Parkir, atau Shuttle yang sudah absen pulang; di kolom Masuk tampil *Perkiraan: …* dan keterangan terlambat, di kolom Pulang *Kurang … dari … jam* atau *Jam kerja cukup*. Ekspor Excel punya kolom baru *Shift perkiraan* dan *Kurang jam (menit)* (Rincian harian) serta *Hari kurang jam* dan *Menit kurang jam* (Ringkasan).

### PR #67 — kamera iPhone, Cuti dan Izin dari HP, notifikasi, ulang tahun

Belum dirilis. Urutan ini berlaku untuk seluruh isi PR dan menggantikan SHA serta versi cache di catatan PR sebelumnya. Rincian tiap bagian: [CUTI-HP-TERDAFTAR.md](CUTI-HP-TERDAFTAR.md), [NOTIFIKASI-HP.md](NOTIFIKASI-HP.md), [ULANG-TAHUN.md](ULANG-TAHUN.md).

0. Jalankan `supabase/checks/check-leave-approval-readiness.sql` (hanya membaca). Periksa jenjang/akun atasan yang belum siap sebelum pilot; pengajuan baru ditolak bila akun atasan belum aktif. Tidak ada pengalihan otomatis ke SDM.
1. Simpan salinan versi aktif `attendance-form`, `portal-api`, dan `leave-form`.
2. Migrasi, berurutan. Semuanya menambah tabel atau kolom baru; berhenti bila salah satu gagal.
   1. `20261221120000_attendance_permit_requests.sql`
   2. `20261222100000_leave_attendance_device.sql`
   3. `20261222110000_personal_notifications.sql`. Bila berkas ini sudah pernah dijalankan dari revisi sebelum pengaman notifikasi (22 Desember 2026), jangan diulang: jalankan enam fungsinya saja (`personal_notice` dan lima `notify_…`) dengan `CREATE OR REPLACE FUNCTION`.
3. Edge `attendance-form` → `a934f53fae6091b9b812b9130467095053ee1486a252af3aa3ef6e74a5022e25`.
4. `portal-api`: snapshot dasar `3a29811742ceb2695d2c528a213b2bd92bb82c05ee0468f02ca4422f05467e46` (master) → `de44d78f943de0b75e12cab5a635e9b1e427198da735fbc8805f6f34c1a6bbda`. Bila SHA-256 versi aktif berbeda, tambal versi aktif itu berurutan dengan `build-attendance-deploy.mjs`, `build-special-leave-deploy.mjs`, lalu `build-birthdays-deploy.mjs` (masing-masing `node scripts/<nama> <berkas.ts> <sha256>`), dan deploy hasilnya.
   - Edge `leave-form` (formulir lama `/cuti/`) → `19b653dc61bb99aad0f9ad417f873e7f138c3ec23fdb586dd3bb825d962ba78e`. Wajib diperbarui bersama dua paket lainnya.
5. Merge PR: cache `/absen/` `sph-absen-v1.12.0`, bundel `/app/` `portal-07dec06e1c41.js` + `portal-13fe0b31c8bb.css`. HP tidak perlu didaftarkan ulang.
6. Notifikasi ke layar HP memerlukan kunci VAPID dan jadwal, lihat NOTIFIKASI-HP.md. Tanpa langkah ini lonceng di aplikasi tetap berjalan.
7. Uji dengan HP pegawai dan HP atasan, satu Android dan satu iPhone:
   - absen MASUK di iPhone: **Nyalakan kamera**, foto, kirim;
   - ajukan izin dari HP pegawai; lonceng atasan di portal dan di HP bertambah, dan hilang sesudah diputuskan;
   - ajukan cuti pada tanggal izin menunggu/tercatat itu dari HP, portal, dan formulir lama: ditolak;
   - ajukan cuti untuk Januari tahun berikutnya dari HP dan setujui sampai tahap akhir: tetap tampil di riwayat HP dengan tombol pembatalan;
   - uji atasan tahap kedua tanpa akun aktif, pembatalan cuti menunggu serta pembatalan cuti disetujui; saldo dipulihkan sesuai status;
   - tutup aplikasi, buka lagi: angka lonceng mengikuti pemberitahuan terbaru.

Urutan migrasi → Edge → `portal-api` → Pages dianjurkan. Bila Pages lebih dulu, absen tetap berjalan; hanya menu Cuti, Izin, dan Notifikasi yang belum dapat dimuat.

Rollback: kembalikan ketiga Edge dan Pages ke versi sebelumnya. Tabel baru dan pengajuan yang sudah masuk dibiarkan.

## Riwayat pemasangan awal Tahap 1 (November 2026)

Urutan mengikuti kebiasaan proyek: migrasi → Edge Function → aset Pages → pemeriksaan produksi. Pengaman rilis membuat urutan Pages dan server aman bila tertukar: menu Absensi baru tampil setelah `portal-api` menjawab `attendance/overview`.

0. **Pra-cek** di SQL Editor: `supabase/checks/check-attendance-readiness.sql` (hanya membaca, satu tabel hasil). Semua prasyarat harus OK, terutama kolom `leave_request_days.leave_type` dari migrasi Cuti khusus; tanpa kolom itu rekap Absensi gagal. Periksa juga data unit pilot (penempatan utama tunggal, atasan, nomor HP, akun atasan). Di Google Cloud, status OAuth consent screen untuk Drive portal harus *In production*: bila masih *Testing*, refresh token kedaluwarsa 7 hari dan absen gagal karena selfie tidak bisa diunggah.
1. **Migrasi** di SQL Editor: `20261105120000_attendance_module.sql`. Aditif, satu transaksi; membuat 10 tabel, izin, dan role Pengelola Absensi / Koordinator HP Absen (Super Admin otomatis mendapat izin).
2. **Edge Function `attendance-form`** (baru): deploy `supabase/deploy/attendance-form/index.ts` (SHA-256 `5624a7c01db4c6722ff4a5d2c951568022a69f7dff3c7d0481d3fc9698774472`) dengan `verify_jwt=false`, seperti fungsi tanpa login lainnya. Secret Drive dan `SUPABASE_DB_URL` yang sudah ada terbaca otomatis.
3. **Edge Function `portal-api`**: unduh dulu versi yang aktif, simpan salinannya sebagai titik kembali, lalu hitung SHA-256-nya.
   - Bila sama dengan snapshot dasar `e580bd6e8747399aa7fe870812da08cb872ab7f7fb9d50b77ec418b82288aa8b` (isi `supabase/deploy/portal-api/index.ts` di master `187455b`), deploy `supabase/deploy/portal-api/index.ts` dari cabang ini (SHA-256 `d3c7448447f92bafc0e93b107c93d9d657166e947fefde32f8755876a50f98b1`).
   - Bila berbeda, jalankan `node scripts/build-attendance-deploy.mjs <berkas-aktif.ts> <sha256>` dan deploy hasilnya. Skrip menolak sendiri bila hash tidak cocok atau snapshot sudah memuat Absensi.
   - PR lain yang menambal `portal-api` (misalnya PR #20) harus dibangun ulang di atas snapshot yang tayang setelah langkah ini; jangan deploy berkas `portal-api` dari cabang lain apa adanya.
4. **Merge** PR ke `master`: Pages menayangkan menu Absensi di `/app/`, halaman `/absen/`, dan gateway `/api/attendance-form/*` (memakai `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `PORTAL_ORIGIN` yang sudah ada). Bundel `/app/`: `portal-5ac191fc4de9.js` + `portal-ec6c0b3c086c.css`.
5. **Uji asap** sekitar 15 menit sebagai Super Admin:
   - muat ulang `/app/`; menu Absensi muncul;
   - karena `portal-api` berganti, buka Cuti, Kunjungan, Merchandise, dan Pengadaan;
   - Titik Absen: tambah titik kantor; HP Absen: daftarkan satu HP bersama untuk uji;
   - dari HP uji: absen MASUK di dalam titik, lalu di luar titik; cek Hari ini; di Perlu dicek buka selfie (tercatat di Riwayat Aktivitas); coba ekspor;
   - folder Drive SPH-Portal-Absensi terbentuk; log Edge `attendance-form` tanpa galat.
6. **Persiapan**: beri role Pengelola Absensi dan Koordinator HP Absen (dengan unit) di Role & Izin → Titik Absen: tambahkan titik kantor/pos (tempel koordinat dari Google Maps, atau klik peta) → HP Absen: daftarkan HP pilot, misalnya lewat sesi pendaftaran.
7. **Pilot** satu unit selama ±2 minggu: mesin sidik jari/wajah dan aplikasi lama tetap dipakai berdampingan. Bandingkan rekap portal dengan sistem lama, periksa antrean Perlu dicek, lalu putuskan perpindahan unit berikutnya.
8. *(Opsional)* jadwal harian penghapusan selfie: `supabase/setup/schedule-attendance-retention.sql` (isi `<PROJECT_REF>` dan `<SECRET_KEY>` dulu). Belum diuji di Supabase sungguhan; periksa "Terakhir berjalan" di Titik Absen keesokan harinya.

## Rollback

Kembalikan per pembaruan, mulai dari yang terakhir dirilis. Untuk pasangan efektif, pertahankan migrasi dan catatan asli. Setelah PULANG pengganti tersimpan, beberapa catatan historis dapat menunjuk MASUK yang sama sehingga indeks unik lama tidak bisa dipasang kembali.

| Pembaruan | Edge `attendance-form` | `portal-api` | Pages |
|---|---|---|---|
| PR #55 | Sama | Jika paket kompatibilitas diterbitkan, pulihkan snapshot aktif yang disimpan sebelum langkah itu | Sama |
| Urutan MASUK/PULANG dan batas 9 jam | salinan versi aktif sebelum deploy (`527a1fe1…` bila PR #52 sudah dideploy) | salinan versi aktif sebelum deploy (`669fa294…` bila itu yang aktif) | revert PR urutan |
| PR #48 | `9c3db4bc…` | salinan versi aktif sebelum deploy (`62c82e42…` bila itu yang aktif) | revert PR #48 |
| PR #47 | `7ee11ac2…` | salinan versi aktif sebelum deploy (`d09d5a36…` bila itu yang aktif) | revert PR #47, sesudah PR #48 di-revert |
| PR #46 | `5624a7c0…` | salinan versi aktif sebelum deploy (`94eaa33e…` bila itu yang aktif) | revert PR #46, sesudah PR #47 di-revert |

- **Pages** cepat: Cloudflare → Workers & Pages → sph-portal → Deployments → deployment produksi terakhir sebelum merge → *Rollback to this deployment* (sementara; deploy berikutnya dari master menimpanya). Permanen: tombol *Revert* di PR, lalu merge PR revert itu.
- **Menghentikan absen dari HP sementara** tanpa menyentuh modul lain: hapus Edge `attendance-form`. HP menampilkan pesan gagal saat dibuka, sedangkan data tetap bisa dibaca di portal. Deploy ulang berkas yang sama untuk menyalakannya lagi.
- **Jadwal retensi** (bila dipasang): `SELECT cron.unschedule('attendance-selfie-retention');`
- **PR #48**: tidak ada data yang perlu dibatalkan. HP bersama yang sudah didaftarkan ulang sebagai HP pribadi tetap HP pribadi; pendaftaran bersamanya yang lama tetap nonaktif, jadi bila HP bersama ingin dipakai lagi, daftarkan HP baru. HP bersama yang tidak didaftarkan ulang langsung bisa dipakai lagi.
- **Titik kembali sebelum Absensi** (master `187455b`, `portal-api` `e580bd6e…`, 10 November) kini hanya catatan sejarah. Jangan dipakai lagi: mengembalikan Pages atau `portal-api` ke versi itu ikut mencabut semua pembaruan sesudahnya, antara lain E-Arsip Humas, pembaruan Kunjungan, Merchandise, dan Barang Titipan UMKM.

**Sesudah rollback:**
- Periksa versi tayang lewat daftar Deployments Cloudflare atau nama bundel di sumber halaman `/app/`. Jangan mengandalkan `portal-static/manifest.json`: `/portal-static/*` di-cache 1 tahun, jadi manifest bisa menampilkan versi lama.
- Bila absen dari HP dihentikan, beri tahu pegawai untuk kembali ke mesin/aplikasi lama.
- Data absen tetap di tabel. Selfie tetap di folder Drive SPH-Portal-Absensi dan tidak lagi terhapus otomatis bila Edge `attendance-form` dihapus; putuskan apakah disimpan untuk dipakai lagi atau folder dihapus manual.

**Memasang lagi sesudah revert**: revert commit revert-nya (seperti pemasangan ulang 10 November), bangun ulang frontend bila master sudah bergerak (`node scripts/build-cloud-deploy.mjs --frontend-only`), lalu ulangi langkah rilis. Jangan merge ulang cabang lama, karena Git menganggapnya sudah masuk.

## Pemberitahuan privasi (draf untuk pegawai)

> Absen di portal mencatat nama, jam, lokasi HP saat Anda menekan tombol absen, dan selfie. Lokasi tidak dilacak di luar saat absen. Selfie dipakai untuk memastikan absen dilakukan oleh orang yang benar, hanya dapat dilihat atasan dan pengelola absensi (setiap kali dibuka tercatat), dan dihapus otomatis setelah 90 hari, kecuali satu foto acuan per pegawai yang disimpan selama Anda aktif bekerja. Catatan jam absen disimpan sebagai rekap kepegawaian. Pertanyaan atau koreksi data dapat disampaikan kepada SDM.

Teks ini perlu disahkan pemilik/SDM sebelum pilot dan dapat dipasang di halaman privasi.

## Pilot jadwal Sekretariat

Tab **Jadwal Kerja** menampilkan shift per tanggal sesuai cakupan akun. Jadwal berlaku sejak migrasi dipasang dan mengikuti penempatan utama pegawai aktif pada tanggal yang dipilih, termasuk THL. Senin–Jumat memakai `10000` (08.00–16.00 WITA), Sabtu memakai `10001` (08.00–13.00 WITA), dan keduanya mulai terlambat pukul 08.16 WITA. Minggu berstatus **Libur mingguan**. Hari libur nasional dan hari raya Hindu Bali berstatus **Hari libur** beserta namanya. Cuti bersama tetap hari kerja.

Pegawai yang posisinya punya acuan shift (lihat bagian berikut) tidak ikut jadwal tetap unitnya, termasuk kalender liburnya. Menurut SDM, mereka tetap masuk pada hari raya Bali.

Migrasi `20261125132221_attendance_fixed_schedules.sql` memuat:
- master 41 shift yang dikonfirmasi SDM 26 Nov 2026, dengan mulai terlambat = jam masuk + 16 menit untuk semua shift;
- libur nasional dari SKB 2026–2027 (bagian A, tanpa cuti bersama);
- hari raya Hindu Bali 2026–2027 dari daftar Ditjen Bimas Hindu Kemenag yang berlabel Libur Fakultatif, tanpa Deepavali: Siwaratri, Penampahan Galungan, Galungan, Umanis Galungan, Penampahan Kuningan, Kuningan, Tawur Agung Kesanga (2027), Ngembak Geni, Saraswati, dan Pagerwesi.

Kalender hanya bisa diubah lewat SQL. Tahun di luar kalender tersebut menampilkan status **Kalender libur belum tersedia** pada hari dengan pola kerja. Kalender 2028 perlu ditambahkan sebelum akhir 2027, setelah SKB dan daftar Bimas Hindu 2028 terbit. Rekap masih memakai catatan absen, koreksi, keterangan, dan cuti yang disetujui. Bukti absen masuk pertama dan riwayat di HP pribadi menampilkan ketepatan jam yang tercatat. Di portal, tab **Hari ini**, **Absen saya**, rincian rekap, dan ekspor harian memakai jam masuk setelah koreksi. Untuk Sekretariat, 08.15 WITA masih dalam toleransi. Mulai 08.16, durasi terlambat dihitung sejak jam masuk 08.00. Penilaian hanya berlaku jika jadwal kerja pegawai pada tanggal itu sudah pasti. Keterangannya ditulis seperti **Terlambat 16 menit dari jam masuk 08.00 WITA**; 60 menit atau lebih ditulis dalam jam dan menit, misalnya **Terlambat 1 jam 5 menit**. Lembar **Ringkasan** di ekspor punya kolom terpisah **Hari terlambat** dan **Menit terlambat** (total menit sejak jam masuk), dihitung dari keterangan per hari di lembar **Rincian harian**. Kolom **Penilaian jam masuk** menunjukkan berapa hari masuk yang bisa dinilai. Jika ada jam masuk tetapi seluruhnya belum bisa dinilai, kolom ini menampilkan **Belum dapat dinilai** dan kedua total terlambat dikosongkan. Untuk periode campuran, total mencakup hari yang bisa dinilai saja. Periode tanpa jam masuk ditandai **Tidak ada jam masuk**.

Keputusan pemilik (27 November 2026, malam): absen untuk orang lain hanya oleh atasan langsungnya, dari HP pribadi atasan itu, untuk mencegah titip absen. HP bersama tidak dipakai lagi, dan tanda HP pribadi ramai dihapus. Rinciannya ada di **Cara kerja singkat** nomor 1.

Keputusan pemilik (27 November 2026): keterangan telat tetap muncul apa pun keadaannya, termasuk bila pada hari itu ada keterangan Izin/Sakit/Dinas luar, izin absen di luar area kantor, atau cuti yang disetujui. Riwayat di HP pribadi tidak mengikuti koreksi atasan.

## Acuan shift per posisi

Di **Absensi → Acuan Shift**, pilih posisi untuk melihat kode, jam masuk dan pulang, serta jam mulai terlambat dalam WITA.

| Posisi | Kode acuan |
|---|---|
| Staf Pelayanan Internal Sekretariat (`BPB_S_P056`) | `50001` (07.00–15.00 WITA), `50002` (10.00–18.00 WITA) |
| Koordinator dan staf Pelayanan Shuttle | `20001`–`20004` |
| Koordinator dan staf Pelayanan Parkir | `21001`–`21003` |
| Koordinator dan staf Informasi & Penjualan Tiket, Administrasi Layanan Kunjungan, serta Review & Keluhan Pelanggan | `22001`–`22004` |
| Koordinator dan staf Keamanan Wilayah I–IV | `30001`–`30003`, `70000`–`70003`, `71000`, `71002`, `71003`, `72001`, `73000` |
| Koordinator dan THL Bankamda | `40001`–`40002` |
| Koordinator, staf, dan THL Kebersihan Lingkungan | `60001`–`60002` |
| Koordinator Kebersihan Parahyangan | `61001`–`61002` |
| Koordinator, staf, dan THL Pertamanan | `62001`–`62002` |
| Koordinator, staf, dan THL Kebersihan Bangunan | Gedung A `63001`–`63002`, B `63003`–`63004`, C `63005`–`63006` |

Acuan melekat ke kode posisi. Pegawai melihat pilihan untuk posisi utamanya, atasan dapat melihat posisi timnya, dan pengelola melihat posisi sesuai cakupan akses. Penugasan gedung, shift penuh atau setengah, serta hari kerja dan libur pegawai memerlukan jadwal harian. Rekap tetap mencatat jam absen aktual.

Untuk Keamanan, daftar berlaku sebagai acuan bidang. Pembagian shift per wilayah atau regu mengikuti penugasan. Kode `71001` memang tidak dipakai.

Kepala Urusan Pengadaan & Pelayanan Internal (`BPB_S_P011`) dan Koordinator Pelayanan Internal (`BPB_S_P025`) mengikuti jadwal reguler Sekretariat beserta kalender liburnya. Acuan untuk posisi lain, misalnya Pengolahan Sampah, menyusul dari SDM.

### Shift perkiraan dari jam pulang

Keputusan pemilik 2 Desember 2026. Penugasan harian belum ada, jadi untuk pegawai yang posisi utamanya punya acuan shift, portal memperkirakan shift dari jam absen. Yang terpenting pegawai bekerja sepanjang shiftnya (8 jam untuk shift penuh).

- **Shift dipilih dari jam pulang** yang berlaku (sesudah koreksi atasan): acuan posisi yang jam selesainya paling dekat dengan jam pulang. Bila seri, jam mulai paling dekat dengan jam masuk; lalu shift yang lebih panjang; lalu kode terkecil. Shift malam selesai esok hari.
- **Terlambat** bila jam masuk sama dengan atau sesudah jam mulai terlambat shift perkiraan (menit ke-16), dihitung sejak jam mulai shift.
- **Kurang jam** = panjang shift perkiraan − lama kerja (jam pulang − jam masuk). Targetnya panjang shift itu sendiri: 8 jam untuk shift penuh, 5 jam untuk half-shift, dan panjang masing-masing untuk shift Keamanan yang lain (misalnya `30002` 7 jam, `30003` 9 jam).
- Tanpa jam pulang, shift tidak diperkirakan dan tidak ada keterangan. Begitu atasan mencatat jam pulang, keterangan muncul.
- Akibat yang diterima pemilik: pegawai yang terlambat lalu pulang lebih lambat terbaca sebagai shift berikutnya. Contoh Kunjungan masuk 09.30: pulang 15.00 → *Ops. Kunjungan Shift 1*, terlambat 2 jam 30 menit dan kurang 2 jam 30 menit; pulang 18.00 → *Ops. Kunjungan Shift 2*, tanpa keterangan.
- Pegawai berjadwal tetap (Sekretariat) tidak berubah: tetap dinilai dari jam masuk 08.00, tanpa kurang jam.
- Keterangan hanya di portal (Hari ini, Absen saya, rincian rekap, ekspor). Bukti MASUK dan riwayat di HP tidak menampilkannya, karena jam pulang belum ada saat absen masuk.

## Penyimpangan dari PRD / belum di tahap 1

- **Absen untuk orang lain** (keputusan pemilik 27 November 2026) menggantikan bagian PRD tentang HP bersama dan menumpang di HP teman: ATR-AB-07 (satu HP untuk banyak pegawai), ATR-AB-09 (pencarian nama di luar unit), UJI-AB-03 (absen di HP pribadi teman), UJI-AB-17 dan tanda HP pribadi ramai di ATR-TD. Rincian akses lewat HP pribadi ada di **Cara kerja singkat**.
- **Urutan MASUK/PULANG** (keputusan pemilik 1 Desember 2026) menggantikan bagian PRD yang membolehkan absen di luar urutan dengan konfirmasi: tombol yang tidak sesuai urutan tidak lagi "meminta konfirmasi" (bagian Absen harian), dan ATR-AB-03 kalimat "absen pulang tanpa sesi terbuka tercatat *tanpa absen masuk*" kini menjadi penolakan. Batas pulang 9 jam (kecuali izin di luar area dan Keamanan Shift 3) adalah aturan baru yang tidak ada di PRD. Rincian ada di **Cara kerja singkat** nomor 7.
- **Foto acuan** dipilih dari selfie absen (bukan unggah pas foto). Unggahan pas foto bisa ditambahkan bila diperlukan.
- **Keterangan** Izin/Sakit/Dinas luar belum bisa diberi lampiran (surat dokter dan sebagainya).
- **Antrean offline** belum ada: tanpa sinyal, absen ditolak dan HP meminta mencoba lagi (kiriman ulang aman, tidak tercatat dua kali).
- **Notifikasi ke atasan** untuk absen bertanda belum ada; atasan membuka tab Perlu dicek.
- **Roster shift bergilir dan perhitungan Alpa**, serta **ekspor data aplikasi lama** menyusul pada tahap berikutnya.
- Selfie dibaca portal di dalam transaksi baca permintaan (tanpa kunci global), sama seperti unduhan berkas portal lainnya.

## Keputusan yang masih terbuka

Mengikuti PRD: apakah koordinator boleh mendaftarkan HP di lapangan tanpa SDM; apakah data sistem lama dipakai untuk upah THL/tunjangan; pemegang role Pengelola Absensi; unit pilot; masa simpan selfie (usulan 90 hari); titik offline/per unit; toleransi dan format impor jam kerja; nama aplikasi lama dan cara ekspornya.
