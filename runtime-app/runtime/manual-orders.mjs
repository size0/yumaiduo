import {scopeKey} from './store.mjs';
import {pddFacts} from './channel-paid-orders.mjs';
const same=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>typeof a?.[k]==='string'&&a[k]===b?.[k]);
function validate(f,now=Date.now()){
 const i=f?.identity,age=now-Date.parse(f?.observed_at),pattern=i?.platform==='pinduoduo'?/^\d{6}-\d{15}$/:/^\d{1,64}$/;
 if(!i||!['pinduoduo','taobao','xianyu'].includes(i.platform)||['tenant_id','shop_id','buyer_id','chat_id'].some(k=>typeof i[k]!=='string'||!i[k]||i[k].length>220||/[\s\x00-\x1f*]/.test(i[k]))||f.buyer_verified!==true||!pattern.test(f.order_id)||!Number.isSafeInteger(f.amount_cents)||f.amount_cents<0||f.amount_cents>1e9||!Number.isInteger(f.status)||f.status<0||f.status>6||!Number.isFinite(age)||age< -2000||age>30000||f.observation_only!==true||f.transactions_authorized!==false||f.fulfillment_authorized!==false||f.payment_policy_verified!==false||f.payment_evidence_id||f.verified_quote_amount_cents)throw Error('MANUAL_ORDER_OBSERVATION_INVALID');
 return scopeKey(i);
}
export function pddObservation(identity,raw,observed_at,now=Date.now()){
 // Notes are irrelevant for an observation; the original is never rewritten
 // into a quote reference or supplied to the financial enrollment path.
 const f=pddFacts({...raw,note:''},{allowMissingQuote:true});
 if(identity.platform!=='pinduoduo'||f.shop_id!==identity.shop_id||f.buyer_id!==identity.buyer_id||identity.chat_id!=='buyer:'+f.buyer_id)throw Error('MANUAL_ORDER_SCOPE_MISMATCH');
 // Receipt is a later platform stage than the shared fulfillment predicate.
  const paidTimeValid=f.paidAt>0&&f.paidAt<=Date.parse(observed_at)+2000;
  const received=raw.shippingStatus===2&&raw.orderStatus===1&&raw.payStatus===2&&paidTimeValid;
  const unpaid=f.unpaid&&raw.shippingStatus===0;
  const status=f.refunded?5:f.cancelled?6:received?4:f.shipped?3:f.paid&&paidTimeValid?2:unpaid?1:0;
  const facts={identity,order_id:f.order_id,buyer_verified:true,amount_cents:f.amount_cents,status,
    paid:!f.after_sale_pending&&paidTimeValid&&(received||f.paid),unpaid,
    paid_at:paidTimeValid?new Date(f.paidAt).toISOString():null,observed_at,after_sale_pending:f.after_sale_pending,source:'official_pdd_manual_observation',observation_only:true,transactions_authorized:false,fulfillment_authorized:false,payment_policy_verified:false};
 validate(facts,now);return facts;
}
export function xianyuObservation(body,now=Date.now()){
 const r=body?.facts,identity={platform:'xianyu',tenant_id:r?.tenantId,shop_id:body?.shop_id,buyer_id:r?.buyerId,chat_id:r?.chatId};
 if(r?.accountUnb!==identity.shop_id||r?.orderId!==body?.order_id||r?.buyerVerified!==true||r?.buyerIdSource!=='im.getSessionByOrder.peerUnb'||r?.buyerIdentityStatus!=='matched_order_session'||r?.sessionLookup!=='found'||r?.orderReadContract!==3||!/^\d{1,12}$/.test(String(r?.payment)))throw Error('MANUAL_ORDER_SESSION_UNVERIFIED');
 const held=body.after_sale_pending===true||[5,6].includes(r.orderStatus),paidAt=Date.parse(r.payTime),at=Date.parse(r.observedAt);
 if([2,3,4].includes(r.orderStatus)&&(!Number.isFinite(paidAt)||paidAt>at+2000||Number(r.payment)<=0))throw Error('MANUAL_ORDER_PAYMENT_TIME_UNVERIFIED');
 const facts={identity,order_id:r.orderId,buyer_verified:true,status:r.orderStatus,amount_cents:Number(r.payment),paid:[2,3,4].includes(r.orderStatus)&&Number.isFinite(paidAt)&&r.grouponPending===false&&!held,unpaid:r.orderStatus===1&&!r.payTime&&r.grouponPending===false&&!held,paid_at:Number.isFinite(paidAt)?new Date(paidAt).toISOString():null,observed_at:r.observedAt,after_sale_pending:held,source:'official_xianyu_manual_observation',observation_only:true,transactions_authorized:false,fulfillment_authorized:false,payment_policy_verified:false};
 validate(facts,now);return facts;
}
// This table is not a payment source, transaction owner, issuance queue or ACK.
// No save/hydrate/observeCompletedOrder callback is invoked while a turn runs.
export function createManualOrders({store}){
 store.db.exec('CREATE TABLE IF NOT EXISTS manual_order_observations(scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,order_id));');
 store.db.exec('CREATE TABLE IF NOT EXISTS fulfillment_holds(scope TEXT NOT NULL,order_id TEXT NOT NULL,reason TEXT NOT NULL,event_id TEXT NOT NULL,active INTEGER NOT NULL,PRIMARY KEY(scope,order_id));');
 function get(identity,id){const r=store.db.prepare('SELECT body FROM manual_order_observations WHERE scope=? AND order_id=?').get(scopeKey(identity),id);if(!r)return null;const f=JSON.parse(r.body);return same(f.identity,identity)?f:null;}
 function observe(input){
  const scope=validate(input),old=get(input.identity,input.order_id);
  if(old&&Date.parse(old.observed_at)>=Date.parse(input.observed_at))return {accepted:true,observed:true,duplicate:true,transactions_authorized:false};
  // After-sale and terminal facts are sticky. A later cached paid read cannot
  // revive an order or clear a refund; an operator must reconcile separately.
  const terminal=old&&[5,6].includes(old.status),shipped=old&&[3,4].includes(old.status)&&[0,1,2,3,4].includes(input.status);
  const f={...input,after_sale_pending:input.after_sale_pending===true||old?.after_sale_pending===true,...(terminal?{status:old.status,paid:false,unpaid:false}:shipped?{status:Math.max(old.status,input.status),unpaid:false}:{})};
  store.db.prepare('INSERT OR IGNORE INTO sessions(scope,identity) VALUES(?,?)').run(scope,JSON.stringify(f.identity));
  store.invalidateSession(scope);
  store.db.prepare('INSERT INTO manual_order_observations VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET body=excluded.body').run(scope,f.order_id,JSON.stringify(f));
  if(f.after_sale_pending||[5,6].includes(f.status))store.db.prepare("INSERT INTO fulfillment_holds VALUES(?,?, 'MANUAL_OBSERVATION_AFTER_SALE',?,1) ON CONFLICT(scope,order_id) DO UPDATE SET active=1").run(scope,f.order_id,'manual-observation:'+f.order_id);
  store.dirty(scope);
  return {accepted:true,observed:true,order_id:f.order_id,transactions_authorized:false,fulfillment_authorized:false};
 }
 return {observe,get};
}
export function observedOrderRows(store,scope,nativeRows,orderId){
 const rows=new Map(nativeRows.map(r=>[r.order_id,r]));
 for(const r of manualOrderRows(store,scope,orderId)){
  const current=rows.get(r.order_id),a=current&&JSON.parse(current.body),b=JSON.parse(r.body);
  if(!a)rows.set(r.order_id,r);
  else if(b.after_sale_pending||[5,6].includes(b.status)||Date.parse(b.observed_at)>Date.parse(a.observed_at)){
   const sameAmount=a.amount_cents===b.amount_cents;
   const held=a.after_sale_pending===true||b.after_sale_pending===true,terminal=[5,6].includes(a.status)?a.status:[5,6].includes(b.status)?b.status:null;
   const status=terminal??([3,4].includes(a.status)&&[0,1,2,3,4].includes(b.status)?Math.max(a.status,b.status):b.status);
   const merged={...a,...Object.fromEntries(['paid','unpaid','paid_at','observed_at','amount_cents'].map(k=>[k,b[k]])),status,after_sale_pending:held,observation_source:b.source,payment_policy_verified:a.payment_policy_verified===true&&sameAmount&&!held,...(terminal?{paid:false,unpaid:false}:{})};
   rows.set(r.order_id,{order_id:r.order_id,body:JSON.stringify(merged)});
  }
 }
 return [...rows.values()];
}
export function restrictObservedOrder(store,identity,facts){
 const row=manualOrderRows(store,scopeKey(identity)).find(r=>r.order_id===facts.order_id),m=row&&JSON.parse(row.body);
 if(!m||!same(identity,m.identity))return facts;
 if(m.after_sale_pending||[5,6].includes(m.status))return {...facts,status:[5,6].includes(m.status)?m.status:facts.status,paid:false,unpaid:false,after_sale_pending:true};
 if([3,4].includes(m.status)&&[0,1,2,3,4].includes(facts.status))return {...facts,status:Math.max(m.status,facts.status),unpaid:false};
 return facts;
}
export function manualOrderRows(store,scope,orderId){
 if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='manual_order_observations'").get())return [];
 return orderId===undefined
  ? store.db.prepare('SELECT order_id,body FROM manual_order_observations WHERE scope=?').all(scope)
  : store.db.prepare('SELECT order_id,body FROM manual_order_observations WHERE scope=? AND order_id=?').all(scope,orderId);
}
