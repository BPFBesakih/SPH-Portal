// Etika menggantikan teguran perilaku (keputusan pemilik 17 November 2026), batas bawahnya
// dilonggarkan menjadi −50 pada 14 Desember 2026. Basis data lokal (SQLite) yang dibuat dengan
// batas lama −5..+5 atau −10..+10 dilonggarkan saat dibuka.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {openDb,insert,one} from '../lib/db.mjs';
import {visitScoreOf} from '../lib/visit-data.mjs';
import {ruleFinder,defaultScoreRule,scoringRules,etikaPlusDitolak} from '../lib/visit-scoring.mjs';
import {checkGuideItem} from '../lib/guide-form.mjs';

const row=(id,etika,extra={})=>({id,pos:1,guide_id:'G-001',guide_name:'Guide Fiktif',uniform:1,id_card:1,review:0,etika,catatan:'',
 evaluated_at:'2026-11-17T01:00:00.000Z',wita_date:'2026-11-17',received_at:'2026-11-17T01:00:05.000Z',status:'aktif',...extra});
const put=(db,r)=>db.prepare(`INSERT INTO visit_evaluations(${Object.keys(r).join(',')}) VALUES(${Object.keys(r).map(()=>'?').join(',')})`).run(...Object.values(r));
const evaluationsSql=db=>one(db,"SELECT sql FROM sqlite_schema WHERE type='table' AND name='visit_evaluations'").sql;

test('basis data lokal lama: batas Etika −5..+5 dilonggarkan menjadi −50..+10 tanpa mengubah data',t=>{
  const dir=mkdtempSync(resolve(tmpdir(),'sph-etika-')),path=resolve(dir,'portal.sqlite');
  let db;
  t.after(()=>{db?.close();rmSync(dir,{recursive:true,force:true});});
  const fresh=openDb(':memory:');
  assert.match(evaluationsSql(fresh),/etika BETWEEN -50 AND 10/,'instalasi baru langsung memakai batas baru');
  fresh.close();
  const schema=readFileSync(new URL('../schema.sql',import.meta.url),'utf8');
  db=new DatabaseSync(path);
  db.exec(schema.replace('etika BETWEEN -50 AND 10','etika BETWEEN -5 AND 5')
    .replace(',\n etika_next_row INTEGER NOT NULL DEFAULT 2 CHECK(etika_next_row>=2)',''));
  insert(db,'visit_guides',{id:'G-001',seq:1,name:'Guide Fiktif',kategori:'Asing',regu:'A1',is_active:1});
  const lama=crypto.randomUUID();put(db,row(lama,-5));
  assert.throws(()=>put(db,row(crypto.randomUUID(),9)),/CHECK constraint failed/,'batas lama masih berlaku sebelum dibuka ulang');
  db.close();db=null;
  db=openDb(path);
  assert(db.prepare('PRAGMA table_info(visit_sheet_tabs)').all().some(column=>column.name==='etika_next_row'));
  db.exec('PRAGMA writable_schema=ON');
  assert.throws(()=>db.prepare("UPDATE sqlite_schema SET sql=sql WHERE name='visit_evaluations'").run(),/may not be modified/);
  db.exec('PRAGMA writable_schema=OFF');
  assert.match(evaluationsSql(db),/etika BETWEEN -50 AND 10/);assert.doesNotMatch(evaluationsSql(db),/etika BETWEEN -5 AND 5/);
  for(const etika of [-50,-10,10])put(db,row(crypto.randomUUID(),etika));
  for(const etika of [-51,11])assert.throws(()=>put(db,row(crypto.randomUUID(),etika)),/CHECK constraint failed/,`Etika ${etika}`);
  assert.equal(one(db,'SELECT etika FROM visit_evaluations WHERE id=?',lama).etika,-5,'baris lama utuh');
  assert.equal(Object.values(one(db,'PRAGMA integrity_check'))[0],'ok');
  // Dibuka sekali lagi: tidak diubah lagi.
  const before=evaluationsSql(db);db.close();db=null;db=openDb(path);assert.equal(evaluationsSql(db),before);
});

test('nilai pengantaran = 100 − potongan + Etika; Etika plus boleh di atas 100',()=>{
  const ruleOf=ruleFinder([defaultScoreRule]),v2=(seragam,idCard,etika)=>({versi:2,seragam,uniform:seragam==='lengkap'?1:-1,id_card:idCard,etika,wita_date:'2026-11-17'});
  assert.equal(visitScoreOf(v2('lengkap',1,0),ruleOf),100);
  assert.equal(visitScoreOf(v2('lengkap',1,10),ruleOf),110);
  assert.equal(visitScoreOf(v2('kurang',0,-3),ruleOf),100-20-10-3);
  assert.equal(visitScoreOf(v2('tidak',0,-10),ruleOf),50,'nilai terendah dengan aturan bawaan');
  // Formulir 2.2 menyimpan −jumlah teguran di kolom etika: dihitung Etika −1 per teguran.
  assert.equal(visitScoreOf({...v2('lengkap',1,-2),teguran:'antrean,merokok-hp',teguran_n:2},ruleOf),98);
  // Cara lama: Uniform −1 = tidak berseragam, Etika apa adanya.
  assert.equal(visitScoreOf({versi:1,uniform:-1,id_card:1,etika:-1,wita_date:'2026-11-17'},ruleOf),79);
  const oldRule={...defaultScoreRule,pot_id:50,pot_kurang:45,pot_tidak:50,pot_teguran:0};
  const oldRules=ruleFinder([oldRule]);
  assert.equal(visitScoreOf(v2('tidak',0,-10),oldRules),0);
  assert.equal(visitScoreOf(v2('kurang',0,-10),oldRules),0);
  assert.equal(oldRules('2026-11').pot_id,50);
  assert.equal(oldRule.pot_tidak,50,'aturan yang disimpan tetap utuh');
});

test('kiriman baru dari HP pos: Etika hanya 0 sampai −50, plus dari HP lama ditolak dengan petunjuk (pemilik, 6 Desember 2026)',()=>{
  const base={evaluationId:crypto.randomUUID(),guideId:'G-001',guideName:'Guide Fiktif',pos:1,timestamp:new Date().toISOString()};
  const baru=etika=>checkGuideItem({...base,criteria:{idCard:true,seragam:'lengkap',etika,berat:null,apresiasi:null}},1);
  const lama=etika=>checkGuideItem({...base,criteria:{idCard:true,uniform:1,etika}},1);
  for(const etika of [0,-1,-10,-50])assert.deepEqual(baru(etika),[],`Etika ${etika}`);
  for(const etika of [1,10])assert.deepEqual(baru(etika),[etikaPlusDitolak],`Etika ${etika}`);
  for(const etika of [11,-51,1.5,'1'])assert.match(baru(etika).join(),/-50 sampai 0/,`Etika ${etika}`);
  // Cara lama (HP sebelum 2.2) mengikuti aturan yang sama.
  assert.deepEqual(lama(-5),[]);assert.deepEqual(lama(3),[etikaPlusDitolak]);assert.match(lama(6).join(),/-5 sampai 0/);
  // Formulir 2.2 (teguran) tidak terdampak.
  assert.deepEqual(checkGuideItem({...base,criteria:{idCard:true,seragam:'kurang',teguran:['antrean'],berat:null,apresiasi:null}},1),[]);
  // Batas MUTLAK kolom −50..+10 (plus hanya untuk data sebelum 6 Desember 2026); kiriman baru
  // dibatasi 0 ke bawah. Rentang yang ditawarkan HP mengikuti etika_min aturan bulan berjalan.
  assert.deepEqual([scoringRules.etikaMin,scoringRules.etikaMaks,scoringRules.etikaMaksKiriman],[-50,10,0]);
  assert.equal(scoringRules.etikaLangkah,5,'tombol − / + melangkah 5 supaya −50 tidak perlu 50 ketukan');
});
