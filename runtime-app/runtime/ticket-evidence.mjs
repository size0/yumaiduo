// Normalize genuine delivery evidence without treating Liangpiao as Wanda.
import {scopeKey} from './store.mjs';
import {afterSaleHeld} from './order-ownership.mjs';
import {manualContractRecord,manualContractCurrent} from './manual-paid-handoff.mjs';

const hasTable=(store,name)=>!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
export function ticketEvidence(store,scope,selector,{requireDelivery=false}={}){
  let evidence;
  if(selector.lp_job_id&&hasTable(store,'lp_fulfillments')){
    const row=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(selector.lp_job_id,scope);
    if(!row||!['TICKETED','DELIVERED','DELIVERY_REVIEW'].includes(row.state)||!row.image_data||!row.delivery_command_id)return null;
    const contract=JSON.parse(row.contract),offer=JSON.parse(row.offer),result=JSON.parse(row.result||'{}');
    if(result.status!=='ticketed'||!result.ticket_codes?.length||!result.actual_seats?.length)return null;
    evidence={provider:'liangpiao',identity:contract.identity,platform_order_id:row.platform_order_id,amount_cents:contract.total_sell_cents,
      show:offer.show,seats:result.actual_seats,image_data:row.image_data,source_command_id:row.delivery_command_id,
      selector:{lp_job_id:row.id},ticket_codes:result.ticket_codes,ticket_images:result.ticket_images,actual_seats:result.actual_seats,job_state:row.state};
  }else if(selector.issuance_order_id&&hasTable(store,'issuance_bindings')){
    const row=store.db.prepare('SELECT * FROM issuance_bindings WHERE order_id=? AND scope=?').get(selector.issuance_order_id,scope);
    if(!row?.image_data||!row.image_hash)return null;
    const contract=JSON.parse(row.contract),binding=JSON.parse(row.binding);
    evidence={provider:'wanda',identity:contract.identity,platform_order_id:contract.platform_order_id,amount_cents:contract.amount_cents,
      show:contract.show,seats:contract.seats,image_data:row.image_data,source_command_id:row.command_id,
      selector:{issuance_order_id:row.order_id},binding_id:binding.binding_id};
  }else return null;
  if(!evidence.identity||scopeKey(evidence.identity)!==scope||afterSaleHeld(store,scope,evidence.platform_order_id))return null;
  const source=evidence.source_command_id?store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type='image'").get(evidence.source_command_id,scope):null;
  const body=source?JSON.parse(source.body):null,receipt=source?JSON.parse(source.receipt||'{}'):null;
  const bound=!!body&&scopeKey(body.identity)===scope&&body.png===evidence.image_data&&body.order_id===evidence.platform_order_id&&body.expected_amount_cents===evidence.amount_cents
    &&(evidence.provider==='liangpiao'?body.notice_kind==='lp_ticket'&&body.lp_job_id===selector.lp_job_id:body.notice_kind==='issuance'&&body.binding_id===evidence.binding_id);
  if(evidence.provider==='liangpiao'&&!bound)return null;
  evidence.source_body=bound?body:null;
  evidence.delivered=bound&&source.status==='succeeded'&&typeof receipt?.message_id==='string'&&!!receipt.message_id
    &&(evidence.provider!=='liangpiao'||evidence.job_state==='DELIVERED');
  return requireDelivery&&!evidence.delivered?null:evidence;
}

export function ticketCandidates(store,scope,orderId){
  const selectors=[];
  if(hasTable(store,'issuance_bindings'))for(const row of store.db.prepare('SELECT order_id FROM issuance_bindings WHERE scope=? AND image_hash IS NOT NULL').all(scope))selectors.push({issuance_order_id:row.order_id});
  if(hasTable(store,'lp_fulfillments'))for(const row of store.db.prepare('SELECT id FROM lp_fulfillments WHERE scope=? AND image_data IS NOT NULL').all(scope))selectors.push({lp_job_id:row.id});
  return selectors.map(s=>ticketEvidence(store,scope,s,{requireDelivery:!!s.lp_job_id})).filter(e=>e&&(!orderId||e.platform_order_id===orderId));
}

export async function verifySupplierTicket(evidence,business){
  if(!evidence)return false;
  if(evidence.provider!=='liangpiao')return true;
  if(!business)return false;
  const value=await business(evidence.identity,'lp_poll',{job_id:evidence.selector.lp_job_id});
  return value?.status==='ticketed'&&(evidence.delivery_kind!=='pickup'||value.order_no===evidence.supplier_order_no&&value.pickup_link===evidence.pickup_link)&&JSON.stringify(value.ticket_codes)===JSON.stringify(evidence.ticket_codes)
    &&JSON.stringify(value.actual_seats)===JSON.stringify(evidence.actual_seats)&&(!evidence.ticket_images||JSON.stringify(value.ticket_images)===JSON.stringify(evidence.ticket_images));
}

// Pickup-page delivery is a separate, acknowledged text channel, never an image ACK.
export function pickupLink(value){
 try{const u=new URL(value);return typeof value==='string'&&value.length<=2000&&!/[\s\x00-\x1f\x7f]/.test(value)&&value.startsWith('https://t-v3.liangpiao.net.cn/')&&u.protocol==='https:'&&u.hostname==='t-v3.liangpiao.net.cn'&&!u.username&&!u.password&&!u.port&&!u.hash&&u.pathname!=='/'?value:null;}catch{return null;}
}
export function pickupNoticeText(kind,link){return kind==='lp_progress'?`订单已提交出票，您可以通过下方链接查看进度；出票后该页面会显示取票码，请妥善保管链接：\n${link}`:'出票成功，请点击上方链接查看取票码，并核对影院、场次和座位。';}
export function pickupDeliveryEvidence(store,scope,selector){
 if(!selector.lp_job_id||!hasTable(store,'lp_fulfillments')||!hasTable(store,'lp_notice_enrollment'))return null;
 const row=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=?').get(selector.lp_job_id,scope);
 if(!row||!['TICKETED','DELIVERED','DELIVERY_REVIEW'].includes(row.state)||!row.supplier_order_no||!store.db.prepare('SELECT 1 FROM lp_notice_enrollment WHERE job_id=?').get(row.id))return null;
 const contract=JSON.parse(row.contract),result=JSON.parse(row.result||'{}'),identity=contract.identity,link=pickupLink(result.pickup_link);
 if(!originalTicketDelivered(store,row,result))return null;
 if(identity?.platform!=='pinduoduo'||scopeKey(identity)!==scope||result.status!=='ticketed'||result.order_no!==row.supplier_order_no||!result.ticket_codes?.length||result.actual_seats?.length!==contract.quantity||!link||afterSaleHeld(store,scope,row.platform_order_id))return null;
 // An unconfirmed in-flight ticket image is never bypassed with a replacement.
 if(row.delivery_command_id&&row.delivery_command_id!=='lp-ticket:'+row.id)return null;
 const image=row.delivery_command_id&&store.db.prepare('SELECT status FROM commands WHERE id=? AND scope=?').get(row.delivery_command_id,scope);
 if(image&&['running','unknown'].includes(image.status))return null;
 const manual=manualContractRecord(store,identity,row.operation_id);
 if(manual&&!manualContractCurrent(store,identity,row.operation_id,{jobId:row.id}))return null;
 const source=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(manual?.delivery_event_id||scope+':channel-paid:'+row.operation_id,scope);
 const sourceBody=source&&JSON.parse(source.body);
 if(!sourceBody||scopeKey(sourceBody.identity)!==scope)return null;
 const consumer=sourceBody.message?.reply_consumer_id;
 if(typeof consumer!=='string'||!consumer||!manual&&!hasTable(store,'channel_payment_evidence'))return null;
 if(!manual){const payment=store.db.prepare('SELECT body FROM channel_payment_evidence WHERE id=? AND scope=? AND order_id=?').get(row.operation_id,scope,row.platform_order_id);if(!payment||JSON.parse(payment.body).reply_consumer_id!==consumer)return null;}
 const notices={};
 for(const kind of ['lp_progress','lp_ready']){
  const id=(kind==='lp_progress'?'lp-progress:':'lp-ready:')+row.id;
  const cmd=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type='text' AND status='succeeded'").get(id,scope);
  if(!cmd)return null;
  const b=JSON.parse(cmd.body),ack=JSON.parse(cmd.receipt||'{}'),event=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(cmd.event_id,scope);
  if(typeof ack.message_id!=='string'||!ack.message_id||!event||JSON.parse(event.body).message?.reply_consumer_id!==consumer||scopeKey(b.identity)!==scope||b.lp_job_id!==row.id||b.order_id!==row.platform_order_id||b.expected_amount_cents!==contract.total_sell_cents||b.notice_kind!==kind||b.pickup_link!==link||b.text!==pickupNoticeText(kind,link)||b.shipping_policy!=='pdd-lp-notice-ack-v1')return null;
  notices[kind]={cmd,body:b};
 }
 if(notices.lp_ready.body.auto_ship!==true)return null;
 return {provider:'liangpiao',delivery_kind:'pickup',identity,platform_order_id:row.platform_order_id,amount_cents:contract.total_sell_cents,
   show:JSON.parse(row.offer).show,seats:result.actual_seats,ticket_codes:result.ticket_codes,actual_seats:result.actual_seats,selector:{lp_job_id:row.id},
   source_command_id:notices.lp_ready.cmd.id,source_body:notices.lp_ready.body,delivered:true,pickup_link:link,supplier_order_no:row.supplier_order_no};
}

// For new supplier-image deliveries, text ACKs cannot substitute for the image ACK.
export function originalTicketDelivered(store,row,detail){
 if(!detail?.ticket_images?.length)return true;
 const image=ticketEvidence(store,row.scope,{lp_job_id:row.id},{requireDelivery:true});
 if(!image?.delivered||JSON.stringify(image.ticket_images)!==JSON.stringify(detail.ticket_images))return false;
 const sent=store.db.prepare('SELECT receipt FROM commands WHERE id=? AND scope=?').get(image.source_command_id,row.scope);return JSON.parse(sent?.receipt||'{}').status==='succeeded';
}
