import {Buffer} from 'node:buffer';
import {randomInt, randomUUID} from 'node:crypto';
import {requireAccess} from './auth.mjs';
import {all, assert, audit, date, enumValue, get, insert, integer, now, one, text, today, update} from './db.mjs';
import {bookingStops, displayOrderStatus, stopCapacity, ticketNumber} from './ojek-booking.mjs';

const permissions = {
  operations: 'ojek.operations.manage',
  history: 'ojek.operations.manage',
  fleet: 'ojek.settings.manage',
  settings: 'ojek.settings.manage',
  finance: 'ojek.finance.manage'
};
const orderFields = `o.id,o.ticket_no,o.status,o.payment_status,o.fare,o.from_stop_id,o.to_stop_id,o.from_name,o.to_name,
  o.driver_name,o.unit_code,o.created_at,o.expires_at,o.paid_at,o.departed_at,o.completed_at,o.cancellation_reason,o.row_version`;
const driverFields = 'd.id,d.name,d.unit_id,d.is_active,d.stop_id,d.state,d.queued_at,d.row_version,u.code unit_code';
const driverLookup = `SELECT ${driverFields},u.is_active unit_active
  FROM ojek_drivers d JOIN ojek_units u ON u.id=d.unit_id`;
const moveLookup = `SELECT m.*, d.name driver_name, f.name from_name,t.name to_name
  FROM ojek_moves m JOIN ojek_drivers d ON d.id=m.driver_id
  JOIN ojek_stops f ON f.id=m.from_stop_id JOIN ojek_stops t ON t.id=m.to_stop_id`;
const readyAt = (db, stop) => all(db, `${driverLookup} WHERE d.stop_id=? AND d.state='READY'
  AND d.is_active=1 AND u.is_active=1 ORDER BY d.queued_at,d.id`, stop);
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

async function setDriverState(db, driver, state, stop) {
  return one(db, `UPDATE ojek_drivers SET state=?,stop_id=?,
    queued_at=CASE WHEN ?='READY' THEN clock_timestamp() ELSE NULL END,
    updated_at=clock_timestamp(),row_version=row_version+1
    WHERE id=? RETURNING id,row_version`, state, stop, state, driver.id);
}

async function operations(db, url) {
  const pickups = new Map((await bookingStops(db)).map(stop => [stop.id, stop]));
  const stops = await all(db, `SELECT s.id,s.name,s.is_pickup,
    (SELECT count(*)::integer FROM ojek_drivers d WHERE d.stop_id=s.id AND d.state='READY') ready,
    (SELECT count(*)::integer FROM ojek_orders o WHERE o.from_stop_id=s.id AND o.status='WAITING') waiting,
    (SELECT count(*)::integer FROM ojek_orders o WHERE o.to_stop_id=s.id AND o.status='IN_TRIP') +
    (SELECT count(*)::integer FROM ojek_moves m WHERE m.to_stop_id=s.id AND m.arrived_at IS NULL) arriving
    FROM ojek_stops s ORDER BY s.is_pickup DESC,s.id`);
  const stop = url.searchParams.get('stop') || stops[0]?.id;
  assert(stops.some(row => row.id === stop), 'Halte tidak ditemukan.', 404);
  const orders = await all(db, `SELECT ${orderFields} FROM ojek_orders o WHERE
    (o.status IN ('WAITING','PENDING_PAYMENT') AND o.from_stop_id=? AND
      (o.status='WAITING' OR o.expires_at>now()))
    OR (o.status='IN_TRIP' AND (o.from_stop_id=? OR o.to_stop_id=?))
    ORDER BY o.paid_at NULLS LAST,o.ticket_no`, stop, stop, stop);
  return {
    stop,
    stops: stops.map(row => ({...row, booking_status: pickups.has(row.id) ? stopCapacity(pickups.get(row.id)) : null})),
    queue: await readyAt(db, stop),
    parked: await all(db, `${driverLookup} WHERE d.stop_id=? AND d.state IN ('BREAK','CHARGING','SERVICE') ORDER BY d.name`, stop),
    moves: await all(db, `${moveLookup} WHERE m.arrived_at IS NULL AND m.cancelled_at IS NULL
      AND (m.from_stop_id=? OR m.to_stop_id=?) ORDER BY m.created_at`, stop, stop),
    orders: orders.map(describe)
  };
}

async function driverAction(db, user, action, body) {
  if (action === 'check-in') {
    const stop = await get(db, 'ojek_stops', body.stop_id);
    assert(stop.is_pickup, 'Halte ini khusus titik turun.', 409);
    const badge = text(body.badge_code, 'Kode pengemudi', 40).toUpperCase();
    const driver = await one(db, `${driverLookup} WHERE d.badge_code=? AND d.is_active=1 AND u.is_active=1`, badge);
    assert(driver, 'Pengemudi aktif dan motor pasangannya tidak ditemukan.', 404);
    if (driver.state === 'READY' && driver.stop_id === stop.id) return {ok: true};
    assert(driver.state === 'OFF_DUTY' || (driver.stop_id === stop.id && driver.state === 'BREAK'),
      'Selesaikan perjalanan, perpindahan, atau status motor sebelum check-in.', 409);
    await setDriverState(db, driver, 'READY', stop.id);
    await record(db, user, 'CHECK_IN', 'drivers', driver.id, {stop: stop.id});
    return {ok: true};
  }

  const driver = await one(db, `${driverLookup} WHERE d.id=? AND d.is_active=1 AND u.is_active=1`, body.driver_id);
  assert(driver, 'Pengemudi aktif tidak ditemukan.', 404);
  revision(driver, body);
  assert(driver.stop_id === body.stop_id, 'Pengemudi berada di halte lain.', 409);
  assert(['READY','BREAK','CHARGING','SERVICE'].includes(driver.state), 'Selesaikan perjalanan atau perpindahan terlebih dahulu.', 409);
  const reason = text(body.reason, 'Alasan', 300);
  if (action === 'driver-state') {
    const status = enumValue(body.state, ['OFF_DUTY','BREAK','CHARGING','SERVICE','READY']);
    if (status === 'READY') {
      assert(driver.state !== 'READY' && (await get(db, 'ojek_stops', driver.stop_id)).is_pickup,
        'Antrean hanya tersedia di halte keberangkatan.', 409);
    }
    await setDriverState(db, driver, status, status === 'OFF_DUTY' ? null : driver.stop_id);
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
  await setDriverState(db, driver, 'RELOCATING', driver.stop_id);
  await record(db, user, 'RELOCATE', 'moves', move.id, {from: driver.stop_id, to: destination.id}, reason);
  return {ok: true};
}

async function arrived(db, user, table, id, driver, destinationId, requeue) {
  const driverRow = await get(db, 'ojek_drivers', driver);
  assert(driverRow.state === (table === 'moves' ? 'RELOCATING' : 'IN_TRIP'), 'Status motor sudah berubah.', 409);
  const destination = await get(db, 'ojek_stops', destinationId);
  assert(requeue !== true || destination.is_pickup, 'Halte ini khusus titik turun.', 409);
  const state = requeue === true ? 'READY' : 'BREAK';
  await setDriverState(db, driverRow, state, destinationId);
  await record(db, user, 'ARRIVE', table, id, {stop: destinationId, driver_state: state});
}

async function orderAction(db, user, action, body) {
  const order = await get(db, 'ojek_orders', body.order_id);
  revision(order, body);
  const stop = action === 'arrive' ? order.to_stop_id : order.from_stop_id;
  assert(body.stop_id === stop, 'Pilih halte yang sesuai dengan tiket.', 409);

  if (action === 'confirm-qr') {
    const paid = integer(body.paid_amount, 'Nominal diterima', 100, 1000000);
    const paymentRef = reference(body.reference);
    assert(paid === order.fare, 'Nominal QRIS berbeda dari tarif pesanan.');
    assert(order.payment_status === 'UNPAID', 'Pembayaran sudah tercatat.', 409);
    assert(!await one(db, 'SELECT id FROM ojek_orders WHERE payment_ref=?', paymentRef), 'Referensi QRIS ini sudah dipakai.', 409);
    const late = displayOrderStatus(order) === 'EXPIRED' || order.status === 'CANCELLED';
    const status = late ? 'CANCELLED' : 'WAITING';
    await one(db, `UPDATE ojek_orders SET status=?,payment_status=?,payment_ref=?,paid_at=?,
      boarding_code=?,cancellation_reason=?,row_version=row_version+1,updated_at=clock_timestamp() WHERE id=? RETURNING id`,
    status, late ? 'REFUND_PENDING' : 'PAID', paymentRef, now(), late ? null : String(randomInt(100000, 1000000)),
    late ? order.cancellation_reason || 'Pembayaran diterima setelah tiket kedaluwarsa.' : null, order.id);
    await record(db, user, late ? 'LATE_PAYMENT' : 'CONFIRM_QRIS', 'orders', order.id, {fare: paid});
    return {ok: true, refund_pending: late};
  }

  if (action === 'cancel') {
    assert(['PENDING_PAYMENT','WAITING'].includes(order.status), 'Tiket ini sudah berangkat atau ditutup.', 409);
    const reason = text(body.reason, 'Alasan pembatalan', 300);
    await update(db, 'ojek_orders', order.id, order.row_version, {
      status: 'CANCELLED', boarding_code: null,
      payment_status: order.payment_status === 'PAID' ? 'REFUND_PENDING' : 'UNPAID', cancellation_reason: reason
    });
    await record(db, user, 'CANCEL', 'orders', order.id, {}, reason);
    return {ok: true};
  }

  if (action === 'depart') {
    assert(order.status === 'WAITING' && order.payment_status === 'PAID', 'Tiket belum siap berangkat.', 409);
    // Kode naik hanya tersimpan di perangkat tamu. Bila tamu tidak dapat menunjukkannya,
    // petugas tetap dapat memberangkatkan dengan alasan yang tercatat di audit.
    const withoutCode = body.boarding_code === undefined || body.boarding_code === null || body.boarding_code === '';
    const override = withoutCode ? text(body.reason, 'Alasan berangkat tanpa kode naik', 300) : '';
    assert(withoutCode || body.boarding_code === order.boarding_code, 'Kode naik tidak sesuai.');
    const head = await one(db, "SELECT id FROM ojek_orders WHERE from_stop_id=? AND status='WAITING' ORDER BY paid_at,ticket_no LIMIT 1", stop);
    assert(head?.id === order.id, 'Layani tiket lunas yang berada paling depan dahulu.', 409);
    const [driver] = await readyAt(db, stop);
    assert(driver && driver.id === body.driver_id, 'Giliran pengemudi berubah atau motor siap belum tersedia. Muat ulang antrean.', 409);
    await update(db, 'ojek_orders', order.id, order.row_version, {
      status: 'IN_TRIP', driver_id: driver.id, driver_name: driver.name, unit_id: driver.unit_id,
      unit_code: driver.unit_code, departed_at: now()
    });
    await setDriverState(db, driver, 'IN_TRIP', stop);
    await record(db, user, withoutCode ? 'DEPART_WITHOUT_CODE' : 'DEPART', 'orders', order.id,
      {driver: driver.id, unit: driver.unit_id, stop}, override);
    return {ok: true};
  }

  assert(order.status === 'IN_TRIP', 'Perjalanan sudah selesai atau belum berangkat.', 409);
  await update(db, 'ojek_orders', order.id, order.row_version, {status: 'COMPLETED', completed_at: now()});
  await arrived(db, user, 'orders', order.id, order.driver_id, stop, body.requeue);
  return {ok: true};
}

async function operate(db, user, body) {
  const action = enumValue(body.action, [
    'check-in','driver-state','relocate','arrive-move','cancel-move','confirm-qr','cancel','depart','arrive'
  ], 'Tindakan');
  if (['check-in','driver-state','relocate'].includes(action)) return driverAction(db, user, action, body);
  if (action === 'arrive-move' || action === 'cancel-move') {
    const move = await get(db, 'ojek_moves', body.move_id);
    revision(move, body);
    assert(!move.arrived_at && !move.cancelled_at, 'Perpindahan ini sudah selesai atau sudah dibatalkan.', 409);
    if (action === 'cancel-move') {
      // Motor yang mogok atau batal berpindah kembali tercatat di halte asal.
      // Dapat dicatat dari halte asal maupun halte tujuan.
      assert([move.from_stop_id, move.to_stop_id].includes(body.stop_id), 'Pilih halte asal atau halte tujuan perpindahan.', 409);
      const reason = text(body.reason, 'Alasan pembatalan', 300);
      const driver = await get(db, 'ojek_drivers', move.driver_id);
      assert(driver.state === 'RELOCATING', 'Status motor sudah berubah.', 409);
      await update(db, 'ojek_moves', move.id, move.row_version, {cancelled_at: now()});
      await setDriverState(db, driver, 'BREAK', move.from_stop_id);
      await record(db, user, 'CANCEL_MOVE', 'moves', move.id, {from: move.from_stop_id, to: move.to_stop_id}, reason);
      return {ok: true};
    }
    assert(move.to_stop_id === body.stop_id, 'Perpindahan ini menuju halte lain.', 409);
    await update(db, 'ojek_moves', move.id, move.row_version, {arrived_at: now()});
    await arrived(db, user, 'moves', move.id, move.driver_id, move.to_stop_id, body.requeue);
    return {ok: true};
  }
  return orderAction(db, user, action, body);
}

async function fleet(db, user, method, body) {
  if (method === 'GET') {
    return {
      units: await all(db, 'SELECT id,code,is_active,row_version FROM ojek_units ORDER BY code'),
      drivers: await all(db, `SELECT ${driverFields},d.badge_code,s.name stop_name
        FROM ojek_drivers d JOIN ojek_units u ON u.id=d.unit_id LEFT JOIN ojek_stops s ON s.id=d.stop_id ORDER BY d.name`)
    };
  }
  const kind = enumValue(body.kind, ['driver','unit'], 'Jenis data');
  const isActive = flag(body.is_active, 'Status aktif');
  if (kind === 'unit') {
    const code = text(body.code, 'Kode motor', 40).toUpperCase();
    const unit = body.id ? await get(db, 'ojek_units', body.id) : null;
    if (unit && !isActive) {
      assert(!await one(db, 'SELECT id FROM ojek_drivers WHERE unit_id=? AND is_active=1', unit.id),
        'Nonaktifkan atau ganti penugasan pengemudi motor ini dahulu.', 409);
    }
    const values = {code, is_active: isActive};
    const saved = unit ? await update(db, 'ojek_units', unit.id, body.row_version, values) : await insert(db, 'ojek_units', values);
    await record(db, user, unit ? 'UPDATE' : 'CREATE', 'units', saved.id);
    return {ok: true};
  }
  const unit = await get(db, 'ojek_units', body.unit_id);
  assert(unit.is_active || !isActive, 'Motor pasangan harus aktif.', 409);
  const driver = body.id ? await get(db, 'ojek_drivers', body.id) : null;
  if (driver && (!isActive || driver.unit_id !== unit.id)) {
    assert(driver.state === 'OFF_DUTY', 'Akhiri giliran pengemudi sebelum mengubah penugasan.', 409);
  }
  const values = {name: text(body.name, 'Nama pengemudi', 100), unit_id: unit.id, is_active: isActive};
  const saved = driver ? await update(db, 'ojek_drivers', driver.id, body.row_version, values)
    : await insert(db, 'ojek_drivers', {...values, badge_code: 'OJ-' + randomUUID().slice(0, 12).toUpperCase()});
  await record(db, user, driver ? 'UPDATE' : 'CREATE', 'drivers', saved.id, {unit: unit.id});
  return {ok: true};
}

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
    return {
      stops: await all(db, `SELECT id,name,directions,is_pickup,booking_open,waiting_limit,merchant_name,row_version,
        to_char(opens_at,'HH24:MI') opens_at,to_char(closes_at,'HH24:MI') closes_at,
        qris_image IS NOT NULL configured FROM ojek_stops ORDER BY is_pickup DESC,id`),
      routes: await all(db, `SELECT r.*,f.name from_name,t.name to_name FROM ojek_routes r
        JOIN ojek_stops f ON f.id=r.from_stop_id JOIN ojek_stops t ON t.id=r.to_stop_id ORDER BY r.from_stop_id,r.fare,t.name`)
    };
  }
  const kind = enumValue(body.kind, ['stop','route'], 'Jenis pengaturan');
  const reason = text(body.reason, 'Alasan perubahan', 300);
  if (kind === 'route') {
    const row = await get(db, 'ojek_routes', body.id);
    const values = {
      fare: integer(body.fare, 'Tarif', 100, 1000000),
      is_active: flag(body.is_active, 'Status rute'),
      instructions: typeof body.instructions === 'string' && body.instructions.length <= 300 ? body.instructions.trim() : ''
    };
    await update(db, 'ojek_routes', row.id, body.row_version, values);
    await record(db, user, 'UPDATE', 'routes', row.id, {fare: values.fare, active: values.is_active}, reason);
    return {ok: true};
  }
  const row = await get(db, 'ojek_stops', body.id);
  assert(row.is_pickup, 'Pengaturan layanan hanya tersedia untuk halte keberangkatan.', 409);
  const opens = clockField(body.opens_at, 'Jam buka'), closes = clockField(body.closes_at, 'Jam tutup');
  assert(opens < closes, 'Jam tutup harus setelah jam buka.');
  const isOpen = flag(body.booking_open, 'Status pemesanan');
  const image = body.qris_image ? qrisImage(body.qris_image) : row.qris_image;
  const merchant = body.merchant_name ? text(body.merchant_name, 'Nama merchant', 100) : null;
  assert(!isOpen || (image && merchant), 'Unggah QRIS resmi dan isi nama merchant sebelum membuka pemesanan.');
  if (image !== row.qris_image || merchant !== row.merchant_name) {
    assert(!await one(db, "SELECT id FROM ojek_orders WHERE from_stop_id=? AND status='PENDING_PAYMENT' AND expires_at>now() LIMIT 1", row.id),
      'Tunggu tiket yang sedang dibayar selesai atau kedaluwarsa sebelum mengubah QRIS.', 409);
  }
  await update(db, 'ojek_stops', row.id, body.row_version, {
    directions: text(body.directions, 'Petunjuk halte', 300), booking_open: isOpen, opens_at: opens, closes_at: closes,
    waiting_limit: integer(body.waiting_limit, 'Kapasitas antrean', 1, 100), merchant_name: merchant, qris_image: image
  });
  await record(db, user, 'UPDATE', 'stops', row.id, {booking_open: isOpen}, reason);
  return {ok: true};
}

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

function splitFare(fare) {
  const koperasi = Math.floor(fare * 5 / 100), driver = Math.floor(fare * 40 / 100);
  return {badan_pengelola: fare - koperasi - driver, koperasi, driver};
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
    const completed = new Date(row.completed_at).getTime();
    return row.status === 'COMPLETED' && completed >= Date.parse(start) && completed < Date.parse(end)
      ? splitFare(row.fare) : {badan_pengelola: 0, koperasi: 0, driver: 0};
  };
  if (exportFile) {
    assert(rows.length <= 10000, 'Persempit periode ekspor agar memuat maksimal 10.000 transaksi.');
    const financeDate = value => value ? new Date(new Date(value).getTime() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '';
    const labels = {PAID: 'Lunas', REFUND_PENDING: 'Menunggu pengembalian', REFUNDED: 'Dikembalikan'};
    const data = [['Tiket','Asal','Tujuan','Tarif','Referensi QRIS','Dibayar (WITA)','Selesai (WITA)','Status pembayaran',
      'Referensi pengembalian','Dikembalikan (WITA)','Pengemudi','Motor','Badan Pengelola','Koperasi','Mitra pengemudi']];
    for (const row of rows) {
      const portions = share(row);
      data.push([ticketNumber(row.ticket_no), row.from_name, row.to_name, row.fare, row.payment_ref, financeDate(row.paid_at),
        financeDate(row.completed_at), labels[row.payment_status], row.refund_ref, financeDate(row.refunded_at), row.driver_name,
        row.unit_code, portions.badan_pengelola, portions.koperasi, portions.driver]);
    }
    const cell = value => '"' + String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""') + '"';
    return {filename: 'rekap-ojek-listrik.csv', csv: data.map(row => row.map(cell).join(',')).join('\r\n')};
  }
  const drivers = await all(db, `SELECT driver_id,max(driver_name) driver_name,count(*)::integer trips,
    sum(fare)::bigint gross,sum(floor(fare*40/100.0))::bigint driver,sum(floor(fare*5/100.0))::bigint koperasi
    FROM ojek_orders WHERE status='COMPLETED' AND completed_at>=? AND completed_at<? GROUP BY driver_id ORDER BY driver_name`, start, end);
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
  const permission = Object.hasOwn(permissions, section) && permissions[section];
  assert(p.length === 2 && permission, 'Menu Ojek Listrik tidak ditemukan.', 404);
  await requireAccess(db, user, permission);
  assert(method === 'GET' || (method === 'POST' && section !== 'history'), 'Metode tidak diizinkan.', 405);
  if (section === 'operations') return method === 'GET' ? operations(db, url) : operate(db, user, body);
  if (section === 'history') return history(db, url);
  if (section === 'fleet') return fleet(db, user, method, body);
  if (section === 'settings') return settings(db, user, method, body);
  return finance(db, user, method, body, url);
}
