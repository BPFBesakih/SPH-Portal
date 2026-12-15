import test from 'node:test';
import assert from 'node:assert/strict';
import {reportWorkbook,trainingWorkbook} from '../public/report-exports.js';
import {createXlsx} from '../public/xlsx-export.js';

async function zipEntries(blob){
  const bytes=new Uint8Array(await blob.arrayBuffer()),view=new DataView(bytes.buffer),decoder=new TextDecoder(),files=new Map();
  let cursor=0;
  while(cursor+30<=bytes.length&&view.getUint32(cursor,true)===0x04034b50){
    const size=view.getUint32(cursor+18,true),nameLength=view.getUint16(cursor+26,true),extra=view.getUint16(cursor+28,true);
    const name=decoder.decode(bytes.subarray(cursor+30,cursor+30+nameLength));
    const begin=cursor+30+nameLength+extra;files.set(name,decoder.decode(bytes.subarray(begin,begin+size)));
    cursor=begin+size;
  }
  assert(view.getUint32(cursor,true)===0x02014b50,'ZIP central directory is required');
  return files;
}

test('XLSX is a complete Office Open XML archive with filters and typed WITA dates',async()=>{
  const {blob,count,filename}=reportWorkbook('patroli',[{id:'L1',activity_type:'PATROLI',occurred_at:'2026-10-26T16:30:00Z',created_at:'2026-10-26T16:30:00Z',employee_name:'Made',activity_notes:'Rute parkir',latitude:-8.37,longitude:115.45}],{});
  assert.equal(count,1);assert.match(filename,/\.xlsx$/);assert.equal(blob.type,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const files=await zipEntries(blob);
  for(const name of ['[Content_Types].xml','_rels/.rels','xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/styles.xml','xl/worksheets/sheet1.xml'])assert(files.has(name),`Missing ${name}`);
  const sheet=files.get('xl/worksheets/sheet1.xml');
  assert.match(sheet,/<pane ySplit="1"/);assert.match(sheet,/<autoFilter ref="A1:M2"/);
  const excelSerial=(Date.UTC(2026,9,27,0,30)-Date.UTC(1899,11,30))/86400000;
  assert(sheet.includes(`<c r="A2" s="3"><v>${excelSerial}</v></c>`));
  assert.match(sheet,/<c r="H2"><v>-8\.37<\/v><\/c>/);
});

test('XLSX reserves both default fills and applies the maroon fill to visible headers',async()=>{
  for(const type of ['patroli','coaching','briefings']){
    const {blob}=reportWorkbook(type,[]);
    const files=await zipEntries(blob),styles=files.get('xl/styles.xml'),sheet=files.get('xl/worksheets/sheet1.xml');
    assert.match(styles,/<fills count="\d+"><fill><patternFill patternType="none"\/><\/fill><fill><patternFill patternType="gray125"\/><\/fill><fill><patternFill patternType="solid"><fgColor rgb="FF7B1E34"\/>/);
    assert.match(styles,/<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"\/>/);
    assert.match(sheet,/<c r="A1" s="1" t="inlineStr">/);
  }
});

test('patroli export excludes non-patrol rows, applies inclusive WITA range, and preserves full notes',async()=>{
  const rows=[
    {id:'1',activity_type:'PATROLI',occurred_at:'2026-10-26T16:30:00Z',activity_notes:'Temuan '.repeat(200)},
    {id:'2',activity_type:'JAGA',occurred_at:'2026-10-27T00:00:00Z'},
    {id:'3',activity_type:'PATROLI',occurred_at:'2026-10-25T16:00:00Z'}
  ];
  const output=reportWorkbook('patroli',rows,{from:'2026-10-27',to:'2026-10-27'});
  assert.equal(output.count,1);
  const sheet=(await zipEntries(output.blob)).get('xl/worksheets/sheet1.xml');
  assert(sheet.includes('Temuan '.repeat(200)));assert(!sheet.includes('>2</t>'));assert(!sheet.includes('>3</t>'));
});

test('coaching exports complete notes as text, never as Excel formulas',async()=>{
  const output=reportWorkbook('coaching',[{id:'c1',employee_name:'Ayu',coach_name:'Made',held_at:'2026-10-25T09:00:00Z',topic:'K3',constraints_notes:'=HYPERLINK("https://evil.invalid")',guidance_notes:'Periksa & laporkan <temuan>',agreement_notes:'Tindak lanjut',open_actions:2}]);
  const sheet=(await zipEntries(output.blob)).get('xl/worksheets/sheet1.xml');
  assert.equal(output.count,1);assert(sheet.includes('=HYPERLINK(&quot;https://evil.invalid&quot;)'));
  assert(!sheet.includes('<f>'));assert(sheet.includes('Periksa &amp; laporkan &lt;temuan&gt;'));
  assert.match(sheet,/<c r="H2"><v>2<\/v><\/c>/);
});

test('wewarah export keeps notes, absent staff, archive state, and dates',async()=>{
  const output=reportWorkbook('briefings',[{id:'b1',held_on:'2026-10-26',employee_name:'Komang',department:'Sekretariat',section:'SDM',absent_notes:'Nihil',briefing_notes:'Pengarahan pagi',deleted_at:null,submitted_at:'2026-10-26T01:30:00Z'}]);
  assert.equal(output.count,1);
  const sheet=(await zipEntries(output.blob)).get('xl/worksheets/sheet1.xml');
  assert(sheet.includes('Nihil'));assert(sheet.includes('Pengarahan pagi'));assert(sheet.includes('Aktif'));
  assert.match(sheet,/<c r="A2" s="2"><v>\d+<\/v><\/c>/);
});

test('training exports overlapping WITA periods with one row per event',async()=>{
  const events=[
    {title:'Akhir Februari',starts_at:'2028-02-29T16:00:00Z',ends_at:'2028-02-29T17:00:00Z',status:'CANCELLED'},
    {title:'Lintas Bulan',starts_at:'2028-02-29T15:30:00Z',ends_at:'2028-02-29T16:30:00Z',status:'COMPLETED',participant_count:'4'},
    {title:'Selesai Tepat Tengah Malam',starts_at:'2028-02-28T15:00:00Z',ends_at:'2028-02-28T16:00:00Z',status:'COMPLETED'},
    {title:'Lintas Tahun',starts_at:'2027-12-31T15:30:00Z',ends_at:'2027-12-31T16:30:00Z',status:'PLANNED'}
  ];
  const cases=[
    [{period:'harian',day:'2028-02-29'},'harian-2028-02-29',['Lintas Bulan']],
    [{period:'bulanan',month:'02',year:'2028'},'bulanan-2028-02',['Selesai Tepat Tengah Malam','Lintas Bulan']],
    [{period:'bulanan',month:'03',year:'2028'},'bulanan-2028-03',['Lintas Bulan','Akhir Februari']],
    [{period:'tahunan',year:'2028'},'tahunan-2028',['Lintas Tahun','Selesai Tepat Tengah Malam','Lintas Bulan','Akhir Februari']]
  ];
  for(const [period,suffix,titles] of cases){
    const output=trainingWorkbook(events,period);
    assert.equal(output.filename,`pelatihan-${suffix}.xlsx`);
    assert.equal(output.count,titles.length);
    const files=await zipEntries(output.blob),sheet=files.get('xl/worksheets/sheet1.xml');
    assert.match(files.get('xl/workbook.xml'),/name="Kegiatan &amp; Pelatihan"/);
    assert.deepEqual([...sheet.matchAll(/<c r="A[2-9]" t="inlineStr"><is><t xml:space="preserve">([^<]*)<\/t>/g)].map(match=>match[1]),titles);
  }
  const daily=trainingWorkbook(events,{period:'harian',day:'2028-02-29'});
  const sheet=(await zipEntries(daily.blob)).get('xl/worksheets/sheet1.xml');
  const serial=(Date.UTC(2028,1,29,23,30)-Date.UTC(1899,11,30))/86400000;
  assert(sheet.includes(`<c r="D2" s="3"><v>${serial}</v></c>`));
  assert.match(sheet,/>Selesai<\/t>/);
  assert.match(sheet,/<c r="H2"><v>4<\/v><\/c>/);
});

test('training export validates requested periods and handles an empty result',()=>{
  assert.throws(()=>trainingWorkbook([],{period:'harian',day:'2027-02-29'}),/tanggal yang valid/);
  assert.throws(()=>trainingWorkbook([],{period:'bulanan',month:'13',year:'2028'}),/bulan yang valid/);
  assert.throws(()=>trainingWorkbook([],{period:'tahunan',year:'2099.5'}),/Pilih tahun/);
  assert.equal(trainingWorkbook([],{period:'tahunan',year:'2028'}).count,0);
});

test('validation rejects invalid ranges, unsupported modules, and too many Excel columns',()=>{
  assert.throws(()=>reportWorkbook('coaching',[],{from:'2026-10-27',to:'2026-10-26'}),/Tanggal awal/);
  assert.throws(()=>reportWorkbook('coaching',[],{from:'2026-02-30'}),/Format tanggal/);
  assert.throws(()=>reportWorkbook('other',[]),/tidak dikenal/);
  assert.throws(()=>createXlsx([{name:'Invalid',columns:Array.from({length:16385},()=>({header:'Col',key:'x'})),rows:[]}]),/melebihi batas/);
});
