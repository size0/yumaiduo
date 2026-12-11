import {createSeatMap} from '../public/seat-map.js';
import {memberOption} from './offer-image.mjs';
import {matchesQuoteText} from './plain-quote-ack.mjs';
import {offerReply} from './delivery.mjs';
// Candidate names come from inventory. Model/OCR guesses are never buyer seats.
export function referenceQuoteTarget(state,message,args){
 const r=state.request;
 if(Object.hasOwn(args,'selected_seats'))return null;
 if(state.source?.provider!=='wanda'||r?.selected_seats?.length||!Number.isInteger(r?.quantity)||r.quantity<1||r.quantity>6||r.seat_preference==='any'||r.relative_direction)return null;
 if(state.bound_order||state.confirmation||state.confirmed_purchase||state.manual_terms_boundary?.task_id===state.task_id||message.order_id||message.kind||message.origin)return null;
 if(/\d+\s*排\s*\d+/u.test(message.text||''))return null;
 const inventory=state.seat_result;
 if(inventory?.status!=='verified'||String(inventory.showtime?.showtime_id)!==String(state.verified_show?.showtime_id)||String(inventory.showtime?.cinema_id)!==String(state.mapping?.wanda_cinema_id))return null;
 const map=createSeatMap(inventory,{...r,seat_preference:'member'},state.mapping);
 map.options=map.options.filter(o=>memberOption(map,o));
 if(!map.options.length&&map.status==='verified'){
  const groups=new Map(),cx=(Math.min(...map.seats.map(s=>s.x))+Math.max(...map.seats.map(s=>s.x)))/2,cy=(Math.min(...map.seats.map(s=>s.y))+Math.max(...map.seats.map(s=>s.y)))/2;
  for(const seat of inventory.all_seats){if(seat.type!==1||seat.wplus_only!==true||seat.status!==1||!String(seat.area_code||'')||r.requested_row&&String(seat.row)!==String(r.requested_row))continue;const key=String(seat.area_code);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(seat);}
  const score=s=>Math.abs(s.coordx-cx)+Math.abs(s.coordy-cy)*.2;
  const candidates=[...groups.values()].filter(g=>g.length>=r.quantity).map(g=>g.sort((a,b)=>score(a)-score(b)||a.coordy-b.coordy||a.coordx-b.coordx).slice(0,r.quantity)).sort((a,b)=>a.reduce((n,s)=>n+score(s),0)-b.reduce((n,s)=>n+score(s),0));
  if(candidates.length){const seats=candidates[0].sort((a,b)=>a.coordy-b.coordy||a.coordx-b.coordx);map.options=[{label:'A',seat_ids:seats.map(s=>s.seat_id),names:seats.map(s=>s.name||`${s.row}排${s.column}座`)}];const adjacent=seats.every((s,i)=>s.row===seats[0].row&&(i===0||Math.abs(s.coordx-seats[i-1].coordx-map.pitch)<.001));map.proposal_layout=adjacent?'contiguous':'grouped';}
 }
 const candidate=map.options[0];if(!candidate)return null;
 return {map,args:{...args,selected_seats:undefined,map_id:map.id,option:candidate.label,present_offer:true},candidate};
}

// A short column answer may refine an inquiry after the actual same-task seat
// presentation. It is not a purchase confirmation and never selects a fallback.
export function buyerSeatInquiry(state,message,args,now=Date.now()){
 if(!Array.isArray(args.selected_seats)||!args.selected_seats.length||message.image||message.image_url||message.has_image||message.kind||message.order_id||message.origin)return null;
 if(state.source?.provider!=='wanda'||!state.verified_show?.showtime_id||state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||state.confirmation?.purchase_confirmed||state.confirmed_purchase||state.manual_terms_boundary?.task_id===state.task_id||['pending','unknown','price_ready'].includes(state.price_probe?.status)||(state.probe_history||[]).some(p=>['pending','unknown','price_ready'].includes(p.status))||(state.operations||[]).some(o=>['pending','running','unknown'].includes(o.status)))return null;
 const names=args.selected_seats.map(s=>typeof s==='string'?s.trim().replace(/列$/u,'座'):'');
 const parsed=names.map(s=>/^(\d{1,2})排(\d{1,3})座$/u.exec(s));
 if(parsed.some(m=>!m||Number(m[1])<1||Number(m[2])<1)||new Set(names).size!==names.length||new Set(parsed.map(m=>m[1])).size!==1||names.length!==state.request.quantity)return null;
 const row=parsed[0][1],text=String(message.text||'').normalize('NFKC').trim();
 const answer=text.replace(/^(?:看下消息[呢呀]?\s*)?(?:我说)?(?:我(?:要|选)|选|要|好像是|就是)?\s*/u,'').replace(/[。！？!?\s]*(?:可以吗|行吗|能选吗|呢|吧)?[。！？!?\s]*$/u,'');
 const full=new RegExp('^第?'+row+'\\s*排\\s*');
 const explicit=full.test(answer),columns=answer.replace(full,'').replace(/座/gu,'').split(/\s*(?:和|与|、|,|\.|\/|\s+)\s*/u);
 if(columns.some(s=>!/^\d{1,3}$/u.test(s))||columns.length!==names.length||JSON.stringify(columns.map(Number).sort((a,b)=>a-b))!==JSON.stringify(parsed.map(m=>Number(m[2])).sort((a,b)=>a-b)))return null;
 if(!explicit){
  const h=state.conversation_observation,captured=Date.parse(h?.captured_at),rows=h?.messages;
  if(h?.status!=='verified'||h.task_id!==state.task_id||!Array.isArray(rows)||!Number.isFinite(captured)||now-captured< -2000||now-captured>120000)return null;
  const current=rows.filter(m=>m.direction==='inbound').at(-1),at=Date.parse(current?.sent_at);
  if(current?.message_id!==message.id||current.sender!=='buyer'||current.type!=='text'||current.text!==message.text||!Number.isFinite(at)||now-at< -2000||now-at>120000)return null;
  const prior=rows.filter(m=>Date.parse(m.sent_at)<at&&at-Date.parse(m.sent_at)<=180000);
  const presented=prior.findLast(m=>m.direction==='outbound'&&m.sender==='agent'&&m.type==='text'&&/\d+排\d+/u.test(m.text||''));
  if(!(state.offers||[]).some(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.provider==='wanda'&&String(o.showtime_id)===String(state.verified_show.showtime_id)&&String(o.show?.cinema_id)===String(state.mapping?.wanda_cinema_id)&&(matchesQuoteText(o,presented?.text||'')||String(presented?.text||'').includes(offerReply(o)))))return null;
  const actualRows=[...String(presented?.text||'').matchAll(/(\d+)排\d+/gu)].map(m=>m[1]);
  if(!actualRows.length||actualRows.some(r=>r!==row)||prior.some(m=>Date.parse(m.sent_at)>Date.parse(presented.sent_at)&&(m.sender==='human_or_other'||m.type==='image'||m.order_id||/换.{0,5}(?:场|影院|电影|日期|时间)|取消|不买|不订/u.test(m.text||''))))return null;
 }
 return {selected_seats:names,quantity:names.length};
}
