// The Agent chooses the route, request fields, directory row and recommendation
// intent. Child calls retain their original registry validation and permissions.
export function imageMissingFields(value){
 const primary=value?.result||value||{},o=primary.ocr||{};
 const missing=[];
 for(const key of ['city','cinema','film','showtime'])if(typeof o[key]!=='string'||!o[key].trim())missing.push(key);
 if(!Array.isArray(o.seat)||!o.seat.length)missing.push('selection');
 return missing;
}

const dayMs=86400000;
const shanghai=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const chineseCalendar=new Intl.DateTimeFormat('zh-u-ca-chinese',{month:'numeric',day:'numeric',timeZone:'UTC'});
const dateFormat=/^\d{4}-\d{2}-\d{2}$/u;
const weekdays='日一二三四五六';
const numeric='一二三四五六七八九';
function lunarNumber(value){
 if(value==='正')return 1;
 if(value==='冬')return 11;
 if(value==='腊')return 12;
 value=value.replace(/^初/u,'').replace(/^廿/u,'二十').replace(/^卅/u,'三十');
 const [tens,ones]=value.split('十');
 const digit=n=>n?numeric.indexOf(n)+1:0;
 return ones===undefined?digit(tens):(tens?digit(tens):1)*10+digit(ones);
}

export function calendarConflict(date,cues='',now=Date.now()){
 const day=dateFormat.test(date||'')?Date.parse(date):NaN;
 if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==date)return 'DATE_MISSING';
 const today=Date.parse(shanghai.format(new Date(now))),days=(day-today)/dayMs;
 if(days<0||days>30)return 'DATE_OUTSIDE_WINDOW';
 const notes=String(cues||'').normalize('NFKC');
 const dated=[...notes.matchAll(/(?:(\d{4})[-年/.])?(\d{1,2})(?:月|[-/.])([0-3]?\d)(?:日|号)?(?![\d:])/gu)];
 const selected=dated.filter(m=>(!m[1]||Number(m[1])===Number(date.slice(0,4)))&&Number(m[2])===Number(date.slice(5,7))&&Number(m[3])===Number(date.slice(8,10)));
 if(dated.length&&!selected.length)return 'DATE_CUE_CONFLICT';
 // A schedule list can display multiple days; hints from another row are not evidence for the selected day.
 const local=dated.length>1?selected.map(m=>notes.slice(m.index+m[0].length,dated.find(next=>next.index>m.index)?.index)).join('\n'):notes;
 const week=[...new Set([...local.matchAll(/(?:星期|周|礼拜)\s*([日天一二三四五六])/gu)].map(m=>m[1]==='天'?'日':m[1]))];
 if(week.length===1&&week[0]!==weekdays[new Date(day).getUTCDay()])return 'DATE_CUE_CONFLICT';
 const relative=[...new Set(local.match(/大后天|今天|今日|明天|明日|后天|昨天|昨日/gu)||[])];
 const offsets={大后天:3,今天:0,今日:0,明天:1,明日:1,后天:2,昨天:-1,昨日:-1};
 if(relative.length&&!relative.some(word=>offsets[word]===days))return 'DATE_CUE_CONFLICT';
 const lunar=/(?:农历|阴历)\s*(闰)?([正冬腊一二三四五六七八九十]+)月([初廿卅一二三四五六七八九十]+)(?:日|号)?/u.exec(local);
 if(lunar){
  const parts=Object.fromEntries(chineseCalendar.formatToParts(new Date(day)).map(p=>[p.type,p.value]));
  if(Boolean(lunar[1])!==parts.month.includes('闰')||lunarNumber(lunar[2])!==Number(parts.month.replace('闰',''))||lunarNumber(lunar[3])!==Number(parts.day))return 'DATE_CUE_CONFLICT';
 }
 return null;
}

export function screenshotFailure(state,events,now=Date.now()){
 const request=state.request||{};
 const tools=events.filter(e=>e.type==='tool_observation');
 const failed=tools.findLast(e=>['error','unknown','unavailable','needs_resolution'].includes(e.result?.status)||e.result?.quote?.status==='price_missing');
 const recognized=tools.findLast(e=>['read_image_fallback','recognize_screenshot'].includes(e.name));
 const code=failed?.result?.code||'';
 if(!request.cinema_name&&recognized?.result?.status==='error')return {code:'RECOGNITION_FAILED',detail:recognized.result.code||null};
 if(!request.cinema_name&&!state.recognition?.ocr?.cinema)return {code:'CINEMA_MISSING',detail:code||null};
 const calendar=calendarConflict(request.date,state.recognition?.ocr?.showtime,now);
 if(calendar)return {code:calendar,detail:code||null};
 if(/(?:^(?:NO|EMPTY)_(?:AVAILABLE_)?(?:SEATS|INVENTORY)|SEAT.*(?:UNAVAILABLE|NOT_AVAILABLE|SOLD)|SHOW.*(?:SOLD|NO_TICKET))/u.test(code)||tools.some(e=>e.result?.status==='seat_unavailable'||e.result?.quote?.status==='seat_unavailable'))return {code:'NO_INVENTORY',detail:code||'SEAT_UNAVAILABLE'};
 if(/PRICE|WPLUS|PROBE|QUOTE/u.test(code)||failed?.result?.quote?.status==='price_missing')return {code:'PRICE_LOOKUP_FAILED',detail:code||null};
 if(tools.some(e=>['find_wanda_show','list_wanda_shows'].includes(e.name)&&Array.isArray(e.result?.candidates)&&!e.result.candidates.length))return {code:'SHOW_NOT_MATCHED',detail:code||null};
 return {code:'NO_FORMAL_QUOTE',detail:code||null};
}

export function nearbyShows(rows,request,now=Date.now()){
 if(!request.movie||!dateFormat.test(request.date||'')||!/^\d{2}:\d{2}$/u.test(request.time||''))return [];
 const requested=Date.parse(`${request.date}T${request.time}:00+08:00`);
 const nextDate=new Date(Date.parse(request.date)+dayMs).toISOString().slice(0,10);
 const sameFilm=rows.filter(row=>row.film_name===request.movie&&row.time&&Date.parse(`${row.date}T${row.time}:00+08:00`)>now);
 const sameDay=sameFilm.filter(row=>row.date===request.date&&row.time!==request.time).sort((a,b)=>
  Math.abs(Date.parse(`${a.date}T${a.time}:00+08:00`)-requested)-Math.abs(Date.parse(`${b.date}T${b.time}:00+08:00`)-requested)).slice(0,2);
 const tomorrow=sameFilm.find(row=>row.date===nextDate&&row.time===request.time);
 return [...sameDay,...(tomorrow?[tomorrow]:[])];
}
export async function runInquiryBundle(name,args,{execute,signal,onEvent=()=>{},hasExactSeats=()=>false,recoverRecognitionFailure=false}){
 const step=async(tool,input={})=>{
  signal.throwIfAborted();const started=Date.now();onEvent({type:'inquiry_step_start',bundle:name,name:tool});
  const value=await execute(tool,input);signal.throwIfAborted();
  onEvent({type:'inquiry_step_end',bundle:name,name:tool,duration_ms:Date.now()-started,executed:value.executed,status:value.result?.status});
  return value;
 };
 const safe=value=>({...value.result,transactions_authorized:false});
 const failed=value=>value.executed!==true||value.result?.error||['error','failed','unknown','pending','paused','unavailable'].includes(value.result?.status);
 const verified=value=>value.executed===true&&value.result?.status==='verified'&&!value.result.error;
 if(name==='inspect_inquiry_image'){
  const primary=await step('recognize_screenshot');
  if(failed(primary)){
   if(!recoverRecognitionFailure||args.supplement_missing===false)return safe(primary);
   const supplement=await step('read_image_fallback',{reason:'主识别未取得结果，补读当前原图'});
   if(failed(supplement))return {...safe(primary),supplement:supplement.result};
   return {status:'partial',primary:primary.result,supplement:supplement.result,transactions_authorized:false};
  }
  const missing=imageMissingFields(primary.result);
  // A seat map without a selected seat is normal: the buyer is still choosing.
  // Re-reading the same image for that only costs another round-trip; the Agent
  // can call read_image_fallback when it actually needs the selection intent.
  const coreMissing=missing.filter(field=>field!=='selection');
  const result={status:missing.length?'partial':'recognized',primary:primary.result,missing_fields:missing,transactions_authorized:false};
  if(args.supplement_missing!==false&&coreMissing.length){
   const supplement=await step('read_image_fallback',{reason:'截图合并识别补读缺项：'+coreMissing.join(',')});
   if(failed(supplement))return {...result,status:'partial',supplement:supplement.result};
   result.supplement=supplement.result;
  }
  return result;
 }
 if(name==='find_wanda_inquiry'){
  if(args.request&&Object.keys(args.request).length){
   const updated=await step('update_request',args.request);
   if(updated.executed!==true||updated.result?.status!=='success'||updated.result.error)return safe(updated);
  }
  return safe(await step('find_wanda_show'));
 }
 if(name==='quote_wanda_inquiry'){
  const selected=await step('select_wanda_show',{showtime_id:args.showtime_id,reason:args.reason||''});
  if(!verified(selected)||selected.result.presentation_ready===true)return safe(selected);
  const inventory=await step('query_wanda_seats');
  if(!verified(inventory)||inventory.result.presentation_ready===true)return safe(inventory);
  if(!hasExactSeats()&&args.recommend_member!==true)return {...safe(inventory),status:'needs_clarification',summary:'尚无买家准确选座；请由Agent判断是否按会员座偏好提供参考方案。'};
  return safe(await step('quote_selected_seats',{present_offer:true}));
 }
 throw new Error('UNKNOWN_INQUIRY_BUNDLE');
}
export const INQUIRY_BUNDLE_POLICY='为减少等待，普通新截图优先用inspect_inquiry_image一次取得主识别及必要补读；仅补读遗漏字段，不把手绘圈号当准确座位。你仍负责结合原图、买家文字和上下文判断需求。明确万达路线后，可用find_wanda_inquiry在request中一次保存你判断的需求并读取该影院实际场次目录；该工具不会替你选场次。由你核对真实候选ID与影片、日期、时间、影厅，再用quote_wanda_inquiry传showtime_id及reason，连续执行原有场次核验、实时座位和核价。仅在你判断买家需要会员参考位时传recommend_member=true；不是购买确认。结果有歧义、失败、缺项或买家纠正时继续自行判断或使用原工具，不重复整个流程，不重复读取已成功的步骤。非万达继续原良票目录和报价路线。旧单、人工、付款、退款、UNKNOWN及原交易授权保护不变。';
