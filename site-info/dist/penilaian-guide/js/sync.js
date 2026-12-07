/* =========================================================
   sync.js — Sinkronisasi offline → SPH-Portal
   1. Deteksi jaringan  2. Antrean per pos  3. Coba ulang dengan jeda bertambah
   4. Append-only (tanpa konflik)

   Satu-satunya tujuan kirim: POST /api/guide-form/{context,submit} di origin
   yang sama. Pos penilaian ditentukan TAUTAN POS (token di fragmen URL), bukan
   pilihan petugas. Satu HP boleh menyimpan tautan Pos 1 dan Pos 3 sekaligus;
   setiap penilaian dikirim dengan token pos-nya sendiri.
   ========================================================= */
(function (global) {
  'use strict';

  const SETTINGS_KEY = 'bpb.pg.settings';
  const MAX_ATTEMPTS = 6;
  const BASE_DELAY = 2000;      // 2s, 4s, 8s, 16s, 32s, 64s
  const MAX_DELAY = 5 * 60_000;
  const AUTO_INTERVAL = 60_000; // cek berkala tiap 1 menit
  const BATCH = 20;             // batas kiriman portal per permintaan
  // Gateway Pages menolak badan > 24 KB. Komplain bisa membawa ±2 KB teks, jadi kiriman juga
  // dibagi menurut ukuran, bukan hanya jumlah (20 komplain panjang tidak muat sekaligus).
  const BATCH_BYTES = 20000;
  const TIMEOUT_MS = 35_000;    // di atas batas Pages→Edge (32 detik)
  const GUIDE_REFRESH_MS = 10 * 60_000;

  const listeners = new Set();
  let running = false;
  let retryTimer = null;
  let backoffStep = 0;

  const defaults = {
    forceOffline: false, encrypt: true, haptic: true, pos: null,
    filterKategori: '', filterRegu: '',
    // Petugas penilai shift ini: {id, nama, at}. Berlaku 8 jam (App.petugasAktif).
    petugas: null,
  };

  const Settings = {
    get() {
      try { return { ...defaults, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')) }; }
      catch { return { ...defaults }; }
    },
    set(patch) {
      const next = { ...Settings.get(), ...patch };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      return next;
    },
  };

  function emit(state, detail) {
    listeners.forEach(fn => { try { fn(state, detail || {}); } catch (e) { console.warn(e); } });
  }

  function isOnline() {
    return navigator.onLine !== false && !Settings.get().forceOffline;
  }

  /** Ambil token 64 huruf heksadesimal dari tautan pos atau dari fragmen saja. */
  function tokenDari(teks) {
    const s = String(teks || '').trim();
    const m = s.match(/#([a-f0-9]{64})(?:$|[&?])/i) || s.match(/^([a-f0-9]{64})$/i);
    return m ? m[1].toLowerCase() : null;
  }

  async function post(action, body) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`/api/guide-form/${action}`, {
        method: 'POST', cache: 'no-store', credentials: 'omit', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      return { status: res.status, data };
    } finally { clearTimeout(t); }
  }

  /**
   * Catat seberapa meleset jam perangkat dari jam server.
   * serverTime diambil di tengah-tengah permintaan, jadi patokannya titik
   * tengah antara sebelum dan sesudah.
   */
  function catatWaktuServer(body, t0, t1) {
    if (!body || !body.serverTime) return;
    const server = Date.parse(body.serverTime);
    if (!isFinite(server)) return;
    DB.setSelisihJam(server - (t0 + t1) / 2);
  }

  const galat = (status, data) => (data && data.error) || `HTTP ${status}`;

  /**
   * Periksa satu token ke portal dan simpan tautannya. Dipakai saat tautan pos
   * pertama kali dibuka, saat ditempel, dan untuk memperbarui daftar guide.
   * @return {Promise<{pos:number,label:string,guides:Array}>}
   */
  async function bukaTautan(token) {
    const t0 = Date.now();
    const { status, data } = await post('context', { token });
    if (status === 404) {
      await DB.tandaiTautanDicabut(token);
      const e = new Error(galat(status, data)); e.dicabut = true; throw e;
    }
    if (status !== 200 || !data || !Array.isArray(data.guides)) {
      const e = new Error(galat(status, data)); e.status = status; throw e;
    }
    catatWaktuServer(data, t0, Date.now());
    await DB.simpanTautan({ token, pos: Number(data.pos), label: String(data.label || `Pos ${data.pos}`) });
    if (data.guides.length) await DB.setGuides(data.guides);
    // Portal lama tidak mengirim `penilaian`; formulir lalu memakai daftar bawaan. Bahan
    // lama dihapus juga, supaya tanda `etika` dari server sebelumnya tidak terbawa.
    DB.setPenilaian(data.penilaian && Array.isArray(data.penilaian.teguran) ? data.penilaian : null);
    if (!Settings.get().pos) Settings.set({ pos: Number(data.pos) });
    emit('tautan', { pos: Number(data.pos) });
    return data;
  }

  /**
   * Perbarui daftar guide dari tautan yang masih aktif, paling sering sekali
   * per 10 menit kecuali dipaksa. Aman dipanggil offline: daftar tersimpan dipakai.
   */
  async function refreshGuides(opts = {}) {
    const cached = DB.getGuides();
    const tautan = (await DB.bacaTautan()).filter(l => !l.dicabut);
    if (!tautan.length) return cached ? cached.list : [];
    if (!opts.force && cached && Date.now() - cached.at < GUIDE_REFRESH_MS) return cached.list;
    if (!isOnline()) return cached ? cached.list : [];
    const utama = tautan.find(l => l.pos === Number(Settings.get().pos)) || tautan[0];
    try {
      const data = await bukaTautan(utama.token);
      return data.guides;
    } catch (e) {
      if (cached && !e.dicabut) return cached.list;
      throw e;
    }
  }

  /** Tes koneksi: periksa semua tautan tersimpan sekaligus memperbarui daftar guide. */
  async function ping() {
    const tautan = await DB.bacaTautan();
    if (!tautan.length) throw new Error('Belum ada tautan pos di HP ini');
    let hasil = null;
    for (const l of tautan) {
      try { const d = await bukaTautan(l.token); hasil = hasil || d; }
      catch (e) { if (!e.dicabut) throw e; }
    }
    if (!hasil) throw new Error('Semua tautan pos di HP ini sudah tidak aktif');
    return hasil;
  }

  /** true bila penilaian berasal dari formulir 2.3+ (Etika; sejak 2.5.0 hanya 0…−10). */
  const pakaiEtika = item => { const c = item.criteria || {}; return typeof c.seragam === 'string' && typeof c.etika === 'number'; };

  /**
   * Server menyimpan Etika bila bahan formulir terakhirnya membawa rentang `etika`.
   * guide-form versi sebelumnya menerima kiriman 2.3 tetapi MEMBUANG Etika-nya, jadi
   * penilaian 2.3 ditahan di HP (tidak hilang, tidak dihitung ditolak) sampai
   * server diperbarui. Daftar diperbarui tiap 10 menit atau lewat Tes Koneksi.
   */
  const serverSimpanEtika = () => {
    const k = DB.getPenilaian();
    return !!(k && k.etika && Number.isInteger(k.etika.min) && Number.isInteger(k.etika.max));
  };

  /** true untuk catatan review negatif / komplain (menu HP 2.4.0). */
  const pakaiLaporan = item => !!(item && item.laporan);

  /**
   * Server menerima review negatif & komplain bila bahan formulirnya membawa daftar `laporan`.
   * guide-form versi sebelumnya tidak mengenal catatan ini, jadi catatan ditahan di HP (tidak
   * hilang, tidak dihitung ditolak) sampai server diperbarui — sama seperti penilaian Etika.
   */
  const serverTerimaLaporan = () => {
    const k = DB.getPenilaian();
    return !!(k && k.laporan && Array.isArray(k.laporan.review) && Array.isArray(k.laporan.komplain));
  };

  const payloadLaporan = item => {
    const l = item.laporan || {}, w = l.wisatawan || {};
    const p = {
      evaluationId: item.evaluationId,
      jenis: l.jenis,
      guideId: item.guideId,
      guideName: item.guideName,
      pos: Number(item.pos),
      timestamp: item.timestamp,
      tanggal: l.tanggal,
      kode: l.kode,
      keterangan: String(l.keterangan || '').slice(0, 500),
      petugasId: String(item.petugasId || ''),
    };
    if (l.jenis === 'komplain') {
      p.kronologi = String(l.kronologi || '').slice(0, 1000);
      p.wisatawan = { nama: String(w.nama || '').slice(0, 120), asal: String(w.asal || '').slice(0, 120), kontak: String(w.kontak || '').slice(0, 120) };
    }
    return p;
  };

  /** Bagi antrean satu pos menjadi kiriman ≤ BATCH entri dan ≤ BATCH_BYTES. */
  const bagiKiriman = items => {
    const enc = new TextEncoder(), out = [];
    let kini = [], ukuran = 200;
    for (const it of items) {
      const u = enc.encode(JSON.stringify(pakaiLaporan(it) ? payloadLaporan(it) : payloadDari(it))).length + 1;
      if (kini.length && (kini.length >= BATCH || ukuran + u > BATCH_BYTES)) { out.push(kini); kini = []; ukuran = 200; }
      kini.push(it); ukuran += u;
    }
    if (kini.length) out.push(kini);
    return out;
  };

  const payloadDari = item => {
    const c = item.criteria || {};
    // Formulir 2.3 mengirim Etika; penilaian 2.2 (teguran) dan cara lama yang masih
    // tertahan di HP tetap dikirim dalam bentuk lamanya dan dipetakan portal.
    // Server menolak Etika plus sejak 6 Desember 2026. Plus yang masih di antrean (dibuat
    // versi sebelum 2.5.0) dikirim sebagai 0 supaya tidak tertahan selamanya.
    const criteria = pakaiEtika(item)
      ? { idCard: !!c.idCard, seragam: c.seragam, etika: App.etikaKiriman(c.etika),
          berat: c.berat || null, apresiasi: c.apresiasi || null }
      : typeof c.seragam === 'string'
      ? { idCard: !!c.idCard, seragam: c.seragam, teguran: Array.isArray(c.teguran) ? c.teguran.slice(0, 2) : [],
          berat: c.berat || null, apresiasi: c.apresiasi || null }
      : { idCard: !!c.idCard, uniform: App.nilaiUniform(c.uniform),
          etika: App.etikaKiriman(c.etika, App.ETIKA_LAMA) };
    const p = {
      evaluationId: item.evaluationId,
      guideId: item.guideId,
      guideName: item.guideName,
      pos: Number(item.pos),
      timestamp: item.timestamp,
      criteria,
      catatan: String(item.catatan || '').slice(0, 500),
    };
    if (typeof c.seragam === 'string' && item.petugasId) p.petugasId = String(item.petugasId);
    // Hanya disertakan bila entri ini memang koreksi.
    if (item.koreksiDari) p.koreksiDari = String(item.koreksiDari);
    return p;
  };

  /**
   * Kirim semua entri pending, dikelompokkan per pos, paling banyak 20 per
   * permintaan (append-only, idempoten berdasarkan evaluationId).
   */
  async function syncNow(opts = {}) {
    if (running) return { skipped: 'sedang berjalan' };
    if (!opts.force && !isOnline()) { emit('offline'); return { skipped: 'offline' }; }
    running = true;
    // try/finally: penanda `running` selalu dilepas walau IndexedDB melempar galat (NG-R3).
    try { return await kirimAntrean(); }
    finally { running = false; }
  }

  async function kirimAntrean() {
    const semua = await DB.pending();
    // Penilaian 2.3 menunggu sampai server menyimpan Etika (lihat serverSimpanEtika), dan review
    // negatif / komplain menunggu server yang menerimanya (serverTerimaLaporan). Selama ada yang
    // menunggu, bahan formulir diperiksa ulang (paling sering tiap 10 menit).
    const tahanEtika = item => !pakaiLaporan(item) && pakaiEtika(item) && !serverSimpanEtika();
    const tahanLaporan = item => pakaiLaporan(item) && !serverTerimaLaporan();
    if (semua.some(item => tahanEtika(item) || tahanLaporan(item))) { try { await refreshGuides(); } catch {} }
    const ditundaEtika = semua.filter(tahanEtika), ditundaLaporan = semua.filter(tahanLaporan);
    const ditunda = [...ditundaEtika, ...ditundaLaporan];
    const tunggu = { ditunda: ditundaEtika.length, laporan: ditundaLaporan.length };
    const queue = ditunda.length ? semua.filter(item => !ditunda.includes(item)) : semua;
    if (!queue.length) {
      if (ditunda.length) { emit('menungguServer', tunggu); return { sent: 0, failed: 0, ditunda: ditundaEtika.length, ditundaLaporan: ditundaLaporan.length }; }
      emit('idle', { pending: 0 }); return { sent: 0, failed: 0 };
    }
    emit('syncing', { pending: queue.length });

    const tautan = await DB.bacaTautan();
    const perPos = new Map();
    for (const item of queue) {
      const pos = Number(item.pos);
      if (!perPos.has(pos)) perPos.set(pos, []);
      perPos.get(pos).push(item);
    }

    // Backoff hanya mengikuti masalah JARINGAN. Penolakan server bukan alasan
    // memperlambat: entri yang ditolak berhenti sendiri setelah DB.MAKS_TOLAKAN kali.
    let sent = 0, failed = 0, ditolakJml = 0, ditahanJml = 0, gagalJaringan = 0;
    let lastError = null, alasanTerakhir = null;
    const tanpaTautan = [];

    for (const [pos, items] of perPos) {
      const link = tautan.find(l => l.pos === pos && !l.dicabut);
      // Tautan pos sudah diganti/dicabut: antreannya MENUNGGU tautan baru, tidak
      // dihitung sebagai penolakan (ATR-FL-07).
      if (!link) { tanpaTautan.push(pos); continue; }
      let putus = false;
      for (const batch of bagiKiriman(items)) {
        if (putus) break;
        const t0 = Date.now();
        // Penilaian dan catatan review/komplain berbagi kiriman; kunci yang kosong tidak dikirim
        // (server lama mewajibkan `evaluations` berisi, dan memang tidak pernah menerima `laporan`).
        const nilai = batch.filter(it => !pakaiLaporan(it)).map(payloadDari), catatan = batch.filter(pakaiLaporan);
        const body = { token: link.token };
        if (nilai.length) body.evaluations = nilai;
        if (catatan.length) body.laporan = catatan.map(payloadLaporan);
        let res;
        try {
          res = await post('submit', body);
        } catch (err) {
          lastError = err.name === 'AbortError' ? 'Waktu habis menunggu server' : (err.message || String(err));
          for (const it of batch) await DB.markFailed(it.evaluationId, lastError);
          gagalJaringan++; failed += batch.length; putus = true; break;
        }
        const { status, data } = res;
        catatWaktuServer(data, t0, Date.now());

        if (status === 404) {
          await DB.tandaiTautanDicabut(link.token);
          tanpaTautan.push(pos); putus = true; break;
        }
        if (status === 429 || status >= 500 || status === 403 || status === 0) {
          // Sibuk / batas frekuensi / jalur belum siap: coba lagi nanti.
          lastError = galat(status, data);
          for (const it of batch) await DB.markFailed(it.evaluationId, lastError);
          gagalJaringan++; failed += batch.length; putus = true; break;
        }
        if (status !== 200) {
          // Kiriman utuh ditolak (bentuknya salah): hitung sebagai penolakan tiap entri.
          const alasan = galat(status, data);
          for (const it of batch) {
            const tanda = await DB.markFailed(it.evaluationId, alasan, { ditolak: true });
            ditolakJml++; failed++; alasanTerakhir = alasan;
            if (tanda && tanda.buntu) { await tahan(it); ditahanJml++; }
          }
          continue;
        }

        const diterima = new Map((data && Array.isArray(data.accepted) ? data.accepted : [])
          .filter(a => a && a.evaluationId).map(a => [a.evaluationId, a]));
        const ditolakPeta = new Map((data && Array.isArray(data.rejected) ? data.rejected : [])
          .filter(r => r && r.evaluationId).map(r => [r.evaluationId, r]));
        const etikaTerkirim = new Map(nilai.map(it => [it.evaluationId, it.criteria.etika]));
        for (const it of batch) {
          // ✅ hanya bila evaluationId ini benar-benar ada di `accepted` (ATR-NL-09).
          const a = diterima.get(it.evaluationId);
          if (a) {
            const kiriman = etikaTerkirim.get(it.evaluationId);
            let etika;
            if (Number.isInteger(kiriman)) {
              // Server lama belum mengembalikan Etika. Kiriman ulang bisa menunjuk
              // ke nilai lama yang berbeda, jadi gunakan isi kiriman hanya bila baru.
              etika = Number.isInteger(a.etika) ? a.etika : a.duplicate === false ? kiriman : undefined;
            }
            await DB.markSynced(it.evaluationId, etika === it.criteria?.etika ? undefined : etika);
            sent++;
            continue;
          }
          const r = ditolakPeta.get(it.evaluationId);
          if (r) {
            const alasan = Array.isArray(r.errors) && r.errors.length ? r.errors.join('; ') : 'Ditolak server';
            const tanda = await DB.markFailed(it.evaluationId, alasan, { ditolak: true });
            ditolakJml++; failed++; alasanTerakhir = alasan;
            if (tanda && tanda.buntu) { await tahan(it); ditahanJml++; }
            continue;
          }
          // Tidak disebut sama sekali: anggap belum pasti, kirim ulang nanti.
          await DB.markFailed(it.evaluationId, 'Server tidak mengonfirmasi penyimpanan');
          failed++; lastError = 'Server tidak mengonfirmasi penyimpanan';
        }
        emit('progress', { sent, total: queue.length });
      }
      if (putus && gagalJaringan) break;
    }

    if (tanpaTautan.length) emit('tautanDicabut', { pos: [...new Set(tanpaTautan)] });
    if (gagalJaringan > 0) {
      backoffStep = Math.min(backoffStep + 1, MAX_ATTEMPTS);
      scheduleRetry();
      emit('error', { sent, failed, ditolak: ditolakJml, ditahan: ditahanJml, message: lastError });
    } else if (ditolakJml > 0) {
      backoffStep = 0;
      emit('ditolak', { sent, failed, ditolak: ditolakJml, ditahan: ditahanJml, message: alasanTerakhir });
    } else {
      backoffStep = 0;
      emit('done', { sent });
    }
    if (ditunda.length) emit('menungguServer', tunggu);
    return { sent, failed, ditolak: ditolakJml, ditahan: ditahanJml, ditunda: ditundaEtika.length, ditundaLaporan: ditundaLaporan.length, lastError: lastError || alasanTerakhir };
  }

  // Koreksi yang ditolak permanen: penilaian lamanya kembali berlaku di HP,
  // supaya isi HP dan spreadsheet tidak berbeda.
  async function tahan(item) {
    if (!item.koreksiDari) return;
    try { await DB.batalkanDiganti(item.koreksiDari); }
    catch (e) { console.warn('[sync] gagal membatalkan tanda diganti', e); }
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    const delay = Math.min(BASE_DELAY * Math.pow(2, backoffStep - 1), MAX_DELAY);
    retryTimer = setTimeout(() => { if (isOnline()) syncNow(); }, delay);
  }

  /* ------------------ Pemicu otomatis ------------------ */
  function start() {
    global.addEventListener('online', () => { backoffStep = 0; emit('online'); setTimeout(() => syncNow(), 800); });
    global.addEventListener('offline', () => emit('offline'));
    document.addEventListener('visibilitychange', () => { if (!document.hidden && isOnline()) syncNow(); });
    setInterval(() => { if (isOnline()) syncNow(); }, AUTO_INTERVAL);
    if (isOnline()) setTimeout(() => syncNow(), 1500);
  }

  global.Sync = {
    Settings, tokenDari, bukaTautan, isOnline, syncNow, refreshGuides, ping, start, serverTerimaLaporan,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get isRunning() { return running; },
  };
})(window);
