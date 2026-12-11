import {activeConversationOrderId,afterSaleActive} from './order-context.mjs';
import {isShippingNotice} from './conversation-observation.mjs';
export function failureNotice(identity,state,message,{scope,eventId,code,causeCode,now=Date.now()}){
 if(['order_paid','channel_payment_evidence'].includes(message.kind)||isShippingNotice(message))return null;
 const orderId=activeConversationOrderId(state,identity,message),review=!!orderId&&(afterSaleActive(state)||!!state.order_lookup);
 const modelFault=/^MODEL_(?:BALANCE|AUTH|RATE_LIMIT|HTTP|CONNECTION|STREAM|TRUNCATED|FINISH)$/.test(code||'');
 const contextChanged=code==='CONVERSATION_ORDER_CHANGED'||causeCode==='CONVERSATION_ORDER_CHANGED';
 const kind=review?'order_review':state.price_probe?.status==='unknown'?'price_review':contextChanged?'order_context_changed':'query_unavailable';
 let text=review?'这笔订单的状态或票面需要店家核查，请不要重复下单或付款。':kind==='price_review'?'核价结果暂未确认，需要店家核查，请先不要付款。':kind==='order_context_changed'?'下单信息需要重新核对，请先不要重复拍单或付款。':'这次暂未查到结果，请稍后重试。';
 if(modelFault&&!review){
  const q=state.request||{},known=!!(q.cinema_name||q.movie||state.task_image);
  text=message.image_url||message.image?'图片已收到，这次还没完成核价，请先不要付款。':!known&&/^(?:您好?|在吗|在不在)[？?！!。\s]*$/.test(message.text||'')?'在的，您想看哪家影院、哪部电影？':known?'您的购票信息已保留，这次还没核实好价格，请先不要付款。':'可以代买，先告诉我影院和场次，我核实后再给您下单说明。';
 }
 const key=review?'order-review:'+scope+':'+orderId:'runtime-failure:'+scope+':'+(modelFault?'model':state.task_id||eventId)+':'+kind+':'+Math.floor(now/300000);
 return {key,body:{identity,failure_kind:kind,...(review?{notice_kind:'order_review',order_id:orderId}:{}),text}};
}
