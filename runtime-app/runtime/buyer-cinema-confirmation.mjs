import {distinctCinemaCandidates} from './cinema-anchor.mjs';
// Acknowledgement resolves only one actually delivered cinema question. It is
// not a purchase confirmation and never establishes the supplier's city by itself.
const norm=v=>String(v||'').normalize('NFKC').replace(/[\s（）()]/gu,'');
const city=v=>String(v||'').trim().replace(/(?:市|区|县)$/u,'');
const roadAnswer=text=>/^([\p{Script=Han}]{2,6})\s+万达\s+([一二两三四五六七八1-8])张[。！!]?$/u.exec(String(text||'').trim());
const yes=text=>/^(?:是的|是|对的|对|没错|就是这家|是这家)[。！!\s]*$/u.test(String(text||'').trim());
function branchLocation(value){
 const text=String(value||'').normalize('NFKC').trim();
 const match=/^([\p{Script=Han}]{2,8}?)(?:市)?([\p{Script=Han}]{2,8}?(?:区|县))([\p{Script=Han}]{2,10}路)万达(?:广场)?(?:店)?(?:[,，]\s*(?:\d{1,2}[:：.]\d{2})(?:场)?)?[。！!]?$/u.exec(text);
 return match?{city:match[1],district:match[2],road:match[3]}:null;
}
function explicitBranchAnswer(state,message,answer,imageAt,between){
 const ocr=state.recognition.ocr,rows=state.conversation_observation.messages,at=Date.parse(answer.sent_at);
 if(!yes(message.text)||state.manual_terms_boundary?.task_id===state.task_id||state.manual_reply_cutoff?.task_id===state.task_id||at-imageAt>300000)return null;
 const question=between.at(-1),text=String(question?.text||'');
 if(question?.direction!=='outbound'||question.sender!=='agent'||question.type!=='text'||question.order_id||at-Date.parse(question.sent_at)>120000
  ||(text.match(/[？?]/gu)||[]).length!==1||/还是|或者|或是|不是|不要|换|改成|付款|支付|下单|拍下|购买|改价|退款|发货|出票|\d+(?:\.\d+)?元/u.test(text))return null;
 const asked=/是([\p{Script=Han}]{2,50}万达(?:广场)?(?:店)?)吗[？?]/u.exec(text),location=asked&&branchLocation(asked[1]);
 if(!location||!norm(ocr.cinema).includes('万达')||!norm(ocr.cinema).includes(location.road))return null;
 const sources=rows.filter(row=>row.direction==='inbound'&&row.sender==='buyer'&&row.type==='text'&&!row.order_id
  &&Date.parse(row.sent_at)<=imageAt&&imageAt-Date.parse(row.sent_at)<=120000&&branchLocation(row.text));
 if(sources.length!==1)return null;
 const original=sources[0],declared=branchLocation(original.text);
 if(JSON.stringify(declared)!==JSON.stringify(location))return null;
 if(rows.some(row=>Date.parse(row.sent_at)>Date.parse(original.sent_at)&&Date.parse(row.sent_at)<at
  &&(row.sender==='human_or_other'||row.order_id||row.type==='image'&&row.message_id!==state.task_image.message_id)))return null;
 const neutral=value=>/^(?:(?:中间|靠中间)?[一二两三四五六七八1-8](?:个|张)(?:会员座|座位)?|(?:我)?(?:没有|没|不是)(?:w\+?|万达)?会员(?:不能选|选不了)?)(?:\[破涕为笑\])?[。！!？?]*$/iu.test(String(value||'').normalize('NFKC').trim());
 if(between.slice(0,-1).some(row=>row.direction!=='inbound'||row.sender!=='buyer'||row.type!=='text'||row.order_id||!neutral(row.text)))return null;
 return {mode:'explicit_branch',task_id:state.task_id,image_message_id:state.task_image.message_id,recognize_id:state.recognition.recognize_id,
  buyer_location_message_id:original.message_id,buyer_location_text:original.text,buyer_location_sent_at:original.sent_at,
  question_message_id:question.message_id,question_text:text,question_sent_at:question.sent_at,answer_message_id:answer.message_id,answer_text:answer.text,answer_sent_at:answer.sent_at,
  confirmed_city:location.city,confirmed_district:location.district,confirmed_road:location.road,confirmed_subject:location.road+'万达',ocr_cinema:ocr.cinema,transactions_authorized:false};
}
export function confirmedCinemaName(name,proof){
 if(proof?.mode==='explicit_branch')return !/(?:\.{2,}|…)/u.test(String(name||''))&&norm(name).startsWith('万达影城')&&norm(proof.confirmed_road).length>=3&&norm(name).includes(norm(proof.confirmed_road));
 if(proof?.mode==='road_choice')return norm(name)===norm('万达影城（'+proof.confirmed_branch+'）')&&norm(proof.ocr_cinema)===norm(city(proof.confirmed_district)+'万达广场店')&&norm(proof.confirmed_branch).startsWith(city(proof.confirmed_district));
 const full=norm(name),prefix=norm(proof?.ocr_cinema).replace(/(?:\.{2,}|…+).*$/u,'');
 return !!proof&&!/(?:\.{2,}|…)/u.test(full)&&prefix.length>=8&&full.startsWith(prefix)&&full.includes(norm(proof.confirmed_subject))&&city(proof.confirmed_city).length>=2;
}
export function buyerCinemaConfirmation(state,message,now=Date.now()){
 const h=state.conversation_observation,r=state.recognition,ocr=r?.ocr,image=state.task_image;
 const road=roadAnswer(message?.text);
 const districtLocation=/^(?:([\p{Script=Han}]{2,8})(?:省|自治区))?([\p{Script=Han}]{2,8})(?:市|县|区)[。！!]?$/u.exec(String(message?.text||'').trim());
 const localDistrict=districtLocation&&city(districtLocation[2])===city(ocr?.city)?districtLocation:null;
 const location=/^([\p{Script=Han}]{2,8})市([\p{Script=Han}]{2,8}(?:区|县|市))[。！!]?$/u.exec(String(message?.text||'').trim());
 if(state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||state.confirmation?.purchase_confirmed||state.confirmed_purchase
  ||(state.operations||[]).some(o=>!['failed','cancelled'].includes(o.status))
  ||[state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','released','not_started','not_submitted','resolved'].includes(p.status)))return null;
 if(message?.kind||message?.origin||message?.order_id||message?.image||message?.image_url||(!yes(message?.text)&&!location&&!road&&!localDistrict)
  ||h?.status!=='verified'||h.complete!==true||h.selection_coverage_complete!==true||h.task_id!==state.task_id
  ||image?.task_id!==state.task_id||!image.message_id||!r?.recognize_id||(!road&&!(ocr?.cinemaTruncated===true||ocr?.cinema_truncated===true||distinctCinemaCandidates(state)>1))
  ||(!city(ocr.city)&&!location)||!road&&!/(?:\.{2,}|…)/u.test(String(ocr.cinema||'')))return null;
 const age=now-Date.parse(h.captured_at);if(!Number.isFinite(age)||age< -2000||age>30000)return null;
 const rows=h.messages;
 if(!Array.isArray(rows)||!rows.length||rows.length>100)return null;
 const ids=new Set();
 for(const row of rows){const at=Date.parse(row?.sent_at);if(typeof row?.message_id!=='string'||!row.message_id.trim()||ids.has(row.message_id)||!Number.isFinite(at)||at<0||at>now+2000)return null;ids.add(row.message_id);}
 const images=rows.filter(m=>m.message_id===image.message_id&&m.direction==='inbound'&&m.sender==='buyer'&&m.type==='image');
 const answers=rows.filter(m=>m.message_id===message.id&&m.direction==='inbound'&&m.sender==='buyer'&&m.type==='text'&&m.text===message.text&&!m.order_id);
 if(images.length!==1||answers.length!==1)return null;
 const answer=answers[0],at=Date.parse(answer.sent_at),imageAt=Date.parse(images[0].sent_at);
 if(!Number.isFinite(at)||!Number.isFinite(imageAt)||at<=imageAt||at>now+2000||now-at>120000
  ||message.received_at!==undefined&&(!Number.isSafeInteger(message.received_at)||Math.abs(message.received_at-at)>5000))return null;
 if(rows.some(m=>m!==answer&&Date.parse(m.sent_at)>=at))return null;
 const between=rows.filter(m=>Date.parse(m.sent_at)>imageAt&&Date.parse(m.sent_at)<at);
 const branch=explicitBranchAnswer(state,message,answer,imageAt,between);if(branch)return branch;
 if(localDistrict){
  const visible=norm(ocr.cinema).replace(/(?:\.{2,}|…+).*$/u,'');
  if(visible.length<8||!visible.includes(city(ocr.city))||between.some(m=>m.order_id||m.type==='image'||m.sender==='human_or_other'||m.direction==='inbound'&&m.sender==='buyer'&&/换|不是|不要|取消|退款/u.test(m.text||'')))return null;
  return {mode:'explicit_district',confirmed_province:districtLocation[1]||'',task_id:state.task_id,image_message_id:image.message_id,recognize_id:r.recognize_id,answer_message_id:answer.message_id,answer_text:answer.text,answer_sent_at:answer.sent_at,confirmed_city:ocr.city,confirmed_district:ocr.city,confirmed_subject:visible,ocr_cinema:ocr.cinema,transactions_authorized:false};
 }
 if(road){
  const question=between.at(-1),text=String(question?.text||''),region=city(ocr.city);
  if(!question||question.direction!=='outbound'||question.sender!=='agent'||question.type!=='text'||question.order_id||at-Date.parse(question.sent_at)>120000||at-imageAt>300000)return null;
  const choice=/确认是([\p{Script=Han}]{2,12}路)那家[（(]([^（）()？?]{2,30})[）)]，?还是([^？?]{2,30})[？?]另外想看几张[？?]$/u.exec(text);
  if(!choice||!new RegExp('^'+road[1]+'[东西南北]?路$','u').test(choice[1])||!region||norm(ocr.cinema)!==norm(region+'万达广场店')||!norm(choice[2]).startsWith(region)||norm(choice[2])===norm(choice[3])||choice[3].includes(road[1]))return null;
  for(const row of between.slice(0,-1))if(!(row.direction==='inbound'&&row.sender==='buyer'&&row.type==='text'&&!row.order_id&&/^(?:你好|您好|请问中间的座位你们这可以买吗)[。！!？?]?$/u.test(row.text||'')))return null;
  const quantity=Number(road[2])||({一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8})[road[2]];
  if(state.request?.selected_seats?.length&&state.request.selected_seats.length!==quantity)return null;
  return {mode:'road_choice',task_id:state.task_id,image_message_id:image.message_id,recognize_id:r.recognize_id,question_message_id:question.message_id,question_text:text,question_sent_at:question.sent_at,answer_message_id:answer.message_id,answer_text:answer.text,answer_sent_at:answer.sent_at,confirmed_city:ocr.city,confirmed_district:ocr.city,confirmed_subject:region+'万达',confirmed_branch:choice[2],confirmed_road:choice[1],quantity,ocr_cinema:ocr.cinema,transactions_authorized:false};
 }
 // No intervening buyer choice/image/order or human reply can inherit this yes.
 if(!between.length||!location&&between.length!==1)return null;
 const question=between.at(-1),text=String(question.text||'');
 if(question.direction!=='outbound'||question.sender!=='agent'||question.type!=='text'||question.order_id||!question.message_id
  ||at-Date.parse(question.sent_at)>120000||(text.match(/[？?]/gu)||[]).length!==1
  ||!location&&/还是|或者|或是|不是|不要|换|改成|付款|支付|下单|拍下|购买|改价|退款|发货|出票|\d+(?:元|张|排|座)|明天|今天/u.test(text))return null;
 if(location){
  if(!/(?:这家|影院).{0,45}(?:是在哪个城市|在哪个城市)[？?]/u.test(text)||/还是|或者|换|改成|付款|支付|下单|购买/u.test(text))return null;
  const visible=norm(ocr.cinema).replace(/(?:\.{2,}|…+).*$/u,'');
  if(!visible.includes(city(location[2])))return null;
  const matchingQuestion=row=>[...String(row.text||'').matchAll(/[“「]([^”」]+)[”」]/gu)].every(m=>{const quoted=norm(m[1]).replace(/(?:\.{2,}|…+).*$/u,'');return quoted.length>=8&&(quoted.startsWith(visible)||visible.startsWith(quoted));});
  if(!matchingQuestion(question))return null;
  for(const row of between.slice(0,-1)){if(row.direction==='inbound'&&row.sender==='buyer'&&row.type==='text'&&/^[\d一二三四五六七八九十零两第排座号张人个和、，,。\s]+$/u.test(row.text||''))continue;if(row.direction==='outbound'&&row.sender==='agent'&&row.type==='text'&&matchingQuestion(row)&&(row.text.match(/[？?]/gu)||[]).length===1&&/(?:这家|影院).{0,45}(?:是在哪个城市|在哪个城市)[？?]/u.test(row.text)&&!/还是|或者|换|改成|付款|支付|下单|购买/u.test(row.text))continue;return null;}
  return {mode:'explicit_location',task_id:state.task_id,image_message_id:image.message_id,recognize_id:r.recognize_id,question_message_id:question.message_id,question_text:text,question_sent_at:question.sent_at,answer_message_id:answer.message_id,answer_text:answer.text,answer_sent_at:answer.sent_at,confirmed_city:location[1],confirmed_district:location[2],confirmed_subject:visible,ocr_cinema:ocr.cinema,transactions_authorized:false};
 }
 const match=/(?:请问)?是([^？?。！!]{2,60}?)这家(?:影院)?吗[？?]/u.exec(text);
 if(!match)return null;
 const subject=match[1].trim(),visible=norm(ocr.cinema),region=city(ocr.city);
 if(!norm(subject).startsWith(region)||norm(subject).length<=region.length+1&&!(norm(subject)===region&&visible.replace(/(?:\.{2,}|…+).*$/u,'').length>=8)||!visible.includes(norm(subject)))return null;
 return {task_id:state.task_id,image_message_id:image.message_id,recognize_id:r.recognize_id,question_message_id:question.message_id,question_text:text,question_sent_at:question.sent_at,
  answer_message_id:answer.message_id,answer_text:answer.text,answer_sent_at:answer.sent_at,confirmed_city:ocr.city,confirmed_subject:subject,ocr_cinema:ocr.cinema,transactions_authorized:false};
}
