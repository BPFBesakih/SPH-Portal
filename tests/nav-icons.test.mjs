import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {assetNavGroups} from '../public/assets.js';
import {ojekNav} from '../public/ojek-portal.js';
import {icon} from '../public/ui.js';

const source=name=>readFile(new URL(`../public/${name}`,import.meta.url),'utf8');
const slice=(text,start,end)=>{const from=text.indexOf(start);assert.ok(from>=0,`${start} tidak ditemukan`);return text.slice(from,text.indexOf(end,from+start.length));};
// [rute, label, ikon, izin] dari deklarasi menu.
const entries=block=>[...block.matchAll(/\['([a-z-]+)','([^']+)','([a-z]+)','[^']*'\]/g)].map(([,route,label,ico])=>({route,label,icon:ico}));

async function menus(){
  const app=await source('app.js'),navs=slice(app,'const navs=',';\n');
  const workspace=[...slice(app,'function workspaceSwitch','\n}').matchAll(/\$\{icon\('([a-z]+)'\)\} ([A-Za-z]+(?: [A-Za-z]+)*)<\/button>/g)].map(([,ico,label])=>({route:`modul-${label}`,label:`Modul ${label}`,icon:ico}));
  return {
    workspace,
    common:entries(slice(app,'const commonNav=','];')),
    admin:entries(slice(app,'const adminNav=','];')),
    modules:{
      ...Object.fromEntries(assetNavGroups.map(([name,links])=>['aset-'+name,links.map(([route,label,icon])=>({route,label,icon}))])),
      ojek:ojekNav.map(([route,label,icon])=>({route,label,icon})),
      hr:entries(slice(navs,'hr:[','security:[')),
      security:entries(slice(navs,'security:[','purchasing:')),
      purchasing:entries(slice(await source('purchasing.js'),'purchasingNav=[','];')),
      merchandise:entries(slice(await source('merchandise.js'),'merchandiseNav=[','];')),
      visits:entries(slice(await source('visits.js'),'visitNav=[','];')),
      humas:entries(slice(await source('archives.js'),'archiveNav=[','];'))
    }
  };
}

test('ikon menu dan modul benar-benar ada (bukan ikon cadangan)',async()=>{
  const {workspace,common,admin,modules}=await menus();
  const all=[...workspace,...common,...admin,...Object.values(modules).flat()];
  assert.ok(all.length>=50,`hanya ${all.length} menu terbaca`);
  const fallback=icon('document');
  assert.deepEqual(all.filter(m=>m.icon!=='document'&&icon(m.icon)===fallback).map(m=>`${m.label}: ${m.icon}`),[]);
});

test('satu sidebar tidak memakai ikon yang sama untuk dua menu',async()=>{
  const {workspace,common,admin,modules}=await menus();
  assert.equal(workspace.length,8);
  for(const [key,nav] of Object.entries(modules)){
    const seen=new Map(),dupes=[];
    for(const m of [...workspace,...common,...nav,...admin]){
      if(seen.has(m.icon))dupes.push(`${seen.get(m.icon)} dan ${m.label} (${m.icon})`);else seen.set(m.icon,m.label);
    }
    assert.deepEqual(dupes,[],`sidebar ${key}`);
  }
});

test('panduan memakai ikon modul yang sama dengan pemilih modul',async()=>{
  const {workspace}=await menus();
  const guide=slice(await source('help-guide.js'),'const MODULE_ICONS={','};');
  const icons=Object.fromEntries([...guide.matchAll(/([a-z]+):'([a-z]+)'/g)].map(([,key,ico])=>[key,ico]));
  const byLabel=Object.fromEntries(workspace.map(m=>[m.label,m.icon]));
  assert.deepEqual(icons,{hr:byLabel['Modul SDM'],security:byLabel['Modul Keamanan'],purchasing:byLabel['Modul Pengadaan'],merchandise:byLabel['Modul Bisnis'],visits:byLabel['Modul Kunjungan'],humas:byLabel['Modul Humas'],assets:byLabel['Modul Aset'],ojek:byLabel['Modul Ojek Listrik']});
});
