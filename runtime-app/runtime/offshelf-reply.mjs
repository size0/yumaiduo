// Reply only from structured inbound product identity and scoped SDK facts.
import {scopeKey} from './store.mjs';
import {receptionAllowed} from './operator-policy.mjs';

export function normalizeProductContext(value,messageId){
  if(!value||typeof value!=='object'||Array.isArray(value)||!['item_card','conversation'].includes(value.source)
    ||typeof value.item_id!=='string'||! /^[1-9]\d{0,63}$/.test(value.item_id)||typeof messageId!=='string'||!messageId||messageId.length>200||value.source_message_id!==messageId)return null;
  return {item_id:value.item_id,source:value.source,source_message_id:messageId};
}
const orderActive=(state,message)=>!!message?.order_id||!!state?.bound_order||state?.confirmation?.purchase_confirmed===true
  ||state?.operations?.some(op=>['pending','running','unknown','succeeded'].includes(op.status));
const enabled=(identity,cfg)=>identity.platform==='xianyu'&&receptionAllowed(identity,cfg)&&cfg.channel_reception?.reply_mode!=='仅报价卡片'
  &&typeof cfg.features?.amount_check?.offshelf_reply==='string'&&!!cfg.features.amount_check.offshelf_reply.trim();
const unavailable=(value,identity,itemId)=>value?.itemId===itemId&&value.accountUnb===identity.shop_id&&Number.isInteger(value.itemStatus)&&[-2,-1,1].includes(value.itemStatus);

export function createOffshelfReply({store,business,readProduct}){
  async function handle(scope,eventId,message,cfg,state){
    const identity=store.session(scope)?.identity,context=normalizeProductContext(message.product_context,message.id);
    if(!identity||!context||!enabled(identity,cfg)||store.session(scope)?.human||orderActive(state,message))return false;
    let product;
    try{product=await readProduct(identity,context.item_id);}catch{
      store.trace(scope,eventId,{type:'product_status_read_unavailable'});return false;
    }
    if(!unavailable(product,identity,context.item_id))return false;
    const fresh=await business(identity,'config',{});
    if(!enabled(identity,fresh)||store.session(scope)?.human||orderActive(store.session(scope)?.state,message))return false;
    store.enqueue(scope,eventId,'text',{identity,text:fresh.features.amount_check.offshelf_reply,notice_kind:'offshelf',product_context:context},'offshelf:'+eventId);
    store.trace(scope,eventId,{type:'offshelf_reply_queued',item_id:context.item_id,item_status:product.itemStatus,source:'sdk_product_mirror'});
    return true;
  }
  async function authorize(command){
    if(command.notice_kind!=='offshelf')return false;
    const scope=scopeKey(command.identity),source=store.db.prepare('SELECT body FROM events WHERE id=(SELECT event_id FROM commands WHERE id=? AND scope=?) AND scope=?').get(command.id,scope,scope);
    if(!source)return false;
    const message=JSON.parse(source.body).message,context=normalizeProductContext(message?.product_context,message?.id);
    if(!context||JSON.stringify(context)!==JSON.stringify(command.product_context)||orderActive(store.session(scope)?.state,message))return false;
    let cfg=await business(command.identity,'config',{});
    if(!enabled(command.identity,cfg)||cfg.features.amount_check.offshelf_reply!==command.text||store.session(scope)?.human)return false;
    let product;
    try{product=await readProduct(command.identity,context.item_id);}catch{return false;}
    if(!unavailable(product,command.identity,context.item_id))return false;
    cfg=await business(command.identity,'config',{});
    return enabled(command.identity,cfg)&&cfg.features.amount_check.offshelf_reply===command.text&&!store.session(scope)?.human
      &&!orderActive(store.session(scope)?.state,message)&&store.db.prepare('SELECT status FROM commands WHERE id=? AND scope=?').get(command.id,scope)?.status==='running';
  }
  return {handle,authorize};
}
