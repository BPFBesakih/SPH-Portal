// Ekspor stok merchandise: Ekspor Daftar Stok (posisi stok sekarang, dari Daftar Barang)
// dan Ekspor Riwayat Stok (mutasi pada periode terpilih, dari Stok Barang).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createXlsx} from '../public/xlsx-export.js';
import {stockWindow,stockFlag,stockListSheets,stockMovementSheets} from '../public/merchandise.js';

const unpack=async blob=>{
  const bytes=new Uint8Array(await blob.arrayBuffer()),view=new DataView(bytes.buffer),decoder=new TextDecoder(),files=new Map();
  for(let pos=0;pos+30<=bytes.length&&view.getUint32(pos,true)===0x04034b50;){
    const size=view.getUint32(pos+18,true),n=view.getUint16(pos+26,true),extra=view.getUint16(pos+28,true),start=pos+30+n+extra;
    files.set(decoder.decode(bytes.slice(pos+30,pos+30+n)),decoder.decode(bytes.slice(start,start+size)));pos=start+size;
  }
  return files;
};
const headers=sheet=>sheet.columns.map(c=>c.header);
const K={umkm_partner_id:'p-kopi',umkm_partner_name:'Kopi Kintamani Bu Sari'};
const products=[
  {sku:'MER-001',name:'Kaos Besakih',sell_price:90000,buy_price:60000,stock_qty:12,warehouse_qty:30,is_active:1},
  {sku:'MER-002',name:'Topi Besakih',sell_price:50000,buy_price:30000,stock_qty:3,warehouse_qty:0,is_active:1},
  {sku:'MER-003',name:'Gelang Besakih',sell_price:20000,buy_price:12000,stock_qty:null,warehouse_qty:null,is_active:1},
  {sku:'MER-004',name:'Pin lama',sell_price:5000,buy_price:3000,stock_qty:2,warehouse_qty:40,is_active:0}
];
const movements=[
  {created_at:'2026-12-10T02:00:00.000Z',sku:'MER-001',product_name:'Kaos Besakih',kind:'SALE',location:'DISPLAY',quantity_delta:-1,balance_after:12,reason:'MR-9',actor_name:'petugas1'},
  {created_at:'2026-12-02T01:00:00.000Z',sku:'MER-002',product_name:'Topi Besakih',kind:'TRANSFER',location:'DISPLAY',quantity_delta:5,balance_after:3,reason:'Pindah ke display',actor_name:'koordinator'}
];

test('jendela periode memakai batas hari WITA, bukan UTC',()=>{
  const rows=[
    {id:'a',created_at:'2026-11-30T16:30:00.000Z'}, // 1 Des 00.30 WITA → masuk
    {id:'b',created_at:'2026-11-30T15:00:00.000Z'}, // 30 Nov 23.00 WITA → luar
    {id:'c',created_at:'2026-12-17T15:59:59.000Z'}, // 17 Des 23.59 WITA → masuk
    {id:'d',created_at:'2026-12-17T16:00:00.000Z'}  // 18 Des 00.00 WITA → luar
  ];
  assert.deepEqual(stockWindow(rows,'2026-12-01','2026-12-17').map(r=>r.id),['a','c']);
  // Tanggal tidak terbaca tidak disembunyikan diam-diam.
  assert.equal(stockWindow([{id:'x',created_at:null}],'2026-12-01','2026-12-17').length,1);
});

test('catatan stok per barang mengikuti peringatan Beranda',()=>{
  assert.equal(stockFlag(products[0]),'');
  assert.equal(stockFlag(products[1]),'Stok 5 atau kurang');
  assert.equal(stockFlag(products[2]),'Stok awal belum dicatat');
  assert.equal(stockFlag(products[3]),'Display perlu diisi');
  assert.equal(stockFlag({sku:'X',stock_qty:1,warehouse_qty:null}),'Stok gudang belum dihitung · Stok 5 atau kurang');
  assert.equal(stockFlag({sku:'U',stock_qty:1,warehouse_qty:null,...K}),'Stok 5 atau kurang');
});

test('Daftar Stok: kolom harga beli dan nilai stok hanya untuk pemegang izin biaya',()=>{
  const open=stockListSheets(products,{canCost:true,today:'2026-12-17'})[0];
  assert.deepEqual(headers(open),['SKU','Nama barang','Harga jual','Harga beli','Stok display','Stok gudang','Total stok','Nilai stok','Status','Catatan stok']);
  assert.deepEqual(open.rows[0],{sku:'MER-001',name:'Kaos Besakih',sell:90000,cost:60000,display:12,warehouse:30,total:42,value:42*60000,status:'Aktif',note:''});
  // Barang tanpa stok awal: tidak ditulis 0, dan nilai stoknya kosong.
  assert.deepEqual([open.rows[2].display,open.rows[2].total,open.rows[2].value],[null,null,null]);
  const plain=stockListSheets(products,{today:'2026-12-17'})[0];
  assert.deepEqual(headers(plain),['SKU','Nama barang','Harga jual','Stok display','Stok gudang','Total stok','Status','Catatan stok']);
  assert.equal('cost' in plain.rows[0],false);
  assert.equal('value' in plain.rows[0],false);
});

test('Daftar Stok: kolom pemilik hanya muncul bila ada barang UMKM, dan lembar Keterangan mencatat filter',()=>{
  const [sheet,notes]=stockListSheets([...products,{sku:'UMKM-KOPI-01',name:'Kopi Bubuk 250 g',sell_price:15000,buy_price:12500,stock_qty:8,warehouse_qty:4,is_active:1,...K}],
    {canCost:true,query:'kopi',owner:'Barang UMKM (titipan)',today:'2026-12-17'});
  assert.equal(headers(sheet)[2],'Pemilik');
  assert.equal(headers(sheet)[4],'Harga beli / harga UMKM');
  assert.deepEqual([sheet.rows[0].owner,sheet.rows.at(-1).owner],['BP','UMKM Kopi Kintamani Bu Sari']);
  const note=label=>notes.rows.find(r=>r.label===label)?.value;
  assert.equal(note('Filter nama atau SKU'),'kopi');
  assert.equal(note('Pemilik barang'),'Barang UMKM (titipan)');
  assert.equal(note('Jumlah barang'),'5');
  assert.equal(note('Belum dicatat stok awalnya'),'1 barang');
  assert.match(note('Harga beli dan nilai stok'),/^Ditampilkan/);
  assert.match(stockListSheets(products,{})[1].rows.find(r=>r.label==='Harga beli dan nilai stok').value,/Tidak ditampilkan/);
});

test('Riwayat Stok: isi mengikuti layar dan Keterangan menyebut periode serta kelengkapan',()=>{
  const [sheet,notes]=stockMovementSheets(movements,{from:'2026-12-01',to:'2026-12-17',meta:{served:'2026-12-01',limit:10000,fetched:2},today:'2026-12-17'});
  assert.deepEqual(headers(sheet),['Waktu','SKU','Nama barang','Jenis','Lokasi','Perubahan','Saldo akhir lokasi','Alasan','Petugas']);
  assert.deepEqual(sheet.rows[0],{time:'2026-12-10T02:00:00.000Z',sku:'MER-001',name:'Kaos Besakih',kind:'Terjual',location:'Display',delta:-1,balance:12,reason:'MR-9',actor:'petugas1'});
  assert.equal(sheet.rows[1].kind,'Pindah stok');
  const note=label=>notes.rows.find(r=>r.label===label)?.value;
  assert.equal(note('Periode'),'2026-12-01 sampai 2026-12-17');
  assert.equal(note('Jumlah mutasi'),'2');
  assert.match(note('Kelengkapan'),/^Lengkap/);
  // Batas baris tercapai atau gateway lama: file ikut memperingatkan.
  assert.match(stockMovementSheets(movements,{from:'2026-01-01',to:'2026-12-17',meta:{served:'2026-01-01',limit:2,fetched:2}})[1].rows.find(r=>r.label==='Kelengkapan').value,/Belum tentu lengkap/);
  assert.match(stockMovementSheets(movements,{from:'2026-01-01',to:'2026-12-17',meta:{served:null,limit:10000,fetched:5}})[1].rows.find(r=>r.label==='Kelengkapan').value,/Belum tentu lengkap/);
});

test('Riwayat Stok: kolom pemilik dan keterangan tanggungan muncul untuk barang UMKM',()=>{
  const sheet=stockMovementSheets([{created_at:'2026-12-05T03:00:00.000Z',sku:'UMKM-KOPI-01',product_name:'Kopi Bubuk 250 g',kind:'ADJUST',location:'DISPLAY',
    quantity_delta:-1,balance_after:7,reason:'Barang rusak',actor_name:'koordinator',umkm_loss_borne_by:'BP',...K}],{from:'2026-12-01',to:'2026-12-17'})[0];
  assert.equal(headers(sheet)[3],'Pemilik');
  assert.equal(sheet.rows[0].owner,'UMKM Kopi Kintamani Bu Sari');
  assert.equal(sheet.rows[0].reason,'Barang rusak · selisih ditanggung BP');
});

test('kedua ekspor menghasilkan workbook dua lembar yang terbaca Excel',async()=>{
  for(const sheets of [stockListSheets(products,{canCost:true,today:'2026-12-17'}),
    stockMovementSheets(movements,{from:'2026-12-01',to:'2026-12-17',meta:{served:'2026-12-01',limit:10000,fetched:2},today:'2026-12-17'})]){
    const files=await unpack(createXlsx(sheets));
    assert.ok(files.has('xl/worksheets/sheet1.xml')&&files.has('xl/worksheets/sheet2.xml'));
    const workbook=files.get('xl/workbook.xml');
    assert.match(workbook,/name="Keterangan"/);
    const first=files.get('xl/worksheets/sheet1.xml');
    assert.match(first,/<autoFilter/);
    // Angka tersimpan sebagai angka supaya bisa dijumlah langsung di Excel.
    assert.match(first,/<c r="[A-Z]+2"><v>-?\d+<\/v><\/c>/);
  }
});
