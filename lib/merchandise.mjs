import {all,one,get,insert,update,run,tx,audit,assert,AppError,text,integer,enumValue,today,now,uid,date} from './db.mjs';
import {digest,has,requireAccess} from './auth.mjs';

const price=value=>integer(value,'Harga (rupiah)',0,1000000000);
const qty=value=>integer(value,'Jumlah barang',0,1000000);
// Stok per barang ada di dua tempat: DISPLAY (stock_qty, tempat barang dijual; stok
// lama sebelum pemisahan adalah stok display) dan GUDANG (warehouse_qty). NULL berarti
// belum pernah dihitung, berbeda dari 0.
// Barang titipan UMKM: umkm_partner_id terisi, buy_price = harga UMKM (hak UMKM per barang).
const productFields='p.id,p.sku,p.name,p.buy_price,p.sell_price,p.stock_qty,p.warehouse_qty,p.is_active,p.row_version,p.created_at,p.umkm_partner_id,mp.code umkm_partner_code,mp.name umkm_partner_name';
const LOCATIONS=['DISPLAY','GUDANG'];
const stockColumn=location=>location==='GUDANG'?'warehouse_qty':'stock_qty';
const PAYMENT_METHODS=['TUNAI','QRIS','TRANSFER','CARD','LAINNYA'];
const LOW_STOCK=5,STOCK_EXPORT_LIMIT=10000;
// Barang titipan UMKM (keputusan tim Bisnis & Keuangan 25 November 2026): harga jual =
// harga UMKM + 20%, dibulatkan ke atas ke kelipatan Rp500 (di bawah Rp5.000 ke kelipatan
// Rp100). Selisih pembulatan masuk keuntungan BP. Rumus yang sama dipakai tampilan
// (public/merchandise.js, umkmPricing) untuk pratinjau; nilai yang tersimpan dari server.
const UMKM_MARKUP_PCT=20;
const UMKM_TAKEOUT_REASONS=['DIAMBIL_UMKM','RUSAK','TIDAK_LAKU','BERHENTI','LAINNYA'];
const umkmPrice=value=>integer(value,'Harga UMKM (rupiah)',100,100000000);
function umkmSellPrice(cost){
  const scaled=cost*(100+UMKM_MARKUP_PCT);
  const step=scaled<5000*100?100:500;
  return Math.ceil(scaled/(step*100))*step;
}
const isActive=row=>row.is_active===1||row.is_active===true;
const visibleProduct=(row,costs)=>costs?row:(({buy_price,...rest})=>rest)(row);
const withoutCost=(row,costs)=>costs?row:(({unit_cost,...rest})=>rest)(row);
const optionalText=(value,label,max)=>value===undefined||value===null||(typeof value==='string'&&!value.trim())?null:text(value,label,max);
const monthOf=day=>String(day).slice(0,7);
const witaMidnight=day=>new Date(`${day}T00:00:00+08:00`).toISOString();
const saleItems=(db,id)=>all(db,'SELECT * FROM merchandise_sale_items WHERE sale_id=? ORDER BY created_at,id',id);
const canCosts=(db,user)=>has(db,user,'merchandise.catalog.costs');
const stockHistory='SELECT m.*,p.sku,p.name product_name,p.umkm_partner_id,mp.name umkm_partner_name,u.username actor_name FROM merchandise_stock_movements m JOIN merchandise_products p ON p.id=m.product_id LEFT JOIN merchandise_umkm_partners mp ON mp.id=p.umkm_partner_id JOIN users u ON u.id=m.created_by';

function movementsSince(db,from){
  return all(db,`${stockHistory} WHERE m.created_at>=? ORDER BY m.created_at DESC,m.id DESC LIMIT ${STOCK_EXPORT_LIMIT}`,witaMidnight(from));
}

function receiptStockMayHaveBeenUsed(db,productId,docId){
  const received=one(db,`SELECT created_at,product_stock_version FROM merchandise_stock_movements
    WHERE product_id=? AND umkm_doc_id=? AND kind='IN' AND quantity_delta>0
    ORDER BY created_at,id LIMIT 1`,productId,docId);
  if(!received)return true;
  // Barang dari beberapa tanda terima bercampur dalam satu SKU. Mutasi keluar setelah
  // penerimaan bisa memakai stok dari tanda terima ini, meski saldo kemudian bertambah.
  return Boolean(one(db,`SELECT m.id FROM merchandise_stock_movements m
    LEFT JOIN merchandise_sales s ON s.id=m.sale_id
    LEFT JOIN merchandise_umkm_docs d ON d.id=m.umkm_doc_id
    WHERE m.product_id=? AND m.quantity_delta<0
      AND (m.kind='ADJUST' OR (m.kind='SALE' AND COALESCE(s.status,'COMPLETED')='COMPLETED')
        OR (m.kind='TAKEOUT' AND COALESCE(d.status,'ACTIVE')='ACTIVE'))
      AND (CASE WHEN m.product_stock_version IS NOT NULL AND CAST(? AS INTEGER) IS NOT NULL
        THEN m.product_stock_version>? ELSE m.created_at>=? END)
    LIMIT 1`,productId,received.product_stock_version,received.product_stock_version,received.created_at));
}

function umkmLossesForReport(db,from,to,costs){
  const movements=all(db,`SELECT m.id,m.product_id,m.location,m.quantity_delta,m.unit_cost,m.created_at,m.reason,
      p.sku,p.name product_name,p.umkm_partner_id,mp.name umkm_partner_name
    FROM merchandise_stock_movements m JOIN merchandise_products p ON p.id=m.product_id
    JOIN merchandise_umkm_partners mp ON mp.id=p.umkm_partner_id
    WHERE m.kind='ADJUST' AND m.umkm_loss_borne_by='BP' AND m.quantity_delta<>0
      AND m.created_at>=? AND m.created_at<?
    ORDER BY m.created_at,COALESCE(m.product_stock_version,0),m.id`,from,to);
  const outstanding=new Map(),entries=[];
  for(const movement of movements){
    const day=new Date(Date.parse(movement.created_at)+8*3600000).toISOString().slice(0,10);
    const key=[monthOf(day),movement.product_id,movement.location].join('/');
    if(!outstanding.has(key))outstanding.set(key,{losses:[],first:0});
    const pending=outstanding.get(key);
    const delta=Number(movement.quantity_delta);
    if(delta<0){
      pending.losses.push({movement,remaining:-delta});
      entries.push(movement);
      continue;
    }
    let recovered=delta;
    while(recovered>0&&pending.first<pending.losses.length){
      const loss=pending.losses[pending.first];
      const matched=Math.min(recovered,loss.remaining);
      entries.push({...movement,id:movement.id+':'+loss.movement.id,
        quantity_delta:matched,unit_cost:loss.movement.unit_cost});
      loss.remaining-=matched;
      recovered-=matched;
      if(!loss.remaining)pending.first++;
    }
  }
  return entries.map(movement=>withoutCost(movement,costs));
}

function reportedPayment(sale){
  // Arsip impor memakai penanda eksplisit saat CARD belum tersedia di formulir.
  const legacy=sale.sold_on>='2026-11-01'&&sale.sold_on<='2026-11-07'&&sale.payment_method==='LAINNYA';
  return legacy&&/(?:^|;)\s*pembayaran CARD \(kategori lainnya\)(?=\s*(?:[.;]|$))/i.test(sale.note||'')?'CARD':sale.payment_method;
}

// Satu pembaruan baris barang untuk semua lokasi yang berubah, lalu satu baris riwayat
// per lokasi. Perubahan berisi {location, delta} atau {location, target} (saldo baru).
// extra: kolom tambahan mutasi barang UMKM (umkm_doc_id, unit_cost, umkm_loss_borne_by).
function applyStock(db,user,product,kind,changes,reason,saleId=null,extra={}){
  const balance={DISPLAY:product.stock_qty,GUDANG:product.warehouse_qty},values={},rows=[];
  for(const change of changes){
    const before=balance[change.location],setsBalance=change.target!==undefined;
    assert(setsBalance||before!==null,'Stok belum dihitung.',409);
    const after=setsBalance?change.target:before+change.delta;
    assert(Number.isSafeInteger(after)&&after>=0&&after<=1000000,'Stok tidak cukup atau jumlah melebihi batas.',409);
    balance[change.location]=after;values[stockColumn(change.location)]=after;
    rows.push({location:change.location,delta:setsBalance?(before===null?after:after-before):change.delta,before,after});
  }
  update(db,'merchandise_products',product.id,product.row_version,values);
  const saved=[];
  for(const row of rows)saved.push(insert(db,'merchandise_stock_movements',{
    product_id:product.id,sale_id:saleId,kind,location:row.location,quantity_delta:row.delta,
    balance_before:row.before,balance_after:row.after,reason,created_by:user.id,
    product_stock_version:product.umkm_partner_id?product.row_version+1:null,...extra
  }));
  return saved;
}
function productList(db,user){
  const costs=canCosts(db,user);
  return all(db,`SELECT ${productFields} FROM merchandise_products p LEFT JOIN merchandise_umkm_partners mp ON mp.id=p.umkm_partner_id ORDER BY p.sku`).map(p=>visibleProduct(p,costs));
}
function saleList(db,user,from,to){
  const costs=canCosts(db,user);
  const rows=all(db,'SELECT * FROM merchandise_sales WHERE sold_on>=? AND sold_on<=? ORDER BY created_at DESC,id DESC',from,to);
  const itemsBySale=new Map(rows.map(row=>[row.id,[]]));
  if(rows.length){
    const items=all(db,`SELECT i.* FROM merchandise_sale_items i JOIN merchandise_sales s ON s.id=i.sale_id
      WHERE s.sold_on>=? AND s.sold_on<=? ORDER BY i.sale_id,i.created_at,i.id`,from,to);
    for(const item of items)itemsBySale.get(item.sale_id)?.push(withoutCost(item,costs));
  }
  return rows.map(r=>({
    ...r,payment_method:reportedPayment(r),...(!costs?{cost_total:undefined}:{}),
    items:itemsBySale.get(r.id)
  }));
}
function salesOverview(db,from,to){
  const row=one(db,`WITH sales AS (
    SELECT id,total,cost_total FROM merchandise_sales WHERE sold_on>=? AND sold_on<=? AND status='COMPLETED'
  ) SELECT count(*) AS transaction_count,coalesce(sum(total),0) AS revenue,coalesce(sum(cost_total),0) AS cost,
    (SELECT coalesce(sum(i.quantity),0) FROM merchandise_sale_items i JOIN sales ON sales.id=i.sale_id) AS units_sold
    FROM sales`,from,to);
  return {transaction_count:Number(row.transaction_count),units_sold:Number(row.units_sold),revenue:Number(row.revenue),cost:Number(row.cost)};
}
function dateRange(url){
  const todayValue=today();
  const from=date(url.searchParams.get('from')||`${todayValue.slice(0,7)}-01`);
  const to=date(url.searchParams.get('to')||todayValue);
  assert(from<=to,'Tanggal awal harus lebih dahulu daripada tanggal akhir.');
  return {from,to};
}
function totals(sales){
  const active=sales.filter(s=>s.status==='COMPLETED');
  return {
    transaction_count:active.length,
    units_sold:active.flatMap(s=>s.items).reduce((n,i)=>n+Number(i.quantity),0),
    revenue:active.reduce((n,s)=>n+Number(s.total),0),
    cost:active.reduce((n,s)=>n+Number(s.cost_total||0),0)
  };
}

function partnerValues(b){
  const phone=optionalText(b.phone,'Nomor WhatsApp',20);
  assert(phone===null||/^\+?[0-9][0-9 -]{5,18}$/.test(phone),'Nomor WhatsApp hanya berisi angka, spasi, tanda hubung, atau + di depan.');
  return {name:text(b.name,'Nama usaha',160),owner_name:optionalText(b.owner_name,'Nama pemilik',160),phone,
    address:optionalText(b.address,'Alamat',300),notes:optionalText(b.notes,'Catatan',500)};
}
function umkmPartners(db){
  return all(db,`SELECT u.*,CAST((SELECT count(*) FROM merchandise_products p WHERE p.umkm_partner_id=u.id) AS INTEGER) product_count,
    CAST((SELECT coalesce(sum(coalesce(p.stock_qty,0)+coalesce(p.warehouse_qty,0)),0) FROM merchandise_products p WHERE p.umkm_partner_id=u.id) AS INTEGER) stock_total
    FROM merchandise_umkm_partners u ORDER BY u.name,u.code`);
}
function umkmDocs(db,user,where,args){
  const costs=canCosts(db,user);
  const docs=all(db,`SELECT d.*,p.code partner_code,p.name partner_name,u.username actor_name,v.username voided_by_name FROM merchandise_umkm_docs d
    JOIN merchandise_umkm_partners p ON p.id=d.partner_id JOIN users u ON u.id=d.created_by LEFT JOIN users v ON v.id=d.voided_by
    WHERE ${where} ORDER BY d.created_at DESC,d.id DESC`,...args);
  return docs.map(d=>({...d,items:all(db,'SELECT * FROM merchandise_umkm_doc_items WHERE doc_id=? ORDER BY line_no',d.id).map(i=>withoutCost(i,costs))}));
}
// SKU barang UMKM: UMKM-<kode mitra>-<nomor>. Awalan UMKM- tidak bisa dipakai barang BP.
function nextUmkmSku(db,partner){
  const prefix=`UMKM-${partner.code}-`;
  const used=new Set(all(db,'SELECT sku FROM merchandise_products WHERE sku LIKE ?',prefix+'%').map(r=>r.sku));
  for(let n=1;n<10000;n++){const sku=prefix+String(n).padStart(2,'0');if(!used.has(sku))return sku;}
  assert(false,'Nomor SKU barang UMKM untuk mitra ini sudah habis.',409);
}
// Baris dokumen terima/takeout. Barang baru (nama + harga UMKM) hanya di tanda terima.
const docLines=(items,label,allowNew)=>{
  assert(Array.isArray(items)&&items.length>0&&items.length<=50,`Isi 1–50 barang dalam satu ${label}.`);
  return items.map(i=>{
    assert(allowNew||i?.product_id,'Takeout hanya untuk barang UMKM yang sudah terdaftar.');
    return {
      product_id:i.product_id?text(i.product_id,'ID barang',64):null,
      location:i.location===undefined||i.location===null||i.location===''?'DISPLAY':enumValue(i.location,LOCATIONS,'Lokasi stok'),
      quantity:integer(i.quantity,'Jumlah barang',1,1000000),
      name:i.product_id?null:text(i.name,'Nama barang',160),
      cost:i.product_id?null:umkmPrice(i.umkm_price)
    };
  });
};
const docNumber=prefix=>`${prefix}-${today().replaceAll('-','')}-${uid().slice(0,8).toUpperCase()}`;
const locationName=location=>location==='GUDANG'?'gudang':'display';

// Barang titipan UMKM: mitra, terima barang, takeout, dan pembatalan dokumen. Keuangan
// membayar UMKM dari Ekspor Penjualan Bulanan; portal tidak mencatat pembayaran.
function umkmRoutes(c){
  const {db,user,p,method,body:b={},url}=c;
  const section=p[2],key=p[3],verb=p[4];
  if(section==='partners'&&method==='GET'&&!key){
    requireAccess(db,user,'merchandise.umkm.read');
    return {items:umkmPartners(db)};
  }
  if(section==='partners'&&method==='POST'&&!key){
    requireAccess(db,user,'merchandise.umkm.receive');
    const code=text(b.code,'Kode mitra',8).toUpperCase(),values=partnerValues(b);
    assert(/^[A-Z0-9]{2,8}$/.test(code),'Kode mitra 2–8 huruf atau angka, tanpa spasi.');
    return tx(db,()=>{
      assert(!one(db,'SELECT id FROM merchandise_umkm_partners WHERE code=?',code),'Kode mitra sudah dipakai.',409);
      const saved=insert(db,'merchandise_umkm_partners',{code,...values,is_active:1,created_by:user.id});
      audit(db,user,'CREATE','merchandise_umkm_partners',saved.id,{code});
      return saved;
    });
  }
  if(section==='partners'&&method==='PATCH'&&key&&!verb){
    requireAccess(db,user,'merchandise.umkm.receive');
    const values=partnerValues(b);
    if(b.is_active!==undefined){assert(typeof b.is_active==='boolean','Status mitra tidak valid.');values.is_active=Number(b.is_active);}
    return tx(db,()=>{
      const saved=update(db,'merchandise_umkm_partners',key,b.row_version,values);
      audit(db,user,'UPDATE','merchandise_umkm_partners',key,{fields:Object.keys(values)});
      return saved;
    });
  }
  if(section==='docs'&&method==='GET'&&!verb){
    requireAccess(db,user,'merchandise.umkm.read');
    if(key){
      const [doc]=umkmDocs(db,user,'d.id=?',[key]);
      assert(doc,'Data tidak ditemukan.',404);
      return {...doc,partner:get(db,'merchandise_umkm_partners',doc.partner_id)};
    }
    const {from,to}=dateRange(url);
    return {from,to,items:umkmDocs(db,user,'d.doc_date>=? AND d.doc_date<=?',[from,to])};
  }
  if(section==='receipts'&&method==='POST'&&!key){
    requireAccess(db,user,'merchandise.umkm.receive');
    const partnerId=text(b.partner_id,'Mitra UMKM',64),counterpart=text(b.counterpart_name,'Nama perwakilan UMKM',120);
    const note=optionalText(b.note,'Catatan',300),lines=docLines(b.items,'tanda terima',true);
    return tx(db,()=>{
      const partner=get(db,'merchandise_umkm_partners',partnerId);
      assert(isActive(partner),'Mitra UMKM nonaktif tidak dapat menitipkan barang.',409);
      const docNo=docNumber('TU');
      const doc=insert(db,'merchandise_umkm_docs',{doc_no:docNo,kind:'TERIMA',partner_id:partner.id,doc_date:today(),counterpart_name:counterpart,reason:null,note,status:'ACTIVE',created_by:user.id});
      const grouped=new Map(),names=new Set(),order=[];
      for(const line of lines){
        let product;
        if(line.product_id){
          product=get(db,'merchandise_products',line.product_id);
          assert(product.umkm_partner_id===partner.id,`${product.name} bukan barang titipan ${partner.name}.`,409);
          assert(isActive(product),`${product.name} nonaktif. Aktifkan dulu di Daftar Barang.`,409);
        }else{
          const lower=line.name.toLowerCase();
          assert(!names.has(lower)&&!one(db,'SELECT id FROM merchandise_products WHERE umkm_partner_id=? AND lower(name)=?',partner.id,lower),`${line.name} sudah terdaftar untuk ${partner.name}. Pilih dari daftar barang.`,409);
          names.add(lower);
          product=insert(db,'merchandise_products',{sku:nextUmkmSku(db,partner),name:line.name,buy_price:line.cost,sell_price:umkmSellPrice(line.cost),
            stock_qty:0,warehouse_qty:0,is_active:1,umkm_partner_id:partner.id,created_by:user.id});
          audit(db,user,'CREATE','merchandise_products',product.id,{sku:product.sku,umkm_partner:partner.code});
        }
        if(!grouped.has(product.id))grouped.set(product.id,{product,changes:[]});
        const entry=grouped.get(product.id);
        assert(!entry.changes.some(change=>change.location===line.location),`${product.name} di ${locationName(line.location)} tercatat dua kali.`);
        entry.changes.push({location:line.location,delta:line.quantity});
        order.push({product,location:line.location,quantity:line.quantity});
      }
      for(let i=0;i<order.length;i++){
        const {product,location,quantity}=order[i];
        insert(db,'merchandise_umkm_doc_items',{doc_id:doc.id,line_no:i+1,product_id:product.id,sku:product.sku,product_name:product.name,
          location,quantity,unit_cost:Number(product.buy_price),sell_price:Number(product.sell_price)});
      }
      for(const {product,changes} of grouped.values()){
        applyStock(db,user,product,'IN',changes,`Terima barang UMKM ${docNo}`,null,{umkm_doc_id:doc.id,unit_cost:Number(product.buy_price)});
      }
      audit(db,user,'UMKM_RECEIVE','merchandise_umkm_docs',doc.id,{doc_no:docNo,partner:partner.code,lines:lines.length});
      return {id:doc.id,doc_no:docNo};
    });
  }
  if(section==='takeouts'&&method==='POST'&&!key){
    requireAccess(db,user,'merchandise.umkm.receive');
    const partnerId=text(b.partner_id,'Mitra UMKM',64),counterpart=text(b.counterpart_name,'Nama pengambil',120);
    const reason=enumValue(b.reason,UMKM_TAKEOUT_REASONS,'Alasan takeout');
    const note=reason==='LAINNYA'?text(b.note,'Keterangan alasan takeout',300):optionalText(b.note,'Catatan',300);
    const lines=docLines(b.items,'takeout',false);
    return tx(db,()=>{
      const partner=get(db,'merchandise_umkm_partners',partnerId);
      const docNo=docNumber('TO');
      const doc=insert(db,'merchandise_umkm_docs',{doc_no:docNo,kind:'TAKEOUT',partner_id:partner.id,doc_date:today(),counterpart_name:counterpart,reason,note,status:'ACTIVE',created_by:user.id});
      const grouped=new Map(),order=[];
      for(const line of lines){
        if(!grouped.has(line.product_id)){
          const product=get(db,'merchandise_products',line.product_id);
          assert(product.umkm_partner_id===partner.id,`${product.name} bukan barang titipan ${partner.name}.`,409);
          grouped.set(line.product_id,{product,changes:[]});
        }
        const entry=grouped.get(line.product_id),available=Number(entry.product[stockColumn(line.location)]??0);
        assert(!entry.changes.some(change=>change.location===line.location),`${entry.product.name} di ${locationName(line.location)} tercatat dua kali.`);
        assert(available>=line.quantity,`Stok ${locationName(line.location)} ${entry.product.name} hanya ${available}.`,409);
        entry.changes.push({location:line.location,delta:-line.quantity});
        order.push({product:entry.product,location:line.location,quantity:line.quantity});
      }
      for(let i=0;i<order.length;i++){
        const {product,location,quantity}=order[i];
        insert(db,'merchandise_umkm_doc_items',{doc_id:doc.id,line_no:i+1,product_id:product.id,sku:product.sku,product_name:product.name,
          location,quantity,unit_cost:Number(product.buy_price),sell_price:Number(product.sell_price)});
      }
      for(const {product,changes} of grouped.values()){
        applyStock(db,user,product,'TAKEOUT',changes,`Takeout barang UMKM ${docNo}`,null,{umkm_doc_id:doc.id,unit_cost:Number(product.buy_price)});
      }
      audit(db,user,'UMKM_TAKEOUT','merchandise_umkm_docs',doc.id,{doc_no:docNo,partner:partner.code,reason,lines:lines.length});
      return {id:doc.id,doc_no:docNo};
    });
  }
  if(section==='docs'&&key&&verb==='void'&&method==='POST'){
    requireAccess(db,user,'merchandise.sales.void');
    const reason=text(b.reason,'Alasan pembatalan',300);
    return tx(db,()=>{
      const doc=get(db,'merchandise_umkm_docs',key);
      assert(doc.status==='ACTIVE','Dokumen sudah dibatalkan.',409);
      assert(doc.row_version===b.row_version,'Dokumen berubah. Muat ulang.',409);
      assert(monthOf(doc.doc_date)===monthOf(today()),'Dokumen bulan sebelumnya tidak dapat dibatalkan. Catat takeout atau koreksi stok di bulan ini.',409);
      const grouped=new Map();
      for(const item of all(db,'SELECT * FROM merchandise_umkm_doc_items WHERE doc_id=? ORDER BY line_no',doc.id)){
        if(!grouped.has(item.product_id)){
          const product=get(db,'merchandise_products',item.product_id);
          if(doc.kind==='TERIMA')assert(!receiptStockMayHaveBeenUsed(db,product.id,doc.id),
            product.name+': stok mungkin sudah terjual atau di-takeout, atau pernah dikoreksi turun setelah tanda terima ini. Gunakan takeout atau koreksi stok.',409);
          grouped.set(product.id,{product,changes:[]});
        }
        const entry=grouped.get(item.product_id),amount=Number(item.quantity);
        if(doc.kind==='TERIMA'){
          const available=Number(entry.product[stockColumn(item.location)]??0);
          assert(available>=amount,`Stok ${locationName(item.location)} ${entry.product.name} tinggal ${available}; sebagian barang dari tanda terima ini sudah terjual atau di-takeout. Gunakan takeout atau koreksi stok.`,409);
        }
        entry.changes.push({location:item.location,delta:doc.kind==='TERIMA'?-amount:amount});
      }
      const kind=doc.kind==='TERIMA'?'IN':'TAKEOUT';
      for(const {product,changes} of grouped.values())
        applyStock(db,user,product,kind,changes,`Pembatalan ${doc.doc_no}: ${reason}`,null,{umkm_doc_id:doc.id,unit_cost:Number(product.buy_price)});
      const updated=update(db,'merchandise_umkm_docs',doc.id,b.row_version,{status:'VOID',void_reason:reason,voided_at:now(),voided_by:user.id});
      audit(db,user,'UMKM_VOID','merchandise_umkm_docs',doc.id,{doc_no:doc.doc_no,reason});
      return {ok:true,status:updated.status};
    });
  }
  return undefined;
}

function recordSale(db,user,b){
  assert(Array.isArray(b.items)&&b.items.length>0&&b.items.length<=50,'Pilih 1–50 barang dalam transaksi.');
  const items=b.items.map(i=>({product_id:text(i.product_id,'ID barang',64),quantity:integer(i.quantity,'Jumlah beli',1,10000)}));
  assert(new Set(items.map(i=>i.product_id)).size===items.length,'Barang yang sama tidak boleh dimasukkan dua kali.');
  const payment=enumValue(b.payment_method,PAYMENT_METHODS,'Metode pembayaran');
  const note=b.note?text(b.note,'Catatan',300):null;
  const checkoutKey=b.idempotency_key;
  assert(checkoutKey===undefined||(typeof checkoutKey==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(checkoutKey)),
    'Kunci transaksi kasir tidak valid.');
  return tx(db,()=>{
    const saleId=uid();
    if(checkoutKey){
      const orderedItems=[...items].sort((a,b)=>a.product_id<b.product_id?-1:a.product_id>b.product_id?1:0);
      const fingerprint=digest(JSON.stringify([payment,note,orderedItems]));
      const key=checkoutKey.toLowerCase();
      // The deferred sale FK lets concurrent requests reserve the key before reading stock.
      const claimed=run(db,`INSERT INTO merchandise_checkouts(cashier_id,client_key,payload_hash,sale_id) VALUES(?,?,?,?)
        ON CONFLICT(cashier_id,client_key) DO NOTHING`,user.id,key,fingerprint,saleId);
      if(!claimed.changes){
        const receipt=one(db,`SELECT c.payload_hash,s.id,s.sale_no,s.sold_on,s.total FROM merchandise_checkouts c
          JOIN merchandise_sales s ON s.id=c.sale_id WHERE c.cashier_id=? AND c.client_key=?`,user.id,key);
        if(receipt?.payload_hash!==fingerprint)throw new AppError(409,'Kunci transaksi sudah dipakai untuk penjualan berbeda.',{checkout_conflict:true});
        return {id:receipt.id,sale_no:receipt.sale_no,total:Number(receipt.total),sold_on:receipt.sold_on};
      }
    }
    const snapshot=items.map(item=>{
      const product=get(db,'merchandise_products',item.product_id);
      assert(product.is_active===1,'Barang tidak aktif.',409);
      assert(product.stock_qty!==null,'Stok awal barang belum diisi.',409);
      // Penjualan hanya dari display; barang di gudang dipindahkan dulu.
      assert(product.stock_qty>=item.quantity,product.warehouse_qty>0
        ?`Stok display ${product.name} tidak mencukupi (tersisa ${product.stock_qty}). Gudang masih ${product.warehouse_qty}: catat "Pindah ke display" dulu.`
        :`Stok ${product.name} tidak mencukupi.`,409);
      const partner=product.umkm_partner_id?get(db,'merchandise_umkm_partners',product.umkm_partner_id):null;
      return {...item,product,partner,subtotal:item.quantity*product.sell_price,cost_total:item.quantity*product.buy_price};
    });
    const total=snapshot.reduce((n,item)=>n+item.subtotal,0);
    const costTotal=snapshot.reduce((n,item)=>n+item.cost_total,0);
    assert(Number.isSafeInteger(total)&&Number.isSafeInteger(costTotal),'Total transaksi tidak valid.');
    const soldOn=today(),saleNo=`MR-${soldOn.replaceAll('-','')}-${uid().slice(0,8).toUpperCase()}`;
    const sale=insert(db,'merchandise_sales',{id:saleId,sale_no:saleNo,sold_on:soldOn,payment_method:payment,status:'COMPLETED',total,cost_total:costTotal,note,created_by:user.id});
    for(const item of snapshot){
      insert(db,'merchandise_sale_items',{sale_id:sale.id,product_id:item.product.id,sku:item.product.sku,product_name:item.product.name,quantity:item.quantity,unit_price:item.product.sell_price,unit_cost:item.product.buy_price,subtotal:item.subtotal,
        umkm_partner_id:item.partner?.id??null,umkm_partner_name:item.partner?.name??null,umkm_markup_pct:item.partner?UMKM_MARKUP_PCT:null});
      applyStock(db,user,item.product,'SALE',[{location:'DISPLAY',delta:-item.quantity}],`Penjualan ${saleNo}`,sale.id);
    }
    audit(db,user,'SALE','merchandise_sales',sale.id,{sale_no:saleNo,total,item_count:items.length});
    return {id:sale.id,sale_no:saleNo,total,sold_on:soldOn};
  });
}
export function merchandiseRoutes(c){
  const {db,user,p,method,body:b={},url}=c;
  if(p[0]!=='merchandise')return undefined;
  const part=p[1],id=p[2],action=p[3];
  if(part==='umkm')return umkmRoutes(c);
  if(method==='GET'&&(!part||part==='overview')){
    requireAccess(db,user,'merchandise.catalog.read');
    const products=productList(db,user),{from,to}=dateRange(url);
    const reports=has(db,user,'merchandise.reports.read');
    const summary=reports?salesOverview(db,from,to):totals([]);
    let todaySales;
    if(url.searchParams.get('today')==='1'&&has(db,user,'merchandise.sales.read')){
      const day=today();
      const daily=reports&&from===day&&to===day?summary:salesOverview(db,day,day);
      todaySales={revenue:daily.revenue,count:daily.transaction_count,units:daily.units_sold};
    }
    return {products_total:products.length,products_uninitialized:products.filter(r=>r.stock_qty===null).length,
      // Perlu restock: total display + gudang 5 atau kurang (gudang belum dihitung = 0).
      products_low:products.filter(r=>r.stock_qty!==null&&r.stock_qty+(r.warehouse_qty??0)<=LOW_STOCK).length,
      // Perlu diisi dari gudang: display 5 atau kurang padahal gudang masih ada.
      products_display_low:products.filter(r=>isActive(r)&&r.stock_qty!==null&&r.stock_qty<=LOW_STOCK&&r.warehouse_qty>0).length,
      products_warehouse_uncounted:products.filter(r=>isActive(r)&&r.warehouse_qty===null).length,
      ...summary,today_sales:todaySales,...(!canCosts(db,user)?{cost:undefined}:{}),
      capabilities:{
        catalog_manage:has(db,user,'merchandise.catalog.manage'),
        costs:canCosts(db,user),
        stock_record:has(db,user,'merchandise.stock.record'),
        stock_adjust:has(db,user,'merchandise.stock.adjust'),
        sales_create:has(db,user,'merchandise.sales.create'),
        checkout_idempotency:true,
        sales_void:has(db,user,'merchandise.sales.void'),
        reports,
        export:has(db,user,'merchandise.reports.export'),
        umkm_read:has(db,user,'merchandise.umkm.read'),
        umkm_receive:has(db,user,'merchandise.umkm.receive')
      }};
  }
  if(part==='products'&&method==='GET'&&!id){
    requireAccess(db,user,'merchandise.catalog.read');
    return {items:productList(db,user)};
  }
  if(part==='products'&&method==='POST'&&!id){
    requireAccess(db,user,'merchandise.catalog.manage');
    const sku=text(b.sku,'SKU',40).toUpperCase(),name=text(b.name,'Nama barang',160);
    assert(/^[A-Z0-9-]+$/.test(sku),'SKU hanya boleh huruf, angka, dan tanda hubung.');
    assert(!sku.startsWith('UMKM-'),'Awalan UMKM- khusus barang titipan UMKM, yang ditambahkan lewat Barang UMKM → Terima barang.');
    return tx(db,()=>{
      assert(!one(db,'SELECT id FROM merchandise_products WHERE sku=?',sku),'Kode barang sudah dipakai.',409);
      const saved=insert(db,'merchandise_products',{sku,name,buy_price:price(b.buy_price),sell_price:price(b.sell_price),stock_qty:null,warehouse_qty:null,is_active:1,created_by:user.id});
      audit(db,user,'CREATE','merchandise_products',saved.id,{sku});
      return visibleProduct(saved,canCosts(db,user));
    });
  }
  if(part==='products'&&id&&method==='PATCH'&&!action){
    requireAccess(db,user,'merchandise.catalog.manage');
    return tx(db,()=>{
      const old=get(db,'merchandise_products',id);
      const values={};
      if(b.name!==undefined)values.name=text(b.name,'Nama barang',160);
      if(old.umkm_partner_id){
        // Barang UMKM: harga jual selalu harga UMKM + 20%, dibulatkan (tidak diketik manual).
        assert(b.sell_price===undefined,'Harga jual barang UMKM dihitung otomatis dari harga UMKM. Ubah harga UMKM-nya.');
        if(b.buy_price!==undefined){const cost=umkmPrice(b.buy_price);values.buy_price=cost;values.sell_price=umkmSellPrice(cost);}
      }else{
        if(b.sell_price!==undefined)values.sell_price=price(b.sell_price);
        if(b.buy_price!==undefined)values.buy_price=price(b.buy_price);
      }
      if(b.is_active!==undefined){assert(typeof b.is_active==='boolean','Status barang tidak valid.');values.is_active=Number(b.is_active);}
      assert(Object.keys(values).length,'Tidak ada perubahan.');
      const saved=update(db,'merchandise_products',id,b.row_version,values);
      audit(db,user,'UPDATE','merchandise_products',id,{fields:Object.keys(values)});
      return visibleProduct(saved,canCosts(db,user));
    });
  }
  if(part==='products'&&id&&action==='stock'&&method==='POST'){
    requireAccess(db,user,'merchandise.stock.record');
    const kind=enumValue(b.kind,['INITIAL','IN','ADJUST','TRANSFER'],'Jenis mutasi stok');
    // Tanpa lokasi berarti DISPLAY, sehingga kiriman tampilan lama tetap bermakna sama.
    // Untuk TRANSFER, lokasi adalah tujuan: DISPLAY = pindah dari gudang ke display.
    const location=b.location===undefined||b.location===null?'DISPLAY':enumValue(b.location,LOCATIONS,'Lokasi stok');
    if(kind==='ADJUST')requireAccess(db,user,'merchandise.stock.adjust');
    const amount=qty(b.quantity),reason=text(b.reason,'Alasan perubahan stok',300);
    const warehouseStart=kind==='INITIAL'&&location==='DISPLAY'&&b.warehouse_quantity!==undefined&&b.warehouse_quantity!==null&&b.warehouse_quantity!==''?qty(b.warehouse_quantity):null;
    return tx(db,()=>{
      const product=get(db,'merchandise_products',id);
      assert(product.row_version===b.row_version,'Stok berubah. Muat ulang daftar barang.',409);
      const umkm=Boolean(product.umkm_partner_id);
      assert(!umkm||kind==='TRANSFER'||kind==='ADJUST','Stok barang UMKM bertambah lewat Barang UMKM → Terima barang dan berkurang lewat Takeout.',409);
      const current=product[stockColumn(location)],source=location==='GUDANG'?'DISPLAY':'GUDANG';
      let changes;
      if(kind==='INITIAL'){
        assert(current===null,location==='GUDANG'?'Stok awal gudang sudah dicatat. Gunakan barang masuk, pindah stok, atau koreksi.':'Stok awal sudah dicatat. Gunakan barang masuk atau penyesuaian.',409);
        changes=[{location,target:amount}];
        if(warehouseStart!==null){
          assert(product.warehouse_qty===null,'Stok awal gudang sudah dicatat.',409);
          changes.push({location:'GUDANG',target:warehouseStart});
        }
      }else if(kind==='TRANSFER'){
        assert(product.stock_qty!==null,'Masukkan stok awal terlebih dahulu.',409);
        assert(product.warehouse_qty!==null,'Hitung stok awal gudang terlebih dahulu.',409);
        assert(amount>0,'Jumlah barang yang dipindah harus lebih dari nol.');
        const available=product[stockColumn(source)];
        assert(available>=amount,`Stok ${source==='GUDANG'?'gudang':'display'} ${product.name} hanya ${available}.`,409);
        changes=[{location:source,delta:-amount},{location,delta:amount}];
      }else{
        assert(current!==null,location==='GUDANG'?'Hitung stok awal gudang terlebih dahulu.':'Masukkan stok awal terlebih dahulu.',409);
        assert(kind!=='IN'||amount>0,'Jumlah barang masuk harus lebih dari nol.');
        changes=[kind==='IN'?{location,delta:amount}:{location,target:amount}];
      }
      let extra={};
      if(umkm&&kind==='ADJUST'){
        // Selisih koreksi barang UMKM: ditanggung BP (BP membayar UMKM sebesar harga UMKM;
        // koreksi tambah mengurangi tanggungan itu) atau tidak (UMKM).
        const delta=amount-Number(current);
        const borne=b.loss_borne_by===undefined||b.loss_borne_by===null||b.loss_borne_by===''?null:enumValue(b.loss_borne_by,['BP','UMKM'],'Tanggungan selisih');
        assert(delta===0||borne,'Pilih apakah selisih koreksi barang UMKM ditanggung BP.');
        extra={unit_cost:Number(product.buy_price),umkm_loss_borne_by:delta===0?null:borne};
      }
      const moved=applyStock(db,user,product,kind,changes,reason,null,extra);
      audit(db,user,'STOCK_'+kind,'merchandise_products',id,{changes:moved.map(m=>({location:m.location,before:m.balance_before,after:m.balance_after})),reason});
      const after=Object.fromEntries(moved.map(m=>[stockColumn(m.location),m.balance_after]));
      return {ok:true,stock_qty:after.stock_qty??product.stock_qty,warehouse_qty:after.warehouse_qty??product.warehouse_qty,row_version:product.row_version+1};
    });
  }
  if(part==='stock'&&method==='GET'){
    requireAccess(db,user,'merchandise.stock.read');
    const since=url.searchParams.get('from'),costs=canCosts(db,user);
    if(!since)return {items:all(db,`${stockHistory} ORDER BY m.created_at DESC,m.id DESC LIMIT 2000`).map(m=>withoutCost(m,costs))};
    // Ekspor bulanan: semua mutasi sejak pukul 00.00 WITA tanggal awal periode.
    const from=date(since);
    return {from,limit:STOCK_EXPORT_LIMIT,items:movementsSince(db,from).map(m=>withoutCost(m,costs))};
  }
  if(part==='stock-export'&&!id&&method==='GET'){
    requireAccess(db,user,'merchandise.reports.read');
    requireAccess(db,user,'merchandise.reports.export');
    requireAccess(db,user,'merchandise.stock.read');
    const {from,to}=dateRange(url);
    const costs=canCosts(db,user);
    return tx(db,()=>({from,to,stock:productList(db,user),sales:saleList(db,user,from,to),movements:movementsSince(db,from).map(m=>withoutCost(m,costs))}));
  }
  if(part==='sales'&&method==='GET'&&!id){
    requireAccess(db,user,'merchandise.sales.read');
    const {from,to}=dateRange(url);
    return {items:saleList(db,user,from,to),from,to};
  }
  if(part==='sales'&&method==='POST'&&!id){
    requireAccess(db,user,'merchandise.sales.create');
    try {
      return recordSale(db,user,b);
    } catch(error) {
      // A gateway conflict or a lost reply does not prove the checkout was rolled back.
      if(b.idempotency_key && error instanceof AppError && [404,409,422].includes(error.status) && !error.details?.checkout_conflict){
        error.details={checkout_rejected:true};
      }
      throw error;
    }
  }
  if(part==='sales'&&id&&action==='void'&&method==='POST'){
    requireAccess(db,user,'merchandise.sales.void');
    const reason=text(b.reason,'Alasan pembatalan',300);
    return tx(db,()=>{
      const sale=get(db,'merchandise_sales',id);
      assert(sale.status==='COMPLETED','Transaksi sudah dibatalkan.',409);
      assert(sale.row_version===b.row_version,'Transaksi berubah. Muat ulang.',409);
      const items=saleItems(db,id);
      // Laporan bulanan menjadi dasar pembayaran Keuangan kepada UMKM, jadi transaksi berisi
      // barang UMKM tidak bisa dibatalkan setelah bulannya berganti (WITA).
      assert(!items.some(item=>item.umkm_partner_id)||monthOf(sale.sold_on)===monthOf(today()),
        'Transaksi bulan sebelumnya yang berisi barang UMKM tidak dapat dibatalkan, karena laporan bulanannya menjadi dasar pembayaran Keuangan kepada UMKM.',409);
      for(const item of items){
        const product=get(db,'merchandise_products',item.product_id);
        applyStock(db,user,product,'VOID',[{location:'DISPLAY',delta:item.quantity}],`Pembatalan ${sale.sale_no}: ${reason}`,sale.id);
      }
      const updated=update(db,'merchandise_sales',id,b.row_version,{status:'VOID',void_reason:reason,voided_at:now(),voided_by:user.id});
      audit(db,user,'VOID','merchandise_sales',id,{sale_no:sale.sale_no,reason});
      return {ok:true,status:updated.status};
    });
  }
  if(part==='reports'&&method==='GET'){
    requireAccess(db,user,'merchandise.reports.read');
    const {from,to}=dateRange(url),sales=saleList(db,user,from,to);
    const summary=totals(sales),costs=canCosts(db,user);
    const next=new Date(Date.parse(`${to}T00:00:00Z`)+86400000).toISOString().slice(0,10);
    const start=witaMidnight(from),end=witaMidnight(next);
    return {from,to,summary:costs?summary:(({cost,...rest})=>rest)(summary),sales,
      stock:productList(db,user),
      movements:has(db,user,'merchandise.stock.read')?
        all(db,`SELECT m.*,p.sku,p.name product_name,p.umkm_partner_id,mp.name umkm_partner_name
          FROM merchandise_stock_movements m JOIN merchandise_products p ON p.id=m.product_id
          LEFT JOIN merchandise_umkm_partners mp ON mp.id=p.umkm_partner_id
          WHERE m.created_at>=? AND m.created_at<?
          ORDER BY m.created_at DESC`,start,end).map(m=>withoutCost(m,costs)):[],
      umkm_losses:umkmLossesForReport(db,start,end,costs)};
  }
  if(part==='reports'&&p[2]==='export'&&method==='POST'){
    requireAccess(db,user,'merchandise.reports.export');
    audit(db,user,'EXPORT','merchandise_reports',b.period||today());
    return {ok:true};
  }
  return undefined;
}
