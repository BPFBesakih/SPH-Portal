import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectionChoices,inspectionOptions,inspectionEvent,assetInspectionPill,historyInspectionPill,inspectionResult,inspectionText} from '../public/asset-ui.js';
test('Empat hasil inventarisasi punya label dan kelas warna yang tepat',()=>{
 assert.deepEqual(inspectionOptions.map(x=>[x.id,x.tone]),[['Baik','good'],['Rusak Ringan','warning'],['Rusak Berat','critical'],['Hilang','critical']]);
 const form=inspectionChoices('Baik');
 assert.equal((form.match(/type="radio"/g)||[]).length,4);
 assert.match(form,/value="Baik" required checked/);
 assert.match(form,/Tidak ketemu\/hilang/);
 assert.match(assetInspectionPill({condition:'Baik'}),/asset-condition--good/);
 assert.match(assetInspectionPill({condition:'Rusak Ringan'}),/asset-condition--warning/);
 assert.match(assetInspectionPill({condition:'Rusak Berat'}),/asset-condition--critical/);
 assert.match(assetInspectionPill({condition:'Baik',status:'Hilang'}),/asset-condition--critical.*Tidak ketemu\/hilang/);
 assert.match(assetInspectionPill({condition:'Baik',status:'Tersedia',pending_loss:1}),/asset-condition--critical.*Menunggu persetujuan/);
 assert.match(historyInspectionPill({kind:'Hilang',decision:'PENDING'}),/asset-condition--critical.*Menunggu persetujuan/);
 assert.equal(inspectionResult({condition:'Baik',pending_loss:0}),'Baik');
 assert.equal(inspectionText('Hilang',true),'Tidak ketemu/hilang · Menunggu persetujuan');
});
test('Pilihan Hilang dipetakan ke riwayat kehilangan, bukan kondisi fisik baru',()=>{
 assert.deepEqual(inspectionEvent('Pengecekan','Baik'),{kind:'Pengecekan',condition:'Baik'});
 assert.deepEqual(inspectionEvent('Pengecekan','Rusak Ringan'),{kind:'Pengecekan',condition:'Rusak Ringan'});
 assert.deepEqual(inspectionEvent('Pengecekan','Rusak Berat'),{kind:'Pengecekan',condition:'Rusak Berat'});
 assert.deepEqual(inspectionEvent('Pengecekan','Hilang'),{kind:'Hilang',condition:null});
 assert.deepEqual(inspectionEvent('Hilang',undefined,'Baik'),{kind:'Hilang',condition:null});
 assert.deepEqual(inspectionEvent('Penyerahan',undefined,'Baik'),{kind:'Penyerahan',condition:'Baik'});
 assert.throws(()=>inspectionEvent('Pengecekan',''),/Pilih hasil inventarisasi/);
});
