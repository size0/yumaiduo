import {createSeatMap,renderSeatMapSvg} from '../public/seat-map.js';
import {canonicalWandaRequest,wandaLocalTime} from './wanda-show-time.mjs';
import {ordinaryReference} from './same-type-reference.mjs';

function actualRequestTime(state){
 const wanted=canonicalWandaRequest(state.request),actual=wandaLocalTime(state.verified_show?.start_time_ms);
 return !wanted||!wanted.invalid&&actual?.date===wanted.date&&actual.time===wanted.time;
}

function currentInventoryRead(state,events){
 const relevant=events.filter(e=>e.type==='tool_observation'&&e.task_id===state.task_id&&e.requirement_version===state.requirement_version&&String(e.showtime_id)===String(state.verified_show?.showtime_id)&&['query_wanda_seats','quote_selected_seats'].includes(e.name));
 const query=relevant.findLast(e=>e.name==='query_wanda_seats'),last=relevant.at(-1);
 if(!last||query&&query.result?.status!=='verified'||['pending','unknown','price_ready'].includes(state.price_probe?.status))return false;
 return query?.result?.status==='verified'||['quoted','seat_unavailable','seat_unmatched','price_missing','quantity_confirmation','unit_price','range','partial_price'].includes(last.result?.status);
}

export function wandaMemberReadFailure(state,events){
 const relevant=events.filter(e=>e.type==='tool_observation'&&e.task_id===state.task_id&&e.requirement_version===state.requirement_version&&['query_wanda_seats','quote_selected_seats'].includes(e.name));
 const codes=['WPLUS_READ_ACCOUNT_UNAVAILABLE','WPLUS_READ_ACCOUNT_UNVERIFIED'];
 return state.source?.provider==='wanda'&&(codes.includes(relevant.findLast(e=>e.name==='query_wanda_seats')?.result?.code)||codes.includes(relevant.at(-1)?.result?.code))?'会员账号暂未核实，当前还不能确认这些座位能否购买。':null;
}

export function wandaSeatAvailabilityReply(state,events,now=Date.now()){
 const q=state.quote,r=state.request,result=state.seat_result,show=state.verified_show,e=result?.evidence?.at(-1),at=Date.parse(e?.captured_at);
 const checks=q?.seat_availability;
 if(!actualRequestTime(state)||state.source?.provider!=='wanda'||result?.status!=='verified'||!['seat_unavailable','seat_unmatched'].includes(q?.status)||String(q.showtime_id)!==String(show?.showtime_id)
  ||e?.path!=='/api/showtime/seats'||e.http_status!==200||e.stale!==false||!Number.isFinite(at)||at>now||now-at>=120000||Date.parse(q.captured_at)!==at
  ||!Array.isArray(checks)||checks.length!==r?.selected_seats?.length||checks.some((c,i)=>c.name!==r.selected_seats[i])
  ||!currentInventoryRead(state,events))return null;
 const parts=[];
 for(const [status,suffix] of [['unavailable','目前不可售'],['available','可选'],['unverified','状态尚未核实']]){
  const names=checks.filter(s=>s.status===status).map(s=>s.name);if(names.length)parts.push(names.join('、')+suffix);
 }
 return parts.length?parts.join('，')+'。':null;
}

// Inventory presentation is independent of offers and cannot authorize a trade.
export function wandaSeatReference(state,events,now=Date.now()){
 const r=state.request,result=state.seat_result,show=state.verified_show,m=state.mapping;
 const e=result?.evidence?.at(-1),captured=Date.parse(e?.captured_at);
 if(!actualRequestTime(state)||state.source?.provider!=='wanda'||m?.mapped!==true||result?.status!=='verified'||state.bound_order||state.order_context||r?.seat_preference==='any'&&!r.selected_seats?.length
  ||e?.path!=='/api/showtime/seats'||e.http_status!==200||e.stale!==false||!Number.isFinite(captured)||captured>now||now-captured>=120000)return null;
 const cinema=String(m.wanda_cinema_id||'');
 if(!cinema||[state.source.cinema_id,show?.cinema_id,result.showtime?.cinema_id].some(id=>String(id||'')!==cinema)||!show?.showtime_id||String(result.showtime?.showtime_id)!==String(show.showtime_id)||!Number.isFinite(show.start_time_ms)||show.start_time_ms<=now)return null;
 if(!currentInventoryRead(state,events))return null;
 const all=result.all_seats||[],labels=r.selected_seats||[];
 const availability=labels.map(name=>{const matches=all.filter(s=>(s.name||`${s.row}排${s.column}座`)===name);const seat=matches.length===1?matches[0]:null;return {name,seat_id:seat?.seat_id||null,member:seat?.wplus_only===true,status:seat?.status===1?'available':seat?.status===2?'unavailable':'unverified'};});
 if(labels.length&&availability.some(s=>!s.member))return ordinaryReference(state,now);
 if(!all.some(s=>s.wplus_only===true)||labels.length&&availability.some(s=>!s.member))return null;
 const time=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(show.start_time_ms));
 const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(show.start_time_ms));
 const intentRows=[...new Set(availability.map(s=>all.find(p=>p.seat_id===s.seat_id)?.row).filter(Boolean))];
 const map=createSeatMap(result,{...r,movie:show.film_name,date,time,requested_row:intentRows.length===1?intentRows[0]:r.requested_row,seat_preference:'member'},m);
 if(map.status!=='verified')return null;
 map.reference_only=true;map.selected_ids=[];map.requested_ids=availability.map(s=>s.seat_id).filter(Boolean);
 if(labels.length&&(!availability.some(s=>s.status!=='available')||intentRows.length>1))map.options=[];
 const options=map.options.filter(o=>o.seat_ids.every(id=>map.seats.some(s=>s.seat_id===id&&s.member&&s.status===1)));
 map.options=options;
 const unavailable=availability.filter(s=>s.status==='unavailable').map(s=>s.name),available=availability.filter(s=>s.status==='available').map(s=>s.name),unknown=availability.filter(s=>s.status==='unverified').map(s=>s.name);
 const parts=[];
 if(unavailable.length)parts.push(`${unavailable.join('、')}目前不可售`);
 if(available.length)parts.push(`${available.join('、')}可选`);
 if(unknown.length)parts.push(`${unknown.join('、')}状态尚未核实`);
 const correction=unavailable.length||unknown.length?parts.join('，')+'。'+(options.length?`可参考图中 A：${options[0].names.join('、')}，换这组吗？`:'请参考图中其他可选会员座位。'):null;
 return {map,image:{svg:renderSeatMapSvg(map),map_id:map.id},correction,reference:{map_id:map.id,task_id:state.task_id,requirement_version:state.requirement_version,showtime_id:show.showtime_id,cinema_id:cinema,created_at:new Date(now).toISOString(),expires_at:map.expires_at,reference_only:true,price_confirmed:false,prior_offer_ids:(state.offers||[]).filter(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version).map(o=>o.offer_id),requested_seats:availability,options}};
}
