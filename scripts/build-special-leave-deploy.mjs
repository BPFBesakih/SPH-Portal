// Replace only the existing leave handler in a verified gateway snapshot. A snapshot that already
// carries the special-leave module gets only that module refreshed (same as the attendance builder).
// Usage: node scripts/build-special-leave-deploy.mjs <snapshot.ts> <sha256>
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {build} from './cloud-tools/node_modules/esbuild/lib/main.js';
import {parse} from './cloud-tools/node_modules/acorn/dist/acorn.mjs';
const [sourcePath,expectedHash]=process.argv.slice(2);
if(!sourcePath||!/^[a-f0-9]{64}$/.test(expectedHash||''))throw new Error('Pass gateway snapshot and verified SHA-256.');
const source=readFileSync(resolve(sourcePath),'utf8');
const sha=createHash('sha256').update(source).digest('hex');
if(sha!==expectedHash)throw new Error('Gateway snapshot hash mismatch.');
const begin='// BEGIN SPECIAL LEAVE MODULE\n',end='// END SPECIAL LEAVE MODULE\n';
const once=needle=>{const at=source.indexOf(needle);if(at<0||source.indexOf(needle,at+1)>=0)throw new Error('Leave module boundary not found exactly once.');return at;};
const refreshing=source.includes(begin);
const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
const handlers=ast.body.filter(n=>n.type==='FunctionDeclaration'&&n.id?.name==='leaveRoutes');
if(handlers.length!==1)throw new Error('Expected exactly one existing leaveRoutes handler.');
const handler=handlers[0];
const result=await build({entryPoints:[resolve('supabase/functions/_shared/portal/leaves.mjs')],write:false,bundle:true,format:'iife',globalName:'__specialLeave',platform:'neutral',target:'es2022',packages:'external',legalComments:'none'});
const moduleText=result.outputFiles[0].text;
if(/^import /m.test(moduleText))throw new Error('Unexpected import in isolated leave module.');
const replacement=begin+moduleText+end+'async function leaveRoutes(context,services){return __specialLeave.leaveRoutes(context,services);}';
if(refreshing&&(once(end)<once(begin)||once(end)>handler.start))throw new Error('Leave module boundary is out of order.');
const patched=refreshing?source.slice(0,once(begin))+begin+moduleText+source.slice(once(end)):source.slice(0,handler.start)+replacement+source.slice(handler.end);
parse(patched,{ecmaVersion:'latest',sourceType:'module'});
// All bytes outside this one handler or module remain exactly as in the supplied snapshot.
const output=resolve('supabase/deploy/portal-api/index.ts');writeFileSync(output,patched);
console.log(JSON.stringify({source_sha256:sha,output,output_sha256:createHash('sha256').update(patched).digest('hex'),patches:[refreshing?'special-leave module only':'existing leaveRoutes handler only']}));
