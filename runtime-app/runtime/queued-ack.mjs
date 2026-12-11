// A queue receipt is a promise that a real, long task is still running. It is
// never a substitute for a missing reply and it must not outlive the task it
// described. The three idempotency layers live in reply-dedupe.mjs and are
// consulted here, on ingress (creation) and again at outbound authorization.
import {dedupeDecision,eventKey,replyKey} from './reply-dedupe.mjs';
const pendingStatuses=['pending','running','unknown'];
export const LONG_TASK_MS=8000;
// Image turns are the slowest path (recognition + seat quote). Acknowledge
// them earlier without turning every >1.5s text turn into a receipt.
export const IMAGE_ACK_MS=1500;
const HUMAN_REPLY_QUIET_MS=60000;
export const QUEUED_ACK_THROTTLE_MS=60000;
export const QUEUED_ACK_MAX_AGE_MS=5000;
const CLOSED_EVENT_STATUSES=['completed','ignored','superseded','manual_terms','operator_skipped','manual_paid_review','payment_review','failed','cancelled'];

export function queuedAckText(state){
  const request=state?.request||{};
  const when=request.date&&request.time?`${request.date} ${request.time}`:request.time||request.date||'';
  const quantity=Number.isInteger(request.quantity)?`${request.quantity}张`:'';
  const subject=[request.cinema_name,when].filter(Boolean).join(' ');
  if(!subject&&!quantity)return '收到，正在核实，稍等回您。';
  return `收到，${subject}${subject&&quantity?'的':''}${quantity}正在核实，稍等回您。`;
}

export function queuedAckCommand({message,busy,session,state,unresolved,afterSale,lastAt=0,now=Date.now(),throttleMs=QUEUED_ACK_THROTTLE_MS}){
  if(!busy)return null;
  // An image turn is the longest one; a buyer who sends another seat map
  // deserves a receipt too, built from saved facts only.
  if(message?.image_url||message?.image){
    if(!session?.state||session.human)return null;
    if(afterSale||state?.after_sale_context)return null;
    if((state?.operations||[]).some(operation=>pendingStatuses.includes(operation.status)))return null;
    if(now-lastAt<throttleMs)return null;
    return {text:'收到，这张选座图我在核对，稍等。',reply_kind:'queued_ack',transactions_authorized:false};
  }
  if(message?.kind||message?.order_id||message?.origin)return null;
  if(typeof message?.text!=='string'||!message.text.trim())return null;
  if(!session?.state||session.human)return null;
  if(afterSale||state?.after_sale_context)return null;
  if((state?.operations||[]).some(operation=>pendingStatuses.includes(operation.status)))return null;
  if(unresolved)return null;
  if(now-lastAt<throttleMs)return null;
  return {text:queuedAckText(state),reply_kind:'queued_ack',transactions_authorized:false};
}

function parseMessage(row){try{return JSON.parse(row.body).message||{};}catch{return {};}}

// The only turn that justifies a receipt: a long-running one (an image/quote
// turn, or a turn that already burned several seconds of the buyer's patience).
export function runningTask(store,scope,now=Date.now()){
  const row=store.db.prepare("SELECT rowid,id,created,body FROM events WHERE scope=? AND status='running' ORDER BY created DESC,rowid DESC LIMIT 1").get(scope);
  if(!row)return null;
  const message=parseMessage(row);
  return {event_id:row.id,created:row.created,message,age_ms:now-row.created,long:!!(message.image_url||message.image)||now-row.created>=LONG_TASK_MS};
}

// The throttle is read back from the durable trace so a restart cannot re-send
// the same receipt.
export function lastQueuedAckAt(store,scope){
  const row=store.db.prepare("SELECT max(at) AS at FROM trace WHERE scope=? AND json_extract(event,'$.type')='queued_ack_sent'").get(scope);
  return Number(row?.at)||0;
}

// A human reply is proof that the desk already answered; a bot receipt is then
// stale by definition, no matter what the queue thinks.
export function humanReplyAt(store,scope,since=0){
  const row=store.db.prepare("SELECT max(at) AS at FROM trace WHERE scope=? AND json_extract(event,'$.type') IN ('human_reply_deferred','quote_send_human_priority') AND at>?").get(scope,Number(since)||0);
  return Number(row?.at)||0;
}

function sourceState(store,scope,eventId){
  const source=store.db.prepare('SELECT rowid,id,status,created FROM events WHERE id=? AND scope=?').get(eventId,scope);
  if(!source)return null;
  const replySent=!!store.db.prepare("SELECT 1 FROM commands WHERE event_id=? AND scope=? AND status='succeeded' AND type IN ('text','image') LIMIT 1").get(eventId,scope);
  const newer=!!store.db.prepare('SELECT 1 FROM events WHERE scope=? AND (created>? OR (created=? AND rowid>?)) LIMIT 1').get(scope,source.created,source.created,source.rowid);
  const humanHold=!!store.db.prepare('SELECT 1 FROM human_holds WHERE scope=? AND (expires IS NULL OR expires>?) LIMIT 1').get(scope,Date.now());
  return {source,replySent,newer,humanHold,closed:CLOSED_EVENT_STATUSES.includes(source.status)};
}

// Checkpoint 1 (creation, on message ingress). Without a real long task there
// is nothing to acknowledge, so no receipt command is created at all.
export function queuedAckDecision({store,scope,eventId,message,busy,session,state,unresolved,afterSale,lastAt=0,now=Date.now()}){
  if(!store||!scope||!eventId)return {command:null,reason:'not_applicable'};
  const task=runningTask(store,scope,now);
  if(!task)return {command:null,reason:'no_running_task'};
  if(!task.long)return {command:null,reason:'only_short_turn_running'};
  if(task.event_id===eventId)return {command:null,reason:'source_turn_running'};
  if(session?.human)return {command:null,reason:'human_takeover'};
  const current=sourceState(store,scope,eventId);
  if(!current)return {command:null,reason:'source_event_missing'};
  if(current.closed)return {command:null,reason:'event_already_consumed'};
  if(current.replySent)return {command:null,reason:'reply_task_done'};
  if(current.newer)return {command:null,reason:'newer_buyer_message'};
  if(current.humanHold)return {command:null,reason:'human_hold'};
  if(humanReplyAt(store,scope,now-HUMAN_REPLY_QUIET_MS))return {command:null,reason:'human_reply_recent'};
  const last=Math.max(Number(lastAt)||0,lastQueuedAckAt(store,scope));
  const command=queuedAckCommand({message,busy:true,session,state,unresolved,afterSale,lastAt:last,now});
  if(!command)return {command:null,reason:last&&now-last<QUEUED_ACK_THROTTLE_MS?'throttled':'not_applicable'};
  return {command,reason:'long_task_running',task};
}

// Checkpoint 1b (deferred, while the same turn is still running). The ingress
// checkpoint stays silent when no task is running yet, so a turn that starts
// right after the message and then runs long would never acknowledge anything.
// This decision is the same receipt, one throttle window later, and only while
// the message has no reply command of its own.
export function delayedQueuedAckDecision({store,scope,eventId,afterSale,lastAt=0,now=Date.now()}){
  if(!store||!scope||!eventId)return {command:null,reason:'not_applicable'};
  const task=runningTask(store,scope,now);
  if(!task)return {command:null,reason:'no_running_task'};
  if(!task.long)return {command:null,reason:'only_short_turn_running'};
  if(task.event_id!==eventId)return {command:null,reason:'source_turn_changed'};
  if(store.db.prepare("SELECT 1 FROM commands WHERE event_id=? AND scope=? LIMIT 1").get(eventId,scope))return {command:null,reason:'reply_in_flight'};
  const session=store.session(scope);
  if(session?.human)return {command:null,reason:'human_takeover'};
  const current=sourceState(store,scope,eventId);
  if(!current)return {command:null,reason:'source_event_missing'};
  if(current.replySent)return {command:null,reason:'reply_task_done'};
  if(current.newer)return {command:null,reason:'newer_buyer_message'};
  if(current.humanHold)return {command:null,reason:'human_hold'};
  if(afterSale)return {command:null,reason:'after_sale'};
  if(humanReplyAt(store,scope,now-HUMAN_REPLY_QUIET_MS))return {command:null,reason:'human_reply_recent'};
  const last=Math.max(Number(lastAt)||0,lastQueuedAckAt(store,scope));
  const state=session?.state;
  if((state?.operations||[]).some(operation=>pendingStatuses.includes(operation.status)))return {command:null,reason:'unresolved_operation'};
  const command=queuedAckCommand({message:task.message,busy:true,session,state,unresolved:false,afterSale,lastAt:last,now});
  if(!command)return {command:null,reason:last&&now-last<QUEUED_ACK_THROTTLE_MS?'throttled':'not_applicable'};
  return {command:{...command,delayed_ack:true},reason:'long_task_running',task};
}

// Checkpoint 2 (outbound authorization, right before the wire). A receipt that
// waited in the queue behind the real reply, or that a human already answered,
// must be cancelled, never sent.
export function queuedAckSendGate(store,row,{now=Date.now()}={}){
  const current=sourceState(store,row.scope,row.event_id);
  if(!current)return {allowed:false,reason:'source_event_missing'};
  const session=store.session(row.scope);
  if(session?.human)return {allowed:false,reason:'human_takeover'};
  if(current.humanHold)return {allowed:false,reason:'human_hold'};
  if(humanReplyAt(store,row.scope,row.created||0))return {allowed:false,reason:'human_reply_after_receipt'};
  if(!(Number(row.created)>0)||now-Number(row.created)>QUEUED_ACK_MAX_AGE_MS)return {allowed:false,reason:'receipt_expired_in_queue'};
  if(current.replySent)return {allowed:false,reason:'task_already_answered'};
  if(current.closed)return {allowed:false,reason:'task_already_answered'};
  const decision=dedupeDecision({eventConsumed:false,operationDone:false,replySent:false,buyerText:'',sameBuyerEvent:false,lastSameTextAt:0,now});
  if(!decision.send)return {allowed:false,reason:decision.reason};
  if(current.newer)return {allowed:false,reason:'newer_buyer_message'};
  const task=runningTask(store,row.scope,now);
  if(!task)return {allowed:false,reason:'long_task_finished'};
  let delayed=false;try{delayed=JSON.parse(row.body||'{}').delayed_ack===true;}catch{}
  if(task.event_id===row.event_id&&!delayed)return {allowed:false,reason:'source_turn_running'};
  if(!task.long)return {allowed:false,reason:'only_short_turn_running'};
  if(delayed&&store.db.prepare("SELECT 1 FROM commands WHERE event_id=? AND scope=? AND id!=? AND status IN ('pending','running') LIMIT 1").get(row.event_id,row.scope,row.id))return {allowed:false,reason:'reply_in_flight'};
  return {allowed:true,reason:'long_task_running',dedupe_key:replyKey({eventId:eventKey(row.event_id),purpose:'queued_ack'})};
}

// A cancelled receipt is superseded, never left pending for a later claim.
export function cancelQueuedAck(store,row,gate,{now=Date.now()}={}){
  const receipt=JSON.stringify({status:'cancelled',code:'QUEUED_ACK_STALE',reason:gate.reason,observed_at:new Date(now).toISOString()});
  const changed=store.db.prepare("UPDATE commands SET status='cancelled',receipt=? WHERE id=? AND status='running'").run(receipt,row.id);
  store.trace(row.scope,row.event_id,{type:'queued_ack_suppressed',stage:'authorize',reason:gate.reason,command_id:row.id,transactions_authorized:false});
  return changed.changes===1;
}