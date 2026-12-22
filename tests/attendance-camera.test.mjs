import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cameraFrameReady,startFrontCamera} from '../public/absen/absen-core.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function mockStream(facingMode='user'){
 const track={readyState:'live',muted:false,stopped:0,getSettings:()=>({facingMode}),stop(){this.stopped++;this.readyState='ended';}};
 return {track,getTracks:()=>[track],getVideoTracks:()=>[track]};
}
function mockVideo(){
 return {srcObject:null,videoWidth:0,videoHeight:0,readyState:0,paused:true,playCount:0,
  frame(){this.videoWidth=640;this.videoHeight=480;this.readyState=2;this.paused=false;},
  play(){this.playCount++;this.frame();return Promise.resolve();},pause(){this.paused=true;}};
}
const namedError=name=>Object.assign(new Error(name),{name});
const untilMicrotasks=()=>new Promise(resolve=>setImmediate(resolve));

test('iOS requests simple front video synchronously and enables photo only after a real frame',async()=>{
 const video=mockVideo(),stream=mockStream(),calls=[];
 video.play=function(){this.playCount++;this.paused=false;return Promise.resolve();};
 const session=startFrontCamera(video,{simple:true,mediaDevices:{getUserMedia:async constraints=>{calls.push(constraints);return stream;}},timeoutMs:1000});
 try{
  assert.deepEqual(calls,[{video:{facingMode:'user'},audio:false}]);
  let ready=false;session.ready.then(()=>{ready=true;},()=>{});
  await untilMicrotasks();assert.equal(ready,false);assert.equal(cameraFrameReady(video),false);
  assert.equal(video.muted,true);assert.equal(video.defaultMuted,true);assert.equal(video.playsInline,true);
  video.frame();await session.ready;assert.equal(ready,true);assert.equal(cameraFrameReady(video),true);
  stream.track.muted=true;assert.equal(cameraFrameReady(video),false);
 }finally{session.stop();}
 assert.equal(stream.track.stopped,1);assert.equal(video.srcObject,null);
});

test('play promise can hang but a usable frame still completes startup',async()=>{
 const video=mockVideo(),stream=mockStream();video.play=function(){this.frame();return new Promise(()=>{});};
 const session=startFrontCamera(video,{mediaDevices:{getUserMedia:async()=>stream},timeoutMs:1000});
 try{await session.ready;assert.equal(cameraFrameReady(video),true);}finally{session.stop();}
});

test('permission prompt that never finishes times out; late permission stops its stream',async()=>{
 const video=mockVideo(),request=deferred(),stream=mockStream();
 const session=startFrontCamera(video,{mediaDevices:{getUserMedia:()=>request.promise},timeoutMs:25});
 await assert.rejects(session.ready,{name:'CameraTimeoutError'});
 request.resolve(stream);await untilMicrotasks();assert.equal(stream.track.stopped,1);assert.equal(video.srcObject,null);
});

test('cancel pending acquisition and retry: late old stream never overwrites the new one',async()=>{
 const video=mockVideo(),oldRequest=deferred(),oldStream=mockStream(),newStream=mockStream();
 const oldSession=startFrontCamera(video,{mediaDevices:{getUserMedia:()=>oldRequest.promise}});
 oldSession.stop();await assert.rejects(oldSession.ready,{name:'AbortError'});
 const next=startFrontCamera(video,{mediaDevices:{getUserMedia:async()=>newStream}});
 try{
  await next.ready;oldRequest.resolve(oldStream);await untilMicrotasks();
  assert.equal(oldStream.track.stopped,1);assert.equal(newStream.track.stopped,0);assert.equal(video.srcObject,newStream);
 }finally{next.stop();}
});

test('blocked autoplay can be resumed by a direct click without acquiring a second stream',async()=>{
 const video=mockVideo(),stream=mockStream();let requests=0,help=0;
 video.play=function(){this.playCount++;if(this.playCount===1)return Promise.reject(namedError('NotAllowedError'));this.frame();return Promise.resolve();};
 const session=startFrontCamera(video,{mediaDevices:{getUserMedia:async()=>{requests++;return stream;}},onPlaybackWait:()=>help++,timeoutMs:1000});
 try{
  await untilMicrotasks();assert.equal(help,1);assert.equal(cameraFrameReady(video),false);assert.equal(stream.track.stopped,0);
  session.resume();await session.ready;assert.equal(requests,1);assert.equal(video.playCount,2);
 }finally{session.stop();}
});

test('stalled preview offers a resume action then times out and releases camera',async()=>{
 const video=mockVideo(),stream=mockStream();let help=0;
 video.play=()=>new Promise(()=>{});
 const session=startFrontCamera(video,{mediaDevices:{getUserMedia:async()=>stream},onPlaybackWait:()=>help++,playbackWaitMs:10,timeoutMs:50});
 await assert.rejects(session.ready,{name:'CameraTimeoutError'});assert.ok(help>0);
 assert.equal(stream.track.stopped,1);assert.equal(video.srcObject,null);
});

test('non-iOS keeps original resolution preference but retries constraints without dropping front facingMode',async()=>{
 const video=mockVideo(),stream=mockStream(),calls=[];
 const session=startFrontCamera(video,{mediaDevices:{getUserMedia:async constraints=>{calls.push(constraints);if(calls.length===1)throw namedError('OverconstrainedError');return stream;}}});
 try{
  await session.ready;assert.deepEqual(calls,[{video:{facingMode:'user',width:{ideal:960},height:{ideal:1280}},audio:false},{video:{facingMode:'user'},audio:false}]);
 }finally{session.stop();}
});

test('permission denial is surfaced without retrying or acquiring another camera',async()=>{
 const video=mockVideo();let count=0;
 const session=startFrontCamera(video,{mediaDevices:{getUserMedia:async()=>{count++;throw namedError('NotAllowedError');}}});
 await assert.rejects(session.ready,{name:'NotAllowedError'});assert.equal(count,1);
});

test('a known rear-facing camera is rejected and released, not accepted as a selfie',async()=>{
 const video=mockVideo(),stream=mockStream('environment');
 const session=startFrontCamera(video,{mediaDevices:{getUserMedia:async()=>stream}});
 await assert.rejects(session.ready,{name:'FrontCameraError'});assert.equal(stream.track.stopped,1);assert.equal(video.srcObject,null);
});

test('no frame when metadata only, when video is paused, or when track ends',()=>{
 const video=mockVideo();video.srcObject=mockStream();video.frame();assert.equal(cameraFrameReady(video),true);
 video.readyState=1;assert.equal(cameraFrameReady(video),false);video.readyState=2;
 video.paused=true;assert.equal(cameraFrameReady(video),false);video.paused=false;
 video.srcObject.track.readyState='ended';assert.equal(cameraFrameReady(video),false);
});

test('PWA source and Pages copies are identical and cache version is bumped',()=>{
 for(const file of ['absen.js','absen-core.js','absen-birthday.js','absen-notifications.js','index.html','absen.css','sw.js'])assert.deepEqual(readFileSync(new URL(`../public/absen/${file}`,import.meta.url)),readFileSync(new URL(`../site-info/dist/absen/${file}`,import.meta.url)));
 assert.match(readFileSync(new URL('../public/absen/sw.js',import.meta.url),'utf8'),/sph-absen-v1\.12\.0/);
});

// Jalankan handler UI sebenarnya dengan DOM dan gateway palsu; tidak mengakses absensi produksi.
async function mockApp({ios=true,allowed=true,denyFirst=false}={}){
 const {runInNewContext}=await import('node:vm');
 const source=readFileSync(new URL('../public/absen/absen.js',import.meta.url),'utf8')
  .replace(/^import[^\n]+\n/gm,'').replace(/start\(\)\.catch\(error=>failure\(error,\(\)=>start\(\)\)\);\s*$/,'');
 const calls=[],streams=[],mediaCalls=[],listeners={},elements={};
 const app={focus(){},addEventListener(name,handler){listeners[name]=handler;},
  querySelector(sel){return elements[sel]||null;},
  set innerHTML(html){
   this.html=html;
   if(elements.video)elements.video.isConnected=false;
   for(const key of Object.keys(elements))delete elements[key];
   if(html.includes('<video ')){
    elements.video=Object.assign(mockVideo(),{isConnected:true});
    elements['[data-camera]']={textContent:''};
    elements['[data-location]']={};
    elements['[data-action=shoot]']={disabled:true,dataset:{action:'shoot'}};
    elements['[data-camera-start] button']={parentElement:{hidden:html.includes('data-camera-start hidden')},disabled:false,dataset:{action:'start-camera'}};
   }
  },get innerHTML(){return this.html;}};
 const mediaDevices={getUserMedia:async constraints=>{mediaCalls.push(constraints);if(denyFirst&&mediaCalls.length===1)throw namedError('NotAllowedError');const stream=mockStream();streams.push(stream);return stream;}};
 const docNodes={'#app':app,'#live':{},'#back':{},'#clock':{},'#device-label':{}};
 const {createGpsWindow}=await import('../public/absen/absen-core.js');
 const ctx={document:{querySelector:selector=>docNodes[selector],hidden:false,addEventListener(){},
  createElement:()=>({getContext:()=>({drawImage(){}}),toBlob:cb=>cb(new Blob(['jpeg'],{type:'image/jpeg'}))})},
  navigator:{userAgent:ios?'iPhone':'Android',geolocation:{watchPosition(cb){cb({coords:{latitude:-8.3,longitude:115.4,accuracy:9},timestamp:Date.now()});return 1;},clearWatch(){}}},
  window:{addEventListener(){},scrollTo(){}},setInterval:()=>0,setTimeout,clearTimeout,clearInterval,
  location:{hash:''},createInbox:()=>async()=>{},updateBell:()=>{},showBirthdays:async()=>false,createGpsWindow,cameraFrameReady,startFrontCamera:(video,options)=>startFrontCamera(video,{...options,mediaDevices}),
  serverNow:Date.now,uuid:()=> 'test-attempt',FormError:class extends Error{},
  signedRequest:async(_device,action,payload)=>{calls.push({action,payload});if(action==='check-location')return {allowed};if(action==='submit')return {kind:'IN',employee:{name:'Pegawai Uji'},recorded_at:new Date().toISOString(),within_point:true};throw Error('Unexpected action');},
  FileReader:class{readAsDataURL(){this.result='data:image/jpeg;base64,dGVzdA==';this.onload();}},
  matchMedia:()=>({matches:true})};
 runInNewContext(source+'\nS.device={device_id:"test"}; S.status={employee:{id:"employee-test"}}; Object.assign(globalThis,{runCapture:capture,getState:()=>S});',ctx);
 return {app,calls,streams,mediaCalls,elements,ctx,async click(action){await listeners.click({target:{closest:()=>({dataset:{action}})}});}};
}

test('iPhone UI checks location, waits for a tap, retries permission, previews and submits the same attempt',async()=>{
 const m=await mockApp({ios:true,denyFirst:true});
 await m.ctx.runCapture('IN',false);
 assert.equal(m.calls[0].action,'check-location');assert.equal(m.mediaCalls.length,0);
 assert.equal(m.elements['[data-camera-start] button'].parentElement.hidden,false);
 await m.click('start-camera');
 assert.match(m.elements['[data-camera]'].textContent,/Izin kamera/);
 assert.equal(m.elements['[data-action=shoot]'].disabled,true);
 await m.click('start-camera');
 assert.equal(m.elements['[data-action=shoot]'].disabled,false);
 assert.equal(m.elements['[data-camera-start] button'].parentElement.hidden,true);
 await m.click('shoot');assert.match(m.app.innerHTML,/Periksa foto/);
 assert.equal(m.streams[0].track.stopped,1);assert.equal(m.calls.length,1);
 await m.click('submit-photo');assert.equal(m.calls.length,2);
 const sent=m.calls[1];assert.equal(sent.action,'submit');assert.equal(sent.payload.client_key,'test-attempt');
 assert.equal(sent.payload.employee_id,'employee-test');assert.equal(sent.payload.location.accuracy,9);
 assert.equal(sent.payload.photo.mime_type,'image/jpeg');assert.equal(sent.payload.photo.data,'dGVzdA==');
 // Hindari timer Selesai yang ditujukan untuk UI nyata.
 for(const timer of m.ctx.getState().timers)clearTimeout(timer);
});

test('Android UI still starts automatically and server location rejection never starts camera',async()=>{
 const android=await mockApp({ios:false});await android.ctx.runCapture('IN',false);
 assert.equal(android.mediaCalls.length,1);assert.equal(android.elements['[data-action=shoot]'].disabled,false);
 android.ctx.getState().camera.session.stop();
 const denied=await mockApp({ios:true,allowed:false});await denied.ctx.runCapture('IN',false);
 assert.equal(denied.mediaCalls.length,0);assert.equal(denied.calls.length,1);
});
