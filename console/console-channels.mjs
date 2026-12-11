// A trusted local directory supplies channel identity; browser input only selects a row.
import {xianyuShopAllowed} from './runtime/xianyu-shops.mjs';
export async function readConsoleChannels(fetcher,tenant){
  const response=await fetcher('http://127.0.0.1:8801/api/shops',{redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('CHANNEL_DIRECTORY_UNAVAILABLE');
  const data=await response.json();
  if(data.ok!==true||!Array.isArray(data.shops))throw Error('CHANNEL_DIRECTORY_INVALID');
  const shops=[],identities=new Map(),seen=new Set();
  for(const row of data.shops){
    if(!['taobao','pinduoduo'].includes(row?.platform)||row.tenant_id!==tenant)continue;
    if(typeof row.shop_id!=='string'||!row.shop_id||seen.has(row.platform+':'+row.shop_id))throw Error('CHANNEL_DIRECTORY_INVALID');
    seen.add(row.platform+':'+row.shop_id);
    const key=JSON.stringify([row.platform,row.tenant_id,row.shop_id]);
    if(row.enabled===true&&row.operator_paired!==false&&Array.isArray(row.allowed_buyer_ids)&&row.allowed_buyer_ids.length){
      const buyer=row.allowed_buyer_ids.includes('*')?'console-operator':row.allowed_buyer_ids[0];
      if(typeof buyer==='string'&&buyer&&!/[\s\x00-\x1f*]/.test(buyer))identities.set(key,{platform:row.platform,tenant_id:tenant,shop_id:row.shop_id,buyer_id:buyer,chat_id:'console-operator'});
    }
    shops.push(Object.fromEntries(['platform','tenant_id','shop_id','display_name','enabled','connection_state','last_seen','device_name','send_available','send_enabled','auto_send','area'].filter(k=>row[k]!=null).map(k=>[k,row[k]])));
    shops.at(-1).agent_managed=identities.has(key);
  }
  return {shops,identities};
}
export function selectedConsoleIdentity(url,directory,identities,fallback){
  const keys=['platform','tenant_id','shop_id'];
  if(!keys.some(k=>url.searchParams.has(k)))return fallback;
  if(keys.some(k=>url.searchParams.getAll(k).length!==1||!url.searchParams.get(k)))throw Error('CONSOLE_SCOPE_REQUIRED');
  const requested=Object.fromEntries(keys.map(k=>[k,url.searchParams.get(k)]));
  if(keys.every(k=>requested[k]===fallback[k]))return fallback;
  if(!directory.some(row=>keys.every(k=>row[k]===requested[k])))throw Error('CONSOLE_SCOPE_REJECTED');
  if(xianyuShopAllowed(requested))return {...fallback,...requested,chat_id:'0'};
  const identity=identities.get(JSON.stringify(keys.map(k=>requested[k])));
  if(!identity)throw Error('CONSOLE_SCOPE_REJECTED');
  return identity;
}
