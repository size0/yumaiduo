import {createHash} from 'node:crypto';
import {freshOrder,verifiedOrder,sameOrderIdentity,observedOrder,activeConversationOrderId,newInquiryApproved} from './order-context.mjs';
const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const exists=(store,name)=>!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
export function ensureCompletedObservations(store){
 store.db.exec('CREATE TABLE IF NOT EXISTS completed_order_observations(scope TEXT NOT NULL,order_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,order_id));');
}
function held(store,scope,id){
 return ['order_after_sale','fulfillment_holds'].some(name=>exists(store,name)&&store.db.prepare('SELECT 1 FROM '+name+' WHERE scope=? AND order_id=? AND active=1').get(scope,id))
  ||exists(store,'terminal_order_events')&&!!store.db.prepare('SELECT 1 FROM terminal_order_events WHERE scope=? AND order_id=?').get(scope,id);
}
export function unknownRepriceRows(store,scope,id,identity){
 const rows=identity.platform==='xianyu'?store.db.prepare("SELECT * FROM commands WHERE scope=? AND type='reprice' AND status='unknown' AND json_extract(body,'$.order_id')=?").all(scope,id).map(row=>({...row,source_table:'commands'}))
  :identity.platform==='taobao'&&exists(store,'taobao_trade_commands')?store.db.prepare("SELECT * FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind='reprice_trade' AND status='unknown'").all(scope,id).map(row=>({...row,source_table:'taobao_trade_commands'})):[];
 return rows.filter(row=>sameOrderIdentity(JSON.parse(row.body).identity,identity)).map(row=>{
  const {source_table,...original}=row,body=JSON.parse(row.body);
  return {row:original,source_table,target_amount_cents:body.target_amount_cents??body.payload?.target_amount_cents,sha256:hash(original)};
 });
}
// Official fulfillment is a separate fact from the result of the earlier write.
// This projection never changes commands, receipts, attempts, links or contracts.
export function observeCompletedOrder(store,scope,facts){
 const identityRow=store.db.prepare('SELECT identity FROM sessions WHERE scope=?').get(scope),identity=identityRow?JSON.parse(identityRow.identity):null;
 const paidAt=Date.parse(facts.paid_at),observedAt=Date.parse(facts.observed_at);
 if(!identity||!verifiedOrder(identity,facts)||!freshOrder(facts)||![3,4].includes(facts.status)||facts.paid!==true||facts.unpaid===true||!Number.isFinite(paidAt)||paidAt>observedAt||paidAt>Date.now()+2000||facts.amount_cents<=0||facts.after_sale_pending||held(store,scope,facts.order_id))return false;
 const saved=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,facts.order_id);
 if(saved?.body!==JSON.stringify(facts))return false;
 const reprices=unknownRepriceRows(store,scope,facts.order_id,identity);
 const body={identity,order_id:facts.order_id,platform_status:facts.status,amount_cents:facts.amount_cents,paid_at:facts.paid_at,observed_at:facts.observed_at,facts_sha256:hash(saved.body),source:'verified_platform_completed_order',transactions_authorized:false,price_change_proven:false,
  reprice_readbacks:reprices.map(p=>({command_id:p.row.id,source_table:p.source_table,original_status:'unknown',original_command_sha256:p.sha256,target_amount_cents:p.target_amount_cents,target_matches:p.target_amount_cents===facts.amount_cents}))};
 store.db.exec('SAVEPOINT completed_order_projection');try{
  store.db.prepare('INSERT INTO completed_order_observations VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET body=excluded.body').run(scope,facts.order_id,JSON.stringify(body));
  const reviews=store.db.prepare("SELECT id,body,status FROM events WHERE scope=? AND status IN ('payment_review','payment_waiting') AND json_extract(body,'$.message.kind')='order_paid' AND json_extract(body,'$.message.order_id')=?").all(scope,facts.order_id);
  for(const review of reviews){const source=JSON.parse(review.body);
   if(!sameOrderIdentity(source.identity,identity)||!reprices.some(p=>p.source_table==='commands'&&p.row.id===source.message.reprice_id))continue;
   store.db.prepare("UPDATE events SET status='completed_observation' WHERE id=? AND scope=? AND status=? AND body=?").run(review.id,scope,review.status,review.body);
   store.trace(scope,review.id,{type:'payment_review_observed_completed',order_id:facts.order_id,prior_event_status:review.status,platform_status:facts.status,original_reprice_status:'unknown',transactions_authorized:false});
  }
  store.db.exec('RELEASE completed_order_projection');return true;
 }catch(error){store.db.exec('ROLLBACK TO completed_order_projection;RELEASE completed_order_projection');throw error;}
}
export function completedObservation(store,scope,id){
 if(!exists(store,'completed_order_observations'))return null;
 const row=store.db.prepare('SELECT body FROM completed_order_observations WHERE scope=? AND order_id=?').get(scope,id),facts=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,id);
 if(!row||!facts)return null;const body=JSON.parse(row.body),identityRow=store.db.prepare('SELECT identity FROM sessions WHERE scope=?').get(scope),identity=identityRow?JSON.parse(identityRow.identity):null;
 if(!sameOrderIdentity(body.identity,identity)||body.transactions_authorized!==false||body.price_change_proven!==false||body.facts_sha256!==hash(facts.body)||held(store,scope,id))return null;
 const current=unknownRepriceRows(store,scope,id,identity);
 if(body.reprice_readbacks.some(p=>!current.some(c=>c.source_table===p.source_table&&c.row.id===p.command_id&&c.sha256===p.original_command_sha256)))return null;
 return body;
}

function afterSaleIntent(text){
 if(/退票|退款|退掉.{0,4}(?:原票|这张票)|把.{0,6}票退|票.{0,4}能退/.test(text)){
  return /(?:再|重新)(?:买|拍|下单)/.test(text)?'refund_and_rebuy':'refund';
 }
 if(/改签|换场|(?:更换|改|换)(?:一个|个|一下)?(?:时间|日期|场次)/.test(text))return 'reschedule';
 return null;
}

function pddAfterSaleReply(state,message,orderId){
 if(message.image||message.image_url||message.has_image)return null;
 const now=Date.now(),text=String(message.text||'').trim(),history=state.conversation_observation;
 const captured=Date.parse(history?.captured_at);
 const multipleOrders=(state.related_orders||[]).some(row=>row.buyer_verified===true&&row.order_id!==orderId);
 const recent=history?.status==='verified'&&history.source==='pdd_official_partial'&&history.task_id===state.task_id&&
  (!history.order_id||history.order_id===orderId)&&Number.isFinite(captured)&&captured<=now+2000&&now-captured<=120000
  ?(history.messages||[]).filter(row=>{
   const sent=Date.parse(row.sent_at);
   return row.type==='text'&&(row.order_id===orderId||!row.order_id&&!multipleOrders)&&sent<=now&&sent>=now-600000;
  }):[];
 let intent=afterSaleIntent(text);
 if(!intent&&/^(?:所以)?\s*(?:(?:可不可以|能不能|可以|能)(?:麻烦您|帮我|帮忙|先)?(?:试(?:一)?下)?)(?:吗|呢|嘛)?[。！？!?]*$/.test(text)){
  const prior=recent.filter(row=>row.direction==='inbound'&&row.text?.trim()!==text).slice(-6);
  const topic=prior.findLast(row=>afterSaleIntent(row.text)||/要买|另买|(?:怎么|如何|能不能)付款|取票码|发货了吗/.test(row.text));
  intent=afterSaleIntent(topic?.text||'');
 }
 if(!intent)return null;
 const question=intent==='reschedule'?'您想换到其他时间。':intent==='refund_and_rebuy'?'您想先退原票再买。':'您是在问这张票能不能退。';
 const sellerExplained=recent.some(row=>row.direction==='outbound'&&row.sender==='human_or_other'&&
  /出票后不支持退改(?:签)?/.test(row.text));
 return question+(sellerExplained?'店家前面说明出票后不支持退改，能否例外请以店家核实为准。':
  '需要先核对原票的退改规则，确认前请先别另拍。');
}

export function completedOrderReply(identity,state,message,reply){
 if(newInquiryApproved(state))return null;
 const facts=observedOrder(state),orderId=activeConversationOrderId(state,identity,message);
 if(!facts||facts.order_id!==orderId||!verifiedOrder(identity,facts)||!freshOrder(facts)||facts.paid!==true||facts.unpaid===true||![3,4].includes(facts.status)||facts.after_sale_pending||!Number.isFinite(Date.parse(facts.paid_at))||Date.parse(facts.paid_at)>Date.parse(facts.observed_at))return null;
 const stale=/(?:先|暂时|暂|请)(?:不要|别|勿)付款|改价结果.{0,10}(?:未|还没|待|核实)|(?:等|确认).{0,12}(?:改价|价格).{0,12}(?:再|后).{0,4}(?:付款|付)|待付款|重新(?:拍|下单)|订单处理进度以实际核对结果为准/.test(reply||'');
 if(identity.platform==='pinduoduo'&&(stale||/^平台已确认这笔订单.*不需要再次付款。$/.test(reply||''))){
  const afterSale=pddAfterSaleReply(state,message,orderId);
  if(afterSale)return afterSale;
 }
 return stale?`平台已确认这笔订单${facts.status===4?'交易完成':'已发货'}，付款${(facts.amount_cents/100).toFixed(2)}元已核实，不需要再次付款。`:null;
}
