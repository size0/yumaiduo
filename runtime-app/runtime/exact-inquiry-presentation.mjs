import {sameSeats} from './offer-image.mjs';
// Present a price already returned by this read, keeping the buyer's seats.
// This does not confirm availability, release probes, or authorize a purchase.
export function exactInquiryPresentation(state,message,observation,now=Date.now()){
 const q=state.quote,r=state.request,show=state.verified_show,e=state.seat_result?.evidence?.at(-1);
 if(observation?.task_id!==state.task_id||observation?.requirement_version!==state.requirement_version||observation?.quote!==q||observation?.status!=='verified'||observation.quote?.status!=='quoted'||state.source?.provider!=='wanda'||q?.status!=='quoted'||q.inventory_at_submission!==true||q.availability_pending!==true
  ||state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||state.confirmation||state.confirmed_purchase
  ||message?.kind||message?.origin||message?.order_id||/不要|不用|取消|不买|退款|换场|换影院|算了/u.test(message?.text||'')
  ||r?.relative_direction||r?.position_note||(state.operations||[]).some(o=>!['failed','cancelled'].includes(o.status))
  ||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['verified','released','resolved','failed','cancelled','not_started','not_submitted'].includes(p.status)))return false;
 const age=now-Date.parse(q.captured_at),readAge=now-Date.parse(e?.captured_at),names=r.selected_seats||[];
 if(!Number.isFinite(age)||age< -2000||age>=120000||!Number.isFinite(readAge)||readAge< -2000||readAge>=120000||e?.path!=='/api/showtime/seats'||e.http_status!==200||e.stale!==false
  ||!Number.isSafeInteger(q.total_price_cents)||q.total_price_cents<=0||!Number.isSafeInteger(r.quantity)||r.quantity<=0||names.length!==r.quantity||q.quantity!==r.quantity
  ||new Set(names).size!==names.length||q.selected_seats?.length!==r.quantity||q.selected_seats.some(s=>typeof s.seat_id!=='string'||!s.seat_id.trim())||!sameSeats(names,q.selected_seats.map(s=>s.name))||new Set(q.selected_seats.map(s=>s.seat_id)).size!==r.quantity
  ||String(state.source.cinema_id)!==String(show?.cinema_id)||String(q.showtime_id)!==String(show?.showtime_id)||String(state.mapping?.wanda_cinema_id)!==String(show?.cinema_id)||String(state.seat_result?.showtime?.showtime_id)!==String(show?.showtime_id))return false;
 return !state.offers?.some(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&['draft','queued','delivered'].includes(o.status));
}
