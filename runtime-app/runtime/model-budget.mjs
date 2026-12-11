// Budget exhaustion must not end the conversation silently, and must not loop.
// Every degraded reply is backed by a durable recovery task in SQLite, so a
// process restart never loses the task the fallback promised the buyer.
import {replyKey} from './reply-dedupe.mjs';
const FALLBACK='收到，我这边正在核对，稍后给您准确答复。';
const BUDGET_CODES=new Set(['MODEL_BUDGET','CONFIRMATION_BUDGET','MODEL_BALANCE','MODEL_RATE_LIMIT','MODEL_HTTP','MODEL_CONNECTION','MODEL_STREAM','MODEL_TRUNCATED','MODEL_FINISH']);
export const BUDGET_MAX_RECOVERIES=2;
export const BUDGET_RETRY_MS=Number(process.env.AGENT_BUDGET_RETRY_MS||8000);
export const BUDGET_FALLBACK_TEXT=FALLBACK;

export function budgetPlan({eventId,recoveryAttempts=0,maxRecoveries=2,ageMs=0,maxAgeMs=30*60000,humanActive=false,buyerChanged=false,fallbackSent=false,reason='model_budget'}={}){
  if(humanActive)return {action:'stop',send:false,reason:'human_holds_reception'};
  if(buyerChanged)return {action:'stop',send:false,reason:'buyer_changed_requirement'};
  if(recoveryAttempts>=maxRecoveries||ageMs>=maxAgeMs)return {action:'manual_review',send:false,reason:'recovery_budget_exhausted'};
  if(!fallbackSent)return {action:'send_fallback',send:true,text:FALLBACK,enqueue:true,recoveryAttempts:recoveryAttempts+1};
  return {action:'enqueue_only',send:false,enqueue:true,recoveryAttempts:recoveryAttempts+1};
}
export function budgetQueueKey(eventId,reason='model_budget'){return 'budget:'+reason+':'+String(eventId);}
export function budgetFallbackKey(eventId){return replyKey({eventId:String(eventId||''),purpose:'budget_fallback'});}
export function isBudgetFailure(code){return BUDGET_CODES.has(String(code||''));}

export function ensureBudgetTable(store){
  if(store.__budgetTableReady)return;
  store.db.exec(`CREATE TABLE IF NOT EXISTS model_budget_recovery(
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, event_id TEXT NOT NULL, identity TEXT NOT NULL,
    source_message_id TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_error TEXT,
    created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS model_budget_recovery_due ON model_budget_recovery(status,next_at);
    CREATE INDEX IF NOT EXISTS model_budget_recovery_event ON model_budget_recovery(event_id);`);
  store.__budgetTableReady=true;
}
function recoveryRow(store,eventId){
  return store.db.prepare('SELECT * FROM model_budget_recovery WHERE event_id=? ORDER BY updated DESC LIMIT 1').get(eventId);
}
function setRecovery(store,id,status,error,now,extra={}){
  const row=store.db.prepare('SELECT * FROM model_budget_recovery WHERE id=?').get(id);
  if(!row)return null;
  const attempts=extra.attempts??row.attempts;
  store.db.prepare('UPDATE model_budget_recovery SET status=?,attempts=?,next_at=?,last_error=?,updated=? WHERE id=?')
    .run(status,attempts,extra.next_at??row.next_at,error==null?row.last_error:String(error),now,id);
  return {...row,status,attempts};
}

// Called from the real runtime failure path with durable state. It either
// enqueues a normal outbound fallback command (which still has to pass outbound
// authorization) together with a recovery task, or records why it must not.
export function planBudgetFailure({store,scope,eventId,identity,messageId,reason='model_budget',humanActive=false,buyerChanged=false,now=Date.now()}){
  ensureBudgetTable(store);
  const existing=recoveryRow(store,eventId);
  const attempts=existing?.attempts||0;
  const fallbackSent=!!store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND event_id=? AND json_extract(body,'$.reply_kind')='budget_fallback' AND status IN ('pending','running','succeeded','unknown') LIMIT 1").get(scope,eventId);
  const plan=budgetPlan({eventId,recoveryAttempts:attempts,ageMs:existing?now-existing.created:0,humanActive,buyerChanged,fallbackSent,reason});
  if(plan.action==='stop'||plan.action==='manual_review'){
    if(existing)setRecovery(store,existing.id,plan.action==='stop'?'stopped':'review',plan.reason,now);
    store.trace(scope,eventId,{type:'budget_fallback_suppressed',action:plan.action,reason:plan.reason,transactions_authorized:false});
    return {plan,sent:false,enqueued:false,recoveryId:existing?.id||null};
  }
  const key=existing?.id||budgetQueueKey(eventId,reason);
  const nextAttempts=plan.recoveryAttempts??attempts+1;
  let sent=false;
  store.db.exec('BEGIN IMMEDIATE');
  try{
    store.db.prepare(`INSERT INTO model_budget_recovery(id,scope,event_id,identity,source_message_id,reason,status,attempts,next_at,last_error,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,attempts=excluded.attempts,next_at=excluded.next_at,last_error=excluded.last_error,updated=excluded.updated`)
      .run(key,scope,eventId,JSON.stringify(identity),String(messageId||''),String(reason),'pending',nextAttempts,now+BUDGET_RETRY_MS,String(plan.reason||reason),existing?.created??now,now);
    if(plan.action==='send_fallback'&&plan.send){
      // A degraded reply is a normal durable text command: the same claim and
      // outbound authorization path as every other reply, never an inline send.
      store.enqueue(scope,eventId,'text',{identity,text:plan.text,reply_kind:'budget_fallback',budget_recovery_id:key,reason:String(reason)},budgetFallbackKey(eventId));
      sent=true;
    }
    store.trace(scope,eventId,{type:sent?'budget_fallback_enqueued':'budget_recovery_enqueued',recovery_id:key,action:plan.action,attempts:nextAttempts,transactions_authorized:false});
    store.db.exec('COMMIT');
  }catch(error){try{store.db.exec('ROLLBACK');}catch{}throw error;}
  return {plan,sent,enqueued:true,recoveryId:key};
}

// Checkpoint 2 for a degraded reply: it must map to a live durable recovery
// task, must pass outbound authorization, and must never duplicate itself.
export function budgetFallbackGate(store,row,{now=Date.now()}={}){
  if(store.session(row.scope)?.human)return {allowed:false,code:'HUMAN_TAKEOVER',reason:'human_takeover'};
  ensureBudgetTable(store);
  const recovery=store.db.prepare("SELECT * FROM model_budget_recovery WHERE event_id=? AND status IN ('pending','dispatched','running') ORDER BY updated DESC LIMIT 1").get(row.event_id);
  if(!recovery)return {allowed:false,code:'NEWER_BUYER_MESSAGE',reason:'recovery_task_missing'};
  const duplicate=store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND event_id=? AND id!=? AND json_extract(body,'$.reply_kind')='budget_fallback' AND status IN ('pending','running','succeeded','unknown') LIMIT 1").get(row.scope,row.event_id,row.id);
  if(duplicate)return {allowed:false,code:'NEWER_BUYER_MESSAGE',reason:'fallback_already_sent'};
  const source=store.db.prepare('SELECT created FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
  if(!source)return {allowed:false,code:'NEWER_BUYER_MESSAGE',reason:'source_event_missing'};
  if(store.db.prepare('SELECT 1 FROM events WHERE scope=? AND created>? LIMIT 1').get(row.scope,source.created))return {allowed:false,code:'NEWER_BUYER_MESSAGE',reason:'newer_buyer_message'};
  return {allowed:true,reason:'recovery_task_queued',recovery_id:recovery.id,recovery_status:recovery.status};
}
export function cancelBudgetFallback(store,row,gate,{now=Date.now()}={}){
  const receipt=JSON.stringify({status:'cancelled',code:'BUDGET_FALLBACK_STALE',reason:gate.reason,observed_at:new Date(now).toISOString()});
  const changed=store.db.prepare("UPDATE commands SET status='cancelled',receipt=? WHERE id=? AND status='running'").run(receipt,row.id);
  store.trace(row.scope,row.event_id,{type:'budget_fallback_suppressed',stage:'authorize',reason:gate.reason,command_id:row.id,transactions_authorized:false});
  return changed.changes===1;
}

// Each tick re-dispatches due recovery tasks through the normal event queue.
// Nothing here is in-memory: a SIGKILL right after the fallback keeps the task.
export function budgetRecoveryTick(store,{now=Date.now(),limit=3,redispatchDelayMs=1500}={}){
  ensureBudgetTable(store);
  const rows=store.db.prepare("SELECT * FROM model_budget_recovery WHERE status IN ('pending','dispatched') AND next_at<=? ORDER BY next_at,rowid LIMIT ?").all(now,limit);
  let handled=false;
  for(const row of rows){
    const event=store.db.prepare('SELECT id,status,created FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
    if(!event){setRecovery(store,row.id,'review','EVENT_MISSING',now);store.trace(row.scope,row.event_id,{type:'budget_recovery_review',recovery_id:row.id,reason:'EVENT_MISSING'});continue;}
    if(store.session(row.scope)?.human){setRecovery(store,row.id,'stopped','HUMAN_TAKEOVER',now);store.trace(row.scope,row.event_id,{type:'budget_fallback_suppressed',action:'stop',reason:'human_holds_reception',transactions_authorized:false});continue;}
    if(store.db.prepare("SELECT 1 FROM commands WHERE event_id=? AND type IN ('text','image') AND status='succeeded' AND coalesce(json_extract(body,'$.reply_kind'),'')!='budget_fallback' LIMIT 1").get(row.event_id)){setRecovery(store,row.id,'completed','REPLY_DELIVERED',now);store.trace(row.scope,row.event_id,{type:'budget_recovery_completed',recovery_id:row.id,reason:'reply_delivered'});continue;}
    const attempts=row.attempts||0;
    if(attempts>=BUDGET_MAX_RECOVERIES){setRecovery(store,row.id,'review','RECOVERY_BUDGET_EXHAUSTED',now);store.trace(row.scope,row.event_id,{type:'budget_recovery_review',recovery_id:row.id,reason:'recovery_budget_exhausted',attempts});continue;}
    if(store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running') LIMIT 1").get(row.scope)){store.db.prepare('UPDATE model_budget_recovery SET next_at=?,updated=? WHERE id=?').run(now+2000,now,row.id);continue;}
    if(!['failed','ignored','manual_terms','manual_paid_review','payment_review','operator_skipped'].includes(event.status)){setRecovery(store,row.id,'review','EVENT_NOT_RECOVERABLE',now);store.trace(row.scope,row.event_id,{type:'budget_recovery_review',recovery_id:row.id,reason:'event_not_recoverable',status:event.status});continue;}
    store.db.exec('BEGIN IMMEDIATE');
    try{
      const updated=store.db.prepare("UPDATE events SET status='pending' WHERE id=? AND scope=? AND status=?").run(row.event_id,row.scope,event.status);
      if(!updated.changes){store.db.exec('ROLLBACK');continue;}
      store.db.prepare('INSERT INTO event_schedule(event_id,not_before) VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET not_before=excluded.not_before').run(row.event_id,now+redispatchDelayMs);
      store.db.prepare("UPDATE model_budget_recovery SET status='dispatched',next_at=?,updated=? WHERE id=?").run(now+60000,now,row.id);
      store.trace(row.scope,row.event_id,{type:'budget_recovery_dispatched',recovery_id:row.id,attempt:attempts+1,transactions_authorized:false});
      store.db.exec('COMMIT');
      handled=true;
    }catch(error){try{store.db.exec('ROLLBACK');}catch{}throw error;}
  }
  return handled;
}