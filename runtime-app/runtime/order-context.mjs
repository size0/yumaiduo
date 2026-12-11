const keys=['platform','tenant_id','shop_id','buyer_id','chat_id'];
export function orderObservationSignature(state){
 let o=observedOrder(state),c=state.order_context;
 if(detachedPreviousObservation(state,c?.identity,o,c?.source)){o=null;c=null;}
 const l=state.order_lookup,n=state.order_notice,q=state.inquiry_context;
 return JSON.stringify([c?[c.order_id,c.source?.message_id,c.source?.received_at]:null,o?[o.order_id,o.status,o.amount_cents,o.paid,o.unpaid,o.after_sale_pending===true,o.payment_policy_verified,o.verified_quote_amount_cents]:null,l?[l.order_id,l.source?.message_id,l.source?.received_at]:null,n?[n.order_id,n.notice_id,n.occurred_at,n.read_state]:null,q?[q.task_id,q.explicit_new,q.awaiting_order,q.paid_order_id,q.order_review_required]:null]);
}
export const sameOrderIdentity=(a,b)=>keys.every(k=>typeof a?.[k]==='string'&&a[k]===b?.[k]);
export function verifiedOrder(identity,facts){
 const pattern=identity?.platform==='pinduoduo'?/^\d{6}-\d{15}$/:/^\d{1,64}$/;
 return facts?.buyer_verified===true&&sameOrderIdentity(identity,facts.identity)&&pattern.test(facts.order_id||'')&&Number.isInteger(facts.status)&&Number.isSafeInteger(facts.amount_cents)&&facts.amount_cents>=0&&Number.isFinite(Date.parse(facts.observed_at));
}
export function freshOrder(facts,now=Date.now()){const age=now-Date.parse(facts?.observed_at);return Number.isFinite(age)&&age>=-2000&&age<=30000;}
function detachedPreviousObservation(state,identity,facts,source){
 const q=state.inquiry_context;
 const paidAt=Date.parse(facts?.paid_at);
 const detachedTerminal=[5,6].includes(facts?.status)&&q?.previous_terminal_status===facts.status;
 if(!newInquiryApproved(state)||q.awaiting_order!==true||typeof q.source_message_id!=='string'||!q.source_message_id||!Number.isSafeInteger(q.source_received_at)||q.source_received_at<=0||
   !verifiedOrder(identity,facts)||facts.order_id!==q.previous_order_id||![2,3,4].includes(facts.status)&&!detachedTerminal||!detachedTerminal&&facts.after_sale_pending===true||(!Number.isFinite(paidAt)&&!(detachedTerminal&&facts.status===6))||Number.isFinite(paidAt)&&paidAt>=q.source_received_at||
   state.bound_order||state.confirmation?.bound_order_id||(state.operations||[]).some(o=>['pending','running','unknown'].includes(o.status))||
   !source?.message_id||!Number.isSafeInteger(source.received_at)||source.received_at<=0||source.received_at>=q.source_received_at)return false;
 if(source.kind==='platform_order_message')return true;
 return source.kind==='channel_payment_evidence'&&identity.platform==='pinduoduo'&&facts.payment_evidence_id===source.message_id&&
   Number.isSafeInteger(facts.verified_quote_amount_cents)&&paidAt===source.received_at;
}
export function observedOrder(state){
 const c=state.order_context;
 if(state.order_lookup&&(!c||state.order_lookup.source.received_at>=c.source.received_at)&&state.order_lookup.order_id!==c?.order_id)return null;
 if(c?.kind!=='verified_order_observation'){
  const bound=state.bound_order,link=state.delivery_order_context;
  return link&&bound&&link.task_id===state.task_id&&link.order_id===bound.order_id&&verifiedOrder(bound.identity,bound)?bound:null;
 }
 const rows=[...(state.related_orders||[]),state.bound_order].filter(f=>verifiedOrder(c.identity,f)&&f.order_id===c.order_id);
 return rows.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0]||null;
}
export function mergeOrderObservation(state,identity,facts){
 if(!verifiedOrder(identity,facts))throw Error('ORDER_CONTEXT_IDENTITY_UNVERIFIED');
 const old=(state.related_orders||[]).find(o=>o.order_id===facts.order_id);
 if(old&&Date.parse(old.observed_at)>Date.parse(facts.observed_at))return;
 state.related_orders=[...(state.related_orders||[]).filter(o=>o.order_id!==facts.order_id),structuredClone(facts)];
 if(state.inquiry_context?.task_id===state.task_id&&state.order_context?.order_id===facts.order_id&&state.inquiry_context.previous_order_id!==facts.order_id&&[2,3,4].includes(facts.status))state.inquiry_context.paid_order_id=facts.order_id;
}
// Only a real inbound platform order reference (or audited reconciliation) may
// move the observation pointer. Tool reads alone never select another order.
export function selectOrderObservation(state,identity,facts,source){
 const binding=source?.kind==='verified_unpaid_binding'&&newInquiryApproved(state)&&state.inquiry_context.awaiting_order&&state.inquiry_context.previous_order_id!==facts.order_id&&state.bound_order?.order_id===facts.order_id&&facts.unpaid===true&&facts.status===1;
 const channel=source?.kind==='channel_payment_evidence'&&identity.platform==='pinduoduo'&&facts.payment_evidence_id===source.message_id&&Number.isSafeInteger(facts.verified_quote_amount_cents);
 if(!source||!(['platform_order_message','operator_reconciliation'].includes(source.kind)||binding||channel)||!source.message_id||!Number.isSafeInteger(source.received_at)||!freshOrder(facts))throw Error('ORDER_CONTEXT_SOURCE_REQUIRED');
 mergeOrderObservation(state,identity,facts);
 // Keep historical facts, but an older order reference cannot select the order
 // of an explicitly separate inquiry. Fresh order cards and terminal facts remain guarded.
 if(detachedPreviousObservation(state,identity,facts,source))return false;
 const old=state.order_context;
 if(old&&sameOrderIdentity(old.identity,identity)&&source.received_at<old.source.received_at)return false;
 const prior=old?state.related_orders.filter(f=>verifiedOrder(old.identity,f)&&f.order_id===old.order_id).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0]:null;
 if(old&&old.order_id!==facts.order_id&&[2,3,4].includes(prior?.status)&&[5,6].includes(facts.status)){
  if(state.order_lookup?.order_id===facts.order_id)delete state.order_lookup;
  return false;
 }
 if(old&&sameOrderIdentity(old.identity,identity)&&source.received_at===old.source.received_at&&old.order_id!==facts.order_id)throw Error('ORDER_CONTEXT_SOURCE_CONFLICT');
 state.order_context={kind:'verified_order_observation',identity:structuredClone(identity),order_id:facts.order_id,source:structuredClone(source),selected_at:new Date().toISOString(),transactions_authorized:false};
 if(state.inquiry_context?.task_id===state.task_id&&[2,3,4].includes(facts.status)&&state.inquiry_context.previous_order_id!==facts.order_id)state.inquiry_context.paid_order_id=facts.order_id;
 if(state.order_lookup?.order_id===facts.order_id&&state.order_lookup.source.received_at<=source.received_at)delete state.order_lookup;
 return true;
}
export function rememberOrderLookupFailure(state,identity,orderId,source,diagnostic){
 const historical=[...(state.related_orders||[]),state.bound_order].filter(f=>verifiedOrder(identity,f)&&f.order_id===orderId).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
 if(detachedPreviousObservation(state,identity,historical,source))return false;
 const old=state.order_context;
 if(old&&sameOrderIdentity(old.identity,identity)&&source.received_at<old.source.received_at)return;
 state.order_lookup={identity:structuredClone(identity),order_id:orderId,source:structuredClone(source),status:'unavailable',diagnostic,transactions_authorized:false};
}
export function activeConversationOrderId(state,identity,message){
 if(message.order_id)return message.order_id;
 if(newInquiryApproved(state)&&state.inquiry_context.awaiting_order)return null;
 if(sameOrderIdentity(state.order_lookup?.identity,identity)&&(!state.order_context||state.order_lookup.source.received_at>=state.order_context.source.received_at))return state.order_lookup.order_id;
 if(sameOrderIdentity(state.order_context?.identity,identity))return state.order_context.order_id;
 if(sameOrderIdentity(state.order_notice?.identity,identity))return state.order_notice.order_id;
 const bound=state.bound_order;
 return verifiedOrder(identity,bound)?bound.order_id:null;
}
export function afterSaleOrder(state){
 const order=observedOrder(state);
 return order&&([2,3,4].includes(order.status)||order.after_sale_pending===true)?order:null;
}
export function newInquiryApproved(state){return state.inquiry_context?.task_id===state.task_id&&state.inquiry_context?.explicit_new===true&&!state.inquiry_context.paid_order_id&&!state.inquiry_context.order_review_required;}
export function afterSaleActive(state){return (!!afterSaleOrder(state)||!!state.order_lookup||state.order_notice?.kind==='native_order_review')&&!newInquiryApproved(state);}
export function currentBoundOrder(state){
 if(newInquiryApproved(state)&&state.inquiry_context.awaiting_order)return null;
 if(state.order_lookup&&state.order_lookup.order_id!==state.bound_order?.order_id&&(!state.order_context||state.order_lookup.source.received_at>=state.order_context.source.received_at))return null;
 if(state.order_context&&state.order_context.order_id!==state.bound_order?.order_id)return null;
 return state.bound_order;
}
