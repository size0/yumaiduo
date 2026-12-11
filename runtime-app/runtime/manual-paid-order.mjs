import {scopeKey} from './store.mjs';
import {pddFacts} from './channel-paid-orders.mjs';
import {observeTaobaoOrder} from './taobao-order-facts.mjs';
import {manualHash} from './manual-paid-terms.mjs';

const need=(ok,code='MANUAL_PAID_OFFICIAL_EVIDENCE_REQUIRED')=>{if(!ok)throw Error(code);};
const same=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>typeof a?.[k]==='string'&&a[k]===b?.[k]);
export function parseManualPaidOrder(identity,input,now=Date.now()){
 const at=Date.parse(input?.observed_at),raw=input?.raw;
 need(Number.isFinite(at)&&at<=now+2000&&now-at<=30000,'MANUAL_PAID_OBSERVATION_STALE');need(raw);
 let f;
 if(identity.platform==='xianyu'){
  need(raw.orderReadContract===3&&String(raw.tenantId)===identity.tenant_id&&String(raw.accountUnb)===identity.shop_id&&String(raw.buyerId)===identity.buyer_id&&String(raw.chatId)===identity.chat_id&&raw.buyerVerified===true&&raw.buyerIdSource==='im.getSessionByOrder.peerUnb'&&['matched_order_session','matched_expected'].includes(raw.buyerIdentityStatus)&&raw.sessionLookup==='found'&&/^\d{1,12}$/.test(String(raw.payment))&&raw.observedAt===input.observed_at);
  f={identity,order_id:raw.orderId,status:raw.orderStatus,amount_cents:Number(raw.payment),paid:[2,3,4].includes(raw.orderStatus)&&raw.grouponPending===false,unpaid:raw.orderStatus===1,paid_at:raw.payTime,created_at:raw.createdTime,after_sale_pending:raw.after_sale_pending===true||[5,6].includes(raw.orderStatus)};
 }else if(identity.platform==='pinduoduo'){
  const p=pddFacts({...raw,note:''},{allowMissingQuote:true});
  need(p.shop_id===identity.shop_id&&p.buyer_id===identity.buyer_id&&identity.chat_id==='buyer:'+p.buyer_id);
  f={identity,order_id:p.order_id,status:p.refunded?5:p.cancelled?6:p.shipped?3:p.paid?2:p.unpaid?1:0,amount_cents:p.amount_cents,paid:p.paid,unpaid:p.unpaid,paid_at:new Date(p.paidAt).toISOString(),created_at:new Date(p.placed).toISOString(),after_sale_pending:p.after_sale_pending};
 }else if(identity.platform==='taobao'){
  const b=raw.binding,body={...Object.fromEntries(['platform','tenant_id','shop_id','buyer_id'].map(k=>[k,identity[k]])),observed_at:input.observed_at,order_read:raw.order_read,order_top:raw.order_top};
  f=observeTaobaoOrder(b,body,now,{readonlyTarget:{identity,order_id:raw.order_read?.notice?.order_id}});need(same(f.identity,identity));
  f={...f,created_at:new Date(Date.parse(raw.order_top.trade.created.replace(' ','T')+'+08:00')).toISOString()};
 }else need(false);
 need(typeof f.order_id==='string'&&f.order_id&&Number.isSafeInteger(f.amount_cents)&&f.amount_cents>=0);
 return {...f,identity:{...identity},buyer_verified:true,observed_at:input.observed_at,source:'manual_paid_official',observation_only:true,transactions_authorized:false,fulfillment_authorized:false,payment_policy_verified:false};
}
export function ensureManualPaid(store,now=Date.now()){
 store.db.exec(`CREATE TABLE IF NOT EXISTS manual_paid_activation(id INTEGER PRIMARY KEY CHECK(id=1),epoch INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS manual_paid_observations(scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,raw TEXT NOT NULL,PRIMARY KEY(scope,order_id));
 CREATE TABLE IF NOT EXISTS manual_paid_contracts(id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(scope,order_id));`);
 store.db.prepare('INSERT OR IGNORE INTO manual_paid_activation VALUES(1,?)').run(now);
 return store.db.prepare('SELECT epoch FROM manual_paid_activation WHERE id=1').get().epoch;
}
// This function is only wired behind the existing authenticated native/SDK read.
// It stores observations, never creates an operation or queues a purchase.
export function observeManualPaidOrder(store,identity,input,now=Date.now()){
 ensureManualPaid(store,now);const facts=parseManualPaidOrder(identity,input,now),scope=scopeKey(identity);
 const old=store.db.prepare('SELECT body,raw FROM manual_paid_observations WHERE scope=? AND order_id=?').get(scope,facts.order_id),prior=old&&JSON.parse(old.body);
 if(prior&&Date.parse(prior.observed_at)>=Date.parse(facts.observed_at)){
  if(prior.observed_at===facts.observed_at&&manualHash(JSON.parse(old.raw))!==manualHash(input))throw Error('MANUAL_PAID_OBSERVATION_CONFLICT');
  return prior;
 }
 const body={...facts,...(prior&&(prior.after_sale_pending||[3,4,5,6].includes(prior.status))?{status:prior.status,after_sale_pending:prior.after_sale_pending||facts.after_sale_pending}: {})};
 store.db.prepare('INSERT INTO manual_paid_observations VALUES(?,?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET body=excluded.body,raw=excluded.raw').run(scope,facts.order_id,JSON.stringify(body),JSON.stringify(input));
 return body;
}
export function readManualPaidOrder(store,identity,id,now=Date.now()){
 const row=store.db.prepare('SELECT body,raw FROM manual_paid_observations WHERE scope=? AND order_id=?').get(scopeKey(identity),id);need(row);
 const f=parseManualPaidOrder(identity,JSON.parse(row.raw),now),saved=JSON.parse(row.body);
 need(same(f.identity,identity)&&f.order_id===id&&f.status===saved.status&&f.after_sale_pending===saved.after_sale_pending,'MANUAL_PAID_ORDER_HELD');
 need(f.status===2&&f.paid===true&&!f.unpaid&&!f.after_sale_pending&&f.amount_cents>0,'MANUAL_PAID_ORDER_NOT_ACTIVE');
 const paid=Date.parse(f.paid_at),created=Date.parse(f.created_at),observed=Date.parse(f.observed_at);
 need(Number.isFinite(created)&&created>0&&Number.isFinite(paid)&&paid>=created&&paid<=observed+2000&&paid<=now+2000);
 return f;
}
