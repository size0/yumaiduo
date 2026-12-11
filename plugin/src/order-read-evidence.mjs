import {AsyncLocalStorage} from 'node:async_hooks';
// Read diagnostics only. No snapshot, card, or optional field becomes payment authority.
const amountFields=['payment','postFee','priceFee','transportFee','totalFee','adjustFee','totalAmount','payAmount','actualPayAmount'];
const safeAmount=v=>v===null||typeof v==='string'&&/^\d{1,12}$/.test(v)||Number.isSafeInteger(v)&&v>=0&&v<=1e12;
const headerFields=['date','age','cache-control','last-modified','x-cache','cf-cache-status'];
export function orderAmountEvidence(detail,transport){
 return {source:'core.orders.get',selected_field:'payment',unit:'fen',snapshot_freshness_verified:false,
  raw_amount_fields:Object.fromEntries(amountFields.filter(k=>Object.hasOwn(detail,k)&&safeAmount(detail[k])).map(k=>[k,detail[k]])),
  ...(transport?{transport}:{}),
  // These are upstream values, not a promise that the underlying mirror is current.
  upstream_timestamps:Object.fromEntries(['updatedAt','updateTime','modified','syncedAt'].filter(k=>typeof detail[k]==='string'&&detail[k].length<=40&&Number.isFinite(Date.parse(detail[k]))).map(k=>[k,detail[k]]))};
}
export function createOrderReadTransport(coreUrl,fetcher=fetch){
 const origin=new URL(coreUrl).origin,base=coreUrl.replace(/\/+$/,''),context=new AsyncLocalStorage(),reads=new WeakMap();
 return {get:detail=>detail&&typeof detail==='object'?reads.get(detail)||null:null,bind(client){
  const get=client.orders.get.bind(client.orders);
  client.orders.get=(...args)=>context.run({evidence:null},async()=>{const detail=await get(...args);if(detail&&typeof detail==='object')reads.set(detail,context.getStore().evidence);return detail;});
 },async fetch(url,options){
  const u=new URL(url),m=u.pathname.match(/^\/api\/v1\/plugin\/orders\/(\d{1,64})$/);
  if(u.origin!==origin||!String(url).startsWith(base+'/api/v1/plugin/orders/')||u.search||!m||options?.method!=='GET')return fetcher(url,options);
  const local=context.getStore(),headers=new Headers(options.headers);headers.set('cache-control','no-cache, no-store');headers.set('pragma','no-cache');if(local)local.evidence=null;
  const started=Date.now(),response=await fetcher(url,{...options,headers,cache:'no-store'});
  if(local)local.evidence={http_status:response.status,observed_at:new Date().toISOString(),duration_ms:Date.now()-started,http_cache_bypass_requested:true,snapshot_freshness_verified:false,
   headers:Object.fromEntries(headerFields.map(k=>[k,response.headers.get(k)]).filter(([,v])=>typeof v==='string'&&v.length<=200&&!/[\x00-\x1f\x7f]/.test(v)))};
  return response;
 }};
}
