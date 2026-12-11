// This store was enabled explicitly for new orders only. No old job is enrolled on read.
import {scopeKey} from './store.mjs';
import {verifiedOrder} from './order-context.mjs';
import {createHash} from 'node:crypto';
export const freshOnlyShop=i=>i?.platform==='xianyu'&&i.tenant_id==='107'&&i.shop_id==='3341827408';
const hash=v=>createHash('sha256').update(v).digest('hex');
export function ensureFreshFulfillment(store){store.db.exec(`CREATE TABLE IF NOT EXISTS fulfillment_activation(shop TEXT PRIMARY KEY,epoch INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS fresh_fulfillment_orders(scope TEXT NOT NULL,order_id TEXT NOT NULL,operation_id TEXT NOT NULL,operation_hash TEXT NOT NULL,epoch INTEGER NOT NULL,created_at TEXT NOT NULL,paid_at TEXT NOT NULL,PRIMARY KEY(scope,order_id));`);}
const key=i=>JSON.stringify([i.platform,i.tenant_id,i.shop_id]);
export function activateFreshFulfillment(store,i,epoch=Date.now()){if(!freshOnlyShop(i))return;ensureFreshFulfillment(store);store.db.prepare('INSERT INTO fulfillment_activation VALUES(?,?) ON CONFLICT(shop) DO UPDATE SET epoch=excluded.epoch').run(key(i),epoch);return epoch;}
function epochFor(store,i){if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='fulfillment_activation'").get())return null;return store.db.prepare('SELECT epoch FROM fulfillment_activation WHERE shop=?').get(key(i))?.epoch;}
function held(store,scope,id){
 if(store.session(scope)?.human)return true;
 for(const [t,extra] of [['order_after_sale',' AND active=1'],['fulfillment_holds',' AND active=1'],['terminal_order_events','']])if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(t)&&store.db.prepare('SELECT 1 FROM '+t+' WHERE scope=? AND order_id=?'+extra).get(scope,id))return true;
 return false;
}
function factsFor(store,i,id){const row=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scopeKey(i),id);return row?JSON.parse(row.body):null;}
export function freshFulfillmentAllowed(store,i,id,operationId){
 if(!freshOnlyShop(i))return true;
 const epoch=epochFor(store,i),scope=scopeKey(i);if(!epoch||held(store,scope,id))return false;
 const e=store.db.prepare('SELECT * FROM fresh_fulfillment_orders WHERE scope=? AND order_id=?').get(scope,id),f=factsFor(store,i,id);
 if(!e||e.epoch!==epoch||operationId&&e.operation_id!==operationId||!verifiedOrder(i,f)||!f.paid||f.after_sale_pending||![2,3,4].includes(f.status)||f.created_at!==e.created_at||f.paid_at!==e.paid_at)return false;
 const op=store.db.prepare("SELECT body,receipt,created FROM commands WHERE id=? AND scope=? AND type IN ('reprice','payment_contract') AND status='succeeded'").get(e.operation_id,scope);
 return !!op&&op.created>=epoch&&hash(op.body+'\n'+op.receipt)===e.operation_hash;
}
export function enrollFreshFulfillment(store,i,id,operationId){
 if(!freshOnlyShop(i))return true;
 ensureFreshFulfillment(store);const scope=scopeKey(i),epoch=epochFor(store,i),f=factsFor(store,i,id),now=Date.now();
 if(!epoch||held(store,scope,id))return false;
 if(store.db.prepare('SELECT 1 FROM fresh_fulfillment_orders WHERE scope=? AND order_id=?').get(scope,id))return freshFulfillmentAllowed(store,i,id,operationId);
 const op=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type IN ('reprice','payment_contract') AND status='succeeded'").get(operationId,scope);
 if(!op||op.created<epoch||!verifiedOrder(i,f)||f.status!==2||!f.paid||f.unpaid||f.after_sale_pending)return false;
 const created=Date.parse(f.created_at),paid=Date.parse(f.paid_at),at=Date.parse(f.observed_at);
 if(!(created>=epoch&&paid>=created&&paid<=now+2000&&at>=paid&&at<=now+2000&&now-at<=30000))return false;
 const b=JSON.parse(op.body),ack=JSON.parse(op.receipt||'{}');
 if(!b.identity||scopeKey(b.identity)!==scope||b.order_id!==id||b.target_amount_cents!==f.amount_cents||ack.status!=='succeeded'||ack.order_id!==id||ack.amount_cents!==f.amount_cents)return false;
 // Existing supplier/binding history is never retroactively enrolled.
 for(const [t,column] of [['lp_fulfillments','platform_order_id'],['manual_supplier_bindings','platform_order_id']])if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(t)&&store.db.prepare('SELECT 1 FROM '+t+' WHERE scope=? AND '+column+'=?').get(scope,id))return false;
 if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='issuance_bindings'").get()&&store.db.prepare("SELECT 1 FROM issuance_bindings WHERE scope=? AND json_extract(contract,'$.platform_order_id')=?").get(scope,id))return false;
 store.db.prepare('INSERT INTO fresh_fulfillment_orders VALUES(?,?,?,?,?,?,?)').run(scope,id,operationId,hash(op.body+'\n'+op.receipt),epoch,f.created_at,f.paid_at);return true;
}
