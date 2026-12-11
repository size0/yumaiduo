// Durable, one-shot reminders. Only new confirmed deliveries can create anchors.
import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
import {receptionAllowed} from './operator-policy.mjs';
import {offerExpired} from './offer-validity.mjs';
import {templateText,verifiedTicketPayment,quoteRestriction} from './feature-policy.mjs';
import {secondQuotePolicy,secondOfferText} from './second-quote.mjs';
import {ticketEvidence,verifySupplierTicket} from './ticket-evidence.mjs';

const fields={urge_order:'delay_minutes',movie_remind:'advance_minutes',urge_receive:'delay_minutes',urge_review:'delay_minutes'};
export function reminderPolicy(config){
  const result={};
  for(const [kind,field] of Object.entries(fields)){
    const value=(config.features||config)[kind];
    if(Number.isInteger(value?.[field])&&value[field]>0&&typeof value.message==='string'&&value.message.trim())result[kind]={[field]:value[field],message:value.message};
  }
  const second=secondQuotePolicy(config);if(second)result.second_quote=second;
  return result;
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function createReminders({store,business,readOrder,prepareSecondQuote,now=Date.now}){
  store.db.exec('CREATE TABLE IF NOT EXISTS feature_reminders(id TEXT PRIMARY KEY,scope TEXT NOT NULL,kind TEXT NOT NULL,spec TEXT NOT NULL,status TEXT NOT NULL,next_check INTEGER NOT NULL,command_id TEXT,created INTEGER NOT NULL);');
  let nextTick=0;
  function insert(scope,kind,anchor,spec){
    const id='reminder-'+createHash('sha256').update(JSON.stringify([scope,kind,anchor])).digest('hex');
    store.db.prepare("INSERT OR IGNORE INTO feature_reminders VALUES(?,?,?,?, 'pending',?,NULL,?)").run(id,scope,kind,JSON.stringify(spec),now(),now());
  }
  function registerOffer(scope,eventId,offer){
    if(offer.status!=='delivered')return;
    for(const kind of ['urge_order','second_quote']){
      if(!offer.reminder_policy?.[kind]||kind==='second_quote'&&offer.second_quote)continue;
      insert(scope,kind,offer.offer_id,{policy:offer.reminder_policy[kind],event_id:eventId,offer_id:offer.offer_id,task_id:offer.task_id,requirement_version:offer.requirement_version,anchor:Date.parse(offer.delivered_at),context:{verified_show:offer.show,request:{selected_seats:offer.options.flatMap(o=>o.names)}}});
    }
  }
  function registerTicket(scope,eventId,command){
    if(command.lp_job_id){
      const evidence=ticketEvidence(store,scope,{lp_job_id:command.lp_job_id},{requireDelivery:true});
      if(!evidence||evidence.source_command_id!==command.id)return;
      for(const kind of ['movie_remind','urge_receive','urge_review'])if(command.reminder_policy?.[kind])insert(scope,kind,command.lp_job_id,{policy:command.reminder_policy[kind],event_id:eventId,lp_job_id:command.lp_job_id,source_command_id:command.id,order_id:evidence.platform_order_id,amount_cents:evidence.amount_cents,anchor:kind==='movie_remind'?evidence.show?.start_time_ms:null,context:{verified_show:evidence.show,request:{selected_seats:evidence.seats}}});
      return;
    }
    const saved=store.db.prepare('SELECT contract,command_id FROM issuance_bindings WHERE order_id=? AND scope=?').get(command.issuance_order_id,scope);
    if(!saved||saved.command_id!==command.id)return;
    const contract=JSON.parse(saved.contract);
    for(const kind of ['movie_remind','urge_receive','urge_review'])if(command.reminder_policy?.[kind])insert(scope,kind,command.issuance_order_id,{policy:command.reminder_policy[kind],event_id:eventId,issuance_order_id:command.issuance_order_id,source_command_id:command.id,order_id:contract.platform_order_id,amount_cents:contract.amount_cents,anchor:kind==='movie_remind'?contract.show.start_time_ms:null,context:{verified_show:contract.show,request:{selected_seats:contract.seats}}});
  }
  function cancel(id){
    const row=store.db.prepare('SELECT scope,kind FROM feature_reminders WHERE id=?').get(id);
    const changed=store.db.prepare("UPDATE feature_reminders SET status='cancelled' WHERE id=? AND status='pending'").run(id);
    if(changed.changes&&row)store.trace(row.scope,id,{type:'feature_task_cancelled',kind:row.kind});
  }
  async function eligible(row,spec,cfg,{sending=false,secondaryOfferId=null}={}){
    const session=store.session(row.scope),who=session?.identity;
    if(!who||who.platform!=='xianyu'||session.human||!receptionAllowed(who,cfg)||cfg.channel_reception?.reply_mode==='仅报价卡片'||!same(reminderPolicy(cfg)[row.kind],spec.policy))return false;
    if(['urge_order','second_quote'].includes(row.kind)){
      const state=session.state,offer=state?.offers?.find(o=>o.offer_id===spec.offer_id);
      if(!offer||offer.status!=='delivered'||offerExpired(offer)||state.task_id!==spec.task_id||state.requirement_version!==spec.requirement_version||state.bound_order||state.confirmation?.purchase_confirmed||state.operations?.some(o=>['pending','running','unknown','succeeded'].includes(o.status)))return false;
      if(state.offers.findLast(o=>o.task_id===spec.task_id&&o.requirement_version===spec.requirement_version)?.offer_id!==(secondaryOfferId||spec.offer_id))return false;
      // Any newer buyer message retires this reminder, even if no field changed.
      const source=store.db.prepare('SELECT rowid FROM events WHERE id=? AND scope=?').get(spec.event_id,row.scope);
      if(!source||store.db.prepare('SELECT 1 FROM events WHERE scope=? AND rowid>? LIMIT 1').get(row.scope,source.rowid))return false;
    }else{
      if(spec.lp_job_id){
        const evidence=ticketEvidence(store,row.scope,{lp_job_id:spec.lp_job_id},{requireDelivery:true});
        if(!evidence||evidence.source_command_id!==spec.source_command_id||evidence.platform_order_id!==spec.order_id||evidence.amount_cents!==spec.amount_cents||!await verifySupplierTicket(evidence,business))return false;
      }else{
      const saved=store.db.prepare('SELECT contract,command_id FROM issuance_bindings WHERE order_id=? AND scope=?').get(spec.issuance_order_id,row.scope);
      const source=store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(spec.source_command_id,row.scope);
      if(!saved||saved.command_id!==spec.source_command_id||source?.status!=='succeeded'||!JSON.parse(source.receipt||'{}').message_id)return false;
      const contract=JSON.parse(saved.contract);
      if(scopeKey(contract.identity)!==row.scope||contract.platform_order_id!==spec.order_id||contract.amount_cents!==spec.amount_cents)return false;
      }
      const facts=await readOrder(who,spec.order_id);
      if(!facts.identity||scopeKey(facts.identity)!==row.scope||facts.order_id!==spec.order_id||facts.after_sale_pending===true||!verifiedTicketPayment(facts,spec.amount_cents))return false;
      if(row.kind==='urge_receive'&&facts.status===4)return false;
      if(now()-row.created>30*24*3600000)return false;
      if(row.kind==='urge_receive'&&facts.status!==3)return sending?false:'wait';
      if(row.kind==='urge_review'&&facts.status!==4)return sending?false:'wait';
      if(row.kind==='movie_remind'&&(!Number.isFinite(spec.anchor)||now()>=spec.anchor))return false;
      if(spec.anchor===null){spec.anchor=now();store.db.prepare('UPDATE feature_reminders SET spec=? WHERE id=?').run(JSON.stringify(spec),row.id);}
    }
    // A pending conversation has priority over timed messages.
    if(store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running') LIMIT 1").get(row.scope))return sending?false:'wait';
    return true;
  }
  async function tick(){
    if(now()<nextTick)return false;nextTick=now()+1000;
    const rows=store.db.prepare("SELECT * FROM feature_reminders WHERE status='pending' AND next_check<=? ORDER BY next_check,created LIMIT 8").all(now());
    for(const row of rows){
      const spec=JSON.parse(row.spec),who=store.session(row.scope)?.identity;
      if(!who){cancel(row.id);continue;}
      try{
        const cfg=await business(who,'config',{}),check=await eligible(row,spec,cfg);
        if(check===false){cancel(row.id);continue;}
        const due=spec.anchor===null?null:spec.anchor+(row.kind==='second_quote'?spec.policy.wait_seconds*1000:(row.kind==='movie_remind'?-1:1)*spec.policy[fields[row.kind]]*60000);
        if(check==='wait'||due===null||now()<due){store.db.prepare('UPDATE feature_reminders SET next_check=? WHERE id=?').run(check==='wait'||due===null?now()+60000:Math.min(due,now()+60000),row.id);continue;}
        // Never deliver an old backlog after a prolonged stop or network outage.
        if(now()-due>300000){cancel(row.id);continue;}
        let prepared;
        if(row.kind==='second_quote'){
          prepared=await prepareSecondQuote?.(who,spec,cfg);
          if(!prepared||await eligible(row,spec,await business(who,'config',{}))!==true){cancel(row.id);continue;}
        }
        const text=prepared?.text||templateText(spec.policy.message,spec.context),commandId=row.id;
        store.db.exec('BEGIN IMMEDIATE');try{
          const status=store.db.prepare('SELECT status FROM feature_reminders WHERE id=?').get(row.id)?.status;
          if(status==='pending'){
            if(prepared)store.save(row.scope,prepared.state);
            store.enqueue(row.scope,row.id,'text',{identity:who,text,notice_kind:prepared?'second_quote':'feature_reminder',reminder_id:row.id,...(prepared?{offer_id:prepared.offer.offer_id,delivery_parts:1,requirement_version:spec.requirement_version}:row.kind==='urge_order'?{requirement_version:spec.requirement_version}:{order_id:spec.order_id})},commandId);
            store.db.prepare("UPDATE feature_reminders SET status='queued',command_id=? WHERE id=?").run(commandId,row.id);
          }
          store.db.exec('COMMIT');
        }catch(e){store.db.exec('ROLLBACK');throw e;}
        return true;
      }catch{
        // Read-only failures may be rechecked; a queued/unknown send is never retried.
        store.db.prepare("UPDATE feature_reminders SET next_check=? WHERE id=? AND status='pending'").run(now()+60000,row.id);
        store.trace(row.scope,row.id,{type:'feature_task_read_failed',kind:row.kind,code:'FEATURE_READ_FAILED'});
      }
    }
    return false;
  }
  async function authorize(command,cfg){
    const row=store.db.prepare("SELECT * FROM feature_reminders WHERE id=? AND command_id=? AND status='queued'").get(command.reminder_id,command.id);
    if(!row||scopeKey(command.identity)!==row.scope||store.db.prepare('SELECT status FROM commands WHERE id=? AND scope=?').get(command.id,row.scope)?.status!=='running')return false;
    const spec=JSON.parse(row.spec),due=spec.anchor+(row.kind==='second_quote'?spec.policy.wait_seconds*1000:(row.kind==='movie_remind'?-1:1)*spec.policy[fields[row.kind]]*60000);
    let text=templateText(spec.policy.message,spec.context);
    if(row.kind==='second_quote'){
      const offer=store.session(row.scope)?.state?.offers.find(o=>o.offer_id===command.offer_id);
      if(!offer||offer.status!=='queued'||offerExpired(offer)||offer.second_quote?.parent_offer_id!==spec.offer_id||quoteRestriction({...store.session(row.scope).state,source:{provider:offer.provider},verified_show:offer.show},cfg))return false;
      text=secondOfferText(offer,cfg);
    }
    return now()>=due&&now()-due<=300000&&command.text===text&&await eligible(row,spec,cfg,{sending:true,secondaryOfferId:row.kind==='second_quote'?command.offer_id:null})===true;
  }
  function current(command,cfg){
    const row=store.db.prepare("SELECT * FROM feature_reminders WHERE id=? AND command_id=? AND status='queued'").get(command.reminder_id,command.id);
    if(!row)return false;
    const spec=JSON.parse(row.spec),session=store.session(row.scope);
    if(!session||session.human||!receptionAllowed(session.identity,cfg)||cfg.channel_reception?.reply_mode==='仅报价卡片'||!same(reminderPolicy(cfg)[row.kind],spec.policy))return false;
    if(store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running') LIMIT 1").get(row.scope))return false;
    if(spec.lp_job_id&&!ticketEvidence(store,row.scope,{lp_job_id:spec.lp_job_id},{requireDelivery:true}))return false;
    return true;
  }
  return {registerOffer,registerTicket,tick,authorize,current};
}
