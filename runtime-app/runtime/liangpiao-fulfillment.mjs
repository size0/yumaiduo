import {ensureFreshFulfillment,enrollFreshFulfillment,freshFulfillmentAllowed,freshOnlyShop} from './fresh-fulfillment.mjs';
import {xianyuShopAllowed} from './xianyu-shops.mjs';
import {channelIdentityAllowed} from './channel-identity.mjs';
import {channelManualHeld,readChannelOrder} from './channel-paid-orders.mjs';
import {createHash} from 'node:crypto';
import {scopeKey,trialIdentity} from './store.mjs';
import {verifiedTicketPayment} from './feature-policy.mjs';
import {afterSaleHeld} from './order-ownership.mjs';
import {receptionAllowed} from './operator-policy.mjs';
import {reminderPolicy} from './reminders.mjs';
import {pickupLink,pickupNoticeText as noticeText,originalTicketDelivered} from './ticket-evidence.mjs';
import {canonical,tbHash,verifyTaobaoOrder} from './taobao-order-facts.mjs';
import {taobaoPickupDelivery} from './taobao-purchase.mjs';
import {LP_FAILURE_TEXT,explicitLpFailure} from './lp-failure-policy.mjs';
import {manualContractRecord,manualContractEnabled} from './manual-paid-handoff.mjs';
import {readManualPaidOrder} from './manual-paid-order.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const owns=i=>xianyuShopAllowed(i)||(['pinduoduo','taobao'].includes(i.platform)&&channelIdentityAllowed(i));
export function ensureLiangpiaoFulfillment(store){
 store.db.exec(`CREATE TABLE IF NOT EXISTS lp_fulfillments(
 id TEXT PRIMARY KEY,order_key TEXT NOT NULL UNIQUE,scope TEXT NOT NULL,platform_order_id TEXT NOT NULL,
 operation_id TEXT NOT NULL,contract_reference TEXT NOT NULL,contract TEXT NOT NULL,offer TEXT NOT NULL,
 out_no TEXT NOT NULL UNIQUE,state TEXT NOT NULL,supplier_order_no TEXT,result TEXT,native_result TEXT,
 attempted_at INTEGER,image_data TEXT,delivery_command_id TEXT,next_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,error TEXT);
 CREATE TABLE IF NOT EXISTS lp_notice_enrollment(job_id TEXT PRIMARY KEY,created_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS lp_failure_notices(job_id TEXT PRIMARY KEY,created_at INTEGER NOT NULL,next_at INTEGER NOT NULL,status TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS lp_pickup_shipping_repairs(job_id TEXT PRIMARY KEY,scope TEXT NOT NULL,contract_hash TEXT NOT NULL,reason TEXT NOT NULL,created_at INTEGER NOT NULL);`);
}
export function createLiangpiaoFulfillment({store,business,readOrder,deliveryEnabled=()=>false}){
 ensureLiangpiaoFulfillment(store);ensureFreshFulfillment(store);let busy=false;
 const manual=row=>manualContractRecord(store,JSON.parse(row.contract).identity,row.operation_id);
 const paymentMatches=(row,facts,amount)=>manual(row)?facts?.buyer_verified===true&&facts.status===2&&facts.paid===true&&!facts.unpaid&&!facts.after_sale_pending&&facts.amount_cents===amount&&facts.order_id===row.platform_order_id&&scopeKey(facts.identity)===row.scope:verifiedTicketPayment(facts,amount);
 const paymentRead=async(identity,row)=>{if(manual(row)){if(identity.platform==='xianyu')await readOrder(identity,row.platform_order_id);return readManualPaidOrder(store,identity,row.platform_order_id);}return readOrder(identity,row.platform_order_id);};
 function enrolled(row,cfg){
  const platform=JSON.parse(row.contract).identity.platform;
  if(manual(row))return manualContractEnabled(store,JSON.parse(row.contract).identity,row.operation_id,cfg,row.id);
  if(platform==='taobao'){
   const evidence=store.db.prepare('SELECT body FROM taobao_paid_orders WHERE id=? AND scope=?').get(row.operation_id,row.scope);
   return !!evidence&&JSON.parse(evidence.body).enrolled===true&&JSON.parse(evidence.body).epoch===cfg.taobao_trade_epoch&&cfg.trade_capabilities?.automatic_purchase===true;
  }
  if(platform!=='pinduoduo')return freshFulfillmentAllowed(store,JSON.parse(row.contract).identity,row.platform_order_id,row.operation_id);
  const evidence=store.db.prepare('SELECT body FROM channel_payment_evidence WHERE id=? AND scope=?').get(row.operation_id,row.scope);
  return !!evidence&&JSON.parse(evidence.body).epoch===cfg.channel_fulfillment_epoch;
 }
 function taobaoPayment(identity,evidenceId,cfg,{fresh=true,delivery=false}={}){
  if(identity.platform!=='taobao'||!owns(identity))throw Error('LP_TAOBAO_SCOPE_REQUIRED');
  const scope=scopeKey(identity),saved=store.db.prepare('SELECT * FROM taobao_paid_orders WHERE id=? AND scope=?').get(evidenceId,scope);
  if(!saved)throw Error('LP_TAOBAO_PAYMENT_REQUIRED');
  const body=JSON.parse(saved.body),same=(a,b)=>canonical(a)===canonical(b);
  const anchored=store.db.prepare('SELECT body,card_id FROM taobao_order_terms WHERE scope=? AND order_id=?').get(scope,saved.order_id);
  const frozen=anchored?JSON.parse(anchored.body):null;
  if(!frozen||!same(frozen.identity,identity)||frozen.order_id!==saved.order_id||body.order_id!==saved.order_id||!same(body.identity,identity)||!Object.entries(frozen).every(([key,value])=>same(body[key],value)))throw Error('LP_TAOBAO_FROZEN_ORDER_REQUIRED');
  const binding={platform:'taobao',tenant_id:identity.tenant_id,shop_id:identity.shop_id,enabled:true,allowed_buyer_ids:[identity.buyer_id],chat_identity_mode:identity.chat_id==='buyer:'+identity.buyer_id?'buyer_scoped':'native'};
  const parse=(native,top,at,now,prior)=>verifyTaobaoOrder(binding,{platform:'taobao',tenant_id:identity.tenant_id,shop_id:identity.shop_id,buyer_id:identity.buyer_id,observed_at:at,order_read:native,order_top:top},now,{readonlyTarget:prior});
  const original=parse(body.paid_native_read,body.paid_top_snapshot,body.paid_observed_at,Date.parse(body.paid_observed_at),frozen);
  const link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,saved.order_id);
  const card=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type='goods_card' AND status='succeeded'").get(body.card_id,scope);
  const sent=card?JSON.parse(card.body):{},ack=card?JSON.parse(card.receipt||'{}'):{};
  const source=card&&store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(card.event_id,scope);
  const epoch=Date.parse(body.epoch),ackAt=Date.parse(ack.observed_at);
  const trade=body.expected_trade_identity;
  const stableTrade=trade&&Object.keys(trade).length===Object.keys(original.expected_trade_identity).length&&typeof trade.notice_id==='string'&&/^[A-Za-z0-9_.:-]{1,200}$/.test(trade.notice_id)&&Object.keys(original.expected_trade_identity).every(k=>k==='notice_id'||trade[k]===original.expected_trade_identity[k]);
  if(evidenceId!=='tb-paid:'+tbHash([identity,saved.order_id])||body.payment_evidence_id!==evidenceId||body.payment_source!=='taobao-top-v1'||!same(body.identity,identity)||!same(original.identity,identity)||body.order_id!==saved.order_id||body.order_id!==original.order_id||link?.operation_id!==evidenceId||!body.enrolled||body.epoch!==cfg.taobao_trade_epoch||cfg.trade_capabilities?.automatic_purchase!==true||body.provider!=='liangpiao'||!stableTrade||!same(body.expected_product,original.product)||body.quote_id!==original.quote_id||body.target_amount_cents!==original.amount_cents||body.actual_paid_cents!==original.amount_cents||original.status!=='WAIT_SELLER_SEND_GOODS'||original.after_sale_pending||!card||!source||!same(JSON.parse(source.body).identity,identity)||!same(sent.identity,identity)||card.event_id!==body.card_event_id||!same(ack,body.card_ack)||ack.status!=='succeeded'||typeof ack.message_id!=='string'||!ack.message_id||!(epoch<=card.created&&epoch<=ackAt&&epoch<=original.created_at))throw Error('LP_TAOBAO_PAYMENT_INVALID');
  const offer=body.frozen_offer,option=offer?.options?.find(o=>o.label===body.option),payload=sent.payload,unit=sent.quantity_unit_fen;
  const archive=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(scope,offer?.offer_id);
  const terms=store.db.prepare('SELECT body,card_id FROM taobao_order_terms WHERE scope=? AND order_id=?').get(scope,saved.order_id);
  const cards=store.db.prepare("SELECT id FROM commands WHERE scope=? AND type='goods_card' AND status='succeeded' AND json_extract(body,'$.quote_id')=? LIMIT 2").all(scope,body.quote_id);
  if(!terms||terms.card_id!==card.id||!Object.entries(JSON.parse(terms.body)).every(([key,value])=>same(body[key],value))||!archive||!same(JSON.parse(archive.body),offer)||offer.status!=='delivered'||offer.provider!=='liangpiao'||cards.length!==1||cards[0].id!==card.id||!option||sent.offer_id!==offer.offer_id||sent.option!==body.option||sent.requirement_version!==offer.requirement_version||sent.ticket_count!==option.quantity||sent.total_fen!==option.total_price_cents||sent.total_fen!==body.target_amount_cents||sent.quote_id!==body.quote_id||payload?.quote_id!==body.quote_id||payload?.card_note!==body.quote_id||!same(body.expected_product,{goods_id:payload?.goods_id,sku_id:payload?.sku_id,purchase_quantity:payload?.purchase_quantity})||offer.purchase_product?.goods_id!==payload?.goods_id||offer.purchase_product?.sku_id!==payload?.sku_id||!Number.isSafeInteger(unit)||unit<=0||unit!==(offer.purchase_product.quantity_unit_fen??offer.purchase_product.quantity_unit_yuan*100)||unit*payload.purchase_quantity!==body.target_amount_cents||sent.channel_settlement||option.channel_settlement||'buyer_total_fen' in sent||ackAt<card.created-2000||original.created_at<ackAt-2000)throw Error('LP_TAOBAO_FROZEN_CARD_INVALID');
  if(!fresh)return {body,facts:original};
  const observed=store.db.prepare('SELECT facts FROM taobao_order_observations WHERE scope=? AND order_id=?').get(scope,saved.order_id);
  if(!observed)throw Error('LP_TAOBAO_FRESH_PAYMENT_REQUIRED');
  const current=JSON.parse(observed.facts),facts=parse(current.native_read,current.top_readonly_snapshot,current.observed_at,Date.now(),original);
  const tradeSame=Object.keys(original.expected_trade_identity).filter(k=>k!=='notice_id').every(k=>facts.expected_trade_identity[k]===original.expected_trade_identity[k]);
  if(!same(facts.identity,identity)||!same(current.identity,identity)||facts.order_id!==body.order_id||facts.quote_id!==body.quote_id||facts.created_at!==original.created_at||facts.paid_at!==original.paid_at||!same(facts.product,body.expected_product)||!tradeSame||facts.amount_cents!==body.target_amount_cents||facts.after_sale_pending||!(delivery?['WAIT_SELLER_SEND_GOODS','WAIT_BUYER_CONFIRM_GOODS','TRADE_FINISHED'].includes(facts.status):facts.status==='WAIT_SELLER_SEND_GOODS'))throw Error('LP_TAOBAO_FRESH_PAYMENT_REQUIRED');
  return {body,facts};
 }
 function queueTaobao(identity,evidenceId,cfg){
  if(identity.platform!=='taobao'||!owns(identity)||cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,cfg)||cfg.trade_capabilities?.automatic_purchase!==true)throw Error('LP_TAOBAO_NOT_AUTHORIZED');
  const {body}=taobaoPayment(identity,evidenceId,cfg);
  if(store.session(scopeKey(identity))?.human||afterSaleHeld(store,scopeKey(identity),body.order_id))throw Error('LP_TAOBAO_NOT_AUTHORIZED');
  return queueFrozen(identity,evidenceId,body);
 }
 function queue(identity,operationId,cfg){
  const manualRecord=manualContractRecord(store,identity,operationId);
  if(!(manualRecord?owns(identity):xianyuShopAllowed(identity))||cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,cfg))return;
  const scope=scopeKey(identity),operation=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type IN ('reprice','payment_contract') AND status='succeeded'").get(operationId,scope);
  if(!operation)throw Error('LP_PAYMENT_OPERATION_REQUIRED');
  const body=JSON.parse(operation.body),receipt=JSON.parse(operation.receipt||'{}');
  if(operation.type==='payment_contract'&&(receipt.kind!=='verified_platform_payment'||receipt.price_change_executed!==false||body.payment_evidence?.paid!==true||body.payment_evidence?.status!==2||body.payment_evidence?.amount_cents!==body.target_amount_cents))throw Error('LP_PAID_CONTRACT_UNVERIFIED');
  if(body.provider!=='liangpiao')return;
  const link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,body.order_id);
  if(link?.operation_id!==operationId||receipt.status!=='succeeded'||receipt.order_id!==body.order_id||receipt.amount_cents!==body.target_amount_cents)throw Error('LP_PAYMENT_LINK_REQUIRED');
  const manualJob=manualRecord&&store.db.prepare('SELECT id FROM lp_fulfillments WHERE scope=? AND platform_order_id=? AND operation_id=?').get(scope,body.order_id,operationId);
  if(manualRecord?!manualContractEnabled(store,identity,operationId,cfg,manualJob?.id):!enrollFreshFulfillment(store,identity,body.order_id,operationId))throw Error('LP_ACTIVATION_ORDER_NOT_NEW');
  return queueFrozen(identity,operationId,body);
 }
 function queueChannel(identity,evidenceId,cfg){
  if(identity.platform!=='pinduoduo'||!owns(identity)||cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,cfg))return;
  const scope=scopeKey(identity),evidence=store.db.prepare('SELECT * FROM channel_payment_evidence WHERE id=? AND scope=?').get(evidenceId,scope);
  if(!evidence)throw Error('LP_CHANNEL_PAYMENT_REQUIRED');
  const body=JSON.parse(evidence.body),link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,body.order_id);
  if(link?.operation_id!==evidenceId||body.epoch!==cfg.channel_fulfillment_epoch)throw Error('LP_CHANNEL_PAYMENT_LINK_REQUIRED');
  if(body.provider!=='liangpiao')return;
  return queueFrozen(identity,evidenceId,body);
 }
 function queueFrozen(identity,operationId,body){
  const scope=scopeKey(identity);
  const key=digest([identity.platform,identity.tenant_id,identity.shop_id,body.order_id]),id='lp:'+key,old=store.db.prepare('SELECT * FROM lp_fulfillments WHERE order_key=?').get(key);
  if(old){if(old.scope!==scope||old.operation_id!==operationId)throw Error('LP_ORDER_OWNER_CONFLICT');return {id,state:old.state};}
  const offer=body.frozen_offer,option=offer?.options?.find(o=>o.label===body.option&&o.total_price_cents===body.target_amount_cents),reference=option?.quote?.supplier_contract_reference;
  if(!reference)throw Error('LP_FROZEN_CONTRACT_REQUIRED');
  const saved=store.getReference(scope,reference),{kind,...contract}=saved;
  if(kind!=='liangpiao_supplier_contract'||['platform','tenant_id','shop_id','buyer_id','chat_id'].some(k=>contract.identity?.[k]!==identity[k])||contract.total_sell_cents!==body.target_amount_cents||contract.quantity<1||contract.quantity>4)throw Error('LP_FROZEN_CONTRACT_INVALID');
  const seats=contract.seats,seatIds=Array.isArray(seats)?seats.map(s=>JSON.stringify([s.rowNo,s.colNo,String(s.areaId??'')])):[];
  if(!Number.isInteger(contract.quantity)||seats?.length!==contract.quantity||option.quantity!==contract.quantity||new Set(seatIds).size!==contract.quantity||JSON.stringify([...option.seat_ids||[]].sort())!==JSON.stringify([...seatIds].sort())||JSON.stringify([...option.names||[]].sort())!==JSON.stringify(seats.map(s=>s.seatNo).sort())||String(offer.showtime_id)!==String(contract.showtime_id)||String(offer.show?.cinema_id)!==String(contract.cinema_id)||offer.show?.start_time_ms!==Date.parse(contract.start_time))throw Error('LP_FROZEN_SHOW_OR_SEATS_INVALID');
  const now=Date.now();
  store.db.prepare('INSERT INTO lp_fulfillments(id,order_key,scope,platform_order_id,operation_id,contract_reference,contract,offer,out_no,state,next_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,key,scope,body.order_id,operationId,reference,JSON.stringify(contract),JSON.stringify(offer),'LP'+key.slice(0,40),'QUEUED',now,now);
  store.db.prepare('INSERT OR IGNORE INTO lp_notice_enrollment VALUES(?,?)').run(id,now);
  store.dirty(scope);return {id,state:'QUEUED'};
 }
 function update(id,patch){
  const allowed=['state','supplier_order_no','result','native_result','image_data','delivery_command_id','next_at','error'];
  if(Object.keys(patch).some(k=>!allowed.includes(k)))throw Error('LP_JOB_PATCH_INVALID');
  store.db.prepare('UPDATE lp_fulfillments SET '+Object.keys(patch).map(k=>k+'=?').join(',')+',updated_at=? WHERE id=?').run(...Object.values(patch),Date.now(),id);
  const row=store.db.prepare('SELECT scope FROM lp_fulfillments WHERE id=?').get(id);store.dirty(row.scope);
 }
 function noticeEnabled(row){return !!store.db.prepare('SELECT 1 FROM lp_notice_enrollment WHERE job_id=?').get(row.id);}
 function pauseUnattempted(row,error,next=0){
  const changed=store.db.prepare("UPDATE lp_fulfillments SET state='PAUSED',error=?,next_at=?,updated_at=? WHERE id=? AND state=? AND contract=? AND attempted_at IS NULL AND supplier_order_no IS NULL AND native_result IS NULL").run(error,next,Date.now(),row.id,row.state,row.contract);
  if(changed.changes)store.dirty(row.scope);
 }
 function noticeSource(row,cfg){
  const identity=JSON.parse(row.contract).identity;
  const manualRecord=manual(row);
  if(manualRecord){
   const source=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(manualRecord.delivery_event_id,row.scope),body=source&&JSON.parse(source.body);
   if(!body||scopeKey(body.identity)!==row.scope||identity.platform==='pinduoduo'&&!body.message?.reply_consumer_id)return;
   return {id:manualRecord.delivery_event_id};
  }
  let taobaoBody=null;
  if(identity.platform==='taobao'){
   try{taobaoBody=taobaoPayment(identity,row.operation_id,cfg,{delivery:true}).body;}catch{return;}
  }
  const sourceId=identity.platform==='pinduoduo'?row.scope+':channel-paid:'+row.operation_id:taobaoBody?.card_event_id;
  const source=sourceId?store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(sourceId,row.scope):null;
  const sourceBody=source?JSON.parse(source.body):null,consumer=sourceBody?.message?.reply_consumer_id;
  if(identity.platform==='pinduoduo'&&(!consumer||scopeKey(sourceBody.identity)!==row.scope||sourceBody.message.id!=='channel-paid:'+row.operation_id))return;
  if(identity.platform==='pinduoduo'){
   const payment=store.db.prepare('SELECT body FROM channel_payment_evidence WHERE id=? AND scope=? AND order_id=?').get(row.operation_id,row.scope,row.platform_order_id);
   if(!payment||JSON.parse(payment.body).reply_consumer_id!==consumer)return;
  }
  // PDD desktop already owns this exact paid event. Never invent a local
  // synthetic notice source or change the original payment-event state.
  if(identity.platform==='taobao'&&(!sourceBody||scopeKey(sourceBody.identity)!==row.scope))return;
  const event=['pinduoduo','taobao'].includes(identity.platform)?{id:sourceId}:store.accept(identity,{id:'lp-status:'+row.id,kind:'supplier_order_notice'});
  if(!['pinduoduo','taobao'].includes(identity.platform))store.finish(event.id,'completed');
  return event;
 }
 function queueNotices(row,value,cfg){
  const identity=JSON.parse(row.contract).identity,link=pickupLink(value?.pickup_link);
  if(!noticeEnabled(row)||!link||value.order_no!==row.supplier_order_no||!enrolled(row,cfg)||!deliveryEnabled()||cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,cfg)||store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id))return;
  const progress='lp-progress:'+row.id,ready='lp-ready:'+row.id,event=noticeSource(row,cfg);
  if(!event)return;
  const sourceId=event.id;
  const policy=identity.platform==='pinduoduo'?{shipping_policy:'pdd-lp-notice-ack-v1',auto_ship:cfg.liangpiao_auto_ship===true&&cfg.features?.order_ship?.auto_ship===true}:identity.platform==='taobao'?{shipping_policy:'taobao-lp-notice-ack-v1',auto_ship:cfg.auto_ship===true&&cfg.liangpiao_auto_ship===true&&cfg.features?.order_ship?.auto_ship===true}:{};
  store.enqueue(row.scope,event.id,'text',{identity,text:noticeText('lp_progress',link),notice_kind:'lp_progress',lp_job_id:row.id,order_id:row.platform_order_id,pickup_link:link,expected_amount_cents:JSON.parse(row.contract).total_sell_cents,...policy},progress);
  if(value.status==='ticketed'&&originalTicketDelivered(store,row,value)&&(()=>{
   const sent=store.db.prepare('SELECT * FROM commands WHERE id=?').get(progress);
   if(sent?.status!=='succeeded'||JSON.parse(sent.body).pickup_link!==link)return false;
   if(identity.platform!=='taobao')return true;
   const ack=JSON.parse(sent.receipt||'{}');return sent.scope===row.scope&&sent.type==='text'&&sent.event_id===sourceId&&ack.status==='succeeded'&&typeof ack.message_id==='string'&&!!ack.message_id;
  })())store.enqueue(row.scope,event.id,'text',{identity,text:noticeText('lp_ready',link),notice_kind:'lp_ready',lp_job_id:row.id,order_id:row.platform_order_id,pickup_link:link,expected_amount_cents:JSON.parse(row.contract).total_sell_cents,...policy},ready);
 }
 async function failureEligible(row){
  const identity=JSON.parse(row.contract).identity,cfg=await business(identity,'config',{});
  if(!owns(identity)||!noticeEnabled(row)||!enrolled(row,cfg)||!deliveryEnabled()||cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,cfg)||store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id)||identity.platform==='pinduoduo'&&channelManualHeld(store,row.scope))return false;
  const detail=await business(identity,'lp_poll',{job_id:row.id});
  if(!explicitLpFailure(detail))return false;
  let facts=await paymentRead(identity,row);
  const latest=await business(identity,'config',{});
  const observed=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(row.scope,row.platform_order_id);
  if(!observed&&!manual(row))return false;
  const finalFacts=manual(row)?readManualPaidOrder(store,identity,row.platform_order_id):JSON.parse(observed.body);
  if(!Number.isFinite(Date.parse(finalFacts.observed_at))||Date.parse(finalFacts.observed_at)<Date.parse(facts.observed_at)||Date.now()-Date.parse(finalFacts.observed_at)>30000||Date.parse(finalFacts.observed_at)>Date.now()+2000)return false;
  facts=finalFacts;
  if(identity.platform==='pinduoduo')facts=manual(row)?readManualPaidOrder(store,identity,row.platform_order_id):readChannelOrder(store,identity,row.platform_order_id);
  if(identity.platform==='taobao'&&!manual(row)&&taobaoPayment(identity,row.operation_id,latest,{delivery:true}).facts.status!=='WAIT_SELLER_SEND_GOODS')return false;
  const current=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(row.id,row.scope);
  return !!current&&current.state==='FAILED'&&!current.image_data&&!current.delivery_command_id&&current.contract===row.contract&&current.supplier_order_no===row.supplier_order_no&&explicitLpFailure(JSON.parse(current.result||'{}'))&&enrolled(current,latest)&&latest.features?.ticket_release?.mode==='自动'&&receptionAllowed(identity,latest)&&!store.session(row.scope)?.human&&!afterSaleHeld(store,row.scope,row.platform_order_id)&&!(identity.platform==='pinduoduo'&&channelManualHeld(store,row.scope))&&facts.order_id===row.platform_order_id&&scopeKey(facts.identity)===row.scope&&facts.status===2&&!facts.after_sale_pending&&paymentMatches(row,facts,JSON.parse(row.contract).total_sell_cents)?{event:noticeSource(row,latest)}:null;
 }
 async function failureOne(){
  const row=store.db.prepare("SELECT f.* FROM lp_failure_notices n JOIN lp_fulfillments f ON f.id=n.job_id WHERE n.status='WAITING' AND n.next_at<=? ORDER BY n.next_at LIMIT 1").get(Date.now());
  if(!row)return false;
  store.db.prepare('UPDATE lp_failure_notices SET next_at=? WHERE job_id=?').run(Date.now()+30000,row.id);
  try{
   const eligible=await failureEligible(row);if(!eligible)return true;
   const identity=JSON.parse(row.contract).identity,event=eligible.event;
   if(!event||store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id))return true;
   store.db.exec('BEGIN IMMEDIATE');try{
    store.enqueue(row.scope,event.id,'text',{identity,text:LP_FAILURE_TEXT,notice_kind:'lp_failed',lp_job_id:row.id,order_id:row.platform_order_id,expected_amount_cents:JSON.parse(row.contract).total_sell_cents},'lp-failed:'+row.id);
    store.db.prepare("UPDATE lp_failure_notices SET status='QUEUED' WHERE job_id=?").run(row.id);
    store.db.exec('COMMIT');
   }catch(e){store.db.exec('ROLLBACK');throw e;}
  }catch{/* Read failures retain the durable notification intent, never retry procurement. */}
  return true;
 }
 async function authorizeFailure(command){
  const scope=scopeKey(command.identity),row=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(command.lp_job_id,scope);
  if(!row||!row.supplier_order_no||!row.attempted_at||command.id!=='lp-failed:'+row.id||command.order_id!==row.platform_order_id||command.text!==LP_FAILURE_TEXT||command.expected_amount_cents!==JSON.parse(row.contract).total_sell_cents)return false;
  const notice=store.db.prepare("SELECT 1 FROM lp_failure_notices WHERE job_id=? AND status='QUEUED'").get(row.id);
  if(!notice)return false;
  const eligible=await failureEligible(row);if(!eligible)return false;
  const event=eligible.event,saved=store.db.prepare('SELECT event_id FROM commands WHERE id=? AND scope=?').get(command.id,scope);
  return !!event&&event.id===saved?.event_id&&!store.session(scope)?.human&&!afterSaleHeld(store,scope,row.platform_order_id);
 }
 async function authorizeNotice(command){
  if(!['lp_progress','lp_ready'].includes(command.notice_kind)||!owns(command.identity)||!deliveryEnabled())return false;
  const scope=scopeKey(command.identity),row=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(command.lp_job_id,scope);
  if(!row||!noticeEnabled(row)||!['TICKETING','TICKETED','DELIVERY_REVIEW','DELIVERED'].includes(row.state)||row.platform_order_id!==command.order_id||command.id!==(command.notice_kind==='lp_progress'?'lp-progress:':'lp-ready:')+row.id||!pickupLink(command.pickup_link)||command.text!==noticeText(command.notice_kind,command.pickup_link)||JSON.parse(row.contract).total_sell_cents!==command.expected_amount_cents)return false;
  const cfg=await business(command.identity,'config',{});
  if(!enrolled(row,cfg)||cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(command.identity,cfg))return false;
  const detail=await business(command.identity,'lp_poll',{job_id:row.id});
  if(!['pending','ticketed'].includes(detail?.status)||detail.order_no!==row.supplier_order_no||detail.pickup_link!==command.pickup_link||command.notice_kind==='lp_ready'&&(detail.status!=='ticketed'||store.db.prepare('SELECT status FROM commands WHERE id=?').get('lp-progress:'+row.id)?.status!=='succeeded'))return false;
  let facts=await paymentRead(command.identity,row);
  const latest=await business(command.identity,'config',{});
  if(command.notice_kind==='lp_ready'&&!originalTicketDelivered(store,row,detail))return false;
  const current=store.db.prepare('SELECT state,supplier_order_no FROM lp_fulfillments WHERE id=?').get(row.id);
  if(command.identity.platform==='pinduoduo'){
   if(channelManualHeld(store,scope)||!enrolled(row,latest))return false;
   try{facts=manual(row)?readManualPaidOrder(store,command.identity,row.platform_order_id):readChannelOrder(store,command.identity,row.platform_order_id);}catch{return false;}
  }
  if(command.identity.platform==='taobao'&&!manual(row)){
   try{taobaoPayment(command.identity,row.operation_id,latest,{delivery:true});}catch{return false;}
   const source=store.db.prepare('SELECT event_id FROM commands WHERE id=? AND scope=?').get(command.id,scope);
   const body=JSON.parse(store.db.prepare('SELECT body FROM taobao_paid_orders WHERE id=? AND scope=?').get(row.operation_id,scope)?.body||'{}');
   if(source?.event_id!==body.card_event_id||command.shipping_policy!=='taobao-lp-notice-ack-v1')return false;
  }
  return enrolled(row,latest)&&latest.features?.ticket_release?.mode==='自动'&&receptionAllowed(command.identity,latest)&&['TICKETING','TICKETED','DELIVERY_REVIEW','DELIVERED'].includes(current?.state)&&current.supplier_order_no===row.supplier_order_no&&!facts.after_sale_pending&&paymentMatches(row,facts,command.expected_amount_cents)&&!store.session(scope)?.human&&!afterSaleHeld(store,scope,row.platform_order_id);
 }
 async function enrollPickupDelivery(scope,jobId,reason){
  if(typeof reason!=='string'||!reason.trim()||reason.length>1000)throw Error('LP_PICKUP_REPAIR_REASON_REQUIRED');
  const row=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(jobId,scope);
  if(!row||!['TICKETED','DELIVERY_REVIEW','DELIVERED'].includes(row.state)||!row.supplier_order_no||!row.attempted_at)throw Error('LP_PICKUP_REPAIR_JOB_REQUIRED');
  const identity=JSON.parse(row.contract).identity;
  if(identity?.platform!=='pinduoduo'||scopeKey(identity)!==scope||!owns(identity)||scopeKey(store.session(scope)?.identity||{})!==scope)throw Error('LP_PICKUP_REPAIR_SCOPE_MISMATCH');
  const shipmentExists=()=>store.db.prepare("SELECT 1 FROM commands WHERE type='ship' AND json_extract(body,'$.identity.platform')=? AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.order_id')=?").get(identity.platform,identity.tenant_id,identity.shop_id,row.platform_order_id);
  if(shipmentExists())throw Error('LP_PICKUP_REPAIR_SHIPMENT_EXISTS');
  const hash=digest([row.contract,row.supplier_order_no,row.operation_id,row.platform_order_id]);
  const old=store.db.prepare('SELECT * FROM lp_pickup_shipping_repairs WHERE job_id=?').get(jobId);
  if(old){if(old.scope!==scope||old.contract_hash!==hash)throw Error('LP_PICKUP_REPAIR_CONFLICT');return {job_id:jobId,duplicate:true};}
  if(store.db.prepare("SELECT 1 FROM commands WHERE id IN (?,?)").get('lp-progress:'+jobId,'lp-ready:'+jobId))throw Error('LP_PICKUP_REPAIR_NOTICE_EXISTS');
  const image=row.delivery_command_id&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.delivery_command_id);
  if(image&&['running','unknown'].includes(image.status))throw Error('LP_PICKUP_REPAIR_IMAGE_UNRESOLVED');
  const cfg=await business(identity,'config',{});
  const permitted=c=>deliveryEnabled()&&c.features?.ticket_release?.mode==='自动'&&c.features?.order_ship?.auto_ship===true&&c.liangpiao_auto_ship===true&&receptionAllowed(identity,c)&&enrolled(row,c)&&Number.isFinite(Date.parse(c.channel_fulfillment_epoch));
  if(!permitted(cfg)||store.session(scope)?.human||afterSaleHeld(store,scope,row.platform_order_id)||channelManualHeld(store,scope))throw Error('LP_PICKUP_REPAIR_NOT_ALLOWED');
  const value=await business(identity,'lp_poll',{job_id:jobId});
  if(value?.status!=='ticketed'||value.order_no!==row.supplier_order_no||!pickupLink(value.pickup_link)||!value.ticket_codes?.length||value.actual_seats?.length!==JSON.parse(row.contract).quantity)throw Error('LP_PICKUP_REPAIR_SUPPLIER_UNVERIFIED');
  await readOrder(identity,row.platform_order_id);
  const latest=await business(identity,'config',{});
  let facts;try{facts=readChannelOrder(store,identity,row.platform_order_id);}catch{throw Error('LP_PICKUP_REPAIR_PAYMENT_UNVERIFIED');}
  if(!permitted(latest)||!facts.identity||scopeKey(facts.identity)!==scope||facts.order_id!==row.platform_order_id||facts.after_sale_pending||!paymentMatches(row,facts,JSON.parse(row.contract).total_sell_cents))throw Error('LP_PICKUP_REPAIR_PAYMENT_UNVERIFIED');
  store.db.exec('BEGIN IMMEDIATE');try{
   const current=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=?').get(jobId);
   const same=current&&current.scope===scope&&digest([current.contract,current.supplier_order_no,current.operation_id,current.platform_order_id])===hash&&['TICKETED','DELIVERY_REVIEW','DELIVERED'].includes(current.state);
   const currentImage=current?.delivery_command_id&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(current.delivery_command_id);
   if(!same||shipmentExists()||currentImage&&['running','unknown'].includes(currentImage.status)||store.session(scope)?.human||afterSaleHeld(store,scope,row.platform_order_id)||channelManualHeld(store,scope))throw Error('LP_PICKUP_REPAIR_CONTEXT_CHANGED');
   store.db.prepare('INSERT OR IGNORE INTO lp_pickup_shipping_repairs VALUES(?,?,?,?,?)').run(jobId,scope,hash,reason.trim(),Date.now());
   store.db.prepare('INSERT OR IGNORE INTO lp_notice_enrollment VALUES(?,?)').run(jobId,Date.now());
   // Preserve state, old failed image/receipt and cost metadata; no procurement.
   const merged={...JSON.parse(current.result||'{}'),...value};
   update(jobId,{result:JSON.stringify(merged),next_at:Date.now()});
   store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  const saved=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=?').get(jobId);
  queueNotices(saved,JSON.parse(saved.result),latest);
  return {job_id:jobId,progress_id:'lp-progress:'+jobId,ready_id:'lp-ready:'+jobId};
 }
 function acceptResult(row,value){
  if(value?.status==='accepted'&&typeof value.order_no==='string'&&value.order_no&&value.out_order_no===row.out_no){
   update(row.id,{supplier_order_no:value.order_no,state:'TICKETING',native_result:null,result:JSON.stringify(value),next_at:Date.now(),error:null});
  }else update(row.id,{state:value?.status==='rejected'?'FAILED':'UNKNOWN',native_result:null,result:JSON.stringify(value||{}),next_at:0,error:value?.code||'LP_CREATE_RESULT_UNCONFIRMED'});
 }
 async function refreshCostOne(){
  // Read only: completed delivery jobs never authorize another send or purchase.
  const row=store.db.prepare("SELECT * FROM lp_fulfillments WHERE state IN ('DELIVERED','DELIVERY_REVIEW') AND supplier_order_no IS NOT NULL AND attempted_at IS NOT NULL AND next_at<=? AND json_extract(result,'$.supplier_cost_state') IN ('ESTIMATED','UNKNOWN') AND julianday(json_extract(contract,'$.start_time'))>julianday('now','-7 days') ORDER BY next_at,updated_at LIMIT 1").get(Date.now());
  if(!row)return false;
  update(row.id,{next_at:Date.now()+300000});
  try{
   const value=await business(JSON.parse(row.contract).identity,'lp_poll',{job_id:row.id});
   if(value?.order_no===row.supplier_order_no&&Number.isSafeInteger(value.supplier_cost_cents)&&value.supplier_cost_cents>=0&&['ACTUAL','ESTIMATED'].includes(value.supplier_cost_state)){
    const current=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=?').get(row.id);
    if(!current||current.scope!==row.scope||current.contract!==row.contract||current.supplier_order_no!==row.supplier_order_no||!['DELIVERED','DELIVERY_REVIEW'].includes(current.state))return true;
    const result=JSON.parse(current.result||'{}');
    if(result.supplier_cost_state==='ACTUAL')return true;
    const merged=JSON.stringify({...result,supplier_cost_cents:value.supplier_cost_cents,supplier_cost_state:value.supplier_cost_state,supplier_status:value.supplier_status});
    const changed=store.db.prepare('UPDATE lp_fulfillments SET result=?,updated_at=? WHERE id=? AND result=? AND state=? AND supplier_order_no=?').run(merged,Date.now(),row.id,current.result,current.state,row.supplier_order_no);
    if(changed.changes)store.dirty(row.scope);
   }
  }catch{/* Keep existing receipts and cost; a failed read never changes delivery state. */}
  return true;
 }
 async function tick(){
  if(busy)return false;busy=true;
  try{
   const row=store.db.prepare("SELECT * FROM lp_fulfillments WHERE (json_extract(contract,'$.identity.platform')!='xianyu' OR json_extract(contract,'$.identity.shop_id')!='3341827408' OR EXISTS(SELECT 1 FROM fresh_fulfillment_orders f JOIN fulfillment_activation a ON a.epoch=f.epoch AND a.shop=json_array('xianyu','107','3341827408') WHERE f.scope=lp_fulfillments.scope AND f.order_id=lp_fulfillments.platform_order_id)) AND ((state IN ('QUEUED','TICKETING','TICKETED','DELIVERED','DELIVERY_REVIEW') AND next_at<=? AND (state NOT IN ('DELIVERED','DELIVERY_REVIEW') OR (json_extract(result,'$.pickup_link') IS NOT NULL AND EXISTS(SELECT 1 FROM lp_notice_enrollment n WHERE n.job_id=lp_fulfillments.id) AND NOT EXISTS(SELECT 1 FROM commands c WHERE c.id='lp-ready:'||lp_fulfillments.id)))) OR (state='PAUSED' AND error IN ('LP_PAYMENT_OR_CONTRACT_UNVERIFIED','LP_PAYMENT_RECHECK_REQUIRED','LP_REQUOTE_REQUIRED') AND attempted_at IS NULL AND supplier_order_no IS NULL AND native_result IS NULL AND next_at<=?) OR (state IN ('SUBMITTING','UNKNOWN') AND native_result IS NOT NULL) OR (state='SUBMITTING' AND updated_at<?)) ORDER BY next_at,updated_at LIMIT 1").get(Date.now(),Date.now(),Date.now()-90000);
   if(!row)return await failureOne()||await refreshCostOne();
   const identity=JSON.parse(row.contract).identity;
   if(row.native_result&&['SUBMITTING','UNKNOWN'].includes(row.state)){acceptResult(row,JSON.parse(row.native_result));return true;}
   if(row.state==='SUBMITTING'){update(row.id,{state:'UNKNOWN',error:'LP_CREATE_RECEIPT_MISSING',next_at:0});return true;}
   if(['QUEUED','PAUSED'].includes(row.state)){
    if(row.attempted_at!==null||row.supplier_order_no||row.native_result)return true;
    const cfg=await business(identity,'config',{});
    if(!owns(identity)||!enrolled(row,cfg)||cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,cfg)||store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id)){pauseUnattempted(row,'LP_PURCHASE_NOT_AUTHORIZED');return true;}
    if(identity.platform==='pinduoduo'&&channelManualHeld(store,row.scope)){
      update(row.id,{next_at:store.db.prepare('SELECT until_ms FROM channel_manual_holds WHERE scope=?').get(row.scope).until_ms});return true;
    }
    let facts;
    try{facts=await paymentRead(identity,row);}
    catch{update(row.id,{next_at:Date.now()+5000,error:row.state==='PAUSED'?'LP_PAYMENT_RECHECK_REQUIRED':'LP_ORDER_REFRESH_REQUIRED'});return true;}
    const contract=JSON.parse(row.contract);
    if(facts.after_sale_pending||[3,4,5,6].includes(facts.status)){pauseUnattempted(row,'LP_REFUNDED_CLOSED_OR_SHIPPED');return true;}
    if(!Number.isFinite(Date.parse(contract.start_time))||!Number.isFinite(Date.parse(contract.expires_at))||Date.parse(contract.start_time)<=Date.now()){pauseUnattempted(row,'LP_SHOW_ALREADY_STARTED');return true;}
    if(facts.status!==2||!paymentMatches(row,facts,contract.total_sell_cents)){pauseUnattempted(row,'LP_PAYMENT_RECHECK_REQUIRED',Date.now()+30000);return true;}
    const channelEvidence=identity.platform==='pinduoduo'?store.db.prepare('SELECT body FROM channel_payment_evidence WHERE id=? AND scope=?').get(row.operation_id,row.scope):null;
    if(store.db.prepare("SELECT 1 FROM commands WHERE id=? AND scope=? AND type='payment_contract'").get(row.operation_id,row.scope)||row.state==='PAUSED'||Date.parse(contract.expires_at)<=Date.now()||channelEvidence&&JSON.parse(channelEvidence.body).association_strategy==='EXACT_CARD_TERMS'){
     try{
      const fresh=await business(identity,'lp_refresh',{job_id:row.id});
      if(fresh?.status!=='refreshed'||fresh.contract_hash!==createHash('sha256').update(row.contract).digest('hex')||!Number.isSafeInteger(fresh.cap_cents)||fresh.cap_cents<=0||fresh.cap_cents>contract.supplier_cost_cents||!Number.isSafeInteger(fresh.expires_at)||fresh.expires_at<=Date.now()||fresh.expires_at>Date.now()+30000)throw Error('LP_REFRESH_UNVERIFIED');
     }catch{pauseUnattempted(row,'LP_REQUOTE_REQUIRED',Date.now()+300000);return true;}
    }
    if(identity.platform==='taobao'){
     const latest=await business(identity,'config',{});
     try{
      if(manual(row)){if(!enrolled(row,latest))throw Error('LP_MANUAL_PAYMENT_CHANGED');}else taobaoPayment(identity,row.operation_id,latest);
      if(latest.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,latest)||store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id))throw Error('LP_TAOBAO_NOT_AUTHORIZED');
     }catch{pauseUnattempted(row,'LP_TAOBAO_PAYMENT_OR_POLICY_CHANGED');return true;}
    }
    if(freshOnlyShop(identity)||manual(row)){const latest=await business(identity,'config',{});if(!enrolled(row,latest)||latest.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,latest)||store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id)){pauseUnattempted(row,'LP_ACTIVATION_CHANGED');return true;}}
    const changed=store.db.prepare("UPDATE lp_fulfillments SET state='SUBMITTING',updated_at=? WHERE id=? AND state=? AND contract=? AND attempted_at IS NULL AND supplier_order_no IS NULL AND native_result IS NULL").run(Date.now(),row.id,row.state,row.contract);
    if(!changed.changes)return true;
    try{acceptResult(row,await business(identity,'lp_create',{job_id:row.id}));}catch{update(row.id,{state:'UNKNOWN',error:'LP_CREATE_RESULT_UNCONFIRMED',next_at:0});}
    if(identity.platform==='taobao'){
     const accepted=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=?').get(row.id);
     if(accepted.state==='TICKETING')queueNotices(accepted,JSON.parse(accepted.result),await business(identity,'config',{}));
    }
    return true;
   }
   update(row.id,{next_at:Date.now()+30000});
   let value;
   try{value=await business(identity,'lp_poll',{job_id:row.id});}catch{update(row.id,{error:'LP_STATUS_READ_FAILED'});return true;}
   if(value?.status==='closed'){
    store.db.exec('BEGIN IMMEDIATE');try{
     update(row.id,{state:'FAILED',result:JSON.stringify(value),error:value.code||'LP_SUPPLIER_ORDER_CLOSED',next_at:0});
     // Enroll only newly observed issuance failures, never replay historical failures
     // or describe a reversal of an already issued ticket as issuance failure.
     if(row.state==='TICKETING'&&!row.image_data&&!row.delivery_command_id&&row.supplier_order_no&&row.attempted_at&&explicitLpFailure(value)&&noticeEnabled(row))store.db.prepare("INSERT OR IGNORE INTO lp_failure_notices VALUES(?,?,?,'WAITING')").run(row.id,Date.now(),Date.now());
     store.db.exec('COMMIT');
    }catch(e){store.db.exec('ROLLBACK');throw e;}
    return true;
   }
   if(value?.status!=='ticketed'){update(row.id,{result:JSON.stringify(value||{}),error:value?.code||null});queueNotices(row,value,await business(identity,'config',{}));return true;}
   update(row.id,{state:['DELIVERED','DELIVERY_REVIEW'].includes(row.state)?row.state:'TICKETED',result:JSON.stringify(value),error:row.state==='DELIVERY_REVIEW'?row.error:null});
   const cfg=await business(identity,'config',{});
   queueNotices(row,value,cfg);
   if(identity.platform==='taobao'&&!value.ticket_images?.length){
    const delivered=taobaoPickupDelivery(store,identity,row.platform_order_id);
    if(delivered)update(row.id,{state:'DELIVERED',next_at:0,error:null});
    return true; // Await the two real text ACKs; never forge an image delivery.
   }
   if(!enrolled(row,cfg)||cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(identity,cfg))return true;
   if(row.delivery_command_id||!deliveryEnabled()||store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id))return true;
   const facts=await paymentRead(identity,row);
   if(facts.after_sale_pending||!paymentMatches(row,facts,JSON.parse(row.contract).total_sell_cents))return true;
   const image=await business(identity,'lp_render',{job_id:row.id});
   if(typeof image?.png!=='string'||!image.png||!enrolled(row,cfg))return true;
   const id='lp-ticket:'+row.id;
   const eventId=manual(row)?.delivery_event_id||(identity.platform==='pinduoduo'?row.scope+':channel-paid:'+row.operation_id:identity.platform==='taobao'?taobaoPayment(identity,row.operation_id,cfg,{delivery:true}).body.card_event_id:id);
   if(!eventId)return true;
   store.db.exec('BEGIN IMMEDIATE');try{
    if(store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id)){store.db.exec('ROLLBACK');return true;}
    store.enqueue(row.scope,eventId,'image',{identity,png:image.png,notice_kind:'lp_ticket',lp_job_id:row.id,order_id:row.platform_order_id,expected_amount_cents:JSON.parse(row.contract).total_sell_cents,reminder_policy:reminderPolicy(cfg),auto_ship:cfg.liangpiao_auto_ship===true&&(identity.platform==='xianyu'||identity.platform==='pinduoduo'&&cfg.features?.order_ship?.auto_ship===true),...(identity.platform==='pinduoduo'?{shipping_policy:'pdd-lp-image-ack-v1'}:{}),ticket_guide:identity.platform==='xianyu'?cfg.ticket_guide:null},id);
    update(row.id,{image_data:image.png,delivery_command_id:id});store.db.exec('COMMIT');
   }catch(e){store.db.exec('ROLLBACK');throw e;}
   return true;
  }finally{busy=false;}
 }
 async function authorize(command){
  if(command.notice_kind==='lp_failed')return authorizeFailure(command);
  if(['lp_progress','lp_ready'].includes(command.notice_kind))return authorizeNotice(command);
  if(command.notice_kind!=='lp_ticket'||!deliveryEnabled()||!owns(command.identity))return false;
  const cfg=await business(command.identity,'config',{});
  if(cfg.features?.ticket_release?.mode!=='自动'||!receptionAllowed(command.identity,cfg))return false;
  const row=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(command.lp_job_id,scopeKey(command.identity));
  if(command.identity.platform==='pinduoduo'&&channelManualHeld(store,scopeKey(command.identity)))return false;
  if(!row||!enrolled(row,cfg)||row.state!=='TICKETED'||row.delivery_command_id!==command.id||row.image_data!==command.png||row.platform_order_id!==command.order_id||JSON.parse(row.contract).total_sell_cents!==command.expected_amount_cents||store.session(row.scope)?.human||afterSaleHeld(store,row.scope,row.platform_order_id))return false;
  const detail=await business(command.identity,'lp_poll',{job_id:row.id});
  if(detail?.status!=='ticketed'||JSON.stringify(detail.ticket_codes)!==JSON.stringify(JSON.parse(row.result).ticket_codes)||JSON.stringify(detail.actual_seats)!==JSON.stringify(JSON.parse(row.result).actual_seats)||JSON.stringify(detail.ticket_images||[])!==JSON.stringify(JSON.parse(row.result).ticket_images||[]))return false;
  const facts=await paymentRead(command.identity,row);
  const latest=await business(command.identity,'config',{}),current=store.db.prepare('SELECT state,delivery_command_id,image_data FROM lp_fulfillments WHERE id=?').get(row.id);
  let finalFacts=facts;
  if(command.identity.platform==='taobao'&&!manual(row)){try{taobaoPayment(command.identity,row.operation_id,latest,{delivery:true});}catch{return false;}}
  if(command.identity.platform==='pinduoduo'){
    if(channelManualHeld(store,row.scope)||!enrolled(row,latest))return false;
    try{finalFacts=manual(row)?readManualPaidOrder(store,command.identity,row.platform_order_id):readChannelOrder(store,command.identity,row.platform_order_id);}catch{return false;}
  }
  return enrolled(row,latest)&&latest.features?.ticket_release?.mode==='自动'&&receptionAllowed(command.identity,latest)&&current?.state==='TICKETED'&&current.delivery_command_id===command.id&&current.image_data===command.png&&!finalFacts.after_sale_pending&&paymentMatches(row,finalFacts,command.expected_amount_cents)&&!store.session(row.scope)?.human&&!afterSaleHeld(store,row.scope,row.platform_order_id);
 }
 function receipt(command,result){
  if(['lp_progress','lp_ready'].includes(command.notice_kind)){
   const row=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=?').get(command.lp_job_id);
   if(row){
    if(command.identity?.platform==='taobao'&&command.notice_kind==='lp_ready'&&result.status==='succeeded'&&result.message_id&&taobaoPickupDelivery(store,command.identity,row.platform_order_id))update(row.id,{state:'DELIVERED',next_at:0,error:null});
    store.dirty(row.scope);
   }return;
  }
  if(command.notice_kind!=='lp_ticket')return;
  if(result.status==='succeeded'&&result.message_id)update(command.lp_job_id,{state:'DELIVERED',next_at:0,error:null});
  else if(['unknown','failed'].includes(result.status))update(command.lp_job_id,{state:'DELIVERY_REVIEW',next_at:0,error:'LP_TICKET_SEND_'+result.status.toUpperCase()});
 }
 return {queue,queueChannel,queueTaobao,tick,authorize,receipt,enrollPickupDelivery};
}
