const panel = document.querySelector('#booking-panel');
const network = document.querySelector('#network-message');
const storageKey = 'besakih-ojek-ticket';
// Tiket bertahan walau tab ditutup atau HP mati, karena kode naik hanya ada di
// perangkat tamu. Tiket lama dilupakan setelah 12 jam.
const ticketMaxAge = 12 * 3600000;
const closed = {
  CLOSED: 'Pemesanan di halte ini sedang ditutup.',
  OUTSIDE_HOURS: 'Pemesanan tersedia selama jam operasional halte.',
  FULL: 'Antrean penuh. Periksa ketersediaan beberapa saat lagi.'
};
const statusLabels = {
  PENDING_PAYMENT: 'Menunggu pembayaran', WAITING: 'Menunggu giliran', IN_TRIP: 'Perjalanan berlangsung',
  COMPLETED: 'Perjalanan selesai', CANCELLED: 'Pesanan dibatalkan', EXPIRED: 'Waktu pembayaran habis'
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
const money = value => 'Rp' + new Intl.NumberFormat('id-ID').format(value);
const time = value => new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit'
}).format(new Date(value));
const selectedStop = new URLSearchParams(location.search).get('halte');

let attempt = null, order = null, timer, busy = false;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
  if (saved?.token && Date.now() - Number(saved.at || 0) < ticketMaxAge &&
      (!selectedStop || selectedStop === saved.stop_id)) attempt = saved;
} catch { /* The page still works when storage is blocked. */ }

function save(value) {
  attempt = value && {...value, at: Number(value.at) || Date.now()};
  try {
    if (attempt) localStorage.setItem(storageKey, JSON.stringify(attempt));
    else localStorage.removeItem(storageKey);
  } catch { /* Keep the ticket in memory. */ }
}

function message(value = '') {
  network.textContent = value;
  network.hidden = !value;
}

async function request(action, body) {
  const response = await fetch('/api/ojek-booking/' + action, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, credentials: 'omit',
    body: JSON.stringify(body), signal: AbortSignal.timeout(22000)
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Layanan sementara tidak tersedia.'), {status: response.status});
  return data;
}

function schedule() {
  clearTimeout(timer);
  if (attempt && order && ['PENDING_PAYMENT','WAITING','IN_TRIP','EXPIRED'].includes(order.status) &&
      !document.hidden) timer = setTimeout(() => readStatus(), order.status === 'EXPIRED' ? 30000 : 10000);
}

function renderTicket() {
  const o = order;
  const expired = o.status === 'EXPIRED';
  const terminal = ['COMPLETED','CANCELLED','EXPIRED'].includes(o.status);
  const qr = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(o.qris_image || '') ? o.qris_image : '';
  const paying = o.status === 'PENDING_PAYMENT' && qr
    ? `<section class="payment"><h2>Bayar dengan QRIS</h2><p>${escape(o.merchant_name)} · ${money(o.fare)}</p>
      <img alt="QRIS ${escape(o.merchant_name)}" src="${qr}">
      <a class="download" download="QRIS-Besakih.${qr.startsWith('data:image/png') ? 'png' : 'jpg'}" href="${qr}">Unduh gambar QRIS</a>
      <p>Bayar sebelum ${time(o.expires_at)} WITA. Tunjukkan nomor tiket dan bukti pembayaran kepada petugas halte.</p></section>` : '';
  const boarding = o.status === 'WAITING' ? `<div class="ticket"><span>Kode naik · Antrean ${o.position}</span>
    <strong>${escape(o.boarding_code)}</strong><p>Tunjukkan kode ini ketika giliranmu tiba.</p></div>` : '';
  const refund = o.payment_status === 'REFUND_PENDING' ? '<p class="notice">Pengembalian dana sedang ditangani. Hubungi petugas dengan nomor tiket ini.</p>'
    : o.payment_status === 'REFUNDED' ? '<p>Dana sudah dikembalikan.</p>' : '';
  panel.innerHTML = `<div class="summary"><div><h2>${escape(statusLabels[o.status])}</h2><p class="muted">${escape(o.from_name)} → ${escape(o.to_name)}</p></div><span class="price">${money(o.fare)}</span></div>
    <div class="ticket"><span>Nomor tiket</span><strong>${escape(o.ticket)}</strong></div>
    ${paying}${boarding}${refund}
    ${expired ? '<p class="notice">Jika sudah membayar, tunjukkan bukti QRIS ke petugas sebelum membuat pesanan baru.</p>' : ''}
    ${terminal ? '<button type="button" class="secondary" data-action="new">Pesan lagi</button>' + (o.payment_status === 'REFUND_PENDING' ? '<button type="button" class="secondary" data-action="status">Perbarui pengembalian</button>' : '') : '<button type="button" class="secondary" data-action="status">Perbarui status</button>'}`;
}

function applyOrder(next) {
  if (next.status === 'PENDING_PAYMENT' && !next.qris_image && order?.qris_image) {
    next = {...next, qris_image: order.qris_image, merchant_name: order.merchant_name};
  }
  const changed = JSON.stringify(next) !== JSON.stringify(order);
  order = next;
  if (changed) renderTicket();
  schedule();
}

async function readStatus() {
  if (!attempt || busy) return;
  busy = true;
  try {
    const next = await request('status', {token: attempt.token, include_payment: !order?.qris_image});
    message();
    applyOrder(next);
  } catch (error) {
    message(error.message);
    if (!order) {
      panel.innerHTML = `<h2>Periksa pesanan</h2><button type="button" data-action="retry">Coba lagi</button>
        <button type="button" class="secondary" data-action="new">Kembali ke pemesanan</button>`;
    }
    schedule();
  } finally { busy = false; }
}

async function loadStops() {
  if (busy) return;
  busy = true;
  message();
  try {
    const data = await request('context', {stop_id: selectedStop});
    const stop = data.stops.find(item => item.id === selectedStop);
    if (!stop) {
      panel.innerHTML = `<h2>Pilih halte keberangkatan</h2><form id="stop-form">
        <label>Halte<select name="stop" required><option value="">Pilih halte</option>
        ${data.stops.map(item => `<option value="${escape(item.id)}">${escape(item.name)}</option>`).join('')}</select></label>
        <button type="submit">Lihat tujuan</button></form>`;
      return;
    }
    const heading = `<div><h2>${escape(stop.name)}</h2><p class="muted">${escape(stop.directions)}</p>
      <p class="muted">${escape(stop.opens_at)}–${escape(stop.closes_at)} WITA</p></div>`;
    if (stop.status !== 'OPEN' || !data.routes.length) {
      panel.innerHTML = heading + `<p class="notice">${escape(closed[stop.status] || 'Belum ada tujuan yang tersedia.')}</p>
        <button type="button" class="secondary" data-action="availability">Periksa ketersediaan</button>`;
      return;
    }
    panel.innerHTML = heading + `<form id="booking-form">
      <label>Tujuan<select name="route" required><option value="">Pilih tujuan</option>
      ${data.routes.map(route => `<option value="${escape(route.id)}">${escape(route.destination)} · ${money(route.fare)}</option>`).join('')}</select></label>
      <p class="muted" data-route-info hidden></p><button type="submit">Lanjut ke pembayaran</button></form>`;
    const select = panel.querySelector('[name=route]');
    select.addEventListener('change', () => {
      const info = panel.querySelector('[data-route-info]');
      info.textContent = data.routes.find(route => route.id === select.value)?.instructions || '';
      info.hidden = !info.textContent;
    });
  } catch (error) {
    message(error.message);
    panel.innerHTML = '<button type="button" data-action="availability">Muat ulang layanan</button>';
  } finally { busy = false; }
}

async function book(payload) {
  if (busy) return;
  busy = true;
  message();
  save(payload);
  const button = panel.querySelector('button[type=submit], [data-action=retry]');
  if (button) button.disabled = true;
  try {
    applyOrder(await request('book', {token: payload.token, stop_id: payload.stop_id, route_id: payload.route_id}));
  } catch (error) {
    message(error.message);
    if (error.status === 409 || error.status === 404 || error.status === 422) {
      save(null);
      panel.innerHTML = '<button type="button" data-action="availability">Periksa ketersediaan</button>';
    } else {
      panel.innerHTML = '<h2>Periksa pesanan</h2><button type="button" data-action="retry">Coba lagi</button>';
    }
  } finally { busy = false; }
}

panel.addEventListener('submit', event => {
  event.preventDefault();
  const values = new FormData(event.target);
  if (event.target.id === 'stop-form') {
    location.search = new URLSearchParams({halte: values.get('stop')});
  } else if (event.target.id === 'booking-form') {
    book({token: crypto.randomUUID(), stop_id: selectedStop, route_id: values.get('route')});
  }
});

panel.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (busy) return;
  if (action === 'new') {
    clearTimeout(timer);
    save(null);
    order = null;
    loadStops();
  }
  if (action === 'status') readStatus();
  if (action === 'availability') loadStops();
  if (action === 'retry' && attempt) book(attempt);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer);
  else if (attempt && order && !['COMPLETED','CANCELLED'].includes(order.status)) readStatus();
});

if (attempt) readStatus();
else loadStops();
