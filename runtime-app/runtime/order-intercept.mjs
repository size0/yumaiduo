import {xianyuShopAllowed} from './xianyu-shops.mjs';
// Explicit buyer intent, frozen order ownership, and one supplier cancellation.
import {createHash} from 'node:crypto';
import {scopeKey,trialIdentity} from './store.mjs';
import {ensureOrderEvents} from './order-ownership.mjs';
import {receptionAllowed} from './operator-policy.mjs';

const owns=xianyuShopAllowed;
const config=c=>c.features?.order_intercept||{};
const active=(i,c)=>owns(i)&&receptionAllowed(i,c)&&!!config(c).keyword?.trim();
const texts={STOPPED:'这笔订单尚未提交出票，已停止后续出票。平台退款请联系店家处理。',
  VERIFYING:'已提交拦截申请，结果正在核实，暂未确认拦截成功。平台退款请联系店家处理。',
  UNKNOWN:'已暂停这笔订单的后续交付，拦截结果仍待核实，请联系店家处理，请勿重复操作。',
  REVIEW:'已暂停这笔订单的后续交付，目前无法确认拦截成功，请联系店家核实。'};
const refundTypes=['order.refund.agreed','order.refund.closed','order.refund.finished','order.refund.refused','order.refund.exchanged'];
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function ensureOrderIntercept(store){
 ensureOrderEvents(store);
 store.db.exec(`CREATE TABLE IF NOT EXISTS lp_intercepts(
 id TEXT PRIMARY KEY,scope TEXT NOT NULL,job_id TEXT NOT NULL UNIQUE,order_id TEXT NOT NULL,
 event_id TEXT NOT NULL,message_id TEXT NOT NULL,request_text TEXT NOT NULL,keyword TEXT NOT NULL,
 success_text TEXT NOT NULL,state TEXT NOT NULL,attempted_at INTEGER,native_result TEXT,result TEXT,
 next_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);`);
 store.db.exec(`CREATE TABLE IF NOT EXISTS lp_refund_intercepts(intercept_id TEXT PRIMARY KEY,event_id TEXT NOT NULL UNIQUE,refund_order_id TEXT NOT NULL,event_digest TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS refund_intercept_decisions(event_id TEXT PRIMARY KEY,scope TEXT NOT NULL,enabled INTEGER NOT NULL);`);
}
export function createOrderIntercept({store,business,readOrder}){
 ensureOrderIntercept(store);let busy=false;
 const get=id=>store.db.prepare('SELECT * FROM lp_intercepts WHERE id=?').get(id);
 const automatic=row=>store.db.prepare('SELECT * FROM lp_refund_intercepts WHERE intercept_id=?').get(row.id);
 function policy(row,identity,cfg){
   return automatic(row)?owns(identity)&&receptionAllowed(identity,cfg)&&cfg.features?.order_auto_intercept?.enabled===true:active(identity,cfg)&&config(cfg).keyword.trim()===row.keyword;
 }
 const copyCurrent=(row,cfg)=>(automatic(row)?cfg.features?.order_auto_intercept?.message||'':config(cfg).message||'')===row.success_text;
 function noticeText(row){
   if(automatic(row)){
     if(row.state==='CANCELLED')return '已核实这笔出票订单取消成功。平台退款请留意平台结果，或联系店家处理。';
     if(row.state==='VERIFYING')return (row.success_text.trim()||'已提交拦截申请，正在核实结果。')+'\n尚未确认拦截成功，平台退款以平台结果为准。';
   }
   return row.state==='CANCELLED'?(row.success_text.trim()||'已核实这笔订单拦截成功。')+'\n平台退款请联系店家处理。':texts[row.state];
 }
 function refundCurrent(row){
   const source=automatic(row);if(!source)return true;
   const hold=store.db.prepare('SELECT * FROM order_after_sale WHERE scope=? AND order_id=? AND active=1').get(row.scope,row.order_id);
   if(hold?.event_id!==source.event_id||hold.refund_order_id!==source.refund_order_id)return false;
   // A later or out-of-order terminal event for the same refund takes priority.
   return !refundTypes.some(type=>store.db.prepare('SELECT 1 FROM platform_order_events WHERE scope=? AND event_type=? AND digest=?').get(row.scope,type,digest([type,row.order_id,source.refund_order_id])));
 }
 function patch(id,state,value){store.db.prepare('UPDATE lp_intercepts SET state=?,result=?,native_result=NULL,next_at=?,updated_at=? WHERE id=?')
   .run(state,JSON.stringify(value||{}),['VERIFYING','UNKNOWN'].includes(state)?Date.now()+30000:0,Date.now(),id);store.dirty(get(id).scope);}
 function notice(row){
   const identity=store.session(row.scope)?.identity;
   if(!identity||store.session(row.scope)?.human)return;
   const text=noticeText(row);
   if(!text)return;
   const id='lp-intercept-notice:'+row.id+':'+row.state;
   store.enqueue(row.scope,id,'text',{identity,text,notice_kind:'order_intercept',intercept_id:row.id,intercept_state:row.state,order_id:row.order_id},id);
 }
 async function handle(scope,eventId,message,cfg,state){
   const identity=store.session(scope)?.identity,keyword=config(cfg).keyword?.trim();
   if(!identity||!active(identity,cfg)||store.session(scope)?.human||message.kind||message.image_url||message.text?.trim()!==keyword)return false;
   // Read the immutable source, never infer a cancellation from a model output.
   const source=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(eventId,scope);
   const original=source&&JSON.parse(source.body).message;
   if(original?.id!==message.id||original?.text?.trim()!==keyword)return false;
   const bound=typeof state?.bound_order==='string'?state.bound_order:state?.bound_order?.order_id;
   const orderId=message.order_id||bound;
   const jobs=store.db.prepare('SELECT * FROM lp_fulfillments WHERE scope=?'+(orderId?' AND platform_order_id=?':'')).all(...(orderId?[scope,orderId]:[scope]));
   if(jobs.length!==1){
     store.enqueue(scope,eventId,'text',{identity,text:jobs.length>1?'有多笔订单，请发送需要拦截的订单卡。':'未找到这笔订单的出票记录，请发送订单卡并联系店家核实。'},'intercept-clarify:'+eventId);
     return true;
   }
   const job=jobs[0],id='intercept:'+createHash('sha256').update(job.id).digest('hex');
   if(get(id))return true; // Repeated buyer messages never authorize another write.
   store.db.exec('BEGIN IMMEDIATE');try{
     const current=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(job.id,scope);
     let next='REVIEW';
     if(current.state==='QUEUED'&&current.attempted_at===null){
       store.db.prepare("UPDATE lp_fulfillments SET state='PAUSED',error='BUYER_INTERCEPT',next_at=0,updated_at=? WHERE id=? AND state='QUEUED' AND attempted_at IS NULL").run(Date.now(),job.id);next='STOPPED';
     }else if(current.state==='TICKETING'&&current.supplier_order_no&&current.attempted_at!==null)next='QUEUED';
     store.db.prepare('INSERT INTO fulfillment_holds VALUES(?,?,?,?,1) ON CONFLICT(scope,order_id) DO UPDATE SET active=1,reason=excluded.reason,event_id=excluded.event_id').run(scope,job.platform_order_id,'buyer_intercept',eventId);
     store.db.prepare('INSERT INTO lp_intercepts(id,scope,job_id,order_id,event_id,message_id,request_text,keyword,success_text,state,next_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
       .run(id,scope,job.id,job.platform_order_id,eventId,message.id,original.text,keyword,config(cfg).message||'',next,Date.now(),Date.now());
     store.dirty(scope);store.db.exec('COMMIT');
   }catch(error){store.db.exec('ROLLBACK');throw error;}
   notice(get(id));return true;
 }
 async function observeRefund(identity,eventId,body){
   if(!owns(identity)||body.event_type!=='order.refund.applied')return false;
   const scope=scopeKey(identity),source=store.db.prepare('SELECT * FROM platform_order_events WHERE id=? AND scope=?').get(eventId,scope);
   const request=JSON.stringify([body.event_type,body.order_id,body.refund_order_id]),hash=digest(JSON.parse(request));
   if(!source||source.event_type!==body.event_type||source.digest!==hash)return false;
   // Persist the disabled decision before any await. Failed configuration reads
   // and process restarts must not turn an old event into a newly enabled action.
   const decision=store.db.prepare('INSERT OR IGNORE INTO refund_intercept_decisions VALUES(?,?,0)').run(eventId,scope);
   if(!decision.changes)return false;
   let cfg;
   try{cfg=await business(identity,'config',{});}catch{store.trace(scope,eventId,{type:'refund_intercept_config_unavailable'});return false;}
   if(!receptionAllowed(identity,cfg)||cfg.features?.order_auto_intercept?.enabled!==true||store.session(scope)?.human)return false;
   const job=store.db.prepare('SELECT * FROM lp_fulfillments WHERE scope=? AND platform_order_id=?').get(scope,body.order_id);
   if(!job)return false;
   const id='intercept:'+digestString(job.id);
   if(get(id))return true; // Manual and refund triggers share the same write budget.
   store.db.exec('BEGIN IMMEDIATE');try{
     const hold=store.db.prepare('SELECT * FROM order_after_sale WHERE scope=? AND order_id=? AND active=1').get(scope,body.order_id);
     if(hold?.event_id!==eventId||hold.refund_order_id!==body.refund_order_id){store.db.exec('ROLLBACK');return false;}
     store.db.prepare('UPDATE refund_intercept_decisions SET enabled=1 WHERE event_id=? AND scope=?').run(eventId,scope);
     const current=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(job.id,scope);
     let next='REVIEW';
     if(current.state==='QUEUED'&&current.attempted_at===null){
       store.db.prepare("UPDATE lp_fulfillments SET state='PAUSED',error='REFUND_INTERCEPT',next_at=0,updated_at=? WHERE id=? AND state='QUEUED' AND attempted_at IS NULL").run(Date.now(),job.id);next='STOPPED';
     }else if(current.state==='TICKETING'&&current.supplier_order_no&&current.attempted_at!==null)next='QUEUED';
     store.db.prepare('INSERT INTO fulfillment_holds VALUES(?,?,?,?,1) ON CONFLICT(scope,order_id) DO UPDATE SET active=1,reason=excluded.reason,event_id=excluded.event_id').run(scope,body.order_id,'refund_intercept',eventId);
     store.db.prepare('INSERT INTO lp_intercepts(id,scope,job_id,order_id,event_id,message_id,request_text,keyword,success_text,state,next_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
       .run(id,scope,job.id,body.order_id,eventId,eventId,request,'',cfg.features.order_auto_intercept.message||'',next,Date.now(),Date.now());
     store.db.prepare('INSERT INTO lp_refund_intercepts VALUES(?,?,?,?)').run(id,eventId,body.refund_order_id,hash);
     if(!refundCurrent(get(id)))store.db.prepare("UPDATE lp_intercepts SET state='REVIEW' WHERE id=?").run(id);
     store.dirty(scope);store.db.exec('COMMIT');
   }catch(error){store.db.exec('ROLLBACK');throw error;}
   notice(get(id));return true;
 }
 function result(row,value){
   const next=value?.status==='cancelled'?'CANCELLED':value?.status==='pending'?'VERIFYING':value?.status==='review'?'REVIEW':'UNKNOWN';
   patch(row.id,next,value);notice(get(row.id));
 }
 async function tick(){
   if(busy)return false;busy=true;
   try{
     const row=store.db.prepare("SELECT * FROM lp_intercepts WHERE (state IN ('QUEUED','VERIFYING','UNKNOWN') AND next_at<=?) OR (state IN ('SUBMITTING','UNKNOWN') AND native_result IS NOT NULL) OR (state='SUBMITTING' AND updated_at<?) ORDER BY next_at,updated_at LIMIT 1").get(Date.now(),Date.now()-90000);
     if(!row)return false;
     if(row.native_result){result(row,JSON.parse(row.native_result));return true;}
     if(row.state==='SUBMITTING'){patch(row.id,'UNKNOWN',{code:'LP_INTERCEPT_RECEIPT_MISSING'});notice(get(row.id));return true;}
     const identity=store.session(row.scope)?.identity;
     if(!identity){patch(row.id,'REVIEW',{code:'LP_INTERCEPT_SESSION_MISSING'});return true;}
     if(row.state==='QUEUED'){
       const cfg=await business(identity,'config',{});
       if(!policy(row,identity,cfg)||!refundCurrent(row)||store.session(row.scope)?.human){patch(row.id,'REVIEW',{code:'LP_INTERCEPT_NOT_AUTHORIZED'});notice(get(row.id));return true;}
       if(automatic(row)){
         let facts;
         try{facts=await readOrder(identity,row.order_id);}catch{
           store.db.prepare('UPDATE lp_intercepts SET next_at=? WHERE id=?').run(Date.now()+30000,row.id);return true;
         }
         const job=store.db.prepare('SELECT contract FROM lp_fulfillments WHERE id=? AND scope=?').get(row.job_id,row.scope),amount=job&&JSON.parse(job.contract).total_sell_cents;
         if(facts?.status!==2||facts.paid!==true||facts.buyer_verified!==true||facts.order_id!==row.order_id||['platform','tenant_id','shop_id','buyer_id','chat_id'].some(k=>facts.identity?.[k]!==identity[k])||facts.amount_cents!==amount||!refundCurrent(row)||store.session(row.scope)?.human){patch(row.id,'REVIEW',{code:'LP_REFUND_ORDER_UNVERIFIED'});notice(get(row.id));return true;}
       }
       const claimed=store.db.prepare("UPDATE lp_intercepts SET state='SUBMITTING',updated_at=? WHERE id=? AND state='QUEUED' AND attempted_at IS NULL").run(Date.now(),row.id);
       if(!claimed.changes)return true;
       try{result(row,await business(identity,'lp_intercept',{intercept_id:row.id}));}catch{patch(row.id,'UNKNOWN',{});notice(get(row.id));}
     }else{
       store.db.prepare('UPDATE lp_intercepts SET next_at=? WHERE id=?').run(Date.now()+30000,row.id);
       try{result(row,await business(identity,'lp_intercept_poll',{intercept_id:row.id}));}catch{/* Read failure never enables a new cancellation. */}
     }
     return true;
   }finally{busy=false;}
 }
 async function authorize(command){
   const row=get(command.intercept_id),scope=scopeKey(command.identity);
   if(command.notice_kind!=='order_intercept'||!row||row.scope!==scope||row.order_id!==command.order_id||row.state!==command.intercept_state||store.session(scope)?.human)return false;
   const cfg=await business(command.identity,'config',{});
   if(!policy(row,command.identity,cfg)||!copyCurrent(row,cfg)||command.text!==noticeText(row))return false;
   if(row.state==='CANCELLED'){
     const value=await business(command.identity,'lp_intercept_poll',{intercept_id:row.id});
     if(value?.status!=='cancelled')return false;
   }
   const fresh=await business(command.identity,'config',{}),current=get(row.id);
   const saved=store.db.prepare('SELECT body,status FROM commands WHERE id=? AND scope=?').get(command.id,scope);
   return policy(row,command.identity,fresh)&&copyCurrent(row,fresh)
     &&current?.state===row.state&&saved?.status==='running'&&JSON.parse(saved.body).text===command.text&&!store.session(scope)?.human;
 }
 return {handle,observeRefund,tick,authorize};
}
const digestString=value=>createHash('sha256').update(value).digest('hex');
