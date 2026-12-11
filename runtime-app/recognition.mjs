import {signedMatch,signedRead,normalizeShows,normalizeSeats,runTool,ticketTools} from './ticketing.mjs';
import {MEMBER_SEAT_DEFINITION} from './ticket-policy.mjs';
const FACT_KEYS=['city','cinema','movie','date','time','hall','quantity','seats','raw_text'];
export function validateFacts(f){
  if(!f||typeof f!=='object'||Array.isArray(f)||Object.keys(f).some(k=>!FACT_KEYS.includes(k)))return '识别字段不合法';
  for(const k of ['city','cinema','movie','date','time','hall','raw_text'])if(f[k]!=null&&(typeof f[k]!=='string'||f[k].length>(k==='raw_text'?12000:180)))return '识别文本过长或类型无效';
  if(f.date&&!/^\d{4}-\d{2}-\d{2}$/.test(f.date)||f.date&&(!Number.isFinite(Date.parse(f.date))||new Date(f.date).toISOString().slice(0,10)!==f.date))return '日期无效';
  if(f.time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time))return '时间无效';
  if(f.quantity!=null&&(!Number.isInteger(f.quantity)||f.quantity<1||f.quantity>20))return '张数无效';
  if(f.seats!=null&&(!Array.isArray(f.seats)||f.seats.length>20||f.seats.some(s=>typeof s!=='string'||!/^\d{1,3}排\d{1,3}座$/.test(s))||new Set(f.seats).size!==f.seats.length))return '座位格式无效或重复';
  if(f.quantity&&f.seats?.length&&f.quantity!==f.seats.length)return '张数与座位数量冲突，请确认';
  return null;
}
export function createQueryCache(){return new Map();}
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const identity=v=>String(v||'').normalize('NFKC').replace(/[\s·•《》：:（）()\-]/g,'').toLowerCase();
const cityIdentity=v=>identity(v).replace(/市$/,'');
const clarify=(reason,extra={})=>({matched:false,disposition:'clarify',reason,...extra});
export const recognitionTool={type:'function',function:{name:'match_ticket',description:'先从买家文字/图片和各自对话历史提取字段，再调用只读匹配；明确更正覆盖旧值。缺少城市/影院/日期先追问。返回权威场次和座位核验，绝不锁座。raw_text仅留作识别依据，不用于覆盖修正字段。',parameters:{type:'object',properties:{city:{type:'string'},cinema:{type:'string'},movie:{type:'string'},date:{type:'string',description:'北京时间YYYY-MM-DD；年份不明确需追问'},time:{type:'string',description:'HH:mm'},hall:{type:'string'},quantity:{type:'integer'},seats:{type:'array',items:{type:'string'},description:'如6排8座'},raw_text:{type:'string',description:'图片/文字识别原文'}},required:['city','cinema','date'],additionalProperties:false}}};
export function toolsFor(body){return body.automatic?[recognitionTool,...ticketTools]:ticketTools;}
export function createToolRunner(body,env,fetcher,signal,cache=createQueryCache()){
  const snapshot=body.evaluation?.data;
  let current=null;
  async function shared(key,work){
    if(!cache.has(key)){if(cache.size>=80)throw new Error('查询次数超限');cache.set(key,Promise.resolve().then(work));}
    return structuredClone(await cache.get(key));
  }
  return async function tool(name,args,activeSignal=signal){
    const signal=activeSignal;
    if(!body.automatic)return runTool(name,args,snapshot);
    try{
      signal.throwIfAborted();
      if(!args||typeof args!=='object'||Array.isArray(args))return {error:'工具参数必须为对象'};
      if(name==='read_shop_rules'&&!Object.keys(args).length)return {rules:body.automatic.shop_rules||'未配置售价、退改与时效规则。',member_seat_definition:MEMBER_SEAT_DEFINITION,final_price_cents:null,limitations:['只读查询，未锁座或交易','会员活动价不等于商家售价','无订单/付款/出票/发货状态查询']};
      if(name==='match_ticket'){
        current=null;
        const invalid=validateFacts(args);if(invalid)return clarify(invalid);
        const missing=['city','cinema','date'].filter(k=>!args[k]?.trim());if(missing.length)return clarify('请补充城市、影院全名和日期中缺少的信息',{missing});
        if(identity(args.cinema).replace(/万达|影城|影院|电影院/g,'').length<2)return clarify('请提供影院的具体门店名');
        const hints={city:args.city.trim(),cinema:args.cinema.trim(),movie:args.movie?.trim()||'',showtime:[args.date,args.time].filter(Boolean).join(' '),hall:args.hall?.trim()||'',seats:[...(args.seats||[])].sort(),...(args.quantity?{quantity:args.quantity}:{})};
        const matched=await shared('match:'+JSON.stringify(canonical(hints)),()=>signedMatch(hints,env,fetcher,signal));
        const evidence=[matched.evidence];
        if(!matched.cinema?.id||!/^\d{1,10}$/.test(matched.cinema.id)||cityIdentity(matched.city?.name)!==cityIdentity(args.city)||!identity(matched.cinema.name).includes(identity(args.cinema)))return clarify('影院未能准确匹配，请核对城市和影院全名',{evidence});
        const shows=await shared('shows:'+matched.cinema.id+':'+args.date,()=>signedRead('/api/showtime/by-cinema',{cinemaId:matched.cinema.id,showDate:args.date},env,fetcher,signal));evidence.push(shows.evidence);
        const all=normalizeShows(shows.data,args.date);
        let candidates=all.filter(s=>(!args.movie||identity(s.film_name)===identity(args.movie))&&(!args.time||s.start_time_ms!=null&&new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(s.start_time_ms))===args.time)&&(!args.hall||identity(s.hall_name)===identity(args.hall)));
        const base={cinema:matched.cinema,date:args.date,showtimes:candidates,evidence,mode:'live',stale:matched.stale||shows.evidence.stale};
        current={...base,all};
        if(!args.movie||!args.time)return clarify('请确认影片全名与具体开场时间',{...base,missing:['movie','time'].filter(k=>!args[k])});
        if(!matched.success||matched.candidate_count!==1||matched.movie_match_method!=='exact'||candidates.length!==1||candidates[0].showtime_id!==matched.showtime_id)return clarify('场次未唯一匹配，请核对影片、日期、时间和影厅',base);
        const showtime=candidates[0];
        const seats=await shared('seats:'+showtime.showtime_id,()=>signedRead('/api/showtime/seats',{showtimeId:showtime.showtime_id},env,fetcher,signal));evidence.push(seats.evidence);
        const areas=normalizeSeats(seats.data),wanted=args.seats||[];
        const selected=wanted.map(label=>{const [,r,c]=/^(\d+)排(\d+)座$/.exec(label);const matches=areas.flatMap(a=>a.seats.filter(s=>Number(s.row)===Number(r)&&Number(s.column)===Number(c)).map(s=>({...s,area_code:a.area_code,member_price_cents:a.member_price_cents,official_price_cents:a.official_price_cents})));return {requested:label,...(matches.length===1?{seat:matches[0]}:{error:'座位不存在或不唯一'})};});
        const complete=wanted.length>0&&selected.every(s=>s.seat),stale=base.stale||seats.evidence.stale;
        const total=complete&&selected.every(s=>s.seat.member_price_cents!=null)?selected.reduce((sum,s)=>sum+s.seat.member_price_cents,0):null;
        const seat_check={requested:wanted,selected,complete,all_available:complete&&!stale&&selected.every(s=>s.seat.status===1),member_total_cents:total,quantity:args.quantity||wanted.length||null};
        const result={...base,stale,showtime,areas,seat_check,matched:!stale&&(!wanted.length||complete),disposition:stale||wanted.length&&!complete?'clarify':'bounded_answer',reason:stale?'上游数据已过期，需核实':wanted.length&&!complete?'指定座位未全部匹配':complete&&!seat_check.all_available?'指定座位存在占用或状态未知，不能承诺可买':'',final_price_cents:null,notice:'金额单位为分。会员活动价不是最终售价；本次只读查询未锁座，状态仅代表采集时。'};
        current={...current,...result};return result;
      }
      if(name==='lookup_showtimes'&&!Object.keys(args).length&&current)return {mode:'live',date:current.date,cinema:current.cinema,showtimes:current.all,stale:current.stale,evidence:current.evidence};
      if(name==='lookup_seats'&&Object.keys(args).length===1&&current?.showtime?.showtime_id===args.showtime_id)return {mode:'live',showtime_id:args.showtime_id,areas:current.areas,seat_check:current.seat_check,stale:current.stale,evidence:current.evidence};
      return {error:'不允许的工具或参数；请先调用match_ticket准确匹配，不能猜测场次或执行交易。'};
    }catch(error){if(signal.aborted)throw error;return clarify('只读接口查询失败，尚无法核实，请稍后查询或转人工',{error:'READONLY_QUERY_FAILED'});}
  };
}
