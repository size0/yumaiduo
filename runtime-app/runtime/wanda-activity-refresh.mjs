// A fresh read can revisit an activity failure, never an unresolved external write.
export function activityFailureRefreshAllowed(attempt,state,now=Date.now()){
 const read=state.wanda_inventory_read,failed=attempt.price_failure;
 const frozen=Number.isSafeInteger(failed?.inventory_read_revision)?failed.inventory_read_revision:0;
 const age=now-Date.parse(read?.captured_at);
 if(!read||read.task_id!==state.task_id||String(read.showtime_id)!==String(state.verified_show?.showtime_id)||String(read.cinema_id)!==String(state.mapping?.wanda_cinema_id)
  ||!Number.isSafeInteger(read.revision)||read.revision<=frozen||!Number.isFinite(age)||age<0||age>120000||!['resolved','verified'].includes(attempt.status))return false;
 const recovered=attempt.recovery,d=recovered?.data,e=recovered?.evidence,provider=attempt.data?.provider_order_id;
 if(e?.path!=='/api/order/internal/wplus-recovery'||e.http_status!==200||e.method!=='POST'||!Number.isFinite(Date.parse(e.captured_at)))return false;
 if(!provider&&d?.request_resolved===true&&d.reason_code==='NO_OUTSTANDING_PROBE'&&!d.provider_order_id)return true;
 return d?.order_status===60&&d.order_lock_released===true&&/^\d{1,40}$/.test(String(d.provider_order_id||''))&&(!provider||String(provider)===String(d.provider_order_id));
}

export function recordFreshWandaInventory(state,capturedAt,now=Date.now()){
 const age=now-Date.parse(capturedAt),show=state.verified_show,mapping=state.mapping;
 if(state.seat_result?.status!=='verified'||!show?.cinema_id||String(show.cinema_id)!==String(mapping?.wanda_cinema_id)||String(state.seat_result.showtime?.showtime_id)!==String(show.showtime_id)||!Number.isFinite(age)||age<0||age>120000)return;
 const prior=state.wanda_inventory_read?.revision;
 state.wanda_inventory_read={revision:(Number.isSafeInteger(prior)&&prior>=0?prior:0)+1,task_id:state.task_id,cinema_id:String(mapping.wanda_cinema_id),showtime_id:String(show.showtime_id),captured_at:capturedAt};
}
