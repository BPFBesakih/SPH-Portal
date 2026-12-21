import {api, permitted, post, refresh} from './api.js';
import {badge, dialog, empty, esc, field, formDialog, formatDate, formatTime, localToday, number, options, toast} from './ui.js';
import {encodeQR} from './vendor/qr.js';

export const ojekNav = [
  ['ojek-dashboard','Dasbor','dashboard','ojek:dashboard'],
  ['ojek-driver','Mode Pengemudi','usercheck','ojek.driver.use'],
  ['ojek','Operasional Halte','location','ojek.operations.manage'],
  ['ojek-history','Perjalanan','log','ojek.operations.manage'],
  ['ojek-fleet','Pengemudi & Armada','idcard','ojek.settings.manage'],
  ['ojek-settings','Halte, Rute & Tarif','sliders','ojek.settings.manage'],
  ['ojek-finance','Pembayaran & Bagi Hasil','wallet','ojek.finance.manage']
];
// Dasbor terbuka untuk petugas/pengelola (operasional) dan keuangan.
export const ojekAllowed = permission => permission === 'ojek:dashboard'
  ? permitted('ojek.operations.manage') || permitted('ojek.finance.manage') : permitted(permission);
export const ojekRoutes = ojekNav.map(([route]) => route);
export const ojekTitles = Object.fromEntries(ojekNav.map(([route,title]) => [route,title]));
export const ojekDefaultRoute = () => ojekNav.find(entry => ojekAllowed(entry[3]))?.[0];
const path = route => 'ojek/' + ({ojek: 'operations', 'ojek-dashboard': 'dashboard', 'ojek-driver': 'driver'}[route] || route.slice(5));
// Halaman yang dimuat ulang sendiri selama terbuka (detik).
const autoRefresh = {ojek: 12, 'ojek-dashboard': 10, 'ojek-driver': 15};
const labels = {
  PENDING_PAYMENT: 'Menunggu pembayaran', WAITING: 'Menunggu dijemput', IN_TRIP: 'Dalam perjalanan',
  COMPLETED: 'Selesai', CANCELLED: 'Dibatalkan', EXPIRED: 'Kedaluwarsa', PAID: 'Lunas', UNPAID: 'Belum bayar',
  REFUND_PENDING: 'Pengembalian tertunda', REFUNDED: 'Dana dikembalikan', READY: 'Antre', ASSIGNED: 'Menjemput',
  RETURNING: 'Kembali ke halte', BREAK: 'Istirahat', CHARGING: 'Isi daya', SERVICE: 'Servis', OFF_DUTY: 'Selesai bertugas',
  RELOCATING: 'Pindah halte', OPEN: 'Pemesanan terbuka', CLOSED: 'Pemesanan tutup', OUTSIDE_HOURS: 'Di luar jam layanan',
  FULL: 'Antrean penuh', SCAN: 'Pindai QR', CODE: 'Ketik kode', OVERRIDE: 'Oleh petugas'
};
const status = value => badge(({READY:'ACTIVE',PAID:'ACTIVE',WAITING:'IN_PROGRESS',ASSIGNED:'IN_PROGRESS',IN_TRIP:'IN_PROGRESS',
  REFUND_PENDING:'IN_PROGRESS',EXPIRED:'CANCELLED',OPEN:'ACTIVE',RETURNING:'PLANNED'})[value] || value, labels[value] || value);
const rupiah = value => 'Rp' + number(value);
const moment = value => value ? formatDate(value) + ' ' + formatTime(value) : '—';
const routeLabel = order => esc(order.from_name) + ' → ' + esc(order.to_name);
const ticket = order => `<span class="ojek-nowrap">${esc(order.ticket)}</span>`;
const vehicle = item => esc([item.unit_code, item.plate_no].filter(Boolean).join(' · ') || '—');
const act = (label, action, id = '', primary = false, disable = false) =>
  `<button type="button" class="button ${primary ? 'primary' : 'outlined'}" data-ojek-action="${action}" data-id="${esc(id)}" ${disable ? 'disabled' : ''}>${esc(label)}</button>`;
const cell = value => '<td>' + value + '</td>';
const row = values => '<tr>' + values.map(cell).join('') + '</tr>';
const actions = (...buttons) => '<div class="actions ojek-actions">' + buttons.join('') + '</div>';
const table = (headers, rows, placeholder) => rows.length ? `<div class="table-wrap"><table><thead><tr>
  ${headers.map(name => `<th scope="col">${esc(name)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : empty(placeholder, '', 'map');
const section = (title, content, tools = '') => `<section class="card ojek-card"><header class="card-header"><h2>${esc(title)}</h2>${tools}</header>${content}</section>`;
const notice = (text, level = 'info') => `<div class="notice ${level === 'warning' ? 'warning' : ''}"><p>${esc(text)}</p></div>`;
const orderState = order => order.status === 'WAITING' && !order.driver_id
  ? badge('PLANNED', order.released_at ? 'Penumpang belum ditemukan' : 'Menunggu pengemudi') : status(order.status);
let latest, lastOrderId;

// --- Dasbor -----------------------------------------------------------------
function dashboardPage(data) {
  const c = data.counts, s = data.summary;
  const stat = (label, value, note = '') => `<div class="card ojek-stat"><span>${esc(label)}</span><strong>${value}</strong>${note ? `<small>${esc(note)}</small>` : ''}</div>`;
  const cards = [
    stat('Motor antre', number(c.READY)), stat('Menjemput', number(c.ASSIGNED)), stat('Mengantar', number(c.IN_TRIP)),
    stat('Kembali / istirahat', number(c.RETURNING + c.BREAK + c.CHARGING + c.SERVICE), 'termasuk isi daya dan servis'),
    stat('Tiket lunas hari ini', number(s.paid)), stat('Perjalanan selesai', number(s.completed)),
    stat('Rata-rata tunggu', s.wait_avg_min == null ? '—' : number(s.wait_avg_min) + ' mnt', 'sejak lunas sampai dijemput'),
    stat('Rata-rata perjalanan', s.trip_avg_min == null ? '—' : number(s.trip_avg_min) + ' mnt', 'sejak dijemput sampai pindai selesai'),
    stat('Tanpa pindai QR', number(s.overrides), 'tindakan petugas hari ini')
  ];
  const money = data.money ? `<div class="ojek-stats">${[
    stat('Tarif perjalanan selesai', rupiah(data.money.gross)), stat('Badan Pengelola 55%', rupiah(data.money.badan_pengelola)),
    stat('Koperasi 5%', rupiah(data.money.koperasi)), stat('Mitra pengemudi 40%', rupiah(data.money.driver)),
    stat('Pembayaran masuk hari ini', rupiah(data.money.received)), stat('Pengembalian tertunda', number(data.money.refunds_pending), 'semua tanggal')
  ].join('')}</div>` : '';
  const queues = data.queues.map(queue => section('Antrean ' + queue.stop_name, table(['Urutan','Pengemudi','Motor','Antre sejak'],
    queue.drivers.map((driver,index) => row([String(index + 1),esc(driver.name),vehicle(driver),formatTime(driver.queued_at)])),
    'Belum ada motor yang antre'), status(queue.status))).join('');
  return `${data.alerts.map(alert => notice(alert.text, alert.level)).join('')}
    <div class="ojek-stats">${cards.join('')}</div>${money}
    <div class="ojek-columns">${queues}
    ${section('Menjemput penumpang',table(['Tiket','Pengemudi','Motor','Ditugaskan','Batas jemput'],data.pickups.map(order => row([
      ticket(order),esc(order.driver_name),vehicle(order),formatTime(order.assigned_at),
      order.overdue ? badge('CANCELLED','Lewat ' + formatTime(order.pickup_due)) : formatTime(order.pickup_due)
    ])),'Belum ada penjemputan'))}
    ${section('Dalam perjalanan',table(['Tiket','Pengemudi','Motor','Tujuan','Berangkat','Durasi'],data.trips.map(order => row([
      ticket(order),esc(order.driver_name),vehicle(order),esc(order.to_name),moment(order.departed_at),
      order.stale ? badge('CANCELLED','Hari sebelumnya') : number(order.elapsed_min) + ' mnt'
    ])),'Belum ada perjalanan aktif'))}
    ${section('Tiket lunas belum mendapat pengemudi',table(['Tiket','Rute','Lunas','Status'],data.waiting.map(order => row([
      ticket(order),routeLabel(order),formatTime(order.paid_at),orderState(order)
    ])),'Semua tiket lunas sudah mendapat pengemudi'))}</div>
    ${section('Pengemudi hari ini',table(['Pengemudi','Motor','Status','Perjalanan selesai','Selesai terakhir'],data.drivers.map(driver => row([
      esc(driver.name),vehicle(driver),status(driver.state),number(driver.trips),driver.last_completed_at ? formatTime(driver.last_completed_at) : '—'
    ])),'Belum ada pengemudi aktif'))}
    <p class="muted ojek-updated">Diperbarui otomatis tiap 10 detik · terakhir ${esc(formatTime(data.server_time))} WITA</p>`;
}

// --- Mode pengemudi -------------------------------------------------------------
function driverPage(data) {
  if (!data.driver) {
    return notice(data.linked ? 'Akun Anda belum dipasangkan dengan motor. Minta pengelola Ojek Listrik memasangkan nama Anda di menu Pengemudi & Armada.'
      : 'Akun ini belum terhubung ke data pegawai, jadi tidak bisa dipakai sebagai pengemudi.', 'warning');
  }
  const d = data.driver, order = data.order;
  const head = `<section class="card ojek-driver-head"><div><span class="muted">Pengemudi</span><strong>${esc(d.name)}</strong>
    <span>${vehicle(d)}</span></div><div class="ojek-driver-state">${status(d.state)}<small>${number(data.trips_today)} perjalanan selesai hari ini</small></div></section>`;
  const big = (label, action, primary = true) => `<button type="button" class="button ${primary ? 'primary' : 'outlined'} ojek-big" data-ojek-action="${action}">${esc(label)}</button>`;
  const selfState = (...states) => `<div class="ojek-driver-tools">${states.filter(state => state !== d.state)
    .map(state => act(labels[state],'self-state',state)).join('')}</div>`;
  const queueIn = `${big('Masuk antrean — pindai QR di layar halte','me-check-in')}
    <p class="muted">Pindai QR antre yang tampil di layar halte keberangkatan. Lokasi HP harus berada di sekitar halte.</p>`;
  let body = '';
  if (d.state === 'READY') {
    body = `<section class="card ojek-driver-panel"><span class="muted">${esc(d.stop_name)}</span>
      <strong class="ojek-position">Urutan ke-${number(data.position)}</strong>
      <p>${data.waiting ? number(data.waiting) + ' tiket lunas menunggu pengemudi.' : 'Tunggu giliran. Penumpang yang membayar langsung mendapat pengemudi terdepan.'}</p>
      <ol class="ojek-mini-queue">${data.queue.map(item => `<li class="${item.mine ? 'mine' : ''}">${esc(item.name)} <small>${esc(item.plate_no)}</small></li>`).join('')}</ol>
      </section>${selfState('BREAK','CHARGING','SERVICE','OFF_DUTY')}`;
  } else if (d.state === 'ASSIGNED' && order) {
    const releasable = Date.now() >= Date.parse(order.release_after);
    body = `<section class="card ojek-driver-panel ojek-alert"><span class="muted">Penumpang Anda</span>
      <strong class="ojek-position">${esc(order.ticket)}</strong>
      <p>${routeLabel(order)} · ditugaskan ${esc(formatTime(order.assigned_at))} WITA</p>
      <p class="muted">${esc(order.pickup_directions)}</p></section>
      ${big('Pindai QR penumpang','me-pickup')}
      <div class="ojek-driver-tools">${act('Ketik kode tiket','me-pickup-code')}${releasable ? act('Penumpang tidak datang','me-release')
        : `<small class="muted">Bisa ditandai tidak datang mulai ${esc(formatTime(order.release_after))} WITA.</small>`}</div>`;
  } else if (d.state === 'IN_TRIP' && order) {
    body = `<section class="card ojek-driver-panel"><span class="muted">Mengantar sejak ${esc(formatTime(order.departed_at))} WITA</span>
      <strong class="ojek-position">${esc(order.ticket)}</strong><p>${routeLabel(order)}</p></section>
      ${big('Selesai — pindai QR di ' + order.to_name,'me-finish')}
      <p class="muted">Pindai QR selesai di halte ${esc(order.to_name)}. Lokasi HP harus berada di sekitar halte itu.</p>`;
  } else if (d.state === 'RETURNING') {
    body = `${notice('Perjalanan selesai. Kembali ke halte keberangkatan, lalu pindai QR antre untuk masuk antrean lagi.')}${queueIn}${selfState('BREAK','CHARGING','SERVICE','OFF_DUTY')}`;
  } else if (d.state === 'RELOCATING') {
    body = notice('Motor sedang tercatat pindah halte. Petugas halte tujuan akan mengonfirmasi kedatangan Anda.');
  } else {
    body = `${d.state === 'OFF_DUTY' ? '' : notice('Status Anda: ' + labels[d.state] + '. Anda tidak berada di antrean.')}${queueIn}
      ${d.state === 'OFF_DUTY' ? '' : selfState('BREAK','CHARGING','SERVICE','OFF_DUTY')}`;
  }
  return `<div class="ojek-driver">${head}${d.unit_active ? body : notice('Motor Anda sedang dinonaktifkan. Hubungi pengelola Ojek Listrik.','warning')}</div>`;
}

// --- Operasional halte (koordinator) -----------------------------------------------
function operationPage(data) {
  const stop = data.stops.find(item => item.id === data.stop);
  const pending = data.orders.filter(order => order.status === 'PENDING_PAYMENT');
  const assigned = data.orders.filter(order => order.status === 'WAITING' && order.driver_id);
  const waiting = data.orders.filter(order => order.status === 'WAITING' && !order.driver_id);
  const traveling = data.orders.filter(order => order.status === 'IN_TRIP');
  const pickers = data.stops.map(item => `<button type="button" class="ojek-stop ${item.id === stop.id ? 'selected' : ''}" data-ojek-action="stop" data-id="${esc(item.id)}" aria-pressed="${item.id === stop.id}">
      <strong>${esc(item.name)}</strong>
      ${item.is_pickup ? `<span>${item.ready} antre · ${item.assigned} menjemput · ${item.waiting} menunggu pengemudi · ${item.arriving} menuju halte</span>` : `<span>Titik turun · ${item.arriving} menuju halte</span>`}
    </button>`).join('');
  const warning = stop.is_pickup && stop.ready <= 1
    ? notice(`Armada menipis: ${stop.ready} motor antre di ${stop.name}.`, 'warning') : '';
  const overdue = order => order.pickup_due && Date.parse(data.server_time) >= Date.parse(order.pickup_due);
  const checkIn = stop.is_pickup ? `<form class="ojek-toolbar" data-ojek-checkin>
    <label class="field"><span>Kode kartu pengemudi</span><input name="badge_code" placeholder="Pindai atau ketik kode" maxlength="40" required autocomplete="off"></label>
    <label class="field"><span>Alasan petugas memasukkan</span><input name="reason" placeholder="Mis. HP pengemudi rusak" maxlength="300" required></label>
    <div class="actions"><button class="button primary" type="submit">Masukkan antrean</button>${act('Kamera','scan')}</div>
    </form><p class="muted ojek-hint">Pengemudi biasanya masuk antrean sendiri dengan memindai QR di layar halte. Form ini cadangan bila HP pengemudi bermasalah.</p>` : '';
  const queueRows = data.queue.map((driver,index) => row([
    String(index+1), esc(driver.name), vehicle(driver), formatTime(driver.queued_at),
    actions(act('Ubah status','driver-state',driver.id),
      data.stops.some(item => item.is_pickup && item.id !== data.stop) ? act('Pindah halte','relocate',driver.id) : '')
  ]));
  const parkedRows = data.parked.map(driver => row([
    esc(driver.name), vehicle(driver), status(driver.state),
    actions(act('Ubah status','driver-state',driver.id),
      driver.state === 'BREAK' && data.stops.some(item => item.is_pickup && item.id !== data.stop) ? act('Pindah halte','relocate',driver.id) : '')
  ]));
  return `<nav class="ojek-stops" aria-label="Pilih halte">${pickers}</nav>${warning}
    ${stop.is_pickup ? section('Menjemput penumpang',table(['Tiket','Pengemudi','Motor','Ditugaskan','Batas jemput','Aksi'],assigned.map(order => row([
      ticket(order), esc(order.driver_name), vehicle(order), formatTime(order.assigned_at),
      overdue(order) ? badge('CANCELLED','Lewat ' + formatTime(order.pickup_due)) : formatTime(order.pickup_due),
      actions(act('Berangkatkan tanpa pindai','depart',order.id),act('Alihkan pengemudi','reassign',order.id),act('Batalkan','cancel',order.id))
    ])),'Belum ada penjemputan')) : ''}
    ${stop.is_pickup ? section('Antrean pengemudi', table(['Urutan','Pengemudi','Motor','Antre sejak','Aksi'], queueRows,'Belum ada motor yang antre') + checkIn) : ''}
    ${stop.is_pickup ? section('Tiket lunas menunggu pengemudi',table(['Tiket','Tujuan','Tarif','Lunas','Status','Aksi'],waiting.map(order => row([
      ticket(order), esc(order.to_name), rupiah(order.fare), formatTime(order.paid_at), orderState(order),
      actions(order.released_at ? act('Penumpang sudah di halte','present',order.id,true) : '', act('Batalkan','cancel',order.id))
    ])),'Belum ada tiket yang menunggu pengemudi')) : ''}
    ${stop.is_pickup ? section('Menunggu pembayaran',table(['Tiket','Tujuan','Tarif','Batas bayar WITA','Aksi'],pending.map(order => row([
      ticket(order), esc(order.to_name), rupiah(order.fare), formatTime(order.expires_at),
      actions(act('Konfirmasi QRIS','confirm-qr',order.id,true),act('Batalkan','cancel',order.id))
    ])),'Belum ada tiket yang menunggu pembayaran')) : ''}
    ${section('Perjalanan aktif',table(['Tiket','Rute','Pengemudi · Motor','Berangkat','Aksi'],traveling.map(order => row([
      ticket(order), routeLabel(order), esc(order.driver_name) + ' · ' + vehicle(order), formatTime(order.departed_at),
      act('Selesaikan tanpa pindai','arrive',order.id)
    ])),'Belum ada perjalanan aktif'))}
    ${section('Armada di luar antrean',table(['Pengemudi','Motor','Status','Aksi'],parkedRows,'Belum ada motor di luar antrean'))}
    ${data.moves.length ? section('Perpindahan armada',table(['Pengemudi · Motor','Arah','Alasan','Aksi'],data.moves.map(move => row([
      esc(move.driver_name) + ' · ' + esc(move.unit_code), routeLabel(move), esc(move.reason),
      actions(move.to_stop_id === stop.id ? act('Konfirmasi tiba','arrive-move',move.id,true) : status('RELOCATING'),act('Batalkan','cancel-move',move.id))
    ])),'Belum ada perpindahan aktif')) : ''}`;
}

function dateFilter(params, showTicket = false) {
  const from = params.get('from') || localToday();
  return `<form class="ojek-toolbar ojek-date-filter" data-ojek-filter>
    ${field('Dari','from','date',from)}${field('Sampai','to','date',params.get('to') || from)}
    ${showTicket ? field('Nomor tiket','ticket','text',params.get('ticket') || '', 'optional placeholder="OJ-00001" maxlength="15"') : ''}
    <button class="button primary" type="submit">Tampilkan</button></form>`;
}

function pager(data) {
  if (data.page === 1 && !data.has_more) return '';
  return `<nav class="ojek-toolbar" aria-label="Halaman data">${act('Sebelumnya','page',data.page - 1,false,data.page === 1)}
    <span>Halaman ${data.page}</span>${act('Berikutnya','page',data.page + 1,false,!data.has_more)}</nav>`;
}

function historyPage(data, params) {
  const method = order => [order.pickup_method && 'Jemput: ' + labels[order.pickup_method],
    order.completion_method && 'Selesai: ' + labels[order.completion_method] +
      (order.completion_distance_m != null ? ' (±' + number(order.completion_distance_m) + ' m)' : '')].filter(Boolean).join(' · ');
  return dateFilter(params, true) + section('Riwayat tiket', table(
    ['Tiket','Rute','Dibuat (WITA)','Pengemudi · Motor','Perjalanan','Pembayaran','Aksi'],
    data.items.map(order => row([
      ticket(order), routeLabel(order), moment(order.created_at), esc(order.driver_name || '—') + (order.plate_no ? ' · ' + vehicle(order) : ''),
      orderState(order) + (order.cancellation_reason ? `<p class="muted">${esc(order.cancellation_reason)}</p>` : '') +
        (method(order) ? `<p class="muted">${esc(method(order))}</p>` : ''), status(order.payment_status),
      order.payment_status === 'UNPAID' && ['EXPIRED','CANCELLED'].includes(order.status) ? act('Catat QRIS terlambat','confirm-qr',order.id) : ''
    ])), 'Belum ada tiket pada periode ini') + pager(data))
    + (!params.get('ticket') ? section('Waktu tunggu per arah',table(['Rute','Berangkat','Rata-rata sejak lunas'],
      data.wait_times.map(item => row([routeLabel(item), number(item.total), number(item.minutes) + ' mnt'])), 'Belum ada keberangkatan'))
      + section('Perpindahan per arah',table(['Arah','Jumlah unit berpindah'],
        data.move_counts.map(item => row([routeLabel(item),number(item.total)])), 'Belum ada perpindahan'))
      + section('50 perpindahan terbaru',table(['Arah','Motor','Waktu (WITA)','Alasan','Tiba (WITA)'],
        data.moves.map(move => row([routeLabel(move),esc(move.unit_code),moment(move.created_at),esc(move.reason),
          move.cancelled_at ? 'Dibatalkan ' + moment(move.cancelled_at) : moment(move.arrived_at)])),
        'Belum ada riwayat perpindahan')) : '');
}

function fleetPage(data) {
  return notice('Setiap pengemudi adalah pegawai dengan akun SPH-Portal. Pasangkan namanya dengan satu motor di sini, lalu berikan role Pengemudi Ojek Listrik (cakupan Diri sendiri) di Akun Pengguna.')
  + section('Pengemudi', table(['Pengemudi','Pegawai','Motor','Halte dan status','Aksi'], data.drivers.map(driver => row([
    esc(driver.name), esc(driver.employee_name) + `<p class="muted">${esc(driver.employee_no)}</p>`, vehicle(driver),
    (driver.stop_name && driver.state !== 'OFF_DUTY' ? esc(driver.stop_name) + ' · ' : '') + (driver.is_active ? status(driver.state) : badge('INACTIVE')),
    actions(act('Ubah','edit-driver',driver.id), act('Kartu QR cadangan','badge',driver.id))
  ])), 'Belum ada pengemudi'), act('Tambah pengemudi','edit-driver','',true))
  + section('Armada',table(['Kode motor','Nomor pelat','Pasangan pengemudi','Status','Aksi'], data.units.map(unit => row([
    esc(unit.code), esc(unit.plate_no), esc(data.drivers.find(driver => driver.is_active && driver.unit_id === unit.id)?.name || '—'),
    badge(unit.is_active ? 'ACTIVE' : 'INACTIVE'), act('Ubah','edit-unit',unit.id)
  ])), 'Belum ada motor terdaftar'), act('Tambah motor','edit-unit','',true));
}

function settingsPage(data) {
  const place = stop => stop.latitude == null ? badge('CANCELLED','Belum diatur')
    : `<span class="ojek-nowrap">${Number(stop.latitude).toFixed(6)},</span> <span class="ojek-nowrap">${Number(stop.longitude).toFixed(6)}</span>
      <p class="muted">Radius ${number(stop.radius_m)} m</p>`;
  return section('Halte dan titik',table(['Halte','Titik lokasi','Layanan','Aksi'], data.stops.map(stop => row([
    esc(stop.name) + `<p class="muted">${stop.is_pickup ? 'Halte keberangkatan' : 'Titik turun'} · ${esc(stop.directions)}</p>`, place(stop),
    stop.is_pickup ? status(stop.booking_open ? 'OPEN' : 'CLOSED') + `<p class="muted">${esc(stop.opens_at)}–${esc(stop.closes_at)} WITA · ${stop.configured ? esc(stop.merchant_name) : 'QRIS belum disetel'}</p>
      <p class="muted">Layar halte: ${stop.display_ready ? 'sudah dibuat' : 'belum dibuat'} · batas jemput ${number(stop.pickup_timeout_min)} mnt</p>` : '—',
    actions(act('Titik & jenis','edit-location',stop.id),
      stop.is_pickup ? act('Layanan','edit-stop',stop.id) : '',
      stop.is_pickup ? act('QR pemesanan','stop-qr',stop.id) : '',
      stop.is_pickup ? act('Layar halte','display-key',stop.id) : '',
      stop.is_pickup ? act('QR antre hari ini','checkin-qr',stop.id) : '',
      act('QR selesai','finish-qr',stop.id), act('Ganti kode QR','rotate-qr',stop.id))
  ])), 'Belum ada halte'))
  + section('Rute',table(['Arah','Tarif sekali jalan','Perkiraan waktu','Status','Aksi'],data.routes.map(route => row([
    routeLabel(route) + (route.instructions ? `<p class="muted">${esc(route.instructions)}</p>` : ''),
    rupiah(route.fare), route.est_minutes ? '±' + number(route.est_minutes) + ' mnt' : '—',
    badge(route.is_active ? 'ACTIVE' : 'INACTIVE'), act('Ubah rute','edit-route',route.id)
  ])), 'Belum ada rute'));
}

function financePage(data, params) {
  const totals = data.drivers.reduce((sum, item) => ({
    gross: sum.gross + Number(item.gross), badan: sum.badan + Number(item.badan_pengelola),
    koperasi: sum.koperasi + Number(item.koperasi), driver: sum.driver + Number(item.driver)
  }), {gross:0,badan:0,koperasi:0,driver:0});
  const summary = [['QRIS tercatat',data.receipts.received],['Dana dikembalikan',data.receipts.refunded],['Tarif perjalanan selesai',totals.gross]];
  return dateFilter(params) + `<div class="ojek-finance-summary">${summary.map(([label,value]) =>
    `<div class="card"><span>${label}</span><strong>${rupiah(value)}</strong></div>`).join('')}</div>`
    + section('Rekap bagi hasil',table(['Mitra','Perjalanan','Tarif bruto','Badan Pengelola 55%','Koperasi 5%','Mitra 40%'],
      [...data.drivers.map(item => row([esc(item.driver_name) + `<p class="muted">${esc(item.employee_name)} · ${esc(item.employee_no)}</p>`,
        number(item.trips),rupiah(item.gross),rupiah(item.badan_pengelola),rupiah(item.koperasi),rupiah(item.driver)])),
      ...(data.drivers.length ? [row(['<strong>Total</strong>',number(data.drivers.reduce((total,d) => total + Number(d.trips),0)),
        rupiah(totals.gross),rupiah(totals.badan),rupiah(totals.koperasi),rupiah(totals.driver)])] : [])],
      'Belum ada perjalanan selesai'))
    + section('Pengembalian dana tertunda',table(['Tiket','Rute','Tarif','Referensi QRIS','Alasan','Aksi'],data.refund_queue.map(order => row([
      esc(order.ticket),routeLabel(order),rupiah(order.fare),esc(order.payment_ref),esc(order.cancellation_reason),act('Catat pengembalian','refund',order.id,true)
    ])), 'Belum ada pengembalian yang menunggu'))
    + section('Transaksi QRIS',table(['Tiket','Tarif','Referensi','Dibayar (WITA)','Status'],data.items.map(order => row([
      esc(order.ticket),rupiah(order.fare),esc(order.payment_ref),moment(order.paid_at),status(order.payment_status)
    ])), 'Belum ada transaksi pada periode ini') + pager(data), act('Ekspor CSV','export','',true));
}

export async function loadOjekPage(route, background = false) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const data = await api(path(route) + '?' + params, {background});
  latest = {route,data,params};
  const views = {ojek: operationPage, 'ojek-dashboard': dashboardPage, 'ojek-driver': driverPage, 'ojek-history': historyPage,
    'ojek-fleet': fleetPage, 'ojek-settings': settingsPage, 'ojek-finance': financePage};
  return `<div class="ojek-workspace" data-ojek-page="${route}">
    <header class="page-heading"><div><h1>${ojekTitles[route]}</h1></div>${autoRefresh[route] ? act('Muat ulang','reload') : ''}</header>
    ${views[route](data,params)}</div>`;
}

function go(route, params) {
  const query = new URLSearchParams(params);
  for (const [key,value] of query) if (!value) query.delete(key);
  const next = route + (query.size ? '?' + query : '');
  if (location.hash === '#' + next) refresh();
  else location.hash = next;
}
const reasonField = (label = 'Alasan') => field(label,'reason','textarea','','maxlength="300"');
const send = async (endpoint, payload, message = 'Perubahan disimpan.') => {
  const result = await post('ojek/' + endpoint, payload);
  toast(result.refund_pending ? 'Pembayaran tercatat. Tiket masuk daftar pengembalian dana.' : message);
  refresh();
  return result;
};

function qrDialog(title, value, instructions = '', show = true) {
  const image = encodeQR(value,'svg',{ecc:'medium'});
  const url = URL.createObjectURL(new Blob([image],{type:'image/svg+xml'}));
  const modal = dialog(title,`<div class="ojek-qr">${image}${show ? `<code>${esc(value)}</code>` : ''}
    <p>${esc(instructions)}</p><a class="button outlined" href="${url}" download="qr-ojek.svg">Unduh QR</a></div>`);
  modal.addEventListener('close',() => URL.revokeObjectURL(url),{once:true});
  return modal;
}

// --- Kamera dan lokasi --------------------------------------------------------------
const decoderUrl = () => new URL((new URL(import.meta.url).pathname.startsWith('/portal-static/') ? '../app/' : './') +
  'vendor/qr-decode.js', import.meta.url).href;

// Membuka kamera belakang dan mengembalikan isi QR pertama yang cocok, atau null bila ditutup.
function scanQr(title, hint, matches) {
  return new Promise(resolve => {
    const modal = dialog(title, '<video class="ojek-camera" autoplay playsinline muted></video><p role="status">Menyiapkan kamera…</p>');
    const video = modal.querySelector('video'), message = modal.querySelector('[role=status]');
    let stream, frame, settled = false, wrong = '';
    const stop = () => {
      clearTimeout(frame);
      stream?.getTracks().forEach(track => track.stop());
    };
    const finish = value => {
      if (settled) return;
      settled = true;
      stop();
      if (modal.open) modal.close();
      resolve(value);
    };
    const onNavigation = () => { if (modal.open) modal.close(); };
    window.addEventListener('hashchange', onNavigation, {once:true});
    window.addEventListener('pagehide', onNavigation, {once:true});
    modal.addEventListener('close', () => {
      stop();
      window.removeEventListener('hashchange', onNavigation);
      window.removeEventListener('pagehide', onNavigation);
      finish(null);
    }, {once:true});
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
        if (!modal.open) { stop(); return; }
        video.srcObject = stream;
        await video.play();
        const {decodeQR} = await import(decoderUrl());
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d',{willReadFrequently:true});
        message.textContent = hint;
        const scan = () => {
          if (!modal.open) { stop(); return; }
          if (video.readyState >= 2 && video.videoWidth) {
            const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
            canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
            canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
            context.drawImage(video,0,0,canvas.width,canvas.height);
            let code;
            try { code = decodeQR(context.getImageData(0,0,canvas.width,canvas.height)); } catch { /* Tunggu bingkai yang terbaca. */ }
            if (code && matches(code)) { finish(code); return; }
            if (code && code !== wrong) {
              wrong = code;
              message.textContent = 'QR ini bukan untuk langkah ini. ' + hint;
            }
          }
          frame = setTimeout(scan, 200);
        };
        scan();
      } catch {
        stop();
        message.textContent = 'Kamera tidak dapat dibuka. Izinkan kamera untuk SPH-Portal di pengaturan browser, lalu coba lagi.';
      }
    })();
  });
}

// Mengumpulkan lokasi terbaik dalam 15 detik (berhenti lebih awal bila akurasi ≤ 25 m).
function locate(progress) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('Browser ini tidak dapat membaca lokasi HP.')); return; }
    let best = null, watch = null, timer = null;
    const end = error => {
      if (watch !== null) navigator.geolocation.clearWatch(watch);
      clearTimeout(timer);
      if (error) reject(error);
      else if (best) resolve({latitude: best.latitude, longitude: best.longitude, accuracy: best.accuracy, age_ms: Math.max(0, Date.now() - best.at)});
      else reject(new Error('Lokasi HP belum didapat. Nyalakan Lokasi, pindah ke tempat terbuka, lalu coba lagi.'));
    };
    timer = setTimeout(() => end(), 15000);
    watch = navigator.geolocation.watchPosition(position => {
      const fix = {latitude: position.coords.latitude, longitude: position.coords.longitude,
        accuracy: position.coords.accuracy, at: Date.now()};
      if (!best || fix.accuracy < best.accuracy) best = fix;
      progress?.(best.accuracy);
      if (best.accuracy <= 25) end();
    }, error => {
      if (error.code === 1) end(new Error('Izin lokasi ditolak. Izinkan Lokasi untuk SPH-Portal di pengaturan browser.'));
    }, {enableHighAccuracy: true, maximumAge: 0, timeout: 15000});
  });
}

// Pindai QR sambil mengambil lokasi, supaya lokasi biasanya sudah siap saat QR terbaca.
async function scanAtStop(title, hint, matches) {
  let accuracy = null;
  const position = locate(value => { accuracy = value; });
  position.catch(() => {});
  const code = await scanQr(title, hint, matches);
  if (!code) return null;
  const waiting = dialog('Memeriksa lokasi', '<p role="status">Menunggu lokasi HP…</p>');
  const text = waiting.querySelector('[role=status]');
  const ticker = setInterval(() => { if (accuracy != null) text.textContent = `Menunggu lokasi HP… akurasi ±${Math.round(accuracy)} m`; }, 500);
  try { return {code, location: await position}; }
  finally {
    clearInterval(ticker);
    if (waiting.open) waiting.close();
  }
}

async function driverAction(action, data) {
  if (action === 'me-check-in') {
    const result = await scanAtStop('Masuk antrean', 'Arahkan kamera ke QR antre di layar halte.', code => code.startsWith('SPHOJEK|ANTRE|'));
    if (result) await send('driver',{action:'check-in',qr:result.code,location:result.location},'Anda masuk antrean.');
  }
  if (action === 'me-pickup') {
    const code = await scanQr('Pindai QR penumpang','Arahkan kamera ke QR tiket di HP penumpang.', value => value.startsWith('SPHOJEK|TIKET|'));
    if (code) await send('driver',{action:'pickup',qr:code},'Perjalanan dimulai. Antar penumpang ke ' + data.order.to_name + '.');
  }
  if (action === 'me-pickup-code') {
    formDialog('Ketik kode tiket',
      field('Nomor tiket','ticket','text',data.order.ticket,'maxlength="20" autocomplete="off"') +
      field('Kode naik (6 angka)','code','text','','inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off"'),
    value => send('driver',{action:'pickup',ticket:value.ticket,code:value.code},'Perjalanan dimulai.'),
    {submit:'Mulai perjalanan',note:'Kode naik tertulis di bawah QR pada HP penumpang.'});
  }
  if (action === 'me-release') {
    formDialog('Penumpang tidak datang','<p class="full">Tiket ' + esc(data.order.ticket) + ' akan menunggu penumpang menyatakan sudah di titik jemput. Anda kembali ke urutan terdepan.</p>',
      () => send('driver',{action:'release'},'Tiket dilepas. Anda kembali ke urutan terdepan.'),{submit:'Tandai tidak datang'});
  }
  if (action === 'me-finish') {
    const result = await scanAtStop('Selesai di ' + data.order.to_name, 'Arahkan kamera ke QR selesai di halte ' + data.order.to_name + '.',
      code => code.startsWith('SPHOJEK|SELESAI|'));
    if (result) await send('driver',{action:'finish',qr:result.code,location:result.location},'Perjalanan selesai. Kembali ke halte keberangkatan lalu pindai QR antre.');
  }
}

function selfState(state) {
  const apply = () => send('driver',{action:'state',state},'Status Anda: ' + labels[state] + '.');
  if (state !== 'OFF_DUTY') return apply();
  formDialog('Selesai bertugas','<p class="full">Anda keluar dari antrean. Untuk antre lagi, pindai QR di layar halte.</p>',apply,{submit:'Selesai bertugas'});
}

// --- Dialog pengelola ---------------------------------------------------------------
function fleetDialog(data, action, id) {
  if (action === 'edit-unit') {
    const unit = data.units.find(item => item.id === id);
    formDialog(unit ? 'Ubah motor' : 'Tambah motor', field('Kode motor','code','text',unit?.code,'maxlength="40"') +
      field('Nomor pelat','plate_no','text',unit?.plate_no,'maxlength="20" placeholder="DK 1234 AB" autocomplete="off"') +
      field('Motor aktif','is_active','checkbox',unit?.is_active ?? true),
    value => send('fleet',{...value,kind:'unit',id,row_version:unit?.row_version}),{note:'Nomor pelat tampil di tiket penumpang.'});
    return;
  }
  const driver = data.drivers.find(item => item.id === id);
  const assigned = new Set(data.drivers.filter(item => item.is_active && item.id !== id).map(item => item.unit_id));
  const units = data.units.filter(unit => unit.id === driver?.unit_id || (unit.is_active && !assigned.has(unit.id)))
    .map(unit => ({...unit, label: unit.code + ' · ' + unit.plate_no}));
  if (!units.length) throw new Error('Tambahkan motor aktif yang belum dipasangkan.');
  const busy = new Set(data.drivers.filter(item => item.is_active && item.id !== id).map(item => item.employee_id));
  const people = data.employees.filter(person => person.id === driver?.employee_id || !busy.has(person.id))
    .map(person => ({...person, label: person.full_name + ' · ' + person.employee_no}));
  // Pegawai pada data pengemudi tidak dapat diganti, supaya rekap bagi hasil per pengemudi
  // tidak mencampur dua orang. Ganti orang = nonaktifkan, lalu tambah pengemudi baru.
  const person = driver ? `<div class="field full"><span>Pegawai</span><strong>${esc(driver.employee_name)}</strong>
    <small class="muted">${esc(driver.employee_no)} · tidak dapat diganti</small></div>`
    : field('Pegawai','employee_id','select',options(people,'id','label'));
  formDialog(driver ? 'Ubah pengemudi' : 'Tambah pengemudi', person +
    field('Nama tampil di tiket (opsional)','name','text',driver && driver.name !== driver.employee_name ? driver.name : '','optional maxlength="100"') +
    field('Motor tetap','unit_id','select',options(units,'id','label',driver?.unit_id)) +
    field('Pengemudi aktif','is_active','checkbox',driver?.is_active ?? true),
  value => send('fleet',{...value,kind:'driver',id,row_version:driver?.row_version}),
  {initial: driver ? {employee_id: driver.employee_id} : {},
    note: driver ? 'Untuk mengganti orang pada motor ini, nonaktifkan pengemudi ini (setelah ia selesai bertugas), lalu tambahkan pengemudi baru. Bagi hasil keduanya tetap terpisah.'
      : 'Kosongkan nama tampil untuk memakai nama pegawai. Pegawai ini juga perlu role Pengemudi Ojek Listrik di Akun Pengguna.'});
}

function fileData(file) {
  if (!file?.size) return Promise.resolve(null);
  if (file.size > 81920) throw new Error('Gambar QRIS maksimal 80 KB.');
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Gambar QRIS tidak dapat dibaca.'));
    reader.readAsDataURL(file);
  });
}

function settingsDialog(data, action, id) {
  if (action === 'edit-route') {
    const route = data.routes.find(item => item.id === id);
    formDialog('Ubah rute ' + route.from_name + ' → ' + route.to_name,
      field('Tarif sekali jalan (Rp)','fare','number',route.fare,'min="100" max="1000000"') +
      field('Perkiraan waktu tempuh (menit)','est_minutes','number',route.est_minutes ?? '','optional min="1" max="180"') +
      field('Detail perjalanan untuk penumpang','instructions','textarea',route.instructions,'optional maxlength="300"') +
      field('Rute aktif','is_active','checkbox',route.is_active) + reasonField(),
    value => send('settings',{...value,id,kind:'route',row_version:route.row_version}),
    {note:'Detail dan perkiraan waktu tampil di halaman pembelian tiket.'});
    return;
  }
  const stop = data.stops.find(item => item.id === id);
  if (action === 'edit-location') {
    const kinds = [{id:'1',name:'Halte keberangkatan'},{id:'0',name:'Titik turun'}];
    const modal = formDialog('Titik ' + stop.name,
      field('Jenis halte','is_pickup','select',options(kinds,'id','name',stop.is_pickup ? '1' : '0')) +
      field('Lintang','latitude','number',stop.latitude ?? '','step="any" min="-90" max="90"') +
      field('Bujur','longitude','number',stop.longitude ?? '','step="any" min="-180" max="180"') +
      field('Radius pindai (meter)','radius_m','number',stop.radius_m,'min="20" max="500"') +
      '<div class="full actions"><button type="button" class="button outlined" data-here>Pakai lokasi HP saya sekarang</button><span class="muted" data-here-status></span></div>' +
      reasonField(),
    value => send('settings',{...value,is_pickup:value.is_pickup === '1',id,kind:'location',row_version:stop.row_version}),
    {note:'Berdirilah tepat di halte, lalu tekan "Pakai lokasi HP saya sekarang". Pengemudi harus berada dalam radius ini saat memindai QR.'});
    const here = modal.querySelector('[data-here]'), message = modal.querySelector('[data-here-status]');
    here.addEventListener('click', async () => {
      here.disabled = true;
      message.textContent = 'Mengambil lokasi…';
      try {
        const fix = await locate(accuracy => { message.textContent = `Mengambil lokasi… akurasi ±${Math.round(accuracy)} m`; });
        modal.querySelector('[name=latitude]').value = fix.latitude.toFixed(7);
        modal.querySelector('[name=longitude]').value = fix.longitude.toFixed(7);
        message.textContent = `Lokasi terisi (akurasi ±${Math.round(fix.accuracy)} m).`;
      } catch (error) { message.textContent = error.message; }
      finally { here.disabled = false; }
    });
    return;
  }
  if (action === 'rotate-qr') {
    formDialog('Ganti kode QR ' + stop.name, reasonField('Alasan mengganti'),
      value => send('settings',{...value,id,kind:'rotate-qr',row_version:stop.row_version},'Kode QR diganti. Cetak ulang QR selesai halte ini.'),
      {submit:'Ganti kode',note:'QR selesai yang tercetak dan QR antre hari ini untuk halte ini langsung tidak berlaku. Layar halte menampilkan QR antre baru sendiri.'});
    return;
  }
  if (action === 'display-key') {
    formDialog('Layar halte ' + stop.name, reasonField('Alasan membuat tautan'),
      async value => {
        const result = await send('settings',{...value,id,kind:'display-key',row_version:stop.row_version},'Tautan layar halte dibuat.');
        const link = new URL('/ojek/layar.html',location.origin);
        link.searchParams.set('halte',result.stop_id);
        link.hash = 'k=' + result.key;
        const modal = qrDialog('Tautan layar ' + stop.name, link.href,
          'Buka tautan ini sekali di tablet atau TV halte, lalu simpan sebagai penanda. Tautan hanya ditampilkan sekarang.', false);
        modal.querySelector('.ojek-qr').insertAdjacentHTML('beforeend',`<input class="ojek-link" readonly value="${esc(link.href)}" aria-label="Tautan layar halte"><button type="button" class="button primary" data-copy>Salin tautan</button>`);
        modal.querySelector('[data-copy]').addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(link.href); toast('Tautan disalin.'); }
          catch { modal.querySelector('.ojek-link').select(); }
        });
      },
      {submit:stop.display_ready ? 'Buat tautan baru' : 'Buat tautan',
        note:(stop.display_ready ? 'Tautan lama langsung tidak berlaku. ' : '') + 'Layar menampilkan QR antre hari ini dan antrean pengemudi, tanpa data uang.'});
  }
}

function tripDialog(data, action, id) {
  const order = (data.orders || data.items).find(item => item.id === id);
  const {from_stop_id,row_version} = order;
  const payload = {action,order_id:id,stop_id:action === 'arrive' ? data.stop || from_stop_id : from_stop_id,row_version};
  const apply = message => value => send('operations',{...payload,...value},message);
  if (action === 'confirm-qr') {
    formDialog('Konfirmasi QRIS · ' + order.ticket,
      field('Nominal diterima (Rp)','paid_amount','number','','min="100" max="1000000"') +
      field('Referensi transaksi QRIS','reference','text','','maxlength="100"'),
    apply('Pembayaran tercatat. Pengemudi terdepan langsung ditugaskan.'),{submit:'Catat pembayaran', note:'Cocokkan transaksi masuk di akun merchant resmi. Tarif tiket ' + rupiah(order.fare) + '.'});
  }
  if (action === 'cancel') formDialog('Batalkan ' + order.ticket,reasonField('Alasan pembatalan'),apply('Tiket dibatalkan.'),
    {submit:'Batalkan tiket',note:order.driver_id ? order.driver_name + ' kembali ke urutannya semula.' : ''});
  if (action === 'depart') {
    formDialog('Berangkatkan tanpa pindai · ' + order.ticket,reasonField('Alasan (mis. HP penumpang mati)'),apply('Perjalanan dimulai.'),
      {submit:'Berangkatkan',note:order.driver_name + ' · ' + order.plate_no + ' · ' + order.to_name + '. Alasannya tercatat di Riwayat Aktivitas.'});
  }
  if (action === 'reassign') {
    formDialog('Alihkan pengemudi · ' + order.ticket,reasonField('Alasan (mis. pengemudi tidak ada di halte)'),apply('Tiket dialihkan ke pengemudi berikutnya.'),
      {submit:'Alihkan',note:order.driver_name + ' keluar dari antrean (Istirahat) dan harus memindai QR antre lagi.'});
  }
  if (action === 'present') {
    formDialog('Penumpang sudah di halte · ' + order.ticket,'<p class="full">Tiket kembali mendapat pengemudi terdepan.</p>',
      apply('Tiket kembali menunggu pengemudi.'),{submit:'Lanjutkan'});
  }
  if (action === 'arrive') {
    formDialog('Selesaikan tanpa pindai · ' + order.ticket,reasonField('Alasan (mis. GPS tidak dapat dibaca)'),apply('Perjalanan ditandai selesai.'),
      {submit:'Tandai selesai',note:order.driver_name + ' · ' + order.to_name + '. Pengemudi tetap harus memindai QR antre untuk masuk antrean lagi.'});
  }
}

function driverDialog(data, action, id) {
  const driver = [...data.queue,...data.parked].find(item => item.id === id);
  const apply = value => send('operations',{...value,action,driver_id:id,stop_id:data.stop,row_version:driver.row_version});
  if (action === 'relocate') {
    const stops = data.stops.filter(stop => stop.is_pickup && stop.id !== data.stop);
    formDialog('Pindah halte · ' + driver.unit_code,
      field('Halte tujuan','to_stop_id','select',options(stops)) + reasonField(),apply,{submit:'Pindahkan motor'});
    return;
  }
  const pickup = data.stops.find(stop => stop.id === data.stop)?.is_pickup;
  const states = ['BREAK','CHARGING','SERVICE','OFF_DUTY',...(pickup ? ['READY'] : [])]
    .filter(state => state !== driver.state).map(state => ({id:state,name:labels[state]}));
  formDialog('Status · ' + driver.name,field('Status','state','select',options(states)) + reasonField(),apply);
}

async function cameraBadge(form) {
  const code = await scanQr('Pindai kartu pengemudi','Arahkan kamera ke kartu QR cadangan pengemudi.',
    value => /^OJ-[0-9A-F]{8}-[0-9A-F]{3}$/i.test(value));
  if (!code || !form.isConnected) return;
  form.elements.badge_code.value = code;
  if (form.elements.reason.value.trim()) form.requestSubmit();
  else form.elements.reason.focus();
}

export function bindOjekPage() {
  const root = document.querySelector('[data-ojek-page]');
  if (!root || latest?.route !== root.dataset.ojekPage) return;
  const {route,data,params} = latest;
  if (route === 'ojek-driver') {
    // Getar singkat saat ada penumpang baru untuk pengemudi ini.
    const current = data.order?.status === 'WAITING' ? data.order.id : null;
    if (current && lastOrderId !== undefined && current !== lastOrderId) {
      navigator.vibrate?.([200,100,200]);
      toast('Penumpang baru: ' + data.order.ticket + '. Temui penumpang lalu pindai QR tiketnya.');
    }
    lastOrderId = current;
  }
  const checkIn = root.querySelector('[data-ojek-checkin]');
  checkIn?.addEventListener('submit',async event => {
    event.preventDefault();
    const submit = checkIn.querySelector('[type=submit]');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await send('operations',{action:'check-in',stop_id:data.stop,badge_code:checkIn.elements.badge_code.value,
        reason:checkIn.elements.reason.value},'Pengemudi masuk antrean.');
    } catch (error) {
      toast(error.message,true);
      submit.disabled = false;
    }
  });
  root.querySelector('[data-ojek-filter]')?.addEventListener('submit',event => {
    event.preventDefault();
    go(route,Object.fromEntries(new FormData(event.currentTarget)));
  });
  root.addEventListener('click',async event => {
    const control = event.target.closest('[data-ojek-action]');
    if (!control || control.disabled) return;
    const id = control.dataset.id, action = control.dataset.ojekAction;
    try {
      if (action === 'reload') refresh();
      if (action === 'stop') go(route,{stop:id});
      if (action === 'page') go(route,{...Object.fromEntries(params),page:id});
      if (action === 'scan') await cameraBadge(checkIn);
      if (action.startsWith('me-')) {
        control.disabled = true;
        try { await driverAction(action, data); } finally { control.disabled = false; }
      }
      if (action === 'self-state') await selfState(id);
      if (['edit-unit','edit-driver'].includes(action)) fleetDialog(data,action,id);
      if (['edit-stop','edit-route','edit-location','rotate-qr','display-key'].includes(action)) {
        if (action === 'edit-stop') stopDialog(data,id);
        else settingsDialog(data,action,id);
      }
      if (['driver-state','relocate'].includes(action)) driverDialog(data,action,id);
      if (['confirm-qr','cancel','depart','reassign','present','arrive'].includes(action)) tripDialog(data,action,id);
      if (action === 'badge') {
        const driver = data.drivers.find(item => item.id === id);
        qrDialog(driver.name,driver.badge_code,'Kartu cadangan: petugas memindainya di Operasional Halte bila HP pengemudi bermasalah.');
      }
      if (action === 'stop-qr') {
        const link = new URL('/ojek/',location.origin);
        link.searchParams.set('halte',id);
        qrDialog(data.stops.find(item => item.id === id).name,link.href,'QR tetap untuk penumpang. Pasang di self-kiosk dan titik strategis dekat halte.');
      }
      if (action === 'finish-qr') {
        const stop = data.stops.find(item => item.id === id);
        qrDialog('QR selesai · ' + stop.name,stop.finish_qr,'Cetak dan tempel di halte ' + stop.name + '. Pengemudi memindainya saat penumpang sudah diantar; lokasi HP juga diperiksa.',false);
      }
      if (action === 'checkin-qr') {
        const stop = data.stops.find(item => item.id === id);
        qrDialog('QR antre ' + stop.name + ' · ' + formatDate(data.day),stop.checkin_qr,'Cadangan bila layar halte mati. Hanya berlaku hari ini; besok gunakan QR baru.',false);
      }
      if (action === 'arrive-move') {
        const move = data.moves.find(item => item.id === id);
        formDialog('Tiba · ' + move.unit_code,field('Pengemudi siap dan masuk antrean halte ini','requeue','checkbox',true),
          value => send('operations',{...value,action,move_id:id,stop_id:data.stop,row_version:move.row_version}),{submit:'Tandai tiba'});
      }
      if (action === 'cancel-move') {
        const move = data.moves.find(item => item.id === id);
        formDialog('Batalkan perpindahan · ' + move.unit_code,reasonField('Alasan pembatalan'),
          value => send('operations',{...value,action,move_id:id,stop_id:data.stop,row_version:move.row_version},'Perpindahan dibatalkan.'),
          {submit:'Batalkan perpindahan',note:'Motor kembali tercatat di ' + move.from_name + ' dengan status Istirahat.'});
      }
      if (action === 'refund') {
        const order = data.refund_queue.find(item => item.id === id);
        formDialog('Pengembalian · ' + order.ticket,field('Referensi pengembalian','reference','text','','maxlength="100"'),
          value => send('finance',{...value,order_id:id,row_version:order.row_version}),
          {note:'Catat setelah pengembalian ' + rupiah(order.fare) + ' berhasil pada layanan pembayaran.',submit:'Catat pengembalian'});
      }
      if (action === 'export') {
        control.disabled = true;
        try {
          const filters = new URLSearchParams(params);
          filters.set('export','1');
          const file = await api('ojek/finance?' + filters);
          const url = URL.createObjectURL(new Blob(['\uFEFF',file.csv],{type:'text/csv;charset=utf-8'}));
          const link = Object.assign(document.createElement('a'),{href:url,download:file.filename});
          link.click();
          setTimeout(() => URL.revokeObjectURL(url),1000);
        } finally { control.disabled = false; }
      }
    } catch (error) { toast(error.message,true); }
  });

  if (autoRefresh[route]) {
    // Jangan menimpa halaman saat dialog terbuka atau pengguna sedang mengetik.
    const typing = () => root.contains(document.activeElement) && document.activeElement.matches('input,textarea,select');
    const rerender = async () => {
      if (!root.isConnected) return;
      if (!document.hidden && !typing() && !document.querySelector('dialog[open]')) {
        try {
          const html = await loadOjekPage(route,true);
          if (!root.isConnected) return;
          if (!typing() && !document.querySelector('dialog[open]')) {
            root.outerHTML = html;
            bindOjekPage();
            return;
          }
        } catch { /* Tampilan terakhir tetap ada; muat ulang manual tetap tersedia. */ }
      }
      setTimeout(rerender,autoRefresh[route] * 1000);
    };
    setTimeout(rerender,autoRefresh[route] * 1000);
  }
}

function stopDialog(data, id) {
  const stop = data.stops.find(item => item.id === id);
  formDialog('Layanan ' + stop.name,
    field('Jam buka WITA','opens_at','time',stop.opens_at) + field('Jam tutup WITA','closes_at','time',stop.closes_at) +
    field('Kapasitas antrean penumpang','waiting_limit','number',stop.waiting_limit,'min="1" max="100"') +
    field('Batas waktu menjemput (menit)','pickup_timeout_min','number',stop.pickup_timeout_min,'min="3" max="60"') +
    field('Nama merchant QRIS','merchant_name','text',stop.merchant_name,'optional maxlength="100"') +
    field('Gambar QRIS resmi (PNG/JPEG, maks. 80 KB)','image','file','','optional accept="image/png,image/jpeg"') +
    field('Petunjuk titik jemput untuk penumpang','directions','textarea',stop.directions,'maxlength="300"') +
    field('Buka pemesanan','booking_open','checkbox',stop.booking_open) + reasonField(),
  async ({image,...value}) => send('settings',{...value,id,kind:'stop',qris_image:await fileData(image),row_version:stop.row_version}),
  {note:'Kapasitas antrean = penumpang yang belum berangkat: tiket yang sedang dibayar, penumpang lunas yang menunggu pengemudi, dan yang sedang dijemput. Bila penuh, tiket baru tidak dijual. Lewat batas waktu menjemput, penumpang dapat meminta pengemudi lain dan pengemudi dapat menandai penumpang tidak datang. Tiket yang sudah terbit menyimpan tarif saat pemesanan.'});
}
