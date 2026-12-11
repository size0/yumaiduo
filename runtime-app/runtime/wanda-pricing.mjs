import {makeWandaQuote} from '../business/wanda-vision.mjs';

export const wandaScreeningIsFriday=show=>{
 const start=show?.start_time_ms??Date.parse(`${show?.date}T12:00:00+08:00`);
 return Number.isFinite(start)&&new Date(start+8*3600000).getUTCDay()===5;
};

export async function verifiedFridayPricingContext(business,identity,state,names=state.request.selected_seats){
  if(!wandaScreeningIsFriday(state.verified_show)||!names?.length||!state.seat_result?.all_seats)return null;
  const seats=names.map(name=>{
    const fits=state.seat_result.all_seats.filter(seat=>seat.name===name||`${seat.row}排${seat.column}座`===name);
    if(fits.length!==1)return null;
    const seat=fits[0],area=state.seat_result.area_prices?.find(a=>String(a.area_code)===String(seat.area_code));
    return {seat_id:seat.seat_id,official_price_cents:seat.official_price_cents??area?.official_price_cents??null,
      seat_type:typeof seat.wplus_only==='boolean'?(seat.wplus_only?'MEMBER':'NON_MEMBER'):'UNKNOWN'};
  });
  if(seats.some(seat=>!seat)||new Set(seats.map(seat=>seat.seat_id)).size!==seats.length)return null;
  return business(identity,'wanda_pricing_context',{seats,cinema:state.mapping?.wanda_cinema_name||state.source?.cinema_name||'',
    movie_name:state.verified_show?.film_name||state.verified_show?.movie_name||'',
    hall_name:state.verified_show?.hall_name||state.verified_show?.hall||state.request.hall||''});
}

// Only the server-owned verified seat snapshot supplies amounts to this action.
// 复用上一份已核价方案的单价：同一场次、同一区域+会员属性且原单价一致时，
// 只按新的座位与张数重算总价，不再调用后台核价接口。
function reusableUnitPrice(quote,state,frozen){
  if(frozen)return null;
  const prev=state?.quote;
  if(!prev||prev===quote||prev.status!=='quoted')return null;
  if(!prev.pricing_context||!prev.pricing_rule_id)return null;
  const seats=state.seat_result?.all_seats;
  if(!Array.isArray(seats)||!seats.length)return null;
  if(String(prev.showtime_id||'')!==String(quote.showtime_id||''))return null;
  // 周五特典场必须已有明确的会员特典判定，才允许复用单价。
  if(wandaScreeningIsFriday(state.verified_show)&&typeof prev.pricing_context?.friday_member_offer_enabled!=='boolean')return null;
  const units=(prev.selected_seats||[]).map(s=>s.unit_price_cents);
  if(!units.length||units.some(u=>!Number.isSafeInteger(u)||u<=0))return null;
  if(new Set(units).size!==1)return null;
  const byId=id=>seats.find(s=>String(s.seat_id)===String(id));
  const basis=id=>{const s=byId(id);return s?`${s.area_code}|${s.wplus_only===true?'MEMBER':s.wplus_only===false?'NON_MEMBER':'UNKNOWN'}`:null;};
  const oldBasis=[...new Set((prev.selected_seats||[]).map(s=>basis(s.seat_id)))];
  const newBasis=[...new Set((quote.selected_seats||[]).map(s=>basis(s.seat_id)))];
  if(oldBasis.length!==1||newBasis.length!==1)return null;
  if(!oldBasis[0]||oldBasis[0]!==newBasis[0])return null;
  return units[0];
}

export async function priceWandaQuote(business,identity,quote,state,frozen=null){
  if(!quote)return quote;
  // Offers delivered before this integration retain their original calculation.
  if(frozen&&!frozen.pricing_context)return quote;
  if(quote.status!=='quoted')return {...quote,unit_price_cents:null,total_price_cents:null,min_unit_price_cents:null,max_unit_price_cents:null};
  const reusedUnit=reusableUnitPrice(quote,state,frozen);
  if(reusedUnit!==null){
    const prev=state.quote;
    const lines=quote.selected_seats.map(line=>({...line,unit_price_cents:reusedUnit}));
    const total=reusedUnit*lines.length;
    return {...quote,pricing_policy:'reused_verified_unit',rounding:'reused_verified_unit',
      selected_seats:lines,unit_price_cents:reusedUnit,total_price_cents:total,
      pricing_context:prev.pricing_context,pricing_rule_id:prev.pricing_rule_id,pricing_rule_revision:prev.pricing_rule_revision,
      allow_rounding_below_cost:prev.allow_rounding_below_cost===true,channel_cost_floor_fen:prev.channel_cost_floor_fen,
      pricing:prev.pricing,pricing_reused:true};
  }
  const names=quote.selected_seats.map(line=>line.name);
  const policy=frozen?null:await verifiedFridayPricingContext(business,identity,state,names);
  const mode=frozen?.pricing_context?.friday_member_offer_enabled??policy?.friday_member_offer_enabled;
  if(typeof mode==='boolean'&&mode!==quote.friday_member_offer_checked){
    const selected={...state,wanda_friday_member_offer:mode,
      request:{...state.request,selected_seats:names,quantity:names.length,relative_direction:'',position_note:''}};
    quote=makeWandaQuote(selected,{checkAvailability:quote.availability_pending!==true&&quote.inventory_at_submission!==true});
    if(quote.status==='price_missing'&&mode===true)return {...quote,friday_price_pending:true};
    if(quote.status!=='quoted')return quote;
  }
  const seats=quote.selected_seats.map(line=>{
    const seat=state.seat_result.all_seats.find(s=>s.seat_id===line.seat_id);
    if(!seat)throw Error('WANDA_PRICING_SEAT_UNVERIFIED');
    const area=state.seat_result.area_prices?.find(a=>String(a.area_code)===String(seat.area_code));
    return {seat_id:line.seat_id,raw_unit_price_cents:line.raw_unit_price_cents,
      ordinary_member_verified:line.ordinary_member_verified===true,
      ...(['official_original_probe','official_original_readonly'].includes(line.price_basis)?{price_basis:line.price_basis}:{}),
      official_price_cents:seat.official_price_cents??area?.official_price_cents??null,
      seat_type:typeof seat.wplus_only==='boolean'?(seat.wplus_only?'MEMBER':'NON_MEMBER'):'UNKNOWN'};
  });
  const priced=await business(identity,'wanda_price',{seats,
    movie_name:state.verified_show?.film_name||state.verified_show?.movie_name||'',
    cinema:state.mapping?.wanda_cinema_name||state.source?.cinema_name||'',
    hall_name:state.verified_show?.hall_name||state.verified_show?.hall||state.request.hall||'',
    ...(frozen?.pricing_context||policy?.context?{context:frozen?.pricing_context||policy.context}:{}),
    context_frozen:!!frozen,
    ...(quote.friday_member_offer_used===true?{friday_member_offer_used:true}:{})});
  if(!Array.isArray(priced.seats)||priced.seats.length!==seats.length||new Set(priced.seats.map(s=>s.seat_id)).size!==seats.length)throw Error('WANDA_PRICING_RESPONSE_INVALID');
  const lines=quote.selected_seats.map(s=>{
    const line=priced.seats.find(p=>p.seat_id===s.seat_id);
    if(!line||!Number.isSafeInteger(line.unit_price_cents)||line.unit_price_cents<=0)throw Error('WANDA_PRICING_RESPONSE_INVALID');
    return {...s,unit_price_cents:line.unit_price_cents};
  });
  const total=lines.reduce((n,s)=>n+s.unit_price_cents,0),units=new Set(lines.map(s=>s.unit_price_cents));
  if(!Number.isSafeInteger(total)||!priced.context)throw Error('WANDA_PRICING_RESPONSE_INVALID');
  return {...quote,allow_rounding_below_cost:priced.allow_rounding_below_cost===true,channel_cost_floor_fen:priced.channel_cost_floor_fen,pricing_policy:'shop_rule_engine',rounding:'saved_shop_rule',selected_seats:lines,
    unit_price_cents:units.size===1?lines[0].unit_price_cents:null,total_price_cents:total,
    pricing_context:priced.context,pricing_rule_id:priced.pricing_rule_id,pricing_rule_revision:priced.pricing_rule_revision,
    pricing:{pricing_rule_id:priced.pricing_rule_id,pricing_rule_revision:priced.pricing_rule_revision,
      cost_total_fen:priced.supplier_cost_verified===false?null:seats.reduce((n,s)=>n+s.raw_unit_price_cents,0),
      ...(priced.supplier_cost_verified===false?{original_reference_total_fen:seats.reduce((n,s)=>n+s.raw_unit_price_cents,0),supplier_cost_verified:false,cost_basis:priced.cost_basis}:{}),
      total_price_fen:total,groups:priced.results}};
}
