import {api} from './api.js';
import {dialog,esc,formatDate,formatTime} from './ui.js';

export const isPatrolPhoto=file=>['image/jpeg','image/png'].includes(file.mime_type);

async function fetchPatrolPhoto(id,signal){
  for(let attempt=0;;attempt++){
    signal.throwIfAborted();
    try{
      const blob=await api('files/'+encodeURIComponent(id)+'?inline=1',{responseType:'blob',signal});
      if(!['image/jpeg','image/png'].includes(blob.type))throw new Error('Berkas foto tidak valid.');
      return blob;
    }catch(error){
      if(error.status!==409||error.code!=='SESSION_BUSY'||attempt>=2)throw error;
      await new Promise(resolve=>setTimeout(resolve,1000*(attempt+1)));
    }
  }
}

export function mountPatrolGallery(modal,files){
  const gallery=modal.querySelector('[data-patrol-gallery]');
  const controller=new AbortController();
  const photos=files.map(file=>({file,url:null,error:'',loading:false}));
  let viewer=null,selected=0;
  gallery.className='evidence-grid';
  gallery.innerHTML=photos.map(({file},i)=>{
    const time=file.captured_at?formatDate(file.captured_at)+' '+formatTime(file.captured_at)+' WITA':'Lampiran laporan lama';
    return `<figure><button type="button" class="evidence-image" data-photo="${i}" aria-label="Perbesar foto ${i+1}"><span>Memuat foto…</span></button><figcaption>Foto ${i+1} · ${esc(time)}</figcaption></figure>`;
  }).join('');
  const thumbnails=[...gallery.querySelectorAll('[data-photo]')];

  function paint(container,photo,index){
    if(photo.url){
      const image=new Image();
      image.alt='Foto patroli '+(index+1);
      image.className=container===thumbnails[index]?'':'image-expanded';
      image.src=photo.url;
      container.replaceChildren(image);
    }else{
      container.textContent=photo.error||'Memuat foto…';
    }
  }
  function updateViewer(){
    if(!viewer?.open)return;
    paint(viewer.querySelector('[data-current-photo]'),photos[selected],selected);
    viewer.querySelector('[data-count]').textContent=`Foto ${selected+1} dari ${photos.length}`;
    viewer.querySelector('[data-prev]').disabled=selected===0;
    viewer.querySelector('[data-next]').disabled=selected===photos.length-1;
    viewer.querySelector('[data-retry]').hidden=!photos[selected].error;
  }
  async function load(index){
    const photo=photos[index];
    if(photo.loading||photo.url||controller.signal.aborted)return;
    photo.loading=true;
    photo.error='';
    paint(thumbnails[index],photo,index);
    if(selected===index)updateViewer();
    try{
      const blob=await fetchPatrolPhoto(photo.file.id,controller.signal);
      if(!controller.signal.aborted)photo.url=URL.createObjectURL(blob);
    }catch(error){
      photo.error=error.status===403?'Akses foto ditolak.':'Foto gagal dimuat.';
    }finally{
      photo.loading=false;
      if(!controller.signal.aborted){
        paint(thumbnails[index],photo,index);
        if(selected===index)updateViewer();
      }
    }
  }
  gallery.addEventListener('click',event=>{
    const button=event.target.closest('[data-photo]');
    if(!button)return;
    selected=Number(button.dataset.photo);
    viewer=dialog('Foto patroli',`<p data-count aria-live="polite"></p><div data-current-photo></div>
      <div class="actions"><button class="button outlined" type="button" data-prev>Sebelumnya</button>
      <button class="button outlined" type="button" data-next>Berikutnya</button>
      <button class="button outlined" type="button" data-retry>Coba lagi</button></div>`,{wide:true});
    viewer.querySelector('[data-prev]').onclick=()=>{selected--;updateViewer();};
    viewer.querySelector('[data-next]').onclick=()=>{selected++;updateViewer();};
    viewer.querySelector('[data-retry]').onclick=()=>load(selected);
    updateViewer();
  });
  const endSession=()=>modal.close();
  document.addEventListener('session-ended',endSession);
  modal.addEventListener('close',()=>{
    document.removeEventListener('session-ended',endSession);
    controller.abort();
    viewer?.close();
    for(const photo of photos)if(photo.url)URL.revokeObjectURL(photo.url);
  },{once:true});

  // Schedule one preview at a time so navigation can use the portal queue between photos.
  async function loadPreviews(){
    for(let i=0;i<photos.length&&!controller.signal.aborted;i++)await load(i);
  }
  void loadPreviews();
}
