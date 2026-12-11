import {scopeKey} from './store.mjs';
import {activeConversationOrderId,verifiedOrder} from './order-context.mjs';
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
const same=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>a?.[k]===b?.[k]);
const binding=i=>JSON.stringify([i.platform,i.tenant_id,i.shop_id,i.buyer_id,i.chat_id]);
const card=m=>m?.type==='other'&&m.direction==='outbound'&&m.sender==='human_or_other'&&m.text==='我已修改价格，等待你付款'&&typeof m.message_id==='string'&&!m.message_id.startsWith('local-')&&/^\d{1,64}$/.test(m.order_id||'');
function context(state,identity,row,now){
 if(!state||identity?.platform!=='xianyu'||!card(row)||activeConversationOrderId(state,identity,{})!==row.order_id)return null;
 const h=state.conversation_observation,at=Date.parse(row.sent_at),captured=Date.parse(h?.captured_at);
 if(h?.status!=='verified'||h.task_id!==state.task_id||h.source||!Number.isFinite(captured)||captured>now+2000||now-captured>30000||!Number.isFinite(at)||at>now+2000)return null;
 const facts=[...(state.related_orders||[]),state.bound_order].filter(f=>f?.order_id===row.order_id&&verifiedOrder(identity,f)).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
 const age=now-Date.parse(facts?.observed_at);
 if(!facts||!same(facts.identity,identity)||![1,2,3,4].includes(facts.status)||facts.after_sale_pending||!Number.isFinite(age)||age< -2000||age>30000)return null;
 const c=state.confirmation,offer=state.offers?.find(o=>o.offer_id===c?.offer_id&&o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.status==='delivered');
 const option=offer?.options?.find(p=>p.label===c.option);
 if(!offer||!option||c.purchase_confirmed!==true||c.bound_order_id!==row.order_id||!Number.isSafeInteger(option.total_price_cents)||option.total_price_cents<=0||option.total_price_cents!==facts.amount_cents)return null;
 return {facts,offer,option,confirmation:c,at};
}
export function ownRepriceStateNotice(state,identity,row,now=Date.now()){
 const x=context(state,identity,row,now),p=row?.verified_own_reprice_state;
 return !!x&&p?.kind==='verified_own_reprice_state'&&p.scope===binding(identity)&&p.message_id===row.message_id&&p.order_id===row.order_id&&p.task_id===state.task_id&&p.requirement_version===state.requirement_version&&p.offer_id===x.offer.offer_id&&p.amount_cents===x.facts.amount_cents&&p.at===x.at;
}
export function annotateOwnRepriceState(store,scope,identity,state,now=Date.now()){
 const result={changed:false,marked:0,cleared:[]};if(!state||identity?.platform!=='xianyu'||scopeKey(identity)!==scope)return result;
 const h=state.conversation_observation;if(h?.status!=='verified'||h.task_id!==state.task_id||h.source||!Array.isArray(h.messages))return result;
 for(const row of h.messages){
  const previous=JSON.stringify(row.verified_own_reprice_state);delete row.verified_own_reprice_state;
  const x=context(state,identity,row,now);if(!x){if(previous!==undefined)result.changed=true;continue;}
  const matches=store.db.prepare("SELECT id,body,receipt,created FROM commands WHERE scope=? AND type='reprice' AND status='succeeded' AND json_extract(body,'$.order_id')=?").all(scope,row.order_id).filter(command=>{
   const b=parse(command.body),r=parse(command.receipt),created=Date.parse(x.facts.created_at);
   if(!b||!r||!same(b.identity,identity)||b.task_id!==state.task_id||b.requirement_version!==state.requirement_version||b.offer_id!==x.offer.offer_id||b.option!==x.option.label||b.confirmation_message_id!==x.confirmation.message_id||b.target_amount_cents!==x.facts.amount_cents||JSON.stringify(b.seat_ids)!==JSON.stringify(x.option.seat_ids)||r.status!=='succeeded'||r.order_id!==row.order_id||r.amount_cents!==b.target_amount_cents||!Number.isFinite(created)||created>command.created||x.at<command.created||x.at-command.created>30000)return false;
   return h.messages.filter(m=>card(m)&&m.order_id===row.order_id&&Date.parse(m.sent_at)>=command.created&&Date.parse(m.sent_at)<=command.created+30000).length===1;
  });
  if(matches.length!==1){if(previous!==undefined)result.changed=true;continue;}
  row.verified_own_reprice_state={kind:'verified_own_reprice_state',scope:binding(identity),message_id:row.message_id,order_id:row.order_id,task_id:state.task_id,requirement_version:state.requirement_version,offer_id:x.offer.offer_id,operation_id:matches[0].id,amount_cents:x.facts.amount_cents,at:x.at};
  if(JSON.stringify(row.verified_own_reprice_state)!==previous)result.changed=true;
  result.marked++;
  for(const key of ['manual_terms_boundary','manual_reply_cutoff']){const old=state[key];if(old?.task_id===state.task_id&&old.scope===binding(identity)&&old.message_id===row.message_id&&old.transactions_authorized===false){delete state[key];result.cleared.push(key);result.changed=true;}}
 }
 return result;
}
