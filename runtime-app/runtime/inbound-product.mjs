export function validatePurchaseContext(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||!['ready','unresolved'].includes(value.status))throw Error('PURCHASE_CONTEXT_INVALID');
  const id=v=>typeof v==='string'&&/^[1-9]\d{0,14}$/.test(v)&&Number.isSafeInteger(Number(v));
  if(typeof value.source_message_id!=='string'||!value.source_message_id||value.source_message_id.length>200)throw Error('PURCHASE_CONTEXT_INVALID');
  if(value.status==='ready'){
    if(!id(value.goods_id)||!id(value.sku_id)||!Number.isSafeInteger(value.quantity_unit_fen)||value.quantity_unit_fen<=0||value.quantity_unit_fen>100000000)throw Error('PURCHASE_CONTEXT_INVALID');
    return {status:'ready',goods_id:value.goods_id,sku_id:value.sku_id,quantity_unit_fen:value.quantity_unit_fen,source_message_id:value.source_message_id};
  }
  if(value.goods_id!==''&&!id(value.goods_id)||!['MULTIPLE_SOURCE_PRODUCTS','SOURCE_PRODUCT_UNAVAILABLE','SOURCE_SKU_AMBIGUOUS','SOURCE_SKU_UNAVAILABLE'].includes(value.reason))throw Error('PURCHASE_CONTEXT_INVALID');
  return {status:'unresolved',goods_id:value.goods_id,reason:value.reason,source_message_id:value.source_message_id};
}

export function freezePurchaseProduct(context,configured={}){
  if(!context)return {...structuredClone(configured),product_source:'default'};
  const source=validatePurchaseContext(context);
  if(source.status!=='ready'){
    // The seller's explicitly saved checkout product may be used when a
    // source product has no resolvable SKU. The adapter still verifies the
    // configured product belongs to this shop and its actual unit price.
    const valid=v=>typeof v==='string'&&/^[1-9]\d{0,14}$/.test(v);
    const unit=configured.quantity_unit_fen??configured.quantity_unit_yuan*100;
    if(source.reason==='SOURCE_SKU_UNAVAILABLE'&&configured.auto_send_card===true&&valid(configured.goods_id)&&valid(configured.sku_id)&&Number.isSafeInteger(unit)&&unit>0)
      return {...structuredClone(configured),product_source:'configured_fallback',source_goods_id:source.goods_id,source_message_id:source.source_message_id};
    return {...structuredClone(configured),goods_id:source.goods_id,sku_id:'',product_source:'inbound',blocked:source.reason,source_message_id:source.source_message_id};
  }
  return {...structuredClone(configured),goods_url:'',goods_id:source.goods_id,sku_id:source.sku_id,spec_name:'',
    quantity_unit_fen:source.quantity_unit_fen,quantity_unit_yuan:source.quantity_unit_fen/100,
    product_source:'inbound',source_message_id:source.source_message_id};
}

export function offerPurchaseProduct(offer,configured={}){
  return offer.purchase_product?{...offer.purchase_product,auto_send_card:configured.auto_send_card}:configured;
}

// A saved source product is not evidence that every later link is ours.
// Describe a current link only when its canonical goods id matches the
// adapter-verified, shop-scoped purchase context. This grants no tool authority.
export function purchaseEntry(message,previous){
  let source;try{source=validatePurchaseContext(message.purchase_context||previous);}catch{return null;}
  const links=String(message.text||'').match(/https?:\/\/[^\s<>"']+/g)||[];
  const matches=links.map(link=>{
    try{const u=new URL(link);return u.protocol==='https:'&&u.hostname==='mobile.yangkeduo.com'&&!u.username&&!u.password&&!u.port&&u.pathname==='/goods.html'&&u.searchParams.getAll('goods_id').length===1&&u.searchParams.get('goods_id')===source.goods_id;}catch{return false;}
  });
  if(!matches.some(Boolean))return null;
  return {kind:source.status==='ready'?'own_shop_product':'unresolved_source_product',goods_id:source.goods_id,
    ...(source.status==='ready'?{sku_id:source.sku_id,billing_unit_fen:source.quantity_unit_fen}:{reason:source.reason}),
    source_message_id:source.source_message_id,all_links_match:matches.every(Boolean),
    note:'仅说明当前匹配链接的来源商品；计件单元不是电影票价，不代表已拍单、付款、占座或出票。'};
}
