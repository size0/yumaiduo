// Official chat history supplies conversation context, never transaction authority.
import {observedOrder,newInquiryApproved,currentBoundOrder} from './order-context.mjs';
import {PDD_TICKET_SENT_TEXT} from './pdd-delivery-notice.mjs';
export function partialConversation(value,identity,now=Date.now()){
 if(value===undefined)return undefined;
 const source=identity.platform==='taobao'?'taobao_official_partial':'pdd_official_partial';
 if(!['pinduoduo','taobao'].includes(identity.platform)||value?.source!==source||value.complete!==false||!Array.isArray(value.rows)||value.rows.length>50)throw Error('PARTIAL_HISTORY_INVALID');
 const seen=new Set();let budget=12000;
 const rows=value.rows.map(r=>{
  if(!r||![1,2].includes(r.messageType)||typeof r.content!=='string'||r.content.length>2000||typeof r.messageId!=='string'||!r.messageId||r.messageId.length>200||/[\s\x00-\x1f\x7f]/.test(r.messageId)||seen.has(r.messageId)||r.sentAtMs<now-86400000)throw Error('PARTIAL_HISTORY_INVALID');
  seen.add(r.messageId);budget-=r.content.length;if(budget<0)throw Error('PARTIAL_HISTORY_TOO_LARGE');
  return Object.fromEntries(['accountUnb','chatId','peerUnb','direction','messageId','sentAtMs','messageType','content'].map(k=>[k,r[k]]));
 });
 observeConversation(rows,{identity,taskId:'validate',since:now-86400000,now});
 return {source,complete:false,rows};
}
export function observeConversation(rows,{identity,taskId,since,now=Date.now(),ownIds=[],limit=50,orderId=null}){
 if(!Array.isArray(rows)||rows.length>100||!Number.isFinite(since))throw Error('HISTORY_INVALID');
 if(rows.some(r=>!r||r.accountUnb!==identity.shop_id||r.chatId!==identity.chat_id||r.peerUnb!==identity.buyer_id
  ||!['inbound','outbound'].includes(r.direction)||typeof r.messageId!=='string'||!r.messageId
  ||!Number.isSafeInteger(r.sentAtMs)||r.sentAtMs<0||r.sentAtMs>now+5000))throw Error('HISTORY_SCOPE_UNVERIFIED');
 const own=new Set(ownIds),seen=new Set();let remaining=12000,imageBudget=6;
 const messages=rows.filter(r=>!r.recalledAt&&!r.messageId.startsWith('local-')&&r.sentAtMs>=since&&r.sentAtMs<=now
  &&(!orderId||!r.orderId||r.orderId===orderId)).sort((a,b)=>b.sentAtMs-a.sentAtMs)
  .filter(r=>{if(seen.has(r.messageId))return false;seen.add(r.messageId);return true;})
  .slice(0,Number.isInteger(limit)?Math.max(5,Math.min(100,limit)):50).map(r=>{
   const images=r.messageType===2?(Array.isArray(r.imageUrls)?r.imageUrls:[r.content]).filter(url=>{
    try{if(typeof url!=='string'||url.length>2048)return false;const u=new URL(url);return u.protocol==='https:'&&(identity.platform==='pinduoduo'?(/^(?:[a-z0-9-]+\.)*pddpic\.com$/.test(u.hostname)||u.hostname==='chat-img.pddugc.com'):u.hostname==='img.alicdn.com')&&!u.port&&!u.username&&!u.password;}catch{return false;}
   }).slice(0,Math.min(3,imageBudget)):[];
   imageBudget-=images.length;
   const text=(r.messageType===2?'[已发送图片；内容尚未识别]':String(r.content||'')).slice(0,Math.max(0,Math.min(2000,remaining)));
   remaining-=text.length;
   return {message_id:r.messageId,sent_at:new Date(r.sentAtMs).toISOString(),direction:r.direction,
    sender:r.direction==='inbound'?'buyer':own.has(r.messageId)?'agent':'human_or_other',
    type:r.messageType===2?'image':r.messageType===1?'text':'other',text,images,order_id:r.orderId||null,
    // Preserve the platform's own outbound provenance when the collector exposes
    // it. Only source==='operator' may establish manual terms; without the field
    // the manual-terms proof falls back to structural operator evidence.
    ...(typeof r.source==='string'&&r.source?{source:r.source}:typeof r.sendSource==='string'&&r.sendSource?{source:r.sendSource}:{})};
  }).reverse();
 // Coverage describes truncation, not deliberate exclusion. Recalled rows,
 // local echoes, out-of-window rows and other orders are excluded by design and
 // must not make the selection window look incomplete.
 const eligible=rows.filter(r=>!r.recalledAt&&!r.messageId.startsWith('local-')&&r.sentAtMs>=since&&r.sentAtMs<=now
  &&(!orderId||!r.orderId||r.orderId===orderId));
 const eligibleIds=new Set(eligible.map(r=>r.messageId));
 const selectionCoverageComplete=rows.length<100&&eligibleIds.size===messages.length&&messages.every(m=>{
  const raw=rows.find(r=>r.messageId===m.message_id);return raw&&(![1].includes(raw.messageType)||String(raw.content||'')===m.text);
 });
 return {status:'verified',task_id:taskId,order_id:orderId,captured_at:new Date(now).toISOString(),complete:rows.length<100,selection_coverage_complete:selectionCoverageComplete,
  order_associations:{complete:rows.length<100,order_ids:[...new Set(rows.map(r=>r.orderId).filter(Boolean))]},
  messages,transactions_authorized:false};
}
export function conversationView(state){
 const r=state.conversation_observation;
 return r?.task_id===state.task_id?{...r,messages:r.messages.filter(m=>m.type!=='other'||!!m.order_id)}:null;
}
export function deliveryContext(state,message=state.current_message||{}){
 if(newInquiryApproved(state)||message.image||message.image_url||message.has_image)return null;
 const observed=observedOrder(state),o=observed||currentBoundOrder(state),history=conversationView(state),link=state.delivery_order_context;
 if(!o?.buyer_verified||!o.order_id||!observed&&(link?.task_id!==state.task_id||link.order_id!==o.order_id)
  ||(message.order_id&&message.order_id!==o.order_id))return null;
 const ticketImageVerified=o.identity?.platform==='pinduoduo'&&!o.after_sale_pending&&
   state.ticket_delivery_observation?.order_id===o.order_id&&state.ticket_delivery_observation.source==='verified_ticket_image_receipt';
 return {order_id:o.order_id,platform_status_code:o.status,platform_status_text:o.status_text,
  shipped:[3,4].includes(o.status),paid_at_recorded:Number.isFinite(Date.parse(o.paid_at)),
  observed_at:o.observed_at,manual_image_observed:history?.status==='verified'&&history.order_id===o.order_id&&history.messages.some(m=>m.sender==='human_or_other'&&m.type==='image'),
  ticket_image_content_verified:ticketImageVerified,manual_ticket_facts:state.manual_ticket_context?.status==='verified'&&state.manual_ticket_context.task_id===state.task_id&&state.manual_ticket_context.order_id===o.order_id?state.manual_ticket_context.facts:null,
  note:ticketImageVerified?'系统已核实本单取票二维码发送成功。可以指引买家查看上方票图。平台发货另看订单状态。':
    '平台已发货与票码内容已核实是两回事；人工图片只证明已发送图片。paid字段表示是否处于待发货支付阶段，不能把已发货订单解读为未付款。'};
}
export function isShippingNotice(message){return !message.image_url&&!message.image&&String(message.text||'').trim()==='你已发货';}
export function pendingTicketClaim(text){
 if(typeof text==='string'&&/出票(?:成功)?(?:以|之)?后[^，,。！？\n]{0,30}(?:取票(?:信息|码)|票(?:图|码))[^，,。！？\n]{0,20}(?:发|给|通知)|出票(?:成功)?(?:以|之)?后[^，,。！？\n]{0,20}(?:发|给|通知)[^，,。！？\n]{0,20}(?:取票(?:信息|码)|票(?:图|码))/u.test(text))return true;
 return typeof text==='string'&&(/(?:继续|正在|随后|马上|稍后|接下来|尽快|安排|等待)[^。！？\n]{0,35}(?:出票|取票码)|出票成功[^。！？\n]{0,25}(?:发|通知)|出票[^。！？\n]{0,15}(?:跟进|处理中|等待)|(?:取票码|票码)[^。！？\n]{0,15}(?:稍后|随后|再发|后发|等待|稍等|发给|发您)|(?:已经|已)出票/.test(text));
}
// A seller image that answers the buyer's own ticket question is a ticket image
// even when it was sent from the shop's other client, not by this runtime.
function operatorTicketImage(state,now=Date.now()){
 const observation=state?.conversation_observation;
 if(observation?.status!=='verified'||observation.task_id!==state.task_id||!Array.isArray(observation.messages))return null;
 const ticket=/(?:出票|票图|票码|取票|电子票|二维码|票面)/u;
 const images=observation.messages.filter(m=>m.sender==='human_or_other'&&m.type==='image'&&Number.isFinite(Date.parse(m.sent_at)));
 const last=images.at(-1);
 if(!last||now-Date.parse(last.sent_at)>900000)return null;
 const asked=observation.messages.some(m=>m.direction==='inbound'&&ticket.test(String(m.text||''))
  &&Date.parse(m.sent_at)<=Date.parse(last.sent_at)&&Date.parse(last.sent_at)-Date.parse(m.sent_at)<=180000);
 return asked?last:null;
}
// After a confirmed purchase, a shop-side image is normally the ticket code.
// It must stop the model from claiming "还没出票" even when the buyer's
// current question is about refund/change rather than the ticket itself.
function operatorTicketAfterPurchase(state,now=Date.now()){
 const observation=state?.conversation_observation;
 if(observation?.status!=='verified'||observation.task_id!==state.task_id||!Array.isArray(observation.messages))return null;
 const confirmed=Date.parse(state?.confirmed_purchase?.at||state?.confirmation?.at);
 const paidAt=Math.max(...(state?.related_orders||[]).map(o=>Date.parse(o?.paid_at)).filter(Number.isFinite));
 const since=Math.max(Number.isFinite(confirmed)?confirmed:0,Number.isFinite(paidAt)?paidAt:0);
 if(!since)return null;
 return observation.messages.filter(m=>m.sender==='human_or_other'&&m.type==='image'&&Number.isFinite(Date.parse(m.sent_at))
  &&Date.parse(m.sent_at)>=since&&now-Date.parse(m.sent_at)<=900000).at(-1)||null;
}
export const OPERATOR_TICKET_SENT_TEXT='票图店家已经发您，请看上方图片；如果取票有问题请直接告诉我。';
export function postDeliveryReply(text,state,message={}){
 const context=deliveryContext(state,message);
 const question=String(message.text||'');
 const visibility=/^(?:我(?:的)?|您(?:的)?|你(?:的)?)?(?:自己(?:的)?)?(?:在)?万达(?:小程序|APP)(?:里|上|内)?(?:(?:会不会|能不能|可不可以|能|可以|会|有|有没有|是否|能否)?(?:显示|看到|看见|查到|同步)(?:这笔|这个|我的|代买)?(?:订单|记录|电影票)?)(?:吗|呢|不|么|嘛)?[。？！!?]*$/iu.test(question.replace(/\s+/g,''));
 if(context?.shipped&&visibility)return '代买订单不一定显示在您自己的万达小程序或APP里，取票请以店家实际发送的信息为准。';
 if(context?.ticket_image_content_verified&&(pendingTicketClaim(text)||/(?:未|没)(?:有)?出票/.test(text||'')))return PDD_TICKET_SENT_TEXT;
 // Never promise to send a ticket the shop already sent from another client.
 const operatorTicket=operatorTicketImage(state)||operatorTicketAfterPurchase(state);
 if(operatorTicket&&/(?:出票|票图|票码|取票码|电子票|二维码)/u.test(question))return OPERATOR_TICKET_SENT_TEXT;
 if(operatorTicket&&pendingTicketClaim(text)&&/(?:出票后|出票成功后就|稍后|随后|马上)[^。！？\n]{0,20}(?:票图|取票码|票码)/u.test(text))return OPERATOR_TICKET_SENT_TEXT;
 // Never contradict a ticket image the shop already sent. This also covers a
 // refund/change question where the buyer does not repeat a ticket keyword.
 if(operatorTicket&&/(?:未|没)(?:有)?出票|还没出票/u.test(String(text||'')))
  return '票图店家已经发您，请看上方图片；出票后一般不支持退改，具体以影院规则为准，取票有问题请直接告诉我。';
 if(context?.shipped&&context.manual_image_observed&&/几排|哪排|座位|座号|几号座/.test(message.text||'')){
  const proof=state.manual_ticket_context,latest=conversationView(state)?.messages.filter(m=>m.sender==='human_or_other'&&m.type==='image').at(-1);
  if(proof?.status==='verified'&&proof.task_id===state.task_id&&proof.order_id===context.order_id&&proof.image_message_id===latest?.message_id&&proof.facts?.seats?.length)return proof.facts.seats.join('、')+'，请以已发票图为准。';
  return '请以上方票图上的座位为准，我这边还没核实具体座号。';
 }
 if(!context?.shipped||!pendingTicketClaim(text))return text;
 // 买家问退改签时直接回答实际政策，不用取票说明代替答复。
 const afterSaleQuestion=/(?:退票|退款|退单|退掉|能退|可以退|能不能退|退改|改签|改期|改场次|换场次|换一场|换影院|换场)|(?:场次|时间|日期)[^。！？\n]{0,6}(?:改|换|退)/u.test(String(message.text||''));
 if(afterSaleQuestion)return '出票后不支持退票、改签或更换场次；如遇出票错误等特殊情况，我帮您转店家核实处理。';
 if(/谢谢|小红花|真不错/.test(message.text||''))return '谢谢您，祝您观影愉快。';
 if(!Number.isFinite(Date.parse(context.observed_at))||Date.now()-Date.parse(context.observed_at)>120000)return '我先帮您核实当前订单和取票信息，有具体问题也可以直接告诉我。';
 return context.manual_image_observed?'这笔订单已发货，您可以先查看上方店家发送的信息。如有取票或使用问题，请告诉我具体情况。':'这笔订单已发货。如需核实取票信息，请告诉我具体问题。';
}
