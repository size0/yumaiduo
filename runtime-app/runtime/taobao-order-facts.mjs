import {createHash} from 'node:crypto';
export const canonical=v=>JSON.stringify(v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical(v[k]))])):Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):v);
export const tbHash=v=>createHash('sha256').update(canonical(v)).digest('hex');
export const requireTb=(v,code)=>{if(!v)throw Error(code);};
const numeric=v=>typeof v==='string'&&/^[1-9]\d{0,29}$/.test(v);
const skuId=v=>typeof v==='string'&&/^(?:0|[1-9]\d{0,29})$/.test(v);
const time=v=>{requireTb(typeof v==='string'&&/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v),'TB_TIME_UNVERIFIED');const n=Date.parse(v.replace(' ','T')+'+08:00');requireTb(Number.isFinite(n),'TB_TIME_UNVERIFIED');return n;};
export const tbMoney=v=>{requireTb(typeof v==='string'&&/^\d{1,8}\.\d{2}$/.test(v),'TB_AMOUNT_UNVERIFIED');const n=Number(v.replace('.',''));requireTb(Number.isSafeInteger(n)&&n>0&&n<=1e9,'TB_AMOUNT_UNVERIFIED');return n;};
const ref=v=>typeof v==='string'?/^(?:报价:)?([A-Za-z0-9_-]{1,24})$/.exec(v.trim())?.[1]:null;
const fresh=(v,now)=>{const n=Date.parse(v);requireTb(Number.isFinite(n)&&now-n>=-2000&&now-n<=30000,'TB_OBSERVATION_STALE');return n;};

// Caller must first authenticate the original native binding. This parser joins
// its numeric trade notice to TOP's opaque UID by the exact globally unique tid;
// a nickname is never interpreted as a numeric user identity.
function parseTaobaoOrder(binding,body,now=Date.now(),{readonlyTarget,observationOnly=false}={}){
 requireTb(binding?.enabled===true&&binding.platform==='taobao'&&body&&['platform','tenant_id','shop_id'].every(k=>body[k]===binding[k]),'TB_BINDING_MISMATCH');
 requireTb(numeric(body.buyer_id)&&Array.isArray(binding.allowed_buyer_ids)&&binding.allowed_buyer_ids.some(x=>x==='*'||x===body.buyer_id),'TB_BUYER_NOT_ALLOWED');
 const observed=fresh(body.observed_at,now),read=body.order_read,top=body.order_top,scope=read?.native_scope,notice=read?.notice;
 requireTb(read?.source==='mtop.taobao.qianniu.cs.trade.query'&&read.read_state==='FOUND'&&read.query_uid_basis==='NATIVE_TRADE_NOTICE'&&read.native_account_scope_verified===true&&read.payment_verified===false&&read.fulfillment_allowed===false,'TB_NATIVE_SOURCE_REQUIRED');
 requireTb(canonical(read.identity)===canonical(Object.fromEntries(['platform','tenant_id','shop_id'].map(k=>[k,binding[k]]))),'TB_NATIVE_IDENTITY_MISMATCH');
 requireTb(scope&&numeric(scope.seller_id)&&scope.buyer_id===body.buyer_id&&typeof scope.conversation_id==='string'&&scope.conversation_id&&typeof scope.seller_nick==='string'&&scope.seller_nick&&!scope.seller_nick.includes('*'),'TB_NATIVE_SCOPE_REQUIRED');
 requireTb(notice?.topic==='trade'&&notice.security_buyer_uid===body.buyer_id&&numeric(notice.order_id)&&typeof notice.notice_id==='string'&&/^[A-Za-z0-9_.:-]{1,200}$/.test(notice.notice_id),'TB_NOTICE_IDENTITY_REQUIRED');
 requireTb(notice.accountOriId===undefined||notice.accountOriId===scope.seller_id,'TB_NOTICE_SELLER_MISMATCH');
 const occurred=Date.parse(read.occurred_at),started=Date.parse(read.watch_started_at),modified=/^\d{10}(?:\d{3})?$/.test(String(notice.modified))?Number(notice.modified)*(String(notice.modified).length===10?1000:1):Date.parse(notice.modified);
 requireTb(Number.isFinite(occurred)&&Number.isFinite(started)&&started<=occurred&&occurred<=observed+2000&&modified===occurred,'TB_NOTICE_TIME_MISMATCH');
 requireTb(canonical(read.requested)===canonical({order_id:notice.order_id,seller_nick:scope.seller_nick,buyer_id:body.buyer_id})&&read.observed?.bizOrderId===notice.order_id,'TB_NATIVE_ORDER_MISMATCH');
 const sameScope=canonical(top?.scope)===canonical(scope);
 const readonlySeller=readonlyTarget?.order_id===notice.order_id&&readonlyTarget.identity.buyer_id===body.buyer_id&&top?.scope?.seller_id===scope.seller_id&&top.scope.seller_nick===scope.seller_nick;
 requireTb(top?.source==='taobao.trade.fullinfo.get'&&(sameScope||readonlySeller),'TB_TOP_SOURCE_REQUIRED');fresh(top.observed_at,now);
 const trade=top.trade;requireTb(trade&&trade.tid===notice.order_id&&trade.seller_nick===scope.seller_nick&&typeof trade.buyer_open_uid==='string'&&trade.buyer_open_uid.length>0&&trade.buyer_open_uid.length<=200&&!/[\s\x00-\x1f\x7f*]/.test(trade.buyer_open_uid),'TB_TOP_IDENTITY_UNVERIFIED');
 const items=trade.orders?.order;requireTb(Array.isArray(items)&&items.length===1,'TB_SINGLE_PRODUCT_REQUIRED');const item=items[0];
 requireTb(item&&numeric(item.oid)&&numeric(item.num_iid)&&skuId(item.sku_id)&&Number.isSafeInteger(item.num)&&item.num>0&&item.num<=999999,'TB_PRODUCT_UNVERIFIED');
 const amount=tbMoney(trade.payment);requireTb(tbMoney(item.payment)===amount,'TB_SUBORDER_AMOUNT_MISMATCH');
 const references=[read.observed.buyerMessage,read.observed.sellerMemo].map(ref).filter(Boolean);
 if(!observationOnly)requireTb(references.length>0&&new Set(references).size===1,'TB_EXPLICIT_QUOTE_REQUIRED');const quote_id=references.length&&new Set(references).size===1?references[0]:null;
 if(!observationOnly)requireTb([trade.buyer_message,trade.seller_memo].map(ref).filter(Boolean).every(x=>x===quote_id),'TB_QUOTE_REFERENCE_CONFLICT');
 const created=time(trade.created);requireTb(created<=observed+2000,'TB_ORDER_CREATION_INVALID');
 const paidStatuses=['WAIT_SELLER_SEND_GOODS','WAIT_BUYER_CONFIRM_GOODS','TRADE_FINISHED'];
 const afterSale=item.refund_status!=='NO_REFUND'||read.observed.afterSaleText!=null&&read.observed.afterSaleText!=='';
 const paid=paidStatuses.includes(trade.status)&&!afterSale;
 const unpaid=trade.status==='WAIT_BUYER_PAY'&&!trade.pay_time&&!afterSale;
 let paidAt=null;if(paid){paidAt=time(trade.pay_time);requireTb(created<=paidAt&&paidAt<=observed+2000,'TB_PAYMENT_TIME_UNVERIFIED');}
 const identity={platform:'taobao',tenant_id:binding.tenant_id,shop_id:binding.shop_id,buyer_id:body.buyer_id,chat_id:binding.chat_identity_mode==='buyer_scoped'?'buyer:'+body.buyer_id:scope.conversation_id};
 const native_read={identity:read.identity,source:read.source,read_state:read.read_state,query_uid_basis:read.query_uid_basis,native_account_scope_verified:true,identity_verified:false,payment_verified:false,fulfillment_allowed:false,native_scope:scope,notice,requested:read.requested,occurred_at:read.occurred_at,watch_started_at:read.watch_started_at,observed:Object.fromEntries(['bizOrderId','buyerMessage','sellerMemo','afterSaleText'].filter(k=>read.observed[k]!==undefined).map(k=>[k,read.observed[k]]))};
 const top_readonly_snapshot={scope:top.scope,source:top.source,observed_at:top.observed_at,trade:{...Object.fromEntries(['tid','seller_nick','buyer_open_uid','status','type','payment','total_fee','post_fee','adjust_fee','created','pay_time','consign_time','seller_memo','buyer_message'].filter(k=>trade[k]!==undefined).map(k=>[k,trade[k]])),orders:{order:[Object.fromEntries(['oid','num_iid','sku_id','num','payment','adjust_fee','status','refund_status'].filter(k=>item[k]!==undefined).map(k=>[k,item[k]]))]}}};
 return {identity,order_id:notice.order_id,quote_id,notice_id:notice.notice_id,occurred_at:occurred,created_at:created,observed_at:body.observed_at,paid_at:paidAt?new Date(paidAt).toISOString():null,amount_cents:amount,paid,unpaid,status:trade.status,status_code:unpaid?1:paid?trade.status==='WAIT_SELLER_SEND_GOODS'?2:trade.status==='TRADE_FINISHED'?4:3:trade.status==='TRADE_CLOSED'?6:0,after_sale_pending:afterSale,native_read,top_readonly_snapshot,
  product:{goods_id:item.num_iid,sku_id:item.sku_id,purchase_quantity:item.num},trade_type:trade.type,adjustment_zero:trade.adjust_fee==='0.00'&&item.adjust_fee==='0.00',
  expected_trade_identity:{source:'qn-order-notice-top-v1',notice_id:notice.notice_id,native_buyer_id:body.buyer_id,native_seller_id:scope.seller_id,buyer_open_uid:trade.buyer_open_uid,seller_nick:trade.seller_nick,order_id:notice.order_id}};
}

export function verifyTaobaoOrder(binding,body,now=Date.now(),options={}){
 return parseTaobaoOrder(binding,body,now,{readonlyTarget:options.readonlyTarget});
}
// A separate paid-human contract supplies terms; never a substitute card quote.
export function verifyManualTaobaoOrder(binding,body,now=Date.now(),options={}){
 return parseTaobaoOrder(binding,body,now,{observationOnly:true,readonlyTarget:options.readonlyTarget});
}
// All native/TOP identity, amount, item and timing checks still apply. This
// parser grants no quote reference, payment enrollment or frozen trade terms.
export function observeTaobaoOrder(binding,body,now=Date.now(),options={}){
 const f=parseTaobaoOrder(binding,body,now,{observationOnly:true,readonlyTarget:options.readonlyTarget});
 return {identity:f.identity,order_id:f.order_id,buyer_verified:true,status:f.status==='TRADE_CLOSED'?6:f.status==='TRADE_FINISHED'?4:f.status==='WAIT_BUYER_CONFIRM_GOODS'?3:f.status==='WAIT_SELLER_SEND_GOODS'?2:f.unpaid?1:0,platform_status:f.status,amount_cents:f.amount_cents,paid:f.paid,unpaid:f.unpaid,paid_at:f.paid_at,observed_at:f.observed_at,after_sale_pending:f.after_sale_pending,source:'official_taobao_manual_observation',observation_only:true,transactions_authorized:false,fulfillment_authorized:false,payment_policy_verified:false};
}

// Refresh only the exact frozen order. This is not a new native trade notice,
// a buyer intent, a new payment enrollment or a transaction acknowledgement.
export function refreshTaobaoOrder(binding,prior,top,now=Date.now(),{allowOtherConversation=false}={}){
 requireTb(prior?.native_read&&top?.observed_at,'TB_PRECHECK_REQUIRED');
 const next=verifyTaobaoOrder(binding,{platform:prior.identity.platform,tenant_id:prior.identity.tenant_id,shop_id:prior.identity.shop_id,buyer_id:prior.identity.buyer_id,observed_at:top.observed_at,order_read:prior.native_read,order_top:top},now,{readonlyTarget:allowOtherConversation?prior:undefined});
 requireTb(next.order_id===prior.order_id&&next.created_at===prior.created_at&&next.quote_id===prior.quote_id&&canonical(next.product)===canonical(prior.product)&&canonical(next.expected_trade_identity)===canonical(prior.expected_trade_identity),'TB_PRECHECK_FROZEN_IDENTITY_CHANGED');
 return next;
}
