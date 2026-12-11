import {submittedOrderOffer} from './order-card-confirmation.mjs';
import {receptionAllowed} from './operator-policy.mjs';

const sameIdentity=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>a?.[k]===b?.[k]);
const terms=s=>JSON.stringify([s.order_id,s.offer.offer_id,s.offer.task_id,s.offer.requirement_version,s.offer.provider,s.offer.showtime_id,s.option.label,s.option.quantity,s.option.total_price_cents,[...s.option.seat_ids].sort(),s.option.names]);
const fail=code=>{throw Error(code);};
function unpaid(f,identity,id,now){
 const age=now-Date.parse(f?.observed_at);
 return f?.buyer_verified===true&&sameIdentity(f.identity,identity)&&f.order_id===id&&f.status===1&&f.unpaid===true&&f.paid!==true&&!f.paid_at&&!f.after_sale_pending&&Number.isSafeInteger(f.amount_cents)&&f.amount_cents>=0&&Number.isFinite(age)&&age>=-2000&&age<=30000;
}
// A mirror never grants authority. Only an in-process official-read proof plus
// the current typed platform submission card can promote this unpaid binding.
export async function promoteSubmittedBinding({order,current,identity,message,event,store,proofFor,readConfig,enabled,mayBind,now=Date.now}){
 const original=submittedOrderOffer(current,message,identity,now());
 const proof=proofFor(order),id=message.order_id||(original?.buyer_acknowledgement?original.order_id:null);
 if(identity.platform!=='xianyu'||!(message.kind==='submitted_order'&&message.text==='我已拍下，待付款'||original?.buyer_acknowledgement===true)||!id||order.order_id!==id||!proof||!unpaid(proof,identity,id,now())||!unpaid(order,identity,id,now())||order.amount_cents!==proof.amount_cents)fail('ORDER_OBSERVATION_ONLY');
 if(!original||original.order_id!==id||!original.buyer_acknowledgement&&original.card_message_id!==message.id)fail('SUBMITTED_ORDER_PROOF_REQUIRED');
 const originalTerms=terms(original),config=await readConfig();
 if(!enabled()||config.permissions?.auto_reprice!==true||!receptionAllowed(identity,config))fail('REPRICE_DISABLED');
 if(!unpaid(proof,identity,id,now())||!unpaid(order,identity,id,now()))fail('ORDER_BIND_FACTS_EXPIRED');
 store.db.exec('BEGIN IMMEDIATE');
 try{
  const session=store.session(event.scope),latest=store.db.prepare('SELECT id,status,body FROM events WHERE scope=? ORDER BY created DESC,rowid DESC LIMIT 1').get(event.scope);
  const source=latest&&JSON.parse(latest.body);
  if(!session||session.human||!sameIdentity(session.identity,identity)||latest?.id!==event.id||latest.status!=='running'||source.message?.id!==message.id||source.message.text!==message.text||source.message.kind!==message.kind||source.message.order_id!==message.order_id||!sameIdentity(source.identity,identity))fail('SUBMITTED_ORDER_CONTEXT_CHANGED');
  const saved=session.state;
  if(!saved||saved.task_id!==current.task_id||saved.requirement_version!==current.requirement_version||saved.bound_order&&saved.bound_order.order_id!==id||!mayBind(proof))fail('SUBMITTED_ORDER_CONTEXT_CHANGED');
  const selected=submittedOrderOffer(current,message,identity,now()),savedOffer=saved.offers?.find(o=>o.offer_id===original.offer.offer_id);
  const savedOption=savedOffer?.options?.find(o=>o.label===original.option.label);
  if(!selected||terms(selected)!==originalTerms||!savedOffer||!savedOption||savedOffer.status!=='delivered'||savedOffer.task_id!==current.task_id||savedOffer.requirement_version!==current.requirement_version||terms({...original,offer:savedOffer,option:savedOption})!==originalTerms)fail('SUBMITTED_ORDER_TERMS_CHANGED');
  const facts=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(event.scope,id);
  if(facts){const latestFacts=JSON.parse(facts.body);if(!unpaid(latestFacts,identity,id,now()))fail('ORDER_NOT_UNPAID');if(latestFacts.amount_cents!==proof.amount_cents||Date.parse(latestFacts.observed_at)>Date.parse(proof.observed_at))fail('ORDER_FACTS_CHANGED');}
  if(store.db.prepare("SELECT 1 FROM commands c JOIN sessions s ON s.scope=c.scope WHERE c.type IN ('reprice','payment_contract') AND c.status IN ('pending','running','unknown','succeeded') AND json_extract(c.body,'$.order_id')=? AND json_extract(s.identity,'$.platform')=? AND json_extract(s.identity,'$.tenant_id')=? AND json_extract(s.identity,'$.shop_id')=? LIMIT 1").get(id,identity.platform,identity.tenant_id,identity.shop_id))fail('ORDER_OPERATION_EXISTS');
  const promoted={...proof,observation_only:false,transactions_authorized:false,fulfillment_authorized:false,payment_policy_verified:false,observation_source:'official_submitted_order_card'};
  store.observeOrder(event.scope,promoted,{save:false});
  const persisted=JSON.parse(store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(event.scope,id).body);
  if(!unpaid(persisted,identity,id,now())||persisted.amount_cents!==proof.amount_cents||persisted.observation_only!==false||persisted.observation_source!=='official_submitted_order_card')fail('ORDER_FACTS_CHANGED');
  store.trace(event.scope,event.id,{type:'submitted_order_observation_promoted',order_id:id,card_message_id:message.id,offer_id:original.offer.offer_id,observed_at:proof.observed_at,transactions_authorized:false});
  store.db.exec('COMMIT');return persisted;
 }catch(error){store.db.exec('ROLLBACK');throw error;}
}
