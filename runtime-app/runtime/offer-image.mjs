import {createSeatMap,renderSeatMapSvg} from '../public/seat-map.js';
import {offerReply} from './delivery.mjs';

// A request edit clears the presentation map, but can retain the same inventory.
// Rebuild only the buyer's exact member seats from that still-fresh observation.
export function selectedMemberMap(state,now=Date.now()){
  const {request:r,quote:q,seat_result:result,mapping,verified_show:show,source}=state;
  const observation=result?.evidence?.at(-1),captured=Date.parse(observation?.captured_at);
  if(source?.provider!=='wanda'||result?.provider&&result.provider!=='wanda'||mapping?.mapped!==true||result?.status!=='verified'||q?.status!=='quoted'
    ||observation?.path!=='/api/showtime/seats'||observation.http_status!==200||observation.stale!==false
    ||!Number.isFinite(captured)||captured>now||now-captured>=120000)return null;
  const cinema=String(mapping.wanda_cinema_id||'');
  if(!cinema||[source.cinema_id,show?.cinema_id,result.showtime?.cinema_id].some(id=>String(id||'')!==cinema)
    ||!show?.showtime_id||String(q.showtime_id)!==String(show.showtime_id)||String(result.showtime?.showtime_id)!==String(show.showtime_id))return null;
  const selected=q.selected_seats;
  if(!Array.isArray(selected)||!Number.isInteger(r?.quantity)||r.quantity!==q.quantity||selected.length!==r.quantity
    ||!sameSeats(r.selected_seats,selected.map(s=>s.name))||new Set(selected.map(s=>s.seat_id)).size!==selected.length)return null;
  if(selected.some(s=>!s.seat_id||result.all_seats?.filter(a=>a.seat_id===s.seat_id&&sameSeats([a.name||`${a.row}排${a.column}座`],[s.name])&&a.status===1).length!==1))return null;
  const map=createSeatMap(result,r,mapping);
  if(map.status!=='verified')return null;
  map.options=[];map.anchor_id=null;map.candidate_ids=[];map.selected_ids=selected.map(s=>s.seat_id);
  return map;
}

// Supplier seatNo uses 列 while buyer/OCR seatName uses 座 for the same seat.
// Normalize only complete row/seat labels, never a substring or a different row.
export function sameSeats(a,b){
  if(!Array.isArray(a)||!Array.isArray(b)||!a.length||a.length!==b.length)return false;
  const key=value=>{const text=String(value??'').normalize('NFKC').replace(/\s+/g,'');const m=/^0*(\d+)排0*(\d+)(?:座|列)$/.exec(text);return m?`${m[1]}排${m[2]}座`:text;};
  const left=a.map(key),right=b.map(key);
  return left.every(Boolean)&&new Set(left).size===left.length&&new Set(right).size===right.length&&JSON.stringify(left.sort())===JSON.stringify(right.sort());
}
export function memberOption(map,option){
  return map?.inventory_provider==='wanda'&&map.status==='verified'&&Date.parse(map.expires_at)>Date.now()&&option?.seat_ids?.length>0&&option.seat_ids.length===option.names?.length&&option.seat_ids.every((id,i)=>map.seats?.filter(s=>s.seat_id===id&&s.member===true&&s.status===1&&sameSeats([s.name],[option.names[i]])).length===1);
}

// Build only from the exact current offer and a fresh verified map. Selected
// seats are a highlight, never a new recommendation or purchase authorization.
export function offerImage(offer,map,now=Date.now()){
  if(!offer||offer.provider!=='wanda'||!map||map.inventory_provider!=='wanda'||map.status!=='verified'||!Number.isFinite(Date.parse(map.expires_at))||Date.parse(map.expires_at)<=now||offer.map_id!==map.id||String(offer.showtime_id)!==String(map.showtime_id)||!Array.isArray(map.seats))return null;
  const options=offer.options||[],specified=options.length>0&&options.every(o=>o.label==='selected'),priceOnly=specified&&options.every(o=>o.quote?.availability_pending===true);
  if(!options.length||options.some(o=>o.seat_ids?.length!==o.names?.length||o.seat_ids.length!==o.quantity||o.seat_ids.some((id,i)=>map.seats.filter(s=>s.seat_id===id&&sameSeats([s.name],[o.names[i]])&&(priceOnly||s.status===1)&&(specified||s.member===true||offer.alternative_recommendation?.same_type===true)).length!==1)))return null;
  const copy=structuredClone(map);
  copy.anchor_id=null;copy.candidate_ids=[];
  if(priceOnly){copy.reference_only=true;copy.inquiry_price=true;copy.requested_ids=options.flatMap(o=>o.seat_ids);}
  copy.selected_ids=specified&&!priceOnly?options.flatMap(o=>o.seat_ids):[];
  copy.options=specified?[]:options.map(({label,names,seat_ids})=>({label,names,seat_ids}));
  return {svg:renderSeatMapSvg(copy),map_id:copy.id};
}

export function canFinishScreenshotQuote(message,state,events=[]){
  const current=e=>e.task_id===state.task_id&&e.requirement_version===state.requirement_version;
  const observations=events.filter(e=>e.type==='tool_observation'&&current(e));
  const impactful=new Set(['recognize_screenshot','read_image_fallback','update_request','map_wanda_cinema','find_wanda_show','select_wanda_show','query_wanda_seats','quote_selected_seats','query_liangpiao']);
  for(const name of impactful){const last=observations.findLast(e=>e.name===name);if(last&&['error','unavailable','pending','unknown','needs_requote'].includes(last.result?.status))return false;}
  const observed=observations.findLast(e=>['query_wanda_seats','quote_selected_seats','query_liangpiao'].includes(e.name)&&e.result?.quote?.status==='quoted');
  const last=observed||(current(state.last_tool_observation||{})?state.last_tool_observation:null),q=state.quote,names=state.request.selected_seats||[];
  return !!message.image&&['query_wanda_seats','quote_selected_seats','query_liangpiao'].includes(last?.name)
    &&last.result?.quote?.status==='quoted'&&q?.status==='quoted'&&Number.isSafeInteger(q.total_price_cents)&&q.total_price_cents>0
    &&names.length>0&&names.length===state.request.quantity&&names.length===q.quantity
    &&q.selected_seats?.length===names.length&&new Set(names).size===names.length
    &&sameSeats(names,q.selected_seats.map(s=>s.name));
}

// A tool-less text follow-up may echo a checked quote whose earlier send was
// superseded. Present it through the normal offer/ACK path, never as bare text.
export function canFinishTextQuote(message,state,reply,now=Date.now()){
 if(message.image||message.order_id||state.bound_order||state.order_context||state.confirmation||state.source?.provider!=='wanda'
  ||/不要|不用|取消|不买|换|算了|退款/.test(message.text||''))return false;
 const q=state.quote,r=state.request,captured=Date.parse(q?.captured_at);
 if(q?.status!=='quoted'||!Number.isFinite(captured)||captured>now+2000||now-captured>=120000
  ||q.quantity!==r.quantity||!sameSeats(r.selected_seats,q.selected_seats?.map(s=>s.name))||!Number.isSafeInteger(q.total_price_cents)||q.total_price_cents<=0)return false;
 const pending=state.offers?.findLast(o=>o.status==='queued'&&o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.provider==='wanda'
  &&String(o.showtime_id)===String(state.verified_show?.showtime_id)&&String(o.show?.cinema_id)===String(state.verified_show?.cinema_id)
  &&String(q.showtime_id)===String(o.showtime_id)&&Date.parse(o.expires_at)>now&&o.options?.length===1
  &&o.options[0].quantity===q.quantity&&o.options[0].total_price_cents===q.total_price_cents&&sameSeats(o.options[0].names,r.selected_seats)
  &&o.options[0].seat_ids?.length===q.quantity&&new Set(o.options[0].seat_ids).size===q.quantity
  &&JSON.stringify([...o.options[0].seat_ids].sort())===JSON.stringify(q.selected_seats.map(s=>s.seat_id).sort()));
 if(!pending||typeof reply!=='string')return false;
 const summary=offerReply({options:pending.options});
 return reply.trim().startsWith(summary)||reply.trim().startsWith(offerReply(pending));
}
