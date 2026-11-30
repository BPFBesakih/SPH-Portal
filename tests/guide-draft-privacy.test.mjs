import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';

const script=readFileSync(new URL('../public/penilaian-guide/js/db.js',import.meta.url),'utf8');
const draftKey='bpb.pg.draftLaporan';
const guest={jenis:'komplain',wisatawan:{kontak:'kontak privat fixture'}};

function phone(values=new Map(),crypto=webcrypto){
  const env={crypto,TextEncoder,TextDecoder,Uint8Array,atob,btoa,console,setInterval() {},
    localStorage:{getItem:key=>values.get(key)??null,setItem:(key,v)=>values.set(key,v),removeItem:key=>values.delete(key)}};
  env.window=env;
  runInNewContext(script,env);
  return env.DB;
}

test('report draft and queue reject writes if encryption is unavailable even when the optional switch is off',async()=>{
  const storage=new Map();
  const db=phone(storage,null);
  db.setEncryption(false);
  const notices=[];
  db.onDraftStatus=(...args)=>notices.push(args);
  assert.equal(await db.simpanDraftLaporan(guest),false);
  assert.equal(storage.has(draftKey),false);
  assert.deepEqual(notices[0].slice(0,2),[true,'failed']);
  await assert.rejects(db.save({evaluationId:'fixture',laporan:guest}),/Enkripsi/);
  assert.equal(guest.wisatawan.kontak,'kontak privat fixture');
});

test('legacy guest draft is upgraded, survives reload and is preserved if its key is temporarily missing',async()=>{
  const key=await webcrypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']);
  const jwk=await webcrypto.subtle.exportKey('jwk',key);
  const storage=new Map([['bpb.pg.cryptoKey',JSON.stringify(jwk)],[draftKey,JSON.stringify({enc:false,payload:guest})]]);
  const db=phone(storage);
  db.setEncryption(false);
  assert.equal((await db.bacaDraftLaporan()).wisatawan.kontak,guest.wisatawan.kontak);
  const ciphertext=storage.get(draftKey);
  assert.equal(JSON.parse(ciphertext).enc,true);
  assert.ok(!ciphertext.includes(guest.wisatawan.kontak));
  const unavailable=phone(storage,null);
  assert.equal(await unavailable.bacaDraftLaporan(),null);
  assert.equal(await unavailable.hapusDraftLaporan(),false);
  assert.equal(storage.get(draftKey),ciphertext);
  const reopened=phone(storage);
  assert.equal((await reopened.bacaDraftLaporan()).wisatawan.kontak,guest.wisatawan.kontak);
});

test('autosave after key recovery waits until the stored draft has been loaded into the form', async () => {
  const storage = new Map();
  const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt','decrypt']);
  const jwk = JSON.stringify(await webcrypto.subtle.exportKey('jwk', key));
  storage.set('bpb.pg.cryptoKey', jwk);
  assert.equal(await phone(storage).simpanDraftLaporan(guest), true);
  const original = storage.get(draftKey);
  storage.delete('bpb.pg.cryptoKey');
  const db = phone(storage);
  assert.equal(await db.bacaDraftLaporan(), null);

  storage.set('bpb.pg.cryptoKey', jwk);
  const edited = { ...guest, keterangan: 'isian berikutnya' };
  assert.equal(await db.simpanDraftLaporan(null), false);
  assert.equal(await db.simpanDraftLaporan(edited), false);
  assert.equal(storage.get(draftKey), original);
  assert.equal((await db.bacaDraftLaporan()).wisatawan.kontak, guest.wisatawan.kontak);
  assert.equal(await db.simpanDraftLaporan(edited), true);
  assert.equal((await db.bacaDraftLaporan()).keterangan, edited.keterangan);
  assert.equal(await db.hapusDraftLaporan(), true);
  assert.equal(storage.has(draftKey), false);
});
