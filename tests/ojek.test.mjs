import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createLeaveFixture} from './helpers/leave-fixture.mjs';
import {insert,one} from '../supabase/functions/_shared/portal/db.mjs';
import {handleOjekBooking} from '../site-info/lib/ojek-booking.mjs';

const source = readFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),'utf8')
  .replace(/import \{ withSupabase \} from "npm:[^"]+";/,'const withSupabase=(_options,handler)=>handler;')
  .replace(/import postgres from "npm:[^"]+";/,'const postgres=()=>{throw new Error("no remote database")};');
const {routeOperation,__ojek} = await import('data:text/javascript;base64,' +
  Buffer.from(source + '\nexport {routeOperation,__ojek};').toString('base64'));

// Titik uji (bukan koordinat lapangan): Padma Bhuana ±220 m di utara Manik Mas.
const MANIK = {latitude:-8.37,longitude:115.45};
const PADMA = {latitude:-8.368,longitude:115.45};
const near = (point, extra = {}) => ({latitude:point.latitude + 0.0001,longitude:point.longitude,accuracy:12,age_ms:1500,...extra});

test('Ojek Listrik: pengemudi antre lewat QR + GPS, tiket lunas langsung dapat pengemudi, selesai di Padma Bhuana',async () => {
  const {atomic,db,pg,actors} = await createLeaveFixture();
  try {
    const actor = async (code, scope = 'ALL', employee = null) => {
      const id = randomUUID();
      await pg.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
      const user = await insert(db,'users',{id,username:'ojek-' + id,employee_id:employee,status:'ACTIVE',must_change_password:0});
      const role = await one(db,'SELECT id FROM roles WHERE code=?',code);
      await insert(db,'user_roles',{user_id:id,role_id:role.id,scope_kind:scope});
      return user;
    };
    const employee = async (key, name) => {
      await insert(db,'employees',{id:'employee-' + key,employee_no:'OJ-' + key,full_name:name,employment_status:'Pegawai Kontrak (PKWT)',
        is_active:1,joined_on:'2020-01-01'});
      return 'employee-' + key;
    };
    const admin = await actor('SUPER_ADMIN'), operator = await actor('OJEK_PETUGAS'),
      finance = await actor('OJEK_KEUANGAN'), scoped = await actor('OJEK_PETUGAS','SELF');
    const wayan = await actor('OJEK_PENGEMUDI','SELF',await employee('wayan','Wayan Uji'));
    const made = await actor('OJEK_PENGEMUDI','SELF',await employee('made','Made Uji'));
    const nyoman = await actor('OJEK_PENGEMUDI','SELF',await employee('nyoman','Nyoman Uji'));
    const unlinkedEmployee = await employee('ketut','Ketut Uji');
    const unlinked = await actor('OJEK_PENGEMUDI','SELF',unlinkedEmployee);
    const privateCall = (user,path,body,query='') => atomic(db => routeOperation({
      db,user,path,body,method:body ? 'POST' : 'GET',query
    }));
    const denied = (promise,status) => assert.rejects(promise,error => error.status === status);
    const ctx = stop => privateCall(operator,'ojek/operations',null,'stop=' + stop);
    const fleet = body => privateCall(admin,'ojek/fleet',body);
    const settings = body => privateCall(admin,'ojek/settings',body);
    const operate = body => privateCall(operator,'ojek/operations',body);
    const drive = (user,body) => privateCall(user,'ojek/driver',body);
    const view = user => privateCall(user,'ojek/driver');

    const origin = 'https://portal.example.test';
    const guest = async (operation,body,ip = '203.0.113.20') => {
      const request = new Request(origin + '/api/ojek-booking/' + operation,{
        method:'POST',headers:{'Origin':origin,'CF-Connecting-IP':ip,'Content-Type':'application/json'},
        body:JSON.stringify(body)
      });
      const response = await handleOjekBooking(request,{
        PORTAL_ORIGIN:origin,SUPABASE_URL:'https://test.supabase.co',SUPABASE_SECRET_KEY:'fixture-secret'
      },async (url,options) => {
        assert.equal(url,'https://test.supabase.co/functions/v1/portal-api');
        const input = JSON.parse(options.body);
        assert.equal(input.action,'ojek-booking');
        assert.equal(options.headers.apikey,'fixture-secret');
        const allowed = await atomic(tx => __ojek.takeOjekBookingSlot(tx,input.operation,input.client_ip));
        assert(allowed);
        try {
          const result = await atomic(tx => __ojek.publicOjekBooking(tx,input.operation,input.body,input.client_ip));
          return Response.json({ok:true,result});
        } catch(error) {
          return Response.json({ok:false,error:error.message},{status:error.status || 503});
        }
      });
      assert.equal(response.headers.get('cache-control'),'no-store');
      return {status:response.status,body:await response.json()};
    };

    // Akses
    assert((await privateCall(admin,'portal/me')).permissions.includes('ojek.settings.manage'));
    assert.deepEqual((await privateCall(wayan,'portal/me')).permissions.filter(code => code.startsWith('ojek.')),['ojek.driver.use']);
    assert(!(await privateCall(scoped,'portal/me')).permissions.some(code => code.startsWith('ojek.')));
    await denied(privateCall(scoped,'ojek/operations'),403);
    await denied(privateCall(actors.employee,'ojek/operations'),403);
    await denied(privateCall(actors.employee,'ojek/driver'),403);
    await denied(privateCall(wayan,'ojek/operations'),403);
    await denied(privateCall(wayan,'ojek/dashboard'),403);
    await denied(privateCall(operator,'ojek/settings'),403);
    await denied(privateCall(operator,'ojek/finance'),403);
    await denied(privateCall(finance,'ojek/operations'),403);
    await denied(privateCall(operator,'ojek/dashboard',{}),405);
    for (const role of ['anon','authenticated','service_role']) {
      const {rows} = await pg.query("SELECT has_table_privilege($1,'portal.ojek_orders','SELECT,INSERT,UPDATE,DELETE') allowed",[role]);
      assert.equal(rows[0].allowed,false);
    }
    const {rows:protectedTables} = await pg.query("SELECT count(*)::int count FROM pg_tables WHERE schemaname='portal' AND tablename LIKE 'ojek_%' AND rowsecurity");
    assert.equal(protectedTables[0].count,7);

    // Halte, rute, armada
    let config = await settings();
    assert.deepEqual(config.routes.map(route => [route.id,route.is_active]),
      [['manik-mas-padma-bhuana',1],['manik-mas-batu-madeg',0],['manik-mas-pedarman',0],['padma-bhuana-manik-mas',0]]);
    assert.deepEqual(config.stops.filter(stop => stop.is_pickup).map(stop => stop.id),['manik-mas']);
    assert(config.stops.every(stop => !('qr_secret' in stop)));
    assert.equal((await guest('context',{stop_id:'manik-mas'})).body.stops[0].status,'CLOSED');
    const qr = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WKZwAAAAASUVORK5CYII=';
    const stopOf = id => config.stops.find(stop => stop.id === id);
    const service = (extra = {}) => settings({kind:'stop',id:'manik-mas',row_version:stopOf('manik-mas').row_version,booking_open:true,
      opens_at:'00:00',closes_at:'23:59',waiting_limit:3,pickup_timeout_min:10,merchant_name:'Merchant uji',qris_image:qr,
      directions:'Di sebelah halte shuttle bus.',reason:'Uji operasional',...extra});
    await assert.rejects(service(),/Atur titik lokasi halte sebelum/);
    const locate = async (id,point) => {
      const row = (await settings()).stops.find(stop => stop.id === id);
      await settings({kind:'location',id,row_version:row.row_version,latitude:String(point.latitude),longitude:point.longitude,
        radius_m:60,is_pickup:id === 'manik-mas',reason:'Titik uji'});
    };
    await locate('manik-mas',MANIK);
    config = await settings();
    // Rute aktif bawaan menuju Padma Bhuana belum boleh dijual sebelum titik Padma Bhuana diatur.
    await assert.rejects(service(),/titik lokasi halte tujuan/);
    await locate('padma-bhuana',PADMA);
    config = await settings();
    await service();
    // Lapisan kedua: bila titik tujuan hilang (mis. diubah langsung di basis data), rutenya tidak dijual.
    await pg.query("UPDATE portal.ojek_stops SET latitude=NULL,longitude=NULL WHERE id='padma-bhuana'");
    assert.deepEqual((await guest('context',{stop_id:'manik-mas'})).body.routes,[]);
    assert.equal((await guest('book',{stop_id:'manik-mas',route_id:'manik-mas-padma-bhuana',token:randomUUID()})).status,409);
    await pg.query("UPDATE portal.ojek_stops SET latitude=$1,longitude=$2 WHERE id='padma-bhuana'",[PADMA.latitude,PADMA.longitude]);
    const batu = config.routes.find(route => route.id === 'manik-mas-batu-madeg');
    await assert.rejects(settings({kind:'route',id:batu.id,row_version:batu.row_version,fare:15000,is_active:true,reason:'Uji'}),
      /Atur titik lokasi Batu Madeg/);
    const main = config.routes.find(route => route.id === 'manik-mas-padma-bhuana');
    await settings({kind:'route',id:main.id,row_version:main.row_version,fare:10000,is_active:true,est_minutes:'7',
      instructions:'Lewat jalur motor.',reason:'Detail perjalanan'});
    config = await settings();
    const manik = stopOf('manik-mas'), padma = stopOf('padma-bhuana');
    assert.match(manik.checkin_qr,new RegExp('^SPHOJEK\\|ANTRE\\|manik-mas\\|' + config.day + '\\|[a-f0-9]{20}$'));
    assert.match(padma.finish_qr,/^SPHOJEK\|SELESAI\|padma-bhuana\|[a-f0-9]{20}$/);
    assert.equal(padma.checkin_qr,null);

    await fleet({kind:'unit',code:'M-01',plate_no:'dk 1234  ab',is_active:true});
    await fleet({kind:'unit',code:'M-02',plate_no:'DK 5678 CD',is_active:true});
    await fleet({kind:'unit',code:'M-03',plate_no:'DK 9012 EF',is_active:true});
    await assert.rejects(fleet({kind:'unit',code:'M-04',plate_no:'DK 1234 AB',is_active:true}),/sudah terdaftar/);
    await assert.rejects(fleet({kind:'unit',code:'M-05',plate_no:'??',is_active:true}),/pelat tidak valid/);
    const units = (await fleet()).units;
    assert.equal(units[0].plate_no,'DK 1234 AB');
    await fleet({kind:'driver',employee_id:wayan.employee_id,unit_id:units[0].id,is_active:true});
    await fleet({kind:'driver',employee_id:made.employee_id,unit_id:units[1].id,is_active:true});
    await fleet({kind:'driver',employee_id:nyoman.employee_id,unit_id:units[2].id,is_active:true,name:'Bli Nyoman'});
    await assert.rejects(fleet({kind:'driver',employee_id:wayan.employee_id,unit_id:units[2].id,is_active:true}),/sudah menjadi pengemudi/);
    let roster = (await fleet()).drivers;
    // Pegawai pada data pengemudi terkunci supaya bagi hasil dua orang tidak tercampur.
    const bli = roster.find(driver => driver.name === 'Bli Nyoman');
    await assert.rejects(fleet({kind:'driver',id:bli.id,row_version:bli.row_version,employee_id:unlinkedEmployee,unit_id:units[2].id,
      is_active:true}),/tidak dapat diganti/);
    await assert.rejects(pg.query('UPDATE portal.ojek_drivers SET employee_id=$1 WHERE id=$2',[unlinkedEmployee,bli.id]),/tidak boleh diganti/);
    await fleet({kind:'driver',id:bli.id,row_version:bli.row_version,employee_id:bli.employee_id,unit_id:units[2].id,is_active:true,name:'Bli Nyoman'});
    roster = (await fleet()).drivers;
    assert.deepEqual(roster.map(driver => driver.name).sort(),['Bli Nyoman','Made Uji','Wayan Uji']);
    assert((await fleet()).employees.some(row => row.id === wayan.employee_id));
    assert.deepEqual(await view(unlinked),{driver:null,linked:true});
    await assert.rejects(drive(unlinked,{action:'check-in',qr:manik.checkin_qr,location:near(MANIK)}),/belum dipasangkan/);

    // Layar halte: tanpa login, memakai tautan rahasia
    const key = (await settings({kind:'display-key',id:'manik-mas',row_version:(await settings()).stops[0].row_version,reason:'Pasang TV halte'})).key;
    assert.match(key,/^[a-f0-9]{64}$/);
    assert.equal((await guest('display',{stop_id:'manik-mas',key:'0'.repeat(64)})).status,403);
    let board = (await guest('display',{stop_id:'manik-mas',key})).body;
    assert.equal(board.checkin_qr,manik.checkin_qr);
    assert.deepEqual(board.queue,[]);

    // Antre: QR hari ini + GPS di sekitar Manik Mas
    const checkIn = (user,location = near(MANIK),code = manik.checkin_qr) => drive(user,{action:'check-in',qr:code,location});
    await assert.rejects(checkIn(wayan,near(MANIK),padma.finish_qr),/QR selesai/);
    await assert.rejects(checkIn(wayan,near(MANIK),manik.checkin_qr.replace(config.day,'2000-01-01')),/sudah berganti/);
    await assert.rejects(checkIn(wayan,near(MANIK),manik.checkin_qr.slice(0,-1) + (manik.checkin_qr.endsWith('0') ? '1' : '0')),/tidak berlaku/);
    await assert.rejects(checkIn(wayan,near(PADMA)),/m dari Wantilan Manik Mas/);
    await assert.rejects(checkIn(wayan,near(MANIK,{accuracy:180})),/Akurasi lokasi/);
    await assert.rejects(checkIn(wayan,{latitude:MANIK.latitude}),/Lokasi HP belum didapat/);
    await checkIn(wayan);
    assert.equal((await checkIn(wayan)).already,true);
    await checkIn(made);
    let mine = await view(made);
    assert.equal(mine.driver.state,'READY');
    assert.equal(mine.position,2);
    board = (await guest('display',{stop_id:'manik-mas',key})).body;
    assert.deepEqual(board.queue.map(driver => [driver.name,driver.plate_no]),[['Wayan Uji','DK 1234 AB'],['Made Uji','DK 5678 CD']]);

    // Pesan: satu kartu rute dengan detail, motor siap terlihat sebelum membayar
    const context = (await guest('context',{stop_id:'manik-mas'})).body;
    assert.equal(context.stops[0].ready,2);
    assert.deepEqual(context.routes.map(route => [route.destination,route.est_minutes,route.instructions]),[['Padma Bhuana',7,'Lewat jalur motor.']]);
    const booking = {stop_id:'manik-mas',route_id:'manik-mas-padma-bhuana',token:randomUUID(),fare:1};
    const first = (await guest('book',booking)).body;
    assert.equal(first.fare,10000);
    assert.equal(first.qris_image,qr);
    assert.equal(first.boarding_code,undefined);
    assert.equal((await guest('book',booking)).body.ticket,first.ticket);
    assert.equal((await guest('status',{token:randomUUID()})).status,404);
    const secondBooking = {...booking,token:randomUUID()}, thirdBooking = {...booking,token:randomUUID()};
    const second = (await guest('book',secondBooking)).body, third = (await guest('book',thirdBooking)).body;
    assert.equal((await guest('book',{...booking,stop_id:'padma-bhuana',token:randomUUID()})).status,404);
    // Tiket yang sedang dibayar memegang kursi, jadi pembayaran berdekatan tidak melampaui kapasitas.
    assert.equal((await guest('context',{stop_id:'manik-mas'})).body.stops[0].status,'FULL');
    assert.equal((await guest('book',{...booking,token:randomUUID()})).status,409);

    let screen = await ctx('manik-mas');
    const pick = (view,ticket) => view.orders.find(item => item.ticket === ticket);
    const payload = (entry,action,more={}) => ({action,order_id:entry.id,stop_id:entry.from_stop_id,row_version:entry.row_version,...more});
    const pay = async (ticket,reference,amount=10000) => operate(payload(pick(await ctx('manik-mas'),ticket),'confirm-qr',{reference,paid_amount:amount}));
    await denied(pay(first.ticket,'QR-A',12000),422);
    await pay(first.ticket,'QR-A');
    await denied(pay(second.ticket,'qr-a'),409);
    await pay(second.ticket,'QR-B');
    await pay(third.ticket,'QR-C');

    // Lunas → QR sekali pakai + nama pengemudi sesuai urutan + nomor pelat
    let ticket1 = (await guest('status',{token:booking.token})).body;
    assert.equal(ticket1.status,'WAITING');
    assert.deepEqual([ticket1.driver_name,ticket1.plate_no],['Wayan Uji','DK 1234 AB']);
    assert.equal(ticket1.boarding_qr,`SPHOJEK|TIKET|${first.ticket}|${ticket1.boarding_code}`);
    const ticket2 = (await guest('status',{token:secondBooking.token})).body;
    assert.deepEqual([ticket2.driver_name,ticket2.plate_no],['Made Uji','DK 5678 CD']);
    let ticket3 = (await guest('status',{token:thirdBooking.token})).body;
    assert.equal(ticket3.driver_name,undefined);
    assert.equal(ticket3.position,1);
    screen = await ctx('manik-mas');
    assert.equal(pick(screen,first.ticket).boarding_code,undefined);
    assert.equal(screen.queue.length,0);
    // Penumpang yang sedang dijemput tetap memegang kursi sampai berangkat.
    assert.equal((await guest('context',{stop_id:'manik-mas'})).body.stops[0].status,'FULL');

    // Jemput: hanya pengemudi yang ditugaskan, QR hanya sekali pakai
    mine = await view(wayan);
    assert.equal(mine.driver.state,'ASSIGNED');
    assert.equal(mine.order.ticket,first.ticket);
    await assert.rejects(drive(wayan,{action:'pickup',qr:ticket2.boarding_qr}),new RegExp('bukan penumpang Anda'));
    const wrongCode = `SPHOJEK|TIKET|${first.ticket}|${ticket1.boarding_code === '000000' ? '000001' : '000000'}`;
    await assert.rejects(drive(wayan,{action:'pickup',qr:wrongCode}),/Kode naik tidak sesuai/);
    await assert.rejects(drive(wayan,{action:'release'}),/Tunggu penumpang sampai/);
    await drive(wayan,{action:'pickup',qr:ticket1.boarding_qr});
    await assert.rejects(drive(wayan,{action:'pickup',qr:ticket1.boarding_qr}),/Belum ada penumpang/);
    await drive(made,{action:'pickup',ticket:second.ticket.toLowerCase(),code:ticket2.boarding_code});
    assert.equal((await guest('status',{token:booking.token})).body.status,'IN_TRIP');
    // Dua penumpang sudah berangkat: kursinya terbuka lagi.
    assert.equal((await guest('context',{stop_id:'manik-mas'})).body.stops[0].status,'OPEN');

    // Selesai: QR tetap Padma Bhuana + GPS di sekitar Padma Bhuana
    const finish = (user,location = near(PADMA),code = padma.finish_qr) => drive(user,{action:'finish',qr:code,location});
    await assert.rejects(finish(wayan,near(PADMA),manik.checkin_qr),/Ini QR antre/);
    await assert.rejects(finish(wayan,near(MANIK)),/m dari Padma Bhuana/);
    await assert.rejects(checkIn(wayan),/Selesaikan perjalanan/);
    await finish(wayan);
    ticket1 = (await guest('status',{token:booking.token})).body;
    assert.equal(ticket1.status,'COMPLETED');
    assert.equal(ticket1.driver_name,'Wayan Uji');
    const done = await one(db,"SELECT completion_method,completion_distance_m,completion_accuracy_m FROM ojek_orders WHERE ticket_no=?",Number(first.ticket.slice(3)));
    assert.equal(done.completion_method,'SCAN');
    assert(done.completion_distance_m <= 60 && done.completion_accuracy_m === 12);
    mine = await view(wayan);
    assert.equal(mine.driver.state,'RETURNING');
    assert.equal(mine.trips_today,1);

    // Kembali ke Manik Mas lalu pindai ulang: langsung mendapat tiket yang menunggu
    await checkIn(wayan);
    ticket3 = (await guest('status',{token:thirdBooking.token})).body;
    assert.equal(ticket3.driver_name,'Wayan Uji');

    // Penumpang tidak datang: pengemudi melepas tiket setelah batas waktu dan kembali paling depan
    await pg.query("UPDATE portal.ojek_orders SET assigned_at=now()-interval '11 minutes' WHERE ticket_no=$1",[Number(third.ticket.slice(3))]);
    await drive(wayan,{action:'release'});
    ticket3 = (await guest('status',{token:thirdBooking.token})).body;
    assert.equal(ticket3.released,true);
    assert.equal(ticket3.driver_name,undefined);
    await checkIn(nyoman);
    assert.deepEqual((await ctx('manik-mas')).queue.map(driver => driver.name),['Wayan Uji','Bli Nyoman']);
    assert.equal((await guest('present',{token:thirdBooking.token})).body.driver_name,'Wayan Uji');

    // Pengemudi tidak ada di halte: penumpang meminta pengemudi lain setelah batas waktu
    assert.equal((await guest('reassign',{token:thirdBooking.token})).status,409);
    await pg.query("UPDATE portal.ojek_orders SET assigned_at=now()-interval '11 minutes' WHERE ticket_no=$1",[Number(third.ticket.slice(3))]);
    ticket3 = (await guest('reassign',{token:thirdBooking.token})).body;
    assert.deepEqual([ticket3.driver_name,ticket3.plate_no],['Bli Nyoman','DK 9012 EF']);
    assert.equal((await view(wayan)).driver.state,'BREAK');
    const {rows:noShow} = await pg.query("SELECT change_summary FROM portal.audit_events WHERE action='DRIVER_NO_SHOW'");
    assert.equal(JSON.parse(noShow[0].change_summary).reported_by,'PENUMPANG');

    // Petugas: berangkat tanpa pindai dan selesai tanpa pindai wajib beralasan
    let entry = pick(await ctx('manik-mas'),third.ticket);
    await denied(operate(payload(entry,'depart')),422);
    await operate(payload(entry,'depart',{reason:'HP penumpang mati'}));
    entry = pick(await ctx('manik-mas'),third.ticket);
    await denied(operate({...payload(entry,'arrive'),stop_id:'padma-bhuana'}),422);
    await operate({...payload(entry,'arrive'),stop_id:'padma-bhuana',reason:'Sinyal GPS hilang di Padma Bhuana'});
    const {rows:overrides} = await pg.query("SELECT action,reason FROM portal.audit_events WHERE action IN ('DEPART_WITHOUT_CODE','COMPLETE_WITHOUT_SCAN') ORDER BY occurred_at");
    assert.deepEqual(overrides.map(row => row.action),['DEPART_WITHOUT_CODE','COMPLETE_WITHOUT_SCAN']);
    await finish(made);

    // Pembatalan tiket yang sudah ditugaskan: pengemudi kembali ke urutannya
    await checkIn(made);
    await checkIn(nyoman);
    const fourthBooking = {...booking,token:randomUUID()};
    const fourth = (await guest('book',fourthBooking)).body;
    await pay(fourth.ticket,'QR-D');
    assert.equal((await guest('status',{token:fourthBooking.token})).body.driver_name,'Made Uji');
    await operate(payload(pick(await ctx('manik-mas'),fourth.ticket),'cancel',{reason:'Penumpang membatalkan'}));
    assert.deepEqual((await ctx('manik-mas')).queue.map(driver => driver.name),['Made Uji','Bli Nyoman']);

    // Status sendiri dari HP pengemudi
    await drive(nyoman,{action:'state',state:'CHARGING'});
    assert.equal((await view(nyoman)).driver.state,'CHARGING');
    await denied(drive(nyoman,{action:'state',state:'CHARGING'}),409);

    // Dasbor: data uang hanya untuk izin keuangan
    let dash = await privateCall(operator,'ojek/dashboard');
    assert.equal(dash.money,undefined);
    assert.equal(dash.summary.completed,3);
    assert.equal(dash.summary.overrides,2);
    assert.deepEqual(dash.queues[0].drivers.map(driver => driver.name),['Made Uji']);
    dash = await privateCall(finance,'ojek/dashboard');
    assert.deepEqual([dash.money.gross,dash.money.badan_pengelola,dash.money.koperasi,dash.money.driver],[30000,16500,1500,12000]);
    assert.equal(dash.money.refunds_pending,1);

    // Rekap bagi hasil tetap 55/5/40
    let report = await privateCall(finance,'ojek/finance');
    assert.equal(Number(report.receipts.received),40000);
    const wayanShare = report.drivers.find(row => row.driver_name === 'Wayan Uji');
    assert.deepEqual([wayanShare.employee_name,wayanShare.employee_no,wayanShare.badan_pengelola],['Wayan Uji','OJ-wayan',5500]);
    const refund = report.refund_queue[0];
    await privateCall(finance,'ojek/finance',{order_id:refund.id,row_version:refund.row_version,reference:'RETURN-A'});
    assert.equal((await guest('status',{token:fourthBooking.token})).body.payment_status,'REFUNDED');
    assert.match((await privateCall(finance,'ojek/finance',null,'export=1')).csv,/"DK 1234 AB","5500","500","4000"/);
    const history = await privateCall(operator,'ojek/history');
    assert.equal(history.wait_times[0].total,3);

    // Pembayaran terlambat masuk antrean pengembalian dana
    const late = {...booking,token:randomUUID()};
    const lateTicket = (await guest('book',late)).body;
    await pg.query("UPDATE portal.ojek_orders SET expires_at=now()-interval '1 minute' WHERE ticket_no=$1",[Number(lateTicket.ticket.slice(3))]);
    assert.equal((await guest('status',{token:late.token})).body.status,'EXPIRED');
    const lateOrder = (await privateCall(operator,'ojek/history',null,'ticket=' + lateTicket.ticket)).items[0];
    assert.equal((await operate(payload(lateOrder,'confirm-qr',{reference:'QR-LATE',paid_amount:10000}))).refund_pending,true);

    // Ganti kode QR: QR lama halte itu tidak berlaku lagi
    await settings({kind:'rotate-qr',id:'padma-bhuana',row_version:(await settings()).stops.find(stop => stop.id === 'padma-bhuana').row_version,reason:'QR tercetak hilang'});
    assert.notEqual((await settings()).stops.find(stop => stop.id === 'padma-bhuana').finish_qr,padma.finish_qr);

    // Hari baru: antrean dan tiket lunas kemarin yang belum dijemput dikosongkan
    const fifthBooking = {...booking,token:randomUUID()};
    const fifth = (await guest('book',fifthBooking)).body;
    await drive(nyoman,{action:'state',state:'OFF_DUTY'});
    await pay(fifth.ticket,'QR-E');
    assert.equal((await guest('status',{token:fifthBooking.token})).body.driver_name,'Made Uji');
    await pg.query("UPDATE portal.ojek_orders SET paid_at=paid_at-interval '1 day' WHERE ticket_no=$1",[Number(fifth.ticket.slice(3))]);
    await pg.query("UPDATE portal.ojek_drivers SET queued_at=queued_at-interval '1 day'");
    assert.equal((await view(made)).driver.state,'OFF_DUTY');
    assert.deepEqual((await guest('display',{stop_id:'manik-mas',key})).body.queue,[]);
    // Sebelum pengosongan berjalan, Operasional Halte sama dengan Dasbor: tiket kemarin tidak tampil
    screen = await ctx('manik-mas');
    assert(!screen.orders.some(order => order.ticket === fifth.ticket));
    assert.deepEqual([screen.stops[0].waiting,screen.stops[0].assigned],[0,0]);
    dash = await privateCall(operator,'ojek/dashboard');
    assert(![...dash.pickups,...dash.waiting].some(order => order.ticket === fifth.ticket));
    // Pengemudi yang kemarin istirahat tampil Selesai bertugas dan langsung bisa dinonaktifkan
    await pg.query("UPDATE portal.ojek_drivers SET updated_at=updated_at-interval '1 day' WHERE employee_id=$1",[wayan.employee_id]);
    const wayanRow = async () => (await fleet()).drivers.find(driver => driver.employee_id === wayan.employee_id);
    let rested = await wayanRow();
    assert.deepEqual([rested.state,rested.is_active],['OFF_DUTY',1]);
    await fleet({kind:'driver',id:rested.id,row_version:rested.row_version,employee_id:wayan.employee_id,unit_id:rested.unit_id,is_active:false});
    rested = await wayanRow();
    assert.deepEqual([rested.state,rested.is_active],['OFF_DUTY',0]);
    await fleet({kind:'driver',id:rested.id,row_version:rested.row_version,employee_id:wayan.employee_id,unit_id:rested.unit_id,is_active:true});
    await checkIn(wayan);
    const stale = (await guest('status',{token:fifthBooking.token})).body;
    assert.deepEqual([stale.status,stale.payment_status],['CANCELLED','REFUND_PENDING']);
    assert.equal((await one(db,"SELECT state FROM ojek_drivers WHERE employee_id=?",made.employee_id)).state,'OFF_DUTY');
    assert.equal((await view(wayan)).driver.state,'READY');

    // Perpindahan antar halte keberangkatan masih bisa dibatalkan
    const padmaNow = (await settings()).stops.find(stop => stop.id === 'padma-bhuana');
    await settings({kind:'location',id:'padma-bhuana',row_version:padmaNow.row_version,latitude:PADMA.latitude,longitude:PADMA.longitude,
      radius_m:60,is_pickup:true,reason:'Uji perpindahan'});
    const standby = (await ctx('manik-mas')).queue[0];
    await operate({action:'relocate',stop_id:'manik-mas',to_stop_id:'padma-bhuana',driver_id:standby.id,
      row_version:standby.row_version,reason:'Uji pembatalan perpindahan'});
    const pendingMove = (await ctx('manik-mas')).moves[0];
    await denied(operate({action:'cancel-move',stop_id:'manik-mas',move_id:pendingMove.id,row_version:pendingMove.row_version}),422);
    await operate({action:'cancel-move',stop_id:'padma-bhuana',move_id:pendingMove.id,row_version:pendingMove.row_version,reason:'Motor mogok'});
    assert.equal((await ctx('manik-mas')).parked.find(driver => driver.id === standby.id).state,'BREAK');

    // Tiket lunas kemarin tidak membuat halte penuh hari ini, dan pemesanan pertama mengosongkannya
    const seats = [];
    for (let index = 0; index < 3; index++) {
      const entry = {...booking,token:randomUUID()};
      seats.push({entry,ticket:(await guest('book',entry)).body.ticket});
    }
    for (const [index,seat] of seats.entries()) await pay(seat.ticket,'QR-SEAT-' + index);
    assert.equal((await guest('context',{stop_id:'manik-mas'})).body.stops[0].status,'FULL');
    for (const seat of seats) {
      await pg.query("UPDATE portal.ojek_orders SET paid_at=paid_at-interval '1 day' WHERE ticket_no=$1",[Number(seat.ticket.slice(3))]);
    }
    assert.equal((await guest('context',{stop_id:'manik-mas'})).body.stops[0].status,'OPEN');
    assert.equal((await guest('book',{...booking,token:randomUUID()})).status,200);
    for (const seat of seats) {
      const left = (await guest('status',{token:seat.entry.token})).body;
      assert.deepEqual([left.status,left.payment_status],['CANCELLED','REFUND_PENDING']);
    }

    // Jadwal 00.00 WITA menjalankan pengosongan yang sama tanpa menunggu aktivitas apa pun
    const {rows:[job]} = await pg.query("SELECT schedule,command FROM cron.job WHERE jobname='portal-ojek-daily-reset'");
    assert.deepEqual([job.schedule,job.command],['0 16 * * *','SELECT portal.ojek_reset_stale_day()']);
    const night = {...booking,token:randomUUID()};
    const nightTicket = (await guest('book',night)).body;
    await pay(nightTicket.ticket,'QR-NIGHT');
    await pg.query("UPDATE portal.ojek_orders SET paid_at=paid_at-interval '1 day' WHERE ticket_no=$1",[Number(nightTicket.ticket.slice(3))]);
    const resets = async () => (await pg.query("SELECT count(*)::integer total FROM portal.audit_events WHERE action='DAILY_RESET'")).rows[0].total;
    const resetsBefore = await resets();
    assert.equal((await pg.query(job.command)).rows[0].ojek_reset_stale_day,1);
    const nightLeft = (await guest('status',{token:night.token})).body;
    assert.deepEqual([nightLeft.status,nightLeft.payment_status],['CANCELLED','REFUND_PENDING']);
    const {rows:[nightly]} = await pg.query("SELECT actor_user_id,change_summary FROM portal.audit_events WHERE action='DAILY_RESET' ORDER BY occurred_at DESC LIMIT 1");
    assert.equal(nightly.actor_user_id,null);
    assert.deepEqual(JSON.parse(nightly.change_summary),{cancelled_orders:1,drivers_off_duty:0});
    assert.equal((await pg.query(job.command)).rows[0].ojek_reset_stale_day,0);
    assert.equal(await resets(),resetsBefore + 1);

    // Kapasitas 1: penumpang yang sedang dijemput memegang kursi, dan pengalihan ke pengemudi lain
    // tidak membuat penumpang yang menunggu melebihi kapasitas.
    await pg.query("UPDATE portal.ojek_orders SET expires_at=now()-interval '1 minute' WHERE status='PENDING_PAYMENT'");
    config = await settings();
    await service({waiting_limit:1});
    await checkIn(wayan);
    const solo = {...booking,token:randomUUID()};
    const soloTicket = (await guest('book',solo)).body;
    assert.equal((await guest('book',{...booking,token:randomUUID()})).status,409);
    await pay(soloTicket.ticket,'QR-SOLO');
    assert.equal((await guest('status',{token:solo.token})).body.driver_name,'Wayan Uji');
    assert.equal((await guest('context',{stop_id:'manik-mas'})).body.stops[0].status,'FULL');
    assert.equal((await guest('book',{...booking,token:randomUUID()})).status,409);
    await pg.query("UPDATE portal.ojek_orders SET assigned_at=now()-interval '11 minutes' WHERE ticket_no=$1",[Number(soloTicket.ticket.slice(3))]);
    const rerouted = (await guest('reassign',{token:solo.token})).body;
    assert.deepEqual([rerouted.status,rerouted.driver_name,rerouted.position],['WAITING',undefined,1]);
    assert.equal((await guest('book',{...booking,token:randomUUID()})).status,409);
    const {rows:[seated]} = await pg.query(`SELECT count(*)::integer total FROM portal.ojek_orders WHERE from_stop_id='manik-mas'
      AND (status='WAITING' OR (status='PENDING_PAYMENT' AND expires_at>now()))`);
    assert.equal(seated.total,1);
    await operate(payload(pick(await ctx('manik-mas'),soloTicket.ticket),'cancel',{reason:'Uji kapasitas selesai'}));

    // Tiket yang belum dibayar memegang kursi sampai kedaluwarsa; satu jaringan dibatasi empat
    config = await settings();
    await service({waiting_limit:10});
    const hold = () => guest('book',{...booking,token:randomUUID()},'198.51.100.7');
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await hold()).status);
    assert.deepEqual(statuses,[200,200,200,200,429]);

    // Tiket kedaluwarsa tidak menghalangi halte keberangkatan dijadikan titik turun lagi
    await pg.query(`UPDATE portal.ojek_orders SET from_stop_id='padma-bhuana',to_stop_id='manik-mas',expires_at=now()-interval '1 minute'
      WHERE id=(SELECT id FROM portal.ojek_orders WHERE status='PENDING_PAYMENT' ORDER BY ticket_no DESC LIMIT 1)`);
    const padmaBack = (await settings()).stops.find(stop => stop.id === 'padma-bhuana');
    await settings({kind:'location',id:'padma-bhuana',row_version:padmaBack.row_version,latitude:PADMA.latitude,longitude:PADMA.longitude,
      radius_m:60,is_pickup:false,reason:'Kembali menjadi titik turun'});
    assert.equal((await settings()).stops.find(stop => stop.id === 'padma-bhuana').is_pickup,0);
  } finally { await pg.close(); }
});
