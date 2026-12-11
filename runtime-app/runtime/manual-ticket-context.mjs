import {observedOrder,freshOrder,newInquiryApproved} from './order-context.mjs';
const norm=v=>String(v||'').normalize('NFKC').replace(/[\s《》（）()]/g,'');
export function manualTicketCandidate(state,now=Date.now()){
 if(newInquiryApproved(state))return null;
 const o=observedOrder(state),h=state.conversation_observation;
 if(!o?.buyer_verified||![3,4].includes(o.status)||o.after_sale_pending||!freshOrder(o,now)||h?.status!=='verified'||h.task_id!==state.task_id||h.order_id!==o.order_id)return null;
 const image=h.messages?.findLast(m=>m.sender==='human_or_other'&&m.type==='image'&&m.images?.length===1);
 if(!Number.isFinite(Date.parse(o.paid_at))||!image||!Number.isFinite(Date.parse(image.sent_at))||Date.parse(image.sent_at)<Date.parse(o.paid_at)||Date.parse(image.sent_at)>now)return null;
 const orders=h.order_associations?.order_ids||[];
 if(image.order_id&&image.order_id!==o.order_id||orders.some(id=>id!==o.order_id)&&image.order_id!==o.order_id)return null;
 return {task_id:state.task_id,order_id:o.order_id,image_message_id:image.message_id,image_sent_at:image.sent_at};
}
export function manualTicketFacts(state,candidate,facts){
 if(!candidate||!facts||candidate.task_id!==state.task_id||!Array.isArray(facts.seats)||!facts.seats.length||facts.seats.length!==facts.quantity||new Set(facts.seats).size!==facts.seats.length||facts.seats.some(s=>typeof s!=='string'||!/^\d+排\d+座$/.test(s)))return null;
 const show=state.verified_show||{},q=state.request||{};
 const cinemas=[q.cinema_name,state.source?.cinema_name,state.mapping?.wanda_cinema_name,show.cinema_name].map(norm).filter(Boolean);
 const movies=[q.movie,show.film_name].map(norm).filter(Boolean);
 if(!cinemas.includes(norm(facts.cinema))||!movies.includes(norm(facts.movie))||facts.date!==(show.date||q.date)||facts.time!==(show.time||q.time)||facts.quantity!==q.quantity)return null;
 return {...candidate,status:'verified',facts:structuredClone(facts),source:'scoped_manual_ticket_image',transactions_authorized:false};
}
export const asksTicketDetails=message=>!message.image&&!message.image_url&&/几排|哪排|座位|座号|几号座|几点|场次|哪家影院|票面/.test(message.text||'');
