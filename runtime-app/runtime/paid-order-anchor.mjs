import {scopeKey} from './store.mjs';
import {frozenOffer} from './ledger.mjs';
import {sameSeats} from './offer-image.mjs';
import {verifiedOrder,freshOrder} from './order-context.mjs';
import {afterSaleHeld} from './order-ownership.mjs';

// A paid contract records a verified manual/independent payment association.
// It is never dispatched, never claims that this Agent changed a price.
export function paidOffer(state,identity,facts,now=Date.now()){
 if(identity.platform!=='xianyu'||facts.amount_cents<=0||Date.parse(facts.paid_at)>Date.parse(facts.observed_at)||Date.parse(facts.paid_at)>now+2000||!verifiedOrder(identity,facts)||!freshOrder(facts,now)||facts.status!==2||facts.paid!==true||facts.unpaid||facts.after_sale_pending||!Number.isFinite(Date.parse(facts.paid_at)))return null;
 const history=state.conversation_observation;
 if(history?.status!=='verified'||history.task_id!==state.task_id)return null;
 const cards=history.messages.filter(m=>m.type==='other'&&m.direction==='inbound'&&m.order_id===facts.order_id&&m.text==='我已拍下，待付款'&&Date.parse(m.sent_at)<=Date.parse(facts.paid_at));
 if(state.bound_order&&state.bound_order.order_id!==facts.order_id)return null;
 const card=cards.length?cards.at(-1):null,offers=(state.offers||[]).filter(o=>o.status==='delivered'&&o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&!o.reference_only&&!o.alternative_for?.length&&(!o.bound_order_id||o.bound_order_id===facts.order_id)&&Date.parse(o.delivered_at)<Date.parse(card.sent_at)&&o.options?.length===1&&o.options[0].quantity===state.request.quantity&&sameSeats(o.options[0].names,state.request.selected_seats)&&o.options[0].seat_ids?.length===state.request.quantity&&new Set(o.options[0].seat_ids).size===state.request.quantity);
 const terms=o=>JSON.stringify([o.provider,String(o.showtime_id),String(o.show?.cinema_id),o.options[0].quantity,o.options[0].total_price_cents,[...o.options[0].seat_ids].sort()]);
 if(!offers.length||new Set(offers.map(terms)).size!==1)return null;
 const offer=offers.at(-1);if(offer.options[0].total_price_cents!==facts.amount_cents)return null;if(!Number.isFinite(offer.show?.start_time_ms)||offer.show.start_time_ms<=now||!offer.options[0].quote?.supplier_contract_reference)return null;
 return {offer,option:offer.options[0],card};
}
export function bindPaidOffer(store,identity,facts,selection,eventId){
 const scope=scopeKey(identity),state=store.session(scope)?.state;
 const valid=paidOffer(state,identity,facts);
 if(store.session(scope)?.human||afterSaleHeld(store,scope,facts.order_id)||!valid)throw Error('PAID_CONTRACT_NOT_CONFIRMABLE');
 const id='paid-contract:'+scope+':'+facts.order_id,old=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,facts.order_id);
 if(old){if(old.operation_id!==id)throw Error('PAID_CONTRACT_EXISTING_OWNER');return id;}
 if(store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='reprice' AND json_extract(body,'$.order_id')=? AND status IN ('pending','running','unknown')").get(scope,facts.order_id))throw Error('PAID_CONTRACT_REPRICE_UNRESOLVED');
 if(store.db.prepare('SELECT 1 FROM lp_fulfillments WHERE scope=? AND platform_order_id=?').get(scope,facts.order_id))throw Error('PAID_CONTRACT_EXISTING_PURCHASE');
 const {offer,option,card}=valid;
 const body={identity,order_id:facts.order_id,provider:offer.provider,target_amount_cents:facts.amount_cents,offer_id:offer.offer_id,frozen_offer:frozenOffer(offer),option:option.label,seat_ids:option.seat_ids,source_card_message_id:card.message_id,payment_evidence:facts,association_kind:'verified_platform_payment'};
 const receipt={status:'succeeded',kind:'verified_platform_payment',price_change_executed:false,order_id:facts.order_id,amount_cents:facts.amount_cents,paid_at:facts.paid_at,observed_at:facts.observed_at};
 store.db.exec('BEGIN IMMEDIATE');try{
  store.db.prepare("INSERT INTO commands VALUES(?,?,?,?,?,'succeeded',?,?)").run(id,scope,eventId,'payment_contract',JSON.stringify(body),JSON.stringify(receipt),Date.now());
  store.db.prepare('INSERT INTO order_links VALUES(?,?,?)').run(scope,facts.order_id,id);store.dirty(scope);store.db.exec('COMMIT');
 }catch(e){store.db.exec('ROLLBACK');throw e;}
 return id;
}
