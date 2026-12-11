import {afterSaleActive,observedOrder,verifiedOrder,sameOrderIdentity,freshOrder,newInquiryApproved} from './order-context.mjs';
import {offerExpired} from './offer-validity.mjs';
// An absent local quote/order row is not evidence that the buyer never paid.
// This changes only conversational claims; it never authorizes a refund/write.
export function guardMissingOrderClaim(reply,state,identity,message){
 if(typeof reply!=='string')return reply;
 const refund=/退票|退款|退改|能退|退一下|售后|不想看|不去了/;
 const history=state.conversation_observation?.status==='verified'?state.conversation_observation.messages?.slice(-8)||[]:[];
 const context=refund.test(message.text||'')||history.some(m=>m.direction==='inbound'&&refund.test(m.text||''));
 if(!context||newInquiryApproved(state)&&!refund.test(message.text||''))return reply;
 const noOrder=/(?:没有|还没(?:有)?|尚未|未)(?:下单|可退(?:款)?(?:的)?订单|订单)|不存在(?:退票|退款)/.test(reply);
 const noPayment=/(?:没有|未|没)(?:有)?付(?:过)?款|(?:没有|没)(?:有)?产生(?:任何)?费用|(?:不用|无需|不需要)退(?:款|票)?|不会有(?:任何)?损失/.test(reply);
 if(!noOrder&&!noPayment)return reply;
 const found=observedOrder(state),facts=verifiedOrder(identity,found)&&sameOrderIdentity(identity,found.identity)?found:null;
 if(!noOrder&&facts?.status===1&&freshOrder(facts)&&facts.unpaid===true&&facts.paid!==true&&!facts.paid_at&&!/费用|损失|不用退|无需退|不需要退/.test(reply))return reply;
 if(facts?.status===5)return '这笔订单已有退款记录，请核对平台售后详情。';
 if(facts?.status===6)return '这笔订单已关闭，退款情况需要核对平台售后详情。';
 if(facts&&[3,4].includes(facts.status))return '这笔订单显示已发货，退改需要结合实际出票及售后记录核对，请以店家核实结果为准。';
 if(facts?.paid===true)return '这笔订单已有付款记录，退改需要先核对实际出票及售后状态。';
 return '退改需要先核对这笔订单的付款、出票及售后记录，不能仅凭当前聊天记录判断。';
}
export function guardPendingPriceClaim(reply,state,identity){
  if(identity.platform!=='pinduoduo'||typeof reply!=='string')return reply;
  const offer=state.offers?.findLast(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&['draft','queued','delivered'].includes(o.status));
  const quote=state.quote??(offer?.options?.length===1?offer.options[0].quote:null);
  if(quote?.availability_pending!==true)return reply;
  const guaranteedInventory=/(?:保证|肯定).{0,10}(?:有票|能买|可售)|已核实.{0,10}(?:可售|可选)/;
  if(!guaranteedInventory.test(reply))return reply;
  return '按同类型座位核价，仍按您选的原座位处理，能否出票以实际下单结果为准。';
}
export function calendarReply(reply,state,message){
 const date=state.verified_show?.date||state.request?.date;
 if(typeof reply!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date||''))return reply;
 const [year,month,day]=date.split('-').map(Number),d=new Date(Date.UTC(year,month-1,day));
 if(d.getUTCFullYear()!==year||d.getUTCMonth()!==month-1||d.getUTCDate()!==day)return reply;
 const weekday='日一二三四五六'[d.getUTCDay()],pattern=new RegExp('('+month+'月'+day+'日.{0,8}(?:星期|周))([日天一二三四五六])','g');
 let changed=false;const text=reply.replace(pattern,(all,prefix,old)=>{changed||=old!==weekday;return prefix+weekday;});
 return changed&&/(?:星期|周)[日天一二三四五六]/.test(message.text||'')?text+'您是要'+month+'月'+day+'日，还是您说的周末场次？':text;
}
export function configuredCheckoutReply(reply,identity,config,state,message){
 if(!['xianyu','taobao'].includes(identity.platform)||config.permissions?.auto_reprice!==false)return reply;
 if(/改价结果还没核实/.test(reply))return '这笔订单需要店家核实改价，先不要付款。';
 return String(reply).replace(/(?:我这边|我|这边)(?:帮您|帮你)?(?:改好价|改价|修改价格)/g,'店家核实改价');
}
export function duplicatePlainReply(store,scope,body,now=Date.now(),buyerText='',current={}){
 if(body.offer_id||body.seat_reference||body.notice_kind||body.failure_kind||!body.task_id||typeof body.text!=='string')return false;
 // The buyer may legitimately ask for the same sentence again.
 if(/(?:再说|再发|重发|再讲|重复|没看到|看不到|没收到|再说一遍|再发一遍)/u.test(String(buyerText||'')))return false;
 const key=s=>s.normalize('NFKC').replace(/\s+/g,'');
 // A buyer reply widens the window; queue-side callers keep the tight one.
 const window=/[\p{L}\p{N}]/u.test(String(buyerText||''))?180000:5000;
 const rows=store.db.prepare("SELECT body,created,event_id FROM commands WHERE scope=? AND type='text' AND status IN ('pending','running','succeeded') AND created>=? ORDER BY created DESC LIMIT 12").all(scope,now-window);
 return rows.some(row=>{
  // A reply to a new buyer message is not a duplicate of the previous turn.
  // Only the same event (or a queue row created after it) stays suppressed.
  if(current?.eventId&&row.event_id!==current.eventId&&row.created<=current.created)return false;
  const b=JSON.parse(row.body);return b.task_id===body.task_id&&b.requirement_version===body.requirement_version&&!b.offer_id&&!b.notice_kind&&!b.failure_kind&&key(b.text||'')===key(body.text);
 });
}

export function duplicateFormalQuote(store,scope,offer,text,buyerText,now=Date.now()){
 if(/再说|再发|重发|再讲|重复|没看到|看不到|没收到/u.test(buyerText||'')||!text||!offer.options?.length)return false;
 const normalize=s=>s.normalize('NFKC').replace(/\s+/gu,'');
 const terms=q=>JSON.stringify([q.provider,q.showtime_id,String(q.show?.cinema_id||''),q.show?.film_name,
   q.options.map(o=>[o.label,[...(o.seat_ids||[])].sort(),o.quantity,o.total_price_cents])]);
 const rows=store.db.prepare(`SELECT c.body, o.body offer_body FROM commands c JOIN offer_archive o ON o.scope=c.scope
  AND o.offer_id=json_extract(c.body,'$.offer_id') WHERE c.scope=? AND c.type='text' AND c.status='succeeded' AND
  length(json_extract(c.receipt,'$.message_id'))>0 AND json_extract(o.body,'$.status')='delivered' AND c.created>=?
  ORDER BY c.created DESC LIMIT 16`).all(scope,now-180000);
 return rows.some(row=>{
  const body=JSON.parse(row.body),old=JSON.parse(row.offer_body);
  return old.task_id===offer.task_id&&old.requirement_version===offer.requirement_version&&
   !offerExpired(old,now)&&terms(old)===terms(offer)&&normalize(body.text||'')===normalize(text);
 });
}

// Expose an unambiguous delivered choice to the Agent; this is not payment authority.
export function deliveredOptionIntent(state,message,now=Date.now()){
 if(message.image||message.image_url||message.order_id||afterSaleActive(state))return null;
 const match=/^([A-Z])[。.!！\s]*$/i.exec(String(message.text||'').trim());
 if(!match)return null;
 const label=match[1].toUpperCase(),offer=state.offers?.findLast(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.status==='delivered'&&Date.parse(o.expires_at)>now);
 if(!offer||offer.source_message_id===message.id||!Number.isFinite(message.received_at)||message.received_at<=Date.parse(offer.delivered_at)||state.seat_reference?.prior_offer_ids?.includes(offer.offer_id))return null;
 const options=offer.options?.filter(o=>o.label===label);
 return options?.length===1?{offer_id:offer.offer_id,option:label,selected_seats:options[0].names,quantity:options[0].quantity,total_price_cents:options[0].total_price_cents,next_tool:'select_map_option',transactions_authorized:false}:null;
}
