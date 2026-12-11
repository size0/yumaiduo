import {attachOrderDetail} from './order-event.mjs';

// The caller verifies the original signature before parsing/forwarding. An ACK
// means the central event queue accepted the event, never that a command ran.
export async function forwardWebhook(event, {client, tenantId, backend, drain, canForward}) {
  await attachOrderDetail(event, client, tenantId);
  if(event.event==='order.paid'&&typeof canForward==='function'){
    const detail=event._order_detail;
    const aftersale=['refundStatus','afterSaleStatus','after_sale_pending'].some(k=>detail?.[k]!==undefined&&![null,false,0,'0',''].includes(detail[k]));
    if(!canForward()||detail?.orderStatus!==2||aftersale)
      return {status:202,data:{ok:true,accepted:true,held:true}};
  }
  const out = await backend('/api/v1/events', 'POST', event);
  if (out.status >= 400) return {status:502, data:out.data};
  if (!out.data || out.data.ok !== true || out.data.accepted !== true || out.data.verified === false)
    return {status:502, data:{ok:false,error:'EVENT_STORAGE_NOT_CONFIRMED'}};
  // Execution has a durable command journal and its own periodic drain. Its
  // failure cannot turn an already persisted event into a delivery failure.
  if (typeof drain === 'function')
    queueMicrotask(() => Promise.resolve().then(drain).catch(() => {
      console.error('webhook command drain failed; durable queue retained');
    }));
  return {status:202, data:out.data};
}
