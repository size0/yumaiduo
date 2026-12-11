import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
import {ensureOrderEvents,afterSaleHeld} from './order-ownership.mjs';

const DELAYS=[5000,15000,30000,60000],TTL=120000,SOURCE_WINDOW=600000;
const same=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>typeof a?.[k]==='string'&&a[k]===b?.[k]);
const hash=s=>createHash('sha256').update(s).digest('hex');
const parse=s=>{try{return JSON.parse(s);}catch{return null;}};
export const paymentReadRateLimited=e=>e?.status===429||e?.statusCode===429||e?.diagnostic?.http_status===429||e?.diagnostic?.upstream?.http_status===429||['INTERNAL_HTTP_429','E_PLUGIN_RATE_LIMITED','RATE_LIMITED','HTTP_429'].includes(e?.code)||/\b429\b|E_PLUGIN_RATE_LIMITED/.test(String(e?.message||''));

export function ensureCheckoutReviews(store){
 store.db.exec(`CREATE TABLE IF NOT EXISTS checkout_reviews(
   id TEXT PRIMARY KEY,scope TEXT NOT NULL,event_id TEXT,kind TEXT NOT NULL,code TEXT NOT NULL,
   detail TEXT NOT NULL,created INTEGER NOT NULL);`);
}

export function recordCheckoutReview(store,{id,scope,eventId,kind,code,detail={},now=Date.now()}){
 const created=store.db.prepare('INSERT OR IGNORE INTO checkout_reviews VALUES(?,?,?,?,?,?,?)')
  .run(id,scope,eventId??null,kind,code,JSON.stringify(detail),now);
 if(created.changes){
  store.trace(scope,eventId??null,{type:'checkout_review_required',kind,code,...detail,transactions_authorized:false});
  store.dirty(scope);
 }
 return created.changes===1;
}

// Standalone amount audit. It deliberately does not dispatch the payment handler.
export function createRepriceAmountReview({store,readOrder,now=Date.now,startedAt=now()}){
 ensureCheckoutReviews(store);
 store.db.exec(`CREATE TABLE IF NOT EXISTS reprice_amount_review(
   command_id TEXT PRIMARY KEY,scope TEXT NOT NULL,event_id TEXT NOT NULL,order_id TEXT NOT NULL,
   target INTEGER NOT NULL,attempts INTEGER NOT NULL,next_at INTEGER NOT NULL,status TEXT NOT NULL,
   code TEXT,observed_amount INTEGER);`);
 const firstDelay=120000,secondDelay=120000;
 let busy=false;
 function queue(row,body,receipt){
  if(row.type!=='reprice'||row.created<startedAt||body.identity?.platform!=='xianyu'||body.identity.shop_id!=='2313315754'||
    receipt.status!=='succeeded'||receipt.order_id!==body.order_id||receipt.amount_cents!==body.target_amount_cents||
    !Number.isSafeInteger(receipt.amount_cents)||receipt.amount_cents<=0)return false;
  return store.db.prepare("INSERT OR IGNORE INTO reprice_amount_review VALUES(?,?,?,?,?,0,?,'pending',NULL,NULL)")
   .run(row.id,row.scope,row.event_id,body.order_id,body.target_amount_cents,now()+firstDelay).changes===1;
 }
 async function tick(){
  if(busy)return false;
  const row=store.db.prepare("SELECT * FROM reprice_amount_review WHERE status='pending' AND next_at<=? ORDER BY next_at LIMIT 1").get(now());
  if(!row)return false;
  busy=true;
  try{
   const identity=store.session(row.scope)?.identity;
   const attempt=row.attempts+1;
   let code='REPRICE_ORDER_READ_FAILED',amount=null,status='pending';
   try{
    const observedAfter=now();
    const facts=await readOrder(identity,row.order_id);
    if(!identity||!same(identity,facts?.identity)||facts?.order_id!==row.order_id||facts?.buyer_verified!==true||
      !Number.isSafeInteger(facts.amount_cents)||!Number.isFinite(Date.parse(facts.observed_at))||
      Date.parse(facts.observed_at)<observedAfter-30000||Date.parse(facts.observed_at)>now()+2000)throw Error('REPRICE_ORDER_READ_INVALID');
    amount=facts.amount_cents;
    if(facts.after_sale_pending||[5,6].includes(facts.status)){status='concluded';code='REPRICE_ORDER_TERMINAL_OR_AFTER_SALE';}
    else if(amount!==row.target)code='REPRICE_AMOUNT_MISMATCH';
    else if(facts.paid===true&&[2,3,4].includes(facts.status)){status='concluded';code='REPRICE_PAID_AMOUNT_MATCHED';}
    else if(facts.unpaid===true&&facts.status===1){
     code='REPRICE_AMOUNT_MATCHED_AWAITING_PAYMENT';
     if(attempt===2)status='concluded';
    }else code='REPRICE_ORDER_PAYMENT_STATE_UNKNOWN';
   }catch(error){if(paymentReadRateLimited(error))code='REPRICE_ORDER_RATE_LIMITED';}
   if(status==='pending'&&attempt===2)status='review';
   const detail={order_id:row.order_id,expected_amount_cents:row.target,observed_amount_cents:amount,attempt};
   store.db.exec('BEGIN IMMEDIATE');
   try{
    store.db.prepare('UPDATE reprice_amount_review SET attempts=?,next_at=?,status=?,code=?,observed_amount=? WHERE command_id=?')
     .run(attempt,now()+secondDelay,status,code,amount,row.command_id);
    store.trace(row.scope,row.event_id,{type:'reprice_amount_verification',command_id:row.command_id,status,code,...detail});
    if(status==='review')recordCheckoutReview(store,{id:'reprice:'+row.command_id,scope:row.scope,eventId:row.event_id,kind:'reprice_amount',code,detail,now:now()});
    store.db.exec('COMMIT');
   }catch(error){store.db.exec('ROLLBACK');throw error;}
   return true;
  }finally{busy=false;}
 }
 function list({shopId}){
  return store.db.prepare("SELECT r.kind,r.code,r.detail,r.created FROM checkout_reviews r JOIN sessions s USING(scope) WHERE json_extract(s.identity,'$.shop_id')=? ORDER BY r.created DESC LIMIT 100")
   .all(shopId).map(row=>({...row,detail:JSON.parse(row.detail)}));
 }
 return {queue,tick,list};
}

// Read-only delayed observations. This queue never creates a purchase contract,
// reprice, procurement, send, shipment or refund command.
export function createPaymentStateRefresh({store,readOrder,recordFacts,onPaid,canRun,withScope,now=Date.now,startedAt=now()}){
 if([readOrder,recordFacts,onPaid,canRun,withScope].some(f=>typeof f!=='function'))throw Error('PAYMENT_REFRESH_DEPENDENCIES_REQUIRED');
 ensureOrderEvents(store);
 store.db.exec(`CREATE TABLE IF NOT EXISTS payment_state_refresh(
 id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,identity TEXT NOT NULL,
 source_event_id TEXT NOT NULL UNIQUE,source_hash TEXT NOT NULL,status TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,dispatch_attempts INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,expires_at INTEGER NOT NULL,next_at INTEGER NOT NULL,last_error TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS payment_state_refresh_active ON payment_state_refresh(scope,order_id) WHERE status IN ('pending','ready');
 CREATE TABLE IF NOT EXISTS payment_state_read_budget(shop TEXT PRIMARY KEY,next_at INTEGER NOT NULL,cooldown_until INTEGER NOT NULL);`);
 let busy=false;
 const allowed=async(identity,row)=>{try{return await canRun(identity,row)===true;}catch{return false;}};
 const get=id=>store.db.prepare('SELECT * FROM payment_state_refresh WHERE id=?').get(id);
 const set=(id,status,next=now(),error=null)=>store.db.prepare('UPDATE payment_state_refresh SET status=?,next_at=?,last_error=? WHERE id=?').run(status,next,error,id);
 const shop=i=>JSON.stringify([i.platform,i.tenant_id,i.shop_id]);
 const cooldown=i=>store.db.prepare('INSERT INTO payment_state_read_budget VALUES(?,0,?) ON CONFLICT(shop) DO UPDATE SET cooldown_until=CASE WHEN cooldown_until>? THEN cooldown_until ELSE excluded.cooldown_until END').run(shop(i),now()+60000,now());
 function source(identity,eventId){
  if(identity?.platform!=='xianyu')return null;
  const row=store.db.prepare('SELECT * FROM events WHERE id=?').get(eventId),body=parse(row?.body),m=body?.message;
  if(!row||row.scope!==scopeKey(identity)||!same(body?.identity,identity)||!m||typeof m.id!=='string'||m.id.startsWith('platform-paid:payment-state-refresh:')||m.image_url||m.image||m.platform_message_type||m.direction&&m.direction!=='inbound')return null;
  let orderId=m.order_id;
  if(m.kind==='order_paid'){
   const command=m.reprice_id&&store.db.prepare('SELECT * FROM commands WHERE id=?').get(m.reprice_id),c=parse(command?.body);
   if(m.reprice_id&&(!command||command.scope!==row.scope||!['reprice','payment_contract'].includes(command.type)||!same(c?.identity,identity)||orderId&&orderId!==c.order_id))return null;
   if(m.origin&&(m.origin!=='verified_payment_observation'||command?.type!=='payment_contract'))return null;
   orderId=orderId||c?.order_id;
  }else if(m.kind||m.origin||m.text!=='我已付款，等待你发货')return null;
  if(typeof orderId!=='string'||!/^\d{1,64}$/.test(orderId))return null;
  return {row,orderId,digest:hash(row.body)};
 }
 function blocked(row){
  const identity=parse(row.identity),session=store.session(row.scope);
  if(!session||!same(session.identity,identity)||session.human)return 'HUMAN_OR_IDENTITY_CHANGED';
  if(afterSaleHeld(store,row.scope,row.order_id))return 'AFTER_SALE_HELD';
  if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='terminal_order_events'").get()&&store.db.prepare('SELECT 1 FROM terminal_order_events WHERE scope=? AND order_id=?').get(row.scope,row.order_id))return 'ORDER_TERMINAL';
  const facts=[];
  for(const table of ['order_facts','manual_order_observations'])if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(table)){
   const f=parse(store.db.prepare(`SELECT body FROM ${table} WHERE scope=? AND order_id=?`).get(row.scope,row.order_id)?.body);if(f)facts.push(f);
  }
  for(const f of [...facts,...(session.state?.related_orders||[]),session.state?.bound_order].filter(Boolean))if(f.order_id===row.order_id){
   if(!same(f.identity,identity)||f.after_sale_pending||[3,4,5,6].includes(f.status))return 'ORDER_TERMINAL_OR_HELD';
  }
  const s=source(identity,row.source_event_id);return !s||s.orderId!==row.order_id||s.digest!==row.source_hash?'SOURCE_CHANGED':null;
 }
 function request({identity,source_event_id,initialError}){
  const old=store.db.prepare('SELECT * FROM payment_state_refresh WHERE source_event_id=?').get(source_event_id);
  if(old){
   if(!same(parse(old.identity),identity))return {accepted:false,reason:'SOURCE_IDENTITY_CHANGED'};
   if(paymentReadRateLimited(initialError)){cooldown(identity);if(['pending','ready'].includes(old.status))set(old.id,'held_review',now(),'RATE_LIMITED');}
   return {accepted:true,id:old.id,duplicate:true};
  }
  const s=source(identity,source_event_id),time=now();
  if(!s||s.row.created<startedAt||s.row.created>time+2000||time-s.row.created>SOURCE_WINDOW)return {accepted:false,reason:'SOURCE_NOT_FRESH_PAYMENT_SIGNAL'};
  const id='payment-state-refresh:'+hash(JSON.stringify([s.row.scope,source_event_id]));
  const row={id,scope:s.row.scope,order_id:s.orderId,identity:JSON.stringify(identity),source_event_id,source_hash:s.digest};
  const reason=blocked(row);if(reason)return {accepted:false,reason};
  store.db.exec('BEGIN IMMEDIATE');try{
   if(paymentReadRateLimited(initialError))cooldown(identity);
   const cooling=(store.db.prepare('SELECT cooldown_until FROM payment_state_read_budget WHERE shop=?').get(shop(identity))?.cooldown_until||0)>time;
   const active=store.db.prepare("SELECT id FROM payment_state_refresh WHERE scope=? AND order_id=? AND status IN ('pending','ready')").get(row.scope,row.order_id);
   store.db.prepare('INSERT INTO payment_state_refresh VALUES(?,?,?,?,?,?,?,0,0,?,?,?,NULL)').run(id,row.scope,row.order_id,row.identity,source_event_id,s.digest,cooling?'held_review':active?'coalesced':'pending',time,time+TTL,time+DELAYS[0]);
   if(cooling)store.db.prepare("UPDATE payment_state_refresh SET last_error='RATE_LIMITED' WHERE id=?").run(id);
   store.db.exec('COMMIT');return {accepted:true,id,...(active?{coalesced:true}:{} )};
  }catch(e){store.db.exec('ROLLBACK');throw e;}
 }
 function validFacts(f,row,readStarted){
  const age=now()-Date.parse(f?.observed_at),identity=parse(row.identity);
  if(Date.parse(f?.observed_at)<readStarted-2000)return false;
  if(!same(f?.identity,identity)||f?.order_id!==row.order_id||f.buyer_verified!==true||!Number.isInteger(f.status)||![1,2,3,4,5,6].includes(f.status)||!Number.isSafeInteger(f.amount_cents)||f.amount_cents<0||!Number.isFinite(age)||age< -2000||age>30000)return false;
  if(f.status===2){const paid=Date.parse(f.paid_at);if(f.paid!==true||f.unpaid===true||f.after_sale_pending||f.amount_cents<=0||!Number.isFinite(paid)||paid<=0||paid>Date.parse(f.observed_at)+2000||paid>now()+2000)return false;}
  if(f.status===1&&(f.unpaid!==true||f.paid===true||f.paid_at))return false;
  return true;
 }
 function retryRead(row,error){
  const current=get(row.id);if(!current||current.status!=='pending')return;
  if(current.attempts>=DELAYS.length)set(row.id,'exhausted',now(),error);
  else set(row.id,'pending',now()+DELAYS[current.attempts]-DELAYS[current.attempts-1],error);
 }
 async function tick(){
  if(busy)return false;busy=true;
  try{
   store.db.prepare("UPDATE payment_state_refresh SET status='exhausted',last_error='TTL_EXPIRED' WHERE status IN ('pending','ready') AND expires_at<=?").run(now());
   const rows=store.db.prepare("SELECT * FROM payment_state_refresh WHERE status IN ('pending','ready') AND next_at<=? ORDER BY next_at,created LIMIT 32").all(now());
   for(const row of rows){
    const identity=parse(row.identity),reason=blocked(row);if(reason){set(row.id,'held_review',now(),reason);return true;}
    let handled=false;
    const acquired=await withScope(row.scope,async()=>{
     if(!await allowed(identity,row)){set(row.id,row.status,now()+5000,'RECEPTION_BUSY');handled=true;return true;}
     const reason=blocked(row);if(reason){set(row.id,'held_review',now(),reason);handled=true;return true;}
     if(get(row.id).expires_at<=now()){set(row.id,'exhausted',now(),'TTL_EXPIRED');handled=true;return true;}
     if(row.status==='ready')return true;
     if(row.attempts>=DELAYS.length){set(row.id,'exhausted');handled=true;return true;}
     const budget=store.db.prepare('SELECT * FROM payment_state_read_budget WHERE shop=?').get(shop(identity));
     if(budget&&Math.max(budget.next_at,budget.cooldown_until)>now()){set(row.id,'pending',Math.max(budget.next_at,budget.cooldown_until),'SHOP_READ_BUDGET');handled=true;return true;}
     // Consume the slot before awaiting. A crash never restores a read budget.
     store.db.exec('BEGIN IMMEDIATE');try{
      store.db.prepare('UPDATE payment_state_refresh SET attempts=attempts+1,next_at=? WHERE id=?').run(now()+5000,row.id);
      store.db.prepare('INSERT INTO payment_state_read_budget VALUES(?,?,0) ON CONFLICT(shop) DO UPDATE SET next_at=excluded.next_at').run(shop(identity),now()+2000);
      store.db.exec('COMMIT');
     }catch(e){store.db.exec('ROLLBACK');throw e;}
     handled=true;
     try{
      const readStarted=now(),facts=await readOrder(identity,row.order_id);
      const runnable=await allowed(identity,row);
      const reason=blocked(row);if(reason){set(row.id,'held_review',now(),reason);return true;}
      if(!validFacts(facts,row,readStarted)){set(row.id,'held_review',now(),'OFFICIAL_FACTS_INVALID');return true;}
      if(get(row.id).expires_at<=now()){set(row.id,'exhausted',now(),'TTL_EXPIRED');return true;}
      if(!runnable){
       // Retain a verified paid observation without recording into a busy turn.
       // The existing payment handler must re-read it after the scope is free.
       if(facts.status===2&&facts.observation_only!==true)set(row.id,'ready',now()+5000,'PAYMENT_HANDLER_BUSY');
       else if(facts.status===1)retryRead(row,'RECEPTION_BUSY');
       else set(row.id,'held_review',now(),'RECEPTION_CHANGED');
       return true;
      }
      await recordFacts(row.scope,facts);
      if([3,4,5,6].includes(facts.status)||facts.after_sale_pending){set(row.id,'completed');return true;}
      if(facts.status===2){
       if(facts.observation_only===true){set(row.id,'held_review',now(),'OBSERVATION_ONLY');return true;}
       set(row.id,'ready');return true;
      }
      retryRead(row,'STILL_UNPAID');
     }catch(e){
      if(paymentReadRateLimited(e)){cooldown(identity);set(row.id,'held_review',now(),'RATE_LIMITED');}
      else retryRead(row,'READ_OR_RECORD_FAILED');
     }
     return true;
    });
    if(!acquired)continue;
    // The ordinary payment handler owns all financial validation/idempotency.
    // It must be invoked outside the conversation lock it checks itself.
    const latest=get(row.id);
    if(latest.status==='ready'&&latest.next_at<=now()){
     if(!await allowed(identity,latest)){set(row.id,'ready',now()+5000,'PAYMENT_HANDLER_BUSY');return true;}
     const reason=blocked(latest);if(reason){set(row.id,'held_review',now(),reason);return true;}
     if(latest.expires_at<=now()){set(row.id,'exhausted',now(),'TTL_EXPIRED');return true;}
     if(latest.dispatch_attempts>=4){set(row.id,'exhausted',now(),'DISPATCH_BUDGET_EXHAUSTED');return true;}
     store.db.prepare('UPDATE payment_state_refresh SET dispatch_attempts=dispatch_attempts+1 WHERE id=?').run(row.id);
     try{const result=await onPaid({identity,order_id:row.order_id,source_event_id:row.source_event_id,event_id:row.id});if(result?.accepted===false&&result.reason==='PAYMENT_STATE_RATE_LIMITED'){cooldown(identity);set(row.id,'held_review',now(),'RATE_LIMITED');}else set(row.id,result?.accepted===true?'completed':'ready',now()+5000,result?.accepted===true?null:'PAYMENT_HANDLER_DEFERRED');}
     catch(e){if(paymentReadRateLimited(e))cooldown(identity);set(row.id,paymentReadRateLimited(e)?'held_review':'ready',now()+5000,paymentReadRateLimited(e)?'RATE_LIMITED':'PAYMENT_HANDLER_UNAVAILABLE');}
     return true;
    }
    if(handled)return true;
   }
   return false;
  }finally{busy=false;}
 }
 return {request,tick};
}
