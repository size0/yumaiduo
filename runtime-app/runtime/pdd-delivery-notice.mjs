import {activeConversationOrderId,newInquiryApproved,sameOrderIdentity,verifiedOrder} from './order-context.mjs';
import {scopeKey} from './store.mjs';
import {ticketEvidence,ticketCandidates} from './ticket-evidence.mjs';
import {verifiedTicketPayment} from './feature-policy.mjs';
import {afterSaleHeld} from './order-ownership.mjs';

export const PDD_TICKET_SENT_TEXT='电影票已出票，取票二维码已发在上方。请到影院自助取票机扫码取票。';
export const PDD_PAYMENT_FOUND_TEXT='已查询到平台付款记录，订单处理进度以实际核对结果为准。';

export function pddPaidConversationOrder(identity,state,message){
  if(identity.platform!=='pinduoduo'||newInquiryApproved(state)&&state.inquiry_context.awaiting_order)return null;
  const active=activeConversationOrderId(state,identity,message);
  const rows=(state.related_orders||[]).filter(facts=>verifiedOrder(identity,facts)&&facts.paid===true&&
    [2,3,4].includes(facts.status)&&!facts.after_sale_pending&&(!active||facts.order_id===active));
  return rows.length===1?rows[0]:null;
}

export function pddDeliveredTicket(store,scope,order){
  if(!order)return null;
  const matches=ticketCandidates(store,scope,order.order_id).filter(item=>item.delivered&&
    sameOrderIdentity(item.identity,order.identity)&&verifiedTicketPayment(order,item.amount_cents));
  if(matches.length!==1)return null;
  return {order_id:order.order_id,source:'verified_ticket_image_receipt'};
}

export function isSimpleAcknowledgement(message){
  return !message.kind&&!message.image&&!message.image_url&&!message.origin&&!message.purchase_context&&
    /^(?:ok|okay|好|好的|好嘞|嗯|嗯嗯|收到|明白了|了解|谢谢|谢谢啦|谢啦)[\s。！!，,~～]*$/i.test(String(message.text||'').trim());
}

export function isPaidOrderAcknowledgement(store,scope,order,state,message){
  if(!order||!isSimpleAcknowledgement(message))return false;
  const open=(state.offers||[]).filter(offer=>offer.task_id===state.task_id&&offer.requirement_version===state.requirement_version&&
    offer.status==='delivered'&&Date.parse(offer.expires_at)>Date.now());
  if(!open.length)return true;
  const evidence=store.db.prepare('SELECT body FROM channel_payment_evidence WHERE scope=? AND order_id=? AND id=?')
    .get(scope,order.order_id,order.payment_evidence_id??'');
  const paidOffer=evidence&&JSON.parse(evidence.body).frozen_offer?.offer_id;
  return !!paidOffer&&open.every(offer=>offer.offer_id===paidOffer);
}

function noticeKey(sourceId){return 'pdd-wanda-ticket-sent:'+sourceId;}

export function pddWandaNoticeAllowed(store,scope,body){
  if(body.identity?.platform!=='pinduoduo'||scopeKey(body.identity)!==scope||
    !body.issuance_order_id||!body.source_command_id||store.session(scope)?.human)return false;
  const proof=ticketEvidence(store,scope,{issuance_order_id:body.issuance_order_id},{requireDelivery:true});
  if(!proof||proof.source_body?.pdd_issuance_notice_v1!==true||proof.source_command_id!==body.source_command_id||
    proof.platform_order_id!==body.order_id||proof.amount_cents!==body.expected_amount_cents)return false;
  const row=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,body.order_id);
  const facts=row&&JSON.parse(row.body);
  return !!facts&&sameOrderIdentity(body.identity,facts.identity)&&!facts.after_sale_pending&&verifiedTicketPayment(facts,body.expected_amount_cents);
}

export function queuePddWandaNotice(store,row,body){
  if(row.type!=='image'||body.notice_kind!=='issuance'||body.pdd_issuance_notice_v1!==true)return;
  const notice={identity:body.identity,notice_kind:'pdd_wanda_ticket_sent',source_command_id:row.id,
    order_id:body.order_id,issuance_order_id:body.issuance_order_id,expected_amount_cents:body.expected_amount_cents,
    text:PDD_TICKET_SENT_TEXT};
  if(pddWandaNoticeAllowed(store,row.scope,notice))store.enqueue(row.scope,row.event_id,'text',notice,noticeKey(row.id));
}

export function authorizePddWandaNotice(store,row,body){
  return row.type==='text'&&row.id===noticeKey(body.source_command_id)&&body.text===PDD_TICKET_SENT_TEXT&&
    Date.now()-row.created<=300000&&pddWandaNoticeAllowed(store,row.scope,body);
}


export const SELLER_CLOSING_TEXT='收到。';
export const SELLER_CLOSING_DELIVERED_TEXT='好的，祝您观影愉快～';
export const PDD_RECEIPT_REMINDER_TEXT='不客气，祝您观影愉快！取票后记得在订单页点一下确认收货。';
export const sellerClosingKey=eventId=>'seller-closing:'+eventId;
const readJson=value=>{try{return JSON.parse(value);}catch{return null;}};
function closingMessage(message){
 return isSimpleAcknowledgement(message)&&!message.order_id&&!message.platform_message_type
  &&(!message.direction||message.direction==='inbound')&&(!message.sender||message.sender==='buyer');
}
function currentOffers(state){return (state.offers||[]).filter(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&['draft','queued','delivered'].includes(o.status));}
function currentOrder(store,scope,identity,state,message){
 const active=activeConversationOrderId(state,identity,message),rows=[...(state.related_orders||[]),state.bound_order].filter(f=>verifiedOrder(identity,f)&&(!active||f.order_id===active));
 const byId=new Map();for(const f of rows)if(!byId.has(f.order_id)||Date.parse(f.observed_at)>Date.parse(byId.get(f.order_id).observed_at))byId.set(f.order_id,f);
 if(byId.size!==1)return null;
 let order=[...byId.values()][0];
 const saved=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,order.order_id),facts=readJson(saved?.body);
 if(facts){if(!verifiedOrder(identity,facts))return null;if(Date.parse(facts.observed_at)>=Date.parse(order.observed_at))order=facts;}
 return order.paid===true&&order.unpaid!==true&&[2,3,4].includes(order.status)&&!order.after_sale_pending&&!afterSaleHeld(store,scope,order.order_id)?order:null;
}
function latestBuyerTime(state,message,received){
 const h=state.conversation_observation;
 const rows=Array.isArray(h?.messages)?h.messages:[],latest=rows.filter(m=>m.direction==='inbound').at(-1);
 if(latest&&Date.parse(latest.sent_at)>received+2000)return null;
 if(latest&&(latest.type!=='text'||latest.sender!=='buyer'||latest.text!==message.text))return null;
 const at=Date.parse(latest?.sent_at);
 const cutoff=Number.isFinite(at)&&at<=received+2000?at:received;
 if(rows.some(m=>m.direction==='outbound'&&m.sender==='human_or_other'&&Date.parse(m.sent_at)>=cutoff))return null;
 return cutoff;
}
// This is conversation evidence only: a delivered pickup explanation does not
// prove issuance, authorize a contract, or turn an unpaid offer into consent.
function deliveredPickupExplanation(store,scope,identity,state,order,message,received){
 const buyerAt=latestBuyerTime(state,message,received);if(buyerAt===null)return null;
 const offers=currentOffers(state);
 if(offers.some(o=>o.status!=='delivered'||!Number.isFinite(Date.parse(o.delivered_at))||!o.options?.length||o.options.some(p=>p.total_price_cents!==order.amount_cents)))return null;
 const after=Math.max(Date.parse(order.paid_at)||0,...offers.map(o=>Date.parse(o.delivered_at)));
 const rows=store.db.prepare("SELECT * FROM commands WHERE scope=? AND type='text' AND status='succeeded' AND receipt IS NOT NULL ORDER BY created DESC").all(scope);
 for(const row of rows){
  const body=readJson(row.body),receipt=readJson(row.receipt),sent=Date.parse(receipt?.observed_at);
  if(!body||!sameOrderIdentity(body.identity,identity)||body.task_id!==state.task_id||body.notice_kind||body.offer_id||body.seat_reference||body.source_command_id||body.order_id&&body.order_id!==order.order_id
   ||receipt?.status!=='succeeded'||typeof receipt.message_id!=='string'||!receipt.message_id||!Number.isFinite(sent)||sent<after||sent>buyerAt||buyerAt-sent>300000)continue;
  if(!/(?:二维码|取票码|取票).*(?:开场|自助|扫码|票面|影院)/s.test(body.text||'')||/[?？]|下单|付款|改价|确认购买|\d+(?:\.\d+)?\s*元/.test(body.text||''))continue;
  const newer=store.db.prepare('SELECT type,body FROM commands WHERE scope=? AND rowid>(SELECT rowid FROM commands WHERE id=?) AND created<=?').all(scope,row.id,received);
  if(newer.some(c=>{const b=readJson(c.body);return ['reprice','goods_card'].includes(c.type)||b?.offer_id||b?.seat_reference;}))return null;
  const source=store.db.prepare('SELECT rowid FROM events WHERE id=? AND scope=?').get(row.event_id,scope);if(!source)continue;
  const intervening=store.db.prepare('SELECT body FROM events WHERE scope=? AND rowid>? AND created<=?').all(scope,source.rowid,received);
  if(intervening.some(e=>{const m=readJson(e.body)?.message;return !m||!closingMessage(m);} ))return null;
  return row.id;
 }
 return null;
}
export function sellerClosingCandidate(store,scope,identity,state,message,received=Date.now(),authorizingId=null){
 if(!state||!closingMessage(message)||scopeKey(identity)!==scope||store.session(scope)?.human||newInquiryApproved(state)||state.inquiry_context?.awaiting_order||state.after_sale_context)return null;
 const order=currentOrder(store,scope,identity,state,message);if(!order||latestBuyerTime(state,message,received)===null)return null;
 const uncertain=store.db.prepare("SELECT id,event_id,body,status FROM commands WHERE scope=? AND type IN ('text','image') AND status IN ('running','unknown')").all(scope).some(row=>{
  if(row.id===authorizingId&&row.status==='running')return false;
  const b=readJson(row.body);return row.event_id===scope+':'+message.id||b?.task_id===state.task_id||!b?.task_id&&b?.order_id===order.order_id;
 });
 if(uncertain)return null;
 const open=currentOffers(state),delivered=pddDeliveredTicket(store,scope,order);
 if(open.some(o=>['draft','queued'].includes(o.status)&&o.bound_order_id!==order.order_id))return null;
 const noNewOffer=!open.length||open.every(o=>o.bound_order_id===order.order_id);
 if(identity.platform==='pinduoduo'&&identity.shop_id==='383244981'&&order.status===3&&/^(?:谢谢(?:啦)?|谢啦)[\s。！!，,~～]*$/u.test(String(message.text||'').trim())){
  const paid=order.payment_evidence_id&&store.db.prepare('SELECT body FROM channel_payment_evidence WHERE id=? AND scope=? AND order_id=?').get(order.payment_evidence_id,scope,order.order_id);
  const offerId=paid&&readJson(paid.body)?.frozen_offer?.offer_id;
  if(noNewOffer||offerId&&open.every(o=>o.status==='delivered'&&o.offer_id===offerId)){
   const already=store.db.prepare(`SELECT 1 FROM commands WHERE scope=? AND type='text' AND status IN ('pending','running','unknown','succeeded')
    AND id!=coalesce(?,'') AND json_extract(body,'$.order_id')=? AND json_extract(body,'$.closing_basis')='pdd_receipt_reminder' LIMIT 1`).get(scope,authorizingId,order.order_id);
   return {order_id:order.order_id,text:PDD_RECEIPT_REMINDER_TEXT,basis:'pdd_receipt_reminder',already_reminded:!!already};
  }
 }
 if(noNewOffer&&([3,4].includes(order.status)||delivered))return {order_id:order.order_id,text:SELLER_CLOSING_DELIVERED_TEXT,basis:delivered?'ticket_image_ack':'official_fulfilled'};
 if(identity.platform==='pinduoduo'){
  // Preserve the original narrow paid-ack classification, including its
  // explicit paid-offer evidence requirement when a current offer exists.
  if(isPaidOrderAcknowledgement(store,scope,order,state,message))return {order_id:order.order_id,text:SELLER_CLOSING_TEXT,basis:'paid_order_ack'};
 }
 const explanation=deliveredPickupExplanation(store,scope,identity,state,order,message,received);
 if(explanation)return {order_id:order.order_id,text:SELLER_CLOSING_TEXT,basis:'delivered_pickup_explanation',explanation_command_id:explanation};
 return null;
}
export function authorizeSellerClosing(store,row,body,sourceMessage){
 if(row.type!=='text'||body.notice_kind||body.reply_kind!=='seller_closing'||row.id!==sellerClosingKey(row.event_id)||body.source_message_id!==sourceMessage?.id)return false;
 const session=store.session(row.scope),state=session?.state;
 if(!state||session.human||body.task_id!==state.task_id||body.requirement_version!==state.requirement_version)return false;
 const source=store.db.prepare('SELECT created FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
 if(!source||Date.now()-source.created>600000)return false;
 const result=sellerClosingCandidate(store,row.scope,body.identity,state,sourceMessage,source.created,row.id);
 return !!result&&!result.already_reminded&&result.order_id===body.order_id&&result.text===body.text&&result.basis===body.closing_basis&&(result.explanation_command_id||null)===(body.explanation_command_id||null);
}
