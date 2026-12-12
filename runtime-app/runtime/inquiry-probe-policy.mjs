import {afterSaleActive,newInquiryApproved,verifiedOrder} from './order-context.mjs';
import {humanTermsBoundary} from './human-terms-boundary.mjs';
// Tool admission is not write authorization; a new inquiry may be established
// after recognition in this turn. Final authorization always rereads state.
export function inquiryProbeEntryAllowed(identity,message,env,settings){
 if(env.AGENT_ALLOW_PROBE!=='true'||settings.permissions?.allow_probe===false||settings.reception?.enabled===false)return false;
 if(!['xianyu','taobao','pinduoduo'].includes(identity.platform)||!message.id||message.order_id||message.kind)return false;
 if(message.origin&&message.origin!=='operator_requote')return false;
 return true;
}
export function inquiryProbeAllowed(identity,message,state,env,settings){
 if(!inquiryProbeEntryAllowed(identity,message,env,settings))return false;
 if(state.human||humanTermsBoundary(state,identity)||afterSaleActive(state)||state.order_lookup||state.bound_order||state.confirmation?.purchase_confirmed)return false;
 if(!newInquiryApproved(state)&&state.order_context)return false;
 return true;
}
export function checkInquiryProbeCurrent(store,scope,eventId,identity,message,state,env,settings,requestId){
 const fail=()=>{throw Error('PROBE_CONTEXT_CHANGED');};
 const session=store.session(scope),saved=session?.state;
 const event=store.db.prepare('SELECT id,status FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
 if(session?.human||!saved||saved.task_id!==state.task_id||saved.requirement_version!==state.requirement_version||event?.id!==eventId||event.status!=='running')fail();
 if(!inquiryProbeAllowed(identity,message,saved,env,settings))fail();
 for(const p of [saved.price_probe,...(saved.probe_history||[])]){
  if(!p)continue;
  if(p.status==='pending'&&requestId&&p.request_id===requestId)continue;
  // 旧探针 pending 不再永久阻断报价；只有本请求自己的探针才等。
  if(p.status==='pending'&&requestId&&p.request_id===requestId)fail();
  if(p.status==='price_ready'){
   let scene=null;try{scene=JSON.parse(p.fingerprint||'[]')[0];}catch{}
   const current=String(saved.verified_show?.showtime_id||'');
   // 场次已经变化：旧探针与当前需求不一致，结束它，不再阻断新的询价。
   if(scene&&current&&String(scene)!==current){p.status='resolved';continue;}
   fail();
  }
 }
 const facts=new Map(),records=[],has=table=>!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
 for(const table of ['order_facts','manual_order_observations'])if(has(table))for(const row of store.db.prepare('SELECT order_id,body FROM '+table+' WHERE scope=?').all(scope)){
  const f=JSON.parse(row.body);if(!verifiedOrder(identity,f))fail();records.push(f);
  const old=facts.get(row.order_id);if(!old||Date.parse(f.observed_at)>Date.parse(old.observed_at))facts.set(row.order_id,f);
 }
 const detached=f=>{
  const q=saved.inquiry_context;
  if(!newInquiryApproved(saved)||!q.awaiting_order||q.previous_order_id!==f?.order_id)return false;
  if([5,6].includes(f.status)||[5,6].includes(q.previous_terminal_status))return q.previous_terminal_status===f.status;
  return [2,3,4].includes(f.status)&&!f.after_sale_pending&&Date.parse(f.paid_at)<q.source_received_at;
 };
 for(const f of records)if(!detached(f)&&(f.paid||f.after_sale_pending||[2,3,4,5,6].includes(f.status)))fail();
 const oldTerminal=f=>{const q=saved.inquiry_context;return newInquiryApproved(saved)&&q.awaiting_order&&q.previous_order_id===f?.order_id&&[5,6].includes(f?.status)&&q.previous_terminal_status===f.status;};
 for(const table of ['order_after_sale','fulfillment_holds'])if(has(table))for(const row of store.db.prepare('SELECT order_id FROM '+table+' WHERE scope=? AND active=1').all(scope))if(!oldTerminal(facts.get(row.order_id)))fail();
 if(store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND status IN ('pending','running','unknown') AND type IN ('reprice','payment_contract','ship','refund_agree','refund_refuse') LIMIT 1").get(scope))fail();
 if(has('taobao_trade_commands')&&store.db.prepare("SELECT 1 FROM taobao_trade_commands WHERE scope=? AND status IN ('pending','running','unknown') LIMIT 1").get(scope))fail();
 if(has('taobao_paid_orders')&&store.db.prepare("SELECT 1 FROM taobao_paid_orders WHERE scope=? AND queue_state!='completed' LIMIT 1").get(scope))fail();
 if(has('lp_fulfillments')&&store.db.prepare("SELECT 1 FROM lp_fulfillments WHERE scope=? AND state NOT IN ('DELIVERED','SHIPPED','FAILED','REFUNDED','CANCELLED') LIMIT 1").get(scope))fail();
}
