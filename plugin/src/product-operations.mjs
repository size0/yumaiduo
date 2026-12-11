// Official read adapter. Credentials stay in the plugin process.
import {stage} from './operations-diagnostics.mjs';
// Explicit method allowlist: the browser cannot select an arbitrary SDK method.
export class OperationsError extends Error {
  constructor(code, status=400) { super(code); this.code=code; this.status=status; }
}
const fail=(code,status=400)=>{throw new OperationsError(code,status);};
const record=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const id=v=>typeof v==='string' && /^[0-9]{1,24}$/.test(v);
const integer=(value, fallback, min, max)=>{
  if(value===undefined)return fallback;
  if(!Number.isSafeInteger(value)||value<min||value>max)fail('INVALID_PAGINATION');
  return value;
};
const queryOf = (body) => {
  const query=body.query??{};
  if(!record(query))fail('INVALID_QUERY');
  if(query.keyword!==undefined && (typeof query.keyword!=='string'||query.keyword.length>200))
    fail('INVALID_KEYWORD');
  return {page:integer(query.page,1,1,100000),pageSize:integer(query.pageSize,20,1,100),
    ...(query.keyword?.trim()?{keyword:query.keyword.trim()}:{})};
};
async function ownedProduct(client, body) {
  if(!id(body.item_id))fail('ITEM_ID_REQUIRED');
  const item=await client.products.get(body.item_id);
  if(!record(item)||item.accountUnb!==body.shop_id||item.itemId!==body.item_id)
    fail('PRODUCT_SCOPE_MISMATCH',403);
  return item;
}
export async function readProductOperations(body, client, tenant, verified) {
  if(verified!==true||!tenant||!record(body)||body.tenant_id!==tenant||!id(body.shop_id)||!client)
    fail('OPERATIONS_UNAUTHORIZED',403);
  if(body.operation==='publish_preflight'){
    const input=body.query;
    if(!record(input)||Object.keys(input).some(k=>!['id','payload','idempotency_key'].includes(k)))fail('INVALID_PREFLIGHT');
    const {inspectVirtualPreflight}=await import('./operations-publish.mjs');
    return inspectVirtualPreflight({...input,shop_id:body.shop_id,tenant_id:tenant},client);
  }
  // The shop directory is also the current tenant's effective access boundary.
  const shop=await client.shops.get(body.shop_id);
  if(!shop||shop.unb!==body.shop_id)fail('SHOP_SCOPE_MISMATCH',403);
  const products=client.products;
  switch(body.operation) {
    case 'shop_access': return {accountUnb:shop.unb};
    case 'products': {
      const query=queryOf(body),status=body.query?.itemStatus;
      if(status!==undefined && ![0,1,-1,-2,-9].includes(status))fail('INVALID_PRODUCT_STATUS');
      const page=await products.list({...query,accountUnb:body.shop_id,
        ...(status===undefined?{}:{itemStatus:status})});
      if(!record(page)||!Array.isArray(page.items)||page.items.some(
        item=>!record(item)||item.accountUnb!==body.shop_id))
        fail('PRODUCT_LIST_SCOPE_MISMATCH',502);
      return page;
    }
    case 'product': return ownedProduct(client,body);
    case 'skus': {
      await ownedProduct(client,body);
      const result=await products.getSkus(body.item_id);
      if(!result||result.itemId!==body.item_id)fail('SKU_SCOPE_MISMATCH',502);
      return result;
    }
    case 'publish_channels': return products.publishChannels(body.shop_id);
    case 'industry_categories': return {items:await client.catalog.industryCategories()};
    case 'biz_types': return {items:await client.catalog.bizTypes()};
    case 'categories': {
      const parentId=body.query?.parentId;
      if(parentId!==undefined && (typeof parentId!=='string'||parentId.length>100))
        fail('INVALID_CATEGORY');
      return {items:await client.catalog.categories(parentId?{parentId}:{})};
    }
    case 'web_edit_detail': {
      await ownedProduct(client,body);
      const detail=await products.getWebEditDetail(body.item_id);
      if(detail?.itemId!==body.item_id)fail('WEB_EDIT_DETAIL_SCOPE_MISMATCH',502);
      return detail;
    }
    case 'overview':
    case 'fans_summary':
    case 'cs_overview':
    case 'product_metrics': {
      const dateType=body.query?.dateType??'recent7d';
      if(!['recent1d','recent7d','recent30d'].includes(dateType))fail('INVALID_DATE_TYPE');
      if(body.operation==='product_metrics')
        return client.analytics.productMetrics({...queryOf(body),accountUnb:body.shop_id,dateType});
      const method={overview:'shopOverview',fans_summary:'fansSummary',cs_overview:'csOverview'}[body.operation];
      return client.analytics[method](body.shop_id,{dateType});
    }
    default: fail('READ_OPERATION_NOT_SUPPORTED');
  }
}

// Called by the durable task executor, never directly by the browser.
// Transport errors deliberately propagate: the executor must retain UNKNOWN.
export async function executeProductOperation(body, client, tenant, verified) {
  if(verified!==true||!tenant||!record(body)||body.tenant_id!==tenant||!id(body.shop_id)||!client)
    fail('OPERATIONS_UNAUTHORIZED',403);
  const allowed=['polish','polish_all','up_shelf','off_shelf','edit','publish_virtual','publish_physical','edit_web'];
  if(!allowed.includes(body.action))fail('WRITE_OPERATION_NOT_SUPPORTED');
  const payload=body.payload;
  if(!record(payload))fail('INVALID_PAYLOAD');
  if(body.action==='publish_virtual'){
    const {publishVirtualOperation}=await import('./operations-publish.mjs');
    return publishVirtualOperation(body,client);
  }
  if(body.action==='edit_web'||body.action==='publish_physical'){
    if(body.action==='publish_physical'&&(!payload.publishChannel||payload.publishChannel==='middleware')){
      const {executePhysicalOperation}=await import('./operations-physical.mjs');
      return executePhysicalOperation(body,client);
    }
    const {executeWebOperation}=await import('./operations-web.mjs');
    return executeWebOperation(body,client);
  }
  const keys=body.action==='polish_all'?[]:
    body.action==='edit'?['item_id','reservePrice','originalPrice','quantity']:['item_id'];
  if(Object.keys(payload).some(key=>!keys.includes(key)))fail('UNSUPPORTED_PAYLOAD_FIELD');
  const patch={};
  if(body.action==='edit') {
    for(const key of ['reservePrice','originalPrice','quantity']) {
      if(payload[key]!==undefined) {
        if(!Number.isSafeInteger(payload[key])||payload[key]<0||
           (key==='reservePrice'&&payload[key]===0))fail('INVALID_PRODUCT_VALUE');
        patch[key]=payload[key];
      }
    }
    if(!Object.keys(patch).length)fail('EMPTY_PRODUCT_EDIT');
  }
  const shop=await stage('shop',()=>client.shops.get(body.shop_id));
  if(!shop||shop.unb!==body.shop_id)fail('SHOP_SCOPE_MISMATCH',403);
  if(body.action==='polish_all')
    return stage('polish_all',()=>client.products.polishAll({accountUnb:body.shop_id}));
  const item=await ownedProduct(client,{...body,item_id:payload.item_id});
  if(body.action==='up_shelf'&&['web_personal','web_shop'].includes(item.publishChannel))
    fail('WEB_PRODUCT_CANNOT_UP_SHELF');
  if(body.action==='edit'&&['web_personal','web_shop'].includes(item.publishChannel))
    fail('WEB_EDIT_REQUIRED');
  switch(body.action) {
    case 'polish': return client.products.polish(payload.item_id);
    case 'up_shelf': return client.products.upShelf(payload.item_id);
    case 'off_shelf': return client.products.offShelf(payload.item_id,{});
    case 'edit': return client.products.edit(payload.item_id,patch);
  }
}
