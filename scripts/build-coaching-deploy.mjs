// Tambal HANYA rute coaching ke snapshot portal-api yang aktif (pola build-assets-deploy.mjs).
//
//   node scripts/generate-cloud-modules.mjs --only=hr,coaching,coaching-links
//   node scripts/build-coaching-deploy.mjs <snapshot-aktif.ts> <sha256-snapshot>
//
// Snapshot aktif = portal-api yang sedang tayang (bandingkan dulu dengan versi di dashboard
// Supabase). Hasil ditulis ke supabase/deploy/portal-api/index.ts. Bila snapshot sudah memuat
// modul ini, hanya isi modulnya yang diganti; bagian lain tidak disentuh.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parse} from './cloud-tools/node_modules/acorn/dist/acorn.mjs';

const output=new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),[input,expectedHash]=process.argv.slice(2);
const digest=value=>createHash('sha256').update(value).digest('hex');
const raw=readFileSync(input||output);
if(digest(raw)!==expectedHash)throw new Error('Berikan berkas snapshot dan SHA-256 berkas tersebut.');
let source=raw.toString('utf8');
const top=new Set();
for(const node of parse(source,{ecmaVersion:'latest',sourceType:'module'}).body){
  if(node.id)top.add(node.id.name);
  for(const declaration of node.declarations||[])top.add(declaration.id.name);
  for(const specifier of node.specifiers||[])top.add(specifier.local.name);
}
const once=(needle,from=0)=>{const at=source.indexOf(needle,from);if(at<0||source.indexOf(needle,at+1)>=0)throw new Error('Batas snapshot berubah: '+needle);return at;};

let code=readFileSync(new URL('../supabase/functions/_shared/portal/coaching.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
const imported=[];
code=code.replace(/^import \{([^}]+)\} from '\.\/(?:db|auth|files|arrays)\.mjs';\n/gm,(_,names)=>{imported.push(...names.split(',').map(name=>name.trim()));return '';});
if(/^import /m.test(code))throw new Error('Impor tak terduga di modul coaching.');
for(const name of imported)if(new RegExp('\\b'+name+'\\b').test(code)&&!top.has(name))throw new Error('Pembantu snapshot tidak ditemukan: '+name);

const begin='// BEGIN Coaching (build-coaching-deploy.mjs)\n',end='// END Coaching\n',anchor='async function hrRoutes(';
const section=begin+'const __coaching = (() => {\n'+code.replace(/^export /gm,'').trimEnd()+'\nreturn { coachingRoutes };\n})();\n'+end;
const route='  if (p[0] === "coaching") return await __coaching.coachingRoutes(c);\n';
if(source.includes(begin)){
  const from=once(begin),to=once(end)+end.length;
  source=source.slice(0,from)+section+source.slice(to);once(route);
}else{
  // Rute lama ada di dalam hrRoutes, tepat di antara tautan formulir dan tinjauan impor.
  const from=once('  if (p[0] === "coaching") {\n'),to=once('  if (p[0] === "imports") {\n');
  if(to<from||to-from>6000)throw new Error('Batas rute coaching berubah.');
  source=source.slice(0,from)+route+source.slice(to);
  const at=once(anchor);source=source.slice(0,at)+section+source.slice(at);
}
parse(source,{ecmaVersion:'latest',sourceType:'module'});
writeFileSync(output,source);
console.log(JSON.stringify({source_sha256:expectedHash,output_sha256:digest(source)}));
