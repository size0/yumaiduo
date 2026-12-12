import {agentInquiry,agentCinemaDecision,agentCinemaEvidenceMatches} from './agent-inquiry.mjs';
import {verifiedRecognitionScene} from './recognition-scene.mjs';
import {asksCinemaComparison,cinemaMentioned} from './inquiry-comparison.mjs';
import {buyerCinemaConfirmation,confirmedCinemaName} from './buyer-cinema-confirmation.mjs';
import {createHash} from 'node:crypto';
const city=v=>String(v||'').trim().replace(/市$/u,'');

const fullName=v=>String(v||'').normalize('NFKC').replace(/[\s（）()]/gu,'');
const district=v=>String(v||'').trim().replace(/(?:区|县|市)$/u,'');
// National administrative city codes retain their province prefix.
const provinces={'11':'北京','12':'天津','13':'河北','14':'山西','15':'内蒙古','21':'辽宁','22':'吉林','23':'黑龙江','31':'上海','32':'江苏','33':'浙江','34':'安徽','35':'福建','36':'江西','37':'山东','41':'河南','42':'湖北','43':'湖南','44':'广东','45':'广西','46':'海南','50':'重庆','51':'四川','52':'贵州','53':'云南','54':'西藏','61':'陕西','62':'甘肃','63':'青海','64':'宁夏','65':'新疆'};
const provinceMatches=(proof,row)=>!proof?.confirmed_province||/^\d{6}$/.test(String(row.cityCode))&&provinces[String(row.cityCode).slice(0,2)]===proof.confirmed_province;
const evidenceHash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function directoryHeld(state){
 return state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||state.confirmation?.purchase_confirmed||state.confirmed_purchase
  ||(state.operations||[]).some(o=>!['failed','cancelled'].includes(o.status))
  ||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','released','not_started','not_submitted','resolved'].includes(p.status));
}
export function cinemaDirectoryContext(state,message){
 return {task_id:state.task_id,image_message_id:state.task_image?.message_id,recognize_id:state.recognition?.recognize_id,requirement_version:state.requirement_version,source_message_id:message?.id,source_text:message?.text||'',buyer_confirmation:buyerCinemaConfirmation(state,message)};
}
function ordinaryCinemaInquiry(text,known){
 let value=String(text||'').replace(/我?(?:换|改)(?:了)?(?:一)?个?(?:时间|场次)/gu,'');
 for(const name of known.filter(v=>typeof v==='string'&&v.length>=2))value=value.split(name).join('');
 value=value.replace(/请问|麻烦|您好|你好|帮我|给我|查一下|看一下|查查|看看|一下|这一个|这个场次|这一场|那一场|这场|那场|这家|那家|有没有|还有没有|还有|有无|多少钱|什么价|多少|怎么卖|票价|价格|优惠|便宜|每张|一张|买票|电影票|是不是|能不能|可以|现在|这边|那边|需要|想要|请|查|看|问|有|票|吗|呢|呀|啊|的|是|在|还|了|不|没/gu,'').replace(/[\s，,。？！?!；;：:]/gu,'');
 return !value;
}
export function recognizedBranchQuery(state){
 const r=state.recognition,ocr=r?.ocr;if(r?.match_level==='EXACT'||!r?.cinema?.id||ocr?.cinemaTruncated!==true&&ocr?.cinema_truncated!==true)return null;
 const prefix=fullName(ocr.cinema).replace(/(?:\.{2,}|…+).*$/u,''),specific=prefix.replace(/寰映影城|万达影城|横店电影城|IMAX|CINITY|激光|巨幕|4K|PRIME|万达广场|万科广场|购物中心|购物广场|商业广场|广场/giu,'');
 if(prefix.length<8||specific.length<2)return null;
 return {keyword:prefix.replace(/^(?:寰映影城|万达影城|横店电影城)/u,''),city_code:''};
}
function recognizedBranchDirectory(state,result,context){
 const r=state.recognition,c=r?.cinema,ocr=r?.ocr,q=state.request;
 if(directoryHeld(state)||state.manual_terms_boundary?.task_id===state.task_id||r?.match_level==='EXACT'||!r?.recognize_id||!c?.id||!c.source_city_id||!c.name||!c.city
  ||state.task_image?.task_id!==state.task_id||!state.task_image.message_id||context?.task_id!==state.task_id||context.image_message_id!==state.task_image.message_id||context.recognize_id!==r.recognize_id||context.requirement_version!==state.requirement_version
  ||!context.source_message_id||result?.status!=='success'||result.page!==1||result.pagination_complete!==true||!Array.isArray(result.items)
  ||ocr?.cinemaTruncated!==true&&ocr?.cinema_truncated!==true)return null;
 const query=recognizedBranchQuery(state);if(!query||!context.directory_query||context.directory_query.city_code!==''||context.directory_query.keyword!==query.keyword)return null;
 const prefix=fullName(ocr.cinema).replace(/(?:\.{2,}|…+).*$/u,''),branch=prefix.replace(/寰映影城|万达影城|横店电影城|IMAX|CINITY|激光|巨幕|4K|PRIME|万达广场|万科广场|购物中心|购物广场|商业广场|广场/giu,'');
 if(prefix.length<8||branch.length<2||!fullName(c.name).startsWith(prefix))return null;
 const matches=result.items.filter(row=>fullName(row.name||row.cinemaName).startsWith(prefix));
 if(matches.length!==1)return null;
 const row=matches[0],name=row.name||row.cinemaName,actualCity=row.cityName||row.city_name,region=row.districtName;
 if(ocr.city&&![city(actualCity),district(region)].includes(district(ocr.city)))return null;
 if(String(row.cinemaId)!==String(c.id)||String(row.cityCode)!==String(c.source_city_id)||fullName(name)!==fullName(c.name)||city(actualCity)!==city(c.city)
  ||typeof row.reference!=='string'||!row.reference||!/^\d+$/.test(String(row.cinemaId))||!/^\d{6}$/.test(String(row.cityCode))||!region||typeof row.address!=='string'||!row.address.includes(region)
  ||q.city_name&&![city(actualCity),district(region),city(ocr.city)].includes(city(q.city_name))||q.cinema_name&&fullName(q.cinema_name)!==fullName(name)
  ||state.provenance?.city_name?.origin==='text'&&![city(actualCity),district(region)].includes(city(state.provenance.city_name.value||q.city_name))
  ||state.provenance?.cinema_name?.origin==='text'&&fullName(state.provenance.cinema_name.value||q.cinema_name)!==fullName(name)
  ||state.buyer_city_correction?.task_id===state.task_id)return null;
 const text=String(context.source_text||'').trim();
 if(/^(?:不是|不在|不要|别选)|不是(?:这里|这家|这个影院|这个城市)|换(?:一家|个影院)|(?:换成|改成|改为).{1,16}|(?:影院|影城|城市|门店|分店).{0,6}(?:不对|错了|换|改)/u.test(text))return null;
 if(text&&!ordinaryCinemaInquiry(text,[name,actualCity,city(actualCity),region,district(region)])&&!/^(?:好的|可以|好|是的|这一场|这场|就这场)[。！!\s]*$/u.test(text))return null;
 const savedRow={cinemaId:String(row.cinemaId),name,cityCode:String(row.cityCode),cityName:actualCity,districtName:region,address:row.address};
 return {...context,row:savedRow,row_sha256:evidenceHash(savedRow),reference:row.reference,ocr_city:ocr.city,ocr_cinema:ocr.cinema,
  recognized_branch_evidence:{cinema_id:String(c.id),city_code:String(c.source_city_id),cinema_name:c.name,visible_prefix:prefix},
  request_key:JSON.stringify([actualCity,name]),transactions_authorized:false};
}
export function independentCinemaDirectory(state,result,context){
 const recognized=recognizedBranchDirectory(state,result,context);if(recognized)return recognized;
 const r=state.recognition,ocr=r?.ocr,issue=state.cinema_identity_issue;
 const truncated=ocr?.cinemaTruncated===true||ocr?.cinema_truncated===true,confirmation=truncated||context?.buyer_confirmation?.mode==='road_choice'?context?.buyer_confirmation:null;
 if(directoryHeld(state)||issue?.task_id!==state.task_id||issue.status!=='needs_resolution'||state.task_image?.task_id!==state.task_id
  ||!context?.source_message_id||!context.image_message_id||!context.recognize_id||context.task_id!==state.task_id||context.image_message_id!==state.task_image.message_id||context.recognize_id!==r?.recognize_id||context.requirement_version!==state.requirement_version
  ||result?.status!=='success'||result.page!==1||result.pagination_complete!==true||!Array.isArray(result.items)||(!district(ocr?.city)&&confirmation?.mode!=='explicit_location')||!fullName(ocr?.cinema)
  ||(truncated||confirmation?.mode==='road_choice')&&(!confirmation||JSON.stringify(confirmation)!==JSON.stringify(buyerCinemaConfirmation(state,{id:context.source_message_id,text:context.source_text}))))return null;
 // Only a complete independent directory result, never recognition.candidates.
 const sameName=result.items.filter(row=>{
  if(confirmation?.mode==='explicit_branch'&&(city(row.cityName||row.city_name)!==city(confirmation.confirmed_city)||district(row.districtName)!==district(confirmation.confirmed_district)||row.brandName!=='万达影城'))return false;
  return confirmation?confirmedCinemaName(row.name||row.cinemaName,confirmation):fullName(row.name||row.cinemaName)===fullName(ocr.cinema);
 });
 if(sameName.length!==1)return null;
 const row=sameName[0],name=row.name||row.cinemaName,actualCity=row.cityName||row.city_name,region=row.districtName;
 if(!provinceMatches(confirmation,row))return null;
 if(typeof row.reference!=='string'||!row.reference||!/^\d+$/.test(String(row.cinemaId||''))||!/^\d+$/.test(String(row.cityCode||''))||!actualCity
  ||!region||district(region)!==district(confirmation?.confirmed_district||ocr.city)||confirmation?.mode==='explicit_location'&&city(actualCity)!==city(confirmation.confirmed_city)||typeof row.address!=='string'||!row.address.includes(region))return null;
 if(confirmation?.mode==='road_choice'&&(row.brandName!=='万达影城'||!row.address.includes(confirmation.confirmed_road)))return null;
 const text=context.source_text.trim(),affirmative=/^(?:我要买这场|就这场|确认这场|这场|好的|可以|好|就这个|我要这场)[。！!\s]*$/u.test(text);
 const time=/^(\d{1,2})(?:点|:|：)(\d{1,2})(?:分)?(?:的)?[。！!\s]*$/u.exec(text);
 const sameTime=!!time&&Number(time[1])<24&&Number(time[2])<60&&state.request?.time===String(Number(time[1])).padStart(2,'0')+':'+String(Number(time[2])).padStart(2,'0');
 const plainSelection=/^[\d一二三四五六七八九十零两第排座号张人个和、，,。\s]+$/u.test(text);
 // The directory proves cinema identity; a conversational price/availability
 // question does not negate that proof. Explicit location corrections still win.
 const correction=/不是(?:这里|这家|这个影院|这个城市)|(?:影院|影城|城市|门店|分店).{0,6}(?:不对|错了|换|改)|换(?:一家|个影院)|(?:换成|改成|改为).{1,16}|^(?:不是|不在|不要|别选)/u.test(text);
 const bareLocation=/^(?:我要|换成|改成|改为)([\p{Script=Han}]{2,8})[。！!]*$/u.exec(text);
 if(text&&!confirmation&&(correction||bareLocation&&!affirmative&&!sameTime&&!plainSelection&&![ocr.city,ocr.cinema,name,actualCity].some(v=>fullName(bareLocation[1])===fullName(v))))return null;
 let ordinary=text;
 for(const value of [name,ocr.cinema,actualCity,city(actualCity),region,district(region),ocr.city].filter(v=>typeof v==='string'&&v.length>=2))ordinary=ordinary.split(value).join('');
 ordinary=ordinary.replace(/请问|麻烦|您好|你好|帮我|给我|查一下|看一下|查查|看看|一下|这一个|这个场次|这一场|那一场|这场|那场|这家|那家|有没有|还有没有|还有|有无|多少钱|什么价|多少|怎么卖|票价|价格|优惠|便宜|每张|一张|买票|电影票|是不是|能不能|可以|现在|这边|那边|需要|想要|请|查|看|问|有|票|吗|呢|呀|啊|的|是|在|还|了|不|没/gu,'').replace(/[\s，,。？！?!；;：:]/gu,'');
 if(text&&!confirmation&&!plainSelection&&!affirmative&&!sameTime&&ordinary&&![ocr.city,ocr.cinema,name,actualCity].some(v=>fullName(text)===fullName(v)))return null;
 const requested=state.request,pc=state.provenance?.city_name,pn=state.provenance?.cinema_name;
 if(requested.city_name&&city(requested.city_name)!==city(ocr.city)&&city(requested.city_name)!==city(actualCity)
  ||requested.cinema_name&&fullName(requested.cinema_name)!==fullName(ocr.cinema)&&(!confirmation||fullName(requested.cinema_name)!==fullName(name))
  ||pc?.origin==='text'&&city(pc.value||requested.city_name)!==city(actualCity)&&(!confirmation||city(pc.value||requested.city_name)!==city(confirmation.confirmed_city))
  ||pn?.origin==='text'&&fullName(pn.value||requested.cinema_name)!==fullName(name)
  ||state.buyer_city_correction?.task_id===state.task_id&&!((confirmation?.mode==='explicit_location'&&city(state.buyer_city_correction.city_name)===city(actualCity)&&String(state.buyer_city_correction.city_code)===String(row.cityCode)||confirmation?.mode==='explicit_district'&&district(state.buyer_city_correction.city_name)===district(region))&&state.buyer_city_correction.status==='applied'&&state.buyer_city_correction.message_id===context.source_message_id))return null;
 const savedRow={...(['road_choice','explicit_branch'].includes(confirmation?.mode)?{brandName:row.brandName}:{}),cinemaId:String(row.cinemaId),name,cityCode:String(row.cityCode),cityName:actualCity,districtName:region,address:row.address};
 return {...context,...(confirmation?{confirmation_evidence:confirmation}:{}),reference:row.reference,row:savedRow,row_sha256:evidenceHash(savedRow),ocr_city:ocr.city,ocr_cinema:ocr.cinema,
  request_key:JSON.stringify([actualCity,name]),transactions_authorized:false};
}
export function currentDirectoryEvidence(state){
 const proof=state.cinema_identity_issue?.directory_evidence;
 if(!proof||proof.task_id!==state.task_id||state.task_image?.task_id!==state.task_id||proof.image_message_id!==state.task_image.message_id
  ||proof.recognize_id!==state.recognition?.recognize_id||proof.ocr_city!==state.recognition?.ocr?.city||proof.ocr_cinema!==state.recognition?.ocr?.cinema
  ||proof.request_key!==JSON.stringify([state.request?.city_name,state.request?.cinema_name])||proof.row_sha256!==evidenceHash(proof.row))return null;
 if(!provinceMatches(proof.confirmation_evidence,proof.row))return null;
 if(proof.recognized_branch_evidence){const p=proof.recognized_branch_evidence,c=state.recognition?.cinema;
  const query=recognizedBranchQuery(state);
  if(!query||proof.directory_query?.city_code!==''||proof.directory_query.keyword!==query.keyword||p.cinema_id!==String(c?.id)||p.city_code!==String(c?.source_city_id)||p.cinema_name!==c?.name||fullName(proof.row.name)!==fullName(c?.name)||String(proof.row.cinemaId)!==p.cinema_id||String(proof.row.cityCode)!==p.city_code||!fullName(proof.row.name).startsWith(p.visible_prefix)||!proof.row.address?.includes(proof.row.districtName))return null;}
 if(proof.confirmation_evidence&&(proof.confirmation_evidence.task_id!==state.task_id||proof.confirmation_evidence.image_message_id!==state.task_image.message_id||proof.confirmation_evidence.recognize_id!==state.recognition.recognize_id||proof.confirmation_evidence.ocr_cinema!==proof.ocr_cinema||!confirmedCinemaName(proof.row.name,proof.confirmation_evidence)||district(proof.row.districtName)!==district(proof.confirmation_evidence.confirmed_district||proof.confirmation_evidence.confirmed_city)||!proof.row.address?.includes(proof.row.districtName)))return null;
 if(proof.confirmation_evidence?.mode==='road_choice'&&(proof.row.brandName!=='万达影城'||!proof.row.address.includes(proof.confirmation_evidence.confirmed_road)))return null;
 if(proof.confirmation_evidence?.mode==='explicit_branch'&&(proof.row.brandName!=='万达影城'||city(proof.row.cityName)!==city(proof.confirmation_evidence.confirmed_city)))return null;
 return proof;
}

export function recognitionCinemaConflict(state){
 const r=state.recognition,c=r?.cinema,actual=city(c?.city),requested=city(state.request?.city_name),visible=city(r?.ocr?.city);
 if(!c?.id)return null;
 if(!actual){if(c.source_city_id&&(requested||visible))return {code:'CINEMA_RECOGNITION_CONFLICT',reason:'MATCHED_CITY_MISSING',requested_city:requested,visible_city:visible,matched_city:'',matched_cinema_id:String(c.id),matched_cinema_name:c.name||''};return null;}
 if(visible&&visible!==actual&&!explicitBuyerCity(state,actual)||requested&&requested!==actual)return {code:'CINEMA_RECOGNITION_CONFLICT',requested_city:requested,visible_city:visible,matched_city:actual,matched_cinema_id:String(c.id),matched_cinema_name:c.name||''};
 return null;
}
const subject=v=>String(v||'').normalize('NFKC').replace(/万达影城|IMAX|激光|杜比|巨幕|CINITY|[\s（）()·,，-]/giu,'').replace(/店$/u,'');
function buyerCityHintSuperseded(state,value,sent){
 const h=state.conversation_observation;
 if(h?.status!=='verified'||h.task_id!==state.task_id||!Array.isArray(h.messages)||!Number.isFinite(sent))return false;
 const imageAt=Date.parse(h.messages.find(row=>row.message_id===state.task_image?.message_id&&row.direction==='inbound'&&row.type==='image')?.sent_at);
 const changed=h.messages.find(row=>{
  const later=Date.parse(row.sent_at),changed=String(row.text||'').replace(/\s+/gu,'');
  if(!Number.isFinite(later)||later<=sent)return false;
  if(row.sender==='human_or_other')return ['不是','不在','不要'].some(prefix=>changed.includes(prefix+value))||/换一家|不是这家|(?:换|改).{0,16}(?:影院|影城|城市|万达)|(?:影院|城市).{0,8}(?:换|改)/u.test(changed);
  if(row.direction!=='inbound'||row.sender!=='buyer')return false;
   const location=/^(?:我要|换成|改成|改为)([\p{Script=Han}]{2,8})[。！!]*$/u.exec(changed)?.[1]?.replace(/的$/u,'');
   const changedRegion=!!location&&Object.values(provinces).includes(location)&&location!==value&&location!==provinces[String(state.recognition?.cinema?.source_city_id||'').slice(0,2)];
  return row.type==='image'&&row.message_id!==state.task_image?.message_id&&(!Number.isFinite(imageAt)||later>imageAt)
   ||row.type==='text'&&(changedRegion||['不是','不在','不要'].some(prefix=>changed.includes(prefix+value))
    ||/不是(?:这家|这里|这个影院|这个城市)|换.{0,12}(?:影院|电影院|万达|影城|城市)|(?:影院|城市).{0,8}(?:换|改)|(?:我要|换成|改成|改为).{1,16}(?:万达|影城|影院|市|城市)/u.test(changed));
 });
 if(changed){const at=Date.parse(changed.sent_at),old=state.buyer_city_hint_cutoff;if(!old||old.task_id!==state.task_id||old.image_message_id!==state.task_image?.message_id||at>old.at)state.buyer_city_hint_cutoff={task_id:state.task_id,image_message_id:state.task_image?.message_id,at,message_id:changed.message_id};}
 return !!changed;
}
function cityHintRow(state,value){
 const h=state.conversation_observation;
 if(!value||h?.status!=='verified'||h.task_id!==state.task_id||state.task_image?.task_id!==state.task_id)return false;
 const image=h.messages?.find(m=>m.message_id===state.task_image.message_id&&m.direction==='inbound'&&m.type==='image'),at=Date.parse(image?.sent_at);
 if(!Number.isFinite(at))return false;
 return h.messages.find(m=>{
  const sent=Date.parse(m.sent_at),text=String(m.text||'').trim();
  if(m.sender!=='buyer'||m.direction!=='inbound'||m.type!=='text'||m.order_id||!Number.isFinite(sent)||Math.abs(sent-at)>(h.complete===true&&h.selection_coverage_complete===true?900000:120000)||!text.replace(/^(?:你好|您好|请问)[，,。！!\s]*/u,'').startsWith(value))return false;
  const cutoff=state.buyer_city_hint_cutoff;if(cutoff?.task_id===state.task_id&&cutoff.image_message_id===image.message_id&&Number.isFinite(cutoff.at)&&sent<=cutoff.at)return false;
  if(buyerCityHintSuperseded(state,value,sent))return false;
  const buyer=text.replace(/^(?:你好|您好|请问)[，,。！!\s]*/u,'').slice(value.length).trim(),wanted=state.request?.cinema_name;
  if(asksCinemaComparison(text)&&city(state.recognition?.cinema?.city)===value&&cinemaMentioned(buyer,wanted||state.recognition.cinema.name,value))return true;
  if(wanted&&subject(buyer)&&subject(wanted).startsWith(subject(buyer)))return true;
  // Explicit buyer location is independent evidence, including city + district.
  const rest=buyer.replace(/^市/u,'').replace(/(?:区|县)$/u,'');
  if((h.complete===true&&h.selection_coverage_complete===true||h.complete===false&&['pdd_official_partial','taobao_official_partial'].includes(h.source))&&(!rest||/^[\p{Script=Han}]{2,8}$/u.test(rest)&&String(wanted||state.recognition?.cinema?.name||'').includes(rest)))return true;
  // A screenshot resets request fields. Preserve an explicit buyer city when
  // the nearby original message names that exact Wanda branch using its alias.
  const recognized=state.recognition?.cinema;
  const branch=v=>subject(v).replace(/万达广场|万达|影城/gu,'');
  if(state.recognition?.match_level!=='EXACT'||city(recognized?.city)!==value||!recognized?.source_city_id
   ||!buyer.includes('万达')||!recognized?.name?.includes('万达')||branch(buyer).length<2||branch(buyer)!==branch(recognized.name)
   ||h.complete!==true||h.selection_coverage_complete!==true)return false;
  return true;
 });
}
export function explicitBuyerCity(state,name){
 const value=city(name),correction=state.buyer_city_correction;
 if(correction?.task_id===state.task_id&&correction.status==='applied'&&city(correction.city_name)!==value) // 买家在近期文字里直接说过这个城市时，视为已明确城市，不必再要求截图补读。
 try{
  const msgs=state.conversation_observation?.messages||[];
  const stamp=v=>{const n=Date.parse(v||'');return Number.isFinite(n)?n:0;};
  const imgAt=stamp(state.task_image?.captured_at)||stamp(state.task_image?.sent_at);
  const hit=msgs.some(m=>m&&m.direction==='inbound'&&m.type==='text'&&typeof m.text==='string'&&(m.text.includes(value)||m.text.includes(String(value).replace(/市$/,'')))
    &&(!imgAt||stamp(m.sent_at)>=imgAt-600000));
  if(hit)return true;
 }catch{}
 return false;
 for(const saved of [state.cinema_identity_issue?.city_evidence,state.explicit_buyer_city_evidence]){
  if(saved?.superseded!==true&&saved?.task_id===state.task_id&&saved.image_message_id===state.task_image?.message_id&&saved.request_key===JSON.stringify([state.request?.city_name,state.request?.cinema_name])&&saved.city_name===value&&String(saved.text||'').trim().startsWith(value)&&subject(state.request?.cinema_name).startsWith(subject(String(saved.text).trim().slice(value.length)))){
   const cutoff=state.buyer_city_hint_cutoff;if(cutoff?.task_id===state.task_id&&cutoff.image_message_id===state.task_image?.message_id&&Number.isFinite(cutoff.at)&&Date.parse(saved.sent_at)<=cutoff.at){saved.superseded=true;continue;}
   if(!buyerCityHintSuperseded(state,value,Date.parse(saved.sent_at)))return true;
   saved.superseded=true;
  }
 }
 return !!cityHintRow(state,value);
}
export function rememberDirectoryCity(state,name){
 const value=city(name);
 if(!explicitBuyerCity(state,value))return;
 const proof=cityHintRow(state,value);
 if(proof){const evidence={task_id:state.task_id,image_message_id:state.task_image.message_id,request_key:JSON.stringify([state.request.city_name,state.request.cinema_name]),city_name:value,message_id:proof.message_id,text:proof.text,sent_at:proof.sent_at};state.explicit_buyer_city_evidence=evidence;if(state.cinema_identity_issue)state.cinema_identity_issue.city_evidence=evidence;}
}
export function directoryCinemaMatchesRequest(state,c){
 if(agentCinemaEvidenceMatches(state,c))return true;
 if(agentInquiry(state))return !!c&&!!String(c.id||c.cinema_id||'');
 const issue=state.cinema_identity_issue;if(issue?.task_id!==state.task_id)return true;
 const requested=city(state.request?.city_name),wanted=subject(state.request?.cinema_name),actual=subject(c?.name||c?.cinema_name),proof=currentDirectoryEvidence(state);
 if(proof){
  const exact=fullName(c?.name||c?.cinema_name)===fullName(proof.row.name)&&city(c?.city||c?.city_name)===city(proof.row.cityName)&&(!c?.source_city_id||String(c.id||(c.source==='wanda-lookup'&&c.identity_basis==='directory_reference'?c.source_cinema_id:''))===proof.row.cinemaId&&String(c.source_city_id)===proof.row.cityCode);
  if(exact)return true;
  const saved=issue.directory_mapping_evidence,m=saved?.mapping;
  return !!m&&saved.task_id===state.task_id&&saved.row_sha256===proof.row_sha256&&saved.request_key===proof.request_key&&saved.sha256===evidenceHash(m)&&
   m.source_cinema_id===proof.row.cinemaId&&m.source_city_id===proof.row.cityCode&&fullName(m.source_name)===fullName(proof.row.name)&&
   String(c?.id||c?.cinema_id)===m.cinema_id&&fullName(c?.name||c?.cinema_name)===fullName(m.cinema_name)&&
   [city(proof.row.cityName),city(proof.row.districtName)].includes(city(c?.city||c?.city_name))&&
   (!c?.source_city_id||String(c.source_city_id)===m.source_city_id&&String(c.source_cinema_id)===m.source_cinema_id);
 }
 if(!wanted||!actual||!requested||c?.source_city_id&&String(c.id)===issue.matched_cinema_id&&String(c.source_city_id)===String(state.recognition?.cinema?.source_city_id))return false;
 const actualCity=city(c?.city||c?.city_name);
 const cityVerified=actualCity===requested||explicitBuyerCity(state,actualCity)||state.buyer_city_correction?.task_id===state.task_id&&state.buyer_city_correction.status==='applied'&&String(c?.source_city_id)===state.buyer_city_correction.city_code;
 return cityVerified&&(wanted===actual||(actual.startsWith(requested)?actual.slice(requested.length):actual)===wanted);
}
function mappedDirectoryBranchMatches(state,proof,sourceName,targetName,evidence){
 const stem=v=>subject(v).replace(/PRIME$/iu,'');
 if(stem(sourceName)&&stem(sourceName)===stem(targetName))return true;
 // A branch alias is usable only after the exact source directory and the
 // official ID lookup agree. Strip only that row's administrative prefixes.
 if(evidence?.method!=='GET'||directoryHeld(state)||state.manual_terms_boundary?.task_id===state.task_id
  ||!/^\d{6}$/.test(String(proof.row.cityCode))||!proof.row.address?.includes(proof.row.districtName)
  ||!String(sourceName).includes('万达')||!String(targetName).includes('万达'))return false;
 const confirmed=proof.confirmation_evidence;
 if(confirmed?.mode==='explicit_branch'&&city(proof.row.cityName)===city(confirmed.confirmed_city)
  &&district(proof.row.districtName)===district(confirmed.confirmed_district)&&stem(sourceName).includes(confirmed.confirmed_road)
  &&[city(proof.row.cityName)+district(proof.row.districtName)+'万达广场',district(proof.row.districtName)+'万达广场'].includes(stem(targetName)))return true;
 const regions=[city(proof.row.cityName),district(proof.row.districtName)].filter(Boolean).sort((a,b)=>b.length-a.length);
 const branch=value=>{
  let text=stem(value);
  for(let count=0;count<3;count++){
   const prefix=regions.find(region=>text.startsWith(region));if(!prefix)break;
   text=text.slice(prefix.length);
  }
  return text.replace(/广场$/u,'');
 };
 const left=branch(sourceName),right=branch(targetName);
 return left.length>=2&&!/^(?:万达|广场|国际|中心|影城|影院|购物中心|时代)$/u.test(left)&&left===right;
}
export function rememberMappedDirectoryCinema(state,source,result,evidence,now=Date.now()){
 const proof=currentDirectoryEvidence(state),at=Date.parse(evidence?.captured_at);
 if(!proof||!directoryCinemaMatchesRequest(state,source)||String(source.id)!==proof.row.cinemaId||String(source.source_city_id)!==proof.row.cityCode||
  result?.mapped!==true||evidence?.path!=='/api/cinema/wanda-lookup'||evidence.http_status!==200||evidence.stale!==false||!Number.isFinite(at)||at>now+2000||now-at>30000||
  fullName(result.sourceCinemaName)!==fullName(proof.row.name)||!/^\d+$/.test(String(result.wandaCinemaId))||!/^\d+$/.test(String(result.wandaCityId))||
  !mappedDirectoryBranchMatches(state,proof,result.sourceCinemaName,result.wandaCinemaName,evidence))return false;
 const mapping={source_cinema_id:proof.row.cinemaId,source_city_id:proof.row.cityCode,source_name:result.sourceCinemaName,
  cinema_id:String(result.wandaCinemaId),city_id:String(result.wandaCityId),cinema_name:result.wandaCinemaName};
 state.cinema_identity_issue.directory_mapping_evidence={task_id:state.task_id,row_sha256:proof.row_sha256,request_key:proof.request_key,mapping,sha256:evidenceHash(mapping),captured_at:evidence.captured_at};
 return true;
}
export function reconcileRecognitionCinema(state){
 if(agentCinemaDecision(state))return null;
 if(agentInquiry(state)){const conflict=recognitionCinemaConflict(state);if(conflict)state.cinema_identity_issue={...conflict,task_id:state.task_id,status:'agent_advisory',program_blocking:false,transactions_authorized:false};return null;}
 const conflict=recognitionCinemaConflict(state);if(!conflict)return null;
 if(currentDirectoryEvidence(state))return null;
 const key=JSON.stringify([state.request?.city_name,state.request?.cinema_name]),old=state.cinema_identity_issue;
 if(!old?.directory_evidence&&old?.task_id===state.task_id&&old.status==='resolved'&&old.request_key===key&&(!state.mapping||String(state.mapping.wanda_cinema_id)===old.resolved_cinema_id)&&(!state.verified_show||String(state.verified_show.cinema_id)===old.resolved_cinema_id))return null;
 // 一张新截图就是一次新报价：只有同一张截图上的冲突才按“核对原单”处理。
 const sameShotConflict=old?.task_id===state.task_id;
 const held=sameShotConflict&&(state.bound_order||state.after_sale_context||state.confirmation?.purchase_confirmed||state.confirmed_purchase||(state.operations||[]).some(o=>['pending','running','unknown','succeeded'].includes(o.status))||[state.price_probe,...(state.probe_history||[])].some(p=>p&&['pending','unknown','price_ready'].includes(p.status)));
 const status='needs_resolution';
 state.cinema_identity_issue={...(old?.task_id===state.task_id?old:{}),...conflict,task_id:state.task_id,request_key:key,status,transactions_authorized:false};
 if(held)return {status:'needs_review',...conflict};
 const stale=state.mapping||state.verified_show||state.quote||state.seat_result||!state.recognition_superseded||old?.request_key!==key;
 state.recognition_superseded=true;
 if(stale){state.requirement_version++;for(const k of ['source','mapping','wanda_identity','verified_show','wanda_candidate','match_result','seat_result','seat_map','quote','confirmation','position_resolution','seat_reference','price_reference','show_selection'])state[k]=null;state.show_candidates=[];state.phase='needs_query';}
 return {status:'needs_resolution',...conflict};
}
// 影院歧义以影院身份为准：同一影院不同影厅/场次不算歧义。
function candidateCinemaKey(c){
 const id=c?.cinemaId??c?.cinema_id??c?.cinema?.id??null;
 if(id!=null&&String(id).trim())return 'id:'+String(id).trim();
 const name=String(c?.cinemaName??c?.cinema_name??c?.cinema?.name??c?.name??'').replace(/\s/g,'');
 if(!name)return null;
 const cityv=String(c?.cityName??c?.city_name??c?.city?.name??c?.city??'').replace(/\s/g,'');
 return 'nc:'+name+'|'+cityv;
}
export function distinctCinemaCandidates(state){
 const list=state?.recognition?.candidates;
 if(!Array.isArray(list))return 0;
 const keys=new Set();
 for(const c of list){const k=candidateCinemaKey(c);if(k)keys.add(k);}
 return keys.size;
}
export function recognitionNeedsCityVerification(state){
 if(agentInquiry(state)||agentCinemaDecision(state))return false;
 if(verifiedRecognitionScene(state))return false;
 const directory=currentDirectoryEvidence(state);if(directory?.confirmation_evidence||directory?.recognized_branch_evidence)return false;
 const ocr=state.recognition?.ocr||{};
 if(ocr.cinemaTruncated!==true&&ocr.cinema_truncated!==true)return false;
 const requested=city(state.request?.city_name),p=state.provenance?.city_name;
 // 买家在本会话里亲口说过这个城市 → 视为城市已核实，不再依赖截图 OCR。
 if(requested){
  const bare=String(requested).replace(/市$/u,'');
  const said=(state.conversation_observation?.messages||[]).some(m=>m&&m.direction==='inbound'&&m.type==='text'
    &&typeof m.text==='string'&&(m.text.includes(bare)||m.text.includes(String(requested))));
  if(said)return false;
 }
 const visibleCity=(state.extractions||[]).some(e=>e.kind==='vision'&&e.status==='success'&&e.task_id===state.task_id&&e.message_id===state.task_image?.message_id&&city(e.result?.facts?.city)===requested&&String(e.result?.facts?.raw_text||'').includes(requested));
 return !requested||!(city(ocr.city)===requested||p?.origin==='text'&&city(p.value)===requested||visibleCity||explicitBuyerCity(state,requested));
}
export function exactRecognitionCinema(state){
 const c=state.recognition?.cinema;
 return !state.recognition_superseded&&(agentInquiry(state)||agentCinemaDecision(state)||!recognitionCinemaConflict(state))&&!recognitionNeedsCityVerification(state)&&state.recognition?.match_level==='EXACT'&&c?.id&&c.source_city_id?c:null;
}
export function trustedCinemaAnchor(state,anchor){
 if(!anchor||anchor.task_id!==state.task_id||anchor.request_city!==state.request.city_name||anchor.request_cinema!==state.request.cinema_name)return null;
 if(!directoryCinemaMatchesRequest(state,anchor))return null;
 if(anchor.source==='wanda-lookup'&&anchor.identity_basis!=='directory_reference'){
  const c=exactRecognitionCinema(state);
  if(!c||String(c.id)!==String(anchor.source_cinema_id)||String(c.source_city_id)!==String(anchor.source_city_id))return null;
 }
 return anchor;
}
