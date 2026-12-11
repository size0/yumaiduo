import {checkIdentity} from './store.mjs';
import {verifiedOrder,freshOrder,sameOrderIdentity} from './order-context.mjs';
import {frozenOffer} from './ledger.mjs';
// Operator reconciliation for a completed external/manual transaction only.
// This attribution is deliberately not a reprice/payment/issuance operation.
export function reconcileCompletedOrder(store,{identity,facts,offer_id,option,source_message_id,expected_state,existing_supplier}){
 const scope=checkIdentity(identity),row=store.db.prepare('SELECT identity,state,human FROM sessions WHERE scope=?').get(scope);
 if(!row||row.state!==expected_state||!sameOrderIdentity(JSON.parse(row.identity),identity))throw Error('RECONCILIATION_STATE_CHANGED');
 if(!verifiedOrder(identity,facts)||!freshOrder(facts)||![3,4].includes(facts.status)||!Number.isFinite(Date.parse(facts.paid_at))||facts.after_sale_pending)throw Error('COMPLETED_ORDER_REQUIRED');
 const event=store.db.prepare('SELECT body FROM events WHERE scope=? AND id=?').get(scope,scope+':'+source_message_id),inbound=event&&JSON.parse(event.body);
 if(!sameOrderIdentity(inbound?.identity,identity)||inbound?.message?.order_id!==facts.order_id)throw Error('RECONCILIATION_ORDER_SOURCE_MISSING');
 const state=JSON.parse(row.state),saved=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(scope,offer_id),offer=saved&&JSON.parse(saved.body),selected=offer?.options?.find(o=>o.label===option);
 if(!offer||offer.status!=='delivered'||offer.task_id!==state.task_id||offer.requirement_version!==state.requirement_version||!selected||selected.total_price_cents!==facts.amount_cents||!Number.isFinite(Date.parse(offer.delivered_at))||Date.parse(offer.delivered_at)>=Date.parse(facts.paid_at)||JSON.stringify([...selected.names].sort())!==JSON.stringify([...state.request.selected_seats].sort())||selected.quantity!==state.request.quantity)throw Error('COMPLETED_QUOTE_UNVERIFIED');
 const receipts=store.db.prepare("SELECT type,body,receipt,status FROM commands WHERE scope=? AND json_extract(body,'$.offer_id')=?").all(scope,offer_id);
 if(!receipts.some(r=>r.type==='text'&&r.status==='succeeded'&&JSON.parse(r.receipt||'{}').message_id)||receipts.some(r=>['text','image'].includes(r.type)&&r.status!=='succeeded'))throw Error('QUOTE_DELIVERY_UNVERIFIED');
 if(existing_supplier){
  const s=existing_supplier;
  if(s.source!=='operator_existing_ticket'||!/^LP[A-Za-z0-9]+$/.test(s.order_no||'')||!s.out_order_no||!['TICKETED','SETTLED'].includes(s.status)||String(s.show_id)!==String(offer.showtime_id)||Date.parse(s.start_time)!==offer.show.start_time_ms||s.seat_count!==selected.quantity||JSON.stringify([...s.seats||[]].sort())!==JSON.stringify([...selected.names].sort())||!Number.isFinite(Date.parse(s.observed_at))||Date.now()-Date.parse(s.observed_at)>30000||Date.parse(s.observed_at)>Date.now()+2000)throw Error('COMPLETED_SUPPLIER_UNVERIFIED');
 }
 const body={kind:'operator_completed_order_quote',identity,order_id:facts.order_id,offer_id,option,frozen_offer:frozenOffer(offer),platform_status:facts.status,source_message_id,fulfillment_authorized:false,...(existing_supplier?{existing_supplier}:{})};
 store.db.exec('BEGIN IMMEDIATE');try{
  if(store.db.prepare('SELECT state FROM sessions WHERE scope=?').get(scope).state!==expected_state||store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('running','pending','payment_waiting')").get(scope))throw Error('RECONCILIATION_STATE_CHANGED');
  if(store.db.prepare('SELECT 1 FROM order_links WHERE scope=? AND order_id=?').get(scope,facts.order_id)||store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='reprice' AND json_extract(body,'$.order_id')=?").get(scope,facts.order_id))throw Error('EXISTING_TRANSACTION_BINDING');
  for(const table of ['issuance_bindings','lp_fulfillments']){
   if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
   const field=table==='issuance_bindings'?"json_extract(contract,'$.platform_order_id')":'platform_order_id';
   if(store.db.prepare('SELECT 1 FROM '+table+' WHERE scope=? AND '+field+'=?').get(scope,facts.order_id))throw Error('EXISTING_TRANSACTION_BINDING');
  }
  store.db.exec('CREATE TABLE IF NOT EXISTS completed_order_quotes(scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,order_id));');
  if(existing_supplier){
   for(const [table,column] of [['lp_fulfillments','supplier_order_no'],['manual_supplier_bindings','supplier_order_id']]){
    if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)&&store.db.prepare('SELECT 1 FROM '+table+' WHERE '+column+'=? AND (scope!=? OR platform_order_id!=?)').get(existing_supplier.order_no,scope,facts.order_id))throw Error('COMPLETED_SUPPLIER_ALREADY_OWNED');
   }
  }
  if(existing_supplier&&store.db.prepare("SELECT 1 FROM completed_order_quotes WHERE json_extract(body,'$.existing_supplier.order_no')=? AND (scope!=? OR order_id!=?)").get(existing_supplier.order_no,scope,facts.order_id))throw Error('COMPLETED_SUPPLIER_ALREADY_OWNED');
  const old=store.db.prepare('SELECT body FROM completed_order_quotes WHERE scope=? AND order_id=?').get(scope,facts.order_id);
  if(old&&old.body!==JSON.stringify(body))throw Error('COMPLETED_QUOTE_CONFLICT');
  store.db.prepare('INSERT OR IGNORE INTO completed_order_quotes VALUES(?,?,?)').run(scope,facts.order_id,JSON.stringify(body));
  store.observeOrder(scope,facts,{save:false});
  state.after_sale_context={...(state.after_sale_context||{}),task_id:state.task_id,order_id:facts.order_id,offer_id,transactions_authorized:false,source:'operator_completed_order_quote'};
  store.save(scope,state);store.trace(scope,scope+':'+source_message_id,{type:'completed_order_quote_reconciled',order_id:facts.order_id,offer_id,platform_status:facts.status,transactions_authorized:false});
  store.db.exec('COMMIT');return {order_id:facts.order_id,platform_status:facts.status,fulfillment_authorized:false};
 }catch(error){store.db.exec('ROLLBACK');throw error;}
}
