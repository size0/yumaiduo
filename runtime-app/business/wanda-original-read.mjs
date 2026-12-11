// Authenticated original-price inquiry evidence, never a membership cost or lock.
const valid=v=>Number.isSafeInteger(v)&&v>0&&v<=100000000;
const blocked=s=>s.human||s.after_sale_context
 ||s.manual_terms_boundary?.task_id===s.task_id
 ||Object.values(s.operations||{}).some(o=>['pending','running','unknown'].includes(o.status))
 ||[s.price_probe,...(s.probe_history||[])].some(p=>p&&!['failed','cancelled','released','not_started','not_submitted','resolved','verified'].includes(p.status));
function evidence(s){
 const r=s.seat_result,e=r?.evidence?.at(-1),show=s.verified_show,cinema=String(s.mapping?.wanda_cinema_id||''),now=Date.now();
 if(blocked(s)||r?.status!=='verified'||!s.mapping?.mapped||s.source?.provider!=='wanda'||!cinema
  ||String(s.source.cinema_id)!==cinema||String(show?.cinema_id)!==cinema||String(r.showtime?.cinema_id)!==cinema
  ||show?.showtime_id!==r.showtime?.showtime_id||!(show.start_time_ms>now)
  ||/VIP|贵宾|尊享|躺/u.test(String(show.hall_name||s.request.hall||'').toUpperCase())
  ||e?.path!=='/api/showtime/seats'||e.http_status!==200||e.stale===true
  ||!Number.isFinite(Date.parse(e.captured_at))||now-Date.parse(e.captured_at)<-2000||now-Date.parse(e.captured_at)>120000)return null;
 const names=s.request.selected_seats||[];
 if(!Number.isSafeInteger(s.request.quantity)||s.request.quantity!==names.length||names.length<1||names.length>6||new Set(names).size!==names.length)return null;
 const selected=names.map(name=>{const rows=r.all_seats?.filter(x=>(x.name||`${x.row}排${x.column}座`)===name);return rows?.length===1?rows[0]:null;});
 if(selected.some(x=>!x||!x.seat_id||!valid(x.official_price_cents))||new Set(selected.map(x=>x.seat_id)).size!==selected.length)return null;
 return {task_id:s.task_id,cinema_id:cinema,showtime_id:show.showtime_id,quantity:names.length,
  seats:selected.map(x=>({id:x.seat_id,original:x.official_price_cents})).sort((a,b)=>a.id.localeCompare(b.id))};
}
export function enableOriginalReadQuote(state){
 if(state.bound_order||state.order_context||state.confirmation||state.confirmed_purchase)return false;
 const proof=evidence(state);if(!proof)return false;
 if(state.seat_result.all_seats.some(x=>proof.seats.some(p=>p.id===x.seat_id)&&valid(x.member_price_cents)))return false;
 state.wanda_original_read=proof;return true;
}
export function originalReadPrice(state,seat){
 const proof=evidence(state);
 if(!proof||JSON.stringify(proof)!==JSON.stringify(state.wanda_original_read))return null;
 return proof.seats.find(x=>x.id===seat.seat_id)?.original??null;
}
