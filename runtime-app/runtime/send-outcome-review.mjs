import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
const hash=value=>createHash('sha256').update(value==null?'':String(value)).digest('hex');
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
// Read-only reconciliation of a send whose platform receipt was lost. A history
// match does not prove which client sent it, so it may only confirm that the
// buyer can see the message. It never alters a real receipt, never authorizes a
// trade, and never creates or retries a send.
export function createSendOutcomeReview({store,readHistory,resolve,epoch=Date.now(),clock=Date.now}){
 store.db.exec("CREATE TABLE IF NOT EXISTS send_outcome_reviews(command_id TEXT PRIMARY KEY,scope TEXT NOT NULL,event_id TEXT NOT NULL,body_hash TEXT NOT NULL,receipt_hash TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL,detail TEXT NOT NULL);");
 store.db.exec('CREATE TABLE IF NOT EXISTS send_outcome_review_epoch(id INTEGER PRIMARY KEY CHECK(id=1),created_at INTEGER NOT NULL);');
 store.db.prepare('INSERT OR IGNORE INTO send_outcome_review_epoch VALUES(1,?)').run(epoch);
 epoch=store.db.prepare('SELECT created_at FROM send_outcome_review_epoch WHERE id=1').get().created_at;
 let busy=false;
 const hasNewBuyer=(scope,created)=>store.db.prepare('SELECT body FROM events WHERE scope=? AND created>?').all(scope,created).some(e=>{const m=parse(e.body)?.message;return m&&!m.kind&&!m.origin&&(m.text||m.image_url||m.image);});
 // A command whose receipt was lost is only reconcilable when the runtime already
 // gave the dispatch up: a deadline transition or a restart while it was in
 // flight. A bare unknown state is not proof.
 const deadlineReviewed=row=>!!store.db.prepare("SELECT 1 FROM trace WHERE scope=? AND json_extract(event,'$.type') IN ('dispatch_deadline_review','dispatch_restart_review') AND json_extract(event,'$.command_id')=? AND json_extract(event,'$.kind')='core' LIMIT 1").get(row.scope,row.id);
 const pendingQuery="SELECT c.* FROM commands c WHERE c.type='text' AND c.status='unknown' AND c.created>=? AND NOT EXISTS(SELECT 1 FROM send_outcome_reviews r WHERE r.command_id=c.id) AND (c.receipt IS NOT NULL OR EXISTS(SELECT 1 FROM trace t WHERE t.scope=c.scope AND json_extract(t.event,'$.type') IN ('dispatch_deadline_review','dispatch_restart_review') AND json_extract(t.event,'$.command_id')=c.id AND json_extract(t.event,'$.kind')='core')) ORDER BY c.created LIMIT 8";
 function record(row){
  const body=parse(row?.body),receipt=parse(row?.receipt),now=clock();
  if(!row||row.created<epoch||row.type!=='text'||row.status!=='unknown')return false;
  const receiptMissing=!row.receipt;
  if(!receiptMissing&&receipt?.status!=='unknown')return false;
  if(typeof body?.text!=='string'||!body.text||body.text.length>2000||!['xianyu','pinduoduo','taobao'].includes(body.identity?.platform))return false;
  try{if(scopeKey(body.identity)!==row.scope)return false;}catch{return false;}
  if(receiptMissing&&!deadlineReviewed(row))return false;
  return store.db.prepare("INSERT OR IGNORE INTO send_outcome_reviews VALUES(?,?,?,?,?,'pending',0,?,?)").run(row.id,row.scope,row.event_id,hash(row.body),hash(row.receipt),now,JSON.stringify({original_status:'unknown',receipt_missing:receiptMissing,submission_started:typeof receipt?.diagnostic?.submission_started==='boolean'?receipt.diagnostic.submission_started:null})).changes===1;
 }
 const current=job=>{
  const row=store.db.prepare('SELECT * FROM commands WHERE id=? AND scope=?').get(job.command_id,job.scope);
  return row&&row.status==='unknown'&&hash(row.body)===job.body_hash&&hash(row.receipt)===job.receipt_hash?row:null;
 };
 function finish(job,state,detail={}){
  const changed=store.db.prepare("UPDATE send_outcome_reviews SET state=?,detail=? WHERE command_id=? AND state='pending'").run(state,JSON.stringify({original_status:'unknown',resent:false,...detail}),job.command_id);
  if(changed.changes)store.trace(job.scope,job.event_id,{type:'send_outcome_review',command_id:job.command_id,state,resent:false,...detail});
 }
 // The resolved value is written through the ordinary receipt projection: one
 // durable receipt, the usual local follow-ups, and no platform call of any kind.
 async function resolveOutcome(job,row,value,state,detail){
  let ok=false;
  try{ok=await resolve(row,value)===true;}catch{ok=false;}
  if(ok){
   // Explicit terminal signal for the event lifecycle / recovery flow. It is
   // written only after the command reached a terminal status, so anyone that
   // observes it may converge the source event without re-executing it.
   store.trace(job.scope,job.event_id,{type:'send_outcome_settled',command_id:job.command_id,event_id:job.event_id,scope:job.scope,command_status:value.status,message_id:value.message_id||null,code:value.code||null,settled:true,resent:false});
   finish(job,state,{...detail,settled:true,command_status:value.status,resent:false});
   return true;
  }
  const still=current(job);
  finish(job,still?'review_required':'receipt_changed',still?{...detail,reason:'LOCAL_RESOLUTION_FAILED',resent:false}:{resent:false});
  return true;
 }
 async function tick(){
  if(busy)return false;
  const now=clock();
  // Repair a crash between the original receipt commit and review indexing,
  // bounded to this feature's durable activation epoch, never older history.
  for(const row of store.db.prepare(pendingQuery).all(epoch))record(row);
  const job=store.db.prepare("SELECT * FROM send_outcome_reviews WHERE state='pending' AND next_at<=? ORDER BY next_at,command_id LIMIT 1").get(now);if(!job)return false;
  busy=true;
  try{
   const row=current(job);if(!row){finish(job,'receipt_changed');return true;}
   const body=parse(row.body),session=store.session(row.scope),state=session?.state,receiptMissing=!row.receipt;
   if(session?.human){finish(job,'human_handled');return true;}
   if(!state||state.task_id!==body.task_id||state.requirement_version!==body.requirement_version){finish(job,'context_changed');return true;}
   if(hasNewBuyer(row.scope,row.created)){finish(job,'newer_buyer_message');return true;}
   if(job.attempts>=3){finish(job,'review_required',{reason:'READ_BUDGET_EXHAUSTED'});return true;}
   const attempt=job.attempts+1;
   const claim=store.db.prepare("UPDATE send_outcome_reviews SET attempts=?,next_at=? WHERE command_id=? AND state='pending' AND attempts=? AND next_at<=?").run(attempt,now+5000*attempt,job.command_id,job.attempts,now);
   if(claim.changes!==1)return true;
   let history;try{history=await readHistory(body.identity,{row,body});}catch{}
   const fresh=current(job),latest=store.session(row.scope);
   if(!fresh){finish(job,'receipt_changed');return true;}
   if(latest?.human){finish(job,'human_handled');return true;}
   if(latest?.state?.task_id!==body.task_id||latest.state.requirement_version!==body.requirement_version){finish(job,'context_changed');return true;}
   if(hasNewBuyer(row.scope,row.created)){finish(job,'newer_buyer_message');return true;}
   const captured=Date.parse(history?.captured_at),age=clock()-captured;
   const verified=history?.status==='verified'&&history.task_id===body.task_id&&Number.isFinite(age)&&age>=-2000&&age<=30000&&Number.isFinite(captured)&&captured>=row.created&&Array.isArray(history.messages);
   if(verified){
    const outbound=history.messages.filter(m=>m.direction==='outbound'&&Date.parse(m.sent_at)>=row.created-2000&&Date.parse(m.sent_at)<=clock()+2000);
    const matches=outbound.filter(m=>m.type==='text'&&m.text===body.text&&typeof m.message_id==='string'&&m.message_id&&Date.parse(m.sent_at)<=row.created+30000);
    if(matches.length===1){
     const message_id=matches[0].message_id;
     if(receiptMissing&&typeof resolve==='function')
      return await resolveOutcome(job,row,{status:'succeeded',message_id,evidence_ref:'conversation_history_match:'+message_id,observed_at:new Date().toISOString()},'matching_message_resolved',{message_id});
     finish(job,'matching_message_observed',{message_id,command_success_unconfirmed:true});return true;
    }
    if(matches.length>1){finish(job,'ambiguous_history');return true;}
    const own=new Set(store.db.prepare("SELECT json_extract(receipt,'$.message_id') id FROM commands WHERE scope=? AND status='succeeded'").all(row.scope).map(r=>r.id));
    if(outbound.some(m=>m.sender==='human_or_other'&&!own.has(m.message_id))){finish(job,'human_handled');return true;}
    // Only a complete, fully covered page that reaches back before the attempt
    // can prove the message never reached the buyer.
    const covers=history.messages.some(m=>{const at=Date.parse(m.sent_at);return Number.isFinite(at)&&at<=row.created;});
    const complete=covers&&history.complete===true&&history.selection_coverage_complete===true&&clock()>=row.created+10000;
    if(receiptMissing&&complete&&typeof resolve==='function')
     return await resolveOutcome(job,row,{status:'failed',code:'SEND_NOT_OBSERVED',evidence_ref:'conversation_history_absent',observed_at:new Date().toISOString()},'not_observed_resolved',{message_id:null,code:'SEND_NOT_OBSERVED'});
   }
   if(attempt>=3)finish(job,'review_required',{reason:!verified?'HISTORY_UNAVAILABLE':history.complete!==true||history.selection_coverage_complete!==true?'HISTORY_INCOMPLETE':'NO_UNIQUE_OFFICIAL_MATCH'});
   return true;
  }finally{busy=false;}
 }
 return {record,tick,idle:()=>!busy};
}
// Consumers of the reconciliation outcome (event lifecycle, recovery flow) may
// rely on this terminal signal: a settled review row together with a terminal
// command status. It is monotonic - a settled command never returns to unknown,
// is not claimable again, and its receipt cannot be overwritten - so observing it
// before re-executing a source event is safe.
export function settledReview(store,{commandId=null,eventId=null}={}){
 if(!commandId&&!eventId)return [];
 const where=commandId?'r.command_id=?':'r.event_id=?';
 return store.db.prepare("SELECT r.command_id,r.event_id,r.scope,r.state,c.status command_status,json_extract(c.receipt,'$.message_id') message_id,json_extract(c.receipt,'$.code') code FROM send_outcome_reviews r JOIN commands c ON c.id=r.command_id WHERE "+where+" AND r.state IN ('matching_message_resolved','not_observed_resolved') AND c.status IN ('succeeded','failed')").all(commandId||eventId);
}
