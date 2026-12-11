import {freshFulfillmentAllowed} from './fresh-fulfillment.mjs';
import {createHash} from 'node:crypto';
import {pddWandaProof} from './pdd-wanda-proof.mjs';
// Verified ticket-delivery ACKs are required; generating an image or link is not delivery.
import {channelManualHeld,readChannelOrder} from './channel-paid-orders.mjs';
import {scopeKey} from './store.mjs';
import {verifiedTicketPayment} from './feature-policy.mjs';
import {ensureOrderEvents,afterSaleHeld} from './order-ownership.mjs';
import {ticketEvidence,pickupDeliveryEvidence,verifySupplierTicket} from './ticket-evidence.mjs';
import {manuallyDeliveredImage} from './receipt-effects.mjs';
import {manualContractRecord,manualContractCurrent,manualContractEnabled} from './manual-paid-handoff.mjs';
import {readManualPaidOrder} from './manual-paid-order.mjs';
export function createShipping({store,readOrder,business}){
  ensureOrderEvents(store);
  store.db.exec('CREATE TABLE IF NOT EXISTS shipping_preflight_recoveries(command_id TEXT PRIMARY KEY,original_receipt TEXT NOT NULL,original_effect TEXT,created INTEGER NOT NULL);');
  store.db.exec(`CREATE TABLE IF NOT EXISTS issuance_shipping_reconciliations(
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, issuance_order_id TEXT NOT NULL,
    source_command_id TEXT NOT NULL, platform_order_id TEXT NOT NULL,
    amount_cents INTEGER NOT NULL, source_hash TEXT NOT NULL,
    reason TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL)`);
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  function manualSource(command){
    if(!command.lp_job_id)return null;
    const row=store.db.prepare('SELECT operation_id FROM lp_fulfillments WHERE id=? AND scope=? AND platform_order_id=?').get(command.lp_job_id,scopeKey(command.identity),command.order_id);
    const record=row&&manualContractRecord(store,command.identity,row.operation_id);
    return record?{...record,operation_id:row.operation_id}:null;
  }
  function paid(command,facts){
    const manual=manualSource(command);
    return manual?manualContractCurrent(store,command.identity,manual.operation_id,{jobId:command.lp_job_id})&&facts.status===2&&facts.paid===true&&!facts.unpaid&&!facts.after_sale_pending&&facts.amount_cents===command.expected_amount_cents:verifiedTicketPayment(facts,command.expected_amount_cents);
  }
  function manualFacts(command){
    if(!manualSource(command))return null;
    try{return readManualPaidOrder(store,command.identity,command.order_id);}catch(error){if(command.identity.platform==='pinduoduo'&&error.message==='MANUAL_PAID_OBSERVATION_STALE')throw Error('PDD_ORDER_REFRESH_REQUIRED');throw error;}
  }
  function issuanceSource(command,scope,allowHistorical=false){
    const row=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type='image' AND status='succeeded'").get(command.source_command_id,scope);
    if(!row||!JSON.parse(row.receipt||'{}').message_id)return null;
    const body=JSON.parse(row.body),saved=store.db.prepare('SELECT * FROM issuance_bindings WHERE order_id=? AND scope=?').get(command.issuance_order_id,scope);
    if(!saved||saved.command_id!==row.id||body.notice_kind!=='issuance'||body.png!==saved.image_data||body.binding_id!==JSON.parse(saved.binding).binding_id)return null;
    const contract=JSON.parse(saved.contract);
    if(!['xianyu','pinduoduo'].includes(contract.identity?.platform)||scopeKey(contract.identity)!==scope||scopeKey(body.identity)!==scope||scopeKey(command.identity)!==scope||body.order_id!==contract.platform_order_id||command.order_id!==contract.platform_order_id||body.issuance_order_id!==saved.order_id||body.expected_amount_cents!==contract.amount_cents||command.expected_amount_cents!==contract.amount_cents||!Number.isSafeInteger(contract.amount_cents)||contract.amount_cents<=0)return null;
    if(contract.identity.platform==='pinduoduo'){
      try{const proof=pddWandaProof(store,contract.identity,contract.platform_order_id);if(contract.handoff_contract!=='customer-runtime-wanda-pdd-v1'||proof.payment_evidence_id!==contract.payment_evidence_id||proof.source_card_id!==contract.source_card_id||proof.actual_paid_cents!==contract.actual_paid_cents||proof.epoch!==contract.epoch)return null;}catch{return null;}
    }
    const source_hash=digest([row.body,row.receipt,saved.contract,saved.binding,saved.wanda_id,saved.image_hash,saved.image_data]);
    if(body.auto_ship!==true&&!allowHistorical){
      const audit=store.db.prepare("SELECT * FROM issuance_shipping_reconciliations WHERE id=? AND scope=? AND state='AUTHORIZED'").get(command.issuance_reconciliation_id??'',scope);
      if(!audit||audit.id!=='ship:'+row.id||audit.issuance_order_id!==saved.order_id||audit.source_command_id!==row.id||audit.platform_order_id!==command.order_id||audit.amount_cents!==contract.amount_cents||audit.source_hash!==source_hash)return null;
    }
    return {contract,source_hash};
  }
  function source(command,scope){
    const manual=manualSource(command);
    if(afterSaleHeld(store,scope,command.order_id)||(manual?!manualContractCurrent(store,command.identity,manual.operation_id,{jobId:command.lp_job_id}):!freshFulfillmentAllowed(store,command.identity,command.order_id)))return null;
    if(command.lp_job_id){
      const image=ticketEvidence(store,scope,{lp_job_id:command.lp_job_id},{requireDelivery:true});
      const pickup=command.identity.platform==='pinduoduo'?pickupDeliveryEvidence(store,scope,{lp_job_id:command.lp_job_id}):null;
      const evidence=[image,pickup].find(e=>e?.source_command_id===command.source_command_id);
      if((evidence?.delivery_kind==='pickup')!==(command.delivery_kind==='lp_pickup'))return null;
      if(command.identity.platform==='pinduoduo'&&evidence?.source_body?.shipping_policy!==(evidence?.delivery_kind==='pickup'?'pdd-lp-notice-ack-v1':'pdd-lp-image-ack-v1'))return null;
      if(!evidence||evidence.source_command_id!==command.source_command_id||evidence.source_body?.auto_ship!==true||evidence.platform_order_id!==command.order_id||evidence.amount_cents!==command.expected_amount_cents)return null;
      return evidence;
    }
    return issuanceSource(command,scope)?.contract||null;
  }
  function afterDelivery(scope,eventId,body,id){
    if(body.auto_ship!==true||store.session(scope)?.human)return;
    const command={identity:body.identity,source_command_id:id,...(body.notice_kind==='lp_ready'?{delivery_kind:'lp_pickup'}:{}),...(body.lp_job_id?{lp_job_id:body.lp_job_id}:{issuance_order_id:body.issuance_order_id}),order_id:body.order_id,expected_amount_cents:body.expected_amount_cents};
    const evidence=source(command,scope);if(!evidence)return;
    // A job has one shipment even if both its pickup texts and ticket image ACK.
    const key=body.lp_job_id?'ship:'+body.lp_job_id:'ship:'+id;
    if(body.lp_job_id){
      store.db.exec('BEGIN IMMEDIATE');try{
        const previous=store.db.prepare("SELECT id FROM commands WHERE type='ship' AND json_extract(body,'$.identity.platform')=? AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.order_id')=?").get(body.identity.platform,body.identity.tenant_id,body.identity.shop_id,body.order_id);
        if(!previous){
          if(evidence.delivery_kind==='pickup'){
            const job=store.db.prepare('SELECT operation_id FROM lp_fulfillments WHERE id=? AND scope=?').get(body.lp_job_id,scope);
            eventId=manualContractRecord(store,body.identity,job.operation_id)?.delivery_event_id||scope+':channel-paid:'+job.operation_id;
          }
          const manual=manualSource(command);
          store.enqueue(scope,manual?.delivery_event_id||(body.identity.platform==='pinduoduo'?eventId:key),'ship',command,key);
        }
        store.db.exec('COMMIT');
      }catch(error){store.db.exec('ROLLBACK');throw error;}
      return;
    }
    const previous=store.db.prepare('SELECT * FROM commands WHERE id=?').get(key);
    const parent=store.db.prepare('SELECT type,body,receipt FROM commands WHERE id=?').get(id);
    let recoveryFacts;try{if(previous&&body.identity.platform==='pinduoduo')recoveryFacts=readChannelOrder(store,body.identity,body.order_id);}catch{}
    if(previous&&body.identity.platform==='pinduoduo'&&previous.type==='ship'&&previous.scope===scope&&previous.status==='failed'&&
      previous.receipt===JSON.stringify({status:'failed',code:'CHANNEL_SEND_NOT_ALLOWED'})&&parent?.receipt&&manuallyDeliveredImage(parent,JSON.parse(parent.receipt))&&
      recoveryFacts?.status===2&&recoveryFacts.after_sale_pending!==true&&verifiedTicketPayment(recoveryFacts,body.expected_amount_cents)&&
      previous.event_id===scope+':channel-paid:'+evidence.payment_evidence_id&&JSON.stringify(JSON.parse(previous.body))===JSON.stringify(command)&&
      !store.db.prepare('SELECT 1 FROM shipping_preflight_recoveries WHERE command_id=?').get(key)){
      // This error is persisted only before a wire is returned to the adapter.
      // Preserve it and permit one operator-manual-ACK recovery, never UNKNOWN.
      store.db.exec('BEGIN IMMEDIATE');try{
        const other=store.db.prepare("SELECT 1 FROM commands WHERE type='ship' AND id!=? AND status IN ('pending','running','unknown','succeeded') AND json_extract(body,'$.identity.platform')=? AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.order_id')=?").get(key,body.identity.platform,body.identity.tenant_id,body.identity.shop_id,body.order_id);
        if(other||store.session(scope)?.human||!source(command,scope))throw Error('SHIP_PREFLIGHT_RECOVERY_CONTEXT_CHANGED');
        const oldEffect=store.db.prepare('SELECT * FROM receipt_effects WHERE command_id=?').get(key);
        store.db.prepare('INSERT INTO shipping_preflight_recoveries VALUES(?,?,?,?)').run(key,previous.receipt,oldEffect?JSON.stringify(oldEffect):null,Date.now());
        const changed=store.db.prepare("UPDATE commands SET status='pending',receipt=NULL WHERE id=? AND status='failed' AND receipt=? AND body=?").run(key,previous.receipt,previous.body);
        if(changed.changes!==1)throw Error('SHIP_PREFLIGHT_RECOVERY_CONTEXT_CHANGED');
        store.db.prepare('DELETE FROM receipt_effects WHERE command_id=?').run(key);
        store.db.exec('COMMIT');
      }catch(error){store.db.exec('ROLLBACK');throw error;}
      return;
    }
    store.enqueue(scope,body.identity.platform==='pinduoduo'?scope+':channel-paid:'+evidence.payment_evidence_id:'ship:'+id,'ship',command,key);
  }
  async function authorize(command,cfg){
    if(cfg.features?.order_ship?.auto_ship!==true)return false;
    if(command.lp_job_id&&cfg.liangpiao_auto_ship!==true)return false;
    const scope=scopeKey(command.identity);
    if(store.session(scope)?.human||!source(command,scope))return false;
    if(command.lp_job_id&&!await verifySupplierTicket(source(command,scope),business))return false;
    let facts=manualSource(command)&&command.identity.platform!=='xianyu'?manualFacts(command):await readOrder(command.identity,command.order_id);
    if(manualSource(command))facts=manualFacts(command);
    return cfg.features?.order_ship?.auto_ship===true&&(!command.lp_job_id||cfg.liangpiao_auto_ship===true)&&facts.identity&&scopeKey(facts.identity)===scope&&facts.order_id===command.order_id&&facts.after_sale_pending!==true&&paid(command,facts)&&!store.session(scope)?.human&&!!source(command,scope);
  }
  function current(command,cfg){
    const scope=scopeKey(command.identity);
    if(cfg.features?.order_ship?.auto_ship!==true||command.lp_job_id&&cfg.liangpiao_auto_ship!==true||store.session(scope)?.human||!source(command,scope))return false;
    const manual=manualSource(command);
    if(manual){
      if(command.identity.platform==='pinduoduo'&&channelManualHeld(store,scope))return false;
      return manualContractEnabled(store,command.identity,manual.operation_id,cfg,command.lp_job_id);
    }
    if(command.identity.platform!=='pinduoduo')return true;
    if(channelManualHeld(store,scope)||!Number.isFinite(Date.parse(cfg.channel_fulfillment_epoch)))return false;
    if(command.issuance_order_id){try{const proof=pddWandaProof(store,command.identity,command.order_id),facts=readChannelOrder(store,command.identity,command.order_id);return proof.epoch===cfg.channel_fulfillment_epoch&&!facts.after_sale_pending&&verifiedTicketPayment(facts,command.expected_amount_cents);}catch{return false;}}
    const job=store.db.prepare('SELECT operation_id FROM lp_fulfillments WHERE id=? AND scope=? AND platform_order_id=?').get(command.lp_job_id,scope,command.order_id);
    const payment=job&&store.db.prepare('SELECT scope,order_id,body FROM channel_payment_evidence WHERE id=?').get(job.operation_id);
    if(!payment||payment.scope!==scope||payment.order_id!==command.order_id||JSON.parse(payment.body).epoch!==cfg.channel_fulfillment_epoch)return false;
    try{const facts=readChannelOrder(store,command.identity,command.order_id);return facts.identity&&scopeKey(facts.identity)===scope&&facts.order_id===command.order_id&&!facts.after_sale_pending&&verifiedTicketPayment(facts,command.expected_amount_cents);}catch{return false;}
  }
  async function reconcileIssuance(scope,id,cfg,reason){
    if(typeof reason!=='string'||!reason.trim()||reason.length>1000)throw Error('SHIP_RECONCILIATION_REASON_REQUIRED');
    const saved=store.db.prepare('SELECT * FROM issuance_bindings WHERE order_id=? AND scope=?').get(id,scope);
    if(!saved)throw Error('SHIP_RECONCILIATION_BINDING_REQUIRED');
    const contract=JSON.parse(saved.contract),identity=contract.identity,session=store.session(scope);
    if(identity?.platform!=='xianyu'||scopeKey(identity)!==scope||!session||scopeKey(session.identity)!==scope)throw Error('SHIP_RECONCILIATION_SCOPE_MISMATCH');
    const key='ship:'+saved.command_id;
    const command={identity,source_command_id:saved.command_id,issuance_order_id:id,order_id:contract.platform_order_id,expected_amount_cents:contract.amount_cents,issuance_reconciliation_id:key};
    const evidence=issuanceSource(command,scope,true);
    if(!evidence)throw Error('SHIP_RECONCILIATION_ACK_REQUIRED');
    if(cfg.features?.order_ship?.auto_ship!==true||session.human||afterSaleHeld(store,scope,command.order_id))throw Error('SHIP_RECONCILIATION_NOT_ALLOWED');
    const otherShipment=()=>store.db.prepare("SELECT id FROM commands WHERE type='ship' AND json_extract(body,'$.identity.platform')=? AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.order_id')=? AND id!=? AND status IN ('pending','running','unknown','succeeded')").get(identity.platform,identity.tenant_id,identity.shop_id,command.order_id,key);
    if(otherShipment())throw Error('SHIP_RECONCILIATION_OTHER_SHIPMENT');
    const existing=store.db.prepare('SELECT * FROM commands WHERE id=?').get(key);
    if(existing){
      const old=JSON.parse(existing.body);
      if(existing.scope!==scope||existing.type!=='ship'||old.source_command_id!==saved.command_id||old.issuance_order_id!==id||old.order_id!==command.order_id||old.expected_amount_cents!==command.expected_amount_cents||!source(old,scope))throw Error('SHIP_RECONCILIATION_CONFLICT');
      return {id:key,status:existing.status,duplicate:true};
    }
    const config=await business(identity,'config',{}),latest=config.values||config;
    if(latest.features?.order_ship?.auto_ship!==true)throw Error('SHIP_RECONCILIATION_NOT_ALLOWED');
    const facts=await readOrder(identity,command.order_id);
    if(!facts.identity||scopeKey(facts.identity)!==scope||facts.order_id!==command.order_id||facts.after_sale_pending===true||!verifiedTicketPayment(facts,command.expected_amount_cents))throw Error('SHIP_RECONCILIATION_ORDER_UNVERIFIED');
    store.db.exec('BEGIN IMMEDIATE');
    try{
      if(store.session(scope)?.human||afterSaleHeld(store,scope,command.order_id)||otherShipment()||issuanceSource(command,scope,true)?.source_hash!==evidence.source_hash)throw Error('SHIP_RECONCILIATION_CONTEXT_CHANGED');
      const raced=store.db.prepare('SELECT * FROM commands WHERE id=?').get(key);
      if(raced){
        if(raced.scope!==scope||raced.body!==JSON.stringify(command))throw Error('SHIP_RECONCILIATION_CONFLICT');
        store.db.exec('COMMIT');return {id:key,status:raced.status,duplicate:true};
      }
      const state=[3,4].includes(facts.status)?'ALREADY_SHIPPED':'AUTHORIZED';
      store.db.prepare('INSERT OR IGNORE INTO issuance_shipping_reconciliations VALUES(?,?,?,?,?,?,?,?,?,?)').run(key,scope,id,saved.command_id,command.order_id,command.expected_amount_cents,evidence.source_hash,reason.trim(),state,Date.now());
      const audit=store.db.prepare('SELECT * FROM issuance_shipping_reconciliations WHERE id=?').get(key);
      if(audit.scope!==scope||audit.source_hash!==evidence.source_hash||audit.state!==state)throw Error('SHIP_RECONCILIATION_CONFLICT');
      if(state==='AUTHORIZED')store.enqueue(scope,key,'ship',command,key);
      store.db.exec('COMMIT');
      return {id:key,status:state==='ALREADY_SHIPPED'?'already_shipped':'pending'};
    }catch(error){store.db.exec('ROLLBACK');throw error;}
  }
  return {afterDelivery,authorize,current,reconcileIssuance,manualFacts};
}
