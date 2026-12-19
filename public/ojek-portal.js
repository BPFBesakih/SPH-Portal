import {api, permitted, post, refresh} from './api.js';
import {badge, dialog, empty, esc, field, formDialog, formatDate, formatTime, icon, localToday, number, options, toast} from './ui.js';
import {encodeQR} from './vendor/qr.js';

export const ojekNav = [
  ['ojek','Operasional Halte','location','ojek.operations.manage'],
  ['ojek-history','Perjalanan','log','ojek.operations.manage'],
  ['ojek-fleet','Pengemudi & Armada','idcard','ojek.settings.manage'],
  ['ojek-settings','Halte, Rute & Tarif','sliders','ojek.settings.manage'],
  ['ojek-finance','Pembayaran & Bagi Hasil','wallet','ojek.finance.manage']
];
export const ojekRoutes = ojekNav.map(([route]) => route);
export const ojekTitles = Object.fromEntries(ojekNav.map(([route,title]) => [route,title]));
export const ojekDefaultRoute = () => ojekNav.find(entry => permitted(entry[3]))?.[0];
const path = route => 'ojek/' + ({ojek: 'operations'}[route] || route.slice(5));
const labels = {
  PENDING_PAYMENT: 'Menunggu pembayaran', WAITING: 'Menunggu berangkat', IN_TRIP: 'Dalam perjalanan',
  COMPLETED: 'Selesai', CANCELLED: 'Dibatalkan', EXPIRED: 'Kedaluwarsa', PAID: 'Lunas', UNPAID: 'Belum bayar',
  REFUND_PENDING: 'Pengembalian tertunda', REFUNDED: 'Dana dikembalikan', READY: 'Siap', BREAK: 'Istirahat',
  CHARGING: 'Isi daya', SERVICE: 'Servis', OFF_DUTY: 'Selesai bertugas', RELOCATING: 'Pindah halte',
  OPEN: 'Pemesanan terbuka', CLOSED: 'Pemesanan tutup', OUTSIDE_HOURS: 'Di luar jam layanan', FULL: 'Antrean penuh'
};
const status = value => badge(({READY:'ACTIVE',PAID:'ACTIVE',WAITING:'IN_PROGRESS',REFUND_PENDING:'IN_PROGRESS',
  EXPIRED:'CANCELLED',OPEN:'ACTIVE'})[value] || value, labels[value] || value);
const rupiah = value => 'Rp' + number(value);
const moment = value => value ? formatDate(value) + ' ' + formatTime(value) : '—';
const routeLabel = order => esc(order.from_name) + ' → ' + esc(order.to_name);
const act = (label, action, id = '', primary = false, disable = false) =>
  `<button type="button" class="button ${primary ? 'primary' : 'outlined'}" data-ojek-action="${action}" data-id="${esc(id)}" ${disable ? 'disabled' : ''}>${esc(label)}</button>`;
const cell = value => '<td>' + value + '</td>';
const row = values => '<tr>' + values.map(cell).join('') + '</tr>';
const actions = (...buttons) => '<div class="actions ojek-actions">' + buttons.join('') + '</div>';
const table = (headers, rows, placeholder) => rows.length ? `<div class="table-wrap"><table><thead><tr>
  ${headers.map(name => `<th scope="col">${esc(name)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : empty(placeholder, '', 'map');
const section = (title, content, tools = '') => `<section class="card ojek-card"><header class="card-header"><h2>${esc(title)}</h2>${tools}</header>${content}</section>`;
let latest;

function operationPage(data) {
  const stop = data.stops.find(item => item.id === data.stop);
  const firstOrder = data.orders.find(order => order.status === 'WAITING');
  const firstDriver = data.queue[0];
  const pending = data.orders.filter(order => order.status === 'PENDING_PAYMENT');
  const waiting = data.orders.filter(order => order.status === 'WAITING');
  const traveling = data.orders.filter(order => order.status === 'IN_TRIP');
  const pickers = data.stops.map(item => `<button type="button" class="ojek-stop ${item.id === stop.id ? 'selected' : ''}" data-ojek-action="stop" data-id="${esc(item.id)}" aria-pressed="${item.id === stop.id}">
      <strong>${esc(item.name)}</strong>
      ${item.is_pickup ? `<span>${item.ready} siap · ${item.waiting} tiket lunas · ${item.arriving} menuju halte</span>` : '<span>Titik turun</span>'}
    </button>`).join('');
  const warning = stop.is_pickup && stop.ready <= 1
    ? `<div class="notice warning">${icon('incident')}<p><strong>Armada menipis.</strong> ${stop.ready} motor siap di ${esc(stop.name)}.</p></div>` : '';
  const departure = firstOrder ? `<div class="ojek-next"><div><span>Keberangkatan berikutnya</span>
    <strong>${esc(firstOrder.ticket)} · ${esc(firstOrder.to_name)}</strong>
    <p>${firstDriver ? esc(firstDriver.name) + ' · ' + esc(firstDriver.unit_code) : 'Menunggu pengemudi siap'}</p></div>
    ${act('Konfirmasi berangkat', 'depart', firstOrder.id, true, !firstDriver)}</div>` : '';
  const checkIn = stop.is_pickup ? `<form class="ojek-toolbar" data-ojek-checkin>
    <label class="field"><span>Kode pengemudi</span><input name="badge_code" placeholder="Pindai atau masukkan kode" maxlength="40" required autocomplete="off"></label>
    <div class="actions"><button class="button primary" type="submit">Masuk antrean</button>${act('Kamera','scan')}</div>
    </form>` : '';
  const pendingRows = pending.map(order => row([
    esc(order.ticket), esc(order.to_name), rupiah(order.fare), formatTime(order.expires_at),
    actions(act('Konfirmasi QRIS','confirm-qr',order.id,true),act('Batalkan','cancel',order.id))
  ]));
  const waitRows = waiting.map(order => row([
    esc(order.ticket), esc(order.to_name), rupiah(order.fare), formatTime(order.paid_at),
    act('Batalkan','cancel',order.id)
  ]));
  const travelRows = traveling.map(order => row([
    esc(order.ticket), routeLabel(order), esc(order.driver_name) + ' · ' + esc(order.unit_code), formatTime(order.departed_at),
    order.to_stop_id === stop.id ? act('Konfirmasi tiba','arrive',order.id,true) : status('IN_TRIP')
  ]));
  const moveRows = data.moves.map(move => row([
    esc(move.driver_name) + ' · ' + esc(move.unit_code), routeLabel(move), esc(move.reason),
    actions(move.to_stop_id === stop.id ? act('Konfirmasi tiba','arrive-move',move.id,true) : status('RELOCATING'),
      act('Batalkan','cancel-move',move.id))
  ]));
  const queueRows = data.queue.map((driver,index) => row([
    String(index+1), esc(driver.name), esc(driver.unit_code), formatTime(driver.queued_at),
    actions(act('Ubah status','driver-state',driver.id),act('Pindah halte','relocate',driver.id))
  ]));
  const parkedRows = data.parked.map(driver => row([
    esc(driver.name), esc(driver.unit_code), status(driver.state),
    actions(act('Ubah status','driver-state',driver.id),driver.state === 'BREAK' ? act('Pindah halte','relocate',driver.id) : '')
  ]));
  return `<nav class="ojek-stops" aria-label="Pilih halte">${pickers}</nav>${warning}${departure}
    ${stop.is_pickup ? section('Antrean pengemudi', checkIn + table(['Giliran','Pengemudi','Motor','Check-in','Aksi'], queueRows,'Belum ada pengemudi siap')) : ''}
    ${section('Armada di luar antrean',table(['Pengemudi','Motor','Status','Aksi'],parkedRows,'Belum ada motor di luar antrean'))}
    ${stop.is_pickup ? section('Tiket lunas',table(['Tiket','Tujuan','Tarif','Jam lunas','Aksi'],waitRows,'Belum ada tiket lunas')) : ''}
    ${stop.is_pickup ? section('Menunggu pembayaran',table(['Tiket','Tujuan','Tarif','Batas bayar WITA','Aksi'],pendingRows,'Belum ada tiket yang menunggu pembayaran')) : ''}
    ${section('Perjalanan aktif',table(['Tiket','Rute','Pengemudi · Motor','Berangkat','Aksi'],travelRows,'Belum ada perjalanan aktif'))}
    ${section('Perpindahan armada',table(['Pengemudi · Motor','Arah','Alasan','Aksi'],moveRows,'Belum ada perpindahan aktif'))}`;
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
  return dateFilter(params, true) + section('Riwayat tiket', table(
    ['Tiket','Rute','Dibuat (WITA)','Pengemudi · Motor','Perjalanan','Pembayaran','Aksi'],
    data.items.map(order => row([
      esc(order.ticket), routeLabel(order), moment(order.created_at), esc([order.driver_name,order.unit_code].filter(Boolean).join(' · ') || '—'),
      status(order.status) + (order.cancellation_reason ? `<p class="muted">${esc(order.cancellation_reason)}</p>` : ''), status(order.payment_status),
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
  return section('Pengemudi', table(['Nama','Motor','Halte dan status','Aksi'], data.drivers.map(driver => row([
    esc(driver.name),esc(driver.unit_code),(driver.stop_name ? esc(driver.stop_name) + ' · ' : '') + (driver.is_active ? status(driver.state) : badge('INACTIVE')),
    actions(act('Ubah','edit-driver',driver.id), act('QR identitas','badge',driver.id))
  ])), 'Belum ada pengemudi'), act('Tambah pengemudi','edit-driver','',true))
  + section('Armada',table(['Kode motor','Pasangan pengemudi','Status','Aksi'], data.units.map(unit => row([
    esc(unit.code),esc(data.drivers.find(driver => driver.is_active && driver.unit_id === unit.id)?.name || '—'),
    badge(unit.is_active ? 'ACTIVE' : 'INACTIVE'), act('Ubah','edit-unit',unit.id)
  ])), 'Belum ada motor terdaftar'), act('Tambah motor','edit-unit','',true));
}

function settingsPage(data) {
  return section('Halte keberangkatan',table(['Halte','Jam WITA','QRIS dan pemesanan','Aksi'], data.stops.filter(stop => stop.is_pickup).map(stop => row([
    esc(stop.name) + `<p class="muted">${esc(stop.directions)}</p>`, esc(stop.opens_at) + '–' + esc(stop.closes_at),
    status(stop.booking_open ? 'OPEN' : 'CLOSED') + `<p class="muted">${stop.configured ? esc(stop.merchant_name) : 'QRIS belum disetel'}</p>`,
    actions(act('Ubah halte','edit-stop',stop.id),act('QR pemesanan','stop-qr',stop.id))
  ])), 'Belum ada halte'))
  + section('Rute',table(['Arah','Tarif sekali jalan','Status','Aksi'],data.routes.map(route => row([
    routeLabel(route) + (route.instructions ? `<p class="muted">${esc(route.instructions)}</p>` : ''),
    rupiah(route.fare),badge(route.is_active ? 'ACTIVE' : 'INACTIVE'),act('Ubah tarif dan status','edit-route',route.id)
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
      [...data.drivers.map(item => row([esc(item.driver_name),number(item.trips),rupiah(item.gross),rupiah(item.badan_pengelola),rupiah(item.koperasi),rupiah(item.driver)])),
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
  const views = {ojek: operationPage, 'ojek-history': historyPage, 'ojek-fleet': fleetPage,
    'ojek-settings': settingsPage, 'ojek-finance': financePage};
  return `<div class="ojek-workspace" data-ojek-page="${route}">
    <header class="page-heading"><div><h1>${ojekTitles[route]}</h1></div>${route === 'ojek' ? act('Muat ulang','reload') : ''}</header>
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
};

function qrDialog(title, value, instructions = '') {
  const image = encodeQR(value,'svg',{ecc:'medium'});
  const url = URL.createObjectURL(new Blob([image],{type:'image/svg+xml'}));
  const modal = dialog(title,`<div class="ojek-qr">${image}<code>${esc(value)}</code>
    <p>${esc(instructions)}</p><a class="button outlined" href="${url}" download="qr-ojek.svg">Unduh QR</a></div>`);
  modal.addEventListener('close',() => URL.revokeObjectURL(url),{once:true});
}

async function cameraScan(form) {
  const modal = dialog('Pindai QR pengemudi', '<video class="ojek-camera" autoplay playsinline muted></video><p role="status">Menyiapkan kamera…</p>');
  const video = modal.querySelector('video'), notice = modal.querySelector('[role=status]');
  let stream, frame;
  const stop = () => {
    clearTimeout(frame);
    stream?.getTracks().forEach(track => track.stop());
  };
  const onNavigation = () => { if (modal.open) modal.close(); };
  window.addEventListener('hashchange', onNavigation, {once:true});
  window.addEventListener('pagehide', onNavigation, {once:true});
  modal.addEventListener('close', () => {
    stop();
    window.removeEventListener('hashchange', onNavigation);
    window.removeEventListener('pagehide', onNavigation);
  }, {once:true});
  try {
    stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    if (!modal.open || !form.isConnected) { stop(); return; }
    video.srcObject = stream;
    await video.play();
    const assets = new URL(import.meta.url).pathname.startsWith('/portal-static/') ? '../app/' : './';
    const {decodeQR} = await import(new URL(assets + 'vendor/qr-decode.js',import.meta.url).href);
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d',{willReadFrequently:true});
    notice.textContent = 'Arahkan kamera ke QR identitas pengemudi.';
    function scan() {
      if (!modal.open || !form.isConnected) { stop(); return; }
      if (video.readyState >= 2 && video.videoWidth) {
        const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        context.drawImage(video,0,0,canvas.width,canvas.height);
        let code;
        try { code = decodeQR(context.getImageData(0,0,canvas.width,canvas.height)); } catch { /* Wait for a readable frame. */ }
        if (/^OJ-[0-9A-F]{8}-[0-9A-F]{3}$/i.test(code || '')) {
          stop();
          modal.close();
          form.elements.badge_code.value = code;
          form.requestSubmit();
          return;
        }
      }
      frame = setTimeout(scan, 200);
    }
    scan();
  } catch {
    stop();
    notice.textContent = 'Kamera tidak dapat dibuka. Gunakan pemindai eksternal atau masukkan kode pengemudi.';
  }
}

function fleetDialog(data, action, id) {
  if (action === 'edit-unit') {
    const unit = data.units.find(item => item.id === id);
    formDialog(unit ? 'Ubah motor' : 'Tambah motor', field('Kode motor','code','text',unit?.code,'maxlength="40"') +
      field('Motor aktif','is_active','checkbox',unit?.is_active ?? true),
    value => send('fleet',{...value,kind:'unit',id,row_version:unit?.row_version}));
    return;
  }
  const driver = data.drivers.find(item => item.id === id);
  const assigned = new Set(data.drivers.filter(item => item.is_active && item.id !== id).map(item => item.unit_id));
  const units = data.units.filter(unit => unit.id === driver?.unit_id || (unit.is_active && !assigned.has(unit.id)));
  if (!units.length) throw new Error('Tambahkan motor aktif yang belum dipasangkan.');
  formDialog(driver ? 'Ubah pengemudi' : 'Tambah pengemudi',
    field('Nama mitra','name','text',driver?.name,'maxlength="100"') +
    field('Motor tetap','unit_id','select',options(units,'id','code',driver?.unit_id)) +
    field('Pengemudi aktif','is_active','checkbox',driver?.is_active ?? true),
  value => send('fleet',{...value,kind:'driver',id,row_version:driver?.row_version}));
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
    formDialog('Ubah rute dan tarif',
      field('Tarif sekali jalan (Rp)','fare','number',route.fare,'min="100" max="1000000"') +
      field('Petunjuk rute','instructions','textarea',route.instructions,'optional maxlength="300"') +
      field('Rute aktif','is_active','checkbox',route.is_active) + reasonField(),
    value => send('settings',{...value,id,kind:'route',row_version:route.row_version}));
    return;
  }
  const stop = data.stops.find(item => item.id === id);
  formDialog('Pengaturan ' + stop.name,
    field('Jam buka WITA','opens_at','time',stop.opens_at) + field('Jam tutup WITA','closes_at','time',stop.closes_at) +
    field('Kapasitas antrean','waiting_limit','number',stop.waiting_limit,'min="1" max="100"') +
    field('Nama merchant QRIS','merchant_name','text',stop.merchant_name,'optional maxlength="100"') +
    field('Gambar QRIS resmi (PNG/JPEG, maks. 80 KB)','image','file','','optional accept="image/png,image/jpeg"') +
    field('Petunjuk halte','directions','textarea',stop.directions,'maxlength="300"') +
    field('Buka pemesanan','booking_open','checkbox',stop.booking_open) + reasonField(),
  async ({image,...value}) => send('settings',{...value,id,kind:'stop',qris_image:await fileData(image),row_version:stop.row_version}),
  {note:'Tiket yang sudah terbit menyimpan tarif saat pemesanan.'});
}

function tripDialog(data, action, id) {
  const order = (data.orders || data.items).find(item => item.id === id);
  const {from_stop_id,to_stop_id,row_version} = order;
  const payload = {action,order_id:id,stop_id:action === 'arrive' ? to_stop_id : from_stop_id,row_version};
  const apply = value => send('operations',{...payload,...value});
  if (action === 'confirm-qr') {
    formDialog('Konfirmasi QRIS · ' + order.ticket,
      field('Nominal diterima (Rp)','paid_amount','number','','min="100" max="1000000"') +
      field('Referensi transaksi QRIS','reference','text','','maxlength="100"'),
    apply,{submit:'Catat pembayaran', note:'Cocokkan transaksi masuk di akun merchant resmi. Tarif tiket ' + rupiah(order.fare) + '.'});
  }
  if (action === 'cancel') formDialog('Batalkan ' + order.ticket,reasonField('Alasan pembatalan'),apply,{submit:'Batalkan tiket'});
  if (action === 'depart') {
    const driver = data.queue[0];
    if (!driver) throw new Error('Motor siap belum tersedia.');
    formDialog('Berangkat · ' + order.ticket,
      field('Kode naik penumpang','boarding_code','text','','optional inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off"') +
      field('Alasan bila penumpang tidak dapat menunjukkan kode','reason','textarea','','optional maxlength="300"'),
    value => {
      const code = String(value.boarding_code || '').trim(), reason = String(value.reason || '').trim();
      if (!code && !reason) throw new Error('Isi kode naik, atau tulis alasan bila penumpang tidak dapat menunjukkannya.');
      return apply({...value,boarding_code:code,reason,driver_id:driver.id});
    },{submit:'Berangkat',note:driver.name + ' · ' + driver.unit_code + ' · ' + order.to_name +
      '. Kode naik hanya ada di perangkat tamu; tanpa kode, alasannya tercatat di Riwayat Aktivitas.'});
  }
  if (action === 'arrive') {
    const canQueue = data.stops.find(stop => stop.id === to_stop_id)?.is_pickup;
    formDialog('Tiba · ' + order.ticket,
      canQueue ? field('Pengemudi siap dan masuk antrean halte ini','requeue','checkbox',true)
        : '<p>Perjalanan selesai di titik turun.</p>',
    apply,{submit:'Tandai tiba',note:order.to_name});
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

export function bindOjekPage() {
  const root = document.querySelector('[data-ojek-page]');
  if (!root || latest?.route !== root.dataset.ojekPage) return;
  const {route,data,params} = latest;
  const checkIn = root.querySelector('[data-ojek-checkin]');
  checkIn?.addEventListener('submit',async event => {
    event.preventDefault();
    const submit = checkIn.querySelector('[type=submit]');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await send('operations',{action:'check-in',stop_id:data.stop,badge_code:checkIn.elements.badge_code.value},'Pengemudi masuk antrean.');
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
      if (action === 'scan') await cameraScan(checkIn);
      if (['edit-unit','edit-driver'].includes(action)) fleetDialog(data,action,id);
      if (['edit-stop','edit-route'].includes(action)) settingsDialog(data,action,id);
      if (['driver-state','relocate'].includes(action)) driverDialog(data,action,id);
      if (['confirm-qr','cancel','depart','arrive'].includes(action)) tripDialog(data,action,id);
      if (action === 'badge') {
        const driver = data.drivers.find(item => item.id === id);
        qrDialog(driver.name,driver.badge_code,'Tunjukkan QR identitas ini kepada petugas saat masuk antrean.');
      }
      if (action === 'stop-qr') {
        const link = new URL('/ojek/',location.origin);
        link.searchParams.set('halte',id);
        qrDialog(data.stops.find(item => item.id === id).name,link.href,'Gunakan QR ini untuk pemesanan dari halte tersebut.');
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

  if (route === 'ojek') {
    const rerender = async () => {
      if (!root.isConnected) return;
      if (!document.hidden && !root.contains(document.activeElement) && !document.querySelector('dialog[open]')) {
        try {
          const html = await loadOjekPage(route,true);
          if (!root.isConnected) return;
          if (!root.contains(document.activeElement) && !document.querySelector('dialog[open]')) {
            root.outerHTML = html;
            bindOjekPage();
            return;
          }
        } catch { /* Keep the last view available for a manual refresh. */ }
      }
      setTimeout(rerender,12000);
    };
    setTimeout(rerender,12000);
  }
}
