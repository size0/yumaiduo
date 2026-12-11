import {createHash} from 'node:crypto';
import {createSeatMap,renderSeatMapSvg} from '../public/seat-map.js';
import {sameSeats} from './offer-image.mjs';

// A visual suggestion is neither a quote for the suggested seats nor consent.
// Original buyer choice, price, offer and order binding remain authoritative.
export function memberUpgradeReference(state,offer,message,now=Date.now()){
 const q=state.request,inventory=state.seat_result;
 if(state.human||state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||state.confirmation||state.confirmed_purchase
  ||Object.values(state.operations||{}).some(o=>!['failed','cancelled'].includes(o.status))
  ||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','released','resolved','not_started','not_submitted'].includes(p.status))
  ||state.source?.provider!=='wanda'||offer?.provider!=='wanda'||offer.task_id!==state.task_id||offer.requirement_version!==state.requirement_version
  ||!Array.isArray(inventory?.all_seats)||offer.options?.length!==1||offer.options[0].label!=='selected'||offer.options[0].quantity!==q?.quantity
  ||!Array.isArray(offer.options[0].seat_ids)||offer.options[0].seat_ids.length!==q?.quantity
  ||!sameSeats(offer.options[0].names,q.selected_seats)||String(offer.showtime_id)!==String(state.verified_show?.showtime_id)
  ||inventory?.provider&&inventory.provider!=='wanda'
  ||String(inventory?.showtime?.showtime_id)!==String(state.verified_show?.showtime_id)||inventory?.status!=='verified'
  ||!state.verified_show?.hall_name&&!inventory?.showtime?.hall_name
  ||String(state.mapping?.wanda_cinema_id)!==String(state.verified_show?.cinema_id)
  ||/不(?:要|用|想).*会员|不换|不要换|原来(?:的)?就|就要原|只要原/u.test(message.text||''))return null;
 const captured=Date.parse(inventory.evidence?.at(-1)?.captured_at);
 if(!Number.isFinite(captured)||captured>now+2000||now-captured>=120000)return null;
 const original=offer.options[0].seat_ids.map((id,i)=>inventory.all_seats?.find(s=>s.seat_id===id&&sameSeats([s.name||`${s.row}排${s.column}座`],[offer.options[0].names[i]])));
 if(original.length!==q.quantity||original.some(s=>!s||s.wplus_only!==false||s.status!==1))return null;
 const map=createSeatMap({...inventory,showtime:{...inventory.showtime,hall_name:state.verified_show.hall_name||inventory.showtime.hall_name}},{...q,selected_seats:[],seat_preference:'member'},state.mapping);
 if(map.status!=='verified'||Date.parse(map.expires_at)<=now||!map.options.length)return null;
 const cx=(Math.min(...map.seats.map(s=>s.x))+Math.max(...map.seats.map(s=>s.x)))/2;
 const xs=map.seats.map(s=>s.x),ys=map.seats.map(s=>s.y),cy=(Math.min(...ys)+Math.max(...ys))/2;
 const width=Math.max(...xs)-Math.min(...xs),height=Math.max(...ys)-Math.min(...ys);
 const centre=seats=>({x:seats.reduce((n,s)=>n+s.x,0)/seats.length,y:seats.reduce((n,s)=>n+s.y,0)/seats.length});
 const distance=seats=>{const p=centre(seats);return Math.abs(p.x-cx)+Math.abs(p.y-cy)*0.2;};
 const oldSeats=original.map(s=>map.seats.find(x=>x.seat_id===s.seat_id));
 if(oldSeats.some(s=>!s))return null;
 const candidate=map.options.find(o=>{const seats=o.seat_ids.map(id=>map.seats.find(s=>s.seat_id===id)),p=centre(seats);return Math.abs(p.x-cx)<=width/4&&Math.abs(p.y-cy)<=height/4&&distance(seats)<distance(oldSeats);});
 if(!candidate)return null;
 const key=createHash('sha256').update(JSON.stringify([state.task_id,state.requirement_version,offer.showtime_id,offer.options[0].seat_ids,candidate.seat_ids])).digest('hex');
 if(state.member_upgrade_reference?.key===key&&Date.parse(state.member_upgrade_reference.expires_at)>now)return null;
 map.reference_only=true;map.requested_ids=original.map(s=>s.seat_id);map.selected_ids=[];
 map.options=[{...candidate,label:'会员'}];
 const reference={key,task_id:state.task_id,requirement_version:state.requirement_version,source_message_id:message.id,showtime_id:offer.showtime_id,
  expires_at:map.expires_at,names:[...candidate.names],seat_ids:[...candidate.seat_ids],original_names:[...q.selected_seats],priced:false,transactions_authorized:false};
 return {reference,image:{svg:renderSeatMapSvg(map),map_id:map.id},reply:`另外，中间的会员座目前还有${candidate.names.join('、')}，位置比原选更居中，可供您参考。需要换这组可回复座号，会员座另行核价；没有确认换座前，保留您原选的位置。`};
}
