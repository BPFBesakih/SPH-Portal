import {encodeQR} from '/app/vendor/qr.js';

const panel = document.querySelector('#booking-panel');
const network = document.querySelector('#network-message');
const languageButton = document.querySelector('#language');
const storageKey = 'besakih-ojek-ticket';
const languageKey = 'besakih-ojek-language';
// Tiket bertahan walau tab ditutup atau HP mati, karena QR naik hanya ada di
// perangkat tamu. Tiket lama dilupakan setelah 12 jam.
const ticketMaxAge = 12 * 3600000;

const words = {
  id: {
    org: 'Badan Pengelola Besakih', title: 'Ojek Listrik Besakih', tagline: 'Beli tiket, temui pengemudi Anda, lalu berangkat.',
    help: 'Perlu bantuan? Hubungi petugas di halte.', loading: 'Memuat layanan…', other: 'EN', otherLabel: 'Switch to English',
    closed: {CLOSED: 'Pemesanan di halte ini sedang ditutup.', OUTSIDE_HOURS: 'Pemesanan tersedia selama jam operasional halte.',
      FULL: 'Antrean penuh. Periksa ketersediaan beberapa saat lagi.'},
    states: {PENDING_PAYMENT: 'Menunggu pembayaran', WAITING: 'Tiket lunas', IN_TRIP: 'Perjalanan berlangsung',
      COMPLETED: 'Perjalanan selesai', CANCELLED: 'Pesanan dibatalkan', EXPIRED: 'Waktu pembayaran habis'},
    pickStop: 'Pilih halte keberangkatan', stop: 'Halte', choose: 'Pilih halte', seeRoutes: 'Lihat rute',
    noRoute: 'Belum ada rute yang tersedia.', check: 'Periksa ketersediaan', reload: 'Muat ulang layanan',
    perPerson: 'per penumpang', minutes: n => `±${n} menit`, hours: (a, b) => `${a}–${b} WITA`,
    pickup: 'Titik jemput', dropoff: 'Titik turun', trip: 'Detail perjalanan', ready: n => `Motor siap: ${n}`,
    noneReady: 'Belum ada motor yang antre. Tiket Anda akan menunggu pengemudi berikutnya.',
    rules: ['Satu tiket untuk satu penumpang dan satu motor.', 'Bayar dalam 15 menit setelah tiket dibuat.',
      'Setelah lunas, nama pengemudi dan nomor pelat motor muncul di halaman ini.', 'Tunjukkan QR tiket kepada pengemudi saat naik.'],
    buy: fare => 'Beli tiket · ' + fare, ticketNo: 'Nomor tiket',
    payTitle: 'Bayar dengan QRIS', download: 'Unduh gambar QRIS',
    payBefore: time => `Bayar sebelum ${time} WITA. Tunjukkan nomor tiket dan bukti pembayaran kepada petugas halte.`,
    yourDriver: 'Pengemudi Anda', plate: 'Nomor pelat', meet: 'Temui pengemudi di titik jemput:',
    showQr: 'Tunjukkan QR ini kepada pengemudi. QR hanya berlaku untuk satu perjalanan.', code: 'Kode naik',
    waitingDriver: n => `Menunggu pengemudi · urutan ke-${n}`,
    waitingNote: 'Nama pengemudi dan nomor pelat muncul di sini begitu ada motor yang antre.',
    released: 'Pengemudi tidak menemukan Anda di titik jemput. Bila Anda sudah di sana, tekan tombol di bawah.',
    present: 'Saya sudah di titik jemput', reassign: 'Pengemudi tidak ada? Minta pengemudi lain',
    reassignAt: time => `Bila pengemudi belum datang sampai ${time} WITA, Anda dapat meminta pengemudi lain.`,
    onTrip: 'Selamat jalan. Pengemudi menyelesaikan perjalanan dengan memindai QR di halte tujuan.',
    thanks: 'Terima kasih telah memakai Ojek Listrik Besakih.',
    refundPending: 'Pengembalian dana sedang ditangani. Hubungi petugas dengan nomor tiket ini.', refunded: 'Dana sudah dikembalikan.',
    expiredNote: 'Jika sudah membayar, tunjukkan bukti QRIS ke petugas sebelum membuat pesanan baru.',
    again: 'Pesan lagi', update: 'Perbarui status', updateRefund: 'Perbarui pengembalian', retry: 'Coba lagi',
    checkOrder: 'Periksa pesanan', back: 'Kembali ke pemesanan', unavailable: 'Layanan sementara tidak tersedia.'
  },
  en: {
    org: 'Besakih Management Body', title: 'Besakih Electric Ojek', tagline: 'Buy a ticket, meet your driver, and ride.',
    help: 'Need help? Ask the officer at the stop.', loading: 'Loading service…', other: 'ID', otherLabel: 'Ganti ke Bahasa Indonesia',
    closed: {CLOSED: 'Booking at this stop is closed.', OUTSIDE_HOURS: 'Booking is available during service hours.',
      FULL: 'The queue is full. Please check again in a moment.'},
    states: {PENDING_PAYMENT: 'Awaiting payment', WAITING: 'Ticket paid', IN_TRIP: 'Ride in progress',
      COMPLETED: 'Ride completed', CANCELLED: 'Booking cancelled', EXPIRED: 'Payment time expired'},
    pickStop: 'Choose a departure stop', stop: 'Stop', choose: 'Choose a stop', seeRoutes: 'See routes',
    noRoute: 'No route is available yet.', check: 'Check availability', reload: 'Reload service',
    perPerson: 'per passenger', minutes: n => `about ${n} min`, hours: (a, b) => `${a}–${b} WITA (UTC+8)`,
    pickup: 'Pick-up point', dropoff: 'Drop-off point', trip: 'Ride details', ready: n => `Motorbikes ready: ${n}`,
    noneReady: 'No motorbike is waiting right now. Your ticket will wait for the next driver.',
    rules: ['One ticket is for one passenger on one motorbike.', 'Pay within 15 minutes of booking.',
      'Once paid, your driver’s name and plate number appear on this page.', 'Show your ticket QR to the driver when you board.'],
    buy: fare => 'Buy ticket · ' + fare, ticketNo: 'Ticket number',
    payTitle: 'Pay with QRIS', download: 'Download QRIS image',
    payBefore: time => `Pay before ${time} WITA. Show your ticket number and payment proof to the officer at the stop.`,
    yourDriver: 'Your driver', plate: 'Plate number', meet: 'Meet your driver at the pick-up point:',
    showQr: 'Show this QR to your driver. It is valid for one ride only.', code: 'Boarding code',
    waitingDriver: n => `Waiting for a driver · number ${n} in line`,
    waitingNote: 'Your driver’s name and plate number appear here as soon as a motorbike is in the queue.',
    released: 'Your driver could not find you at the pick-up point. If you are there now, tap the button below.',
    present: 'I am at the pick-up point', reassign: 'Driver not here? Ask for another driver',
    reassignAt: time => `If your driver has not arrived by ${time} WITA, you can ask for another driver.`,
    onTrip: 'Enjoy the ride. The driver completes it by scanning the QR at the destination stop.',
    thanks: 'Thank you for riding the Besakih Electric Ojek.',
    refundPending: 'Your refund is being processed. Contact the officer with this ticket number.', refunded: 'Your payment has been refunded.',
    expiredNote: 'If you already paid, show the QRIS proof to the officer before booking again.',
    again: 'Book again', update: 'Refresh status', updateRefund: 'Refresh refund', retry: 'Try again',
    checkOrder: 'Check booking', back: 'Back to booking', unavailable: 'Service is temporarily unavailable.'
  }
};
let language = 'id';
try {
  language = localStorage.getItem(languageKey) || (/^id\b/i.test(navigator.language || 'id') ? 'id' : 'en');
} catch { /* Bahasa awal tetap Indonesia. */ }
if (!words[language]) language = 'id';
const t = () => words[language];

const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
const money = value => 'Rp' + new Intl.NumberFormat('id-ID').format(value);
const time = value => new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit'
}).format(new Date(value));
const selectedStop = new URLSearchParams(location.search).get('halte');

let attempt = null, order = null, context = null, timer, busy = false, skew = 0;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
  if (saved?.token && Date.now() - Number(saved.at || 0) < ticketMaxAge &&
      (!selectedStop || selectedStop === saved.stop_id)) attempt = saved;
} catch { /* Halaman tetap berjalan bila penyimpanan diblokir. */ }

function applyLanguage() {
  document.documentElement.lang = language;
  for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = t()[element.dataset.i18n];
  languageButton.textContent = t().other;
  languageButton.setAttribute('aria-label', t().otherLabel);
  document.title = t().title;
}

function save(value) {
  attempt = value && {...value, at: Number(value.at) || Date.now()};
  try {
    if (attempt) localStorage.setItem(storageKey, JSON.stringify(attempt));
    else localStorage.removeItem(storageKey);
  } catch { /* Simpan tiket di memori saja. */ }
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
  if (!response.ok) throw Object.assign(new Error(data.error || t().unavailable), {status: response.status});
  return data;
}

function schedule() {
  clearTimeout(timer);
  if (attempt && order && ['PENDING_PAYMENT','WAITING','IN_TRIP','EXPIRED'].includes(order.status) &&
      !document.hidden) timer = setTimeout(() => readStatus(), order.status === 'EXPIRED' || order.status === 'IN_TRIP' ? 30000 : 10000);
}

const qrImage = value => encodeQR(value, 'svg', {ecc: 'medium'});

function renderTicket() {
  const o = order, w = t();
  const expired = o.status === 'EXPIRED';
  const terminal = ['COMPLETED','CANCELLED','EXPIRED'].includes(o.status);
  const qris = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(o.qris_image || '') ? o.qris_image : '';
  let body = '';
  if (o.status === 'PENDING_PAYMENT' && qris) {
    body = `<section class="payment"><h2>${w.payTitle}</h2><p>${escape(o.merchant_name)} · ${money(o.fare)}</p>
      <img alt="QRIS ${escape(o.merchant_name)}" src="${qris}">
      <a class="download" download="QRIS-Besakih.${qris.startsWith('data:image/png') ? 'png' : 'jpg'}" href="${qris}">${w.download}</a>
      <p>${w.payBefore(time(o.expires_at))}</p></section>`;
  }
  if (o.status === 'WAITING') {
    const driver = o.driver_name ? `<section class="driver"><span>${w.yourDriver}</span><strong>${escape(o.driver_name)}</strong>
        <span>${w.plate}</span><strong class="plate">${escape(o.plate_no)}</strong></section>` : '';
    const waiting = !o.driver_name && !o.released ? `<p class="notice">${w.waitingDriver(o.position)}. ${w.waitingNote}</p>` : '';
    const released = o.released ? `<p class="notice">${w.released}</p><button type="button" data-action="present">${w.present}</button>` : '';
    const reassignable = o.reassign_after && Date.now() + skew >= Date.parse(o.reassign_after);
    const reassign = o.driver_name ? (reassignable
      ? `<button type="button" class="secondary" data-action="reassign">${w.reassign}</button>`
      : `<p class="muted">${w.reassignAt(time(o.reassign_after))}</p>`) : '';
    body = `${driver}${waiting}${released}
      <p class="muted">${w.meet} ${escape(o.pickup_directions)}</p>
      <section class="boarding"><div class="qr">${qrImage(o.boarding_qr)}</div>
        <p>${w.showQr}</p><p class="code">${w.code}: <strong>${escape(o.boarding_code)}</strong></p></section>${reassign}`;
  }
  if (o.status === 'IN_TRIP') {
    body = `<section class="driver"><span>${w.yourDriver}</span><strong>${escape(o.driver_name)}</strong>
      <span>${w.plate}</span><strong class="plate">${escape(o.plate_no)}</strong></section><p>${w.onTrip}</p>`;
  }
  if (o.status === 'COMPLETED') body = `<p>${w.thanks}</p>`;
  const refund = o.payment_status === 'REFUND_PENDING' ? `<p class="notice">${w.refundPending}</p>`
    : o.payment_status === 'REFUNDED' ? `<p>${w.refunded}</p>` : '';
  panel.innerHTML = `<div class="summary"><div><h2>${escape(w.states[o.status])}</h2><p class="muted">${escape(o.from_name)} → ${escape(o.to_name)}</p></div><span class="price">${money(o.fare)}</span></div>
    <div class="ticket"><span>${w.ticketNo}</span><strong>${escape(o.ticket)}</strong></div>
    ${body}${refund}
    ${expired ? `<p class="notice">${w.expiredNote}</p>` : ''}
    ${terminal ? `<button type="button" class="secondary" data-action="new">${w.again}</button>` + (o.payment_status === 'REFUND_PENDING' ? `<button type="button" class="secondary" data-action="status">${w.updateRefund}</button>` : '') : `<button type="button" class="secondary" data-action="status">${w.update}</button>`}`;
}

function applyOrder(next) {
  if (next.status === 'PENDING_PAYMENT' && !next.qris_image && order?.qris_image) {
    next = {...next, qris_image: order.qris_image, merchant_name: order.merchant_name};
  }
  if (next.server_time) skew = Date.parse(next.server_time) - Date.now();
  order = next;
  // Gambar ulang hanya bila isi tiket berubah atau tombol "minta pengemudi lain" mulai berlaku,
  // supaya QR tidak berkedip saat sedang dipindai pengemudi.
  const view = viewKey(next);
  if (view !== shownView) {
    shownView = view;
    renderTicket();
  }
  schedule();
}
let shownView = '';
function viewKey(value) {
  const shown = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'server_time'));
  return JSON.stringify({...shown, language,
    reassignable: value.reassign_after ? Date.now() + skew >= Date.parse(value.reassign_after) : null});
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
      panel.innerHTML = `<h2>${t().checkOrder}</h2><button type="button" data-action="retry">${t().retry}</button>
        <button type="button" class="secondary" data-action="new">${t().back}</button>`;
    }
    schedule();
  } finally { busy = false; }
}

async function act(operation) {
  if (!attempt || busy) return;
  busy = true;
  try {
    message();
    applyOrder(await request(operation, {token: attempt.token}));
  } catch (error) {
    message(error.message);
  } finally { busy = false; }
}

function renderStops() {
  const w = t(), data = context;
  const stop = data.stops.find(item => item.id === selectedStop);
  if (!stop) {
    panel.innerHTML = `<h2>${w.pickStop}</h2><form id="stop-form">
      <label>${w.stop}<select name="stop" required><option value="">${w.choose}</option>
      ${data.stops.map(item => `<option value="${escape(item.id)}">${escape(item.name)}</option>`).join('')}</select></label>
      <button type="submit">${w.seeRoutes}</button></form>`;
    return;
  }
  const heading = `<div><h2>${escape(stop.name)}</h2><p class="muted">${w.hours(escape(stop.opens_at), escape(stop.closes_at))}</p></div>`;
  if (stop.status !== 'OPEN' || !data.routes.length) {
    panel.innerHTML = heading + `<p class="notice">${escape(w.closed[stop.status] || w.noRoute)}</p>
      <button type="button" class="secondary" data-action="availability">${w.check}</button>`;
    return;
  }
  const cards = data.routes.map(route => `<article class="route">
      <header><h3>${escape(stop.name)} → ${escape(route.destination)}</h3>
        <p class="price">${money(route.fare)} <small>${w.perPerson}</small></p></header>
      <dl>
        ${route.est_minutes ? `<div><dt>${w.trip}</dt><dd>${w.minutes(route.est_minutes)}${route.instructions ? ' · ' + escape(route.instructions) : ''}</dd></div>`
          : route.instructions ? `<div><dt>${w.trip}</dt><dd>${escape(route.instructions)}</dd></div>` : ''}
        <div><dt>${w.pickup}</dt><dd>${escape(stop.name)}${stop.directions ? ' · ' + escape(stop.directions) : ''}</dd></div>
        <div><dt>${w.dropoff}</dt><dd>${escape(route.destination)}${route.destination_directions ? ' · ' + escape(route.destination_directions) : ''}</dd></div>
      </dl>
      <p class="${stop.ready ? 'ready' : 'notice'}">${stop.ready ? w.ready(stop.ready) : w.noneReady}</p>
      <ul>${w.rules.map(rule => `<li>${rule}</li>`).join('')}</ul>
      <button type="button" data-action="book" data-route="${escape(route.id)}">${w.buy(money(route.fare))}</button>
    </article>`).join('');
  panel.innerHTML = heading + cards;
}

async function loadStops() {
  if (busy) return;
  busy = true;
  message();
  try {
    context = await request('context', {stop_id: selectedStop});
    renderStops();
  } catch (error) {
    message(error.message);
    panel.innerHTML = `<button type="button" data-action="availability">${t().reload}</button>`;
  } finally { busy = false; }
}

async function book(payload) {
  if (busy) return;
  busy = true;
  message();
  save(payload);
  for (const button of panel.querySelectorAll('button')) button.disabled = true;
  try {
    applyOrder(await request('book', {token: payload.token, stop_id: payload.stop_id, route_id: payload.route_id}));
  } catch (error) {
    message(error.message);
    if (error.status === 409 || error.status === 404 || error.status === 422 || error.status === 429) {
      save(null);
      panel.innerHTML = `<button type="button" data-action="availability">${t().check}</button>`;
    } else {
      panel.innerHTML = `<h2>${t().checkOrder}</h2><button type="button" data-action="retry">${t().retry}</button>`;
    }
  } finally { busy = false; }
}

panel.addEventListener('submit', event => {
  event.preventDefault();
  if (event.target.id === 'stop-form') location.search = new URLSearchParams({halte: new FormData(event.target).get('stop')});
});

panel.addEventListener('click', event => {
  const control = event.target.closest('[data-action]');
  const action = control?.dataset.action;
  if (!action || busy) return;
  if (action === 'new') {
    clearTimeout(timer);
    save(null);
    order = null;
    shownView = '';
    loadStops();
  }
  if (action === 'book') book({token: crypto.randomUUID(), stop_id: selectedStop, route_id: control.dataset.route});
  if (action === 'status') readStatus();
  if (action === 'availability') loadStops();
  if (action === 'retry' && attempt) book(attempt);
  if (action === 'reassign' || action === 'present') act(action);
});

languageButton.addEventListener('click', () => {
  language = language === 'id' ? 'en' : 'id';
  try { localStorage.setItem(languageKey, language); } catch { /* Bahasa berlaku untuk halaman ini saja. */ }
  applyLanguage();
  if (order) { shownView = viewKey(order); renderTicket(); }
  else if (context) renderStops();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer);
  else if (attempt && order && !['COMPLETED','CANCELLED'].includes(order.status)) readStatus();
});

applyLanguage();
if (attempt) readStatus();
else loadStops();
