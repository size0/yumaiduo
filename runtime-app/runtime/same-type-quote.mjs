import {sameSeats} from './offer-image.mjs';

const kind=s=>s?.type===1&&typeof s.wplus_only==='boolean'&&s.area_code!=null&&Number.isSafeInteger(s.official_price_cents)&&s.official_price_cents>0
 ?JSON.stringify([s.type,s.wplus_only,String(s.area_code),s.official_price_cents]):null;
// Transfer verified price evidence only. The requested seats and inventory
// statuses stay untouched; a reference probe never becomes the purchase order.
export function originalSeatQuote(state,reference){
 const q=reference?.quote,all=state.seat_result?.all_seats||[],requested=state.request?.selected_seats||[];
 if(state.source?.provider!=='wanda'||q?.status!=='quoted'||q.quantity!==state.request.quantity||requested.length!==q.quantity
  ||String(reference.mapping?.wanda_cinema_id)!==String(state.mapping?.wanda_cinema_id)||String(reference.verified_show?.cinema_id)!==String(state.verified_show?.cinema_id)
  ||String(q.showtime_id)!==String(state.verified_show?.showtime_id)||!q.selected_seats?.length||q.selected_seats.length!==q.quantity)return null;
 const resolve=name=>{const matches=all.filter(s=>sameSeats([s.name||`${s.row}排${s.column}座`],[name]));return matches.length===1?matches[0]:null;};
 const target=requested.map(resolve),priced=q.selected_seats.map(s=>all.find(p=>p.seat_id===s.seat_id));
 if(target.some(s=>!s)||priced.some(s=>!s)||new Set(target.map(s=>s.seat_id)).size!==q.quantity)return null;
 const signature=kind(target[0]);if(!signature||[...target,...priced].some(s=>kind(s)!==signature))return null;
 const raw=q.selected_seats.map(s=>s.raw_unit_price_cents),unit=q.selected_seats.map(s=>s.unit_price_cents);
 if(raw.some(n=>!Number.isSafeInteger(n)||n<=0)||unit.some(n=>!Number.isSafeInteger(n)||n<=0)||new Set(raw).size!==1||new Set(unit).size!==1||q.total_price_cents!==unit[0]*q.quantity)return null;
 const quote=structuredClone(q);delete quote.channel_settlement;delete quote.pricing_context;delete quote.pricing;delete quote.pricing_rule_id;delete quote.pricing_rule_revision;
 quote.availability_pending=true;quote.inventory_at_submission=true;
 quote.same_type_price_reference={seat_ids:q.selected_seats.map(s=>s.seat_id),signature,transactions_authorized:false};
 quote.selected_seats=target.map((s,i)=>({...q.selected_seats[i],seat_id:s.seat_id,name:requested[i],source:'wanda.same_type_verified_price'}));
 return quote;
}
