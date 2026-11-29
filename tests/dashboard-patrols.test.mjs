import test from 'node:test';
import assert from 'node:assert/strict';
import {state} from '../public/api.js';
import {fetchLogbookPage,loadPage} from '../public/pages.js';
import {DatabaseSync} from 'node:sqlite';
import {listLogbook,logbookSummary} from '../lib/logbook-read.mjs';

test('agregat, daftar terbaru dan pencarian menerapkan cakupan yang sama sebelum paginasi', t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE employees(id text, full_name text);
    CREATE TABLE security_posts(id text, org_unit_id text, name text);
    CREATE TABLE org_units(id text,parent_id text);
    CREATE TABLE user_role_units(user_role_id text,org_unit_id text,include_descendants integer);
    CREATE TABLE user_role_posts(user_role_id text,post_id text);
    CREATE TABLE logbook_entries(id text,employee_id text,post_id text,reporting_org_unit_id text,
      activity_type text,occurred_at text,activity_notes text,location_name text);
    INSERT INTO employees VALUES('me','Petugas'),('other','Lain');
    INSERT INTO org_units VALUES('parent',NULL),('child','parent'),('outside',NULL);
    INSERT INTO security_posts VALUES('post','child','Pos'),('remote','outside','Pos lain');
    INSERT INTO user_role_posts VALUES('a','remote');
    INSERT INTO user_role_units VALUES('b','parent',1),('direct','parent',0);
    INSERT INTO logbook_entries VALUES
      ('1','me',NULL,'outside','PATROLI','2026-10-27T15:59:59.999Z','100%','A'),
      ('2','other','post',NULL,'PATROLI','2026-10-27T16:00:00.000Z','100x','B'),
      ('3','other','remote',NULL,'PATROLI','2026-10-28T15:59:59.999Z','c','C'),
      ('4','other',NULL,'child','PATROLI','2026-10-28T16:00:00.000Z','d','D'),
      ('5','other',NULL,'outside','LAINNYA','2026-10-28T01:00:00.000Z','e','E');`);
  const user={id:'account',employee_id:'me'};
  const permit=(...assignments)=>{db.authorizationCache=new Map([['grants:account',assignments.map(([scope_kind,id])=>({scope_kind,id,code:'security.logbook.read'}))]]);};
  const summary=()=>logbookSummary(db,user,'2026-10-29','2026-10-28');
  permit(['SELF','self'],['ASSIGNED_POSTS','a'],['ASSIGNED_UNITS','b']);
  assert.deepEqual(summary().patrol_counts,{today:2,total:4});
  assert.equal(summary().patrols,1);
  assert.deepEqual(summary().logs.map(l=>l.id),['4','3','2','1']);
  const found=listLogbook(db,user,new URLSearchParams({page:'1',q:'100%'}));
  assert.equal(found.total,1); assert.equal(found.items[0].id,'1');
  permit(['ASSIGNED_UNITS','direct']);assert.deepEqual(summary().logs,[]);
  permit();assert.equal(summary().patrol_counts,null);
  assert.throws(()=>listLogbook(db,user,new URLSearchParams()),/Akses ditolak/);
  permit(['ALL','all']);
  const add=db.prepare("INSERT INTO logbook_entries SELECT ?,employee_id,post_id,reporting_org_unit_id,activity_type,occurred_at,activity_notes,location_name FROM logbook_entries WHERE id='5'");
  for(let i=0;i<24;i++)add.run('extra'+i);
  assert.equal(summary().logs.length,5);
  assert.equal(listLogbook(db,user,new URLSearchParams({page:'2'})).items.length,9);
  assert.equal(listLogbook(db,user,new URLSearchParams()).items.length,29);
});

test('dashboard mengambil angka terotorisasi dalam satu permintaan',async t=>{
  const previousFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=previousFetch;});
  const calls=[];
  globalThis.fetch=async url=>{
    calls.push(url);
    const data={scheduled:0,gap_count:0,open_incidents:0,assignments:[],incidents:[],logs:[],
      patrol_counts:state.permissions.includes('security.logbook.read')?{today:1,total:2}:null};
    return {ok:true,json:async()=>data};
  };
  state.me={name:'Petugas',user:{username:'petugas'}};
  state.permissions=['security.logbook.read'];
  state.date='2020-01-01';
  const html=await loadPage('security');
  assert.deepEqual(calls,['/api/dashboard?module=security&as_of=2020-01-01']);
  assert.deepEqual(state.patrolCounts,{today:1,total:2});
  assert.match(html,/Patroli hari ini/);
  assert.match(html,/Total patroli/);
  assert.match(html,/Seluruh riwayat sesuai akses/);
  calls.length=0;
  state.permissions=[];
  const restricted=await loadPage('security');
  assert(!calls.includes('/api/logbook'));
  assert.equal(state.patrolCounts,null);
  assert.match(restricted,/Tidak ada akses logbook/);
});

test('rilis Pages lebih awal tetap menampilkan hitungan dan halaman dari gateway lama', async t=>{
  const previousFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=previousFetch;});
  const history=Array.from({length:25},(_,index)=>({
    activity_type:index===0?'PATROLI':'LAINNYA', occurred_at:new Date().toISOString(),
    id:index, employee_name:index%2?'Tim Utara':'Tim Selatan', activity_notes:'Patroli rutin'
  }));
  const calls=[];
  globalThis.fetch=async url=>{
    calls.push(url);
    const data=url.includes('/dashboard?')?{scheduled:0,gap_count:0,open_incidents:0,assignments:[],incidents:[],logs:[]}:{items:history};
    return {ok:true,json:async()=>data};
  };
  state.me={name:'Petugas',user:{username:'petugas'}};
  state.permissions=['security.logbook.read'];
  await loadPage('security');
  assert.deepEqual(state.patrolCounts,{today:1,total:1});
  assert.equal(calls.filter(url=>url==='/api/logbook').length,1);
  state.route='logbook';state.page=2;state.filter='';
  await fetchLogbookPage();
  assert.equal(state.logbookTotal,25);assert.equal(state.items.length,5);
  state.filter='tim utara';state.page=1;
  await fetchLogbookPage();
  assert.equal(state.logbookTotal,12);assert.equal(state.items.length,12);
  state.permissions=[];
  await loadPage('security');
  assert.equal(state.patrolCounts,null);
  assert.equal(calls.filter(url=>url==='/api/logbook').length,1);
});
