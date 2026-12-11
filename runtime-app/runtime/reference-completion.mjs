import {memberOption} from './offer-image.mjs';

// Check missing read/quote evidence. This never chooses seats or executes tools.
export function incompleteMemberReference(state,message,events,now=Date.now()){
  // A decline or after-sale turn must never be converted into another seat
  // query. The unfinished member-price task may still be in state, but the
  // buyer has already said no / asked for a refund; answer that instead.
  const text=String(message?.text||'');
  const recent=(state?.conversation_observation?.messages||[]).slice(-6).map(m=>String(m?.text||'')).join(' ');
  if(/(?:不用|不要|不看了|算了|不买|不想要|不需要|退票|退款|退单|退改|售后|补差价|取消)/u.test(text)
    ||/(?:退票|退款|退单|售后|补差价|退改)/u.test(recent))return null;
  const r=state.request,show=state.verified_show;
  const unknownQuantity=r?.quantity==null;
  if(state.source?.provider!=='wanda'||!show?.showtime_id||!unknownQuantity&&(!Number.isInteger(r?.quantity)||r.quantity<1||r.quantity>6)
    ||r.selected_seats?.length||r.seat_preference==='any'||state.human
    ||['bound_order','order_context','order_lookup','order_notice','after_sale_context','confirmation','confirmed_purchase'].some(k=>state[k])
    ||Object.values(state.operations||{}).some(o=>!['failed','cancelled'].includes(o.status))
    ||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','released','resolved','not_started','not_submitted'].includes(p.status)))return null;
  const observations=events.filter(e=>e.type==='tool_observation'&&e.task_id===state.task_id&&e.requirement_version===state.requirement_version&&String(e.showtime_id)===String(show.showtime_id));
  const inventory=state.seat_result,proof=inventory?.evidence?.at(-1),knownScene=state.mapping?.mapped===true&&String(state.source?.cinema_id)===String(show.cinema_id)&&String(show.cinema_id)===String(state.mapping?.wanda_cinema_id)&&Number.isFinite(show.start_time_ms)&&show.start_time_ms>now&&r.date===show.date&&r.time===show.time;
  if(!observations.some(e=>e.name==='select_wanda_show'&&e.result?.status==='verified')&&
    !knownScene&&!(String(show.cinema_id)===String(state.mapping?.wanda_cinema_id)&&String(inventory?.showtime?.showtime_id)===String(show.showtime_id)&&proof?.path==='/api/showtime/seats'&&proof.http_status===200&&proof.stale===false))return null;
  if(state.offers?.some(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&['draft','queued','delivered'].includes(o.status)))return null;
  const relevant=observations.filter(e=>['query_wanda_seats','quote_selected_seats','prepare_offer'].includes(e.name));
  if(relevant.some(e=>['error','unavailable','needs_requote','unknown','paused','pending'].includes(e.result?.status)))return null;
  const seats=state.seat_result,map=state.seat_map;
  if(seats?.status!=='verified'||String(seats.showtime?.showtime_id)!==String(show.showtime_id)
    ||!Number.isFinite(Date.parse(seats.evidence?.at(-1)?.captured_at))||now-Date.parse(seats.evidence.at(-1).captured_at)<0||now-Date.parse(seats.evidence.at(-1).captured_at)>=120000)return 'QUERY_MEMBER_SEATS';
  if(unknownQuantity)return 'REFERENCE_MEMBER_UNIT_PRICE';
  if(!map&&seats.all_seats?.some(s=>s.status===1&&s.wplus_only===true))return 'QUERY_MEMBER_SEATS';
  if(!map||map.status!=='verified'||!map.options?.some(o=>memberOption(map,o)))return null;
  if(state.quote?.status==='quoted'&&Number.isSafeInteger(state.quote.total_price_cents)&&state.quote.total_price_cents>0)return 'PRESENT_MEMBER_OFFER';
  return 'PRICE_MEMBER_OPTIONS';
}
