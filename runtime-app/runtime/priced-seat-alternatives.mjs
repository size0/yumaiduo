import {quoteWandaAlternative} from './wanda-alternative-quote.mjs';
import {sameSeats,offerImage} from './offer-image.mjs';
import {offerReply} from './delivery.mjs';
// Presentation is detached from buyer selection and has no trade permission.
export async function pricedSeatAlternative(state,reference,{capabilities,buildOffer,...args}){
 const blocked=()=>state.human||state.bound_order||state.order_context||state.after_sale_context||state.confirmation||state.confirmed_purchase
  ||(state.operations||[]).some(o=>!['failed','cancelled'].includes(o.status))
  ||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','released','resolved','not_started','not_submitted'].includes(p.status))
  ||capabilities.isHuman?.();
 const unselected=state.request.selected_seats.length===0&&reference?.reference?.requested_seats?.length===0;
 if(blocked()||!unselected&&!reference?.reference?.requested_seats?.some(s=>s.status==='unavailable'))return null;
 const original=[...state.request.selected_seats],task=state.task_id,version=state.requirement_version,show=state.verified_show?.showtime_id,cinema=state.mapping?.wanda_cinema_id,quantity=state.request.quantity;
 const current=()=>!blocked()&&state.task_id===task&&state.requirement_version===version&&(original.length?sameSeats(original,state.request.selected_seats):state.request.selected_seats.length===0)&&state.request.quantity===quantity&&state.verified_show?.showtime_id===show&&state.mapping?.wanda_cinema_id===cinema;
 const result=await quoteWandaAlternative(state,reference,{...args,capabilities:{...capabilities,allowProbe:false}});
 if(!result||!current())return null;
 const proposal=await buildOffer(result.state);
 if(!current()||proposal.options.length!==1||!sameSeats(proposal.options[0].names,result.candidate.names)||!Number.isSafeInteger(proposal.options[0].total_price_cents)||proposal.options[0].total_price_cents<=0)return null;
 proposal.options[0].label='A';proposal.seat_selection_source='agent_recommended';
 proposal.alternative_recommendation={original_seats:original,same_type:reference.same_type===true,transactions_authorized:false};
 proposal.expires_at=new Date(Math.min(Date.parse(proposal.expires_at),Date.parse(reference.map.expires_at))).toISOString();
 if(!Number.isFinite(Date.parse(proposal.expires_at))||Date.parse(proposal.expires_at)<=Date.now())return null;
 const image=offerImage(proposal,result.state.seat_map);if(!image)return null;
 return {offer:proposal,image,reply:(unselected?'可选会员座位方案：\n':`您原选的${original.join('、')}中有座位目前不可售。以下是可选备选，原选座未更改：\n`)+offerReply(proposal)+'\n请看座位图，选定后再确认；当前未换座、未下单。'};
}
export function explicitAlternativeSelection(message,option){
 const text=String(message.text||'').trim();if(!text||/不要|不换|不选|取消|算了|退款|多少钱|怎么|能否|可以吗/.test(text))return false;
 const label=String(option.label||'');
 if(label&&new RegExp('^(?:选|选择|就选|就|要)?'+label+'(?:组|吧|的)?[。！!\\s]*$','i').test(text))return true;
 const choice=/^(?:我)?(?:选择|就选|选定|选|就要|要|换成|确定选择|确认选择)([\d排座列、，,和及\s]+?)(?:吧|。|！|!)?$/u.exec(text);
 if(!choice)return false;
 const names=choice[1].match(/\d+排\d+(?:座|列)/gu)||[];
 return /^[和及、，,\s]*$/u.test(choice[1].replace(/\d+排\d+(?:座|列)/gu,''))&&sameSeats(names,option.names);
}
