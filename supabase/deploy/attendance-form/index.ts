// supabase/functions/attendance-form/index.ts
import { withSupabase } from "npm:@supabase/server@1";
import postgres from "npm:postgres@3.4.7";
import { randomUUID as randomUUID4 } from "node:crypto";

// supabase/functions/_shared/portal/db.mjs
import { randomUUID } from "node:crypto";
var now = () => (/* @__PURE__ */ new Date()).toISOString();
var today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Makassar" }).format(/* @__PURE__ */ new Date());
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
async function update(db, table, id, version, values) {
  assert(Number.isInteger(version), "Versi data wajib dikirim. Muat ulang data.", 409);
  const row = { ...values, updated_at: now() };
  const result = await run(db, `UPDATE ${sqlName(table)} SET ${Object.keys(row).map((k) => `${sqlName(k)}=?`).join(",")},row_version=row_version+1 WHERE id=? AND row_version=?`, ...Object.values(row).map((v) => typeof v === "boolean" ? Number(v) : v ?? null), id, version);
  assert(result.changes === 1, "Data sudah berubah. Muat ulang sebelum menyimpan.", 409);
  return one(db, `SELECT * FROM ${sqlName(table)} WHERE id=?`, id);
}
async function audit(db, actor, action, type, key2, summary = {}, reason = "") {
  await insert(db, "audit_events", { actor_user_id: actor?.id || null, action, object_type: type, object_key: String(key2), occurred_at: now(), outcome: "SUCCESS", request_id: actor?.request_id || uid(), reason, change_summary: JSON.stringify(summary) });
}
function date(v, label = "Tanggal") {
  assert(typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v, `${label} tidak valid.`);
  return v;
}

// supabase/functions/_shared/portal/drive.mjs
import { Buffer } from "node:buffer";
import { randomUUID as randomUUID2, createHash as driveCacheHash } from "node:crypto";
var driveAccessTokens = /* @__PURE__ */ new Map();
var knownReasons = /* @__PURE__ */ new Set(["invalid_grant", "invalid_client", "unauthorized_client", "access_denied", "authError", "insufficientPermissions", "insufficientFilePermissions", "appNotAuthorizedToFile", "notFound", "storageQuotaExceeded", "dailyLimitExceeded", "userRateLimitExceeded", "rateLimitExceeded", "accessNotConfigured", "domainPolicy", "badRequest", "backendError"]);
async function errorReason(response) {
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
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const reason = typeof body.error === "string" ? body.error : body.error?.errors?.find((e) => knownReasons.has(e.reason))?.reason;
    return knownReasons.has(reason) ? reason : "unknown";
  } catch {
    return "unknown";
  } finally {
    reader.releaseLock();
  }
}
function storageError(stage, status, reason) {
  let message = "Penyimpanan berkas belum dapat diakses.";
  if (reason === "invalid_grant") message = "Koneksi Google Drive perlu dihubungkan ulang. Token akses telah kedaluwarsa atau dicabut.";
  else if (["invalid_client", "unauthorized_client"].includes(reason)) message = "Konfigurasi OAuth Google Drive tidak valid. Administrator perlu memeriksa koneksi penyimpanan.";
  else if (["insufficientPermissions", "access_denied"].includes(reason)) message = "Izin koneksi Google Drive belum mengizinkan tindakan ini. Administrator perlu memeriksa izin unggah.";
  else if (["insufficientFilePermissions", "appNotAuthorizedToFile", "domainPolicy"].includes(reason)) message = "Aplikasi belum memiliki izin untuk menyimpan berkas di folder Google Drive tujuan.";
  else if (reason === "notFound" || status === 404) message = "Folder atau berkas Google Drive tidak ditemukan atau belum dapat diakses aplikasi.";
  else if (reason === "storageQuotaExceeded") message = "Penyimpanan Google Drive penuh. Hubungi administrator untuk memeriksa kuota.";
  else if (["dailyLimitExceeded", "userRateLimitExceeded", "rateLimitExceeded"].includes(reason)) message = "Batas penggunaan Google Drive tercapai. Coba lagi beberapa saat atau hubungi administrator.";
  else if (reason === "accessNotConfigured") message = "Google Drive API belum aktif untuk koneksi penyimpanan aplikasi.";
  else if (reason === "network_error") message = "Penyimpanan berkas belum dapat dihubungi.";
  else if (stage === "upload") message = `Google Drive menolak unggahan berkas (HTTP ${status}). Hubungi administrator.`;
  else if (stage === "token") message = `Koneksi Google Drive gagal memperbarui akses (HTTP ${status}). Hubungi administrator.`;
  return new AppError(503, message, { service: "google_drive", stage, upstream_status: status, reason });
}
var driveModuleFolders = Object.freeze({
  sop: "SPH-Portal-SOP",
  pelatihan: "SPH-Portal-Pelatihan",
  pegawai: "SPH-Portal-Pegawai",
  patroli: "SPH-Portal-Patroli",
  kejadian: "SPH-Portal-Kejadian",
  informasi: "SPH-Portal-Informasi",
  pengadaan: "SPH-Portal-Pengadaan",
  website: "SPH-Portal-Website",
  coaching: "SPH-Portal-Coaching",
  briefing: "SPH-Portal-Briefing",
  absensi: "SPH-Portal-Absensi",
  aset: "SPH-Portal-Aset"
});
function createDriveStorage(env, fetchImpl, options = {}) {
  const tokenCache = options.tokenCache || (fetchImpl === void 0 ? driveAccessTokens : void 0);
  fetchImpl = fetchImpl || globalThis.fetch.bind(globalThis);
  const value = (name) => typeof env[name] === "string" ? env[name].trim() : "";
  const folder = value("GOOGLE_DRIVE_FOLDER_ID"), clientId = value("GOOGLE_DRIVE_CLIENT_ID"), clientSecret = value("GOOGLE_DRIVE_CLIENT_SECRET"), refreshToken = value("GOOGLE_DRIVE_REFRESH_TOKEN");
  const cacheKey = driveCacheHash("sha256").update(JSON.stringify([folder, clientId, clientSecret, refreshToken])).digest("hex");
  const created = [], moves = [], claimed = /* @__PURE__ */ new Set(), folders = /* @__PURE__ */ new Map(), freshUploads = /* @__PURE__ */ new Map();
  let access, pendingAccess;
  const folderType = "application/vnd.google-apps.folder";
  const metadataFields = "id,parents,trashed,mimeType,appProperties";
  async function request(url, options2 = {}, stage = "storage") {
    let r;
    try {
      r = await fetchImpl(url, { ...options2, redirect: "manual", signal: AbortSignal.timeout(12e3) });
    } catch {
      throw storageError(stage, null, "network_error");
    }
    if (!r.ok) {
      if (r.status === 401 && stage !== "token") {
        access = void 0;
        tokenCache?.delete(cacheKey);
      }
      throw storageError(stage, r.status, await errorReason(r));
    }
    return r;
  }
  async function token() {
    if (access) return access;
    assert(folder && clientId && clientSecret && refreshToken, "Penyimpanan berkas belum dikonfigurasi.", 503);
    const saved = tokenCache?.get(cacheKey);
    if (saved && saved.expiresAt > Date.now()) {
      access = saved.access;
      return access;
    }
    if (!pendingAccess) pendingAccess = (async () => {
      const r = await request("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken }) }, "token");
      const j = await r.json();
      assert(typeof j.access_token === "string" && j.access_token.length > 0 && j.access_token.length < 8192, "Penyimpanan berkas belum dapat diakses.", 503);
      const lifetime = Math.min(Number(j.expires_in), 3600);
      access = j.access_token;
      if (tokenCache && Number.isFinite(lifetime) && lifetime > 60) {
        for (const [key2, item] of tokenCache) if (item.expiresAt <= Date.now()) tokenCache.delete(key2);
        if (tokenCache.size >= 4 && !tokenCache.has(cacheKey)) tokenCache.delete(tokenCache.keys().next().value);
        tokenCache.set(cacheKey, { access, expiresAt: Date.now() + (lifetime - 60) * 1e3 });
      }
      return access;
    })();
    try {
      return await pendingAccess;
    } catch (error) {
      tokenCache?.delete(cacheKey);
      throw error;
    } finally {
      pendingAccess = void 0;
    }
  }
  const headers = async () => ({ Authorization: `Bearer ${await token()}` });
  const valid = (id) => assert(typeof id === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(id), "Berkas tidak tersedia.", 404);
  const knownModule = (module) => typeof module === "string" && Object.hasOwn(driveModuleFolders, module);
  const validFolder = (meta, module) => meta && typeof meta.id === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(meta.id) && meta.trashed === false && meta.mimeType === folderType && meta.parents?.length === 1 && meta.parents[0] === folder && meta.appProperties?.sph_portal === "v1" && meta.appProperties.sph_module === module;
  async function metadata(id) {
    valid(id);
    try {
      return await (await request(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=${metadataFields}`, { headers: await headers() }, "metadata")).json();
    } catch (error) {
      if (error instanceof AppError && error.details?.stage === "metadata" && error.details.upstream_status === 404) throw new AppError(404, "Berkas tidak tersedia.");
      throw error;
    }
  }
  async function moduleFolder(module) {
    assert(knownModule(module), "Modul penyimpanan tidak valid.");
    if (!folders.has(module)) {
      const pending = (async () => {
        valid(folder);
        const url = new URL("https://www.googleapis.com/drive/v3/files");
        url.searchParams.set("q", `'${folder}' in parents and trashed = false and mimeType = '${folderType}' and appProperties has { key='sph_portal' and value='v1' } and appProperties has { key='sph_module' and value='${module}' }`);
        url.searchParams.set("fields", `files(${metadataFields})`);
        url.searchParams.set("pageSize", "100");
        url.searchParams.set("orderBy", "createdTime");
        const listing = await (await request(url.href, { headers: await headers() }, "folder")).json();
        const existing = listing.files?.find((meta2) => validFolder(meta2, module));
        if (existing) return existing.id;
        const meta = await (await request(`https://www.googleapis.com/drive/v3/files?fields=${metadataFields}`, { method: "POST", headers: { ...await headers(), "Content-Type": "application/json" }, body: JSON.stringify({ name: driveModuleFolders[module], mimeType: folderType, parents: [folder], appProperties: { sph_portal: "v1", sph_module: module } }) }, "folder")).json();
        assert(validFolder(meta, module), "Folder penyimpanan belum dapat diverifikasi.", 503);
        return meta.id;
      })();
      folders.set(module, pending);
      try {
        return await pending;
      } catch (error) {
        folders.delete(module);
        throw error;
      }
    }
    return folders.get(module);
  }
  async function ownedMetadata(id) {
    const meta = await metadata(id);
    assert(meta.id === id && meta.trashed === false && typeof meta.mimeType === "string" && meta.mimeType !== folderType && meta.appProperties?.sph_portal === "v1" && meta.parents?.length === 1, "Berkas tidak tersedia.", 404);
    if (meta.parents[0] === folder) return meta;
    const parent = await metadata(meta.parents[0]), module = parent?.appProperties?.sph_module;
    assert(knownModule(module) && validFolder(parent, module) && parent.id === meta.parents[0] && (!meta.appProperties.sph_module || meta.appProperties.sph_module === module), "Berkas tidak tersedia.", 404);
    return meta;
  }
  async function move(id, from, to, properties) {
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`);
    url.searchParams.set("addParents", to);
    url.searchParams.set("removeParents", from);
    url.searchParams.set("fields", metadataFields);
    return (await request(url.href, { method: "PATCH", headers: { ...await headers(), "Content-Type": "application/json" }, body: JSON.stringify({ appProperties: properties }) }, "organize")).json();
  }
  async function organize(id, module, meta) {
    assert(knownModule(module), "Modul penyimpanan tidak valid.");
    meta = meta || await ownedMetadata(id);
    if (meta.parents[0] !== folder && meta.appProperties.sph_module === module) return;
    const target = await moduleFolder(module);
    if (meta.parents[0] === target) return;
    moves.push({ id, from: meta.parents[0], to: target, properties: { ...meta.appProperties } });
    const moved = await move(id, meta.parents[0], target, { ...meta.appProperties, sph_module: module });
    assert(moved.id === id && moved.parents?.length === 1 && moved.parents[0] === target && moved.appProperties?.sph_portal === "v1" && moved.appProperties.sph_module === module, "Pemindahan berkas belum dapat diverifikasi.", 503);
  }
  return {
    async put(data, mime) {
      const boundary = `sph_${randomUUID2()}`;
      const module = options.module;
      assert(module == null || knownModule(module), "Modul penyimpanan tidak valid.");
      const parent = module ? await moduleFolder(module) : folder;
      const meta = { name: randomUUID2(), parents: [parent], appProperties: { sph_portal: "v1", ...module ? { sph_module: module } : {} } };
      const body = new Blob([`--${boundary}\r
Content-Type: application/json; charset=UTF-8\r
\r
${JSON.stringify(meta)}\r
--${boundary}\r
Content-Type: ${mime}\r
\r
`, data, `\r
--${boundary}--`]);
      const r = await request(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=${metadataFields}`, { method: "POST", headers: { ...await headers(), "Content-Type": `multipart/related; boundary=${boundary}` }, body }, "upload");
      const file = await r.json();
      valid(file.id);
      created.push(file.id);
      assert(file.trashed === false && file.mimeType === mime && file.parents?.length === 1 && file.parents[0] === parent && file.appProperties?.sph_portal === "v1" && (!module || file.appProperties.sph_module === module), "Unggahan berkas belum dapat diverifikasi.", 503);
      freshUploads.set(file.id, module);
      return file.id;
    },
    claim(id) {
      valid(id);
      claimed.add(id);
    },
    async finalize() {
      if (!claimed.size) return;
      assert(knownModule(options.module), "Modul lampiran belum dapat ditentukan.", 503);
      for (const id of claimed) if (freshUploads.get(id) !== options.module) await organize(id, options.module);
      claimed.clear();
    },
    async get(id, module) {
      const meta = await ownedMetadata(id);
      if (module) await organize(id, module, meta);
      const r = await request(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`, { headers: await headers() }, "download");
      const chunks = [];
      let size = 0;
      const reader = r.body.getReader();
      try {
        for (; ; ) {
          const { done, value: value2 } = await reader.read();
          if (done) break;
          size += value2.length;
          if (size > 10 * 1024 * 1024) {
            await reader.cancel();
            throw new AppError(503, "Berkas melebihi ukuran yang diizinkan.");
          }
          chunks.push(value2);
        }
      } finally {
        reader.releaseLock();
      }
      return Buffer.concat(chunks);
    },
    // Hapus satu berkas milik portal (retensi selfie Absensi). Berkas yang sudah tidak ada
    // dilaporkan 404 supaya pemanggil bisa menandainya terhapus.
    async remove(id) {
      await ownedMetadata(id);
      try {
        await request(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`, { method: "DELETE", headers: await headers() }, "cleanup");
      } catch (error) {
        if (error instanceof AppError && error.details?.upstream_status === 404) throw new AppError(404, "Berkas tidak tersedia.");
        throw error;
      }
    },
    async rollback() {
      for (const entry of moves.slice().reverse()) {
        if (created.includes(entry.id)) continue;
        try {
          const meta = await ownedMetadata(entry.id);
          if (meta.parents[0] !== entry.to) continue;
          await move(entry.id, entry.to, entry.from, { ...entry.properties, sph_module: entry.properties.sph_module || null });
        } catch {
        }
      }
      for (const id of created) {
        try {
          await request(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`, { method: "DELETE", headers: await headers() }, "cleanup");
        } catch {
        }
      }
    }
  };
}

// supabase/functions/_shared/portal/arrays.mjs
async function asyncMap(items, fn) {
  const out = [];
  for (let i = 0; i < items.length; i++) out.push(await fn(items[i], i, items));
  return out;
}

// supabase/functions/_shared/portal/attendance-schedule.mjs
async function scheduleTablesReady(db) {
  if (typeof db.query === "function") {
    return Boolean((await one(db, "SELECT to_regclass('portal.attendance_schedule_units') IS NOT NULL AS ready"))?.ready);
  }
  return Boolean(await one(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='attendance_schedule_units'"));
}
var shiftFields = `s.code, s.name,
  substr(CAST(s.start_time AS TEXT),1,5) AS start_time,
  substr(CAST(s.end_time AS TEXT),1,5) AS end_time,
  substr(CAST(s.late_time AS TEXT),1,5) AS late_time, s.end_day_offset`;
var positionShiftGroups = [{
  positions: ["BPB_S_P056"],
  shifts: ["50001", "50002"]
}, {
  positions: ["BPB_OP_P044", "BPB_OP_P069"],
  shifts: ["20001", "20002", "20003", "20004"]
}, {
  positions: ["BPB_OP_P045", "BPB_OP_P070"],
  shifts: ["21001", "21002", "21003"]
}, {
  positions: ["BPB_OP_P041", "BPB_OP_P042", "BPB_OP_P043", "BPB_OP_P066", "BPB_OP_P067", "BPB_OP_P068"],
  shifts: ["22001", "22002", "22003", "22004"]
}, {
  positions: ["BPB_PLK_P048", "BPB_PLK_P049", "BPB_PLK_P074", "BPB_PLK_P075", "BPB_PLK_P076", "BPB_PLK_P077"],
  shifts: ["30001", "30002", "30003", "70000", "70001", "70002", "70003", "71000", "71002", "71003", "72001", "73000"]
}, {
  positions: ["BPB_PLK_P051", "BPB_PLK_P079"],
  shifts: ["40001", "40002"]
}, {
  positions: ["BPB_PLK_P052", "BPB_PLK_P080_STAF", "BPB_PLK_P080_THL"],
  shifts: ["60001", "60002"]
}, {
  positions: ["BPB_PLK_PAR_KOORD"],
  shifts: ["61001", "61002"]
}, {
  positions: ["BPB_PLK_P054", "BPB_PLK_P082_STAF", "BPB_PLK_P082_THL"],
  shifts: ["62001", "62002"]
}, {
  positions: ["BPB_PLK_P053", "BPB_PLK_P081_STAF", "BPB_PLK_P081_THL"],
  shifts: ["63001", "63002", "63003", "63004", "63005", "63006"]
}];
var positionShiftPairs = positionShiftGroups.flatMap(({ positions, shifts }) => positions.flatMap((position) => shifts.map((shift) => [position, shift])));
var rotatingPositions = new Set(positionShiftPairs.map(([code]) => code));
var nightShiftCode = "30003";
var nightShiftPositions = Object.freeze([...new Set(positionShiftPairs.filter(([, shift]) => shift === nightShiftCode).map(([code]) => code))]);
async function loadFixedSchedules(db, from, to, employeeId = null) {
  if (!await scheduleTablesReady(db)) return null;
  const placements = await all(db, `SELECT ep.employee_id, CAST(ep.valid_from AS TEXT) AS valid_from,
  CAST(ep.valid_to AS TEXT) AS valid_to, p.code, CAST(u.starts_on AS TEXT) AS starts_on, u.org_unit_id
  FROM employee_placements ep JOIN positions p ON p.id=ep.position_id
  LEFT JOIN (SELECT s.org_unit_id, s.starts_on FROM attendance_schedule_units s
   JOIN org_units o ON o.id=s.org_unit_id WHERE o.is_active=1) u ON u.org_unit_id=p.org_unit_id
  WHERE ep.is_primary=1 AND ep.valid_from<=? AND (ep.valid_to IS NULL OR ep.valid_to>=?)
  ${employeeId ? "AND ep.employee_id=?" : ""}`, to, from, ...employeeId ? [employeeId] : []);
  const byEmployee = /* @__PURE__ */ new Map();
  for (const row of placements) {
    if (!byEmployee.has(row.employee_id)) byEmployee.set(row.employee_id, []);
    byEmployee.get(row.employee_id).push(row);
  }
  const weekdays = /* @__PURE__ */ new Map();
  for (const { org_unit_id, weekday_no, ...shift } of await all(db, `SELECT w.org_unit_id,w.weekday_no,${shiftFields}
  FROM attendance_schedule_weekdays w JOIN attendance_schedule_shifts s ON s.code=w.shift_code`)) {
    weekdays.set(`${org_unit_id}/${weekday_no}`, shift);
  }
  const shiftCodes = [...new Set(positionShiftPairs.map(([, shift]) => shift))];
  const shiftsByCode = new Map((await all(db, `SELECT ${shiftFields} FROM attendance_schedule_shifts s
  WHERE s.code IN (${shiftCodes.map(() => "?").join(",")})`, ...shiftCodes)).map((shift) => [shift.code, shift]));
  const shiftsByPosition = /* @__PURE__ */ new Map();
  for (const [position, code] of positionShiftPairs) {
    const shift = shiftsByCode.get(code);
    if (!shift) continue;
    if (!shiftsByPosition.has(position)) shiftsByPosition.set(position, []);
    shiftsByPosition.get(position).push(shift);
  }
  const holidays = /* @__PURE__ */ new Map(), years = /* @__PURE__ */ new Set();
  for (const row of await all(db, "SELECT CAST(work_date AS TEXT) AS day,name FROM attendance_schedule_holidays WHERE work_date>=? AND work_date<=?", from.slice(0, 4) + "-01-01", to.slice(0, 4) + "-12-31")) {
    holidays.set(row.day, row.name);
    years.add(row.day.slice(0, 4));
  }
  return {
    byEmployee,
    weekdays,
    holidays,
    years,
    shiftsByPosition
  };
}
function placementOn(calendar, employeeId, day) {
  const matches = calendar?.byEmployee.get(employeeId)?.filter((p) => p.valid_from <= day && (!p.valid_to || p.valid_to >= day));
  return matches?.length === 1 ? matches[0] : null;
}
var atMinute = (day, time) => Date.parse(`${day}T${time}:00+08:00`) / 6e4;
var minuteOf = (iso) => Math.floor(Date.parse(iso) / 6e4);
function estimatedShiftOn(calendar, employeeId, day, inAt, outAt) {
  if (!inAt || !outAt || !calendar?.shiftsByPosition) return null;
  const placement = placementOn(calendar, employeeId, day);
  const shifts = placement && calendar.shiftsByPosition.get(placement.code);
  if (!shifts?.length) return null;
  const arrival = minuteOf(inAt), departure = minuteOf(outAt);
  const options = shifts.map((shift) => {
    const start = atMinute(day, shift.start_time), end = atMinute(day, shift.end_time) + Number(shift.end_day_offset || 0) * 1440;
    return {
      shift,
      start,
      end,
      length: end - start
    };
  });
  options.sort((a, b) => Math.abs(departure - a.end) - Math.abs(departure - b.end) || Math.abs(arrival - a.start) - Math.abs(arrival - b.start) || b.length - a.length || a.shift.code.localeCompare(b.shift.code));
  return options[0];
}
function fixedScheduleOn(calendar, employeeId, day) {
  const placement = placementOn(calendar, employeeId, day);
  if (!placement) return null;
  if (!placement.org_unit_id || placement.starts_on > day || rotatingPositions.has(placement.code)) return null;
  const weekday = (/* @__PURE__ */ new Date(day + "T00:00:00Z")).getUTCDay() || 7;
  const shift = calendar.weekdays.get(`${placement.org_unit_id}/${weekday}`);
  const holiday = calendar.holidays.get(day);
  const day_type = holiday ? "HOLIDAY" : !shift ? "WEEKLY_OFF" : calendar.years.has(day.slice(0, 4)) ? "WORK" : "CALENDAR_PENDING";
  return {
    day_type,
    holiday_name: holiday || null,
    shift: day_type === "WORK" ? shift : null
  };
}
function arrivalTiming(calendar, employeeId, day, inAt, outAt = null) {
  if (!inAt) return null;
  const arrival = minuteOf(inAt);
  const shift = fixedScheduleOn(calendar, employeeId, day)?.shift;
  if (shift) {
    const late2 = arrival >= atMinute(day, shift.late_time);
    return {
      late: late2,
      minutes: late2 ? Math.max(0, arrival - atMinute(day, shift.start_time)) : 0,
      start_time: shift.start_time,
      late_time: shift.late_time
    };
  }
  const estimate = estimatedShiftOn(calendar, employeeId, day, inAt, outAt);
  if (!estimate) return null;
  const { shift: guess, start, length } = estimate;
  const late = arrival >= atMinute(day, guess.late_time);
  const worked = Math.max(0, minuteOf(outAt) - arrival);
  return {
    late,
    minutes: late ? Math.max(0, arrival - start) : 0,
    start_time: guess.start_time,
    late_time: guess.late_time,
    estimated: true,
    shift_code: guess.code,
    shift_name: guess.name,
    end_time: guess.end_time,
    end_day_offset: Number(guess.end_day_offset || 0),
    target_minutes: length,
    worked_minutes: worked,
    short_minutes: Math.max(0, length - worked)
  };
}

// supabase/functions/_shared/portal/attendance-form.mjs
import { Buffer as Buffer4 } from "node:buffer";
import { createHash as createHash4, randomUUID as randomUUID3 } from "node:crypto";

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

// supabase/functions/_shared/portal/birthdays.mjs
import { Buffer as Buffer3 } from "node:buffer";
import { createHash as createHash3 } from "node:crypto";

// supabase/functions/_shared/portal/attendance-rules.mjs
import { Buffer as Buffer2 } from "node:buffer";
import { createHash as createHash2, webcrypto } from "node:crypto";
var attendanceRules = Object.freeze({
  sessionHours: 16,
  checkoutHours: 9,
  nightCheckInFromHour: 18,
  radiusDefault: 100,
  radiusMin: 20,
  radiusMax: 1e3,
  accuracyLimit: 100,
  jumpKmh: 120,
  jumpMinMeters: 1e3,
  jumpWindowHours: 12,
  photoMaxBytes: 300 * 1024,
  photoMaxAgeMinutes: 5,
  locationMaxAgeMinutes: 2,
  photoRetentionDays: 90,
  referenceRetentionDays: 90,
  correctionDays: 7,
  permitPastDays: 7,
  permitFutureDays: 31,
  signatureSkewMinutes: 10,
  registrationDays: 7,
  sessionMinutesMax: 30,
  recapMaxDays: 62,
  reviewDays: 31
});
var attendanceFlags = Object.freeze({
  DI_LUAR_TITIK: "Di luar titik",
  GPS_KURANG_AKURAT: "GPS kurang akurat",
  LOKASI_MELOMPAT: "Lokasi melompat",
  HP_PRIBADI_RAMAI: "Banyak pegawai di satu HP pribadi",
  TANPA_FOTO_ACUAN: "Belum ada foto acuan",
  TANPA_MASUK: "Tanpa absen masuk",
  TANPA_PULANG: "Tanpa absen pulang",
  SAAT_CUTI: "Absen saat cuti",
  TITIK_BELUM_ADA: "Titik absen belum diatur"
});
var outsideReasons = Object.freeze({
  DINAS_LUAR: "Dinas luar",
  TUGAS_LAPANGAN: "Tugas lapangan",
  LAINNYA: "Lainnya",
  IZIN_LUAR_AREA: "Izin absen di luar area kantor"
});
var dayNoteKinds = Object.freeze({
  IZIN: "Izin",
  SAKIT: "Sakit",
  DINAS_LUAR: "Dinas luar"
});
var dayStatuses = Object.freeze({
  HADIR: "Hadir",
  BELUM_PULANG: "Masuk, belum pulang",
  TANPA_PULANG: "Hadir, tanpa absen pulang",
  TANPA_MASUK: "Pulang tanpa absen masuk",
  CUTI: "Cuti",
  IZIN: "Izin",
  SAKIT: "Sakit",
  DINAS_LUAR: "Dinas luar",
  TIDAK_ADA_CATATAN: "Tidak ada catatan"
});
var presentStatuses = Object.freeze(["HADIR", "BELUM_PULANG", "TANPA_PULANG", "TANPA_MASUK"]);
var DAY = 864e5;
var witaDate = (ms) => new Date(ms + 8 * 36e5).toISOString().slice(0, 10);
var shiftDay = (day, days) => new Date(Date.parse(day + "T00:00:00Z") + days * DAY).toISOString().slice(0, 10);
function distanceMeters(lat1, lon1, lat2, lon2) {
  const r = 63710088e-1, rad = (d) => d * Math.PI / 180, dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}
function matchPoint(points, latitude, longitude) {
  let inside = null, nearest = null;
  for (const p of points) {
    const distance = distanceMeters(latitude, longitude, Number(p.latitude), Number(p.longitude));
    if (distance <= Number(p.radius_m) && (!inside || distance < inside.distance)) inside = {
      point: p,
      distance
    };
    if (!nearest || distance < nearest.distance) nearest = {
      point: p,
      distance
    };
  }
  const best = inside || nearest;
  return best ? {
    point: best.point,
    distance: Math.round(best.distance),
    within: Boolean(inside)
  } : null;
}
function jumped(previous, current) {
  if (!previous) return false;
  const hours = (Date.parse(current.recorded_at) - Date.parse(previous.recorded_at)) / 36e5;
  if (!(hours >= 0) || hours > attendanceRules.jumpWindowHours) return false;
  const meters = distanceMeters(Number(previous.latitude), Number(previous.longitude), Number(current.latitude), Number(current.longitude));
  if (meters <= Math.max(attendanceRules.jumpMinMeters, Number(previous.accuracy_m) + Number(current.accuracy_m))) return false;
  return meters / 1e3 / Math.max(hours, 1 / 3600) > attendanceRules.jumpKmh;
}
var signatureMessage = (action, deviceId, ts, payload) => `sph-absen-v1
${action}
${deviceId}
${ts}
${payload}`;
var b64url = /^[A-Za-z0-9_-]+$/;
function cleanPublicKey(jwk) {
  const valid = jwk && typeof jwk === "object" && !Array.isArray(jwk) && jwk.kty === "EC" && jwk.crv === "P-256" && typeof jwk.x === "string" && typeof jwk.y === "string" && jwk.x.length === 43 && jwk.y.length === 43 && b64url.test(jwk.x) && b64url.test(jwk.y) && !("d" in jwk);
  if (!valid) return null;
  return {
    crv: "P-256",
    kty: "EC",
    x: jwk.x,
    y: jwk.y
  };
}
var keyThumbprint = (key2) => createHash2("sha256").update(JSON.stringify({
  crv: key2.crv,
  kty: key2.kty,
  x: key2.x,
  y: key2.y
})).digest("hex");
var subtle = () => globalThis.crypto?.subtle || webcrypto.subtle;
async function importPublicKey(key2) {
  try {
    return await subtle().importKey("jwk", {
      ...key2,
      ext: true
    }, {
      name: "ECDSA",
      namedCurve: "P-256"
    }, false, ["verify"]);
  } catch {
    return null;
  }
}
async function verifySignature(publicKeyText, message, signature) {
  let key2;
  try {
    key2 = JSON.parse(publicKeyText);
  } catch {
    return false;
  }
  const clean = cleanPublicKey(key2);
  if (!clean || typeof signature !== "string" || !b64url.test(signature)) return false;
  const imported = await importPublicKey(clean);
  if (!imported) return false;
  const bytes = Buffer2.from(signature, "base64url");
  if (bytes.length !== 64) return false;
  try {
    return await subtle().verify({
      name: "ECDSA",
      hash: "SHA-256"
    }, imported, bytes, new TextEncoder().encode(message));
  } catch {
    return false;
  }
}
function checkoutHoursFor({ anywhere = false, nightShiftPosition = false, since }) {
  if (anywhere) return attendanceRules.sessionHours;
  const hour = new Date(Date.parse(since) + 8 * 36e5).getUTCHours();
  if (nightShiftPosition && hour >= attendanceRules.nightCheckInFromHour) return attendanceRules.sessionHours;
  return attendanceRules.checkoutHours;
}
var withinCheckout = (since, hours, nowMs) => {
  const t = Date.parse(since);
  return t <= nowMs && Math.floor(nowMs / 6e4) * 6e4 <= t + hours * 36e5;
};
function effectiveAttendance(events, corrections) {
  const voided = new Set(corrections.filter((c) => c.void_event_id).map((c) => c.void_event_id));
  const live = events.filter((e) => !voided.has(e.id)).sort((a, b) => String(a.recorded_at).localeCompare(String(b.recorded_at)));
  const firstIn = live.find((e) => e.kind === "IN"), lastOut = live.findLast((e) => e.kind === "OUT");
  let correctedIn = null, correctedOut = null;
  for (const c of [...corrections].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    if (c.in_at) correctedIn = c.in_at;
    if (c.out_at) correctedOut = c.out_at;
  }
  return {
    live,
    firstIn,
    lastOut,
    inAt: correctedIn || firstIn?.recorded_at || null,
    outAt: correctedOut || lastOut?.recorded_at || null,
    correctedOut,
    corrected: Boolean(correctedIn || correctedOut || voided.size)
  };
}

// supabase/functions/_shared/portal/birthdays.mjs
var birthdayRules = Object.freeze({
  upcomingDays: 14
});
var birthdayModes = Object.freeze(["photo", "initials", "hidden"]);
var birthdaySettingsKey = "birthday_greetings";
var validMonthDay = (month, day) => {
  const probe = new Date(Date.UTC(2e3, month - 1, day));
  return month >= 1 && month <= 12 && day >= 1 && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
};
var key = (month, day) => `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
function birthMonthDay(nationalId, birthDate) {
  const id = String(nationalId ?? "");
  if (/^\d{16}$/.test(id)) {
    const written = Number(id.slice(6, 8)), day = written > 40 ? written - 40 : written, month = Number(id.slice(8, 10));
    if (validMonthDay(month, day)) return key(month, day);
  }
  const fallback = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(birthDate ?? ""));
  return fallback && validMonthDay(Number(fallback[1]), Number(fallback[2])) ? `${fallback[1]}-${fallback[2]}` : null;
}
var leapYear = (year) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
function celebratedOn(monthDay, day) {
  return monthDay === "02-29" && !leapYear(Number(day.slice(0, 4))) ? day.slice(5) === "02-28" : day.slice(5) === monthDay;
}
async function birthdayPeople(db, today2) {
  const rows = await all(db, `SELECT e.id,e.full_name,d.national_id,d.birth_date,p.name position_name
  FROM employees e JOIN employee_personal_details d ON d.employee_id=e.id
  LEFT JOIN employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1 AND ep.valid_from<=? AND (ep.valid_to IS NULL OR ep.valid_to>=?)
  LEFT JOIN positions p ON p.id=ep.position_id
  WHERE e.is_active=1 ORDER BY e.full_name,e.id,p.name`, today2, today2);
  const people = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const monthDay = birthMonthDay(r.national_id, r.birth_date);
    if (monthDay && !people.has(r.id)) people.set(r.id, {
      id: r.id,
      name: r.full_name,
      position: r.position_name || "",
      monthDay
    });
  }
  return [...people.values()];
}
async function birthdaySettings(db) {
  const raw = (await one(db, "SELECT value FROM app_settings WHERE key=?", birthdaySettingsKey))?.value;
  return {
    people: raw && JSON.parse(raw).people || {}
  };
}
var choiceOf = (settings, id) => {
  const saved = settings.people[id] || {};
  return {
    mode: birthdayModes.includes(saved.mode) ? saved.mode : "photo",
    shuffle: Number.isSafeInteger(saved.shuffle) ? saved.shuffle : 0
  };
};
async function pickPhoto(db, settings, id, today2) {
  const events = await all(db, `SELECT e.id,e.photo_storage_key,e.photo_size FROM attendance_events e
  WHERE e.employee_id=? AND e.photo_storage_key IS NOT NULL AND e.recorded_at<?
  AND NOT EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.void_event_id=e.id AND c.revoked_at IS NULL)`, id, new Date(Date.parse(`${today2}T00:00:00+08:00`)).toISOString());
  const { shuffle } = choiceOf(settings, id);
  let chosen = null;
  for (const event of events) {
    const rank = createHash3("sha256").update(`${today2}\0${shuffle}\0${event.id}`).digest("hex");
    if (!chosen || rank < chosen.rank) chosen = {
      rank,
      key: event.photo_storage_key,
      size: Number(event.photo_size)
    };
  }
  return chosen;
}
async function todayView(db, settings, person, today2) {
  const photo = choiceOf(settings, person.id).mode === "photo" ? await pickPhoto(db, settings, person.id, today2) : null;
  return {
    id: person.id,
    name: person.name,
    position: person.position,
    photo: photo ? photo.rank.slice(0, 16) : null
  };
}
async function birthdaysToday(db, nowMs = Date.now()) {
  const today2 = witaDate(nowMs), settings = await birthdaySettings(db);
  const people = (await birthdayPeople(db, today2)).filter((p) => celebratedOn(p.monthDay, today2) && choiceOf(settings, p.id).mode !== "hidden");
  return {
    date: today2,
    today: await asyncMap(people, async (p) => await todayView(db, settings, p, today2))
  };
}
async function birthdayPhoto(db, employeeId, nowMs = Date.now()) {
  const today2 = witaDate(nowMs), settings = await birthdaySettings(db);
  const person = (await birthdayPeople(db, today2)).find((p) => p.id === employeeId && celebratedOn(p.monthDay, today2));
  const photo = person && choiceOf(settings, person.id).mode === "photo" ? await pickPhoto(db, settings, person.id, today2) : null;
  assert(photo, "Foto ulang tahun tidak tersedia.", 404);
  return photo;
}
function photoResponse(photo, data) {
  assert(data && data.length === photo.size, "Foto belum dapat dibaca. Coba lagi.", 503);
  return {
    mime_type: "image/jpeg",
    data: Buffer3.from(data).toString("base64")
  };
}

// supabase/functions/_shared/portal/attendance-form.mjs
var attendanceFormActions = Object.freeze(["registration", "register", "session", "session-register", "context", "search", "person", "check-location", "submit", "permits", "request-permit", "leave-context", "leave-preview", "leave-submit", "leave-cancel", "notification-count", "notifications", "notifications-read", "push-subscribe", "push-unsubscribe", "birthdays", "birthday-photo"]);
var attendanceFormLimits = Object.freeze({
  windowMinutes: 10,
  ip: {
    registration: 60,
    register: 30,
    session: 300,
    "session-register": 120,
    context: 1500,
    search: 800,
    person: 2e3,
    "check-location": 800,
    submit: 800,
    permits: 800,
    "request-permit": 300,
    "leave-context": 300,
    "leave-preview": 120,
    "leave-submit": 60,
    "leave-cancel": 60,
    "notification-count": 800,
    notifications: 800,
    "notifications-read": 800,
    "push-subscribe": 120,
    "push-unsubscribe": 120,
    birthdays: 800,
    "birthday-photo": 2e3
  },
  device: {
    context: 120,
    search: 120,
    person: 300,
    "check-location": 120,
    submit: 60,
    permits: 120,
    "request-permit": 30,
    "leave-context": 60,
    "leave-preview": 60,
    "leave-submit": 15,
    "leave-cancel": 15,
    "notification-count": 120,
    notifications: 90,
    "notifications-read": 120,
    "push-subscribe": 12,
    "push-unsubscribe": 12,
    birthdays: 60,
    "birthday-photo": 120
  },
  sharedDevice: {
    context: 300,
    search: 300,
    person: 900,
    "check-location": 300,
    submit: 150,
    permits: 120,
    "request-permit": 30,
    "leave-context": 60,
    "leave-preview": 60,
    "leave-submit": 15,
    "leave-cancel": 15,
    "notification-count": 120,
    notifications: 90,
    "notifications-read": 120,
    "push-subscribe": 12,
    "push-unsubscribe": 12,
    birthdays: 60,
    "birthday-photo": 120
  }
});
var invalidRegistration = "Tautan pendaftaran tidak aktif atau sudah dipakai. Minta tautan baru kepada SDM atau koordinator.";
var invalidSession = "Sesi pendaftaran sudah ditutup. Minta tautan sesi yang baru kepada SDM.";
var unknownDevice = "HP ini belum terdaftar untuk absen. Minta SDM atau koordinator mendaftarkannya.";
var sharedRetired = "HP bersama tidak dipakai lagi untuk absen. Absen di HP sendiri, atau minta atasan langsung mengabsenkan Anda dari HP pribadinya.";
var sharedRetiredLink = "Tautan ini untuk HP bersama, yang tidak dipakai lagi untuk absen. Minta SDM atau koordinator membuat tautan HP pribadi.";
var outsideReportingScope = "Pegawai ini berada di luar daftar bawahan yang bisa Anda absenkan. Minta pegawai absen di HP sendiri atau melalui atasan yang berwenang.";
var uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var tokenPattern = /^[a-f0-9]{64}$/;
var HOUR = 36e5;
async function takeSlot(db, key2, limit) {
  const stamp = now(), cutoff = new Date(Date.now() - attendanceFormLimits.windowMinutes * 6e4).toISOString();
  const row = await one(db, `INSERT INTO attendance_rate_limits(id,window_start,hits) VALUES(?,?,1)
  ON CONFLICT(id) DO UPDATE SET hits=CASE WHEN attendance_rate_limits.window_start<? THEN 1 ELSE attendance_rate_limits.hits+1 END,
  window_start=CASE WHEN attendance_rate_limits.window_start<? THEN excluded.window_start ELSE attendance_rate_limits.window_start END
  RETURNING hits`, digest(key2), stamp, cutoff, cutoff);
  return Number(row.hits) <= limit;
}
async function takeAttendanceIpSlot(db, action, clientIp) {
  assert(attendanceFormActions.includes(action), "Alamat tidak ditemukan.", 404);
  assert(typeof clientIp === "string" && clientIp.length <= 45 && /^[a-f0-9:.]+$/i.test(clientIp), "Permintaan tidak valid.", 400);
  await run(db, "DELETE FROM attendance_rate_limits WHERE window_start<?", new Date(Date.now() - 24 * HOUR).toISOString());
  return await takeSlot(db, `absen\0${action}\0ip\0${clientIp}`, attendanceFormLimits.ip[action]);
}
async function takeDeviceSlot(db, action, device) {
  const limits = device.kind === "SHARED" ? attendanceFormLimits.sharedDevice : attendanceFormLimits.device;
  return await takeSlot(db, `absen\0${action}\0device\0${device.id}`, limits[action]);
}
var peopleSql = `SELECT e.id,e.full_name,e.is_active,ep.supervisor_employee_id,p.org_unit_id,p.name position_name,p.is_active position_active,u.name unit_name
 FROM employees e
 LEFT JOIN employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1 AND ep.valid_from<=? AND (ep.valid_to IS NULL OR ep.valid_to>=?)
 LEFT JOIN positions p ON p.id=ep.position_id LEFT JOIN org_units u ON u.id=p.org_unit_id`;
function groupPeople(rows) {
  const map = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const list = map.get(r.id) || [];
    list.push(r);
    map.set(r.id, list);
  }
  return [...map.values()].map((list) => ({
    ...list[0],
    ambiguous: list.length !== 1
  }));
}
async function attendancePeople(db, where = "", ...args) {
  const day = witaDate(Date.now());
  return groupPeople(await all(db, `${peopleSql} WHERE e.is_active=1${where ? ` AND ${where}` : ""} ORDER BY e.full_name,e.id`, day, day, ...args));
}
var personView = (p) => p && {
  id: p.id,
  name: p.full_name,
  position: p.position_name || "",
  unit: p.unit_name || ""
};
var canRecordIndirectReports = (owner) => Boolean(owner && !owner.ambiguous && Number(owner.position_active) === 1 && /^kepala\s+urusan(?:\s|$)/i.test(owner.position_name));
var indexPeople = (people) => new Map(people.map((person) => [person.id, person]));
function mayRecordFor(owner, person, directory) {
  if (!owner || !person) return false;
  if (person.id === owner.id) return true;
  if (person.ambiguous) return false;
  if (person.supervisor_employee_id === owner.id) return true;
  if (!directory || !canRecordIndirectReports(owner)) return false;
  const visited = /* @__PURE__ */ new Set([person.id]);
  let supervisorId = person.supervisor_employee_id;
  while (supervisorId && !visited.has(supervisorId)) {
    if (supervisorId === owner.id) return true;
    const supervisor = directory.get(supervisorId);
    if (!supervisor || supervisor.ambiguous) return false;
    visited.add(supervisorId);
    supervisorId = supervisor.supervisor_employee_id;
  }
  return false;
}
async function recordablePerson(db, owner, employeeId) {
  const person = (await attendancePeople(db, "e.id=?", employeeId))[0];
  assert(person, "Nama tidak ditemukan atau pegawai tidak aktif.", 404);
  if (mayRecordFor(owner, person)) return person;
  if (canRecordIndirectReports(owner) && !person.ambiguous && person.supervisor_employee_id) {
    const directory = indexPeople(await attendancePeople(db)), current = directory.get(employeeId);
    if (mayRecordFor(directory.get(owner.id), current, directory)) return current;
  }
  throw new AppError(403, outsideReportingScope, {
    code: "NOT_DIRECT_SUPERVISOR"
  });
}
async function unitTree(db, unitId) {
  return (await all(db, "WITH RECURSIVE tree(id) AS (SELECT id FROM org_units WHERE id=? UNION ALL SELECT o.id FROM org_units o JOIN tree t ON o.parent_id=t.id) SELECT id FROM tree", unitId)).map((r) => r.id);
}
async function unitPeople(db, unitId) {
  const units = new Set(await unitTree(db, unitId));
  return (await attendancePeople(db)).filter((p) => units.has(p.org_unit_id));
}
var unitName = async (db, id) => id ? (await one(db, "SELECT name FROM org_units WHERE id=?", id))?.name || "" : "";
async function deviceView(db, d) {
  const owner = d.owner_employee_id ? (await attendancePeople(db, "e.id=?", d.owner_employee_id))[0] || null : null;
  const ownerName = owner ? owner.full_name : d.owner_employee_id ? (await one(db, "SELECT full_name FROM employees WHERE id=?", d.owner_employee_id))?.full_name || "" : "";
  return {
    id: d.id,
    kind: d.kind,
    status: d.status,
    label: d.kind === "SHARED" ? d.label : `HP pribadi ${ownerName}`.trim(),
    owner: owner ? personView(owner) : d.owner_employee_id ? {
      id: d.owner_employee_id,
      name: ownerName,
      position: "",
      unit: ""
    } : null,
    unit: d.kind === "SHARED" ? {
      id: d.org_unit_id,
      name: await unitName(db, d.org_unit_id)
    } : owner?.org_unit_id ? {
      id: owner.org_unit_id,
      name: owner.unit_name
    } : null
  };
}
async function pendingByToken(db, token) {
  assert(typeof token === "string" && tokenPattern.test(token), invalidRegistration, 404);
  const d = await one(db, "SELECT * FROM attendance_devices WHERE registration_token_hash=? AND status='PENDING'", digest(token));
  assert(d && d.registration_expires_at > now(), invalidRegistration, 404);
  return d;
}
async function registrationPreview(db, b) {
  const d = await pendingByToken(db, b?.token), view = await deviceView(db, d);
  assert(d.kind !== "SHARED", sharedRetiredLink, 404);
  if (view.kind === "PERSONAL") assert(view.owner && (await attendancePeople(db, "e.id=?", view.owner.id)).length, "Pemilik HP ini tidak aktif. Minta tautan baru kepada SDM.", 409);
  return {
    kind: view.kind,
    label: view.label,
    owner: view.owner,
    unit: view.unit,
    expires_at: d.registration_expires_at,
    server_time: now()
  };
}
async function checkRegistrationKey(b) {
  const key2 = cleanPublicKey(b?.public_key);
  assert(key2, "Kunci HP tidak valid. Muat ulang halaman lalu coba lagi.", 422);
  assert(await importPublicKey(key2), "Kunci HP tidak valid. Muat ulang halaman lalu coba lagi.", 422);
  const info = typeof b.client_info === "string" ? b.client_info.replace(/[\u0000-\u001f]/g, " ").slice(0, 200) : null;
  return {
    text: JSON.stringify(key2),
    thumbprint: keyThumbprint(key2),
    info
  };
}
async function revokeReplaced(db, replacedId, newId) {
  if (!replacedId) return;
  const old = await one(db, "SELECT * FROM attendance_devices WHERE id=? AND status IN('ACTIVE','PENDING')", replacedId);
  if (!old || old.id === newId) return;
  await run(db, "UPDATE attendance_devices SET status='REVOKED',revoked_at=?,revoke_reason=?,registration_token_hash=NULL,updated_at=?,row_version=row_version+1 WHERE id=?", now(), "Diganti pendaftaran baru di HP yang sama", now(), old.id);
}
async function activateDevice(db, b, key2, replacedId, requestId) {
  assert(typeof b?.token === "string" && tokenPattern.test(b.token), invalidRegistration, 404);
  const again = await one(db, "SELECT * FROM attendance_devices WHERE registration_token_hash=? AND key_thumbprint=? AND status='ACTIVE'", digest(b.token), key2.thumbprint);
  if (again) return {
    device_id: again.id,
    status: again.status,
    server_time: now(),
    recovered: true
  };
  const d = await pendingByToken(db, b.token);
  assert(!d.public_key, invalidRegistration, 404);
  assert(d.kind !== "SHARED", sharedRetiredLink, 404);
  assert(!await one(db, "SELECT id FROM attendance_devices WHERE key_thumbprint=?", key2.thumbprint), "HP ini sudah terdaftar. Muat ulang halaman absen.", 409);
  if (d.kind === "PERSONAL") assert((await attendancePeople(db, "e.id=?", d.owner_employee_id)).length, "Pemilik HP ini tidak aktif. Minta tautan baru kepada SDM.", 409);
  const stamp = now();
  const row = await update(db, "attendance_devices", d.id, d.row_version, {
    status: "ACTIVE",
    public_key: key2.text,
    key_thumbprint: key2.thumbprint,
    activated_at: stamp,
    registration_expires_at: null,
    client_info: key2.info
  });
  await revokeReplaced(db, replacedId, row.id);
  await audit(db, {
    id: null,
    request_id: requestId || randomUUID3()
  }, "ACTIVATE", "attendance_devices", row.id, {
    kind: row.kind,
    replaced: replacedId || null
  });
  return {
    device_id: row.id,
    status: row.status,
    server_time: stamp
  };
}
async function openSession(db, token) {
  assert(typeof token === "string" && tokenPattern.test(token), invalidSession, 404);
  const s = await one(db, "SELECT * FROM attendance_registration_sessions WHERE token_hash=? AND closed_at IS NULL", digest(token));
  assert(s && s.expires_at > now(), invalidSession, 404);
  return s;
}
async function sessionPreview(db, b) {
  const s = await openSession(db, b?.token);
  return {
    unit: {
      id: s.org_unit_id,
      name: await unitName(db, s.org_unit_id)
    },
    expires_at: s.expires_at,
    people: (await unitPeople(db, s.org_unit_id)).map(personView),
    server_time: now()
  };
}
async function sessionRegister(db, b, key2, replacedId, requestId) {
  const s = await openSession(db, b?.token);
  assert(typeof b.employee_id === "string" && b.employee_id.length <= 100, "Pilih nama Anda terlebih dahulu.", 422);
  const again = await one(db, "SELECT * FROM attendance_devices WHERE session_id=? AND key_thumbprint=? AND owner_employee_id=?", s.id, key2.thumbprint, b.employee_id);
  if (again) return {
    device_id: again.id,
    status: again.status,
    server_time: now(),
    recovered: true
  };
  const person = (await unitPeople(db, s.org_unit_id)).find((p) => p.id === b.employee_id);
  assert(person, "Nama tidak ada di unit sesi ini. Tanyakan kepada SDM.", 422);
  assert(!await one(db, "SELECT id FROM attendance_devices WHERE key_thumbprint=?", key2.thumbprint), "HP ini sudah terdaftar. Muat ulang halaman absen.", 409);
  const row = await insert(db, "attendance_devices", {
    kind: "PERSONAL",
    owner_employee_id: person.id,
    status: "PENDING",
    session_id: s.id,
    public_key: key2.text,
    key_thumbprint: key2.thumbprint,
    client_info: key2.info,
    created_by: null
  });
  await revokeReplaced(db, replacedId, row.id);
  await audit(db, {
    id: null,
    request_id: requestId || randomUUID3()
  }, "SESSION_REGISTER", "attendance_devices", row.id, {
    session_id: s.id,
    replaced: replacedId || null
  });
  return {
    device_id: row.id,
    status: row.status,
    server_time: now()
  };
}
function parseSignedRequest(body) {
  assert(body && typeof body === "object" && !Array.isArray(body), "Permintaan tidak valid.", 400);
  assert(typeof body.device_id === "string" && uuid.test(body.device_id), unknownDevice, 401);
  assert(Number.isSafeInteger(body.ts) && body.ts > 0, "Waktu permintaan tidak valid.", 400);
  assert(typeof body.sig === "string" && /^[A-Za-z0-9_-]{86}$/.test(body.sig), unknownDevice, 401);
  assert(typeof body.payload === "string" && body.payload.length <= 43e4, "Permintaan terlalu besar.", 413);
  let payload;
  try {
    payload = JSON.parse(body.payload);
  } catch {
    throw new AppError(400, "Permintaan tidak valid.");
  }
  assert(payload && typeof payload === "object" && !Array.isArray(payload), "Permintaan tidak valid.", 400);
  return {
    deviceId: body.device_id.toLowerCase(),
    ts: body.ts,
    sig: body.sig,
    raw: body.payload,
    payload
  };
}
async function signingDevice(db, deviceId) {
  return await one(db, "SELECT id,kind,status,owner_employee_id,public_key FROM attendance_devices WHERE id=?", deviceId) || null;
}
async function verifySignedRequest(action, auth, device, nowMs = Date.now()) {
  assert(device && device.public_key, unknownDevice, 401);
  if (Math.abs(nowMs - auth.ts) > attendanceRules.signatureSkewMinutes * 6e4) throw new AppError(401, "Jam HP berbeda jauh dari jam server. Halaman akan mencoba lagi.", {
    code: "CLOCK",
    server_time: new Date(nowMs).toISOString()
  });
  assert(await verifySignature(device.public_key, signatureMessage(action, auth.deviceId, auth.ts, auth.raw), auth.sig), unknownDevice, 401);
  return true;
}
async function activeDevice(db, deviceId) {
  const d = await one(db, "SELECT * FROM attendance_devices WHERE id=?", deviceId);
  assert(d, unknownDevice, 401);
  assert(d.status === "ACTIVE", d.status === "PENDING" ? "HP ini menunggu persetujuan SDM." : "HP ini sudah tidak aktif untuk absen. Minta SDM mendaftarkannya lagi.", 403);
  if (d.kind === "SHARED") throw new AppError(403, sharedRetired, {
    code: "SHARED_RETIRED"
  });
  const owner = (await attendancePeople(db, "e.id=?", d.owner_employee_id))[0];
  assert(owner, "Pemilik HP ini tidak aktif. Minta SDM mendaftarkan HP ini lagi.", 403);
  return {
    device: d,
    owner
  };
}
function permitRange(nowMs = Date.now()) {
  const day = witaDate(nowMs);
  return {
    earliest_date: shiftDay(day, -attendanceRules.permitPastDays),
    latest_date: shiftDay(day, attendanceRules.permitFutureDays)
  };
}
async function activeLeaveOn(db, employeeId, day) {
  if (typeof db.query !== "function" && !await one(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='leave_request_days'")) return false;
  return Boolean(await one(db, "SELECT request_id FROM leave_request_days WHERE employee_id=? AND work_date=? AND state IN ('PENDING','APPROVED') LIMIT 1", employeeId, day));
}
async function ownerPermits(db, deviceId) {
  const { owner } = await activeDevice(db, deviceId);
  return {
    ...permitRange(),
    items: await all(db, "SELECT r.id,r.work_date,r.reason,r.status,n.revoked_at FROM attendance_permit_requests r LEFT JOIN attendance_day_notes n ON n.id=r.day_note_id WHERE r.employee_id=? ORDER BY r.created_at DESC,r.id DESC LIMIT 30", owner.id)
  };
}
async function requestPermit(db, deviceId, payload, requestId) {
  const { owner } = await activeDevice(db, deviceId);
  const day = date(payload.work_date), reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  assert(typeof payload.client_key === "string" && uuid.test(payload.client_key) && reason.length > 0 && reason.length <= 500, "Isi tanggal dan alasan izin (maksimal 500 karakter).");
  const prior = await one(db, "SELECT id,work_date,reason,status FROM attendance_permit_requests WHERE device_id=? AND client_key=?", deviceId, payload.client_key);
  if (prior) {
    assert(prior.work_date === day && prior.reason === reason, "Isi kiriman ulang berbeda.", 409);
    return {
      id: prior.id,
      status: prior.status
    };
  }
  const { earliest_date, latest_date } = permitRange();
  assert(day <= latest_date, `Izin paling jauh ${attendanceRules.permitFutureDays} hari ke depan.`);
  assert(day >= earliest_date, `Izin paling lambat diajukan ${attendanceRules.permitPastDays} hari sesudah tanggalnya. Untuk tanggal yang lebih lama, minta atasan langsung mencatatnya di portal.`);
  assert(!owner.ambiguous && owner.supervisor_employee_id && owner.supervisor_employee_id !== owner.id && await one(db, "SELECT u.id FROM users u JOIN employees e ON e.id=u.employee_id WHERE u.employee_id=? AND u.status='ACTIVE' AND e.is_active=1 LIMIT 1", owner.supervisor_employee_id), "Atasan langsung belum tersedia di portal. Hubungi SDM untuk memeriksa penempatan dan akun atasan.", 409);
  assert(!await one(db, "SELECT id FROM attendance_permit_requests WHERE employee_id=? AND work_date=? AND status='PENDING'", owner.id, day), "Pengajuan tanggal ini sedang menunggu persetujuan.", 409);
  assert(!await one(db, "SELECT id FROM attendance_day_notes WHERE employee_id=? AND work_date=? AND revoked_at IS NULL", owner.id, day), "Tanggal ini sudah memiliki keterangan absensi.", 409);
  assert(!await activeLeaveOn(db, owner.id, day), "Tanggal ini sudah punya pengajuan cuti. Lihat statusnya di menu Cuti.", 409);
  const row = await insert(db, "attendance_permit_requests", {
    employee_id: owner.id,
    device_id: deviceId,
    client_key: payload.client_key,
    work_date: day,
    reason,
    status: "PENDING"
  });
  await audit(db, {
    request_id: requestId
  }, "SUBMIT", "attendance_permit_requests", row.id, {
    employee_id: owner.id,
    device_id: deviceId,
    work_date: day
  });
  return {
    id: row.id,
    status: row.status
  };
}
async function admitDeviceAction(db, action, deviceId) {
  const d = await one(db, "SELECT * FROM attendance_devices WHERE id=?", deviceId);
  assert(d, unknownDevice, 401);
  return {
    allowed: await takeDeviceSlot(db, action, d)
  };
}
var effectiveEvent = (alias) => `NOT EXISTS (SELECT 1 FROM attendance_corrections c WHERE c.void_event_id=${alias}.id AND c.revoked_at IS NULL)`;
async function checkoutLimits(db, { lock = false, employeeId = null } = {}) {
  const anywhere = new Set((await outsideOfficePolicy(db, lock)).employee_ids);
  const codes = nightShiftPositions.map(() => "?").join(",");
  const placements = await all(db, `SELECT ep.employee_id,p.code,CAST(ep.valid_from AS TEXT) AS valid_from,CAST(ep.valid_to AS TEXT) AS valid_to
  FROM employee_placements ep JOIN positions p ON p.id=ep.position_id
  WHERE ep.is_primary=1 AND ep.employee_id IN (SELECT n.employee_id FROM employee_placements n JOIN positions np ON np.id=n.position_id
   WHERE n.is_primary=1 AND np.code IN (${codes})${employeeId ? " AND n.employee_id=?" : ""})`, ...nightShiftPositions, ...employeeId ? [employeeId] : []);
  const night = new Set(nightShiftPositions);
  return (id, since) => {
    const day = witaDate(Date.parse(since));
    const current = placements.filter((p) => p.employee_id === id && p.valid_from <= day && (!p.valid_to || p.valid_to >= day));
    return checkoutHoursFor({
      anywhere: anywhere.has(id),
      nightShiftPosition: current.length === 1 && night.has(current[0].code),
      since
    });
  };
}
async function attendanceOrder(db, employeeId, nowMs, lock = false) {
  const today2 = witaDate(nowMs), days = [today2, shiftDay(today2, -1)];
  const events = await all(db, `SELECT id,kind,work_date,recorded_at FROM attendance_events
  WHERE employee_id=? AND work_date IN (?,?) ORDER BY recorded_at,id`, employeeId, ...days);
  const corrections = await all(db, `SELECT work_date,in_at,out_at,void_event_id,created_at FROM attendance_corrections
  WHERE employee_id=? AND work_date IN (?,?) AND revoked_at IS NULL ORDER BY created_at,id`, employeeId, ...days);
  const limit = await checkoutLimits(db, {
    lock,
    employeeId
  });
  const [current, previous] = days.map((day) => {
    const { firstIn, lastOut, inAt, correctedOut } = effectiveAttendance(events.filter((e) => e.work_date === day), corrections.filter((c) => c.work_date === day));
    const checkedOut = Boolean(correctedOut || lastOut && inAt && (lastOut.recorded_at >= inAt || firstIn && lastOut.recorded_at >= firstIn.recorded_at));
    return {
      work_date: day,
      since: inAt,
      in_event_id: firstIn?.id || null,
      checkedOut
    };
  });
  const pending = [current, previous].filter((day) => day.since && !day.checkedOut);
  const session = pending.find((day) => withinCheckout(day.since, limit(employeeId, day.since), nowMs)) || null;
  const state = session ? "OPEN" : current.since ? "DONE" : "NONE";
  const expiredDay = !session && !current.checkedOut && pending.find((day) => Date.parse(day.since) <= nowMs && (day === current || withinCheckout(day.since, attendanceRules.sessionHours, nowMs)));
  const expired = Boolean(expiredDay);
  const basis = session?.since || expiredDay?.since || current.since || new Date(nowMs).toISOString();
  const checkoutHours = limit(employeeId, basis);
  return {
    state,
    session,
    checked_out: state === "DONE" && current.checkedOut,
    expired,
    checkout_hours: checkoutHours,
    checkout_until: session ? new Date(Date.parse(session.since) + checkoutHours * HOUR).toISOString() : null,
    allowed: {
      IN: state === "NONE",
      OUT: state === "OPEN"
    }
  };
}
function assertAttendanceOrder(order, kind) {
  if (order.allowed[kind]) return;
  if (kind === "IN") throw new AppError(409, order.state === "OPEN" ? "Absen MASUK sudah tercatat dan belum pulang. Yang bisa dilakukan sekarang absen PULANG." : "Absen MASUK hari ini sudah tercatat. Absen MASUK hanya sekali sehari.", {
    code: "ALREADY_CHECKED_IN"
  });
  if (order.checked_out) throw new AppError(409, "Absen PULANG hari ini sudah tercatat. Bila jamnya keliru, minta atasan langsung mengoreksinya di portal.", {
    code: "ALREADY_CHECKED_OUT"
  });
  if (order.expired) throw new AppError(409, `Batas absen PULANG (${order.checkout_hours} jam sejak absen masuk) sudah lewat. Minta atasan langsung mencatat jam pulang di portal.`, {
    code: "CHECKOUT_EXPIRED"
  });
  throw new AppError(409, "Belum absen MASUK hari ini, jadi absen PULANG belum bisa. Bila lupa absen masuk, minta atasan langsung mencatat jam masuk di portal.", {
    code: "NOT_CHECKED_IN"
  });
}
var attendanceKind = (kind) => kind === "IN" || kind === "OUT" ? kind : null;
var firstCheckInSql = (employee, day) => `SELECT i.id FROM attendance_events i
 WHERE i.employee_id=${employee} AND i.work_date=${day} AND i.kind='IN'
 AND ${effectiveEvent("i")}
 ORDER BY i.recorded_at,i.id LIMIT 1`;
async function deviceContext(db, deviceId, nowMs = Date.now(), peopleFormat) {
  const d = await one(db, "SELECT * FROM attendance_devices WHERE id=?", deviceId);
  assert(d, unknownDevice, 401);
  const view = await deviceView(db, d), base = {
    server_time: new Date(nowMs).toISOString(),
    device: view
  };
  if (d.status !== "ACTIVE") return base;
  if (d.kind === "SHARED") return {
    ...base,
    device: {
      ...view,
      status: "REVOKED",
      retired: true
    }
  };
  const everyone = await attendancePeople(db), owner = everyone.find((p) => p.id === d.owner_employee_id);
  if (!owner) return {
    ...base,
    device: {
      ...view,
      status: "REVOKED"
    }
  };
  const reportGroup = peopleFormat === "direct-reports" ? "team" : "unit";
  const indirectReports = canRecordIndirectReports(owner);
  const directory = indirectReports ? indexPeople(everyone) : null;
  const people = [{
    ...personView(owner),
    group: "owner"
  }, ...everyone.filter((p) => p.id !== owner.id && mayRecordFor(owner, p, directory)).map((p) => ({
    ...personView(p),
    group: reportGroup
  }))];
  const since = new Date(nowMs - 30 * 24 * HOUR).toISOString();
  const history = (await all(db, `SELECT e.kind,e.recorded_at,e.work_date,e.point_name,e.within_point,
 CASE WHEN e.kind='IN' AND e.id=(${firstCheckInSql("e.employee_id", "e.work_date")}) THEN 1 ELSE 0 END AS first_in
 FROM attendance_events e WHERE e.employee_id=? AND e.recorded_at>=? ORDER BY e.recorded_at DESC,e.id DESC LIMIT 80`, d.owner_employee_id, since)).map((r) => ({
    ...r,
    within_point: Number(r.within_point) === 1
  }));
  if (history.some((event) => event.kind === "IN")) {
    const calendar = await loadFixedSchedules(db, witaDate(Date.parse(since)), witaDate(nowMs), d.owner_employee_id);
    for (const event of history) if (Number(event.first_in) === 1) event.timing = arrivalTiming(calendar, d.owner_employee_id, event.work_date, event.recorded_at);
  }
  const points = Number((await one(db, "SELECT count(*) n FROM attendance_points WHERE is_active=1"))?.n || 0);
  return {
    ...base,
    people,
    history,
    indirect_reports: indirectReports,
    points_ready: points > 0
  };
}
async function searchPeople(db, deviceId, query) {
  const { owner } = await activeDevice(db, deviceId);
  const q = typeof query === "string" ? query.toLowerCase().replace(/[%_\\]/g, " ").replace(/\s+/g, " ").trim() : "";
  assert(q.length >= 3 && q.length <= 40, "Ketik minimal 3 huruf nama.", 422);
  const matches = await attendancePeople(db, "lower(e.full_name) LIKE ?", `%${q}%`);
  const directory = canRecordIndirectReports(owner) ? indexPeople(await attendancePeople(db)) : null;
  const currentOwner = directory ? directory.get(owner.id) : owner;
  return {
    people: matches.filter((p) => mayRecordFor(currentOwner, directory ? directory.get(p.id) : p, directory)).slice(0, 15).map(personView)
  };
}
async function personStatus(db, deviceId, employeeId, nowMs = Date.now()) {
  const { owner } = await activeDevice(db, deviceId);
  assert(typeof employeeId === "string" && employeeId.length <= 100, "Pilih nama terlebih dahulu.", 422);
  const person = await recordablePerson(db, owner, employeeId);
  const order = await attendanceOrder(db, employeeId, nowMs);
  const last = await one(db, `SELECT kind,recorded_at FROM attendance_events e WHERE employee_id=? AND work_date=? AND ${effectiveEvent("e")} ORDER BY recorded_at DESC,id DESC LIMIT 1`, employeeId, witaDate(nowMs));
  const own = owner.id === person.id;
  return {
    employee: personView(person),
    suggested: order.allowed.OUT ? "OUT" : "IN",
    state: order.state,
    allowed: order.allowed,
    checked_out: order.checked_out,
    expired: order.expired,
    checkout_hours: order.checkout_hours,
    checkout_until: own ? order.checkout_until : null,
    open_since: own ? order.session?.since || null : null,
    last_today: own ? last || null : null,
    server_time: new Date(nowMs).toISOString()
  };
}
var numeric = (v, min, max) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
function checkedAttendanceLocation(l) {
  assert(l && typeof l === "object" && numeric(l.latitude, -90, 90) && numeric(l.longitude, -180, 180) && numeric(l.accuracy, 0, 1e5) && numeric(l.age_ms, -6e4, 36e5), "Lokasi HP belum didapat. Nyalakan Lokasi lalu coba lagi.", 422);
  assert(l.age_ms <= attendanceRules.locationMaxAgeMinutes * 6e4, "Lokasi sudah lama diambil. Coba absen lagi.", 422);
  return {
    latitude: l.latitude,
    longitude: l.longitude,
    accuracy: l.accuracy,
    age_ms: Math.max(0, l.age_ms)
  };
}
function checkSubmission(payload) {
  const p = payload || {};
  assert(typeof p.client_key === "string" && uuid.test(p.client_key), "Kiriman tidak valid. Muat ulang halaman.", 400);
  assert(typeof p.employee_id === "string" && p.employee_id.length > 0 && p.employee_id.length <= 100, "Pilih nama terlebih dahulu.", 422);
  assert(["IN", "OUT"].includes(p.kind), "Pilih MASUK atau PULANG.", 422);
  const location = checkedAttendanceLocation(p.location);
  const photo = p.photo;
  assert(photo && typeof photo === "object" && photo.mime_type === "image/jpeg" && typeof photo.data === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(photo.data), "Selfie wajib diambil dari kamera.", 422);
  assert(numeric(photo.age_ms, -6e4, 36e5) && photo.age_ms <= attendanceRules.photoMaxAgeMinutes * 6e4, "Selfie sudah lama diambil. Ambil selfie lagi.", 422);
  const bytes = Buffer4.from(photo.data, "base64");
  assert(bytes.length > 0 && bytes.length <= attendanceRules.photoMaxBytes, "Ukuran selfie terlalu besar. Coba lagi.", 413);
  assert(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255, "Selfie wajib diambil dari kamera.", 422);
  return {
    client_key: p.client_key.toLowerCase(),
    employee_id: p.employee_id,
    kind: p.kind,
    confirmed_order: p.confirmed_order === true,
    location,
    bytes,
    checksum: createHash4("sha256").update(bytes).digest("hex")
  };
}
var activePoints = async (db) => await all(db, "SELECT * FROM attendance_points WHERE is_active=1 ORDER BY name,id");
var outsideOfficePolicyKey = "attendance_outside_office";
async function outsideOfficePolicy(db, lock = false) {
  const suffix = lock && typeof db.query === "function" ? " FOR SHARE" : "";
  const raw = (await one(db, "SELECT value FROM app_settings WHERE key=?" + suffix, outsideOfficePolicyKey))?.value ?? null;
  if (raw === null) return {
    version: 0,
    employee_ids: [],
    raw
  };
  const policy = JSON.parse(raw);
  assert(Number.isSafeInteger(policy?.version) && policy.version > 0 && Array.isArray(policy.employee_ids) && policy.employee_ids.every((id) => typeof id === "string"), "Pengaturan akses luar area belum bisa dibaca. Hubungi Pengelola Absensi.", 503);
  return {
    version: policy.version,
    employee_ids: policy.employee_ids,
    raw
  };
}
async function receiptOf(db, e, duplicate = false) {
  const person = await one(db, "SELECT full_name FROM employees WHERE id=?", e.employee_id);
  const first = e.kind === "IN" && (await one(db, firstCheckInSql("?", "?"), e.employee_id, e.work_date))?.id === e.id;
  const timing = first ? arrivalTiming(await loadFixedSchedules(db, e.work_date, e.work_date, e.employee_id), e.employee_id, e.work_date, e.recorded_at) : null;
  return {
    event_id: e.id,
    kind: e.kind,
    recorded_at: e.recorded_at,
    work_date: e.work_date,
    timing,
    employee: {
      id: e.employee_id,
      name: person?.full_name || ""
    },
    point_name: e.point_name || null,
    distance_m: e.distance_m == null ? null : Number(e.distance_m),
    within_point: Number(e.within_point) === 1,
    duplicate
  };
}
async function checkAttendanceArea(db, input, lock = false) {
  const match = matchPoint(await activePoints(db), input.location.latitude, input.location.longitude);
  if (match?.within) return match;
  const details = {
    point_name: match?.point.name ?? null,
    distance_m: match?.distance ?? null
  };
  const location = match ? `Lokasi Anda ${match.distance} m dari ${match.point.name}, di luar radius absen.` : "Belum ada titik absen aktif.";
  if (!(await outsideOfficePolicy(db, lock)).employee_ids.includes(input.employee_id)) {
    const instruction = match ? "Silakan absen dari dalam area yang diizinkan." : "Hubungi Pengelola Absensi untuk mengaktifkan titik absen.";
    throw new AppError(403, `${location} ${instruction}`, {
      ...details,
      code: match ? "OUTSIDE_FORBIDDEN" : "NO_ACTIVE_POINT"
    });
  }
  return match;
}
async function checkCaptureLocation(db, deviceId, payload, nowMs = Date.now()) {
  const { owner } = await activeDevice(db, deviceId);
  const employeeId = payload.employee_id;
  assert(typeof employeeId === "string" && employeeId.length > 0 && employeeId.length <= 100, "Pilih nama terlebih dahulu.", 422);
  await recordablePerson(db, owner, employeeId);
  const kind = attendanceKind(payload.kind);
  if (kind) assertAttendanceOrder(await attendanceOrder(db, employeeId, nowMs), kind);
  await checkAttendanceArea(db, {
    employee_id: employeeId,
    location: checkedAttendanceLocation(payload.location)
  });
  return {
    allowed: true
  };
}
async function prepareSubmission(db, deviceId, input, nowMs = Date.now()) {
  const { owner } = await activeDevice(db, deviceId);
  const dup = await one(db, "SELECT * FROM attendance_events WHERE device_id=? AND client_key=?", deviceId, input.client_key);
  if (dup) {
    assert(dup.employee_id === input.employee_id && dup.kind === input.kind, "Kiriman bentrok dengan absen sebelumnya. Muat ulang halaman.", 409);
    return {
      duplicate: true,
      receipt: await receiptOf(db, dup, true)
    };
  }
  await recordablePerson(db, owner, input.employee_id);
  assertAttendanceOrder(await attendanceOrder(db, input.employee_id, nowMs), input.kind);
  await checkAttendanceArea(db, input);
  return {
    duplicate: false
  };
}
async function recordSubmission(db, deviceId, input, stored, nowMs = Date.now()) {
  const { device: d, owner } = await activeDevice(db, deviceId);
  const dup = await one(db, "SELECT * FROM attendance_events WHERE device_id=? AND client_key=?", deviceId, input.client_key);
  if (dup) {
    assert(dup.employee_id === input.employee_id && dup.kind === input.kind, "Kiriman bentrok dengan absen sebelumnya. Muat ulang halaman.", 409);
    return await receiptOf(db, dup, true);
  }
  const person = await recordablePerson(db, owner, input.employee_id);
  const order = await attendanceOrder(db, person.id, nowMs, true);
  assertAttendanceOrder(order, input.kind);
  const match = await checkAttendanceArea(db, input, true);
  const recordedAt = new Date(nowMs).toISOString(), session = input.kind === "OUT" ? order.session : null;
  const current = {
    recorded_at: recordedAt,
    latitude: input.location.latitude,
    longitude: input.location.longitude,
    accuracy_m: input.location.accuracy
  };
  const previous = await one(db, `SELECT recorded_at,latitude,longitude,accuracy_m FROM attendance_events e WHERE employee_id=? AND recorded_at>=? AND ${effectiveEvent("e")} ORDER BY recorded_at DESC,id DESC LIMIT 1`, person.id, new Date(nowMs - attendanceRules.jumpWindowHours * HOUR).toISOString());
  const flags = [];
  if (!match) flags.push("TITIK_BELUM_ADA");
  else if (!match.within) flags.push("DI_LUAR_TITIK");
  if (input.location.accuracy > attendanceRules.accuracyLimit) flags.push("GPS_KURANG_AKURAT");
  if (jumped(previous, current)) flags.push("LOKASI_MELOMPAT");
  if (!await one(db, "SELECT id FROM attendance_reference_photos WHERE employee_id=?", person.id) && !await one(db, "SELECT id FROM attendance_events WHERE employee_id=? LIMIT 1", person.id)) flags.push("TANPA_FOTO_ACUAN");
  const row = await insert(db, "attendance_events", {
    employee_id: person.id,
    kind: input.kind,
    recorded_at: recordedAt,
    work_date: session ? session.work_date : witaDate(nowMs),
    pair_event_id: session?.in_event_id || null,
    device_id: d.id,
    client_key: input.client_key,
    latitude: input.location.latitude,
    longitude: input.location.longitude,
    accuracy_m: input.location.accuracy,
    location_captured_at: new Date(nowMs - input.location.age_ms).toISOString(),
    point_id: match?.point.id || null,
    point_name: match?.point.name || null,
    distance_m: match ? match.distance : null,
    within_point: match?.within ? 1 : 0,
    outside_reason: match?.within ? null : "IZIN_LUAR_AREA",
    outside_note: null,
    photo_storage_key: stored.key,
    photo_mime: "image/jpeg",
    photo_size: input.bytes.length,
    photo_checksum: input.checksum,
    photo_deleted_at: null,
    flags: JSON.stringify(flags),
    confirmed_order: input.confirmed_order ? 1 : 0
  });
  await run(db, "UPDATE attendance_devices SET last_seen_at=? WHERE id=?", recordedAt, d.id);
  return await receiptOf(db, row);
}
async function attendanceFormRequest({ action, body, clientIp, runTx, photos, nowMs = Date.now(), requestId, deviceLeave: deviceLeave2, notifications }) {
  assert(attendanceFormActions.includes(action), "Alamat tidak ditemukan.", 404);
  assert(await runTx(async (db) => await takeAttendanceIpSlot(db, action, clientIp)), "Terlalu banyak permintaan. Coba lagi beberapa menit kemudian.", 429);
  if (action === "registration") return await runTx(async (db) => await registrationPreview(db, body));
  if (action === "session") return await runTx(async (db) => await sessionPreview(db, body));
  if (action === "register" || action === "session-register") {
    const key2 = await checkRegistrationKey(body);
    let replaced = null;
    if (body.replaces != null) {
      const auth2 = parseSignedRequest(body.replaces), old = await runTx(async (db) => await signingDevice(db, auth2.deviceId));
      const token = typeof body.token === "string" ? body.token : "";
      assert(auth2.raw === JSON.stringify({
        token
      }), "Pendaftaran lama tidak dapat diganti. Muat ulang halaman.", 400);
      if (old) {
        await verifySignedRequest("replace", auth2, old, nowMs);
        replaced = auth2.deviceId;
      }
    }
    return await runTx(async (db) => action === "register" ? await activateDevice(db, body, key2, replaced, requestId) : await sessionRegister(db, body, key2, replaced, requestId));
  }
  const auth = parseSignedRequest(body), device = await runTx(async (db) => await signingDevice(db, auth.deviceId));
  await verifySignedRequest(action, auth, device, nowMs);
  assert((await runTx(async (db) => await admitDeviceAction(db, action, auth.deviceId))).allowed, "Terlalu banyak permintaan dari HP ini. Coba lagi beberapa menit kemudian.", 429);
  if (action === "context") {
    const context = await runTx(async (db) => await deviceContext(db, auth.deviceId, nowMs, auth.payload.people_format));
    if (notifications && auth.payload.notification_count === true && context.device.status === "ACTIVE" && context.device.kind === "PERSONAL") {
      try {
        context.unread = (await runTx((db) => notifications(db, "notification-count", {}, auth.deviceId))).unread;
      } catch {
      }
    }
    return context;
  }
  if (["notification-count", "notifications", "notifications-read", "push-subscribe", "push-unsubscribe"].includes(action)) {
    assert(typeof notifications === "function", "Notifikasi belum tersedia pada layanan ini.", 503);
    return await runTx((db) => notifications(db, action, auth.payload, auth.deviceId));
  }
  if (action === "permits") return await runTx(async (db) => await ownerPermits(db, auth.deviceId));
  if (action === "request-permit") return await runTx(async (db) => await requestPermit(db, auth.deviceId, auth.payload, requestId), {
    lock: `portal.permit:${device.owner_employee_id}`
  });
  if (["leave-context", "leave-preview", "leave-submit", "leave-cancel"].includes(action)) {
    assert(typeof deviceLeave2 === "function", "Fitur cuti tersedia pada layanan cloud. Hubungi SDM bila diperlukan.", 503);
    return await runTx(async (db) => {
      const { device: current, owner } = await activeDevice(db, auth.deviceId);
      return deviceLeave2(db, action, auth.payload, {
        deviceId: current.id,
        employeeId: owner.id,
        requestId
      });
    });
  }
  if (action === "search") return await runTx(async (db) => await searchPeople(db, auth.deviceId, auth.payload.query));
  if (action === "person") return await runTx(async (db) => await personStatus(db, auth.deviceId, auth.payload.employee_id, nowMs));
  if (action === "check-location") return await runTx(async (db) => await checkCaptureLocation(db, auth.deviceId, auth.payload, nowMs));
  if (action === "birthdays") return await runTx(async (db) => {
    await activeDevice(db, auth.deviceId);
    return await birthdaysToday(db, nowMs);
  });
  if (action === "birthday-photo") {
    const photo = await runTx(async (db) => {
      await activeDevice(db, auth.deviceId);
      return await birthdayPhoto(db, auth.payload.employee_id, nowMs);
    });
    return photoResponse(photo, await photos.get(photo.key));
  }
  const input = checkSubmission(auth.payload);
  const pre = await runTx(async (db) => await prepareSubmission(db, auth.deviceId, input, nowMs));
  if (pre.duplicate) return pre.receipt;
  const stored = await photos.put(input.bytes, "image/jpeg");
  let receipt;
  try {
    receipt = await runTx(async (db) => await recordSubmission(db, auth.deviceId, input, stored, nowMs), {
      lock: `portal.attendance:${input.employee_id}`
    });
  } catch (error) {
    await photos.discard(stored.key).catch(() => {
    });
    throw error;
  }
  if (receipt.duplicate) await photos.discard(stored.key).catch(() => {
  });
  return receipt;
}
var attendanceSubmitted = (action, result) => action === "submit" && result && result.duplicate === false;
var attendanceRetentionDue = (action, result) => attendanceSubmitted(action, result) || action === "context" && result?.device?.status === "ACTIVE";
async function takeRetentionLease(db, owner, nowMs, throttleHours, force) {
  const until = new Date(nowMs + 5 * 6e4).toISOString(), stamp = new Date(nowMs).toISOString(), due = new Date(nowMs - throttleHours * HOUR).toISOString();
  const changed = await run(db, `UPDATE attendance_state SET lease_owner=?,lease_until=?,updated_at=? WHERE id=1 AND (lease_until IS NULL OR lease_until<?)
  AND (?=1 OR last_retention_at IS NULL OR last_retention_at<?)`, owner, until, stamp, stamp, force ? 1 : 0, due);
  return changed.changes === 1;
}
async function expireReferences(db, nowMs) {
  const cutoff = witaDate(nowMs - attendanceRules.referenceRetentionDays * 24 * HOUR);
  return (await run(db, "DELETE FROM attendance_reference_photos WHERE employee_id IN (SELECT id FROM employees WHERE is_active=0 AND coalesce(ended_on,substr(updated_at,1,10))<?)", cutoff)).changes;
}
async function duePhotos(db, nowMs, limit) {
  return await all(db, `SELECT id,photo_storage_key FROM attendance_events e WHERE photo_storage_key IS NOT NULL AND recorded_at<?
  AND NOT EXISTS(SELECT 1 FROM attendance_reference_photos r WHERE r.event_id=e.id) ORDER BY recorded_at LIMIT ?`, new Date(nowMs - attendanceRules.photoRetentionDays * 24 * HOUR).toISOString(), limit);
}
async function markPhotoDeleted(db, id, key2) {
  return (await run(db, "UPDATE attendance_events SET photo_storage_key=NULL,photo_deleted_at=?,updated_at=?,row_version=row_version+1 WHERE id=? AND photo_storage_key=?", now(), now(), id, key2)).changes;
}
async function finishRetention(db, owner, deleted, error, nowMs) {
  await run(db, `UPDATE attendance_state SET lease_owner=NULL,lease_until=NULL,last_retention_at=?,last_error=?,deleted_photos=deleted_photos+?,updated_at=? WHERE id=1 AND lease_owner=?`, new Date(nowMs).toISOString(), error ? String(error).slice(0, 300) : null, deleted, now(), owner);
}
async function runAttendanceRetention({ runTx, photos, nowMs = Date.now(), owner = randomUUID3(), limit = 200, throttleHours = 6, force = false }) {
  if (!await runTx(async (db) => await takeRetentionLease(db, owner, nowMs, throttleHours, force))) return {
    skipped: true,
    deleted: 0
  };
  let deleted = 0, error = null;
  try {
    await runTx(async (db) => await expireReferences(db, nowMs));
    for (const row of await runTx(async (db) => await duePhotos(db, nowMs, limit))) {
      try {
        await photos.remove(row.photo_storage_key);
      } catch (failure) {
        if (failure?.status !== 404) throw failure;
      }
      deleted += await runTx(async (db) => await markPhotoDeleted(db, row.id, row.photo_storage_key));
    }
  } catch (failure) {
    error = failure instanceof AppError ? failure.message : "Penghapusan selfie lama belum berhasil.";
  }
  await runTx(async (db) => await finishRetention(db, owner, deleted, error, nowMs));
  return {
    skipped: false,
    deleted,
    error
  };
}

// supabase/functions/_shared/portal/leave-control.mjs
async function leaveControlEligible(db, user) {
  if (!user?.id) return false;
  const [row] = await db.query(`SELECT EXISTS(SELECT 1 FROM leave_controller_accounts WHERE user_id=$1)
  OR EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1 AND r.code='SUPER_ADMIN' AND r.is_active=1) allowed`, [user.id]);
  return row?.allowed === true;
}

// supabase/functions/_shared/portal/leave-approval.mjs
function leaveApprovalRoute(employee, byId, assert2) {
  const bossOf = (e) => {
    const boss = byId.get(e?.supervisor_employee_id);
    assert2(e && !e.placement_ambiguous && boss?.is_active === 1 && !boss.placement_ambiguous && boss.id !== e.id, "Data jenjang atasan belum lengkap atau tidak tunggal. Hubungi pengelola Kontrol Cuti.");
    return boss;
  };
  const first = bossOf(employee), head = /^Kepala Bidang\b/i.test(employee.position_name || ""), leader = /^Kepala Badan\b|^Pimpinan\b/i.test(first.position_name || "");
  if (head) assert2(leader, "Atasan kepala bidang harus Pimpinan/Kepala Badan. Periksa master penempatan.");
  const route = head || leader ? [first] : [first, bossOf(first)];
  assert2((/* @__PURE__ */ new Set([employee.id, ...route.map((e) => e.id)])).size === route.length + 1, "Struktur atasan berulang. Periksa master penempatan.");
  return route.map((e) => ({ id: e.id, name: e.full_name }));
}
async function activeLeaveApproverIds(db) {
  const rows = await db.query("SELECT DISTINCT employee_id FROM public.app_users WHERE status='ACTIVE' AND employee_id IS NOT NULL", []);
  return new Set(rows.map((r) => r.employee_id));
}
function assertReadyLeaveRoute(route, activeAccounts, assert2) {
  const unavailable = route.filter((a) => !activeAccounts.has(a.id));
  assert2(!unavailable.length, "Akun portal atasan pada jenjang persetujuan belum aktif. Hubungi SDM untuk memeriksa akun atasan.", 409);
  return route;
}

// public/leave-policy.js
var LEAVE_TYPES = Object.freeze([
  { code: "ANNUAL", name: "Cuti tahunan", max_days: 366, calendar_days: false, deducts_balance: true, entitlement: "Sesuai saldo cuti tahunan", note: "Pilih hanya hari kerja Anda. Saldo dipotong setelah persetujuan terakhir." },
  { code: "MARRIAGE", name: "Menikah", max_days: 3, calendar_days: false, deducts_balance: false, entitlement: "3 hari", note: "Tenaga kerja yang bersangkutan menikah: maksimal 3 hari kerja." },
  { code: "CHILD_MARRIAGE", name: "Menikahkan anak", max_days: 2, calendar_days: false, deducts_balance: false, entitlement: "2 hari", note: "Menikahkan anak: maksimal 2 hari kerja." },
  { code: "FAMILY_BEREAVEMENT", name: "Keluarga inti meninggal dunia", max_days: 2, calendar_days: false, deducts_balance: false, entitlement: "2 hari", note: "Suami/istri, orang tua/mertua, atau anak/menantu meninggal dunia: maksimal 2 hari kerja. Sebutkan hubungan keluarga dalam alasan." },
  { code: "HOUSEHOLD_BEREAVEMENT", name: "Keluarga serumah meninggal dunia", max_days: 1, calendar_days: false, deducts_balance: false, entitlement: "1 hari", note: "Keluarga yang tinggal serumah meninggal dunia: maksimal 1 hari kerja." },
  { code: "WIFE_CHILDBIRTH", name: "Istri melahirkan", max_days: 2, calendar_days: false, deducts_balance: false, entitlement: "2 hari", note: "Suami mendapat cuti saat istri melahirkan: maksimal 2 hari kerja." },
  { code: "MATERNITY", name: "Melahirkan", max_days: 84, calendar_days: true, deducts_balance: false, entitlement: "3 bulan / 12 minggu", note: "Menggunakan acuan 12 minggu (84 hari kalender), dengan ketentuan 6 minggu sebelum dan 6 minggu setelah melahirkan. Atasan memverifikasi jadwalnya." },
  { code: "MISCARRIAGE", name: "Keguguran", max_days: 45, calendar_days: true, deducts_balance: false, entitlement: "1,5 bulan", note: "Untuk tenaga kerja perempuan, sesuai surat keterangan dokter kandungan. Batas sistem 45 hari kalender (acuan 30 hari per bulan); pilih tanggal sesuai surat dokter dan jelaskan dalam alasan." }
].map(Object.freeze));
var getLeaveType = (code) => LEAVE_TYPES.find((t) => t.code === (code ?? "ANNUAL"));

// supabase/functions/_shared/portal/leaves.mjs
var eligible = (e) => Boolean(e?.is_active === 1 && ["Pegawai Kontrak (PKWT)", "Pegawai Probation"].includes(e.employment_status));
var uuid2 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function leaveRoutes({ db, user, p, method, body = {}, url }, services) {
  const { assert: assert2, can, has, audit: audit2, today: today2, formLink, deviceSubmission } = services;
  db.authorizationCache ??= /* @__PURE__ */ new Map();
  const q = (sql, ...values) => db.query(sql, values), one2 = async (sql, ...values) => (await q(sql, ...values))[0];
  const day = today2(), stamp = () => (/* @__PURE__ */ new Date()).toISOString(), id = p[1], action = p[2];
  assert2(!user.must_change_password, "Ganti password awal terlebih dahulu.", 428);
  const controlEligible = !formLink && !deviceSubmission && await leaveControlEligible(db, user);
  const validDate = (value) => {
    assert2(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, "Tanggal tidak valid.");
    return value;
  };
  const clean = (value, label, max = 2e3) => {
    assert2(typeof value === "string" && value.trim().length > 0 && value.length <= max, `${label} wajib diisi (maksimal ${max} karakter).`);
    return value.trim();
  };
  const people = await q(`SELECT e.id,e.employee_no,e.full_name,e.employment_status,e.is_active,e.joined_on,e.ended_on,
   ep.supervisor_employee_id,p.org_unit_id,p.name position_name,u.name unit_name
   FROM employees e LEFT JOIN employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1
     AND ep.valid_from<=$1 AND (ep.valid_to IS NULL OR ep.valid_to>=$1)
   LEFT JOIN positions p ON p.id=ep.position_id LEFT JOIN org_units u ON u.id=p.org_unit_id
   ORDER BY e.full_name,e.id`, day);
  const groups = /* @__PURE__ */ new Map();
  for (const e of people) {
    const list = groups.get(e.id) || [];
    list.push(e);
    groups.set(e.id, list);
  }
  const employees = [...groups.values()].map((list) => ({ ...list[0], placement_ambiguous: list.length !== 1 }));
  const byId = new Map(employees.map((e) => [e.id, e])), me = byId.get(user.employee_id);
  const subordinateIds = /* @__PURE__ */ new Set(), queue = user.employee_id ? [user.employee_id] : [];
  while (queue.length) {
    const parent = queue.shift();
    for (const e of employees) if (!e.placement_ambiguous && e.supervisor_employee_id === parent && !subordinateIds.has(e.id) && e.id !== user.employee_id) {
      subordinateIds.add(e.id);
      queue.push(e.id);
    }
  }
  const reportAccess = /* @__PURE__ */ new Map();
  for (const e of employees) reportAccess.set(e.id, controlEligible && await can(db, user, "hr.leaves.read", { employee_id: e.id, org_unit_id: e.org_unit_id }));
  const privateAllowed = (e) => Boolean(e && (e.id === user.employee_id || !deviceSubmission && (subordinateIds.has(e.id) || reportAccess.get(e.id))));
  const calendarAllowed = (e) => privateAllowed(e) || !deviceSubmission && Boolean(me?.org_unit_id && e?.org_unit_id === me.org_unit_id);
  const activeApprovers = await activeLeaveApproverIds(db);
  const routeFor = (e) => leaveApprovalRoute(e, byId, assert2);
  const readyRouteFor = (e) => assertReadyLeaveRoute(routeFor(e), activeApprovers, assert2), supervisor = (e) => readyRouteFor(e)[0];
  const stepRows = (requestIds) => requestIds.length ? q("SELECT * FROM leave_approval_steps WHERE request_id=ANY($1::text[]) ORDER BY cycle_no,step_no", requestIds) : [];
  const progress = (r2, allSteps) => {
    let route;
    try {
      route = routeFor(byId.get(r2.employee_id));
    } catch {
      return { valid: false, steps: allSteps, current: null, total: 0 };
    }
    const stored = allSteps.filter((s) => s.cycle_no === r2.approval_cycle), legacy = !stored.length;
    if (legacy && !["PENDING", "CANCELLATION_PENDING"].includes(r2.status)) return { valid: false, steps: [], current: null, total: route.length, legacy: true, route };
    const steps = legacy ? route.map((a, i) => ({ step_no: i + 1, approver_employee_id: a.id, state: i ? "WAITING" : "PENDING", cycle_no: r2.approval_cycle, purpose: r2.status === "CANCELLATION_PENDING" ? "CANCELLATION" : "APPROVAL" })) : stored;
    const current = steps.find((s) => s.state === "PENDING");
    const valid = steps.length === route.length && steps.every((s, i) => s.approver_employee_id === route[i].id) && Boolean(current && current.approver_employee_id === r2.approver_employee_id && steps.filter((s) => s.step_no < current.step_no).every((s) => s.state === "APPROVED") && steps.filter((s) => s.step_no > current.step_no).every((s) => s.state === "WAITING"));
    return { valid, steps, current, total: route.length, legacy, route };
  };
  const canDecide = (r2, steps) => {
    const p2 = progress(r2, steps);
    return Boolean(["PENDING", "CANCELLATION_PENDING"].includes(r2.status) && p2.valid && p2.current.approver_employee_id === user.employee_id && r2.employee_id !== user.employee_id);
  };
  const createSteps = async (requestId, cycle, purpose, route) => {
    for (let i = 0; i < route.length; i++) await q("INSERT INTO leave_approval_steps(request_id,cycle_no,step_no,purpose,approver_employee_id,state) VALUES($1,$2,$3,$4,$5,$6)", requestId, cycle, i + 1, purpose, route[i].id, i ? "WAITING" : "PENDING");
  };
  if (id === "notifications" && method === "GET") {
    const raw = user.employee_id ? await q("SELECT to_jsonb(r) row FROM leave_requests r WHERE approver_employee_id=$1 AND status IN ('PENDING','CANCELLATION_PENDING') ORDER BY id", user.employee_id) : [];
    const steps = await stepRows(raw.map((x) => x.row.id)), rows = raw.map((x) => x.row).filter((r2) => canDecide(r2, steps.filter((s) => s.request_id === r2.id))).map((r2) => ({ id: r2.id, status: r2.status, row_version: r2.row_version }));
    const digest2 = async (v) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))].map((x) => x.toString(16).padStart(2, "0")).join("");
    return { total: rows.length, pending: rows.filter((r2) => r2.status === "PENDING").length, cancellations: rows.filter((r2) => r2.status === "CANCELLATION_PENDING").length, signature: rows.length ? await digest2(JSON.stringify(rows)) : "", keys: await Promise.all(rows.map((r2) => digest2(`${r2.id}:${r2.status}:${r2.row_version}`))) };
  }
  const request = async (requestId) => {
    const r2 = (await one2("SELECT to_jsonb(r) row FROM leave_requests r WHERE id=$1 FOR UPDATE", requestId))?.row;
    assert2(r2, "Pengajuan tidak ditemukan.", 404);
    assert2(privateAllowed(byId.get(r2.employee_id)), "Akses pengajuan ditolak.", 403);
    return r2;
  };
  const requestDays = async (requestId) => q("SELECT work_date::text work_date,balance_year,state FROM leave_request_days WHERE request_id=$1 ORDER BY work_date", requestId);
  const balanceRows = async (employeeId) => q("SELECT to_jsonb(b) row FROM leave_effective_balances b WHERE employee_id=$1 ORDER BY expires_on", employeeId);
  const longDate = (row) => row ? new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(row.work_date)) : null;
  const izinOn = async (employeeId, dates2) => longDate(await one2("SELECT work_date FROM attendance_day_notes WHERE employee_id=$1 AND work_date=ANY($2::text[]) AND kind='IZIN' AND revoked_at IS NULL ORDER BY work_date LIMIT 1", employeeId, dates2));
  const pendingPermitOn = async (employeeId, dates2) => {
    if (!(await one2("SELECT to_regclass('portal.attendance_permit_requests') IS NOT NULL AS ready"))?.ready) return null;
    return longDate(await one2("SELECT work_date FROM attendance_permit_requests WHERE employee_id=$1 AND work_date=ANY($2::text[]) AND status='PENDING' ORDER BY work_date LIMIT 1", employeeId, dates2));
  };
  const heldRows = async (employeeId) => q("SELECT balance_year,count(*)::int days FROM leave_request_days WHERE employee_id=$1 AND state='PENDING' AND balance_year IS NOT NULL GROUP BY balance_year", employeeId);
  const conflicts = async (dates2) => {
    if (!me?.org_unit_id) return [];
    const rows = await q(`SELECT d.employee_id,d.work_date::text work_date FROM leave_request_days d
    JOIN leave_requests r ON r.id=d.request_id WHERE d.state='APPROVED' AND r.status IN ('APPROVED','CANCELLATION_PENDING')
      AND d.work_date=ANY($1::date[]) AND d.employee_id<>$2`, dates2, me.id);
    return rows.filter((r2) => byId.get(r2.employee_id)?.org_unit_id === me.org_unit_id).map((r2) => ({ date: r2.work_date, name: byId.get(r2.employee_id).full_name }));
  };
  const plan = async (input, code) => {
    const type2 = getLeaveType(code);
    assert2(type2, "Jenis cuti tidak valid.");
    assert2(eligible(me), "Status pegawai tidak memenuhi syarat pengajuan cuti.", 403);
    const route = readyRouteFor(me), boss = route[0];
    assert2(Array.isArray(input) && input.length >= 1 && input.length <= 366, "Pilih minimal satu hari kerja, maksimal 366 hari.");
    const dates2 = input.map(validDate).sort();
    assert2(new Set(dates2).size === dates2.length, "Tanggal hari kerja tidak boleh berulang.");
    assert2(dates2.length <= type2.max_days, `${type2.name} maksimal ${type2.entitlement}.`);
    if (type2.calendar_days) assert2(dates2.every((d, i) => !i || Date.parse(d) - Date.parse(dates2[i - 1]) === 864e5), "Cuti ini dihitung dalam hari kalender berurutan, termasuk hari libur.");
    assert2(dates2.every((d) => d >= day), "Pengajuan baru tidak dapat memakai tanggal yang sudah lewat.");
    assert2(!await one2("SELECT 1 FROM leave_request_days WHERE employee_id=$1 AND work_date=ANY($2::date[]) AND state IN ('PENDING','APPROVED') LIMIT 1", me.id, dates2), "Tanggal tersebut sudah memiliki pengajuan aktif.");
    const pendingPermit = await pendingPermitOn(me.id, dates2);
    assert2(!pendingPermit, `Tanggal ${pendingPermit} sudah punya pengajuan izin yang menunggu keputusan. Hubungi atasan sebelum mengajukan cuti.`, 409);
    const izin = await izinOn(me.id, dates2);
    assert2(!izin, `Tanggal ${izin} sudah tercatat izin di Absensi. Minta atasan langsung mencabut izinnya dulu bila ingin memakai cuti.`, 409);
    if (!type2.deducts_balance) return { dates: dates2, leave_type: type2.code, allocations: dates2.map((date2) => ({ date: date2, balance_year: null })), approver: boss, approvers: route, conflicts: await conflicts(dates2) };
    const balances = (await balanceRows(me.id)).map((x) => x.row), held = new Map((await heldRows(me.id)).map((r2) => [r2.balance_year, r2.days]));
    const available = balances.map((b) => ({ ...b, left: Math.max(0, b.available_days - (held.get(b.balance_year) || 0)) }));
    const allocations = [];
    for (const date2 of dates2) {
      const b = available.find((b2) => b2.left > 0 && b2.effective_from <= date2 && b2.expires_on > date2 && b2.closed_at === null);
      assert2(b, "Saldo yang berlaku pada tanggal pilihan tidak mencukupi. Saldo tahun mendatang belum dapat dipakai sebelum diberikan.");
      b.left--;
      allocations.push({ date: date2, balance_year: b.balance_year });
    }
    return { dates: dates2, leave_type: type2.code, allocations, approver: boss, approvers: route, conflicts: await conflicts(dates2) };
  };
  const locked = () => q("SELECT pg_advisory_xact_lock(hashtextextended('portal.leave_year_maintenance',0))");
  const manageLink = async (e) => Boolean(controlEligible && e && await can(db, user, "hr.leaves.manage", { employee_id: e.id, org_unit_id: e.org_unit_id }));
  const manageShared = Boolean(controlEligible && await can(db, user, "hr.leaves.manage", {}));
  if (id === "shared-form") {
    assert2(manageShared, "Tautan semua pegawai hanya dapat dikelola SDM dengan cakupan seluruh organisasi.", 403);
    const current = () => one2("SELECT id,share_token token,expires_at::text expires_at FROM leave_shared_form_links WHERE revoked_at IS NULL AND expires_at>now()");
    if (method === "GET") return { link: await current() || null };
    assert2(method === "POST" && ["issue", "revoke"].includes(body.action), "Tindakan tautan tidak valid.");
    await locked();
    await q("UPDATE leave_shared_form_links SET revoked_at=now() WHERE revoked_at IS NULL");
    if (body.action === "revoke") {
      await audit2(db, user, "LEAVE_SHARED_FORM_REVOKED", "leave_shared_form_links", "all");
      return { ok: true };
    }
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const linkId = crypto.randomUUID();
    await q("INSERT INTO leave_shared_form_links(id,token_hash,share_token,created_by,expires_at) VALUES($1,$2,$3,$4,now()+interval '90 days')", linkId, hash, token, user.id);
    await audit2(db, user, "LEAVE_SHARED_FORM_ISSUED", "leave_shared_form_links", linkId, { audience: "ALL_ELIGIBLE_EMPLOYEES" });
    return { link: await current() };
  }
  if (id === "form-links") {
    assert2(!formLink, "Akses ditolak.", 403);
    if (method === "GET") {
      const allowed = [];
      for (const e2 of employees) if (await manageLink(e2)) allowed.push(e2.id);
      assert2(allowed.length, "Hanya pengelola data pegawai yang dapat mengelola tautan.", 403);
      return { items: allowed.length ? await q("SELECT id,employee_id,created_at::text created_at,expires_at::text expires_at FROM leave_form_links WHERE employee_id=ANY($1::text[]) AND revoked_at IS NULL AND expires_at>now()", allowed) : [] };
    }
    assert2(method === "POST", "Alamat tidak ditemukan.", 404);
    const e = byId.get(body.employee_id);
    assert2(await manageLink(e), "Hanya pengelola data pegawai yang dapat mengelola tautan.", 403);
    await locked();
    assert2(["issue", "revoke"].includes(body.action), "Tindakan tautan tidak valid.");
    if (body.action === "issue") {
      assert2(eligible(e), "THL atau pegawai nonaktif tidak memperoleh formulir cuti.", 403);
      supervisor(e);
    }
    await q("UPDATE leave_form_links SET revoked_at=now() WHERE employee_id=$1 AND revoked_at IS NULL", e.id);
    if (body.action === "revoke") {
      await audit2(db, user, "LEAVE_FORM_REVOKED", "employees", e.id);
      return { ok: true };
    }
    const bytes = crypto.getRandomValues(new Uint8Array(32)), token = [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
    const digest2 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const linkId = crypto.randomUUID(), link = await one2("INSERT INTO leave_form_links(id,employee_id,token_hash,created_by,expires_at) VALUES($1,$2,$3,$4,now()+interval '90 days') RETURNING expires_at::text expires_at", linkId, e.id, digest2, user.id);
    await audit2(db, user, "LEAVE_FORM_ISSUED", "leave_form_links", linkId, { employee_id: e.id, expires_at: link.expires_at });
    return { token, expires_at: link.expires_at, name: e.full_name };
  }
  if (method === "GET" && !id) {
    const year = Number(url.searchParams.get("year") || day.slice(0, 4));
    assert2(Number.isInteger(year) && year >= 2026 && year <= 2100, "Tahun laporan tidak valid.");
    const visibleEmployees = employees.filter(privateAllowed), visibleIds = visibleEmployees.map((e) => e.id);
    const rawBalances = visibleIds.length ? await q("SELECT to_jsonb(b) row FROM leave_effective_balances b WHERE employee_id=ANY($1::text[]) ORDER BY balance_year", visibleIds) : [];
    const holds = visibleIds.length ? await q("SELECT employee_id,balance_year,count(*)::int days FROM leave_request_days WHERE employee_id=ANY($1::text[]) AND state='PENDING' AND balance_year IS NOT NULL GROUP BY employee_id,balance_year", visibleIds) : [];
    const balances = visibleEmployees.map((e) => {
      const buckets = rawBalances.map((r2) => r2.row).filter((b) => b.employee_id === e.id).map((b) => ({ ...b, reserved_days: holds.find((h) => h.employee_id === e.id && h.balance_year === b.balance_year)?.days || 0 }));
      const usable = buckets.reduce((n, b) => n + b.available_days, 0), reserved = buckets.filter((b) => b.available_days > 0).reduce((n, b) => n + b.reserved_days, 0);
      return {
        employee_id: e.id,
        employee_no: e.employee_no,
        name: e.full_name,
        unit_id: e.org_unit_id,
        unit_name: e.unit_name,
        position_name: e.position_name,
        employment_status: e.employment_status,
        is_active: e.is_active,
        eligible: eligible(e),
        buckets,
        available_days: Math.max(0, usable - reserved),
        book_days: usable,
        reserved_days: reserved,
        used_days: buckets.filter((b) => b.balance_year === year).reduce((n, b) => n + b.consumed_days, 0)
      };
    });
    for (const b of balances) b.can_manage_form_link = await manageLink(byId.get(b.employee_id));
    const rows = visibleIds.length ? await q(`SELECT to_jsonb(r)||jsonb_build_object('dates',
     (SELECT jsonb_agg(work_date::text ORDER BY work_date) FROM leave_request_days WHERE request_id=r.id)) row
    FROM leave_requests r WHERE employee_id=ANY($1::text[])
    AND (first_date<=$3::date AND last_date>=$2::date OR status IN ('PENDING','CANCELLATION_PENDING')
     OR employee_id=$4 AND last_date>=$5::date) ORDER BY created_at DESC`, visibleIds, year + "-01-01", year + "-12-31", user.employee_id, day) : [];
    const allSteps = await stepRows(rows.map((x) => x.row.id));
    const requests = rows.map(({ row: r2 }) => {
      const e = byId.get(r2.employee_id);
      const history2 = allSteps.filter((s) => s.request_id === r2.id), p2 = progress(r2, history2);
      return {
        ...r2,
        employee_name: e.full_name,
        employee_no: e.employee_no,
        unit_id: e.org_unit_id,
        unit_name: e.unit_name,
        approver_name: byId.get(r2.approver_employee_id)?.full_name || "Atasan",
        can_decide: canDecide(r2, history2),
        current_step: p2.current?.step_no || null,
        total_steps: p2.total,
        approval_steps: (history2.length ? history2 : p2.steps).map((s) => ({ ...s, approver_name: byId.get(s.approver_employee_id)?.full_name || "Atasan" })),
        can_cancel: r2.employee_id === user.employee_id && ["PENDING", "APPROVED"].includes(r2.status) && r2.dates.every((d) => d >= day),
        supervisor_changed: ["PENDING", "CANCELLATION_PENDING"].includes(r2.status) && !p2.valid
      };
    });
    const calendarIds = employees.filter(calendarAllowed).map((e) => e.id);
    const calendar = calendarIds.length ? await q(`SELECT d.employee_id,d.work_date::text date FROM leave_request_days d JOIN leave_requests r ON r.id=d.request_id
    WHERE d.employee_id=ANY($1::text[]) AND d.state='APPROVED' AND r.status IN ('APPROVED','CANCELLATION_PENDING')
    AND d.work_date BETWEEN $2::date AND $3::date ORDER BY d.work_date`, calendarIds, year + "-01-01", year + "-12-31") : [];
    for (const r2 of requests) r2.conflicts = calendar.filter((c) => c.employee_id !== r2.employee_id && byId.get(c.employee_id)?.org_unit_id === r2.unit_id && r2.dates.includes(c.date)).map((c) => ({ date: c.date, name: byId.get(c.employee_id).full_name }));
    let boss = null, myRoute = [], requestBlockReason = null;
    try {
      if (me && eligible(me)) {
        myRoute = readyRouteFor(me);
        boss = myRoute[0];
      }
    } catch (error) {
      requestBlockReason = error.message;
    }
    return {
      today: day,
      year,
      me: me ? { id: me.id, name: me.full_name, eligible: eligible(me), employment_status: me.employment_status } : null,
      approver: boss,
      approvers: myRoute,
      request_block_reason: requestBlockReason,
      balances,
      requests,
      leave_types: LEAVE_TYPES,
      calendar: calendar.map((r2) => ({ ...r2, name: byId.get(r2.employee_id)?.full_name, unit_name: byId.get(r2.employee_id)?.unit_name })),
      capabilities: { can_request: eligible(me) && Boolean(boss), can_export: controlEligible && await has(db, user, "hr.leaves.export"), can_manage_shared_form: manageShared, can_manage_form_links: controlEligible && await has(db, user, "hr.leaves.manage"), can_manage_reports: visibleEmployees.some((e) => e.id !== user.employee_id && reportAccess.get(e.id)) },
      rules: { annual_credit: 12, next_credit_year: Math.max(2027, Number(day.slice(0, 4)) + 1), prior_year_valid_through: "31 Maret", approval: "Atasan langsung \u2192 atasan satu tingkat di atasnya; berhenti di Pimpinan" }
    };
  }
  if (method === "GET" && id === "history") {
    const employeeId = url.searchParams.get("employee_id") || user.employee_id;
    assert2(privateAllowed(byId.get(employeeId)), "Akses riwayat saldo ditolak.", 403);
    return { employee_name: byId.get(employeeId).full_name, items: await q(`SELECT event_type,balance_year,delta_days,before_days,after_days,effective_date::text effective_date,created_at::text created_at
    FROM leave_balance_events WHERE employee_id=$1 ORDER BY created_at DESC,id DESC LIMIT 500`, employeeId) };
  }
  if (method === "POST" && id === "export-audit") {
    assert2(controlEligible && await has(db, user, "hr.leaves.export"), "Akses ekspor ditolak.", 403);
    const employeeIds = body.employee_ids;
    assert2(Array.isArray(employeeIds) && employeeIds.length <= 1e3, "Daftar ekspor tidak valid.");
    for (const employeeId of employeeIds) {
      const e = byId.get(employeeId);
      assert2(e && await can(db, user, "hr.leaves.export", { employee_id: e.id, org_unit_id: e.org_unit_id }) && privateAllowed(e), "Cakupan ekspor ditolak.", 403);
    }
    await audit2(db, user, "EXPORT", "leave_requests", "report", { employee_count: employeeIds.length, kind: body.kind || "balances" });
    return { ok: true };
  }
  assert2(method === "POST", "Alamat cuti tidak ditemukan.", 404);
  await locked();
  if (id === "preview") return plan(body.dates, body.leave_type);
  if (!id) {
    assert2(uuid2.test(body.client_key || ""), "Kunci pengiriman tidak valid.");
    const reason = clean(body.reason, "Alasan cuti");
    const type2 = getLeaveType(body.leave_type);
    assert2(type2, "Jenis cuti tidak valid.");
    const canonical = JSON.stringify({ dates: Array.isArray(body.dates) ? [...body.dates].sort() : body.dates, reason, ...type2.deducts_balance ? {} : { leave_type: type2.code } });
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const prior = (await (deviceSubmission ? one2("SELECT to_jsonb(r) row FROM leave_requests r WHERE submission_source='DEVICE' AND employee_id=$1 AND client_key=$2", me?.id, body.client_key) : formLink?.shared ? one2("SELECT to_jsonb(r) row FROM leave_requests r WHERE source_shared_form_link_id=$1 AND employee_id=$2 AND client_key=$3", formLink.id, me?.id, body.client_key) : one2(formLink ? "SELECT to_jsonb(r) row FROM leave_requests r WHERE source_form_link_id=$1 AND client_key=$2" : "SELECT to_jsonb(r) row FROM leave_requests r WHERE created_by=$1 AND client_key=$2", formLink?.id || user.id, body.client_key)))?.row;
    if (prior) {
      assert2(prior.payload_hash === hash, "Kunci pengiriman sudah dipakai untuk isi berbeda.", 409);
      return { id: prior.id, status: prior.status, duplicate: true };
    }
    assert2(eligible(me), "Status pegawai tidak memenuhi syarat pengajuan cuti.", 403);
    await q("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `portal.permit:${me.id}`);
    const planned = await plan(body.dates, type2.code), requestId = crypto.randomUUID(), now2 = stamp();
    const device = deviceSubmission ? { column: ",source_attendance_device_id", value: ",$16", args: [deviceSubmission.deviceId] } : { column: "", value: "", args: [] };
    await q(`INSERT INTO leave_requests(id,employee_id,approver_employee_id,first_date,last_date,day_count,reason,client_key,payload_hash,created_by,created_at,updated_at,submission_source,source_form_link_id,source_shared_form_link_id,leave_type${device.column})
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15${device.value})`, requestId, me.id, planned.approver.id, planned.dates[0], planned.dates.at(-1), planned.dates.length, reason, body.client_key, hash, user.id, now2, deviceSubmission ? "DEVICE" : formLink ? "FORM" : "PORTAL", formLink && !formLink.shared ? formLink.id : null, formLink?.shared ? formLink.id : null, type2.code, ...device.args);
    for (const a of planned.allocations) await q("INSERT INTO leave_request_days(request_id,employee_id,work_date,balance_year,state,leave_type) VALUES($1,$2,$3,$4,'PENDING',$5)", requestId, me.id, a.date, a.balance_year, type2.code);
    await createSteps(requestId, 1, "APPROVAL", planned.approvers);
    await audit2(db, user, "LEAVE_SUBMITTED", "leave_requests", requestId, { days: planned.dates.length, leave_type: type2.code, approver_employee_id: planned.approver.id, conflict_days: planned.conflicts.length, submission_source: deviceSubmission ? "DEVICE" : formLink ? "FORM" : "PORTAL", source_attendance_device_id: deviceSubmission?.deviceId || null, employee_id: me.id, source_form_link_id: formLink && !formLink.shared ? formLink.id : null, source_shared_form_link_id: formLink?.shared ? formLink.id : null });
    return { id: requestId, status: "PENDING", conflicts: planned.conflicts };
  }
  const r = await request(id), dates = await requestDays(id);
  assert2(Number.isInteger(body.row_version) && body.row_version === r.row_version, "Pengajuan sudah berubah. Muat ulang.", 409);
  assert2(dates.length === r.day_count, "Rincian hari tidak konsisten. Hubungi SDM.", 409);
  const type = getLeaveType(r.leave_type);
  assert2(type && dates.every((d) => type.deducts_balance ? d.balance_year !== null : d.balance_year === null), "Alokasi jenis cuti tidak konsisten. Hubungi SDM.", 409);
  const setStatus = async (status, note2, decided = false) => {
    await q(`UPDATE leave_requests SET status=$1,decision_note=$2,updated_at=$3,row_version=row_version+1,
    decided_by=CASE WHEN $4 THEN $5::uuid ELSE decided_by END,decided_at=CASE WHEN $4 THEN $3 ELSE decided_at END WHERE id=$6`, status, note2 || null, stamp(), decided, user.id, r.id);
    return { id: r.id, status };
  };
  if (action === "cancel") {
    assert2(r.employee_id === user.employee_id, "Hanya pemohon dapat meminta pembatalan.", 403);
    assert2(["PENDING", "APPROVED"].includes(r.status) && dates.every((d) => d.work_date >= day), "Pengajuan ini tidak dapat dibatalkan melalui proses ini.", 409);
    const note2 = clean(body.note, "Alasan pembatalan"), status = r.status === "PENDING" ? "CANCELLED" : "CANCELLATION_PENDING";
    if (status === "CANCELLED") await q("UPDATE leave_request_days SET state='RELEASED' WHERE request_id=$1", r.id);
    if (status === "CANCELLED") await q("UPDATE leave_approval_steps SET state='CANCELLED' WHERE request_id=$1 AND state IN ('PENDING','WAITING')", r.id);
    else {
      const route = readyRouteFor(byId.get(r.employee_id)), cycle = r.approval_cycle + 1;
      await createSteps(r.id, cycle, "CANCELLATION", route);
      await q("UPDATE leave_requests SET approval_cycle=$1,approver_employee_id=$2 WHERE id=$3", cycle, route[0].id, r.id);
    }
    await q("UPDATE leave_requests SET cancellation_reason=$1 WHERE id=$2", note2, r.id);
    await setStatus(status, null);
    await audit2(db, user, "LEAVE_CANCELLATION_REQUESTED", "leave_requests", r.id, { status, ...deviceSubmission ? { submission_source: "DEVICE", source_attendance_device_id: deviceSubmission.deviceId, employee_id: r.employee_id } : {} }, note2);
    return { id: r.id, status };
  }
  const history = await stepRows([r.id]), approval = progress(r, history);
  assert2(action === "decision" && canDecide(r, history), "Hanya pejabat pada tahap persetujuan yang sedang aktif dapat memutuskan.", 403);
  if (approval.legacy) await createSteps(r.id, r.approval_cycle, r.status === "CANCELLATION_PENDING" ? "CANCELLATION" : "APPROVAL", approval.route);
  const decideStep = async (state, note2) => q("UPDATE leave_approval_steps SET state=$1,decided_by=$2,decided_at=now(),note=$3,verified_work_dates=$4,verified_identity=$5 WHERE request_id=$6 AND cycle_no=$7 AND step_no=$8", state, user.id, note2, body.verified_work_dates === true, body.verified_identity === true, r.id, r.approval_cycle, approval.current.step_no);
  const decision = body.decision, note = body.note ? clean(body.note, "Catatan keputusan") : null, cancellation = r.status === "CANCELLATION_PENDING";
  assert2(r.status === "PENDING" && ["approve", "reject"].includes(decision) || cancellation && ["approve-cancel", "reject-cancel"].includes(decision), "Keputusan tidak sesuai status pengajuan.", 409);
  if (decision === "reject" || decision === "reject-cancel") {
    assert2(note, "Alasan penolakan wajib diisi.");
    if (decision === "reject") await q("UPDATE leave_request_days SET state='RELEASED' WHERE request_id=$1", r.id);
    await decideStep("REJECTED", note);
    await q("UPDATE leave_approval_steps SET state='CANCELLED' WHERE request_id=$1 AND cycle_no=$2 AND state='WAITING'", r.id, r.approval_cycle);
    const result2 = await setStatus(cancellation ? "APPROVED" : "REJECTED", note, true);
    await audit2(db, user, cancellation ? "LEAVE_CANCELLATION_REJECTED" : "LEAVE_REJECTED", "leave_requests", r.id, {}, note);
    return result2;
  }
  assert2(body.verified_work_dates === true, "Atasan wajib memverifikasi tanggal, ketentuan jenis cuti, atau pembatalan sebelum menyetujui.");
  assert2(r.submission_source !== "FORM" || body.verified_identity === true, "Atasan wajib memverifikasi identitas pemohon dari formulir sebelum menyetujui.");
  assert2(eligible(byId.get(r.employee_id)), "Status pegawai tidak lagi memenuhi syarat.", 409);
  if (!cancellation) {
    await q("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `portal.permit:${r.employee_id}`);
    const pendingPermit = await pendingPermitOn(r.employee_id, dates.map((d) => d.work_date));
    assert2(!pendingPermit, `Tanggal ${pendingPermit} memiliki pengajuan izin yang masih menunggu. Selesaikan izin terlebih dahulu atau tolak cuti ini.`, 409);
    const izin = await izinOn(r.employee_id, dates.map((d) => d.work_date));
    assert2(!izin, `Tanggal ${izin} sudah tercatat izin di Absensi. Cabut dulu keterangan izinnya di Absensi, atau tolak cuti ini.`, 409);
  }
  if (cancellation) assert2(dates.every((d) => d.work_date >= day), "Cuti sudah berlangsung. Pembatalan memerlukan rekonsiliasi SDM.", 409);
  assertReadyLeaveRoute(approval.steps.filter((s) => s.step_no >= approval.current.step_no).map((s) => ({ id: s.approver_employee_id })), activeApprovers, assert2);
  const next = approval.steps.find((s) => s.step_no === approval.current.step_no + 1);
  if (next) {
    await decideStep("APPROVED", note);
    await q("UPDATE leave_approval_steps SET state='PENDING' WHERE request_id=$1 AND cycle_no=$2 AND step_no=$3", r.id, r.approval_cycle, next.step_no);
    await q("UPDATE leave_requests SET approver_employee_id=$1,updated_at=$2,row_version=row_version+1 WHERE id=$3", next.approver_employee_id, stamp(), r.id);
    await audit2(db, user, "LEAVE_APPROVAL_STAGE_APPROVED", "leave_requests", r.id, { cycle: r.approval_cycle, step: approval.current.step_no, next_approver_employee_id: next.approver_employee_id, purpose: cancellation ? "CANCELLATION" : "APPROVAL" }, note || "");
    return { id: r.id, status: r.status, next_step: next.step_no };
  }
  const byYear = /* @__PURE__ */ new Map();
  if (type.deducts_balance) for (const d of dates) byYear.set(d.balance_year, (byYear.get(d.balance_year) || 0) + 1);
  for (const [year, count] of byYear) {
    const b = await one2("SELECT *,expires_on::text expiry,effective_from::text start_day FROM leave_year_balances WHERE employee_id=$1 AND balance_year=$2 FOR UPDATE", r.employee_id, year);
    assert2(b && !b.closed_at && b.expiry > day, "Saldo asal sudah kedaluwarsa; lakukan rekonsiliasi sebelum keputusan.", 409);
    assert2(dates.filter((d) => d.balance_year === year).every((d) => d.work_date >= b.start_day && d.work_date < b.expiry), "Tanggal tidak sesuai masa berlaku saldo.", 409);
    const delta = cancellation ? count : -count;
    assert2(cancellation ? b.consumed_days >= count : b.remaining_days >= count, "Saldo berubah atau tidak mencukupi.", 409);
    await q("UPDATE leave_year_balances SET remaining_days=remaining_days+$1,consumed_days=consumed_days-$1,updated_at=CURRENT_TIMESTAMP,row_version=row_version+1 WHERE employee_id=$2 AND balance_year=$3", delta, r.employee_id, year);
    await q(
      `INSERT INTO leave_balance_events(employee_id,balance_year,event_key,event_type,delta_days,before_days,after_days,source_batch_id,effective_date,details)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
      r.employee_id,
      year,
      `${cancellation ? "CANCEL" : "APPROVE"}:${r.id}:${year}`,
      cancellation ? "REVERSAL" : "CONSUMPTION",
      delta,
      b.remaining_days,
      b.remaining_days + delta,
      b.source_batch_id,
      day,
      JSON.stringify({ request_id: r.id, decided_by: user.id })
    );
  }
  await q("UPDATE leave_request_days SET state=$1 WHERE request_id=$2", cancellation ? "RELEASED" : "APPROVED", r.id);
  await decideStep("APPROVED", note);
  const result = await setStatus(cancellation ? "CANCELLED" : "APPROVED", note, true);
  await audit2(db, user, cancellation ? "LEAVE_CANCELLATION_APPROVED" : "LEAVE_APPROVED", "leave_requests", r.id, { days: r.day_count, work_dates_verified: true, identity_verified: r.submission_source === "FORM" }, note || "");
  return result;
}

// supabase/functions/_shared/portal/device-leaves.mjs
async function deviceLeave(db, action, body, identity) {
  assert(["leave-context", "leave-preview", "leave-submit", "leave-cancel"].includes(action), "Alamat tidak ditemukan.", 404);
  const [device] = await db.query("SELECT d.id,d.owner_employee_id FROM attendance_devices d JOIN employees e ON e.id=d.owner_employee_id WHERE d.id=$1 AND d.kind='PERSONAL' AND d.status='ACTIVE' AND e.is_active=1 FOR SHARE OF d,e", [identity.deviceId]);
  assert(device && device.owner_employee_id === identity.employeeId, "HP pemilik tidak aktif. Hubungi SDM.", 403);
  const user = { id: null, employee_id: device.owner_employee_id, must_change_password: 0, request_id: identity.requestId };
  const cancelling = action === "leave-cancel";
  if (cancelling) assert(typeof body.request_id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.request_id), "Nomor pengajuan tidak valid.");
  const result = await leaveRoutes(
    {
      db,
      user,
      p: ["leaves", ...cancelling ? [body.request_id, "cancel"] : action === "leave-preview" ? ["preview"] : []],
      method: action === "leave-context" ? "GET" : "POST",
      body: cancelling ? { note: body.note, row_version: body.row_version } : { dates: body.dates, reason: body.reason, client_key: body.client_key, leave_type: body.leave_type },
      url: new URL("https://internal.invalid/leaves")
    },
    { assert, can: async () => false, has: async () => false, audit, today, deviceSubmission: { deviceId: device.id } }
  );
  if (action === "leave-context") {
    const own = result.balances.find((b) => b.employee_id === device.owner_employee_id);
    return {
      today: result.today,
      eligible: result.me?.eligible === true,
      can_request: result.capabilities.can_request,
      request_block_reason: result.request_block_reason,
      available_days: own?.available_days || 0,
      reserved_days: own?.reserved_days || 0,
      approvers: result.approvers.map((a) => a.name),
      leave_types: result.leave_types,
      items: result.requests.filter((r) => r.employee_id === device.owner_employee_id).slice(0, 30).map((r) => ({ id: r.id, row_version: r.row_version, can_cancel: r.can_cancel, leave_type: r.leave_type, dates: r.dates, day_count: r.day_count, reason: r.reason, status: r.status, decision_note: r.decision_note, current_step: r.current_step, total_steps: r.total_steps, approver_name: r.approver_name }))
    };
  }
  if (action === "leave-preview") return { dates: result.dates, day_count: result.dates.length, approvers: result.approvers.map((a) => a.name), conflicts: [...new Set(result.conflicts.map((c) => c.date))] };
  return { id: result.id, status: result.status, duplicate: result.duplicate === true };
}

// supabase/functions/_shared/portal/personal-notifications.mjs
var unreadCount = async (db, owner) => Number((await db.query("SELECT count(*) AS n FROM personal_notifications WHERE employee_id=$1 AND read_at IS NULL", [owner]))[0].n);
var validId = (id) => typeof id === "string" && /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
function endpointUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (typeof raw !== "string" || raw.length > 2048 || url.protocol !== "https:" || url.port || url.username || url.password || url.hash || url.pathname === "/") return null;
  const host = url.hostname;
  if (host === "fcm.googleapis.com" && !url.pathname.startsWith("/fcm/send/") && !url.pathname.startsWith("/wp/")) return null;
  if (!(host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com" || host.endsWith(".push.services.mozilla.com") || host === "web.push.apple.com" || host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com"))) return null;
  return url;
}
async function deviceNotifications(db, action, payload, deviceId, publicKey) {
  const [device] = await db.query("SELECT d.owner_employee_id AS owner FROM attendance_devices d JOIN employees e ON e.id=d.owner_employee_id WHERE d.id=$1 AND d.kind='PERSONAL' AND d.status='ACTIVE' AND e.is_active=1 FOR SHARE OF d,e", [deviceId]);
  assert(device, "Pemberitahuan hanya tersedia untuk HP pribadi yang aktif.", 403);
  const owner = device.owner;
  if (action === "notification-count") return { unread: await unreadCount(db, owner) };
  if (action === "notifications") {
    const cursor = payload.before ?? null;
    assert(cursor === null || validId(cursor), "Halaman notifikasi tidak valid.", 422);
    const rows = await db.query(`SELECT id::text AS id,kind,state,created_at,read_at FROM personal_notifications n
   WHERE employee_id=$1 AND ($2::bigint IS NULL OR n.id<$2) AND ($3=false OR read_at IS NULL)
   ORDER BY n.id DESC LIMIT 31`, [owner, cursor, payload.unread_only === true]);
    const subscription = await db.query("SELECT 1 FROM personal_push_devices WHERE device_id=$1 AND employee_id=$2", [deviceId, owner]);
    return { items: rows.slice(0, 30), next: rows.length > 30 ? rows[29].id : null, unread: await unreadCount(db, owner), public_key: publicKey || null, subscribed: subscription.length > 0 };
  }
  if (action === "notifications-read") {
    assert(validId(payload.id), "Nomor notifikasi tidak valid.", 422);
    await db.query(`UPDATE personal_notifications SET read_at=now() WHERE employee_id=$1 AND read_at IS NULL
   AND (id=$2 OR ($3 AND id<=$2))`, [owner, payload.id, payload.through === true]);
    return { unread: await unreadCount(db, owner) };
  }
  if (action === "push-unsubscribe") {
    await db.query("DELETE FROM personal_push_devices WHERE device_id=$1 AND employee_id=$2", [deviceId, owner]);
    return { subscribed: false };
  }
  assert(action === "push-subscribe", "Alamat tidak ditemukan.", 404);
  assert(publicKey, "Notifikasi layar HP belum diaktifkan oleh pengelola.", 503);
  const url = endpointUrl(payload.endpoint);
  assert(url, "Layanan notifikasi HP tidak didukung.", 422);
  await db.query(`INSERT INTO personal_push_devices AS s(device_id,employee_id,endpoint) VALUES($1,$2,$3)
  ON CONFLICT(device_id) DO UPDATE SET endpoint=excluded.endpoint,subscription_id=gen_random_uuid()
  WHERE s.employee_id=excluded.employee_id AND s.endpoint<>excluded.endpoint`, [deviceId, owner, url.href]);
  return { subscribed: true };
}
async function dispatchNotifications(runTx, send) {
  const jobs = await runTx(async (db) => {
    const rows = await db.query(`WITH batch AS (SELECT q.device_id FROM personal_push_queue q
    JOIN personal_push_devices s USING(device_id) JOIN attendance_devices d ON d.id=s.device_id
    JOIN employees e ON e.id=d.owner_employee_id WHERE q.due_at<=now() AND e.is_active=1
    AND d.status='ACTIVE' AND d.kind='PERSONAL' AND d.owner_employee_id=s.employee_id
    ORDER BY q.due_at,q.device_id LIMIT 20 FOR UPDATE OF q SKIP LOCKED)
   UPDATE personal_push_queue q SET lease=gen_random_uuid(),due_at=now()+interval '2 minutes' FROM batch b, personal_push_devices s
   WHERE q.device_id=b.device_id AND s.device_id=b.device_id
   RETURNING q.device_id,q.generation,q.attempts,q.lease,s.subscription_id,s.endpoint`);
    await db.query(`DELETE FROM personal_push_devices s USING employees e WHERE s.employee_id=e.id AND e.is_active<>1`);
    return rows;
  });
  async function deliver(job) {
    let status;
    try {
      status = await send(job.endpoint);
    } catch {
      status = 0;
    }
    await runTx(async (db) => {
      if (status === 404 || status === 410) {
        await db.query("DELETE FROM personal_push_devices WHERE device_id=$1 AND subscription_id=$2", [job.device_id, job.subscription_id]);
      }
      const args = [job.device_id, job.lease, job.generation];
      if (status >= 200 && status < 300 || status === 404 || status === 410 || job.attempts >= 4) {
        await db.query("DELETE FROM personal_push_queue WHERE device_id=$1 AND lease=$2 AND generation=$3", args);
      }
      await db.query(`UPDATE personal_push_queue SET lease=NULL, attempts=CASE WHEN generation=$3 THEN attempts+1 ELSE 0 END,
    due_at=CASE WHEN generation=$3 THEN now()+ interval '1 minute'*power(2,attempts) ELSE now() END
    WHERE device_id=$1 AND lease=$2`, args);
    });
  }
  for (let start = 0; start < jobs.length; start += 5) await Promise.all(jobs.slice(start, start + 5).map(deliver));
  return { processed: jobs.length };
}

// supabase/functions/attendance-form/index.ts
var pool;
async function transaction(client, work, options = {}) {
  return client.begin(async (sql) => {
    await sql.unsafe("SET LOCAL search_path=portal,pg_catalog; SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'; SET LOCAL idle_in_transaction_session_timeout='15s';");
    if (options?.lock) await sql.unsafe("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [options.lock]);
    return work({ inTransaction: true, query: (statement, values = []) => sql.unsafe(statement, values) });
  });
}
function drivePhotos(env) {
  const storage = createDriveStorage(env, void 0, { module: "absensi" });
  return { put: async (bytes, mime) => ({ key: await storage.put(bytes, mime) }), get: (key2) => storage.get(key2), discard: (key2) => storage.remove(key2), remove: (key2) => storage.remove(key2) };
}
function safeDetails(details) {
  if (!details || typeof details !== "object") return void 0;
  const out = {};
  if (typeof details.code === "string" && /^[A-Z_]{2,30}$/.test(details.code)) out.code = details.code;
  if (typeof details.server_time === "string" && details.server_time.length <= 30) out.server_time = details.server_time;
  if (typeof details.point_name === "string") out.point_name = details.point_name.slice(0, 80);
  if (Number.isFinite(details.distance_m)) out.distance_m = Math.round(details.distance_m);
  return Object.keys(out).length ? out : void 0;
}
var busyCodes = ["23505", "40001", "40P01", "55P03"];
function retention(runTx, env, requestId, force = false) {
  return runAttendanceRetention({ runTx, photos: drivePhotos(env), force }).then((result) => {
    if (!result.skipped) console.log(JSON.stringify({ event: "attendance_retention", request_id: requestId, deleted: result.deleted, error: result.error || null }));
    return result;
  }, () => {
    console.warn(JSON.stringify({ event: "attendance_retention_failed", request_id: requestId }));
    return { skipped: false, deleted: 0, error: "Penghapusan selfie lama belum berhasil." };
  });
}
var background = (task) => {
  const runtime = Reflect.get(globalThis, "EdgeRuntime");
  if (runtime && typeof runtime.waitUntil === "function") {
    runtime.waitUntil(task);
    return true;
  }
  return false;
};
var index_default = { fetch: withSupabase({ auth: "secret" }, async (req) => {
  const requestId = randomUUID4();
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
        if (size > 48e4) {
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
    assert(b && typeof b.operation === "string" && b.body && typeof b.body === "object" && !Array.isArray(b.body), "Permintaan tidak valid.", 400);
    const env = Deno.env.toObject();
    if (!pool) pool = postgres(env.SUPABASE_DB_URL, { prepare: false, max: 1, idle_timeout: 20, connect_timeout: 10, onnotice: () => {
    } });
    const runTx = (work, options) => transaction(pool, work, options);
    const pushReady = Boolean(env.WEB_PUSH_PUBLIC_KEY && env.WEB_PUSH_PRIVATE_KEY && env.WEB_PUSH_SUBJECT);
    if (b.operation === "dispatch-notifications") {
      assert(pushReady, "Konfigurasi Web Push belum lengkap.", 503);
      const { default: webPush } = await import("npm:web-push@3.6.7");
      const result2 = await dispatchNotifications(runTx, async (endpoint) => {
        const url = endpointUrl(endpoint);
        if (!url) return 410;
        const headers = webPush.getVapidHeaders(url.origin, env.WEB_PUSH_SUBJECT, env.WEB_PUSH_PUBLIC_KEY, env.WEB_PUSH_PRIVATE_KEY, "aes128gcm");
        const response = await fetch(url, { method: "POST", headers: { ...headers, TTL: "3600", Urgency: "normal" }, redirect: "error", signal: AbortSignal.timeout(8e3) });
        await response.body?.cancel();
        return response.status;
      });
      return Response.json({ ok: true, result: result2 }, { headers: { "Cache-Control": "no-store" } });
    }
    if (b.operation === "retention") {
      const task = retention(runTx, env, requestId, b.body.force === true);
      if (background(task)) return Response.json({ ok: true, result: { started: true } }, { headers: { "Cache-Control": "no-store" } });
      return Response.json({ ok: true, result: await task }, { headers: { "Cache-Control": "no-store" } });
    }
    const result = await attendanceFormRequest({ action: b.operation, body: b.body, clientIp: b.client_ip, runTx, photos: drivePhotos(env), requestId, deviceLeave, notifications: (db, action, payload, id) => deviceNotifications(db, action, payload, id, pushReady ? env.WEB_PUSH_PUBLIC_KEY : null) });
    if (attendanceRetentionDue(b.operation, result)) background(retention(runTx, env, requestId));
    return Response.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof AppError ? error.status : busyCodes.includes(error?.code) ? 503 : ["23502", "23503", "23514", "22P02"].includes(error?.code) ? 422 : 503;
    if (!(error instanceof AppError)) console.warn(JSON.stringify({ event: "attendance_form_error", request_id: requestId, code: typeof error?.code === "string" ? error.code : null }));
    const message = error instanceof AppError ? error.message : busyCodes.includes(error?.code) ? "Absen sedang diproses bersamaan. Coba kirim lagi." : "Absen belum dapat dikonfirmasi. Coba kirim lagi.";
    const details = error instanceof AppError ? safeDetails(error.details) : void 0;
    return Response.json({ ok: false, error: message, request_id: requestId, ...details ? { details } : {} }, { status, headers: { "Cache-Control": "no-store" } });
  }
}) };
export {
  index_default as default
};
