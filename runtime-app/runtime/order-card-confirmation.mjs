import {offerExpired} from './offer-validity.mjs';
import {sameSeats} from './offer-image.mjs';
import {currentBoundOrder} from './order-context.mjs';
import {randomUUID} from 'node:crypto';
import {purchaseRevoked} from './purchase-continuity.mjs';
import {quoteDeliveredAt,quoteAckEpoch,checkoutNoticeMatches} from './plain-quote-ack.mjs';

const sameIdentity=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>a?.[k]===b?.[k]);
function terms(o,p){
 return JSON.stringify([o.provider,String(o.showtime_id),String(o.show?.cinema_id||''),p.quantity,p.total_price_cents,[...p.seat_ids].sort()]);
}
// A blocked newer presentation is not delivery evidence. An older option can
// anchor submission only with its real delivery and the buyer's explicit label.
function selectedDeliveredOption(state,history,card,now){
 const q=state.quote,r=state.request,show=state.verified_show,at=Date.parse(card.sent_at),captured=Date.parse(q?.captured_at);
 if(history.complete!==true||history.selection_coverage_complete!==true||state.source?.provider!=='wanda'||q?.status!=='quoted'||q.quantity!==r.quantity
  ||!Number.isSafeInteger(q.total_price_cents)||q.total_price_cents<=0||!sameSeats(r.selected_seats,q.selected_seats?.map(s=>s.name))
  ||!Number.isFinite(captured)||captured>now+2000
  ||!show?.cinema_id||String(state.mapping?.wanda_cinema_id)!==String(show.cinema_id)||String(q.showtime_id)!==String(show.showtime_id))return null;
 const choices=history.messages.filter(m=>m.sender==='buyer'&&m.direction==='inbound'&&m.type==='text'&&Date.parse(m.sent_at)<at);
 const choice=choices.findLast(m=>/^[ABC]$/i.test(m.text?.trim()||''));
 if(!choice)return null;
 const chosenAt=Date.parse(choice.sent_at),label=choice.text.trim().toUpperCase();
 const tail=history.messages.filter(m=>m.message_id!==choice.message_id&&m.message_id!==card.message_id&&Date.parse(m.sent_at)>=chosenAt&&Date.parse(m.sent_at)<=at);
 if(tail.some(m=>m.direction==='inbound'&&[chosenAt,at].includes(Date.parse(m.sent_at))))return null;
 const row=String(r.selected_seats[0]||'').match(/^(\d+)排/)?.[1];
 const digits='零一二三四五六七八九';
 const rowNumber=text=>{const m=/^第?([0-9一二三四五六七八九十]+)排[。！!\s]*$/.exec(text?.trim()||'');if(!m)return null;const n=m[1];if(/^\d+$/.test(n))return Number(n);if(n.includes('十')){const [a,b]=n.split('十');return (a?digits.indexOf(a):1)*10+(b?digits.indexOf(b):0);}return digits.indexOf(n);};
 if(!row||r.selected_seats.some(s=>!s.startsWith(row+'排')))return null;
 const options=state.offers.filter(o=>o.status==='delivered'&&o.task_id===state.task_id&&o.provider==='wanda'&&!o.reference_only&&!o.alternative_for?.length
  &&!offerExpired(o)&&Date.parse(o.delivered_at)<chosenAt&&String(o.showtime_id)===String(show.showtime_id)&&String(o.show?.cinema_id)===String(show.cinema_id))
  .flatMap(offer=>offer.options.filter(p=>p.label===label).map(option=>({offer,option})));
 if(!options.length||new Set(options.map(x=>terms(x.offer,x.option))).size!==1)return null;
 const picked=options.at(-1),p=picked.option;
 const confirmation=state.confirmation?.purchase_confirmed?state.confirmation:state.confirmed_purchase;
 const confirmedMessage=history.messages.find(m=>m.message_id===confirmation?.message_id&&m.direction==='inbound'&&m.sender==='buyer'&&m.type==='text');
 const confirmed=confirmation?.purchase_confirmed===true&&confirmation.offer_id===picked.offer.offer_id&&
  confirmation.option===label&&picked.offer.requirement_version===state.requirement_version&&
  !confirmation.bound_order_id&&typeof confirmation.buyer_evidence==='string'&&confirmation.buyer_evidence===confirmedMessage?.text&&
  /^(?:好的?|可以|确认|确定|行|要的|对|没问题)[。！!\s]*$/u.test(confirmedMessage?.text||'')&&
  Number.isFinite(confirmation.received_at)&&confirmation.received_at<=now&&
  Date.parse(confirmedMessage.sent_at)>chosenAt&&Date.parse(confirmedMessage.sent_at)<at;
 if(tail.some(m=>m.direction==='inbound'&&(m.sender!=='buyer'||m.type!=='text'||purchaseRevoked(m.text)||
  rowNumber(m.text)!==Number(row)&&!(confirmed&&/^(?:好的?|可以|确认|确定|行|要的|对|没问题)[。！!\s]*$/u.test(m.text||'')))||
  m.direction==='outbound'&&m.sender!=='agent'))return null;
 if(p.quantity!==r.quantity||p.total_price_cents!==q.total_price_cents||!sameSeats(p.names,r.selected_seats)
  ||p.seat_ids?.length!==p.quantity||new Set(p.seat_ids).size!==p.quantity||q.selected_seats.length!==p.quantity
  ||JSON.stringify([...p.seat_ids].sort())!==JSON.stringify(q.selected_seats.map(s=>s.seat_id).sort()))return null;
 return {...picked,selection_message_id:choice.message_id};
}

export function adoptSubmittedSelection(state,selected){
 if(!selected?.selection_message_id)return selected;
 const source=selected.offer,offer={...structuredClone(source),offer_id:randomUUID(),requirement_version:state.requirement_version,
  options:[structuredClone(selected.option)],delivery_source_offer_id:source.offer_id,selection_message_id:selected.selection_message_id,
  submission_card_message_id:selected.card_message_id};
 // Inherit only an actual delivered option; never promote the blocked queued one.
 state.offers.push(offer);
 return {...selected,offer,option:offer.options[0]};
}
export function manualPriceNotice(state,orderId,after){
 const history=state.conversation_observation,at=Date.parse(after);
 return history?.status==='verified'&&history.task_id===state.task_id&&Number.isFinite(at)
  ?history.messages.findLast(m=>m.sender==='human_or_other'&&m.direction==='outbound'&&m.type==='other'&&m.order_id===orderId
    &&Date.parse(m.sent_at)>=at&&/我已修改价格|订单已改价|改价完成/.test(m.text||'')):null;
}
function laterQuoteAgreement(history,offer,message,card,state){
 if(history.complete!==true||history.selection_coverage_complete!==true||message.kind||message.image||message.image_url||
  !/^(?:好的?|可以|就这个|确认|确定|行|要的|对|没问题|(?:麻烦)?改价)[。！!\s]*$/u.test(message.text||''))return false;
 const ack=offer.text_delivery_evidence,at=quoteDeliveredAt(offer,history);
 const captured=Date.parse(history.captured_at),ids=new Set();
 if(!Number.isFinite(captured)||history.messages.some(m=>{const date=Date.parse(m.sent_at);if(typeof m.message_id!=='string'||!m.message_id||ids.has(m.message_id)||!Number.isFinite(date)||date>captured+2000)return true;ids.add(m.message_id);return false;}))return false;
 const current=history.messages.findLast(m=>m.sender==='buyer'&&m.direction==='inbound');
 if(!ack||ack.command_created_at<quoteAckEpoch||Date.parse(card.sent_at)<quoteAckEpoch||current?.message_id!==message.id||current.type!=='text'||current.text!==message.text||
  !Number.isFinite(at)||Date.parse(current.sent_at)<=at||Date.parse(current.sent_at)<=Date.parse(card.sent_at))return false;
 const quote=history.messages.find(m=>m.message_id===ack.message_id&&m.direction==='outbound'&&m.sender==='agent'&&m.type==='text');
 if(!quote)return false;
 return history.messages.filter(m=>Date.parse(m.sent_at)>=Date.parse(quote.sent_at)&&m.message_id!==quote.message_id&&m.message_id!==current.message_id)
  .every(m=>m.message_id===card.message_id||m.direction==='outbound'&&m.sender==='agent'&&m.type==='text'&&checkoutNoticeMatches(state,m,card.order_id));
}
export function submittedOrderOffer(state,message,identity,now=Date.now(),{allowExpired=false}={}){
 if(state.buyer_city_correction?.task_id===state.task_id&&state.buyer_city_correction.status==='order_review')return null;
 if(identity?.platform!=='xianyu'||state.inquiry_context?.awaiting_order)return null;
 const history=state.conversation_observation;
 if(history?.status!=='verified'||history.task_id!==state.task_id)return null;
 const laterAck=!message.order_id&&!message.origin&&/^(?:好的?|可以|就这个|确认|确定|行|要的|对|没问题|(?:麻烦)?改价)[。！!\s]*$/u.test(message.text||'');
 const orderId=message.order_id||currentBoundOrder(state)?.order_id||(laterAck?state.order_context?.order_id:null);
 if(!orderId||!message.order_id&&!laterAck&&!/^(?:(?:请|麻烦)?你|请|麻烦)?改(?:一下)?价[吧啊呀。！!\s]*$/.test(message.text||'')&&message.origin!=='operator_order_continuation')return null;
 const facts=[state.bound_order,...(state.related_orders||[])].filter(f=>f?.order_id===orderId&&f.buyer_verified===true&&sameIdentity(f.identity,identity))
  .sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
 const age=now-Date.parse(facts?.observed_at);
 if(facts?.status!==1||facts.unpaid!==true||facts.paid||facts.paid_at||facts.after_sale_pending||!Number.isFinite(age)||age< -2000||age>30000)return null;
 const other=(state.related_orders||[]).some(f=>f.order_id!==orderId&&sameIdentity(f.identity,identity)&&f.buyer_verified&&f.status===1&&f.unpaid);
 if(other)return null;
 const cards=history.messages.filter(m=>m.direction==='inbound'&&m.type==='other'&&m.order_id===orderId&&m.text==='我已拍下，待付款');
 const card=message.order_id&&message.origin!=='operator_order_continuation'?cards.find(m=>m.message_id===message.id):cards.at(-1);
 if(!card)return null;
 const at=Date.parse(card.sent_at);
 const offers=(state.offers||[]).filter(o=>o.status==='delivered'&&o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&(allowExpired||!offerExpired(o))
  &&!o.reference_only&&!o.alternative_for?.length&&o.options?.length===1&&(quoteDeliveredAt(o,history)<at||laterAck&&laterQuoteAgreement(history,o,message,card,state))&&o.options[0].quantity===state.request.quantity
  &&sameSeats(o.options[0].names,state.request.selected_seats)&&Number.isSafeInteger(o.options[0].total_price_cents)&&o.options[0].total_price_cents>0
  &&o.options[0].seat_ids?.length===o.options[0].quantity&&new Set(o.options[0].seat_ids).size===o.options[0].quantity
  &&(!o.bound_order_id||o.bound_order_id===orderId));
 if(!offers.length){
  const chosen=selectedDeliveredOption(state,history,card,now);
  if(!chosen||chosen.offer.bound_order_id&&chosen.offer.bound_order_id!==orderId
   ||facts.amount_cents!==chosen.option.total_price_cents&&manualPriceNotice(state,orderId,card.sent_at))return null;
  return {...chosen,order_id:orderId,card_message_id:card.message_id,terms:terms(chosen.offer,chosen.option)};
 }
 if(new Set(offers.map(o=>terms(o,o.options[0]))).size!==1)return null;
 const offer=offers.at(-1);
 if(laterAck&&!/^(?:(?:请|麻烦)?你|请|麻烦)?改(?:一下)?价[吧啊呀。！!\s]*$/u.test(message.text||'')&&!laterQuoteAgreement(history,offer,message,card,state))return null;
 if(facts.amount_cents!==offer.options[0].total_price_cents&&manualPriceNotice(state,orderId,card.sent_at))return null;
 return {offer,option:offer.options[0],order_id:orderId,card_message_id:card.message_id,buyer_acknowledgement:laterAck&&laterQuoteAgreement(history,offer,message,card,state),terms:terms(offer,offer.options[0])};
}
export async function renewSubmittedLiangpiao(selection,state,recheck,now=Date.now()){
 const offer=selection?.offer,option=selection?.option;
 if(!offer||offer.provider!=='liangpiao'||!offerExpired(offer)||option.quantity!==state.request.quantity)return false;
 const value=await recheck(offer.provider_reference),fresh=value?.quote;
 if(fresh?.status!=='quoted'||fresh.total_price_cents!==option.total_price_cents||fresh.quantity!==option.quantity
  ||String(fresh.showtime_id)!==String(offer.showtime_id)||!sameSeats(fresh.selected_seats?.map(s=>s.name),option.names)
  ||JSON.stringify(fresh.selected_seats.map(s=>s.seat_id).sort())!==JSON.stringify([...option.seat_ids].sort())
  ||!Number.isFinite(Date.parse(fresh.expires_at))||Date.parse(fresh.expires_at)<=now||!fresh.supplier_contract_reference)return false;
 offer.prior_expires_at??=offer.expires_at;offer.expires_at=fresh.expires_at;offer.revalidated_at=new Date(now).toISOString();
 option.quote=fresh;option.unit_price_cents=fresh.unit_price_cents;state.quote=fresh;
 return true;
}
export function continuationProvider(provider,selection){
 const steps=[{name:'bind_order',args:{order_id:selection.order_id}},
  {name:'confirm_offer',args:{offer_id:selection.offer.offer_id,option:selection.option.label}},
  {name:'request_reprice',args:{offer_id:selection.offer.offer_id}}];let index=0,fallback=false;
 return {async *stream(args){
  if(args.messages[0]?.content?.includes('交易确认核验器')){yield* provider.stream(args);return;}
  const last=args.messages.at(-1);
  if(last?.role==='tool'){try{const r=JSON.parse(last.content);if(r.status==='error'||r.status==='needs_requote'||r.status==='seats_selected')fallback=true;}catch{fallback=true;}}
  if(!fallback&&index<steps.length){const step=steps[index++];yield {type:'completion',message:{role:'assistant',content:null,tool_calls:[{id:'order-card-step-'+index,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args)}}]}};return;}
  yield* provider.stream(args);
 }};
}
