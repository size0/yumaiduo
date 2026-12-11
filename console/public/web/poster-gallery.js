/* Liangpiao originals stay on the server. The gallery loads compact previews only. */
(()=>{
 'use strict';
 class PosterGallery {
  constructor({host,status,onSelect,canSelect=()=>true}){this.host=host;this.status=status;this.onSelect=onSelect;this.canSelect=canSelect;this.version=0;this.images=new Map();this.catalogs=new Map();this.host.classList.add('poster-gallery');}
  clear(){this.version++;this.abort?.abort();this.host.replaceChildren();this.selected=null;}
  async json(url,signal){const r=await fetch(url,{signal});const x=await r.json();if(!r.ok||x.error)throw Error(x.error||'良票素材读取失败');return x;}
  async load(movieId,{refresh=false}={}){
   this.clear();const version=this.version,controller=new AbortController();this.abort=controller;const signal=controller.signal;
   this.status.textContent='正在读取可用海报…';this.host.setAttribute('aria-busy','true');
   for(let i=0;i<4;i++){const skeleton=document.createElement('div');skeleton.className='poster-skeleton';skeleton.setAttribute('aria-hidden','true');this.host.append(skeleton);}
   try{
    let entry=this.catalogs.get(movieId);
    if(refresh||!entry||Date.now()-entry.at>300000){
     const listing=await this.json('/movie-ticket-publisher/api/liangpiao/promo/packs?movieId='+encodeURIComponent(movieId)+'&pageSize=20',signal);
     const pack=(listing.list||[]).find(p=>Number(p.movieId)===Number(movieId));if(!pack)throw Error('这部影片暂时没有宣发海报');
     const detail=await this.json('/movie-ticket-publisher/api/liangpiao/promo/packs/'+pack.packId+(refresh?'?refresh=1':''),signal);
     if(Number(detail.movieId)!==Number(movieId))throw Error('影片素材不匹配，请重新选择');
     entry={at:Date.now(),packId:pack.packId,assets:(detail.items||detail.grouped?.POSTER||[]).filter(a=>a.kind==='IMAGE'&&a.mediaType==='POSTER')};
     this.catalogs.set(movieId,entry);if(this.catalogs.size>12)this.catalogs.delete(this.catalogs.keys().next().value);
    }
    if(version!==this.version)return;
    this.host.replaceChildren();let loaded=0,failed=0;
    const update=()=>{if(version!==this.version)return;this.status.textContent=this.selected?'已选用 '+this.selected+' · 用于商品配图参考':entry.assets.length?`${entry.assets.length} 张可选 · ${loaded} 张已就绪${failed?' · '+failed+' 张可重试':''}`:'这部影片暂时没有可用海报';};
    const cards=entry.assets.map((asset,index)=>{
     const card=document.createElement('article');card.className='poster-card';
     const select=document.createElement('button');select.type='button';select.className='poster-select';select.disabled=true;select.setAttribute('aria-pressed','false');
     const frame=document.createElement('span');frame.className='poster-frame poster-pending';
     const waiting=document.createElement('span');waiting.className='poster-waiting';waiting.textContent='加载预览…';frame.append(waiting);
     const name=document.createElement('span');name.className='poster-name';name.textContent='海报 '+String(index+1).padStart(2,'0');name.title=asset.title||asset.originalName||name.textContent;
     const badge=document.createElement('span');badge.className='poster-selected-mark';badge.textContent='✓ 已选用';badge.setAttribute('aria-hidden','true');
     select.append(frame,name,badge);
     const preview=document.createElement('button');preview.type='button';preview.className='poster-preview';preview.textContent='查看原图';
     const base='/movie-ticket-publisher/api/liangpiao/promo/media?packId='+entry.packId+'&assetId='+asset.assetId+'&v='+encodeURIComponent(asset.byteSize+'-'+asset.createdAt);
     preview.onclick=()=>this.preview(base,name.textContent);
     card.append(select,preview);this.host.append(card);
     const cacheKey=[entry.packId,asset.assetId,asset.byteSize,asset.createdAt].join(':');
     let errored=false,loading=false;
     const load=async()=>{
      if(loading)return;loading=true;
      frame.classList.add('poster-pending');frame.replaceChildren(waiting);waiting.textContent='加载预览…';preview.textContent='查看原图';preview.onclick=()=>this.preview(base,name.textContent);
      try{
       let url=this.images.get(cacheKey);
       if(!url){const r=await fetch(base+'&thumb=1',{signal});if(!r.ok||!(r.headers.get('content-type')||'').startsWith('image/'))throw Error('缩略图读取失败');const blob=await r.blob();if(version!==this.version)return;url=URL.createObjectURL(blob);this.images.set(cacheKey,url);}
       if(version!==this.version)return;
       const image=new Image();image.className='poster-image';image.alt=name.textContent;image.src=url;await image.decode();if(version!==this.version)return;
       frame.classList.remove('poster-pending');frame.replaceChildren(image);select.disabled=false;loaded++;if(errored){failed--;errored=false;}update();
       select.onclick=()=>{if(!this.canSelect())return;if(this.onSelect?.(asset)===false)return;this.selected=name.textContent;this.host.querySelectorAll('.poster-select').forEach(b=>{b.setAttribute('aria-pressed',String(b===select));b.closest('.poster-card').classList.toggle('is-selected',b===select);});update();};
      }catch(error){if(signal.aborted||version!==this.version)return;const badUrl=this.images.get(cacheKey);if(badUrl){URL.revokeObjectURL(badUrl);this.images.delete(cacheKey);}if(!errored){failed++;errored=true;}frame.classList.remove('poster-pending');waiting.textContent='预览暂未加载';frame.replaceChildren(waiting);preview.textContent='重试加载';preview.onclick=load;update();}finally{loading=false;}
     };
     return {load,cacheKey};
    });
    // At most two downloads at once; stale selections are cancelled on movie changes.
    let next=0;await Promise.all([0,1].map(async()=>{while(next<cards.length&&!signal.aborted)await cards[next++].load();}));
    const active=new Set(cards.map(c=>c.cacheKey));
    for(const [key,url] of this.images){if(this.images.size<=64)break;if(!active.has(key)){URL.revokeObjectURL(url);this.images.delete(key);}}
    update();
   }catch(error){if(signal.aborted||version!==this.version)return;this.host.replaceChildren();const empty=document.createElement('p');empty.className='poster-empty';empty.textContent=error.message;this.host.append(empty);this.status.textContent='暂未读取到海报，可点击重新加载';}
   finally{if(version===this.version)this.host.setAttribute('aria-busy','false');}
  }
  async preview(url,title){
   const dialog=document.createElement('dialog');dialog.className='poster-original-dialog';dialog.setAttribute('aria-label',title+'原图');
   const top=document.createElement('div');top.className='poster-dialog-top';const heading=document.createElement('strong');heading.textContent=title+' · 完整原图';const close=document.createElement('button');close.type='button';close.textContent='关闭';close.onclick=()=>dialog.close();top.append(heading,close);
   const body=document.createElement('div');body.className='poster-dialog-body';body.textContent='正在加载完整原图…';dialog.append(top,body);document.body.append(dialog);dialog.showModal();
   const abort=new AbortController();let objectUrl;
   dialog.addEventListener('close',()=>{abort.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);dialog.remove();},{once:true});
   try{const r=await fetch(url,{signal:abort.signal});if(!r.ok||!(r.headers.get('content-type')||'').startsWith('image/'))throw Error('原图加载失败，请关闭后重试');const blob=await r.blob();if(!dialog.open)return;objectUrl=URL.createObjectURL(blob);const img=new Image();img.alt=title;img.src=objectUrl;await img.decode();if(dialog.open)body.replaceChildren(img);}catch(e){if(!abort.signal.aborted)body.textContent=e.message;}
  }
 }
 window.PosterGallery=PosterGallery;
})();
