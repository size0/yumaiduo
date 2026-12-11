// Recover a missing ingress image as read-only context for a NEW buyer turn.
// The original screenshot identity is retained; it is never a buyer confirmation.
import {createHash} from 'node:crypto';
export function contextBuyerImage(state,message,now=Date.now(),identity={}){
 const h=state.conversation_observation;
 if(state.task_image||state.source||state.recognition||state.offers?.length||state.bound_order||state.order_context||state.confirmation||state.after_sale_context||message.order_id||message.kind||message.origin||message.image||message.image_url||!message.text?.trim())return null;
 if(['city_name','cinema_name','movie','date','time','hall'].some(k=>state.request?.[k])||state.request?.selected_seats?.length||Object.values(state.operations||{}).some(o=>['pending','running','unknown'].includes(o.status)))return null;
 if(h?.status!=='verified'||h.task_id!==state.task_id||!Number.isFinite(Date.parse(h.captured_at))||now-Date.parse(h.captured_at)>30000||Date.parse(h.captured_at)>now+2000)return null;
 const rows=h.messages||[],latest=rows.filter(m=>m.sender==='buyer'&&m.direction==='inbound').at(-1);
 const localId=identity.platform==='pinduoduo'&&latest?'txt1_'+createHash('sha256').update(JSON.stringify([{platform:identity.platform,shop_id:identity.shop_id,tenant_id:identity.tenant_id},identity.buyer_id,latest.message_id])).digest('hex'):latest?.message_id;
 if(localId!==message.id||latest?.type!=='text'||latest.text!==message.text)return null;
 const images=rows.filter(m=>m.sender==='buyer'&&m.direction==='inbound'&&m.type==='image'&&Date.parse(m.sent_at)<=Date.parse(latest.sent_at)&&now-Date.parse(m.sent_at)<=1800000);
 if(images.length!==1||images[0].images?.length!==1)return null;
 const image=images[0];try{const u=new URL(image.images[0]);if(u.protocol!=='https:'||!['chat-img.pddugc.com','img.alicdn.com'].includes(u.hostname)||u.port||u.username||u.password)return null;}catch{return null;}
 return {message_id:image.message_id,task_id:state.task_id,origin:'official_history',image_url:image.images[0],source_message_id:message.id};
}
export function contextImageCurrent(state,source){return source?.origin==='official_history'&&source.task_id===state.task_id&&state.conversation_observation?.status==='verified'&&state.conversation_observation.task_id===state.task_id&&state.conversation_observation.messages?.some(m=>m.message_id===source.message_id&&m.sender==='buyer'&&m.direction==='inbound'&&m.type==='image'&&m.images?.length===1&&m.images[0]===source.image_url);}
