import {scopeKey} from './store.mjs';
import {frozenOffer} from './ledger.mjs';
import {manualHash} from './manual-paid-terms.mjs';
import {readManualPaidOrder} from './manual-paid-order.mjs';
import {manualPaidBlocked} from './manual-paid-handoff.mjs';
import {receptionAllowed} from './operator-policy.mjs';
import {purchaseRevoked} from './purchase-continuity.mjs';
import {offerReply} from './delivery.mjs';
const same=(a,b)=>manualHash(a)===manualHash(b);
const need=(v,c='PAID_SELECTION_UNVERIFIED')=>{if(!v)throw Error(c);};
const stamp=Date.parse;
const orderText='我已拍下，待付款';
export function ensureVerifiedPaidSelection(store,now=Date.now()){
 store.db.exec(`CREATE TABLE IF NOT EXISTS verified_paid_selection_activation(id INTEGER PRIMARY KEY CHECK(id=1),epoch INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS verified_paid_selection_jobs(scope TEXT NOT NULL,order_id TEXT NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL,last_observed INTEGER NOT NULL,next_at INTEGER NOT NULL,PRIMARY KEY(scope,order_id));
 CREATE TABLE IF NOT EXISTS verified_paid_selections(id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(scope,order_id));`);
 store.db.prepare('INSERT OR IGNORE INTO verified_paid_selection_activation VALUES(1,?)').run(now);
 return store.db.prepare('SELECT epoch FROM verified_paid_selection_activation WHERE id=1').get().epoch;
}
export function requestVerifiedPaidSelection(store,identity,facts,epoch,now=Date.now()){
 if(identity.platform!=='xianyu'||facts.status!==2||!facts.paid||facts.after_sale_pending||stamp(facts.created_at)<epoch)return false;
 const scope=scopeKey(identity),session=store.session(scope),s=session?.state;
 const current=s?.offers?.some(o=>o.provider==='wanda'&&o.status==='delivered'&&o.task_id===s.task_id&&o.requirement_version===s.requirement_version&&o.offer_id===s.confirmation?.offer_id&&stamp(o.created_at)>=epoch&&o.options?.some(p=>p.label===s.confirmation.option&&p.total_price_cents===facts.amount_cents&&p.quantity===s.request.quantity&&Array.isArray(p.names)&&same([...p.names].sort(),[...(s.request.selected_seats||[])].sort())));
 if(!session||session.human||!current||store.db.prepare('SELECT 1 FROM order_links WHERE scope=? AND order_id=?').get(scope,facts.order_id))return false;
 const old=store.db.prepare('SELECT * FROM verified_paid_selection_jobs WHERE scope=? AND order_id=?').get(scope,facts.order_id),observed=stamp(facts.observed_at);
 if(old&&(old.status!=='waiting'||old.attempts>=3||old.next_at>now||observed<=old.last_observed))return true;
 const attempt=(old?.attempts||0)+1,id='verified-paid-selection:'+facts.order_id+':'+attempt;
 const message={id,kind:'verified_paid_selection',origin:'official_paid_selection',order_id:facts.order_id};
 const body=JSON.stringify({identity,message});
 store.db.exec('BEGIN IMMEDIATE');try{
  store.db.prepare("INSERT INTO verified_paid_selection_jobs VALUES(?,?,'queued',?,?,0) ON CONFLICT(scope,order_id) DO UPDATE SET status='queued',attempts=excluded.attempts,last_observed=excluded.last_observed").run(scope,facts.order_id,attempt,observed);
  store.db.prepare("INSERT INTO events VALUES(?,?,?,?, 'pending',?,NULL)").run(scope+':'+id,scope,body,manualHash({identity,message}),now);
  store.db.exec('COMMIT');
 }catch(error){store.db.exec('ROLLBACK');throw error;}
 return true;
}
function selection(store,identity,facts,epoch,now){
 const scope=scopeKey(identity),session=store.session(scope),s=session?.state,h=s?.conversation_observation,paid=stamp(facts.paid_at);
 if(!s||session.human||s.after_sale_context||s.after_sale?.active||s.order_review||s.manual_ticket_context?.status==='verified'||s.manual_ticket_observation?.status==='verified'||s.bound_order&&s.bound_order.order_id!==facts.order_id||manualPaidBlocked(store,identity,facts.order_id))return null;
 if(h?.status!=='verified'||h.task_id!==s.task_id||h.complete!==true||h.selection_coverage_complete!==true||now-stamp(h.captured_at)>30000||stamp(h.captured_at)>now+2000||!Number.isFinite(stamp(h.captured_at))||!Array.isArray(h.messages)||!h.messages.length||h.messages.length>=100)return null;
 const stored=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,facts.order_id),latest=stored&&JSON.parse(stored.body);
 if(latest&&stamp(latest.observed_at)>=stamp(facts.observed_at)&&(!same(latest.identity,identity)||latest.status!==2||latest.paid!==true||latest.amount_cents!==facts.amount_cents||latest.after_sale_pending))return null;
 const rows=h.messages;
 if(new Set(rows.map(r=>r.message_id)).size!==rows.length||rows.some(r=>!r.message_id||!Number.isFinite(stamp(r.sent_at))||stamp(r.sent_at)<0||stamp(r.sent_at)>now+2000))return null;
 const cards=rows.filter(r=>r.direction==='inbound'&&r.sender==='buyer'&&r.type==='other'&&r.order_id===facts.order_id&&r.text===orderText&&stamp(r.sent_at)>=epoch&&stamp(r.sent_at)<=paid);
 if(!cards.length||rows.some(r=>r.order_id&&r.order_id!==facts.order_id&&stamp(r.sent_at)>=epoch))return null;
 const offers=(s.offers||[]).filter(o=>o.provider==='wanda'&&o.status==='delivered'&&o.task_id===s.task_id&&o.requirement_version===s.requirement_version&&!o.reference_only&&!o.alternative_for?.length&&stamp(o.created_at)>=epoch&&o.show?.start_time_ms>now&&(!o.bound_order_id||o.bound_order_id===facts.order_id));
 const matches=[];
 for(const offer of offers){
  if(rows.some(r=>r.direction==='outbound'&&r.sender!=='agent'&&r.type==='image'&&stamp(r.sent_at)>=stamp(offer.created_at)))continue;
  const commands=store.db.prepare("SELECT * FROM commands WHERE scope=? AND type IN ('text','image') AND json_extract(body,'$.offer_id')=?").all(scope,offer.offer_id);
  const ack=[];
  for(const type of ['text','image']){
   const sent=commands.filter(c=>c.type===type&&c.status==='succeeded').map(c=>{const b=JSON.parse(c.body),r=JSON.parse(c.receipt||'{}'),m=rows.find(x=>x.message_id===r.message_id&&x.direction==='outbound'&&x.sender==='agent'&&x.type===type);return m&&r.status==='succeeded'&&same(b.identity,identity)&&b.task_id===offer.task_id&&b.requirement_version===offer.requirement_version&&b.offer_id===offer.offer_id&&(type!=='text'||m.text===b.text&&b.text===offerReply(offer))?{id:c.id,body:b,receipt:r,message:m}:null;}).filter(Boolean);
   if(sent.length!==1){ack.length=0;break;}ack.push(sent[0]);
  }
  if(ack.length!==2)continue;
  const delivered=Math.max(...ack.map(a=>stamp(a.message.sent_at)));
  if(delivered>paid||delivered<epoch||!Number.isFinite(stamp(offer.delivered_at)))continue;
  for(const option of offer.options||[]){
   if(option.quantity!==s.request.quantity||option.total_price_cents!==facts.amount_cents||!Number.isSafeInteger(option.total_price_cents)||option.total_price_cents<=0||!same([...option.names].sort(),[...(s.request.selected_seats||[])].sort())||option.seat_ids?.length!==option.quantity||new Set(option.seat_ids).size!==option.quantity)continue;
   const choices=rows.filter(r=>r.direction==='inbound'&&r.sender==='buyer'&&r.type==='text'&&stamp(r.sent_at)>delivered&&stamp(r.sent_at)<=paid&&r.text?.trim().toUpperCase()===option.label);
   const choice=choices.at(-1);if(!choice)continue;
   const since=rows.filter(r=>stamp(r.sent_at)>=delivered&&!ack.some(a=>a.message.message_id===r.message_id)&&r.message_id!==choice.message_id);
   if(since.some(r=>r.direction==='outbound'&&r.sender!=='agent'&&!(r.type==='other'&&r.order_id===facts.order_id&&r.text==='我已修改价格，等待你付款')||r.direction==='inbound'&&(r.type==='image'||r.order_id&&r.order_id!==facts.order_id||r.type==='text'&&(purchaseRevoked(r.text)||/(?:改成|换成|换座|换场|换时间|不要|退款|取消|重新选)/u.test(r.text||'')||/^[A-C]$/i.test(r.text?.trim()||'')))))continue;
   if(s.confirmation?.offer_id!==offer.offer_id||s.confirmation.option!==option.label||s.confirmation.message_id!==choice.message_id||s.confirmation.buyer_evidence!==choice.text)continue;
   if(String(s.verified_show?.showtime_id)!==String(offer.showtime_id)||String(s.verified_show?.cinema_id)!==String(offer.show.cinema_id))continue;
   matches.push({offer,option,choice,card:cards.at(-1),ack,history:h});
  }
 }
 const terms=m=>manualHash([m.offer.showtime_id,m.offer.show.cinema_id,m.option.quantity,m.option.total_price_cents,m.option.seat_ids]);
 return matches.length&&new Set(matches.map(terms)).size===1?matches.at(-1):null;
}
export function bindVerifiedPaidSelection(store,identity,orderId,eventId,cfg,now=Date.now()){
 const epoch=ensureVerifiedPaidSelection(store,now),scope=scopeKey(identity);
 need(identity.platform==='xianyu'&&receptionAllowed(identity,cfg),'PAID_SELECTION_RECEPTION_PAUSED');
 const event=store.db.prepare('SELECT * FROM events WHERE id=? AND scope=?').get(eventId,scope),eventBody=event&&JSON.parse(event.body);
 need(event?.status==='running'&&eventBody.message.kind==='verified_paid_selection'&&eventBody.message.origin==='official_paid_selection'&&eventBody.message.order_id===orderId&&same(eventBody.identity,identity));
 need(!store.db.prepare("SELECT 1 FROM events WHERE scope=? AND id!=? AND created>=? AND status IN ('pending','running','payment_waiting')").get(scope,eventId,event.created),'PAID_SELECTION_NEWER_EVENT');
 const facts=readManualPaidOrder(store,identity,orderId,now);need(stamp(facts.created_at)>=epoch&&stamp(facts.paid_at)>=epoch);
 const id='paid-selection:'+manualHash([identity,orderId]),existing=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,orderId);
 if(existing){need(existing.operation_id===id,'PAID_SELECTION_EXISTING_OWNER');return id;}
 const chosen=selection(store,identity,facts,epoch,now);need(chosen);
 const {offer,option,choice,card,ack,history}=chosen;
 const raw=JSON.parse(store.db.prepare('SELECT raw FROM manual_paid_observations WHERE scope=? AND order_id=?').get(scope,orderId).raw);
 const body={identity,order_id:orderId,provider:'wanda',target_amount_cents:facts.amount_cents,offer_id:offer.offer_id,frozen_offer:frozenOffer(offer),option:option.label,seat_ids:option.seat_ids,source_card_message_id:card.message_id,payment_evidence:facts,association_kind:'verified_paid_delivered_selection'};
 const receipt={status:'succeeded',kind:'verified_platform_payment',price_change_executed:false,order_id:orderId,amount_cents:facts.amount_cents,paid_at:facts.paid_at,observed_at:facts.observed_at};
 const proof={identity,order_id:orderId,epoch,event_id:eventId,original_payment_raw:raw,offer:structuredClone(offer),choice,card,ack,history,command_sha256:manualHash(body),receipt_sha256:manualHash(receipt)};
 store.db.exec('BEGIN IMMEDIATE');try{
  need(selection(store,identity,readManualPaidOrder(store,identity,orderId,now),epoch,now));
  store.db.prepare('INSERT INTO verified_paid_selections VALUES(?,?,?,?)').run(id,scope,orderId,JSON.stringify(proof));
  store.db.prepare("INSERT INTO commands VALUES(?,?,?,?,?,'succeeded',?,?)").run(id,scope,eventId,'payment_contract',JSON.stringify(body),JSON.stringify(receipt),now);
  store.db.prepare('INSERT INTO order_links VALUES(?,?,?)').run(scope,orderId,id);
  // This receipt records verified payment only; it never represents a price-change or send result.
  store.observeOrder(scope,facts);store.dirty(scope);store.db.exec('COMMIT');
 }catch(error){store.db.exec('ROLLBACK');throw error;}
 return id;
}
