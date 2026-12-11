import {createHash} from 'node:crypto';
import {exactRecognitionCinema,currentDirectoryEvidence} from './cinema-anchor.mjs';
import {offerExpired} from './offer-validity.mjs';
import {sameSeats} from './offer-image.mjs';

function deliveredInquiry(state,now=Date.now()){
 const r=state.request,show=state.verified_show,cinema=String(state.source?.cinema_id||'');
 if(!cinema||String(state.mapping?.wanda_cinema_id)!==cinema||String(show?.cinema_id)!==cinema||!Number.isInteger(r?.quantity)||r.quantity<=0)return null;
 const rows=(state.offers||[]).filter(o=>{
  const p=o.options?.[0],sent=Date.parse(o.delivered_at);
  return o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.provider==='wanda'&&state.source.provider==='wanda'
   &&o.status==='delivered'&&Number.isFinite(sent)&&sent<=now+2000&&!offerExpired(o,now)
   &&String(o.showtime_id)===String(show.showtime_id)&&String(o.show?.cinema_id)===cinema&&o.show?.film_name===r.movie
   &&o.options?.length===1&&p.quantity===r.quantity&&Number.isSafeInteger(p.total_price_cents)&&p.total_price_cents>0
   &&p.quote?.status==='quoted'&&String(p.quote.showtime_id)===String(show.showtime_id)&&p.seat_ids?.length===r.quantity
   &&(!r.selected_seats?.length||sameSeats(p.names,r.selected_seats));
 });
 return rows.length===1?rows[0]:null;
}
// Generic collection questions only. A specific request for a clearer crop is
// still useful when recognition actually failed; do not suppress that request.
export function asksForImage(text){
 return typeof text==='string'&&!/已收到|已发过|发的|核对票面|退款|售后|取票码|看不清|无法识别|识别失败|模糊|清晰|完整截图|重新截|重发/u.test(text)
  &&/(?:请|麻烦|可以|能否|方便)(?:您|你)?(?:再|先)?(?:发(?:送)?|提供|上传)(?:一下|下|一张|张|一份|份|个)?(?:选座)?(?:截图|图片|图)/u.test(text);
}
export function protectedInquiry(state,message={}){return !!(state.human||message.kind||message.order_id||message.origin||['bound_order','order_context','order_lookup','order_notice','after_sale_context','confirmed_purchase'].some(k=>state[k])||state.confirmation?.purchase_confirmed||(state.operations||[]).some(o=>!['failed','cancelled'].includes(o.status))||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','released','resolved','not_started','not_submitted'].includes(p.status)));}
export function knownInquiryQuestion(state,text,message={}){
 if(typeof text!=='string'||protectedInquiry(state,message))return null;
 const r=state.request||{},fields=[];
 const image=!!(message.image||message.image_url||state.task_image&&state.task_id&&state.task_image.task_id===state.task_id||state.recognition&&!state.recognition_superseded);
 if(image&&asksForImage(text))fields.push('image');
 const cinema=exactRecognitionCinema(state),directory=currentDirectoryEvidence(state),norm=x=>String(x||'').replace(/[\s（）()]/gu,'');
 const cinemaKnown=!!r.cinema_name&&(cinema&&norm(cinema.name)===norm(r.cinema_name)||directory&&norm(directory.row.name)===norm(r.cinema_name));
 const rec=!state.recognition_superseded&&state.recognition;
 const known=k=>k==='cinema_name'?cinemaKnown:k==='movie'?cinemaKnown&&rec?.movie?.id&&rec.movie.name===r.movie:
  cinemaKnown&&rec?.match_level==='EXACT'&&rec.show?.id&&rec.show.start_time&&Number.isFinite(Date.parse(rec.show.start_time))&&String(rec.show.start_time).replace('T',' ').includes(r.date+' '+r.time);
 // Only an information request counts. "请确认影院/请核对场次" instructs the
 // buyer to check known facts; it is not a request for an unknown field.
 if(known('cinema_name')&&/(?:哪个|哪家|什么).{0,6}(?:影院|电影院)|(?:告诉|提供|发一下|发送|说一下|说下).{0,8}(?:影院|电影院)/u.test(text))fields.push('cinema_name');
 if(known('movie')&&/(?:哪部|什么).{0,6}(?:影片|电影)|(?:告诉|提供|发一下|发送|说一下|说下).{0,8}(?:影片|电影)/u.test(text))fields.push('movie');
 if(known('date')&&known('time')&&/(?:哪个|哪一|几点|什么时候).{0,6}(?:场次|场|时间)|(?:告诉|提供|发一下|发送|说一下|说下).{0,8}(?:场次|场|时间)/u.test(text))fields.push('showtime');
 const facts=[fields.includes('cinema_name')?'影院：'+r.cinema_name:'',fields.includes('movie')?'影片：'+r.movie:'',fields.includes('showtime')?'场次：'+r.date+' '+r.time:''].filter(Boolean).join('，');
 const delivered=fields.length&&deliveredInquiry(state);
 if(delivered)return {fields,delivered_offer_id:delivered.offer_id,facts:'本任务当前需求的座位和金额已有已送达报价，请结合买家本轮消息接续，不重复收集已知信息，也不声称未报价；是否同意购买仍须原确认核验。',reply:'上方报价已送达，请核对其中的影院、场次、座位和金额。'};
 return fields.length?{fields,reply:fields.includes('image')?'选座截图已收到。此次尚未取得有效报价，需要店家核查，请先不要付款。':facts+'，这些信息已保留。此次尚未取得有效报价，需要店家核查，请先不要付款。'}:null;
}
export function staleInquiryReply(store,row){
 if(row?.type!=='text')return false;const c=JSON.parse(row.body);
 if(c.notice_kind||c.order_id||c.offer_id||c.seat_reference||!['consultation',''].includes(c.reply_kind||''))return false;
 const source=store.db.prepare('SELECT rowid,body FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
 if(!source)return false;
 const m=JSON.parse(source.body).message||{},s=store.session(row.scope)?.state||{};
 if(protectedInquiry(s,m))return false;
 if(knownInquiryQuestion(s,c.text,m))return true;
 if(!asksForImage(c.text))return false;
 const newer=store.db.prepare("SELECT body FROM events WHERE scope=? AND rowid>? AND status NOT IN ('human_skipped','operator_skipped','expired') ORDER BY rowid DESC LIMIT 32").all(row.scope,source.rowid);
 return newer.some(r=>{const message=JSON.parse(r.body).message;return !message.kind&&!message.origin&&!!message.image_url;});
}
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,canonical(v[k])])):v;
const seats=v=>v?.map(s=>String(s).replace(/(\d+)排0*(\d+)座/u,(_,r,c)=>`${Number(r)}排${Number(c)}座`)).sort();
export async function inquiryRead(state,action,input,work,{now=Date.now(),config={}}={}){
 const normalized=structuredClone(input);
 if(normalized.selected_names)normalized.selected_names=seats(normalized.selected_names);
 const text=state.current_message?.text||'',refresh=/^(?:请|麻烦)?(?:刷新|重新查询|重新核价|再查一次)[吧下！!。\s]*$/u.test(text)?state.current_message.id:null;
 const key=createHash('sha256').update(JSON.stringify(canonical([state.task_id,action,normalized,config,refresh]))).digest('hex');
 const prior=(state.inquiry_read_failures||[]).find(x=>x.key===key&&now>=x.at&&now-x.at<30000);
 if(prior)throw Object.assign(Error(prior.summary),{code:prior.code,inquiry_read_reused:true});
 const remember=(code,summary)=>{state.inquiry_read_failures=[...(state.inquiry_read_failures||[]).filter(x=>x.key!==key&&now-x.at<30000),{key,at:now,code,summary:String(summary||'查询未取得结果').slice(0,250)}].slice(-32);};
 try{const result=await work();if(['error','unavailable'].includes(result?.status))remember(result.code||result.reason||'QUERY_UNAVAILABLE',result.summary);return result;}
 catch(error){
  if(error.name==='AbortError'||error.code==='HUMAN_TAKEOVER')throw error;
  remember(error.code||'TOOL_ERROR',error.message);
  throw error;
 }
}
