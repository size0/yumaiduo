import {createSeatMap,resolveMapPosition} from '../public/seat-map.js';
import {normalizeShows,normalizeSeats} from '../ticketing.mjs';
import {TicketGatewayError} from './ticket-gateway.mjs';
import {makeWandaQuote} from './wanda-vision.mjs';
export function newDebugState(sessionId,mode,owner='local'){
  return {version:1,session_id:sessionId,owner,mode,revision:0,phase:'need_image',updated_at:new Date().toISOString(),request:{city_name:'',cinema_name:'',movie:'',date:'',time:'',hall:'',quantity:null,selected_seats:[],seat_preference:'',anchor_seat:'',relative_direction:'',relative_steps:1,position_note:''},source:null,recognition:null,mapping:null,seat_result:null,quote:null,position_resolution:null,provenance:{},error:null};
}
export async function queryWandaQuote(state,gateway,signal,emit,publish=async()=>{},expectedSeats=null){
  await queryWandaSeats(state,gateway,signal,emit);
  if(expectedSeats&&expectedSeats.some(s=>!state.seat_result?.all_seats.some(t=>t.seat_id===s.seat_id&&(t.name||`${t.row}排${t.column}座`)===s.name)))throw new TicketGatewayError('SEAT_ID_CHANGED','接口座位编号变化，不能沿用旧图选座');
  if(state.pipeline!=='wanda'||state.quote?.status!=='price_missing'||state.request.relative_direction||state.request.position_note)return;
  const labels=state.request.selected_seats||[],all=state.seat_result?.all_seats||[];
  const seats=labels.map(label=>all.filter(s=>s.name===label||`${s.row}排${s.column}座`===label)).map(matches=>matches.length===1?matches[0]:null);
  if(!seats.length||seats.length>6||seats.length!==state.request.quantity||seats.some(s=>!s||s.status!==1))return;
  const missing=seats.filter(s=>!Number.isSafeInteger(s.member_price_cents)||s.member_price_cents<=0);
  if(!missing.length)return;
  const fingerprint=JSON.stringify([state.mapping.wanda_cinema_id,state.seat_result.showtime.showtime_id,missing.map(s=>s.seat_id).sort()]);
  state.probe_history??=[];
  const previous=state.probe_history.find(p=>p.fingerprint===fingerprint);
  if(previous){state.price_probe=previous;state.quote=makeWandaQuote(state);return;}
  if(state.probe_history.length>=32)throw new TicketGatewayError('PROBE_LIMIT','本会话核价次数已达上限，请人工复核');
  const groups=new Map();for(const s of missing){if(!groups.has(s.area_code))groups.set(s.area_code,[]);groups.get(s.area_code).push(s.seat_id);}
  const payload={tenant_id:'agent-lab',shop_id:'manual-debug',request_id:'lab-probe-'+crypto.randomUUID(),cinema_id:Number(state.mapping.wanda_cinema_id),showtime_id:state.seat_result.showtime.showtime_id,seat_ids:missing.map(s=>s.seat_id),partition:[...groups].map(([area,ids])=>area+'-'+ids.join(',')).join('|'),ticket_count:missing.length,probe:true};
  const attempt={fingerprint,request_id:payload.request_id,status:'pending'};
  state.probe_history.push(attempt);state.price_probe=attempt;
  await publish();
  try{
    const probe=await debugStep(emit,'wanda_wplus_probe',payload,()=>gateway.probeWplus(payload,signal));
    Object.assign(attempt,{status:'verified',...probe});state.quote=makeWandaQuote(state);
  }catch(error){attempt.status='unknown';state.quote=null;throw error;}
}
export async function applySeatMapAction(state,action,gateway,signal,emit,publish=async()=>{}){
  if(!action||!['refresh','relative','pick'].includes(action.kind))throw new TicketGatewayError('INVALID_MAP_ACTION','座位图操作无效');
  const map=state.seat_map;
  if(!map||action.map_id!==map.id)throw new TicketGatewayError('STALE_SEAT_MAP','图片编号不一致，请使用当前场次的最新图');
  if(action.kind==='refresh'){await queryWandaSeats(state,gateway,signal,emit);return;}
  if(map.status!=='verified'||Date.parse(map.expires_at)<=Date.now())throw new TicketGatewayError('STALE_SEAT_MAP','座位图缺少坐标或已过期，请先刷新');
  if(action.kind==='relative'){
    const matches=map.seats.filter(s=>s.seat_id===action.anchor||s.name===action.anchor);
    if(matches.length!==1||!['front','behind','left','right'].includes(action.direction)||!Number.isInteger(action.steps)||action.steps<1||action.steps>5)throw new TicketGatewayError('INVALID_MAP_ACTION','参照座位、方向或步数无效');
    applyRequestPatch(state,{anchor_seat:matches[0].name,relative_direction:action.direction,relative_steps:action.steps,position_note:''});
    await queryWandaSeats(state,gateway,signal,emit);return;
  }
  const ids=action.seat_ids;
  if(!Array.isArray(ids)||ids.length<1||ids.length>6||new Set(ids).size!==ids.length)throw new TicketGatewayError('INVALID_MAP_ACTION','选座数量无效');
  const selected=ids.map(id=>map.seats.find(s=>s.seat_id===id));
  if(selected.some(s=>!s||s.status!==1||!/^\d{1,3}排\d{1,3}座$/.test(s.name)))throw new TicketGatewayError('INVALID_MAP_ACTION','目标座位未核实可售，请刷新');
  applyRequestPatch(state,{selected_seats:selected.map(s=>s.name),quantity:selected.length,anchor_seat:selected.length===1?selected[0].name:'',relative_direction:'',position_note:''});
  await queryWandaQuote(state,gateway,signal,emit,publish,selected);
}
const debugIdentity=v=>String(v||'').normalize('NFKC').replace(/[\s·•《》：:（）()\-]/g,'').toLowerCase();
const debugString=v=>v==null?'':String(v).slice(0,240);
const debugDateTime=value=>{
  if(typeof value!=='string'||!/(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!Number.isFinite(Date.parse(value)))return null;
  const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value));
  return {date:parts.slice(0,10),time:parts.slice(11,16)};
};
export function applyRequestPatch(state,patch){
  const allowed=Object.keys(state.request);
  if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!allowed.includes(k)))throw new TicketGatewayError('INVALID_REQUEST_PATCH','需求字段无效');
  const next={...state.request,...patch};
  for(const k of allowed.filter(k=>!['quantity','relative_steps','selected_seats'].includes(k)))if(typeof next[k]!=='string'||next[k].length>240)throw new TicketGatewayError('INVALID_REQUEST_PATCH','需求字段类型或长度无效');
  // Store the Agent's interpretation without a second date/seat-language parser.
  // Only container types and payload bounds are checked here; business tools
  // still resolve real show/seat IDs before quoting or probing.
  if(!Array.isArray(next.selected_seats)||next.selected_seats.length>20||next.selected_seats.some(s=>typeof s!=='string'||s.length>240))throw new TicketGatewayError('INVALID_REQUEST_PATCH','座位参数需要字符串数组');
  if(next.quantity!==null&&!Number.isSafeInteger(next.quantity)||!Number.isSafeInteger(next.relative_steps))throw new TicketGatewayError('INVALID_REQUEST_PATCH','数量和步数参数需要整数');
  const changed=['city_name','cinema_name','movie','date','time','hall'].filter(k=>Object.hasOwn(patch,k)&&patch[k]!==state.request[k]);
  if(changed.length){
    state.seat_map=null;state.price_probe=null;
    next.anchor_seat=patch.anchor_seat||'';next.relative_direction=patch.relative_direction||'';next.position_note=patch.position_note||'';next.selected_seats=patch.selected_seats||[];state.seat_result=null;state.quote=null;state.position_resolution=null;state.phase='needs_query';
    if(changed.includes('city_name')||changed.includes('cinema_name')){state.source=null;state.mapping=null;state.phase='need_image';}
  }
  if(Object.hasOwn(patch,'selected_seats')&&!Object.hasOwn(patch,'relative_direction')){next.relative_direction='';next.position_note=patch.position_note||'';next.anchor_seat=patch.anchor_seat||(next.selected_seats.length===1?next.selected_seats[0]:'');state.position_resolution=null;}
  const inferredQuantity=Object.hasOwn(patch,'selected_seats')&&!next.relative_direction&&!next.position_note&&(next.quantity==null||!Object.hasOwn(patch,'quantity')&&state.provenance.quantity?.source==='selected_seats');
  if(inferredQuantity)next.quantity=next.selected_seats.length||null;
  if(['quantity','seat_preference','anchor_seat','relative_direction','relative_steps','position_note'].some(k=>Object.hasOwn(patch,k)))state.position_resolution=null;
  state.request=next;
  state.quote=null;
  for(const k of Object.keys(patch))state.provenance[k]={source:'buyer_message',revision:state.revision};
  if(inferredQuantity)state.provenance.quantity={source:'selected_seats',revision:state.revision};
  return structuredClone(state.request);
}
async function debugStep(emit,step,input,work){
  const start=Date.now();emit({type:'step',step,status:'running',input});
  try{const result=await work();emit({type:'step',step,status:'done',input,output:result,elapsed_ms:Date.now()-start});return result;}
  catch(error){emit({type:'step',step,status:'error',input,error:{code:error.code||'QUERY_FAILED',message:error instanceof TicketGatewayError?error.message:'执行中断，结果需核实'},elapsed_ms:Date.now()-start});throw error;}
}
export async function mapRecognition(state,gateway,signal,emit){
  const r=state.recognition;
  if(r.match_level!=='EXACT'||r.ocr?.cinema_truncated===true){state.phase='recognition_candidates';return;}
  const c=r.cinema,dt=debugDateTime(r.show.start_time);
  state.source={cinema_id:debugString(c.id),city_id:debugString(c.source_city_id),cinema_name:debugString(c.name),city_name:debugString(c.city),liangpiao_show_id:debugString(r.show.id)};
  state.request={...state.request,city_name:debugString(c.city)||state.request.city_name,cinema_name:debugString(c.name),movie:debugString(r.movie.name),hall:debugString(r.show.hall),date:dt?.date||'',time:dt?.time||''};
  const selected=r.seats.map(s=>s.seatName||s.seatNo||s.name||(s.rowNo!=null&&s.colNo!=null?`${s.rowNo}排${s.colNo}座`:''));
  if(selected.length===1&&/^\d{1,3}排\d{1,3}座$/.test(selected[0]))state.request.anchor_seat=selected[0];
  state.request.selected_seats=selected.filter(s=>/^\d{1,3}排\d{1,3}座$/.test(s));
  for(const k of ['city_name','movie','hall','date','time','anchor_seat'])state.provenance[k]={source:'liangpiao',recognize_id:r.recognize_id};
  if(!state.source.cinema_id||!state.source.city_id){state.phase='mapping_unavailable';state.error={code:'SOURCE_ID_MISSING',message:'识别结果缺少良票城市或影院ID，不能按名称猜测万达影院'};return;}
  const result=await debugStep(emit,'cinema_mapping',{source_city_id:state.source.city_id,source_cinema_id:state.source.cinema_id},()=>gateway.read('/api/cinema/wanda-lookup',{cityId:state.source.city_id,cinemaId:state.source.cinema_id},signal));
  const d=result.data;
  if(d.mapped!==true){state.mapping={mapped:false,reason:debugString(d.reason)};state.phase=d.reason==='NO_MAPPING'?'unmapped':'mapping_unavailable';return;}
  if(!/^\d{1,10}$/.test(String(d.wandaCinemaId))||!/^\d{1,10}$/.test(String(d.wandaCityId)))throw new TicketGatewayError('MAPPING_SCHEMA','映射结果缺少有效万达ID');
  state.mapping={mapped:true,source_city_id:state.source.city_id,source_cinema_id:state.source.cinema_id,wanda_city_id:String(d.wandaCityId),wanda_cinema_id:String(d.wandaCinemaId),wanda_cinema_name:debugString(d.wandaCinemaName),evidence:result.evidence};
  state.phase=dt?'needs_query':'need_information';
}
export async function recognizeAndMap(state,dataUrl,cityName,gateway,signal,emit){
  state.recognition=null;state.source=null;state.mapping=null;state.seat_result=null;state.quote=null;state.position_resolution=null;state.error=null;state.phase='recognizing';
  state.request={...newDebugState(state.session_id,state.mode).request,city_name:cityName};state.provenance={};
  const status=await debugStep(emit,'recognition_access',{},()=>gateway.status(signal));
  if(!status.configured)throw new TicketGatewayError('RECOGNITION_NOT_CONFIGURED','服务器尚未配置良票截图识别');
  const recognized=await debugStep(emit,'liangpiao_recognition',{city_name:cityName,image:'本轮上传截图'},()=>gateway.recognize(dataUrl,cityName,signal));
  state.recognition=recognized.result;
  if(state.recognition.match_level==='NONE'){state.phase=state.recognition.no_match_reason==='SHOW_EXPIRED'?'show_expired':'recognition_unmatched';return;}
  await mapRecognition(state,gateway,signal,emit);
}
export async function confirmRecognition(state,pick,gateway,signal,emit){
  if(state.phase!=='recognition_candidates'||!state.recognition?.recognize_id)throw new TicketGatewayError('NO_PENDING_CANDIDATES','没有可确认的识别候选');
  const entries={cinemaId:['cinemas','cinemaId'],movieId:['movies','movieId'],showId:['shows','showId']};
  const keys=Object.keys(pick||{});
  if(keys.length!==1||!entries[keys[0]])throw new TicketGatewayError('INVALID_CANDIDATE','请一次确认一个平台返回的候选');
  const key=keys[0],[kind,idKey]=entries[key];
  if(!(state.recognition.candidates[kind]||[]).some(c=>String(c[idKey]??c.id)===String(pick[key])))throw new TicketGatewayError('INVALID_CANDIDATE','只能确认本次良票返回的候选');
  const result=await debugStep(emit,'recognition_confirmation',pick,()=>gateway.confirm(state.recognition.recognize_id,pick,state.request.city_name,signal));
  state.recognition=result.result;state.mapping=null;state.seat_result=null;state.quote=null;state.position_resolution=null;
  if(state.recognition.match_level==='NONE'){state.phase='recognition_unmatched';return;}
  await mapRecognition(state,gateway,signal,emit);
}
export async function queryWandaSeats(state,gateway,signal,emit){
  state.seat_map=null;
  if(!state.mapping?.mapped||state.recognition?.match_level!=='EXACT')return {status:'blocked',phase:state.phase,reason:'尚未取得已核实的万达影院和唯一场次'};
  const q=state.request;if(!q.date||!q.time||!q.movie){state.phase='need_information';return {status:'need_information',missing:['date','time','movie'].filter(k=>!q[k])};}
  state.seat_result=null;state.quote=null;state.position_resolution=null;
  const shows=await debugStep(emit,'wanda_showtimes',{wanda_cinema_id:state.mapping.wanda_cinema_id,date:q.date},()=>gateway.read('/api/showtime/by-cinema',{cinemaId:state.mapping.wanda_cinema_id,showDate:q.date},signal));
  let candidates=normalizeShows(shows.data,q.date).filter(s=>debugIdentity(s.film_name)===debugIdentity(q.movie)&&s.start_time_ms!=null&&debugDateTime(new Date(s.start_time_ms).toISOString())?.time===q.time);
  if(q.hall)candidates=candidates.filter(s=>debugIdentity(s.hall_name)===debugIdentity(q.hall));
  if(shows.evidence.stale||candidates.length!==1){state.phase='showtime_unmatched';return {status:'need_confirmation',count:candidates.length,candidates,stale:shows.evidence.stale,reason:'万达场次没有唯一核实；不会使用良票showId查询万达座位'};}
  const showtime=candidates[0];
  const seats=await debugStep(emit,'wanda_seats',{wanda_showtime_id:showtime.showtime_id},()=>gateway.read('/api/showtime/seats',{showtimeId:showtime.showtime_id},signal));
  const areas=normalizeSeats(seats.data);
  const all=areas.flatMap(a=>a.seats.map(s=>({...s,area_code:a.area_code,area_name:a.area_name,member_price_cents:a.member_price_cents,card_price_cents:a.card_price_cents})));
  const member_seats=all.filter(s=>s.wplus_only===true),available_member_seats=member_seats.filter(s=>s.status===1);
  const area_prices=areas.map(a=>({area_code:a.area_code,area_name:a.area_name,official_price_cents:a.official_price_cents,member_price_cents:a.member_price_cents,card_price_cents:a.card_price_cents,member_seat_count:a.seats.filter(s=>s.wplus_only).length}));
  state.seat_result={status:seats.evidence.stale?'stale':'verified',showtime,area_prices,all_seats:all,member_seats,available_member_seats,evidence:[shows.evidence,seats.evidence],notice:'金额为整数分。会员座按payMemberSeatStatus筛选；状态仅代表查询时，未锁座。'};
  state.seat_map=createSeatMap(state.seat_result,q,state.mapping);
  state.seat_map.selected_ids=all.filter(s=>q.selected_seats.includes(s.name||`${s.row}排${s.column}座`)).map(s=>s.seat_id);
  if(state.seat_map.selected_ids.length)state.seat_map.options=[];
  if(q.relative_direction||q.position_note){
    state.seat_map.selected_ids=[];
    state.position_resolution=resolveMapPosition(state.seat_map,q.anchor_seat,q.relative_direction,q.relative_steps);
    if(state.seat_map.status!=='verified'){state.position_resolution.status='needs_layout_mapping';const matches=all.filter(s=>s.name===q.anchor_seat||`${s.row}排${s.column}座`===q.anchor_seat);state.position_resolution.anchor=matches.length===1?matches[0]:null;}
    state.seat_map.options=[];state.seat_map.anchor_id=state.position_resolution.anchor?.seat_id;state.seat_map.candidate_ids=(state.position_resolution.candidates||[]).map(s=>s.seat_id);
  }
  state.phase=seats.evidence.stale?'stale':state.position_resolution?'position_pending':'ready';
  if(state.pipeline==='wanda')state.quote=makeWandaQuote(state);
  return structuredClone(state.seat_result);
}
async function debugStateSignature(data,env){
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.DEEPSEEK_API_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode('debug-state-v1:'+JSON.stringify(data))))].map(n=>n.toString(16).padStart(2,'0')).join('');
}
export async function sealDebugState(state,env){const data=structuredClone({...state,updated_at:new Date().toISOString()});return {data,signature:await debugStateSignature(data,env)};}
export async function openDebugState(sealed,sessionId,mode,env,owner='local'){
  const d=sealed?.data;
  if(d?.version!==1||d.session_id!==sessionId||d.mode!==mode||d.owner!==owner||typeof sealed.signature!=='string'||Date.now()-Date.parse(d.updated_at)>86400000||!Number.isFinite(Date.parse(d.updated_at)))throw new TicketGatewayError('INVALID_CONTEXT','会话状态无效或已过期，请新建调试会话');
  const expected=await debugStateSignature(d,env);let difference=expected.length^sealed.signature.length;for(let i=0;i<expected.length;i++)difference|=expected.charCodeAt(i)^sealed.signature.charCodeAt(i);
  if(difference)throw new TicketGatewayError('INVALID_CONTEXT','会话状态签名不匹配，请新建调试会话');
  return structuredClone(d);
}
