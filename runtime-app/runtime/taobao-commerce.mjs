import {ensureTerminalOrders,recordTerminal} from './terminal-orders.mjs';
import {scopeKey,checkIdentity} from './store.mjs';
import {receptionAllowed} from './operator-policy.mjs';
import {selectOrderObservation,activeConversationOrderId,newInquiryApproved} from './order-context.mjs';
import {ensureOrderEvents,afterSaleHeld} from './order-ownership.mjs';
import {canonical,tbHash,requireTb,verifyTaobaoOrder,refreshTaobaoOrder,observeTaobaoOrder,verifyManualTaobaoOrder} from './taobao-order-facts.mjs';
import {manualContractRecord,manualContractCurrent} from './manual-paid-handoff.mjs';
import {observeManualPaidOrder} from './manual-paid-order.mjs';

const same=(a,b)=>canonical(a)===canonical(b);
const validId=v=>typeof v==='string'&&/^[1-9]\d{0,29}$/.test(v);
const fresh=f=>Number.isFinite(Date.parse(f?.observed_at))&&Date.now()-Date.parse(f.observed_at)>=-2000&&Date.now()-Date.parse(f.observed_at)<=30000;
const active=(store,i,cfg,orderId)=>receptionAllowed(i,cfg)&&!store.session(scopeKey(i))?.human&&(!orderId||!afterSaleHeld(store,scopeKey(i),orderId));
const allowedBinding=(b,i)=>b?.platform==='taobao'&&b.enabled===true&&['platform','tenant_id','shop_id'].every(k=>b[k]===i[k])&&Array.isArray(b.allowed_buyer_ids)&&b.allowed_buyer_ids.some(x=>x==='*'||x===i.buyer_id);
const TRADE_KIND='taobao-top-v1';
function deliveryProof(e,i,orderId,amount){
 const job='lp:'+tbHash([i.platform,i.tenant_id,i.shop_id,orderId]);
 if(!e||!e.delivered||e.auto_ship_enabled!==true||e.delivery_kind!=='lp_pickup_link_ready'||!same(e.identity,i)||e.order_id!==orderId||e.amount_cents!==amount||e.lp_job_id!==job||e.progress_command_id!=='lp-progress:'+job||e.ready_command_id!=='lp-ready:'+job||e.source_command_id!==e.ready_command_id||typeof e.progress_message_id!=='string'||!e.progress_message_id||typeof e.ready_message_id!=='string'||!e.ready_message_id||e.progress_message_id===e.ready_message_id||e.message_id!==e.ready_message_id||typeof e.pickup_link!=='string'||!/^https:\/\/[^\s]+$/.test(e.pickup_link))return null;
 return tbHash(Object.fromEntries(['identity','order_id','amount_cents','delivery_kind','lp_job_id','progress_command_id','ready_command_id','source_command_id','progress_message_id','ready_message_id','pickup_link'].map(k=>[k,e[k]])));
}

export function createTaobaoCommerce({store,business,onPaid,ticketEvidence,manualOrders,observeOfficialPayment}){
 ensureOrderEvents(store);
 store.db.exec(`CREATE TABLE IF NOT EXISTS taobao_order_observations(scope TEXT NOT NULL,order_id TEXT NOT NULL,facts TEXT NOT NULL,PRIMARY KEY(scope,order_id));
 CREATE TABLE IF NOT EXISTS taobao_order_terms(id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,card_id TEXT NOT NULL UNIQUE,body TEXT NOT NULL,UNIQUE(scope,order_id));
 CREATE TABLE IF NOT EXISTS taobao_trade_commands(id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,receipt TEXT,created INTEGER NOT NULL,UNIQUE(scope,order_id,kind));
 CREATE TABLE IF NOT EXISTS taobao_paid_orders(id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,queue_state TEXT NOT NULL,UNIQUE(scope,order_id));`);
 store.db.exec('CREATE TABLE IF NOT EXISTS taobao_order_refresh_requests(id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL);');
 store.db.exec('CREATE TABLE IF NOT EXISTS taobao_trade_resolutions(command_id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);');
 store.db.exec('CREATE TABLE IF NOT EXISTS taobao_order_read_demands(scope TEXT NOT NULL,order_id TEXT NOT NULL,requested_at INTEGER NOT NULL,PRIMARY KEY(scope,order_id));');
 const configuration=async i=>{const c=await business(i,'config',{});return {...(c.values||c),channel_allowed_buyers:c.channel_allowed_buyers};};
 const observation=(i,id)=>{const r=store.db.prepare('SELECT facts FROM taobao_order_observations WHERE scope=? AND order_id=?').get(checkIdentity(i),id);return r?JSON.parse(r.facts):null;};
 const terms=(i,id)=>{const r=store.db.prepare('SELECT body FROM taobao_order_terms WHERE scope=? AND order_id=?').get(checkIdentity(i),id);return r?JSON.parse(r.body):null;};
 function manualTerms(i,id,tradeCommandId){
  const operation='manual-paid:'+tbHash([i.platform,i.tenant_id,i.shop_id,id]),job='lp:'+tbHash([i.platform,i.tenant_id,i.shop_id,id]);
  const record=manualContractRecord(store,i,operation);if(!record||!manualContractCurrent(store,i,operation,{jobId:job,tradeCommandId}))return null;
  const raw=record.original_payment_raw;
  const f=verifyManualTaobaoOrder(raw.raw.binding,{...i,observed_at:raw.observed_at,order_read:raw.raw.order_read,order_top:raw.raw.order_top},Date.parse(raw.observed_at));
  requireTb(f.order_id===id&&f.paid&&f.status==='WAIT_SELLER_SEND_GOODS'&&!f.after_sale_pending&&f.amount_cents===record.terms.amount_cents,'TB_MANUAL_ORIGINAL_PAYMENT_REQUIRED');
  return {identity:i,order_id:id,manual_paid_contract_id:operation,delivery_event_id:record.delivery_event_id,provider:'liangpiao',
   target_amount_cents:record.terms.amount_cents,expected_product:f.product,expected_trade_identity:f.expected_trade_identity,epoch:record.platform_epoch,enrolled:true};
 }
 function manualObservation(i,id,precheck,binding){
  const raw=JSON.parse(store.db.prepare('SELECT raw FROM manual_paid_observations WHERE scope=? AND order_id=?').get(checkIdentity(i),id)?.raw||'null');
  requireTb(raw,'TB_MANUAL_PAYMENT_REQUIRED');
  const value=precheck?{...raw,observed_at:precheck.observed_at,raw:{...raw.raw,order_top:precheck}}:raw;
  const prior={identity:i,order_id:id};
  const f=verifyManualTaobaoOrder(binding||raw.raw.binding,{...i,observed_at:value.observed_at,order_read:value.raw.order_read,order_top:value.raw.order_top},Date.now(),{readonlyTarget:prior});
  requireTb(f.order_id===id&&same(f.identity,i),'TB_MANUAL_ORDER_MISMATCH');return f;
 }
 function read(identity,id){
  const scope=checkIdentity(identity);if(!id)return {status:'references',order_ids:store.db.prepare('SELECT order_id FROM taobao_order_observations WHERE scope=? LIMIT 100').all(scope).map(r=>r.order_id)};
  const f=observation(identity,id);requireTb(f,'TB_FRESH_TOP_REQUIRED');
  const facts=readFacts(identity,id,f);
  if(!fresh(facts)){store.db.prepare('INSERT INTO taobao_order_read_demands VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET requested_at=excluded.requested_at').run(scope,id,Date.now());throw Error('TB_FRESH_TOP_REQUIRED');}
  return facts;
 }
 function readFacts(identity,id,f){
  const scope=checkIdentity(identity),paid=store.db.prepare('SELECT id,body FROM taobao_paid_orders WHERE scope=? AND order_id=?').get(scope,id),proof=paid?JSON.parse(paid.body):null;
  const facts={identity:f.identity,order_id:id,buyer_verified:true,status:f.status_code,platform_status:f.status,paid:f.paid,unpaid:f.unpaid,paid_at:f.paid_at,observed_at:f.observed_at,amount_cents:f.amount_cents,after_sale_pending:f.after_sale_pending||afterSaleHeld(store,scope,id),payment_evidence_id:paid?.id||null,payment_policy_verified:!!proof&&f.paid&&!f.after_sale_pending&&proof.actual_paid_cents===f.amount_cents&&proof.target_amount_cents===f.amount_cents,verified_quote_amount_cents:proof?.target_amount_cents??null};
  const shipped=store.db.prepare("SELECT * FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind='ship_order' AND status='succeeded'").get(scope,id);
  if(!shipped?.receipt||f.after_sale_pending||f.status==='TRADE_CLOSED')return facts;
  const body=JSON.parse(shipped.body),ack=JSON.parse(shipped.receipt);
  if(!same(body.identity,identity)||ack.status!=='CONFIRMED'||ack.platform_order_id!==id||ack.amount_cents!==body.payload.expected_amount_cents||ack.amount_cents!==facts.amount_cents||!['WAIT_BUYER_CONFIRM_GOODS','TRADE_FINISHED'].includes(ack.platform_status)||Date.parse(ack.observed_at)<Date.parse(f.observed_at))return facts;
  return {...facts,status:ack.platform_status==='TRADE_FINISHED'?4:3,platform_status:ack.platform_status,paid:true,unpaid:false,observed_at:ack.observed_at,observation_source:'native_ship_top_readback',source_command_id:shipped.id,source_receipt_sha256:tbHash(ack)};
 }
 function frozenTerms(f,cfg){
  const scope=checkIdentity(f.identity);
  const cards=store.db.prepare("SELECT * FROM commands WHERE scope=? AND type='goods_card' AND status='succeeded' AND json_extract(body,'$.quote_id')=? LIMIT 2").all(scope,f.quote_id);
  requireTb(cards.length===1,'TB_EXACT_ACK_CARD_REQUIRED');const row=cards[0],card=JSON.parse(row.body),ack=JSON.parse(row.receipt||'{}');
  requireTb(same(card.identity,f.identity)&&ack.status==='succeeded'&&typeof ack.message_id==='string'&&ack.message_id,'TB_CARD_ACK_REQUIRED');
  const ackAt=Date.parse(ack.observed_at);requireTb(Number.isFinite(ackAt)&&ackAt>=row.created-2000&&f.created_at>=ackAt-2000,'TB_ORDER_BEFORE_CARD');
  const source=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(row.event_id,scope);requireTb(source,'TB_CARD_EVENT_REQUIRED');
  requireTb(same(JSON.parse(source.body).identity,f.identity),'TB_CARD_SOURCE_SCOPE_MISMATCH');
  const archived=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(scope,card.offer_id),offer=archived?JSON.parse(archived.body):null;
  const option=offer?.options?.find(o=>o.label===card.option),target=card.buyer_total_fen??card.total_fen;
  requireTb(offer&&offer.status==='delivered'&&['liangpiao','wanda'].includes(offer.provider)&&option&&Number.isSafeInteger(target)&&target>0&&option.total_price_cents===target&&option.quantity===card.ticket_count&&offer.requirement_version===card.requirement_version,'TB_FROZEN_OFFER_REQUIRED');
  const payload=card.payload,product=offer.purchase_product;
  requireTb(payload&&product&&same(f.product,{goods_id:payload.goods_id,sku_id:payload.sku_id,purchase_quantity:payload.purchase_quantity})&&product.goods_id===payload.goods_id&&product.sku_id===payload.sku_id&&payload.quote_id===f.quote_id&&payload.card_note===f.quote_id,'TB_CARD_PRODUCT_MISMATCH');
  requireTb(!card.channel_settlement&&!option.channel_settlement,'TB_FOREIGN_SETTLEMENT_REJECTED');
  const end=offer.provider==='wanda'||f.paid?offer.show?.start_time_ms:Date.parse(offer.expires_at);
  requireTb(Number.isFinite(end)&&f.created_at<end&&(!f.paid_at||Date.parse(f.paid_at)<=end),'TB_ORDER_OUTSIDE_OFFER');
  const epoch=typeof cfg.taobao_trade_epoch==='string'&&/T.*(?:Z|[+-]\d\d:\d\d)$/.test(cfg.taobao_trade_epoch)?Date.parse(cfg.taobao_trade_epoch):NaN;
  return {identity:f.identity,order_id:f.order_id,quote_id:f.quote_id,card_id:row.id,card_event_id:row.event_id,card_ack:ack,provider:offer.provider,frozen_offer:offer,option:option.label,
   target_amount_cents:target,seat_ids:option.seat_ids,expected_product:f.product,expected_trade_identity:f.expected_trade_identity,epoch:Number.isFinite(epoch)?cfg.taobao_trade_epoch:null,enrolled:Number.isFinite(epoch)&&f.created_at>=epoch&&row.created>=epoch&&ackAt>=epoch};
 }
 function lookupTrade(id){return store.db.prepare('SELECT * FROM taobao_trade_commands WHERE id=?').get(id.startsWith('agent_')?id.slice(6):id);}
 const commandHash=row=>tbHash({id:row.id,scope:row.scope,order_id:row.order_id,kind:row.kind,body:row.body,status:row.status,receipt:row.receipt,created:row.created});
 function recordPaidResolutions(t,f){
  if(!fresh(f)||!f.paid||f.after_sale_pending||f.amount_cents!==t.target_amount_cents)return;
  const scope=checkIdentity(t.identity),paid=store.db.prepare('SELECT id FROM taobao_paid_orders WHERE scope=? AND order_id=?').get(scope,t.order_id);if(!paid)return;
  for(const row of store.db.prepare("SELECT * FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind='reprice_trade' AND status='unknown'").all(scope,t.order_id)){
   const body=JSON.parse(row.body);if(body.contract!==TRADE_KIND||body.card_id!==t.card_id||body.payload.target_amount_cents!==t.target_amount_cents||!same(body.identity,t.identity)||!same(body.expected_product,t.expected_product)||!same({...body.expected_trade_identity,notice_id:f.notice_id},f.expected_trade_identity))continue;
   const proof={command_id:'agent_'+row.id,kind:'reprice_trade',order_id:t.order_id,amount_cents:f.amount_cents,target_amount_cents:t.target_amount_cents,payment_evidence_id:paid.id,source:'official_paid_frozen_target',observed_at:f.observed_at,read_only:true,original_status:'unknown',original_command_sha256:commandHash(row)};
   store.db.prepare('INSERT INTO taobao_trade_resolutions VALUES(?,?,?,?,?) ON CONFLICT(command_id) DO UPDATE SET body=excluded.body').run(row.id,scope,t.order_id,JSON.stringify(proof),Date.now());
  }
 }
 function blockingOperations(t,kind,exceptId=null){
  const scope=checkIdentity(t.identity),allowed=[];
  for(const row of store.db.prepare("SELECT * FROM taobao_trade_commands WHERE scope=? AND order_id=? AND status IN ('pending','running','unknown')").all(scope,t.order_id)){
   if(row.id===exceptId)continue;
   const saved=store.db.prepare('SELECT body FROM taobao_trade_resolutions WHERE command_id=? AND scope=? AND order_id=?').get(row.id,scope,t.order_id),proof=saved?JSON.parse(saved.body):null;
   if(!t.manual_paid_contract_id&&kind==='ship_order'&&row.kind==='reprice_trade'&&row.status==='unknown'&&proof?.read_only===true&&proof.source==='official_paid_frozen_target'&&proof.original_status==='unknown'&&proof.original_command_sha256===commandHash(row)&&proof.amount_cents===t.target_amount_cents&&proof.target_amount_cents===t.target_amount_cents){allowed.push(proof);continue;}
   return {blocked:true,resolutions:[]};
  }return {blocked:false,resolutions:allowed};
 }
 function enqueue(t,f,kind,extra={}){
  const scope=checkIdentity(t.identity),id='taobao-'+kind+':'+tbHash([t.identity,t.order_id]);
  const existing=store.db.prepare('SELECT * FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind=?').get(scope,t.order_id,kind);
  if(existing)return {command_id:'agent_'+existing.id,status:existing.status};
  requireTb(!blockingOperations(t,kind).blocked,'TB_ORDER_OPERATION_UNRESOLVED');
  requireTb(!t.manual_paid_contract_id||kind==='ship_order','TB_MANUAL_REPRICE_FORBIDDEN');
  const payload={order_id:t.order_id,expected_amount_cents:f.amount_cents,...(t.manual_paid_contract_id?{manual_paid_contract_id:t.manual_paid_contract_id}:{quote_id:t.quote_id}),operation_id:id,...(kind==='reprice_trade'?{target_amount_cents:t.target_amount_cents}:{})};
  const end=kind==='ship_order'?Date.now()+300000:t.frozen_offer.provider==='wanda'?t.frozen_offer.show.start_time_ms:Date.parse(t.frozen_offer.expires_at);
  const body={identity:t.identity,contract:TRADE_KIND,kind,payload,source_event_id:JSON.parse(store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(t.manual_paid_contract_id?t.delivery_event_id:t.card_event_id,scope).body).message.id,...(t.manual_paid_contract_id?{manual_paid_contract_id:t.manual_paid_contract_id}:{card_id:t.card_id}),expected_trade_identity:t.expected_trade_identity,expected_product:t.expected_product,expires_at:new Date(Math.min(end,Date.now()+300000)).toISOString(),...extra};
  store.db.prepare("INSERT INTO taobao_trade_commands VALUES(?,?,?,?,?,'pending',NULL,?)").run(id,scope,t.order_id,kind,JSON.stringify(body),Date.now());store.dirty(scope);
  return {command_id:'agent_'+id,status:'pending'};
 }
 async function observe(binding,body,{refresh=false,readonlyTarget}={}){
  if(manualOrders&&!refresh){
   const observed=observeTaobaoOrder(binding,body),scope=checkIdentity(observed.identity);
   observeOfficialPayment?.(observed.identity,{raw:{binding,order_read:body.order_read,order_top:body.order_top},observed_at:body.observed_at});
   let verified;try{verified=verifyTaobaoOrder(binding,body);}catch(error){if(error.message!=='TB_EXPLICIT_QUOTE_REQUIRED'&&error.message!=='TB_QUOTE_REFERENCE_CONFLICT')throw error;}
   const hasCard=verified&&store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='goods_card' AND json_extract(body,'$.quote_id')=? LIMIT 1").get(scope,verified.quote_id);
   if(!terms(observed.identity,observed.order_id)&&!hasCard)return {...manualOrders.observe(observed),payment_verified:false,transactions_authorized:false};
  }
  const f=verifyTaobaoOrder(binding,body,Date.now(),{readonlyTarget}),scope=checkIdentity(f.identity),cfg=await configuration(f.identity);
  requireTb(fresh(f)&&allowedBinding(binding,f.identity),'TB_OBSERVATION_OR_SCOPE_CHANGED');
  const prior=observation(f.identity,f.order_id);
  const old=terms(f.identity,f.order_id),t=old||frozenTerms(f,cfg);
  const cardOwner=store.db.prepare('SELECT scope,order_id FROM taobao_order_terms WHERE card_id=?').get(t.card_id);requireTb(!cardOwner||cardOwner.scope===scope&&cardOwner.order_id===f.order_id,'TB_CARD_ALREADY_LINKED_TO_ANOTHER_ORDER');
  requireTb(t.quote_id===f.quote_id&&same(t.expected_product,f.product)&&same({...t.expected_trade_identity,notice_id:f.notice_id},f.expected_trade_identity),'TB_FROZEN_ORDER_IDENTITY_CHANGED');
  if(f.after_sale_pending)store.db.prepare('INSERT INTO fulfillment_holds VALUES(?,?,?,?,1) ON CONFLICT(scope,order_id) DO UPDATE SET active=1,reason=excluded.reason,event_id=excluded.event_id').run(scope,f.order_id,'TAOBAO_NATIVE_AFTER_SALE','tb-notice:'+tbHash([scope,f.notice_id]));
  ensureTerminalOrders(store);
  if([5,6].includes(f.status_code))recordTerminal(store,f.identity,f.order_id,{status:f.status_code,event_id:'tb-terminal:'+f.notice_id,source:'verified_order_read',observed_at:f.observed_at});
  if(prior&&Date.parse(f.observed_at)<Date.parse(prior.observed_at))return {observed:false,reason:'OLDER_OBSERVATION',order_id:f.order_id,payment_verified:false,transactions_authorized:false};
  requireTb(!prior||Date.parse(f.observed_at)!==Date.parse(prior.observed_at)||same(prior,f),'TB_OBSERVATION_CONFLICT');
  const id='tb-paid:'+tbHash([f.identity,f.order_id]);let payment=null;
  if(f.paid&&!f.after_sale_pending){
   requireTb(f.amount_cents===t.target_amount_cents,'TB_PAID_AMOUNT_MISMATCH');
   payment={...t,payment_evidence_id:id,payment_source:TRADE_KIND,paid_observed_at:f.observed_at,paid_at:f.paid_at,actual_paid_cents:f.amount_cents,paid_native_read:f.native_read,paid_top_snapshot:f.top_readonly_snapshot};
  }
  store.db.exec('BEGIN IMMEDIATE');try{
   store.db.prepare('INSERT OR REPLACE INTO taobao_order_observations VALUES(?,?,?)').run(scope,f.order_id,JSON.stringify(f));
   store.db.prepare('DELETE FROM taobao_order_read_demands WHERE scope=? AND order_id=? AND requested_at<=?').run(scope,f.order_id,Date.parse(f.observed_at));
   store.db.prepare('INSERT OR IGNORE INTO taobao_order_terms VALUES(?,?,?,?,?)').run('tb-order:'+tbHash([f.identity,f.order_id]),scope,f.order_id,t.card_id,JSON.stringify(t));
   if(payment){
    const original=store.db.prepare('SELECT body FROM taobao_paid_orders WHERE id=?').get(id);
    if(original){const first=JSON.parse(original.body);payment={...payment,paid_observed_at:first.paid_observed_at,paid_native_read:first.paid_native_read,paid_top_snapshot:first.paid_top_snapshot};requireTb(same(first,payment),'TB_PAID_TERMS_CHANGED');}
    const queueState=t.enrolled&&t.epoch===cfg.taobao_trade_epoch&&cfg.trade_capabilities?.automatic_purchase===true&&cfg.features?.ticket_release?.mode==='自动'&&t.provider==='liangpiao'&&f.status==='WAIT_SELLER_SEND_GOODS'?'pending':'manual';
    store.db.prepare('INSERT OR IGNORE INTO taobao_paid_orders VALUES(?,?,?,?,?)').run(id,scope,f.order_id,JSON.stringify(payment),queueState);
    const link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,f.order_id);requireTb(!link||link.operation_id===id,'TB_ORDER_LINK_CONFLICT');
    store.db.prepare('INSERT OR IGNORE INTO order_links VALUES(?,?,?)').run(scope,f.order_id,id);
   }
   const facts={identity:f.identity,order_id:f.order_id,buyer_verified:true,status:f.status_code,paid:f.paid,unpaid:f.unpaid,amount_cents:f.amount_cents,observed_at:f.observed_at,paid_at:f.paid_at,after_sale_pending:f.after_sale_pending,payment_evidence_id:payment?id:null,payment_policy_verified:!!payment,verified_quote_amount_cents:t.target_amount_cents};
   store.observeOrder(scope,facts);
   if(f.paid&&[3,4].includes(f.status_code)&&!f.after_sale_pending){
    store.db.prepare("UPDATE taobao_paid_orders SET queue_state='completed' WHERE scope=? AND order_id=? AND queue_state IN ('pending','manual','queued','review')").run(scope,f.order_id);
   }
   if(payment)recordPaidResolutions(t,f);
   const state=store.session(scope)?.state;if(state){selectOrderObservation(state,f.identity,facts,{kind:'platform_order_message',message_id:f.notice_id,received_at:f.occurred_at});if(f.unpaid&&newInquiryApproved(state)&&state.inquiry_context.previous_order_id!==f.order_id&&t.frozen_offer.task_id===state.task_id)state.inquiry_context.awaiting_order=false;store.save(scope,state);}
   store.db.exec('COMMIT');
  }catch(e){store.db.exec('ROLLBACK');throw e;}
  let operation=null;
  if(!refresh&&f.unpaid&&f.trade_type==='fixed'&&f.adjustment_zero&&t.enrolled&&active(store,f.identity,cfg,f.order_id)&&cfg.trade_capabilities?.reprice_trade===true&&f.amount_cents!==t.target_amount_cents){
   requireTb(t.target_amount_cents*100>=f.amount_cents*70,'TB_DISCOUNT_UNSUPPORTED');operation=enqueue(t,f,'reprice_trade');
  }
  return {observed:true,payment_verified:!!payment,order_id:f.order_id,operation,transactions_authorized:false};
 }
 async function assess(commandId,binding,{dispatch=false,precheck}={}){
  let row=lookupTrade(commandId);if(!row||(dispatch?row.status!=='pending':row.status!=='running'))return {allowed:false};
  const body=JSON.parse(row.body),i=body.identity;if(!allowedBinding(binding,i))return {allowed:false};const cfg=await configuration(i);
  row=lookupTrade(commandId);if(!row||(dispatch?row.status!=='pending':row.status!=='running')||!active(store,i,cfg,row.order_id)||cfg.trade_capabilities?.[body.kind]!==true)return {allowed:false};
  const manual=body.manual_paid_contract_id;
  if(manual&&(body.kind!=='ship_order'||binding.manual_paid_shipping_v1!==true))return {allowed:false};
  let t,f;
  try{t=manual?manualTerms(i,row.order_id,row.id):terms(i,row.order_id);f=manual?manualObservation(i,row.order_id,null,binding):observation(i,row.order_id);}catch{return {allowed:false};}
  if(manual&&t?.manual_paid_contract_id!==manual)return {allowed:false};
  if(!dispatch){
   try{
    if(!precheck)return {allowed:false};
    const target=financialTarget(row,body),explicit=precheck.financial_target;
    if(explicit&&!same(explicit,target))return {allowed:false};
    const crossConversation=!same(precheck.scope,f?.native_read?.native_scope);
    if(crossConversation&&!explicit)return {allowed:false};
    f=manual?manualObservation(i,row.order_id,precheck,binding):refreshTaobaoOrder(binding,f,precheck,Date.now(),{allowOtherConversation:!!explicit});
   }catch{return {allowed:false};}
   const prior=manual?manualObservation(i,row.order_id,null,binding):observation(i,row.order_id);if(!prior||Date.parse(f.observed_at)<Date.parse(prior.observed_at))return {allowed:false};
   store.db.exec('BEGIN IMMEDIATE');try{
    store.db.prepare('INSERT INTO taobao_order_observations VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET facts=excluded.facts').run(row.scope,row.order_id,JSON.stringify(f));
    if(f.after_sale_pending)store.db.prepare('INSERT INTO fulfillment_holds VALUES(?,?,?,?,1) ON CONFLICT(scope,order_id) DO UPDATE SET active=1,reason=excluded.reason,event_id=excluded.event_id').run(row.scope,row.order_id,'TAOBAO_TOP_AFTER_SALE','tb-precheck:'+row.id);
    const oldFacts=JSON.parse(store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(row.scope,row.order_id)?.body||'{}');
    store.observeOrder(row.scope,{...oldFacts,identity:i,order_id:f.order_id,buyer_verified:true,status:f.status_code,paid:f.paid,unpaid:f.unpaid,amount_cents:f.amount_cents,observed_at:f.observed_at,paid_at:f.paid_at,after_sale_pending:f.after_sale_pending,payment_policy_verified:oldFacts.payment_policy_verified===true&&f.paid&&!f.after_sale_pending&&f.amount_cents===t?.target_amount_cents});
    store.db.exec('COMMIT');
   }catch(e){store.db.exec('ROLLBACK');throw e;}
  }
  if(!t||!f||!dispatch&&!fresh(f)||f.after_sale_pending||!t.enrolled||t.epoch!==cfg.taobao_trade_epoch||Date.parse(body.expires_at)<=Date.now()||!same(body.expected_product,f.product)||!same({...body.expected_trade_identity,notice_id:f.notice_id},f.expected_trade_identity))return {allowed:false};
  const currentState=store.session(row.scope)?.state;
  if(body.kind==='reprice_trade'&&(!f.unpaid||f.trade_type!=='fixed'||!f.adjustment_zero||f.amount_cents!==body.payload.expected_amount_cents||t.target_amount_cents!==body.payload.target_amount_cents||activeConversationOrderId(currentState||{},i,{})!==row.order_id||newInquiryApproved(currentState||{})&&currentState.inquiry_context.awaiting_order))return {allowed:false};
  if(body.kind==='ship_order'){
   if(!manual)recordPaidResolutions(t,f);
   const e=typeof ticketEvidence==='function'?ticketEvidence(i,row.order_id):null;
   if(cfg.auto_ship!==true||t.provider!=='liangpiao'||cfg.liangpiao_auto_ship!==true||!f.paid||!['WAIT_SELLER_SEND_GOODS','WAIT_BUYER_CONFIRM_GOODS','TRADE_FINISHED'].includes(f.status)||f.amount_cents!==body.payload.expected_amount_cents||!deliveryProof(e,i,row.order_id,f.amount_cents)||deliveryProof(e,i,row.order_id,f.amount_cents)!==body.delivery_evidence_sha256||e.source_command_id!==body.source_command_id)return {allowed:false};
  }
  const blockers=blockingOperations(t,body.kind,row.id);if(blockers.blocked)return {allowed:false};
  return {allowed:true,command_id:'agent_'+row.id,...i,...body.payload,expected_product:body.expected_product,expected_trade_identity:body.expected_trade_identity,financial_target:financialTarget(row,body),readonly_reprice_resolutions:blockers.resolutions};
 }
 function financialTarget(row,body){
  return {source:'frozen-order-top-precheck-v1',command_id:'agent_'+row.id,order_id:row.order_id,native_buyer_id:body.expected_trade_identity.native_buyer_id,native_seller_id:body.expected_trade_identity.native_seller_id,buyer_open_uid:body.expected_trade_identity.buyer_open_uid,expected_product:body.expected_product};
 }
 const claimCursors=new Map();
 async function claim(binding){
  if(binding?.platform!=='taobao'||binding.enabled!==true||!Array.isArray(binding.allowed_buyer_ids))return {ok:true,commands:[]};
  const key=tbHash([binding.platform,binding.tenant_id,binding.shop_id,binding.allowed_buyer_ids]),sql=store.db.prepare(`SELECT c.* FROM taobao_trade_commands c JOIN sessions s ON s.scope=c.scope WHERE c.status='pending' AND c.id>? AND s.human=0
   AND json_extract(c.body,'$.identity.platform')='taobao' AND json_extract(c.body,'$.identity.tenant_id')=? AND json_extract(c.body,'$.identity.shop_id')=?
   AND ('*' IN (SELECT value FROM json_each(?)) OR json_extract(c.body,'$.identity.buyer_id') IN (SELECT value FROM json_each(?)))
   AND julianday(json_extract(c.body,'$.expires_at'))>julianday(?) ORDER BY c.id LIMIT 100`);
  const page=()=>sql.all(claimCursors.get(key)||'',binding.tenant_id,binding.shop_id,JSON.stringify(binding.allowed_buyer_ids),JSON.stringify(binding.allowed_buyer_ids),new Date(Date.now()).toISOString());let rows=page();
  if(!rows.length&&claimCursors.has(key)){claimCursors.delete(key);rows=page();}
  for(const row of rows){claimCursors.set(key,row.id);const body=JSON.parse(row.body),i=body.identity;if(!allowedBinding(binding,i))continue;
   const a=await assess(row.id,binding,{dispatch:true});if(!a.allowed)continue;
   store.db.exec('BEGIN IMMEDIATE');try{
    const changed=store.db.prepare("UPDATE taobao_trade_commands SET status='running' WHERE id=? AND status='pending'").run(row.id);if(!changed.changes){store.db.exec('COMMIT');continue;}
    store.recordDispatchLease('taobao',row.id,row.scope,body.source_event_id,Math.min(Date.now()+300000,Date.parse(body.expires_at)));
    store.db.exec('COMMIT');
   }catch(error){store.db.exec('ROLLBACK');throw error;}
   return {ok:true,commands:[{command_id:'agent_'+row.id,...i,platform_chat_id:i.chat_id.startsWith('buyer:')?null:i.chat_id,session_key:'ch1_'+row.scope,source_event_id:body.source_event_id,type:body.kind,payload:body.payload,expected_trade_identity:body.expected_trade_identity,expected_product:body.expected_product,financial_target:financialTarget(row,body),policy:'TRADE_AUTHORIZED',dedupe_key:'agent_'+row.id,expires_at:body.expires_at}]};
  }return {ok:true,commands:[]};
 }
 function receipt(binding,value){
  const row=lookupTrade(value?.command_id||'');requireTb(row,'TB_TRADE_COMMAND_MISSING');const body=JSON.parse(row.body);
  requireTb(binding?.platform==='taobao'&&['platform','tenant_id','shop_id'].every(k=>binding[k]===body.identity[k])&&['running','unknown','succeeded','failed'].includes(row.status),'TB_RECEIPT_NOT_OWNED');
  requireTb(['CONFIRMED','UNKNOWN','FAILED'].includes(value.status)&&typeof value.evidence_ref==='string'&&value.evidence_ref==='taobao-top:'+value.command_id&&Number.isFinite(Date.parse(value.observed_at))&&value.platform_order_id===row.order_id,'TB_RECEIPT_INVALID');
  if(row.receipt){requireTb(same(JSON.parse(row.receipt),value),'TB_RECEIPT_CONFLICT');return {ok:true,duplicate:true};}
  if(row.status==='unknown')return {ok:true,status:'UNKNOWN',reconciliation_required:true};
  if(value.status==='CONFIRMED')requireTb(value.amount_cents===(body.payload.target_amount_cents??body.payload.expected_amount_cents)&&(body.kind==='reprice_trade'?value.platform_status==='WAIT_BUYER_PAY':['WAIT_BUYER_CONFIRM_GOODS','TRADE_FINISHED'].includes(value.platform_status)),'TB_RECEIPT_PROOF_MISMATCH');
  if(value.status==='CONFIRMED')requireTb(Date.parse(value.observed_at)<=Date.now()+2000&&Date.parse(value.observed_at)>=row.created-2000,'TB_RECEIPT_TIME_INVALID');
  store.db.exec('BEGIN IMMEDIATE');try{
   store.db.prepare('UPDATE taobao_trade_commands SET status=?,receipt=? WHERE id=? AND receipt IS NULL').run(value.status==='CONFIRMED'?'succeeded':value.status==='UNKNOWN'?'unknown':'failed',JSON.stringify(value),row.id);store.dirty(row.scope);
   if(body.kind==='ship_order'&&value.status==='CONFIRMED'){
    store.db.prepare("UPDATE taobao_paid_orders SET queue_state='completed' WHERE scope=? AND order_id=? AND queue_state='queued'").run(row.scope,row.order_id);
    const prior=observation(body.identity,row.order_id);requireTb(prior,'TB_SHIPPING_ORDER_MISSING');
    const facts=readFacts(body.identity,row.order_id,prior);store.observeOrder(row.scope,facts);
    const state=store.session(row.scope)?.state;
    if(state?.order_context?.order_id===row.order_id&&fresh(facts)){selectOrderObservation(state,body.identity,facts,state.order_context.source);store.save(row.scope,state);}
    store.trace(row.scope,null,{type:'taobao_shipping_observed',order_id:row.order_id,source:'native_ship_top_readback',command_id:row.id,status:facts.status});
   }
   store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  return {ok:true,status:value.status};
 }
 const fulfillmentBusy=new Set();
 async function fulfillOne(){
  if(typeof onPaid!=='function')return false;
  for(const row of store.db.prepare("SELECT * FROM taobao_paid_orders WHERE queue_state='pending' LIMIT 100").all()){
   if(fulfillmentBusy.has(row.id))continue;fulfillmentBusy.add(row.id);
   try{const body=JSON.parse(row.body),cfg=await configuration(body.identity),f=observation(body.identity,row.order_id);
    if(!f||!fresh(f)||!f.paid||f.status!=='WAIT_SELLER_SEND_GOODS'||f.after_sale_pending||f.amount_cents!==body.target_amount_cents||!body.enrolled||body.epoch!==cfg.taobao_trade_epoch||!active(store,body.identity,cfg,row.order_id)||cfg.trade_capabilities?.automatic_purchase!==true||cfg.features?.ticket_release?.mode!=='自动'||body.provider!=='liangpiao')continue;
    const changed=store.db.prepare("UPDATE taobao_paid_orders SET queue_state='starting' WHERE id=? AND queue_state='pending'").run(row.id);if(!changed.changes)continue;
    try{await onPaid(body.identity,row.id,structuredClone(body),cfg);store.db.prepare("UPDATE taobao_paid_orders SET queue_state='queued' WHERE id=?").run(row.id);}catch{store.db.prepare("UPDATE taobao_paid_orders SET queue_state='review' WHERE id=?").run(row.id);}
    return true;
   }finally{fulfillmentBusy.delete(row.id);}
  }return false;
 }
 async function queueShipment(identity,orderId){
  const cfg=await configuration(identity),existing=store.db.prepare("SELECT id FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind='ship_order' AND status IN ('pending','running')").get(checkIdentity(identity),orderId);
  const t=terms(identity,orderId)||manualTerms(identity,orderId,existing?.id),f=t?.manual_paid_contract_id?manualObservation(identity,orderId):observation(identity,orderId),e=typeof ticketEvidence==='function'?ticketEvidence(identity,orderId):null;
  requireTb(!t?.manual_paid_contract_id||t.epoch===cfg.taobao_trade_epoch,'TB_MANUAL_EPOCH_CHANGED');
  requireTb(t&&active(store,identity,cfg,orderId)&&cfg.trade_capabilities?.ship_order===true&&cfg.auto_ship===true&&t.provider==='liangpiao'&&cfg.liangpiao_auto_ship===true&&f.paid&&!f.after_sale_pending&&f.amount_cents===t.target_amount_cents&&deliveryProof(e,identity,orderId,f.amount_cents),'TB_TICKET_DELIVERY_PROOF_REQUIRED');
  requireTb(f.status==='WAIT_SELLER_SEND_GOODS','TB_ALREADY_SHIPPED_OR_NOT_PAID');return enqueue(t,f,'ship_order',{source_command_id:e.source_command_id,delivery_evidence_sha256:deliveryProof(e,identity,orderId,f.amount_cents)});
 }
 function recover(){store.db.exec("UPDATE taobao_trade_commands SET status='unknown' WHERE status='running';UPDATE taobao_paid_orders SET queue_state='review' WHERE queue_state='starting';");}
 function validateReader(binding,nativeScope){
  requireTb(binding?.platform==='taobao'&&binding.enabled===true&&nativeScope&&validId(nativeScope.seller_id)&&typeof nativeScope.seller_nick==='string'&&nativeScope.seller_nick,'TB_REFRESH_SCOPE_INVALID');
 }
 const refreshCursors=new Map();
 function manualRefreshNeeded(binding,nativeScope,now){
  if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='manual_paid_contracts'").get())return null;
  const cursorKey='manual:'+tbHash([binding.tenant_id,binding.shop_id,binding.allowed_buyer_ids,nativeScope.seller_id,nativeScope.seller_nick]);
  const sql=store.db.prepare(`SELECT m.id,m.scope,m.order_id,m.body,o.raw,o.body observation FROM manual_paid_contracts m JOIN manual_paid_observations o ON o.scope=m.scope AND o.order_id=m.order_id JOIN sessions s ON s.scope=m.scope
   WHERE m.id>? AND s.human=0 AND json_extract(m.body,'$.identity.platform')='taobao' AND json_extract(m.body,'$.identity.tenant_id')=? AND json_extract(m.body,'$.identity.shop_id')=?
   AND json_extract(o.body,'$.status')=2 AND json_extract(o.body,'$.after_sale_pending')=0 ORDER BY m.id LIMIT 100`);
  const page=()=>sql.all(refreshCursors.get(cursorKey)||'',binding.tenant_id,binding.shop_id);let rows=page();
  if(!rows.length&&refreshCursors.has(cursorKey)){refreshCursors.delete(cursorKey);rows=page();}
  for(const row of rows){
   refreshCursors.set(cursorKey,row.id);const record=JSON.parse(row.body),i=record.identity,raw=JSON.parse(row.raw),scope=raw.raw.order_read?.native_scope;
   if(!allowedBinding(binding,i)||scope?.seller_id!==nativeScope.seller_id||scope?.seller_nick!==nativeScope.seller_nick||now-Date.parse(raw.observed_at)<15000)continue;
   if(store.db.prepare('SELECT 1 FROM taobao_order_refresh_requests WHERE scope=? AND order_id=? AND created>?').get(row.scope,row.order_id,now-30000))continue;
   const id='tb-read:'+tbHash([row.scope,row.order_id,Math.floor(now/30000)]),body={identity:i,native_scope:nativeScope,manual_paid_contract_id:row.id,terms_sha256:tbHash(record)};
   if(!store.db.prepare("INSERT OR IGNORE INTO taobao_order_refresh_requests VALUES(?,?,?,?,'requested',?)").run(id,row.scope,row.order_id,JSON.stringify(body),now).changes)continue;
   return {ok:true,readonly:true,orders:[{request_id:id,order_id:row.order_id}]};
  }return null;
 }
 function refreshNeeded(binding,nativeScope){
  validateReader(binding,nativeScope);const now=Date.now();
  requireTb(Array.isArray(binding.allowed_buyer_ids),'TB_REFRESH_SCOPE_INVALID');
  const manual=manualRefreshNeeded(binding,nativeScope,now);if(manual)return manual;
  const key=tbHash([binding.tenant_id,binding.shop_id,binding.allowed_buyer_ids,nativeScope.seller_id,nativeScope.seller_nick]),sql=store.db.prepare(`SELECT o.scope||':'||o.order_id cursor_id,o.scope,o.order_id,o.facts FROM taobao_order_observations o JOIN sessions s ON s.scope=o.scope WHERE o.scope||':'||o.order_id>? AND json_extract(s.identity,'$.platform')='taobao' AND json_extract(s.identity,'$.tenant_id')=? AND json_extract(s.identity,'$.shop_id')=?
   AND ('*' IN (SELECT value FROM json_each(?)) OR json_extract(s.identity,'$.buyer_id') IN (SELECT value FROM json_each(?)))
   AND json_extract(o.facts,'$.native_read.native_scope.seller_id')=? AND json_extract(o.facts,'$.native_read.native_scope.seller_nick')=? AND
   (EXISTS(SELECT 1 FROM taobao_paid_orders p WHERE p.scope=o.scope AND p.order_id=o.order_id AND p.queue_state!='completed')
    OR EXISTS(SELECT 1 FROM taobao_trade_commands c WHERE c.scope=o.scope AND c.order_id=o.order_id AND (c.status='running' OR c.status='pending' AND julianday(json_extract(c.body,'$.expires_at'))>julianday(?)))
    OR EXISTS(SELECT 1 FROM taobao_order_read_demands d WHERE d.scope=o.scope AND d.order_id=o.order_id)
    OR EXISTS(SELECT 1 FROM taobao_trade_commands c WHERE c.scope=o.scope AND c.order_id=o.order_id AND c.kind='ship_order' AND c.status='succeeded' AND json_extract(o.facts,'$.status') NOT IN ('WAIT_BUYER_CONFIRM_GOODS','TRADE_FINISHED','TRADE_CLOSED') AND julianday(json_extract(c.receipt,'$.observed_at'))>=julianday(json_extract(o.facts,'$.observed_at')))
    OR (json_extract(o.facts,'$.unpaid')=1 AND EXISTS(SELECT 1 FROM taobao_order_terms t WHERE t.scope=o.scope AND t.order_id=o.order_id AND json_extract(t.body,'$.enrolled')=1 AND json_extract(t.body,'$.frozen_offer.show.start_time_ms')>? )))
   ORDER BY cursor_id LIMIT 100`);
  const page=()=>sql.all(refreshCursors.get(key)||'',binding.tenant_id,binding.shop_id,JSON.stringify(binding.allowed_buyer_ids),JSON.stringify(binding.allowed_buyer_ids),nativeScope.seller_id,nativeScope.seller_nick,new Date(now).toISOString(),now);let candidates=page();
  if(!candidates.length&&refreshCursors.has(key)){refreshCursors.delete(key);candidates=page();}
  for(const candidate of candidates){
   refreshCursors.set(key,candidate.cursor_id);
   const f=JSON.parse(candidate.facts),i=f.identity,scope=candidate.scope;if(!allowedBinding(binding,i))continue;const t=terms(i,candidate.order_id);if(!t||f.native_read?.native_scope.seller_id!==nativeScope.seller_id||f.native_read.native_scope.seller_nick!==nativeScope.seller_nick||now-Date.parse(f.observed_at)<15000)continue;
   if(store.db.prepare('SELECT 1 FROM taobao_order_refresh_requests WHERE scope=? AND order_id=? AND created>?').get(scope,f.order_id,now-30000))continue;
   const id='tb-read:'+tbHash([scope,f.order_id,Math.floor(now/30000)]),body={identity:i,native_scope:nativeScope,terms_sha256:tbHash(t)};
   const inserted=store.db.prepare("INSERT OR IGNORE INTO taobao_order_refresh_requests VALUES(?,?,?,?,'requested',?)").run(id,scope,f.order_id,JSON.stringify(body),now);if(!inserted.changes)continue;
   store.trace(scope,null,{type:'taobao_readonly_refresh_requested',request_id:id,order_id:f.order_id});
   return {ok:true,readonly:true,orders:[{request_id:id,order_id:f.order_id}]};
  }
  return {ok:true,readonly:true,orders:[]};
 }
 async function refresh(binding,{request_id,native_scope,order_id,order_top}){
  validateReader(binding,native_scope);const row=store.db.prepare('SELECT * FROM taobao_order_refresh_requests WHERE id=? AND order_id=?').get(request_id,order_id);
  requireTb(row&&Date.now()-row.created>=0&&Date.now()-row.created<=120000,'TB_REFRESH_REQUEST_MISSING_OR_EXPIRED');
  const frozen=JSON.parse(row.body),i=frozen.identity,scope=checkIdentity(i);requireTb(allowedBinding(binding,i)&&scope===row.scope,'TB_REFRESH_BINDING_REJECTED');const t=terms(i,order_id),prior=observation(i,order_id);
  if(frozen.manual_paid_contract_id){
   const record=manualContractRecord(store,i,frozen.manual_paid_contract_id);
   requireTb(record&&record.order_id===order_id&&tbHash(record)===frozen.terms_sha256&&same(frozen.native_scope,native_scope)&&same(order_top?.scope,native_scope),'TB_REFRESH_FROZEN_SCOPE_CHANGED');
   const raw=record.original_payment_raw.raw;
   const original=verifyManualTaobaoOrder(raw.binding,{...i,order_read:raw.order_read,order_top:raw.order_top,observed_at:record.original_payment_raw.observed_at},Date.parse(record.original_payment_raw.observed_at),{readonlyTarget:{identity:i,order_id}});
   const next=verifyManualTaobaoOrder(binding,{...i,order_read:raw.order_read,order_top,observed_at:order_top.observed_at},Date.now(),{readonlyTarget:{identity:i,order_id}});
   requireTb(next.order_id===order_id&&next.created_at===original.created_at&&same(next.product,original.product)&&same(next.expected_trade_identity,original.expected_trade_identity)&&Date.parse(next.observed_at)>=row.created-2000,'TB_REFRESH_FROZEN_IDENTITY_CHANGED');
   if(row.status==='applied')return {ok:true,duplicate:true,transactions_authorized:false};
   const observed=observeManualPaidOrder(store,i,{raw:{binding,order_read:raw.order_read,order_top},observed_at:order_top.observed_at});
   store.db.prepare('INSERT INTO taobao_order_observations VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET facts=excluded.facts').run(scope,order_id,JSON.stringify(next));
   store.observeOrder(scope,observed);
   store.db.prepare("UPDATE taobao_order_refresh_requests SET status='applied' WHERE id=?").run(request_id);
   return {ok:true,readonly:true,order_id,transactions_authorized:false,payment_verified:false};
  }
  requireTb(t&&same(frozen.native_scope,native_scope)&&same(order_top?.scope,native_scope)&&frozen.terms_sha256===tbHash(t)&&prior?.native_read?.native_scope.seller_id===native_scope.seller_id&&prior.native_read.native_scope.seller_nick===native_scope.seller_nick,'TB_REFRESH_FROZEN_SCOPE_CHANGED');
  const next=refreshTaobaoOrder(binding,prior,order_top,Date.now(),{allowOtherConversation:true});requireTb(Date.parse(next.observed_at)>=row.created-2000,'TB_REFRESH_PRE_REQUEST_SNAPSHOT');
  if(row.status==='applied')return {ok:true,duplicate:true,transactions_authorized:false};
  const body={platform:i.platform,tenant_id:i.tenant_id,shop_id:i.shop_id,buyer_id:i.buyer_id,observed_at:next.observed_at,order_read:prior.native_read,order_top};
  const result=await observe(binding,body,{refresh:true,readonlyTarget:prior});
  store.db.prepare("UPDATE taobao_order_refresh_requests SET status='applied' WHERE id=?").run(request_id);
  store.trace(scope,null,{type:'taobao_readonly_refresh_applied',request_id,order_id,platform_status:next.status,payment_verified:result.payment_verified===true,transactions_authorized:false});
  return {...result,ok:true,readonly:true,transactions_authorized:false};
 }
 return {observe,authorize:(id,binding,precheck)=>assess(id,binding,{precheck}),claim,receipt,fulfillOne,queueShipment,recover,read,terms,refreshNeeded,refresh};
}
