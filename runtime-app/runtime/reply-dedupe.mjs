// Three independent idempotency layers. Text equality is the weakest signal and
// must never block a new, valid buyer event.
const REASK=/(?:再说|再发|重发|再讲|没看到|看不到|没收到|多少钱|怎么卖|多少钱来着|再报|多少呀|价格呢|一张多少|两张多少)/u;
export const eventKey=eventId=>String(eventId||'');
export const operationKey=({type,orderId,offerId,targetAmountCents})=>[type,orderId||'',offerId||'',Number.isSafeInteger(targetAmountCents)?targetAmountCents:''].join('|');
export const replyKey=({eventId,purpose,offerId,requirementVersion,taskId})=>[eventId,purpose||'text',offerId||'',requirementVersion??'',taskId||''].join('|');
export function isRepeatRequest(text){return REASK.test(String(text||''));}
export function dedupeDecision({eventConsumed=false,operationDone=false,replySent=false,buyerText='',sameBuyerEvent=false,windowMs=180000,lastSameTextAt=0,now=Date.now()}){
  if(eventConsumed)return {send:false,reason:'event_already_consumed'};
  if(operationDone)return {send:false,reason:'operation_already_applied'};
  if(replySent&&isRepeatRequest(buyerText))return {send:true,reason:'buyer_asked_again'};
  if(replySent)return {send:false,reason:'reply_task_done'};
  if(sameBuyerEvent&&lastSameTextAt>0&&now-lastSameTextAt<windowMs)return {send:false,reason:'same_event_same_text'};
  return {send:true,reason:'new_task'};
}