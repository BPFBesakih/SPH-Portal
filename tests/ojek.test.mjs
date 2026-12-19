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

test('Ojek Listrik verifies QRIS, dispatches FIFO by halte, requeues at arrival, and reconciles refunds',async () => {
  const {atomic,db,pg,actors} = await createLeaveFixture();
  try {
    const actor = async (code, scope = 'ALL') => {
      const id = randomUUID();
      await pg.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
      const user = await insert(db,'users',{id,username:'ojek-' + id,status:'ACTIVE',must_change_password:0});
      const role = await one(db,'SELECT id FROM roles WHERE code=?',code);
      await insert(db,'user_roles',{user_id:id,role_id:role.id,scope_kind:scope});
      return user;
    };
    const admin = await actor('SUPER_ADMIN'), operator = await actor('OJEK_PETUGAS'),
      finance = await actor('OJEK_KEUANGAN'), scoped = await actor('OJEK_PETUGAS','SELF');
    const privateCall = (user,path,body,query='') => atomic(db => routeOperation({
      db,user,path,body,method:body ? 'POST' : 'GET',query
    }));
    const ctx = stop => privateCall(operator,'ojek/operations',null,'stop=' + stop);
    const fleet = body => privateCall(admin,'ojek/fleet',body);
    const settings = body => privateCall(admin,'ojek/settings',body);
    const operate = body => privateCall(operator,'ojek/operations',body);
    const denied = (promise,status) => assert.rejects(promise,error => error.status === status);

    const origin = 'https://portal.example.test';
    const guest = async (operation,body) => {
      const request = new Request(origin + '/api/ojek-booking/' + operation,{
        method:'POST',headers:{'Origin':origin,'CF-Connecting-IP':'203.0.113.20','Content-Type':'application/json'},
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

    assert((await privateCall(admin,'portal/me')).permissions.includes('ojek.settings.manage'));
    assert(!(await privateCall(scoped,'portal/me')).permissions.some(code => code.startsWith('ojek.')));
    await denied(privateCall(scoped,'ojek/operations'),403);
    await denied(privateCall(actors.employee,'ojek/operations'),403);
    await denied(privateCall(operator,'ojek/settings'),403);
    await denied(privateCall(operator,'ojek/finance'),403);
    await denied(privateCall(finance,'ojek/operations'),403);
    for (const role of ['anon','authenticated','service_role']) {
      const {rows} = await pg.query("SELECT has_table_privilege($1,'portal.ojek_orders','SELECT,INSERT,UPDATE,DELETE') allowed",[role]);
      assert.equal(rows[0].allowed,false);
    }
    const {rows:protectedTables} = await pg.query("SELECT count(*)::int count FROM pg_tables WHERE schemaname='portal' AND tablename LIKE 'ojek_%' AND rowsecurity");
    assert.equal(protectedTables[0].count,7);

    const initial = await settings();
    assert.deepEqual(initial.routes.map(route => [route.fare,route.is_active]),[[10000,1],[15000,0],[15000,0],[10000,1]]);
    assert.equal((await guest('context',{stop_id:'manik-mas'})).body.stops[0].status,'CLOSED');
    const qr = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WKZwAAAAASUVORK5CYII=';
    for (const stop of initial.stops.filter(item => item.is_pickup)) {
      await settings({kind:'stop',id:stop.id,row_version:stop.row_version,booking_open:true,opens_at:'00:00',closes_at:'23:59',
        waiting_limit:2,merchant_name:'Merchant uji',qris_image:qr,directions:stop.directions,reason:'Uji operasional'});
    }
    await fleet({kind:'unit',code:'M-01',is_active:true});
    await fleet({kind:'unit',code:'M-02',is_active:true});
    const units = (await fleet()).units;
    await fleet({kind:'driver',name:'Wayan Uji',unit_id:units[0].id,is_active:true});
    await fleet({kind:'driver',name:'Made Uji',unit_id:units[1].id,is_active:true});
    const [made,wayan] = (await fleet()).drivers;
    for (const driver of [wayan,made]) {
      await operate({action:'check-in',badge_code:driver.badge_code,stop_id:'manik-mas'});
    }
    await operate({action:'check-in',badge_code:wayan.badge_code,stop_id:'manik-mas'});
    let screen = await ctx('manik-mas');
    assert.deepEqual(screen.queue.map(row => row.id),[wayan.id,made.id]);
    await denied(operate({action:'check-in',badge_code:wayan.badge_code,stop_id:'padma-bhuana'}),409);

    const booking = {stop_id:'manik-mas',route_id:'manik-mas-padma-bhuana',token:randomUUID(),fare:1};
    const first = (await guest('book',booking)).body;
    assert.equal(first.fare,10000);
    assert.equal(first.qris_image,qr);
    assert.equal(first.boarding_code,undefined);
    assert.equal((await guest('book',booking)).body.ticket,first.ticket);
    assert.equal((await guest('status',{token:randomUUID()})).status,404);
    assert.equal((await guest('status',{token:booking.token,include_payment:false})).body.qris_image,undefined);
    const secondBooking = {...booking,token:randomUUID()};
    const second = (await guest('book',secondBooking)).body;
    assert.equal((await guest('book',{...booking,token:randomUUID()})).status,409);
    assert.equal((await guest('book',{...booking,stop_id:'padma-bhuana',token:randomUUID()})).status,409);
    const route = initial.routes.find(route => route.id === booking.route_id);
    await settings({kind:'route',id:route.id,row_version:route.row_version,fare:12000,is_active:true,reason:'Uji tarif tersimpan'});
    screen = await ctx('manik-mas');
    const pick = (view,ticket) => view.orders.find(item => item.ticket === ticket);
    const payload = (entry,action,more={}) => ({
      action,order_id:entry.id,stop_id:entry.from_stop_id,row_version:entry.row_version,...more
    });
    const pay = (entry,reference,amount=10000) => operate(payload(entry,'confirm-qr',{reference,paid_amount:amount}));
    await denied(pay(pick(screen,first.ticket),'QR-A',12000),422);
    await pay(pick(screen,first.ticket),'QR-A');
    await denied(pay(pick(screen,second.ticket),'qr-a'),409);
    await pay(pick(screen,second.ticket),'QR-B');
    const paidTicket = (await guest('status',{token:booking.token})).body;
    const paidSecond = (await guest('status',{token:secondBooking.token})).body;
    assert.equal(paidTicket.position,1);
    assert.equal(paidSecond.position,2);
    screen = await ctx('manik-mas');
    const firstOrder = pick(screen,first.ticket), secondOrder = pick(screen,second.ticket);
    assert.equal(firstOrder.boarding_code,undefined);
    await denied(operate(payload(secondOrder,'depart',{boarding_code:paidSecond.boarding_code,driver_id:wayan.id})),409);
    const wrongCode = paidTicket.boarding_code === '000000' ? '000001' : '000000';
    await denied(operate(payload(firstOrder,'depart',{boarding_code:wrongCode,driver_id:wayan.id})),422);
    await denied(operate(payload(firstOrder,'depart',{boarding_code:paidTicket.boarding_code,driver_id:made.id})),409);
    await operate(payload(firstOrder,'depart',{boarding_code:paidTicket.boarding_code,driver_id:wayan.id}));
    await denied(operate(payload(firstOrder,'depart',{boarding_code:paidTicket.boarding_code,driver_id:wayan.id})),409);
    assert.equal((await ctx('manik-mas')).queue[0].id,made.id);

    let destination = await ctx('padma-bhuana');
    assert.equal(destination.stops.find(stop => stop.id === 'padma-bhuana').arriving,1);
    await operate(payload(pick(destination,first.ticket),'arrive',{stop_id:'padma-bhuana',requeue:true}));
    destination = await ctx('padma-bhuana');
    assert.equal(destination.queue[0].id,wayan.id);
    assert.equal((await guest('status',{token:booking.token})).body.status,'COMPLETED');

    await operate(payload(secondOrder,'cancel',{reason:'Penumpang membatalkan'}));
    let report = await privateCall(finance,'ojek/finance');
    assert.equal(Number(report.receipts.received),20000);
    assert.equal(report.drivers[0].badan_pengelola,5500);
    assert.equal(Number(report.drivers[0].koperasi),500);
    assert.equal(Number(report.drivers[0].driver),4000);
    assert.equal(report.refund_queue.length,1);
    const refund = report.refund_queue[0];
    await privateCall(finance,'ojek/finance',{order_id:refund.id,row_version:refund.row_version,reference:'RETURN-A'});
    assert.equal((await guest('status',{token:secondBooking.token})).body.payment_status,'REFUNDED');

    const back = {stop_id:'padma-bhuana',route_id:'padma-bhuana-manik-mas',token:randomUUID()};
    const late = (await guest('book',back)).body;
    const lateOrder = pick(await ctx('padma-bhuana'),late.ticket);
    await pg.query("UPDATE portal.ojek_orders SET expires_at=now()-interval '1 minute' WHERE id=$1",[lateOrder.id]);
    assert.equal((await guest('status',{token:back.token})).body.status,'EXPIRED');
    assert.equal((await pay(lateOrder,'QR-LATE')).refund_pending,true);

    await operate({action:'relocate',stop_id:'padma-bhuana',to_stop_id:'manik-mas',driver_id:wayan.id,
      row_version:destination.queue[0].row_version,reason:'Cadangan Manik Mas'});
    screen = await ctx('manik-mas');
    const move = screen.moves[0];
    assert.equal(move.unit_code,'M-01');
    await operate({action:'arrive-move',stop_id:'manik-mas',move_id:move.id,row_version:move.row_version,requeue:true});
    assert.deepEqual((await ctx('manik-mas')).queue.map(driver => driver.id),[made.id,wayan.id]);
    const history = await privateCall(operator,'ojek/history');
    assert.equal(history.wait_times[0].total,1);
    assert.equal(history.move_counts[0].total,1);
    report = await privateCall(finance,'ojek/finance');
    assert.equal(Number(report.receipts.refunded),10000);
    assert.equal(report.refund_queue.length,1);
    assert.match((await privateCall(finance,'ojek/finance',null,'export=1')).csv,/"5500","500","4000"/);

    // Perpindahan yang batal: motor kembali tercatat di halte asal dan bisa berpindah lagi.
    const standby = (await ctx('manik-mas')).queue.find(driver => driver.id === wayan.id);
    await operate({action:'relocate',stop_id:'manik-mas',to_stop_id:'padma-bhuana',driver_id:wayan.id,
      row_version:standby.row_version,reason:'Uji pembatalan perpindahan'});
    const pendingMove = (await ctx('manik-mas')).moves[0];
    await denied(operate({action:'cancel-move',stop_id:'manik-mas',move_id:pendingMove.id,row_version:pendingMove.row_version}),422);
    await operate({action:'cancel-move',stop_id:'padma-bhuana',move_id:pendingMove.id,
      row_version:pendingMove.row_version,reason:'Motor mogok di jalan'});
    const afterCancel = await ctx('manik-mas');
    assert.equal(afterCancel.moves.length,0);
    assert.equal(afterCancel.parked.find(driver => driver.id === wayan.id).state,'BREAK');
    await denied(operate({action:'arrive-move',stop_id:'padma-bhuana',move_id:pendingMove.id,
      row_version:pendingMove.row_version + 1,requeue:true}),409);
    assert.equal((await privateCall(operator,'ojek/history')).move_counts.length,1);

    // Berangkat tanpa kode naik: wajib beralasan dan tercatat di Riwayat Aktivitas.
    const walkIn = {stop_id:'manik-mas',route_id:'manik-mas-padma-bhuana',token:randomUUID()};
    const walkInTicket = (await guest('book',walkIn)).body;
    await pay(pick(await ctx('manik-mas'),walkInTicket.ticket),'QR-WALKIN',12000);
    const boarding = pick(await ctx('manik-mas'),walkInTicket.ticket);
    const head = (await ctx('manik-mas')).queue[0];
    await denied(operate(payload(boarding,'depart',{driver_id:head.id})),422);
    await operate(payload(boarding,'depart',{driver_id:head.id,reason:'Tamu kehilangan tiket di HP'}));
    const {rows:overrides} = await pg.query("SELECT reason FROM portal.audit_events WHERE action='DEPART_WITHOUT_CODE'");
    assert.deepEqual(overrides.map(row => row.reason),['Tamu kehilangan tiket di HP']);

    // Satu perangkat tidak bisa menahan banyak tiket yang belum dibayar sekaligus.
    const hold = stopId => guest('book',{stop_id:stopId,token:randomUUID(),
      route_id:stopId === 'manik-mas' ? 'manik-mas-padma-bhuana' : 'padma-bhuana-manik-mas'});
    assert.deepEqual([(await hold('manik-mas')).status,(await hold('padma-bhuana')).status],[200,200]);
    assert.equal((await hold('manik-mas')).status,429);
  } finally { await pg.close(); }
});
