export function officialCreatedTime(detail){
 const values=['createTime','createdAt','gmtCreate'].filter(k=>detail[k]!==undefined&&detail[k]!==null).map(k=>detail[k]);
 if(!values.length)return undefined;
 const times=values.map(v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>1000000000000?v:typeof v==='string'&&/(Z|[+-]\d{2}:\d{2})$/.test(v)?Date.parse(v):NaN);
 if(times.some(t=>!Number.isFinite(t)||t<=0||t>Date.now()+2000)||!times.every(t=>t===times[0]))return undefined;
 return new Date(times[0]).toISOString();
}
import {safeDiagnostic} from './safe-diagnostic.mjs';
import {orderAmountEvidence} from './order-read-evidence.mjs';
// Call only after webhook signature verification. Never trust attached facts.
class OfficialOrderReadError extends Error {
  constructor(code,status){super(code);this.code=code;this.status=status;}
}
const rejectOrderRead=(code,status=400)=>{throw new OfficialOrderReadError(code,status);};
function officialOrderIdentity(value){
  if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)return String(value);
  return typeof value==='string'&&/^[-\w]{1,100}$/.test(value)?value:null;
}
export async function readOfficialOrder(body, client, tenantId, verified) {
  if (verified !== true || !tenantId || body?.tenant_id !== tenantId) rejectOrderRead('ORDER_READ_UNAUTHORIZED',403);
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['tenant_id','order_id','account_unb','buyer_id','fresh'].includes(k)))rejectOrderRead('ORDER_READ_ARGUMENTS_INVALID');
  if (typeof body.order_id !== 'string' || !/^\d{1,64}$/.test(body.order_id)) rejectOrderRead('ORDER_READ_ID_INVALID');
  for(const field of ['account_unb','buyer_id'])if(Object.hasOwn(body,field)&&(typeof body[field]!=='string'||!officialOrderIdentity(body[field])))rejectOrderRead('ORDER_READ_ARGUMENTS_INVALID');
  if(body.buyer_id&&!body.account_unb)rejectOrderRead('ORDER_READ_SHOP_REQUIRED');
  if (!client?.orders||typeof client.orders.get!=='function') rejectOrderRead('OFFICIAL_ORDER_CLIENT_UNAVAILABLE',503);
  const detail = await client.orders.get(body.order_id);
  if (!detail || detail.orderId !== body.order_id) rejectOrderRead('OFFICIAL_ORDER_ID_MISMATCH',403);
  const shop=officialOrderIdentity(detail.accountUnb);
  if(!shop||body.account_unb&&shop!==body.account_unb)rejectOrderRead('OFFICIAL_ORDER_SHOP_MISMATCH',403);
  if(detail.tenantId!=null&&String(detail.tenantId)!==tenantId)rejectOrderRead('OFFICIAL_ORDER_TENANT_MISMATCH',403);
  const fields=['buyerUnb','buyerId','buyer_id','peerUnb'].filter(k=>detail[k]!=null&&detail[k]!=='');
  const identities=fields.map(k=>officialOrderIdentity(detail[k]));
  if(identities.some(id=>id===null))rejectOrderRead('OFFICIAL_ORDER_BUYER_INVALID',502);
  if(new Set(identities).size>1)rejectOrderRead('OFFICIAL_ORDER_BUYER_CONFLICT',502);
  let actualBuyer=identities[0]||null;
  let buyerSource=actualBuyer?fields.map(k=>'orders.get.'+k).join('|'):null;
  const nickname=value=>typeof value==='string'&&value.length<=200?value:null;
  let buyerNick=nickname(detail.buyerNick),buyerNameSource=buyerNick?'orders.get.buyerNick':null;
  let sessionMatched=false,sessionLookup='not_requested',chatId=null;
  // Peer lookup alone proves a conversation exists, not that it belongs to this order.
  // Resolve strictly by order and validate the returned association before using identity.
  if(body.account_unb&&typeof client.im?.getSessionByOrder==='function'){
    let session;
    try{session=await client.im.getSessionByOrder(body.order_id);sessionLookup=session?'found':'not_found';}
    catch{sessionLookup='failed';}
    if(session){
      if(session.accountUnb!==shop||session.orderId!==body.order_id)rejectOrderRead('OFFICIAL_ORDER_SESSION_MISMATCH',403);
      if(typeof session.peerUnb==='string'&&/^\d{6,20}$/.test(session.peerUnb)){
        if(actualBuyer&&actualBuyer!==session.peerUnb)rejectOrderRead('OFFICIAL_ORDER_BUYER_CONFLICT',502);
        actualBuyer=session.peerUnb;buyerSource='im.getSessionByOrder.peerUnb';sessionMatched=true;
        if(typeof session.chatId==='string'&&/^\d{1,64}$/.test(session.chatId))chatId=session.chatId;
        if(nickname(session.peerNick)){buyerNick=nickname(session.peerNick);buyerNameSource='im.getSessionByOrder.peerNick';}
      }else sessionLookup='identity_unavailable';
    }
  }
  if(actualBuyer&&body.buyer_id&&actualBuyer!==body.buyer_id)rejectOrderRead('OFFICIAL_ORDER_BUYER_MISMATCH',403);
  const matched=!!actualBuyer&&(!!body.buyer_id||sessionMatched);
  const facts=Object.fromEntries(['orderId','accountUnb','orderStatus','orderStatusText','payment','postFee','payTime','grouponPending','quantity']
    .filter(key => detail[key] !== undefined).map(key => [key,detail[key]]));
  return {...facts,createdTime:officialCreatedTime(detail),chatId,tenantId,buyerId:actualBuyer,buyerVerified:matched,buyerIdSource:buyerSource,buyerIdentityStatus:actualBuyer?(matched?(body.buyer_id?'matched_expected':'matched_order_session'):'platform_identity_only'):'unavailable',buyerNick,buyerNameSource,sessionLookup,orderReadContract:3,observedAt:new Date().toISOString(),amountEvidence:orderAmountEvidence(detail,client.orderReadTransport?.get(detail))};
}

// A testable HTTP projection; never leak upstream exceptions, tokens or order PII.
export async function readOfficialOrderReply(raw,client,tenantId,verified){
  try{
    let body;
    try{body=typeof raw==='string'?JSON.parse(raw):raw;}catch{rejectOrderRead('ORDER_READ_ARGUMENTS_INVALID');}
    return {status:200,body:await readOfficialOrder(body,client,tenantId,verified)};
  }catch(error){
    return error instanceof OfficialOrderReadError?{status:error.status,body:{error:error.code,diagnostic:safeDiagnostic(error)}}:{status:502,body:{error:'OFFICIAL_ORDER_READ_FAILED',diagnostic:safeDiagnostic(error)}};
  }
}

export async function attachOrderDetail(event, client, tenantId) {
  delete event._order_detail;
  delete event._order_verified;
  delete event._order_detail_error;
  const body = event.payload || {};
  // ★★ 2026-10-14：这里【故意不】加 order.price.changed。
  //
  //   我一度加上了它，方向是错的 —— 事后查 V5 线上插件才知道：
  //     · V5 的 subscribes 里【没有】order.price.changed（V5 把它删了）
  //     · V4 曾经订阅过它，但事件处理器里【根本没有这个分支】
  //       （src/runtime/event-processor.mjs 的 ORDER_EVENT_TYPES 不含它）
  //       ⇒ 那是个【死订阅】：订阅了却没人处理
  //     · V5 判"改价成功"的唯一判据是 orders.get 回查金额
  //       （reprice.mjs:145-147：回查 payment == 授权金额 → SUCCEEDED）
  //     · 成功信号的载体是【命令结果回传】POST /commands/{id}/result，
  //       不是事件。bubble 18 由 CHANGE_ORDER_PRICE.status==='SUCCEEDED' 触发
  //   ⇒ 走事件这条路会变成"两个信号源"，状态会漂移。
  //     照 V5 的做法走命令回传，这里保持原样。
  const needsDetail = event.event === 'order.paid' ||
    (event.event === 'im.message.received' && String(body.messageType).trim() === '26');
  if (!needsDetail) return;
  if (!tenantId || String(event.tenantId) !== String(tenantId)) throw new Error('ORDER_EVENT_TENANT_MISMATCH');
  const imCard = event.event === 'im.message.received';
  if (!body.orderId || typeof body.orderId !== 'string' || !/^[0-9]+$/.test(body.orderId)) {
    if (!imCard) throw new Error('ORDER_EVENT_ID_REQUIRED');
    event._order_detail_error = {code:'ORDER_ID_MISSING'};
    return;
  }
  try {
    if (!client) throw new Error('OFFICIAL_ORDER_CLIENT_UNAVAILABLE');
    const detail = await client.orders.get(body.orderId);
    if (!detail || String(detail.orderId) !== body.orderId ||
        !body.accountUnb || String(detail.accountUnb) !== String(body.accountUnb)) {
      const failure = new Error('ORDER_DETAIL_SCOPE_MISMATCH');
      failure.code = 'ORDER_DETAIL_SCOPE_MISMATCH';
      throw failure;
    }
    event._order_detail = detail;
  } catch (error) {
    if (!imCard) throw error;
    // The signed IM payload is complete without an order read (the SDK permits
    // orderId=null). Retain it centrally; platform_orders owns read-only refresh.
    // Never manufacture a paid/unpaid snapshot or leak upstream exception text.
    const code = error?.code === 'ORDER_DETAIL_SCOPE_MISMATCH' ? 'ORDER_DETAIL_SCOPE_MISMATCH' :
      error?.status === 404 && error?.errorCode === 'E_XY_ORDER_NOT_FOUND' ? 'ORDER_LOOKUP_NOT_FOUND' :
      'ORDER_LOOKUP_UNAVAILABLE';
    event._order_detail_error = {code};
  }
}
