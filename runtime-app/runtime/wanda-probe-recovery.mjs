const fail=code=>Object.assign(Error(code==='PROBE_CLEANUP_PENDING'?'原核价临时锁座尚未确认释放，需要核查原请求；不能据此判断座位已售，也不重复锁座。':'原核价请求身份未核实，需要核查；不创建新订单。'),{code});
// This only reads the original probe. It never creates/cancels/pays an order
// and never rewrites a live seat status to available.
export async function recoverWandaProbes(state,gateway,identity,signal,persist=async()=>{}){
 for(const attempt of state.probe_history||[]){
  if(!['price_ready','pending','unknown'].includes(attempt.status))continue;
  let scene,seats;try{[scene,seats]=JSON.parse(attempt.fingerprint);}catch{if(attempt.status==='price_ready')throw fail('PROBE_CONTEXT_UNVERIFIED');continue;}
  if(String(scene)!==String(state.verified_show?.showtime_id))continue;
  if(!Array.isArray(seats)||!seats.length||seats.length>6||seats.some(s=>typeof s!=='string'||!/^\d+$/.test(s))||new Set(seats).size!==seats.length||!identity?.tenant_id||!identity?.shop_id||!/^agent-probe-[\w-]+$/.test(attempt.request_id||'')||!/^\d+$/.test(String(state.mapping?.wanda_cinema_id))||attempt.data?.cinema_id!=null&&String(attempt.data.cinema_id)!==String(state.mapping.wanda_cinema_id)||attempt.data?.showtime_id!=null&&String(attempt.data.showtime_id)!==String(scene))throw fail('PROBE_CONTEXT_UNVERIFIED');
  if(!gateway.recoverWplus)throw fail('PROBE_CLEANUP_PENDING');
  signal?.throwIfAborted();
  const previous=attempt.status,provider=attempt.data?.provider_order_id;
  const result=await gateway.recoverWplus({tenant_id:identity.tenant_id,shop_id:identity.shop_id,request_id:attempt.request_id,cinema_id:Number(state.mapping.wanda_cinema_id),showtime_id:String(scene),seat_ids:seats,...(provider?{provider_order_id:provider}:{})},signal);
  const d=result.data,absent=!provider&&d?.request_resolved===true&&d.reason_code==='NO_OUTSTANDING_PROBE';
  if(!absent&&!(d?.order_status===60&&d.order_lock_released===true))throw fail('PROBE_CLEANUP_PENDING');
  attempt.recovery=result;
  attempt.status=previous==='price_ready'&&!absent?'verified':'resolved';
  if(attempt.data&&!absent)Object.assign(attempt.data,d,{cleanup_status:'completed'});
  if(state.price_probe?.request_id===attempt.request_id)state.price_probe=attempt;
  await persist();
 }
}

// An unresolved write does not prohibit an independent read of public inventory.
// The strict function above still gates confirmation and every new probe.
export async function recoverWandaForRead(state,gateway,identity,signal,persist){
 try{await recoverWandaProbes(state,gateway,identity,signal,persist);return {resolved:true};}
 catch(error){if(error.code!=='PROBE_CLEANUP_PENDING')throw error;return {resolved:false,code:error.code,transactions_authorized:false};}
}
