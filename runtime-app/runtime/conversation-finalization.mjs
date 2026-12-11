import {activeConversationOrderId,verifiedOrder,newInquiryApproved} from './order-context.mjs';
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
const acknowledgementEmoji=/[👍👌🙏👋🤝😊☺🙂🙌🫡✌🆗✅]/gu;
const clean=value=>String(value||'').normalize('NFKC').replace(acknowledgementEmoji,'').replace(/[\p{Emoji_Modifier}\uFE0F\u200D]/gu,'').replace(/[\s，,。.!！~～]/g,'').toLowerCase();
export function neutralAcknowledgement(message){
 if(!message||message.kind||message.origin||message.order_id||message.image||message.image_url||message.purchase_context||message.platform_message_type||message.direction==='outbound'||message.sender&&message.sender!=='buyer')return false;
 const raw=String(message.text||'').trim();if(!raw||/[?？]/.test(raw))return false;
 const text=clean(raw);
 return text? /^(?:好的?|好嘞|好哒|好滴|行(?:的|吧)?|嗯嗯?|收到|明白了?|了解|谢谢(?:您|你|啦|拉|了)?|谢啦|多谢|感谢|ok(?:ay)?)+$/.test(text):/[👍👌🙏👋🤝😊☺🙂🙌🫡✌🆗✅]/u.test(raw);
}
const isClosing=text=>{
 const value=String(text||'').trim();
 if(/\d|[?？]|退款|退票|付款|支付|下单|安排|正在|已提交|已转|换|改|座|排|场次|方案|选|确认|另购|购买|票价|核价|张|订单|链接|票码|二维码/.test(value))return false;
 return /^(?:好的?|收到|不客气|不用客气|祝您观影愉快|(?:出票后)?有(?:需要|取票问题|问题)(?:请)?随时(?:找我|联系我|联系)|您慢慢看|选好了随时跟我说|选好了告诉我)[\s，,。.!！~～]*(?:(?:(?:出票后)?有(?:需要|取票问题|问题)(?:请)?随时(?:找我|联系我|联系)|祝您观影愉快)[\s，,。.!！~～]*)?$/.test(value)
  ||/(?:^|[，,。])\s*(?:票这边)?有(?:需要|取票问题|问题)随时(?:找我|联系我)[。！!\s]*$/.test(value);
};
function humanExplanationAcknowledged(state,message,received){
 if(state.conversation_observation?.status!=='verified'||state.conversation_observation.task_id!==state.task_id)return null;
 const rows=state.conversation_observation?.messages||[];
 const manual=rows.findLast(m=>m.direction==='outbound'&&m.sender==='human_or_other'&&Number.isFinite(Date.parse(m.sent_at))&&Date.parse(m.sent_at)<=received&&Date.parse(m.sent_at)>=received-600000);
 if(!manual||manual.type!=='text'||/[?？]|\d+(?:元|排|座)|下单|拍下|付款|选择|确认|可以吗|换|改|座|排|场次|方案|另购|购买|票价|核价|张|链接|票码|二维码/.test(manual.text||''))return null;
 if(!/(?:无法|不能|不支持).{0,12}(?:退单|退款|退票)|(?:我的|我这边的?)账号出票|(?:不会|不在|没有).{0,12}(?:小程序|显示)/.test(manual.text||''))return null;
 const later=rows.filter(m=>m.direction==='inbound'&&Date.parse(m.sent_at)>Date.parse(manual.sent_at)&&Date.parse(m.sent_at)<=received+2000);
 if(!later.every(m=>m.sender==='buyer'&&m.type==='text'&&!m.order_id&&neutralAcknowledgement({text:m.text})))return null;
 return {human_explanation_message_id:manual.message_id};
}
export function closingLoop(store,scope,identity,state,message,received=Date.now()){
 if(!neutralAcknowledgement(message)||newInquiryApproved(state)||store.session(scope)?.human)return null;
 const source=store.db.prepare('SELECT rowid FROM events WHERE id=? AND scope=?').get(scope+':'+message.id,scope);if(!source)return null;
 const explained=humanExplanationAcknowledged(state,message,received);
 if(explained){
  const prior=state.conversation_observation.messages.find(m=>m.message_id===explained.human_explanation_message_id);
  const local=store.db.prepare('SELECT body FROM events WHERE scope=? AND created>? AND created<=?').all(scope,Date.parse(prior.sent_at),received);
  if(local.every(e=>neutralAcknowledgement(parse(e.body)?.message)))return explained;
 }
 const rows=store.db.prepare("SELECT * FROM commands WHERE scope=? AND type='text' AND status='succeeded' AND created BETWEEN ? AND ? ORDER BY created DESC LIMIT 32").all(scope,received-600000,received);
 for(const row of rows){
  const body=parse(row.body),receipt=parse(row.receipt);
  if(!body||body.task_id!==state.task_id||body.requirement_version!==state.requirement_version||!isClosing(body.text)||body.notice_kind||body.offer_id||body.seat_reference||receipt?.status!=='succeeded'||!receipt.message_id)continue;
  if(!['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>body.identity?.[k]===identity[k]))continue;
  const sentAt=Date.parse(receipt.observed_at)||row.created;
  if(Number(state.manual_terms_boundary?.at)>=sentAt||state.conversation_observation?.messages?.some(m=>m.direction==='outbound'&&m.sender==='human_or_other'&&Date.parse(m.sent_at)>=sentAt&&Date.parse(m.sent_at)<=received+2000))continue;
  const prior=store.db.prepare('SELECT rowid FROM events WHERE id=? AND scope=?').get(row.event_id,scope);if(!prior||prior.rowid>=source.rowid)continue;
  const intervening=store.db.prepare('SELECT body FROM events WHERE scope=? AND rowid>? AND rowid<=? ORDER BY rowid').all(scope,prior.rowid,source.rowid);
  if(intervening.every(e=>neutralAcknowledgement(parse(e.body)?.message)))return {closing_command_id:row.id};
 }
 return null;
}
const mismatch=/^(?:当前订单应付金额与报价不一致，(?:尚未发起改价|需要核实)，请先不要付款。)$/;
export function paymentWarningSnapshot(identity,state,message,text,now=Date.now()){
 if(!mismatch.test(String(text||'')))return null;
 const id=activeConversationOrderId(state,identity,message);if(!id)return null;
 const facts=[...(state.related_orders||[]),state.bound_order].filter(f=>f?.order_id===id&&verifiedOrder(identity,f)).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
 const offer=(state.offers||[]).findLast(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.status==='delivered'&&o.options?.length===1&&Number.isSafeInteger(o.options[0].total_price_cents)&&o.options[0].total_price_cents>0);
 const snapshot={kind:'order_amount_mismatch',order_id:id,offer_id:offer?.offer_id,task_id:state.task_id,requirement_version:state.requirement_version,order_amount_cents:facts?.amount_cents,quote_amount_cents:offer?.options[0].total_price_cents,order_status:facts?.status,observed_at:facts?.observed_at};
 return paymentWarningStillCurrent(snapshot,identity,facts,now)?snapshot:null;
}
export function paymentWarningStillCurrent(snapshot,identity,facts,now=Date.now()){
 const age=now-Date.parse(facts?.observed_at);
 return snapshot?.kind==='order_amount_mismatch'&&!!facts&&verifiedOrder(identity,facts)&&facts.order_id===snapshot.order_id&&facts.status===1&&facts.unpaid===true&&!facts.paid&&!facts.paid_at&&!facts.after_sale_pending&&Number.isSafeInteger(facts.amount_cents)&&facts.amount_cents>=0&&Number.isSafeInteger(snapshot.quote_amount_cents)&&snapshot.quote_amount_cents>0&&facts.amount_cents===snapshot.order_amount_cents&&facts.amount_cents!==snapshot.quote_amount_cents&&Number.isFinite(age)&&age>=-2000&&age<=30000;
}
export function duplicatePaymentWarning(store,scope,snapshot,state,now=Date.now(),current={}){
 if(!snapshot)return false;
 const keys=['kind','order_id','task_id','requirement_version','order_amount_cents','quote_amount_cents','order_status'];
 return store.db.prepare("SELECT body,status,receipt,event_id,created FROM commands WHERE scope=? AND type='text' AND status IN ('pending','running','unknown','succeeded') AND created>=? ORDER BY created DESC LIMIT 64").all(scope,now-1800000).some(row=>{
  // A new buyer message deserves an answer. Keep the suppression only for a
  // repeat within the same event (or a queue row created after this event).
  if(current?.eventId&&row.event_id!==current.eventId&&row.created<=current.created)return false;
  const body=parse(row.body),prior=body?.payment_warning;if(!prior||body.task_id!==state.task_id||body.requirement_version!==state.requirement_version)return false;
  return keys.every(k=>prior[k]===snapshot[k])&&(row.status!=='succeeded'||parse(row.receipt)?.status==='succeeded');
 });
}

export function paymentWarningContextCurrent(snapshot,identity,state){
 if(!state||snapshot.task_id!==state.task_id||snapshot.requirement_version!==state.requirement_version||activeConversationOrderId(state,identity,{})!==snapshot.order_id)return false;
 const facts=[...(state.related_orders||[]),state.bound_order].filter(f=>f?.order_id===snapshot.order_id&&verifiedOrder(identity,f)).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
 if(!facts||facts.status!==1||!facts.unpaid||facts.paid||facts.paid_at||facts.after_sale_pending||facts.amount_cents!==snapshot.order_amount_cents)return false;
 const offer=(state.offers||[]).findLast(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.status==='delivered'&&o.options?.length===1&&Number.isSafeInteger(o.options[0].total_price_cents)&&o.options[0].total_price_cents>0);
 return !!offer&&offer.offer_id===snapshot.offer_id&&offer.options[0].total_price_cents===snapshot.quote_amount_cents;
}
