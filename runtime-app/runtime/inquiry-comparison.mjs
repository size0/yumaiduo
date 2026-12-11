const blocked=s=>s.human||s.manual_terms_boundary?.task_id===s.task_id||s.bound_order||s.order_context||s.after_sale_context||s.confirmation||s.confirmed_purchase
 ||Object.values(s.operations||{}).some(o=>!['failed','cancelled'].includes(o.status))
 ||[s.price_probe,...(s.probe_history||[])].some(p=>p&&['pending','running','unknown','price_ready'].includes(p.status));
export const asksCinemaComparison=text=>/(?:分别|各自|两家|两个影院|对比).{0,20}(?:钱|价)|(?:钱|价).{0,20}(?:分别|各自|两家|两个影院|对比)/u.test(String(text||''));
export function cinemaMentioned(text,name,city=''){
 const clean=String(name||'').normalize('NFKC').toLowerCase(),branch=clean.match(/\(([^)]+)\)/u)?.[1]||clean;
 const words=branch.replace(String(city).replace(/市$/u,'').toLowerCase(),'').replace(/imax|cinity|vip|激光|影城|影院|万达|寰映|广场|店/giu,' ').match(/[a-z]{3,}|[\p{Script=Han}]{2,}/gu)||[];
 return words.some(word=>String(text||'').normalize('NFKC').toLowerCase().includes(word));
}
export function comparisonReply(state,message,reply){
 const h=state.conversation_observation,now=Date.now();
 const age=now-Date.parse(h?.captured_at);
 if(blocked(state)||!asksCinemaComparison(message.text)||message.kind||message.origin||message.order_id||message.image
  ||h?.status!=='verified'||h.task_id!==state.task_id||h.complete!==true||!Number.isFinite(age)||age< -2000||age>30000
  ||!h.messages?.some(m=>m.message_id===message.id&&m.direction==='inbound'&&m.sender==='buyer'&&m.type==='text'&&m.text===message.text))return reply;
 const rows=[],seen=new Set();
 for(const offer of state.offers||[]){
  const name=offer.show?.cinema_name,film=offer.show?.movieName||offer.show?.film_name,date=String(offer.show?.startTime||offer.show?.start_time||'').slice(0,10);
  const image=h.messages.find(m=>m.message_id===offer.source_message_id&&m.direction==='inbound'&&m.sender==='buyer'&&m.type==='image');
  const at=Date.parse(image?.sent_at),created=Date.parse(offer.created_at),option=offer.options?.[0],q=option?.quote;
  if(offer.task_id===state.task_id||offer.provider!=='liangpiao'||!['draft','queued','delivered'].includes(offer.status)||offer.options?.length!==1
   ||!name||seen.has(name)||film!==state.request.movie||date!==state.request.date||!cinemaMentioned(message.text,name,state.request.city_name)
   ||!Number.isFinite(at)||now-at>120000||at>now||!Number.isFinite(created)||created<at||created>now||!(Date.parse(offer.expires_at)>now)
   ||h.messages.some(m=>m.sender==='human_or_other'&&Date.parse(m.sent_at)>at)
   ||q?.status!=='quoted'||q.sale_price_final!==true||q.source!=='original_liangpiao_business'
   ||!Number.isSafeInteger(option.quantity)||option.quantity<1||!Number.isSafeInteger(q.unit_price_cents)||q.unit_price_cents<=0
   ||q.unit_price_cents*option.quantity!==q.total_price_cents||q.total_price_cents!==option.total_price_cents)continue;
  seen.add(name);rows.push(`${name}，${String(offer.show.startTime||offer.show.start_time).slice(11,16)}，${(q.unit_price_cents/100).toFixed(2)}元/张，${option.quantity}张共${(q.total_price_cents/100).toFixed(2)}元。`);
 }
 return rows.length?reply+'\n另外已核价的场次（对比参考）：\n'+rows.slice(-3).join('\n'):reply;
}
