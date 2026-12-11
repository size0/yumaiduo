import {createHash} from 'node:crypto';
import {PURCHASE_PAID_NOTICE} from './purchase-paid-notice.mjs';

const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const same=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>typeof a?.[k]==='string'&&a[k]===b?.[k]);

// Only the locally generated notice for this exact submission is non-input.
// A kind label alone cannot exempt a later buyer event from transaction guards.
export function ownSubmittedTermsEvent(store,event,operation){
 const original=store.db.prepare('SELECT * FROM events WHERE id=?').get(operation.event_id);
 const source=parse(original?.body),body=parse(event?.body),command=parse(operation.body);
 const message=body?.message,submitted=source?.message;
 if(operation.type!=='reprice'||!original||event?.scope!==operation.scope||original.scope!==operation.scope||event.status!=='completed'
  ||!same(source?.identity,command?.identity)||!same(body?.identity,command?.identity)||command.identity.platform!=='xianyu'
  ||submitted?.kind!=='submitted_order'||submitted.text!=='我已拍下，待付款'||submitted.origin||submitted.order_id!==command.order_id
  ||message?.kind!=='purchase_terms_notice'||message.source_event_id!==original.id||message.origin
  ||Object.keys(message).some(k=>!['id','kind','source_event_id'].includes(k)))return false;
 const id='purchase-terms:v2:'+digest([operation.scope,'submitted_order',command.order_id]);
 if(message.id!==id||event.id!==operation.scope+':'+id)return false;
 const notice=store.db.prepare('SELECT * FROM commands WHERE id=?').get(id),payload=parse(notice?.body);
 return notice?.scope===operation.scope&&notice.event_id===event.id&&notice.type==='text'
  &&same(payload?.identity,command.identity)&&payload.notice_kind==='purchase_terms'&&payload.notice_stage==='submitted_order'
  &&payload.order_id===command.order_id&&payload.source_event_id===original.id
  &&payload.notice_source_sha256===digest([original.id,original.body])&&payload.text===PURCHASE_PAID_NOTICE;
}
