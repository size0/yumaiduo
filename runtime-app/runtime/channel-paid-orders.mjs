import {ensureTerminalOrders,recordTerminal} from './terminal-orders.mjs';
import {verifySettlement} from './channel-settlement.mjs';
import {selectOrderObservation,sameOrderIdentity} from './order-context.mjs';
import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
import {frozenOffer} from './ledger.mjs';
import {offerExpiresAt} from './offer-validity.mjs';
import {receptionAllowed} from './operator-policy.mjs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const requireFact=(v,code)=>{if(!v)throw Error(code);};
export function ensureChannelOrders(store){
  store.db.exec('CREATE TABLE IF NOT EXISTS channel_manual_holds(scope TEXT PRIMARY KEY,until_ms INTEGER NOT NULL);');
  store.db.exec(`CREATE TABLE IF NOT EXISTS channel_payment_evidence(
    id TEXT PRIMARY KEY,order_key TEXT NOT NULL UNIQUE,scope TEXT NOT NULL,order_id TEXT NOT NULL,
    card_id TEXT NOT NULL UNIQUE,body TEXT NOT NULL,raw TEXT NOT NULL,observed_at TEXT NOT NULL,
    created INTEGER NOT NULL,updated INTEGER NOT NULL);`);
}
export function channelManualHeld(store,scope){
  return (store.db.prepare('SELECT until_ms FROM channel_manual_holds WHERE scope=?').get(scope)?.until_ms||0)>Date.now();
}
export function pddFacts(raw,{allowMissingQuote=false}={}){
  const id=v=>(typeof v==='string'||Number.isSafeInteger(v))&&/^[1-9]\d{0,15}$/.test(String(v));
  const time=v=>{requireFact(Number.isSafeInteger(v)&&v>=0,'PDD_ORDER_TIME_INVALID');return v>=1e12?v:v*1000;};
  requireFact(raw&&typeof raw==='object'&&['afterSalesInfo','stepPayOrders','tradeType'].every(k=>Object.hasOwn(raw,k)),'PDD_ORDER_INVALID');
  requireFact(typeof raw.orderSn==='string'&&/^\d{6}-\d{15}$/.test(raw.orderSn)&&id(raw.uid)&&id(raw.mallId),'PDD_ORDER_IDENTITY_INVALID');
  const note=typeof raw.note==='string'&&/^(?:报价:)?([A-Za-z0-9_-]{1,21})(?:（客服邀请下单时添加的备注）)?$/.exec(raw.note);
  requireFact(note||(allowMissingQuote&&(raw.note==null||raw.note==='')),'PDD_ORDER_QUOTE_REQUIRED');
  requireFact(['orderStatus','payStatus','groupStatus','shippingStatus'].every(k=>Number.isSafeInteger(raw[k])&&raw[k]>=0&&raw[k]<=99)&&Number.isSafeInteger(raw.orderAmount)&&raw.orderAmount>=0&&raw.orderAmount<=1e9,'PDD_ORDER_STATUS_INVALID');
  const goods=raw.orderGoodsList;
  requireFact(goods&&id(goods.goodsId)&&id(goods.skuId)&&Number.isSafeInteger(goods.goodsNumber)&&goods.goodsNumber>0&&goods.goodsNumber<=999999,'PDD_ORDER_GOODS_INVALID');
  requireFact(raw.tradeType===null||Number.isSafeInteger(raw.tradeType),'PDD_ORDER_TRADE_INVALID');
  const placed=time(raw.orderTime),paidAt=time(raw.payTime),afterSale=raw.afterSalesInfo!==null||[3,4].includes(raw.payStatus);
  // Official ordersAll can return 1/2/0/0 for a type-3 order already awaiting
  // shipment. Preserve the original server status string; never infer it.
  const groupReady=raw.groupStatus===1||(raw.groupStatus===0&&raw.tradeType===3&&raw.shippingStatus===0&&raw.orderStatusStr==='待发货');
  const paid=raw.orderStatus===1&&raw.payStatus===2&&groupReady&&[0,1].includes(raw.shippingStatus)&&paidAt>0&&!afterSale&&[null,0,3].includes(raw.tradeType)&&raw.stepPayOrders===null;
  return {order_id:raw.orderSn,shop_id:String(raw.mallId),buyer_id:String(raw.uid),quote_id:note?.[1]??null,goods_id:String(goods.goodsId),sku_id:String(goods.skuId),purchase_quantity:goods.goodsNumber,
    amount_cents:raw.orderAmount,placed,paidAt,paid,unpaid:raw.payStatus===0&&!afterSale&&raw.orderStatus!==2,
    after_sale_pending:afterSale,shipped:raw.shippingStatus===1,cancelled:raw.orderStatus===2,refunded:raw.payStatus===4};
}
export function exactPddCards(store,identity,facts){
  return store.db.prepare("SELECT * FROM commands WHERE type='goods_card' AND status='succeeded' AND json_extract(body,'$.identity.platform')='pinduoduo' AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.identity.buyer_id')=?").all(identity.tenant_id,identity.shop_id,identity.buyer_id).filter(row=>{
    const card=JSON.parse(row.body),p=card.payload,ack=JSON.parse(row.receipt||'{}'),saved=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(row.scope,card.offer_id),offer=saved&&JSON.parse(saved.body);
    return p&&p.goods_id===facts.goods_id&&p.sku_id===facts.sku_id&&p.purchase_quantity===facts.purchase_quantity&&(card.buyer_total_fen??card.total_fen)===facts.amount_cents&&ack.status==='succeeded'&&typeof ack.message_id==='string'&&ack.message_id&&row.created<=Date.parse(ack.observed_at)&&Date.parse(ack.observed_at)<=facts.placed&&facts.placed<=Date.parse(offerExpiresAt(offer||{}));
  });
}
export function channelPaymentMatches(facts,amount){
  return facts?.identity?.platform==='pinduoduo'&&facts.buyer_verified===true&&facts.paid===true&&[2,3,4].includes(facts.status)&&Number.isFinite(Date.parse(facts.paid_at))&&facts.payment_evidence_id&&facts.verified_quote_amount_cents===amount&&facts.payment_policy_verified===true;
}
export function readChannelOrder(store,identity,id){
  const scope=scopeKey(identity);
  if(!id)return {status:'references',order_ids:store.db.prepare('SELECT order_id FROM channel_payment_evidence WHERE scope=?').all(scope).map(r=>r.order_id)};
  const row=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,id);
  if(!row)throw Error('PDD_ORDER_NOT_LINKED');
  const facts=JSON.parse(row.body),hold=store.db.prepare('SELECT until_ms FROM channel_manual_holds WHERE scope=?').get(scope);
  if(hold&&Date.parse(facts.observed_at)<hold.until_ms)throw Error('PDD_ORDER_REFRESH_AFTER_MANUAL_REQUIRED');
  if(Date.now()-Date.parse(facts.observed_at)>30000)throw Error('PDD_ORDER_REFRESH_REQUIRED');
  return facts;
}

function confirmShipmentFromOrderRead(store,scope,facts){
  if(facts.status!==3||facts.after_sale_pending||scopeKey(facts.identity)!==scope||
    !channelPaymentMatches(facts,facts.verified_quote_amount_cents))return false;
  const rows=store.db.prepare("SELECT * FROM commands WHERE scope=? AND type='ship' AND json_extract(body,'$.order_id')=? LIMIT 2").all(scope,facts.order_id);
  if(rows.length!==1||rows[0].status!=='unknown')return false;
  const row=rows[0],body=JSON.parse(row.body),receipt=JSON.parse(row.receipt||'{}');
  if(!sameOrderIdentity(body.identity,facts.identity)||body.expected_amount_cents!==facts.amount_cents||
    receipt.status!=='unknown'||!receipt.evidence_ref||!Number.isFinite(Date.parse(receipt.observed_at))||
    Date.parse(facts.observed_at)<=Math.max(row.created,Date.parse(receipt.observed_at)))return false;
  const update=store.db.prepare("UPDATE commands SET status='succeeded' WHERE id=? AND scope=? AND status='unknown' AND receipt=?").run(row.id,scope,row.receipt);
  if(!update.changes)return false;
  store.trace(scope,row.event_id,{type:'shipping_readback_reconciled',command_id:row.id,order_id:facts.order_id,
    observed_at:facts.observed_at,source:'verified_pinduoduo_order',original_receipt_status:'unknown'});
  store.dirty(scope);
  return true;
}

export function reconcileSavedPddShipments(store){
  store.db.exec('BEGIN IMMEDIATE');try{
    const saved=store.db.prepare(`SELECT DISTINCT p.scope,p.raw,p.observed_at,p.id,f.body FROM commands c
      JOIN channel_payment_evidence p ON p.scope=c.scope AND p.order_id=json_extract(c.body,'$.order_id')
      JOIN order_facts f ON f.scope=p.scope AND f.order_id=p.order_id
      WHERE c.type='ship' AND c.status='unknown'`).all();
    for(const row of saved){
      let raw,facts;
      try{raw=pddFacts(JSON.parse(row.raw));facts=JSON.parse(row.body);}catch{continue;}
      if(!raw.paid||!raw.shipped||raw.order_id!==facts.order_id||raw.shop_id!==facts.identity?.shop_id||
        raw.buyer_id!==facts.identity?.buyer_id||raw.amount_cents!==facts.amount_cents||raw.paidAt!==Date.parse(facts.paid_at)||
        row.id!==facts.payment_evidence_id||row.observed_at!==facts.observed_at)continue;
      confirmShipmentFromOrderRead(store,row.scope,facts);
    }
    store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
}

export function createChannelOrders({store,business,queue,observeCheckout}){
  ensureChannelOrders(store);
  function associate(identity,facts,evidenceId,sourceTime){
    const scope=scopeKey(identity),state=store.session(scope)?.state;if(!state)return;
    selectOrderObservation(state,identity,facts,{kind:'channel_payment_evidence',message_id:evidenceId,received_at:sourceTime});store.save(scope,state);
  }
  async function handle({binding,observation:input,preview}){
    requireFact(binding.platform==='pinduoduo'&&typeof input.purchase_card_command_id==='string'&&input.purchase_card_command_id.startsWith('agent_'),'PDD_CARD_REQUIRED');
    if(input.observation_only===true){
      requireFact(preview===false,'PDD_EXTERNAL_OBSERVATION_SYNC_ONLY');
      const row=store.db.prepare("SELECT * FROM commands WHERE id=? AND type='goods_card' AND status IN ('failed','unknown')").get(input.purchase_card_command_id.slice(6));
      requireFact(row,'PDD_EXTERNAL_CANDIDATE_REQUIRED');
      const card=JSON.parse(row.body),identity=card.identity,scope=scopeKey(identity),session=store.session(scope),event=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(row.event_id,scope);
      requireFact(row.scope===scope&&session?.state&&['platform','tenant_id','shop_id'].every(k=>identity[k]===binding[k]&&input[k]===binding[k])&&identity.buyer_id===input.buyer_id&&event&&JSON.parse(event.body).message.reply_consumer_id===input.reply_consumer_id,'PDD_EXTERNAL_SCOPE_MISMATCH');
      const at=Date.parse(input.observed_at),now=Date.now(),f=pddFacts(input.order,{allowMissingQuote:true});
      requireFact(Number.isFinite(at)&&at<=now+2000&&now-at<=30000&&f.shop_id===identity.shop_id&&f.buyer_id===identity.buyer_id,'PDD_EXTERNAL_OBSERVATION_INVALID');
      requireFact(!f.after_sale_pending&&!f.cancelled&&!f.refunded&&f.paid,'PDD_EXTERNAL_TERMINAL_OR_UNPAID');
      requireFact(!f.quote_id||f.quote_id===card.quote_id,'PDD_EXTERNAL_QUOTE_CONFLICT');
      const saved=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(scope,card.offer_id),offer=saved&&JSON.parse(saved.body),total=card.buyer_total_fen??card.total_fen;
      const option=offer?.options?.find(o=>o.label===card.option&&o.total_price_cents===total&&o.quantity===card.ticket_count);
      requireFact(option&&Number.isSafeInteger(total)&&total===f.amount_cents&&card.payload?.purchase_quantity===f.purchase_quantity&&f.placed>=row.created&&f.placed<=at&&f.placed<=Date.parse(offerExpiresAt(offer))&&f.paidAt>=f.placed&&f.paidAt<=at,'PDD_EXTERNAL_TERMS_UNVERIFIED');
      requireFact(!store.db.prepare('SELECT 1 FROM channel_payment_evidence WHERE scope=? AND order_id=?').get(scope,f.order_id)&&!store.db.prepare('SELECT 1 FROM order_links WHERE scope=? AND order_id=?').get(scope,f.order_id),'PDD_EXTERNAL_ALREADY_BOUND');
      const cfg=await business(identity,'config',{});requireFact(receptionAllowed(identity,cfg),'PDD_RECEPTION_DISABLED');
      const old=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,f.order_id);
      requireFact(!old||JSON.parse(old.body).source==='official_pdd_external_order','PDD_EXTERNAL_EXISTING_FACTS');
      if(old)requireFact(![5,6].includes(JSON.parse(old.body).status)&&!JSON.parse(old.body).after_sale_pending,'PDD_EXTERNAL_TERMINAL');
      store.db.exec('CREATE TABLE IF NOT EXISTS external_order_observations(scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,order_id));');
      const evidence={identity,order_id:f.order_id,source:'official_pdd_external_order',source_card_id:row.id,source_card_status:row.status,frozen_offer:offer,option:option.label,observed_at:input.observed_at,fulfillment_authorized:false,association_review_required:true};
      const previous=store.db.prepare('SELECT body FROM external_order_observations WHERE scope=? AND order_id=?').get(scope,f.order_id);
      requireFact(!previous||JSON.parse(previous.body).source_card_id===row.id,'PDD_EXTERNAL_ASSOCIATION_CONFLICT');
      store.db.exec('BEGIN IMMEDIATE');try{
        store.db.prepare('INSERT INTO external_order_observations VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET body=excluded.body').run(scope,f.order_id,JSON.stringify(evidence));
        store.observeOrder(scope,{identity,order_id:f.order_id,buyer_verified:true,status:f.shipped?3:2,status_text:f.shipped?'已发货':'待发货',paid:true,unpaid:false,shipped:f.shipped,amount_cents:f.amount_cents,paid_at:new Date(f.paidAt).toISOString(),observed_at:input.observed_at,after_sale_pending:false,source:evidence.source,payment_policy_verified:false,fulfillment_authorized:false,association_review_required:true});
        store.db.exec('COMMIT');
      }catch(e){store.db.exec('ROLLBACK');throw e;}
      return {ok:true,...Object.fromEntries(['platform','tenant_id','shop_id','binding_id'].map(k=>[k,binding[k]])),buyer_id:identity.buyer_id,platform_order_id:f.order_id,purchase_card_command_id:input.purchase_card_command_id,quote_id:card.quote_id,state:'EXTERNAL_REVIEW',source_card_status:row.status,order_binding_persisted:false,fulfillment_allowed:false,fulfillment_authorized:false,association_review_required:true};
    }
    const cardId=input.purchase_card_command_id.slice(6),row=store.db.prepare("SELECT * FROM commands WHERE id=? AND type='goods_card' AND status='succeeded'").get(cardId);
    requireFact(row,'PDD_CONFIRMED_CARD_REQUIRED');
    const card=JSON.parse(row.body),identity=card.identity,scope=scopeKey(identity),receipt=JSON.parse(row.receipt||'{}');
    requireFact(row.scope===scope&&['platform','tenant_id','shop_id'].every(k=>identity[k]===binding[k]&&input[k]===binding[k])&&input.buyer_id===identity.buyer_id,'PDD_ORDER_SCOPE_MISMATCH');
    const event=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(row.event_id,scope),message=event&&JSON.parse(event.body).message;
    requireFact(typeof input.reply_consumer_id==='string'&&input.reply_consumer_id===message?.reply_consumer_id&&receipt.status==='succeeded'&&typeof receipt.message_id==='string'&&receipt.message_id,'PDD_CARD_OWNER_REQUIRED');
    if(input.manual_hold){
      const hold=input.manual_hold,until=hold.until_ms;
      requireFact(!preview&&typeof hold.message_id==='string'&&hold.message_id&&Number.isSafeInteger(until)&&until>=Date.now()-5000&&until<=Date.now()+300000,'PDD_MANUAL_HOLD_INVALID');
      store.db.prepare('INSERT INTO channel_manual_holds VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET until_ms=max(until_ms,excluded.until_ms)').run(scope,until);
      return {ok:true,manual_hold_recorded:true};
    }
    const observed=Date.parse(input.observed_at),now=Date.now();
    requireFact(Number.isFinite(observed)&&observed<=now+2000&&now-observed<=30000,'PDD_ORDER_OBSERVATION_STALE');
    const cfg=await business(identity,'config',{});
    requireFact(receptionAllowed(identity,cfg),'PDD_RECEPTION_DISABLED');
    const fallback=input.association_strategy==='EXACT_CARD_TERMS';
    const f=pddFacts(input.order,{allowMissingQuote:fallback}),saved=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(scope,card.offer_id),offer=saved&&JSON.parse(saved.body);
    const checkoutAlert=preview?observeCheckout?.(identity,{raw:input.order,observed_at:input.observed_at}):null;
    if(!f.quote_id){const matches=exactPddCards(store,identity,f);requireFact(fallback&&matches.length===1&&matches[0].id===cardId,'PDD_ORDER_ASSOCIATION_AMBIGUOUS');f.quote_id=card.quote_id;}
    else requireFact(!fallback,'PDD_ORDER_ASSOCIATION_STRATEGY_INVALID');
    const buyerTotal=card.buyer_total_fen??card.total_fen;
    const option=offer?.options?.find(o=>o.label===card.option&&o.total_price_cents===buyerTotal&&o.quantity===card.ticket_count);
    requireFact(option&&offer.requirement_version===card.requirement_version,'PDD_FROZEN_OFFER_REQUIRED');
    const payload=card.payload,product=offer.purchase_product;
    const settlement=card.channel_settlement;
    if(settlement){
      verifySettlement(settlement);
      requireFact(identity.platform==='pinduoduo'&&identity.tenant_id==='107'&&identity.shop_id==='383244981'&&settlement.card_total_fen===card.total_fen&&settlement.buyer_total_fen===buyerTotal&&settlement.quantity_unit_fen===card.quantity_unit_fen&&settlement.purchase_quantity===card.payload?.purchase_quantity&&JSON.stringify(settlement)===JSON.stringify(option.channel_settlement)&&JSON.stringify(settlement)===JSON.stringify(option.quote?.channel_settlement),'PDD_SETTLEMENT_TERMS_INVALID');
    }else requireFact(card.buyer_total_fen===undefined&&!option.channel_settlement&&!option.quote?.channel_settlement,'PDD_SETTLEMENT_TERMS_INVALID');
    requireFact(payload&&product&&product.goods_id===payload.goods_id&&product.sku_id===payload.sku_id&&card.quantity_unit_fen===(product.quantity_unit_fen??product.quantity_unit_yuan*100)&&payload.purchase_quantity*card.quantity_unit_fen===card.total_fen&&card.quote_id===payload.quote_id&&payload.card_note===card.quote_id,'PDD_CARD_TERMS_INVALID');
    const key=hash([identity.platform,identity.tenant_id,identity.shop_id,f.order_id]),id='pdd-paid:'+key;
    const old=store.db.prepare('SELECT * FROM channel_payment_evidence WHERE order_key=? OR card_id=?').all(key,cardId);
    requireFact(old.every(o=>o.id===id&&o.scope===scope&&o.card_id===cardId&&o.order_id===f.order_id),'PDD_ORDER_BINDING_CONFLICT');
    const mode=product.payment_match_mode;
    const checks={identity_matches:f.shop_id===identity.shop_id&&f.buyer_id===identity.buyer_id&&f.quote_id===card.quote_id&&f.goods_id===payload.goods_id&&f.sku_id===payload.sku_id,
      quantity_matches:f.purchase_quantity===payload.purchase_quantity,
      policy_matches:f.paid&&f.amount_cents>0&&['按购买数量核对','按实付金额核对'].includes(mode)&&(settlement?f.amount_cents===buyerTotal:(mode==='按购买数量核对'||f.amount_cents===card.total_fen)),fulfillment_authorized:false};
    const epoch=Date.parse(cfg.channel_fulfillment_epoch),ack=Date.parse(receipt.observed_at);
    const enrolled=Number.isFinite(epoch)&&row.created>=epoch&&Number.isFinite(ack)&&ack>=row.created&&f.placed>=ack&&f.placed>=epoch;
    const within=f.placed>=row.created&&f.placed<=observed&&(!f.paid||f.paidAt>=f.placed&&f.paidAt<=observed);
    const reasons=[];
    if(!checks.identity_matches||!checks.quantity_matches)reasons.push('ORDER_CARD_MISMATCH');
    if(!within)reasons.push('ORDER_OUTSIDE_QUOTE');
    if(!enrolled&&!old.length)reasons.push('PRE_ACTIVATION_ORDER');
    if(f.paid&&!checks.policy_matches)reasons.push('PAYMENT_POLICY_MISMATCH');
    const state=reasons.length?'MISMATCH':f.refunded?'REFUNDED':f.cancelled?'CANCELLED':f.paid?'MATCHED_PAID':f.unpaid?'MATCHED_UNPAID':'UNKNOWN';
    const base={ok:true,...Object.fromEntries(['platform','tenant_id','shop_id','binding_id'].map(k=>[k,binding[k]])),buyer_id:identity.buyer_id,quote_id:card.quote_id,purchase_card_command_id:input.purchase_card_command_id,platform_order_id:f.order_id,state,checks,reasons,payment_match_mode:mode,existing_binding:old.length?{runtime:true}:null};
    if(preview)return {...base,...(checkoutAlert&&state==='MISMATCH'?{reasons:[...reasons,'PDD_PAID_QUANTITY_SHORTFALL'],seller_alert:checkoutAlert}:{}),
      policy:'PREVIEW_ONLY',fulfillment_authorized:false,order_binding_persisted:false};
    if(old.length){
      requireFact(observed>=Date.parse(old[0].observed_at),'PDD_ORDER_OBSERVATION_OUT_OF_ORDER');
      requireFact(observed!==Date.parse(old[0].observed_at)||JSON.stringify(input.order)===old[0].raw,'PDD_ORDER_OBSERVATION_CONFLICT');
      requireFact(checks.identity_matches&&checks.quantity_matches,'PDD_ORDER_CARD_MISMATCH');
      if(state!=='MATCHED_PAID'){
        const prior=JSON.parse(store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,f.order_id).body);
        const negative={...prior,paid:false,unpaid:f.unpaid,status:f.refunded?5:f.cancelled?6:f.unpaid?1:prior.status,amount_cents:f.amount_cents,observed_at:input.observed_at,after_sale_pending:f.after_sale_pending||!f.unpaid,payment_policy_verified:false};
        ensureTerminalOrders(store);
        store.db.exec('BEGIN IMMEDIATE');try{
          if(f.refunded||f.cancelled)recordTerminal(store,identity,f.order_id,{status:f.refunded?5:6,event_id:'pdd:'+id+':'+input.observed_at,source:'verified_order_read',observed_at:input.observed_at});
          store.db.prepare('UPDATE channel_payment_evidence SET raw=?,observed_at=?,updated=? WHERE id=?').run(JSON.stringify(input.order),input.observed_at,Date.now(),id);
          store.observeOrder(scope,negative);associate(identity,negative,id,f.paidAt||f.placed);store.db.exec('COMMIT');
        }catch(e){store.db.exec('ROLLBACK');throw e;}
        return {...base,fulfillment_allowed:false,payment_state:'AMBIGUOUS',order_id:f.order_id,order_execution:{status:'WAITING_PAYMENT_OR_MANUAL'}};
      }
    }
    requireFact(!reasons.length&&state==='MATCHED_PAID','PDD_PAYMENT_NOT_VERIFIED');
    const body={identity,order_id:f.order_id,provider:offer.provider,target_amount_cents:buyerTotal,frozen_offer:frozenOffer(offer),option:option.label,seat_ids:option.seat_ids,card_id:cardId,card_receipt:receipt,card_payload:payload,quote_id:card.quote_id,quantity_unit_fen:card.quantity_unit_fen,payment_match_mode:mode,epoch:cfg.channel_fulfillment_epoch,reply_consumer_id:input.reply_consumer_id,paid_order:input.order,paid_observed_at:input.observed_at,...(fallback?{association_strategy:'EXACT_CARD_TERMS'}:{})};
    if(old.length){const prior=JSON.parse(old[0].body);body.epoch=prior.epoch;body.paid_order=prior.paid_order;body.paid_observed_at=prior.paid_observed_at;requireFact(JSON.stringify(prior)===JSON.stringify(body),'PDD_PAYMENT_TERMS_CHANGED');}
    const facts={identity,order_id:f.order_id,buyer_verified:true,status:f.shipped?3:2,paid:true,unpaid:false,amount_cents:f.amount_cents,paid_at:new Date(f.paidAt).toISOString(),observed_at:input.observed_at,after_sale_pending:f.after_sale_pending,payment_evidence_id:id,payment_policy_verified:checks.policy_matches,verified_quote_amount_cents:buyerTotal,payment_match_mode:mode};
    requireFact(Date.now()-observed<=30000,'PDD_ORDER_OBSERVATION_STALE');
    store.db.exec('BEGIN IMMEDIATE');try{
      const link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,f.order_id);
      requireFact(!link||link.operation_id===id,'PDD_ORDER_LINK_CONFLICT');
      store.db.prepare('INSERT INTO channel_payment_evidence VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET raw=excluded.raw,observed_at=excluded.observed_at,updated=excluded.updated').run(id,key,scope,f.order_id,cardId,JSON.stringify(body),JSON.stringify(input.order),input.observed_at,now,now);
      store.db.prepare('INSERT OR IGNORE INTO order_links VALUES(?,?,?)').run(scope,f.order_id,id);
      store.observeOrder(scope,facts);associate(identity,facts,id,f.paidAt||f.placed);
      if(old.length&&f.shipped)confirmShipmentFromOrderRead(store,scope,facts);
      store.db.exec('COMMIT');
    }catch(e){store.db.exec('ROLLBACK');throw e;}
    const noticeId='channel-paid:'+id,eventId=scope+':'+noticeId;
    if(!store.db.prepare('SELECT id FROM events WHERE id=?').get(eventId)){
      store.accept(identity,{id:noticeId,kind:'channel_payment_evidence',reply_consumer_id:input.reply_consumer_id});
      store.finish(eventId,'completed');
    }
    let job;
    if(body.epoch===cfg.channel_fulfillment_epoch&&!f.shipped&&!f.after_sale_pending&&!store.session(scope)?.human&&!channelManualHeld(store,scope))job=queue(identity,id,cfg);
    return {...base,fulfillment_allowed:false,payment_state:'CONFIRMED',order_id:f.order_id,notice:{reply_consumer_id:input.reply_consumer_id,event_id:noticeId,command_ids:store.db.prepare('SELECT id FROM commands WHERE event_id=?').all(eventId).map(c=>'agent_'+c.id)},order_execution:{status:f.shipped?'PLATFORM_ALREADY_SHIPPED':job?'SUBMITTED':'MANUAL_TICKETING',runtime_state:job?.state||null}};
  }
  function read(identity,id){
    return readChannelOrder(store,identity,id);
  }
  return {handle,read};
}
