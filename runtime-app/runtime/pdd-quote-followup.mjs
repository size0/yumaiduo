import {afterSaleActive} from './order-context.mjs';
import {sameSeats} from './offer-image.mjs';
import {offerExpired} from './offer-validity.mjs';

const question = /^(?:可以[买購购](?:吗|嘛|么)?|能[买購购](?:吗|嘛|么)?|还(?:可以|能)买(?:吗|嘛|么)?|这场(?:可以|能)买(?:吗|嘛|么)?|(?:这场|这两张|这俩)?(?:一共)?(?:多少[钱錢]|什么价(?:格)?|价格呢|票价呢|多少钱呢)(?:[，、\s]*(?:和这个一样吗|跟这个一样吗|和上次一样吗))?)[。！!？?\s]*$/u;

export function pddCurrentQuote(identity,state,message,now=Date.now()){
  if(identity?.platform!=='pinduoduo'||message.kind||message.origin||message.order_id||
     message.image||message.image_url||message.purchase_context||!question.test(String(message.text||'').trim())||
     state.bound_order||state.order_context||state.order_lookup||state.order_notice||afterSaleActive(state)||
     state.confirmation?.purchase_confirmed||state.confirmed_purchase||
     (state.related_orders||[]).some(order=>order.buyer_verified&&(order.after_sale_pending||[1,2].includes(order.status))))return null;
  const seats=state.request?.selected_seats;
  if(!seats?.length||seats.length!==state.request.quantity)return null;
  return (state.offers||[]).findLast(offer=>offer.task_id===state.task_id&&
    offer.requirement_version===state.requirement_version&&!offer.bound_order_id&&!offerExpired(offer,now)&&
    ['queued','delivered'].includes(offer.status)&&offer.options?.length===1&&
    sameSeats(offer.options[0].names,seats)&&Number.isSafeInteger(offer.options[0].total_price_cents)&&
    offer.options[0].total_price_cents>0)||null;
}

export function pddQuoteRetry(store,event,state,identity,message,now=Date.now()){
  const offer=pddCurrentQuote(identity,state,message,now);
  if(offer?.status!=='queued'||offer.provider!=='wanda'||state.source?.provider!=='wanda'||
     !offer.source_message_id||offer.source_message_id===message.id||
     String(offer.showtime_id)!==String(state.verified_show?.showtime_id)||
     !state.verified_show?.showtime_id||store.session(event.scope)?.human||
     [state.price_probe,...(state.probe_history||[]),...(state.operations||[])].some(item=>item&&
       ['pending','running','unknown','price_ready'].includes(item.status)))return null;
  const newest=store.db.prepare('SELECT id,status,created FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(event.scope);
  if(newest?.id!==event.id||newest.status!=='running'||now-newest.created>30000)return null;
  const rows=store.db.prepare("SELECT c.status,c.type,c.receipt,e.body FROM commands c JOIN events e ON e.id=c.event_id AND e.scope=c.scope WHERE c.scope=? AND c.type IN ('text','image') AND json_extract(c.body,'$.offer_id')=?").all(event.scope,offer.offer_id);
  const text=rows.filter(row=>row.type==='text');
  if(text.length!==1||JSON.parse(text[0].body).message.id!==offer.source_message_id)return null;
  if(['pending','running'].includes(text[0].status)&&!text[0].receipt)return {waiting:true};
  const receipt=JSON.parse(text[0].receipt||'{}');
  if(text[0].status!=='failed'||receipt.status!=='failed'||receipt.code!=='CHANNEL_SEND_NOT_ALLOWED'||
     rows.some(row=>row.type==='image'&&(row.receipt||!['cancelled','pending'].includes(row.status))))return null;
  return {seats:[...state.request.selected_seats]};
}
