import {scopeKey} from './store.mjs';
import {afterSaleActive,currentBoundOrder} from './order-context.mjs';
import {humanTermsBoundary} from './human-terms-boundary.mjs';
const sameIdentity=(a,b)=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>a?.[k]===b?.[k]);
// An upload hint is not an image claim or permission to send it.
export function pairedImagePreparation(store,command,now=Date.now()){
 if(command?.type!=='text'||command.identity?.platform!=='xianyu'||command.notice_kind||command.order_id||command.delivery_kind||command.delivery_parts!==2)return null;
 const scope=scopeKey(command.identity),session=store.session(scope),state=session?.state;
 if(!state||session.human||state.task_id!==command.task_id||state.requirement_version!==command.requirement_version||afterSaleActive(state)||currentBoundOrder(state)||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||humanTermsBoundary(state,command.identity)||state.manual_terms_boundary?.task_id===state.task_id||state.manual_reply_cutoff?.task_id===state.task_id)return null;
 if((state.operations||[]).some(o=>!['failed','cancelled'].includes(o.status))||state.price_probe)return null;
 const source=store.db.prepare("SELECT event_id,status,body FROM commands WHERE id=? AND scope=? AND type='text'").get(command.id,scope);
 if(source?.status!=='running')return null;
 const rows=store.db.prepare('SELECT id,type,status,body,receipt FROM commands WHERE scope=? AND event_id=? ORDER BY rowid').all(scope,source.event_id);
 if(rows.length!==2||rows[0].id!==command.id||rows[1].type!=='image'||rows[1].status!=='pending'||rows[1].receipt!==null)return null;
 const text=JSON.parse(source.body),image=JSON.parse(rows[1].body);
 if(!sameIdentity(command.identity,image.identity)||image.notice_kind||image.order_id||image.delivery_kind||image.source_command_id||image.delivery_parts!==2||image.task_id!==command.task_id||image.requirement_version!==command.requirement_version||image.offer_id!==command.offer_id||JSON.stringify(image.seat_reference||null)!==JSON.stringify(text.seat_reference||null)||(!image.offer_id&&!image.seat_reference)||typeof image.png!=='string'||image.png.length>7*1024*1024)return null;
 const offer=image.offer_id&&state.offers?.find(o=>o.offer_id===image.offer_id);
 if(image.offer_id&&(!offer||offer.task_id!==state.task_id||offer.requirement_version!==state.requirement_version||!['queued','delivered'].includes(offer.status)||!Number.isFinite(Date.parse(offer.expires_at))||Date.parse(offer.expires_at)<=now))return null;
 if(image.seat_reference&&(!Number.isFinite(Date.parse(image.seat_reference.expires_at))||Date.parse(image.seat_reference.expires_at)<=now))return null;
 return {id:rows[1].id,type:'image',identity:image.identity,task_id:image.task_id,requirement_version:image.requirement_version,offer_id:image.offer_id||null,png:image.png,prepared_for:command.id};
}
