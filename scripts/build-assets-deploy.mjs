// Tambahkan rute ke snapshot aktif tanpa membangkitkan ulang modul Portal lainnya.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parse} from './cloud-tools/node_modules/acorn/dist/acorn.mjs';

const file='supabase/deploy/portal-api/index.ts', [input,expectedHash]=process.argv.slice(2);
const raw=readFileSync(input||file),digest=bytes=>createHash('sha256').update(bytes).digest('hex');
if(digest(raw)!==expectedHash)throw Error('Berikan berkas snapshot dan SHA-256 berkas tersebut.');
let source=raw.toString('utf8').replaceAll('\r\n','\n');
const top=new Set();
for(const n of parse(source,{ecmaVersion:'latest',sourceType:'module'}).body){
  if(n.id)top.add(n.id.name);
  for(const d of n.declarations||[])top.add(d.id.name);
  for(const sp of n.specifiers||[])top.add(sp.local.name);
}
function replaceOnce(old,next){
  if(source.split(old).length!==2)throw Error('Periksa batas snapshot: '+old);
  source=source.replace(old,()=>next);
}
function generated(name,exports){
  let body=readFileSync('supabase/functions/_shared/portal/'+name+'.mjs','utf8').replaceAll('\r\n','\n');
  const imports=[];
  body=body.replace(/^import \{([^}]+)\} from '(?:\.\/(?:db|auth|files|arrays)\.mjs|node:crypto)';\n/gm,(_,names)=>{imports.push(...names.split(',').map(x=>x.trim()));return '';});
  if(/^import /m.test(body))throw Error('Periksa impor '+name);
  for(const id of imports)if(new RegExp('\\b'+id+'\\b').test(body)&&!top.has(id))throw Error('Pembantu snapshot tidak ditemukan: '+id);
  return '(() => {\n'+body.replace(/^export /gm,'')+'\nreturn {'+exports.join(',')+'};\n})();\n';
}
const start='// BEGIN Aset dan Inventory\n',end='// END Aset dan Inventory\n';
const feature=start+'const __assetRegister='+generated('assets',['assetRoutes'])+'const __assetFinance='+generated('inventory',['assetFinanceRoutes'])+end;
if(source.includes(start)){
  const begin=source.indexOf(start),finish=source.indexOf(end,begin);
  if(finish<begin)throw Error('Batas akhir modul tidak ditemukan.');
  source=source.slice(0,begin)+feature+source.slice(finish+end.length);
}else{
  replaceOnce('async function routeOperation(',feature+'async function routeOperation(');
  const marker='  if (p[0] === "archives") return __archives.archiveRoutes(';
  replaceOnce(marker,'  if (p[0] === "assets" || p[0] === "inventory") {\n    const handler = p[0] === "inventory" || ["depreciation","reports"].includes(p[1]) ? __assetFinance.assetFinanceRoutes : __assetRegister.assetRoutes;\n    const result = await handler({db,user,p,method,body,url});\n    assert(result !== undefined,"Alamat API tidak ditemukan.",404);\n    return result;\n  }\n'+marker);
  replaceOnce('arsip: "SPH-Portal-Arsip"','arsip: "SPH-Portal-Arsip",\n  aset: "SPH-Portal-Aset"');
  replaceOnce('archives: "arsip" }[resource]','archives: "arsip", assets: "aset" }[resource]');
  replaceOnce('async function claimFile(db, user, id) {',
    'async function assetFileLinked(db,id) {\n  for(const table of ["asset_event_files","asset_barcode_reports"]){\n    const present=await one(db,"SELECT to_regclass(?) AS table_name","portal."+table);\n    if(present?.table_name && await one(db,`SELECT 1 FROM ${table} WHERE file_id=?`,id))return true;\n  }\n  return false;\n}\nasync function claimFile(db, user, id) {\n  assert(!await assetFileLinked(db,id),"Berkas sudah terhubung ke riwayat aset.",422);');
  replaceOnce('async function fileStorageModule(db, id) {','async function fileStorageModule(db, id) {\n  if(await assetFileLinked(db,id))return "aset";');
  replaceOnce('async function fileAllowed(db, user, id) {','async function fileAllowed(db, user, id) {\n  if(await assetFileLinked(db,id))return await can(db,user,"assets.events.read");');
  replaceOnce('return await __archives.archiveUploadAllowed(db, user) ? storeUpload','return (await __archives.archiveUploadAllowed(db, user) || await can(db,user,"assets.events.record")) ? storeUpload');
  replaceOnce('b.method === "GET" && b.path === "merchandise/stock-export"','b.method === "GET" && (["merchandise/stock-export","assets/reports","assets/depreciation"].includes(b.path) || b.path?.startsWith("inventory/"))');
}
// Upgrade the previous feature snapshot's private file-link lookup if necessary.
const oldFileLookup='  const present = await one(db,"SELECT to_regclass(\'portal.asset_event_files\') AS table_name");\n  return present?.table_name && await one(db,"SELECT 1 FROM asset_event_files WHERE file_id=?",id);';
if(source.includes(oldFileLookup))replaceOnce(oldFileLookup,'  for(const table of ["asset_event_files","asset_barcode_reports"]){\n    const present=await one(db,"SELECT to_regclass(?) AS table_name","portal."+table);\n    if(present?.table_name && await one(db,`SELECT 1 FROM ${table} WHERE file_id=?`,id))return true;\n  }\n  return false;');
parse(source,{ecmaVersion:'latest',sourceType:'module'});
writeFileSync(file,source);
console.log(digest(source)+'  '+file);
