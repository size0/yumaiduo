import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
import {verifiedTicketPayment} from './feature-policy.mjs';
import {afterSaleHeld} from './order-ownership.mjs';
const sameIdentity=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>typeof a?.[k]==='string'&&a[k]===b?.[k]);

// The local adapter confirms only after reading this exact paid order back as
// shipped. Preserve that receipt as its own source; do not forge a raw order API
// response, modify payment evidence or perform/retry any platform operation.
export function applyShippingObservation(store,row,result){
 if(row?.type!=='ship'||result?.status!=='succeeded')return false;
 const body=JSON.parse(row.body),i=body.identity;
 if(i?.platform!=='pinduoduo'||scopeKey(i)!==row.scope||result.order_id!==body.order_id||!result.evidence_ref||!Number.isFinite(Date.parse(result.observed_at)))return false;
 const saved=store.db.prepare("SELECT body,status,receipt,event_id FROM commands WHERE id=? AND scope=? AND type='ship'").get(row.id,row.scope);
 if(!saved||saved.status!=='succeeded'||saved.body!==row.body||saved.event_id!==row.event_id||saved.receipt!==JSON.stringify(result))return false;
 const event=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
 if(!event||!sameIdentity(JSON.parse(event.body).identity,i))return false;
 const old=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(row.scope,body.order_id);
 if(!old)return false;const facts=JSON.parse(old.body);
 if(!sameIdentity(facts.identity,i)||facts.status!==2||facts.after_sale_pending===true||!verifiedTicketPayment(facts,body.expected_amount_cents)||Date.parse(facts.observed_at)>Date.parse(result.observed_at))return false;
 const next={...facts,status:3,status_text:'已发货',unpaid:false,observed_at:result.observed_at,
  shipping_observation:{source:'native_shipping_readback_receipt',command_id:row.id,
   receipt_sha256:createHash('sha256').update(saved.receipt).digest('hex'),platform_order_id:body.order_id}};
 store.db.exec('BEGIN IMMEDIATE');try{
  const current=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(row.scope,body.order_id);
  if(current?.body!==old.body||afterSaleHeld(store,row.scope,body.order_id)){store.db.exec('ROLLBACK');return false;}
  store.observeOrder(row.scope,next);
  store.trace(row.scope,row.event_id,{type:'shipping_receipt_observed',order_id:body.order_id,command_id:row.id,normalized_status:3,source:'native_shipping_readback_receipt',transactions_authorized:false});
  store.db.exec('COMMIT');return true;
 }catch(error){store.db.exec('ROLLBACK');throw error;}
}
