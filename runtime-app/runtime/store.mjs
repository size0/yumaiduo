import {onQuoteCard,INDEPENDENT_QUOTE_CARD_SQL,INDEPENDENT_CARD_TERMS_SQL,INDEPENDENT_QUOTE_PRESENTATION_SQL} from './pdd-on-quote-card.mjs';
import {observedOrderRows} from './manual-orders.mjs';
import {lpFailurePredecessorException} from './lp-failure-policy.mjs';
import {ensureCompletedObservations,observeCompletedOrder} from './completed-order-observation.mjs';
import {offerExpired,offerExpiresAt} from './offer-validity.mjs';
import {orderObservationSignature,observedOrder,verifiedOrder} from './order-context.mjs';
import {frozenOffer,ledgerSnapshot,invalidateArchivedShowCache} from './ledger.mjs';
import {DatabaseSync} from 'node:sqlite';
import {channelIdentityAllowed} from './channel-identity.mjs';
import {createHash} from 'node:crypto';
import {xianyuShopAllowed} from './xianyu-shops.mjs';
import {ABSOLUTE_LIFETIME_MS} from './command-lifetime.mjs';
export const trialIdentity=Object.freeze({platform:'xianyu',tenant_id:'107',shop_id:'2313315754',buyer_id:'2464035965'});
export function scopeKey(identity){return createHash('sha256').update(JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id,identity.buyer_id,identity.chat_id])).digest('hex');}
export function checkIdentity(i){if(channelIdentityAllowed(i))return scopeKey(i);if(!xianyuShopAllowed(i)||['buyer_id','chat_id'].some(k=>typeof i[k]!=='string'||!/^\d{1,64}$/.test(i[k])))throw Error('TRIAL_SCOPE_REJECTED');return scopeKey(i);}
function obsoleteUnpaidNotice(db,row,body){
 if(row.type!=='text'||row.receipt!==null||body.notice_kind!=='reprice_ready'||typeof body.source_command_id!=='string'||
  !body.identity||scopeKey(body.identity)!==row.scope||!Number.isSafeInteger(body.target_amount_cents)||body.target_amount_cents<=0)return false;
 for(const [table,extra] of [['order_after_sale',' AND active=1'],['fulfillment_holds',' AND active=1'],['terminal_order_events','']]){
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)&&db.prepare('SELECT 1 FROM '+table+' WHERE scope=? AND order_id=?'+extra).get(row.scope,body.order_id))return false;
 }
 const source=db.prepare("SELECT body,receipt,created FROM commands WHERE id=? AND scope=? AND type='reprice' AND status='succeeded'").get(body.source_command_id,row.scope);
 const saved=db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(row.scope,body.order_id);
 if(!source||!saved)return false;
 const paid=Date.parse(JSON.parse(saved.body).paid_at),observed=Date.parse(JSON.parse(saved.body).observed_at),now=Date.now();
 if(!(paid>0&&paid<=observed+2000&&paid<=now+2000&&observed<=now+2000))return false;
 const operation=JSON.parse(source.body),ack=JSON.parse(source.receipt||'{}'),facts=JSON.parse(saved.body);
 return !!operation.identity&&operation.order_id===body.order_id&&operation.target_amount_cents===body.target_amount_cents&&scopeKey(operation.identity)===row.scope&&
  ack.status==='succeeded'&&ack.order_id===body.order_id&&ack.amount_cents===body.target_amount_cents&&
  verifiedOrder(body.identity,facts)&&facts.paid===true&&facts.unpaid===false&&[2,3,4].includes(facts.status)&&facts.after_sale_pending!==true&&
  facts.amount_cents===body.target_amount_cents&&Number.isFinite(Date.parse(facts.paid_at))&&Date.parse(facts.observed_at)>=source.created;
}
export class RuntimeStore{
  constructor(path){
    this.db=new DatabaseSync(path);this.sessions=new Map();this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS sessions(scope TEXT PRIMARY KEY,identity TEXT NOT NULL,state TEXT,human INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,scope TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,error TEXT);
      CREATE TABLE IF NOT EXISTS trace(id INTEGER PRIMARY KEY,scope TEXT NOT NULL,event_id TEXT,event TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY,scope TEXT NOT NULL,event_id TEXT NOT NULL,type TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,receipt TEXT,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS references_store(id TEXT PRIMARY KEY,scope TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS events_status_created ON events(status,created);
      CREATE INDEX IF NOT EXISTS events_scope_status_created ON events(scope,status,created);
      CREATE INDEX IF NOT EXISTS commands_status_created ON commands(status,created);
      CREATE INDEX IF NOT EXISTS commands_by_event ON commands(event_id);
      CREATE INDEX IF NOT EXISTS commands_by_scope ON commands(scope);
      CREATE INDEX IF NOT EXISTS trace_by_event ON trace(event_id);`);
    this.db.exec('CREATE TABLE IF NOT EXISTS human_holds(scope TEXT PRIMARY KEY,started INTEGER NOT NULL,expires INTEGER,notice_id TEXT,reason TEXT);');
    this.db.exec('CREATE TABLE IF NOT EXISTS message_resume_cutoffs(scope TEXT PRIMARY KEY,cutoff INTEGER NOT NULL);');
    this.db.exec('CREATE TABLE IF NOT EXISTS event_schedule(event_id TEXT PRIMARY KEY,not_before INTEGER NOT NULL);');
    this.db.exec('CREATE TABLE IF NOT EXISTS preview_sessions(id TEXT PRIMARY KEY,state TEXT NOT NULL);');
    this.db.exec(`CREATE TABLE IF NOT EXISTS order_facts(scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,order_id));
      CREATE TABLE IF NOT EXISTS order_refresh(scope TEXT NOT NULL,order_id TEXT NOT NULL,PRIMARY KEY(scope,order_id));
      CREATE TABLE IF NOT EXISTS order_links(scope TEXT NOT NULL,order_id TEXT NOT NULL,operation_id TEXT NOT NULL,PRIMARY KEY(scope,order_id));
      CREATE TABLE IF NOT EXISTS offer_archive(scope TEXT NOT NULL,offer_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,offer_id));
      CREATE TABLE IF NOT EXISTS ledger_sync(scope TEXT PRIMARY KEY,generation INTEGER NOT NULL,synced INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0,error TEXT);`);
    this.db.exec("CREATE TABLE IF NOT EXISTS command_dispatch_leases(kind TEXT NOT NULL,id TEXT NOT NULL,scope TEXT NOT NULL,event_id TEXT,claimed INTEGER NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(kind,id));CREATE INDEX IF NOT EXISTS command_dispatch_deadlines ON command_dispatch_leases(expires);");
    this.db.exec('CREATE TABLE IF NOT EXISTS ledger_order_reads(scope TEXT NOT NULL,order_id TEXT NOT NULL,next_attempt INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0,source_created INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(scope,order_id));');
    this.db.exec("CREATE INDEX IF NOT EXISTS order_facts_shop_order ON order_facts(json_extract(body,'$.identity.platform'),json_extract(body,'$.identity.tenant_id'),json_extract(body,'$.identity.shop_id'),order_id);");
    ensureCompletedObservations(this);
    // A restart loses the in-flight status of running commands. Record the same
    // durable dispatch-review evidence the deadline path writes, so a real late
    // receipt from the consumer that already executed the command is not lost
    // forever. Only a lease this runtime created can qualify.
    const interrupted=this.db.prepare("SELECT l.id,l.scope,l.event_id,l.claimed,l.expires FROM command_dispatch_leases l JOIN commands c ON c.id=l.id AND c.scope=l.scope WHERE l.kind='core' AND c.status='running' AND c.receipt IS NULL").all();
    const restartedAt=Date.now();
    this.db.exec("UPDATE events SET status='interrupted',error='process restarted during execution' WHERE status='running'; UPDATE commands SET status='unknown' WHERE status='running';");
    for(const lease of interrupted)this.db.prepare('INSERT INTO trace(scope,event_id,event,at) VALUES(?,?,?,?)').run(lease.scope,lease.event_id,JSON.stringify({type:'dispatch_restart_review',command_id:lease.id,kind:'core',claimed:lease.claimed,expires:lease.expires,restarted_at:restartedAt,platform_operation_retried:false}),restartedAt);
    for(const row of this.db.prepare('SELECT scope,state FROM sessions WHERE state IS NOT NULL').iterate()){
      this.save(row.scope,JSON.parse(row.state));this.invalidateSession(row.scope);
    }
  }
  accept(identity,event,{receivedAt}={}){
    if(receivedAt!==undefined&&(!Number.isSafeInteger(receivedAt)||receivedAt<=0||receivedAt>Date.now()+2000))throw Error('EVENT_RECEIVED_AT_INVALID');
    const scope=checkIdentity(identity),body=JSON.stringify({identity,message:event}),digest=createHash('sha256').update(body).digest('hex'),id=scope+':'+event.id;
    const row=this.db.prepare('SELECT digest FROM events WHERE id=?').get(id);
    if(row){if(row.digest!==digest)throw Error('EVENT_ID_CONFLICT');return {accepted:true,duplicate:true,id};}
    this.db.exec('BEGIN IMMEDIATE');try{
      this.db.prepare('INSERT OR IGNORE INTO sessions(scope,identity) VALUES(?,?)').run(scope,JSON.stringify(identity));this.sessions.delete(scope);
      const manualCutoff=receivedAt!==undefined&&!event.kind&&!event.order_id&&!event.origin?this.db.prepare('SELECT cutoff FROM message_resume_cutoffs WHERE scope=?').get(scope)?.cutoff:null;
      this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,NULL)').run(id,scope,body,digest,manualCutoff!=null&&receivedAt<=manualCutoff?'human_skipped':'pending',receivedAt??Date.now());
      if(identity.platform==='xianyu'&&event.kind==='submitted_order')this.db.prepare('INSERT INTO event_schedule VALUES(?,?)').run(id,Date.now()+2500);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}return {accepted:true,id};
  }
  invalidateSession(scope){this.sessions.delete(scope);}
  session(scope){
    const hit=this.sessions.get(scope);
    if(hit)return {identity:hit.identity,state:hit.state,human:hit.human};
    const r=this.db.prepare('SELECT * FROM sessions WHERE scope=?').get(scope);
    if(!r)return null;
    const identity=JSON.parse(r.identity),state=r.state?JSON.parse(r.state):null,human=!!r.human;
    this.sessions.set(scope,{identity,state,human,stateJson:r.state??null});
    return {identity,state,human};
  }
  save(scope,state){
    const cached=this.sessions.get(scope);
    const priorRow=cached?null:this.db.prepare('SELECT identity,state,human FROM sessions WHERE scope=?').get(scope);
    const priorRaw=cached?cached.stateJson:(priorRow?.state??null);
    const prior=priorRaw?JSON.parse(priorRaw):null;
    if((state.order_observation_version??0)!==(prior?.order_observation_version??0))throw Error('CONVERSATION_ORDER_CHANGED');
    for(const offer of state.offers||[]){const old=prior?.offers?.find(o=>o.offer_id===offer.offer_id);if(old?.status==='delivered'){offer.status='delivered';offer.delivered_at=old.delivered_at;}}
    this.hydrate(scope,state);
    const current=observedOrder(state);
    if(current&&state.inquiry_context?.task_id===state.task_id&&state.order_context?.order_id===current.order_id&&state.inquiry_context.previous_order_id!==current.order_id&&[2,3,4].includes(current.status))state.inquiry_context.paid_order_id=current.order_id;
    state.order_observation_version=(prior?.order_observation_version??0)+(orderObservationSignature(state)!==orderObservationSignature(prior||{})?1:0);
    const writtenState=JSON.stringify(state);
    this.db.prepare('UPDATE sessions SET state=? WHERE scope=?').run(writtenState,scope);
    this.sessions.set(scope,{identity:cached?.identity??JSON.parse(priorRow.identity),state,human:!!(cached?.human??priorRow?.human),stateJson:writtenState});
    for(const offer of state.offers||[]){
      const frozen=frozenOffer(offer);
      if(offer.quote_seat_attributes)frozen.quote_seat_attributes=offer.quote_seat_attributes;
      if(frozen.provider==='wanda'&&frozen.showtime_id===state.verified_show?.showtime_id)frozen.show={...frozen.show,cinema_id:frozen.show.cinema_id||state.mapping?.wanda_cinema_id,cinema_name:frozen.show.cinema_name||state.mapping?.wanda_cinema_name};
      this.db.prepare('INSERT INTO offer_archive VALUES(?,?,?) ON CONFLICT(scope,offer_id) DO UPDATE SET body=excluded.body').run(scope,offer.offer_id,JSON.stringify(frozen));
    }
    this.dirty(scope);
  }
  dirty(scope){this.db.prepare('INSERT INTO ledger_sync(scope,generation) VALUES(?,1) ON CONFLICT(scope) DO UPDATE SET generation=generation+1,next_attempt=0').run(scope);}
  saveObservedTurn(scope,state,observations=[]){
    // The observation and its turn version commit together. Never adopt an
    // unrelated webhook's newer version merely because an order read finished.
    this.db.exec('BEGIN IMMEDIATE');try{
      const current=this.session(scope);
      if(current?.human)throw Error('HUMAN_TAKEOVER');
      if((state.order_observation_version??0)!==(current?.state?.order_observation_version??0))throw Error('CONVERSATION_ORDER_CHANGED');
      for(const facts of observations){
        if(!verifiedOrder(current.identity,facts))throw Error('ORDER_CONTEXT_IDENTITY_UNVERIFIED');
        const old=this.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,facts.order_id);
        if(old&&Date.parse(JSON.parse(old.body).observed_at)===Date.parse(facts.observed_at)&&old.body!==JSON.stringify(facts))throw Error('ORDER_OBSERVATION_CONFLICT');
        this.observeOrder(scope,facts,{save:false});
      }
      this.save(scope,state);
      this.db.exec('COMMIT');return {order_observation_version:state.order_observation_version};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  observeOrder(scope,facts,{save=true}={}){
    if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='terminal_order_events'").get()){
      const terminal=this.db.prepare('SELECT status,event_id,source,observed_at FROM terminal_order_events WHERE scope=? AND order_id=?').get(scope,facts.order_id);
      if(terminal)facts={...facts,status:terminal.status,status_text:terminal.status===5?'已退款':'交易关闭',unpaid:false,paid:false,after_sale_pending:true,
        terminal_evidence:{event_id:terminal.event_id,source:terminal.source,observed_at:terminal.observed_at}};
    }
    const orderId=facts.identity?.platform==='pinduoduo'?/^\d{6}-\d{15}$/:/^\d{1,64}$/;
    if(checkIdentity(facts.identity)!==scope||!orderId.test(facts.order_id)||!Number.isSafeInteger(facts.amount_cents)||facts.amount_cents<0||!Number.isFinite(Date.parse(facts.observed_at)))throw Error('ORDER_OBSERVATION_INVALID');
    const old=this.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,facts.order_id);
    if(old&&Date.parse(JSON.parse(old.body).observed_at)>Date.parse(facts.observed_at))return;
    this.db.prepare('INSERT INTO order_facts VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET body=excluded.body').run(scope,facts.order_id,JSON.stringify(facts));
    this.db.prepare('DELETE FROM order_refresh WHERE scope=? AND order_id=?').run(scope,facts.order_id);
    observeCompletedOrder(this,scope,facts);
    if(save){const state=this.session(scope)?.state;if(state)this.save(scope,state);else this.dirty(scope);}
  }
  linkPayment(scope,orderId,operationId){
    const old=this.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,orderId);
    if(old&&old.operation_id!==operationId)throw Error('PAYMENT_LINK_CONFLICT');
    const op=this.db.prepare("SELECT type,body,status,receipt FROM commands WHERE scope=? AND id=? AND type IN ('reprice','payment_contract')").get(scope,operationId),body=op?JSON.parse(op.body):null,receipt=op?.receipt?JSON.parse(op.receipt):null;
    if(op?.type==='payment_contract'&&(receipt?.kind!=='verified_platform_payment'||receipt.price_change_executed!==false||body?.payment_evidence?.paid!==true||body.payment_evidence.amount_cents!==body.target_amount_cents))throw Error('PAYMENT_CONTRACT_UNVERIFIED');
    if(body?.order_id!==orderId||op.status!=='succeeded'||receipt?.status!=='succeeded'||receipt.order_id!==orderId||receipt.amount_cents!==body.target_amount_cents)throw Error('PAYMENT_OPERATION_UNVERIFIED');
    this.db.prepare('INSERT OR IGNORE INTO order_links VALUES(?,?,?)').run(scope,orderId,operationId);const state=this.session(scope)?.state;if(state)this.save(scope,state);
  }
  hydrate(scope,state){
    const authoritative=this.db.prepare('SELECT order_id,body FROM order_facts WHERE scope=?').all(scope);
    const facts=observedOrderRows(this,scope,authoritative).map(r=>JSON.parse(r.body));
    for(const fact of facts){if(state.bound_order?.order_id===fact.order_id)state.bound_order={...state.bound_order,...fact};state.related_orders=[...(state.related_orders||[]).filter(o=>o.order_id!==fact.order_id),fact];}
    state.order_records=ledgerSnapshot(this,scope).orders;
    for(const op of state.operations||[]){const row=this.db.prepare('SELECT status,receipt FROM commands WHERE scope=? AND id=?').get(scope,op.operation_id);if(row){op.status=row.status;if(row.receipt)op.receipt=JSON.parse(row.receipt);}}
  }
  ledgerPending(){return this.db.prepare('SELECT * FROM ledger_sync WHERE generation>synced AND next_attempt<=? ORDER BY next_attempt,scope LIMIT 1').get(Date.now());}
  ledgerSnapshot(scope){const row=this.db.prepare('SELECT generation FROM ledger_sync WHERE scope=?').get(scope);return {version:row?.generation??0,...ledgerSnapshot(this,scope)};}
  ledgerDone(scope,version){this.db.prepare('UPDATE ledger_sync SET synced=max(synced,?),error=NULL WHERE scope=?').run(version,scope);}
  ledgerFailed(scope){this.db.prepare("UPDATE ledger_sync SET next_attempt=?,error='LEDGER_SYNC_FAILED' WHERE scope=?").run(Date.now()+15000,scope);}
  next(){
    const row=this.db.prepare("SELECT e.* FROM events e JOIN sessions s ON s.scope=e.scope LEFT JOIN event_schedule d ON d.event_id=e.id WHERE e.status='pending' AND s.human=0 AND coalesce(d.not_before,0)<=? ORDER BY e.created,e.rowid LIMIT 1").get(Date.now());
    if(!row)return null;this.db.prepare("UPDATE events SET status='running' WHERE id=? AND status='pending'").run(row.id);return {...row,...JSON.parse(row.body)};
  }
  finish(id,status,error=null){this.db.prepare('UPDATE events SET status=?,error=? WHERE id=?').run(status,error,id);}
  trace(scope,eventId,event){
    if(event&&event.type==='tool_observation'&&event.name==='find_wanda_show')invalidateArchivedShowCache(this,scope);
    this.db.prepare('INSERT INTO trace(scope,event_id,event,at) VALUES(?,?,?,?)').run(scope,eventId,JSON.stringify(event),Date.now());
  }
  enqueue(scope,eventId,type,body,key=crypto.randomUUID()){
    if(this.session(scope)?.human)throw Error('HUMAN_TAKEOVER');
    if(type==='reprice'){
      const owner=this.session(scope)?.identity||body.identity;
      const old=this.db.prepare("SELECT c.id FROM commands c JOIN sessions s ON s.scope=c.scope WHERE c.type='reprice' AND json_extract(c.body,'$.order_id')=? AND c.status IN ('pending','running','unknown') AND c.id!=? AND json_extract(s.identity,'$.platform')=? AND json_extract(s.identity,'$.tenant_id')=? AND json_extract(s.identity,'$.shop_id')=?").get(body.order_id,key,owner?.platform??'',owner?.tenant_id??'',owner?.shop_id??'');
      if(old)throw Error('ORDER_OPERATION_UNRESOLVED');
    }
    const insert=()=>this.db.prepare('INSERT OR IGNORE INTO commands VALUES(?,?,?,?,?,?,NULL,?)').run(key,scope,eventId,type,JSON.stringify(body),'pending',Date.now());
    if(type==='goods_card'&&this.pddQuoteCard({id:key,scope},body)){
      const ownTransaction=!this.db.isTransaction;if(ownTransaction)this.db.exec('BEGIN IMMEDIATE');
      try{
        if(insert().changes){
          const previous=this.db.prepare("SELECT * FROM commands WHERE scope=? AND type='goods_card' AND status='pending' AND receipt IS NULL AND id!=? AND json_extract(body,'$.offer_id')=?").all(scope,key,body.offer_id);
          for(const row of previous)if(this.pddQuoteCard(row,JSON.parse(row.body)))this.cancelPddQuoteCard(row,'goods_card_superseded','NEWER_CARD_FOR_OFFER');
          this.dirty(scope);
        }
        if(ownTransaction)this.db.exec('COMMIT');
      }catch(error){if(ownTransaction)this.db.exec('ROLLBACK');throw error;}
    }else if(insert().changes)this.dirty(scope);
    return {operation_id:key,status:'pending',type};
  }
  pddQuoteCard(row,body){
    return body.identity?.platform==='pinduoduo'&&body.identity.shop_id==='383244981'&&scopeKey(body.identity)===row.scope&&
      typeof body.offer_id==='string'&&!!body.offer_id&&typeof body.quote_id==='string'&&!!body.quote_id&&
      body.payload?.quote_id===body.quote_id&&[0,1,2].includes(body.checkout_retry_attempt??0)&&
      row.id==='card-'+body.quote_id+(body.checkout_retry_attempt?':retry:'+body.checkout_retry_attempt:'')&&
      !body.order_id&&!body.notice_kind&&!body.delivery_kind&&!body.source_command_id;
  }
  cancelPddQuoteCard(row,type,code){
    const changed=this.db.prepare("UPDATE commands SET status='cancelled' WHERE id=? AND scope=? AND type='goods_card' AND status='pending' AND receipt IS NULL").run(row.id,row.scope);
    if(changed.changes){
      this.dirty(row.scope);this.trace(row.scope,row.event_id,{type,code,command_id:row.id,resent:false});
    }
    return changed.changes===1;
  }
  retirePendingPddQuoteCards(now=Date.now(),eventId=null){
    const rows=this.db.prepare(`SELECT c.*, EXISTS(SELECT 1 FROM commands p WHERE p.event_id=c.event_id AND p.scope=c.scope
      AND p.rowid<c.rowid AND p.type='text' AND p.status IN ('failed','cancelled') AND json_extract(p.body,'$.notice_kind') IS NULL
      AND (json_extract(p.body,'$.offer_id')=json_extract(c.body,'$.offer_id') OR
       (json_extract(p.body,'$.offer_id') IS NULL AND (SELECT count(*) FROM commands t WHERE t.event_id=c.event_id
         AND t.scope=c.scope AND t.type='text' AND json_extract(t.body,'$.notice_kind') IS NULL)=1))) blocked_text
      FROM commands c WHERE c.type='goods_card' AND c.status='pending' AND c.receipt IS NULL
      AND json_extract(c.body,'$.identity.platform')='pinduoduo' AND json_extract(c.body,'$.identity.shop_id')='383244981'
      AND (? IS NULL OR c.event_id=?)`).all(eventId,eventId);
    for(const row of rows){
      const body=JSON.parse(row.body);
      if(!this.pddQuoteCard(row,body))continue;
      if(row.blocked_text&&!onQuoteCard(body)){this.cancelPddQuoteCard(row,'goods_card_quote_cancelled','QUOTE_TEXT_FAILED');continue;}
      const eligibleAt=Math.max(row.created,Number.isFinite(body.not_before)?body.not_before:0);
      if(now-eligibleAt>=60000)this.cancelPddQuoteCard(row,'goods_card_expired','UNCLAIMED_FOR_60_SECONDS');
    }
  }
  claim({scopes=null,consumer=null}={}){
    this.retirePendingPddQuoteCards();
    this.retireExpiredPresentations();
    this.retireBlockedQuoteParts();
    const pending=this.db.prepare("SELECT * FROM commands WHERE status='pending'").all();
    for(const command of pending){
      const body=JSON.parse(command.body),session=this.session(command.scope),state=session?.state;
      if(obsoleteUnpaidNotice(this.db,command,body)){
        const retired=this.db.prepare("UPDATE commands SET status='cancelled' WHERE id=? AND scope=? AND status='pending' AND receipt IS NULL").run(command.id,command.scope);
        if(retired.changes){this.dirty(command.scope);this.trace(command.scope,command.event_id,{type:'obsolete_unpaid_notice_retired',command_id:command.id,order_id:body.order_id,reason:'verified_paid'});}
        continue;
      }
      const stale=body.requirement_version&&body.requirement_version!==state?.requirement_version;
      const badOrder=command.type==='reprice'&&(!state?.confirmation?.purchase_confirmed||state.confirmation.offer_id!==body.offer_id||state.bound_order?.order_id!==body.order_id||offerExpired(state?.offers?.find(o=>o.offer_id===body.offer_id)));
      if((stale||badOrder)&&command.status==='pending'){this.db.prepare("UPDATE commands SET status='cancelled' WHERE id=?").run(command.id);this.dirty(command.scope);}
    }
    const filter=scopes===null?"AND json_extract(s.identity,'$.platform')='xianyu'":'AND c.scope IN (SELECT value FROM json_each(?))';
    const consumerFilter=consumer===null?'':" AND c.event_id IN (SELECT id FROM events WHERE json_extract(body,'$.message.reply_consumer_id')=?)";
    // A receipt-based pickup note can follow its image even if its own shipment is uncertain.
    const independentNotice=" AND NOT coalesce(c.type='text' AND json_extract(c.body,'$.notice_kind')='pdd_wanda_ticket_sent' AND p.type='ship' AND p.scope=c.scope AND p.id='ship:'||json_extract(c.body,'$.source_command_id'),0)"+
      " AND NOT coalesce(c.type='text' AND json_extract(c.body,'$.notice_kind')='purchase_terms' AND json_extract(c.body,'$.notice_stage')='purchase_link' AND c.id LIKE 'purchase-terms:v2:%' AND EXISTS (SELECT 1 FROM commands card WHERE card.id=json_extract(c.body,'$.source_command_id') AND card.scope=c.scope AND card.event_id=c.event_id AND card.type='goods_card' AND card.status='succeeded' AND json_extract(card.receipt,'$.status')='succeeded' AND length(json_extract(card.receipt,'$.message_id'))>0) AND p.scope=c.scope AND p.type IN ('text','image','goods_card') AND json_extract(p.body,'$.notice_kind') IS NULL AND json_extract(p.body,'$.delivery_kind') IS NULL AND json_extract(p.body,'$.order_id') IS NULL,0)"+
      " AND NOT coalesce(c.type='text' AND json_extract(c.body,'$.notice_kind')='purchase_paid_terms' AND c.id LIKE 'purchase-paid:%' AND json_extract(c.body,'$.expected_amount_cents')>0 AND json_extract(c.body,'$.order_id') IS NOT NULL AND p.scope=c.scope AND p.type IN ('text','image','goods_card') AND json_extract(p.body,'$.notice_kind') IS NULL AND json_extract(p.body,'$.delivery_kind') IS NULL AND json_extract(p.body,'$.order_id') IS NULL,0)";
    const failedCardPredecessor=" AND NOT coalesce(c.type='goods_card' AND p.type='goods_card' AND c.scope=p.scope AND "+
      "json_extract(c.body,'$.checkout_chain_version')=1 AND json_extract(p.body,'$.checkout_chain_version')=1 AND "+
      "json_extract(c.body,'$.identity.platform')='pinduoduo' AND json_extract(c.body,'$.identity.shop_id')='383244981' AND "+
      "json_extract(c.body,'$.checkout_retry_attempt') IN (1,2) AND json_extract(c.body,'$.quote_id')=json_extract(p.body,'$.quote_id') AND "+
      "p.status='failed' AND json_extract(p.receipt,'$.status')='failed' AND json_extract(p.receipt,'$.message_id') IS NULL AND "+
      "length(json_extract(p.receipt,'$.evidence_ref'))=78 AND json_extract(p.receipt,'$.evidence_ref') LIKE 'not-submitted-%',0)";
    const failureException=failedCardPredecessor+(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lp_failure_notices'").get()?lpFailurePredecessorException:'')+
      // A courtesy queue receipt never gates the real business reply: when the
      // ack itself failed, was cancelled, or ended unknown, the later text,
      // image or card of the same event stays claimable. Real dependencies
      // (reprice, goods card, issuance, quote text -> its image) are untouched.
      " AND NOT coalesce(p.id LIKE 'queued-ack:%' AND p.status IN ('failed','cancelled','unknown'),0)";
    // A command retired by the recovery loop (rebuild requeue / absolute lifetime)
    // was never sent and never will be. It must not block the commands produced
    // by the rebuilt business turn for the same event.
    const recoveryRebuiltPredecessor=" AND NOT coalesce(p.scope=c.scope AND p.status='cancelled' AND (json_extract(p.receipt,'$.action')='requeue_event' OR json_extract(p.receipt,'$.code')='COMMAND_ABSOLUTE_LIFETIME_EXPIRED'),0)";
    // Only a separately verified manual payment contract may outlive an unsent ordinary quote.
    const manualException=this.db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('manual_paid_contracts','lp_fulfillments')").get().n===2?` AND NOT coalesce(
      p.scope=c.scope AND p.type IN ('text','image','goods_card')
      AND json_extract(p.body,'$.order_id') IS NULL AND json_extract(p.body,'$.notice_kind') IS NULL AND json_extract(p.body,'$.delivery_kind') IS NULL
      AND ((p.status='cancelled' AND p.receipt IS NULL) OR (p.status='failed' AND json_extract(p.receipt,'$.status')='failed' AND json_extract(p.receipt,'$.code') IN ('AGENT_AUTHORIZATION_REJECTED','HUMAN_PAUSE_AUTHORIZATION_REJECTED')))
      AND EXISTS(SELECT 1 FROM manual_paid_contracts m JOIN order_links l ON l.scope=m.scope AND l.order_id=m.order_id AND l.operation_id=m.id
        JOIN lp_fulfillments j ON j.scope=m.scope AND j.platform_order_id=m.order_id AND j.operation_id=m.id
        WHERE m.scope=c.scope AND m.order_id=json_extract(c.body,'$.order_id') AND j.id=json_extract(c.body,'$.lp_job_id')
        AND json_extract(m.body,'$.delivery_event_id')=c.event_id
        AND ((c.type='text' AND json_extract(c.body,'$.notice_kind')='lp_progress' AND c.id='lp-progress:'||j.id)
          OR (c.type='text' AND json_extract(c.body,'$.notice_kind')='lp_ready' AND c.id='lp-ready:'||j.id)
          OR (c.type='image' AND json_extract(c.body,'$.notice_kind')='lp_ticket' AND c.id='lp-ticket:'||j.id)
          OR (c.type='ship' AND json_extract(c.body,'$.delivery_kind')='lp_pickup' AND json_extract(c.body,'$.source_command_id')='lp-ready:'||j.id AND c.id='ship:'||j.id)
          OR (c.type='ship' AND json_extract(c.body,'$.delivery_kind') IS NULL AND json_extract(c.body,'$.source_command_id')='lp-ticket:'||j.id AND c.id='ship:'||j.id
            AND EXISTS(SELECT 1 FROM commands image WHERE image.id=json_extract(c.body,'$.source_command_id') AND image.scope=c.scope AND image.event_id=c.event_id
              AND image.type='image' AND image.status='succeeded' AND json_extract(image.body,'$.notice_kind')='lp_ticket'
              AND json_extract(image.body,'$.order_id')=m.order_id AND json_extract(image.body,'$.lp_job_id')=j.id
              AND json_extract(image.receipt,'$.status')='succeeded' AND length(json_extract(image.receipt,'$.message_id'))>0)))),0)` : '';
    const query=this.db.prepare("SELECT c.* FROM commands c JOIN sessions s ON s.scope=c.scope WHERE c.status='pending' AND coalesce(json_extract(c.body,'$.not_before'),0)<=? AND (s.human=0 OR c.id=(SELECT notice_id FROM human_holds WHERE scope=c.scope)) "+filter+consumerFilter+" AND NOT EXISTS(SELECT 1 FROM commands p WHERE p.event_id=c.event_id AND p.rowid<c.rowid AND p.status!='succeeded'"+independentNotice+INDEPENDENT_QUOTE_CARD_SQL+INDEPENDENT_CARD_TERMS_SQL+INDEPENDENT_QUOTE_PRESENTATION_SQL+failureException+recoveryRebuiltPredecessor+manualException+" AND NOT coalesce(p.id LIKE 'queued-ack:%' AND p.status='cancelled',0)AND NOT coalesce(((c.type='ship' AND json_extract(c.body,'$.delivery_kind')='lp_pickup' AND json_extract(c.body,'$.source_command_id')='lp-ready:'||json_extract(c.body,'$.lp_job_id')) OR (c.type='text' AND json_extract(c.body,'$.identity.platform')='pinduoduo' AND json_extract(c.body,'$.shipping_policy')='pdd-lp-notice-ack-v1' AND json_extract(c.body,'$.notice_kind') IN ('lp_progress','lp_ready') AND c.id=(CASE json_extract(c.body,'$.notice_kind') WHEN 'lp_progress' THEN 'lp-progress:' ELSE 'lp-ready:' END)||json_extract(c.body,'$.lp_job_id') AND c.event_id=c.scope||':channel-paid:pdd-paid:'||substr(json_extract(c.body,'$.lp_job_id'),4))) AND p.id='lp-ticket:'||json_extract(c.body,'$.lp_job_id') AND p.type='image' AND p.status='failed' AND p.scope=c.scope AND json_extract(p.body,'$.notice_kind')='lp_ticket' AND json_extract(p.body,'$.order_id')=json_extract(c.body,'$.order_id') AND json_extract(p.body,'$.lp_job_id')=json_extract(c.body,'$.lp_job_id'),0)) AND c.created>?-(CASE WHEN c.type IN ('reprice','ship') THEN ? ELSE ? END) ORDER BY CASE WHEN c.type='goods_card' AND json_extract(c.body,'$.identity.platform')='pinduoduo' AND json_extract(c.body,'$.pdd_on_quote_card_version')=1 THEN 0 ELSE 1 END,c.created,c.rowid LIMIT 1");
    // Absolute command lifetime (never refreshed, unlike the per-claim
    // expires_at in channel-api): an over-age command is not claimable at all.
    const values=[...(scopes===null?[]:[JSON.stringify(scopes)]),...(consumer===null?[]:[consumer]),Date.now(),ABSOLUTE_LIFETIME_MS.reprice,ABSOLUTE_LIFETIME_MS.default];
    const row=query.get(Date.now(),...values);
    if(!row)return null;
    const ownTransaction=!this.db.isTransaction;if(ownTransaction)this.db.exec('BEGIN IMMEDIATE');
    try{
      const changed=this.db.prepare("UPDATE commands SET status='running' WHERE id=? AND status='pending'").run(row.id);if(!changed.changes){if(ownTransaction)this.db.exec('COMMIT');return null;}
      this.recordDispatchLease('core',row.id,row.scope,row.event_id);
      this.dirty(row.scope);
      const command={id:row.id,type:row.type,created:row.created,...JSON.parse(row.body)};
      if(ownTransaction)this.db.exec('COMMIT');return command;
    }catch(error){if(ownTransaction)this.db.exec('ROLLBACK');throw error;}
  }
  recordDispatchLease(kind,id,scope,eventId,expires=Date.now()+300000){
    if(!['core','taobao'].includes(kind))throw Error('DISPATCH_LEASE_KIND_INVALID');
    this.db.prepare('INSERT INTO command_dispatch_leases VALUES(?,?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET scope=excluded.scope,event_id=excluded.event_id,claimed=excluded.claimed,expires=excluded.expires').run(kind,id,scope,eventId??null,Date.now(),expires);
    this.trace(scope,eventId??null,{type:'dispatch_reserved',command_id:id,kind,expires_at:expires});
  }
  expireDispatchOne(now=Date.now()){
    const hasTrade=!!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='taobao_trade_commands'").get();
    const clauses="(l.kind='core' AND EXISTS(SELECT 1 FROM commands c WHERE c.id=l.id AND c.scope=l.scope AND c.status='running' AND c.receipt IS NULL))"+(hasTrade?" OR (l.kind='taobao' AND EXISTS(SELECT 1 FROM taobao_trade_commands c WHERE c.id=l.id AND c.scope=l.scope AND c.status='running' AND c.receipt IS NULL))":'');
    const row=this.db.prepare('SELECT l.* FROM command_dispatch_leases l WHERE l.expires<? AND ('+clauses+') ORDER BY l.expires LIMIT 1').get(now);if(!row)return false;
    const table=row.kind==='core'?'commands':'taobao_trade_commands';
    this.db.exec('BEGIN IMMEDIATE');try{
      const changed=this.db.prepare("UPDATE "+table+" SET status='unknown' WHERE id=? AND scope=? AND status='running' AND receipt IS NULL").run(row.id,row.scope);
      if(changed.changes){this.dirty(row.scope);this.trace(row.scope,row.event_id,{type:'dispatch_deadline_review',command_id:row.id,kind:row.kind,platform_operation_retried:false});}
      this.db.exec('COMMIT');return changed.changes===1;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  enqueueDelivery(scope,eventId,state,parts){
    const grouped=parts.map(p=>p.body?.offer_id).filter(id=>id&&state.offers?.some(o=>o.offer_id===id&&o.options?.length>1));
    if(grouped.length){
      const id=grouped[0],image=parts.find(p=>p.type==='image'),text=parts.find(p=>p.type==='text');
      // The normal predecessor-ACK gate now requires the marked seat map before
      // a multi-option price list. Unknown/failed images are never retried here.
      if(parts.length!==2||!image?.body?.png||!text||parts.some(p=>p.body?.offer_id!==id))throw Error('GROUPED_OFFER_IMAGE_REQUIRED');
      parts=[image,text];
    }
    this.db.exec('BEGIN IMMEDIATE');try{
      // Abandoned quote pictures can never be sent after a failed predecessor.
      // Only unsent presentation images are cancelled; ticket/financial commands
      // and every receipt are immutable here.
      for(const old of this.db.prepare("SELECT c.id,c.body FROM commands c WHERE c.scope=? AND c.type='image' AND c.status='pending' AND c.receipt IS NULL AND c.event_id!=? AND EXISTS(SELECT 1 FROM commands p WHERE p.event_id=c.event_id AND p.rowid<c.rowid AND p.status IN ('failed','cancelled'))").all(scope,eventId)){
        const body=JSON.parse(old.body);
        if(body.presentation_policy==='quote-preview-20261204-r1'&&(body.offer_id||body.seat_reference)&&body.task_id&&!body.notice_kind&&!body.delivery_kind&&!body.source_command_id&&!body.order_id)this.db.prepare("UPDATE commands SET status='cancelled' WHERE id=? AND status='pending' AND receipt IS NULL").run(old.id);
      }
      this.save(scope,state);
      for(const part of parts)this.enqueue(scope,eventId,part.type,{...part.body,delivery_parts:parts.length,requirement_version:state.requirement_version},part.key);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  receipt(id,receipt,{project=true,converge=false}={}){
    const row=this.db.prepare('SELECT * FROM commands WHERE id=?').get(id);if(!row)throw Error('UNKNOWN_COMMAND');
    if(row.receipt){
      const prior=JSON.parse(row.receipt);
      // Only an explicit convergence may replace an UNKNOWN outcome with a
      // terminal one. A confirmed receipt and every other receipt stay final.
      const converges=converge&&row.status==='unknown'&&prior.status==='unknown'&&['succeeded','failed'].includes(receipt.status);
      if(!converges)return prior;
    }
    if(!['succeeded','failed','unknown'].includes(receipt.status))throw Error('INVALID_RECEIPT');
    this.db.prepare('UPDATE commands SET status=?,receipt=? WHERE id=?').run(receipt.status,JSON.stringify(receipt),id);
    if(receipt.status==='failed'){
      this.retireBlockedQuoteParts(row.event_id);
      if(row.type==='text')this.retirePendingPddQuoteCards(Date.now(),row.event_id);
    }
    if(['reprice','ship'].includes(row.type)&&['succeeded','unknown'].includes(receipt.status))this.db.prepare('INSERT OR IGNORE INTO order_refresh VALUES(?,?)').run(row.scope,JSON.parse(row.body).order_id);
    const state=project?this.session(row.scope)?.state:null;if(state)this.save(row.scope,state);else this.dirty(row.scope);return receipt;
  }
  retireExpiredPresentations(now=Date.now()){
    const rows=this.db.prepare("SELECT * FROM commands WHERE status='pending' AND receipt IS NULL AND type IN ('text','image','goods_card')").all();
    const ownTransaction=!this.db.isTransaction;if(ownTransaction)this.db.exec('BEGIN IMMEDIATE');
    try{for(const row of rows){
      const body=JSON.parse(row.body);
      if(!body.identity||scopeKey(body.identity)!==row.scope||body.order_id||body.source_command_id||body.notice_kind||body.delivery_kind||!Number.isSafeInteger(body.requirement_version)||body.requirement_version<=0)continue;
      let expires;
      if(typeof body.offer_id==='string'&&body.offer_id){
        const archive=this.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(row.scope,body.offer_id);
        if(!archive)continue;
        const offer=JSON.parse(archive.body);
        if(offer.offer_id!==body.offer_id||offer.requirement_version!==body.requirement_version)continue;
        if(row.type==='goods_card'){
          if(!['pinduoduo','taobao'].includes(body.identity.platform)||typeof body.quote_id!=='string'||row.id!=='card-'+body.quote_id||body.payload?.quote_id!==body.quote_id)continue;
        }else if(body.presentation_policy!=='quote-preview-20261204-r1'||body.task_id!==offer.task_id)continue;
        expires=Date.parse(offerExpiresAt(offer));
      }else{
        const ref=body.seat_reference;
        if(row.type==='goods_card'||body.presentation_policy!=='quote-preview-20261204-r1'||!ref||ref.reference_only!==true||ref.price_confirmed!==false||typeof ref.map_id!=='string'||!ref.map_id||ref.task_id!==body.task_id||ref.requirement_version!==body.requirement_version)continue;
        expires=Date.parse(ref.expires_at);
      }
      if(!Number.isFinite(expires)||expires<=0||expires>now)continue;
      const changed=this.db.prepare("UPDATE commands SET status='cancelled' WHERE id=? AND scope=? AND status='pending' AND receipt IS NULL").run(row.id,row.scope);
      if(changed.changes){this.dirty(row.scope);this.trace(row.scope,row.event_id,{type:'expired_presentation_retired',command_id:row.id,expires_at:expires,resent:false});}
    }
    if(ownTransaction)this.db.exec('COMMIT');
    }catch(error){if(ownTransaction)this.db.exec('ROLLBACK');throw error;}
  }
  retireBlockedQuoteParts(eventId=null){
    // Retire only a never-attempted sibling of an explicitly rejected ordinary
    // two-part quote. Never turn a transport uncertainty into a retry or ACK.
    const rows=this.db.prepare("SELECT c.* FROM commands c WHERE c.status='pending' AND c.receipt IS NULL AND (? IS NULL OR c.event_id=?) AND EXISTS(SELECT 1 FROM commands p WHERE p.event_id=c.event_id AND p.scope=c.scope AND p.rowid<c.rowid AND p.status IN ('failed','cancelled'))").all(eventId,eventId);
    if(!rows.length)return;
    const ownTransaction=!this.db.isTransaction;if(ownTransaction)this.db.exec('BEGIN IMMEDIATE');
    try{for(const row of rows){
      const group=this.db.prepare('SELECT * FROM commands WHERE scope=? AND event_id=? ORDER BY rowid').all(row.scope,row.event_id);
      const quote=group.filter(c=>['text','image'].includes(c.type));
      if(quote.length!==2||quote[1].id!==row.id||group.some(c=>!['text','image','goods_card'].includes(c.type)))continue;
      const [first,last]=quote;
      if(!['text','image'].includes(first.type)||!['text','image'].includes(last.type)||first.type===last.type)continue;
      const a=JSON.parse(first.body),b=JSON.parse(last.body),owner=this.session(row.scope)?.identity;
      const ordinary=value=>value.presentation_policy==='quote-preview-20261204-r1'&&value.delivery_parts===2&&typeof value.task_id==='string'&&value.task_id&&typeof value.offer_id==='string'&&value.offer_id&&Number.isSafeInteger(value.requirement_version)&&value.requirement_version>0&&value.identity&&scopeKey(value.identity)===row.scope&&!value.notice_kind&&!value.delivery_kind&&!value.source_command_id&&!value.order_id;
      if(!owner||!ordinary(a)||!ordinary(b)||a.task_id!==b.task_id||a.offer_id!==b.offer_id||a.requirement_version!==b.requirement_version)continue;
      const receipt=first.receipt?JSON.parse(first.receipt):null;
      const rejected=first.status==='cancelled'&&receipt===null||first.status==='failed'&&receipt?.status==='failed'&&['AGENT_AUTHORIZATION_REJECTED','HUMAN_PAUSE_AUTHORIZATION_REJECTED','MANUAL_TERMS_PRIORITY'].includes(receipt.code)&&!receipt.message_id&&!receipt.messageId&&!receipt.official_message_id;
      if(!rejected)continue;
      const changed=this.db.prepare("UPDATE commands SET status='cancelled' WHERE id=? AND scope=? AND status='pending' AND receipt IS NULL").run(row.id,row.scope);
      if(changed.changes){
        this.dirty(row.scope);this.trace(row.scope,row.event_id,{type:'blocked_quote_part_retired',command_id:row.id,source_command_id:first.id,source_status:first.status,source_code:receipt?.code??null,resent:false});
        for(const card of group.filter(c=>c.type==='goods_card'&&c.status==='pending'&&c.receipt===null)){
          const payload=JSON.parse(card.body);if(onQuoteCard(payload))continue;
          if(!payload.identity||scopeKey(payload.identity)!==row.scope||payload.offer_id!==a.offer_id||payload.requirement_version!==a.requirement_version||typeof payload.quote_id!=='string'||card.id!=='card-'+payload.quote_id||payload.payload?.quote_id!==payload.quote_id||payload.order_id||payload.source_command_id||payload.notice_kind||payload.delivery_kind)continue;
          const retired=this.db.prepare("UPDATE commands SET status='cancelled' WHERE id=? AND scope=? AND status='pending' AND receipt IS NULL").run(card.id,row.scope);
          if(retired.changes)this.trace(row.scope,row.event_id,{type:'blocked_quote_part_retired',command_id:card.id,source_command_id:first.id,source_status:first.status,source_code:receipt?.code??null,resent:false});
        }
      }
    }
    if(ownTransaction)this.db.exec('COMMIT');
    }catch(error){if(ownTransaction)this.db.exec('ROLLBACK');throw error;}
  }
  reference(scope,kind,value){const id=crypto.randomUUID();this.db.prepare('INSERT INTO references_store VALUES(?,?,?,?,?)').run(id,scope,kind,JSON.stringify(value),Date.now());return id;}
  getReference(scope,id){const r=this.db.prepare('SELECT * FROM references_store WHERE scope=? AND id=?').get(scope,id);if(!r)throw Error('UNKNOWN_REFERENCE');return {kind:r.kind,...JSON.parse(r.body)};}
  inspect(scope){return {session:this.session(scope),events:this.db.prepare('SELECT id,status,created,error FROM events WHERE scope=? ORDER BY created DESC LIMIT 50').all(scope),commands:this.db.prepare('SELECT id,type,status,receipt FROM commands WHERE scope=? ORDER BY created DESC LIMIT 50').all(scope),trace:this.db.prepare('SELECT event,at FROM trace WHERE scope=? ORDER BY id DESC LIMIT 100').all(scope).map(e=>({...e,event:JSON.parse(e.event)}))};}
  handoff(scope,human,{hours=0,noticeId=null,reason='operator',cutoff=Date.now()}={}){
    const now=Date.now();this.db.exec('BEGIN IMMEDIATE');try{
      this.db.prepare('UPDATE sessions SET human=? WHERE scope=?').run(human?1:0,scope);
      const cachedHuman=this.sessions.get(scope);if(cachedHuman)cachedHuman.human=!!human;
      if(human){
        this.db.prepare('INSERT INTO human_holds VALUES(?,?,?,?,?) ON CONFLICT(scope) DO UPDATE SET started=excluded.started,expires=excluded.expires,notice_id=excluded.notice_id,reason=excluded.reason').run(scope,now,hours>0?now+hours*3600000:null,noticeId,reason);
        this.db.prepare("UPDATE commands SET status='cancelled' WHERE scope=? AND status='pending' AND id!=coalesce(?,'')").run(scope,noticeId);
      }else{
        this.db.prepare('INSERT INTO message_resume_cutoffs VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET cutoff=max(cutoff,excluded.cutoff)').run(scope,cutoff);
        this.db.prepare("UPDATE commands SET status='cancelled' WHERE scope=? AND status='pending' AND id=(SELECT notice_id FROM human_holds WHERE scope=?)").run(scope,scope);
        this.db.prepare("UPDATE events SET status='human_skipped' WHERE scope=? AND status='pending' AND created<=?").run(scope,cutoff);
        this.db.prepare('DELETE FROM human_holds WHERE scope=?').run(scope);
      }
      this.dirty(scope);this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  resumeExpired(){for(const row of this.db.prepare('SELECT scope,expires FROM human_holds WHERE expires IS NOT NULL AND expires<=?').all(Date.now()))this.handoff(row.scope,false,{cutoff:row.expires});}
  handoffNoticeAllowed(scope,id){return !!this.db.prepare('SELECT 1 FROM human_holds WHERE scope=? AND notice_id=?').get(scope,id);}
  close(){this.db.close();}
}
