import {OperationsError} from './product-operations.mjs';
import {stage,upstreamDiagnostic} from './operations-diagnostics.mjs';
const fail=code=>{throw new OperationsError(code);};
const integer=v=>Number.isSafeInteger(v)&&v>=0;

export function validateVirtualPayload(payload) {
  const allowed=['title','desc','channelCatId','categoryId','spBizType','outerId',
    'reservePrice','originalPrice','transportFee','divisionId','quantity','imageIds'];
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||
      Object.keys(payload).some(k=>!allowed.includes(k)))fail('INVALID_PUBLISH_PAYLOAD');
  if(typeof payload.title!=='string'||payload.title.trim().length<2||payload.title.length>80)
    fail('INVALID_PUBLISH_TITLE');
  if(payload.desc!==undefined&&(typeof payload.desc!=='string'||payload.desc.length>5000))
    fail('INVALID_PUBLISH_DESCRIPTION');
  if(!integer(payload.reservePrice)||payload.reservePrice===0)fail('INVALID_PRODUCT_VALUE');
  for(const key of ['originalPrice','transportFee','quantity'])
    if(payload[key]!==undefined&&!integer(payload[key]))fail('INVALID_PRODUCT_VALUE');
  if(!Array.isArray(payload.imageIds)||payload.imageIds.length<1||payload.imageIds.length>15||
      payload.imageIds.some(id=>typeof id!=='string'||!id||id.length>200))
    fail('PUBLISH_IMAGES_REQUIRED');
  if(typeof payload.channelCatId!=='string'||!payload.channelCatId)fail('PUBLISH_CATEGORY_REQUIRED');
  if(payload.divisionId!==undefined&&!/^\d{6}$/.test(payload.divisionId))fail('INVALID_DIVISION');
  return {...payload};
}

export async function publishVirtualOperation(task,client) {
  const payload=validateVirtualPayload(task.payload);
  if(typeof task.id!=='string'||!/^[a-f0-9]{32}$/.test(task.id))fail('TASK_ID_REQUIRED');
  if(typeof task.idempotency_key!=='string'||!/^[\x21-\x7e]{1,128}$/.test(task.idempotency_key))
    fail('IDEMPOTENCY_KEY_REQUIRED');
  const outerId=`ops-${task.id}`;
  if(payload.outerId!==undefined&&payload.outerId!==outerId)fail('PUBLISH_OUTER_ID_MISMATCH');
  const shop=await stage('shop',()=>client.shops.get(task.shop_id));
  if(shop?.unb!==task.shop_id)fail('SHOP_SCOPE_MISMATCH');
  const channels=await stage('channels',()=>client.products.publishChannels(task.shop_id));
  if(channels?.accountUnb!==task.shop_id||
      !channels.capabilities?.some(c=>c.channel==='middleware'&&c.available===true))
    fail('PUBLISH_CHANNEL_UNAVAILABLE');
  const categories=await stage('categories',()=>client.catalog.industryCategories());
  const matches=Array.isArray(categories)?categories.filter(c=>c.channelCatId===payload.channelCatId):[];
  if(matches.length!==1)fail('PUBLISH_CATEGORY_UNVERIFIED');
  const category=matches[0];
  if(String(category.channelName??'').trim()!=='电影票')fail('MOVIE_TICKET_CATEGORY_REQUIRED');
  for(const key of ['categoryId','spBizType']){
    if(payload[key]!==undefined&&payload[key]!==category[key])fail('PUBLISH_CATEGORY_MISMATCH');
  }
  const words=await stage('badwords',()=>client.catalog.badwords({accountUnb:task.shop_id,title:payload.title,desc:payload.desc||''}));
  if(words?.ok!==true)fail('PUBLISH_CONTENT_REJECTED');
  return stage('publish',()=>client.products.publishVirtual({...payload,accountUnb:task.shop_id,outerId},
    {idempotencyKey:task.idempotency_key}));
}

export async function inspectVirtualPreflight(task,client){
 // A restricted facade makes this inspection structurally unable to publish.
 const facade={shops:{get:id=>client.shops.get(id)},catalog:{industryCategories:()=>client.catalog.industryCategories(),badwords:x=>client.catalog.badwords(x)},products:{publishChannels:id=>client.products.publishChannels(id),publishVirtual:async()=>({preflightOnly:true,writeInvoked:false})}};
 try{return {ok:true,...await publishVirtualOperation(task,facade)};}
 catch(error){return {ok:false,preflightOnly:true,writeInvoked:false,...upstreamDiagnostic(error)};}
}
