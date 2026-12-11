import {verifySettlement} from './channel-settlement.mjs';
import {createHash} from 'node:crypto';
import {trialIdentity} from './store.mjs';
import {matchesManualRequest} from './manual-intent.mjs';
export function receptionAllowed(identity,cfg){
  if(cfg.reception?.enabled===false||cfg.channel_reception?.enabled===false)return false;
  const buyers=cfg.channel_allowed_buyers;
  if(identity.platform==='xianyu'&&!Array.isArray(buyers))return identity.buyer_id===trialIdentity.buyer_id;
  return !Array.isArray(buyers)||buyers.includes('*')||buyers.includes(identity.buyer_id);
}
export function manualRequested(text,cfg){
  return matchesManualRequest(text,cfg);
}
export function productVersion(product){return createHash('sha256').update(JSON.stringify(product||{})).digest('hex');}
export function purchaseCard(identity,offer,option,product){
  if(!['pinduoduo','taobao'].includes(identity.platform)||product?.auto_send_card!==true)return null;
  if(product.blocked)return {blocked:product.blocked};
  const ids=['goods_id','sku_id'];
  if(ids.some(k=>typeof product[k]!=='string'||! /^[1-9]\d{0,14}$/.test(product[k])))return {blocked:'PRODUCT_REQUIRED'};
  const settlement=option?.channel_settlement;
  if(settlement){
    try{verifySettlement(settlement);}catch{return {blocked:'CHANNEL_SETTLEMENT_INVALID'};}
    if(identity.platform!=='pinduoduo'||identity.tenant_id!=='107'||identity.shop_id!=='383244981'||option.total_price_cents!==settlement.buyer_total_fen||JSON.stringify(option.quote?.channel_settlement)!==JSON.stringify(settlement))return {blocked:'CHANNEL_SETTLEMENT_INVALID'};
  }
  const total=settlement?.card_total_fen??option?.total_price_cents,unit=product.quantity_unit_fen??product.quantity_unit_yuan*100;
  if(settlement&&settlement.quantity_unit_fen!==unit)return {blocked:'CHANNEL_SETTLEMENT_INVALID'};
  if(!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(unit)||unit<=0||total%unit||total/unit>999999)return {blocked:'EXACT_PURCHASE_QUANTITY_REQUIRED'};
  const quoteId='R'+createHash('sha256').update(JSON.stringify([identity,offer.offer_id,option.label])).digest('base64url').slice(0,18);
  return {quote_id:quoteId,offer_id:offer.offer_id,requirement_version:offer.requirement_version,option:option.label,
    product_version:productVersion(product),quantity_unit_fen:unit,total_fen:total,ticket_count:option.quantity,
    ...(settlement?{buyer_total_fen:settlement.buyer_total_fen,channel_settlement:structuredClone(settlement)}:{}),
    payload:{goods_id:product.goods_id,sku_id:product.sku_id,purchase_quantity:total/unit,quote_id:quoteId,card_note:quoteId}};
}
