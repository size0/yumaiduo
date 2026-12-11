import {createSeatMap,renderSeatMapSvg} from '../public/seat-map.js';
import {sameSeats} from './offer-image.mjs';

function kind(seat){
 return seat?.type===1&&typeof seat.wplus_only==='boolean'&&String(seat.area_code||'')&&Number.isSafeInteger(seat.official_price_cents)&&seat.official_price_cents>0
  ?JSON.stringify([seat.type,seat.wplus_only,String(seat.area_code),seat.official_price_cents]):null;
}
function requested(state){
 const all=state.seat_result?.all_seats||[],names=state.request?.selected_seats;
 if(!Array.isArray(names)||names.length!==state.request.quantity||!names.length)return null;
 const seats=names.map(name=>{const rows=all.filter(s=>sameSeats([s.name||`${s.row}排${s.column}座`],[name]));return rows.length===1?rows[0]:null;});
 if(seats.some(s=>!s||![0,1,2].includes(s.status))||!seats.some(s=>s.status!==1)||new Set(seats.map(s=>s.seat_id)).size!==seats.length)return null;
 const signature=kind(seats[0]);return signature&&seats.every(s=>kind(s)===signature)?{seats,signature}:null;
}
export function sameTypeCandidate(state,map,option){
 const original=requested(state),all=state.seat_result?.all_seats||[];
 if(!original||map?.status!=='verified'||map.inventory_provider!=='wanda'||Date.parse(map.expires_at)<=Date.now()
  ||String(map.showtime_id)!==String(state.verified_show?.showtime_id)||String(map.cinema_id)!==String(state.mapping?.wanda_cinema_id)
  ||option?.seat_ids?.length!==state.request.quantity||option.names?.length!==option.seat_ids.length||new Set(option.seat_ids).size!==option.seat_ids.length)return false;
 return option.seat_ids.every((id,i)=>{
  const rows=all.filter(s=>s.seat_id===id&&sameSeats([s.name||`${s.row}排${s.column}座`],[option.names[i]]));
  return rows.length===1&&rows[0].status===1&&kind(rows[0])===original.signature;
 });
}
export function ordinaryReference(state,now=Date.now()){
 const original=requested(state);
 if(!original||original.seats.some(s=>s.wplus_only!==false))return null;
 const input=structuredClone(state.seat_result);
 for(const seat of input.all_seats)if(kind(seat)!==original.signature&&seat.status===1)seat.status=0;
 const rows=[...new Set(original.seats.map(s=>s.row))];
 let map=createSeatMap(input,{...state.request,seat_preference:'any',requested_row:rows.length===1?rows[0]:''},state.mapping);
 if(!map.options.length&&rows.length===1)map=createSeatMap(input,{...state.request,seat_preference:'any',requested_row:''},state.mapping);
 if(map.status!=='verified')return null;
 for(const seat of map.seats)seat.status=state.seat_result.all_seats.find(s=>s.seat_id===seat.seat_id).status;
 map.reference_only=true;map.selected_ids=[];map.requested_ids=original.seats.map(s=>s.seat_id);
 map.options=map.options.filter(o=>sameTypeCandidate(state,map,o));
 if(!map.options.length)return null;
 const availability=original.seats.map(s=>({name:s.name||`${s.row}排${s.column}座`,seat_id:s.seat_id,member:false,status:s.status===1?'available':'unavailable'}));
 return {same_type:true,map,image:{svg:renderSeatMapSvg(map),map_id:map.id},correction:null,reference:{map_id:map.id,task_id:state.task_id,requirement_version:state.requirement_version,
  showtime_id:state.verified_show.showtime_id,cinema_id:String(state.mapping.wanda_cinema_id),created_at:new Date(now).toISOString(),expires_at:map.expires_at,
  reference_only:true,price_confirmed:false,prior_offer_ids:[],requested_seats:availability,options:map.options}};
}
