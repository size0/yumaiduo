import {scopeKey} from './store.mjs';
import {afterSaleHeld} from './order-ownership.mjs';
import {receptionAllowed} from './operator-policy.mjs';
import {manualPaidTerms,manualHash} from './manual-paid-terms.mjs';
import {ensureManualPaid,observeManualPaidOrder,readManualPaidOrder} from './manual-paid-order.mjs';
import {freshOnlyShop} from './fresh-fulfillment.mjs';

const need=(ok,code)=>{if(!ok)throw Error(code);};
const equal=(a,b)=>manualHash(a)===manualHash(b);
const table=(store,name)=>!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const activation=(store,identity,cfg)=>identity.platform==='taobao'?cfg.taobao_trade_epoch:identity.platform==='pinduoduo'?cfg.channel_fulfillment_epoch:freshOnlyShop(identity)&&table(store,'fulfillment_activation')?store.db.prepare('SELECT epoch FROM fulfillment_activation WHERE shop=?').get(JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id]))?.epoch:null;
const millis=v=>typeof v==='number'?v:Date.parse(v);
export function manualPaidBlocked(store,identity,orderId,{operationId,jobId,tradeCommandId}={}){
 const scope=scopeKey(identity),session=store.session(scope);
 if(!session||session.human||afterSaleHeld(store,scope,orderId))return true;
 if([session.state?.price_probe,...(session.state?.probe_history||[])].some(p=>p&&!['failed','cancelled','released','not_started','not_submitted','resolved'].includes(p.status)))return true;
 const peers=store.db.prepare("SELECT scope FROM sessions WHERE json_extract(identity,'$.platform')=? AND json_extract(identity,'$.tenant_id')=? AND json_extract(identity,'$.shop_id')=?").all(identity.platform,identity.tenant_id,identity.shop_id).map(r=>r.scope);
 for(const peer of peers){
  if(peer===scope)continue;
  if(store.db.prepare('SELECT 1 FROM order_links WHERE scope=? AND order_id=?').get(peer,orderId))return true;
  if(table(store,'lp_fulfillments')&&store.db.prepare('SELECT 1 FROM lp_fulfillments WHERE scope=? AND platform_order_id=?').get(peer,orderId))return true;
  if(table(store,'manual_supplier_bindings')&&store.db.prepare('SELECT 1 FROM manual_supplier_bindings WHERE scope=? AND platform_order_id=?').get(peer,orderId))return true;
  if(table(store,'issuance_bindings')&&store.db.prepare("SELECT 1 FROM issuance_bindings WHERE scope=? AND json_extract(contract,'$.platform_order_id')=?").get(peer,orderId))return true;
 }
 for(const [name,column] of [['issuance_bindings','platform_order_id'],['manual_supplier_bindings','platform_order_id']]){
  if(!table(store,name))continue;
  const columns=store.db.prepare(`PRAGMA table_info(${name})`).all().map(x=>x.name);
  if(columns.includes(column)&&store.db.prepare(`SELECT 1 FROM ${name} WHERE scope=? AND ${column}=?`).get(scope,orderId))return true;
  // Both historical schemas store the authoritative order in their contract.
  if(columns.includes('contract')&&store.db.prepare(`SELECT 1 FROM ${name} WHERE scope=? AND json_extract(contract,'$.platform_order_id')=?`).get(scope,orderId))return true;
 }
 if(table(store,'lp_fulfillments')&&store.db.prepare('SELECT 1 FROM lp_fulfillments WHERE scope=? AND platform_order_id=? AND id!=?').get(scope,orderId,jobId||''))return true;
 if(table(store,'taobao_trade_commands'))for(const trade of store.db.prepare("SELECT * FROM taobao_trade_commands WHERE scope=? AND order_id=? AND status IN ('pending','running','unknown','succeeded')").all(scope,orderId)){
  const body=JSON.parse(trade.body||'{}');
  if(tradeCommandId===trade.id&&trade.kind==='ship_order'&&['pending','running'].includes(trade.status)&&body.manual_paid_contract_id===operationId&&body.payload?.manual_paid_contract_id===operationId&&body.payload?.order_id===orderId&&equal(body.identity,identity))continue;
  return true;
 }
 if(table(store,'taobao_paid_orders')&&store.db.prepare("SELECT 1 FROM taobao_paid_orders WHERE scope=? AND order_id=?").get(scope,orderId))return true;
 const unresolved=store.db.prepare("SELECT id,type,body,status FROM commands WHERE scope=? AND id!=? AND status IN ('pending','running','unknown','succeeded')").all(scope,operationId||'');
 if(unresolved.some(x=>{const b=JSON.parse(x.body);if(jobId&&b.lp_job_id===jobId)return false;return b.order_id===orderId&&['reprice','payment_contract','ship'].includes(x.type)||x.status==='unknown'&&(!b.task_id||b.task_id===session.state?.task_id)&&['reprice','payment_contract','ship','image'].includes(x.type)||b.order_id===orderId&&['issuance','lp_ticket','lp_ready'].includes(b.notice_kind);}))return true;
 for(const name of ['order_facts','manual_order_observations']){
  if(!table(store,name))continue;
  const r=store.db.prepare(`SELECT body FROM ${name} WHERE scope=? AND order_id=?`).get(scope,orderId),f=r&&JSON.parse(r.body);
  if(f&&(f.after_sale_pending||[3,4,5,6].includes(f.status)))return true;
 }
 return false;
}
export function manualContractRecord(store,identity,operationId){
 if(!table(store,'manual_paid_contracts'))return null;
 const row=store.db.prepare('SELECT body FROM manual_paid_contracts WHERE id=? AND scope=?').get(operationId,scopeKey(identity));
 return row?JSON.parse(row.body):null;
}
export function manualContractCurrent(store,identity,operationId,{jobId,tradeCommandId,now=Date.now()}={}){
 const record=manualContractRecord(store,identity,operationId);if(!record)return false;
 try{
  const state=store.session(scopeKey(identity))?.state;
  if(state?.task_id!==record.terms.task_id||state.requirement_version!==record.terms.requirement_version||state.manual_ticket_context?.status==='verified'||state.manual_ticket_observation?.status==='verified')return false;
  const f=readManualPaidOrder(store,identity,record.order_id,now),op=store.db.prepare("SELECT body,receipt,status FROM commands WHERE id=? AND scope=? AND type='payment_contract'").get(operationId,scopeKey(identity));
  const link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scopeKey(identity),record.order_id);
  return op?.status==='succeeded'&&link?.operation_id===operationId&&manualHash(JSON.parse(op.body))===record.operation_sha256&&manualHash(JSON.parse(op.receipt))===record.receipt_sha256
   &&f.amount_cents===record.terms.amount_cents&&f.created_at===record.payment.created_at&&f.paid_at===record.payment.paid_at
   &&Date.parse(f.created_at)>=record.terms.epoch&&!manualPaidBlocked(store,identity,record.order_id,{operationId,jobId,tradeCommandId});
 }catch{return false;}
}
export function manualContractEnabled(store,identity,operationId,cfg,jobId){
 const record=manualContractRecord(store,identity,operationId);
 if(!record||!receptionAllowed(identity,cfg)||cfg.features?.ticket_release?.mode!=='自动')return false;
 const activeEpoch=activation(store,identity,cfg);
 return activeEpoch===record.platform_epoch&&(identity.platform!=='taobao'||cfg.trade_capabilities?.automatic_purchase===true)&&manualContractCurrent(store,identity,operationId,{jobId});
}

/** All callbacks run under Service's existing scope/maintenance lock. */
export function createManualPaidHandoff({store,configuration,refreshOrder,refreshHistory,quote,queue,now=Date.now}){
 const epoch=ensureManualPaid(store,now());
 const observeOfficialPayment=(identity,input)=>observeManualPaidOrder(store,identity,input,now());
 async function associate({identity,order_id,event_id}){
  const scope=scopeKey(identity),id='manual-paid:'+manualHash([identity.platform,identity.tenant_id,identity.shop_id,order_id]);
  if(manualContractRecord(store,identity,id))return {status:'associated',operation_id:id,duplicate:true};
  const source=store.db.prepare('SELECT body,created,status FROM events WHERE id=? AND scope=?').get(event_id,scope);
  need(source&&source.created>=epoch,'MANUAL_PAID_NEW_SOURCE_REQUIRED');
  const sourceBody=JSON.parse(source.body);
  need(equal(sourceBody.identity,identity)&&sourceBody.message?.order_id===order_id,'MANUAL_PAID_SOURCE_ORDER_REQUIRED');
  let deliveryEventId=event_id;
  if(identity.platform!=='xianyu'){
   deliveryEventId=sourceBody.message.source_event_id;
   const delivery=typeof deliveryEventId==='string'&&store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(deliveryEventId,scope),d=delivery&&JSON.parse(delivery.body);
   need(d&&equal(d.identity,identity)&&d.message&&typeof d.message.id==='string'&&d.message.id&&!d.message.kind&&!d.message.origin&&(identity.platform!=='pinduoduo'||typeof d.message.reply_consumer_id==='string'&&d.message.reply_consumer_id),'MANUAL_PAID_DELIVERY_SOURCE_REQUIRED');
  }
  const cfg=await configuration(identity);
  need(receptionAllowed(identity,cfg)&&cfg.features?.ticket_release?.mode==='自动'&&(!['taobao'].includes(identity.platform)||cfg.trade_capabilities?.automatic_purchase===true),'MANUAL_PAID_FULFILLMENT_DISABLED');
  await refreshOrder(identity,order_id);
  let payment=readManualPaidOrder(store,identity,order_id,now());
  need(Date.parse(payment.created_at)>=epoch,'MANUAL_PAID_PRE_CUTOVER');
  await refreshHistory(identity);
  const session=store.session(scope);let state=session?.state;
  need(!manualPaidBlocked(store,identity,order_id),'MANUAL_PAID_ALREADY_HANDLED');
  let terms=manualPaidTerms(state,identity,payment,epoch,now());need(terms,'MANUAL_PAID_COMPLETE_TERMS_REQUIRED');
  let stateHash=manualHash(state);const sourceHash=manualHash(sourceBody);
  const eventRevision=()=>manualHash(store.db.prepare('SELECT id,created,body FROM events WHERE scope=? ORDER BY created DESC,rowid DESC LIMIT 1').get(scope));
  const revision=eventRevision();
  const result=await quote(identity,{request:structuredClone(state.request),scene:terms.scene});
  const reference=result?.quote?.supplier_contract_reference;
  need(typeof reference==='string'&&reference,'MANUAL_PAID_SUPPLIER_QUOTE_REQUIRED');
  const saved=store.getReference(scope,reference),{kind,...original}=saved||{};
  need(kind==='liangpiao_supplier_contract'&&equal(original.identity,identity)&&original.provider==='LIANGPIAO','MANUAL_PAID_CONTRACT_SCOPE_INVALID');
  const seats=original.seats,seatIds=seats?.map(s=>JSON.stringify([s.rowNo,s.colNo,String(s.areaId??'')]));
  need(Array.isArray(seats)&&seats.length===terms.quantity&&original.quantity===terms.quantity&&new Set(seatIds).size===terms.quantity
   &&equal(seats.map(s=>s.seatNo).sort(),[...terms.names].sort())&&String(original.showtime_id)===terms.scene.showtime_id&&String(original.cinema_id)===terms.scene.cinema_id&&String(original.movie_id)===terms.scene.movie_id&&Date.parse(original.start_time)===terms.scene.start_time_ms,'MANUAL_PAID_CONTRACT_TERMS_CHANGED');
  need(Number.isSafeInteger(original.supplier_cost_cents)&&original.supplier_cost_cents>0&&original.supplier_cost_cents<=payment.amount_cents
   &&Number.isSafeInteger(original.pricing_cost_cents)&&original.pricing_cost_cents<=payment.amount_cents&&Date.parse(original.expires_at)>now(),'MANUAL_PAID_COST_OR_QUOTE_INVALID');
  need(manualHash(store.session(scope)?.state)===stateHash&&eventRevision()===revision,'MANUAL_PAID_CONTEXT_CHANGED');
  await refreshHistory(identity);
  state=store.session(scope)?.state;
  const checked=manualPaidTerms(state,identity,payment,epoch,now());
  const stable=t=>t&&Object.fromEntries(['identity','task_id','requirement_version','image_message_id','human_message_id','human_text','human_at','order_id','amount_cents','quantity','names','scene','epoch'].map(k=>[k,t[k]]));
  need(checked&&equal(stable(checked),stable(terms)),'MANUAL_PAID_CONTEXT_CHANGED');terms=checked;stateHash=manualHash(state);
  const latestCfg=await configuration(identity);
  need(receptionAllowed(identity,latestCfg)&&latestCfg.features?.ticket_release?.mode==='自动'&&(identity.platform!=='taobao'||latestCfg.trade_capabilities?.automatic_purchase===true),'MANUAL_PAID_FULFILLMENT_DISABLED');
  const platformEpoch=activation(store,identity,latestCfg);
  need(identity.platform==='xianyu'&&!freshOnlyShop(identity)||Number.isFinite(millis(platformEpoch))&&Date.parse(payment.created_at)>=millis(platformEpoch),'MANUAL_PAID_PLATFORM_ACTIVATION_REQUIRED');
  store.db.exec('BEGIN IMMEDIATE');
  try{
   need(manualHash(store.session(scope)?.state)===stateHash&&eventRevision()===revision&&!manualPaidBlocked(store,identity,order_id),'MANUAL_PAID_CONTEXT_CHANGED');
   need(Date.parse(original.expires_at)>now(),'MANUAL_PAID_COST_OR_QUOTE_INVALID');
   const event=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(event_id,scope);
   need(event&&manualHash(JSON.parse(event.body))===sourceHash,'MANUAL_PAID_SOURCE_CHANGED');
   const latest=readManualPaidOrder(store,identity,order_id,now());need(['order_id','amount_cents','created_at','paid_at','status'].every(k=>latest[k]===payment[k])&&equal(latest.identity,payment.identity),'MANUAL_PAID_PAYMENT_CHANGED');payment=latest;
   need(!store.db.prepare('SELECT 1 FROM order_links WHERE scope=? AND order_id=?').get(scope,order_id),'MANUAL_PAID_EXISTING_LINK');
   const contract={...original,total_sell_cents:payment.amount_cents,allow_seat_change:false,manual_pricing_base_reference:reference,manual_paid_contract_id:id};
   const contractReference=store.reference(scope,'liangpiao_supplier_contract',contract);
   const option={label:'MANUAL',quantity:terms.quantity,names:terms.names,seat_ids:seatIds,total_price_cents:payment.amount_cents,unit_price_cents:payment.amount_cents/terms.quantity,quote:{...result.quote,total_price_cents:payment.amount_cents,supplier_contract_reference:contractReference}};
   const offer={offer_id:id,provider:'liangpiao',status:'manual_paid_contract',task_id:terms.task_id,requirement_version:terms.requirement_version,showtime_id:terms.scene.showtime_id,created_at:new Date(now()).toISOString(),expires_at:original.expires_at,show:{cinema_id:terms.scene.cinema_id,cinema_name:terms.scene.cinema_name,film_name:terms.scene.movie_name,start_time_ms:terms.scene.start_time_ms,hall_name:terms.scene.hall_name},options:[option]};
   const body={identity,order_id,provider:'liangpiao',target_amount_cents:payment.amount_cents,offer_id:id,frozen_offer:offer,option:'MANUAL',seat_ids:seatIds,payment_evidence:payment,association_kind:'verified_manual_paid_terms',manual_paid_contract_id:id};
   const receipt={status:'succeeded',kind:'verified_platform_payment',price_change_executed:false,order_id,amount_cents:payment.amount_cents,paid_at:payment.paid_at,observed_at:payment.observed_at};
   const raw=store.db.prepare('SELECT raw FROM manual_paid_observations WHERE scope=? AND order_id=?').get(scope,order_id);
   const record={version:1,identity,order_id,terms,payment,event_id,delivery_event_id:deliveryEventId,platform_epoch:platformEpoch,source_sha256:sourceHash,
    original_payment_raw:JSON.parse(raw.raw),terms_evidence:{conversation_observation:state.conversation_observation,task_image:state.task_image,recognition:state.recognition,request:state.request,extractions:state.extractions,manual_paid_image_reviews:state.manual_paid_image_reviews||[]},
    original_contract_reference:reference,original_contract_sha256:manualHash(original),contract_reference:contractReference,operation_sha256:manualHash(body),receipt_sha256:manualHash(receipt)};
   store.db.prepare('INSERT INTO manual_paid_contracts VALUES(?,?,?,?)').run(id,scope,order_id,JSON.stringify(record));
   store.db.prepare("INSERT INTO commands VALUES(?,?,?,?,?,'succeeded',?,?)").run(id,scope,event_id,'payment_contract',JSON.stringify(body),JSON.stringify(receipt),now());
   store.db.prepare('INSERT INTO order_links VALUES(?,?,?)').run(scope,order_id,id);store.dirty(scope);
   const job=queue?.(identity,id,latestCfg);
   need(!queue||job&&typeof job.id==='string'&&job.state==='QUEUED','MANUAL_PAID_QUEUE_REQUIRED');
   store.db.exec('COMMIT');return {status:'associated',operation_id:id,duplicate:false,...(job?{job_id:job.id}:{})};
  }catch(error){store.db.exec('ROLLBACK');throw error;}
 }
 return {epoch,observeOfficialPayment,associate,read:(identity,id)=>readManualPaidOrder(store,identity,id,now())};
}
