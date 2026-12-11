import {scopeKey} from './store.mjs';
import {canonical,tbHash} from './taobao-order-facts.mjs';
import {afterSaleHeld} from './order-ownership.mjs';
import {pickupLink} from './ticket-evidence.mjs';
import {activeConversationOrderId} from './order-context.mjs';
import {receptionAllowed} from './operator-policy.mjs';
import {offerExpired} from './offer-validity.mjs';
import {manualContractRecord,manualContractCurrent} from './manual-paid-handoff.mjs';

export const TAOBAO_PURCHASE_POLICY='淘宝使用独立订单合同，不调用闲鱼bind_order/request_reprice。已核实商品卡拍下后先不要付款，等待原订单价格核实及改价结果；不要求复制订单号，不先付小额再补差。只有当前配置trade_capabilities.reprice_trade明确开启且官方原生订单、商品规格、数量、已送达报价全部一致时，服务才自动提交一次改价，不能把pending或UNKNOWN说成已成功；不开启则交店家处理。付款必须以官方TOP实付、买家和冻结金额核验为准，聊天说已付或原生通知的付款标志不算依据。良票自动采购还须本店显式自动模式及新订单启用时间。只有真实原采购任务才说明采购进度；下单后发送真实取票链接，真实出票后再提醒点击上方链接，不宣称发了未发送的图片。发货还须真实链接通知及出票通知两次发送确认、最新付款和售后复核及发货权限开启。未完成的API权限和未取得的结果不承诺成功。已付款订单后的截图或影院纠正先核对原单，只有明确另购才建立新的询价，不能复用旧付款。';
const has=(store,name)=>!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const same=(a,b)=>canonical(a)===canonical(b);

// Independent text-delivery contract. A link ACK never becomes an image ACK.
export function taobaoPickupDelivery(store,identity,orderId){
 const scope=scopeKey(identity);if(identity.platform!=='taobao'||!has(store,'lp_fulfillments'))return null;
 let paid=has(store,'taobao_paid_orders')&&store.db.prepare('SELECT id,body FROM taobao_paid_orders WHERE scope=? AND order_id=?').get(scope,orderId);
 const job='lp:'+tbHash([identity.platform,identity.tenant_id,identity.shop_id,orderId]);
 if(!paid){
  const id='manual-paid:'+tbHash([identity.platform,identity.tenant_id,identity.shop_id,orderId]),record=manualContractRecord(store,identity,id);
  const trade=has(store,'taobao_trade_commands')&&store.db.prepare("SELECT id,body FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind='ship_order' AND status IN ('pending','running')").get(scope,orderId);
  const tradeBody=trade&&JSON.parse(trade.body),tradeCommandId=tradeBody?.manual_paid_contract_id===id&&tradeBody?.payload?.manual_paid_contract_id===id?trade.id:undefined;
  if(!record||!manualContractCurrent(store,identity,id,{jobId:job,tradeCommandId}))return null;
  paid={id,body:JSON.stringify({target_amount_cents:record.terms.amount_cents,card_event_id:record.delivery_event_id})};
 }
 const frozen=JSON.parse(paid.body);
 const row=store.db.prepare('SELECT * FROM lp_fulfillments WHERE id=? AND scope=? AND platform_order_id=?').get(job,scope,orderId);if(!row||row.operation_id!==paid.id||!['TICKETED','DELIVERED','DELIVERY_REVIEW'].includes(row.state)||!row.supplier_order_no||afterSaleHeld(store,scope,orderId))return null;
 const contract=JSON.parse(row.contract),result=JSON.parse(row.result||'{}'),link=pickupLink(result.pickup_link);
 if(!same(contract.identity,identity)||contract.total_sell_cents!==frozen.target_amount_cents||result.status!=='ticketed'||result.order_no!==row.supplier_order_no||!Array.isArray(result.ticket_codes)||!result.ticket_codes.length||result.actual_seats?.length!==contract.quantity||!link)return null;
 if(has(store,'lp_notice_enrollment')&&!store.db.prepare('SELECT 1 FROM lp_notice_enrollment WHERE job_id=?').get(job))return null;
 if(result.ticket_images?.length){const image=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type='image' AND status='succeeded'").get(row.delivery_command_id,scope);if(!image||image.event_id!==frozen.card_event_id)return null;const b=JSON.parse(image.body),ack=JSON.parse(image.receipt||'{}');if(!same(b.identity,identity)||b.notice_kind!=='lp_ticket'||b.lp_job_id!==job||b.order_id!==orderId||b.expected_amount_cents!==frozen.target_amount_cents||b.png!==row.image_data||ack.status!=='succeeded'||!ack.message_id)return null;}
 const progressId='lp-progress:'+job,readyId='lp-ready:'+job;
 function ack(id,kind){
  const sent=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type='text' AND status='succeeded'").get(id,scope);if(!sent||sent.event_id!==frozen.card_event_id)return null;
  const body=JSON.parse(sent.body),receipt=JSON.parse(sent.receipt||'{}');
  if(body.notice_kind!==kind||!same(body.identity,identity)||body.lp_job_id!==job||body.order_id!==orderId||body.expected_amount_cents!==frozen.target_amount_cents||body.pickup_link!==link||body.shipping_policy!=='taobao-lp-notice-ack-v1'||receipt.status!=='succeeded'||typeof receipt.message_id!=='string'||!receipt.message_id)return null;
  return {message_id:receipt.message_id,auto_ship:body.auto_ship===true};
 }
 const progress=ack(progressId,'lp_progress'),ready=ack(readyId,'lp_ready');if(!progress||!ready||progress.message_id===ready.message_id)return null;
 return {identity,order_id:orderId,amount_cents:frozen.target_amount_cents,delivered:true,auto_ship_enabled:progress.auto_ship&&ready.auto_ship,delivery_kind:'lp_pickup_link_ready',lp_job_id:job,progress_command_id:progressId,progress_message_id:progress.message_id,ready_command_id:readyId,ready_message_id:ready.message_id,source_command_id:readyId,message_id:ready.message_id,pickup_link:link};
}

export function taobaoPurchaseReply(identity,state,message,reply,cfg,deliveryEvidence=null){
 if(identity.platform!=='taobao')return reply;
 const orderId=activeConversationOrderId(state,identity,message),fact=(state.related_orders||[]).filter(f=>f.order_id===orderId&&same(f.identity,identity)&&f.buyer_verified).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
 const risky=/(订单号|订单编号|付款|支付|改价|补款|再拍|重新拍|已.{0,8}(?:出票|发货)|正在出票|自动出票|安排出票)/.test(reply||'');if(!risky)return reply;
 if(!orderId)return cfg.trade_capabilities?.reprice_trade===true?'选好后拍下先别付款，等价格核实改好再付。':'选好后先联系店家核对订单价格，请先不要付款。';
 const age=Date.now()-Date.parse(fact?.observed_at);if(!fact||age<0||age>30000||fact.after_sale_pending)return '这笔订单正在核实，请不要重复下单或付款。';
 if([3,4].includes(fact.status))return deliveryEvidence?'平台显示已发货，取票信息请看上方链接。':'平台显示已发货，取票信息需要店家核查。';
 if(fact.paid&&fact.status===2)return fact.payment_policy_verified===true?'已核实平台付款，处理进度以这笔原订单和出票通知为准，请不要重复付款。':'已查到付款，但金额或购票信息仍需店家核对，请不要重复付款。';
 if(fact.unpaid&&fact.status===1)return '订单已拍下，先别付款，等价格核实完成后再付。';
 return '这笔订单需要店家核对，请不要重复下单或付款。';
}

// Only independently refreshed, exact unpaid platform facts may invite payment.
// The native write receipt remains immutable and is never treated as payment.
export function createTaobaoPaymentNotice({store,business,readOrder}){
 let busy=false,cursor='';
 function evidence(id,cfg){
  const exact=id.startsWith('tb-exact:');let row,operation,receipt,terms;
  if(exact){
   terms=store.db.prepare('SELECT * FROM taobao_order_terms WHERE id=?').get(id.slice(9));if(!terms)return null;
   if(store.db.prepare("SELECT 1 FROM taobao_trade_commands WHERE scope=? AND order_id=? AND kind='reprice_trade'").get(terms.scope,terms.order_id))return null;
   row={id,scope:terms.scope,order_id:terms.order_id};operation={identity:JSON.parse(terms.body).identity};
  }else{
   row=store.db.prepare("SELECT * FROM taobao_trade_commands WHERE id=? AND kind='reprice_trade' AND status='succeeded'").get(id);if(!row)return null;
   operation=JSON.parse(row.body);receipt=JSON.parse(row.receipt||'{}');terms=store.db.prepare('SELECT * FROM taobao_order_terms WHERE scope=? AND order_id=?').get(row.scope,row.order_id);
  }
  const t=terms?JSON.parse(terms.body):null,identity=operation.identity,session=store.session(row.scope),state=session?.state;
  if(!t||!t.enrolled||t.epoch!==cfg.taobao_trade_epoch||identity.platform!=='taobao'||cfg.trade_capabilities?.reprice_trade!==true||!receptionAllowed(identity,cfg)||session?.human||afterSaleHeld(store,row.scope,row.order_id)||activeConversationOrderId(state||{},identity,{})!==row.order_id||state?.task_id!==t.frozen_offer.task_id||offerExpired(t.frozen_offer)||!Number.isFinite(t.frozen_offer.show?.start_time_ms)||t.frozen_offer.show.start_time_ms<=Date.now())return null;
  const card=store.db.prepare("SELECT body,receipt,event_id FROM commands WHERE id=? AND scope=? AND type='goods_card' AND status='succeeded'").get(t.card_id,row.scope);
  const archive=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(row.scope,t.frozen_offer.offer_id);
  if(!card||card.event_id!==t.card_event_id||!same(JSON.parse(card.receipt||'{}'),t.card_ack)||!same(JSON.parse(card.body).identity,identity)||!archive||!same(JSON.parse(archive.body),t.frozen_offer))return null;
  if(!exact&&(receipt.status!=='CONFIRMED'||receipt.platform_order_id!==row.order_id||receipt.platform_status!=='WAIT_BUYER_PAY'||receipt.amount_cents!==t.target_amount_cents))return null;
  let fact;try{fact=readOrder(identity,row.order_id);}catch{return null;}
  if(!fact.buyer_verified||!same(fact.identity,identity)||!fact.unpaid||fact.paid||fact.status!==1||fact.after_sale_pending||fact.amount_cents!==t.target_amount_cents||!exact&&Date.parse(fact.observed_at)<Date.parse(receipt.observed_at))return null;
  if(store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running') LIMIT 1").get(row.scope))return null;
  return {row,operation,t,notice_kind:exact?'taobao_payment_ready':'taobao_reprice_ready',payment_basis:exact?'official_unpaid_exact':'confirmed_reprice_and_fresh_top',text:exact?`已核实金额${(t.target_amount_cents/100).toFixed(2)}元，可以付款了。`:`已改为${(t.target_amount_cents/100).toFixed(2)}元，可以付款了。`};
 }
 async function tick(){
  if(busy)return false;busy=true;
  try{
   const now=Date.now(),sql=store.db.prepare(`SELECT t.id cursor_id,COALESCE(c.id,'tb-exact:'||t.id) id,t.body
    FROM taobao_order_terms t JOIN taobao_order_observations o ON o.scope=t.scope AND o.order_id=t.order_id
    JOIN sessions s ON s.scope=t.scope LEFT JOIN taobao_trade_commands c ON c.scope=t.scope AND c.order_id=t.order_id AND c.kind='reprice_trade'
    WHERE t.id>? AND (c.id IS NULL OR c.status='succeeded') AND s.human=0
    AND json_extract(t.body,'$.enrolled')=1 AND json_extract(o.facts,'$.unpaid')=1 AND json_extract(o.facts,'$.paid')=0
    AND json_extract(o.facts,'$.after_sale_pending')=0 AND json_extract(o.facts,'$.amount_cents')=json_extract(t.body,'$.target_amount_cents')
    AND json_extract(s.state,'$.task_id')=json_extract(t.body,'$.frozen_offer.task_id') AND json_extract(s.state,'$.order_context.order_id')=t.order_id
    AND json_extract(t.body,'$.frozen_offer.show.start_time_ms')>?
    AND (json_extract(t.body,'$.provider')='wanda' OR julianday(json_extract(t.body,'$.frozen_offer.expires_at'))>julianday(?))
    AND NOT EXISTS(SELECT 1 FROM commands n WHERE n.scope=t.scope AND json_extract(n.body,'$.order_id')=t.order_id AND json_extract(n.body,'$.notice_kind') IN ('taobao_payment_ready','taobao_reprice_ready'))
    ORDER BY t.id LIMIT 100`);
   const page=()=>sql.all(cursor,now,new Date(now).toISOString());let rows=page();
   if(!rows.length&&cursor){cursor='';rows=page();}
   for(const row of rows){
    cursor=row.cursor_id;
    const cfg=await business(JSON.parse(row.body).identity,'config',{}),e=evidence(row.id,cfg);if(!e)continue;
    if(store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND json_extract(body,'$.order_id')=? AND json_extract(body,'$.notice_kind') IN ('taobao_payment_ready','taobao_reprice_ready') LIMIT 1").get(e.row.scope,e.row.order_id))continue;
    store.enqueue(e.row.scope,e.t.card_event_id,'text',{identity:e.operation.identity,notice_kind:e.notice_kind,payment_basis:e.payment_basis,source_command_id:e.row.id,order_id:e.row.order_id,target_amount_cents:e.t.target_amount_cents,text:e.text},'tb-payment-ready:'+e.row.id);return true;
   }return false;
  }finally{busy=false;}
 }
 async function authorize(command){
  const cfg=await business(command.identity,'config',{}),e=evidence(command.source_command_id,cfg);
  return !!e&&command.id==='tb-payment-ready:'+e.row.id&&command.notice_kind===e.notice_kind&&command.payment_basis===e.payment_basis&&same(command.identity,e.operation.identity)&&command.order_id===e.row.order_id&&command.target_amount_cents===e.t.target_amount_cents&&command.text===e.text;
 }
 return {tick,authorize};
}

export function createTaobaoTicketLookup({store,business,readOrder}){
 function current(identity,orderId,cfg){
  const scope=scopeKey(identity),e=taobaoPickupDelivery(store,identity,orderId);
  if(identity.platform!=='taobao'||!cfg.features?.get_ticket_code?.keyword?.trim()||!receptionAllowed(identity,cfg)||store.session(scope)?.human||!e)return null;
  let f;try{f=readOrder(identity,orderId);}catch{return null;}
  if(!same(f.identity,identity)||!f.buyer_verified||![2,3,4].includes(f.status)||!Number.isFinite(Date.parse(f.paid_at))||f.amount_cents!==e.amount_cents||f.after_sale_pending)return null;
  return e;
 }
 const text=e=>`取票信息请查看：${e.pickup_link}`;
 async function handle(identity,eventId,message,cfg,state){
  const scope=scopeKey(identity),order=activeConversationOrderId(state,identity,message);
  const ids=order?[order]:store.db.prepare('SELECT order_id FROM taobao_paid_orders WHERE scope=? LIMIT 101').all(scope).map(r=>r.order_id);
  const candidates=ids.map(id=>current(identity,id,cfg)).filter(Boolean);
  if(candidates.length!==1)return {found:false,text:candidates.length>1?'有多笔已出票订单，请发一下需要查询的订单卡。':'这笔订单的取票信息正在核实，请联系店家。'};
  const e=candidates[0];
  const id='taobao-ticket-lookup:'+eventId;
  store.enqueue(scope,eventId,'text',{identity,notice_kind:'taobao_ticket_lookup',order_id:e.order_id,lp_job_id:e.lp_job_id,pickup_link:e.pickup_link,expected_amount_cents:e.amount_cents,delivery_evidence_sha256:tbHash(e),text:text(e)},id);
  return {found:true,id};
 }
 async function authorize(command){
  const identity=command.identity,scope=scopeKey(identity),source=store.db.prepare('SELECT event_id FROM commands WHERE id=? AND scope=?').get(command.id,scope);
  if(!source||command.id!=='taobao-ticket-lookup:'+source.event_id)return false;
  const detail=await business(identity,'lp_poll',{job_id:command.lp_job_id});
  const cfg=await business(identity,'config',{}),e=current(identity,command.order_id,cfg);
  const event=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(source.event_id,scope),message=event?JSON.parse(event.body).message:null;
  if(!e||!message?.text?.includes(cfg.features.get_ticket_code.keyword.trim())||message.order_id&&message.order_id!==e.order_id)return false;
  const currentOrder=activeConversationOrderId(store.session(scope)?.state||{},identity,{});
  if(!message.order_id&&currentOrder&&currentOrder!==e.order_id)return false;
  const job=store.db.prepare('SELECT supplier_order_no FROM lp_fulfillments WHERE id=? AND scope=?').get(e.lp_job_id,scope);
  return detail?.status==='ticketed'&&detail.order_no===job?.supplier_order_no&&detail.pickup_link===e.pickup_link&&e.lp_job_id===command.lp_job_id&&e.pickup_link===command.pickup_link&&e.amount_cents===command.expected_amount_cents&&tbHash(e)===command.delivery_evidence_sha256&&command.text===text(e);
 }
 return {handle,authorize};
}
