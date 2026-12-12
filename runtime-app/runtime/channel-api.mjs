import {onQuoteCard} from './pdd-on-quote-card.mjs';
import {lateDispatchReceiptEvidence,lateReceiptObservedAfterClaim} from './late-dispatch-receipt.mjs';
import {createDurableClaims} from './durable-claims.mjs';
import {partialConversation} from './conversation-observation.mjs';
import {createHash} from 'node:crypto';
import {observeChannelOrderNotice} from './channel-order-notice.mjs';
import {validatePurchaseContext} from './inbound-product.mjs';
import {channelRoutes,channelIdentityAllowed} from './channel-identity.mjs';
import {scopeKey} from './store.mjs';
import {applyGuardRefusal,enterEventStatus,sweepCommandLifetimes} from './event-recovery.mjs';
import {wireExpiresAt} from './command-lifetime.mjs';
import {offerExpired} from './offer-validity.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
function bindingRoutes(binding,env,{receivingReceipt=false}={}){
  if(!binding||binding.policy!=='QUOTE_ONLY'||!receivingReceipt&&(binding.enabled!==true||binding.send_text_enabled!==true))throw Error('CHANNEL_BINDING_DISABLED');
  return channelRoutes(env).filter(r=>['platform','tenant_id','shop_id'].every(k=>r[k]===binding[k]));
}
function pngPayload(base64){
  if(typeof base64!=='string'||base64.length>7*1024*1024)throw Error('CHANNEL_IMAGE_INVALID');
  const raw=Buffer.from(base64,'base64');
  if(raw.length<33||raw.length>5*1024*1024||raw.toString('base64')!==base64||raw.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||raw.subarray(12,16).toString()!=='IHDR')throw Error('CHANNEL_IMAGE_INVALID');
  const width=raw.readUInt32BE(16),height=raw.readUInt32BE(20);
  if(!width||!height||width>20000||height>20000||width*height>40000000)throw Error('CHANNEL_IMAGE_INVALID');
  return {content_base64:base64,sha256:digest(raw),mime:'image/png',width,height};
}
// The platform answers "allowed:false" without a code for many business guards.
// Give those refusals the semantic name guard-recovery understands, derived only
// from facts the runtime already holds (never from reply text), so a stale
// task/quote rebuilds instead of being blindly retried or thrown away.
function refusalCode(store,command,eventId,identity){
  const scope=scopeKey(identity),state=store.session(scope)?.state;
  if(state&&typeof command.task_id==='string'&&command.task_id&&state.task_id!==command.task_id)return 'STALE_DATA';
  if(state&&Number.isSafeInteger(command.requirement_version)&&Number.isSafeInteger(state.requirement_version)&&command.requirement_version!==state.requirement_version)return 'STALE_DATA';
  if(command.offer_id){
    const offer=(state?.offers||[]).find(o=>o.offer_id===command.offer_id);
    if(!offer||['cancelled','duplicate'].includes(offer.status)||offerExpired(offer))return 'QUOTE_SHOW_CHANGED';
  }
  if(command.seat_reference?.expires_at&&Date.parse(command.seat_reference.expires_at)<=Date.now())return 'REFRESH_SEATS';
  if(eventId&&store.db.prepare("SELECT 1 FROM events WHERE scope=? AND rowid>(SELECT rowid FROM events WHERE id=?) AND status IN ('pending','running') LIMIT 1").get(scope,eventId))return 'NEWER_BUYER_MESSAGE';
  return 'AUTHORIZATION_GUARD_REJECTED';
}
// A durable claim that is being recovered may already have handed an envelope to
// the platform, so an earlier dispatch may exist even when this refusal arrives
// before a new send. That is the only case where a transaction is "attempted"
// on this path; a plain claim refusal has not sent anything yet.
function dispatchAttempted(store,commandId,request){
  if(!request?.claim_id)return false;
  const row=store.db.prepare('SELECT state FROM channel_claim_journal WHERE command_id=? ORDER BY created DESC LIMIT 1').get(commandId);
  return !!row&&['ready','review'].includes(row.state);
}
// A manual success can leave the platform message ID absent. A confirmation
// from the original desktop dispatch can be acknowledged without replacing it.
function confirmsManuallyClosedPddText(store,row,command,prior,value){
  if(command.identity.platform!=='pinduoduo'||command.identity.shop_id!=='383244981'||
    row.type!=='text'||command.order_id||command.notice_kind||row.status!=='succeeded'||
    prior.status!=='succeeded'||prior.manual_reconciliation!==true||prior.message_id||
    value.status!=='succeeded')return false;
  const lease=store.db.prepare("SELECT claimed,expires FROM command_dispatch_leases WHERE kind='core' AND id=? AND scope=? AND event_id=?")
    .get(row.id,row.scope,row.event_id);
  const observed=Date.parse(value.observed_at);
  return !!lease&&observed>=lease.claimed&&observed<=lease.expires&&observed<=Date.parse(prior.observed_at);
}
// A restart loses the in-flight status but preserves the original claim.
// Only take a receipt for the same prepared ordinary text dispatch, without
// authorizing or dispatching a message again.
function confirmedPddTextAfterRestart(store,row,command,binding,value,startedAt){
  const identity=command.identity;
  if(row.type!=='text'||identity.platform!=='pinduoduo'||identity.shop_id!=='383244981'||
     command.order_id||command.offer_id||command.notice_kind||command.seat_reference||
     value.status!=='succeeded'||!/^\d{1,24}$/u.test(value.message_id)||!value.evidence_ref.startsWith('local-')||!binding.binding_id)return false;
  const at=Date.parse(value.observed_at);
  const lease=store.db.prepare("SELECT claimed,expires FROM command_dispatch_leases WHERE kind='core' AND id=? AND scope=? AND event_id=?")
    .get(row.id,row.scope,row.event_id);
  if(!lease||at<lease.claimed||at>lease.expires||at>=startedAt)return false;
  const source=store.db.prepare('SELECT body FROM events WHERE scope=? AND id=?').get(row.scope,row.event_id);
  if(!source)return false;
  const event=JSON.parse(source.body),consumer=event.message?.reply_consumer_id;
  if(!consumer||scopeKey(event.identity)!==row.scope||scopeKey(identity)!==row.scope)return false;
  const owner=JSON.stringify([binding.platform,binding.tenant_id,binding.shop_id,binding.binding_id,consumer]);
  const claim=store.db.prepare('SELECT * FROM channel_claim_journal WHERE command_id=? AND scope=? AND event_id=? AND owner=?')
    .get(row.id,row.scope,row.event_id,owner);
  if(!claim||claim.body_hash!==digest(row.body)||!claim.wire_hash||claim.created>at||claim.expires<at)return false;
  const ready=claim.state==='ready'&&claim.wire&&digest(claim.wire)===claim.wire_hash;
  const expired=claim.state==='review'&&claim.error==='DURABLE_CLAIM_EXPIRED';
  if(!ready&&!expired)return false;
  const ownership=JSON.parse(claim.ownership);
  return ownership.buyer_id===identity.buyer_id&&ownership.source_event_id===event.message.id&&
    !!store.db.prepare(`SELECT 1 FROM trace WHERE scope=? AND event_id=? AND at BETWEEN ? AND ?
        AND json_extract(event,'$.type')='durable_claim_prepared' AND json_extract(event,'$.command_id')=? LIMIT 1`)
      .get(row.scope,row.event_id,claim.created,at,row.id);
}

export function createChannelApi({store,env,authorize,receipt,orders,taobao,manualOrders,pddObservation,observeOfficialPayment,onUnknownOutcome}){
  const startedAt=Date.now(),durable=createDurableClaims({store});
  function groupedOfferPair(command,eventId){
    const state=store.session(scopeKey(command.identity))?.state;
    const offer=state?.offers?.find(o=>o.offer_id===command.offer_id);
    if(command.presentation_policy!=='quote-preview-20261204-r1'||command.notice_kind||command.order_id||command.seat_reference||
      command.delivery_parts!==2||command.task_id!==state?.task_id||command.requirement_version!==state?.requirement_version||
      !offer||offer.task_id!==state.task_id||offer.requirement_version!==state.requirement_version||!Array.isArray(offer.options)||offer.options.length<2||
      !['queued','delivered'].includes(offer.status)||Date.parse(offer.expires_at)<=Date.now()||!Number.isFinite(Date.parse(offer.expires_at)))return null;
    const rows=store.db.prepare('SELECT id,type,status,body,receipt FROM commands WHERE event_id=? AND scope=? ORDER BY rowid').all(eventId,scopeKey(command.identity));
    if(rows.length!==2||rows[0].type!=='image'||rows[1].type!=='text'||!rows.some(r=>r.id===command.id))return null;
    if(rows.some(r=>{const b=JSON.parse(r.body);return b.offer_id!==offer.offer_id||b.task_id!==state.task_id||b.requirement_version!==state.requirement_version||b.delivery_parts!==2||b.presentation_policy!==command.presentation_policy||b.notice_kind||b.order_id||b.seat_reference;}))return null;
    if(command.type==='image')return rows[0].id===command.id&&rows[0].status==='running'&&rows[1].status==='pending'?rows:null;
    const ack=JSON.parse(rows[0].receipt||'{}');
    return command.type==='text'&&rows[1].id===command.id&&rows[0].status==='succeeded'&&ack.status==='succeeded'&&typeof ack.message_id==='string'&&ack.message_id?rows:null;
  }
  async function handle(path,body,{preclaimed}={}){
    const routes=bindingRoutes(body.binding,env,{receivingReceipt:['/internal/agent/channel-receipt','/internal/agent/taobao-trade-receipt'].includes(path)});
    const owns=i=>channelIdentityAllowed(i,env)&&routes.some(r=>['platform','tenant_id','shop_id'].every(k=>i[k]===r[k])&&(r.buyer_id==='*'||i.buyer_id===r.buyer_id))&&(path==='/internal/agent/channel-receipt'||body.binding.allowed_buyer_ids.includes('*')||body.binding.allowed_buyer_ids.includes(i.buyer_id));
    if(path==='/internal/agent/channel-order-observation'){
      const o=body.observation,b=body.binding,i={platform:b.platform,tenant_id:b.tenant_id,shop_id:b.shop_id,buyer_id:o?.buyer_id,chat_id:'buyer:'+o?.buyer_id};
      if(b.platform!=='pinduoduo'||!owns(i)||typeof o.reply_consumer_id!=='string'||!o.reply_consumer_id||o.reply_consumer_id.length>200||['platform','tenant_id','shop_id','binding_id'].some(k=>o[k]!==b[k]))throw Error('MANUAL_ORDER_BINDING_INVALID');
      const result=manualOrders.observe(pddObservation(i,o.order,o.observed_at));
      observeOfficialPayment?.(i,{raw:o.order,observed_at:o.observed_at});
      return {ok:true,...result};
    }
    if(path.startsWith('/internal/agent/taobao-')){
      if(!taobao||body.binding.platform!=='taobao'||!routes.length)throw Error('TAOBAO_CONTRACT_NOT_AVAILABLE');
      const routeBuyers=routes.map(r=>r.buyer_id),supplied=body.binding.allowed_buyer_ids;
      if(!Array.isArray(supplied))throw Error('TAOBAO_BINDING_BUYERS_INVALID');
      const binding={...body.binding,allowed_buyer_ids:routeBuyers.includes('*')?supplied:supplied.includes('*')?routeBuyers:supplied.filter(x=>routeBuyers.includes(x))};
      if(path==='/internal/agent/taobao-order-observation')return taobao.observe(binding,body.observation);
      if(path==='/internal/agent/taobao-refresh-needed')return taobao.refreshNeeded(binding,body.native_scope);
      if(path==='/internal/agent/taobao-order-refresh')return taobao.refresh(binding,body.observation);
      if(path==='/internal/agent/taobao-trade-claim')return taobao.claim(binding);
      if(path==='/internal/agent/taobao-trade-verify')return taobao.authorize(body.command_id,binding,body.top_precheck);
      if(path==='/internal/agent/taobao-trade-receipt')return taobao.receipt(binding,body.receipt);
      throw Error('NOT_FOUND');
    }
    if(path==='/internal/agent/channel-order-notice'){
      if(!owns(body.identity))throw Error('CHANNEL_ORDER_SCOPE_INVALID');
      return observeChannelOrderNotice(store,body.identity,body.notice);
    }
    if(path==='/internal/agent/channel-order'){
      const observation=body.observation;
      const identity={...Object.fromEntries(['platform','tenant_id','shop_id'].map(k=>[k,body.binding[k]])),buyer_id:observation?.buyer_id,chat_id:'buyer:'+observation?.buyer_id};
      if(!owns(identity)||!orders||typeof body.preview!=='boolean')throw Error('CHANNEL_ORDER_SCOPE_INVALID');
      return orders.handle({binding:body.binding,observation,preview:body.preview});
    }
    if(path==='/internal/agent/channel-events'){
      if(!owns(body.identity)||typeof body.message?.id!=='string'||!body.message.id||body.message.id.length>200||typeof body.message.text!=='string'||body.message.text.length>20000||body.message.kind)throw Error('CHANNEL_EVENT_INVALID');
      // URLs/media are validated by the authenticated legacy channel contract.
      if(body.message.reply_consumer_id!==undefined&&(typeof body.message.reply_consumer_id!=='string'||!body.message.reply_consumer_id||body.message.reply_consumer_id.length>200))throw Error('CHANNEL_CONSUMER_INVALID');
      const conversation=partialConversation(body.message.conversation,body.identity);
      return store.accept(body.identity,{id:body.message.id,text:body.message.text,...(conversation?{conversation}:{}),...(body.message.purchase_context?{purchase_context:validatePurchaseContext(body.message.purchase_context)}:{}),...(body.message.image_url?{image_url:body.message.image_url}:{}),...(body.message.reply_consumer_id?{reply_consumer_id:body.message.reply_consumer_id}:{})});
    }
    if(path==='/internal/agent/channel-verify'){
      if(body.binding.platform!=='pinduoduo'||typeof body.command_id!=='string'||!body.command_id.startsWith('agent_')||body.command_id.length<=6||body.command_id.length>200||/[\s\x00-\x1f\x7f]/.test(body.command_id)||typeof body.reply_consumer_id!=='string'||!body.reply_consumer_id||body.reply_consumer_id.length>200||/[\s\x00-\x1f\x7f]/.test(body.reply_consumer_id))throw Error('CHANNEL_SHIP_VERIFY_INVALID');
      const row=store.db.prepare("SELECT c.body,c.type,c.status,e.body event_body FROM commands c JOIN events e ON e.id=c.event_id WHERE c.id=?").get(body.command_id.slice(6));
      const allowed=!!row&&row.type==='ship'&&row.status==='running'&&owns(JSON.parse(row.body).identity)&&JSON.parse(row.event_body).message.reply_consumer_id===body.reply_consumer_id&&(await authorize(body.command_id.slice(6))).allowed===true;
      return {ok:true,command_id:body.command_id,allowed};
    }
    if(path==='/internal/agent/channel-claim'){
      // Absolute command lifetime is enforced here as well as in store.claim: an
      // over-age command is retired (rebuild or manual review) before a fresh
      // claim could give it another new expires_at window.
      sweepCommandLifetimes({store});
      const scopes=store.db.prepare('SELECT scope,identity FROM sessions').all().filter(r=>owns(JSON.parse(r.identity))).map(r=>r.scope);
      const consumer=body.reply_consumer_id??null;
      if(consumer!==null&&(typeof consumer!=='string'||!consumer||consumer.length>200))throw Error('CHANNEL_CONSUMER_INVALID');
      if(body.binding.platform==='pinduoduo'&&!consumer)throw Error('CHANNEL_CONSUMER_REQUIRED');
      if(body.reconcile_only!==undefined&&typeof body.reconcile_only!=='boolean')throw Error('CHANNEL_RECONCILE_INVALID');
      if(body.claim_id!==undefined){
        return durable.run({binding:body.binding,consumer,claimId:body.claim_id,scopes,authorize,resumeOnly:body.reconcile_only===true,
          produce:command=>{const next={...body};delete next.claim_id;delete next.reconcile_only;return handle(path,next,{preclaimed:command});}});
      }
      if(body.reconcile_only===true){
        if(!consumer||body.binding.platform!=='pinduoduo')throw Error('CHANNEL_CONSUMER_REQUIRED');
        // Read-only: never claim, authorize, cancel, retry, or alter a receipt.
        const rows=store.db.prepare("SELECT c.id,c.status,c.body,e.body event_body FROM commands c JOIN events e ON e.id=c.event_id WHERE c.scope IN (SELECT value FROM json_each(?)) AND json_extract(e.body,'$.message.reply_consumer_id')=? AND c.status IN ('running','unknown') ORDER BY c.rowid LIMIT 1001").all(JSON.stringify(scopes),consumer);
        if(rows.length>1000)throw Error('CHANNEL_RECONCILE_CAPACITY');
        return {ok:true,reconciled:true,recovery_kind:'AGENT_REPLY',...Object.fromEntries(['platform','tenant_id','shop_id'].map(k=>[k,body.binding[k]])),reply_consumer_id:consumer,commands:[],unresolved_commands:rows.map(r=>({command_id:'agent_'+r.id,status:r.status,buyer_id:JSON.parse(r.body).identity.buyer_id,source_event_id:JSON.parse(r.event_body).message.id}))};
      }
      const runtime_events=store.db.prepare('SELECT id,body,status FROM events WHERE scope IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC LIMIT 100').all(JSON.stringify(scopes)).filter(r=>(JSON.parse(r.body).message.reply_consumer_id??null)===consumer).map(r=>{
        const cardRow=store.db.prepare("SELECT body FROM commands WHERE event_id=? AND type='goods_card'").get(r.id),card=cardRow?JSON.parse(cardRow.body):null;
        const commandIds=store.db.prepare('SELECT id FROM commands WHERE event_id=?').all(r.id).map(c=>'agent_'+c.id);
        if(card?.source_event_id&&card.source_event_id!==r.id){
          for(const parent of store.db.prepare("SELECT id FROM commands WHERE event_id=? AND type IN ('text','image') AND status='succeeded' ORDER BY rowid").all(card.source_event_id)){
            const id='agent_'+parent.id;if(!commandIds.includes(id))commandIds.push(id);
          }
        }
        return {event_id:JSON.parse(r.body).message.id,status:r.status,command_ids:commandIds,...(card?{quote_id:card.quote_id,quote:{total_fen:card.total_fen,ticket_count:card.ticket_count}}:{})};
      });
      const command=preclaimed!==undefined?preclaimed:store.claim({scopes,consumer});if(!command)return {ok:true,commands:[],runtime_events,...pollHint(store,{scopes})};
      try{
        if(!['text','image','goods_card','ship'].includes(command.type))throw Error('CHANNEL_SEND_NOT_ALLOWED');
        const auth=await authorize(command.id);
        if(auth.allowed!==true){
          if(command.type==='ship'&&command.identity.platform==='pinduoduo'&&auth.deferred===true&&['PDD_ORDER_REFRESH_REQUIRED','PDD_ORDER_REFRESH_AFTER_MANUAL_REQUIRED'].includes(auth.code)){
            const row=store.db.prepare("SELECT body FROM commands WHERE id=? AND status='running' AND receipt IS NULL").get(command.id);
            if(row){const value=JSON.parse(row.body),attempts=value.preflight_refresh_attempts||0;
              if(Number.isSafeInteger(attempts)&&attempts<10){value.preflight_refresh_attempts=attempts+1;value.not_before=Date.now()+15000;
                store.db.prepare("UPDATE commands SET status='pending',body=? WHERE id=? AND status='running' AND receipt IS NULL").run(JSON.stringify(value),command.id);
                return {ok:true,commands:[],runtime_events,poll_after_ms:15000};
              }
            }
          }
          // A guard refusal is a final answer for this command, not a claim
          // failure: retrying the claim would loop while the shop keeps
          // answering by hand. The refusal -> action policy lives in
          // guard-recovery.mjs; this branch only supplies the facts it needs and
          // applies the action (retry/verify/requeue_event/cancel/review).
          const eventRow=store.db.prepare('SELECT event_id FROM commands WHERE id=?').get(command.id);
          const code=/^[A-Z][A-Z0-9_]{1,79}$/.test(auth.code||'')?auth.code:refusalCode(store,command,eventRow?.event_id,command.identity);
          const outcome=applyGuardRefusal({store,scope:scopeKey(command.identity),eventId:eventRow?.event_id,command,code,
            attempted:dispatchAttempted(store,command.id,body),registerUnknown:onUnknownOutcome});
          return {ok:true,commands:[],runtime_events,poll_after_ms:outcome.poll_after_ms??3000};
        }
        const row=store.db.prepare('SELECT event_id FROM commands WHERE id=?').get(command.id),event=store.db.prepare('SELECT body FROM events WHERE id=?').get(row.event_id);
        if(!event)throw Error('CHANNEL_SOURCE_EVENT_MISSING');
        const source=JSON.parse(event.body),i=command.identity;
        if(!runtime_events.some(e=>e.event_id===source.message.id))runtime_events.push({event_id:source.message.id,status:'completed',command_ids:store.db.prepare('SELECT id FROM commands WHERE event_id=?').all(row.event_id).map(c=>'agent_'+c.id)});
        if(command.type==='ship'){
          const virtual=command.virtual_goods===true;
          const bad=command.identity.platform!=='pinduoduo'||!command.order_id||(virtual
            ?(!!command.lp_job_id||!!command.issuance_order_id||typeof command.content!=='string')
            :(!command.lp_job_id&&!command.issuance_order_id||!!command.lp_job_id&&!!command.issuance_order_id));
          if(bad)throw Error('CHANNEL_SHIPMENT_SCOPE_INVALID');
        }
        const payload=command.type==='ship'?{shipment:{platform_order_id:command.order_id,content:command.virtual_goods===true?command.content:'电影票已出票，请在聊天中查看取票信息。'}}:command.type==='text'?{text:command.text}:command.type==='goods_card'?command.payload:{image:pngPayload(command.png)};
        const wire={command_id:'agent_'+command.id,platform:i.platform,tenant_id:i.tenant_id,shop_id:i.shop_id,buyer_id:i.buyer_id,
          platform_chat_id:i.chat_id.startsWith('buyer:')?null:i.chat_id,source_event_id:source.message.id,
          session_key:'ch1_'+scopeKey(i),type:command.type==='ship'?'ship_order':command.type==='text'?'send_text':command.type==='goods_card'?'send_goods_card':'send_image',payload,policy:'QUOTE_ONLY',
          send_scope:'CORE_REPLY',dedupe_key:'agent_'+command.id,expires_at:wireExpiresAt(command),...(source.message.reply_consumer_id?{reply_consumer_id:source.message.reply_consumer_id}:{})};
        const grouped=groupedOfferPair(command,row.event_id);
        if(command.type==='text'&&grouped)wire.depends_on=['agent_'+grouped[0].id];
        if(command.type==='text'&&command.reply_kind==='card_terms'&&onQuoteCard(command))wire.depends_on=['agent_'+command.source_command_id];
        if(command.type==='text'&&command.notice_kind==='purchase_terms'&&command.notice_stage==='purchase_link')wire.depends_on=['agent_'+command.source_command_id];
        if(command.type==='ship'){
          if(command.virtual_goods===true){
            // A rule-matched virtual-goods order has no supplier job or ticket
            // image. The authenticated order observation and the resolution row
            // are the whole evidence for this shipment.
            wire.shipping_purpose='virtual_goods';
          }else if(command.lp_job_id){wire.shipping_purpose='lp_ticket';wire.lp_job_id=command.lp_job_id;}
          else{
            const image=store.db.prepare("SELECT body,receipt FROM commands WHERE id=? AND scope=? AND type='image' AND status='succeeded'").get(command.source_command_id,scopeKey(i));
            const imageBody=image?JSON.parse(image.body):{},ack=image?JSON.parse(image.receipt||'{}'):{};
            if(imageBody.notice_kind!=='issuance'||imageBody.issuance_order_id!==command.issuance_order_id||imageBody.order_id!==command.order_id||!ack.message_id)throw Error('CHANNEL_WANDA_ACK_REQUIRED');
            wire.shipping_purpose='wanda_issuance';wire.issuance_order_id=command.issuance_order_id;wire.source_command_id='agent_'+command.source_command_id;wire.source_message_id=ack.message_id;wire.depends_on=[wire.source_command_id];
          }
        }
        if(command.type==='image'){
          if(command.notice_kind==='issuance'){
            if(i.platform!=='pinduoduo'||!command.issuance_order_id||!command.order_id)throw Error('CHANNEL_WANDA_IDENTITY_MISSING');
            wire.image_purpose='wanda_ticket';wire.issuance_order_id=command.issuance_order_id;wire.platform_order_id=command.order_id;
          }else if(command.notice_kind==='lp_ticket'){
            if(i.platform!=='pinduoduo'||!command.lp_job_id||!command.order_id)throw Error('CHANNEL_TICKET_IDENTITY_MISSING');
            wire.image_purpose='lp_ticket';wire.lp_job_id=command.lp_job_id;wire.platform_order_id=command.order_id;
          }else{
          const parents=store.db.prepare("SELECT id FROM commands WHERE event_id=? AND type='text' AND status='succeeded' ORDER BY rowid").all(row.event_id);
          if(!parents.length&&!grouped)throw Error('CHANNEL_IMAGE_TEXT_NOT_DELIVERED');
          if(command.seat_reference?.reference_only===true&&command.seat_reference.price_confirmed===false&&!command.offer_id){
            const ref=command.seat_reference,keys=['map_id','task_id','requirement_version','showtime_id','cinema_id','expires_at','reference_only','price_confirmed'];
            if(keys.some(k=>ref[k]===undefined)||!Number.isFinite(Date.parse(ref.expires_at))||Date.parse(ref.expires_at)<=Date.now()||Date.parse(ref.expires_at)>Date.now()+120000)throw Error('CHANNEL_REFERENCE_EXPIRED_OR_INVALID');
            wire.image_purpose='seat_reference';wire.seat_reference=Object.fromEntries(keys.map(k=>[k,ref[k]]));wire.expires_at=ref.expires_at;
          }else{if(!command.offer_id)throw Error('CHANNEL_IMAGE_OFFER_MISSING');wire.image_purpose='seat_offer';wire.offer_id=command.offer_id;}
          wire.depends_on=parents.map(p=>'agent_'+p.id);
          }
        }
        if(command.type==='goods_card'){
          const parentEventId=command.source_event_id||row.event_id;
          const parents=store.db.prepare("SELECT id FROM commands WHERE event_id=? AND type='text' AND status='succeeded' ORDER BY rowid").all(parentEventId);
          if(!parents.length&&!onQuoteCard(command))throw Error('CHANNEL_CARD_TEXT_NOT_DELIVERED');
          wire.quote_id=command.quote_id;if(Number.isSafeInteger(command.quantity_unit_fen))wire.expected_unit_price_fen=command.quantity_unit_fen;wire.depends_on=onQuoteCard(command)?[]:parents.map(p=>'agent_'+p.id);
          if(onQuoteCard(command))wire.pdd_on_quote_card_version=1;
        }
        return {ok:true,commands:[wire],runtime_events};
      }catch(e){await receipt(command.id,e.authorization_code?{status:'failed',code:'AGENT_AUTHORIZATION_REJECTED',diagnostic:{stage:'channel_authorize',authorization_code:e.authorization_code,rejected_at:Date.now()}}:{status:'failed',code:e.message});throw e;}
    }
    if(path==='/internal/agent/channel-receipt'){
      const r=body.receipt;
      if(typeof r?.command_id!=='string'||!r.command_id.startsWith('agent_'))throw Error('CHANNEL_COMMAND_INVALID');
      const id=r.command_id.slice(6),row=store.db.prepare('SELECT id,type,body,status,receipt,scope,event_id FROM commands WHERE id=?').get(id);
      const command=row&&JSON.parse(row.body);
      if(!command||!owns(command.identity))throw Error('CHANNEL_COMMAND_NOT_OWNED');
      if(!['running','unknown','succeeded','failed'].includes(row.status))throw Error('CHANNEL_COMMAND_NOT_DISPATCHED');
      if(!['CONFIRMED','UNKNOWN','FAILED','UNSUPPORTED'].includes(r.status)||typeof r.evidence_ref!=='string'||!r.evidence_ref||r.evidence_ref.length>500||!Number.isFinite(Date.parse(r.observed_at))||r.status==='CONFIRMED'&&(row.type==='ship'?r.platform_order_id!==command.order_id:typeof r.platform_message_id!=='string'||!r.platform_message_id||r.platform_message_id.length>500))throw Error('CHANNEL_RECEIPT_INVALID');
      const value={status:r.status==='CONFIRMED'?'succeeded':r.status==='UNKNOWN'?'unknown':'failed',...(row.type==='ship'?{order_id:r.status==='CONFIRMED'?r.platform_order_id:null}:{message_id:r.platform_message_id||null}),evidence_ref:r.evidence_ref,observed_at:r.observed_at};
      if(row.receipt){
        const prior=JSON.parse(row.receipt);
        // A retried receipt carries a fresh observed_at. The same outcome and
        // message is the same fact, not a conflict: refresh freshness only.
        const sameOutcome=prior.status===value.status&&(prior.message_id||null)===(value.message_id||null)
          &&(prior.order_id||null)===(value.order_id||null);
        if(sameOutcome){
          const refreshed=JSON.stringify({...prior,observed_at:value.observed_at});
          if(refreshed!==JSON.stringify(prior))
            store.db.prepare('UPDATE commands SET receipt=? WHERE id=? AND status=?').run(refreshed,id,prior.status);
          store.trace(row.scope,row.event_id,{type:'duplicate_receipt_ignored',command_id:id,status:prior.status});
          return {ok:true,status:prior.status,duplicate:true};
        }
        const manualClose=confirmsManuallyClosedPddText(store,row,command,prior,value);
        // A trusted late receipt may settle an UNKNOWN outcome once; a confirmed
        // one may never move. The new outcome goes through the ordinary receipt
        // projection so its local follow-ups run exactly once.
        if(row.status==='unknown'&&prior.status==='unknown'&&['succeeded','failed'].includes(value.status)&&typeof value.evidence_ref==='string'&&value.evidence_ref){
          const converged=await receipt(id,value,{converge:true});
          if(converged?.status===value.status){
            store.trace(row.scope,row.event_id,{type:'unknown_receipt_converged',command_id:id,from:'unknown',to:value.status});
            return {ok:true,status:r.status,converged:true};
          }
        }
        // A confirmed result is final; a late receipt may not overwrite it.
        if(['succeeded','failed'].includes(prior.status)&&!manualClose)throw Error('CHANNEL_RECEIPT_CONFLICT');
        if(JSON.stringify(prior)!==JSON.stringify(value)&&!manualClose)throw Error('CHANNEL_RECEIPT_CONFLICT');
        return {ok:true,status:r.status,duplicate:true};
      }
      const restartReceipt=row.status==='unknown'&&confirmedPddTextAfterRestart(store,row,command,body.binding,value,startedAt);
      // A late real receipt for a dispatch the runtime already gave up on (deadline
      // passed or process restarted in flight) is accepted from the authorized
      // consumer; it only records the outcome and never resends anything.
      const lateEvidence=row.status==='unknown'&&!restartReceipt?lateDispatchReceiptEvidence(store,row,id):null;
      const lateAllowed=!!lateEvidence&&lateReceiptObservedAfterClaim(lateEvidence,value.observed_at);
      if(row.status==='unknown'&&!restartReceipt&&!lateAllowed)return {ok:true,status:'UNKNOWN',reconciliation_required:true};
      await receipt(id,value);
      // An unknown send outcome is not a finished event: move it to the receipt
      // check state. The reconciliation itself is A's send-outcome-review entry
      // (already invoked by receipt()); this only records the lifecycle.
      if(value.status==='unknown')enterEventStatus(store,{scope:row.scope,eventId:row.event_id,target:'verify_pending',reason:'receipt_unknown',extra:{command_id:id}});
      if(restartReceipt)store.trace(row.scope,row.event_id,{type:'pdd_restart_receipt_accepted',command_id:id,resent:false});
      else if(lateAllowed)store.trace(row.scope,row.event_id,{type:'dispatch_late_receipt_accepted',command_id:id,evidence:lateEvidence.reason,platform_operation_retried:false,resent:false});
      return {ok:true,status:r.status};
    }
    throw Error('NOT_FOUND');
  }
  return {handle,expireOne:()=>durable.expireOne()};
}
import {pollHint} from './poll-hint.mjs';
