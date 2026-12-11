// Chat observations constrain replies; they never change supplier or order state.
import {newInquiryApproved,observedOrder,sameOrderIdentity,verifiedOrder} from './order-context.mjs';
import {pendingTicketClaim} from './conversation-observation.mjs';
const externalSource={pinduoduo:'pdd_official_partial',taobao:'taobao_official_partial'};
const handoffClaim=text=>/已(?:经)?(?:为您|帮您|给您)?(?:转(?:接)?|呼叫|联系)(?:了)?人工(?:客服)?|已(?:经)?(?:为您|帮您)?(?:安排|接通)人工/.test(text);
function explicitFailure(text){
 return typeof text==='string'&&!/如果|假如|万一|一旦|若|等(?:下|会|到)|可能|也许|不一定|没有失败|没失败|不是.{0,8}失败|失败(?:的话|后|就)|(?:你|您|买家|客户|他|她)说|比如|例如|[“”"「」？?]/.test(text)
  &&/出票失败(?:了)?(?:[，。！!\s]|$)|未能出票(?:[，。！!\s]|$)/.test(text);
}
export function humanOrderFailure(state,identity,message={},deliveries=[],now=Date.now()){
 const history=state.conversation_observation,context=state.order_context,order=observedOrder(state);
 if(!externalSource[identity?.platform]||history?.source!==externalSource[identity.platform]||history.status!=='verified'||history.task_id!==state.task_id||newInquiryApproved(state)
  ||context?.kind!=='verified_order_observation'||!sameOrderIdentity(context.identity,identity)||!verifiedOrder(identity,order)||context.order_id!==order.order_id
  ||message.order_id&&message.order_id!==order.order_id||history.order_id&&history.order_id!==order.order_id||[3,4].includes(order.status))return null;
 const captured=Date.parse(history.captured_at),received=message.received_at??now;
 if(!Number.isFinite(captured)||captured>now+2000||now-captured>120000||!Number.isSafeInteger(received)||received>now+2000)return null;
 const multipleOrders=new Set((state.related_orders||[]).filter(o=>verifiedOrder(identity,o)).map(o=>o.order_id)).size>1;
 const failure=(history.messages||[]).filter(m=>m.sender==='human_or_other'&&m.direction==='outbound'&&m.type==='text'&&typeof m.message_id==='string'&&m.message_id
  &&(!m.order_id||m.order_id===order.order_id)&&(!multipleOrders||m.order_id===order.order_id)&&explicitFailure(m.text)&&Number.isFinite(Date.parse(m.sent_at))&&Date.parse(m.sent_at)<=received
  &&Date.parse(m.sent_at)>=context.source?.received_at).sort((a,b)=>Date.parse(a.sent_at)-Date.parse(b.sent_at)).at(-1);
 if(!failure)return null;
 if(deliveries.some(d=>d.source==='verified_ticket_image_receipt'&&d.status==='CONFIRMED'&&sameOrderIdentity(d.identity,identity)&&d.order_id===order.order_id&&d.command_id&&d.message_id
  &&Number.isFinite(Date.parse(d.confirmed_at))&&Date.parse(d.confirmed_at)>Date.parse(failure.sent_at)&&Date.parse(d.confirmed_at)<=now))return null;
 return {kind:'human_reported_ticket_failure',task_id:state.task_id,order_id:order.order_id,message_id:failure.message_id,sent_at:failure.sent_at,source:history.source,transactions_authorized:false};
}
export function guardFollowupReply(text,{state,identity,message={},handoff,deliveries=[],now=Date.now()}){
 if(typeof text!=='string')return text;
 if(handoffClaim(text)&&!(handoff?.applied===true&&handoff.message_id===message.id&&sameOrderIdentity(handoff.identity,identity)))return '需要店家人工核查，请稍等店家处理。';
 const failure=humanOrderFailure(state,identity,message,deliveries,now);
 if(failure&&(pendingTicketClaim(text)||/(?:还在|仍在).{0,8}出票|(?:^|[，。\n])出票中|(?:请|麻烦|再|重新|需要).{0,18}(?:截图|选座图|影院.{0,8}影片)/.test(text)))return '店家刚才说明这次出票失败，后续处理和退款进度请以店家核实及平台订单状态为准。';
 return text;
}
