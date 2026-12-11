// Same concession rule as the owned legacy domain: min(rate * total, margin).
// Costs are server-side evidence; a screenshot or model argument is never a floor.
import {offerReply} from './delivery.mjs';
import {confirmationCommand} from './feature-policy.mjs';
export function secondOfferText(offer,config){return '这组座位可以再优惠：\n'+offerReply(offer)+((config.features||config).fish_reprice?.need_user_confirm===true?'\n如需改价请回复“'+confirmationCommand(offer,config)+'”。':'');}
export function secondQuotePolicy(config){
  const p=(config.features||config).second_quote;
  return p?.enabled===true&&Number.isInteger(p.wait_seconds)&&p.wait_seconds>=5&&p.wait_seconds<=600&&Number.isInteger(p.discount_percent)&&p.discount_percent>=1&&p.discount_percent<=10?{enabled:true,wait_seconds:p.wait_seconds,discount_percent:p.discount_percent}:null;
}
export function quoteCostFloor(quote,contract){
  if(contract){
    const values=[contract.pricing_cost_cents,contract.supplier_cost_cents,contract.supplier_ceiling_cents].filter(v=>v!==null&&v!==undefined);
    return values.length&&values.every(v=>Number.isSafeInteger(v)&&v>0)?Math.max(...values):null;
  }
  const seats=quote?.selected_seats;
  return seats?.length&&seats.every(s=>Number.isSafeInteger(s.raw_unit_price_cents)&&s.raw_unit_price_cents>0)?seats.reduce((sum,s)=>sum+s.raw_unit_price_cents,0):null;
}
export function discountedQuote(base,floor,percent){
  const total=base?.total_price_cents;
  if(base?.status!=='quoted'||!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(floor)||floor<=0||!Number.isInteger(percent)||percent<1||percent>10)return null;
  const cut=Math.min(Math.floor(total*percent/100),total-floor);if(cut<=0)return null;
  const value=structuredClone(base);value.total_price_cents=total-cut;value.unit_price_cents=value.total_price_cents%base.quantity===0?value.total_price_cents/base.quantity:null;
  if(value.selected_seats?.length&&value.selected_seats.every(s=>Number.isSafeInteger(s.unit_price_cents))){
    const units=value.selected_seats.map(s=>Math.floor(s.unit_price_cents*value.total_price_cents/total));let remainder=value.total_price_cents-units.reduce((a,b)=>a+b,0);
    if(remainder<0||remainder>units.length)return null;
    value.selected_seats.forEach((s,i)=>{s.unit_price_cents=units[i]+(remainder-->0?1:0);});
  }
  return {quote:value,discount_cents:cut};
}
export function reapplySecondQuote(fresh,offer,option,floor,parent){
  const d=offer.second_quote;
  if(!d)return fresh;
  const old=parent?.options?.find(o=>o.label===option.label);
  if(!parent||parent.offer_id!==d.parent_offer_id||parent.task_id!==offer.task_id||parent.requirement_version!==offer.requirement_version||parent.provider!==offer.provider||parent.showtime_id!==offer.showtime_id||old?.total_price_cents!==d.original_total_cents||fresh?.total_price_cents!==d.original_total_cents||JSON.stringify([...old.seat_ids].sort())!==JSON.stringify([...option.seat_ids].sort()))throw Error('SECOND_QUOTE_BASE_CHANGED');
  const next=discountedQuote(fresh,floor,d.discount_percent);
  if(!next||next.discount_cents!==d.discount_cents||next.quote.total_price_cents!==option.total_price_cents)throw Error('SECOND_QUOTE_PRICE_CHANGED');
  return next.quote;
}
