import {channelPaymentMatches} from './channel-paid-orders.mjs';
import {afterSaleActive,currentBoundOrder} from './order-context.mjs';
// Shop configuration affects behavior; it cannot authorize a transaction.
export function featureConfig(config){return config.features||config;}
export function templateText(text,state={},extra={}){
  const show=state.verified_show||{},request=state.request||{};
  const values={'影院名':show.cinema_name||request.cinema_name||'','影片名':show.film_name||request.movie||'',
    '放映时间':Number.isFinite(show.start_time_ms)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'}).format(new Date(show.start_time_ms)):[request.date,request.time].filter(Boolean).join(' '),
    '场次名称':show.hall_name||request.hall||'','座位编号':(request.selected_seats||[]).join('、'),'影院地址':show.cinema_address||show.address||'','粉丝昵称':'您',...extra};
  return String(text||'').replace(/\[([^\]]+)\]/g,(all,key)=>Object.hasOwn(values,key)?String(values[key]):all);
}
function correctedScreenshotSelection(state){
  const r=state.recognition,q=state.request||{},image=state.task_image,p=state.provenance?.selected_seats,qty=state.provenance?.quantity;
  if(!r?.recognize_id||image?.task_id!==state.task_id||!image.message_id||currentBoundOrder(state)||afterSaleActive(state)||state.confirmation||(state.operations||[]).some(o=>['pending','running','unknown'].includes(o.status)))return false;
  if(!state.extractions?.some(e=>e.task_id===state.task_id&&e.message_id===image.message_id&&e.kind==='liangpiao'&&e.status==='success'&&e.result?.recognize_id===r.recognize_id))return false;
  const normalize=v=>String(v||'').normalize('NFKC').replace(/[\s《》（）()]/g,'');
  const stamp=String(r.show?.start_time||r.ocr?.showtime||'').match(/(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  if(!stamp||stamp[1]!==q.date||stamp[2]!==q.time||normalize(r.cinema?.name||r.ocr?.cinema)!==normalize(q.cinema_name)||normalize(r.movie?.name||r.ocr?.film)!==normalize(q.movie))return false;
  const names=seats=>Array.isArray(seats)?seats.map(s=>typeof s==='string'?s:s.seatName||s.seatNo||s.name||'').map(s=>s.replace(/列$/,'座')).sort():[];
  const old=names(r.seats||r.ocr?.seat),current=names(q.selected_seats);
  if(!old.length||!current.length||current.some(s=>!/^\d+排\d+座$/.test(s))||new Set(current).size!==current.length||current.length!==q.quantity||JSON.stringify(old)===JSON.stringify(current))return false;
  if(p?.source!=='buyer_message')return false;
  if(p.origin==='text')return p.task_id===state.task_id&&p.image_message_id===image.message_id&&p.recognize_id===r.recognize_id&&typeof p.message_id==='string'&&!!p.message_id&&JSON.stringify(names(p.value))===JSON.stringify(current);
  // Older saved corrections have no selected-seat origin/value. Accept only
  // the joint, same-revision explicit text quantity proof; never an image patch.
  return p.origin===undefined&&Number.isSafeInteger(p.revision)&&p.revision===qty?.revision&&qty.source==='buyer_message'&&qty.origin==='text'&&qty.value===q.quantity&&typeof qty.message_id==='string'&&!!qty.message_id;
}
export function quoteRestriction(state,config,now=Date.now()){
  const f=featureConfig(config);
  if(!state.recognition_superseded&&state.recognition?.price_mismatch===true&&f.price_mismatch?.mode==='按识别失败处理'&&!correctedScreenshotSelection(state))return {code:'SCREENSHOT_PRICE_MISMATCH',summary:templateText(f.price_mismatch.message||'截图金额与座位信息不一致，请核对当前截图。',state)};
  const starts=state.verified_show?.start_time_ms,minutes=f.showtime_limit?.remaining_minutes;
  if(state.source?.provider!=='wanda'&&Number.isFinite(starts)&&Number.isFinite(minutes)&&minutes>0&&starts-now<minutes*60000)return {code:'SHOWTIME_LIMIT',summary:templateText(f.showtime_limit.message||'距离开场不足[限制间隔]分钟，请选择其他场次。',state,{'限制间隔':minutes})};
  return null;
}
export function inTimeWindow(start,end,now=Date.now()){
  if(!/^\d{2}:\d{2}(?::\d{2})?$/.test(start||'')||!/^\d{2}:\d{2}(?::\d{2})?$/.test(end||''))return false;
  const minutes=value=>Number(value.slice(0,2))*60+Number(value.slice(3,5));
  const current=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(now)),a=minutes(start),b=minutes(end),v=minutes(current);
  return a===b||a<b&&v>=a&&v<b||a>b&&(v>=a||v<b);
}
export function nightNotice(config,state,now=Date.now()){
  const n=featureConfig(config).night_recognize;
  return n?.message?.trim()&&inTimeWindow(n.start,n.end,now)?templateText(n.message,state):'';
}
export function deliveryDelay(config,random=Math.random){
  const d=featureConfig(config).message_delay;
  return d?.enabled===true?Math.min(30000,Math.max(0,Math.floor(d.min_ms+random()*(d.max_ms-d.min_ms+1)))):0;
}
export function confirmationCommand(offer,config){
  const f=featureConfig(config).fish_reprice;
  return f?.unique_command===true?'确认'+offer.offer_id.replace(/-/g,'').slice(0,8):f?.confirm_keyword?.trim()||'正确';
}
export function extraConfirmationRequired(offer,message,config){
  return featureConfig(config).fish_reprice?.need_user_confirm===true&&String(message||'').trim()!==confirmationCommand(offer,config);
}
export function verifiedTicketPayment(facts,amount){
  return facts.identity?.platform==='pinduoduo'?!!channelPaymentMatches(facts,amount):facts.buyer_verified===true&&[2,3,4].includes(facts.status)&&Number.isFinite(Date.parse(facts.paid_at))&&facts.amount_cents===amount;
}
