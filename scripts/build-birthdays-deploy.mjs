// Tambal HANYA rute Ulang Tahun ke snapshot portal-api yang aktif (pola build-attendance-deploy.mjs).
//
//   node scripts/build-birthdays-deploy.mjs <snapshot-aktif.ts> <sha256-snapshot>
//
// Snapshot aktif = portal-api yang sedang tayang (bandingkan dulu dengan versi di dashboard
// Supabase). Hasil ditulis ke supabase/deploy/portal-api/index.ts. Bila snapshot sudah memuat
// modul ini, hanya isi modulnya yang diganti; bagian lain tidak disentuh.
//
// Tidak ada migrasi: pengaturannya satu baris di portal.app_settings, dan foto dibaca dari selfie
// absen lewat db.storage.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {build} from './cloud-tools/node_modules/esbuild/lib/main.js';
import {parse} from './cloud-tools/node_modules/acorn/dist/acorn.mjs';

const [sourcePath,expectedHash]=process.argv.slice(2);
const digest=text=>createHash('sha256').update(text).digest('hex');
if(!sourcePath||!/^[a-f0-9]{64}$/.test(expectedHash||''))throw new Error('Berikan snapshot gateway dan SHA-256-nya.');
let source=readFileSync(resolve(sourcePath),'utf8');
if(digest(source)!==expectedHash)throw new Error('SHA-256 snapshot berbeda.');
const once=(text,needle)=>{const at=text.indexOf(needle);if(at<0||text.indexOf(needle,at+1)>=0)throw new Error('Batas snapshot berubah: '+needle);return at;};

const bundled=await build({stdin:{contents:"export {birthdayRoutes} from './birthdays.mjs';\n",resolveDir:resolve('supabase/functions/_shared/portal'),sourcefile:'birthdays-entry.mjs',loader:'js'},
 write:false,bundle:true,format:'esm',platform:'neutral',target:'es2022',packages:'external',external:['node:*','npm:*'],legalComments:'none'});
const imports=[],aliases=[];
let code=bundled.outputFiles[0].text.replace(/^import \{([^}]+)\} from "(node:[a-z_]+)";\n/gm,(_,names,from)=>{
 const parts=names.split(',').map(name=>name.trim()).filter(Boolean).map(name=>{const [original,local=original]=name.split(/\s+as\s+/);return {original,local};});
 imports.push(`import { ${parts.map(part=>`${part.original} as __birthday_${part.local}`).join(', ')} } from "${from}";`);
 for(const part of parts)aliases.push(`const ${part.local} = __birthday_${part.local};`);
 return '';
});
if(/^import /m.test(code))throw new Error('Impor tak terduga di modul Ulang Tahun.');
const exported=code.match(/\nexport \{\n\s*birthdayRoutes\n\};\n?$/);
if(!exported)throw new Error('Ekspor birthdayRoutes tidak ditemukan.');
code=code.slice(0,exported.index);

const begin='// BEGIN Ulang Tahun (build-birthdays-deploy.mjs)\n',end='// END Ulang Tahun\n';
const section=`${begin}const __birthdays = (() => {
${aliases.join('\n')}
${code}
return { birthdayRoutes };
})();
// AppError snapshot supaya status 403/404/422 tidak berubah menjadi 503.
function adoptBirthdayError(error) {
  if (!(error instanceof AppError) && error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status < 600) throw new AppError(error.status, error.message, error.details);
  throw error;
}
${end}`;
const importBlock=imports.join('\n')+'\n';
const route='  if (p[0] === "birthdays") {\n    const result = await __birthdays.birthdayRoutes({ db, user, p, method, body }, { announcementsManager, audit, readPhoto: (key) => db.storage.get(key) }).catch(adoptBirthdayError);\n    assert(result !== undefined, "Alamat API tidak ditemukan.", 404);\n    return result;\n  }\n';
if(source.includes(begin)){
 const from=once(source,begin),to=once(source,end)+end.length;
 source=source.slice(0,from)+section+source.slice(to);
 const oldImports=/^(?:import \{[^\n}]*\b__birthday_[^\n}]*\} from "node:[a-z_]+";\n)+/gm;
 if([...source.matchAll(oldImports)].length!==1)throw new Error('Impor modul Ulang Tahun harus satu blok.');
 source=source.replace(oldImports,()=>importBlock);
 once(source,route);
}else{
 const anchor='async function routeOperation(';once(source,anchor);
 source=source.replace(anchor,()=>section+anchor);
 const guard='  await guardLeaveRoleChanges({ db, user, p, method, body }, assert);\n';once(source,guard);
 source=source.replace(guard,()=>guard+route);
 source=importBlock+source;
}
parse(source,{ecmaVersion:'latest',sourceType:'module'});
writeFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),source);
console.log(JSON.stringify({source_sha256:expectedHash,output_sha256:digest(source)}));
