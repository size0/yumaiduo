// The Agent owns presales interpretation. This module never authorizes a trade.
import {afterSaleActive,currentBoundOrder,newInquiryApproved} from './order-context.mjs';
import {humanTermsBoundary} from './human-terms-boundary.mjs';
export function enableAgentInquiry(state,identity){
 if(['xianyu','taobao','pinduoduo'].includes(identity?.platform)&&['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>typeof identity[k]==='string'&&identity[k]))state.inquiry_decision_policy={mode:'agent_semantic_v1',identity:structuredClone(identity)};
}
export function agentInquiry(state){
 const policy=state?.inquiry_decision_policy;if(policy?.mode!=='agent_semantic_v1'||state.human||state.manual_terms_boundary?.task_id===state.task_id||state.manual_reply_cutoff?.task_id===state.task_id||humanTermsBoundary(state,policy.identity))return false;
 if(state.cinema_identity_issue?.task_id===state.task_id&&state.cinema_identity_issue.status==='order_review'||state.buyer_city_correction?.task_id===state.task_id&&state.buyer_city_correction.status==='order_review'||state.ticket_delivery_observation?.task_id===state.task_id&&state.ticket_delivery_observation.status==='verified')return false;
 // An unbound selection is still a revisable inquiry, not an executed order.
 // Bound confirmations remain protected even when their order is not hydrated.
 if(afterSaleActive(state)||currentBoundOrder(state)||state.confirmation?.bound_order_id||state.confirmed_purchase?.bound_order_id)return false;
 const separate=newInquiryApproved(state)&&state.inquiry_context.awaiting_order===true;
 if(!separate&&(state.order_context||state.order_lookup||state.order_notice||state.after_sale_context))return false;
 if((state.operations||[]).some(o=>!['failed','cancelled'].includes(o.status)&&!(separate&&o.status==='succeeded'&&o.order_id===state.inquiry_context.previous_order_id)))return false;
 return ![state.price_probe,...(state.probe_history||[])].some(p=>p&&!['failed','cancelled','resolved','released','not_started','not_submitted'].includes(p.status));
}
// A selected real directory row is retained across confirmation. This attests
// the Agent's identity choice, never payment, inventory, or trade permission.
const decisionKey=state=>JSON.stringify(['city_name','cinema_name','movie','date','time','hall'].map(k=>state.request?.[k]));
export function rememberAgentCinemaDecision(state,actual,candidate,reason){
 if(!agentInquiry(state))return;
 state.agent_cinema_decision={task_id:state.task_id,request_key:decisionKey(state),cinema_id:String(candidate.cinema_id),showtime_id:String(actual.showtime_id),recognize_id:state.recognition?.recognize_id||null,image_message_id:state.task_image?.message_id||null,source_cinema_id:state.wanda_identity?.source_cinema_id||state.recognition?.cinema?.id||null,source_city_id:state.wanda_identity?.source_city_id||state.recognition?.cinema?.source_city_id||null,reason:structuredClone(reason||''),at:Date.now(),transactions_authorized:false};
}
export function agentCinemaDecision(state){
 const d=state?.agent_cinema_decision;
 return !!d&&d.task_id===state.task_id&&d.image_message_id===(state.task_image?.message_id||null)&&d.recognize_id===(state.recognition?.recognize_id||null)&&d.request_key===decisionKey(state)&&d.cinema_id===String(state.mapping?.wanda_cinema_id)&&d.cinema_id===String(state.verified_show?.cinema_id)&&d.showtime_id===String(state.verified_show?.showtime_id);
}
export function agentOfferDecision(state,offer){
 const d=state.agent_cinema_decision;
 return agentCinemaDecision(state)&&offer?.provider==='wanda'&&String(offer.showtime_id||offer.show?.showtime_id)===d.showtime_id&&String(offer.show?.cinema_id)===d.cinema_id&&offer.task_id===state.task_id&&offer.requirement_version===state.requirement_version;
}
export function agentCinemaEvidenceMatches(state,c){
 if(!agentCinemaDecision(state))return false;
 const d=state.agent_cinema_decision,id=String(c?.id||c?.cinema_id||'');
 return id===d.cinema_id||state.recognition?.recognize_id===d.recognize_id&&id===String(d.source_cinema_id)&&String(c?.source_city_id)===String(d.source_city_id);
}
export function inquiryAdvisories(state){
 if(!agentInquiry(state))return [];
 const r=state.recognition,q=state.request||{},a=[];
 if(r?.cinema?.id)a.push({kind:'recognition_cinema',source_cinema_id:r.cinema.id,source_city_id:r.cinema.source_city_id,matched_city:r.cinema.city,matched_cinema:r.cinema.name,ocr_city:r.ocr?.city,ocr_cinema:r.ocr?.cinema,truncated:r.ocr?.cinemaTruncated===true||r.ocr?.cinema_truncated===true,program_blocking:false});
 if(state.verified_show)a.push({kind:'selected_directory_show',buyer_request:{movie:q.movie,date:q.date,time:q.time,hall:q.hall},actual:state.verified_show,program_blocking:false});
 return a;
}
const fields=['city_name','cinema_name','movie','date','time','hall','quantity','selected_seats','seat_preference','requested_row','anchor_seat','relative_direction','relative_steps','position_note'];
export function rememberInquiryContext(state,message){
 if(!message.image||!agentInquiry(state)||!state.task_image||!fields.some(k=>state.request?.[k]!=null&&state.request[k]!==''&&(!Array.isArray(state.request[k])||state.request[k].length)))return;
 const item={context_id:crypto.randomUUID(),source_task_id:state.task_id,image:structuredClone(state.task_image),request:structuredClone(state.request),recognition:state.recognition?structuredClone(state.recognition):null,provenance:structuredClone(state.provenance||{}),at:Date.now(),transactions_authorized:false};
 state.inquiry_context_candidates=[...(state.inquiry_context_candidates||[]),item].slice(-4);
}
export function inquiryContextView(state){
 if(!agentInquiry(state))return null;
 return {mode:'agent_semantic_v1',advisories:inquiryAdvisories(state),prior_contexts:(state.inquiry_context_candidates||[]).map(c=>({context_id:c.context_id,source_task_id:c.source_task_id,image_message_id:c.image?.message_id,request:c.request,recognition:c.recognition,at:c.at,transactions_authorized:false})),transactions_authorized:false};
}
export function mergeInquiryContext(state,args,patch){
 if(!agentInquiry(state))throw Error('INQUIRY_EXECUTION_CONTEXT_PROTECTED');
 const c=state.inquiry_context_candidates?.find(c=>c.context_id===args.context_id);
 if(!c||!Array.isArray(args.fields)||args.fields.length>fields.length||!args.fields.length||args.fields.some(k=>!fields.includes(k))||typeof args.reason!=='string'||!args.reason.trim()||args.reason.length>1000)throw Error('INQUIRY_CONTEXT_REFERENCE_INVALID');
 const selected=Object.fromEntries(args.fields.filter(k=>Object.hasOwn(c.request,k)).map(k=>[k,structuredClone(c.request[k])]));
 patch(state,selected);
 if(args.use_source_image===true&&c.image?.message_id){
  const changed=state.task_image?.message_id!==c.image.message_id||state.recognition?.recognize_id!==c.recognition?.recognize_id;
  if(changed){state.requirement_version++;for(const k of ['source','mapping','wanda_identity','wanda_candidate','verified_show','match_result','seat_result','seat_map','quote','confirmation','position_resolution','seat_reference','price_reference','show_selection','agent_cinema_decision'])state[k]=null;state.show_candidates=[];}
  state.task_image={...structuredClone(c.image),task_id:state.task_id};
  // Keep old recognition as evidence, not as a carried order or authorization.
  state.recognition=c.recognition?structuredClone(c.recognition):null;state.recognition_superseded=false;
 }
 state.inquiry_context_decisions=[...(state.inquiry_context_decisions||[]),{context_id:c.context_id,task_id:state.task_id,fields:[...args.fields],reason:args.reason,use_source_image:args.use_source_image===true,at:Date.now(),transactions_authorized:false}].slice(-8);
 return {status:'success',summary:'按Agent判断合并原询价字段；旧订单、报价金额和购买确认均未继承',request:state.request,transactions_authorized:false};
}
export const AGENT_INQUIRY_POLICY=`售前解释由你负责：城市/区县、影院简称或截断、影厅别名、日期时间表述、补充图片、另购和选座意图，结合原始识别、实际目录及真实双方聊天自行判断。inquiry_semantics.advisories只列原始事实和差异，不是程序否决。不能把鄞州等区县与宁波等地级市直接当冲突，也不因影院标题截断重复盘问。优先使用已完整匹配的识别信息，通过map_wanda_cinema读实际映射，select_wanda_show选择真实目录ID后查价。多候选或信息确实矛盾时先查现有目录，仍不能确定才问唯一缺项。不要猜ID/价格/座位；选择的方案必须向买家显示实际影院影片场次座位和金额。买家说“七排14”是具体7排14座，update_request须保存完整selected_seats，不能只存第7排并默认推荐13座。新图可能只补充影院/城市或纠正少数字段：先读inquiry_semantics.prior_contexts，判断为补充时用merge_inquiry_context选择需要保留的原字段和原选座图；真正换场则保留新需求，不继承旧确认。可在update_request中附recognition_reference=current recognition.recognize_id，表示你已判断继续使用这份真实识别作只读查询依据；该选择不授权购买。先报价和发图，不先问要不要核价。若需独立另购用start_new_inquiry，它只创建询价，不复用原单款项或确认。人工、退款、付款、UNKNOWN、重复下单/出票/发货保护仍由执行层负责，不能用语义判断绕过。`;
