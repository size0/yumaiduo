(()=>{
 class GeneratedImageCache {
  constructor(){this.entries=new Map();this.generation=0;}
  clear(){this.generation++;for(const entry of this.entries.values()){entry.controller.abort();if(entry.url)URL.revokeObjectURL(entry.url);}this.entries.clear();}
  load(draft,shop,image){
   const key=JSON.stringify([shop,draft,image.id,image.role,image.content_version]);
   if(this.entries.has(key))return this.entries.get(key).promise;
   const controller=new AbortController(),entry={controller,url:null},generation=this.generation;
   const timer=setTimeout(()=>controller.abort(),20000);
   entry.promise=(async()=>{
    const response=await fetch('/movie-ticket-publisher/api/drafts/'+encodeURIComponent(draft)+'/images/'+encodeURIComponent(image.role)+'?preview=1&v='+encodeURIComponent(image.id+':'+image.content_version),{headers:{'x-yumaiduo-shop-id':shop},signal:controller.signal});
    if(!response.ok)throw Error('图片读取失败（HTTP '+response.status+'）');
    if(!(response.headers.get('content-type')||'').startsWith('image/'))throw Error('图片接口返回了非图片内容');
    const blob=await response.blob();
    if(generation!==this.generation)throw Error('PREVIEW_STALE');
    entry.url=URL.createObjectURL(blob);return entry.url;
   })().catch(error=>{if(this.entries.get(key)===entry)this.entries.delete(key);throw error;}).finally(()=>clearTimeout(timer));
   this.entries.set(key,entry);return entry.promise;
  }
 }
 window.GeneratedImageCache=GeneratedImageCache;
})();
