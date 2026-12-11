// One event has a lifecycle; a boolean "consumed" cannot express recovery.
export const STATES=['pending','processing','recovery_pending','verify_pending','waiting_buyer','completed','superseded','manual_review'];
const ALLOWED={
  pending:{dispatch:['processing'],supersede:['superseded'],cancel:['manual_review']},
  processing:{complete:['completed'],refuse_rebuild:['recovery_pending'],refuse_verify:['verify_pending'],wait:['waiting_buyer'],supersede:['superseded'],fail:['manual_review']},
  recovery_pending:{dispatch:['processing'],complete:['completed'],supersede:['superseded'],exhaust:['manual_review']},
  verify_pending:{verified:['completed'],unverified:['manual_review'],rebuild:['recovery_pending'],supersede:['superseded'],exhaust:['manual_review']},
  waiting_buyer:{resume:['processing'],supersede:['superseded']},
  // A command is dispatched after its turn has already finished, so a refusal
  // reaches an event that is already "completed". That must not be treated as a
  // terminal dead end: the event may be reopened for one rebuild or a receipt
  // check. It still rejects dispatch/refuse_rebuild directly (see tests).
  completed:{reopen:['recovery_pending'],reopen_verify:['verify_pending'],supersede:['superseded'],fail:['manual_review']},
  superseded:{},manual_review:{},
};
export function transition(state,action){
  const next=ALLOWED[state]?.[action];
  if(!next||!next.length)return {ok:false,state,reason:'ILLEGAL_TRANSITION:'+state+':'+action};
  return {ok:true,state:next[0],from:state};
}
export function canDispatch(state){return state==='pending'||state==='recovery_pending';}
export function isTerminal(state){return state==='completed'||state==='superseded'||state==='manual_review';}
// Small mapping table between the lifecycle state names used by the recovery
// code and the `events.status` values the rest of the runtime already queries.
// `processing` maps onto the existing `running` value, so no existing query has
// to learn a new word. The recovery-only values are new distinct strings: every
// legacy query filters a concrete status ('pending', 'running', 'completed',
// ...), so none of them can accidentally match a recovery event. There is
// therefore no data migration: old rows keep their value and `stateForStatus`
// maps them on read.
export const STATUS_BY_STATE=Object.freeze({pending:'pending',processing:'running',recovery_pending:'recovery_pending',verify_pending:'verify_pending',waiting_buyer:'waiting_buyer',completed:'completed',superseded:'superseded',manual_review:'manual_review'});
const STATE_BY_STATUS=Object.freeze({
  ...Object.fromEntries(Object.entries(STATUS_BY_STATE).map(([state,status])=>[status,state])),
  // Legacy terminal values the runtime already writes; read-only aliases.
  cancelled:'superseded',merged:'superseded',failed:'manual_review',interrupted:'manual_review',
});
export function stateForStatus(status){return STATE_BY_STATUS[status]??null;}
export function statusForState(state){return STATUS_BY_STATE[state]??null;}
