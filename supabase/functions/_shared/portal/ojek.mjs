// Modul Ojek Listrik di ruang kerja portal. Berkas ini dirawat manual: modul Ojek hanya
// ada di jalur cloud (docs/OJEK-LISTRIK.md bagian 4), tidak dibangkitkan dari lib/.
import {Buffer} from 'node:buffer';
import {createHash, randomBytes, randomInt, randomUUID} from 'node:crypto';
import {can, requireAccess} from './auth.mjs';
import {all, assert, audit, date, enumValue, get, insert, integer, now, one, run, text, today, update} from './db.mjs';
import {at, bookingStops, checkInQr, checkLocation, dayStart, dispatch, displayOrderStatus, finishQr, readQr, readyDrivers,
  resetStaleDay, setDriver, stopCapacity, ticketNumber, unassign} from './ojek-booking.mjs';

// [izin, metode yang diizinkan]
const sections = {
  // Dasbor: petugas/pengelola (operasional) dan keuangan; angka uang hanya untuk izin keuangan.
  dashboard: [null, ['GET']],
  driver: ['ojek.driver.use', ['GET','POST']],
  operations: ['ojek.operations.manage', ['GET','POST']],
  history: ['ojek.operations.manage', ['GET']],
  fleet: ['ojek.settings.manage', ['GET','POST']],
  settings: ['ojek.settings.manage', ['GET','POST']],
  finance: ['ojek.finance.manage', ['GET','POST']]
};
const stateLabels = {
  OFF_DUTY: 'Selesai bertugas', READY: 'Antre', ASSIGNED: 'Menjemput penumpang', IN_TRIP: 'Mengantar penumpang',
  RETURNING: 'Kembali ke halte', BREAK: 'Istirahat', CHARGING: 'Isi daya', SERVICE: 'Servis', RELOCATING: 'Pindah halte'
};
const orderFields = `o.id,o.ticket_no,o.status,o.payment_status,o.fare,o.from_stop_id,o.to_stop_id,o.from_name,o.to_name,
  o.driver_id,o.driver_name,o.unit_code,o.plate_no,o.created_at,o.expires_at,o.paid_at,o.assigned_at,o.released_at,
  o.departed_at,o.completed_at,o.pickup_method,o.completion_method,o.completion_distance_m,o.cancellation_reason,o.row_version`;
const driverFields = `d.id,d.name,d.employee_id,d.unit_id,d.is_active,d.stop_id,d.state,d.queued_at,d.updated_at,d.row_version,
  u.code unit_code,u.plate_no`;
const driverLookup = `SELECT ${driverFields},u.is_active unit_active FROM ojek_drivers d JOIN ojek_units u ON u.id=d.unit_id`;
const moveLookup = `SELECT m.*, d.name driver_name, f.name from_name,t.name to_name
  FROM ojek_moves m JOIN ojek_drivers d ON d.id=m.driver_id
  JOIN ojek_stops f ON f.id=m.from_stop_id JOIN ojek_stops t ON t.id=m.to_stop_id`;
// Pengemudi hanya bisa masuk antrean dari status ini.
const queueable = ['OFF_DUTY','RETURNING','BREAK','CHARGING','SERVICE'];
const tripAlertMinutes = 30;
const clock = value => new Intl.DateTimeFormat('id-ID', {timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit'})
  .format(new Date(value));
const describe = row => ({...row, ticket: ticketNumber(row.ticket_no), status: displayOrderStatus(row)});
const revision = (row, body) => assert(row.row_version === body.row_version, 'Data sudah berubah. Muat ulang data.', 409);
const record = (db, user, action, type, id, details = {}, reason = '') =>
  audit(db, user, action, 'ojek_' + type, id, details, reason);
const clockField = (value, label) => {
  assert(typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value), label + ' tidak valid.');
  return value;
};
const flag = (value, label) => {
  assert(typeof value === 'boolean', label + ' tidak valid.');
  return Number(value);
};
const reference = value => text(value, 'Referensi transaksi', 100).replace(/\s+/g, '').toUpperCase();
const blocked = state => ({
  ASSIGNED: 'Selesaikan penjemputan penumpang terlebih dahulu.',
  IN_TRIP: 'Selesaikan perjalanan dengan memindai QR di halte tujuan terlebih dahulu.',
  RELOCATING: 'Selesaikan atau batalkan perpindahan halte terlebih dahulu.',
  READY: 'Anda sudah berada di antrean.'
})[state] || 'Status pengemudi tidak memungkinkan tindakan ini.';
// Status kemarin ditampilkan Selesai bertugas sampai pengosongan harian berjalan
// (00.00 WITA lewat pg_cron, atau perubahan Ojek berikutnya bila jadwal terlambat).
const today_ = () => at(dayStart());
const freshState = driver => {
  if (['READY','ASSIGNED'].includes(driver.state) && at(driver.queued_at) < today_()) return 'OFF_DUTY';
  if (['RETURNING','BREAK','CHARGING','SERVICE'].includes(driver.state) && at(driver.updated_at) < today_()) return 'OFF_DUTY';
  return driver.state;
};

function coordinate(value, label, min, max) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  assert(typeof number === 'number' && Number.isFinite(number) && number >= min && number <= max, label + ' tidak valid.');
  return Math.round(number * 1e7) / 1e7;
}

function plateNumber(value) {
  const plate = text(value, 'Nomor pelat', 20).toUpperCase().replace(/\s+/g, ' ');
  assert(/^[A-Z0-9]+( [A-Z0-9]+){0,3}$/.test(plate) && plate.length >= 3 && plate.length <= 15,
    'Nomor pelat tidak valid. Contoh: DK 1234 AB.');
  return plate;
}

// --- Mode pengemudi -------------------------------------------------------------
async function myDriver(db, user) {
  if (!user.employee_id) return null;
  return one(db, `SELECT ${driverFields},u.is_active unit_active,s.name stop_name FROM ojek_drivers d
    JOIN ojek_units u ON u.id=d.unit_id LEFT JOIN ojek_stops s ON s.id=d.stop_id
    WHERE d.employee_id=? AND d.is_active=1`, user.employee_id);
}

async function driverView(db, user) {
  const driver = await myDriver(db, user);
  if (!driver) return {driver: null, linked: Boolean(user.employee_id)};
  const state = freshState(driver);
  const result = {
    driver: {id: driver.id, name: driver.name, unit_code: driver.unit_code, plate_no: driver.plate_no, unit_active: driver.unit_active,
      state, stop_id: state === 'OFF_DUTY' ? null : driver.stop_id, stop_name: state === 'OFF_DUTY' ? null : driver.stop_name},
    server_time: now()
  };
  if (state === 'READY') {
    const queue = await readyDrivers(db, driver.stop_id);
    result.position = queue.findIndex(row => row.id === driver.id) + 1;
    result.queue = queue.slice(0, 8).map(row => ({name: row.name, plate_no: row.plate_no, mine: row.id === driver.id}));
    result.waiting = (await one(db, `SELECT count(*)::integer total FROM ojek_orders WHERE from_stop_id=? AND status='WAITING'
      AND driver_id IS NULL AND released_at IS NULL AND paid_at>=?`, driver.stop_id, dayStart())).total;
  }
  if (state === 'ASSIGNED' || state === 'IN_TRIP') {
    const order = await one(db, `SELECT ${orderFields} FROM ojek_orders o WHERE o.driver_id=? AND o.status IN ('WAITING','IN_TRIP')`,
      driver.id);
    if (order) {
      const stop = await one(db, 'SELECT directions,pickup_timeout_min FROM ojek_stops WHERE id=?', order.from_stop_id);
      result.order = {...describe(order), pickup_directions: stop.directions,
        release_after: order.assigned_at ? new Date(at(order.assigned_at) + stop.pickup_timeout_min * 60000).toISOString() : null};
    }
  }
  result.trips_today = (await one(db, `SELECT count(*)::integer total FROM ojek_orders WHERE driver_id=? AND status='COMPLETED'
    AND completed_at>=?`, driver.id, dayStart())).total;
  return result;
}

async function driverAct(db, user, body) {
  const action = enumValue(body.action, ['check-in','state','pickup','release','finish'], 'Tindakan');
  const driver = await myDriver(db, user);
  assert(driver, 'Akun Anda belum dipasangkan dengan motor. Hubungi pengelola Ojek Listrik.', 409);
  assert(driver.unit_active, 'Motor Anda sedang dinonaktifkan. Hubungi pengelola Ojek Listrik.', 409);

  if (action === 'check-in') {
    const qr = readQr(body.qr);
    assert(qr.kind === 'ANTRE', qr.kind === 'SELESAI'
      ? 'Ini QR selesai perjalanan. Untuk antre, pindai QR di layar halte keberangkatan.'
      : 'Ini QR tiket penumpang. Untuk antre, pindai QR di layar halte keberangkatan.');
    const stop = await one(db, 'SELECT * FROM ojek_stops WHERE id=?', qr.stop_id);
    assert(stop?.is_pickup, 'QR ini bukan milik halte keberangkatan.', 409);
    assert(qr.day === today(), 'QR antre ini sudah berganti. Pindai QR yang tampil di layar halte hari ini.', 409);
    assert(qr.raw === checkInQr(stop), 'QR antre tidak berlaku. Pindai QR yang tampil di layar halte.', 409);
    if (driver.state === 'READY' && driver.stop_id === stop.id) return {ok: true, already: true};
    assert(queueable.includes(driver.state), blocked(driver.state), 409);
    const place = checkLocation(stop, body.location);
    await setDriver(db, driver.id, 'READY', stop.id, now());
    await record(db, user, 'CHECK_IN', 'drivers', driver.id, {stop: stop.id, distance_m: place.distance, accuracy_m: place.accuracy});
  }

  if (action === 'state') {
    const next = enumValue(body.state, ['BREAK','CHARGING','SERVICE','OFF_DUTY'], 'Status');
    assert(['READY','RETURNING','BREAK','CHARGING','SERVICE'].includes(driver.state), blocked(driver.state), 409);
    assert(driver.state !== next, 'Status Anda sudah ' + stateLabels[next] + '.', 409);
    await setDriver(db, driver.id, next, next === 'OFF_DUTY' ? null : driver.stop_id);
    await record(db, user, 'UPDATE_STATE', 'drivers', driver.id, {before: driver.state, after: next, by: 'PENGEMUDI'});
  }

  if (action === 'pickup') {
    const order = await one(db, "SELECT * FROM ojek_orders WHERE driver_id=? AND status='WAITING'", driver.id);
    assert(order, 'Belum ada penumpang yang ditugaskan kepada Anda.', 409);
    let ticket, code, method;
    if (body.qr !== undefined) {
      const qr = readQr(body.qr);
      assert(qr.kind === 'TIKET', 'Ini bukan QR tiket penumpang. Minta penumpang membuka tiketnya.');
      ticket = qr.ticket;
      code = qr.code;
      method = 'SCAN';
    } else {
      ticket = text(body.ticket, 'Nomor tiket', 20).toUpperCase().replace(/\s+/g, '');
      code = text(body.code, 'Kode naik', 6);
      method = 'CODE';
    }
    const mine = ticketNumber(order.ticket_no);
    assert(ticket === mine, `Tiket ${ticket} bukan penumpang Anda. Penumpang Anda: ${mine}.`, 409);
    assert(code === order.boarding_code, 'Kode naik tidak sesuai dengan tiket ' + mine + '.');
    const time = now();
    await run(db, `UPDATE ojek_orders SET status='IN_TRIP',departed_at=?,pickup_method=?,updated_at=?,row_version=row_version+1
      WHERE id=?`, time, method, time, order.id);
    await setDriver(db, driver.id, 'IN_TRIP', order.from_stop_id);
    await record(db, user, 'DEPART', 'orders', order.id, {driver: driver.id, unit: driver.unit_id, stop: order.from_stop_id, method});
  }

  if (action === 'release') {
    // Penumpang tidak datang: tiket menunggu penumpang menyatakan sudah di titik jemput,
    // pengemudi kembali ke urutannya semula (paling depan).
    const order = await one(db, "SELECT * FROM ojek_orders WHERE driver_id=? AND status='WAITING'", driver.id);
    assert(order, 'Belum ada penumpang yang ditugaskan kepada Anda.', 409);
    const stop = await one(db, 'SELECT pickup_timeout_min FROM ojek_stops WHERE id=?', order.from_stop_id);
    const due = at(order.assigned_at) + stop.pickup_timeout_min * 60000;
    assert(Date.now() >= due, `Tunggu penumpang sampai ${clock(due)} WITA sebelum menandai tidak datang.`, 409);
    await unassign(db, order, true);
    await setDriver(db, driver.id, 'READY', order.from_stop_id, driver.queued_at);
    await record(db, user, 'PASSENGER_NO_SHOW', 'orders', order.id, {driver: driver.id});
  }

  if (action === 'finish') {
    const order = await one(db, "SELECT * FROM ojek_orders WHERE driver_id=? AND status='IN_TRIP'", driver.id);
    assert(order, 'Tidak ada perjalanan yang sedang Anda antar.', 409);
    const qr = readQr(body.qr);
    assert(qr.kind === 'SELESAI', (qr.kind === 'ANTRE' ? 'Ini QR antre. ' : 'Ini QR tiket penumpang. ') +
      'Pindai QR selesai di ' + order.to_name + '.');
    assert(qr.stop_id === order.to_stop_id, 'QR ini milik halte lain. Pindai QR selesai di ' + order.to_name + '.', 409);
    const stop = await one(db, 'SELECT * FROM ojek_stops WHERE id=?', order.to_stop_id);
    assert(qr.raw === finishQr(stop), 'QR selesai ini sudah tidak berlaku. Hubungi pengelola Ojek Listrik.', 409);
    const place = checkLocation(stop, body.location);
    const time = now();
    await run(db, `UPDATE ojek_orders SET status='COMPLETED',completed_at=?,completion_method='SCAN',completion_latitude=?,
      completion_longitude=?,completion_accuracy_m=?,completion_distance_m=?,updated_at=?,row_version=row_version+1 WHERE id=?`,
    time, place.latitude, place.longitude, place.accuracy, place.distance, time, order.id);
    await setDriver(db, driver.id, 'RETURNING', order.to_stop_id);
    await record(db, user, 'COMPLETE', 'orders', order.id,
      {driver: driver.id, stop: stop.id, distance_m: place.distance, accuracy_m: place.accuracy});
  }

  await dispatch(db, user);
  return {ok: true};
}

// --- Operasional halte (koordinator) -----------------------------------------------
async function operations(db, url) {
  const start = dayStart();
  const pickups = new Map((await bookingStops(db)).map(stop => [stop.id, stop]));
  const stops = await all(db, `SELECT s.id,s.name,s.is_pickup,s.pickup_timeout_min,
    (SELECT count(*)::integer FROM ojek_drivers d WHERE d.stop_id=s.id AND d.state='READY' AND d.queued_at>=?) ready,
    (SELECT count(*)::integer FROM ojek_orders o WHERE o.from_stop_id=s.id AND o.status='WAITING' AND o.driver_id IS NULL
      AND o.paid_at>=?) waiting,
    (SELECT count(*)::integer FROM ojek_orders o WHERE o.from_stop_id=s.id AND o.status='WAITING' AND o.driver_id IS NOT NULL
      AND o.paid_at>=?) assigned,
    (SELECT count(*)::integer FROM ojek_orders o WHERE o.to_stop_id=s.id AND o.status='IN_TRIP') +
    (SELECT count(*)::integer FROM ojek_moves m WHERE m.to_stop_id=s.id AND m.arrived_at IS NULL AND m.cancelled_at IS NULL) arriving
    FROM ojek_stops s ORDER BY s.is_pickup DESC,s.id`, start, start, start);
  const stop = url.searchParams.get('stop') || stops[0]?.id;
  const current = stops.find(row => row.id === stop);
  assert(current, 'Halte tidak ditemukan.', 404);
  // Tiket lunas kemarin yang belum dijemput tidak ditampilkan (sama dengan Dasbor): pengosongan
  // harian membatalkannya dan memasukkannya ke antrean pengembalian dana. Perjalanan kemarin yang
  // belum selesai tetap tampil supaya bisa diselesaikan.
  const orders = await all(db, `SELECT ${orderFields} FROM ojek_orders o WHERE
    (o.from_stop_id=? AND ((o.status='WAITING' AND o.paid_at>=?) OR (o.status='PENDING_PAYMENT' AND o.expires_at>now())))
    OR (o.status='IN_TRIP' AND (o.from_stop_id=? OR o.to_stop_id=?))
    ORDER BY o.paid_at NULLS LAST,o.ticket_no`, stop, start, stop, stop);
  return {
    stop, server_time: now(),
    stops: stops.map(row => ({...row, booking_status: pickups.has(row.id) ? stopCapacity(pickups.get(row.id)) : null})),
    queue: await readyDrivers(db, stop),
    parked: await all(db, `${driverLookup} WHERE d.stop_id=? AND d.state IN ('BREAK','CHARGING','SERVICE','RETURNING')
      AND d.updated_at>=? ORDER BY d.name`, stop, start),
    moves: await all(db, `${moveLookup} WHERE m.arrived_at IS NULL AND m.cancelled_at IS NULL
      AND (m.from_stop_id=? OR m.to_stop_id=?) ORDER BY m.created_at`, stop, stop),
    orders: orders.map(order => ({...describe(order), pickup_due: order.assigned_at
      ? new Date(at(order.assigned_at) + current.pickup_timeout_min * 60000).toISOString() : null}))
  };
}

async function driverAction(db, user, action, body) {
  if (action === 'check-in') {
    // Cadangan bila HP pengemudi bermasalah: petugas di halte memindai kartu QR identitasnya.
    const stop = await get(db, 'ojek_stops', body.stop_id);
    assert(stop.is_pickup, 'Halte ini khusus titik turun.', 409);
    const badge = text(body.badge_code, 'Kode pengemudi', 40).toUpperCase();
    const reason = text(body.reason, 'Alasan petugas memasukkan antrean', 300);
    const driver = await one(db, `${driverLookup} WHERE d.badge_code=? AND d.is_active=1 AND u.is_active=1`, badge);
    assert(driver, 'Pengemudi aktif dan motor pasangannya tidak ditemukan.', 404);
    if (driver.state === 'READY' && driver.stop_id === stop.id) return {ok: true};
    assert(queueable.includes(driver.state), blocked(driver.state), 409);
    await setDriver(db, driver.id, 'READY', stop.id, now());
    await record(db, user, 'CHECK_IN_BY_OFFICER', 'drivers', driver.id, {stop: stop.id}, reason);
    return {ok: true};
  }

  const driver = await one(db, `${driverLookup} WHERE d.id=? AND d.is_active=1 AND u.is_active=1`, body.driver_id);
  assert(driver, 'Pengemudi aktif tidak ditemukan.', 404);
  revision(driver, body);
  assert(driver.stop_id === body.stop_id, 'Pengemudi berada di halte lain.', 409);
  assert(['READY','BREAK','CHARGING','SERVICE','RETURNING'].includes(driver.state), blocked(driver.state), 409);
  const reason = text(body.reason, 'Alasan', 300);
  if (action === 'driver-state') {
    const status = enumValue(body.state, ['OFF_DUTY','BREAK','CHARGING','SERVICE','READY']);
    assert(status !== driver.state, 'Status pengemudi sudah ' + stateLabels[status] + '.', 409);
    if (status === 'READY') {
      assert((await get(db, 'ojek_stops', driver.stop_id)).is_pickup, 'Antrean hanya tersedia di halte keberangkatan.', 409);
    }
    await setDriver(db, driver.id, status, status === 'OFF_DUTY' ? null : driver.stop_id, status === 'READY' ? now() : null);
    await record(db, user, 'UPDATE_STATE', 'drivers', driver.id, {before: driver.state, after: status, stop: driver.stop_id}, reason);
    return {ok: true};
  }

  const destination = await get(db, 'ojek_stops', body.to_stop_id);
  assert(destination.is_pickup && destination.id !== driver.stop_id, 'Pilih halte keberangkatan yang berbeda.', 409);
  assert(['READY','BREAK'].includes(driver.state), 'Motor harus siap berpindah.', 409);
  const move = await insert(db, 'ojek_moves', {
    driver_id: driver.id, unit_id: driver.unit_id, unit_code: driver.unit_code,
    from_stop_id: driver.stop_id, to_stop_id: destination.id, reason
  });
  await setDriver(db, driver.id, 'RELOCATING', driver.stop_id);
  await record(db, user, 'RELOCATE', 'moves', move.id, {from: driver.stop_id, to: destination.id}, reason);
  return {ok: true};
}

async function moveAction(db, user, action, body) {
  const move = await get(db, 'ojek_moves', body.move_id);
  revision(move, body);
  assert(!move.arrived_at && !move.cancelled_at, 'Perpindahan ini sudah selesai atau sudah dibatalkan.', 409);
  const driver = await get(db, 'ojek_drivers', move.driver_id);
  assert(driver.state === 'RELOCATING', 'Status motor sudah berubah.', 409);
  if (action === 'cancel-move') {
    // Motor yang mogok atau batal berpindah kembali tercatat di halte asal.
    assert([move.from_stop_id, move.to_stop_id].includes(body.stop_id), 'Pilih halte asal atau halte tujuan perpindahan.', 409);
    const reason = text(body.reason, 'Alasan pembatalan', 300);
    await update(db, 'ojek_moves', move.id, move.row_version, {cancelled_at: now()});
    await setDriver(db, driver.id, 'BREAK', move.from_stop_id);
    await record(db, user, 'CANCEL_MOVE', 'moves', move.id, {from: move.from_stop_id, to: move.to_stop_id}, reason);
    return {ok: true};
  }
  assert(move.to_stop_id === body.stop_id, 'Perpindahan ini menuju halte lain.', 409);
  await update(db, 'ojek_moves', move.id, move.row_version, {arrived_at: now()});
  const requeue = body.requeue === true;
  await setDriver(db, driver.id, requeue ? 'READY' : 'BREAK', move.to_stop_id, requeue ? now() : null);
  await record(db, user, 'ARRIVE', 'moves', move.id, {stop: move.to_stop_id, driver_state: requeue ? 'READY' : 'BREAK'});
  return {ok: true};
}

async function orderAction(db, user, action, body) {
  const order = await get(db, 'ojek_orders', body.order_id);
  revision(order, body);
  const stops = action === 'arrive' ? [order.from_stop_id, order.to_stop_id] : [order.from_stop_id];
  assert(stops.includes(body.stop_id), 'Pilih halte yang sesuai dengan tiket.', 409);

  if (action === 'confirm-qr') {
    const paid = integer(body.paid_amount, 'Nominal diterima', 100, 1000000);
    const paymentRef = reference(body.reference);
    assert(paid === order.fare, 'Nominal QRIS berbeda dari tarif pesanan.');
    assert(order.payment_status === 'UNPAID', 'Pembayaran sudah tercatat.', 409);
    assert(!await one(db, 'SELECT id FROM ojek_orders WHERE payment_ref=?', paymentRef), 'Referensi QRIS ini sudah dipakai.', 409);
    const late = displayOrderStatus(order) === 'EXPIRED' || order.status === 'CANCELLED';
    await update(db, 'ojek_orders', order.id, order.row_version, {
      status: late ? 'CANCELLED' : 'WAITING', payment_status: late ? 'REFUND_PENDING' : 'PAID', payment_ref: paymentRef, paid_at: now(),
      boarding_code: late ? null : String(randomInt(100000, 1000000)),
      cancellation_reason: late ? order.cancellation_reason || 'Pembayaran diterima setelah tiket kedaluwarsa.' : null
    });
    await record(db, user, late ? 'LATE_PAYMENT' : 'CONFIRM_QRIS', 'orders', order.id, {fare: paid});
    return {ok: true, refund_pending: late};
  }

  if (action === 'cancel') {
    assert(['PENDING_PAYMENT','WAITING'].includes(order.status), 'Tiket ini sudah berangkat atau ditutup.', 409);
    const reason = text(body.reason, 'Alasan pembatalan', 300);
    if (order.driver_id) {
      // Pengemudi yang sedang menjemput kembali ke urutannya semula.
      const driver = await get(db, 'ojek_drivers', order.driver_id);
      await setDriver(db, driver.id, 'READY', order.from_stop_id, driver.queued_at || now());
    }
    await update(db, 'ojek_orders', order.id, order.row_version, {
      status: 'CANCELLED', boarding_code: null, driver_id: null, driver_name: null, unit_id: null, unit_code: null, plate_no: null,
      assigned_at: null, released_at: null,
      payment_status: order.payment_status === 'PAID' ? 'REFUND_PENDING' : 'UNPAID', cancellation_reason: reason
    });
    await record(db, user, 'CANCEL', 'orders', order.id, {driver: order.driver_id}, reason);
    return {ok: true};
  }

  if (action === 'present') {
    assert(order.status === 'WAITING' && order.released_at, 'Tiket ini tidak sedang menunggu kehadiran penumpang.', 409);
    await update(db, 'ojek_orders', order.id, order.row_version, {released_at: null});
    await record(db, user, 'PASSENGER_PRESENT', 'orders', order.id, {reported_by: 'PETUGAS'});
    return {ok: true};
  }

  if (action === 'depart' || action === 'reassign') {
    assert(order.status === 'WAITING' && order.driver_id, 'Tiket ini belum mendapat pengemudi.', 409);
    const reason = text(body.reason, action === 'depart' ? 'Alasan berangkat tanpa pindai QR' : 'Alasan mengalihkan', 300);
    if (action === 'depart') {
      // Penumpang tidak dapat menunjukkan QR (HP mati, tiket hilang): petugas memberangkatkan
      // tiket itu bersama pengemudi yang ditugaskan, dan alasannya tercatat.
      await update(db, 'ojek_orders', order.id, order.row_version, {status: 'IN_TRIP', departed_at: now(), pickup_method: 'OVERRIDE'});
      await setDriver(db, order.driver_id, 'IN_TRIP', order.from_stop_id);
      await record(db, user, 'DEPART_WITHOUT_CODE', 'orders', order.id, {driver: order.driver_id, unit: order.unit_id}, reason);
    } else {
      await unassign(db, order);
      await setDriver(db, order.driver_id, 'BREAK', order.from_stop_id);
      await record(db, user, 'REASSIGN', 'orders', order.id, {driver: order.driver_id}, reason);
    }
    return {ok: true};
  }

  assert(order.status === 'IN_TRIP', 'Perjalanan sudah selesai atau belum berangkat.', 409);
  const reason = text(body.reason, 'Alasan menyelesaikan tanpa pindai QR', 300);
  await update(db, 'ojek_orders', order.id, order.row_version, {status: 'COMPLETED', completed_at: now(), completion_method: 'OVERRIDE'});
  await setDriver(db, order.driver_id, 'RETURNING', order.to_stop_id);
  await record(db, user, 'COMPLETE_WITHOUT_SCAN', 'orders', order.id, {driver: order.driver_id, stop: order.to_stop_id}, reason);
  return {ok: true};
}

async function operate(db, user, body) {
  const action = enumValue(body.action, [
    'check-in','driver-state','relocate','arrive-move','cancel-move','confirm-qr','cancel','depart','reassign','present','arrive'
  ], 'Tindakan');
  const result = ['check-in','driver-state','relocate'].includes(action) ? await driverAction(db, user, action, body)
    : ['arrive-move','cancel-move'].includes(action) ? await moveAction(db, user, action, body)
      : await orderAction(db, user, action, body);
  await dispatch(db, user);
  return result;
}

// --- Dasbor -------------------------------------------------------------------
function splitFare(fare) {
  const koperasi = Math.floor(fare * 5 / 100), driver = Math.floor(fare * 40 / 100);
  return {badan_pengelola: fare - koperasi - driver, koperasi, driver};
}
const average = values => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10 : null;
const minutes = (from, to) => (at(to) - at(from)) / 60000;

async function dashboard(db, user) {
  const start = dayStart(), time = Date.now();
  const money = await can(db, user, 'ojek.finance.manage');
  const stops = await all(db, `SELECT id,name,is_pickup,booking_open,pickup_timeout_min,latitude IS NOT NULL located,
    display_key_hash IS NOT NULL display_ready FROM ojek_stops ORDER BY is_pickup DESC,id`);
  const service = new Map((await bookingStops(db)).map(stop => [stop.id, stop]));
  const routes = await all(db, `SELECT r.from_stop_id,r.to_stop_id,f.name from_name,t.name to_name FROM ojek_routes r
    JOIN ojek_stops f ON f.id=r.from_stop_id JOIN ojek_stops t ON t.id=r.to_stop_id WHERE r.is_active=1`);
  const drivers = (await all(db, `${driverLookup} WHERE d.is_active=1 ORDER BY d.name`))
    .map(driver => ({...driver, state: freshState(driver)}));
  const orders = (await all(db, `SELECT ${orderFields} FROM ojek_orders o WHERE o.status IN ('WAITING','IN_TRIP')
    OR o.paid_at>=? OR o.completed_at>=? OR o.created_at>=? ORDER BY o.ticket_no`, start, start, start)).map(describe);
  const timeout = new Map(stops.map(stop => [stop.id, stop.pickup_timeout_min]));
  const counts = Object.fromEntries(Object.keys(stateLabels).map(state => [state, drivers.filter(d => d.state === state).length]));
  const queues = [];
  for (const stop of stops.filter(row => row.is_pickup)) {
    queues.push({stop_id: stop.id, stop_name: stop.name, status: service.has(stop.id) ? stopCapacity(service.get(stop.id)) : 'CLOSED',
      drivers: (await readyDrivers(db, stop.id)).map(driver => ({id: driver.id, name: driver.name, plate_no: driver.plate_no,
        unit_code: driver.unit_code, queued_at: driver.queued_at}))});
  }
  const current = order => order.status !== 'WAITING' || at(order.paid_at) >= at(start);
  const pickups = orders.filter(order => order.status === 'WAITING' && order.driver_id && current(order)).map(order => {
    const due = at(order.assigned_at) + (timeout.get(order.from_stop_id) || 10) * 60000;
    return {...order, pickup_due: new Date(due).toISOString(), overdue: time >= due};
  });
  const waiting = orders.filter(order => order.status === 'WAITING' && !order.driver_id && current(order));
  const trips = orders.filter(order => order.status === 'IN_TRIP').map(order => ({
    ...order, elapsed_min: Math.floor(minutes(order.departed_at, time)), stale: at(order.departed_at) < at(start)
  }));
  const paidToday = order => order.paid_at && at(order.paid_at) >= at(start);
  const done = orders.filter(order => order.status === 'COMPLETED' && at(order.completed_at) >= at(start));
  const departed = orders.filter(order => order.departed_at && at(order.departed_at) >= at(start) && order.paid_at);
  const summary = {
    paid: orders.filter(paidToday).length, completed: done.length,
    cancelled: orders.filter(order => order.status === 'CANCELLED' && at(order.created_at) >= at(start)).length,
    wait_avg_min: average(departed.map(order => minutes(order.paid_at, order.departed_at))),
    trip_avg_min: average(done.map(order => minutes(order.departed_at, order.completed_at))),
    // Jumlah tindakan petugas tanpa pindai QR hari ini (berangkat dan selesai dihitung terpisah).
    overrides: departed.filter(order => order.pickup_method === 'OVERRIDE').length +
      done.filter(order => order.completion_method === 'OVERRIDE').length
  };
  const perDriver = drivers.map(driver => {
    const own = done.filter(order => order.driver_id === driver.id);
    return {id: driver.id, name: driver.name, plate_no: driver.plate_no, unit_code: driver.unit_code, state: driver.state,
      trips: own.length, last_completed_at: own.length ? own[own.length - 1].completed_at : null};
  });

  const alerts = [];
  for (const queue of queues) {
    const count = waiting.filter(order => order.from_stop_id === queue.stop_id && !order.released_at).length;
    if (count && !queue.drivers.length) alerts.push({level: 'warning', text: `${count} tiket lunas di ${queue.stop_name} menunggu pengemudi; belum ada motor yang antre.`});
  }
  for (const order of pickups.filter(order => order.overdue)) {
    alerts.push({level: 'warning', text: `${order.driver_name} belum menjemput ${order.ticket} sejak ${clock(order.assigned_at)} WITA. Penumpang dapat meminta pengemudi lain, atau alihkan di Operasional Halte.`});
  }
  for (const order of waiting.filter(order => order.released_at)) {
    alerts.push({level: 'info', text: `Penumpang ${order.ticket} tidak ditemukan pengemudi sejak ${clock(order.released_at)} WITA; tiket menunggu penumpang kembali ke titik jemput.`});
  }
  for (const order of trips) {
    if (order.stale) alerts.push({level: 'warning', text: `Perjalanan ${order.ticket} (${order.driver_name}) dari hari sebelumnya belum selesai. Selesaikan di Operasional Halte.`});
    else if (order.elapsed_min >= tripAlertMinutes) alerts.push({level: 'warning', text: `${order.driver_name} mengantar ${order.ticket} sudah ${order.elapsed_min} menit tanpa pindai selesai.`});
  }
  for (const route of routes) {
    const target = stops.find(stop => stop.id === route.to_stop_id);
    if (!target.located) alerts.push({level: 'warning', text: `Titik lokasi ${route.to_name} belum diatur; pengemudi tidak bisa menyelesaikan perjalanan ke sana.`});
  }
  for (const stop of stops.filter(row => row.is_pickup && row.booking_open)) {
    if (!stop.display_ready) alerts.push({level: 'info', text: `Layar halte ${stop.name} belum dibuat. Pengemudi butuh QR antre di layar itu.`});
  }
  const result = {server_time: new Date(time).toISOString(), counts, queues, pickups, waiting, trips, summary, drivers: perDriver,
    alerts, stops: stops.map(stop => ({id: stop.id, name: stop.name, is_pickup: stop.is_pickup, display_ready: stop.display_ready}))};
  if (money) {
    const portions = done.reduce((sum, order) => {
      const part = splitFare(order.fare);
      return {gross: sum.gross + order.fare, badan_pengelola: sum.badan_pengelola + part.badan_pengelola,
        koperasi: sum.koperasi + part.koperasi, driver: sum.driver + part.driver};
    }, {gross: 0, badan_pengelola: 0, koperasi: 0, driver: 0});
    const refunds = await one(db, "SELECT count(*)::integer total FROM ojek_orders WHERE payment_status='REFUND_PENDING'");
    result.money = {...portions, received: orders.filter(paidToday).reduce((sum, order) => sum + order.fare, 0),
      refunds_pending: refunds.total};
  }
  return result;
}

// --- Pengemudi & armada ---------------------------------------------------------
async function fleet(db, user, method, body) {
  if (method === 'GET') {
    return {
      units: await all(db, 'SELECT id,code,plate_no,is_active,row_version FROM ojek_units ORDER BY code'),
      drivers: (await all(db, `SELECT ${driverFields},d.badge_code,s.name stop_name,e.full_name employee_name,e.employee_no
        FROM ojek_drivers d JOIN ojek_units u ON u.id=d.unit_id JOIN employees e ON e.id=d.employee_id
        LEFT JOIN ojek_stops s ON s.id=d.stop_id ORDER BY d.name`)).map(driver => ({...driver, state: freshState(driver)})),
      employees: await all(db, 'SELECT id,full_name,employee_no FROM employees WHERE is_active=1 ORDER BY full_name')
    };
  }
  const kind = enumValue(body.kind, ['driver','unit'], 'Jenis data');
  const isActive = flag(body.is_active, 'Status aktif');
  if (kind === 'unit') {
    const code = text(body.code, 'Kode motor', 40).toUpperCase();
    const plate = plateNumber(body.plate_no);
    const unit = body.id ? await get(db, 'ojek_units', body.id) : null;
    assert(!await one(db, 'SELECT id FROM ojek_units WHERE code=? AND id<>?', code, unit?.id || ''), 'Kode motor sudah dipakai.', 409);
    assert(!await one(db, 'SELECT id FROM ojek_units WHERE plate_no=? AND id<>?', plate, unit?.id || ''), 'Nomor pelat sudah terdaftar.', 409);
    if (unit && !isActive) {
      assert(!await one(db, 'SELECT id FROM ojek_drivers WHERE unit_id=? AND is_active=1', unit.id),
        'Nonaktifkan atau ganti penugasan pengemudi motor ini dahulu.', 409);
    }
    const values = {code, plate_no: plate, is_active: isActive};
    const saved = unit ? await update(db, 'ojek_units', unit.id, body.row_version, values) : await insert(db, 'ojek_units', values);
    await record(db, user, unit ? 'UPDATE' : 'CREATE', 'units', saved.id, {plate_no: plate});
    return {ok: true};
  }
  const unit = await get(db, 'ojek_units', body.unit_id);
  assert(unit.is_active || !isActive, 'Motor pasangan harus aktif.', 409);
  const employee = await one(db, 'SELECT id,full_name,is_active FROM employees WHERE id=?', body.employee_id);
  assert(employee, 'Pilih pegawai yang menjadi pengemudi.', 404);
  assert(employee.is_active || !isActive, 'Pegawai ini sudah tidak aktif.', 409);
  const driver = body.id ? await get(db, 'ojek_drivers', body.id) : null;
  // Rekap bagi hasil dikelompokkan per data pengemudi, jadi pegawainya tidak boleh diganti:
  // perjalanan lama dan baru dua orang berbeda akan tercampur dalam satu baris.
  assert(!driver || driver.employee_id === employee.id,
    'Pegawai pada data pengemudi tidak dapat diganti supaya bagi hasilnya tidak tercampur. Nonaktifkan pengemudi ini, lalu tambahkan pengemudi baru untuk pegawai lain.', 409);
  if (driver && (!isActive || driver.unit_id !== unit.id)) {
    assert(driver.state === 'OFF_DUTY', 'Akhiri giliran pengemudi sebelum mengubah penugasan.', 409);
  }
  if (isActive) {
    assert(!await one(db, 'SELECT id FROM ojek_drivers WHERE employee_id=? AND is_active=1 AND id<>?', employee.id, driver?.id || ''),
      employee.full_name + ' sudah menjadi pengemudi motor lain.', 409);
    assert(!await one(db, 'SELECT id FROM ojek_drivers WHERE unit_id=? AND is_active=1 AND id<>?', unit.id, driver?.id || ''),
      'Motor ' + unit.code + ' sudah dipasangkan dengan pengemudi lain.', 409);
  }
  const shown = typeof body.name === 'string' && body.name.trim() ? text(body.name, 'Nama tampil', 100) : employee.full_name;
  const values = {name: shown, employee_id: employee.id, unit_id: unit.id, is_active: isActive};
  const saved = driver ? await update(db, 'ojek_drivers', driver.id, body.row_version, values)
    : await insert(db, 'ojek_drivers', {...values, badge_code: 'OJ-' + randomUUID().slice(0, 12).toUpperCase()});
  await record(db, user, driver ? 'UPDATE' : 'CREATE', 'drivers', saved.id, {unit: unit.id, employee: employee.id});
  return {ok: true};
}

// --- Halte, rute & tarif ----------------------------------------------------------
function qrisImage(data) {
  const match = typeof data === 'string' && data.length <= 110000 &&
    /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data);
  assert(match, 'Unggah gambar QRIS PNG atau JPEG maksimal 80 KB.');
  const bytes = Buffer.from(match[2], 'base64');
  assert(bytes.length <= 81920 && (match[1] === 'png'
    ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255), 'Berkas gambar QRIS tidak valid.');
  return data;
}

async function settings(db, user, method, body) {
  if (method === 'GET') {
    const stops = await all(db, `SELECT id,name,directions,is_pickup,booking_open,waiting_limit,pickup_timeout_min,merchant_name,
      latitude,longitude,radius_m,qr_secret,qr_version,display_key_hash IS NOT NULL display_ready,row_version,
      to_char(opens_at,'HH24:MI') opens_at,to_char(closes_at,'HH24:MI') closes_at,qris_image IS NOT NULL configured
      FROM ojek_stops ORDER BY is_pickup DESC,id`);
    return {
      day: today(),
      stops: stops.map(({qr_secret, ...stop}) => ({...stop, finish_qr: finishQr({...stop, qr_secret}),
        checkin_qr: stop.is_pickup ? checkInQr({...stop, qr_secret}) : null})),
      routes: await all(db, `SELECT r.*,f.name from_name,t.name to_name FROM ojek_routes r
        JOIN ojek_stops f ON f.id=r.from_stop_id JOIN ojek_stops t ON t.id=r.to_stop_id ORDER BY r.from_stop_id,r.fare,t.name`)
    };
  }
  const kind = enumValue(body.kind, ['stop','location','route','rotate-qr','display-key'], 'Jenis pengaturan');
  const reason = text(body.reason, 'Alasan perubahan', 300);
  if (kind === 'route') {
    const row = await get(db, 'ojek_routes', body.id);
    const values = {
      fare: integer(body.fare, 'Tarif', 100, 1000000),
      is_active: flag(body.is_active, 'Status rute'),
      est_minutes: body.est_minutes === '' || body.est_minutes == null ? null : integer(body.est_minutes, 'Perkiraan waktu tempuh', 1, 180),
      instructions: typeof body.instructions === 'string' && body.instructions.length <= 300 ? body.instructions.trim() : ''
    };
    if (values.is_active) {
      const from = await get(db, 'ojek_stops', row.from_stop_id), to = await get(db, 'ojek_stops', row.to_stop_id);
      assert(from.is_pickup, 'Rute hanya bisa aktif bila halte asalnya halte keberangkatan.', 409);
      assert(to.latitude !== null, 'Atur titik lokasi ' + to.name + ' dahulu, supaya pengemudi bisa menyelesaikan perjalanan di sana.', 409);
    }
    await update(db, 'ojek_routes', row.id, body.row_version, values);
    await record(db, user, 'UPDATE', 'routes', row.id, {fare: values.fare, active: values.is_active, est_minutes: values.est_minutes}, reason);
    return {ok: true};
  }

  const row = await get(db, 'ojek_stops', body.id);
  if (kind === 'location') {
    const latitude = coordinate(body.latitude, 'Lintang', -90, 90), longitude = coordinate(body.longitude, 'Bujur', -180, 180);
    const radius = integer(body.radius_m, 'Radius', 20, 500);
    const pickup = flag(body.is_pickup, 'Jenis halte');
    if (row.is_pickup && !pickup) {
      assert(!await one(db, "SELECT id FROM ojek_drivers WHERE stop_id=? AND state IN ('READY','ASSIGNED','RELOCATING') LIMIT 1", row.id),
        'Masih ada pengemudi di antrean halte ini.', 409);
      // Tiket yang belum dibayar tetap berstatus PENDING_PAYMENT setelah kedaluwarsa, jadi hanya yang masih berlaku dihitung.
      assert(!await one(db, `SELECT id FROM ojek_orders WHERE from_stop_id=? AND (status='WAITING'
        OR (status='PENDING_PAYMENT' AND expires_at>now())) LIMIT 1`, row.id), 'Masih ada tiket aktif dari halte ini.', 409);
      assert(!await one(db, 'SELECT id FROM ojek_routes WHERE from_stop_id=? AND is_active=1 LIMIT 1', row.id),
        'Nonaktifkan dahulu rute yang berangkat dari halte ini.', 409);
    }
    await update(db, 'ojek_stops', row.id, body.row_version, {latitude, longitude, radius_m: radius, is_pickup: pickup,
      booking_open: pickup ? row.booking_open : 0, display_key_hash: pickup ? row.display_key_hash : null});
    await record(db, user, 'UPDATE_LOCATION', 'stops', row.id, {latitude, longitude, radius_m: radius, is_pickup: pickup}, reason);
    return {ok: true};
  }
  if (kind === 'rotate-qr') {
    await update(db, 'ojek_stops', row.id, body.row_version, {qr_version: row.qr_version + 1});
    await record(db, user, 'ROTATE_QR', 'stops', row.id, {qr_version: row.qr_version + 1}, reason);
    return {ok: true};
  }
  assert(row.is_pickup, 'Pengaturan layanan hanya tersedia untuk halte keberangkatan.', 409);
  if (kind === 'display-key') {
    // Kunci hanya dikembalikan sekali; portal menyimpan sidik jarinya.
    const key = randomBytes(32).toString('hex');
    await update(db, 'ojek_stops', row.id, body.row_version, {display_key_hash: createHash('sha256').update(key).digest('hex')});
    await record(db, user, 'DISPLAY_KEY', 'stops', row.id, {}, reason);
    return {ok: true, stop_id: row.id, key};
  }
  const opens = clockField(body.opens_at, 'Jam buka'), closes = clockField(body.closes_at, 'Jam tutup');
  assert(opens < closes, 'Jam tutup harus setelah jam buka.');
  const isOpen = flag(body.booking_open, 'Status pemesanan');
  const image = body.qris_image ? qrisImage(body.qris_image) : row.qris_image;
  const merchant = body.merchant_name ? text(body.merchant_name, 'Nama merchant', 100) : null;
  assert(!isOpen || (image && merchant), 'Unggah QRIS resmi dan isi nama merchant sebelum membuka pemesanan.');
  assert(!isOpen || row.latitude !== null, 'Atur titik lokasi halte sebelum membuka pemesanan.');
  assert(!isOpen || await one(db, `SELECT r.id FROM ojek_routes r JOIN ojek_stops d ON d.id=r.to_stop_id
    WHERE r.from_stop_id=? AND r.is_active=1 AND d.latitude IS NOT NULL LIMIT 1`, row.id),
  'Atur titik lokasi halte tujuan dan aktifkan rutenya sebelum membuka pemesanan.');
  if (image !== row.qris_image || merchant !== row.merchant_name) {
    assert(!await one(db, "SELECT id FROM ojek_orders WHERE from_stop_id=? AND status='PENDING_PAYMENT' AND expires_at>now() LIMIT 1", row.id),
      'Tunggu tiket yang sedang dibayar selesai atau kedaluwarsa sebelum mengubah QRIS.', 409);
  }
  await update(db, 'ojek_stops', row.id, body.row_version, {
    directions: text(body.directions, 'Petunjuk halte', 300), booking_open: isOpen, opens_at: opens, closes_at: closes,
    waiting_limit: integer(body.waiting_limit, 'Kapasitas antrean', 1, 100),
    pickup_timeout_min: integer(body.pickup_timeout_min, 'Batas waktu menjemput', 3, 60),
    merchant_name: merchant, qris_image: image
  });
  await record(db, user, 'UPDATE', 'stops', row.id, {booking_open: isOpen}, reason);
  return {ok: true};
}

// --- Riwayat dan keuangan ------------------------------------------------------------
function period(url) {
  const from = date(url.searchParams.get('from') || today(), 'Tanggal awal');
  const to = date(url.searchParams.get('to') || from, 'Tanggal akhir');
  const days = (Date.parse(to) - Date.parse(from)) / 86400000;
  assert(days >= 0 && days < 366, 'Pilih periode paling lama 366 hari.');
  return [from + 'T00:00:00+08:00', new Date(Date.parse(to + 'T00:00:00+08:00') + 86400000).toISOString()];
}

async function history(db, url) {
  const [start, end] = period(url);
  const page = integer(url.searchParams.get('page') || 1, 'Halaman', 1, 10000);
  const ticket = url.searchParams.get('ticket')?.trim().toUpperCase() || '';
  assert(!ticket || /^OJ-\d{1,12}$/.test(ticket), 'Masukkan nomor tiket seperti OJ-00001.');
  const items = ticket
    ? await all(db, `SELECT ${orderFields} FROM ojek_orders o WHERE o.ticket_no=?`, Number(ticket.slice(3)))
    : await all(db, `SELECT ${orderFields} FROM ojek_orders o WHERE o.created_at>=? AND o.created_at<?
        ORDER BY o.created_at DESC,o.ticket_no DESC LIMIT 51 OFFSET ?`, start, end, 50 * (page - 1));
  return {
    items: items.slice(0, 50).map(describe), has_more: items.length > 50, page,
    moves: ticket ? [] : await all(db, `${moveLookup} WHERE m.created_at>=? AND m.created_at<? ORDER BY m.created_at DESC LIMIT 50`, start, end),
    move_counts: ticket ? [] : await all(db, `SELECT a.name from_name,b.name to_name,count(*)::integer total FROM ojek_moves m
      JOIN ojek_stops a ON a.id=m.from_stop_id JOIN ojek_stops b ON b.id=m.to_stop_id
      WHERE m.cancelled_at IS NULL AND m.created_at>=? AND m.created_at<? GROUP BY a.name,b.name ORDER BY a.name,b.name`, start, end),
    wait_times: ticket ? [] : await all(db, `SELECT from_name,to_name,count(*)::integer total,
      round(avg(extract(epoch FROM (departed_at-paid_at))/60),1)::float8 minutes FROM ojek_orders
      WHERE departed_at>=? AND departed_at<? GROUP BY from_name,to_name ORDER BY from_name,to_name`, start, end)
  };
}

async function finance(db, user, method, body, url) {
  if (method === 'POST') {
    const order = await get(db, 'ojek_orders', body.order_id);
    revision(order, body);
    assert(order.payment_status === 'REFUND_PENDING', 'Tiket tidak memiliki pengembalian dana yang menunggu.', 409);
    const refundRef = reference(body.reference);
    assert(!await one(db, 'SELECT id FROM ojek_orders WHERE refund_ref=?', refundRef), 'Referensi pengembalian sudah dipakai.', 409);
    await update(db, 'ojek_orders', order.id, order.row_version, {
      refund_ref: refundRef, refunded_at: now(), payment_status: 'REFUNDED'
    });
    await record(db, user, 'REFUND', 'orders', order.id, {fare: order.fare});
    return {ok: true};
  }

  const [start, end] = period(url);
  const exportFile = url.searchParams.get('export') === '1';
  const page = integer(url.searchParams.get('page') || 1, 'Halaman', 1, 10000);
  const rows = await all(db, `SELECT ${orderFields},o.payment_ref,o.refund_ref,o.refunded_at
    FROM ojek_orders o WHERE (o.paid_at>=? AND o.paid_at<?) OR (o.completed_at>=? AND o.completed_at<?)
      OR (o.refunded_at>=? AND o.refunded_at<?)
    ORDER BY o.paid_at DESC,o.ticket_no DESC LIMIT ? OFFSET ?`, start, end, start, end, start, end,
  exportFile ? 10001 : 51, exportFile ? 0 : 50 * (page - 1));
  const share = row => {
    const completed = at(row.completed_at);
    return row.status === 'COMPLETED' && completed >= Date.parse(start) && completed < Date.parse(end)
      ? splitFare(row.fare) : {badan_pengelola: 0, koperasi: 0, driver: 0};
  };
  if (exportFile) {
    assert(rows.length <= 10000, 'Persempit periode ekspor agar memuat maksimal 10.000 transaksi.');
    const financeDate = value => value ? new Date(at(value) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '';
    const labels = {PAID: 'Lunas', REFUND_PENDING: 'Menunggu pengembalian', REFUNDED: 'Dikembalikan'};
    const data = [['Tiket','Asal','Tujuan','Tarif','Referensi QRIS','Dibayar (WITA)','Selesai (WITA)','Status pembayaran',
      'Referensi pengembalian','Dikembalikan (WITA)','Pengemudi','Motor','Nomor pelat','Badan Pengelola','Koperasi','Mitra pengemudi']];
    for (const row of rows) {
      const portions = share(row);
      data.push([ticketNumber(row.ticket_no), row.from_name, row.to_name, row.fare, row.payment_ref, financeDate(row.paid_at),
        financeDate(row.completed_at), labels[row.payment_status], row.refund_ref, financeDate(row.refunded_at), row.driver_name,
        row.unit_code, row.plate_no, portions.badan_pengelola, portions.koperasi, portions.driver]);
    }
    const cell = value => '"' + String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""') + '"';
    return {filename: 'rekap-ojek-listrik.csv', csv: data.map(row => row.map(cell).join(',')).join('\r\n')};
  }
  // Satu data pengemudi selalu satu pegawai (dijaga aplikasi dan trigger basis data),
  // sehingga baris rekap = penerima bagi hasil.
  const drivers = await all(db, `SELECT o.driver_id,d.name driver_name,e.full_name employee_name,e.employee_no,
    count(*)::integer trips,sum(o.fare)::bigint gross,sum(floor(o.fare*40/100.0))::bigint driver,
    sum(floor(o.fare*5/100.0))::bigint koperasi FROM ojek_orders o JOIN ojek_drivers d ON d.id=o.driver_id
    JOIN employees e ON e.id=d.employee_id WHERE o.status='COMPLETED' AND o.completed_at>=? AND o.completed_at<?
    GROUP BY o.driver_id,d.name,e.full_name,e.employee_no ORDER BY d.name,e.employee_no`, start, end);
  const receipts = await one(db, `SELECT coalesce(sum(fare) FILTER(WHERE paid_at>=? AND paid_at<?),0)::bigint received,
    coalesce(sum(fare) FILTER(WHERE refunded_at>=? AND refunded_at<?),0)::bigint refunded
    FROM ojek_orders WHERE paid_at IS NOT NULL`, start, end, start, end);
  const refundQueue = await all(db, `SELECT ${orderFields},o.payment_ref FROM ojek_orders o
    WHERE o.payment_status='REFUND_PENDING' ORDER BY o.paid_at,o.ticket_no LIMIT 50`);
  return {
    items: rows.slice(0, 50).map(row => ({...describe(row), ...share(row)})),
    drivers: drivers.map(row => ({...row, badan_pengelola: Number(row.gross) - Number(row.driver) - Number(row.koperasi)})),
    receipts, refund_queue: refundQueue.map(describe), has_more: rows.length > 50, page
  };
}

export async function ojekRoutes({db,user,p,method,body,url}) {
  if (p[0] !== 'ojek') return undefined;
  const section = p[1];
  const entry = Object.hasOwn(sections, section) && sections[section];
  assert(p.length === 2 && entry, 'Menu Ojek Listrik tidak ditemukan.', 404);
  const [permission, methods] = entry;
  if (section === 'dashboard') {
    assert(await can(db, user, 'ojek.operations.manage') || await can(db, user, 'ojek.finance.manage'),
      'Anda tidak memiliki akses untuk tindakan atau cakupan data ini.', 403);
  } else {
    // Izin pengemudi boleh berlingkup SELF: ia hanya bekerja dengan motor yang dipasangkan ke pegawainya.
    await requireAccess(db, user, permission, section === 'driver' ? {employee_id: user.employee_id} : {});
  }
  assert(methods.includes(method), 'Metode tidak diizinkan.', 405);
  // Setiap perubahan dimulai dari data hari ini, termasuk Pengemudi & Armada dan pengaturan,
  // walau jadwal pengosongan tengah malam terlambat.
  if (method === 'POST') await resetStaleDay(db, user);
  if (section === 'dashboard') return dashboard(db, user);
  if (section === 'driver') return method === 'GET' ? driverView(db, user) : driverAct(db, user, body);
  if (section === 'operations') return method === 'GET' ? operations(db, url) : operate(db, user, body);
  if (section === 'history') return history(db, url);
  if (section === 'fleet') return fleet(db, user, method, body);
  if (section === 'settings') return settings(db, user, method, body);
  return finance(db, user, method, body, url);
}
