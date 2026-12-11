import {createHash} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
const uploadContext=new AsyncLocalStorage();
export async function replyMediaDeadline(run,timeoutMs=15000){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(Object.assign(Error('REPLY_MEDIA_UPLOAD_TIMEOUT'),{code:'REPLY_MEDIA_UPLOAD_TIMEOUT'})),timeoutMs);
 try{return await uploadContext.run(controller.signal,run);}finally{clearTimeout(timer);}
}
export function replyMediaFetch(fetcher=fetch){return (url,options={})=>{const signal=uploadContext.getStore();return fetcher(url,signal?{...options,signal:options.signal?AbortSignal.any([signal,options.signal]):signal}:options);};}
const key=c=>createHash('sha256').update(JSON.stringify([c.id,c.identity,c.task_id,c.requirement_version,c.offer_id||null,c.png])).digest('hex');
const sameIdentity=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>a?.[k]===b?.[k]);
// Assets may upload early; buyer-visible sends still use their own claim/auth.
export function createPreparedReplyMedia({upload,now=Date.now}){
 const entries=new Map(),ttl=60000,limit=4;
 function prune(){for(const [id,e] of entries)if(e.done&&now()-e.started>=ttl)entries.delete(id);}
 function start(command){
  prune();const c=command.prepared_image;
  if(command.type!=='text'||command.identity?.platform!=='xianyu'||!c||c.type!=='image'||c.prepared_for!==command.id||!sameIdentity(command.identity,c.identity)||c.task_id!==command.task_id||c.requirement_version!==command.requirement_version||(c.offer_id||null)!==(command.offer_id||null)||typeof c.png!=='string'||c.png.length>7*1024*1024||entries.size>=limit)return null;
  const digest=key(c),old=entries.get(c.id);if(old)return old.digest===digest?old.work:null;
  const entry={digest,started:now(),done:false,work:null};
  entry.work=Promise.resolve().then(()=>upload(c)).then(image=>({image})).catch(()=>null).finally(()=>{entry.done=true;});entries.set(c.id,entry);return entry.work;
 }
 async function take(command){prune();const e=entries.get(command.id);if(!e||command.type!=='image'||e.digest!==key(command)||now()-e.started>=ttl)return null;entries.delete(command.id);const r=await e.work;return now()-e.started<ttl?r?.image||null:null;}
 return {start,take};
}
