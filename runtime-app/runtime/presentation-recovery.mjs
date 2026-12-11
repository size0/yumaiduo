import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
import {frozenOffer} from './ledger.mjs';
import {offerExpired} from './offer-validity.mjs';
import {afterSaleActive,newInquiryApproved} from './order-context.mjs';
import {offerImage} from './offer-image.mjs';
import {offerReply} from './delivery.mjs';
import {normalizeSeats} from '../ticketing.mjs';
import {createSeatMap} from '../public/seat-map.js';
import {MANUAL_BACKLOG_CUTOFF} from './purchase-paid-notice.mjs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const reject=code=>{throw Error(code);};
export function presentationSourceMatches(identity,message,latestBuyer){
 if(!latestBuyer||latestBuyer.text!==message.text)return false;
 if(latestBuyer.message_id===message.id)return true;
 if(!['pinduoduo','taobao'].includes(identity.platform)||!/^txt1_[a-f0-9]{64}$/.test(message.id||'')||typeof latestBuyer.message_id!=='string')return false;
 // Same canonical binding/hash used by the authenticated desktop text ingress.
 const binding={platform:identity.platform,shop_id:identity.shop_id,tenant_id:identity.tenant_id};
 const expected='txt1_'+createHash('sha256').update(JSON.stringify([binding,identity.buyer_id,latestBuyer.message_id])).digest('hex');
 return message.id===expected;
}
const scene=(s,o)=>hash({request:s.request,task:s.task_id,version:s.requirement_version,order_version:s.order_observation_version??0,show:s.verified_show,mapping:s.mapping,source:s.source,offer:frozenOffer(o),map_id:s.seat_map?.id,operations:s.operations,history:s.conversation_observation?.messages});
export const referencesProposal=reply=>typeof reply==='string'&&/(?:上面|上方|刚才|前面|已发|发过).{0,10}(?:方案图|参考图|[ABCＡＢＣ]\s*(?:方案|组)|方案\s*[ABCＡＢＣ]|[ABCＡＢＣ][、，,/／])|(?:方案图|参考图).{0,10}(?:上面|上方|已发|发过)/.test(reply);
function referencesCurrentPrice(offer,reply){
 if(typeof reply!=='string'||!/排|座|方案/u.test(reply))return false;
 return offer.options?.some(p=>Number.isSafeInteger(p.total_price_cents)&&new RegExp('(?:^|[^0-9])'+(p.total_price_cents/100).toFixed(2).replace('.','\\.')+'(?:[^0-9]|$)').test(reply)&&p.names?.every(n=>{const m=/^(\d+)排(\d+)座$/u.exec(n);return m&&reply.includes(m[1]+'排')&&new RegExp('(?:^|[^0-9])'+m[2]+'(?:[^0-9]|$)').test(reply);}));
}
export function automaticPresentationRecovery(identity,result,state,now=Date.now()){
 if(!['xianyu','taobao','pinduoduo'].includes(identity.platform)||result.offer||result.image||result.seat_reference||result.price_reference||result.retained_offer_id||state.source?.provider!=='wanda'||state.seat_map?.status!=='verified'||!state.seat_map.id)return null;
 const current=(state.offers||[]).filter(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version);
 if(current.some(o=>o.status==='delivered'))return null;
 const candidates=current.filter(o=>['draft','queued'].includes(o.status)&&o.provider==='wanda'&&o.map_id===state.seat_map.id&&!o.bound_order_id&&!offerExpired(o,now)&&String(o.showtime_id)===String(state.verified_show?.showtime_id)&&(referencesProposal(result.reply)||referencesCurrentPrice(o,result.reply)));
 const terms=o=>JSON.stringify(o.options?.map(p=>[p.label,p.total_price_cents,[...(p.names||[])].sort()]));
 return candidates.length&&new Set(candidates.map(terms)).size===1?candidates.at(-1):null;
}
export function presentationRecoveryIds(scope,offerId,eventId,requestId){const id='presentation-recovery:'+hash([scope,offerId,eventId,requestId]);return {id,event_id:scope+':'+id,keys:[id+':text',id+':image']};}

// A card retired with its unsent quote is not an unresolved platform write.
// Keep it in the recovery CAS snapshot, but never requeue or authorize the card.
function retiredUnattemptedCard(store,scope,command,commands,state,offer){
 if(command.type!=='goods_card'||command.status!=='cancelled'||command.receipt!==null)return false;
 const body=JSON.parse(command.body),option=offer.options?.find(o=>o.label===body.option);
 if(!body.identity||scopeKey(body.identity)!==scope||body.offer_id!==offer.offer_id||body.requirement_version!==state.requirement_version||
  typeof body.quote_id!=='string'||!body.quote_id||command.id!=='card-'+body.quote_id||body.payload?.quote_id!==body.quote_id||
  !option||!Number.isSafeInteger(option.total_price_cents)||(body.buyer_total_fen??body.total_fen)!==option.total_price_cents||
  body.order_id||body.source_command_id||body.notice_kind||body.delivery_kind)return false;
 const proofs=store.db.prepare("SELECT event FROM trace WHERE scope=? AND event_id=? AND json_extract(event,'$.type')='blocked_quote_part_retired' AND json_extract(event,'$.command_id')=?").all(scope,command.event_id,command.id);
 return proofs.some(row=>{
  const proof=JSON.parse(row.event),source=commands.find(c=>c.id===proof.source_command_id&&c.event_id===command.event_id&&c.type==='text'&&c.status==='failed');
  const receipt=source?.receipt&&JSON.parse(source.receipt);
  return proof.resent===false&&proof.source_status==='failed'&&proof.source_code==='AGENT_AUTHORIZATION_REJECTED'&&receipt?.status==='failed'&&receipt.code==='AGENT_AUTHORIZATION_REJECTED'&&!receipt.message_id&&!receipt.messageId&&!receipt.official_message_id;
 });
}

export function presentationProof(store,identity,eventId,offerId,{now=Date.now(),allowCurrentRunning=false}={}){
 const scope=scopeKey(identity),session=store.session(scope),s=session?.state;
 const orderBound=!!(s&&(s.bound_order||s.order_context||s.confirmation||s.after_sale_context||afterSaleActive(s)||Object.values(s.operations||{}).some(o=>['pending','running','unknown'].includes(o.status))));
 const independentInquiry=!!(s&&newInquiryApproved(s));
 if(session?.human||!s||(orderBound&&!independentInquiry))reject('PRESENTATION_FINANCIAL_OR_HUMAN_CONTEXT');
 const source=store.db.prepare('SELECT * FROM events WHERE id=? AND scope=?').get(eventId,scope),latest=store.db.prepare('SELECT id FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
 if(!source||latest?.id!==eventId||!['completed',...(allowCurrentRunning?['running']:[])].includes(source.status))reject('PRESENTATION_NEWER_MESSAGE');
 if(source.created<=MANUAL_BACKLOG_CUTOFF&&now>MANUAL_BACKLOG_CUTOFF)reject('PRESENTATION_MANUALLY_HANDLED_BACKLOG');
 const message=JSON.parse(source.body).message;
 if(message.kind||message.order_id||message.image_url||message.image||/取消|不要|不用|算了|退款|换/.test(message.text||''))reject('PRESENTATION_MESSAGE_CHANGED');
 const history=s.conversation_observation,latestBuyer=history?.messages?.filter(m=>m.direction==='inbound'&&m.sender==='buyer').at(-1),captured=Date.parse(history?.captured_at);
 const partial=history?.source===({pinduoduo:'pdd_official_partial',taobao:'taobao_official_partial'})[identity.platform]&&['pinduoduo','taobao'].includes(identity.platform)&&history.complete===false&&now-Date.parse(latestBuyer?.sent_at)<180000;
 if(history?.status!=='verified'||history.task_id!==s.task_id||!partial&&(history.complete!==true||history.selection_coverage_complete!==true)||!Number.isFinite(captured)||captured>now+2000||now-captured>=30000||!presentationSourceMatches(identity,message,latestBuyer))reject('PRESENTATION_HISTORY_UNVERIFIED');
 const offer=s.offers?.find(o=>o.offer_id===offerId);
 if(!offer||!['draft','queued'].includes(offer.status)||offer.provider!=='wanda'||s.source?.provider!=='wanda'||offer.task_id!==s.task_id||offer.requirement_version!==s.requirement_version||offer.bound_order_id||offerExpired(offer,now)||offer.map_id!==s.seat_map?.id||s.seat_map.status!=='verified'||String(offer.showtime_id)!==String(s.verified_show?.showtime_id)||String(s.mapping?.wanda_cinema_id)!==String(s.verified_show?.cinema_id)||!Number.isFinite(s.verified_show.start_time_ms)||s.verified_show.start_time_ms<=now||!offer.options?.length||offer.options.some(o=>!Number.isSafeInteger(o.total_price_cents)||o.total_price_cents<=0))reject('PRESENTATION_OFFER_CHANGED');
 if(s.conversation_observation?.status==='verified'&&s.conversation_observation.task_id===s.task_id&&s.conversation_observation.messages?.some(m=>m.direction==='outbound'&&m.sender==='human_or_other'&&Date.parse(m.sent_at)>=Date.parse(offer.created_at)))reject('PRESENTATION_MANUAL_REPLY');
 const commands=store.db.prepare("SELECT id,event_id,type,body,status,receipt,created FROM commands WHERE scope=? AND json_extract(body,'$.offer_id')=? ORDER BY id").all(scope,offerId);
 const images=commands.filter(c=>c.type==='image');
 if(!images.length||commands.some(c=>!['text','image'].includes(c.type)&&!retiredUnattemptedCard(store,scope,c,commands,s,offer)||['running','unknown'].includes(c.status)))reject('PRESENTATION_SEND_UNRESOLVED');
 for(const c of commands){
  if(c.type==='goods_card')continue;
  const b=JSON.parse(c.body),r=c.receipt?JSON.parse(c.receipt):null;
  if(b.presentation_policy!=='quote-preview-20261204-r1'||b.notice_kind||b.delivery_kind||b.order_id||b.source_command_id||b.task_id!==s.task_id||b.requirement_version!==s.requirement_version)reject('PRESENTATION_COMMAND_CONTEXT');
  if(c.type==='image'&&(r||!['pending','cancelled'].includes(c.status)))reject('PRESENTATION_IMAGE_ALREADY_ATTEMPTED');
  if(c.type==='text'&&c.status!=='succeeded'&&(c.status!=='failed'||r?.code!=='AGENT_AUTHORIZATION_REJECTED'||r.status!=='failed'))reject('PRESENTATION_TEXT_RESULT_UNVERIFIED');
  if(c.type==='image'&&c.status==='pending'&&!commands.some(p=>p.event_id===c.event_id&&p.type==='text'&&p.status==='failed'&&JSON.parse(p.receipt||'{}').code==='AGENT_AUTHORIZATION_REJECTED'))reject('PRESENTATION_IMAGE_NOT_BLOCKED');
 }
 return {scope,event_id:eventId,offer_id:offerId,scene_hash:scene(s,offer),commands_hash:hash(commands),image_ids:images.map(c=>c.id),state:s,offer,message};
}

export async function recoverPresentation({store,identity,eventId,offerId,readInventory,now=Date.now,allowCurrentRunning=false}){
 const before=presentationProof(store,identity,eventId,offerId,{now:now(),allowCurrentRunning});
 const value=await readInventory(before.state.verified_show.showtime_id);
 const captured=Date.parse(value?.evidence?.captured_at),at=now();
 if(value?.evidence?.path!=='/api/showtime/seats'||value.evidence.http_status!==200||value.evidence.stale!==false||!Number.isFinite(captured)||captured>at+2000||at-captured>=30000)reject('PRESENTATION_INVENTORY_UNVERIFIED');
 const areas=normalizeSeats(value.data),all=areas.flatMap(a=>a.seats.map(s=>({...s,area_code:a.area_code,area_name:a.area_name,official_price_cents:a.official_price_cents,member_price_cents:a.member_price_cents})));
 const inventory={status:'verified',showtime:before.state.verified_show,all_seats:all,member_seats:all.filter(s=>s.wplus_only),available_member_seats:all.filter(s=>s.wplus_only&&s.status===1),evidence:[value.evidence],provider:'wanda'};
 const map=createSeatMap(inventory,before.state.request,before.state.mapping,before.offer.map_id),image=offerImage(before.offer,map,at);
 if(!image)reject('PRESENTATION_SEATS_CHANGED');
 const current=presentationProof(store,identity,eventId,offerId,{now:now(),allowCurrentRunning});
 if(current.scene_hash!==before.scene_hash||current.commands_hash!==before.commands_hash)reject('PRESENTATION_CONTEXT_CHANGED');
 const state=structuredClone(current.state);state.seat_result=inventory;state.seat_map=map;
 return {state,offer:state.offers.find(o=>o.offer_id===offerId),image,reply:offerReply(current.offer),proof:{scope:current.scope,event_id:eventId,offer_id:offerId,scene_hash:current.scene_hash,commands_hash:current.commands_hash,inventory_expires_at:map.expires_at},presentation_only:true};
}

export function validatePresentationRecovery(store,identity,recovery,{now=Date.now(),allowCurrentRunning=false}={}){
 const p=recovery.proof,current=presentationProof(store,identity,p.event_id,p.offer_id,{now,allowCurrentRunning});
 if(current.scene_hash!==p.scene_hash||current.commands_hash!==p.commands_hash||Date.parse(p.inventory_expires_at)<=now)reject('PRESENTATION_CONTEXT_CHANGED');
 return current;
}

export function queueRecoveredPresentation(store,identity,recovery,png,requestId,{now=Date.now(),allowCurrentRunning=false}={}){
 if(typeof png!=='string'||!png||typeof requestId!=='string'||!/^[-a-zA-Z0-9_:]{1,180}$/.test(requestId))reject('PRESENTATION_PAYLOAD_INVALID');
 const p=recovery.proof,{id,event_id:eventId,keys}=presentationRecoveryIds(p.scope,p.offer_id,p.event_id,requestId),existing=store.db.prepare('SELECT id,status FROM commands WHERE id IN (?,?)').all(...keys);
 if(existing.length){if(existing.length!==2)reject('PRESENTATION_PARTIAL_QUEUE');return {accepted:true,duplicate:true,commands:existing};}
 store.db.exec('BEGIN IMMEDIATE');try{
  const current=validatePresentationRecovery(store,identity,recovery,{now,allowCurrentRunning});
  const message={id,kind:'presentation_recovery',origin:'operator_presentation_recovery',source_message_id:current.message.id,...(current.message.reply_consumer_id?{reply_consumer_id:current.message.reply_consumer_id}:{})};
  if(['pinduoduo','taobao'].includes(identity.platform)&&!message.reply_consumer_id)reject('PRESENTATION_CONSUMER_REQUIRED');
  const body=JSON.stringify({identity,message}),digest=createHash('sha256').update(body).digest('hex');
  store.db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,NULL)').run(eventId,p.scope,body,digest,'completed',now);
  for(const imageId of current.image_ids)store.db.prepare("UPDATE commands SET status='cancelled' WHERE id=? AND status='pending' AND receipt IS NULL").run(imageId);
  store.save(p.scope,recovery.state);
  const common={identity,order_observation_version:recovery.state.order_observation_version??0,task_id:recovery.state.task_id,offer_id:p.offer_id,not_before:now,presentation_policy:'quote-preview-20261204-r1',presentation_only:true,presentation_inventory_expires_at:p.inventory_expires_at,presentation_source_event_id:p.event_id,requirement_version:recovery.state.requirement_version,delivery_parts:2};
  store.enqueue(p.scope,eventId,'text',{...common,text:recovery.reply,reply_kind:'seat_offer'},keys[0]);
  store.enqueue(p.scope,eventId,'image',{...common,png},keys[1]);
  store.trace(p.scope,eventId,{type:'undelivered_presentation_recovered',offer_id:p.offer_id,source_event_id:p.event_id,commands_hash:p.commands_hash,transactions_authorized:false});
  store.db.exec('COMMIT');return {accepted:true,commands:keys.map(id=>({id,status:'pending'})),offer_id:p.offer_id,transactions_authorized:false};
 }catch(e){store.db.exec('ROLLBACK');throw e;}
}
