import {permitted,post} from './api.js';
import {dialog,esc,formatDate,number,toast} from './ui.js';
import {action,changed,col,filterForm,heading,link,navigate,pager,read,section,select,table} from './asset-ui.js';

// Persetujuan Aset. Pengajuan yang menunggu dikelompokkan per ruangan supaya Pengelola cukup memeriksa daftar perubahannya
// lalu menyetujui sekali. Barang hilang dan penghapusan tetap ditinjau satu per satu.
const route='asset-approvals',pageSize=50;
const roomName=room=>room==='-'||!room?'Tanpa lokasi':room;
// Tanggal cek selalu berubah pada setiap pengecekan, jadi tidak perlu ditinjau. Catatan perpindahan sudah ada di rincian.
const automatic=/^(Lokasi|Pengguna): .* → /;
export function proposalLines(row) {
  const lines=String(row.proposal_summary||'').split('\n').filter(line=>line&&!line.startsWith('Terakhir dicek:'));
  const note=String(row.notes||'').split(' · ').filter(part=>part&&!automatic.test(part)).join(' · ');
  if(!lines.length)lines.push('Tidak ada perubahan data');
  if(note&&row.kind!=='Edit Data Aset')lines.push('Catatan: '+note);
  if(row.backdate_reason)lines.push('Tanggal cek '+formatDate(row.event_date)+', alasan: '+row.backdate_reason);
  return lines;
}
const files=row=>(row.files||[]).map(f=>`<a href="/api/files/${encodeURIComponent(f.id)}" download>${esc(f.original_name||'Unduh lampiran')}</a>`).join('<br>');

export async function approvalsPage(ctx,eventTable) {
  const manager=permitted('assets.events.approve'),decision=ctx.params.decision||(manager?'PENDING':'ALL');
  if(manager&&decision==='PENDING')return ctx.params.room?roomPage(ctx):roomsPage(ctx,eventTable);
  const data=await read('assets/events',{decision:decision==='ALL'?'':decision,mine:manager?'':'1',page:ctx.params.page,page_size:25});
  ctx.events=data.rows;
  return heading(manager?'Persetujuan Aset':'Pengajuan Saya',manager?'Riwayat pengajuan dan keputusannya.':'Pantau pengajuan perubahanmu dan hasil keputusan Pengelola. Pengecekan yang sama dengan catatan langsung tersimpan tanpa pengajuan.')+
    section('',statusFilter(decision)+eventTable(ctx,data.rows)+pager(ctx,data.total));
}
const statusFilter=decision=>filterForm(select('Status','decision',[{id:'ALL',name:'Semua status'},{id:'PENDING',name:'Menunggu persetujuan'},{id:'APPROVED',name:'Disetujui'},{id:'REJECTED',name:'Ditolak'}],decision,null),route);
async function roomsPage(ctx,eventTable) {
  const [{rooms},solo]=await Promise.all([read('assets/events/rooms'),read('assets/events',{decision:'PENDING',review:'SOLO',page:ctx.params.page,page_size:25})]);
  ctx.events=solo.rows;
  const total=rooms.reduce((sum,r)=>sum+r.total,0);
  return heading('Persetujuan Aset','Buka satu ruangan, periksa perubahannya, lalu setujui sekaligus. Data resmi berubah setelah disetujui.')+
    section('',statusFilter('PENDING'))+
    section(total?`Per ruangan · ${number(total)} pengajuan`:'Per ruangan',table([
      col('Ruangan','room',r=>`<strong>${esc(roomName(r.room))}</strong>`),
      col('Pengajuan','total',r=>`${number(r.total)}<small class="asset-location-split">${number(r.total-r.pemda)} BP · ${number(r.pemda)} Pemda</small>`),
      col('Paling lama','oldest',r=>esc(formatDate(r.oldest))),
      col('Actions','',r=>link('Buka',route,{room:r.room||'-'},'arrow','primary'))],rooms,'Tidak ada pengajuan yang menunggu.'))+
    (solo.total?section(`Barang hilang dan penghapusan · ${number(solo.total)} pengajuan`,'<p class="asset-approval-note">Ditinjau satu per satu karena mengeluarkan barang dari register.</p>'+eventTable(ctx,solo.rows)+pager(ctx,solo.total)):'');
}
async function roomPage(ctx) {
  const room=ctx.params.room,data=await read('assets/events',{decision:'PENDING',review:'ROOM',room,page:ctx.params.page,page_size:pageSize});
  ctx.events=ctx.approvals=data.rows;
  return heading(roomName(room),'Hapus centang pada barang yang meragukan, lalu setujui sisanya. Buka Tinjau untuk menolak dengan alasan.',link('Semua ruangan',route,{},'location'))+
    section('',data.rows.length?`<div class="asset-batch"><label class="check-field"><input type="checkbox" data-all-approvals checked> Centang semua</label><span data-approval-count role="status"></span></div>`+
      table([col('Setujui','',r=>`<label class="check-field"><input type="checkbox" data-approval="${esc(r.id)}" checked aria-label="Setujui ${esc(r.asset_code)}"></label>`),
        col('Barang','asset_name',r=>`<div><strong>${esc(r.asset_name)}</strong><br><code>${esc(r.asset_code)}</code></div>`),
        col('Perubahan','proposal_summary',r=>`<div><div class="asset-proposal-summary">${proposalLines(r).map(esc).join('\n')}</div>${files(r)}</div>`),
        col('Pengaju','reporter_name',r=>`<div>${esc(r.reporter_name||'—')}<br><small>${esc(r.kind)} · ${esc(formatDate(r.event_date))}</small></div>`),
        col('Actions','',r=>action('Tinjau','event-decide',r.id,'audit','text'))],data.rows,'','asset-approval-table')+pager(ctx,data.total,pageSize)+
      `<div class="asset-approval-bar">${action('Setujui','approve-room','','check','primary')}</div>`
      :'<p class="asset-empty">Tidak ada lagi pengajuan yang menunggu di ruangan ini.</p>');
}
export function bindApprovals(ctx,panel) {
  const all=panel.querySelector('[data-all-approvals]');
  if(!all)return;
  const boxes=[...panel.querySelectorAll('[data-approval]')],button=panel.querySelector('[data-as-action="approve-room"]');
  const update=()=>{
    const count=boxes.filter(box=>box.checked).length;
    all.checked=count===boxes.length;all.indeterminate=count>0&&count<boxes.length;
    button.disabled=!count;button.querySelector('span').textContent=count?`Setujui ${number(count)} pengajuan`:'Setujui';
    panel.querySelector('[data-approval-count]').textContent=`${number(count)} dari ${number(boxes.length)} dicentang`;
  };
  panel.addEventListener('change',e=>{
    if(e.target===all)boxes.forEach(box=>{box.checked=all.checked;});
    if(e.target===all||boxes.includes(e.target))update();
  });
  update();
}
export async function approveRoom(ctx,panel) {
  const picked=new Set([...panel.querySelectorAll('[data-approval]:checked')].map(box=>box.dataset.approval));
  const {approved,skipped}=await post('assets/events/approve',{events:ctx.approvals.filter(r=>picked.has(r.id)).map(r=>({id:r.id,row_version:r.row_version}))});
  const message=approved?`${number(approved)} pengajuan disetujui.`:'Belum ada yang disetujui.';
  // Halaman berikutnya bergeser setelah sebagian disetujui, jadi kembali ke halaman pertama ruangan ini.
  if(Number(ctx.params.page)>1){toast(message);navigate(route,{room:ctx.params.room});}else changed(message);
  if(skipped.length)dialog(`${number(skipped.length)} pengajuan belum disetujui`,`<p>${approved?'Pengajuan lain sudah disetujui. ':''}Yang berikut masih menunggu:</p><ul class="asset-location-new">${skipped.map(s=>`<li><code>${esc(s.asset_code)}</code> ${esc(s.reason)}</li>`).join('')}</ul>`);
}
