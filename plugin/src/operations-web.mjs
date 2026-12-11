import {OperationsError} from './product-operations.mjs';
const fail=code=>{throw new OperationsError(code);};
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const nonnegative=v=>Number.isSafeInteger(v)&&v>=0;

export function validateWebPayload(value,{edit=false}={}) {
  const allowed=['title','desc','itemCat','labels','images','priceInCent','origPriceInCent',
    'quantity','skus','specs','addr','serviceProtocols','serviceProtocolCatalog','freeShipping','outerId',
    ...(edit?[]:['publishChannel'])];
  if(!obj(value)||Object.keys(value).some(k=>!allowed.includes(k)))fail('INVALID_WEB_PAYLOAD');
  const p=structuredClone(value);
  if(!edit&&!['web_shop','web_personal'].includes(p.publishChannel))fail('INVALID_PUBLISH_CHANNEL');
  if(typeof p.title!=='string'||p.title.trim().length<2||p.title.length>5000)fail('INVALID_PUBLISH_TITLE');
  if(p.desc!==undefined&&(typeof p.desc!=='string'||p.desc.length>5000))fail('INVALID_PUBLISH_DESCRIPTION');
  if(!obj(p.itemCat)||typeof p.itemCat.channelCatId!=='string'||!p.itemCat.channelCatId||
      typeof p.itemCat.catName!=='string'||!p.itemCat.catName)fail('PUBLISH_CATEGORY_REQUIRED');
  if(!Array.isArray(p.images)||p.images.length<1||p.images.length>15)fail('PUBLISH_IMAGES_REQUIRED');
  for(const image of p.images){
    let url;try{url=new URL(image?.url);}catch{fail('INVALID_WEB_IMAGE');}
    if(url.protocol!=='https:'||url.username||url.password||
        !(url.hostname==='alicdn.com'||url.hostname.endsWith('.alicdn.com')))fail('INVALID_WEB_IMAGE');
    for(const key of ['width','height'])if(image[key]!==undefined&&!positive(image[key]))fail('INVALID_WEB_IMAGE');
  }
  if((p.priceInCent!==undefined)===(p.skus!==undefined))fail('WEB_PRICE_OR_SKUS_REQUIRED');
  if(p.priceInCent!==undefined&&!positive(p.priceInCent))fail('INVALID_PRODUCT_VALUE');
  if(p.origPriceInCent!==undefined&&!nonnegative(p.origPriceInCent))fail('INVALID_PRODUCT_VALUE');
  if(p.quantity!==undefined&&!positive(p.quantity))fail('INVALID_PRODUCT_VALUE');
  if(p.skus!==undefined){
    if(!Array.isArray(p.skus)||!p.skus.length||p.skus.length>50)fail('INVALID_WEB_SKUS');
    for(const sku of p.skus)
      if(!obj(sku)||!positive(sku.priceInCent)||!nonnegative(sku.quantity)||
        !Array.isArray(sku.propertyList)||sku.propertyList.length>20||
        sku.propertyList.some(p=>!obj(p)||typeof p.propertyText!=='string'||typeof p.valueText!=='string'))
        fail('INVALID_WEB_SKUS');
  }
  if(p.labels!==undefined&&(!Array.isArray(p.labels)||p.labels.length>50||p.labels.some(v=>!obj(v))))
    fail('INVALID_WEB_LABELS');
  for(const key of ['serviceProtocols','serviceProtocolCatalog']){
    if(p[key]!==undefined&&(!Array.isArray(p[key])||p[key].length>20||p[key].some(v=>typeof v!=='string'||!v)))
      fail('INVALID_WEB_SERVICES');
  }
  if(p.addr!==undefined&&(!obj(p.addr)||typeof p.addr.divisionId!=='string'||!/^\d{6}$/.test(p.addr.divisionId)))
    fail('INVALID_DIVISION');
  if(p.freeShipping!==undefined&&typeof p.freeShipping!=='boolean')fail('INVALID_SHIPPING');
  return p;
}

export async function executeWebOperation(task,client) {
  const edit=task.action==='edit_web';
  const itemId=edit?task.payload?.item_id:null;
  const source=edit?task.payload?.document:task.payload;
  const payload=validateWebPayload(source,{edit});
  const shop=await client.shops.get(task.shop_id);
  if(shop?.unb!==task.shop_id)fail('SHOP_SCOPE_MISMATCH');
  const capabilities=await client.products.publishChannels(task.shop_id);
  if(capabilities?.accountUnb!==task.shop_id)fail('SHOP_SCOPE_MISMATCH');
  let channel=payload.publishChannel;
  if(edit){
    if(typeof itemId!=='string'||!/^\d{1,24}$/.test(itemId))fail('ITEM_ID_REQUIRED');
    const item=await client.products.get(itemId);
    if(item?.accountUnb!==task.shop_id||item.itemId!==itemId)fail('PRODUCT_SCOPE_MISMATCH');
    channel=item.publishChannel;
    if(!['web_shop','web_personal'].includes(channel))fail('WEB_EDIT_CHANNEL_REQUIRED');
    if(!capabilities.capabilities?.some(c=>c.channel===channel&&c.editable===true))
      fail(capabilities.fishShopProbeFailed?'CHANNEL_PROBE_UNAVAILABLE':'WEB_EDIT_UNAVAILABLE');
  }else{
    if(!capabilities.capabilities?.some(c=>c.channel===channel&&c.available===true))
      fail(capabilities.fishShopProbeFailed?'CHANNEL_PROBE_UNAVAILABLE':'PUBLISH_CHANNEL_UNAVAILABLE');
    if(typeof task.id!=='string'||!/^[a-f0-9]{32}$/.test(task.id)||
        typeof task.idempotency_key!=='string'||!/^[\x21-\x7e]{1,128}$/.test(task.idempotency_key))
      fail('PUBLISH_IDENTITY_REQUIRED');
    if(payload.outerId!==undefined&&payload.outerId!==`ops-${task.id}`)fail('PUBLISH_OUTER_ID_MISMATCH');
    payload.outerId=`ops-${task.id}`;
  }
  let check;
  try{check=await client.catalog.badwords({accountUnb:task.shop_id,title:payload.title.slice(0,80),desc:payload.desc||''});}
  catch(error){error.publishWriteAttempted=false;error.operationStage='badwords';throw error;}
  if(check?.ok!==true)fail('PUBLISH_CONTENT_REJECTED');
  try{
    if(edit)return await client.products.editWebShop(itemId,{...payload,accountUnb:task.shop_id});
    return await client.products.publishPhysical({...payload,accountUnb:task.shop_id},{idempotencyKey:task.idempotency_key});
  }catch(error){error.publishWriteAttempted=true;error.operationStage='publish';throw error;}
}

export async function readPublishCatalog(body,client,tenant,verified) {
  if(verified!==true||!tenant||body?.tenant_id!==tenant||!client)fail('OPERATIONS_UNAUTHORIZED');
  const shop=await client.shops.get(body.shop_id);
  if(shop?.unb!==body.shop_id)fail('SHOP_SCOPE_MISMATCH');
  const input=body.input;
  if(!obj(input))fail('INVALID_CATALOG_INPUT');
  const schemas={
    web_recommend:['publishChannel','imageUrl','title','desc','priorCards','selectedChannelCatId','editContext'],
    web_properties:['publishChannel','channelCatId','propertyId','inputText'],
    web_services:['publishChannel','selectedCards','rawCards','images','addr','freeShipping'],
    properties:['categoryId'],property_children:['categoryId','propertyId','valueId'],
    locations:['keywords','city'],
  };
  const allowed=schemas[body.operation];
  if(!allowed||Object.keys(input).some(k=>!allowed.includes(k)))fail('INVALID_CATALOG_INPUT');
  const args={...input,accountUnb:body.shop_id};
  switch(body.operation){
    case 'web_recommend':return client.catalog.webCategoryRecommend(args);
    case 'web_properties':return client.catalog.webPropertySearch(args);
    case 'web_services':return client.catalog.webServiceCards(args);
    case 'properties':return {items:await client.catalog.properties(input.categoryId)};
    case 'property_children':return {items:await client.catalog.propertyChildren(input)};
    case 'locations':return client.locations.amapTips(input);
  }
}

