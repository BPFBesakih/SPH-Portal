/* sw.js — Service Worker halaman absen (SPH-Portal). Lingkup: /absen/ saja.
   Hanya menyimpan tampilan halaman (app shell) supaya cepat dibuka. Balasan /api/
   TIDAK PERNAH disimpan. Jaringan didahulukan supaya versi baru langsung terpakai.
   Naikkan CACHE setiap ada perubahan berkas. */
const CACHE='sph-absen-v1.12.0';
const SHELL=['./','./index.html','./absen.css','./absen.js','./absen-core.js','./absen-birthday.js','./absen-notifications.js','./manifest.webmanifest','./icons/icon-192.png','./icons/icon-512.png','./icons/icon-maskable-512.png'];
self.addEventListener('install',event=>{
 event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL.map(url=>new Request(url,{cache:'reload'})))).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
 event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('sph-absen-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
 const request=event.request;if(request.method!=='GET')return;
 const url=new URL(request.url);
 if(url.origin!==self.location.origin||url.pathname.startsWith('/api/')||!url.pathname.startsWith(new URL('./',self.registration.scope).pathname))return;
 event.respondWith(fetch(request).then(response=>{
  if(response.ok&&response.type==='basic'){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(request,copy)).catch(()=>{});}
  return response;
 }).catch(()=>caches.match(request,{ignoreSearch:true}).then(cached=>cached||caches.match('./index.html'))));
});
// Lock-screen notifications contain no employee, leave or archive details.
self.addEventListener('push',event=>{
 event.waitUntil(Promise.all([
  self.registration.showNotification('BP Besakih',{body:'Ada pemberitahuan baru untuk Anda.',tag:'personal-inbox',icon:new URL('icons/icon-192.png',self.registration.scope).href}),
  self.clients.matchAll({type:'window'}).then(clients=>clients.forEach(client=>client.postMessage({type:'inbox-updated'})))
 ]));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const scope=new URL(self.registration.scope);
  const clients=await self.clients.matchAll({type:'window'});
  const client=clients.find(c=>new URL(c.url).origin===scope.origin&&new URL(c.url).pathname.startsWith(scope.pathname));
  // Pesannya tetap dikirim walau browser menolak memindahkan fokus.
  if(client){await client.focus().catch(()=>{});client.postMessage({type:'open-inbox'});}
  else await self.clients.openWindow(new URL('./#notifikasi',scope).href);
 })());
});
