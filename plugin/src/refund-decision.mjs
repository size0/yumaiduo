import {readOfficialOrder} from './order-event.mjs';

class RefundReadError extends Error{
  constructor(code,status=400){super(code);this.code=code;this.status=status;}
}
const reject=(code,status=400)=>{throw new RefundReadError(code,status);};
const id=value=>typeof value==='string'&&/^\d{1,64}$/.test(value);
const statuses=new Set([1,2,3,4,5,6,8,9,11]);
const money=value=>{
  if(typeof value!=='string'||!/^\d{1,16}$/.test(value))reject('OFFICIAL_REFUND_AMOUNT_INVALID',502);
  const amount=Number(value);if(!Number.isSafeInteger(amount)||amount<0)reject('OFFICIAL_REFUND_AMOUNT_INVALID',502);return amount;
};
const nullableMoney=value=>value===null?null:money(value);
function argumentsFor(body,tenantId,verified){
  if(verified!==true||typeof tenantId!=='string'||!tenantId||body?.tenant_id!==tenantId)reject('REFUND_READ_UNAUTHORIZED',403);
  const keys=['tenant_id','account_unb','buyer_id','order_id','refund_order_id'];
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k))||keys.slice(1).some(k=>!id(body[k])))reject('REFUND_READ_ARGUMENTS_INVALID');
  return body;
}
async function boundRefund(body,client,tenantId,verified){
  argumentsFor(body,tenantId,verified);
  if(typeof client?.orders?.getRefund!=='function')reject('OFFICIAL_REFUND_CLIENT_UNAVAILABLE',503);
  const raw=await client.orders.getRefund(body.refund_order_id);
  if(!raw||raw.refundOrderId!==body.refund_order_id||raw.orderId!==body.order_id||raw.accountUnb!==body.account_unb)reject('OFFICIAL_REFUND_SCOPE_MISMATCH',403);
  if(!Number.isInteger(raw.refundStatus)||!statuses.has(raw.refundStatus))reject('OFFICIAL_REFUND_STATUS_INVALID',502);
  if(raw.tenantId!=null&&String(raw.tenantId)!==tenantId)reject('OFFICIAL_REFUND_SCOPE_MISMATCH',403);
  const apply=nullableMoney(raw.applyRefundFee),refunded=nullableMoney(raw.refundFee);
  let order;
  try{order=await readOfficialOrder({tenant_id:tenantId,account_unb:body.account_unb,buyer_id:body.buyer_id,order_id:body.order_id},client,tenantId,true);}
  catch(error){reject('OFFICIAL_REFUND_ORDER_UNVERIFIED',error?.status===403?403:502);}
  const amount=money(order.payment),paidAt=typeof order.payTime==='string'?Date.parse(order.payTime):NaN;
  const knownPaid=[2,3,4].includes(order.orderStatus),completedWithPaidHistory=raw.refundStatus===5&&Number.isSafeInteger(order.orderStatus)&&order.orderStatus!==1;
  if(order.buyerVerified!==true||order.buyerId!==body.buyer_id||order.accountUnb!==body.account_unb||order.orderId!==body.order_id||!knownPaid&&!completedWithPaidHistory||!Number.isFinite(paidAt)||paidAt>Date.now()+5000||order.grouponPending!==false||amount<=0)reject('OFFICIAL_REFUND_PAID_ORDER_REQUIRED',403);
  if(apply!==null&&apply>amount||refunded!==null&&(refunded>amount||apply!==null&&refunded>apply))reject('OFFICIAL_REFUND_AMOUNT_MISMATCH',502);
  const text=key=>{const value=raw[key];if(value==null)return null;if(typeof value!=='string'||value.length>2000)reject('OFFICIAL_REFUND_FIELD_INVALID',502);return value;};
  const refund={refundOrderId:raw.refundOrderId,orderId:raw.orderId,accountUnb:raw.accountUnb,refundStatus:raw.refundStatus,
    refundStatusText:text('refundStatusText'),applyReason:text('applyReason'),applyRefundFee:raw.applyRefundFee,refundFee:raw.refundFee,
    refundCreateTime:text('refundCreateTime'),buyerVerified:true,buyerId:body.buyer_id,tenantId,observedAt:new Date().toISOString()};
  return {refund,order,amount};
}
export async function readOfficialRefund(body,client,tenantId,verified){return (await boundRefund(body,client,tenantId,verified)).refund;}
export async function readOfficialRefundReply(raw,client,tenantId,verified){
  try{
    let body;try{body=typeof raw==='string'?JSON.parse(raw):raw;}catch{reject('REFUND_READ_ARGUMENTS_INVALID');}
    return {status:200,body:await readOfficialRefund(body,client,tenantId,verified)};
  }catch(error){return error instanceof RefundReadError?{status:error.status,body:{error:error.code}}:{status:502,body:{error:'OFFICIAL_REFUND_READ_FAILED'}};}
}

export async function executeRefundDecision(command,client,tenantId,authorize,initial){
  let attempted=false,after,amount;
  const meta=()=>({order_id:command.order_id,refund_order_id:command.refund_order_id,amount_cents:amount??null,refund_status:after?.refundStatus??null});
  try{
    const who=command.identity;
    if(who?.platform!=='xianyu'||who.tenant_id!=='107'||tenantId!=='107'||who.shop_id!=='2313315754'||!id(who.buyer_id)||!id(who.chat_id))return {status:'failed',code:'REFUND_SCOPE_REJECTED',...meta()};
    const auth=initial||await authorize();amount=auth.expected_amount_cents;
    if(auth.allowed!==true||!Number.isSafeInteger(amount)||amount<=0||auth.refund_order_id!==command.refund_order_id)return {status:'failed',code:'REFUND_AUTHORIZATION_REJECTED',...meta()};
    const agree=command.type==='refund_agree',method=agree?'agreeRefund':'refuseRefund',key=agree?'remark':'reason';
    if(!['refund_agree','refund_refuse'].includes(command.type)||typeof client?.orders?.[method]!=='function')return {status:'failed',code:'REFUND_CAPABILITY_UNAVAILABLE',...meta()};
    const note=command[key];
    if(typeof note!=='string'||!note.trim()||note.length>2000||auth[key]!==note)return {status:'failed',code:'REFUND_DECISION_ARGUMENTS_INVALID',...meta()};
    const i=command.identity,args={tenant_id:tenantId,account_unb:i.shop_id,buyer_id:i.buyer_id,order_id:command.order_id,refund_order_id:command.refund_order_id};
    const before=await boundRefund(args,client,tenantId,true);after=before.refund;
    if(![2,3,4].includes(before.order.orderStatus)||before.amount!==amount||after.refundStatus!==1||after.applyRefundFee===null||money(after.applyRefundFee)!==amount||after.refundFee!==null&&money(after.refundFee)!==0)return {status:'failed',code:'REFUND_NOT_PENDING_FULL_AMOUNT',...meta()};
    const latest=await authorize();
    if(latest.allowed!==true||latest.expected_amount_cents!==amount||latest.refund_order_id!==command.refund_order_id||latest[key]!==note)return {status:'failed',code:'REFUND_AUTHORIZATION_CHANGED',...meta()};
    attempted=true;await client.orders[method](command.refund_order_id,{[key]:note});
    after=(await boundRefund(args,client,tenantId,true)).refund;
    const confirmed=agree?after.refundStatus===5&&after.refundFee!==null&&money(after.refundFee)===amount:after.refundStatus===6&&(after.refundFee===null||money(after.refundFee)===0);
    return {status:confirmed?'succeeded':'unknown',...(!confirmed?{code:'REFUND_READBACK_UNCONFIRMED'}:{}),...meta()};
  }catch{return {status:attempted?'unknown':'failed',code:attempted?'REFUND_RESULT_UNCONFIRMED':'REFUND_PRECHECK_FAILED',...meta()};}
}
