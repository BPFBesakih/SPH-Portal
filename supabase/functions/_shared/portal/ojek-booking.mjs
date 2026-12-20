// Aturan bersama Ojek Listrik dan halaman tamu /ojek/ (tanpa login).
// Berkas ini dirawat manual: modul Ojek hanya ada di jalur cloud (docs/OJEK-LISTRIK.md bagian 4).
import {createHash, createHmac} from 'node:crypto';
import {all, assert, audit, insert, now, one, run, today} from './db.mjs';

// Kuota per alamat IP per lima menit. Layar halte memuat ulang tiap ±10 detik.
const operationLimits = {context: 720, book: 60, status: 1200, reassign: 30, present: 30, display: 360};
const writeOperations = ['book','reassign','present'];
// Tiket yang belum dibayar tidak menahan kapasitas antrean; batas ini hanya menjaga
// daftar "Menunggu pembayaran" petugas tetap bersih dari pesanan iseng.
const openTicketLimit = 4;
const hash = value => createHash('sha256').update(value).digest('hex');
const addressHash = ip => {
  assert(typeof ip === 'string' && /^[a-f0-9:.]{1,45}$/i.test(ip), 'Alamat pengiriman tidak valid.', 400);
  return hash(ip);
};
export const at = value => new Date(value).getTime();

export function isOjekBookingOperation(operation) {
  return Object.hasOwn(operationLimits, operation);
}

export function isOjekBookingWrite(operation) {
  return writeOperations.includes(operation);
}

export async function takeOjekBookingSlot(db, operation, ip) {
  assert(isOjekBookingOperation(operation), 'Alamat tidak ditemukan.', 404);
  assert(typeof ip === 'string' && /^[a-f0-9:.]{1,45}$/i.test(ip), 'Alamat pengiriman tidak valid.', 400);
  const bucket = Math.floor(Date.now() / 300000);
  await run(db, 'DELETE FROM ojek_booking_quota WHERE bucket < ?', bucket - 2);
  const row = await one(db, `INSERT INTO ojek_booking_quota(ip_hash,operation,bucket,hits)
    VALUES (?,?,?,1) ON CONFLICT(ip_hash,operation,bucket) DO UPDATE SET hits=ojek_booking_quota.hits+1
    WHERE ojek_booking_quota.hits < ? RETURNING hits`, hash(ip), operation, bucket, operationLimits[operation]);
  return Boolean(row);
}

export const ticketNumber = number => 'OJ-' + String(number).padStart(5, '0');
// Hari layanan mengikuti WITA. Antrean dan status pengemudi kemarin tidak dipakai lagi.
export const dayStart = () => new Date(today() + 'T00:00:00+08:00').toISOString();

export function displayOrderStatus(order, time = Date.now()) {
  return order.status === 'PENDING_PAYMENT' && at(order.expires_at) <= time ? 'EXPIRED' : order.status;
}

export function stopCapacity(stop) {
  if (!stop.configured || !stop.booking_open) return 'CLOSED';
  if (!stop.within_hours) return 'OUTSIDE_HOURS';
  if (stop.waiting_count >= stop.waiting_limit) return 'FULL';
  return 'OPEN';
}

export function bookingStops(db) {
  return all(db, `SELECT s.id,s.name,s.directions,s.booking_open,s.waiting_limit,s.pickup_timeout_min,
    to_char(s.opens_at,'HH24:MI') opens_at,to_char(s.closes_at,'HH24:MI') closes_at,
    s.qris_image IS NOT NULL configured,s.latitude IS NOT NULL located,
    (timezone('Asia/Makassar',now())::time >= s.opens_at AND timezone('Asia/Makassar',now())::time < s.closes_at) within_hours,
    -- Kursi antrean: tiket yang sedang dibayar (belum kedaluwarsa) ditambah penumpang lunas hari ini
    -- yang belum mendapat pengemudi. Tiket yang sedang dibayar ikut dihitung supaya beberapa
    -- pembayaran yang masuk berdekatan tidak melampaui kapasitas; tiket lunas kemarin tidak
    -- dihitung karena dibatalkan pada perubahan pertama hari ini.
    (SELECT count(*)::integer FROM ojek_orders o WHERE o.from_stop_id=s.id AND (
      (o.status='PENDING_PAYMENT' AND o.expires_at>now()) OR
      (o.status='WAITING' AND o.driver_id IS NULL AND o.paid_at>=?))) waiting_count,
    (SELECT count(*)::integer FROM ojek_drivers d JOIN ojek_units u ON u.id=d.unit_id WHERE d.stop_id=s.id
      AND d.state='READY' AND d.is_active=1 AND u.is_active=1 AND d.queued_at>=?) ready_count
    FROM ojek_stops s WHERE s.is_pickup=1 ORDER BY s.id`, dayStart(), dayStart());
}

// --- QR ---------------------------------------------------------------------
// QR antre halte keberangkatan berganti tiap hari WITA; QR selesai di halte tujuan tetap.
// Keduanya dihitung dari kunci rahasia halte dan versi QR, jadi pengelola dapat
// membatalkan semua QR lama sebuah halte dengan "Ganti kode QR".
const qrPrefix = 'SPHOJEK';
const seal = (stop, purpose) => createHmac('sha256', stop.qr_secret)
  .update([purpose, stop.id, stop.qr_version].join('|')).digest('hex').slice(0, 20);
export const checkInQr = (stop, day = today()) => [qrPrefix, 'ANTRE', stop.id, day, seal(stop, 'ANTRE|' + day)].join('|');
export const finishQr = stop => [qrPrefix, 'SELESAI', stop.id, seal(stop, 'SELESAI')].join('|');
export const ticketQr = (ticket, code) => [qrPrefix, 'TIKET', ticket, code].join('|');

export function readQr(value) {
  assert(typeof value === 'string' && value.trim().length > 0 && value.length <= 160, 'QR tidak terbaca. Coba pindai lagi.');
  const raw = value.trim(), parts = raw.split('|');
  assert(parts[0] === qrPrefix, 'Ini bukan QR Ojek Listrik.');
  if (parts[1] === 'ANTRE' && parts.length === 5) return {kind: 'ANTRE', stop_id: parts[2], day: parts[3], raw};
  if (parts[1] === 'SELESAI' && parts.length === 4) return {kind: 'SELESAI', stop_id: parts[2], raw};
  if (parts[1] === 'TIKET' && parts.length === 4) return {kind: 'TIKET', ticket: parts[2].toUpperCase(), code: parts[3], raw};
  assert(false, 'Ini bukan QR Ojek Listrik.');
}

// --- Lokasi -----------------------------------------------------------------
export const gpsAccuracyLimit = 100;
const finite = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

export function metersBetween(lat1, lon1, lat2, lon2) {
  const rad = degrees => degrees * Math.PI / 180, dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function checkLocation(stop, location) {
  assert(stop.latitude !== null && stop.longitude !== null, 'Titik lokasi ' + stop.name + ' belum diatur pengelola.', 409);
  assert(location && typeof location === 'object' && finite(location.latitude, -90, 90) && finite(location.longitude, -180, 180) &&
    finite(location.accuracy, 0, 100000) && finite(location.age_ms, -60000, 3600000), 'Lokasi HP belum didapat. Nyalakan Lokasi lalu coba lagi.');
  assert(location.age_ms <= 120000, 'Lokasi HP sudah lama. Coba lagi.');
  assert(location.accuracy <= gpsAccuracyLimit,
    `Akurasi lokasi ±${Math.round(location.accuracy)} m belum cukup. Pindah ke tempat terbuka lalu coba lagi.`);
  const distance = Math.round(metersBetween(location.latitude, location.longitude, Number(stop.latitude), Number(stop.longitude)));
  assert(distance <= stop.radius_m, `Lokasi Anda ±${distance} m dari ${stop.name}. Pindai di sekitar halte (paling jauh ${stop.radius_m} m).`);
  return {latitude: location.latitude, longitude: location.longitude, accuracy: Math.round(location.accuracy), distance};
}

// --- Antrean dan penugasan ----------------------------------------------------
export const readyDrivers = (db, stopId) => all(db, `SELECT d.id,d.name,d.unit_id,d.state,d.stop_id,d.queued_at,
  d.updated_at,d.row_version,u.code unit_code,u.plate_no FROM ojek_drivers d JOIN ojek_units u ON u.id=d.unit_id
  WHERE d.stop_id=? AND d.state='READY' AND d.is_active=1 AND u.is_active=1 AND d.queued_at>=?
  ORDER BY d.queued_at,d.id`, stopId, dayStart());

const stamp = value => value instanceof Date ? value.toISOString() : value;

export async function setDriver(db, driverId, state, stopId, queuedAt = null) {
  await run(db, 'UPDATE ojek_drivers SET state=?,stop_id=?,queued_at=?,updated_at=?,row_version=row_version+1 WHERE id=?',
    state, stopId, stamp(queuedAt), now(), driverId);
}

const clearAssignment = 'driver_id=NULL,driver_name=NULL,unit_id=NULL,unit_code=NULL,plate_no=NULL,assigned_at=NULL';
export async function unassign(db, order, released = false) {
  const time = now();
  await run(db, `UPDATE ojek_orders SET ${clearAssignment},released_at=?,updated_at=?,row_version=row_version+1 WHERE id=?`,
    released ? time : null, time, order.id);
}

// Tiket lunas paling awal mendapat pengemudi paling depan di halte keberangkatannya.
// Tiket yang penumpangnya tidak ditemukan pengemudi (released) menunggu penumpang
// menyatakan diri sudah di titik jemput.
export async function dispatch(db, actor) {
  for (const {id} of await all(db, 'SELECT id FROM ojek_stops WHERE is_pickup=1 ORDER BY id')) {
    for (;;) {
      const order = await one(db, `SELECT id FROM ojek_orders WHERE from_stop_id=? AND status='WAITING'
        AND driver_id IS NULL AND released_at IS NULL AND paid_at>=? ORDER BY paid_at,ticket_no LIMIT 1`, id, dayStart());
      if (!order) break;
      const [driver] = await readyDrivers(db, id);
      if (!driver) break;
      const time = now();
      await run(db, `UPDATE ojek_orders SET driver_id=?,driver_name=?,unit_id=?,unit_code=?,plate_no=?,assigned_at=?,
        updated_at=?,row_version=row_version+1 WHERE id=?`, driver.id, driver.name, driver.unit_id, driver.unit_code,
      driver.plate_no, time, time, order.id);
      await setDriver(db, driver.id, 'ASSIGNED', id, driver.queued_at);
      await audit(db, actor, 'ASSIGN', 'ojek_orders', order.id, {driver: driver.id, unit: driver.unit_id, stop: id});
    }
  }
}

// Dijalankan di awal setiap perubahan: antrean dan status pengemudi kemarin dikosongkan,
// tiket lunas kemarin yang tidak pernah dijemput masuk antrean pengembalian dana.
export async function resetStaleDay(db, actor) {
  const start = dayStart(), time = now();
  const orders = await all(db, `UPDATE ojek_orders SET status='CANCELLED',payment_status='REFUND_PENDING',boarding_code=NULL,
    ${clearAssignment},released_at=NULL,cancellation_reason='Tidak dijemput sampai hari layanan berakhir.',
    updated_at=?,row_version=row_version+1 WHERE status='WAITING' AND paid_at<? RETURNING id`, time, start);
  const drivers = await all(db, `UPDATE ojek_drivers SET state='OFF_DUTY',stop_id=NULL,queued_at=NULL,updated_at=?,
    row_version=row_version+1 WHERE (state IN ('READY','ASSIGNED') AND queued_at<?)
      OR (state IN ('RETURNING','BREAK','CHARGING','SERVICE') AND updated_at<?) RETURNING id`, time, start, start);
  if (orders.length || drivers.length) {
    await audit(db, actor, 'DAILY_RESET', 'ojek_drivers', today(), {cancelled_orders: orders.length, drivers_off_duty: drivers.length});
  }
}

// --- Halaman tamu -------------------------------------------------------------
const pickupDue = (order, minutes) => new Date(at(order.assigned_at) + minutes * 60000).toISOString();

async function publicOrder(db, order, includePayment = true) {
  const status = displayOrderStatus(order);
  const result = {
    ticket: ticketNumber(order.ticket_no), status, payment_status: order.payment_status,
    from_name: order.from_name, to_name: order.to_name, fare: order.fare,
    expires_at: order.expires_at, server_time: now()
  };
  if (status === 'PENDING_PAYMENT' && includePayment) {
    const stop = await one(db, 'SELECT merchant_name,qris_image FROM ojek_stops WHERE id=?', order.from_stop_id);
    return {...result, ...stop};
  }
  if (status === 'WAITING') {
    const stop = await one(db, 'SELECT directions,pickup_timeout_min FROM ojek_stops WHERE id=?', order.from_stop_id);
    const waiting = {...result, boarding_code: order.boarding_code, boarding_qr: ticketQr(result.ticket, order.boarding_code),
      pickup_directions: stop.directions};
    if (order.driver_id) {
      return {...waiting, driver_name: order.driver_name, plate_no: order.plate_no, assigned_at: order.assigned_at,
        reassign_after: pickupDue(order, stop.pickup_timeout_min)};
    }
    if (order.released_at) return {...waiting, released: true};
    const position = await one(db, `SELECT count(*)::integer + 1 position FROM ojek_orders
      WHERE from_stop_id=? AND status='WAITING' AND driver_id IS NULL AND released_at IS NULL AND paid_at>=?
      AND (paid_at,ticket_no) < (SELECT paid_at,ticket_no FROM ojek_orders WHERE id=?)`, order.from_stop_id, dayStart(), order.id);
    return {...waiting, position: position.position};
  }
  if (status === 'IN_TRIP' || status === 'COMPLETED') {
    return {...result, driver_name: order.driver_name, plate_no: order.plate_no,
      departed_at: order.departed_at, completed_at: order.completed_at};
  }
  return result;
}

function bookingKey(value) {
  assert(typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
    'Identitas pesanan tidak valid.', 400);
  return hash(value.toLowerCase());
}

// Layar halte (TV/tablet) memakai tautan rahasia buatan pengelola. Isinya QR antre hari
// ini dan antrean pengemudi, tanpa data uang.
async function displayBoard(db, body) {
  assert(typeof body.stop_id === 'string' && typeof body.key === 'string' && /^[a-f0-9]{64}$/.test(body.key),
    'Tautan layar halte tidak berlaku.', 403);
  const stop = await one(db, 'SELECT * FROM ojek_stops WHERE id=? AND is_pickup=1', body.stop_id);
  assert(stop?.display_key_hash && stop.display_key_hash === hash(body.key),
    'Tautan layar halte tidak berlaku. Buat tautan baru di menu Halte, Rute & Tarif.', 403);
  const service = (await bookingStops(db)).find(entry => entry.id === stop.id);
  const queue = await readyDrivers(db, stop.id);
  const start = dayStart();
  const pickups = await all(db, `SELECT ticket_no,driver_name,plate_no,assigned_at FROM ojek_orders
    WHERE from_stop_id=? AND status='WAITING' AND driver_id IS NOT NULL AND paid_at>=? ORDER BY assigned_at,ticket_no`, stop.id, start);
  const trips = await all(db, `SELECT ticket_no,driver_name,plate_no,to_name,departed_at FROM ojek_orders
    WHERE from_stop_id=? AND status='IN_TRIP' AND departed_at>=? ORDER BY departed_at,ticket_no`, stop.id, start);
  const returning = await all(db, `SELECT d.name,u.plate_no,d.updated_at FROM ojek_drivers d JOIN ojek_units u ON u.id=d.unit_id
    WHERE d.state='RETURNING' AND d.is_active=1 AND d.updated_at>=? ORDER BY d.updated_at,d.name`, start);
  const waiting = await one(db, `SELECT count(*)::integer total FROM ojek_orders
    WHERE from_stop_id=? AND status='WAITING' AND driver_id IS NULL AND paid_at>=?`, stop.id, start);
  return {
    stop: {id: stop.id, name: stop.name, status: stopCapacity(service), opens_at: service.opens_at, closes_at: service.closes_at},
    day: today(), server_time: now(), checkin_qr: checkInQr(stop),
    queue: queue.map(driver => ({name: driver.name, plate_no: driver.plate_no, queued_at: driver.queued_at})),
    pickups: pickups.map(order => ({ticket: ticketNumber(order.ticket_no), driver_name: order.driver_name,
      plate_no: order.plate_no, assigned_at: order.assigned_at})),
    trips: trips.map(order => ({ticket: ticketNumber(order.ticket_no), driver_name: order.driver_name,
      plate_no: order.plate_no, to_name: order.to_name, departed_at: order.departed_at})),
    returning: returning.map(driver => ({name: driver.name, plate_no: driver.plate_no, since: driver.updated_at})),
    waiting: waiting.total
  };
}

export async function publicOjekBooking(db, operation, body, ip) {
  if (operation === 'context') {
    const stops = (await bookingStops(db)).map(stop => ({
      id: stop.id, name: stop.name, directions: stop.directions, status: stopCapacity(stop),
      opens_at: stop.opens_at, closes_at: stop.closes_at, ready: stop.ready_count
    }));
    const stop = stops.find(entry => entry.id === body.stop_id);
    const routes = stop ? await all(db, `SELECT r.id,r.fare,r.instructions,r.est_minutes,d.name destination,
      d.directions destination_directions FROM ojek_routes r JOIN ojek_stops d ON d.id=r.to_stop_id
      WHERE r.from_stop_id=? AND r.is_active=1 AND d.latitude IS NOT NULL ORDER BY r.fare,d.name`, stop.id) : [];
    return {stops, routes};
  }
  if (operation === 'display') return displayBoard(db, body);

  const key = bookingKey(body.token);
  // Pemesanan adalah perubahan, jadi sisa antrean kemarin dikosongkan dulu (seperti tindakan lain).
  if (operation === 'book') await resetStaleDay(db, null);
  const existing = await one(db, 'SELECT * FROM ojek_orders WHERE token_hash=?', key);
  if (operation === 'status') {
    assert(existing, 'Pesanan belum ditemukan.', 404);
    return publicOrder(db, existing, body.include_payment !== false);
  }

  if (operation === 'reassign' || operation === 'present') {
    assert(existing, 'Pesanan belum ditemukan.', 404);
    await resetStaleDay(db, null);
    const order = await one(db, 'SELECT * FROM ojek_orders WHERE id=?', existing.id);
    if (operation === 'reassign') {
      // Pengemudi yang ditugaskan tidak ada di halte: tiket pindah ke pengemudi berikutnya,
      // pengemudi itu keluar dari antrean dan harus memindai QR antre lagi.
      assert(order.status === 'WAITING' && order.driver_id, 'Tiket ini belum mendapat pengemudi atau sudah berangkat.', 409);
      const stop = await one(db, 'SELECT pickup_timeout_min FROM ojek_stops WHERE id=?', order.from_stop_id);
      assert(Date.now() >= at(pickupDue(order, stop.pickup_timeout_min)),
        'Pengemudi masih dalam batas waktu menjemput. Coba lagi beberapa saat lagi.', 409);
      await unassign(db, order);
      await setDriver(db, order.driver_id, 'BREAK', order.from_stop_id);
      await audit(db, null, 'DRIVER_NO_SHOW', 'ojek_orders', order.id, {driver: order.driver_id, reported_by: 'PENUMPANG'});
    } else {
      assert(order.status === 'WAITING' && order.released_at, 'Tiket ini tidak sedang menunggu kehadiran penumpang.', 409);
      await run(db, 'UPDATE ojek_orders SET released_at=NULL,updated_at=?,row_version=row_version+1 WHERE id=?', now(), order.id);
      await audit(db, null, 'PASSENGER_PRESENT', 'ojek_orders', order.id, {reported_by: 'PENUMPANG'});
    }
    await dispatch(db, null);
    return publicOrder(db, await one(db, 'SELECT * FROM ojek_orders WHERE id=?', order.id), false);
  }

  assert(operation === 'book', 'Alamat tidak ditemukan.', 404);
  if (existing) {
    assert(existing.route_id === body.route_id && existing.from_stop_id === body.stop_id,
      'Token ini sudah dipakai untuk pesanan lain.', 409);
    return publicOrder(db, existing);
  }
  const fingerprint = addressHash(ip);
  const stop = (await bookingStops(db)).find(entry => entry.id === body.stop_id);
  assert(stop, 'Halte keberangkatan tidak ditemukan.', 404);
  const capacity = stopCapacity(stop);
  assert(capacity === 'OPEN', capacity === 'FULL' ? 'Antrean penuh. Silakan coba lagi sebentar.' : 'Halte sedang tutup.', 409);
  // Rute yang halte tujuannya belum punya titik lokasi tidak dijual: pengemudi tidak akan bisa
  // menyelesaikan perjalanan dengan pindai QR + GPS di sana.
  const route = await one(db, `SELECT r.id,r.fare,r.to_stop_id,d.name to_name FROM ojek_routes r
    JOIN ojek_stops d ON d.id=r.to_stop_id WHERE r.id=? AND r.from_stop_id=? AND r.is_active=1
    AND d.latitude IS NOT NULL`, body.route_id, stop.id);
  assert(route, 'Rute sudah tidak tersedia untuk halte ini.', 409);
  const open = await one(db, `SELECT count(*)::integer total FROM ojek_orders
    WHERE booking_ip_hash=? AND status='PENDING_PAYMENT' AND expires_at>now()`, fingerprint);
  assert(open.total < openTicketLimit,
    'Masih ada pesanan yang menunggu pembayaran dari jaringan ini. Selesaikan pembayarannya atau tunggu sampai kedaluwarsa.', 429);
  const order = await insert(db, 'ojek_orders', {
    token_hash: key, booking_ip_hash: fingerprint,
    route_id: route.id, from_stop_id: stop.id, to_stop_id: route.to_stop_id,
    from_name: stop.name, to_name: route.to_name, fare: route.fare,
    expires_at: new Date(Date.now() + 15 * 60000).toISOString()
  });
  return publicOrder(db, order);
}
