import {createHash} from 'node:crypto';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const city=v=>String(v||'').trim().replace(/市$/u,'');
const name=v=>String(v||'').normalize('NFKC').replace(/[\s（）()]/gu,'');
const id=v=>/^\d{1,32}$/.test(String(v||''));
function hallAlias(left,right){
 const parse=v=>{
  const raw=name(v).toUpperCase(),number=raw.match(/^(\d+)号/u)?.[1]||'';
  const label=raw.replace(/[-—－]?(?:儿童需购票|儿童须购票|儿童购票)/gu,'').replace(/银幕|屏幕/gu,'').replace(/^\d+号/u,'').replace(/[,，、·]/gu,'');
  return {number,laser:label.includes('激光'),label:label.replace(/激光/gu,'')};
 };
 const a=parse(left),b=parse(right);
 return !!a.label&&a.label===b.label&&a.laser===b.laser&&(!a.number||!b.number||a.number===b.number);
}
const held=s=>s.bound_order||s.order_context||s.order_lookup||s.order_notice||s.after_sale_context||s.confirmation||s.confirmed_purchase
 ||(s.operations||[]).some(o=>!['failed','cancelled'].includes(o.status))
 ||[s.price_probe,...(s.probe_history||[])].some(p=>p&&!['failed','cancelled','released','not_started','not_submitted','resolved'].includes(p.status));
export function recognitionSceneRetryDue(previous,context,messageId,now=Date.now()){
 if(previous?.key!==context.key)return true;
 if(previous.source_message_id===messageId)return false;
 const transient=previous.status==='unresolved'&&['RECOGNITION_DIRECTORY_UNAVAILABLE','RECOGNITION_CHECK_ABORTED','ABORT_ERR','ETIMEDOUT','ECONNRESET',23].includes(previous.code);
 return now-previous.at>=(transient?5000:60000);
}
export function recognitionSceneContext(s,now=Date.now()){
 const r=s.recognition,c=r?.cinema,m=r?.movie,show=r?.show,o=r?.ocr,q=s.request||{},image=s.task_image;
 if(s.recognition_superseded||r?.match_level!=='EXACT'||!r.recognize_id||image?.task_id!==s.task_id||!image.message_id
  ||!s.extractions?.some(e=>e.kind==='liangpiao'&&e.status==='success'&&e.task_id===s.task_id&&e.message_id===image.message_id&&e.result?.recognize_id===r.recognize_id)
  ||!id(c?.id)||!id(c?.source_city_id)||!id(m?.id)||!id(show?.id)||!c.name||!city(c.city)||!m.name||!show.hall
  ||o?.isSeatSelection!==true||!(o.cinemaTruncated===true||o.cinema_truncated===true))return null;
 const starts=Date.parse(show.start_time),ocrTime=String(o.showtime||'').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/),stamp=String(show.start_time||'').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
 const prefix=name(String(o.cinema||'').split(/\.{2,}|…+/u)[0]),keyword=prefix.replace(/^万达影城/u,'');
 // An omitted OCR hall is not a conflicting hall. Only a Wanda identity may
 // continue to the independent complete cinema + exact show directory proof;
 // that proof grants cinema identity only, never scene/seat/trade selection.
 if(['hall','film','showtime'].some(k=>o[k]!=null&&typeof o[k]!=='string'))return null;
 const ocrHall=String(o.hall||'').trim(),ocrFilm=String(o.film||'').trim(),ocrStamp=String(o.showtime||'').trim();
 if(!Number.isFinite(starts)||starts<=now||!stamp||ocrStamp&&(!ocrTime||stamp[1]!==ocrTime[1]||stamp[2]!==ocrTime[2])
  ||(!ocrFilm||!ocrStamp)&&!/^万达影城/u.test(prefix)
  ||!/^万达影城/u.test(prefix)&&(!ocrHall||(name(ocrHall).match(/^(\d+)号/u)?.[1]||'')!==(name(show.hall).match(/^(\d+)号/u)?.[1]||''))
  ||keyword.length<2||keyword.length>40||!name(c.name).startsWith(prefix)||ocrFilm&&name(ocrFilm)!==name(m.name)||ocrHall&&!hallAlias(ocrHall,show.hall)
  ||city(q.city_name)!==city(c.city)||name(q.cinema_name)!==name(c.name)||name(q.movie)!==name(m.name)||q.date!==stamp[1]||q.time!==stamp[2]
  ||s.provenance?.city_name?.origin==='text'&&city(s.provenance.city_name.value)!==city(c.city)
  ||s.buyer_city_correction?.task_id===s.task_id
  ||s.provenance?.hall?.origin==='text'&&(!hallAlias(s.provenance.hall.value||q.hall,show.hall)||ocrHall&&!hallAlias(s.provenance.hall.value||q.hall,ocrHall)||q.hall&&!hallAlias(q.hall,s.provenance.hall.value||q.hall)))return null;
 const data={task_id:s.task_id,image_message_id:image.message_id,recognize_id:r.recognize_id,owner:s.owner||s.session_id,
  cinema_id:String(c.id),city_code:String(c.source_city_id),city:city(c.city),cinema:c.name,movie_id:String(m.id),movie:m.name,
  show_id:String(show.id),starts,hall:show.hall,ocr_hall:ocrHall,hall_ocr_missing:!ocrHall,hall_alias:!!ocrHall&&name(ocrHall)!==name(show.hall),ocr_film:ocrFilm,ocr_showtime:ocrStamp,date:stamp[1],time:stamp[2],prefix,keyword};
 return {...data,key:hash(data)};
}
function complete(value,allowArray=false){
 if(Array.isArray(value))return allowArray&&value.length<=200?value:null;
 if(value?.status==='success'&&value.page===1&&value.pagination_complete===true&&Array.isArray(value.items)&&value.items.length<=200
  &&(value.total===undefined||value.total===value.items.length))return value.items;
 if(!value||!Number.isSafeInteger(value.total)||value.total<0||value.page!==1)return null;
 const rows=['list','items','records','rows'].map(k=>value[k]).find(Array.isArray);
 return rows&&rows.length<=200&&value.total===rows.length?rows:null;
}
function corroborated(c,cinema,show){
 return String(cinema?.cinemaId)===c.cinema_id&&String(cinema.cityCode)===c.city_code&&city(cinema.cityName)===c.city
  &&name(cinema.name||cinema.cinemaName)===name(c.cinema)&&typeof cinema.address==='string'&&cinema.address.trim().length>0
  &&String(show?.showId)===c.show_id&&String(show.cinemaId)===c.cinema_id&&String(show.movieId)===c.movie_id
  &&name(show.movieName)===name(c.movie)&&Date.parse(show.startTime)===c.starts&&name(show.hallName)===name(c.hall);
}
export function verifiedRecognitionScene(s,proof=s.recognized_scene_evidence,now=Date.now()){
 if(!proof||proof.schema_version!==1||proof.scope!=='cinema_identity_only')return false;
 const c=recognitionSceneContext(s,now),at=Date.parse(proof.checked_at);
 return !!c&&proof?.schema_version===1&&proof.key===c.key&&proof.source==='independent_cinema_and_show_directories'
  &&Number.isFinite(at)&&at<=now+2000&&now-at<=300000&&proof.rows_hash===hash([proof.scope,proof.cinema,proof.show,proof.show_slot_count??null])&&corroborated(c,proof.cinema,proof.show);
}
function boundedRead(read,action,args,signal){
 if(signal?.aborted)return Promise.reject(signal.reason||Error('RECOGNITION_CHECK_ABORTED'));
 if(!signal)return read(action,args);
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(signal.reason||Error('RECOGNITION_CHECK_ABORTED'));
  signal.addEventListener('abort',abort,{once:true});
  Promise.resolve().then(()=>{signal.throwIfAborted();return read(action,args);}).then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
 });
}
export async function verifyRecognitionScene({getState,context,read,check,now=Date.now,signal}){
 const current=()=>!signal?.aborted&&!held(getState())&&recognitionSceneContext(getState(),now())?.key===context.key;
 if(!current())return {status:'unresolved',code:'RECOGNITION_SCENE_CHANGED'};
 await check();
 const directory=complete(await boundedRead(read,'cinemas',{keyword:context.keyword,page:1},signal));
 await check();if(!current())return {status:'unresolved',code:'RECOGNITION_SCENE_CHANGED'};
 const matches=directory?.filter(r=>name(r.name||r.cinemaName).startsWith(context.prefix));
 if(matches?.length!==1)return {status:'unresolved',code:'RECOGNITION_DIRECTORY_AMBIGUOUS'};
 const row=matches[0];
 if(String(row.cinemaId)!==context.cinema_id||String(row.cityCode)!==context.city_code||city(row.cityName)!==context.city||name(row.name||row.cinemaName)!==name(context.cinema))return {status:'unresolved',code:'RECOGNITION_DIRECTORY_CONFLICT'};
 const shows=complete(await boundedRead(read,'shows',{cinema_id:Number(context.cinema_id),date:context.date,movie_id:Number(context.movie_id)},signal),true);
 await check();if(!current())return {status:'unresolved',code:'RECOGNITION_SCENE_CHANGED'};
 const slot=shows?.filter(s=>String(s.cinemaId)===context.cinema_id&&String(s.movieId)===context.movie_id&&Date.parse(s.startTime)===context.starts);
 const actual=shows?.filter(s=>String(s.showId)===context.show_id);
 if(actual?.length!==1||!corroborated(context,row,actual[0]))return {status:'unresolved',code:'RECOGNITION_SHOW_CONFLICT'};
 const cinema=Object.fromEntries(['cinemaId','name','cinemaName','cityCode','cityName','address'].filter(k=>row[k]!==undefined).map(k=>[k,row[k]]));
 const show=Object.fromEntries(['showId','cinemaId','movieId','movieName','startTime','hallName'].map(k=>[k,actual[0][k]]));
 const proof={schema_version:1,scope:'cinema_identity_only',key:context.key,source:'independent_cinema_and_show_directories',checked_at:new Date(now()).toISOString(),cinema,show,show_slot_count:slot?.length??null,rows_hash:hash(['cinema_identity_only',cinema,show,slot?.length??null])};
 return verifiedRecognitionScene(getState(),proof,now())?{status:'verified',proof}:{status:'unresolved',code:'RECOGNITION_SCENE_CHANGED'};
}
