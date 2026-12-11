import {sameOrderIdentity,verifiedOrder} from './order-context.mjs';

// Operator-audited history is display evidence only. It never enters order_links,
// request state, executable offers, procurement, delivery or financial commands.
export function historicalAttribution(store,scope,order,identity){
 const facts=order.facts;
 if(order.operation||order.offer||order.option||order.attribution||order.payment_evidence_id||order.resolution||order.interception||order.issuance||order.procurement||!verifiedOrder(identity,facts)||![3,4].includes(facts.status)||facts.paid!==true||facts.unpaid===true||facts.after_sale_pending||!facts.paid_at)return null;
 if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='order_after_sale'").get()&&store.db.prepare('SELECT 1 FROM order_after_sale WHERE scope=? AND order_id=? AND active=1').get(scope,order.order_id))return null;
 if(store.db.prepare('SELECT 1 FROM order_links WHERE scope=? AND order_id=?').get(scope,order.order_id))return null;
 if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historical_order_attributions'").get())return null;
 const saved=store.db.prepare('SELECT body FROM historical_order_attributions WHERE scope=? AND order_id=?').get(scope,order.order_id);
 if(!saved)return null;
 const body=JSON.parse(saved.body),proof=body.proof;
 if(body.kind!=='operator_historical_receipt'||body.fulfillment_authorized!==false||!sameOrderIdentity(identity,body.identity)||body.order_id!==facts.order_id||body.actual_paid_cents!==facts.amount_cents||!['wanda','liangpiao'].includes(body.provider)||!Number.isSafeInteger(body.quantity)||body.quantity<1||body.quantity>20||!Array.isArray(body.seats)||body.seats.length!==body.quantity||new Set(body.seats).size!==body.quantity||body.seats.some(s=>typeof s!=='string'||!s)||!body.show?.cinema_name||!body.show.film_name||!Number.isSafeInteger(body.show.start_time_ms)||proof?.operator_verified!==true||!proof.order_message_id||!proof.ticket_message_id||!/^\d{1,64}$/.test(proof.source_chat_id||'')||!['image_sha256','history_sha256'].every(k=>/^[a-f0-9]{64}$/.test(proof[k]||'')))return null;
 for(const [table,field] of [['issuance_bindings',"json_extract(contract,'$.platform_order_id')"],['lp_fulfillments','platform_order_id'],['manual_supplier_bindings','platform_order_id']]){
  if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)&&store.db.prepare('SELECT 1 FROM '+table+' WHERE scope=? AND '+field+'=?').get(scope,order.order_id))return null;
 }
 return body;
}
