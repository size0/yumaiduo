import {makeWandaQuote} from '../business/wanda-vision.mjs';
import {memberOption,sameSeats} from './offer-image.mjs';
import {quoteRestriction} from './feature-policy.mjs';
import {sameTypeCandidate} from './same-type-reference.mjs';

// A priced proposal is not a buyer selection. Work on a detached selection;
// retain original request/inventory/confirmation and use normal offer ACK gates.
export async function quoteWandaAlternative(state,reference,{gateway,capabilities,config,persist,signal,onEvent=()=>{}}){
 const checks=reference?.reference?.requested_seats||state.quote?.seat_availability;
 const unselected=state.request.selected_seats.length===0&&Array.isArray(checks)&&checks.length===0;
 if(quoteRestriction(state,config)||state.bound_order||state.order_context||state.source?.provider!=='wanda'||!reference?.map||!Array.isArray(checks)
  ||!unselected&&(!['seat_unavailable','quoted','price_missing'].includes(state.quote?.status)||!checks.some(s=>s.status!=='available')||checks.some(s=>!['available','unavailable','unverified'].includes(s.status))||!sameSeats(checks.map(s=>s.name),state.request.selected_seats)))return null;
 const kept=checks.filter(s=>s.status==='available').map(s=>s.name);
 const eligible=o=>unselected?memberOption(reference.map,o):sameTypeCandidate(state,reference.map,o);
 const candidate=reference.map.options.find(o=>o.names.length===state.request.quantity&&(reference.same_type===true||kept.every(n=>o.names.includes(n)))&&eligible(o));
 if(!candidate)return null;
 const proposed={...state,request:{...state.request,selected_seats:[...candidate.names],quantity:candidate.names.length,relative_direction:'',position_note:''},seat_result:structuredClone(state.seat_result)};
 const fridayPolicy=await capabilities.wandaPricingContext?.(proposed);
 const friday=fridayPolicy?.friday_member_offer_enabled;
 if(typeof friday==='boolean')Object.assign(proposed,{wanda_friday_member_offer:friday,wanda_friday_pricing_context:fridayPolicy});
 let quote=makeWandaQuote(proposed);
 if(quote.status==='price_missing'&&friday!==true&&gateway.previewWplus){
  try{
   const preview=await gateway.previewWplus({tenant_id:capabilities.identity?.tenant_id||'agent-lab',shop_id:capabilities.identity?.shop_id||'manual-debug',request_id:'agent-preview-'+crypto.randomUUID(),cinema_id:Number(state.mapping.wanda_cinema_id),showtime_id:state.verified_show.showtime_id,ticket_count:proposed.request.quantity},signal);
   for(const seat of proposed.seat_result.all_seats){const matches=preview.data.wplus_areas.filter(a=>String(a.area_code)===String(seat.area_code)&&a.member_price_mode!=='friday'&&(friday!==false||a.member_price_mode==='regular'));if(matches.length===1&&Number.isSafeInteger(matches[0].member_price_cents)&&matches[0].member_price_cents>0)Object.assign(seat,{member_price_cents:matches[0].member_price_cents,member_price_mode:matches[0].member_price_mode,member_price_source:'wanda.wplus_account_preview.member_price_cents',price_quoted_at:preview.data.quoted_at,price_quantity:proposed.request.quantity});}
   proposed.seat_result.price_evidence={...preview.evidence,quoted_at:preview.data.quoted_at};quote=makeWandaQuote(proposed);
  }catch(error){if(error.status!==422)throw error;}
 }
 if(quote.status!=='quoted'||!eligible(candidate)||capabilities.isHuman?.())return null;
 // The shared offer builder applies shop pricing and platform settlement once.
 proposed.quote=quote;proposed.seat_map=structuredClone(reference.map);delete proposed.seat_map.reference_only;proposed.seat_map.options=[candidate];proposed.offers=[];
 return {state:proposed,candidate,reference_only:reference.same_type===true};
}
