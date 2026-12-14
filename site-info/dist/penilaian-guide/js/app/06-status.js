/* =========================================================
   Statistik, status jaringan & penyimpanan, tutorial
   Berkas 7 dari 8 — lapisan UI Penilaian Guide Besakih

   TUGAS    : Angka ringkas di beranda, status server/jaringan, koreksi jam
              perangkat, tutorial.
   LARANGAN : —

   Seluruh berkas di js/app/ berbagi satu objek window.App dan dimuat
   berurutan oleh index.html. State yang berubah hanya hidup di App.state;
   fungsi lintas berkas dipanggil lewat App.nama().
   ========================================================= */
(function () {
  'use strict';

  const App = window.App;
  const { $, esc } = App;

  App.refreshStats = async function refreshStats() {
    const c = await DB.counts();
    $('#statTotal').textContent = c.today;
    $('#statPending').textContent = c.pending;
    $('#statSynced').textContent = c.synced;
    $('#drawerSync').textContent = `Menunggu sync: ${c.pending}`;
    $('#syncHint').textContent = c.pending ? `${c.pending} data menunggu dikirim` : 'Semua data sudah terkirim';
    $('#btnSyncNow').toggleAttribute('disabled', c.pending === 0);
    // Review negatif & komplain tidak masuk "Penilaian Hari Ini" (bukan pengantaran).
    const lap = $('#laporanHariIni');
    if (lap) {
      lap.hidden = !c.laporanToday;
      lap.textContent = c.laporanToday ? `Review negatif & komplain dicatat hari ini: ${c.laporanToday}` : '';
    }

    // Entri yang ditahan tidak masuk hitungan "Menunggu Sync" — kalau tidak
    // diberi tempat sendiri di layar utama, staff tidak akan pernah tahu ada
    // penilaian yang berhenti dikirim.
    App.tampilkanSelisihJam();

    const el = $('#homeDitahan');
    if (el) {
      el.hidden = !c.buntu;
      if (c.buntu) {
        el.innerHTML =
          `<strong>🚫 ${c.buntu} penilaian ditahan</strong>` +
          `<p>Ditolak server berkali-kali, jadi pengiriman otomatis dihentikan. Datanya aman. ` +
          `Buka <em>Riwayat</em> untuk melihat alasannya dan mengirim ulang.</p>`;
      }
    }
  }

  /**
   * Jam perangkat yang meleset membuat penilaian jatuh pada TANGGAL yang salah
   * di rekap — dan tidak terlihat dari perangkat itu sendiri, karena seluruh
   * tampilan aplikasi memakai jam yang sama melesetnya. Selisihnya dipelajari
   * dari balasan server (lihat catatWaktuServer di sync.js).
   */
  App.tampilkanSelisihJam = function tampilkanSelisihJam() {
    const ms = DB.selisihJam();
    const parah = DB.jamMencurigakan();
    const menit = Math.round(Math.abs(ms) / 60000);
    const arah = ms > 0 ? 'ketinggalan' : 'kecepatan';
    const teks = menit >= 60
      ? `${Math.floor(menit / 60)} jam ${menit % 60} menit`
      : `${menit} menit`;

    const beranda = $('#jamNotice');
    if (beranda) {
      beranda.hidden = !parah;
      if (parah) {
        beranda.innerHTML =
          `<strong>🕐 Jam perangkat ini meleset ${esc(teks)}</strong>` +
          `<p>Jamnya ${arah} dibanding jam server. Penilaian tetap dicatat pada waktu yang benar ` +
          `(aplikasi mengoreksinya sendiri), tapi sebaiknya jam HP dibetulkan lewat ` +
          `Pengaturan HP → Tanggal &amp; waktu → otomatis.</p>`;
      }
    }

    const kotak = $('#jamStatus');
    if (kotak) {
      kotak.hidden = !ms;
      if (ms) {
        kotak.innerHTML = parah
          ? `<strong>🕐 Jam perangkat meleset ${esc(teks)}</strong>` +
            `<p>Cap waktu penilaian sudah dikoreksi otomatis sebesar selisih itu. Betulkan jam HP ` +
            `supaya koreksi ini tidak lagi diperlukan.</p>`
          : `<strong>🕐 Jam perangkat selaras</strong>` +
            `<p>Selisih dengan jam server ${esc(teks)} — masih dalam batas wajar.</p>`;
      }
    }
  }

  App.setNet = function setNet(state, detail) {
    const badge = $('#netBadge');
    const label = badge.querySelector('.netlabel');
    badge.classList.remove('offline', 'syncing');
    if (state === 'syncing') { badge.classList.add('syncing'); label.textContent = 'Mengirim…'; return; }
    if (!Sync.isOnline()) { badge.classList.add('offline'); label.textContent = 'Offline'; return; }
    label.textContent = 'Online';
  }

  /** Daftar tautan pos tersimpan di layar Pengaturan. */
  App.renderTautan = function renderTautan() {
    const box = $('#tautanList');
    if (!box) return;
    if (!App.state.tautan.length) {
      box.innerHTML = `<div class="empty">Belum ada tautan pos di HP ini.</div>`;
      return;
    }
    box.innerHTML = App.state.tautan.map(l => `
      <div class="card${l.dicabut ? ' ditahan' : ''}">
        <span class="cstat">${l.dicabut ? '⚠️' : '🔗'}</span>
        <span class="cbody linkpos">
          <span class="cname">${esc(l.label)}</span>
          <small>${l.dicabut ? 'Tautan sudah diganti atau dicabut — buka tautan baru dari pengelola'
                             : 'Aktif · disimpan ' + esc(App.fmtTime(l.disimpan))}</small>
          <button type="button" class="chip" data-hapus-tautan="${l.pos}">Hapus dari HP ini</button>
        </span>
      </div>`).join('');
  }

  /**
   * Spanduk Beranda bila ada entri yang menunggu server portal diperbarui: penilaian 2.3
   * (server belum menyimpan Etika) dan/atau review negatif & komplain (server belum
   * menerimanya). Datanya aman di HP dan tidak dihitung ditolak; terkirim sendiri setelah
   * portal siap. Menerima angka (penilaian saja, cara lama) atau {ditunda, laporan}.
   */
  App.tampilkanMenungguServer = function tampilkanMenungguServer(tunggu) {
    const el = $('#serverNotice');
    if (!el) return;
    const t = typeof tunggu === 'object' && tunggu ? tunggu : { ditunda: Number(tunggu) || 0, laporan: 0 };
    const nilai = Number(t.ditunda) || 0, laporan = Number(t.laporan) || 0;
    el.hidden = !(nilai || laporan);
    let isi = '';
    if (nilai) {
      isi += `<strong>⏳ ${esc(nilai)} penilaian menunggu portal diperbarui</strong>` +
        `<p>Server portal belum menyimpan nilai Etika, jadi penilaian ini belum dikirim supaya Etika-nya tidak hilang. ` +
        `Datanya aman di HP dan terkirim sendiri setelah portal siap. Beri tahu Pengelola Kunjungan.</p>`;
    }
    if (laporan) {
      isi += `<strong>⏳ ${esc(laporan)} review negatif/komplain menunggu portal diperbarui</strong>` +
        `<p>Server portal belum menerima review negatif dan komplain. Catatannya aman di HP dan terkirim sendiri ` +
        `setelah portal siap. Beri tahu Pengelola Kunjungan.</p>`;
    }
    el.innerHTML = isi;
  }

  /** Spanduk Beranda bila tautan sebuah pos sudah tidak aktif (ATR-FL-07). */
  App.tampilkanTautanDicabut = function tampilkanTautanDicabut() {
    const el = $('#tautanNotice');
    if (!el) return;
    const dicabut = App.state.tautan.filter(l => l.dicabut);
    el.hidden = !dicabut.length;
    el.classList.toggle('bahaya', dicabut.length > 0);
    if (dicabut.length) {
      el.innerHTML = `<strong>🔗 Tautan pos sudah diganti atau dicabut</strong>` +
        `<p>${dicabut.map(l => esc(l.label)).join(' dan ')}: penilaian tetap tersimpan di HP dan ` +
        `menunggu. Buka tautan pos baru dari pengelola kunjungan; antrean langsung dikirim.</p>` +
        `<button type="button" class="chip retrybtn" data-nav="tautan">🔗 Buka tautan baru</button>`;
    }
  }

  App.refreshStorage = async function refreshStorage() {
    const info = await DB.storageInfo();
    const pct = Math.round(info.ratio * 100);
    const bar = $('.storagebar');
    bar.querySelector('i').style.width = pct + '%';
    bar.classList.toggle('full', info.ratio > 0.85);
    const mb = n => (n / 1048576).toFixed(2) + ' MB';
    $('#storageText').textContent = info.ratio > 0.85
      ? `⚠️ Penyimpanan hampir penuh (${mb(info.used)} / ${mb(info.quota)}) — segera sync!`
      : `Penyimpanan lokal: ${mb(info.used)} dari ${mb(info.quota)}`;

    // Keadaan cadangan dilaporkan, bukan didiamkan. Cadangan yang berhenti
    // diperbarui adalah kegagalan senyap paling berbahaya di aplikasi ini:
    // yang dipakai restoreIfEmpty() saat IndexedDB rusak justru cadangan itu.
    const st = DB.statusCadangan();
    const kotak = $('#backupStatus');
    if (kotak) {
      if (!st) {
        kotak.hidden = true;
      } else if (st.gagal) {
        kotak.hidden = false;
        kotak.className = 'notice';
        kotak.innerHTML = `<strong>⚠️ Cadangan lokal gagal disimpan</strong><p>${esc(st.pesan || '')}</p>`;
      } else if (st.sebagian) {
        kotak.hidden = false;
        kotak.className = 'notice';
        kotak.innerHTML = `<strong>ℹ️ Cadangan dipangkas</strong>` +
          `<p>${st.disimpan} dari ${st.total} penilaian tercadangkan. Yang belum terkirim ` +
          `(${st.belum}) selalu diutamakan; yang sudah terkirim dilewati karena salinannya ` +
          `sudah ada di server. Tekan <em>Hapus Data Terkirim</em> untuk melegakan ruang.</p>`;
      } else {
        kotak.hidden = true;
      }
    }
    $('#aboutStorage').textContent = DB.isEncryptionActive() ? 'IndexedDB (terenkripsi AES-256)' : 'IndexedDB';
  }

  // Cara penilaian "100 − potongan" (2.2.0): petugas mencatat fakta, portal menghitung nilainya.
  const TUT = [
    { i: '👋', t: 'Selamat Datang', b: 'Formulir ini untuk menilai guide di pos pemeriksaan Kawasan Besakih. Tidak perlu login — pos Anda sudah ditentukan tautan dari pengelola.' },
    { i: '📝', t: 'Langkah 1 — Pilih', b: 'Tekan “Penilaian Baru”. Pilih nama Anda sekali per shift, lalu pilih nama guide.' },
    { i: '✅', t: 'Langkah 2 — Catat yang terlihat', b: 'ID‑Card: Terpasang atau Tidak. Seragam: Sesuai atau Tidak Sesuai. Etika: 0 = standar; kurangi hanya untuk perilaku yang perlu ditegur (bukan seragam atau ID) — pakai tombol − / + atau pintasan angkanya. Etika tidak bisa plus; perilaku yang menonjol dicatat lewat apresiasi. Pelanggaran berat atau apresiasi: pilih jenisnya dan tulis catatan. Lalu tekan SIMPAN.' },
    { i: '👎', t: 'Langkah 3 — Keluhan wisatawan', b: 'Wisatawan mengeluhkan guide? Pakai menu Review Negatif bila soal pelayanan (kurang ramah, terburu-buru), atau Komplain bila dugaan pelanggaran serius (pungutan, memaksa, kasar). Tulis apa kata wisatawan. Nilai guide baru berubah setelah Pengelola Kunjungan menyetujuinya.' },
    { i: '📶', t: 'Langkah 4 — Tenang', b: 'Tanpa sinyal pun data tetap tersimpan. Saat sinyal ada, data terkirim sendiri (⏳ menjadi ✅).' },
  ];

  App.showTutorial = function showTutorial(force) {
    if (!force && localStorage.getItem('bpb.pg.tutorialDone')) return;
    App.state.tutIndex = 0; App.renderTut(); $('#tutorial').hidden = false;
  }

  App.renderTut = function renderTut() {
    const s = TUT[App.state.tutIndex];
    $('#tutIcon').textContent = s.i;
    $('#tutTitle').textContent = s.t;
    $('#tutBody').textContent = s.b;
    $('#tutDots').innerHTML = TUT.map((_, i) => `<i class="${i === App.state.tutIndex ? 'on' : ''}"></i>`).join('');
    $('#tutNext').textContent = App.state.tutIndex === TUT.length - 1 ? 'Mulai' : 'Lanjut';
  }

  App.endTutorial = function endTutorial() {
    localStorage.setItem('bpb.pg.tutorialDone', '1');
    $('#tutorial').hidden = true;
  }

  /* Diekspor supaya berkas lain bisa men-destructure-nya dari App. */
  Object.assign(App, { TUT });
})();
