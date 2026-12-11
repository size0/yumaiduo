import {MEMBER_SEAT_DEFINITION} from './ticket-policy.mjs';
const TICKET_BASE='https://wd.xdw0.cn';
const READ_PATHS=new Set(['/api/showtime/by-cinema','/api/showtime/seats']);
const enc=new TextEncoder();
const cents=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const text=v=>v==null?'':String(v).slice(0,180);
async function hmac(secret,value){const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);return [...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(value)))].map(b=>b.toString(16).padStart(2,'0')).join('');}
export async function signedRead(path,params,env,fetcher=fetch,signal){
  if(!READ_PATHS.has(path))throw new Error('不允许调用此接口：仅开放场次与座位图 GET 查询');
  if(!env.TICKET_APP_KEY||!env.TICKET_APP_SECRET)throw new Error('尚未配置出票平台应用凭据');
  const url=new URL(path,TICKET_BASE);for(const [k,v]of Object.entries(params))url.searchParams.set(k,String(v));
  const timestamp=String(Math.floor(Date.now()/1000)),nonce=crypto.randomUUID().replaceAll('-','');
  const sign=await hmac(env.TICKET_APP_SECRET,env.TICKET_APP_KEY+timestamp+nonce+'{}');
  const start=Date.now();
  const response=await fetcher(url.toString(),{method:'GET',headers:{'X-App-Key':env.TICKET_APP_KEY,'X-Timestamp':timestamp,'X-Nonce':nonce,'X-Sign':sign},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000),redirect:'manual'});
  if(!response.ok){await response.body?.cancel();throw new Error(`出票平台只读查询失败（HTTP ${response.status}），请检查凭据或稍后重试`);}
  let raw;try{raw=await response.json();}catch{throw new Error('出票平台返回的内容不是 JSON');}
  if(raw?.success===false||raw?.timeout||raw?.code!==0||!raw?.data||raw.data.bizCode!==0)throw new Error('出票平台未确认查询成功，不能据此回答有票或价格');
  if(path==='/api/showtime/by-cinema'&&!Array.isArray(raw.data.showtimeFilmInf)||path==='/api/showtime/seats'&&!Array.isArray(raw.data.realtimeSeats?.area))throw new Error('出票平台响应结构不完整，不能当作无票或无活动价');
  return {data:raw.data,evidence:{method:'GET',path,params,http_status:response.status,biz_code:raw.data.bizCode,stale:raw.stale===true||raw.data.stale===true,cached:raw.cached===true||raw.data.cached===true,elapsed_ms:Date.now()-start,captured_at:new Date().toISOString()}};
}
export async function signedMatch(hints,env,fetcher=fetch,signal){
  if(!env.TICKET_APP_KEY||!env.TICKET_APP_SECRET)throw new Error('尚未配置出票平台应用凭据');
  // Deliberately no generic POST transport: this is the only permitted POST.
  // Send empty parser text so stale OCR cannot override corrected structured hints.
  const body=JSON.stringify({text:'',mode:'screenshot',auto_select_seats:false,hints});
  const timestamp=String(Math.floor(Date.now()/1000)),nonce=crypto.randomUUID().replaceAll('-','');
  const sign=await hmac(env.TICKET_APP_SECRET,env.TICKET_APP_KEY+timestamp+nonce+body),start=Date.now();
  const response=await fetcher(TICKET_BASE+'/api/order/match',{method:'POST',headers:{'Content-Type':'application/json','X-App-Key':env.TICKET_APP_KEY,'X-Timestamp':timestamp,'X-Nonce':nonce,'X-Sign':sign},body,redirect:'manual',signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(30000)])});
  if(!response.ok){await response.body?.cancel();throw new Error('只读匹配接口失败，请稍后核实');}
  const raw=await response.json();
  if(typeof raw?.success!=='boolean'||!raw.data||raw.code!=null&&raw.code!==0||raw.data.bizCode!=null&&raw.data.bizCode!==0)throw new Error('只读匹配响应结构无效');
  const d=raw.data;
  // Keep an explicit projection; never forward account or arbitrary upstream fields.
  return {success:raw.success,city:d.city?{name:text(d.city.name)}:null,cinema:d.cinema?{id:text(d.cinema.id),name:text(d.cinema.name)}:null,showtime_id:text(d.showtime?.id),candidate_count:d.showtime_match?.candidate_count,movie_match_method:text(d.showtime_match?.movie_match_method),stale:raw.stale===true||d.stale===true,evidence:{path:'/api/order/match',method:'POST',captured_at:new Date().toISOString(),elapsed_ms:Date.now()-start}};
}
export function normalizeShows(data,date){
  const rows=[];
  for(const film of data.showtimeFilmInf||[])for(const day of film.showtimeFilmDateInf||[]){
    for(const s of day.showtimesInf?.showtimeList||[]){
      const names=Array.isArray(s.filmList)?[...new Set(s.filmList.map(f=>typeof f?.filmName==='string'?f.filmName.trim():'').filter(Boolean))]:[];
      if(!Number.isFinite(s.realtime)||!Number.isFinite(new Date(s.realtime).getTime()))continue;
      const start=s.realtime,parts=Number.isFinite(start)?Object.fromEntries(new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(start)).map(p=>[p.type,p.value])):null;
      // Vendor day.date is a business-day bucket; midnight belongs to its actual calendar date.
      if(`${parts.year}-${parts.month}-${parts.day}`!==date)continue;
      rows.push({business_date:text(day.date),film_id:text(film.filmId),film_name:text(names.join(' / ')||film.filmName||film.nameCN||film.name||s.filmName),date,showtime_id:text(s.showtimeId),start_time_ms:start,time:parts?`${parts.hour}:${parts.minute}`:null,local_datetime:parts?`${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`:null,time_zone:'Asia/Shanghai',hall_name:text(s.hallName),official_price_cents:cents(s.salesPrice),seat_count:s.seatCount??null,show_type:text(s.showType),show_type_label:text(s.showTypeLabelName),show_type_label_color:text(s.showTypeLabelColor)});
    }
  }
  if(rows.length>300)throw new Error('场次结果超过评测快照上限，拒绝使用不完整数据');
  return rows;
}
export function normalizeSeats(data){
  const areas=data.realtimeSeats?.area||[];
  if(areas.length>40||areas.reduce((n,a)=>n+(a.seat||[]).length,0)>2000)throw new Error('座位结果超过评测快照上限，拒绝使用不完整数据');
  return areas.map(a=>{
    const activityName=text(a.wPlusActivity?.activityName||a.wPlusActivity?.name);
    const mode=/周五|星期五|礼拜五|\bfriday\b/i.test(activityName)?'friday':activityName?'regular':null;
    return {area_code:text(a.areaPrice?.areaCode||a.areaId),area_name:text(a.areaPrice?.areaName),official_price_cents:cents(a.areaPrice?.salesPrice),
      member_price_cents:mode==='friday'?null:cents(a.wPlusActivity?.price),member_price_mode:mode,
      card_price_cents:cents(a.activityCard?.price),seats:(a.seat||[]).map(s=>({seat_id:text(s.seatId),name:text(s.name),row:text(s.row),column:text(s.column),coordx:Number.isFinite(s.coordx)?s.coordx:null,coordy:Number.isFinite(s.coordy)?s.coordy:null,type:Number.isInteger(s.type)?s.type:null,status:s.status===1?1:s.status===2?2:null,wplus_only:String(s.payMemberSeatStatus)==='1'||/W\s*[+＋]|WPLUS|会员专享/i.test(text(a.areaPrice?.areaName))}))};
  });
}
function demo(){return {cinema_id:'336',cinema_name:'示例万达影院（模拟）',date:'2026-11-07',showtime_id:'90001',showtimes:[{film_id:'demo',film_name:'星河之旅（模拟影片）',date:'2026-11-07',showtime_id:'90001',start_time_ms:1794051000000,hall_name:'3号厅',official_price_cents:3490,seat_count:100}],areas:[{area_code:'A',area_name:'优选区',official_price_cents:3490,member_price_cents:3090,seats:[{seat_id:'608',name:'6排8座',row:'6',column:'8',status:1,wplus_only:false},{seat_id:'609',name:'6排9座',row:'6',column:'9',status:1,wplus_only:false},{seat_id:'610',name:'6排10座',row:'6',column:'10',status:2,wplus_only:false}]},{area_code:'B',area_name:'W+专享区',official_price_cents:5390,member_price_cents:4790,seats:[{seat_id:'815',name:'8排15座',row:'8',column:'15',status:1,wplus_only:true},{seat_id:'816',name:'8排16座',row:'8',column:'16',status:2,wplus_only:true}]},{area_code:'C',area_name:'普通区',official_price_cents:2990,member_price_cents:null,seats:[{seat_id:'301',name:'3排1座',row:'3',column:'1',status:1,wplus_only:false}]}],evidence:[],stale:false};}
export async function prepareSnapshot(input,env,fetcher=fetch,signal){
  if(!['mock','live'].includes(input?.mode)||typeof input.shop_rules!=='string'||input.shop_rules.length>8000)throw new Error('数据模式或店铺规则无效');
  let facts;
  if(input.mode==='mock')facts=demo();
  else{
    if(!/^[1-9][0-9]{0,9}$/.test(input.cinema_id||'')||!/^\d{4}-\d{2}-\d{2}$/.test(input.date||'')||!Number.isFinite(Date.parse(input.date))||new Date(input.date).toISOString().slice(0,10)!==input.date||(input.showtime_id&&!/^[0-9]{1,40}$/.test(input.showtime_id)))throw new Error('请输入有效的万达影院 ID、日期和数字场次 ID');
    const shows=await signedRead('/api/showtime/by-cinema',{cinemaId:input.cinema_id,showDate:input.date},env,fetcher,signal);
    const showtimes=normalizeShows(shows.data,input.date);
    if(input.showtime_id&&!showtimes.some(s=>s.showtime_id===input.showtime_id))throw new Error('场次不在该影院指定日期的返回列表中，已拒绝混用数据');
    const seatResult=input.showtime_id?await signedRead('/api/showtime/seats',{showtimeId:input.showtime_id},env,fetcher,signal):null;
    facts={cinema_id:input.cinema_id,cinema_name:'影院 ID '+input.cinema_id,date:input.date,showtime_id:input.showtime_id||'',showtimes,areas:seatResult?normalizeSeats(seatResult.data):[],evidence:[shows.evidence,...(seatResult?[seatResult.evidence]:[])],stale:shows.evidence.stale||!!seatResult?.evidence.stale};
  }
  const data={id:crypto.randomUUID(),mode:input.mode,captured_at:new Date().toISOString(),...facts,shop_rules:input.shop_rules.trim()||'店铺售价、加价、退改和出票时效规则未配置，必须说明未知或转人工。',limitations:['只读快照，不保证实时库存或锁座成功','会员活动价不是店铺最终售价','未连接付款、订单、出票或发货状态查询','座位 status=2 表示占用或锁定，不能据此保证一定可买或一定买不到','没有执行下单、锁座、支付、取消、出票或发货']};
  if(JSON.stringify(data).length>400000)throw new Error('快照过大，请选择更小的测试范围');
  return {data,signature:await hmac(env.DEEPSEEK_API_KEY,'ticket-snapshot-v1:'+JSON.stringify(data))};
}
export async function verifySnapshot(snapshot,env){
  if(!snapshot?.data||typeof snapshot.signature!=='string'||!env.DEEPSEEK_API_KEY)return false;
  const expected=await hmac(env.DEEPSEEK_API_KEY,'ticket-snapshot-v1:'+JSON.stringify(snapshot.data));
  // Fixed-size comparison, without exposing signing material.
  if(snapshot.signature.length!==expected.length)return false;let diff=0;for(let i=0;i<expected.length;i++)diff|=snapshot.signature.charCodeAt(i)^expected.charCodeAt(i);return diff===0;
}
export const ticketTools=[
  {type:'function',function:{name:'lookup_showtimes',description:'查询冻结快照中的场次，日期已过滤；不得把无场次解释成永不排片。',parameters:{type:'object',properties:{},additionalProperties:false}}},
  {type:'function',function:{name:'lookup_seats',description:'查询当前快照场次的座位、区域价格（分）与 W+ 限制，不锁座。',parameters:{type:'object',properties:{showtime_id:{type:'string'}},required:['showtime_id'],additionalProperties:false}}},
  {type:'function',function:{name:'read_shop_rules',description:'读取店铺报价/退改/时效规则及当前可用信息范围；未配置时不可编造。',parameters:{type:'object',properties:{},additionalProperties:false}}},
];
export function runTool(name,args,snapshot){
  if(!args||typeof args!=='object'||Array.isArray(args))return {error:'工具参数必须为对象'};
  if(name==='lookup_showtimes'&&!Object.keys(args).length)return {snapshot_id:snapshot.id,mode:snapshot.mode,date:snapshot.date,cinema_id:snapshot.cinema_id,stale:snapshot.stale,showtimes:snapshot.showtimes};
  if(name==='read_shop_rules'&&!Object.keys(args).length)return {snapshot_id:snapshot.id,rules:snapshot.shop_rules,member_seat_definition:MEMBER_SEAT_DEFINITION,limitations:snapshot.limitations};
  if(name==='lookup_seats'&&Object.keys(args).length===1&&args.showtime_id===snapshot.showtime_id&&snapshot.showtime_id)return {snapshot_id:snapshot.id,mode:snapshot.mode,stale:snapshot.stale,showtime_id:snapshot.showtime_id,areas:snapshot.areas,notice:'会员价为活动价，不代表店铺最终售价；status=1 只表示快照时可售，未锁座。'};
  return {error:'不允许的工具、参数或场次；请补充信息或重新准备快照，不能猜测。'};
}
