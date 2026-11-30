// Ekspor di Kunjungan › Penilaian harus memuat semua penilaian pada saringan, walaupun daftar
// di layar hanya memuat 100 baris per halaman (PR #51, butir 7).
import test from 'node:test';
import assert from 'node:assert/strict';
import {recordsForExport} from '../public/visits.js';

// Meniru visits/records di server: LIMIT/OFFSET dan more = offset + jumlah baris < total.
function server(total,{dropAt}={}){
  const calls=[];
  const read=async path=>{
    const q=new URLSearchParams(path.split('?')[1]);
    const limit=Number(q.get('limit')),offset=Number(q.get('offset'));
    calls.push({limit,offset});
    const end=dropAt!==undefined&&offset>=dropAt?offset:Math.min(total,offset+limit);
    const items=Array.from({length:Math.max(0,end-offset)},(_,i)=>({evaluationId:`E${offset+i}`}));
    return {items,total,more:offset+items.length<total};
  };
  return {read,calls};
}

test('ekspor Penilaian mengambil semua baris, 1000 per permintaan, tanpa ada yang terlewat', async()=>{
  for(const total of [0,1,100,101,999,1000,1001,2350]){
    const {read,calls}=server(total);
    const rows=await recordsForExport(read);
    assert.equal(rows.length,total,`total ${total}`);
    assert.equal(new Set(rows.map(r=>r.evaluationId)).size,total);
    assert.ok(calls.every(c=>c.limit===1000),'ekspor tidak memakai ukuran halaman layar');
    assert.deepEqual(calls.map(c=>c.offset),calls.map((_,i)=>i*1000));
  }
});

test('ekspor Penilaian berhenti dengan pesan bila lebih dari 50.000 baris atau daftar berubah', async()=>{
  await assert.rejects(recordsForExport(server(50001).read),/Lebih dari 50\.000 baris/);
  assert.equal((await recordsForExport(server(50000).read)).length,50000);
  await assert.rejects(recordsForExport(server(2500,{dropAt:1000}).read),/berubah saat diekspor/);
});
