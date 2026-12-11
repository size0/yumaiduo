// Wires the three pieces together inside the real runtime:
//   guard-recovery.mjs  -> what a guard refusal means (retry/verify/rebuild/cancel/review)
//   event-lifecycle.mjs -> which state the event may move to
//   this module         -> persistence, re-validation and the bounded recovery loop
//
// Storage contract (deliberately no new table and no new column):
//   * the lifecycle state is stored in `events.status` through the small
//     STATUS_BY_STATE map; recovery-only values ('recovery_pending',
//     'verify_pending', 'superseded', 'manual_review') are new strings that no
//     legacy query matches, so every existing query keeps its meaning;
//   * the recovery queue is `events.status='recovery_pending'` plus the existing
//     `event_schedule.not_before` for the retry delay;
//   * expected context (task_id / requirement_version / offer / order / quote
//     expiry) and the attempt number live in the immutable `trace` row
//     `event_recovery_scheduled`, so the budget survives restarts and needs no
//     schema change.
import {recoveryPlan} from './guard-recovery.mjs';
import {transition,stateForStatus,statusForState} from './event-lifecycle.mjs';
import {offerExpired} from './offer-validity.mjs';
import {absoluteLifetimeMs,expiredPendingCommands} from './command-lifetime.mjs';
// The ONE unknown-outcome reconciliation entry (Agent A's send-outcome-review).
// Its `settledReview` is the cross-module terminal signal: once it returns rows,
// the outcome is final and this event must never be executed again.
import {settledReview} from './send-outcome-review.mjs';

const num=(value,fallback)=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0?n:fallback;};
export function recoveryConfig(){
  return {
    maxAttempts:num(process.env.AGENT_RECOVERY_MAX_ATTEMPTS,2),
    requeueDelayMs:num(process.env.AGENT_RECOVERY_DELAY_MS,2000),
    reopenDelayMs:num(process.env.AGENT_RECOVERY_REOPEN_DELAY_MS,1500),
    maxAgeMs:num(process.env.AGENT_RECOVERY_MAX_AGE_MS,45*60000),
    verifyTimeoutMs:num(process.env.AGENT_VERIFY_TIMEOUT_MS,120000),
  };
}
// Which action enters which target state. Kept next to the lifecycle table so a
// new state cannot be written without saying how it is reached.
const ACTIONS={
  pending:{superseded:'supersede',manual_review:'cancel'},
  processing:{completed:'complete',recovery_pending:'refuse_rebuild',verify_pending:'refuse_verify',waiting_buyer:'wait',superseded:'supersede',manual_review:'fail'},
  recovery_pending:{processing:'dispatch',completed:'complete',superseded:'supersede',manual_review:'exhaust'},
  verify_pending:{completed:'verified',manual_review:'unverified',recovery_pending:'rebuild',superseded:'supersede'},
  waiting_buyer:{processing:'resume',superseded:'supersede'},
  completed:{recovery_pending:'reopen',verify_pending:'reopen_verify',superseded:'supersede',manual_review:'fail'},
  superseded:{},manual_review:{},
};
// One audit event per transition; the caller never writes events.status directly.
export function enterEventStatus(store,{scope,eventId,target,reason,extra={}}){
  const row=store.db.prepare('SELECT status FROM events WHERE id=?').get(eventId);
  if(!row)return {ok:false,reason:'EVENT_MISSING'};
  const from=stateForStatus(row.status);
  if(from===target)return {ok:true,unchanged:true,from,to:target,status:row.status};
  if(!from){store.trace(scope,eventId,{type:'event_lifecycle_rejected',from:row.status,to:target,reason:'UNKNOWN_STATUS'});return {ok:false,reason:'UNKNOWN_STATUS:'+row.status};}
  const action=ACTIONS[from]?.[target];
  const moved=action?transition(from,action):{ok:false,reason:'ILLEGAL_TRANSITION:'+from+':'+target};
  if(!moved.ok){store.trace(scope,eventId,{type:'event_lifecycle_rejected',from:row.status,to:target,action:action??null,reason});return moved;}
  const next=statusForState(moved.state)||moved.state;
  store.db.prepare('UPDATE events SET status=? WHERE id=?').run(next,eventId);
  store.trace(scope,eventId,{type:'event_lifecycle',from:row.status,to:next,lifecycle_from:from,lifecycle_to:moved.state,reason,...extra});
  return {ok:true,from,to:moved.state,status:next};
}
function schedule(store,eventId,notBefore){
  store.db.prepare('INSERT INTO event_schedule(event_id,not_before) VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET not_before=excluded.not_before').run(eventId,notBefore);
}
function cancelCommand(store,row,code,extra){
  store.db.prepare("UPDATE commands SET status='cancelled', receipt=? WHERE id=? AND status='running'").run(JSON.stringify({status:'cancelled',code,authorization_code:code,observed_at:new Date().toISOString(),...extra}),row.id);
}
function expectedContext(body){
  return {
    task_id:typeof body?.task_id==='string'?body.task_id:null,
    requirement_version:Number.isSafeInteger(body?.requirement_version)?body.requirement_version:null,
    offer_id:typeof body?.offer_id==='string'?body.offer_id:null,
    order_id:typeof body?.order_id==='string'?body.order_id:null,
    quote_expires_at:body?.seat_reference?.expires_at??body?.expires_at??null,
  };
}
function recoveryCount(store,eventId){
  return store.db.prepare("SELECT count(*) n FROM trace WHERE event_id=? AND json_extract(event,'$.type')='event_recovery_scheduled'").get(eventId).n;
}
function lastRecovery(store,eventId){
  const row=store.db.prepare("SELECT event FROM trace WHERE event_id=? AND json_extract(event,'$.type')='event_recovery_scheduled' ORDER BY id DESC LIMIT 1").get(eventId);
  try{return row?JSON.parse(row.event):null;}catch{return null;}
}
// A+C interface: once the unknown-outcome review (A's send-outcome-review) has
// written a terminal command outcome, a reconciled event must NEVER be rebuilt
// and re-executed. Every recovery entry point calls this first and skips a
// settled event. A settled succeeded -> completed; a settled failed -> manual
// review (a failed send needs a human to decide what to do next). Reviews that
// are merely `review_required`/`context_changed`/... are NOT settled: they go to
// manual review through the normal path below.
export function settledOutcome(store,eventId){
  const rows=store.db.prepare('SELECT id,status,created FROM commands WHERE event_id=? ORDER BY created').all(eventId);
  const succeeded=rows.filter(r=>r.status==='succeeded');
  if(succeeded.length)return {settled:true,status:'completed',why:'command_succeeded'};
  const unknown=rows.filter(r=>r.status==='unknown');
  if(unknown.length){
    let settled=[];
    try{settled=settledReview(store,{eventId})||[];}catch{settled=[];}
    if(settled.length)return {settled:true,status:settled.some(row=>row.command_status==='succeeded')?'completed':'manual_review',why:'receipt_reconciled',settled_commands:settled};
    // Fallback for an older send-outcome-review copy that has no settledReview.
    const ids=JSON.stringify(unknown.map(r=>r.id));
    const hasReviews=!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='send_outcome_reviews'").get();
    const reviews=hasReviews?store.db.prepare("SELECT command_id,state FROM send_outcome_reviews WHERE command_id IN (SELECT value FROM json_each(?))").all(ids):[];
    if(reviews.some(r=>r.state==='matching_message_resolved'))return {settled:true,status:'completed',why:'receipt_reconciled'};
    if(reviews.some(r=>r.state==='not_observed_resolved'))return {settled:true,status:'manual_review',why:'not_observed'};
    return {settled:false,unknown,reviews};
  }
  if(rows.some(r=>r.status==='failed'))return {settled:true,status:'manual_review',why:'command_failed'};
  return {settled:false,unknown,reviews:[]};
}
// Re-validate everything a rebuild depends on. Any change ends the recovery:
// the old business task is stale and must not be executed again.
export function revalidateRecovery({store,scope,expected,now=Date.now()}){
  const session=store.session(scope);
  if(!session)return {ok:false,status:'manual_review',reason:'session_missing'};
  const state=session.state||{};
  if(session.human||store.db.prepare('SELECT 1 FROM human_holds WHERE scope=?').get(scope))return {ok:false,status:'superseded',reason:'human_holds_reception'};
  if(expected.task_id&&state.task_id!==expected.task_id)return {ok:false,status:'superseded',reason:'requirement_task_changed'};
  if(Number.isSafeInteger(expected.requirement_version)&&Number.isSafeInteger(state.requirement_version)&&state.requirement_version!==expected.requirement_version)return {ok:false,status:'superseded',reason:'requirement_version_changed'};
  if(expected.quote_expires_at){
    const expires=Date.parse(expected.quote_expires_at);
    if(!Number.isFinite(expires)||expires<=now)return {ok:false,status:'superseded',reason:'quote_expired'};
  }
  if(expected.offer_id){
    const offer=(state.offers||[]).find(o=>o.offer_id===expected.offer_id);
    if(!offer||['cancelled','duplicate'].includes(offer.status)||offerExpired(offer,now))return {ok:false,status:'superseded',reason:'quote_invalid'};
  }
  if(expected.order_id){
    const saved=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,expected.order_id);
    if(saved){
      const facts=JSON.parse(saved.body);
      if(facts.after_sale_pending||[5,6].includes(facts.status))return {ok:false,status:'manual_review',reason:'order_terminal'};
    }
    if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='terminal_order_events'").get()&&
      store.db.prepare('SELECT 1 FROM terminal_order_events WHERE scope=? AND order_id=?').get(scope,expected.order_id))return {ok:false,status:'manual_review',reason:'order_terminal'};
  }
  return {ok:true};
}
// A2+C: a human price guard (MANUAL_TERMS_PRIORITY) must never become a
// recovery loop -- rebuilding would fight the same human guard on every tick.
const TERMINAL_REFUSALS=new Set(['MANUAL_TERMS_PRIORITY']);

// Channel-api calls this once per guard refusal. It replaces the old inline
// terminal/retry table but keeps the two trace names it used:
//   guard_refusal_retry    (retryable transport refusal, command stays pending)
//   guard_refusal_terminal (command cancelled, event terminal/manual review)
export function applyGuardRefusal({store,scope,eventId,command,code,attempted=false,registerUnknown,now=Date.now()}){
  const row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(command?.id);
  if(!row||row.status!=='running')return {ok:false,reason:'COMMAND_NOT_RUNNING',poll_after_ms:3000};
  const body=JSON.parse(row.body);
  const attempt=Number(body.guard_refusals)||0;
  const plan=recoveryPlan({type:row.type,code,attempted,attempt});
  if(plan.action==='retry'){
    body.guard_refusals=attempt+1;body.not_before=now+30000;
    store.db.prepare("UPDATE commands SET status='pending', body=?, receipt=NULL WHERE id=? AND status='running'").run(JSON.stringify(body),row.id);
    store.trace(scope,null,{type:'guard_refusal_retry',command_id:row.id,code,attempt:attempt+1});
    return {ok:true,action:'retry',poll_after_ms:3000};
  }
  if(plan.action==='verify'){
    // The side effect may already exist: stop the send, record that the outcome
    // is unknown, and hand the check to the ONE review entry (A's
    // send-outcome-review) instead of resending anything.
    store.db.prepare("UPDATE commands SET status='unknown' WHERE id=? AND status='running' AND receipt IS NULL").run(row.id);
    store.trace(scope,eventId,{type:'guard_refusal_verify',command_id:row.id,code,reason:plan.reason,resent:false,transactions_authorized:false});
    store.trace(scope,eventId,{type:'dispatch_deadline_review',command_id:row.id,kind:'core',reason:'guard_refusal_'+plan.reason,platform_operation_retried:false});
    enterEventStatus(store,{scope,eventId,target:'verify_pending',reason:'guard_refusal_verify',extra:{command_id:row.id,code}});
    try{registerUnknown?.(row.id);}catch{}
    return {ok:true,action:'verify',poll_after_ms:3000};
  }
  // B+C: a human price guard is terminal for this command, never a rebuild loop.
  if(TERMINAL_REFUSALS.has(code)||plan.action==='cancel'||plan.action==='review'){
    const action=TERMINAL_REFUSALS.has(code)?'cancel':plan.action;
    const target=action==='cancel'?'superseded':'manual_review';
    cancelCommand(store,row,code,{action,reason:plan.reason});
    store.trace(scope,null,{type:'guard_refusal_terminal',command_id:row.id,code,attempts:attempt,action,reason:plan.reason});
    enterEventStatus(store,{scope,eventId,target,reason:'guard_refusal_'+plan.reason,extra:{command_id:row.id,code}});
    return {ok:true,action,poll_after_ms:3000};
  }
  // requeue_event: the business task is rebuilt, bounded by maxAttempts.
  const count=recoveryCount(store,eventId);
  const {maxAttempts,requeueDelayMs}=recoveryConfig();
  if(count>=maxAttempts){
    cancelCommand(store,row,code,{action:'review',reason:'recovery_budget_exhausted'});
    store.trace(scope,null,{type:'guard_refusal_terminal',command_id:row.id,code,attempts:count,action:'review',reason:'recovery_budget_exhausted'});
    enterEventStatus(store,{scope,eventId,target:'manual_review',reason:'recovery_budget_exhausted',extra:{command_id:row.id,code,attempts:count}});
    return {ok:true,action:'review',reason:'recovery_budget_exhausted',poll_after_ms:3000};
  }
  cancelCommand(store,row,code,{action:'requeue_event',reason:plan.reason});
  store.trace(scope,eventId,{type:'guard_refusal_requeue',command_id:row.id,code,reason:plan.reason,attempt:count+1,resent:false,transactions_authorized:false});
  schedule(store,eventId,now+requeueDelayMs);
  store.trace(scope,eventId,{type:'event_recovery_scheduled',command_id:row.id,code,reason:plan.reason,attempt:count+1,...expectedContext(body)});
  enterEventStatus(store,{scope,eventId,target:'recovery_pending',reason:'guard_refusal_requeue',extra:{command_id:row.id,code,attempt:count+1}});
  return {ok:true,action:'requeue_event',attempt:count+1,poll_after_ms:3000};
}
// Absolute lifetime sweep: an over-age command is cancelled and the event either
// rebuilds (best effort, bounded) or goes to manual review. It is never claimed
// or sent again.
export function sweepCommandLifetimes({store,now=Date.now()}){
  const {maxAttempts,maxAgeMs,requeueDelayMs}=recoveryConfig();
  let retired=0;
  for(const row of expiredPendingCommands(store,now)){
    const body=JSON.parse(row.body||'{}');
    const changed=store.db.prepare("UPDATE commands SET status='cancelled', receipt=? WHERE id=? AND status='pending' AND receipt IS NULL")
      .run(JSON.stringify({status:'cancelled',code:'COMMAND_ABSOLUTE_LIFETIME_EXPIRED',observed_at:new Date().toISOString(),created_at:row.created,absolute_deadline:row.created+absoluteLifetimeMs(row.type)}),row.id);
    if(!changed.changes)continue;
    retired++;
    store.trace(row.scope,row.event_id,{type:'command_absolute_lifetime_expired',command_id:row.id,command_type:row.type,created_at:row.created,lifetime_ms:absoluteLifetimeMs(row.type),resent:false,transactions_authorized:false});
    const event=store.db.prepare('SELECT created,status FROM events WHERE id=?').get(row.event_id);
    if(!event||['recovery_pending','verify_pending','superseded','manual_review'].includes(event.status))continue;
    const transaction=['reprice','ship','goods_card'].includes(row.type);
    const attempts=recoveryCount(store,row.event_id);
    const tooOld=now>event.created+maxAgeMs;
    if(transaction||attempts>=maxAttempts||tooOld){
      enterEventStatus(store,{scope:row.scope,eventId:row.event_id,target:'manual_review',
        reason:transaction?'absolute_lifetime_transaction':attempts>=maxAttempts?'recovery_budget_exhausted':'absolute_lifetime_too_old',
        extra:{command_id:row.id,code:'COMMAND_ABSOLUTE_LIFETIME_EXPIRED'}});
      continue;
    }
    schedule(store,row.event_id,now+requeueDelayMs);
    store.trace(row.scope,row.event_id,{type:'event_recovery_scheduled',command_id:row.id,code:'COMMAND_ABSOLUTE_LIFETIME_EXPIRED',reason:'absolute_lifetime',attempt:attempts+1,...expectedContext(body)});
    enterEventStatus(store,{scope:row.scope,eventId:row.event_id,target:'recovery_pending',reason:'absolute_lifetime',extra:{command_id:row.id,code:'COMMAND_ABSOLUTE_LIFETIME_EXPIRED',attempt:attempts+1}});
  }
  return retired>0;
}
// Queue owner. Every entry point starts from settledOutcome() so a reconciled or
// delivered event is never executed a second time (A+C contract).
export function recoveryTick({store,now=Date.now()}){
  const {maxAttempts,maxAgeMs,reopenDelayMs,requeueDelayMs}=recoveryConfig();
  const rows=store.db.prepare("SELECT e.id,e.scope,e.created,coalesce(d.not_before,0) due FROM events e LEFT JOIN event_schedule d ON d.event_id=e.id WHERE e.status='recovery_pending' ORDER BY coalesce(d.not_before,0),e.rowid LIMIT 5").all();
  let worked=false;
  for(const row of rows){
    if(row.due>now)continue;
    worked=true;
    const expected=lastRecovery(store,row.id);
    if(!expected){
      enterEventStatus(store,{scope:row.scope,eventId:row.id,target:'manual_review',reason:'recovery_context_missing'});
      continue;
    }
    const settled=settledOutcome(store,row.id);
    if(settled.settled){
      enterEventStatus(store,{scope:row.scope,eventId:row.id,target:settled.status,reason:'settled_'+settled.why,extra:{command_ids:(settled.unknown||[]).map(c=>c.id)}});
      continue;
    }
    if((settled.unknown||[]).length){
      // An unknown outcome is still being reconciled: never rebuild it here.
      const terminal=(settled.reviews||[]).find(r=>['review_required','human_handled','context_changed','ambiguous_history','receipt_changed','newer_buyer_message'].includes(r.state));
      if(terminal){
        enterEventStatus(store,{scope:row.scope,eventId:row.id,target:terminal.state==='newer_buyer_message'?'superseded':'manual_review',reason:'verify_'+terminal.state});
        continue;
      }
      schedule(store,row.id,now+requeueDelayMs);
      continue;
    }
    if(Number(expected.attempt)>maxAttempts){enterEventStatus(store,{scope:row.scope,eventId:row.id,target:'manual_review',reason:'recovery_budget_exhausted'});continue;}
    if(now>row.created+maxAgeMs){enterEventStatus(store,{scope:row.scope,eventId:row.id,target:'manual_review',reason:'recovery_too_old'});continue;}
    const check=revalidateRecovery({store,scope:row.scope,expected,now});
    if(!check.ok){
      enterEventStatus(store,{scope:row.scope,eventId:row.id,target:check.status,reason:check.reason,extra:{command_id:expected.command_id??null}});
      continue;
    }
    // Validate against the state machine, then queue the rebuilt turn. The event
    // goes back to status='pending' because that is what claimReceptionEvent
    // claims; a small schedule delay keeps it out of the same tick.
    const moved=transition('recovery_pending','dispatch');
    if(!moved.ok){enterEventStatus(store,{scope:row.scope,eventId:row.id,target:'manual_review',reason:'illegal_redispatch'});continue;}
    store.db.prepare("UPDATE events SET status='pending', error=NULL WHERE id=? AND status='recovery_pending'").run(row.id);
    schedule(store,row.id,now+reopenDelayMs);
    store.trace(row.scope,row.id,{type:'event_recovery_dispatched',attempt:Number(expected.attempt)||1,command_id:expected.command_id??null,code:expected.code??null,rebuilt:true,resent:false,transactions_authorized:false});
  }
  return worked;
}
// Receipt-check owner for the verify_pending state. It REUSES A's
// send-outcome-review output (send_outcome_reviews) and never creates a second
// reconciliation system. `manual_review` is a human terminal: nothing here ever
// promotes it back, so a settlement that lands after the timeout stays visible
// to the human instead of silently reopening the event.
export function verifyTick({store,now=Date.now(),startedAt=0}){
  const {verifyTimeoutMs}=recoveryConfig();
  let worked=false;
  // Promote recently completed events whose command outcome is unknown: the
  // event is not finished, it is waiting for the receipt check.
  const candidates=store.db.prepare("SELECT e.id,e.scope FROM events e WHERE e.status='completed' AND e.created>=? AND EXISTS(SELECT 1 FROM commands c WHERE c.event_id=e.id AND c.status='unknown') ORDER BY e.rowid DESC LIMIT 20").all(startedAt);
  for(const event of candidates){
    const moved=enterEventStatus(store,{scope:event.scope,eventId:event.id,target:'verify_pending',reason:'unknown_send_outcome'});
    if(moved.ok)worked=true;
  }
  // Resolve events that are already waiting for the check.
  const waiting=store.db.prepare("SELECT id,scope FROM events WHERE status='verify_pending' ORDER BY rowid LIMIT 5").all();
  for(const event of waiting){
    const settled=settledOutcome(store,event.id);
    if(settled.settled){
      enterEventStatus(store,{scope:event.scope,eventId:event.id,target:settled.status,reason:'verify_'+settled.why});
      worked=true;continue;
    }
    const unknown=settled.unknown||[];
    if(!unknown.length)continue;
    const terminal=(settled.reviews||[]).find(r=>['review_required','human_handled','context_changed','ambiguous_history','receipt_changed','newer_buyer_message'].includes(r.state));
    if(terminal){
      enterEventStatus(store,{scope:event.scope,eventId:event.id,target:terminal.state==='newer_buyer_message'?'superseded':'manual_review',reason:'verify_'+terminal.state});
      worked=true;continue;
    }
    const oldest=Math.min(...unknown.map(row=>Number(row.created)||now));
    if(now-oldest>=verifyTimeoutMs){
      enterEventStatus(store,{scope:event.scope,eventId:event.id,target:'manual_review',reason:'verify_timeout'});
      worked=true;
    }
  }
  return worked;
}
