import {createHash} from 'node:crypto';
import {recognizedSelection} from './recognized-selection.mjs';
import {canonical} from './taobao-order-facts.mjs';

export const manualHash=value=>createHash('sha256').update(canonical(JSON.parse(JSON.stringify(value)))).digest('hex');
const sameSeats=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&canonical([...a].sort())===canonical([...b].sort());
const clock=value=>typeof value==='number'?value:Date.parse(value);
const normalized=value=>String(value??'').normalize('NFKC').trim();
const name=value=>normalized(value).replace(/[\s_（）()《》]/gu,'');
const channels={pinduoduo:'pdd_official_partial',taobao:'taobao_official_partial'};

// A human price is a total only when it says total, or the request is one ticket.
// No model result, card ACK or bare payment amount substitutes for this evidence.
export function manualPrice(text,quantity){
 const value=normalized(text),m=/^(?:(\d)张\s*)?(?:(共|一共|总价)\s*)?(\d{1,5})(?:\.(\d{1,2}))?\s*(?:元|块)?\s*(每张|一张|\/张)?[。！!]*$/u.exec(value);
 if(!m||!Number.isInteger(quantity)||quantity<1||quantity>4||m[1]&&Number(m[1])!==quantity||m[2]&&m[5])return null;
 const cents=Number(m[3])*100+Number((m[4]||'').padEnd(2,'0'));
 if(cents<=0||!m[2]&&!m[5]&&quantity!==1)return null;
 return m[5]?cents*quantity:cents;
}

/** Demand and human price evidence only; caller must separately prove payment. */
export function manualPaidTerms(state,identity,facts,epoch,now=Date.now()){
 const h=state?.conversation_observation,r=state?.request,recognition=state?.recognition;
 if(!state?.task_id||!r||!Number.isSafeInteger(epoch)||epoch<=0||state.after_sale?.active||state.after_sale_context||state.order_review||state.operations?.some(o=>!['cancelled','failed','released'].includes(o.status)))return null;
 if(h?.status!=='verified'||h.task_id!==state.task_id||(identity.platform==='xianyu'?!!h.source:h.source!==channels[identity.platform]))return null;
 const captured=clock(h.captured_at),rows=h.messages;
 if(!Number.isFinite(captured)||now-captured>30000||captured>now+2000||!Array.isArray(rows)||!rows.length||rows.length>=100)return null;
 if(rows.some(x=>!x||typeof x.message_id!=='string'||!x.message_id||!Number.isFinite(clock(x.sent_at))||clock(x.sent_at)<0||clock(x.sent_at)>now+2000)||new Set(rows.map(x=>x.message_id)).size!==rows.length)return null;
 const ordered=[...rows].sort((a,b)=>clock(a.sent_at)-clock(b.sent_at));
 const image=ordered.find(x=>x.message_id===state.task_image?.message_id&&state.task_image.task_id===state.task_id&&x.type==='image'&&x.direction==='inbound'&&x.sender==='buyer');
 if(!image||clock(image.sent_at)<epoch||recognition?.provider!=='liangpiao_original'||recognition.match_level!=='EXACT'||state.recognition_superseded
  ||!state.extractions?.some(e=>e.kind==='liangpiao'&&e.status==='success'&&e.task_id===state.task_id&&e.message_id===image.message_id&&e.result?.recognize_id===recognition.recognize_id))return null;
 const selected=recognizedSelection(recognition),quantity=r.quantity;
 if(!selected||!sameSeats(selected,r.selected_seats)||selected.length!==quantity||quantity>4)return null;
 const scene=recognition.show,cinema=recognition.cinema,movie=recognition.movie;
 const start=clock(scene?.start_time),requested=clock(`${r.date}T${r.time}:00+08:00`);
 if(!scene?.id||!cinema?.id||!movie?.id||!Number.isFinite(start)||start<=now||start!==requested||!r.cinema_name||!r.movie||!r.date||!r.time)return null;
 // Full canonical scene names must already be independently resolved in request.
 if(name(cinema.name)!==name(r.cinema_name)||name(movie.name)!==name(r.movie))return null;
 const created=clock(facts?.created_at),paid=clock(facts?.paid_at);
 if(!Number.isFinite(created)||!Number.isFinite(paid)||created<epoch||paid<created)return null;
 const after=ordered.filter(x=>clock(x.sent_at)>=clock(image.sent_at)&&x.message_id!==image.message_id);
 const prices=after.filter(x=>x.direction==='outbound'&&x.sender==='human_or_other'&&x.type==='text'&&!x.message_id.startsWith('local-')&&clock(x.sent_at)<=paid&&manualPrice(x.text,quantity)!==null);
 const price=prices.at(-1);if(!price||clock(price.sent_at)<epoch||manualPrice(price.text,quantity)!==facts.amount_cents)return null;
 // Any new picture, delivered ticket, altered seats or scene after the request
 // requires a new association. Plain payment/order chatter does not change terms.
 const knownGuide=row=>state.manual_paid_image_reviews?.some(p=>p.task_id===state.task_id&&p.message_id===row.message_id&&p.kind==='checkout_guide'&&p.status==='verified'&&p.source==='official_image_read'&&typeof p.image_url==='string'&&p.image_url.startsWith('https://')&&p.image_url===(typeof row.images?.[0]==='string'?row.images[0]:row.images?.[0]?.url)&&typeof p.image_sha256==='string'&&/^[a-f0-9]{64}$/.test(p.image_sha256));
 if(state.manual_ticket_context?.status==='verified'||state.manual_ticket_observation?.status==='verified'||after.some(x=>x.type==='image'&&(x.direction==='inbound'||x.sender==='human_or_other'&&!knownGuide(x))||x.direction==='outbound'&&x.sender==='human_or_other'&&/已出票|已发货|已取票|锁座成功|出票成功|取票码/u.test(x.text||'')))return null;
 if(after.some(x=>x.direction==='outbound'&&x.sender==='human_or_other'&&clock(x.sent_at)>clock(price.sent_at)&&/换(?:场|座|影院|电影|时间|日期)|改(?:成|到)|\d+排|\d+(?:\.\d+)?\s*(?:元|块|每张)/u.test(x.text||'')))return null;
 for(const row of after){
  if(row.direction!=='inbound'||row.sender!=='buyer')continue;
  if(row.type==='other'&&row.order_id===facts.order_id)continue;
  if(row.type!=='text'||/退款|退票|取消|不要了|不买了|换(?:场|座|影院|电影|时间|日期)|改(?:成|到)|\d+排|\d+[:：点]\d*|\d+月\d+|明天|后天/u.test(normalized(row.text)))return null;
  const counts=[...normalized(row.text).matchAll(/(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)张/gu)].map(m=>/^\d/.test(m[1])?Number(m[1]):({一:1,二:2,两:2,三:3,四:4})[m[1]]);
  if(counts.some(n=>n!==quantity))return null;
 }
 const orders=new Set(after.filter(x=>x.direction==='inbound'&&x.order_id).map(x=>x.order_id));
 if(orders.size>1||orders.size===1&&!orders.has(facts.order_id)||identity.platform==='xianyu'&&orders.size!==1)return null;
 return {version:1,kind:'manual_paid_terms',identity:{...identity},task_id:state.task_id,requirement_version:state.requirement_version,
  image_message_id:image.message_id,human_message_id:price.message_id,human_text:price.text,human_at:price.sent_at,
  order_id:facts.order_id,amount_cents:facts.amount_cents,quantity,names:[...selected],
  scene:{cinema_id:String(cinema.id),movie_id:String(movie.id),showtime_id:String(scene.id),cinema_name:r.cinema_name,movie_name:r.movie,start_time_ms:start,hall_name:r.hall||scene.hall},
  history_sha256:manualHash(rows),source_message_ids:after.map(x=>x.message_id),epoch,price_change_executed:false};
}
