import {freshOrder} from './order-context.mjs';
import {enrollFreshFulfillment,freshFulfillmentAllowed} from './fresh-fulfillment.mjs';
// Signed server-to-server manual issuance. Never creates or pays supplier orders.
import {createHash} from 'node:crypto';
import {checkIdentity} from './store.mjs';
import {verifiedTicketPayment} from './feature-policy.mjs';
import {ensureOrderEvents,afterSaleHeld} from './order-ownership.mjs';
import {pddWandaProof} from './pdd-wanda-proof.mjs';
import {receptionAllowed} from './operator-policy.mjs';
import {ledgerSnapshot} from './ledger.mjs';

const canonical=value=>JSON.stringify(value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(k=>[k,JSON.parse(canonical(value[k]))])):Array.isArray(value)?value.map(v=>JSON.parse(canonical(v))):value);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
const same=(a,b)=>canonical(a)===canonical(b);
const deliveryStatus=(command,received)=>command?.status==='succeeded'
  ? JSON.parse(command.receipt||'{}').message_id?'SENT':'UNKNOWN'
  : command?.status==='unknown'?'UNKNOWN'
  : ['failed','cancelled'].includes(command?.status)?'FAILED'
  : command?'QUEUED':received?'RECEIVED':'NOT_RECEIVED';
// Queue projection only: supplier links never override official completion or delivery ACKs.
export function awaitingIssuance(facts,bound,command,show,now=Date.now()){
 return facts?.status===2&&deliveryStatus(command,!!bound?.image_hash)!=='SENT'&&!!(bound||show?.start_time_ms>now);
}
export const issuanceOrderId=(identity,number)=>'runtime:order:'+hash([identity,number]);
const quoteId=(offer,option)=>'runtime:quote:'+hash([offer.offer_id,option.label]);
const validImage=value=>{
  if(typeof value!=='string'||value.length>7*1024*1024||!value||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw Error('INVALID_QR_IMAGE');
  const png=Buffer.from(value,'base64');
  if(png.length>5*1024*1024||png.toString('base64')!==value||png.length<33||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||png.subarray(12,16).toString()!=='IHDR'||!png.readUInt32BE(16)||!png.readUInt32BE(20)||png.readUInt32BE(16)>20000||png.readUInt32BE(20)>20000)throw Error('INVALID_QR_IMAGE');
  return hash(value);
};

export function createIssuanceHandoff({store,refreshOrder,channelSettings=async()=>null,deliveryEnabled=()=>false,notificationSettings=async()=>({}),shippingEnabled=async()=>false,guideSettings=async()=>null,onDeduction=async()=>{throw Error('DEDUCTION_NOT_CONFIGURED');}}){
  ensureOrderEvents(store);
  store.db.exec(`CREATE TABLE IF NOT EXISTS issuance_bindings(order_id TEXT PRIMARY KEY,scope TEXT NOT NULL,contract TEXT NOT NULL,binding TEXT NOT NULL,wanda_id TEXT UNIQUE NOT NULL,image_hash TEXT,image_data TEXT,command_id TEXT,updated INTEGER NOT NULL);`);
  store.db.exec(`CREATE TABLE IF NOT EXISTS cancelled_issuance_bindings(wanda_id TEXT PRIMARY KEY,order_id TEXT NOT NULL,scope TEXT NOT NULL,binding TEXT NOT NULL,updated INTEGER NOT NULL);`);
  let workbenchRefs=new Map();

  function workbenchReference(id){
    const previous=workbenchRefs.get(id);
    if(previous)return previous;

    // A cold lookup inspects order identifiers only. The ledger is rebuilt for
    // one exact order after its reference has been checked.
    const native='SELECT scope,order_id FROM order_facts';
    const tableExists=store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='manual_order_observations'").get();
    const references=tableExists?native+' UNION SELECT scope,order_id FROM manual_order_observations':native;
    const rows=store.db.prepare('SELECT r.scope,r.order_id,s.identity FROM ('+references+') r JOIN sessions s ON s.scope=r.scope');
    for(const row of rows.iterate()){
      const identity=JSON.parse(row.identity);
      try{if(checkIdentity(identity)!==row.scope)continue;}catch{continue;}
      if(issuanceOrderId(identity,row.order_id)===id)return {scope:row.scope,number:row.order_id};
    }
    return null;
  }

  function workbenchOrder(id){
    const reference=workbenchReference(id);
    if(!reference)return null;
    const {scope,number}=reference;
    const session=store.session(scope);
    if(!session||checkIdentity(session.identity)!==scope||issuanceOrderId(session.identity,number)!==id)return null;
    const row=ledgerSnapshot(store,scope,number).orders.find(item=>item.order_id===number);
    if(!row)return null;
    const entry={scope,identity:session.identity,row};
    let verified;
    try{verified=contract(entry);}catch{return null;}
    const binding=bindingRow(id);
    const sent=binding?.command_id
      ?store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(binding.command_id,scope)
      :null;
    return awaitingIssuance(row.facts,binding,sent,verified.show)?projection(entry,verified):null;
  }

  function find(id){
    for(const session of store.db.prepare('SELECT scope,identity FROM sessions').all()){
      const identity=JSON.parse(session.identity);try{checkIdentity(identity);}catch{continue;}
      const row=store.ledgerSnapshot(session.scope).orders.find(o=>issuanceOrderId(identity,o.order_id)===id);
      if(row)return {scope:session.scope,identity,row};
    }
    throw Error('ORDER_OUTSIDE_SCOPE');
  }
  function contract(x){
    const {row,identity}=x,{offer,option,facts,operation}=row;
    if(afterSaleHeld(store,x.scope,row.order_id)||facts?.after_sale_pending===true)throw Error('ORDER_AFTER_SALE_REVIEW_REQUIRED');
    if(!offer||offer.provider!=='wanda'||!option)throw Error('PAYMENT_QUOTE_LINK_UNVERIFIED');
    const proof=identity.platform==='pinduoduo'?pddWandaProof(store,identity,row.order_id):null;
    if(proof?!same(proof.offer,offer)||!same(proof.option,option):!operation||operation.status!=='succeeded'||operation.receipt?.status!=='succeeded'||operation.receipt.order_id!==row.order_id||operation.receipt.amount_cents!==option.total_price_cents)throw Error('PAYMENT_QUOTE_LINK_UNVERIFIED');
    if(!same(facts.identity,identity)||!verifiedTicketPayment(facts,option.total_price_cents)||!Number.isSafeInteger(facts.amount_cents)||facts.amount_cents<=0)throw Error('PLATFORM_PAYMENT_NOT_CONFIRMED');
    if(!Number.isInteger(option.quantity)||option.quantity<1||option.quantity>6||option.names?.length!==option.quantity||option.seat_ids?.length!==option.quantity||new Set(option.names).size!==option.quantity||new Set(option.seat_ids.map(String)).size!==option.quantity||!offer.show?.cinema_id||!Number.isFinite(offer.show.start_time_ms)||!offer.show.film_name||!offer.showtime_id)throw Error('FROZEN_QUOTE_INVALID');
    return {identity,platform_order_id:row.order_id,operation_id:proof?.payment_evidence_id||operation.id,quote_id:quoteId(offer,option),offer_id:offer.offer_id,showtime_id:offer.showtime_id,show:offer.show,seats:option.names,seat_ids:option.seat_ids,quantity:option.quantity,amount_cents:option.total_price_cents,...(proof?{handoff_contract:'customer-runtime-wanda-pdd-v1',payment_evidence_id:proof.payment_evidence_id,source_card_id:proof.source_card_id,purchase_quote_id:proof.purchase_quote_id,reply_consumer_id:proof.reply_consumer_id,epoch:proof.epoch,actual_paid_cents:proof.actual_paid_cents}:{})};
  }
  function bindingRow(id){return store.db.prepare('SELECT * FROM issuance_bindings WHERE order_id=?').get(id);}
  function projection(x,c){
    const id=issuanceOrderId(x.identity,x.row.order_id),b=bindingRow(id);
    return {order_id:id,quote_id:c.quote_id,...x.identity,platform_order_id:c.platform_order_id,provider:'WANDA',handoff_supported:true,handoff_contract:c.handoff_contract||'customer-runtime-wanda-v1',...(c.payment_evidence_id?{payment_evidence_id:c.payment_evidence_id,frozen_offer_id:c.offer_id,source_id:'agent_'+c.source_card_id,purchase_quote_id:c.purchase_quote_id}:{}),payment_verified:true,fulfillment_hold:false,actual_paid_fen:c.actual_paid_cents??c.amount_cents,amount_fen:c.amount_cents,purchase_quantity:c.quantity,ticket_count:c.quantity,cinema:c.show.cinema_name||'',movie:c.show.film_name,show:new Date(c.show.start_time_ms).toISOString(),hall:c.show.hall_name||'',seats:c.seats,provider_identity:{wanda_cinema_id:String(c.show.cinema_id),wanda_showtime_id:String(c.showtime_id)},binding:b?JSON.parse(b.binding):null};
  }
  async function fresh(id,expected){
    let x=find(id),before=contract(x);if(expected&&!same(before,expected))throw Error('ORDER_IDENTITY_CHANGED');
    if(x.identity.platform==='pinduoduo'){const cfg=await channelSettings(x.identity);if(!cfg||cfg.channel_fulfillment_epoch!==before.epoch||!receptionAllowed(x.identity,cfg)||store.session(x.scope)?.human)throw Error('PDD_WANDA_ACTIVATION_CHANGED');}
    const facts=await refreshOrder(x.identity,x.row.order_id);
    if(!same(facts.identity,x.identity)||facts.order_id!==x.row.order_id)throw Error('ORDER_IDENTITY_CHANGED');
    store.observeOrder(x.scope,facts);x=find(id);const after=contract(x);
    if(!same(before,after))throw Error('ORDER_CHANGED_RETRY_READ');
    if(!enrollFreshFulfillment(store,x.identity,x.row.order_id,after.operation_id))throw Error('ISSUANCE_ACTIVATION_ORDER_NOT_NEW');
    if(x.identity.platform==='pinduoduo'){
      const cfg=await channelSettings(x.identity);
      if(!cfg||cfg.channel_fulfillment_epoch!==after.epoch||!receptionAllowed(x.identity,cfg)||store.session(x.scope)?.human)throw Error('PDD_WANDA_ACTIVATION_CHANGED');
      x=find(id);if(!same(after,contract(x)))throw Error('ORDER_CHANGED_RETRY_READ');
    }
    if(!freshFulfillmentAllowed(store,x.identity,x.row.order_id,after.operation_id))throw Error('ISSUANCE_ACTIVATION_CHANGED');
    return {x,c:after};
  }
  function candidate(body,c){
    if(body.platform!==undefined&&body.platform!==c.identity.platform||c.identity.platform==='pinduoduo'&&body.platform!=='pinduoduo'||['tenant_id','shop_id','buyer_id','chat_id'].some(k=>body[k]!==c.identity[k])||body.quote_id!==c.quote_id)throw Error('ORDER_IDENTITY_CHANGED');
    const b=body.binding;
    if(!b||typeof b!=='object'||Object.keys(b).sort().join(',')!=='binding_id,phone,quote_id,wanda_order_id'||!Object.values(b).every(v=>typeof v==='string'&&v.length>0&&v.length<=200)||b.quote_id!==c.quote_id||!/^\d{11}$/.test(b.phone))throw Error('BINDING_REQUIRED');
    return b;
  }
  function currentBound(id,b){const saved=bindingRow(id);if(!saved||!same(JSON.parse(saved.binding),b))throw Error('BINDING_CONFLICT');return saved;}
  function cancelledBinding(wandaId){
    return store.db.prepare('SELECT * FROM cancelled_issuance_bindings WHERE wanda_id=?').get(wandaId);
  }
  return {async handle(body){
    if(body.action==='list'){
      const orders=[],platform_orders=[];
      const references=new Map();
      // 已归档的旧单不再出现在待核对列表里（只隐藏，不删除原始事实）。
      store.db.exec('CREATE TABLE IF NOT EXISTS issuance_archived(scope TEXT NOT NULL, order_id TEXT NOT NULL, archived_at INTEGER NOT NULL, PRIMARY KEY(scope,order_id))');
      const archivedOrders=new Set(store.db.prepare('SELECT order_id FROM issuance_archived').all().map(r=>r.order_id));
      for(const session of store.db.prepare('SELECT scope,identity FROM sessions').all()){
        const identity=JSON.parse(session.identity);try{checkIdentity(identity);}catch{continue;}
        for(const row of store.ledgerSnapshot(session.scope).orders){
          let eligible=false;
          try{const x={scope:session.scope,identity,row},c=contract(x),bound=bindingRow(issuanceOrderId(identity,row.order_id));const sent=bound?.command_id?store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(bound.command_id,session.scope):null;if(awaitingIssuance(row.facts,bound,sent,c.show)){
             const order=projection(x,c);
             orders.push(order);
             references.set(order.order_id,{scope:session.scope,number:row.order_id});
             eligible=true;
           }}catch{/* Unverified records cannot authorize supplier creation. */}
          const f=row.facts;
          if(!eligible&&!archivedOrders.has(row.order_id)&&same(f?.identity,identity)&&f.buyer_verified===true&&[2,3,4].includes(f.status)&&Number.isSafeInteger(f.amount_cents)&&f.amount_cents>=0&&Number.isFinite(Date.parse(f.paid_at))){
            platform_orders.push({...identity,order_id:issuanceOrderId(identity,row.order_id),platform_order_id:row.order_id,platform_status:f.status,amount_fen:f.amount_cents,paid_at:f.paid_at,checked_at:f.observed_at,needs_review:true,can_create:false,handoff_supported:false});
          }
        }
      }
      workbenchRefs=references;
      return {ok:true,orders,platform_orders,profiles_pending:false};
    }
    const id=body.order_id;if(typeof id!=='string'||!/^runtime:order:[a-f0-9]{64}$/.test(id))throw Error('ORDER_OUTSIDE_SCOPE');
    if(body.action==='workbench')return {ok:true,order:workbenchOrder(id)};
    if(body.action==='status'){
      find(id);const saved=bindingRow(id),command=saved?.command_id?store.db.prepare('SELECT status,receipt FROM commands WHERE id=?').get(saved.command_id):null;
      const shipped=saved?.command_id?store.db.prepare("SELECT status FROM commands WHERE id=? AND type='ship'").get('ship:'+saved.command_id):null;
      return {ok:true,binding:saved?JSON.parse(saved.binding):null,codes_received:!!saved?.image_hash,qr_received:!!saved?.image_hash,shipping_status:shipped?.status.toUpperCase()||'NOT_QUEUED',message_statuses:command?[command.status.toUpperCase()]:[],delivery_status:deliveryStatus(command,!!saved?.image_hash)};
    }
    if(!['prepare','bind','deliver','deduction','release_cancelled'].includes(body.action))throw Error('INVALID_ACTION');
    const prior=bindingRow(id),expected=prior?JSON.parse(prior.contract):null;
    const {x,c}=await fresh(id,expected);
    if(body.action==='prepare'){if(prior||x.row.facts.status!==2||c.show.start_time_ms<=Date.now())throw Error('ORDER_NOT_DELIVERABLE');return {ok:true,order:projection(x,c)};}
    const b=candidate(body,c);
    if(body.action==='release_cancelled'){
      if(body.wanda_status!==60||x.row.facts.status!==2)throw Error('ORDER_NOT_DELIVERABLE');
      store.db.exec('BEGIN IMMEDIATE');
      try{
        const latest=find(id);
        if(!same(contract(latest),c)||latest.row.facts.status!==2)throw Error('ORDER_CHANGED_RETRY_READ');
        const cancelled=cancelledBinding(b.wanda_order_id);
        if(cancelled){
          if(cancelled.order_id!==id||cancelled.scope!==x.scope||!same(JSON.parse(cancelled.binding),b))throw Error('BINDING_CONFLICT');
        }else{
          const saved=bindingRow(id);
          if(saved){
            if(saved.scope!==x.scope||!same(JSON.parse(saved.binding),b))throw Error('BINDING_CONFLICT');
            if(saved.image_hash||saved.image_data||saved.command_id)throw Error('ISSUANCE_ALREADY_STARTED');
          }else if(store.db.prepare('SELECT 1 FROM issuance_bindings WHERE wanda_id=?').get(b.wanda_order_id)){
            throw Error('BINDING_CONFLICT');
          }
          store.db.prepare('INSERT INTO cancelled_issuance_bindings(wanda_id,order_id,scope,binding,updated) VALUES(?,?,?,?,?)')
            .run(b.wanda_order_id,id,x.scope,JSON.stringify(b),Date.now());
          store.db.prepare('DELETE FROM issuance_bindings WHERE order_id=? AND wanda_id=?').run(id,b.wanda_order_id);
          store.dirty(x.scope);
        }
        store.db.exec('COMMIT');
      }catch(e){store.db.exec('ROLLBACK');throw e;}
      return {ok:true,released:true};
    }
    if(body.action==='deduction'){
      currentBound(id,b);
      if(body.source_order_id!==b.wanda_order_id||body.deduction_basis!=='stored_card_post_points_paid'||!Number.isSafeInteger(body.deduction_cents)||body.deduction_cents<0)throw Error('DEDUCTION_UNVERIFIED');
      await onDeduction(x.identity,{order_id:id,source_order_id:b.wanda_order_id,deduction_cents:body.deduction_cents});
      return {ok:true};
    }
    if(body.action==='bind'){
      if(x.row.facts.status!==2||c.show.start_time_ms<=Date.now())throw Error('ORDER_NOT_DELIVERABLE');
      store.db.exec('BEGIN IMMEDIATE');try{
        const reread=find(id);if(!same(contract(reread),c))throw Error('ORDER_CHANGED_RETRY_READ');
        if(cancelledBinding(b.wanda_order_id))throw Error('SOURCE_ORDER_CLOSED');
        const saved=bindingRow(id);if(saved&&!same(JSON.parse(saved.binding),b))throw Error('BINDING_CONFLICT');
        store.db.prepare('INSERT OR IGNORE INTO issuance_bindings(order_id,scope,contract,binding,wanda_id,updated) VALUES(?,?,?,?,?,?)').run(id,x.scope,JSON.stringify(c),JSON.stringify(b),b.wanda_order_id,Date.now());
        const result=currentBound(id,b);if(result.wanda_id!==b.wanda_order_id)throw Error('BINDING_CONFLICT');store.dirty(x.scope);store.db.exec('COMMIT');
      }catch(e){store.db.exec('ROLLBACK');throw e;}
      return {ok:true,binding:b};
    }
    currentBound(id,b);const imageHash=validImage(body.image_data),key='issuance-image-'+hash([id,b.binding_id]);
    const reminder_policy=await notificationSettings(x.identity);
    const auto_ship=await shippingEnabled(x.identity);
    const ticket_guide=await guideSettings(x.identity);
    if(!freshFulfillmentAllowed(store,x.identity,x.row.order_id,c.operation_id))throw Error('ISSUANCE_ACTIVATION_CHANGED');
    store.db.exec('BEGIN IMMEDIATE');try{
      if(!same(contract(find(id)),c))throw Error('ORDER_CHANGED_RETRY_READ');
      const saved=currentBound(id,b);if(saved.image_hash&&saved.image_hash!==imageHash)throw Error('QR_IMAGE_CONFLICT');
      store.db.prepare('UPDATE issuance_bindings SET image_hash=?,image_data=?,updated=? WHERE order_id=?').run(imageHash,body.image_data,Date.now(),id);
      if(deliveryEnabled()&&!store.session(x.scope).human){
        store.enqueue(x.scope,c.payment_evidence_id?x.scope+':channel-paid:'+c.payment_evidence_id:key,'image',{identity:x.identity,png:body.image_data,notice_kind:'issuance',issuance_order_id:id,order_id:c.platform_order_id,expected_amount_cents:c.amount_cents,binding_id:b.binding_id,reminder_policy,auto_ship,ticket_guide,...(x.identity.platform==='pinduoduo'?{pdd_issuance_notice_v1:true}:{})},key);
        store.db.prepare('UPDATE issuance_bindings SET command_id=? WHERE order_id=?').run(key,id);
      }
      store.dirty(x.scope);store.db.exec('COMMIT');
    }catch(e){store.db.exec('ROLLBACK');throw e;}
    const queued=bindingRow(id).command_id,receipt=queued?store.db.prepare('SELECT status,receipt FROM commands WHERE id=?').get(queued):null;
    const status=deliveryStatus(receipt,true);
    return {ok:true,accepted:true,delivery_status:status,sent:status==='SENT'};
  },current(command){
    try{
      if(command.notice_kind!=='issuance'||!deliveryEnabled())return false;
      const saved=bindingRow(command.issuance_order_id),x=find(command.issuance_order_id),c=contract(x);
      return !!saved&&saved.scope===x.scope&&saved.command_id===command.id&&saved.image_data===command.png
        &&same(JSON.parse(saved.contract),c)&&same(command.identity,x.identity)&&command.order_id===c.platform_order_id
        &&command.expected_amount_cents===c.amount_cents&&x.row.facts.status===2&&freshOrder(x.row.facts)
        &&!store.session(x.scope)?.human&&!afterSaleHeld(store,x.scope,c.platform_order_id)
        &&freshFulfillmentAllowed(store,x.identity,c.platform_order_id,c.operation_id);
    }catch{return false;}
  },async authorize(command){
    if(command.notice_kind!=='issuance'||!deliveryEnabled())return false;
    try{const saved=currentBound(command.issuance_order_id,{...JSON.parse(bindingRow(command.issuance_order_id).binding)});if(saved.command_id!==command.id||saved.image_data!==command.png||store.session(saved.scope).human)return false;const {x,c}=await fresh(command.issuance_order_id,JSON.parse(saved.contract));return !store.session(x.scope).human&&deliveryEnabled()&&same(command.identity,x.identity)&&command.order_id===c.platform_order_id&&command.expected_amount_cents===c.amount_cents;}catch{return false;}
  }};
}
