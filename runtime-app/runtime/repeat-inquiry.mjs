import {afterSaleOrder,observedOrder,freshOrder,sameOrderIdentity,verifiedOrder} from './order-context.mjs';
import {recognizedSelection} from './recognized-selection.mjs';
import {wandaLocalTime} from './wanda-show-time.mjs';
import {scopeKey} from './store.mjs';
// Read only original frozen transaction records. A sidebar/history item is not a new order.
export function completedOrderScene(store,identity,state,now=Date.now()){
 const order=observedOrder(state)||afterSaleOrder(state),scope=scopeKey(identity);
 if(!verifiedOrder(identity,order)||!freshOrder(order,now)||![3,4,5,6].includes(order.status)||order.after_sale_pending&&![5,6].includes(order.status)||state.order_lookup)return null;
 const has=t=>!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t),shows=[];
 const add=show=>{if(show?.cinema_id&&show.film_name&&Number.isFinite(show.start_time_ms))shows.push(show);};
 if(has('lp_fulfillments'))for(const row of store.db.prepare('SELECT contract,offer FROM lp_fulfillments WHERE scope=? AND platform_order_id=?').all(scope,order.order_id)){const c=JSON.parse(row.contract);if(scopeKey(c.identity)===scope)add(JSON.parse(row.offer).show);}
 for(const table of ['channel_payment_evidence','taobao_paid_orders'])if(has(table))for(const row of store.db.prepare('SELECT body FROM '+table+' WHERE scope=? AND order_id=?').all(scope,order.order_id))add(JSON.parse(row.body).frozen_offer?.show);
 if(has('order_links')){const link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,order.order_id);if(link){const row=store.db.prepare("SELECT body FROM commands WHERE id=? AND scope=? AND type IN ('reprice','payment_contract')").get(link.operation_id,scope);if(row){const b=JSON.parse(row.body);if(b.order_id===order.order_id&&scopeKey(b.identity)===scope)add(b.frozen_offer?.show);}}}
 if(has('issuance_bindings'))for(const row of store.db.prepare('SELECT contract FROM issuance_bindings WHERE scope=?').all(scope)){const c=JSON.parse(row.contract);if(c.platform_order_id===order.order_id&&scopeKey(c.identity)===scope)add(c.show);}
 // Independently fulfilled orders may have a delivered quote and verified
 // delivery binding without an Agent reprice or issuance command.
 const delivery=state.delivery_order_context,paidAt=Date.parse(order.paid_at);
 if(!shows.length&&Number.isFinite(paidAt)&&order.paid===true
    &&delivery?.task_id===state.task_id&&delivery.order_id===order.order_id
    &&sameOrderIdentity(delivery.identity,identity)&&state.bound_order?.order_id===order.order_id
    &&verifiedOrder(identity,state.bound_order)){
   for(const offer of state.offers||[]){
     if(offer.status!=='delivered'||offer.task_id!==state.task_id
       ||offer.bound_order_id&&offer.bound_order_id!==order.order_id
       ||!(Date.parse(offer.delivered_at)<=paidAt)
       ||offer.options?.length!==1||offer.options[0].total_price_cents!==order.amount_cents
       ||offer.show?.showtime_id!==offer.showtime_id)continue;
     add(offer.show);
   }
 }
 const signatures=new Set(shows.map(s=>JSON.stringify([String(s.cinema_id),s.film_name,s.start_time_ms])));
 if(signatures.size!==1)return order.status===4?{order_id:order.order_id,status:4,show:null,transactions_authorized:false}:null;
 return {order_id:order.order_id,status:order.status,show:structuredClone(shows[0]),transactions_authorized:false};
}
const normalizedTitle=value=>String(value||'').normalize('NFKC').replace(/[\s《》]/gu,'').toLowerCase();
export function newShowImageEvidence(state,prior,message,now=Date.now()){
 const image=state.task_image,r=state.recognition;
 if(!prior||!image||image.task_id!==state.task_id||!r?.show?.id||!r.cinema?.id||!r.movie?.name||r.match_level!=='EXACT'||r.ocr?.isSeatSelection!==true)return null;
 const extraction=state.extractions?.findLast(e=>e.message_id===image.message_id&&e.kind==='liangpiao'&&e.status==='success'&&e.result?.recognize_id===r.recognize_id);
 const start=Date.parse(r.show.start_time);
 const sameHall=!prior.show?.hall_name||!r.show.hall||normalizedTitle(r.show.hall)===normalizedTitle(prior.show.hall_name);
 const sameShow=start===prior.show?.start_time_ms&&normalizedTitle(r.movie.name)===normalizedTitle(prior.show?.film_name)&&sameHall;
 if(!extraction||!Number.isFinite(start)||start<=now||sameShow||message.order_id)return null;
 return {image_message_id:image.message_id,reference:String(r.show.id),cinema:r.cinema.name,movie:r.movie.name,start_time:r.show.start_time,recognition:structuredClone(r)};
}

export function shippedOrderScreenshotInquiry(state,prior,message){
  if(!message.image||message.origin||message.kind||!prior?.show||state.order_lookup
    ||(state.operations||[]).some(o=>['pending','running','unknown'].includes(o.status))
    ||[state.price_probe,...(state.probe_history||[])].some(p=>['pending','unknown','price_ready'].includes(p?.status)))return null;
  const text=String(message.text||'').trim();
  if(text&&(/旧单|原单|上一单|之前|昨天|这笔订单|售后|换票|换场|改签|退票|退款|取票|出票错|发货|错了|核对/.test(text)
    ||!/(多少钱|什么价|什么价格|怎么卖|能帮.*买|另买|再买|报价|价格多少|要这场)/.test(text)))return null;
  const scene=newShowImageEvidence(state,prior,message),r=scene?.recognition;
  const local=r&&wandaLocalTime(Date.parse(r.show.start_time));
  const seats=recognizedSelection(r);
  if(!local||scene.image_message_id!==message.id||!r.cinema.name||!r.cinema.city||!r.show.hall
    ||normalizedTitle(r.ocr.film)!==normalizedTitle(r.movie.name)
    ||String(r.ocr.showtime||'').replace('T',' ').slice(0,16)!==local.local_datetime)return null;
  return {...scene,request:{city_name:r.cinema.city,cinema_name:r.cinema.name,movie:r.movie.name,
    date:local.date,time:local.time,hall:r.show.hall,...(seats?{selected_seats:seats,quantity:seats.length}:{})}};
}
