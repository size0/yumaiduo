import {offerExpired} from './offer-validity.mjs';
import {currentBoundOrder} from './order-context.mjs';

export const purchaseRevoked=text=>/(?:不买了|不要了|不用了|取消(?:订单|购买|吧|了)|关闭.*订单|订单.*关闭|退款|换(?:场次|影院|座位|电影)|改(?:场次|影院|座位|电影))/.test(String(text||''));
export function purchaseTerms(offer,option){
 if(!offer||!option||!offer.task_id||!Number.isInteger(offer.requirement_version)||!offer.showtime_id
   ||!['wanda','liangpiao'].includes(offer.provider)||!Number.isSafeInteger(option.total_price_cents)||option.total_price_cents<=0
   ||!Array.isArray(option.seat_ids)||option.quantity!==option.seat_ids.length||!option.quantity||new Set(option.seat_ids).size!==option.quantity)return null;
 return JSON.stringify([offer.task_id,offer.requirement_version,offer.provider,String(offer.showtime_id),
  offer.show?.cinema_id??null,offer.provider==='liangpiao'?offer.provider_reference:null,
  [...option.seat_ids].sort(),option.quantity,option.total_price_cents,
  [...(option.quote?.selected_seats||[])].map(s=>[s.seat_id,s.unit_price_cents]).sort((a,b)=>a[0].localeCompare(b[0]))]);
}
export function matchingPurchase(state,offer,option,message){
 if(!offer||offer.status!=='delivered'||offerExpired(offer)||offer.task_id!==state.task_id||offer.requirement_version!==state.requirement_version||purchaseRevoked(message?.text))return null;
 const c=state.confirmation?.purchase_confirmed?state.confirmation:state.confirmed_purchase;
 if(!c?.purchase_confirmed||!c.message_id||!Number.isFinite(c.received_at)||!Number.isFinite(message?.received_at)||message.received_at<c.received_at)return null;
 const old=state.offers?.find(o=>o.offer_id===c.offer_id),oldOption=old?.options?.find(o=>o.label===c.option);
 if(!old||old.status!=='delivered'||offerExpired(old))return null;
 const expected=purchaseTerms(offer,option);
 if(!expected||expected!==purchaseTerms(old,oldOption))return null;
 const bound=currentBoundOrder(state);
 if(c.bound_order_id&&c.bound_order_id!==bound?.order_id)return null;
 if(message.order_id&&bound?.order_id&&message.order_id!==bound.order_id)return null;
 return c;
}
export function rememberPurchase(state){
 if(state.confirmation?.purchase_confirmed)state.confirmed_purchase=structuredClone(state.confirmation);
}
