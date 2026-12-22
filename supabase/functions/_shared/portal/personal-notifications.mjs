import {assert} from './db.mjs';

const unreadCount=async(db,owner)=>Number((await db.query('SELECT count(*) AS n FROM personal_notifications WHERE employee_id=$1 AND read_at IS NULL',[owner]))[0].n);
const validId=id=>typeof id==='string'&&/^[1-9][0-9]{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;

export function endpointUrl(raw){
 let url;
 try{url=new URL(raw);}catch{return null;}
 if(typeof raw!=='string'||raw.length>2048||url.protocol!=='https:'||url.port||url.username||url.password||url.hash||url.pathname==='/')return null;
 const host=url.hostname;
 if(host==='fcm.googleapis.com'&&!url.pathname.startsWith('/fcm/send/')&&!url.pathname.startsWith('/wp/'))return null;
 if(!(host==='fcm.googleapis.com'||host==='updates.push.services.mozilla.com'||host.endsWith('.push.services.mozilla.com')||
  host==='web.push.apple.com'||host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com')))return null;
 return url;
}

export async function deviceNotifications(db,action,payload,deviceId,publicKey){
 const [device]=await db.query("SELECT d.owner_employee_id AS owner FROM attendance_devices d JOIN employees e ON e.id=d.owner_employee_id WHERE d.id=$1 AND d.kind='PERSONAL' AND d.status='ACTIVE' AND e.is_active=1 FOR SHARE OF d,e",[deviceId]);
 assert(device,'Pemberitahuan hanya tersedia untuk HP pribadi yang aktif.',403);
 const owner=device.owner;
 if(action==='notification-count')return {unread:await unreadCount(db,owner)};
 if(action==='notifications'){
  const cursor=payload.before??null;
  assert(cursor===null||validId(cursor),'Halaman notifikasi tidak valid.',422);
  const rows=await db.query(`SELECT id::text AS id,kind,state,created_at,read_at FROM personal_notifications n
   WHERE employee_id=$1 AND ($2::bigint IS NULL OR n.id<$2) AND ($3=false OR read_at IS NULL)
   ORDER BY n.id DESC LIMIT 31`,[owner,cursor,payload.unread_only===true]);
  const subscription=await db.query('SELECT 1 FROM personal_push_devices WHERE device_id=$1 AND employee_id=$2',[deviceId,owner]);
  return {items:rows.slice(0,30),next:rows.length>30?rows[29].id:null,unread:await unreadCount(db,owner),public_key:publicKey||null,subscribed:subscription.length>0};
 }
 if(action==='notifications-read'){
  assert(validId(payload.id),'Nomor notifikasi tidak valid.',422);
  await db.query(`UPDATE personal_notifications SET read_at=now() WHERE employee_id=$1 AND read_at IS NULL
   AND (id=$2 OR ($3 AND id<=$2))`,[owner,payload.id,payload.through===true]);
  return {unread:await unreadCount(db,owner)};
 }
 if(action==='push-unsubscribe'){
  await db.query('DELETE FROM personal_push_devices WHERE device_id=$1 AND employee_id=$2',[deviceId,owner]);
  return {subscribed:false};
 }
 assert(action==='push-subscribe','Alamat tidak ditemukan.',404);
 assert(publicKey,'Notifikasi layar HP belum diaktifkan oleh pengelola.',503);
 const url=endpointUrl(payload.endpoint);
 assert(url,'Layanan notifikasi HP tidak didukung.',422);
 // An existing endpoint cannot be reassigned by another signed device.
 await db.query(`INSERT INTO personal_push_devices AS s(device_id,employee_id,endpoint) VALUES($1,$2,$3)
  ON CONFLICT(device_id) DO UPDATE SET endpoint=excluded.endpoint,subscription_id=gen_random_uuid()
  WHERE s.employee_id=excluded.employee_id AND s.endpoint<>excluded.endpoint`,[deviceId,owner,url.href]);
 return {subscribed:true};
}

export async function dispatchNotifications(runTx,send){
 const jobs=await runTx(async db=>{
  // Claim a bounded batch. A stopped worker releases its leases automatically after two minutes.
  const rows=await db.query(`WITH batch AS (SELECT q.device_id FROM personal_push_queue q
    JOIN personal_push_devices s USING(device_id) JOIN attendance_devices d ON d.id=s.device_id
    JOIN employees e ON e.id=d.owner_employee_id WHERE q.due_at<=now() AND e.is_active=1
    AND d.status='ACTIVE' AND d.kind='PERSONAL' AND d.owner_employee_id=s.employee_id
    ORDER BY q.due_at,q.device_id LIMIT 20 FOR UPDATE OF q SKIP LOCKED)
   UPDATE personal_push_queue q SET lease=gen_random_uuid(),due_at=now()+interval '2 minutes' FROM batch b, personal_push_devices s
   WHERE q.device_id=b.device_id AND s.device_id=b.device_id
   RETURNING q.device_id,q.generation,q.attempts,q.lease,s.subscription_id,s.endpoint`);
  // Inactive employees cannot receive pushes and must not keep the scheduler running.
  await db.query(`DELETE FROM personal_push_devices s USING employees e WHERE s.employee_id=e.id AND e.is_active<>1`);
  return rows;
 });
 async function deliver(job){
  let status;
  try{status=await send(job.endpoint);}catch{status=0;}
  await runTx(async db=>{
   if(status===404||status===410){
    await db.query('DELETE FROM personal_push_devices WHERE device_id=$1 AND subscription_id=$2',[job.device_id,job.subscription_id]);
   }
   const args=[job.device_id,job.lease,job.generation];
   // New messages that arrive during delivery get another wake-up.
   if((status>=200&&status<300)||status===404||status===410||job.attempts>=4){
    await db.query('DELETE FROM personal_push_queue WHERE device_id=$1 AND lease=$2 AND generation=$3',args);
   }
   await db.query(`UPDATE personal_push_queue SET lease=NULL, attempts=CASE WHEN generation=$3 THEN attempts+1 ELSE 0 END,
    due_at=CASE WHEN generation=$3 THEN now()+ interval '1 minute'*power(2,attempts) ELSE now() END
    WHERE device_id=$1 AND lease=$2`,args);
  });
 }
 for(let start=0;start<jobs.length;start+=5)await Promise.all(jobs.slice(start,start+5).map(deliver));
 return {processed:jobs.length};
}
