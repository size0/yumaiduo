// Only the existing cloud plugin talks to the official SDK. No browser-supplied tenant or API URL.
import {xianyuShopAllowed} from './runtime/xianyu-shops.mjs';
export async function readCloudConnection(fetcher,base){
  try{
    const response=await fetcher(new URL('/healthz',base),{redirect:'error',signal:AbortSignal.timeout(4000)});
    if(!response.ok)throw Error('PLUGIN_STATUS_UNAVAILABLE');
    const data=await response.json();if(data.ok!==true)throw Error('PLUGIN_STATUS_INVALID');
    return {provider:'yumaiduo',transport:'cloud_api',registered:typeof data.registered==='boolean'?data.registered:null,can_send:typeof data.can_send==='boolean'?data.can_send:null,mode:['live','shadow'].includes(data.mode)?data.mode:'unknown'};
  }catch{return {provider:'yumaiduo',transport:'cloud_api',registered:null,can_send:null,mode:'unknown',error:'云端接口状态暂不可用'};}
}
export async function readCloudShops({call,secret,identity,base,connection}){
  const rows=await call(base,'/internal/shops/read',{tenant_id:identity.tenant_id},secret,20000);
  const seen=new Set();
  if(!Array.isArray(rows))throw Error('SHOP_DIRECTORY_INVALID');
  const shops=rows.map(row=>{
    if(!row||typeof row.shop_id!=='string'||!row.shop_id||row.tenant_id!==identity.tenant_id||typeof row.platform_enabled!=='boolean'||typeof row.im_enabled!=='boolean'||seen.has(row.shop_id))throw Error('SHOP_DIRECTORY_INVALID');
    seen.add(row.shop_id);
    return {platform:'xianyu',tenant_id:identity.tenant_id,shop_id:row.shop_id,display_name:typeof row.display_name==='string'?row.display_name:null,platform_status:typeof row.platform_status==='string'?row.platform_status:null,platform_enabled:row.platform_enabled,im_enabled:row.im_enabled,area:typeof row.area==='string'?row.area:null,agent_trial:row.shop_id===identity.shop_id||xianyuShopAllowed({platform:'xianyu',tenant_id:identity.tenant_id,shop_id:row.shop_id})};
  });
  return {ok:true,source:'yumaiduo_sdk',tenant_id:identity.tenant_id,shops,connection,active_scope:{...identity}};
}
