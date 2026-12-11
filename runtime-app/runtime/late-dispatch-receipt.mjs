// A timeout or restart marker is not a platform receipt. Only the original
// durable dispatch lease may supply its late, real consumer receipt: the runtime
// itself created that lease when it handed the command to the consumer, and the
// command is still unknown with no receipt.
const REVIEWED="json_extract(event,'$.type') IN ('dispatch_deadline_review','dispatch_restart_review')";
export function lateDispatchReceiptEvidence(store,row,id,now=Date.now()){
 if(row.status!=='unknown'||row.receipt||!row.scope||!row.event_id)return null;
 const lease=store.db.prepare("SELECT claimed,expires FROM command_dispatch_leases WHERE kind='core' AND id=? AND scope=? AND event_id=?").get(id,row.scope,row.event_id);
 if(!lease||lease.claimed>lease.expires)return null;
 // The runtime already gave this dispatch up: either it recorded the deadline /
 // restart transition, or the durable lease deadline has passed.
 const reviewed=!!store.db.prepare("SELECT 1 FROM trace WHERE event_id=? AND scope=? AND json_extract(event,'$.command_id')=? AND "+REVIEWED+" LIMIT 1").get(row.event_id,row.scope,id);
 if(reviewed)return {lease,reason:'RUNTIME_GAVE_UP'};
 if(lease.expires<now)return {lease,reason:'LEASE_EXPIRED'};
 return null;
}
// The receipt must describe an observation made after the dispatch was handed
// out; a stale or pre-dispatch timestamp is not evidence for this command.
export function lateReceiptObservedAfterClaim(evidence,observedAt,now=Date.now()){
 const at=Date.parse(observedAt);
 return !!evidence&&Number.isFinite(at)&&at>=evidence.lease.claimed-2000&&at<=now+5000;
}
export function lateDispatchReceiptAllowed(store,row,id,now=Date.now(),observedAt){
 const evidence=lateDispatchReceiptEvidence(store,row,id,now);
 return !!evidence&&(observedAt===undefined||lateReceiptObservedAfterClaim(evidence,observedAt,now));
}
