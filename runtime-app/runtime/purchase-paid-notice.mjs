import {createHash} from 'node:crypto';
import {receptionAllowed} from './operator-policy.mjs';
import {scopeKey} from './store.mjs';
export const PURCHASE_PAID_NOTICE='【购票须知】\n①请核对影院、影片、场次、张数和金额，确认无误后再付款。\n②付款后由店家处理出票，出票成功后发送取票码。\n③指定座位以核对及实际出票结果为准，无法满足时会与您沟通。\n④影院降价不支持补差价。\n出票不支持退改签';
export const PURCHASE_NOTICE_EPOCH=Date.parse('2026-12-04T07:33:00Z');
export const MANUAL_BACKLOG_CUTOFF=Date.parse('2026-12-04T09:07:34Z');
export function backlogReplyHeld(command,source){return ['text','image','goods_card'].includes(command.type)&&Number.isFinite(source?.created)&&source.created<=MANUAL_BACKLOG_CUTOFF&&!command.order_id&&!command.lp_job_id&&!command.issuance_order_id&&!command.source_command_id;}
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key=(scope,stage,id)=>'purchase-terms:v2:'+digest([scope,stage,id]);
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
const sameIdentity=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>typeof a?.[k]==='string'&&a[k]===b?.[k]);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const SOURCE_WINDOW_MS=10*60*1000;
export function createPurchasePaidNotices({store,business,readOrder,withScope=async(_,fn)=>fn(),now=Date.now}){
 let busy=false;const startedAt=now(),checked=new Map();
 const fresh=at=>Number.isFinite(at)&&at<=now()+2000&&now()-at<=SOURCE_WINDOW_MS;
 function held(c){
  const scope=c.scope,orderId=relevantOrder(c);
  if(store.session(scope)?.human)return true;
  for(const table of ['human_holds','order_after_sale','fulfillment_holds']){
   if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
   if(table==='human_holds'){if(store.db.prepare('SELECT 1 FROM human_holds WHERE scope=? LIMIT 1').get(scope))return true;}
   else if(orderId&&store.db.prepare(`SELECT 1 FROM ${table} WHERE scope=? AND order_id=? AND active=1 LIMIT 1`).get(scope,orderId))return true;
  }
  const state=store.session(scope)?.state;
  if(c.notice_stage==='purchase_link'&&state?.after_sale_context?.task_id===state?.task_id&&state?.task_id){
   const card=parse(store.db.prepare('SELECT body FROM commands WHERE id=?').get(c.source_card_id)?.body);
   if(state.offers?.some(o=>o.offer_id===card?.offer_id&&o.task_id===state.task_id))return true;
  }
  return false;
 }
 function eventSource(id,identity){
  const row=store.db.prepare('SELECT * FROM events WHERE id=?').get(id),body=parse(row?.body);
  if(!row||row.scope!==scopeKey(identity)||!sameIdentity(body?.identity,identity)||!body.message||typeof body.message.id!=='string')return null;
  return {row,body,message:body.message};
 }
 function source(c){
  if(!c.identity||!sameIdentity(store.session(c.scope)?.identity,c.identity)||scopeKey(c.identity)!==c.scope)return null;
  const event=eventSource(c.source_event_id,c.identity);if(!event)return null;
  if(c.notice_stage==='submitted_order'){
   const m=event.message;
   if(c.identity.platform!=='xianyu'||m.kind!=='submitted_order'||m.origin||!c.order_id||m.order_id!==c.order_id||c.source_command_id||c.source_card_id)return null;
   return {...event,at:event.row.created,hash:digest([event.row.id,event.row.body]),target:c.order_id};
  }
  if(c.notice_stage!=='purchase_link'||!['pinduoduo','taobao'].includes(c.identity.platform))return null;
  const row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(c.source_card_id),body=parse(row?.body),receipt=parse(row?.receipt);
  if(!row||row.id!==c.source_command_id||row.scope!==c.scope||row.event_id!==event.row.id||row.type!=='goods_card'||row.status!=='succeeded'
   ||!sameIdentity(body?.identity,c.identity)||typeof body?.quote_id!=='string'||!body.quote_id||body.quote_id!==c.quote_id
   ||receipt?.status!=='succeeded'||typeof receipt.message_id!=='string'||!receipt.message_id.trim()
   ||typeof event.message.reply_consumer_id!=='string'||!event.message.reply_consumer_id||event.message.kind||event.message.origin)return null;
  const at=Date.parse(receipt.observed_at);if(!Number.isFinite(at)||at<row.created-2000||at>now()+2000)return null;
  return {...event,at,hash:digest([event.row.id,event.row.body,row.id,row.body,row.receipt]),target:row.id};
 }
 function activeOrder(f,identity,id){
  const at=Date.parse(f?.observed_at);
  return f?.order_id===id&&sameIdentity(f.identity,identity)&&f.buyer_verified===true&&[1,2].includes(f.status)&&!f.after_sale_pending
   &&positive(f.amount_cents)&&Number.isFinite(at)&&at<=now()+2000&&now()-at<=30000
   &&(f.status===1?f.unpaid===true&&f.paid!==true&&!f.paid_at:f.paid===true&&f.unpaid!==true&&Number.isFinite(Date.parse(f.paid_at))&&Date.parse(f.paid_at)<=at+2000);
 }
 function relevantOrder(c){
  if(c.notice_stage==='submitted_order')return c.order_id;
  const row=store.db.prepare("SELECT json_extract(body,'$.order_id') order_id FROM commands WHERE scope=? AND type IN ('reprice','payment_contract') AND json_extract(body,'$.card_id')=? AND json_extract(body,'$.order_id') IS NOT NULL ORDER BY created DESC LIMIT 1").get(c.scope,c.source_card_id);
  return row?.order_id||null;
 }
 function localOrderSafe(c,id){
  if(!id)return true;
  const row=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(c.scope,id);
  if(!row)return true;
  const f=parse(row.body);
  return f?.order_id===id&&sameIdentity(f.identity,c.identity)&&f.buyer_verified===true&&[1,2].includes(f.status)&&!f.after_sale_pending;
 }
 function alreadyNotified(c){
  if(store.db.prepare('SELECT 1 FROM commands WHERE id=?').get(c.id))return true;
  if(c.notice_stage!=='submitted_order')return false;
  return legacyNotified(c);
 }
 function legacyNotified(c){
  if(c.notice_stage!=='submitted_order')return false;
  return !!store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='text' AND json_extract(body,'$.order_id')=? AND json_extract(body,'$.notice_kind')='purchase_paid_terms' AND status IN ('succeeded','running','unknown') LIMIT 1").get(c.scope,c.order_id);
 }
 // The final config await is followed only by synchronous source/state checks.
 async function eligible(c){
  const initial=source(c);if(!initial||held(c))return false;
  const orderId=relevantOrder(c);let facts;
  if(orderId){try{facts=await readOrder(c.identity,orderId,{record:false});}catch{return false;}if(!activeOrder(facts,c.identity,orderId))return false;}
  const cfg=await business(c.identity,'config',{}),latest=source(c);
  return receptionAllowed(c.identity,cfg)&&!held(c)&&!legacyNotified(c)&&latest?.hash===initial.hash&&relevantOrder(c)===orderId
   &&(!orderId||activeOrder(facts,c.identity,orderId)&&localOrderSafe(c,orderId));
 }
 async function authorize(c){
  if(c.notice_kind!=='purchase_terms'||c.text!==PURCHASE_PAID_NOTICE||c.type&&c.type!=='text')return false;
  const s=source(c);
  if(!s||c.id!==key(c.scope,c.notice_stage,s.target)||c.notice_source_sha256!==s.hash)return false;
  return eligible(c);
 }
 async function tick(){
  if(busy)return false;busy=true;
  try{
   for(const [id,at] of checked)if(at<now()-120000)checked.delete(id);
   const candidates=[];
   for(const row of store.db.prepare("SELECT * FROM events WHERE created>=? AND json_extract(body,'$.message.kind')='submitted_order' ORDER BY created").all(Math.max(startedAt,now()-SOURCE_WINDOW_MS))){
    const b=parse(row.body);if(b?.identity?.platform!=='xianyu')continue;
    candidates.push({scope:row.scope,identity:b.identity,notice_stage:'submitted_order',source_event_id:row.id,order_id:b.message.order_id});
   }
   for(const row of store.db.prepare("SELECT * FROM commands WHERE type='goods_card' AND status='succeeded' AND julianday(json_extract(receipt,'$.observed_at'))>=julianday(?,'unixepoch') ORDER BY created").all(Math.max(startedAt,now()-SOURCE_WINDOW_MS)/1000)){
    const b=parse(row.body);if(!['pinduoduo','taobao'].includes(b?.identity?.platform))continue;
    candidates.push({scope:row.scope,identity:b.identity,notice_stage:'purchase_link',source_event_id:row.event_id,source_card_id:row.id,source_command_id:row.id,quote_id:b.quote_id});
   }
   for(const c of candidates){
    const s=source(c);if(!s||s.at<startedAt||!fresh(s.at)||held(c))continue;
    c.id=key(c.scope,c.notice_stage,s.target);if(alreadyNotified(c)||(checked.get(c.id)||0)>now())continue;
    const queued=await withScope(c.scope,async()=>{
     checked.set(c.id,now()+5000);
     try{if(!await eligible(c))return false;}catch{return false;}
     const latest=source(c);if(!latest||latest.hash!==s.hash||alreadyNotified(c))return false;
     const payload={identity:c.identity,text:PURCHASE_PAID_NOTICE,notice_kind:'purchase_terms',notice_stage:c.notice_stage,source_event_id:c.source_event_id,notice_source_sha256:s.hash,
      ...(c.notice_stage==='submitted_order'?{order_id:c.order_id}:{source_card_id:c.source_card_id,source_command_id:c.source_command_id,quote_id:c.quote_id})};
     // Desktop commands retain their originally accepted consumer event.
     let eventId=c.source_event_id;
     if(c.notice_stage==='submitted_order'){const accepted=store.accept(c.identity,{id:c.id,kind:'purchase_terms_notice',source_event_id:c.source_event_id});eventId=accepted.id;store.finish(eventId,'completed');}
     store.enqueue(c.scope,eventId,'text',payload,c.id);return true;
    });if(queued)return true;
   }
   return false;
  }finally{busy=false;}
 }
 return {tick,authorize};
}
