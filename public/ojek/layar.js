// Layar halte (tablet/TV): QR antre pengemudi hari ini dan antrean langsung, tanpa login.
// Tautan dibuat pengelola di SPH-Portal; kuncinya ada di bagian #k=… sehingga tidak
// ikut terkirim sebagai alamat ke server mana pun. Kunci juga disimpan di perangkat,
// jadi layar tetap berjalan bila dibuka ulang tanpa #k.
import {encodeQR} from '/app/vendor/qr.js';

const stopId = new URLSearchParams(location.search).get('halte') || '';
const storageKey = 'besakih-ojek-layar:' + stopId;
const fromHash = new URLSearchParams(location.hash.slice(1)).get('k');
let key = fromHash;
try {
  if (fromHash) localStorage.setItem(storageKey, fromHash);
  else key = localStorage.getItem(storageKey);
} catch { /* Tanpa penyimpanan, tautan dengan #k tetap berjalan. */ }

const $ = id => document.getElementById(id);
const time = value => new Intl.DateTimeFormat('id-ID', {timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit'}).format(new Date(value));
const day = value => new Intl.DateTimeFormat('id-ID', {timeZone: 'Asia/Makassar', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'})
  .format(new Date(value + 'T12:00:00+08:00'));
let lastQr = '', timer, skew = 0, failures = 0;

function list(element, emptyElement, items, render) {
  element.replaceChildren(...items.map(item => {
    const entry = document.createElement('li');
    for (const [className, text] of render(item)) {
      const part = document.createElement('span');
      part.className = className;
      part.textContent = text;
      entry.append(part);
    }
    return entry;
  }));
  emptyElement.hidden = items.length > 0;
}

function connection(text) {
  $('connection').textContent = text;
  $('connection').hidden = !text;
}

function render(data) {
  skew = Date.parse(data.server_time) - Date.now();
  $('stop-name').textContent = data.stop.name;
  document.title = 'Layar ' + data.stop.name + ' · Ojek Listrik Besakih';
  $('date').textContent = day(data.day);
  $('valid').textContent = 'Berlaku ' + day(data.day) + '. Berganti otomatis tiap pukul 00.00 WITA.';
  if (data.checkin_qr !== lastQr) {
    lastQr = data.checkin_qr;
    $('checkin-qr').innerHTML = encodeQR(data.checkin_qr, 'svg', {ecc: 'medium'});
  }
  list($('queue'), $('queue-empty'), data.queue, driver => [['name', driver.name], ['plate', driver.plate_no]]);
  list($('pickups'), $('pickups-empty'), data.pickups, order => [['ticket', order.ticket], ['name', order.driver_name], ['plate', order.plate_no]]);
  list($('trips'), $('trips-empty'), data.trips, order => [['name', order.driver_name], ['plate', order.plate_no], ['note', '→ ' + order.to_name]]);
  list($('returning'), $('returning-empty'), data.returning, driver => [['name', driver.name], ['plate', driver.plate_no]]);
  $('count-queue').textContent = data.queue.length;
  $('count-pickups').textContent = data.pickups.length;
  $('count-trips').textContent = data.trips.length;
  $('count-waiting').textContent = data.waiting;
  document.body.dataset.status = data.stop.status;
}

async function refresh() {
  clearTimeout(timer);
  try {
    const response = await fetch('/api/ojek-booking/display', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, credentials: 'omit',
      body: JSON.stringify({stop_id: stopId, key}), signal: AbortSignal.timeout(20000)
    });
    const data = await response.json();
    if (response.status === 403) {
      connection(data.error || 'Tautan layar halte tidak berlaku. Buat tautan baru di SPH-Portal.');
      document.body.dataset.state = 'locked';
      return;
    }
    if (!response.ok) throw new Error(data.error || 'Layanan sementara tidak tersedia.');
    failures = 0;
    connection('');
    document.body.dataset.state = 'live';
    render(data);
  } catch (error) {
    failures += 1;
    connection((failures > 1 ? 'Koneksi terputus. ' : '') + 'Mencoba lagi… ' + (error.message || ''));
  }
  timer = setTimeout(refresh, document.hidden ? 60000 : 10000);
}

function tick() {
  $('clock').textContent = time(Date.now() + skew);
}

// Layar tetap menyala selama halaman terbuka (bila browser mendukung).
let lock = null;
async function keepAwake() {
  try { if (!document.hidden && !lock) lock = await navigator.wakeLock?.request('screen'); } catch { /* Tidak semua perangkat mendukung. */ }
  lock?.addEventListener?.('release', () => { lock = null; }, {once: true});
}

$('fullscreen').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
  keepAwake();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { keepAwake(); refresh(); }
});

const booking = new URL('/ojek/', location.origin);
booking.searchParams.set('halte', stopId);
$('booking-qr').innerHTML = encodeQR(booking.href, 'svg', {ecc: 'medium'});
if (!stopId || !key || !/^[a-f0-9]{64}$/.test(key)) {
  connection('Tautan layar halte tidak lengkap. Buka tautan dari SPH-Portal (menu Halte, Rute & Tarif → Layar halte).');
  document.body.dataset.state = 'locked';
} else {
  refresh();
}
tick();
setInterval(tick, 1000);
keepAwake();
