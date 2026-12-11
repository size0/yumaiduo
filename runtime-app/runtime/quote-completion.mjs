import {exactRecognitionCinema,currentDirectoryEvidence} from './cinema-anchor.mjs';
// This guard uses buyer or independently verified cinema evidence only.
// Request defaults and model guesses are not confirmations.
export function redundantInquiryQuestion(state,text,message){
 if(typeof text!=='string'||/\d+(?:\.\d+)?\s*元/u.test(text)||state.human||['bound_order','order_context','order_lookup','order_notice','after_sale_context','confirmation','confirmed_purchase'].some(k=>state[k])
  ||Object.values(state.operations||{}).some(o=>!['failed','cancelled'].includes(o.status))
  ||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','released','resolved','not_started','not_submitted'].includes(p.status)))return null;
 const r=state.request||{},p=state.provenance||{},fields=[];
 const city=String(r.city_name||'').trim(),quantity=r.quantity;
 const history=state.conversation_observation?.status==='verified'&&state.conversation_observation.task_id===state.task_id?state.conversation_observation.messages||[]:[];
 const source=proof=>{
  if(!proof?.message_id)return null;
  if(message?.id===proof.message_id&&typeof message.text==='string'&&!message.kind&&!message.order_id)return {text:message.text};
  const at=history.findIndex(m=>m.message_id===proof.message_id&&m.direction==='inbound'&&m.sender==='buyer'&&m.type==='text'&&!m.order_id);
  return at<0?null:{text:history[at].text,prior:history[at-1]?.direction==='outbound'&&history[at-1]?.type==='text'?history[at-1].text:''};
 };
 const citySource=source(p.city_name),quantitySource=source(p.quantity);
 const hasQuantity=()=>{
  const text=String(quantitySource?.text||'').trim();if(!text||/不是|不要|不用|不买|不订|不确定|可能|大概|或者|还是|张半|半张/u.test(text))return false;
  const numbers={'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6};
  const bare=/^([1-6一二两三四五六])[。！!]?$/u.exec(text);
  if(bare)return /(?:几|多少)张/u.test(quantitySource?.prior||'')&&(numbers[bare[1]]||Number(bare[1]))===quantity;
  const tokens=[...text.matchAll(/([\d零一二两三四五六七八九十百千万.．]+)\s*张(?:票)?/gu)].map(m=>m[1]);
  return tokens.length===1&&tokens.every(v=>/^[1-6一二两三四五六]$/u.test(v)&&(numbers[v]||Number(v))===quantity);
 };
 const normalized=v=>String(v||'').trim().replace(/市$/u,''),cinema=exactRecognitionCinema(state),directory=currentDirectoryEvidence(state);
 const cityKnown=city&&(p.city_name?.origin==='text'&&citySource&&!/不是|不在|不要|或者|还是|可能/u.test(citySource.text||'')&&normalized(p.city_name.value)===normalized(city)&&String(citySource.text||'').trim().startsWith(normalized(city))
  ||cinema&&normalized(cinema.city)===normalized(city)||directory&&normalized(directory.row.cityName)===normalized(city));
 if(cityKnown&&/(?:哪个|哪座|什么)城市/u.test(text))fields.push('city_name');
 if(Number.isInteger(quantity)&&quantity>0&&quantity<=6&&p.quantity?.origin==='text'&&p.quantity.value===quantity&&hasQuantity()&&/(?:要|买|订|需要|请问|一共|总共).{0,5}(?:几|多少)张/u.test(text))fields.push('quantity');
 if(!fields.length)return null;
 const redundant=part=>fields.includes('city_name')&&/(?:哪个|哪座|什么)城市/u.test(part)||fields.includes('quantity')&&/(?:几|多少)张/u.test(part);
 const remaining=text.split(/[，,。；;？?]/u).map(s=>s.trim()).filter(s=>s&&!redundant(s)&&/(?:几点|哪.*(?:场|影院|排|座)|哪部|什么电影|多少张|几张)/u.test(s));
 return {fields,facts:[fields.includes('city_name')?city:'',fields.includes('quantity')?quantity+'张':''].filter(Boolean).join('、'),remainingQuestion:remaining.length?remaining.join('，')+'？':''};
}
// An assistant sentence does not create a background quotation task.
export function quoteWaitingClaim(text){if(typeof text!=='string'||/\d+(?:\.\d+)?\s*元/.test(text))return false;return /(?:稍等|等我|待我|(?:票价|价格|金额).{0,12}(?:正在|还在).{0,8}(?:核算|计算)|(?:稍后|一会|等下).{0,8}(?:发|告知).{0,8}(?:金额|价格|票价)|(?:稍后|一会|等下).{0,16}(?:金额|价格|票价).{0,8}(?:发|告知)|我.{0,12}(?:给您|帮您|这边|按这).{0,16}(?:核价|查价|核实|查询|核算|计算)|我(?:先|再|马上|现在)?(?:核价|查价|核实|查询|核算|计算))/.test(text)||/(?:会员价|票价|价格).{0,60}(?:稍后|核实后|核价后).{0,8}(?:回您|回复您|报给您)/u.test(text)||/(?:我|这边).{0,12}(?:问|联系|找).{0,6}(?:影院|店家|商家|客服)|有(?:价格|报价|消息|结果).{0,8}(?:马上|再|就|及时).{0,6}(?:回您|回复您|告诉您)/u.test(text);}
export function unfinishedQuote(state,reply,events=[]){
 const r=state.request,offerReady=state.offers?.some(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&['draft','queued','delivered'].includes(o.status));
 const acceptedSeats=!offerReady&&state.verified_show?.showtime_id&&state.source?.provider&&r?.selected_seats?.length===r?.quantity&&['cinema_name','movie','date','time'].every(k=>r[k])&&events.some(e=>e.type==='tool_observation'&&e.name==='update_request'&&e.task_id===state.task_id&&e.requirement_version===state.requirement_version&&e.result?.status==='success'&&JSON.stringify(e.result.request?.selected_seats)===JSON.stringify(r.selected_seats));
 if(!(quoteWaitingClaim(reply)||acceptedSeats)||state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||state.confirmation?.purchase_confirmed||!(r?.quantity>0)||!r?.movie)return null;
 const observations=events.filter(e=>e.type==='tool_observation');
 const unresolved=['unknown','pending','running'].includes(state.price_probe?.status)||(state.operations||[]).some(o=>['pending','running','unknown'].includes(o.status))||observations.some(e=>['unknown','pending','running'].includes(e.result?.status));
 if(unresolved)return {retry:false,reason:'UNKNOWN_OR_PENDING',reply:'本次核价尚未取得确定结果，原请求状态还需核对，请先不要付款。'};
 const error=observations.findLast(e=>['error','unavailable','paused','needs_requote'].includes(e.result?.status));
 if(error){const code=error.result.code||error.result.reason||'QUOTE_UNAVAILABLE';if(['CINEMA_DIRECTORY_CONFLICT','CINEMA_IDENTITY_UNVERIFIED','BUYER_CINEMA_PRIORITY','RECOGNITION_CINEMA_CHANGED','CINEMA_DIRECTORY_REFERENCE_REQUIRED'].includes(code))return {retry:false,reason:code,reply:'这场影院对应关系未核实，尚未完成核价，请先不要付款。'};return {retry:false,reason:code,reply:['SEAT_CHANGE_UNCONFIRMED','EXPLICIT_SEATS_REQUIRED'].includes(code)?'您补充的座位与已保存记录尚未核对一致，这轮还没有完成核价，请先不要付款。':'这次核价没有取得有效价格，请先不要付款；需要店家核查本次查询结果。'};}
 return {retry:true,reason:'QUOTE_NOT_COMPLETED',reply:'这轮尚未取得有效报价，请先不要付款，需要店家核查。'};
}


