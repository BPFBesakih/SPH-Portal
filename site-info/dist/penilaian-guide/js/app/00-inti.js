/* =========================================================
   Inti — namespace, state bersama, pembantu murni
   Berkas 1 dari 8 — lapisan UI Penilaian Guide Besakih

   TUGAS    : Membuat window.App, memegang satu-satunya salinan state yang
              berubah, dan menyediakan pembantu tanpa efek samping.
   LARANGAN : Tidak boleh memanggil DB/Sync maupun menyentuh state milik satu
              layar.

   Seluruh berkas di js/app/ berbagi satu objek window.App dan dimuat
   berurutan oleh index.html. State yang berubah hanya hidup di App.state;
   fungsi lintas berkas dipanggil lewat App.nama().
   ========================================================= */
(function () {
  'use strict';

  const App = (window.App = window.App || {});

  /**
   * Isian penilaian "100 − potongan + Etika" (sejak 2.3.0; 2.2 memakai teguran).
   * Besar potongan ditetapkan portal per bulan dan tidak ada di HP.
   *   idCard   : true = terpasang & terlihat, false = tidak (wajib dipilih)
   *   seragam  : 'lengkap' | 'kurang' | 'tidak' (wajib dipilih)
   *   etika    : 0 sampai batas aturan bulan berjalan (sejak 2.6.0 bisa −50), bawaan 0 (standar)
   *   berat    : kode pelanggaran berat atau '' — diverifikasi Pengelola
   *   apresiasi: kode apresiasi atau '' — diverifikasi Pengelola, tidak masuk nilai
   */
  function kritKosong() { return { idCard: null, seragam: null, etika: 0, berat: '', apresiasi: '' }; }

  /**
   * Satu-satunya salinan state yang berubah. Sengaja dikumpulkan di sini:
   * setelah app.js dipecah, dua berkas yang masing-masing memegang salinannya
   * sendiri akan berselisih diam-diam. Semua berkas membacanya lewat App.state.
   */
  App.state = {
    guides: [],
    current: 'home',
    // lanjutJeda = evaluationId penilaian sebelumnya yang sudah petugas
    // nyatakan "ini pengantaran berikutnya". Disimpan per formulir, dan hangus
    // begitu guide atau pos berganti — persetujuan untuk satu situasi tidak
    // boleh diam-diam berlaku untuk situasi lain.
    form: { pos: null, guide: null, crit: kritKosong(), catatan: '', lanjutJeda: null },
    // Formulir menu Review Negatif / Komplain (2.4.0). Satu draf untuk kedua menu: pindah menu
    // mempertahankan guide dan ketikan, jenis keluhan dipilih ulang dari daftar menu itu.
    laporan: null,
    // Tautan pos tersimpan di HP: [{token, pos, label, dicabut}]. Pos penilaian
    // selalu diambil dari sini, bukan dipilih bebas oleh petugas.
    tautan: [],
    riwayatBatas: 200,
    // Versi baru sudah siap, tapi halaman tidak dimuat ulang selagi formulir berisi.
    versiBaruSiap: false,
    historyFilter: 'all',
    /**
     * Penilaian yang sedang dibetulkan, atau null.
     * Salah pencet tidak bisa dihapus — tab Evaluations append-only dan satu pos
     * hanya boleh menilai satu kali sehari. Yang bisa dilakukan adalah mengirim
     * penilaian PENGGANTI yang menunjuk penilaian lama; server menandai yang
     * lama 'diganti' dan rekap memakai yang baru.
     */
    koreksi: null,
    guideKategoriFilter: '',
    // Baris daftar saran nama guide yang disorot panah atas/bawah; -1 = tidak ada.
    saranAktif: -1,
    tutIndex: 0,
    initialised: false,
  };

  // Dinaikkan bersama versi cache di sw.js. Keduanya harus bergerak
  // beriringan: kalau APP_VERSION mandek, laporan staff ("versi berapa yang
  // muncul di layar Tentang?") tidak bisa dipakai memastikan HP mana yang
  // sudah menerima pembaruan.
  const APP_VERSION = '2.6.0';

  const $ = s => document.querySelector(s);

  const $$ = s => Array.from(document.querySelectorAll(s));

  const TITLES = {
    home: 'Penilaian Guide',
    nilai: 'Penilaian Baru',
    review: 'Review Negatif',
    komplain: 'Komplain',
    guides: 'Daftar Guide',
    riwayat: 'Riwayat',
    pengaturan: 'Pengaturan',
    tentang: 'Tentang',
    tautan: 'Tautan Pos',
  };

  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0; const v = c === 'x' ? r : (r & 0x3 | 0x8); return v.toString(16);
      }));

  const fmtTime = iso => {
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const jamLokal = iso => {
    const d = new Date(iso);
    const p = n => String(n).padStart(2, '0');
    return isNaN(d) ? '' : `${p(d.getHours())}.${p(d.getMinutes())}`;
  };

  // Etika ditambahkan langsung ke nilai pengantaran. Sejak 2.5.0 (pemilik, 6 Desember 2026)
  // Etika hanya pengurangan. Penilaian yang tersimpan sebelumnya bisa memuat plus sampai +10
  // (ETIKA_BATAS) dan tetap ditampilkan apa adanya.
  //
  // Batas bawahnya mengikuti aturan bulan berjalan yang dikirim portal (etika.min pada konteks,
  // lihat App.etikaMin). ETIKA_MIN dipakai hanya bila portal belum mengirimkannya — jadi HP
  // tidak pernah menawarkan angka yang ditolak portal, berapa pun urutan rilisnya.
  const ETIKA_MIN = -10;

  // Batas mutlak kolom portal sejak 14 Desember 2026; angka dari portal tidak pernah dilewati.
  const ETIKA_MIN_BATAS = -50;

  const ETIKA_MAKS = 0;

  const ETIKA_BATAS = 10;

  // Penilaian cara lama (sebelum 2.2.0) masih bisa ada di HP: Uniform −1/+1/+2 dan
  // Etika −5…+5. Dibaca untuk riwayat dan dipetakan seperti di portal.
  const ETIKA_LAMA = 5;

  const UNIFORM_LABEL = { '-1': 'Tidak sesuai', '1': 'Sesuai', '2': 'Bagus' };

  // Dua pilihan sejak 2.6.0 (pemilik, 14 Desember 2026). Label dipakai berawalan kata
  // "Seragam" di riwayat dan CSV, jadi isinya hanya "Sesuai" / "Tidak sesuai".
  const SERAGAM_LABEL = { lengkap: 'Sesuai', kurang: 'Kurang lengkap', tidak: 'Tidak sesuai' };

  // Formulir 2.2 mencatat paling banyak 2 teguran. Penilaian seperti itu yang masih
  // ada di HP tetap dikirim apa adanya; portal menghitungnya Etika −1 per teguran.
  const TEGURAN_MAKS = 2;

  // Jam berlaku pilihan nama petugas: sekali per shift.
  const PETUGAS_JAM = 8;

  /**
   * Samakan nilai Uniform ke skala tiga tingkat.
   * Entri lama di perangkat menyimpannya sebagai boolean, dan 0 hanya ada di
   * data lama — keduanya dipetakan ke -1 "tidak sesuai", sama seperti server.
   */
  const nilaiUniform = v => {
    if (v === true) return 1;
    if (v === false) return -1;
    const n = Number(v);
    if (!isFinite(n) || n === 0) return -1;
    return Math.max(-1, Math.min(2, Math.round(n)));
  };

  const labelUniform = v => UNIFORM_LABEL[String(nilaiUniform(v))];

  /** true bila isian memakai seragam tiga pilihan (2.2.0+). */
  const caraBaru = c => !!c && typeof c.seragam === 'string';

  /** true bila isian berasal dari formulir 2.2 (teguran, belum Etika). */
  const caraTeguran = c => caraBaru(c) && typeof c.etika !== 'number';

  /** Batasi angka Etika ke rentang data tersimpan (±maks); selain angka dianggap 0. */
  const batasEtika = (v, maks = ETIKA_BATAS) => Math.min(maks, Math.max(-maks, Math.round(Number(v) || 0)));

  /** Etika untuk isian dan kiriman baru: nol ke bawah; plus menjadi 0. */
  const etikaKiriman = (v, maks = ETIKA_BATAS) => Math.min(ETIKA_MAKS, batasEtika(v, maks));

  /**
   * Etika satu penilaian, sama dengan portal: formulir 2.3 apa adanya, formulir 2.2
   * −1 per teguran, cara lama apa adanya (−5…+5).
   */
  const etikaDari = c => {
    c = c || {};
    if (caraTeguran(c)) return Array.isArray(c.teguran) ? -c.teguran.length || 0 : 0;
    return batasEtika(c.etika, caraBaru(c) ? ETIKA_BATAS : ETIKA_LAMA);
  };

  /** Tampilkan nilai Etika dengan tanda: −3, 0, +2. */
  const tandaEtika = v => { const n = Number(v) || 0; return n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0'; };

  /**
   * Temuan satu penilaian, untuk cara baru dan lama sekaligus — sama dengan portal:
   * cara lama ID 0 = tanpa ID, Uniform −1 = tidak berseragam ("Bagus" tidak dihitung).
   * Etika ikut dilaporkan karena masuk nilai: 100 − potongan + Etika.
   */
  const temuanDari = c => {
    c = c || {};
    if (caraBaru(c)) {
      return { tanpaId: c.idCard ? 0 : 1, kurang: c.seragam === 'kurang' ? 1 : 0, tidak: c.seragam === 'tidak' ? 1 : 0, etika: etikaDari(c) };
    }
    const u = nilaiUniform(c.uniform);
    return { tanpaId: c.idCard ? 0 : 1, kurang: 0, tidak: u === -1 ? 1 : 0, etika: etikaDari(c) };
  };

  /** Ringkasan singkat isian untuk pesan dan riwayat, mis. "ID Tidak, Seragam Lengkap, Etika −2". */
  const ringkasKriteria = c => {
    c = c || {};
    if (!caraBaru(c)) return `Uniform ${labelUniform(c.uniform)}, ID ${c.idCard ? 'Ya' : 'Tidak'}, Etika ${tandaEtika(etikaDari(c))}`;
    const n = Array.isArray(c.teguran) ? c.teguran.length : 0;
    const perilaku = caraTeguran(c) ? (n ? `, ${n} teguran` : '') : `, Etika ${tandaEtika(etikaDari(c))}`;
    return `ID ${c.idCard ? 'Terpasang' : 'Tidak'}, Seragam ${SERAGAM_LABEL[c.seragam] || '—'}` +
      perilaku + (c.berat ? ', pelanggaran berat dilaporkan' : '') + (c.apresiasi ? ', apresiasi' : '');
  };

  /** Tautan aktif untuk pos tertentu, atau null. */
  App.tautanPos = function tautanPos(pos) {
    return App.state.tautan.find(l => l.pos === Number(pos) && !l.dicabut) || null;
  };

  /** Label pos dari tautan (mis. "Pos 1 — Pintu Masuk"). */
  App.labelPos = function labelPos(pos) {
    const l = App.state.tautan.find(x => x.pos === Number(pos));
    return l ? l.label : `Pos ${pos}`;
  };

  App.toast = function toast(msg, type = '', icon = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    // Disusun sebagai teks, bukan HTML. Pesannya kerap memuat ketikan staff
    // (mis. nama guide yang ambigu) dan alasan penolakan dari server — keduanya
    // tidak boleh ikut dieksekusi sebagai markup.
    if (icon) {
      const ik = document.createElement('span');
      ik.className = 'ticon';
      ik.textContent = icon;
      el.appendChild(ik);
    }
    const teks = document.createElement('span');
    teks.textContent = msg;
    el.appendChild(teks);
    $('#toastWrap').appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 250); }, 3200);
  }

  App.haptic = function haptic(pattern = 30) {
    if (Sync.Settings.get().haptic && navigator.vibrate) { try { navigator.vibrate(pattern); } catch {} }
  }

  App.download = function download(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* Diekspor supaya berkas lain bisa men-destructure-nya dari App. */
  Object.assign(App, { APP_VERSION, $, $$, TITLES, uuid, fmtTime, esc, jamLokal,
                       ETIKA_MIN, ETIKA_MIN_BATAS, ETIKA_MAKS, ETIKA_BATAS, ETIKA_LAMA, UNIFORM_LABEL, SERAGAM_LABEL, TEGURAN_MAKS, PETUGAS_JAM,
                       nilaiUniform, labelUniform, caraBaru, caraTeguran, batasEtika, etikaKiriman, etikaDari, tandaEtika,
                       temuanDari, ringkasKriteria, kritKosong });
})();
