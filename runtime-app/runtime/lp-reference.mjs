import {assertQuoteRoute,currentCinemaName} from './quote-route.mjs';
import {quoteRestriction} from './feature-policy.mjs';
import {sameSeats} from './offer-image.mjs';
import {renderSeatMapSvg} from '../public/seat-map.js';

// Read-only price reference. Never mutate buyer selection or create an offer.
export async function liangpiaoReference(state,result,quote,signal,now=Date.now(),config={}){
 if(quoteRestriction(state,config))return null;
 try{assertQuoteRoute('liangpiao',currentCinemaName(state));}catch{return null;}
 const r=state.request,map=state.seat_map,all=state.seat_result?.all_seats;
 if(state.bound_order||state.order_context||state.confirmation||state.source?.provider!=='liangpiao'||result.graph_reliable!==true||map?.status!=='verified'
  ||!result.cinema_id||!result.show_reference||!Number.isFinite(Date.parse(result.show?.startTime))||Date.parse(result.show.startTime)<=now
  ||!Number.isInteger(r.quantity)||r.quantity<1||r.quantity>4||r.selected_seats?.length!==r.quantity)return null;
 const original=r.selected_seats.map(name=>all.filter(s=>sameSeats([s.name],[name])));
 if(original.some(x=>x.length!==1)||!original.some(x=>x[0].status===2)||original.some(x=>x[0].type!==1))return null;
 const area=id=>{try{return JSON.parse(id)[2];}catch{return null;}};
 const zone=area(original[0][0].seat_id);
 if(!zone||original.some(x=>area(x[0].seat_id)!==zone))return null;
 const seats=all.filter(s=>s.status===1&&s.type===1&&area(s.seat_id)===zone);
 const rows=[...new Set(seats.map(s=>s.row))].sort((a,b)=>Math.abs(Number(a)-Number(original[0][0].row))-Math.abs(Number(b)-Number(original[0][0].row)));
 let selected;
 for(const row of rows){
  const sorted=seats.filter(s=>s.row===row).sort((a,b)=>a.coordx-b.coordx),groups=[];
  for(let i=0;i<=sorted.length-r.quantity;i++){const group=sorted.slice(i,i+r.quantity);if(group.every((s,j)=>!j||s.coordx===group[j-1].coordx+1))groups.push(group);}
  groups.sort((a,b)=>Math.abs(a[0].coordx-original[0][0].coordx)-Math.abs(b[0].coordx-original[0][0].coordx));
  if(groups.length){selected=groups[0];break;}
 }
 if(!selected)return null;
 const detached=structuredClone(state);detached.request.selected_seats=selected.map(s=>s.name);
 const value=await quote({action:'quote',reference:result.show_reference,selected_seats:detached.request.selected_seats},detached,signal),q=value?.quote;
 if(q?.status!=='quoted'||q.quantity!==r.quantity||!Number.isSafeInteger(q.total_price_cents)||q.total_price_cents<=0
  ||String(q.showtime_id)!==String(result.show.showId)||!sameSeats(q.selected_seats?.map(s=>s.name),selected.map(s=>s.name))
  ||JSON.stringify(q.selected_seats.map(s=>s.seat_id).sort())!==JSON.stringify(selected.map(s=>s.seat_id).sort()))return null;
 const expires=Math.min(now+120000,Date.parse(q.expires_at));if(!Number.isFinite(expires)||expires<=Date.now())return null;
 const ref={map_id:map.id,task_id:state.task_id,requirement_version:state.requirement_version,showtime_id:String(result.show.showId),cinema_id:String(result.cinema_id),expires_at:new Date(expires).toISOString(),reference_only:true,price_confirmed:false};
 const drawing=structuredClone(map);drawing.options=[];drawing.selected_ids=selected.map(s=>s.seat_id);
 return {reference:ref,price:{...ref,original_seats:[...r.selected_seats],reference_seats:selected.map(s=>s.name),quote:q,transactions_authorized:false},image:{svg:renderSeatMapSvg(drawing),map_id:map.id},reply:`原选座位目前显示不可售。同类型座位${r.quantity}张共${(q.total_price_cents/100).toFixed(2)}元，图中${selected.map(s=>s.name).join('、')}供参考；原选座位未更改。`};
}
