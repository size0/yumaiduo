import {ensureTerminalOrders,recordTerminal} from './terminal-orders.mjs';
import {createHash} from 'node:crypto';
import {trialIdentity,checkIdentity,scopeKey} from './store.mjs';
import {xianyuShopAllowed} from './xianyu-shops.mjs';
export function ensureOrderEvents(store){store.db.exec(`CREATE TABLE IF NOT EXISTS platform_order_events(id TEXT PRIMARY KEY,digest TEXT NOT NULL,scope TEXT NOT NULL,event_type TEXT NOT NULL,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS order_after_sale(scope TEXT NOT NULL,order_id TEXT NOT NULL,refund_order_id TEXT NOT NULL,event_id TEXT NOT NULL,active INTEGER NOT NULL,PRIMARY KEY(scope,order_id));
CREATE TABLE IF NOT EXISTS fulfillment_holds(scope TEXT NOT NULL,order_id TEXT NOT NULL,reason TEXT NOT NULL,event_id TEXT NOT NULL,active INTEGER NOT NULL,PRIMARY KEY(scope,order_id));
CREATE INDEX IF NOT EXISTS commands_owner_order_id ON commands(json_extract(body,'$.order_id')) WHERE type IN ('reprice','payment_contract');
CREATE INDEX IF NOT EXISTS sessions_bound_order_id ON sessions(json_extract(state,'$.bound_order.order_id'));`);}
// A buyer interception blocks fulfillment without inventing a platform refund.
export function afterSaleHeld(store,scope,orderId){return !!store.db.prepare('SELECT 1 FROM order_after_sale WHERE scope=? AND order_id=? AND active=1').get(scope,orderId)
  ||!!store.db.prepare('SELECT 1 FROM fulfillment_holds WHERE scope=? AND order_id=? AND active=1').get(scope,orderId);}
export function createOrderOwnership({store,readOrder,onObserved}){
  ensureOrderEvents(store);ensureTerminalOrders(store);
  function owner(body){
    if(!xianyuShopAllowed({platform:'xianyu',tenant_id:body.tenant_id,shop_id:body.shop_id})||typeof body.order_id!=='string'||!/^\d{1,64}$/.test(body.order_id))throw Error('ORDER_SCOPE_REQUIRED');
    const rows=store.db.prepare("SELECT c.body FROM commands c LEFT JOIN order_links l ON l.operation_id=c.id AND l.scope=c.scope WHERE c.type IN ('reprice','payment_contract') AND json_extract(c.body,'$.order_id')=? ORDER BY (l.operation_id IS NOT NULL) DESC,c.rowid DESC").all(body.order_id);
    for(const row of rows){const i=JSON.parse(row.body).identity;if(xianyuShopAllowed(i)&&i.tenant_id===body.tenant_id&&i.shop_id===body.shop_id){checkIdentity(i);return i;}}
    const matches=store.db.prepare("SELECT identity,state FROM sessions WHERE json_extract(state,'$.bound_order.order_id')=?").all(body.order_id).filter(r=>{
      const i=JSON.parse(r.identity),f=JSON.parse(r.state).bound_order;
      return xianyuShopAllowed(i)&&i.tenant_id===body.tenant_id&&i.shop_id===body.shop_id&&f.buyer_verified===true
        &&['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>f.identity?.[k]===i[k]);
    });
    if(matches.length===1)return JSON.parse(matches[0].identity);
    return null;
  }
  async function observe(body){
    const identity=owner(body);if(!identity)return {owned:false};
    const allowed=['order.shipped','order.finished','order.closed','order.refund.applied','order.refund.agreed','order.refund.closed','order.refund.finished','order.refund.refused','order.refund.exchanged'];
    if(typeof body.event_id!=='string'||!body.event_id||body.event_id.length>200||!allowed.includes(body.event_type))throw Error('ORDER_EVENT_INVALID');
    const refund=body.event_type.startsWith('order.refund.');
    if(refund&&(typeof body.refund_order_id!=='string'||!/^\d{1,64}$/.test(body.refund_order_id)))throw Error('REFUND_REFERENCE_REQUIRED');
    const scope=scopeKey(identity),id=scope+':'+body.event_id,digest=createHash('sha256').update(JSON.stringify([body.event_type,body.order_id,body.refund_order_id||null])).digest('hex'),old=store.db.prepare('SELECT digest FROM platform_order_events WHERE id=?').get(id);
    if(old&&old.digest!==digest)throw Error('ORDER_EVENT_ID_CONFLICT');
    store.db.exec('BEGIN IMMEDIATE');try{
      store.db.prepare('INSERT OR IGNORE INTO platform_order_events VALUES(?,?,?,?,?)').run(id,digest,scope,body.event_type,Date.now());
      // A refund event pauses fulfilment. Closed/refused events do not assert
      // the supplier is safe to resume; that requires a separate verified path.
      if(refund&&!old)store.db.prepare('INSERT INTO order_after_sale VALUES(?,?,?,?,1) ON CONFLICT(scope,order_id) DO UPDATE SET refund_order_id=excluded.refund_order_id,event_id=excluded.event_id,active=1').run(scope,body.order_id,body.refund_order_id,id);
      store.db.exec('COMMIT');
    }catch(e){store.db.exec('ROLLBACK');throw e;}
    if(body.event_type==='order.closed')recordTerminal(store,identity,body.order_id,{event_id:id,source:'signed_order_event'});
    // Capture the opt-in once at original observation, never on webhook replay.
    // The callback only queues an intent; the independent worker performs reads
    // and a final permission check before any supplier write.
    if(!old&&onObserved)await onObserved(identity,id,body);
    // Refreshes only this frozen platform order. Failure returns an error so
    // webhook delivery can retry its read, never a supplier/platform write.
    await readOrder(identity,body.order_id);
    if(!old)store.trace(scope,id,{type:'platform_order_event',event_type:body.event_type,order_id:body.order_id,after_sale_hold:refund});
    return {owned:true,accepted:true,duplicate:!!old};
  }
  return {owner,observe};
}
