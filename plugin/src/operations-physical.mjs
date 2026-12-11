import {OperationsError} from './product-operations.mjs';
import {validateVirtualPayload} from './operations-publish.mjs';
const fail=code=>{throw new OperationsError(code);};

export async function executePhysicalOperation(task,client){
  const p=task.payload;
  const allowed=['publishChannel','title','desc','categoryId','categoryPath','bizType','outerId','reservePrice',
    'originalPrice','transportFee','divisionId','stuffStatus','imageIds','quantity','pvList','skus','skuImages'];
  if(!p||Array.isArray(p)||Object.keys(p).some(k=>!allowed.includes(k)))fail('INVALID_PHYSICAL_PAYLOAD');
  const common={...p,channelCatId:'physical'};
  for(const k of ['publishChannel','categoryPath','bizType','stuffStatus','pvList','skus','skuImages'])delete common[k];
  validateVirtualPayload(common);
  if(typeof p.categoryId!=='string'||!p.categoryId||!Number.isSafeInteger(p.bizType)||p.bizType<0||
      ![100,99,95,-1].includes(p.stuffStatus))fail('INVALID_PHYSICAL_CATEGORY');
  for(const key of ['pvList','skus','skuImages'])
    if(p[key]!==undefined&&(!Array.isArray(p[key])||p[key].length>50))fail('INVALID_PHYSICAL_ATTRIBUTES');
  if(typeof task.id!=='string'||!/^[a-f0-9]{32}$/.test(task.id)||
      typeof task.idempotency_key!=='string'||!/^[\x21-\x7e]{1,128}$/.test(task.idempotency_key))fail('PUBLISH_IDENTITY_REQUIRED');
  const outerId=`ops-${task.id}`;
  if(p.outerId!==undefined&&p.outerId!==outerId)fail('PUBLISH_OUTER_ID_MISMATCH');
  const shop=await client.shops.get(task.shop_id);
  if(shop?.unb!==task.shop_id)fail('SHOP_SCOPE_MISMATCH');
  const channels=await client.products.publishChannels(task.shop_id);
  if(channels?.accountUnb!==task.shop_id||!channels.capabilities?.some(
    c=>c.channel==='middleware'&&c.available===true))fail('PUBLISH_CHANNEL_UNAVAILABLE');
  if(!Array.isArray(p.categoryPath)||p.categoryPath.length!==4||
      new Set(p.categoryPath).size!==4||p.categoryPath.some(id=>typeof id!=='string'||!id||id.length>100)||
      p.categoryPath[3]!==p.categoryId)fail('PHYSICAL_CATEGORY_PATH_REQUIRED');
  let category,parentId=null;
  for(let level=1;level<=4;level++){
    const nodes=await client.catalog.categories(parentId?{parentId}:{});
    const matches=Array.isArray(nodes)?nodes.filter(node=>node.id===p.categoryPath[level-1]):[];
    if(matches.length!==1||matches[0].level!==level||matches[0].parentId!==parentId||
        matches[0].isLeaf!==(level===4))fail('PHYSICAL_LEAF_REQUIRED');
    category=matches[0];parentId=category.id;
  }
  if(category.bizType!==p.bizType)fail('PHYSICAL_BUSINESS_TYPE_MISMATCH');
  const types=await client.catalog.bizTypes();
  if(!types.some(t=>t.bizType===p.bizType))fail('INVALID_BUSINESS_TYPE');
  const words=await client.catalog.badwords({accountUnb:task.shop_id,title:p.title,desc:p.desc||''});
  if(words?.ok!==true)fail('PUBLISH_CONTENT_REJECTED');
  const {categoryPath,...request}=p;
  return client.products.publishPhysical({...request,publishChannel:'middleware',accountUnb:task.shop_id,outerId},
    {idempotencyKey:task.idempotency_key});
}
