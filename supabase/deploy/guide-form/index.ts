// supabase/functions/guide-form/index.ts
import { withSupabase } from "npm:@supabase/server@1";
import postgres from "npm:postgres@3.4.7";
import { randomUUID as randomUUID3 } from "node:crypto";

// supabase/functions/_shared/portal/db.mjs
import { randomUUID } from "node:crypto";
var now = () => (/* @__PURE__ */ new Date()).toISOString();
var uid = () => randomUUID();
var AppError = class extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
};
var assert = (condition, message, status = 422) => {
  if (!condition) throw new AppError(status, message);
};
var sqlName = (n) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(n)) throw new Error("Invalid SQL identifier");
  return n;
};
function postgresQuery(sql) {
  let quoted = false, index = 0, out = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") {
      out += c;
      if (quoted && sql[i + 1] === "'") {
        out += sql[++i];
        continue;
      }
      quoted = !quoted;
      continue;
    }
    out += c === "?" && !quoted ? `$${++index}` : c;
  }
  return out.replace(/\b([a-z_]\w*)\.rowid\b/gi, "$1.id");
}
var all = (db, sql, ...args) => db.query(postgresQuery(sql), args.map((v) => v ?? null));
var one = async (db, sql, ...args) => (await all(db, sql, ...args))[0];
var run = async (db, sql, ...args) => {
  const rows = await db.query(postgresQuery(sql), args.map((v) => v ?? null));
  return { changes: rows.count ?? rows.affectedRows ?? 0 };
};
async function insert(db, table, values) {
  const row = { id: uid(), created_at: now(), updated_at: now(), row_version: 1, ...values };
  const columns = Object.keys(row).map(sqlName);
  await run(db, `INSERT INTO ${sqlName(table)} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`, ...Object.values(row).map((v) => typeof v === "boolean" ? Number(v) : v ?? null));
  return one(db, `SELECT * FROM ${sqlName(table)} WHERE id=?`, row.id);
}

// supabase/functions/_shared/portal/guide-form.mjs
import { createHmac } from "node:crypto";

// supabase/functions/_shared/portal/auth.mjs
import { createHash } from "node:crypto";
var digest = (value) => createHash("sha256").update(value).digest("hex");
var purchasingRoleCodes = {
  PURCHASE_REQUESTER: ["Pemohon Pengadaan", ["purchasing.requests.create", "purchasing.requests.read"]],
  PURCHASING_STAFF: ["Staf Purchasing", ["purchasing.requests.read", "purchasing.procurement.manage", "purchasing.vendors.read", "purchasing.vendors.manage", "purchasing.vendors.sensitive", "purchasing.budget.read", "purchasing.reports.read"]],
  FINANCE_VERIFIER: ["Verifikator Keuangan", ["purchasing.requests.read", "purchasing.requests.verify", "purchasing.budget.read", "purchasing.budget.manage", "purchasing.vendors.read", "purchasing.vendors.sensitive", "purchasing.reports.read"]],
  PURCHASE_AUDITOR: ["Pemeriksa SPI", ["purchasing.requests.read", "purchasing.vendors.read", "purchasing.budget.read", "purchasing.reports.read", "purchasing.reports.export", "admin.audit.read"]],
  PURCHASE_ADMIN: ["Pengelola Pengadaan", ["purchasing.settings.manage", "purchasing.requests.read", "purchasing.vendors.read", "purchasing.vendors.manage", "purchasing.vendors.sensitive", "purchasing.budget.read", "purchasing.budget.manage"]]
};
var purchasingRoles = Object.entries(purchasingRoleCodes).map(([code, [name, codes]]) => [code, name, (c) => codes.includes(c)]);
var merchandiseRoleCodes = {
  BISNIS_PIMPINAN: ["Pimpinan Bisnis", ["merchandise.catalog.read", "merchandise.catalog.costs", "merchandise.stock.read", "merchandise.sales.read", "merchandise.reports.read", "merchandise.reports.export"]],
  BISNIS_MANAGER: ["Pengelola Bisnis", ["merchandise.catalog.read", "merchandise.catalog.manage", "merchandise.catalog.costs", "merchandise.stock.read", "merchandise.stock.record", "merchandise.stock.adjust", "merchandise.sales.read", "merchandise.sales.create", "merchandise.sales.void", "merchandise.reports.read", "merchandise.reports.export"]],
  BISNIS_KOORDINATOR: ["Koordinator Merchandise", ["merchandise.catalog.read", "merchandise.catalog.costs", "merchandise.stock.read", "merchandise.stock.record", "merchandise.stock.adjust", "merchandise.sales.read", "merchandise.sales.create", "merchandise.reports.read", "merchandise.reports.export"]],
  BISNIS_PETUGAS: ["Petugas Penjualan Merchandise", ["merchandise.catalog.read", "merchandise.stock.read", "merchandise.stock.record", "merchandise.sales.read", "merchandise.sales.create"]]
};
var merchandiseRoles = Object.entries(merchandiseRoleCodes).map(([code, [name, codes]]) => [code, name, (c) => codes.includes(c)]);
var visitRoleCodes = {
  KUNJUNGAN_PENGELOLA: ["Pengelola Kunjungan", ["visits.dashboard.read", "visits.guides.read", "visits.guides.manage", "visits.records.read", "visits.forms.read", "visits.forms.manage", "visits.reports.read", "visits.reports.export", "visits.settings.manage"]],
  KUNJUNGAN_PIMPINAN: ["Pimpinan Kunjungan", ["visits.dashboard.read", "visits.guides.read", "visits.records.read", "visits.reports.read", "visits.reports.export"]]
};
var visitRoles = Object.entries(visitRoleCodes).map(([code, [name, codes]]) => [code, name, (c) => codes.includes(c)]);

// supabase/functions/_shared/portal/visit-scoring.mjs
var scoringRules = Object.freeze({
  teguranMaks: 2,
  etikaMin: -50,
  etikaMaks: 10,
  etikaMaksKiriman: 0,
  etikaLangkah: 5,
  potonganMaks: 50,
  catatanMin: 3,
  flagLimit: 500
});
var etikaPlusDitolak = "Etika tidak lagi boleh plus: isi 0 sampai \u221210. Buka ulang aplikasi saat online agar diperbarui, lalu tekan Coba lagi.";
var findingKinds = Object.freeze(["teguran", "berat", "apresiasi", "positif", "review", "komplain"]);
var guestReportRules = Object.freeze({
  keteranganMin: 3,
  keteranganMaks: 500,
  kronologiMin: 3,
  kronologiMaks: 1e3,
  wisatawanMaks: 120,
  mundurHari: 7,
  mundurHariPortal: 90,
  potonganBawaan: 50,
  potonganMaks: 100,
  poinBawaan: 200,
  poinMaks: 1e3,
  klarifikasiMin: 3,
  klarifikasiMaks: 1e3,
  listLimit: 500
});
var guestReportKinds = Object.freeze(["positif", "review", "komplain"]);
var guestReportPosKinds = Object.freeze(["review", "komplain"]);
var guestReportStatuses = Object.freeze(["menunggu", "disetujui", "ditolak"]);
var guestReportSources = Object.freeze(["pos", "portal"]);
var guestReportKindLabels = Object.freeze({
  positif: "Review positif",
  review: "Review negatif",
  komplain: "Komplain"
});
var seragamValues = Object.freeze(["lengkap", "kurang", "tidak"]);
var seragamLabels = Object.freeze({
  lengkap: "Lengkap",
  kurang: "Kurang lengkap",
  tidak: "Tidak berseragam"
});
var seragamTampilan = Object.freeze({
  lengkap: "Seragam Sesuai",
  kurang: "Kurang lengkap (cara lama)",
  tidak: "Seragam Tidak Sesuai"
});
var findingCode = /^[a-z0-9-]{2,40}$/;
var witaMonth = (ms) => new Date(ms + 8 * 36e5).toISOString().slice(0, 7);
var defaultScoreRule = Object.freeze({
  berlaku_mulai: "2026-01",
  pot_id: 20,
  pot_kurang: 10,
  pot_tidak: 20,
  pot_teguran: 20,
  etika_min: -10,
  ambang: 95,
  minimal: 10
});
var ruleView = (r) => ({
  berlaku_mulai: r.berlaku_mulai,
  pot_id: Number(r.pot_id),
  pot_kurang: Number(r.pot_kurang),
  pot_tidak: Number(r.pot_tidak),
  pot_teguran: Number(r.pot_teguran),
  etika_min: Number(r.etika_min ?? -10),
  ambang: Number(r.ambang),
  minimal: Number(r.minimal),
  created_at: r.created_at || null
});
var scoreRuleRows = async (db) => (await all(db, "SELECT * FROM visit_score_rules ORDER BY berlaku_mulai")).map(ruleView);
function effectiveScoreRule(rule) {
  const maxUniform = 100 + Number(rule.etika_min ?? scoringRules.etikaMin) - rule.pot_id;
  if (rule.pot_tidak <= maxUniform) return rule;
  return {
    ...rule,
    pot_tidak: maxUniform,
    pot_kurang: Math.min(rule.pot_kurang, maxUniform)
  };
}
function ruleFinder(rows) {
  const sorted = rows.map(effectiveScoreRule).sort((a, b) => a.berlaku_mulai < b.berlaku_mulai ? -1 : 1);
  return (month) => {
    let found = null;
    for (const r of sorted) {
      if (r.berlaku_mulai <= month) found = r;
      else break;
    }
    return found || sorted[0] || defaultScoreRule;
  };
}
var scoreRuleFinder = async (db) => ruleFinder(await scoreRuleRows(db));
var potonganOf = (rule, n) => n.nId * rule.pot_id + n.nKurang * rule.pot_kurang + n.nTidak * rule.pot_tidak;
async function formSettings(db) {
  const s = await one(db, "SELECT * FROM visit_form_settings WHERE id=1");
  return {
    petunjuk_id: s?.petunjuk_id || "",
    petunjuk_seragam: s?.petunjuk_seragam || "",
    pot_review: Number(s?.pot_review || guestReportRules.potonganBawaan),
    poin_positif: Number(s?.poin_positif || guestReportRules.poinBawaan),
    row_version: Number(s?.row_version || 1),
    updated_at: s?.updated_at || null
  };
}
async function formScoringContext(db, nowMs = Date.now()) {
  const types = await all(db, "SELECT id,jenis,label,perlu_catatan FROM visit_finding_types WHERE is_active=1 ORDER BY jenis,urut,label");
  const aturan = ruleFinder(await scoreRuleRows(db))(witaMonth(nowMs));
  const byKind = (jenis) => types.filter((t) => t.jenis === jenis).map((t) => ({
    kode: t.id,
    label: t.label,
    perluCatatan: jenis !== "teguran" || Number(t.perlu_catatan) === 1
  }));
  const s = await formSettings(db), r = guestReportRules;
  return {
    versi: 2,
    teguranMaks: scoringRules.teguranMaks,
    catatanMin: scoringRules.catatanMin,
    etika: {
      min: Number(aturan.etika_min),
      max: scoringRules.etikaMaks,
      langkah: scoringRules.etikaLangkah
    },
    teguran: byKind("teguran"),
    berat: byKind("berat"),
    apresiasi: byKind("apresiasi"),
    petugas: (await all(db, "SELECT id,nama,keterangan FROM visit_assessors WHERE is_active=1 ORDER BY nama")).map((a) => ({
      id: a.id,
      nama: a.nama,
      keterangan: a.keterangan || ""
    })),
    petunjuk: {
      idCard: s.petunjuk_id,
      seragam: s.petunjuk_seragam
    },
    laporan: {
      review: byKind("review"),
      komplain: byKind("komplain"),
      keteranganMin: r.keteranganMin,
      keteranganMaks: r.keteranganMaks,
      kronologiMin: r.kronologiMin,
      kronologiMaks: r.kronologiMaks,
      wisatawanMaks: r.wisatawanMaks,
      mundurHari: r.mundurHari
    }
  };
}
var flagStatuses = Object.freeze(["menunggu", "disetujui", "ditolak", "dibatalkan"]);
async function flagEventId(db, evaluationId) {
  let id = evaluationId;
  const seen = /* @__PURE__ */ new Set();
  for (; ; ) {
    assert(!seen.has(id), "Rangkaian koreksi penilaian tidak valid.", 409);
    seen.add(id);
    const existing = await one(db, "SELECT event_id FROM visit_flags WHERE evaluation_id=? LIMIT 1", id);
    if (existing?.event_id) return existing.event_id;
    const evaluation = await one(db, "SELECT koreksi_dari FROM visit_evaluations WHERE id=?", id);
    if (!evaluation?.koreksi_dari) return id;
    id = evaluation.koreksi_dari;
  }
}
var flagLineage = (where) => `WITH RECURSIVE flag_lineage(flag_id,evaluation_id,koreksi_dari) AS (
 SELECT f.id,f.evaluation_id,e.koreksi_dari FROM visit_flags f
 LEFT JOIN visit_evaluations e ON e.id=f.evaluation_id WHERE f.event_id IS NULL AND ${where}
 UNION
 SELECT l.flag_id,e.id,e.koreksi_dari FROM flag_lineage l JOIN visit_evaluations e ON e.id=l.koreksi_dari
), flag_roots AS (
 SELECT l.flag_id,coalesce(l.koreksi_dari,l.evaluation_id) AS event_id FROM flag_lineage l
 WHERE l.koreksi_dari IS NULL OR NOT EXISTS(SELECT 1 FROM visit_evaluations e WHERE e.id=l.koreksi_dari)
)`;
async function resolveFlagEvents(db, through) {
  return Number((await run(db, `${flagLineage("f.wita_date<=?")}
  UPDATE visit_flags SET event_id=(SELECT r.event_id FROM flag_roots r WHERE r.flag_id=visit_flags.id)
  WHERE event_id IS NULL AND id IN(SELECT flag_id FROM flag_roots)`, through)).changes);
}
async function cancelPendingFlags(db, evaluationId) {
  return (await run(db, "UPDATE visit_flags SET status='dibatalkan',updated_at=?,row_version=row_version+1 WHERE evaluation_id=? AND status='menunggu'", now(), evaluationId)).changes;
}

// supabase/functions/_shared/portal/visit-data.mjs
var visitRules = Object.freeze({
  jedaMenit: 15,
  umurMaksHari: 30,
  retensiHari: 42,
  jumlahPeringkat: 10,
  reviewMaks: 20,
  importMaks: 2e3
});
var reguInfo = Object.freeze([{
  kode: "A1",
  kategori: "Asing",
  nomor: 1
}, {
  kode: "A2",
  kategori: "Asing",
  nomor: 2
}, {
  kode: "D1",
  kategori: "Domestik",
  nomor: 1
}, {
  kode: "D2",
  kategori: "Domestik",
  nomor: 2
}]);
var reguCodes = reguInfo.map((r) => r.kode);
var witaOffset = 8 * 36e5;
async function lockVisitEvaluations(db) {
  if (typeof db.query === "function") await run(db, "SELECT pg_advisory_xact_lock(hashtextextended('portal.visits.guide_evaluations',0))");
}
var witaDate = (ms) => new Date(ms + witaOffset).toISOString().slice(0, 10);
var shiftDate = (day, days) => new Date(Date.parse(day + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10);
function newCriteriaProblem(c, catatan, petugasId, types, assessors) {
  for (const code of c.teguran) {
    const t = types.get(code);
    if (!t || t.jenis !== "teguran") return `Jenis teguran "${code}" tidak dikenal portal. Perbarui daftar di HP (Pengaturan \u2192 Tes Koneksi), lalu nilai ulang.`;
  }
  for (const [jenis, code] of [["berat", c.berat], ["apresiasi", c.apresiasi]]) if (code) {
    const t = types.get(code);
    if (!t || t.jenis !== jenis) return `Jenis ${jenis === "berat" ? "pelanggaran berat" : "apresiasi"} "${code}" tidak dikenal portal. Perbarui daftar di HP, lalu nilai ulang.`;
  }
  let needsNote = Boolean(c.berat || c.apresiasi);
  for (const code of c.teguran) if (Number(types.get(code).perlu_catatan) === 1) needsNote = true;
  if (needsNote && catatan.trim().length < scoringRules.catatanMin) return 'Catatan wajib diisi untuk pelanggaran berat, apresiasi, atau teguran "lain".';
  if (petugasId && !assessors.has(petugasId)) return "Petugas penilai tidak terdaftar di portal. Perbarui daftar petugas di HP, lalu pilih nama lagi.";
  return null;
}
function storedValues(c, petugas) {
  if (c.seragam === void 0) return {
    versi: 1,
    uniform: c.uniform,
    id_card: c.idCard ? 1 : 0,
    etika: Math.min(5, Math.max(-5, Math.round(Number(c.etika) || 0))),
    seragam: null,
    teguran: "",
    teguran_n: 0,
    berat: null,
    apresiasi: null,
    petugas_id: null,
    petugas_nama: null
  };
  const etika = Number.isInteger(c.etika) ? c.etika : c.teguran.length ? -c.teguran.length : 0;
  return {
    versi: 2,
    uniform: c.seragam === "lengkap" ? 1 : -1,
    id_card: c.idCard ? 1 : 0,
    etika,
    seragam: c.seragam,
    teguran: c.teguran.join(","),
    teguran_n: c.teguran.length,
    berat: c.berat || null,
    apresiasi: c.apresiasi || null,
    petugas_id: petugas ? petugas.id : null,
    petugas_nama: petugas ? petugas.nama : null
  };
}
async function historyClash(db, id, guideId2, pos, ms, day) {
  const low = new Date(ms - visitRules.jedaMenit * 6e4).toISOString(), high = new Date(ms + visitRules.jedaMenit * 6e4).toISOString();
  const clash = await one(db, `SELECT h.id,i.status FROM visit_history_ids h JOIN visit_history_import i ON i.id=h.import_id
  WHERE i.terbuka=1 AND (h.id=? OR (h.guide_id=? AND h.pos=? AND h.evaluated_at>? AND h.evaluated_at<?)) LIMIT 1`, id, guideId2, pos, low, high);
  assert(clash?.status !== "menyusun", "Migrasi riwayat sedang disusun. Penilaian tetap menunggu di HP; selesaikan atau batalkan migrasi lalu kirim ulang.", 503);
  const unknown = await one(db, `SELECT h.id FROM visit_history_ids h JOIN visit_history_import i ON i.id=h.import_id
  WHERE i.terbuka=1 AND h.evaluated_at IS NULL AND EXISTS(SELECT 1 FROM visit_daily_totals d
   WHERE d.sumber='nilaiguide' AND d.guide_id=? AND d.pos=? AND d.day=?) LIMIT 1`, guideId2, pos, day);
  assert(!unknown, "Riwayat lama pada tanggal ini perlu diimpor ulang oleh Pengelola Kunjungan agar pengantaran tidak dihitung ganda. Penilaian tetap menunggu di HP.", 503);
  return clash;
}
async function ingestGuideEvaluations(db, link, items, nowMs = Date.now(), { etikaMaksKiriman = scoringRules.etikaMaks } = {}) {
  const accepted = [], rejected = [];
  const receivedAt = new Date(nowMs).toISOString(), oldest = nowMs - visitRules.umurMaksHari * 864e5;
  const anyNew = items.some((item) => item.criteria.seragam !== void 0);
  const types = new Map(anyNew ? (await all(db, "SELECT id,jenis,perlu_catatan FROM visit_finding_types")).map((t) => [t.id, t]) : []);
  const assessors = new Map(anyNew ? (await all(db, "SELECT id,nama FROM visit_assessors")).map((a) => [a.id, a]) : []);
  for (const item of items) {
    const id = item.evaluationId.toLowerCase();
    const reject = (reason, message, extra = {}) => {
      rejected.push({
        evaluationId: item.evaluationId,
        errors: [message],
        reason,
        ...extra
      });
    };
    const saved = await one(db, "SELECT guide_id,pos,etika FROM visit_evaluations WHERE id=?", id);
    if (saved) {
      if (saved.guide_id !== item.guideId || Number(saved.pos) !== link.pos) {
        reject("VALIDASI", "ID ini sudah dipakai untuk penilaian lain. Hubungi Pengelola Kunjungan.");
        continue;
      }
      accepted.push({
        evaluationId: item.evaluationId,
        duplicate: true,
        etika: saved.etika
      });
      continue;
    }
    if (item.criteria.etika > etikaMaksKiriman) {
      reject("VALIDASI", etikaPlusDitolak);
      continue;
    }
    const clientMs = Date.parse(item.timestamp);
    if (clientMs < oldest) {
      reject("WAKTU", `Penilaian ini tertahan di HP lebih dari ${visitRules.umurMaksHari} hari, jadi tidak bisa dikirim lewat tautan pos. Ekspor riwayat dari HP lalu serahkan ke pengelola kunjungan.`);
      continue;
    }
    const ms = Math.min(clientMs, nowMs), evaluatedAt = new Date(ms).toISOString(), day = witaDate(ms);
    const guide = await one(db, "SELECT id,name FROM visit_guides WHERE id=?", item.guideId);
    if (!guide) {
      reject("GUIDE", `Guide ${item.guideId} tidak terdaftar di Data Guide portal. Muat ulang daftar guide di HP lalu nilai ulang.`);
      continue;
    }
    if (await historyClash(db, id, guide.id, link.pos, ms, day)) {
      reject("JEDA", "Pengantaran guide ini sudah tercatat dalam riwayat NilaiGuide di pos dan waktu yang sama (jeda kurang dari 15 menit). Tidak ditambahkan lagi; hubungi Pengelola Kunjungan bila riwayat perlu dibetulkan.", {
        terlaluCepat: true,
        sudahDinilai: true
      });
      continue;
    }
    const c = item.criteria, catatan = String(item.catatan || "").slice(0, 500), petugasId = item.petugasId ? item.petugasId.toLowerCase() : null;
    if (c.seragam !== void 0) {
      const problem = newCriteriaProblem(c, catatan, petugasId, types, assessors);
      if (problem) {
        reject("VALIDASI", problem);
        continue;
      }
    }
    const v = storedValues(c, petugasId ? assessors.get(petugasId) : null);
    const replaces = item.koreksiDari ? item.koreksiDari.toLowerCase() : null;
    if (replaces) {
      const original = await one(db, "SELECT id,guide_id,pos,wita_date,status FROM visit_evaluations WHERE id=?", replaces);
      if (!original) {
        reject("KOREKSI", `Penilaian yang diperbaiki (${item.koreksiDari}) tidak ada di server.`);
        continue;
      }
      if (original.status !== "aktif") {
        reject("KOREKSI", "Penilaian itu sudah pernah diperbaiki oleh penilaian lain.");
        continue;
      }
      if (original.guide_id !== guide.id || Number(original.pos) !== link.pos || original.wita_date !== day) {
        reject("KOREKSI", "Koreksi harus untuk guide, pos, dan tanggal yang sama.");
        continue;
      }
      await run(db, "UPDATE visit_evaluations SET status='diganti',replaced_by=?,sheet_dirty=CASE WHEN sheet_row IS NULL THEN 0 ELSE 1 END,sheet_verified_at=NULL WHERE id=? AND status='aktif'", id, original.id);
      await cancelPendingFlags(db, original.id);
    } else {
      const low = new Date(ms - visitRules.jedaMenit * 6e4).toISOString(), high = new Date(ms + visitRules.jedaMenit * 6e4).toISOString();
      const clash = await one(db, "SELECT id,evaluated_at FROM visit_evaluations WHERE guide_id=? AND pos=? AND status='aktif' AND evaluated_at>? AND evaluated_at<? ORDER BY evaluated_at LIMIT 1", guide.id, link.pos, low, high);
      if (clash) {
        const minutes = Math.round(Math.abs(Date.parse(clash.evaluated_at) - ms) / 6e4);
        reject("JEDA", `${guide.name} baru saja dinilai di Pos ${link.pos} (${minutes} menit dari penilaian ini) \u2014 jeda minimal ${visitRules.jedaMenit} menit, jadi ini hampir pasti salah pencet. Kalau memang pengantaran berikutnya, tunggu jedanya habis. Untuk membetulkan nilainya, kirim koreksi.`, {
          terlaluCepat: true,
          sudahDinilai: true,
          aktifSaatIni: clash.id
        });
        continue;
      }
    }
    await run(db, `INSERT INTO visit_evaluations(id,link_id,pos,guide_id,guide_name,uniform,id_card,review,etika,catatan,evaluated_at,wita_date,received_at,koreksi_dari,status,versi,seragam,teguran,teguran_n,berat,apresiasi,petugas_id,petugas_nama)
   VALUES(?,?,?,?,?,?,?,0,?,?,?,?,?,?,'aktif',?,?,?,?,?,?,?,?)`, id, link.id, link.pos, guide.id, guide.name, v.uniform, v.id_card, v.etika, catatan, evaluatedAt, day, receivedAt, replaces, v.versi, v.seragam, v.teguran, v.teguran_n, v.berat, v.apresiasi, v.petugas_id, v.petugas_nama);
    for (const [jenis, kode] of [["berat", v.berat], ["apresiasi", v.apresiasi]]) if (kode) await insert(db, "visit_flags", {
      evaluation_id: id,
      event_id: await flagEventId(db, replaces || id),
      jenis,
      kode,
      guide_id: guide.id,
      guide_name: guide.name,
      pos: link.pos,
      wita_date: day,
      evaluated_at: evaluatedAt,
      catatan: catatan.trim(),
      petugas_nama: v.petugas_nama,
      status: "menunggu",
      keputusan_catatan: ""
    });
    accepted.push({
      evaluationId: item.evaluationId,
      duplicate: false,
      etika: v.etika
    });
  }
  return {
    accepted,
    rejected
  };
}
async function ingestGuestReports(db, link, items, nowMs = Date.now()) {
  const accepted = [], rejected = [];
  if (!items.length) return {
    accepted,
    rejected
  };
  const receivedAt = new Date(nowMs).toISOString(), oldest = nowMs - visitRules.umurMaksHari * 864e5;
  const types = new Map((await all(db, "SELECT id,jenis FROM visit_finding_types WHERE jenis IN('review','komplain')")).map((t) => [t.id, t]));
  const assessors = new Map((await all(db, "SELECT id,nama FROM visit_assessors")).map((a) => [a.id, a]));
  for (const item of items) {
    const id = item.evaluationId.toLowerCase(), nama = item.jenis === "review" ? "Review negatif" : "Komplain";
    const reject = (reason, message) => {
      rejected.push({
        evaluationId: item.evaluationId,
        errors: [message],
        reason
      });
    };
    if (await one(db, "SELECT id FROM visit_guest_reports WHERE id=?", id)) {
      accepted.push({
        evaluationId: item.evaluationId,
        duplicate: true,
        laporan: true
      });
      continue;
    }
    const clientMs = Date.parse(item.timestamp);
    if (clientMs < oldest) {
      reject("WAKTU", `${nama} ini tertahan di HP lebih dari ${visitRules.umurMaksHari} hari, jadi tidak bisa dikirim lewat tautan pos. Sampaikan langsung ke Pengelola Kunjungan.`);
      continue;
    }
    const ms = Math.min(clientMs, nowMs), recordedAt = new Date(ms).toISOString(), recordedDay = witaDate(ms), earliest = shiftDate(recordedDay, -guestReportRules.mundurHari);
    if (item.tanggal > recordedDay || item.tanggal < earliest) {
      reject("WAKTU", `Tanggal kejadian harus antara ${earliest} dan ${recordedDay} (tanggal dicatat).`);
      continue;
    }
    const guide = await one(db, "SELECT id,name FROM visit_guides WHERE id=?", item.guideId);
    if (!guide) {
      reject("GUIDE", `Guide ${item.guideId} tidak terdaftar di Data Guide portal. Muat ulang daftar guide di HP lalu catat ulang.`);
      continue;
    }
    const type = types.get(item.kode);
    if (!type || type.jenis !== item.jenis) {
      reject("VALIDASI", `Jenis ${nama.toLowerCase()} "${item.kode}" tidak dikenal portal. Perbarui daftar di HP (Pengaturan \u2192 Tes Koneksi), lalu catat ulang.`);
      continue;
    }
    const petugas = assessors.get(item.petugasId.toLowerCase());
    if (!petugas) {
      reject("VALIDASI", "Petugas pos tidak terdaftar di portal. Perbarui daftar petugas di HP, lalu pilih nama lagi.");
      continue;
    }
    const w = item.wisatawan || {};
    await insert(db, "visit_guest_reports", {
      id,
      link_id: link.id,
      pos: link.pos,
      jenis: item.jenis,
      jenis_awal: item.jenis,
      kode: type.id,
      guide_id: guide.id,
      guide_name: guide.name,
      wita_date: item.tanggal,
      recorded_at: recordedAt,
      received_at: receivedAt,
      keterangan: item.keterangan,
      kronologi: item.jenis === "komplain" ? item.kronologi : "",
      wisatawan_nama: w.nama || "",
      wisatawan_asal: w.asal || "",
      wisatawan_kontak: w.kontak || "",
      petugas_id: petugas.id,
      petugas_nama: petugas.nama,
      status: "menunggu",
      potongan: null,
      klarifikasi: "",
      keputusan_catatan: ""
    });
    accepted.push({
      evaluationId: item.evaluationId,
      duplicate: false,
      laporan: true
    });
  }
  return {
    accepted,
    rejected
  };
}
var formGuideList = async (db) => (await all(db, "SELECT id,name,kategori,regu FROM visit_guides WHERE is_active=1 ORDER BY name,seq")).map((g) => ({
  guideId: g.id,
  guideName: g.name,
  kategori: g.kategori,
  regu: g.regu
}));
var historyRules = Object.freeze({
  mulai: "2026-01-01",
  barisPerBagian: 800,
  bagianMaks: 200,
  barisMaks: 1e5,
  catatanMaks: 100
});
var historyReasons = Object.freeze({
  MASUK: "Masuk ke rekap",
  DIGANTI: "Dilewati: sudah dikoreksi (status diganti), sama dengan rekap NilaiGuide",
  POS2: "Dilewati: Pos 2 (riwayat Pos 2 tidak diimpor)",
  BENTROK: "Dilewati: guide dan pos yang sama sudah dinilai lewat portal dalam jeda 15 menit",
  DUPLIKAT: "Dilewati: evaluationId sama dengan baris lain di berkas",
  ID: "Ditolak: evaluationId bukan UUID",
  TANGGAL: "Ditolak: timestamp kosong, tidak terbaca, atau di luar 1 Januari 2026 sampai hari ini",
  POS: "Ditolak: pos bukan 1 atau 3",
  GUIDE: "Ditolak: guideId tidak terdaftar di Data Guide",
  ID_PORTAL: "Ditolak: evaluationId sama dengan penilaian yang sudah ada di portal"
});
var historyReasonKeys = Object.keys(historyReasons);
var visitFindingSums = "sum(CASE WHEN id_card=0 THEN 1 ELSE 0 END) AS n_id,sum(CASE WHEN versi=2 AND seragam='kurang' THEN 1 ELSE 0 END) AS n_kurang,sum(CASE WHEN versi=2 THEN CASE WHEN seragam='tidak' THEN 1 ELSE 0 END WHEN uniform=-1 THEN 1 ELSE 0 END) AS n_tidak,sum(CASE WHEN versi=2 THEN teguran_n WHEN etika<0 AND uniform>=1 THEN 1 ELSE 0 END) AS n_teguran";
function rowFindings(r) {
  const v2 = Number(r.versi) === 2, uniform = Number(r.uniform), etika = Number(r.etika);
  return {
    nId: Number(r.id_card) === 0 ? 1 : 0,
    nKurang: v2 && r.seragam === "kurang" ? 1 : 0,
    nTidak: v2 ? r.seragam === "tidak" ? 1 : 0 : uniform === -1 ? 1 : 0,
    nTeguran: v2 ? Number(r.teguran_n) : etika < 0 && uniform >= 1 ? 1 : 0
  };
}
var visitScoreOf = (r, ruleOf) => 100 - potonganOf(ruleOf(String(r.wita_date).slice(0, 7)), rowFindings(r)) + Number(r.etika || 0);
var reportRules = Object.freeze({
  trenHari: 30,
  trenMinggu: 12,
  trenBulan: 12
});

// supabase/functions/_shared/portal/guide-form.mjs
var guidePosts = {
  1: "Pos 1 \u2014 Pintu Masuk",
  3: "Pos 3 \u2014 Pelataran Utama"
};
var guideFormLimits = {
  context: 60,
  submit: 300,
  windowMinutes: 10,
  batch: 20,
  retentionDays: 90
};
var invalidGuideLink = "Tautan pos tidak aktif. Minta tautan pos terbaru kepada pengelola kunjungan.";
var uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var guideId = /^G-\d{1,7}$/;
var actions = ["context", "submit"];
async function takeSlot(db, key, amount, limit) {
  const stamp = now(), cutoff = new Date(Date.now() - guideFormLimits.windowMinutes * 6e4).toISOString();
  const row = await one(db, `INSERT INTO guide_form_rate_limits(id,window_start,hits) VALUES(?,?,?)
  ON CONFLICT(id) DO UPDATE SET hits=CASE WHEN guide_form_rate_limits.window_start<? THEN excluded.hits ELSE guide_form_rate_limits.hits+excluded.hits END,
  window_start=CASE WHEN guide_form_rate_limits.window_start<? THEN excluded.window_start ELSE guide_form_rate_limits.window_start END
  RETURNING hits`, digest(key), stamp, amount, cutoff, cutoff);
  return Number(row.hits) <= limit;
}
var submitCount = (b) => (Array.isArray(b?.evaluations) ? b.evaluations.length : 0) + (Array.isArray(b?.laporan) ? b.laporan.length : 0);
function batchSize(action, b) {
  return action === "submit" ? Math.min(Math.max(submitCount(b), 1), guideFormLimits.batch) : 1;
}
async function takeGuideFormIpSlot(db, action, clientIp, b) {
  assert(actions.includes(action), "Alamat tidak ditemukan.", 404);
  assert(typeof clientIp === "string" && clientIp.length <= 45 && /^[a-f0-9:.]+$/i.test(clientIp), "Permintaan tidak valid.", 400);
  await run(db, "DELETE FROM guide_form_rate_limits WHERE window_start<?", new Date(Date.now() - 24 * 36e5).toISOString());
  return await takeSlot(db, `guide-form\0${action}\0ip\0${clientIp}`, batchSize(action, b), guideFormLimits[action]);
}
var optionalCode = (v) => v === void 0 || v === null || v === "" || typeof v === "string" && findingCode.test(v);
function checkNewCriteria(c, errors, etikaMaksKiriman) {
  if (!seragamValues.includes(c.seragam)) errors.push("criteria.seragam harus lengkap, kurang, atau tidak");
  const teguran = c.teguran ?? [];
  if (!Array.isArray(teguran) || teguran.length > scoringRules.teguranMaks || !teguran.every((code) => typeof code === "string" && findingCode.test(code)) || new Set(teguran).size !== teguran.length) errors.push(`criteria.teguran berisi paling banyak ${scoringRules.teguranMaks} jenis teguran yang berbeda`);
  if (c.etika !== void 0 && c.etika !== null) {
    if (!(Number.isInteger(c.etika) && c.etika >= scoringRules.etikaMin && c.etika <= scoringRules.etikaMaks)) errors.push(`criteria.etika harus bilangan bulat ${scoringRules.etikaMin} sampai ${scoringRules.etikaMaksKiriman}`);
    else if (c.etika > etikaMaksKiriman) errors.push(etikaPlusDitolak);
    else if (Array.isArray(teguran) && teguran.length) errors.push("criteria.etika dan criteria.teguran tidak boleh diisi bersamaan");
  }
  if (!optionalCode(c.berat)) errors.push("criteria.berat tidak valid");
  if (!optionalCode(c.apresiasi)) errors.push("criteria.apresiasi tidak valid");
}
function checkGuideItem(item, pos, etikaMaksKiriman = scoringRules.etikaMaksKiriman) {
  const errors = [];
  if (!item || typeof item !== "object" || Array.isArray(item)) return ["penilaian tidak valid"];
  if (typeof item.evaluationId !== "string" || !uuid.test(item.evaluationId)) errors.push("evaluationId harus UUID");
  if (typeof item.guideId !== "string" || !guideId.test(item.guideId.trim())) errors.push("guideId tidak valid");
  if (typeof item.guideName !== "string" || !item.guideName.trim() || item.guideName.length > 200) errors.push("guideName wajib");
  if (Number(item.pos) !== pos) errors.push(`pos penilaian harus sama dengan pos tautan (Pos ${pos})`);
  if (typeof item.timestamp !== "string" || !/(Z|[+-]\d\d:\d\d)$/.test(item.timestamp) || isNaN(Date.parse(item.timestamp))) errors.push("timestamp harus ISO8601 dengan zona waktu");
  const c = item.criteria;
  if (!c || typeof c !== "object" || Array.isArray(c)) errors.push("criteria wajib");
  else {
    if (typeof c.idCard !== "boolean") errors.push("criteria.idCard harus Ya/Tidak");
    if (c.seragam !== void 0) checkNewCriteria(c, errors, etikaMaksKiriman);
    else {
      if (![-1, 1, 2].includes(c.uniform)) errors.push("criteria.uniform harus -1, 1, atau 2");
      if (c.etika !== void 0 && c.etika !== null) {
        if (!(Number.isInteger(c.etika) && c.etika >= -5 && c.etika <= 5)) errors.push(`criteria.etika harus bilangan bulat -5 sampai ${scoringRules.etikaMaksKiriman}`);
        else if (c.etika > etikaMaksKiriman) errors.push(etikaPlusDitolak);
      }
    }
  }
  if (item.petugasId !== void 0 && item.petugasId !== null && item.petugasId !== "" && (typeof item.petugasId !== "string" || !uuid.test(item.petugasId))) errors.push("petugasId tidak valid");
  if (item.catatan !== void 0 && item.catatan !== null && (typeof item.catatan !== "string" || item.catatan.length > 500)) errors.push("catatan maksimal 500 huruf");
  if (item.koreksiDari !== void 0 && item.koreksiDari !== null && item.koreksiDari !== "" && (typeof item.koreksiDari !== "string" || !uuid.test(item.koreksiDari) || item.koreksiDari === item.evaluationId)) errors.push("koreksiDari tidak valid");
  return errors;
}
var isoDay = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
var trimmedLength = (v) => typeof v === "string" ? v.trim().length : -1;
function checkGuestReportItem(item, pos) {
  const errors = [], R = guestReportRules;
  if (!item || typeof item !== "object" || Array.isArray(item)) return ["catatan tidak valid"];
  if (typeof item.evaluationId !== "string" || !uuid.test(item.evaluationId)) errors.push("evaluationId harus UUID");
  if (!guestReportPosKinds.includes(item.jenis)) errors.push("jenis harus review atau komplain");
  if (typeof item.guideId !== "string" || !guideId.test(item.guideId.trim())) errors.push("guideId tidak valid");
  if (typeof item.guideName !== "string" || !item.guideName.trim() || item.guideName.length > 200) errors.push("guideName wajib");
  if (Number(item.pos) !== pos) errors.push(`pos catatan harus sama dengan pos tautan (Pos ${pos})`);
  if (typeof item.timestamp !== "string" || !/(Z|[+-]\d\d:\d\d)$/.test(item.timestamp) || isNaN(Date.parse(item.timestamp))) errors.push("timestamp harus ISO8601 dengan zona waktu");
  if (typeof item.tanggal !== "string" || !isoDay.test(item.tanggal) || (/* @__PURE__ */ new Date(item.tanggal + "T00:00:00Z")).toISOString().slice(0, 10) !== item.tanggal) errors.push("tanggal kejadian tidak valid");
  if (typeof item.kode !== "string" || !findingCode.test(item.kode)) errors.push("jenis keluhan tidak valid");
  const keterangan = trimmedLength(item.keterangan);
  if (keterangan < R.keteranganMin || item.keterangan.length > R.keteranganMaks) errors.push(`keterangan wajib ${R.keteranganMin}\u2013${R.keteranganMaks} huruf`);
  if (item.jenis === "komplain") {
    const k = trimmedLength(item.kronologi);
    if (k < R.kronologiMin || item.kronologi.length > R.kronologiMaks) errors.push(`kronologi komplain wajib ${R.kronologiMin}\u2013${R.kronologiMaks} huruf`);
  } else if (item.kronologi !== void 0 && item.kronologi !== null && item.kronologi !== "" && (typeof item.kronologi !== "string" || item.kronologi.length > R.kronologiMaks)) errors.push("kronologi tidak valid");
  const w = item.wisatawan;
  if (w !== void 0 && w !== null && (typeof w !== "object" || Array.isArray(w) || !["nama", "asal", "kontak"].every((k) => w[k] === void 0 || w[k] === null || typeof w[k] === "string" && w[k].length <= R.wisatawanMaks))) errors.push(`data wisatawan maksimal ${R.wisatawanMaks} huruf per isian`);
  if (typeof item.petugasId !== "string" || !uuid.test(item.petugasId)) errors.push("nama petugas wajib dipilih");
  return errors;
}
var oneLine = (v) => typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
var cleanGuestReport = (item) => {
  const w = item.wisatawan || {};
  return {
    evaluationId: item.evaluationId,
    jenis: item.jenis,
    guideId: item.guideId.trim(),
    guideName: item.guideName.trim(),
    pos: Number(item.pos),
    timestamp: item.timestamp,
    tanggal: item.tanggal,
    kode: item.kode,
    keterangan: item.keterangan.trim(),
    kronologi: item.jenis === "komplain" ? item.kronologi.trim() : "",
    wisatawan: {
      nama: oneLine(w.nama),
      asal: oneLine(w.asal),
      kontak: oneLine(w.kontak)
    },
    petugasId: item.petugasId
  };
};
var cleanItem = (item) => {
  const c = item.criteria;
  const criteria = c.seragam !== void 0 ? {
    idCard: c.idCard,
    seragam: c.seragam,
    teguran: [...c.teguran || []],
    etika: Number.isInteger(c.etika) ? c.etika : null,
    berat: c.berat || null,
    apresiasi: c.apresiasi || null
  } : {
    idCard: c.idCard,
    uniform: c.uniform,
    etika: c.etika ?? 0
  };
  const out = {
    evaluationId: item.evaluationId,
    guideId: item.guideId.trim(),
    guideName: item.guideName.trim(),
    pos: Number(item.pos),
    timestamp: item.timestamp,
    criteria,
    catatan: typeof item.catatan === "string" ? item.catatan : ""
  };
  if (item.koreksiDari) out.koreksiDari = item.koreksiDari;
  if (c.seragam !== void 0 && item.petugasId) out.petugasId = item.petugasId;
  return out;
};
async function admitGuideForm(db, action, b) {
  assert(actions.includes(action), "Alamat tidak ditemukan.", 404);
  assert(b && typeof b === "object" && typeof b.token === "string" && /^[a-f0-9]{64}$/.test(b.token), invalidGuideLink, 404);
  const link = await one(db, "SELECT id,pos,label FROM guide_form_links WHERE token_hash=? AND is_active=1 AND revoked_at IS NULL", digest(b.token));
  assert(link, invalidGuideLink, 404);
  const pos = Number(link.pos), items = [], laporan = [], rejected = [];
  if (action === "submit") {
    assert((b.evaluations === void 0 || Array.isArray(b.evaluations)) && (b.laporan === void 0 || Array.isArray(b.laporan)) && submitCount(b) > 0, "Kiriman tidak berisi penilaian.", 400);
    assert(submitCount(b) <= guideFormLimits.batch, `Maksimal ${guideFormLimits.batch} penilaian per kiriman.`, 413);
    const seen = /* @__PURE__ */ new Set();
    const local = (item, errors) => rejected.push({
      evaluationId: typeof item?.evaluationId === "string" && uuid.test(item.evaluationId) ? item.evaluationId : null,
      errors,
      local: true
    });
    for (const item of b.evaluations || []) {
      const errors = checkGuideItem(item, pos, scoringRules.etikaMaks);
      if (!errors.length && seen.has(item.evaluationId)) errors.push("evaluationId ganda dalam satu kiriman");
      if (errors.length) {
        local(item, errors);
        continue;
      }
      seen.add(item.evaluationId);
      items.push(cleanItem(item));
    }
    for (const item of b.laporan || []) {
      const errors = checkGuestReportItem(item, pos);
      if (!errors.length && seen.has(item.evaluationId)) errors.push("evaluationId ganda dalam satu kiriman");
      if (errors.length) {
        local(item, errors);
        continue;
      }
      seen.add(item.evaluationId);
      laporan.push(cleanGuestReport(item));
    }
  }
  const allowed = await takeSlot(db, `guide-form\0${action}\0link\0${link.id}`, batchSize(action, b), guideFormLimits[action]);
  if (!allowed) return {
    limited: true
  };
  return {
    link: {
      id: link.id,
      pos,
      label: link.label || guidePosts[pos] || `Pos ${pos}`
    },
    items,
    laporan,
    rejected
  };
}
var guideFormContext = async (db, link) => ({
  pos: link.pos,
  label: link.label,
  serverTime: now(),
  guides: await formGuideList(db),
  penilaian: await formScoringContext(db)
});
async function submitGuideForm(db, admitted, nowMs = Date.now()) {
  const nilai = admitted.items.length ? await ingestGuideEvaluations(db, admitted.link, admitted.items, nowMs, {
    etikaMaksKiriman: scoringRules.etikaMaksKiriman
  }) : {
    accepted: [],
    rejected: []
  };
  const catatan = admitted.laporan?.length ? await ingestGuestReports(db, admitted.link, admitted.laporan, nowMs) : {
    accepted: [],
    rejected: []
  };
  return {
    accepted: [...nilai.accepted, ...catatan.accepted],
    rejected: [...nilai.rejected, ...catatan.rejected]
  };
}
var localReason = (errors) => {
  const text = (errors || []).join(" ");
  return /^pos (penilaian|catatan)/.test(text) ? "POS" : /timestamp/.test(text) ? "WAKTU" : "VALIDASI";
};
function ipFingerprint(clientIp, key) {
  return typeof key === "string" && key.length >= 32 ? createHmac("sha256", key).update(String(clientIp)).digest("hex") : null;
}
async function recordGuideFormResult(db, admitted, result, ipHash) {
  const stamp = now(), link = admitted.link;
  await run(db, "DELETE FROM guide_form_submissions WHERE received_at<?", new Date(Date.now() - guideFormLimits.retentionDays * 864e5).toISOString());
  const rows = [...result.accepted.map((a) => [a.evaluationId, a.duplicate ? "DUPLICATE" : "ACCEPTED", null]), ...admitted.rejected.filter((r) => r.evaluationId).map((r) => [r.evaluationId, "REJECTED", localReason(r.errors)]), ...result.rejected.map((r) => [r.evaluationId, "REJECTED", r.reason])];
  for (const [evaluationId, outcome, reason] of rows) if (typeof evaluationId === "string" && uuid.test(evaluationId)) await insert(db, "guide_form_submissions", {
    link_id: link.id,
    pos: link.pos,
    evaluation_id: evaluationId.toLowerCase(),
    outcome,
    reason,
    received_at: stamp,
    ip_hmac: ipHash
  });
  return rows.length;
}
function guideFormReceipt(admitted, result) {
  return {
    accepted: result.accepted.map((a) => ({
      evaluationId: a.evaluationId,
      synced: true,
      duplicate: a.duplicate === true,
      ...Number.isInteger(a.etika) ? {
        etika: a.etika
      } : {}
    })),
    rejected: [...admitted.rejected.map(({ local, ...r }) => r), ...result.rejected.map(({ reason, ...r }) => r)],
    serverTime: now()
  };
}

// supabase/functions/_shared/portal/visit-sheets.mjs
import { createHash as createHash2, randomUUID as randomUUID2 } from "node:crypto";
var visitSheetLegacyColumns = 13;
var visitSheetHeader = Object.freeze(["evaluationId", "timestamp", "pos", "guideId", "guideName", "uniform", "idCard", "review", "etika", "catatan", "receivedAt", "koreksiDari", "status", "versi", "seragam", "teguran", "pelanggaranBerat", "apresiasi", "petugas", "nilai"]);
var columnLetter = (n) => {
  let out = "";
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) out = String.fromCharCode(65 + (x - 1) % 26) + out;
  return out;
};
var lastColumn = columnLetter(visitSheetHeader.length);
var visitSheetLimits = Object.freeze({
  batchRows: 500,
  dirtyRows: 200,
  verifyRows: 3e3,
  rangesPerRead: 40,
  growRows: 1e3,
  throttleSeconds: 20,
  retentionEveryHours: 20,
  runs: Object.freeze({
    manual: {
      budgetMs: 2e4,
      leaseSeconds: 45
    },
    auto: {
      budgetMs: 6e4,
      leaseSeconds: 90
    }
  })
});
var columnWidths = [290, 190, 50, 90, 200, 80, 70, 70, 70, 240, 190, 290, 80, 60, 120, 220, 160, 140, 180, 60];
var sheetsApi = "https://sheets.googleapis.com/v4/spreadsheets";
var driveApi = "https://www.googleapis.com/drive/v3/files";
var tokenApi = "https://oauth2.googleapis.com/token";
var folderMime = "application/vnd.google-apps.folder";
var spreadsheetMime = "application/vnd.google-apps.spreadsheet";
var kunjunganFolder = "SPH-Portal-Kunjungan";
var driveIdPattern = /^[A-Za-z0-9_-]{8,200}$/;
var evaluationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var sheetAccessTokens = /* @__PURE__ */ new Map();
var guideNotes = ["Penilaian Guide \u2014 salinan otomatis dari SPH Portal (modul Pengelolaan Kunjungan).", "Satu tab per bulan, tanggal menurut WITA. Kolom A\u2013M sama dengan tab Evaluations aplikasi NilaiGuide lama.", "Kolom N\u2013T: penilaian versi 2. nilai = 100 \u2212 potongan menurut aturan bulan itu + Etika (kolom etika, \u221210 sampai +10). Kolom teguran hanya terisi pada formulir lama 2.2; tiap teguran dihitung Etika \u22121. Baris cara lama (versi kosong) dihitung portal dengan pemetaan: ID 0 = tanpa ID, Uniform \u22121 = tidak berseragam, Etika apa adanya.", 'Baris berstatus "diganti" adalah penilaian yang dikoreksi petugas pos dan tidak ikut dihitung.', "Jangan mengurutkan, menyisipkan, atau menghapus baris di tab bulanan: portal menulis ke posisi baris yang dicatatnya.", "Untuk mengolah data, gunakan Data \u2192 Tampilan filter, atau salin tab ke spreadsheet lain.", `Portal menyimpan rincian penilaian ${visitRules.retensiHari / 7} minggu terakhir; rincian yang lebih lama hanya ada di spreadsheet ini.`];
function visitSheetConfig(env = {}) {
  const value = (name) => typeof env[name] === "string" ? env[name].trim() : "";
  const config = {
    folder: value("GOOGLE_DRIVE_FOLDER_ID"),
    clientId: value("GOOGLE_DRIVE_CLIENT_ID"),
    clientSecret: value("GOOGLE_DRIVE_CLIENT_SECRET"),
    refreshToken: value("GOOGLE_DRIVE_REFRESH_TOKEN")
  };
  return {
    ...config,
    configured: Boolean(config.clientId && config.clientSecret && config.refreshToken && driveIdPattern.test(config.folder))
  };
}
function visitSheetValues(r, ruleOf) {
  const base = [r.id, r.evaluated_at, Number(r.pos), r.guide_id, r.guide_name, Number(r.uniform), Number(r.id_card), Number(r.review), Number(r.etika), r.catatan || "", r.received_at, r.koreksi_dari || "", r.status];
  if (Number(r.versi) !== 2) return [...base, "", "", "", "", "", "", ""];
  return [...base, 2, seragamLabels[r.seragam] || r.seragam, r.teguran || "", r.berat || "", r.apresiasi || "", r.petugas_nama || "", visitScoreOf(r, ruleOf)];
}
var sameSheetRow = (cells, expected) => Array.isArray(cells) && expected.every((v, i) => typeof v === "number" ? Number(cells[i]) === v && cells[i] !== "" && cells[i] !== void 0 : String(cells[i] ?? "") === v);
var quoteTab = (title) => `'${title}'`;
var monthOfDay = (day) => day.slice(0, 7);
var knownSheetReasons = /* @__PURE__ */ new Set(["invalid_grant", "invalid_client", "unauthorized_client", "access_denied", "SERVICE_DISABLED", "accessNotConfigured", "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficientPermissions", "PERMISSION_DENIED", "insufficientFilePermissions", "appNotAuthorizedToFile", "notFound", "NOT_FOUND", "storageQuotaExceeded", "RATE_LIMIT_EXCEEDED", "rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded", "RESOURCE_EXHAUSTED", "UNAUTHENTICATED", "INVALID_ARGUMENT", "badRequest", "FAILED_PRECONDITION"]);
async function sheetErrorReason(response) {
  const reader = response.body?.getReader();
  if (!reader) return "unknown";
  const chunks = [];
  let size = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16384) {
        await reader.cancel();
        return "unknown";
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
    const body = JSON.parse(new TextDecoder().decode(bytes)), e = body?.error;
    const candidates = typeof e === "string" ? [e] : [...Array.isArray(e?.details) ? e.details.map((d) => d?.reason) : [], ...Array.isArray(e?.errors) ? e.errors.map((x) => x?.reason) : [], e?.status];
    return candidates.find((r) => knownSheetReasons.has(r)) || "unknown";
  } catch {
    return "unknown";
  } finally {
    reader.releaseLock();
  }
}
function sheetFailure(stage, status, reason) {
  let message;
  if (reason === "invalid_grant") message = "Koneksi Google portal perlu dihubungkan ulang: token akses kedaluwarsa atau dicabut.";
  else if (["invalid_client", "unauthorized_client"].includes(reason)) message = "Konfigurasi OAuth Google portal tidak valid.";
  else if (["SERVICE_DISABLED", "accessNotConfigured"].includes(reason)) message = stage.startsWith("drive") ? "Google Drive API belum aktif untuk koneksi portal." : "Google Sheets API belum aktif di project Google Cloud milik OAuth client SPH Portal.";
  else if (["ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficientPermissions", "access_denied"].includes(reason)) message = "Izin token Google portal belum mencakup pengelolaan spreadsheet di Drive.";
  else if (["insufficientFilePermissions", "appNotAuthorizedToFile", "PERMISSION_DENIED"].includes(reason)) message = "Aplikasi belum diizinkan mengubah folder atau spreadsheet penilaian guide.";
  else if (["notFound", "NOT_FOUND"].includes(reason) || status === 404) message = stage.startsWith("sheet") ? "Spreadsheet penilaian guide tidak ditemukan (mungkin terhapus). Pulihkan dari Sampah Drive; penyalinan dan penghapusan 6 minggu ditahan sampai spreadsheet kembali." : "Folder Google Drive portal tidak ditemukan atau belum dapat diakses.";
  else if (reason === "storageQuotaExceeded") message = "Penyimpanan Google Drive portal penuh.";
  else if (["RATE_LIMIT_EXCEEDED", "rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded", "RESOURCE_EXHAUSTED"].includes(reason) || status === 429) message = "Batas penggunaan Google tercapai. Penyalinan dicoba lagi nanti.";
  else if (reason === "network_error") message = "Google belum dapat dihubungi. Penyalinan dicoba lagi nanti.";
  else if (reason === "budget") message = "Waktu penyalinan habis; sisanya disalin pada percobaan berikutnya.";
  else message = `Google menolak penyalinan penilaian (tahap ${stage}, HTTP ${status || "\u2014"}).`;
  return new AppError(503, message, {
    service: "google_sheets",
    stage,
    upstream_status: status ?? null,
    reason
  });
}
function sheetClient(config, fetchImpl, deadline, tokenCache) {
  const injected = typeof fetchImpl === "function";
  const send = injected ? fetchImpl : globalThis.fetch.bind(globalThis);
  const cache = tokenCache === void 0 ? injected ? null : sheetAccessTokens : tokenCache;
  const cacheKey = createHash2("sha256").update(JSON.stringify([config.clientId, config.clientSecret, config.refreshToken])).digest("hex");
  let access, pending;
  async function sheetCall(url, init, stage) {
    const left = deadline - Date.now();
    if (left < 5e3) throw sheetFailure(stage, null, "budget");
    let response;
    try {
      response = await send(url, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(15e3, left))
      });
    } catch {
      throw sheetFailure(stage, null, "network_error");
    }
    if (!response.ok) {
      if (response.status === 401 && stage !== "token") {
        access = void 0;
        cache?.delete(cacheKey);
      }
      throw sheetFailure(stage, response.status, await sheetErrorReason(response));
    }
    return response.json();
  }
  async function sheetAccessToken() {
    if (access) return access;
    const saved = cache?.get(cacheKey);
    if (saved && saved.expiresAt > Date.now()) {
      access = saved.access;
      return access;
    }
    if (!pending) pending = (async () => {
      const j = await sheetCall(tokenApi, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: config.clientId,
          client_secret: config.clientSecret,
          refresh_token: config.refreshToken
        }).toString()
      }, "token");
      assert(typeof j.access_token === "string" && j.access_token.length > 0 && j.access_token.length < 8192, "Koneksi Google portal belum dapat diakses.", 503);
      access = j.access_token;
      const lifetime = Math.min(Number(j.expires_in), 3600);
      if (cache && Number.isFinite(lifetime) && lifetime > 60) {
        for (const [key, item] of cache) if (item.expiresAt <= Date.now()) cache.delete(key);
        if (cache.size >= 4 && !cache.has(cacheKey)) cache.delete(cache.keys().next().value);
        cache.set(cacheKey, {
          access,
          expiresAt: Date.now() + (lifetime - 60) * 1e3
        });
      }
      return access;
    })();
    try {
      return await pending;
    } finally {
      pending = void 0;
    }
  }
  const sheetAuthed = async (url, init, stage) => await sheetCall(url, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${await sheetAccessToken()}`
    }
  }, stage);
  return {
    token: sheetAccessToken,
    read: async (url, stage) => await sheetAuthed(url, {
      method: "GET",
      headers: {}
    }, stage),
    write: async (url, body, stage) => await sheetAuthed(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    }, stage)
  };
}
async function visitSheetStatus(db, nowMs = Date.now()) {
  const s = await one(db, "SELECT * FROM visit_sheet_state WHERE id=1") || {};
  const c = await one(db, "SELECT count(*) AS total,count(*) FILTER(WHERE sheet_row IS NULL) AS pending,count(*) FILTER(WHERE sheet_dirty=1) AS dirty,min(received_at) FILTER(WHERE sheet_row IS NULL) AS oldest FROM visit_evaluations");
  const etikaPending = await one(db, "SELECT count(*) AS n FROM visit_sheet_tabs WHERE etika_next_row<next_row");
  const files = (await all(db, "SELECT year,spreadsheet_id FROM visit_sheet_files ORDER BY year DESC")).map((f) => ({
    year: Number(f.year),
    url: `https://docs.google.com/spreadsheets/d/${f.spreadsheet_id}/edit`
  }));
  return {
    rows: Number(c.total),
    pending: Number(c.pending),
    dirty: Number(c.dirty),
    etika_pending_tabs: Number(etikaPending.n),
    oldest_pending_at: c.oldest || null,
    running: Boolean(s.lease_until && Date.parse(s.lease_until) > nowMs),
    last_attempt_at: s.last_attempt_at || null,
    last_success_at: s.last_success_at || null,
    last_error: s.last_error || null,
    last_error_at: s.last_error_at || null,
    last_retention_at: s.last_retention_at || null,
    folded_through: s.folded_through || null,
    folder_url: s.folder_id ? `https://drive.google.com/drive/folders/${s.folder_id}` : null,
    files,
    retention_days: visitRules.retensiHari,
    max_age_days: visitRules.umurMaksHari
  };
}
async function takeSheetLease(db, owner, nowMs, leaseSeconds, throttleSeconds) {
  const stamp = new Date(nowMs).toISOString(), s = await one(db, "SELECT lease_until,last_attempt_at FROM visit_sheet_state WHERE id=1");
  if (s.lease_until && s.lease_until > stamp) return {
    ok: false,
    busy: true,
    retry_after_ms: Date.parse(s.lease_until) - nowMs
  };
  if (throttleSeconds && s.last_attempt_at && Date.parse(s.last_attempt_at) > nowMs - throttleSeconds * 1e3) return {
    ok: false,
    throttled: true,
    retry_after_ms: Date.parse(s.last_attempt_at) + throttleSeconds * 1e3 - nowMs
  };
  const changed = await run(db, "UPDATE visit_sheet_state SET lease_owner=?,lease_until=?,last_attempt_at=?,updated_at=? WHERE id=1 AND (lease_until IS NULL OR lease_until<=?)", owner, new Date(nowMs + leaseSeconds * 1e3).toISOString(), stamp, stamp, stamp);
  return changed.changes === 1 ? {
    ok: true
  } : {
    ok: false,
    busy: true,
    retry_after_ms: 5e3
  };
}
async function holdSheetLease(db, owner) {
  const s = await one(db, "SELECT lease_owner,lease_until FROM visit_sheet_state WHERE id=1");
  assert(s && s.lease_owner === owner && s.lease_until > now(), "Penyalinan spreadsheet diambil alih proses lain.", 409);
}
async function finishSheetRun(db, owner, error, keepLease) {
  const stamp = now();
  if (!error) {
    await run(db, "UPDATE visit_sheet_state SET last_success_at=?,last_error=NULL,last_error_at=NULL,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=1 AND lease_owner=?", stamp, stamp, owner);
    return;
  }
  if (keepLease) await run(db, "UPDATE visit_sheet_state SET last_error=?,last_error_at=?,updated_at=? WHERE id=1 AND lease_owner=?", error.slice(0, 300), stamp, stamp, owner);
  else await run(db, "UPDATE visit_sheet_state SET last_error=?,last_error_at=?,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=1 AND lease_owner=?", error.slice(0, 300), stamp, stamp, owner);
}
var chunked = (items, size) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};
function groupBy(items, key) {
  const map = /* @__PURE__ */ new Map();
  for (const item of items) {
    const k = key(item);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(item);
  }
  return map;
}
async function kunjunganFolderId(ctx) {
  const { google, config } = ctx;
  const url = new URL(driveApi);
  url.searchParams.set("q", `'${config.folder}' in parents and trashed = false and mimeType = '${folderMime}' and appProperties has { key='sph_portal' and value='v1' } and appProperties has { key='sph_module' and value='kunjungan' }`);
  url.searchParams.set("fields", "files(id,parents,trashed,mimeType,appProperties)");
  url.searchParams.set("pageSize", "10");
  url.searchParams.set("orderBy", "createdTime");
  const listing = await google.read(url.href, "drive-folder");
  const found = (listing.files || []).find((f) => driveIdPattern.test(f.id || "") && f.trashed === false && f.mimeType === folderMime && f.parents?.[0] === config.folder);
  if (found) return found.id;
  const created = await google.write(`${driveApi}?fields=id,parents,trashed,mimeType`, {
    name: kunjunganFolder,
    mimeType: folderMime,
    parents: [config.folder],
    appProperties: {
      sph_portal: "v1",
      sph_module: "kunjungan"
    }
  }, "drive-folder");
  assert(driveIdPattern.test(created.id || "") && created.mimeType === folderMime && created.parents?.[0] === config.folder, "Folder SPH-Portal-Kunjungan belum dapat diverifikasi.", 503);
  return created.id;
}
async function yearSpreadsheet(ctx, year) {
  const { google, runTx } = ctx;
  const folderId = await kunjunganFolderId(ctx);
  const url = new URL(driveApi);
  url.searchParams.set("q", `'${folderId}' in parents and trashed = false and mimeType = '${spreadsheetMime}' and appProperties has { key='sph_kind' and value='penilaian-guide' } and appProperties has { key='sph_year' and value='${year}' }`);
  url.searchParams.set("fields", "files(id,trashed,mimeType)");
  url.searchParams.set("pageSize", "10");
  url.searchParams.set("orderBy", "createdTime");
  const listing = await google.read(url.href, "drive-file");
  let id = (listing.files || []).find((f) => driveIdPattern.test(f.id || "") && f.trashed === false && f.mimeType === spreadsheetMime)?.id;
  if (!id) {
    const created = await google.write(`${driveApi}?fields=id,mimeType,parents`, {
      name: `Penilaian Guide ${year}`,
      mimeType: spreadsheetMime,
      parents: [folderId],
      appProperties: {
        sph_portal: "v1",
        sph_module: "kunjungan",
        sph_kind: "penilaian-guide",
        sph_year: String(year)
      }
    }, "drive-file");
    assert(driveIdPattern.test(created.id || "") && created.mimeType === spreadsheetMime, "Spreadsheet penilaian belum dapat diverifikasi.", 503);
    id = created.id;
  }
  const meta = await sheetTabs(ctx, id);
  if (!meta.some((s) => s.title === "Petunjuk") && meta.length === 1 && !/^\d{4}-\d{2}$/.test(meta[0].title)) {
    await google.write(`${sheetsApi}/${encodeURIComponent(id)}:batchUpdate`, {
      requests: [{
        updateSheetProperties: {
          properties: {
            sheetId: meta[0].sheetId,
            title: "Petunjuk",
            gridProperties: {
              rowCount: guideNotes.length + 2,
              columnCount: 1
            }
          },
          fields: "title,gridProperties.rowCount,gridProperties.columnCount"
        }
      }, {
        updateCells: {
          range: {
            sheetId: meta[0].sheetId,
            startRowIndex: 0,
            endRowIndex: guideNotes.length,
            startColumnIndex: 0,
            endColumnIndex: 1
          },
          rows: guideNotes.map((text, i) => ({
            values: [{
              userEnteredValue: {
                stringValue: text
              },
              userEnteredFormat: {
                textFormat: {
                  bold: i === 0
                },
                wrapStrategy: "WRAP"
              }
            }]
          })),
          fields: "userEnteredValue,userEnteredFormat(textFormat,wrapStrategy)"
        }
      }, {
        updateDimensionProperties: {
          range: {
            sheetId: meta[0].sheetId,
            dimension: "COLUMNS",
            startIndex: 0,
            endIndex: 1
          },
          properties: {
            pixelSize: 820
          },
          fields: "pixelSize"
        }
      }]
    }, "sheet-structure");
  }
  return runTx(async (db) => {
    await holdSheetLease(db, ctx.owner);
    await run(db, "INSERT INTO visit_sheet_files(year,spreadsheet_id,created_at) VALUES(?,?,?) ON CONFLICT(year) DO NOTHING", year, id, now());
    await run(db, "UPDATE visit_sheet_state SET folder_id=?,updated_at=? WHERE id=1", folderId, now());
    return await one(db, "SELECT * FROM visit_sheet_files WHERE year=?", year);
  });
}
async function sheetTabs(ctx, spreadsheetId) {
  const meta = await ctx.google.read(`${sheetsApi}/${encodeURIComponent(spreadsheetId)}?fields=${encodeURIComponent("sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))")}`, "sheet-meta");
  return (meta.sheets || []).map((s) => ({
    sheetId: Number(s.properties?.sheetId),
    title: String(s.properties?.title || ""),
    rowCount: Number(s.properties?.gridProperties?.rowCount || 0),
    columnCount: Number(s.properties?.gridProperties?.columnCount || 0)
  }));
}
function monthTabRequests(title, sheetId, rows) {
  return [{
    addSheet: {
      properties: {
        sheetId,
        title,
        gridProperties: {
          rowCount: rows,
          columnCount: visitSheetHeader.length,
          frozenRowCount: 1
        }
      }
    }
  }, {
    updateCells: {
      range: {
        sheetId,
        startRowIndex: 0,
        endRowIndex: 1,
        startColumnIndex: 0,
        endColumnIndex: visitSheetHeader.length
      },
      rows: [{
        values: visitSheetHeader.map((h) => ({
          userEnteredValue: {
            stringValue: h
          },
          userEnteredFormat: {
            textFormat: {
              bold: true
            },
            backgroundColor: {
              red: 0.93,
              green: 0.95,
              blue: 0.97
            }
          }
        }))
      }],
      fields: "userEnteredValue,userEnteredFormat(textFormat,backgroundColor)"
    }
  }, ...columnWidths.map((pixelSize, i) => ({
    updateDimensionProperties: {
      range: {
        sheetId,
        dimension: "COLUMNS",
        startIndex: i,
        endIndex: i + 1
      },
      properties: {
        pixelSize
      },
      fields: "pixelSize"
    }
  })), {
    addProtectedRange: {
      protectedRange: {
        range: {
          sheetId
        },
        description: "Dikelola SPH Portal \u2014 jangan mengurutkan, menyisipkan, atau menghapus baris.",
        warningOnly: true
      }
    }
  }];
}
function widenTabRequests(sheet) {
  const start = sheet.columnCount, add = visitSheetHeader.length - start;
  if (add <= 0) return [];
  return [{
    appendDimension: {
      sheetId: sheet.sheetId,
      dimension: "COLUMNS",
      length: add
    }
  }, {
    updateCells: {
      range: {
        sheetId: sheet.sheetId,
        startRowIndex: 0,
        endRowIndex: 1,
        startColumnIndex: start,
        endColumnIndex: visitSheetHeader.length
      },
      rows: [{
        values: visitSheetHeader.slice(start).map((h) => ({
          userEnteredValue: {
            stringValue: h
          },
          userEnteredFormat: {
            textFormat: {
              bold: true
            },
            backgroundColor: {
              red: 0.93,
              green: 0.95,
              blue: 0.97
            }
          }
        }))
      }],
      fields: "userEnteredValue,userEnteredFormat(textFormat,backgroundColor)"
    }
  }, ...columnWidths.slice(start).map((pixelSize, i) => ({
    updateDimensionProperties: {
      range: {
        sheetId: sheet.sheetId,
        dimension: "COLUMNS",
        startIndex: start + i,
        endIndex: start + i + 1
      },
      properties: {
        pixelSize
      },
      fields: "pixelSize"
    }
  }))];
}
async function addMonthTabs(ctx, file, meta, titles, pendingByTab) {
  const { runTx } = ctx, used = new Set(meta.map((s) => s.sheetId)), requests = [], added = [];
  for (const title of titles) {
    let sheetId = Number(title.replace("-", ""));
    while (used.has(sheetId)) sheetId++;
    used.add(sheetId);
    const rows = Math.max(visitSheetLimits.growRows, (pendingByTab.get(title)?.length || 0) + 1);
    requests.push(...monthTabRequests(title, sheetId, rows));
    added.push({
      title,
      sheetId,
      rows
    });
  }
  await ctx.google.write(`${sheetsApi}/${encodeURIComponent(file.spreadsheet_id)}:batchUpdate`, {
    requests
  }, "sheet-structure");
  await runTx(async (db) => {
    await holdSheetLease(db, ctx.owner);
    const stamp = now();
    for (const t of added) {
      await run(db, "UPDATE visit_evaluations SET sheet_tab=NULL,sheet_row=NULL,sheet_dirty=0,sheet_verified_at=NULL WHERE sheet_tab=?", t.title);
      await run(db, `INSERT INTO visit_sheet_tabs(title,year,sheet_id,next_row,row_count,created_at,updated_at) VALUES(?,?,?,2,?,?,?)
    ON CONFLICT(title) DO UPDATE SET year=excluded.year,sheet_id=excluded.sheet_id,next_row=2,etika_next_row=2,row_count=excluded.row_count,updated_at=excluded.updated_at`, t.title, Number(file.year), t.sheetId, t.rows, stamp, stamp);
    }
  });
  return added.length;
}
async function rescanMonthTab(ctx, file, tab) {
  const { runTx } = ctx, range = encodeURIComponent(`${quoteTab(tab.title)}!A2:A${Math.max(2, tab.rowCount)}`);
  const data = await ctx.google.read(`${sheetsApi}/${encodeURIComponent(file.spreadsheet_id)}/values/${range}?majorDimension=COLUMNS&valueRenderOption=UNFORMATTED_VALUE`, "sheet-read");
  const column = (data.values?.[0] || []).map((v) => String(v ?? "").trim().toLowerCase());
  let last = 1;
  const found = /* @__PURE__ */ new Map();
  column.forEach((v, i) => {
    if (!v) return;
    last = i + 2;
    if (evaluationIdPattern.test(v) && !found.has(v)) found.set(v, i + 2);
  });
  await runTx(async (db) => {
    await holdSheetLease(db, ctx.owner);
    const stamp = now();
    await run(db, "UPDATE visit_evaluations SET sheet_tab=NULL,sheet_row=NULL,sheet_dirty=0,sheet_verified_at=NULL WHERE sheet_tab=?", tab.title);
    const ids = (await all(db, "SELECT id FROM visit_evaluations WHERE wita_date>=? AND wita_date<=?", `${tab.title}-01`, `${tab.title}-31`)).map((r) => r.id).filter((id) => found.has(id));
    for (const part of chunked(ids, 200)) await run(db, `UPDATE visit_evaluations SET sheet_tab=?,sheet_row=CAST(v.column2 AS INTEGER),sheet_dirty=1,sheet_verified_at=NULL
   FROM (VALUES ${part.map(() => "(?,?)").join(",")}) AS v WHERE visit_evaluations.id=v.column1 AND visit_evaluations.sheet_row IS NULL`, tab.title, ...part.flatMap((id) => [id, String(found.get(id))]));
    await run(db, `INSERT INTO visit_sheet_tabs(title,year,sheet_id,next_row,row_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?)
   ON CONFLICT(title) DO UPDATE SET year=excluded.year,sheet_id=excluded.sheet_id,next_row=excluded.next_row,etika_next_row=2,row_count=excluded.row_count,updated_at=excluded.updated_at`, tab.title, Number(file.year), tab.sheetId, last + 1, tab.rowCount, stamp, stamp);
  });
  return found.size;
}
async function copyRound(ctx, summary) {
  const { google, runTx } = ctx, writtenBefore = summary.written + summary.rewritten;
  const work = await runTx(async (db) => ({
    pending: await all(db, "SELECT * FROM visit_evaluations WHERE sheet_row IS NULL ORDER BY received_at,id LIMIT ?", visitSheetLimits.batchRows),
    dirty: await all(db, "SELECT * FROM visit_evaluations WHERE sheet_dirty=1 ORDER BY sheet_tab,sheet_row LIMIT ?", visitSheetLimits.dirtyRows),
    files: await all(db, "SELECT * FROM visit_sheet_files"),
    tabs: await all(db, "SELECT * FROM visit_sheet_tabs"),
    ruleOf: await scoreRuleFinder(db)
  }));
  if (!work.pending.length && !work.dirty.length) return {
    more: false,
    structural: false
  };
  const sheetRow = (r) => visitSheetValues(r, work.ruleOf);
  const pendingByTab = groupBy(work.pending, (r) => monthOfDay(r.wita_date)), dirtyByTab = groupBy(work.dirty, (r) => r.sheet_tab);
  const tabRows = new Map(work.tabs.map((t) => [t.title, t])), files = new Map(work.files.map((f) => [Number(f.year), f]));
  const titles = [.../* @__PURE__ */ new Set([...pendingByTab.keys(), ...dirtyByTab.keys()])].sort();
  let structural = false;
  for (const year of [...new Set(titles.map((t) => Number(t.slice(0, 4))))]) {
    const file = files.get(year) || await yearSpreadsheet(ctx, year);
    const meta = await sheetTabs(ctx, file.spreadsheet_id), yearTitles = titles.filter((t) => t.startsWith(`${year}-`));
    const missing = [], grow = [], widen = [];
    let changed = false;
    for (const title of yearTitles) {
      const sheet = meta.find((s) => s.title === title), known = tabRows.get(title);
      if (!sheet) {
        missing.push(title);
        continue;
      }
      if (!known || Number(known.sheet_id) !== sheet.sheetId) {
        await rescanMonthTab(ctx, file, {
          ...sheet,
          title
        });
        summary.rescanned++;
        changed = true;
        continue;
      }
      const needed = Number(known.next_row) + (pendingByTab.get(title)?.length || 0) - 1;
      if (needed > sheet.rowCount) grow.push({
        title,
        sheetId: sheet.sheetId,
        add: Math.max(visitSheetLimits.growRows, needed - sheet.rowCount),
        rowCount: sheet.rowCount
      });
      if (sheet.columnCount < visitSheetHeader.length) widen.push(sheet);
    }
    if (missing.length) {
      await addMonthTabs(ctx, file, meta, missing, pendingByTab);
      changed = true;
    }
    if (changed) {
      structural = true;
      continue;
    }
    const rewrites = yearTitles.flatMap((t) => dirtyByTab.get(t) || []);
    if (rewrites.length) {
      const cells = [];
      for (const part of chunked(rewrites, visitSheetLimits.rangesPerRead)) {
        const url = new URL(`${sheetsApi}/${encodeURIComponent(file.spreadsheet_id)}/values:batchGet`);
        for (const r of part) url.searchParams.append("ranges", `${quoteTab(r.sheet_tab)}!A${r.sheet_row}`);
        url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
        const data2 = await google.read(url.href, "sheet-read");
        part.forEach((r, i) => cells.push(String(data2.valueRanges?.[i]?.values?.[0]?.[0] ?? "").trim().toLowerCase()));
      }
      const moved = [...new Set(rewrites.filter((r, i) => cells[i] !== r.id).map((r) => r.sheet_tab))];
      if (moved.length) {
        for (const title of moved) {
          const sheet = meta.find((s) => s.title === title);
          await rescanMonthTab(ctx, file, {
            ...sheet,
            title
          });
          summary.rescanned++;
        }
        structural = true;
        continue;
      }
    }
    if (grow.length || widen.length) {
      await google.write(`${sheetsApi}/${encodeURIComponent(file.spreadsheet_id)}:batchUpdate`, {
        requests: [...grow.map((g) => ({
          appendDimension: {
            sheetId: g.sheetId,
            dimension: "ROWS",
            length: g.add
          }
        })), ...widen.flatMap(widenTabRequests)]
      }, "sheet-structure");
      if (grow.length) await runTx(async (db) => {
        await holdSheetLease(db, ctx.owner);
        for (const g of grow) await run(db, "UPDATE visit_sheet_tabs SET row_count=?,updated_at=? WHERE title=?", g.rowCount + g.add, now(), g.title);
      });
      summary.widened += widen.length;
    }
    const data = [], placed = [], nextRows = [];
    for (const title of yearTitles) {
      const rows = pendingByTab.get(title) || [];
      if (!rows.length) continue;
      const start = Number(tabRows.get(title).next_row);
      data.push({
        range: `${quoteTab(title)}!A${start}:${lastColumn}${start + rows.length - 1}`,
        majorDimension: "ROWS",
        values: rows.map(sheetRow)
      });
      rows.forEach((r, i) => placed.push({
        id: r.id,
        title,
        row: start + i,
        status: r.status
      }));
      nextRows.push([title, start + rows.length]);
    }
    for (const r of rewrites) data.push({
      range: `${quoteTab(r.sheet_tab)}!A${r.sheet_row}:${lastColumn}${r.sheet_row}`,
      majorDimension: "ROWS",
      values: [sheetRow(r)]
    });
    ctx.writing = true;
    await google.write(`${sheetsApi}/${encodeURIComponent(file.spreadsheet_id)}/values:batchUpdate`, {
      valueInputOption: "RAW",
      data
    }, "sheet-write");
    const stamp = now();
    await runTx(async (db) => {
      await holdSheetLease(db, ctx.owner);
      for (const [title, list] of groupBy(placed, (p) => p.title)) for (const part of chunked(list, 150)) await run(db, `UPDATE visit_evaluations SET sheet_tab=?,sheet_row=CAST(v.column2 AS INTEGER),sheet_synced_at=?,sheet_verified_at=NULL,
    sheet_dirty=CASE WHEN visit_evaluations.status=v.column3 THEN 0 ELSE 1 END FROM (VALUES ${part.map(() => "(?,?,?)").join(",")}) AS v WHERE visit_evaluations.id=v.column1 AND visit_evaluations.sheet_row IS NULL`, title, stamp, ...part.flatMap((p) => [p.id, String(p.row), p.status]));
      for (const r of rewrites) await run(db, "UPDATE visit_evaluations SET sheet_synced_at=?,sheet_verified_at=NULL,sheet_dirty=CASE WHEN status=? THEN 0 ELSE 1 END WHERE id=? AND sheet_tab=? AND sheet_row=?", stamp, r.status, r.id, r.sheet_tab, r.sheet_row);
      for (const [title, next] of nextRows) await run(db, `UPDATE visit_sheet_tabs SET etika_next_row=CASE WHEN etika_next_row=next_row THEN ? ELSE etika_next_row END,
    next_row=?,updated_at=? WHERE title=?`, next, next, stamp, title);
    });
    ctx.writing = false;
    summary.written += placed.length;
    summary.rewritten += rewrites.length;
  }
  return {
    more: structural || summary.written + summary.rewritten > writtenBefore,
    structural
  };
}
async function reconcileSheetEtika(ctx, summary, deadline) {
  const { runTx, google } = ctx;
  const work = await runTx(async (db) => ({
    tabs: await all(db, `SELECT t.*,f.spreadsheet_id FROM visit_sheet_tabs t JOIN visit_sheet_files f ON f.year=t.year
   WHERE t.etika_next_row<t.next_row ORDER BY t.title`),
    ruleOf: await scoreRuleFinder(db)
  }));
  const books = /* @__PURE__ */ new Map();
  for (const tab of work.tabs) {
    if (Date.now() + 3e3 >= deadline) return;
    if (!books.has(tab.spreadsheet_id)) {
      books.set(tab.spreadsheet_id, await sheetTabs(ctx, tab.spreadsheet_id));
    }
    const sheet = books.get(tab.spreadsheet_id).find((s) => s.title === tab.title && s.sheetId === Number(tab.sheet_id));
    assert(sheet, `Tab ${tab.title} berubah atau hilang. Pulihkan tab sebelum menyamakan nilai Etika.`, 503);
    const root = `${sheetsApi}/${encodeURIComponent(tab.spreadsheet_id)}`;
    const title = quoteTab(tab.title), last = Number(tab.next_row) - 1;
    const first = Number(tab.etika_next_row);
    const width = Math.min(visitSheetHeader.length, sheet.columnCount);
    const scannedLast = Math.min(last, sheet.rowCount);
    const advance = (next) => runTx(async (db) => {
      await holdSheetLease(db, ctx.owner);
      await run(db, "UPDATE visit_sheet_tabs SET etika_next_row=? WHERE title=? AND sheet_id=?", next, tab.title, sheet.sheetId);
    });
    assert(sheet.rowCount >= last, `Jumlah baris tab ${tab.title} berubah. Pulihkan tab sebelum menyamakan nilai Etika.`, 503);
    if (width === visitSheetLegacyColumns) {
      await advance(last + 1);
      continue;
    }
    assert(width === visitSheetHeader.length, `Kolom nilai tab ${tab.title} belum lengkap.`, 503);
    for (let start = first; start <= scannedLast; start += 250) {
      if (Date.now() + 3e3 >= deadline) return;
      const end = Math.min(start + 249, scannedLast);
      const range = encodeURIComponent(`${title}!A${start}:${lastColumn}${end}`);
      const result = await google.read(`${root}/values/${range}?valueRenderOption=UNFORMATTED_VALUE`, "sheet-read");
      const data = [];
      for (const [index, cells] of (result.values || []).entries()) {
        if (Number(cells[13]) !== 2) continue;
        const id = String(cells[0] || "").trim().toLowerCase();
        const idCard = cells[6], etika = cells[8];
        const seragam = Object.keys(seragamLabels).find((key) => seragamLabels[key] === cells[14]);
        assert(evaluationIdPattern.test(id) && [0, 1].includes(idCard) && Number.isInteger(etika) && etika >= -10 && etika <= 10 && seragam, `Data penilaian tab ${tab.title} baris ${start + index} tidak lengkap.`, 503);
        const nilai = visitScoreOf({
          versi: 2,
          id_card: idCard,
          etika,
          seragam,
          wita_date: `${tab.title}-01`
        }, work.ruleOf);
        if (cells[19] === nilai) continue;
        data.push({
          range: `${title}!${lastColumn}${start + index}`,
          majorDimension: "ROWS",
          values: [[nilai]]
        });
      }
      if (data.length) {
        ctx.writing = true;
        await google.write(`${root}/values:batchUpdate`, {
          valueInputOption: "RAW",
          data
        }, "sheet-write");
      }
      await advance(end + 1);
      ctx.writing = false;
      summary.etika_updated += data.length;
    }
  }
}
async function verifyOldRows(ctx, summary, cutoff) {
  const { google, runTx } = ctx;
  const work = await runTx(async (db) => ({
    rows: await all(db, "SELECT * FROM visit_evaluations WHERE wita_date<? AND sheet_row IS NOT NULL AND sheet_dirty=0 AND sheet_verified_at IS NULL ORDER BY sheet_tab,sheet_row LIMIT ?", cutoff, visitSheetLimits.verifyRows),
    files: await all(db, "SELECT * FROM visit_sheet_files"),
    ruleOf: await scoreRuleFinder(db)
  }));
  if (!work.rows.length) return;
  const files = new Map(work.files.map((f) => [Number(f.year), f]));
  const verified = [], stale = [], moved = /* @__PURE__ */ new Set(), widths = /* @__PURE__ */ new Map();
  for (const [title, rows] of groupBy(work.rows, (r) => r.sheet_tab)) {
    const file = files.get(Number(title.slice(0, 4)));
    if (!file) continue;
    if (!widths.has(file.year)) widths.set(file.year, new Map((await sheetTabs(ctx, file.spreadsheet_id)).map((t) => [t.title, t.columnCount])));
    const width = Math.min(visitSheetHeader.length, Math.max(visitSheetLegacyColumns, widths.get(file.year).get(title) || visitSheetLegacyColumns)), readTo = columnLetter(width);
    const runs = [];
    for (const r of rows) {
      const last = runs.at(-1);
      if (last && Number(r.sheet_row) === last.end + 1 && last.rows.length < 500) {
        last.end++;
        last.rows.push(r);
      } else runs.push({
        start: Number(r.sheet_row),
        end: Number(r.sheet_row),
        rows: [r]
      });
    }
    for (const part of chunked(runs, visitSheetLimits.rangesPerRead)) {
      const url = new URL(`${sheetsApi}/${encodeURIComponent(file.spreadsheet_id)}/values:batchGet`);
      for (const span of part) url.searchParams.append("ranges", `${quoteTab(title)}!A${span.start}:${readTo}${span.end}`);
      url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
      url.searchParams.set("majorDimension", "ROWS");
      const data = await google.read(url.href, "sheet-read");
      part.forEach((span, i) => span.rows.forEach((r, j) => {
        const cells = data.valueRanges?.[i]?.values?.[j];
        const expected = visitSheetValues(r, work.ruleOf);
        if (sameSheetRow(cells, expected.slice(0, width)) && expected.slice(width).every((v) => v === "")) verified.push(r);
        else if (String(cells?.[0] ?? "").trim().toLowerCase() === r.id) stale.push(r);
        else moved.add(title);
      }));
    }
  }
  const stamp = now();
  await runTx(async (db) => {
    await holdSheetLease(db, ctx.owner);
    for (const r of verified) await run(db, "UPDATE visit_evaluations SET sheet_verified_at=? WHERE id=? AND sheet_tab=? AND sheet_row=? AND status=? AND sheet_dirty=0", stamp, r.id, r.sheet_tab, r.sheet_row, r.status);
    for (const r of stale) await run(db, "UPDATE visit_evaluations SET sheet_dirty=1,sheet_verified_at=NULL WHERE id=?", r.id);
  });
  summary.verified += verified.length;
  summary.rewrite_queued += stale.length;
  for (const title of moved) {
    const file = files.get(Number(title.slice(0, 4))), sheet = (await sheetTabs(ctx, file.spreadsheet_id)).find((s) => s.title === title);
    if (sheet) {
      await rescanMonthTab(ctx, file, {
        ...sheet,
        title
      });
      summary.rescanned++;
    } else await runTx(async (db) => {
      await holdSheetLease(db, ctx.owner);
      await run(db, "UPDATE visit_evaluations SET sheet_tab=NULL,sheet_row=NULL,sheet_dirty=0,sheet_verified_at=NULL WHERE sheet_tab=?", title);
      await run(db, "DELETE FROM visit_sheet_tabs WHERE title=?", title);
    });
  }
}
async function foldVerifiedDays(db, owner, cutoff) {
  await holdSheetLease(db, owner);
  await lockVisitEvaluations(db);
  const blocking = (await one(db, "SELECT min(wita_date) AS d FROM visit_evaluations WHERE wita_date<? AND (sheet_row IS NULL OR sheet_dirty=1 OR sheet_verified_at IS NULL)", cutoff))?.d || null;
  const through = blocking ? shiftDate(blocking, -1) : shiftDate(cutoff, -1);
  const count = Number((await one(db, "SELECT count(*) AS n FROM visit_evaluations WHERE wita_date<=?", through)).n);
  if (!count) return {
    days: 0,
    deleted: 0,
    blocked: Boolean(blocking)
  };
  const sums = "count(*) AS antar,sum(uniform) AS uniform,sum(CASE WHEN uniform>=1 THEN 1 ELSE 0 END) AS uniform_patuh,sum(id_card) AS id_card,sum(review) AS review,sum(etika) AS etika,count(DISTINCT wita_date) AS hari";
  const groups = [...await all(db, `SELECT substr(wita_date,1,7) AS month,guide_id,pos,${sums} FROM visit_evaluations WHERE status='aktif' AND wita_date<=? GROUP BY substr(wita_date,1,7),guide_id,pos`, through), ...await all(db, `SELECT substr(wita_date,1,7) AS month,guide_id,0 AS pos,${sums} FROM visit_evaluations WHERE status='aktif' AND wita_date<=? GROUP BY substr(wita_date,1,7),guide_id`, through), ...await all(db, `SELECT substr(wita_date,1,7) AS month,'*' AS guide_id,0 AS pos,${sums} FROM visit_evaluations WHERE status='aktif' AND wita_date<=? GROUP BY substr(wita_date,1,7)`, through)];
  const stamp = now();
  for (const g of groups) await run(db, `INSERT INTO visit_monthly_totals(month,guide_id,pos,antar,uniform,uniform_patuh,id_card,review,etika,hari,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(month,guide_id,pos) DO UPDATE SET antar=visit_monthly_totals.antar+excluded.antar,uniform=visit_monthly_totals.uniform+excluded.uniform,uniform_patuh=visit_monthly_totals.uniform_patuh+excluded.uniform_patuh,
  id_card=visit_monthly_totals.id_card+excluded.id_card,review=visit_monthly_totals.review+excluded.review,etika=visit_monthly_totals.etika+excluded.etika,hari=visit_monthly_totals.hari+excluded.hari,updated_at=excluded.updated_at`, g.month, g.guide_id, Number(g.pos), Number(g.antar), Number(g.uniform), Number(g.uniform_patuh), Number(g.id_card), Number(g.review), Number(g.etika), Number(g.hari), stamp);
  for (const g of await all(db, `SELECT wita_date AS day,guide_id,pos,count(*) AS antar,sum(uniform) AS uniform,sum(CASE WHEN uniform>=1 THEN 1 ELSE 0 END) AS uniform_patuh,sum(id_card) AS id_card,sum(review) AS review,sum(etika) AS etika,${visitFindingSums} FROM visit_evaluations WHERE status='aktif' AND wita_date<=? GROUP BY wita_date,guide_id,pos`, through)) await run(db, `INSERT INTO visit_daily_totals(day,guide_id,pos,sumber,antar,uniform,uniform_patuh,id_card,review,etika,updated_at,n_id,n_kurang,n_tidak,n_teguran) VALUES(?,?,?,'portal',?,?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(day,guide_id,pos,sumber) DO UPDATE SET antar=visit_daily_totals.antar+excluded.antar,uniform=visit_daily_totals.uniform+excluded.uniform,uniform_patuh=visit_daily_totals.uniform_patuh+excluded.uniform_patuh,
   id_card=visit_daily_totals.id_card+excluded.id_card,review=visit_daily_totals.review+excluded.review,etika=visit_daily_totals.etika+excluded.etika,updated_at=excluded.updated_at,
   n_id=visit_daily_totals.n_id+excluded.n_id,n_kurang=visit_daily_totals.n_kurang+excluded.n_kurang,n_tidak=visit_daily_totals.n_tidak+excluded.n_tidak,n_teguran=visit_daily_totals.n_teguran+excluded.n_teguran`, g.day, g.guide_id, Number(g.pos), Number(g.antar), Number(g.uniform), Number(g.uniform_patuh), Number(g.id_card), Number(g.review), Number(g.etika), stamp, Number(g.n_id), Number(g.n_kurang), Number(g.n_tidak), Number(g.n_teguran));
  const days = Number((await one(db, "SELECT count(DISTINCT wita_date) AS n FROM visit_evaluations WHERE wita_date<=?", through)).n);
  await resolveFlagEvents(db, through);
  const deleted = (await run(db, "DELETE FROM visit_evaluations WHERE wita_date<=?", through)).changes;
  await run(db, "UPDATE visit_sheet_state SET folded_through=?,updated_at=? WHERE id=1", through, stamp);
  return {
    days,
    deleted: Number(deleted),
    blocked: Boolean(blocking)
  };
}
async function retentionPass(ctx, summary, nowMs) {
  const { runTx } = ctx, cutoff = shiftDate(witaDate(nowMs), -visitRules.retensiHari);
  await verifyOldRows(ctx, summary, cutoff);
  const folded = await runTx(async (db) => await foldVerifiedDays(db, ctx.owner, cutoff));
  summary.folded_days += folded.days;
  summary.deleted += folded.deleted;
  summary.retention_blocked = folded.blocked;
  if (!folded.blocked) await runTx(async (db) => {
    await holdSheetLease(db, ctx.owner);
    await run(db, "UPDATE visit_sheet_state SET last_retention_at=?,updated_at=? WHERE id=1", now(), now());
  });
}
async function runVisitSheetSync({ runTx, env, fetchImpl, trigger = "manual", tokenCache, retention = "auto" }) {
  const startedAt = Date.now(), config = visitSheetConfig(env), plan = visitSheetLimits.runs[trigger === "manual" ? "manual" : "auto"];
  if (!config.configured) {
    const message = "Koneksi Google Drive portal belum dikonfigurasi; penilaian tetap tersimpan di portal dan tidak ada yang dihapus.";
    await runTx(async (db) => {
      await run(db, "UPDATE visit_sheet_state SET last_attempt_at=?,last_error=?,last_error_at=?,updated_at=? WHERE id=1 AND lease_owner IS NULL", now(), message, now(), now());
    });
    return {
      ok: false,
      configured: false,
      error: message
    };
  }
  const owner = randomUUID2();
  const lease = await runTx(async (db) => await takeSheetLease(db, owner, startedAt, plan.leaseSeconds, trigger === "manual" ? 0 : visitSheetLimits.throttleSeconds));
  if (!lease.ok) return lease;
  const ctx = {
    runTx,
    config,
    owner,
    writing: false,
    google: sheetClient(config, fetchImpl, startedAt + plan.budgetMs, tokenCache)
  };
  const summary = {
    ok: true,
    written: 0,
    rewritten: 0,
    rescanned: 0,
    widened: 0,
    verified: 0,
    rewrite_queued: 0,
    folded_days: 0,
    deleted: 0,
    etika_updated: 0
  };
  try {
    for (let round = 0; round < 4; round++) {
      const r = await copyRound(ctx, summary);
      if (!r.more) break;
    }
    await reconcileSheetEtika(ctx, summary, startedAt + plan.budgetMs);
    const state = await runTx(async (db) => await one(db, "SELECT last_retention_at FROM visit_sheet_state WHERE id=1"));
    const due = retention === "force" || retention === "auto" && (!state.last_retention_at || Date.parse(state.last_retention_at) < Date.now() - visitSheetLimits.retentionEveryHours * 36e5);
    if (due && startedAt + plan.budgetMs - Date.now() > 8e3) await retentionPass(ctx, summary, Date.now());
    await runTx(async (db) => await finishSheetRun(db, owner, null, false));
  } catch (error) {
    const message = error instanceof AppError || Number.isInteger(error?.status) ? error.message : "Penyalinan spreadsheet gagal karena kesalahan server.";
    if (!(error instanceof AppError || Number.isInteger(error?.status))) console.warn(JSON.stringify({
      event: "visit_sheet_error",
      name: error?.name || "Error"
    }));
    try {
      await runTx(async (db) => await finishSheetRun(db, owner, message, ctx.writing || error?.details?.reason === "network_error"));
    } catch {
    }
    summary.ok = false;
    summary.error = message;
    summary.stage = error?.details?.stage || null;
  }
  summary.status = await runTx(async (db) => await visitSheetStatus(db, Date.now()));
  return summary;
}
async function syncVisitSheetAfterSubmit(options) {
  let result = await runVisitSheetSync({
    ...options,
    trigger: "auto"
  });
  for (let attempt = 0; attempt < 2 && (result.throttled || result.busy); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(Number(result.retry_after_ms) || 0, 1e3) + 500, 3e4)));
    result = await runVisitSheetSync({
      ...options,
      trigger: "auto"
    });
  }
  return result;
}

// supabase/functions/guide-form/index.ts
var pool;
async function transaction(client, work, ingest = false) {
  return client.begin(async (sql) => {
    await sql.unsafe("SET LOCAL search_path=portal,pg_catalog; SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'; SET LOCAL idle_in_transaction_session_timeout='15s';");
    if (ingest) await sql.unsafe("SELECT pg_advisory_xact_lock(hashtextextended('portal.visits.guide_evaluations',0))");
    return work({ inTransaction: true, query: (statement, values = []) => sql.unsafe(statement, values) });
  });
}
var busyCodes = ["23505", "40001", "40P01", "55P03"];
var index_default = { fetch: withSupabase({ auth: "secret" }, async (req) => {
  const requestId = randomUUID3();
  try {
    assert(req.method === "POST", "Metode tidak diizinkan.", 405);
    assert(req.headers.get("content-type")?.toLowerCase().startsWith("application/json") && req.body, "Gunakan JSON.", 415);
    const reader = req.body.getReader(), chunks = [];
    let size = 0;
    try {
      for (; ; ) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 32768) {
          await reader.cancel();
          throw new AppError(413, "Permintaan terlalu besar.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    let b;
    try {
      b = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new AppError(400, "JSON tidak valid.");
    }
    assert(b && ["context", "submit"].includes(b.operation) && b.body && typeof b.body === "object" && !Array.isArray(b.body), "Permintaan tidak valid.", 400);
    const env = Deno.env.toObject();
    if (!pool) pool = postgres(env.SUPABASE_DB_URL, { prepare: false, max: 1, idle_timeout: 20, connect_timeout: 10, onnotice: () => {
    } });
    const ipOk = await transaction(pool, (db) => takeGuideFormIpSlot(db, b.operation, b.client_ip, b.body));
    assert(ipOk, "Terlalu banyak kiriman. Coba lagi beberapa menit kemudian.", 429);
    const outcome = await transaction(pool, async (db) => {
      const admitted = await admitGuideForm(db, b.operation, b.body);
      if (admitted.limited) return admitted;
      if (b.operation === "context") return { context: await guideFormContext(db, admitted.link) };
      const result = await submitGuideForm(db, admitted);
      await recordGuideFormResult(db, admitted, result, ipFingerprint(b.client_ip, env.VISITS_IP_HMAC_KEY));
      return { receipt: guideFormReceipt(admitted, result), fresh: result.accepted.some((a) => !a.duplicate && !a.laporan) };
    }, b.operation === "submit");
    assert(!outcome.limited, "Terlalu banyak kiriman. Coba lagi beberapa menit kemudian.", 429);
    if (outcome.context) return Response.json({ ok: true, result: outcome.context }, { headers: { "Cache-Control": "no-store" } });
    if (outcome.fresh && visitSheetConfig(env).configured) {
      const task = syncVisitSheetAfterSubmit({ runTx: (work) => transaction(pool, work), env }).catch(() => {
        console.warn(JSON.stringify({ event: "visit_sheet_background_failed", request_id: requestId }));
      });
      const runtime = Reflect.get(globalThis, "EdgeRuntime");
      if (runtime && typeof runtime.waitUntil === "function") runtime.waitUntil(task);
    }
    return Response.json({ ok: true, result: outcome.receipt }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof AppError ? error.status : busyCodes.includes(error?.code) ? 503 : ["23502", "23503", "23514", "22P02"].includes(error?.code) ? 422 : 503;
    if (!(error instanceof AppError)) console.warn(JSON.stringify({ event: "guide_form_error", request_id: requestId, code: typeof error?.code === "string" ? error.code : null }));
    return Response.json({ ok: false, error: error instanceof AppError ? error.message : busyCodes.includes(error?.code) ? "Kiriman sedang diproses bersamaan. HP akan mencoba lagi." : "Kiriman belum dapat dikonfirmasi. HP akan mencoba lagi.", request_id: requestId }, { status, headers: { "Cache-Control": "no-store" } });
  }
}) };
export {
  index_default as default
};
