import {createHash} from 'node:crypto';
import {all, assert, insert, one, run} from './db.mjs';

const operationLimits = {context: 360, book: 30, status: 600};
// Satu perangkat hanya boleh menahan sedikit tiket yang belum dibayar, supaya
// antrean halte tidak bisa dipenuhi dari satu alamat.
const openTicketLimit = 2;
const hash = value => createHash('sha256').update(value).digest('hex');
const addressHash = ip => {
  assert(typeof ip === 'string' && /^[a-f0-9:.]{1,45}$/i.test(ip), 'Alamat pengiriman tidak valid.', 400);
  return hash(ip);
};

export function isOjekBookingOperation(operation) {
  return Object.hasOwn(operationLimits, operation);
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

export function displayOrderStatus(order, time = Date.now()) {
  return order.status === 'PENDING_PAYMENT' && new Date(order.expires_at).getTime() <= time
    ? 'EXPIRED' : order.status;
}

export function stopCapacity(stop) {
  if (!stop.configured || !stop.booking_open) return 'CLOSED';
  if (!stop.within_hours) return 'OUTSIDE_HOURS';
  if (stop.pending_count >= stop.waiting_limit) return 'FULL';
  return 'OPEN';
}

export function bookingStops(db) {
  return all(db, `SELECT s.id,s.name,s.directions,s.booking_open,s.waiting_limit,
    to_char(s.opens_at,'HH24:MI') opens_at,to_char(s.closes_at,'HH24:MI') closes_at,
    s.qris_image IS NOT NULL configured,
    (timezone('Asia/Makassar',now())::time >= s.opens_at AND timezone('Asia/Makassar',now())::time < s.closes_at) within_hours,
    (SELECT count(*)::integer FROM ojek_orders o WHERE o.from_stop_id=s.id AND
      (o.status='WAITING' OR (o.status='PENDING_PAYMENT' AND o.expires_at>now()))) pending_count
    FROM ojek_stops s WHERE s.is_pickup=1 ORDER BY s.id`);
}

async function publicOrder(db, order, includePayment = true) {
  const status = displayOrderStatus(order);
  const result = {
    ticket: ticketNumber(order.ticket_no), status, payment_status: order.payment_status,
    from_name: order.from_name, to_name: order.to_name, fare: order.fare,
    expires_at: order.expires_at
  };
  if (status === 'PENDING_PAYMENT' && includePayment) {
    const stop = await one(db, 'SELECT merchant_name,qris_image FROM ojek_stops WHERE id=?', order.from_stop_id);
    return {...result, ...stop};
  }
  if (status === 'WAITING') {
    const position = await one(db, `SELECT count(*)::integer + 1 position FROM ojek_orders
      WHERE from_stop_id=? AND status='WAITING' AND (paid_at,ticket_no) < (SELECT paid_at,ticket_no FROM ojek_orders WHERE id=?)`,
    order.from_stop_id, order.id);
    return {...result, boarding_code: order.boarding_code, position: position.position};
  }
  return result;
}

function bookingKey(value) {
  assert(typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
    'Identitas pesanan tidak valid.', 400);
  return hash(value.toLowerCase());
}

export async function publicOjekBooking(db, operation, body, ip) {
  if (operation === 'context') {
    const stops = (await bookingStops(db)).map(stop => ({
      id: stop.id, name: stop.name, directions: stop.directions, status: stopCapacity(stop),
      opens_at: stop.opens_at, closes_at: stop.closes_at
    }));
    const stop = stops.find(entry => entry.id === body.stop_id);
    const routes = stop ? await all(db, `SELECT r.id,r.fare,r.instructions,d.name destination
      FROM ojek_routes r JOIN ojek_stops d ON d.id=r.to_stop_id
      WHERE r.from_stop_id=? AND r.is_active=1 ORDER BY r.fare,d.name`, stop.id) : [];
    return {stops, routes};
  }

  const key = bookingKey(body.token);
  const existing = await one(db, 'SELECT * FROM ojek_orders WHERE token_hash=?', key);
  if (operation === 'status') {
    assert(existing, 'Pesanan belum ditemukan.', 404);
    return publicOrder(db, existing, body.include_payment !== false);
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
  const route = await one(db, `SELECT r.id,r.fare,r.to_stop_id,d.name to_name FROM ojek_routes r
    JOIN ojek_stops d ON d.id=r.to_stop_id WHERE r.id=? AND r.from_stop_id=? AND r.is_active=1`, body.route_id, stop.id);
  assert(route, 'Rute sudah tidak tersedia untuk halte ini.', 409);
  const open = await one(db, `SELECT count(*)::integer total FROM ojek_orders
    WHERE booking_ip_hash=? AND status='PENDING_PAYMENT' AND expires_at>now()`, fingerprint);
  assert(open.total < openTicketLimit,
    'Masih ada pesanan yang menunggu pembayaran dari perangkat ini. Selesaikan pembayarannya atau tunggu sampai kedaluwarsa.', 429);
  const order = await insert(db, 'ojek_orders', {
    token_hash: key, booking_ip_hash: fingerprint,
    route_id: route.id, from_stop_id: stop.id, to_stop_id: route.to_stop_id,
    from_name: stop.name, to_name: route.to_name, fare: route.fare,
    expires_at: new Date(Date.now() + 15 * 60000).toISOString()
  });
  return publicOrder(db, order);
}
