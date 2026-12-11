const GATEWAY_BASE='https://wd.xdw0.cn';
const GATEWAY_READS=new Set(['/api/seat-shot/status','/api/cinema/wanda-lookup','/api/showtime/by-cinema','/api/showtime/seats']);
export class TicketGatewayError extends Error {
  constructor(code,message,status){super(message);this.name='TicketGatewayError';this.code=code;this.status=status;}
}
const gatewayText=v=>v==null?'':String(v).slice(0,240);
const gatewayFields=(value,keys)=>Object.fromEntries(keys.filter(k=>value?.[k]!=null).map(k=>[k,typeof value[k]==='string'?gatewayText(value[k]):value[k]]));
const probeErrorCodes=new Set(['WPLUS_RECOVERY_SCOPE_DENIED','WPLUS_OFFERS_TIMEOUT','WPLUS_OFFERS_UPSTREAM_FAILED','WPLUS_OFFERS_DECRYPT_FAILED','WPLUS_OFFERS_SHAPE_INVALID','WPLUS_NO_ELIGIBLE_ACCOUNT','WPLUS_READ_ACCOUNT_UNAVAILABLE','PREFLIGHT_TIMEOUT','PREFLIGHT_FAILED','WPLUS_ALLOCATION_INCOMPLETE','WPLUS_ACTIVITY_SELECTION_FAILED','PRICE_ALLOCATION_CONFLICT','WPLUS_PROBE_FAILED']);
const probeErrorStages=new Set(['RECOVERY_SCOPE','ACCOUNT_SELECTION','REALTIME_SEATS','SEAT_SELECTION','ORIGINAL_PRICE','CREATE_ORDER','INITIAL_ORDER_STATUS','AVAILABLE_OFFERS','ACTIVITY_SELECTION','CANCEL_VERIFY','SEAT_RECOVERY']);
async function probeErrorDiagnostic(response,path){
  const diagnostic={path,http_status:response.status},reader=response.body?.getReader();if(!reader)return diagnostic;
  const chunks=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384)return diagnostic;chunks.push(value);}
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'))?.detail;
    if(probeErrorCodes.has(data?.reason_code))diagnostic.upstream_code=data.reason_code;
    if(probeErrorStages.has(data?.stage))diagnostic.upstream_stage=data.stage;
    if(path==='/api/order/internal/wplus-price'&&response.status===409&&data?.reason_code==='WPLUS_NO_ELIGIBLE_ACCOUNT'&&data.stage==='ACCOUNT_SELECTION'&&data.provider_attempted===false)diagnostic.provider_attempted=false;
  }catch{/* An unverified error body never authorizes retry or changes a probe state. */}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  return diagnostic;
}
export function projectRecognition(raw){
  if(raw?.success!==true||!['EXACT','CANDIDATE','NONE'].includes(raw.match_level))throw new TicketGatewayError('RECOGNITION_FAILED','服务器未返回有效的良票识别结果');
  const candidates={};
  for(const kind of ['cinemas','movies','shows']){
    if(raw.candidates?.[kind]!=null&&!Array.isArray(raw.candidates[kind]))throw new TicketGatewayError('RECOGNITION_SCHEMA','良票候选结构不受支持，请查看接入文档');
    candidates[kind]=(raw.candidates?.[kind]||[]).slice(0,20).map(c=>gatewayFields(c,['id','cinemaId','cinemaName','cityCode','cityName','movieId','movieName','showId','startTime','hallName','name','hall','showtime']));
  }
  return {
    provider:'liangpiao_via_ticket_server',recognize_id:gatewayText(raw.recognize_id),cached:raw.cached===true,match_level:raw.match_level,no_match_reason:gatewayText(raw.no_match_reason),
    cinema:gatewayFields(raw.cinema,['id','name','city','source_city_id','wanda_id','wanda_city_id','mapping_reason','cinema_hit_nums']),
    movie:gatewayFields(raw.movie,['id','name']),show:gatewayFields(raw.show,['id','hall','start_time']),
    seats:(Array.isArray(raw.seats)?raw.seats:[]).slice(0,20).map(s=>gatewayFields(s,['seatId','seatNo','seatName','name','rowNo','colNo','graphRow','graphCol','areaId','seatPriceFen'])),
    candidates,seat_matched:raw.seat_matched===true,seat_confirm_required:raw.seat_confirm_required===true,price_mismatch:raw.price_mismatch===true,
    ocr:gatewayFields(raw.ocr,['platform','cinema','cinema_truncated','film','hall','showtime','city','confidence','is_seat_selection']),
  };
}
export function createTicketGateway(env,fetcher=fetch){
  const encoder=new TextEncoder();
  async function request(path,{params={},body,contentType,signal}={}){
    const method=body===undefined?'GET':'POST';
    const allowed=method==='GET'?GATEWAY_READS.has(path):['/api/seat-shot/recognize','/api/seat-shot/confirm','/api/order/match','/api/order/internal/wplus-price','/api/order/internal/wplus-recovery','/api/integration/orders/cost/lookup'].includes(path);
    if(!allowed)throw new TicketGatewayError('PATH_NOT_ALLOWED','调试台不允许调用此业务接口');
    const url=new URL(path,GATEWAY_BASE);for(const [k,v]of Object.entries(params))url.searchParams.set(k,String(v));
    const headers={};
    if(contentType)headers['Content-Type']=contentType;
    if(path.startsWith('/api/seat-shot/')&&env.TICKET_OPERATOR_COOKIE){
      headers.Cookie=env.TICKET_OPERATOR_COOKIE;
    }else{
      if(!env.TICKET_APP_KEY||!env.TICKET_APP_SECRET)throw new TicketGatewayError('TICKET_NOT_CONFIGURED','尚未配置出票系统应用凭据');
      const timestamp=String(Math.floor(Date.now()/1000)),nonce=crypto.randomUUID().replaceAll('-','');
      const prefix=encoder.encode(env.TICKET_APP_KEY+timestamp+nonce),bytes=body===undefined?encoder.encode('{}'):typeof body==='string'?encoder.encode(body):body;
      const signed=new Uint8Array(prefix.length+bytes.length);signed.set(prefix);signed.set(bytes,prefix.length);
      const key=await crypto.subtle.importKey('raw',encoder.encode(env.TICKET_APP_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
      const signature=[...new Uint8Array(await crypto.subtle.sign('HMAC',key,signed))].map(n=>n.toString(16).padStart(2,'0')).join('');
      Object.assign(headers,{'X-App-Key':env.TICKET_APP_KEY,'X-Timestamp':timestamp,'X-Nonce':nonce,'X-Sign':signature});
    }
    const started=Date.now();let response;
    const timeout=path==='/api/order/internal/wplus-price'?120000:45000;
    try{response=await fetcher(url.href,{method,headers,...(body===undefined?{}:{body}),redirect:'manual',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout)});}
    catch(error){if(signal?.aborted)throw signal.reason;throw new TicketGatewayError('TICKET_CONNECTION_FAILED','服务器请求中断；识别是否已执行需核实，请勿自动重发');}
    if(!response.ok){
      const probePath=['/api/order/internal/wplus-price','/api/order/internal/wplus-recovery'].includes(path);
      const diagnosticPath=probePath||path==='/api/showtime/seats';
      const diagnostic=diagnosticPath?await probeErrorDiagnostic(response,path):null;
      if(!diagnosticPath)await response.body?.cancel();
      const denied=response.status===401||response.status===403,recognitionPath=path.startsWith('/api/seat-shot/');
      const businessDenied=diagnostic?.upstream_code==='WPLUS_RECOVERY_SCOPE_DENIED';
      const noAccount=diagnostic?.upstream_code==='WPLUS_NO_ELIGIBLE_ACCOUNT';
      if(diagnostic?.upstream_code==='WPLUS_READ_ACCOUNT_UNAVAILABLE'){
        const error=new TicketGatewayError('WPLUS_READ_ACCOUNT_UNAVAILABLE','当前没有可核实的有效会员账号用于查座，不能据此判断座位已售。',response.status);error.diagnostic=diagnostic;throw error;
      }
      const error=new TicketGatewayError(businessDenied?'WPLUS_RECOVERY_SCOPE_DENIED':noAccount?'WPLUS_NO_ELIGIBLE_ACCOUNT':denied?(recognitionPath?'RECOGNITION_UNAUTHORIZED':'TICKET_UNAUTHORIZED'):'TICKET_HTTP',businessDenied?'当前店铺的原核价请求恢复范围未获允许，需后台核查；不是应用凭据失效。':noAccount?'万达核价账户当前不可用，需要核对账户保护记录或额度。':denied?(recognitionPath?'服务器拒绝访问。现有应用凭据未获此接口授权；请配置服务器识别接口所需凭据。':'服务器拒绝访问万达查询接口，请检查应用凭据授权。'):`服务器接口请求失败（HTTP ${response.status}）`,response.status);
      if(diagnostic)error.diagnostic=diagnostic;
      throw error;
    }
    const reader=response.body?.getReader();if(!reader)throw new TicketGatewayError('TICKET_SCHEMA','服务器未返回内容');
    const chunks=[];let size=0;
    try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2097152)throw new TicketGatewayError('TICKET_SCHEMA','服务器响应过大');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    const all=new Uint8Array(size);let pos=0;for(const chunk of chunks){all.set(chunk,pos);pos+=chunk.length;}
    let raw;try{raw=JSON.parse(new TextDecoder().decode(all));}catch{throw new TicketGatewayError('TICKET_SCHEMA','服务器没有返回有效JSON');}
    return {raw,evidence:{path,method,http_status:response.status,captured_at:new Date().toISOString(),elapsed_ms:Date.now()-started}};
  }
  return Object.freeze({
    async lookupOrderCosts(tenantId,ids,signal){
      const body=JSON.stringify({tenant_id:String(tenantId),wanda_order_ids:[...ids].slice(0,200)});
      const {raw,evidence}=await request('/api/integration/orders/cost/lookup',{body,contentType:'application/json',signal});
      const costs=new Map();
      for(const item of Array.isArray(raw?.costs)?raw.costs:[])if(item&&item.wanda_order_id!=null)costs.set(String(item.wanda_order_id),item);
      return {costs,missing:Array.isArray(raw?.missing)?raw.missing:[],evidence};
    },

    async previewWplus(identity,signal){
      const payload={tenant_id:identity.tenant_id,shop_id:identity.shop_id,request_id:identity.request_id,cinema_id:identity.cinema_id,showtime_id:identity.showtime_id,ticket_count:identity.ticket_count,seat_ids:[],partition:'',probe:false};
      const {raw,evidence}=await request('/api/order/internal/wplus-price',{body:JSON.stringify(payload),contentType:'application/json',signal});
      const d=raw?.data;
      if(raw?.success!==true||d?.preview_only!==true||d?.request_id!==payload.request_id||d?.tenant_id!==payload.tenant_id||d?.shop_id!==payload.shop_id||d?.cinema_id!==payload.cinema_id||d?.showtime_id!==payload.showtime_id||!Array.isArray(d.wplus_areas)||!Number.isFinite(Date.parse(d.quoted_at))||Date.now()-Date.parse(d.quoted_at)>120000||Date.parse(d.quoted_at)-Date.now()>5000)throw new TicketGatewayError('WPLUS_PREVIEW_UNVERIFIED','W+账号实时价格预览未核实或已过期');
      return {data:{quoted_at:d.quoted_at,wplus_areas:d.wplus_areas.map(a=>gatewayFields(a,['area_code','member_price_cents','member_price_mode']))},evidence};
    },
    async recoverWplus(payload,signal){
      const {raw,evidence}=await request('/api/order/internal/wplus-recovery',{body:JSON.stringify(payload),contentType:'application/json',signal});
      const d=raw?.detail;
      const requestOnly=!payload.provider_order_id;
      const fresh=Number.isFinite(Date.parse(d?.checked_at))&&Math.abs(Date.now()-Date.parse(d.checked_at))<30000;
      const resolvedAbsent=requestOnly&&d?.request_resolved===true&&d?.reason_code==='NO_OUTSTANDING_PROBE'&&d?.provider_order_id===''&&d?.tenant_id===payload.tenant_id&&d?.shop_id===payload.shop_id;
      const originalOrder=requestOnly?/^\d{1,40}$/.test(d?.provider_order_id||''):d?.provider_order_id===payload.provider_order_id;
      if(!fresh||d?.request_id!==payload.request_id||d?.cinema_id!==payload.cinema_id||d?.showtime_id!==payload.showtime_id||!(resolvedAbsent||originalOrder)||!Array.isArray(d?.seat_ids)||JSON.stringify([...d.seat_ids].sort())!==JSON.stringify([...payload.seat_ids].sort()))throw new TicketGatewayError('PROBE_RECOVERY_UNVERIFIED','原核价订单清理状态未核实，不能重新锁座');
      return {data:gatewayFields(d,['provider_order_id','request_resolved','reason_code','order_status','order_lock_released','seat_recovery','checked_at','release_verified_at']),evidence};
    },
    async probeWplus(payload,signal){
      const keys=['tenant_id','shop_id','request_id','cinema_id','showtime_id','seat_ids','partition','ticket_count','probe','quote_before_cleanup','friday_member_offer_enabled'];
      const friday=payload.friday_member_offer_enabled;
      if(Object.hasOwn(payload,'friday_member_offer_enabled')&&typeof friday!=='boolean')throw new TicketGatewayError('INVALID_PROBE','周五优惠核价参数无效');
      if(Object.keys(payload).some(k=>!keys.includes(k))||payload.probe!==true||!Number.isSafeInteger(payload.cinema_id)||payload.cinema_id<=0||!/^\d+$/.test(payload.showtime_id)||!Array.isArray(payload.seat_ids)||payload.seat_ids.length<1||payload.seat_ids.length>6||payload.seat_ids.length!==payload.ticket_count||new Set(payload.seat_ids).size!==payload.seat_ids.length||payload.seat_ids.some(s=>!/^\d+$/.test(s))||!payload.tenant_id||!payload.shop_id||!payload.request_id||typeof payload.partition!=='string')throw new TicketGatewayError('INVALID_PROBE','核价参数无效');
      const ids=payload.partition.split('|').flatMap(group=>/^\d+-\d+(,\d+)*$/.test(group)?group.slice(group.indexOf('-')+1).split(','):['INVALID']);
      if(JSON.stringify([...ids].sort())!==JSON.stringify([...payload.seat_ids].sort()))throw new TicketGatewayError('INVALID_PROBE','核价分区未精确覆盖目标座位');
      const {raw,evidence}=await request('/api/order/internal/wplus-price',{body:JSON.stringify(payload),contentType:'application/json',signal});
      const d=raw?.data,items=d?.seat_allocations;
      const early=payload.quote_before_cleanup===true&&d?.quote_ready===true&&d?.cleanup_status==='pending'&&/^\d{1,40}$/.test(d?.provider_order_id||'');
      // Original-order release proves cleanup, not present seat availability.
      // The backend deliberately reports UNKNOWN after authoritative release.
      const cleaned=d?.order_status===60&&d?.order_lock_released===true&&['UNKNOWN','CONFIRMED'].includes(d?.seat_recovery);
      if(raw?.success!==true||d?.request_id!==payload.request_id||d?.tenant_id!==payload.tenant_id||d?.shop_id!==payload.shop_id||d?.cinema_id!==payload.cinema_id||d?.showtime_id!==payload.showtime_id||d?.ticket_count!==payload.ticket_count||!early&&!cleaned||!Array.isArray(items)||items.length!==payload.ticket_count||JSON.stringify(items.map(a=>a.seat_id).sort())!==JSON.stringify([...payload.seat_ids].sort())||items.some(a=>!Number.isSafeInteger(a.member_price_cents)||a.member_price_cents<=0)||!Number.isFinite(Date.parse(d?.quoted_at))||Date.parse(d.quoted_at)-Date.now()>5000||!(Date.parse(d?.expires_at)>Date.now()))throw new TicketGatewayError('PROBE_UNVERIFIED','W+价格身份或完整座位分配未核实，不编造报价、不自动重试');
      if(d.price_basis==='official_original_probe'&&items.some(a=>!Number.isSafeInteger(a.official_price_cents)||a.official_price_cents!==a.member_price_cents))throw new TicketGatewayError('PROBE_UNVERIFIED','原价分摊未核实');
      if(typeof friday==='boolean'&&(d.friday_member_offer_enabled!==friday||typeof d.friday_member_offer_used!=='boolean'||!friday&&d.friday_member_offer_used))throw new TicketGatewayError('PROBE_UNVERIFIED','周五会员优惠核价结果未核实');
      return {data:{...gatewayFields(d,['price_basis','request_id','cinema_id','showtime_id','quoted_at','expires_at','activity_code','activity_name','order_status','order_lock_released','seat_recovery','lock_seat_time','quote_ready','cleanup_status','provider_order_id','friday_member_offer_enabled','friday_member_offer_used']),price_verified:true,seat_allocations:items.map(a=>gatewayFields(a,['seat_id','member_price_cents','official_price_cents']))},evidence};
    },
    async matchWanda(hints,signal,{verifyScreenshot=false}={}){
      const mode=verifyScreenshot?'verified_screenshot':'screenshot';
      const {raw,evidence}=await request('/api/order/match',{body:JSON.stringify({text:'',mode,auto_select_seats:false,hints}),contentType:'application/json',signal});
      if(typeof raw?.success!=='boolean'||!raw.data||raw.code!=null&&raw.code!==0||raw.data.bizCode!=null&&raw.data.bizCode!==0)throw new TicketGatewayError('MATCH_SCHEMA','万达匹配接口响应结构无效');
      const d=raw.data,m=d.showtime_match;
      return {result:{success:raw.success,stale:raw.stale===true||d.stale===true,city:gatewayFields(d.city,['id','name']),cinema:gatewayFields(d.cinema,['id','name']),showtime:gatewayFields(d.showtime,['id','movie','hall','time','date']),match:{candidate_count:m?.candidate_count,movie_match_method:m?.movie_match_method,cinema_status:m?.components?.cinema?.status,caps:Array.isArray(m?.caps)?m.caps.slice(0,20).map(gatewayText):[]},...(verifyScreenshot?{screenshot_scene_verified:d.screenshot_scene_verified===true}:{})},evidence};
    },
    async status(signal){const {raw,evidence}=await request('/api/seat-shot/status',{signal});return {configured:raw?.configured===true,evidence};},
    async recognize(dataUrl,cityName,signal){
      const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl||'');
      if(!match||match[2].length>1100000)throw new TicketGatewayError('INVALID_IMAGE','请上传有效的PNG、JPEG或WebP截图');
      const bytes=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));
      const form=new FormData();form.set('file',new Blob([bytes],{type:'image/'+match[1]}),'seat-shot.'+(match[1]==='jpeg'?'jpg':match[1]));if(cityName)form.set('cityName',cityName);
      const prepared=new Request(GATEWAY_BASE+'/api/seat-shot/recognize',{method:'POST',body:form});
      const {raw,evidence}=await request('/api/seat-shot/recognize',{body:new Uint8Array(await prepared.arrayBuffer()),contentType:prepared.headers.get('content-type'),signal});
      return {result:projectRecognition(raw),evidence};
    },
    async confirm(recognizeId,pick,cityName,signal){
      const {raw,evidence}=await request('/api/seat-shot/confirm',{body:JSON.stringify({recognizeId,...pick,cityName}),contentType:'application/json',signal});
      return {result:projectRecognition(raw),evidence};
    },
    async read(path,params,signal){
      if(path==='/api/cinema/wanda-lookup'&&env.DEBUG_CINEMA_MAP){
        const map=env.DEBUG_CINEMA_MAP,entry=map.entries[`${params.cityId}:${params.cinemaId}`];
        return {data:entry||{mapped:false,reason:'NO_MAPPING'},evidence:{path,method:'LOCAL_CSV',http_status:null,captured_at:new Date().toISOString(),elapsed_ms:0,source_file:map.source_file,source_sha256:map.source_sha256,active_rows:map.active_rows}};
      }
      const {raw,evidence}=await request(path,{params:path==='/api/showtime/seats'?{...params,require_wplus:true,fresh:true}:params,signal});
      if(raw?.code!==0||raw?.success===false||raw?.data?.bizCode!==0)throw new TicketGatewayError('TICKET_BUSINESS_FAILED','服务器未确认查询成功，不能据此确认场次或余票');
      let data;
      if(path==='/api/cinema/wanda-lookup')data=gatewayFields(raw.data,['mapped','reason','wandaCityId','wandaCinemaId','wandaCinemaName','sourceCinemaName']);
      else if(path==='/api/showtime/by-cinema'){
        if(!Array.isArray(raw.data.showtimeFilmInf))throw new TicketGatewayError('TICKET_SCHEMA','场次响应结构不完整');
        data={showtimeFilmInf:raw.data.showtimeFilmInf.map(f=>({...gatewayFields(f,['filmId','filmName','nameCN','name']),showtimeFilmDateInf:(f.showtimeFilmDateInf||[]).map(d=>({date:d.date,showtimesInf:{showtimeList:(d.showtimesInf?.showtimeList||[]).map(s=>({...gatewayFields(s,['showtimeId','realtime','hallName','salesPrice','seatCount']),filmList:(s.filmList||[]).map(n=>gatewayFields(n,['filmName']))}))}}))}))};
      }else if(path==='/api/showtime/seats'){
        const account=raw.inventory_account;
        if(account?.selection!=='active_wplus_account'||account.membership_verified!==true||typeof account.account_ref!=='string'||!/^[a-f0-9]{16}$/.test(account.account_ref)){
          const error=new TicketGatewayError('WPLUS_READ_ACCOUNT_UNVERIFIED','查座结果缺少有效会员账号校验，不能据此判断座位已售。');error.diagnostic={path,upstream_code:error.code,upstream_stage:'ACCOUNT_SELECTION'};throw error;
        }
        Object.assign(evidence,{member_account_verified:true,account_selection:account.selection,inventory_account_ref:account.account_ref});
        if(!Array.isArray(raw.data.realtimeSeats?.area))throw new TicketGatewayError('TICKET_SCHEMA','座位响应结构不完整');
        data={realtimeSeats:{area:raw.data.realtimeSeats.area.map(a=>({areaId:a.areaId,areaPrice:gatewayFields(a.areaPrice,['areaCode','areaName','salesPrice']),wPlusActivity:gatewayFields(a.wPlusActivity,['price','activityName','name']),activityCard:gatewayFields(a.activityCard,['price','activityName','activityCode']),seat:(a.seat||[]).map(s=>gatewayFields(s,['seatId','name','row','column','coordx','coordy','type','status','payMemberSeatStatus']))}))}};
      }else throw new TicketGatewayError('PATH_NOT_ALLOWED','不支持此查询');
      return {data,evidence:{...evidence,stale:raw.stale===true||raw.data.stale===true}};
    },
  });
}

export function createMockTicketGateway(){
  const evidence=path=>({path,method:path.includes('seat-shot')?'POST':'GET',http_status:200,captured_at:new Date().toISOString(),elapsed_ms:0,synthetic:true});
  return {
    async matchWanda(){return {result:{success:true,city:{id:'80',name:'示例城市'},cinema:{id:'379',name:'示例万达广场店'},showtime:{id:'mock-wd-show',movie:'示例影片',hall:'3号厅'},match:{candidate_count:1,movie_match_method:'exact',cinema_status:'exact',caps:[]}},evidence:evidence('/api/order/match')};},
    async status(){return {configured:true,evidence:evidence('/api/seat-shot/status')};},
    async recognize(){return {result:{provider:'mock_fixture',recognize_id:'mock-r1',match_level:'EXACT',cinema:{id:'7261',name:'示例万达影城（良票名称）',city:'示例城市',source_city_id:'350900'},movie:{id:'mock-film',name:'示例影片'},show:{id:'mock-lp-show',hall:'3号厅',start_time:'2099-11-09T19:30:00+08:00'},seats:[],candidates:{cinemas:[],movies:[],shows:[]},ocr:{}},evidence:evidence('/api/seat-shot/recognize')};},
    async confirm(){throw new TicketGatewayError('MOCK_NO_CANDIDATES','模拟示例没有待确认候选');},
    async read(path){
      if(path==='/api/cinema/wanda-lookup')return {data:{mapped:true,wandaCityId:'80',wandaCinemaId:'379',wandaCinemaName:'示例万达广场店'},evidence:evidence(path)};
      if(path==='/api/showtime/by-cinema')return {data:{showtimeFilmInf:[{filmId:'mock-film',showtimeFilmDateInf:[{date:'20991109',showtimesInf:{showtimeList:[{showtimeId:'mock-wd-show',realtime:Date.parse('2099-11-09T19:30:00+08:00'),hallName:'3号厅',filmList:[{filmName:'示例影片'}]}]}}]}]},evidence:evidence(path)};
      if(path==='/api/showtime/seats')return {data:{realtimeSeats:{area:[{areaId:'M',areaPrice:{areaName:'会员座',salesPrice:5000},wPlusActivity:{price:4000},activityCard:{price:4200,activityName:'至尊卡(全国通用)'},seat:[{seatId:'m1',row:'8',column:'23',status:1,payMemberSeatStatus:1},{seatId:'m2',row:'9',column:'23',status:2,payMemberSeatStatus:1},{seatId:'m3',row:'8',column:'24',status:1,payMemberSeatStatus:1}]}]}},evidence:evidence(path)};
      throw new TicketGatewayError('PATH_NOT_ALLOWED','模拟工具不支持此路径');
    },
  };
}
