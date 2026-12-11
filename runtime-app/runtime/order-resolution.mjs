import {xianyuShopAllowed} from './xianyu-shops.mjs';
// Refund decisions and exceptional delivery use their own durable permission.
// A refund hold is never removed by this module.
import {createHash} from 'node:crypto';
import {scopeKey,trialIdentity} from './store.mjs';
import {ensureOrderEvents} from './order-ownership.mjs';
import {receptionAllowed} from './operator-policy.mjs';

const wire=v=>JSON.stringify(v&&typeof v==='object'?Array.isArray(v)?v.map(x=>JSON.parse(wire(x))):Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,JSON.parse(wire(v[k]))])):v);
const hash=v=>createHash('sha256').update(wire(v)).digest('hex');
const parse=(v,fallback={})=>v?JSON.parse(v):fallback;
const same=(a,b)=>wire(a)===wire(b);
const owned=xianyuShopAllowed;
const pendingCancel=new Set(['QUEUED','SUBMITTING','UNKNOWN','VERIFYING']);
const safeMoney=n=>Number.isSafeInteger(n)&&n>0;
const weekdays=['周日','周一','周二','周三','周四','周五','周六'];
const sqlExists=(store,name)=>!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function policy(cfg){return {refund:cfg.features?.order_refund||{},ship:cfg.features?.order_ship||{}};}
function withinWindow(p,at){
 const d=new Date(at+8*3600000),day=weekdays[d.getUTCDay()],clock=d.toISOString().slice(11,19);
 const {weekdays:days,time_start:rawStart,time_end:rawEnd}=p.refund;
 const valid=t=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(t);
 if(!Array.isArray(days)||!days.includes(day)||!valid(rawStart)||!valid(rawEnd))return false;
 const start=rawStart.length===5?rawStart+':00':rawStart,end=rawEnd.length===5?rawEnd+':59':rawEnd;
 return rawStart===rawEnd|| (start<end?clock>=start&&clock<=end:clock>=start||clock<=end);
}
function imageValid(png){
 if(typeof png!=='string'||!png||png.length>7*1024*1024)return false;
 const b=Buffer.from(png,'base64');return b.length<=5*1024*1024&&b.length>=24&&b.toString('base64')===png&&b.subarray(0,8).toString('hex')==='89504e470d0a1a0a';
}

export function createOrderResolution({store,business,readOrder,readRefund,readVirtualOrder=()=>null,now=()=>Date.now(),deliveryEnabled=()=>false}){
 ensureOrderEvents(store);
 store.db.exec(`CREATE TABLE IF NOT EXISTS order_resolution_jobs(
 id TEXT PRIMARY KEY,scope TEXT NOT NULL,identity TEXT NOT NULL,event_id TEXT NOT NULL UNIQUE,event_digest TEXT NOT NULL,
 order_id TEXT NOT NULL,refund_order_id TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,
 policy TEXT,policy_hash TEXT,due_at INTEGER NOT NULL,phase TEXT NOT NULL,
 operation_id TEXT,source_hash TEXT,job_id TEXT,binding_id TEXT,amount_cents INTEGER,
 reason TEXT,decision_type TEXT,command_id TEXT,image_command_id TEXT,ship_command_id TEXT,
 refund_proof TEXT,order_proof TEXT,ticket_proof TEXT,updated_at INTEGER NOT NULL,
 UNIQUE(scope,refund_order_id));`);
 let busy=false;
 const get=id=>store.db.prepare('SELECT * FROM order_resolution_jobs WHERE id=?').get(id);
 // Virtual-goods rows share the same durable table but never use the refund or
 // ticket-evidence fields. The policy kind is the only discriminator.
 const virtualPolicy=row=>{const p=parse(row?.policy);return p?.kind==='virtual_goods'?{...p,reply_consumer_id:p.reply_consumer_id}:null;};
 function update(id,patch){
  const allowed=new Set(['enabled','policy','policy_hash','due_at','phase','operation_id','source_hash','job_id','binding_id','amount_cents','reason','decision_type','command_id','image_command_id','ship_command_id','refund_proof','order_proof','ticket_proof']);
  if(Object.keys(patch).some(k=>!allowed.has(k)))throw Error('RESOLUTION_PATCH_INVALID');
  store.db.prepare('UPDATE order_resolution_jobs SET '+Object.keys(patch).map(k=>k+'=?').join(',')+',updated_at=? WHERE id=?').run(...Object.values(patch),now(),id);
  store.dirty(get(id).scope);
 }
 function source(row){
  const linked=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(row.scope,row.order_id);
  const command=linked?store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type IN ('reprice','payment_contract')").get(linked.operation_id,row.scope):store.db.prepare("SELECT * FROM commands WHERE scope=? AND type IN ('reprice','payment_contract') AND json_extract(body,'$.order_id')=? ORDER BY rowid DESC LIMIT 1").get(row.scope,row.order_id);
  if(!command)return null;
  const body=parse(command.body),identity=parse(row.identity);
  if(!same(body.identity,identity)||body.order_id!==row.order_id||['pending','running','unknown'].includes(command.status))return null;
  return {...command,body,receipt:parse(command.receipt),hash:hash([command.id,body])};
 }
 function jobFor(row){return sqlExists(store,'lp_fulfillments')?store.db.prepare('SELECT * FROM lp_fulfillments WHERE scope=? AND platform_order_id=?').get(row.scope,row.order_id):null;}
 function bindingFor(row){
  if(!sqlExists(store,'issuance_bindings'))return null;
  const rows=store.db.prepare('SELECT * FROM issuance_bindings WHERE scope=? AND json_extract(contract,\'$.platform_order_id\')=?').all(row.scope,row.order_id);
  return rows.length===1?rows[0]:null;
 }
 function cancelSettled(row){
  if(!sqlExists(store,'lp_intercepts'))return true;
  const cancel=store.db.prepare('SELECT state FROM lp_intercepts WHERE scope=? AND order_id=?').get(row.scope,row.order_id);
  return !cancel||!pendingCancel.has(cancel.state);
 }
 function priorDecisionSettled(row){
  const other=store.db.prepare("SELECT c.status FROM order_resolution_jobs r JOIN commands c ON c.id=r.command_id AND c.scope=r.scope WHERE r.scope=? AND r.order_id=? AND r.id!=? AND c.status IN ('pending','running','unknown') LIMIT 1").get(row.scope,row.order_id,row.id);
  return !other;
 }
 function current(row,cfg){
  const who=parse(row.identity),session=store.session(row.scope),hold=store.db.prepare('SELECT * FROM order_after_sale WHERE scope=? AND order_id=? AND active=1').get(row.scope,row.order_id);
  const event=store.db.prepare('SELECT * FROM platform_order_events WHERE id=? AND scope=?').get(row.event_id,row.scope);
  const src=source(row);
  const latestEvent=hold&&store.db.prepare('SELECT * FROM platform_order_events WHERE id=? AND scope=?').get(hold.event_id,row.scope);
  const refusedDigest=createHash('sha256').update(JSON.stringify(['order.refund.refused',row.order_id,row.refund_order_id])).digest('hex');
  const sameRefund=hold?.refund_order_id===row.refund_order_id&&(hold.event_id===row.event_id||row.decision_type==='refund_refuse'&&latestEvent?.event_type==='order.refund.refused'&&latestEvent.digest===refusedDigest);
  return row.enabled===1&&priorDecisionSettled(row)&&owned(who)&&session&&!session.human&&same(session.identity,who)&&receptionAllowed(who,cfg)
   &&hash(policy(cfg))===row.policy_hash&&sameRefund
   &&event?.event_type==='order.refund.applied'&&event.digest===row.event_digest
   &&src?.id===row.operation_id&&src.hash===row.source_hash;
 }
 function freshOrder(row,facts,completedRefund=false){
  const who=parse(row.identity),age=now()-Date.parse(facts?.observed_at||'');
  return same(facts?.identity,who)&&facts.order_id===row.order_id&&facts.buyer_verified===true&&(completedRefund||[2,3,4].includes(facts.status)&&(facts.paid===true||[3,4].includes(facts.status)))
   &&safeMoney(facts.amount_cents)&&Number.isFinite(Date.parse(facts.paid_at))&&Date.parse(facts.paid_at)<=now()
   &&Number.isFinite(age)&&age>=0&&age<30000;
 }
 function freshRefund(row,refund,facts,status){
  const who=parse(row.identity),age=now()-Date.parse(refund?.observedAt||'');
  const fee=refund?.applyRefundFee,actual=refund?.refundFee;
  return refund?.refundOrderId===row.refund_order_id&&refund.orderId===row.order_id&&refund.accountUnb===who.shop_id
   &&refund.buyerId===who.buyer_id&&refund.tenantId===who.tenant_id&&refund.buyerVerified===true
   &&refund.refundStatus===status&&typeof fee==='string'&&/^\d+$/.test(fee)&&Number(fee)===facts.amount_cents
   &&(status===5?typeof actual==='string'&&/^\d+$/.test(actual)&&Number(actual)===facts.amount_cents:actual===null||typeof actual==='string'&&/^0+$/.test(actual))
   &&Number.isFinite(age)&&age>=0&&age<30000;
 }
 async function facts(row,status){
  const who=parse(row.identity),order=await readOrder(who,row.order_id),refund=await readRefund(who,row.refund_order_id);
  if(!freshOrder(row,order)||!freshRefund(row,refund,order,status))return null;
  return {order,refund};
 }
 async function ticket(row){
  if(!cancelSettled(row))return null;
  const job=jobFor(row);
  if(job){
   if(job.operation_id!==row.operation_id||!job.supplier_order_no||job.attempted_at===null||['UNKNOWN','SUBMITTING'].includes(job.state))return null;
   const value=await business(parse(row.identity),'lp_poll',{job_id:job.id});
   const contract=parse(job.contract),codes=value?.ticket_codes,seats=value?.actual_seats;
   if(value?.status!=='ticketed'||value.order_no!==job.supplier_order_no||!Array.isArray(codes)||!codes.length||codes.some(c=>typeof c!=='string'||!c.trim())||!Array.isArray(seats)||seats.length!==contract.quantity||new Set(seats).size!==seats.length||contract.total_sell_cents!==row.amount_cents)return null;
   return {kind:'lp',id:job.id,value,hash:hash([job.id,job.contract,job.supplier_order_no,value])};
  }
  const bound=bindingFor(row);
  if(!bound||!imageValid(bound.image_data))return null;
  const contract=parse(bound.contract),binding=parse(bound.binding);
  const src=source(row),option=src?.body.frozen_offer?.options?.find(v=>v.label===src.body.option);
  if(!same(contract.identity,parse(row.identity))||contract.operation_id!==row.operation_id||contract.amount_cents!==row.amount_cents||!binding.binding_id
   ||contract.showtime_id!==src.body.frozen_offer?.showtime_id||!same(contract.seats,option?.names)||!same(contract.seat_ids,option?.seat_ids))return null;
  return {kind:'wanda',id:bound.order_id,value:{png:bound.image_data,binding_id:binding.binding_id},hash:hash([bound.contract,bound.binding,bound.image_data])};
 }
 function localTicket(row,proof){
  if(proof.kind==='lp'){
   const job=jobFor(row);
   return job&&['TICKETED','DELIVERED'].includes(job.state)&&job.id===proof.id&&job.operation_id===row.operation_id
    &&hash([job.id,job.contract,job.supplier_order_no,parse(job.result)])===proof.hash;
  }
  const bound=bindingFor(row);
  return bound?.order_id===proof.id&&hash([bound.contract,bound.binding,bound.image_data])===proof.hash;
 }
 function localRefundSnapshot(row){
  const images=store.db.prepare("SELECT id,type,status,body,receipt FROM commands WHERE scope=? AND type IN ('image','ship') AND json_extract(body,'$.order_id')=? ORDER BY id").all(row.scope,row.order_id);
  const cancellation=sqlExists(store,'lp_intercepts')?store.db.prepare('SELECT * FROM lp_intercepts WHERE scope=? AND order_id=? ORDER BY id').all(row.scope,row.order_id):[];
  return hash([jobFor(row)||null,bindingFor(row)||null,images,cancellation]);
 }
 async function refundReason(row){
  if(!cancelSettled(row))return null;
  if(store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='image' AND json_extract(body,'$.order_id')=? AND json_extract(body,'$.notice_kind') IN ('lp_ticket','issuance') AND status NOT IN ('failed','cancelled') LIMIT 1").get(row.scope,row.order_id))return null;
  const job=jobFor(row),bound=bindingFor(row),src=source(row),allowed=parse(row.policy).refund.auto_refund_on||[];
  if(bound)return null;
  if(job){
   if(job.operation_id!==row.operation_id)return null;
   if(['UNKNOWN','SUBMITTING','TICKETED','DELIVERED','DELIVERY_REVIEW'].includes(job.state)||job.image_data)return null;
   if(job.supplier_order_no&&job.attempted_at!==null){
    const live=await business(parse(row.identity),'lp_poll',{job_id:job.id});
    if(live?.status==='closed'&&['LP_SUPPLIER_FAILED','LP_SUPPLIER_REJECTED','LP_SUPPLIER_CANCELLED'].includes(live.code)&&allowed.includes('出票失败'))return '出票失败';
    return null;
   }
   if(job.attempted_at===null&&!job.supplier_order_no&&['QUEUED','PAUSED'].includes(job.state)&&allowed.includes('创建订单失败'))return '创建订单失败';
   return null;
  }
  if(!src)return null;
  if(allowed.includes('校验金额/改价失败')&&(src.status==='failed'||safeMoney(src.body.target_amount_cents)&&src.body.target_amount_cents!==row.amount_cents))return '校验金额/改价失败';
  if(allowed.includes('无有效报价记录')&&!src.body.frozen_offer)return '无有效报价记录';
  return null;
 }
 async function observe(identity,eventId,body){
  if(!owned(identity)||body.event_type!=='order.refund.applied')return false;
  const scope=scopeKey(identity),event=store.db.prepare('SELECT * FROM platform_order_events WHERE id=? AND scope=?').get(eventId,scope);
  const expected=createHash('sha256').update(JSON.stringify([body.event_type,body.order_id,body.refund_order_id])).digest('hex');
  if(!event||event.event_type!==body.event_type||event.digest!==expected)return false;
  const id='resolution:'+hash([scope,body.refund_order_id]);
  const inserted=store.db.prepare("INSERT OR IGNORE INTO order_resolution_jobs(id,scope,identity,event_id,event_digest,order_id,refund_order_id,due_at,phase,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
   .run(id,scope,JSON.stringify(identity),eventId,event.digest,body.order_id,body.refund_order_id,now(),'DISABLED',now());
  if(!inserted.changes)return false;
  let cfg;
  try{cfg=await business(identity,'config',{});}catch{
   store.trace(scope,eventId,{type:'resolution_config_unavailable'});return false;
  }
  const p=policy(cfg),row=get(id),src=source(row);
  const delay=p.refund.delay_seconds;
  if(!src||!receptionAllowed(identity,cfg)||store.session(scope)?.human||!(p.ship.force_ship===true||p.refund.auto_refund_on?.length)||!Number.isInteger(delay)||delay<0||delay>600)return false;
  update(id,{enabled:1,policy:JSON.stringify(p),policy_hash:hash(p),due_at:now()+delay*1000,phase:'WAITING',operation_id:src.id,source_hash:src.hash});
  if(!current(get(id),cfg))update(id,{phase:'SUPERSEDED'});
  return true;
 }
 function decision(row,type,reason){
  const who=parse(row.identity),id='resolution-decision:'+row.id;
  store.db.exec('BEGIN IMMEDIATE');try{
   const r=get(row.id);
   if(r.command_id){store.db.exec('ROLLBACK');return;}
   store.enqueue(row.scope,id,type,{identity:who,resolution_id:row.id,order_id:row.order_id,refund_order_id:row.refund_order_id,expected_amount_cents:row.amount_cents,reason,...(type==='refund_agree'?{remark:reason}:{})},id);
   update(row.id,{command_id:id,decision_type:type,phase:type==='refund_agree'?'REFUND_PENDING':'REFUSE_PENDING',reason});
   store.db.exec('COMMIT');
  }catch(e){store.db.exec('ROLLBACK');throw e;}
 }
 function acknowledged(id,scope){
  const cmd=id&&store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(id,scope);
  return cmd?.status==='succeeded'&&!!parse(cmd.receipt).message_id;
 }
 async function forceDelivery(row){
  const cfg=await business(parse(row.identity),'config',{});
  if(!deliveryEnabled()||!current(row,cfg)||parse(row.policy).ship.force_ship!==true)return update(row.id,{phase:'SUPERSEDED'});
  const proof=await facts(row,6),evidence=proof&&await ticket(row);
  if(!proof||!evidence)return update(row.id,{phase:'REVIEW'});
  const latest=await business(parse(row.identity),'config',{});
  if(!deliveryEnabled()||!current(get(row.id),latest)||!cancelSettled(row))return update(row.id,{phase:'SUPERSEDED'});
  update(row.id,{refund_proof:JSON.stringify(proof.refund),order_proof:JSON.stringify(proof.order),ticket_proof:JSON.stringify(evidence),job_id:evidence.kind==='lp'?evidence.id:null,binding_id:evidence.kind==='wanda'?evidence.id:null});
  const old=evidence.kind==='lp'?jobFor(row):bindingFor(row),originalCommand=evidence.kind==='lp'?old.delivery_command_id:old.command_id;
  if(acknowledged(originalCommand,row.scope))return queueShip(get(row.id));
  if(originalCommand){
   const prior=store.db.prepare('SELECT status FROM commands WHERE id=? AND scope=?').get(originalCommand,row.scope);
   if(prior&&prior.status!=='cancelled'&&prior.status!=='failed')return update(row.id,{phase:'REVIEW'});
  }
  let png;
  if(evidence.kind==='lp'){
   store.db.prepare("UPDATE lp_fulfillments SET state='TICKETED',result=?,updated_at=? WHERE id=? AND scope=?").run(JSON.stringify(evidence.value),now(),evidence.id,row.scope);
   png=(await business(parse(row.identity),'lp_force_render',{job_id:evidence.id,resolution_id:row.id}))?.png;
  }else png=evidence.value.png;
  const last=await business(parse(row.identity),'config',{}),fresh=get(row.id);
  if(!deliveryEnabled()||!imageValid(png)||!current(fresh,last)||!cancelSettled(fresh))return update(row.id,{phase:'REVIEW'});
  const id='resolution-image:'+row.id,body={identity:parse(row.identity),png,resolution_id:row.id,order_id:row.order_id,refund_order_id:row.refund_order_id,expected_amount_cents:row.amount_cents};
  if(evidence.kind==='lp')Object.assign(body,{notice_kind:'lp_ticket',lp_job_id:evidence.id});
  else Object.assign(body,{notice_kind:'issuance',issuance_order_id:evidence.id,binding_id:evidence.value.binding_id});
  store.db.exec('BEGIN IMMEDIATE');try{
   store.enqueue(row.scope,id,'image',body,id);
   if(evidence.kind==='lp')store.db.prepare('UPDATE lp_fulfillments SET image_data=?,delivery_command_id=? WHERE id=? AND scope=?').run(png,id,evidence.id,row.scope);
   else store.db.prepare('UPDATE issuance_bindings SET command_id=? WHERE order_id=? AND scope=?').run(id,evidence.id,row.scope);
   update(row.id,{image_command_id:id,phase:'DELIVERING'});store.db.exec('COMMIT');
  }catch(e){store.db.exec('ROLLBACK');throw e;}
 }
 function virtualNotice(row,reused){
  const p=virtualPolicy(row),who=parse(row.identity);
  const command=row.ship_command_id&&store.db.prepare('SELECT id,status FROM commands WHERE id=? AND scope=?').get(row.ship_command_id,row.scope);
  // The desktop channel keeps the message id, not the scoped events-table key.
  const messageId=row.event_id.slice(row.scope.length+1);
  return {ok:true,accepted:true,reused,event_id:messageId,
   command_ids:command?['agent_'+command.id]:[],
   platform:who.platform,tenant_id:who.tenant_id,shop_id:who.shop_id,buyer_id:who.buyer_id,
   order_id:row.order_id,amount_cents:row.amount_cents,quantity:p.quantity??null,
   rule_id:p.rule?.id??null,reply_consumer_id:p.reply_consumer_id,phase:row.phase};
 }
 // The only entry that creates a virtual-goods resolution. It is called only
 // after the caller has verified one fresh official order observation.
 function startVirtualShipment({identity,facts,rule,content,quantity,reply_consumer_id}){
  const scope=scopeKey(identity),who=typeof facts.identity==='string'?parse(facts.identity):facts.identity;
  if(scope!==scopeKey(who)||!safeMoney(facts.amount_cents)||
    facts.status!==2||facts.paid!==true||facts.unpaid===true||facts.after_sale_pending===true)throw Error('VIRTUAL_GOODS_SHIP_ORDER_NOT_SHIPPABLE');
  const orderId=facts.order_id,amount=facts.amount_cents,at=now();
  const id='resolution:virtual:'+hash([scope,orderId]);
  const existing=get(id);
  if(existing){
   if(existing.phase==='SHIPPED')return virtualNotice(existing,true);
   const command=existing.ship_command_id&&store.db.prepare('SELECT id,status FROM commands WHERE id=? AND scope=?').get(existing.ship_command_id,existing.scope);
   if(command&&!['failed','cancelled'].includes(command.status))return virtualNotice(existing,true);
   throw Error('VIRTUAL_GOODS_SHIP_PREVIOUS_FAILED');
  }
  // Never create a second shipment behind another live ship command for the
  // same order (for example an in-flight ticket/issuance shipment).
  const foreign=store.db.prepare("SELECT id,status FROM commands WHERE scope=? AND type='ship' AND json_extract(body,'$.order_id')=? AND status NOT IN ('failed','cancelled') ORDER BY rowid DESC LIMIT 1").get(scope,orderId);
  if(foreign)throw Error('VIRTUAL_GOODS_SHIP_ORDER_BUSY');

  const messageId='virtual-ship:'+hash([scope,orderId]);
  const eventId=scope+':'+messageId;
  const commandId='resolution-ship:'+id;
  const policy={kind:'virtual_goods',rule,quantity:quantity??null,amount_cents:amount,content,
   observed_at:facts.observed_at,reply_consumer_id};
  const body={identity:who,resolution_id:id,order_id:orderId,refund_order_id:'',expected_amount_cents:amount,
   notice_kind:'force_ship',virtual_goods:true,content,rule_id:rule.id,quantity:quantity??null};
  store.db.exec('BEGIN IMMEDIATE');
  try{
   store.db.prepare('INSERT OR IGNORE INTO events(id,scope,body,digest,status,created) VALUES(?,?,?,?,?,?)')
    .run(eventId,scope,JSON.stringify({identity:who,message:{id:messageId,text:'',reply_consumer_id}}),hash([eventId,orderId,amount]),'completed',at);
   store.db.prepare(`INSERT INTO order_resolution_jobs(id,scope,identity,event_id,event_digest,order_id,refund_order_id,enabled,policy,policy_hash,due_at,phase,amount_cents,updated_at)
    VALUES(?,?,?,?,?,?,?,1,?,?,?,?,?,?)`)
    .run(id,scope,JSON.stringify(who),eventId,hash([eventId,orderId,amount]),orderId,'virtual:'+orderId,JSON.stringify(policy),hash(policy),at,'SHIPPING',amount,at);
   store.enqueue(scope,eventId,'ship',body,commandId);
   store.db.prepare('UPDATE order_resolution_jobs SET ship_command_id=?,updated_at=? WHERE id=?').run(commandId,at,id);
   store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  return virtualNotice(get(id),false);
 }
 function queueShip(row){
  if(!deliveryEnabled())return update(row.id,{phase:'SUPERSEDED'});
  const id='resolution-ship:'+row.id;
  const existing=store.db.prepare("SELECT id,status FROM commands WHERE scope=? AND type='ship' AND json_extract(body,'$.order_id')=? AND status NOT IN ('failed','cancelled') ORDER BY rowid DESC LIMIT 1").get(row.scope,row.order_id);
  if(existing&&existing.id!==id){
   if(existing.status==='succeeded')update(row.id,{ship_command_id:existing.id,phase:'SHIPPING',due_at:now()});
   else update(row.id,{phase:'REVIEW'});
   return;
  }
  store.db.exec('BEGIN IMMEDIATE');try{
   store.enqueue(row.scope,id,'ship',{identity:parse(row.identity),resolution_id:row.id,order_id:row.order_id,refund_order_id:row.refund_order_id,expected_amount_cents:row.amount_cents,notice_kind:'force_ship'},id);
   update(row.id,{ship_command_id:id,phase:'SHIPPING'});store.db.exec('COMMIT');
  }catch(e){store.db.exec('ROLLBACK');throw e;}
 }
 async function reconcile(row){
  const who=parse(row.identity),order=await readOrder(who,row.order_id),refund=await readRefund(who,row.refund_order_id);
  if(freshOrder(row,order,true)&&order.amount_cents===row.amount_cents&&freshRefund(row,refund,order,5))return update(row.id,{phase:'REFUNDED',refund_proof:JSON.stringify(refund),order_proof:JSON.stringify(order)});
  if(!freshOrder(row,order)||order.amount_cents!==row.amount_cents)return update(row.id,{phase:'REVIEW'});
  if(freshRefund(row,refund,order,6)&&row.decision_type==='refund_refuse'){
   update(row.id,{phase:'REFUSED',refund_proof:JSON.stringify(refund),order_proof:JSON.stringify(order)});
   return forceDelivery(get(row.id));
  }
  // A write with a lost receipt is never re-enqueued, including after restart.
  update(row.id,{due_at:now()+30000});
 }
 async function tick(){
  if(busy)return false;busy=true;
  let activeId;
  try{
   const row=store.db.prepare("SELECT * FROM order_resolution_jobs WHERE phase IN ('WAITING','REFUND_PENDING','REFUSE_PENDING','REFUND_UNKNOWN','REFUSE_UNKNOWN','REFUSED','DELIVERING','SHIPPING') AND due_at<=? ORDER BY due_at,updated_at LIMIT 1").get(now());
   if(!row)return false;
   activeId=row.id;
   if(virtualPolicy(row)){
    if(row.phase==='SHIPPING'){await reconcileVirtualShipping(row);return true;}
    return false;
   }
   if(['REFUND_PENDING','REFUSE_PENDING','REFUND_UNKNOWN','REFUSE_UNKNOWN'].includes(row.phase)){await reconcile(row);return true;}
   if(row.phase==='REFUSED'){await forceDelivery(row);return true;}
   if(row.phase==='DELIVERING'){if(acknowledged(row.image_command_id,row.scope))queueShip(row);else update(row.id,{due_at:now()+30000});return true;}
   if(row.phase==='SHIPPING'){await reconcileShipping(row);return true;}
   const who=parse(row.identity),cfg=await business(who,'config',{});
   if(!current(row,cfg))return update(row.id,{phase:'SUPERSEDED'}),true;
   if(!cancelSettled(row))return update(row.id,{due_at:now()+30000}),true;
   const proof=await facts(row,1);
   if(!proof)return update(row.id,{phase:'REVIEW'}),true;
   update(row.id,{amount_cents:proof.order.amount_cents,refund_proof:JSON.stringify(proof.refund),order_proof:JSON.stringify(proof.order)});
   const r=get(row.id),p=parse(r.policy),refundSnapshot=localRefundSnapshot(r),evidence=p.ship.force_ship===true&&deliveryEnabled()?await ticket(r):null;
   const reason=evidence?'出票已完成，已取得有效票证，无法自动同意退款。':withinWindow(p,now())?await refundReason(r):null;
   const latest=await business(who,'config',{});
   if(!current(get(row.id),latest)||!cancelSettled(r))return update(row.id,{phase:'SUPERSEDED'}),true;
   if(evidence){if(!deliveryEnabled())return update(row.id,{phase:'SUPERSEDED'}),true;update(row.id,{ticket_proof:JSON.stringify(evidence)});decision(get(row.id),'refund_refuse',reason);}
   else if(reason){if(localRefundSnapshot(r)!==refundSnapshot)return update(row.id,{phase:'REVIEW'}),true;decision(get(row.id),'refund_agree',reason);}
   else if(!withinWindow(p,now()))update(row.id,{due_at:now()+60000});
   else update(row.id,{phase:'REVIEW'});
   return true;
  }catch(error){
   // Read failures leave the durable intent in place for another read, no write.
   if(activeId)update(activeId,{due_at:now()+30000});
   return false;
  }finally{busy=false;}
 }
 async function reconcileShipping(row){
  const cmd=row.ship_command_id&&store.db.prepare('SELECT status FROM commands WHERE id=? AND scope=?').get(row.ship_command_id,row.scope);
  if(cmd?.status==='failed'||cmd?.status==='cancelled')return update(row.id,{phase:'REVIEW'});
  if(!['succeeded','unknown'].includes(cmd?.status))return update(row.id,{due_at:now()+30000});
  const proof=await facts(row,6),cfg=await business(parse(row.identity),'config',{});
  if(!proof||![3,4].includes(proof.order.status)||!current(row,cfg))return update(row.id,{due_at:now()+30000});
  update(row.id,{phase:'SHIPPED',order_proof:JSON.stringify(proof.order),refund_proof:JSON.stringify(proof.refund)});
  const text=parse(row.policy).ship.force_ship_reply;
  if(deliveryEnabled()&&typeof text==='string'&&text.trim())store.enqueue(row.scope,'resolution-reply:'+row.id,'text',{identity:parse(row.identity),text,resolution_id:row.id,order_id:row.order_id,refund_order_id:row.refund_order_id,notice_kind:'force_ship_reply'},'resolution-reply:'+row.id);
 }
 async function virtualPermits(command,row,policy){
  if(command.type!=='ship'||command.virtual_goods!==true)return false;
  if(scopeKey(command.identity)!==row.scope||!same(command.identity,parse(row.identity))||command.order_id!==row.order_id)return false;
  if(command.id!==row.ship_command_id||row.phase!=='SHIPPING')return false;
  if(!safeMoney(command.expected_amount_cents)||command.expected_amount_cents!==row.amount_cents)return false;
  const saved=store.db.prepare('SELECT * FROM commands WHERE id=? AND scope=?').get(command.id,row.scope);
  if(saved?.status!=='running')return false;
  const body=parse(saved.body);
  if(Object.keys(body).some(k=>!same(body[k],command[k])))return false;
  // The stored observation is refreshed by the entry for each new request. The
  // platform adapter re-reads the live order before writing, so this check only
  // proves the business intent is still the same signed order fact set.
  const facts=readVirtualOrder(parse(row.identity),row.order_id);
  if(!facts||facts.status!==2||facts.paid!==true||facts.unpaid===true||facts.after_sale_pending===true||
    facts.amount_cents!==row.amount_cents)return false;
  if(store.session(row.scope)?.human)return false;
  const cfg=await business(parse(row.identity),'config',{});
  const features=cfg?.features||cfg||{};
  return features.order_ship?.auto_ship===true;
 }
 async function virtualReceipt(command,row,result){
  if(command.id!==row.ship_command_id)return;
  const saved=store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(command.id,row.scope);
  if(!saved||!same(parse(saved.receipt),result))return;
  if(result.status==='succeeded'){
   update(row.id,{phase:'SHIPPED',order_proof:JSON.stringify(result)});
   store.trace(row.scope,row.event_id,{type:'virtual_goods_shipped',command_id:row.ship_command_id,order_id:row.order_id,platform_order_id:result.order_id??null});
  }else if(result.status==='failed'||result.status==='cancelled'){
   update(row.id,{phase:'REVIEW'});
  }else{
   update(row.id,{due_at:now()+30000});
  }
 }
 async function reconcileVirtualShipping(row){
  const command=row.ship_command_id&&store.db.prepare('SELECT id,status FROM commands WHERE id=? AND scope=?').get(row.ship_command_id,row.scope);
  if(!command||command.status==='pending'||command.status==='running'||command.status==='unknown'){
   return update(row.id,{due_at:now()+30000});
  }
  if(command.status==='succeeded')return update(row.id,{phase:'SHIPPED'});
  return update(row.id,{phase:'REVIEW'});
 }
 async function permits(command){
  try{
   let observedTicket,refundSnapshot;
   const row=get(command.resolution_id);
   if(!row||scopeKey(command.identity)!==row.scope||!same(command.identity,parse(row.identity))||command.order_id!==row.order_id)return false;
   const virtual=virtualPolicy(row);
   if(virtual)return await virtualPermits(command,row,virtual);
   if(command.type!=='refund_agree'&&!deliveryEnabled())return false;
   if(command.refund_order_id!==row.refund_order_id||command.type!=='text'&&command.expected_amount_cents!==row.amount_cents)return false;
   const saved=store.db.prepare('SELECT * FROM commands WHERE id=? AND scope=?').get(command.id,row.scope);
   if(saved?.status!=='running'||!same(parse(saved.body),Object.fromEntries(Object.entries(command).filter(([k])=>!['id','type','event_id','scope'].includes(k))))) {
    // Runtime claim adds transport fields. Verify the stored contract below.
    if(saved?.status!=='running')return false;
    const body=parse(saved.body);if(Object.keys(body).some(k=>!same(body[k],command[k])))return false;
   }
   const cfg=await business(command.identity,'config',{});
   if(!current(row,cfg)||!cancelSettled(row))return false;
   const decisionCommand=command.id===row.command_id;
   if(decisionCommand){
    if(command.type!==row.decision_type||command.refund_order_id!==row.refund_order_id||command.expected_amount_cents!==row.amount_cents||!['REFUND_PENDING','REFUSE_PENDING'].includes(row.phase))return false;
    const proof=await facts(row,1);if(!proof||proof.order.amount_cents!==row.amount_cents)return false;
    if(command.type==='refund_agree'){
     refundSnapshot=localRefundSnapshot(row);
     if(!withinWindow(parse(row.policy),now())||await refundReason(row)!==row.reason||localRefundSnapshot(row)!==refundSnapshot)return false;
    }else if(command.type!=='refund_refuse'||!await ticket(row))return false;
   }else{
    if(parse(row.policy).ship.force_ship!==true)return false;
    const proof=await facts(row,6),evidence=proof&&await ticket(row);observedTicket=evidence;
    if(!proof||!evidence||evidence.hash!==parse(row.ticket_proof).hash||proof.order.amount_cents!==row.amount_cents)return false;
    if(command.type==='image'){
     if(command.id!==row.image_command_id||row.phase!=='DELIVERING'||!imageValid(command.png))return false;
     const original=evidence.kind==='lp'?jobFor(row):bindingFor(row);
     if((evidence.kind==='lp'?original.delivery_command_id:original.command_id)!==command.id||(evidence.kind==='lp'?original.image_data:evidence.value.png)!==command.png)return false;
    }else if(command.type==='ship'){
     if(command.id!==row.ship_command_id||row.phase!=='SHIPPING'||!acknowledged(row.image_command_id||(evidence.kind==='lp'?jobFor(row).delivery_command_id:bindingFor(row).command_id),row.scope))return false;
    }else if(command.type==='text'){
     if(row.phase!=='SHIPPED'||![3,4].includes(proof.order.status)||command.text!==parse(row.policy).ship.force_ship_reply)return false;
    }else return false;
   }
   const latest=await business(command.identity,'config',{}),r=get(row.id),stored=store.db.prepare('SELECT status,body FROM commands WHERE id=? AND scope=?').get(command.id,row.scope);
   return (command.type==='refund_agree'||deliveryEnabled())&&current(r,latest)&&r.phase===row.phase&&cancelSettled(r)&&stored?.status==='running'&&stored.body===saved.body
    &&(!observedTicket||localTicket(r,observedTicket))&&(!refundSnapshot||localRefundSnapshot(r)===refundSnapshot);
  }catch{return false;}
 }
 async function receipt(command,result){
  const row=get(command.resolution_id);if(!row||scopeKey(command.identity)!==row.scope)return;
  if(virtualPolicy(row))return virtualReceipt(command,row,result);
  const cmd=store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(command.id,row.scope);
  if(!cmd||!same(parse(cmd.receipt),result))return;
  if(command.id===row.command_id){
   if(result.status==='unknown')update(row.id,{phase:row.decision_type==='refund_agree'?'REFUND_UNKNOWN':'REFUSE_UNKNOWN',due_at:now()+30000});
   else if(result.status==='failed'||result.status==='cancelled')update(row.id,{phase:'REVIEW'});
   else await reconcile(row);
  }else if(command.id===row.image_command_id){
   if(result.status==='succeeded'&&result.message_id)queueShip(row);
   else if(['unknown','failed','cancelled'].includes(result.status))update(row.id,{phase:'REVIEW'});
  }else if(command.id===row.ship_command_id)await reconcileShipping(row);
 }
 async function authorization(command){
  const allowed=await permits(command),row=get(command.resolution_id);
  return {allowed,...(allowed?{resolution_id:row.id,expected_amount_cents:row.amount_cents,refund_order_id:row.refund_order_id,reason:row.reason,remark:row.reason}:{})};
 }
 return {observe,tick,authorize:permits,receipt,deliveryAllowed:permits,authorization,startVirtualShipment};
}
