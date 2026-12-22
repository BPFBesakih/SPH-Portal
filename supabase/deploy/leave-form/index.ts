// supabase/functions/leave-form/index.ts
import { withSupabase } from "npm:@supabase/server@1";
import postgres from "npm:postgres@3.4.7";
import { randomUUID as randomUUID2 } from "node:crypto";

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
async function audit(db, actor, action, type, key, summary = {}, reason = "") {
  await insert(db, "audit_events", { actor_user_id: actor?.id || null, action, object_type: type, object_key: String(key), occurred_at: now(), outcome: "SUCCESS", request_id: actor?.request_id || uid(), reason, change_summary: JSON.stringify(summary) });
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
var uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
    const digest = async (v) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))].map((x) => x.toString(16).padStart(2, "0")).join("");
    return { total: rows.length, pending: rows.filter((r2) => r2.status === "PENDING").length, cancellations: rows.filter((r2) => r2.status === "CANCELLATION_PENDING").length, signature: rows.length ? await digest(JSON.stringify(rows)) : "", keys: await Promise.all(rows.map((r2) => digest(`${r2.id}:${r2.status}:${r2.row_version}`))) };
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
    if (!type2.deducts_balance) return { dates: dates2, leave_type: type2.code, allocations: dates2.map((date) => ({ date, balance_year: null })), approver: boss, approvers: route, conflicts: await conflicts(dates2) };
    const balances = (await balanceRows(me.id)).map((x) => x.row), held = new Map((await heldRows(me.id)).map((r2) => [r2.balance_year, r2.days]));
    const available = balances.map((b) => ({ ...b, left: Math.max(0, b.available_days - (held.get(b.balance_year) || 0)) }));
    const allocations = [];
    for (const date of dates2) {
      const b = available.find((b2) => b2.left > 0 && b2.effective_from <= date && b2.expires_on > date && b2.closed_at === null);
      assert2(b, "Saldo yang berlaku pada tanggal pilihan tidak mencukupi. Saldo tahun mendatang belum dapat dipakai sebelum diberikan.");
      b.left--;
      allocations.push({ date, balance_year: b.balance_year });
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
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const linkId = crypto.randomUUID(), link = await one2("INSERT INTO leave_form_links(id,employee_id,token_hash,created_by,expires_at) VALUES($1,$2,$3,$4,now()+interval '90 days') RETURNING expires_at::text expires_at", linkId, e.id, digest, user.id);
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
    assert2(uuid.test(body.client_key || ""), "Kunci pengiriman tidak valid.");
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

// supabase/functions/_shared/portal/leave-form.mjs
var formDigest = async (value) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map((x) => x.toString(16).padStart(2, "0")).join("");
async function takeLeaveFormSlot(db, ip, action) {
  assert(typeof ip === "string" && ip.length <= 45 && /^[a-f0-9:.]+$/i.test(ip), "Jalur pengiriman tidak valid.", 400);
  assert(["context", "preview", "submit"].includes(action), "Alamat tidak ditemukan.", 404);
  const key = await formDigest(`leave-form:${action}:${ip}`), limit = { context: 120, preview: 60, submit: 15 }[action];
  await db.query("DELETE FROM leave_form_rate_limits WHERE window_start<now()-interval '1 day'");
  const [row] = await db.query(`INSERT INTO leave_form_rate_limits(id,window_start,hits) VALUES($1,now(),1)
 ON CONFLICT(id) DO UPDATE SET window_start=CASE WHEN leave_form_rate_limits.window_start<now()-interval '10 minutes' THEN now() ELSE leave_form_rate_limits.window_start END,
 hits=CASE WHEN leave_form_rate_limits.window_start<now()-interval '10 minutes' THEN 1 ELSE leave_form_rate_limits.hits+1 END RETURNING hits`, [key]);
  return row.hits <= limit;
}
async function publicLeaveForm(db, action, body, requestId) {
  assert(["context", "preview", "submit"].includes(action), "Alamat tidak ditemukan.", 404);
  assert(typeof body.token === "string" && /^[a-f0-9]{64}$/.test(body.token), "Tautan tidak aktif. Minta tautan formulir kepada SDM.", 404);
  const hash = await formDigest(body.token);
  let [link] = await db.query("SELECT id,employee_id,expires_at::text expires_at FROM leave_form_links WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now() FOR UPDATE", [hash]);
  if (!link) {
    [link] = await db.query("SELECT id,expires_at::text expires_at FROM leave_shared_form_links WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now() FOR UPDATE", [hash]);
    if (link) link.shared = true;
  }
  assert(link, "Tautan tidak aktif atau kedaluwarsa. Minta tautan baru kepada SDM.", 404);
  assert(!body.website, "Permintaan tidak valid.");
  if (link.shared && action === "context") {
    const rows = await db.query(`SELECT e.id,e.full_name,e.is_active,e.employment_status,right(e.employee_no,4) suffix,p.name position_name,u.name unit_name,
   ep.supervisor_employee_id,boss.full_name approver,boss.is_active boss_active FROM employees e
   LEFT JOIN employee_placements ep ON ep.employee_id=e.id AND ep.is_primary=1 AND ep.valid_from<=$1 AND (ep.valid_to IS NULL OR ep.valid_to>=$1)
   LEFT JOIN positions p ON p.id=ep.position_id LEFT JOIN org_units u ON u.id=p.org_unit_id LEFT JOIN employees boss ON boss.id=ep.supervisor_employee_id
   WHERE e.is_active=1 ORDER BY e.full_name,e.id`, [today()]);
    const groups = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const list = groups.get(row.id) || [];
      list.push(row);
      groups.set(row.id, list);
    }
    const everyone = [...groups.values()].map((list) => ({ ...list[0], placement_ambiguous: list.length !== 1 })), byId = new Map(everyone.map((e) => [e.id, e]));
    const people = everyone.filter((e) => ["Pegawai Kontrak (PKWT)", "Pegawai Probation"].includes(e.employment_status));
    const activeApprovers = await activeLeaveApproverIds(db);
    return { shared: true, today: today(), expires_at: link.expires_at, employees: people.map((e) => {
      let route = [], blocked = null;
      try {
        route = assertReadyLeaveRoute(leaveApprovalRoute(e, byId, assert), activeApprovers, assert);
      } catch (error) {
        blocked = error.message;
      }
      return {
        id: e.id,
        full_name: e.full_name,
        unit_name: e.unit_name || "",
        position_name: [e.position_name, e.unit_name, ...people.filter((p) => p.full_name === e.full_name).length > 1 ? ["ID berakhir " + e.suffix] : []].filter(Boolean).join(" \xB7 "),
        approver: route.map((a) => a.name).join(" \u2192 ") || null,
        can_request: route.length > 0,
        request_block_reason: blocked
      };
    }) };
  }
  if (link.shared) {
    assert(typeof body.employee_id === "string", "Pilih nama pegawai dari hasil pencarian.");
    const [employee] = await db.query("SELECT id FROM employees WHERE id=$1 AND is_active=1 AND employment_status IN ('Pegawai Kontrak (PKWT)','Pegawai Probation')", [body.employee_id]);
    assert(employee, "Pegawai tidak tersedia untuk cuti tahunan.", 403);
    link.employee_id = employee.id;
  }
  const user = { id: null, employee_id: link.employee_id, must_change_password: 0, request_id: requestId };
  const ctx = {
    db,
    user,
    p: ["leaves", ...action === "preview" ? ["preview"] : []],
    method: action === "context" ? "GET" : "POST",
    body: { dates: body.dates, reason: body.reason, client_key: body.client_key, leave_type: body.leave_type },
    url: new URL("https://internal.invalid/leaves")
  };
  const result = await leaveRoutes(ctx, { assert, can: async () => false, has: async () => false, audit, today, formLink: link });
  if (action === "context") {
    assert(result.me?.eligible, "THL atau pegawai nonaktif tidak memperoleh cuti tahunan.", 403);
    const own = result.balances.find((b) => b.employee_id === link.employee_id);
    return {
      today: result.today,
      name: result.me.name,
      unit_name: own?.unit_name || "",
      position_name: own?.position_name || "",
      available_days: own?.available_days || 0,
      reserved_days: own?.reserved_days || 0,
      approver: result.approvers.map((a) => a.name).join(" \u2192 ") || null,
      can_request: result.capabilities.can_request,
      request_block_reason: result.request_block_reason,
      expires_at: link.expires_at
    };
  }
  if (action === "preview") return {
    dates: result.dates,
    day_count: result.dates.length,
    approver: result.approvers.map((a) => a.name).join(" \u2192 "),
    conflicts: [...new Set(result.conflicts.map((c) => c.date))],
    allocations: result.allocations
  };
  return { reference: result.id, status: result.status, duplicate: result.duplicate === true };
}

// supabase/functions/leave-form/index.ts
var pool;
async function transaction(client, work) {
  return client.begin(async (sql) => {
    await sql.unsafe("SET LOCAL search_path=portal,pg_catalog; SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'; SET LOCAL idle_in_transaction_session_timeout='25s';");
    await sql.unsafe("SELECT pg_advisory_xact_lock(734829610160009)");
    return work({ inTransaction: true, query: (statement, values = []) => sql.unsafe(statement, values) });
  });
}
var index_default = { fetch: withSupabase({ auth: "secret" }, async (req) => {
  const requestId = randomUUID2();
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
    assert(b && ["context", "preview", "submit"].includes(b.operation) && b.body && typeof b.body === "object" && !Array.isArray(b.body), "Permintaan tidak valid.", 400);
    if (!pool) pool = postgres(Deno.env.get("SUPABASE_DB_URL"), { prepare: false, max: 1, idle_timeout: 20, connect_timeout: 10, onnotice: () => {
    } });
    const allowed = await transaction(pool, (db) => takeLeaveFormSlot(db, b.client_ip, b.operation));
    assert(allowed, "Terlalu banyak percobaan. Coba kembali beberapa menit lagi.", 429);
    const result = await transaction(pool, (db) => publicLeaveForm(db, b.operation, b.body, requestId));
    return Response.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof AppError ? error.status : ["23505", "40001", "40P01", "55P03"].includes(error?.code) ? 409 : ["23502", "23503", "23514", "22P02"].includes(error?.code) ? 422 : 503;
    return Response.json({ ok: false, error: error instanceof AppError ? error.message : status === 409 ? "Data berubah. Periksa pengajuan lalu coba kembali." : "Pengiriman belum dapat dikonfirmasi. Coba kembali dengan isi yang sama.", request_id: requestId }, { status, headers: { "Cache-Control": "no-store" } });
  }
}) };
export {
  index_default as default
};
