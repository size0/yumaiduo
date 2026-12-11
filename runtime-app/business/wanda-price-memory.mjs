const valid=n=>Number.isSafeInteger(n)&&n>0;
export const seatPriceConditions=seats=>seats.map(s=>({seat_id:s.seat_id,area_code:String(s.area_code||''),member:s.wplus_only===true})).sort((a,b)=>String(a.seat_id).localeCompare(String(b.seat_id)));
export const probeConditionsMatch=(record,seats)=>Array.isArray(record?.seat_conditions)&&record.seat_conditions.length>0&&JSON.stringify(record.seat_conditions)===JSON.stringify(seatPriceConditions(seats));
export function probeFridayModeMatches(record,enabled){
 const data=record?.data;
 if(data?.friday_member_offer_used===true){
  return enabled===true&&data.friday_member_offer_enabled===true&&Date.parse(data.expires_at)>Date.now();
 }
 if(typeof enabled!=='boolean')return true;
 return data?.friday_member_offer_used===false&&typeof data.friday_member_offer_enabled==='boolean'
  &&(!enabled||data.friday_member_offer_enabled);
}
const key=(state,seat,quantity)=>JSON.stringify([String(state.mapping?.wanda_cinema_id),String(state.seat_result?.showtime?.showtime_id),String(seat.area_code||''),seat.wplus_only===true,quantity,String(seat.seat_id)]);
// Unknown ticket count does not bind a fresh ordinary area unit tariff to zero
// tickets. Account allocations and known-count quotes remain count-specific.
export function unboundRegularUnitPrice(state,seat,now=Date.now()){
  const r=state.seat_result,e=r?.evidence?.at(-1),show=state.verified_show;
  if(seat.price_quantity!==null||seat.member_price_mode!=='regular'||seat.wplus_only!==true||!valid(seat.member_price_cents)||
     seat.member_price_source!==undefined&&seat.member_price_source!=='wanda.area.wPlusActivity.price'||r?.price_evidence||
     r?.status!=='verified'||e?.path!=='/api/showtime/seats'||e.http_status!==200||e.stale!==false||e.member_account_verified!==true||
     !state.mapping?.wanda_cinema_id||String(r.showtime?.cinema_id)!==String(state.mapping.wanda_cinema_id)||
     String(show?.cinema_id)!==String(state.mapping.wanda_cinema_id)||!show?.showtime_id||String(r.showtime?.showtime_id)!==String(show.showtime_id))return false;
  for(const timestamp of [e.captured_at,seat.price_quoted_at??e.captured_at]){
    const at=Date.parse(timestamp);if(!Number.isFinite(at)||at>now||now-at>=120000)return false;
  }
  const areas=r.area_prices?.filter(a=>String(a.area_code)===String(seat.area_code));
  return areas?.length===1&&areas[0].member_price_mode==='regular'&&areas[0].member_price_cents===seat.member_price_cents;
}
export function retainWandaPrices(state){
  if(state.seat_result?.status!=='verified'||!state.mapping?.wanda_cinema_id)return;
  state.wanda_prices??={};
  const records=state.wanda_prices;
  if(!Object.hasOwn(state.seat_result,'price_quantity'))state.seat_result.price_quantity=state.request.quantity;
  const originalQuantity=state.seat_result.price_quantity;
  for(const seat of state.seat_result.all_seats){
    if(valid(seat.member_price_cents)){
      if(!Object.hasOwn(seat,'price_quantity'))seat.price_quantity=originalQuantity;
      const id=key(state,seat,seat.price_quantity);
      records[id]={member_price_cents:seat.member_price_cents,member_price_mode:seat.member_price_mode,member_price_source:seat.member_price_source||'wanda.area.wPlusActivity.price',price_quoted_at:seat.price_quoted_at||state.seat_result.evidence.at(-1)?.captured_at,price_quantity:seat.price_quantity};
    }else if(seat.member_price_mode!=='friday'){
      const unit=records[key(state,seat,null)],saved=records[key(state,seat,state.request.quantity)]||
        (unit&&unboundRegularUnitPrice(state,{...seat,...unit})?unit:null);
      if(saved)Object.assign(seat,saved);
    }
  }
}
