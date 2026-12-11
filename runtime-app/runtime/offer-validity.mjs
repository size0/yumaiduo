// Price lifetime is separate from inventory freshness. Legacy Wanda offers
// with a frozen real show also use that show's start, not their old price TTL.
export function offerExpiresAt(offer){
  const starts=offer?.show?.start_time_ms;
  if(offer?.provider==='wanda'&&Number.isFinite(starts))return new Date(starts).toISOString();
  const dates=[offer?.expires_at,...(offer?.options||[]).map(o=>o.quote?.expires_at)].map(Date.parse).filter(Number.isFinite);
  return dates.length?new Date(Math.min(...dates)).toISOString():offer?.expires_at;
}
export function offerExpired(offer,now=Date.now()){
  const expires=Date.parse(offerExpiresAt(offer));
  return !Number.isFinite(expires)||expires<=now;
}

function seatPrices(offer){
 const show=offer?.show;
 const cinema=show?.cinema_id,film=show?.film_name||show?.film_id||show?.movie_id,showtime=offer?.showtime_id||show?.showtime_id;
 if(!cinema||!film||!showtime)return [];
 const rows=[];
 for(const option of offer.options||[]){
  const seats=option.quote?.selected_seats||[];
  if(!Number.isSafeInteger(option.total_price_cents)||option.total_price_cents<=0||!seats.length)continue;
  const unit=seats.length===1?option.total_price_cents:null;
  const rates=seats.map(s=>s.unit_price_cents);
  const rateTotal=rates.every(Number.isSafeInteger)?rates.reduce((a,b)=>a+b,0):0;
  const proportional=option.channel_settlement&&rateTotal>0;
  for(const [index,seat] of seats.entries()){
   const member=seat.wplus_only??offer.quote_seat_attributes?.[seat.seat_id];
   if(!seat.seat_id||typeof member!=='boolean')continue;
   const price=unit??(proportional?Math.round(option.total_price_cents*rates[index]/rateTotal):seat.unit_price_cents);
   if(!Number.isSafeInteger(price)||price<=0)continue;
   const key=JSON.stringify([offer.provider,String(cinema),String(film),String(showtime),String(seat.seat_id),member]);
   rows.push({key,seat_id:String(seat.seat_id),price,option:option.label});
  }
 }
 return rows;
}

export function sameSeatQuoteConflict(current,previous,now=Date.now()){
 const prices=seatPrices(current);
 if(!prices.length)return null;
 for(const old of previous){
  if(old.offer_id===current.offer_id||!['queued','delivered'].includes(old.status)||offerExpired(old,now))continue;
  const earlier=seatPrices(old);
  for(const row of prices){
   const different=earlier.find(other=>other.key===row.key&&Math.abs(row.price-other.price)>50);
   if(different)return {previous_offer_id:old.offer_id,offer_id:current.offer_id,seat_id:row.seat_id,
    old_amount_cents:different.price,new_amount_cents:row.price,difference_cents:Math.abs(row.price-different.price)};
  }
 }
 return null;
}
