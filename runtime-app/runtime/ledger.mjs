import {observedOrderRows} from './manual-orders.mjs';
import {historicalAttribution} from './historical-ledger.mjs';
import {completedObservation} from './completed-order-observation.mjs';
import {pickupDeliveryEvidence} from './ticket-evidence.mjs';
import {taobaoPickupDelivery} from './taobao-purchase.mjs';
import {manualSupplierOrders} from './manual-supplier-binding.mjs';
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>o?.[k]!=null).map(k=>[k,o[k]]));
const archivedShowCache=new WeakMap();
const archivedShowQuery="SELECT event FROM trace WHERE scope=? AND json_extract(event,'$.type')='tool_observation' AND json_extract(event,'$.name')='find_wanda_show'";
// 这类观察是追加式历史，按会话缓存；只有新增同类观察时才失效。
function archivedShowRows(store,scope){
  let byScope=archivedShowCache.get(store);
  if(!byScope){byScope=new Map();archivedShowCache.set(store,byScope);}
  let rows=byScope.get(scope);
  if(!rows){rows=store.db.prepare(archivedShowQuery).all(scope);byScope.set(scope,rows);}
  return rows;
}
export function invalidateArchivedShowCache(store,scope){const byScope=archivedShowCache.get(store);if(byScope)byScope.delete(scope);}
export function recoverArchivedCinema(store,scope,offer){
  if(offer.provider!=='wanda'||offer.show?.cinema_id||!offer.showtime_id||!Number.isFinite(Date.parse(offer.created_at)))return offer;
  const matches=[];
  for(const row of archivedShowRows(store,scope)){
    const observation=JSON.parse(row.event).result,result=observation?.result,evidence=observation?.evidence;
    if(result?.success!==true||result.stale!==false||evidence?.http_status!==200||evidence.path!=='/api/order/match'
      ||!Number.isFinite(Date.parse(evidence.captured_at))||Date.parse(evidence.captured_at)>Date.parse(offer.created_at)
      ||String(result.showtime?.id)!==String(offer.showtime_id)||!result.cinema?.id||!result.cinema?.name)continue;
    const show=result.showtime,when=Date.parse(show.date+'T'+show.time+':00+08:00');
    if(when!==offer.show?.start_time_ms||show.movie!==offer.show?.film_name)continue;
    matches.push({cinema_id:String(result.cinema.id),cinema_name:result.cinema.name});
  }
  const identities=[...new Set(matches.map(m=>m.cinema_id))];
  return identities.length===1?{...offer,show:{...offer.show,...matches.at(-1)}}:offer;
}
export function frozenOffer(offer){
  if(!offer)return null;
  return {...pick(offer,['offer_id','provider','task_id','requirement_version','showtime_id','bound_order_id','created_at','expires_at','status','delivered_at','second_quote','purchase_product']),show:pick(offer.show,['cinema_id','cinema_name','film_name','start_time_ms','hall_name','date']),options:(offer.options||[]).map(o=>({...pick(o,['label','names','seat_ids','quantity','total_price_cents','unit_price_cents','source','channel_settlement']),quote:{...pick(o.quote,['source','captured_at','expires_at','supplier_contract_reference','evidence_reference','supplier_cost_estimated','pricing_rule_id','pricing_rule_revision','sale_price_final','channel_settlement']),selected_seats:o.quote?.selected_seats?.map(s=>pick(s,['seat_id','name','raw_unit_price_cents','unit_price_cents','source']))}}))};
}
export function ledgerSnapshot(store,scope,orderId){
  // A ledger projection needs identity, never the mutable conversation state.
  // Full-shop list/find callers must not refill the live session cache.
  const record=store.db.prepare('SELECT identity FROM sessions WHERE scope=?').get(scope);
  const session={identity:JSON.parse(record.identity)};
  const commandQuery="SELECT id,type,body,status,receipt,created FROM commands WHERE scope=? AND type IN ('reprice','payment_contract')";
  const operations=orderId===undefined
    ? store.db.prepare(commandQuery+' ORDER BY created,rowid').all(scope)
    : store.db.prepare(commandQuery+" AND json_extract(body,'$.order_id')=? ORDER BY created,rowid").all(scope,orderId);
  const archived=orderId===undefined
    ? store.db.prepare('SELECT body FROM offer_archive WHERE scope=?').all(scope)
    : [...new Set(operations.map(op=>JSON.parse(op.body).offer_id).filter(id=>typeof id==='string'))]
        .map(id=>store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(scope,id))
        .filter(Boolean);
  const offers=archived.map(r=>recoverArchivedCinema(store,scope,JSON.parse(r.body)));
  const byOrder=new Map();
  for(const op of operations){const body=JSON.parse(op.body),original=body.frozen_offer||offers.find(o=>o.offer_id===body.offer_id),saved=original?recoverArchivedCinema(store,scope,original):null,option=saved?.options.find(o=>o.label===body.option&&o.total_price_cents===body.target_amount_cents&&JSON.stringify(o.seat_ids)===JSON.stringify(body.seat_ids));if(!option)continue;
    byOrder.set(body.order_id,{order_id:body.order_id,offer:saved,option,operation:{id:op.id,kind:op.type,status:op.status,receipt:op.receipt?JSON.parse(op.receipt):null},created_at:new Date(op.created).toISOString()});}
  const nativeRows=orderId===undefined
    ? store.db.prepare('SELECT order_id,body FROM order_facts WHERE scope=?').all(scope)
    : store.db.prepare('SELECT order_id,body FROM order_facts WHERE scope=? AND order_id=?').all(scope,orderId);
  for(const row of observedOrderRows(store,scope,nativeRows,orderId)){
    const facts=JSON.parse(row.body);let order=byOrder.get(row.order_id)||{order_id:row.order_id,offer:null,option:null,operation:null};
    const link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,row.order_id);
    if(facts.paid||link){
      const paid=operations.findLast(op=>{const b=JSON.parse(op.body),receipt=op.receipt?JSON.parse(op.receipt):null;return b.order_id===row.order_id&&(link?op.id===link.operation_id:op.status==='succeeded'&&receipt?.status==='succeeded'&&receipt.order_id===row.order_id&&receipt.amount_cents===facts.amount_cents&&b.target_amount_cents===facts.amount_cents);});
      const b=paid?JSON.parse(paid.body):null,original=b?.frozen_offer||offers.find(o=>o.offer_id===b?.offer_id),offer=original?recoverArchivedCinema(store,scope,original):null,option=offer?.options.find(o=>o.label===b?.option&&o.total_price_cents===b.target_amount_cents&&JSON.stringify(o.seat_ids)===JSON.stringify(b.seat_ids));
      order={order_id:row.order_id,offer:option?offer:null,option:option||null,operation:paid?{id:paid.id,kind:paid.type,status:paid.status,receipt:paid.receipt?JSON.parse(paid.receipt):null}:null,created_at:paid?new Date(paid.created).toISOString():facts.paid_at};
    }
    if(session.identity.platform==='pinduoduo'&&store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='channel_payment_evidence'").get()){
      const evidence=store.db.prepare('SELECT body FROM channel_payment_evidence WHERE scope=? AND order_id=?').get(scope,row.order_id);
      if(evidence){const body=JSON.parse(evidence.body),offer=body.frozen_offer,option=offer.options.find(o=>o.label===body.option);order={...order,offer,option,payment_evidence_id:facts.payment_evidence_id,operation:null};}
    }
    if(session.identity.platform==='taobao'&&store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='taobao_order_terms'").get()){
      const terms=store.db.prepare('SELECT body FROM taobao_order_terms WHERE scope=? AND order_id=?').get(scope,row.order_id),body=terms?JSON.parse(terms.body):null;
      const identity=session.identity,same=i=>['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>i?.[k]===identity[k]);
      const offer=body?.frozen_offer,option=offer?.options?.find(o=>o.label===body.option&&o.total_price_cents===body.target_amount_cents);
      if(body?.order_id===row.order_id&&same(body.identity)&&same(facts.identity)&&option){
        const native=store.db.prepare("SELECT id,status,receipt FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind='reprice_trade'").get(scope,row.order_id);
        order={...order,offer,option,operation:native?{id:native.id,status:native.status,source:'taobao_top_v1',receipt:native.receipt?JSON.parse(native.receipt):null}:null};
        const paid=store.db.prepare('SELECT id,body FROM taobao_paid_orders WHERE scope=? AND order_id=?').get(scope,row.order_id),proof=paid?JSON.parse(paid.body):null;
        if(paid&&link?.operation_id===paid.id&&proof.order_id===row.order_id&&same(proof.identity)&&proof.target_amount_cents===body.target_amount_cents&&proof.actual_paid_cents===facts.amount_cents)order.payment_evidence_id=paid.id;
      }
    }
    if(!order.option&&!order.operation&&[3,4].includes(facts.status)&&store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='completed_order_quotes'").get()){
      const linked=store.db.prepare('SELECT body FROM completed_order_quotes WHERE scope=? AND order_id=?').get(scope,row.order_id),b=linked&&JSON.parse(linked.body),i=session.identity;
      const option=b?.frozen_offer?.options.find(o=>o.label===b.option&&o.total_price_cents===facts.amount_cents);
      if(b?.kind==='operator_completed_order_quote'&&b.fulfillment_authorized===false&&b.order_id===row.order_id&&['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>b.identity?.[k]===i[k]&&facts.identity?.[k]===i[k])&&option){order.offer=b.frozen_offer;order.option=option;order.attribution={source:b.kind,fulfillment_authorized:false,...(b.existing_supplier?{existing_supplier:b.existing_supplier}:{})};}
    }
    if(facts.source==='official_pdd_external_order'&&store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='external_order_observations'").get()){
      const record=store.db.prepare('SELECT body FROM external_order_observations WHERE scope=? AND order_id=?').get(scope,row.order_id),e=record&&JSON.parse(record.body),o=e?.frozen_offer?.options?.find(o=>o.label===e.option&&o.total_price_cents===facts.amount_cents);
      if(o&&e.fulfillment_authorized===false&&e.association_review_required===true){order.attribution={source:e.source,fulfillment_authorized:false,association_review_required:true,candidate_offer:e.frozen_offer,candidate_option:e.option};}
    }
    order.facts=facts;order.stage=facts.status===3?'SHIPPED':facts.status===4?'COMPLETED':facts.paid?(order.option&&!facts.association_review_required?'AWAITING_TICKET':'PAID_REVIEW_REQUIRED'):facts.unpaid?'UNPAID':'UNKNOWN';byOrder.set(row.order_id,order);
  }
  const orders=[...byOrder.values()].filter(o=>o.facts);
  if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='order_resolution_jobs'").get()){
    for(const order of orders){
      const job=store.db.prepare('SELECT phase,refund_order_id,reason,refund_proof,order_proof FROM order_resolution_jobs WHERE scope=? AND order_id=? ORDER BY updated_at DESC LIMIT 1').get(scope,order.order_id);
      if(job)order.resolution={phase:job.phase,refund_order_id:job.refund_order_id,reason:job.reason,
        refund:JSON.parse(job.refund_proof||'{}'),order:JSON.parse(job.order_proof||'{}')};
    }
  }
  if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lp_intercepts'").get()){
    for(const order of orders){
      const request=store.db.prepare('SELECT state FROM lp_intercepts WHERE scope=? AND order_id=?').get(scope,order.order_id);
      if(request)order.interception={state:request.state};
    }
  }
  if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lp_fulfillments'").get()){
    for(const order of orders){
      const job=store.db.prepare('SELECT id,state,supplier_order_no,result,delivery_command_id,error FROM lp_fulfillments WHERE scope=? AND platform_order_id=?').get(scope,order.order_id);
      if(!job)continue;
      const value=JSON.parse(job.result||'{}'),command=job.delivery_command_id?store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(job.delivery_command_id,scope):null,receipt=JSON.parse(command?.receipt||'{}');
      let shipping=store.db.prepare("SELECT status FROM commands WHERE id IN (?,?) AND scope=? AND type='ship' AND json_extract(body,'$.lp_job_id')=? AND json_extract(body,'$.order_id')=? ORDER BY CASE status WHEN 'unknown' THEN 0 WHEN 'running' THEN 1 WHEN 'pending' THEN 2 WHEN 'succeeded' THEN 3 ELSE 4 END LIMIT 1").get('ship:'+job.id,'ship:'+(job.delivery_command_id||''),scope,job.id,order.order_id);
      const pickup=session.identity.platform==='taobao'?taobaoPickupDelivery(store,session.identity,order.order_id):pickupDeliveryEvidence(store,scope,{lp_job_id:job.id});
      if(session.identity.platform==='taobao'&&store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='taobao_trade_commands'").get()){
        const row=store.db.prepare("SELECT body,status,receipt FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind='ship_order'").get(scope,order.order_id),body=row?JSON.parse(row.body):null;
        if(body?.identity&&['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>body.identity[k]===session.identity[k])&&body.source_command_id==='lp-ready:'+job.id&&body.payload?.order_id===order.order_id)shipping={status:row.status};
      }
      const pickupAck=pickup?store.db.prepare('SELECT receipt FROM commands WHERE id=? AND scope=?').get(pickup.source_command_id,scope):null;
      const notice=id=>{const c=store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(id,scope);const r=JSON.parse(c?.receipt||'{}');return {status:c?.status||'not_queued',message_id:c?.status==='succeeded'?r.message_id||null:null};};
      order.procurement={supplier_cost_cents:value.supplier_cost_cents,supplier_cost_state:value.supplier_cost_state,supplier_status:value.supplier_status,progress:notice('lp-progress:'+job.id),ready:notice('lp-ready:'+job.id),state:job.state,supplier_order_id:job.supplier_order_no,ticket_codes:value.status==='ticketed'?value.ticket_codes:[],actual_seats:value.status==='ticketed'?value.actual_seats:[],seat_changed:value.seat_changed===true,error:job.error,message_id:command?.status==='succeeded'?receipt.message_id||null:null,delivery_mode:pickup?'pickup':null,delivery_message_id:pickupAck?JSON.parse(pickupAck.receipt||'{}').message_id||null:null,shipping_status:shipping?.status?.toUpperCase()||'NOT_QUEUED'};
    }
  }
  if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='issuance_bindings'").get()){
    for(const row of orders){
      const bound=store.db.prepare('SELECT binding,image_hash,command_id FROM issuance_bindings WHERE scope=? AND json_extract(contract,\'$.platform_order_id\')=?').get(scope,row.order_id);
      if(!bound)continue;
      const binding=JSON.parse(bound.binding),cmd=bound.command_id?store.db.prepare('SELECT status,receipt FROM commands WHERE id=? AND scope=?').get(bound.command_id,scope):null;
      const receipt=cmd?.receipt?JSON.parse(cmd.receipt):null;
      const ship=bound.command_id?store.db.prepare("SELECT status FROM commands WHERE id=? AND scope=? AND type='ship'").get('ship:'+bound.command_id,scope):null;
      row.issuance={supplier_order_id:binding.wanda_order_id,qr_received:!!bound.image_hash,
        shipping_status:ship?ship.status.toUpperCase():'NOT_QUEUED',
        delivery_status:cmd?.status==='succeeded'&&receipt?.message_id?'SENT':cmd?.status==='unknown'?'UNKNOWN':cmd?.status==='failed'||cmd?.status==='cancelled'?'FAILED':cmd?'QUEUED':bound.image_hash?'RECEIVED':'WAITING_TICKET',
        message_id:receipt?.message_id||null};
    }
  }
  for(const order of orders){
    const completion=completedObservation(store,scope,order.order_id);if(completion)order.platform_completion=completion;
    const history=historicalAttribution(store,scope,order,session.identity);if(history)order.historical_receipt=history;
  }
  const manual=manualSupplierOrders(store,scope,orderId),manualIds=new Set(manual.map(r=>r.order_id));
  return {identity:session.identity,offers,orders:[...orders.filter(r=>!manualIds.has(r.order_id)),...manual]};
}
