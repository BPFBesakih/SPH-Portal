// Tambahkan Ojek Listrik ke snapshot gateway yang dijadikan dasar rilis.
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parse} from './cloud-tools/node_modules/acorn/dist/acorn.mjs';

const [snapshot, expectedHash] = process.argv.slice(2);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
if (!snapshot || !/^[a-f0-9]{64}$/.test(expectedHash || '')) throw new Error('Berikan snapshot gateway dan SHA-256-nya.');
const input = readFileSync(snapshot);
if (digest(input) !== expectedHash) throw new Error('SHA-256 snapshot berbeda.');
let source = input.toString('utf8');
const parseModule = code => parse(code,{ecmaVersion:'latest',sourceType:'module'});
const bindings = new Set();
for (const declaration of parseModule(source).body) {
  if (declaration.id) bindings.add(declaration.id.name);
  for (const variable of declaration.declarations || []) bindings.add(variable.id.name);
}
for (const helper of ['all','assert','audit','can','date','enumValue','get','insert','integer','now','one','requireAccess','run','text','today','update']) {
  if (!bindings.has(helper)) throw new Error('Snapshot belum memiliki fungsi ' + helper);
}

function replaceOnce(before, after) {
  if (source.split(before).length !== 2) throw new Error('Batas snapshot berubah: ' + before);
  source = source.replace(before, () => after);
}

function domain(name) {
  return readFileSync(new URL('../supabase/functions/_shared/portal/' + name + '.mjs',import.meta.url),'utf8')
    .replace(/^import \{[^}]+\} from '(?:\.\/(?:auth|db|ojek-booking)\.mjs|node:(?:buffer|crypto))';\n/gm,'')
    .replace(/^export /gm,'');
}

const section = `// BEGIN Ojek Listrik
const __ojek = (() => {
const { Buffer, createHash, createHmac, randomBytes, randomInt, randomUUID } = __ojekDeps;
${domain('ojek-booking')}
${domain('ojek')}
return {isOjekBookingOperation,isOjekBookingWrite,publicOjekBooking,takeOjekBookingSlot,ojekRoutes};
})();
// END Ojek Listrik
`;

const deps = `import { Buffer as __ojekBuffer } from "node:buffer";
import { createHash as __ojekHash, createHmac as __ojekHmac, randomBytes as __ojekRandomBytes, randomInt as __ojekRandomInt, randomUUID as __ojekRandomUUID } from "node:crypto";
const __ojekDeps = {Buffer:__ojekBuffer,createHash:__ojekHash,createHmac:__ojekHmac,randomBytes:__ojekRandomBytes,randomInt:__ojekRandomInt,randomUUID:__ojekRandomUUID};
`;
source = deps + source;
replaceOnce('async function routeOperation(',section + 'async function routeOperation(');
replaceOnce('(await grants(db, user)).map((g) => g.code)', '(await grants(db, user)).filter((g) => !g.code.startsWith("ojek.") || g.scope_kind === "ALL" || (g.code === "ojek.driver.use" && g.scope_kind === "SELF")).map((g) => g.code)');
const guard = '  await guardLeaveRoleChanges({ db, user, p, method, body }, assert);';
replaceOnce(guard, guard + '\n  if (p[0] === "ojek") return __ojek.ojekRoutes({ db, user, p, method, body, url });');
replaceOnce('quota ? "SELECT pg_advisory_xact_lock(734829610160010)"', 'quota === "ojek" ? "SELECT pg_advisory_xact_lock(734829610160011)" : quota ? "SELECT pg_advisory_xact_lock(734829610160010)"');
replaceOnce('scope:quota?"quick_report_quota":"domain"', 'scope:quota==="ojek"?"ojek_booking_quota":quota?"quick_report_quota":"domain"');
const health = '      if (b.action === "health") {';
replaceOnce(health,`      if (b.action === "ojek-booking") {
        assert(__ojek.isOjekBookingOperation(b.operation) && b.body && typeof b.body === "object" && !Array.isArray(b.body), "Permintaan tidak valid.", 400);
        const allowed = await transaction(client, identity, storage, (db) => __ojek.takeOjekBookingSlot(db, b.operation, b.client_ip), true, "ojek");
        assert(allowed, "Terlalu banyak permintaan. Coba lagi beberapa menit kemudian.", 429);
        const result = await transaction(client, identity, storage, async (db) => {
          if (!__ojek.isOjekBookingWrite(b.operation)) await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          return __ojek.publicOjekBooking(db, b.operation, b.body, b.client_ip);
        }, __ojek.isOjekBookingWrite(b.operation));
        return Response.json({ok:true,result}, {headers:{"Cache-Control":"no-store"}});
      }
` + health);
replaceOnce('b.path?.startsWith("inventory/"))) await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");',
 'b.path?.startsWith("inventory/") || b.path?.startsWith("ojek/"))) await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");');
parseModule(source);
writeFileSync(new URL('../supabase/deploy/portal-api/index.ts',import.meta.url),source);
console.log('portal-api ' + digest(source));
