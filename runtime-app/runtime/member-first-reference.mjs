import {createSeatMap,renderSeatMapSvg} from '../public/seat-map.js';
import {makeWandaInquiryQuote} from '../business/wanda-vision.mjs';
import {memberOption} from './offer-image.mjs';

// A one-ticket read-only illustration never sets buyer quantity, seats or consent.
export async function memberUnitReference(state,{gateway,identity,priceQuote,isHuman,signal,now=Date.now()}={}){
 const held=()=>state.human||isHuman?.()||['bound_order','order_context','order_lookup','order_notice','after_sale_context','confirmation','confirmed_purchase'].some(k=>state[k])
  ||state.manual_terms_boundary?.task_id===state.task_id&&!!state.manual_terms_boundary||state.manual_reply_cutoff?.task_id===state.task_id&&!!state.manual_reply_cutoff
  ||Object.values(state.operations||{}).some(o=>!['failed','cancelled'].includes(o.status))
  ||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','resolved','released','not_started','not_submitted'].includes(p.status))
  ||(state.offers||[]).some(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version);
 const snapshot=()=>JSON.stringify([state.task_id,state.requirement_version,state.request,state.source,state.mapping,state.verified_show,state.seat_result,state.operations,state.price_probe,state.probe_history,state.bound_order,state.order_context,state.order_lookup,state.order_notice,state.after_sale_context,state.confirmation,state.confirmed_purchase,state.offers,state.human,state.manual_terms_boundary,state.manual_reply_cutoff]);
 const frozen=snapshot();
 const q=state.request,show=state.verified_show,m=state.mapping,inventory=state.seat_result,e=inventory?.evidence?.at(-1),age=now-Date.parse(e?.captured_at);
 if(q?.quantity!=null||q?.selected_seats?.length||q?.seat_preference==='any'||state.source?.provider!=='wanda'||m?.mapped!==true
  ||held()
  ||inventory?.status!=='verified'||inventory.provider&&inventory.provider!=='wanda'||e?.path!=='/api/showtime/seats'||e.http_status!==200||e.stale!==false||!Number.isFinite(age)||age<0||age>=120000
  ||!show?.showtime_id||show.start_time_ms<=now||!Number.isFinite(show.start_time_ms)||q.date!==show.date||q.time!==show.time
  ||[state.source?.cinema_id,show.cinema_id,inventory.showtime?.cinema_id].some(id=>String(id||'')!==String(m.wanda_cinema_id))||String(inventory.showtime?.showtime_id)!==String(show.showtime_id))return null;
 const copy=structuredClone(state);copy.request={...copy.request,quantity:1,selected_seats:[],seat_preference:'member'};
 // A no-lock illustration can only use the ordinary member tariff, never a
 // Friday activity allocation or an inherited activity-pricing context.
 copy.wanda_friday_member_offer=false;copy.wanda_friday_pricing_context=null;
 const map=createSeatMap(copy.seat_result,copy.request,m),option=map.options.find(o=>memberOption(map,o));
 if(!option)return null;
 copy.request.selected_seats=[...option.names];
 let quote=makeWandaInquiryQuote(copy);
 if(quote.status!=='quoted'&&gateway?.previewWplus&&identity?.tenant_id&&identity?.shop_id){
  signal?.throwIfAborted();
  const preview=await gateway.previewWplus({tenant_id:identity.tenant_id,shop_id:identity.shop_id,request_id:'agent-preview-'+crypto.randomUUID(),cinema_id:Number(m.wanda_cinema_id),showtime_id:show.showtime_id,ticket_count:1},signal);
  if(held()||snapshot()!==frozen)return null;
  const age=Date.now()-Date.parse(preview.data?.quoted_at);
  if(preview.evidence?.path!=='/api/order/internal/wplus-price'||preview.evidence.http_status!==200||!Number.isFinite(age)||age< -2000||age>=120000)return null;
  for(const seat of copy.seat_result.all_seats||[]){const prices=preview.data?.wplus_areas?.filter(a=>String(a.area_code)===String(seat.area_code)&&a.member_price_mode==='regular');if(prices?.length===1&&Number.isSafeInteger(prices[0].member_price_cents)&&prices[0].member_price_cents>0)Object.assign(seat,{member_price_cents:prices[0].member_price_cents,member_price_mode:'regular',member_price_source:'wanda.readonly_preview',price_quantity:1,price_quoted_at:preview.data.quoted_at});}
  quote=makeWandaInquiryQuote(copy);
 }
 if(quote.status!=='quoted')return null;
 if(priceQuote)quote=await priceQuote(quote,copy);
 signal?.throwIfAborted();
 if(held()||snapshot()!==frozen||quote.status!=='quoted'||quote.availability_pending||!Number.isSafeInteger(quote.total_price_cents)||quote.total_price_cents<=0||show.start_time_ms<=Date.now()||Date.now()-Date.parse(e.captured_at)>=120000)return null;
 map.reference_only=true;map.selected_ids=[];map.options=[{...option,label:'A'}];map.caption=`1张参考价：${(quote.total_price_cents/100).toFixed(2)}元/张；张数待确认，非总价或购买确认`;
 map.unit_reference={unit_price_cents:quote.total_price_cents,transactions_authorized:false};
 const reference={map_id:map.id,task_id:state.task_id,requirement_version:state.requirement_version,showtime_id:show.showtime_id,cinema_id:String(m.wanda_cinema_id),created_at:new Date(now).toISOString(),expires_at:map.expires_at,reference_only:true,price_confirmed:false,prior_offer_ids:[],requested_seats:[],options:map.options};
 return {map,reference,image:{svg:renderSeatMapSvg(map),map_id:map.id},reply:`可参考图中 A：${option.names.join('、')}。按1张计算的参考价为每张${(quote.total_price_cents/100).toFixed(2)}元，最终按实际张数重新核价。您需要几张？`};
}
