import {createManualOrderSync} from './manual-order-sync.mjs';
import {AgentReceiptOutbox} from './agent-receipt-outbox.mjs';
import {settlementRead} from './order-settlement-read.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {xianyuShopAllowed} from './xianyu-shops.mjs';
import {createHmac} from 'node:crypto';
import {readOfficialOrder} from './order-event.mjs';
import {executeRefundDecision,readOfficialRefund} from './refund-decision.mjs';
import {trustedMessageId} from './execution-result.mjs';
import {uploadReplyImage,sendReplyMessage} from './reply-image.mjs';
import {PaymentNoticeOutbox} from './payment-outbox.mjs';
import {sendPurchaseCard} from './purchase-card.mjs';
import {deferForHuman} from './human-pause.mjs';
import {safeDiagnostic,boundedErrorBody} from './safe-diagnostic.mjs';
import {sendDiagnostic} from './send-diagnostic.mjs';
import {createPreparedReplyMedia,replyMediaDeadline} from './prepared-reply-media.mjs';

export function authorizationRejection(auth,stage){
  if(auth?.deferred===true&&Number.isFinite(auth.until))return {status:'deferred',code:'HUMAN_REPLY_WAIT',until:auth.until};
  const reason=/^[A-Z][A-Z0-9_]{1,79}$/.test(auth?.code||'')?auth.code:'AUTHORIZATION_GUARD_REJECTED';
  return {status:'failed',code:'AGENT_AUTHORIZATION_REJECTED',diagnostic:{stage,authorization_code:reason,rejected_at:Date.now()}};
}

const trial={tenant_id:'107',shop_id:'2313315754',buyer_id:'2464035965'};
export function normalizeTrialEvent(event,tenant,{allBuyers=false}={}){
  const p=event?.payload;
  if(event?.event!=='im.message.received'||tenant!==trial.tenant_id||!xianyuShopAllowed({platform:'xianyu',tenant_id:tenant,shop_id:String(p?.accountUnb)})||!allBuyers&&String(p?.peerUnb)!==trial.buyer_id)return null;
  if(String(event.tenantId||event.tenant_id)!==trial.tenant_id)throw Error('AGENT_EVENT_TENANT_MISMATCH');
  if(typeof p.peerUnb!=='string'||!/^\d{1,64}$/.test(p.peerUnb)||!/^\d{1,64}$/.test(p.chatId||'')||typeof p.remoteMessageId!=='string'||!p.remoteMessageId)throw Error('AGENT_MESSAGE_ID_REQUIRED');
  if(p.imageUrls?.length>1)throw Error('AGENT_ONE_IMAGE_PER_MESSAGE');
  const image=p.messageType===2?p.imageUrls?.[0]||p.content:undefined;
  if(image){const url=new URL(image);if(url.protocol!=='https:'||url.hostname!=='img.alicdn.com'||url.username||url.password||url.port)throw Error('AGENT_IMAGE_SOURCE_INVALID');}
  const fromCard=p.itemCard?.itemId!==undefined,itemId=fromCard?p.itemCard.itemId:p.itemId;
  const product_context=typeof itemId==='string'&&/^[1-9]\d{0,63}$/.test(itemId)?{item_id:itemId,source:fromCard?'item_card':'conversation',source_message_id:p.remoteMessageId}:null;
  return {identity:{platform:'xianyu',...trial,shop_id:String(p.accountUnb),buyer_id:String(p.peerUnb),chat_id:p.chatId},message:{id:p.remoteMessageId,...(![1,2].includes(Number(p.messageType))&&!p.orderId&&!['未付款，买家关闭了订单','超时未付款，系统关闭了订单'].includes(p.content)?{platform_message_type:Number(p.messageType)}:{}),text:p.messageType===2?'':typeof p.content==='string'?p.content:'',...(image?{image_url:image}:{}),...(p.orderId?{order_id:String(p.orderId)}:{}),...(Number(p.messageType)===26&&p.content==='我已拍下，待付款'&&p.orderId?{kind:'submitted_order'}:{}),...(product_context?{product_context}:{})}};
}
export function createCustomerAgentBridge(cfg,env=process.env,fetcher=fetch){
  let polling=false,paymentPolling=false,receiptPolling=false,paymentOutbox,receiptOutbox,nextPollAt=0,wakeRevision=0,lastPollClock;
  const wake=()=>{nextPollAt=0;wakeRevision++;};
  const payments=()=>paymentOutbox??=new PaymentNoticeOutbox(env.CUSTOMER_AGENT_PAYMENT_DB||'/var/lib/ticket-agent/customer-agent-payments.sqlite');
  const receipts=()=>receiptOutbox??=new AgentReceiptOutbox(env.CUSTOMER_AGENT_RECEIPT_DB||'/var/lib/ticket-agent/customer-agent-command-receipts.sqlite');
  const enabled=()=>env.CUSTOMER_AGENT_ENABLED==='true';
  async function request(path,body){
    const raw=JSON.stringify(body),timestamp=String(Date.now()),requestStartedAt=Date.now();
    const r=await fetcher('http://127.0.0.1:19921'+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(path==='/internal/agent/preview'?90000:20000),body:raw,headers:{'Content-Type':'application/json','X-Yumaiduo-Timestamp':timestamp,'X-Yumaiduo-Signature':createHmac('sha256',cfg.secret).update(timestamp+'.'+raw).digest('hex')}});
    if(!r.ok){const details=await boundedErrorBody(r),error=Error('CUSTOMER_AGENT_HTTP_'+r.status);error.diagnostic=safeDiagnostic({...details,http_status:r.status},{path});const retry=r.headers?.get?.('retry-after');if(retry&&/^\d+$/.test(retry))error.retryAfterMs=Math.min(3600000,Number(retry)*1000);console.info('agent bridge',JSON.stringify({path,ms:Date.now()-requestStartedAt,status:r.status}));throw error;}const value=await r.json();console.info('agent bridge',JSON.stringify({path,ms:Date.now()-requestStartedAt,status:r.status}));return value;
  }
  const manualSync=createManualOrderSync({cfg,env,request});
  const uploadMedia=c=>replyMediaDeadline(()=>uploadReplyImage({accountUnb:c.identity.shop_id,data:c.png},cfg.client,c.identity.tenant_id));
  const media=createPreparedReplyMedia({upload:uploadMedia});
  let preparation=null;
  async function execute(command){
    const i=command.identity;
    if(!enabled()||cfg.mode!=='live'||!cfg.client||!xianyuShopAllowed(i)||['buyer_id','chat_id'].some(k=>typeof i[k]!=='string'||!/^\d{1,64}$/.test(i[k])))return {status:'failed',code:'AGENT_EXECUTION_DISABLED'};
    if(['refund_agree','refund_refuse'].includes(command.type))return executeRefundDecision(command,cfg.client,i.tenant_id,()=>request('/internal/agent/authorize',{id:command.id}));
    let repriceStage='authorize',repriceAttempted=false;
    const sendStarted=Date.now();let sendStage='authorize',sendSubmitted=false;
    try{
      const auth=await request('/internal/agent/authorize',{id:command.id});
      if(auth.allowed!==true)return authorizationRejection(auth,'authorize');
      if(command.type==='text')preparation=media.start(command);
      if(command.type==='reprice'){
        if(env.CUSTOMER_AGENT_REPRICE_ENABLED!=='true')return {status:'failed',code:'AGENT_REPRICE_DISABLED'};
        const input={tenant_id:i.tenant_id,account_unb:i.shop_id,buyer_id:i.buyer_id,order_id:command.order_id};
        repriceStage='order_precheck';let before=await settlementRead(()=>readOfficialOrder(input,cfg.client,i.tenant_id,true));
        // Start the settling delay after the first real order read, not ingress.
        if(before.buyerVerified===true&&before.orderStatus===1&&!before.payTime){
          await (cfg.repriceWait||sleep)(2500);
          before=await settlementRead(()=>readOfficialOrder(input,cfg.client,i.tenant_id,true));
        }
        if(before.buyerVerified!==true||before.orderStatus!==1||before.payTime||before.grouponPending!==false||!Number.isSafeInteger(auth.target_amount_cents)||auth.target_amount_cents<=0)return {status:'failed',code:'ORDER_NOT_UNPAID'};
        repriceStage='authorize_recheck';const latest=await request('/internal/agent/authorize',{id:command.id});
        if(latest.allowed!==true||latest.target_amount_cents!==auth.target_amount_cents)return {status:'failed',code:'AGENT_AUTHORIZATION_CHANGED'};
        if(Number(before.payment)!==auth.target_amount_cents){
          // A lost intent ACK is ambiguous too: do not issue a write without its ACK.
          repriceStage='attempt_record';repriceAttempted=true;
          const intent=await request('/internal/agent/reprice-attempt',{id:command.id,order_id:command.order_id,target_amount_cents:auth.target_amount_cents});
          if(intent.recorded!==true)return {status:'unknown',code:'REPRICE_ATTEMPT_EXISTS',diagnostic:{stage:repriceStage}};
          repriceStage='change_price';await cfg.client.orders.changePrice(command.order_id,{priceFee:auth.target_amount_cents,transportFee:0});
        }
        repriceStage='order_readback';const after=await settlementRead(()=>readOfficialOrder(input,cfg.client,i.tenant_id,true),{accept:d=>d.orderStatus!==1||Number(d.payment)===auth.target_amount_cents});
        return after.buyerVerified===true&&after.orderStatus===1&&!after.payTime&&after.grouponPending===false&&Number(after.payment)===auth.target_amount_cents?{status:'succeeded',amount_cents:Number(after.payment),order_id:command.order_id}:{status:'unknown',code:'REPRICE_READBACK_UNCONFIRMED'};
      }
      if(command.type==='ship'){
        let attempted=false,stage='precheck';
        try{
          const input={tenant_id:i.tenant_id,account_unb:i.shop_id,buyer_id:i.buyer_id,order_id:command.order_id};
          const before=await settlementRead(()=>readOfficialOrder(input,cfg.client,i.tenant_id,true),{wait:cfg.shipmentWait||sleep}),amount=auth.expected_amount_cents;
          const forced=Object.hasOwn(command,'resolution_id');
          const paid=d=>d.buyerVerified===true&&[2,3,4].includes(d.orderStatus)&&Number.isFinite(Date.parse(d.payTime))&&d.grouponPending===false&&Number(d.payment)===amount;
          if(!Number.isSafeInteger(amount)||amount<=0||!paid(before))return {status:'failed',code:'SHIP_PAYMENT_UNVERIFIED'};
          const forceRefund=async()=>{
            if(!forced)return true;
            if(typeof command.resolution_id!=='string'||!command.resolution_id||command.resolution_id.length>256||auth.refund_order_id!==command.refund_order_id||auth.resolution_id!=null&&auth.resolution_id!==command.resolution_id)return false;
            const refund=await readOfficialRefund({...input,refund_order_id:command.refund_order_id},cfg.client,i.tenant_id,true);
            return refund.refundStatus===6&&refund.applyRefundFee!==null&&Number(refund.applyRefundFee)===amount&&(refund.refundFee===null||Number(refund.refundFee)===0);
          };
          if(!await forceRefund())return {status:'failed',code:'SHIP_REFUND_NOT_REFUSED'};
          if([3,4].includes(before.orderStatus))return {status:'succeeded',order_id:command.order_id,amount_cents:amount,platform_status:before.orderStatus,already_shipped:true};
          const latest=await request('/internal/agent/authorize',{id:command.id});
          if(latest.allowed!==true||latest.expected_amount_cents!==amount||forced&&(latest.refund_order_id!==command.refund_order_id||latest.resolution_id!=null&&latest.resolution_id!==command.resolution_id))return {status:'failed',code:'SHIP_AUTHORIZATION_CHANGED'};
          if(forced){
            if(!await forceRefund())return {status:'failed',code:'SHIP_REFUND_NOT_REFUSED'};
            const final=await request('/internal/agent/authorize',{id:command.id});
            if(final.allowed!==true||final.expected_amount_cents!==amount||final.refund_order_id!==command.refund_order_id||final.resolution_id!=null&&final.resolution_id!==command.resolution_id)return {status:'failed',code:'SHIP_AUTHORIZATION_CHANGED'};
          }
          stage='submit';attempted=true;await cfg.client.orders.fakeShip(command.order_id);
          stage='readback';const after=await settlementRead(()=>readOfficialOrder(input,cfg.client,i.tenant_id,true),{wait:cfg.shipmentWait||sleep,delay:1000,accept:d=>!paid(d)||[3,4].includes(d.orderStatus)});
          return paid(after)&&[3,4].includes(after.orderStatus)?{status:'succeeded',order_id:command.order_id,amount_cents:amount,platform_status:after.orderStatus}:{status:'unknown',code:'SHIP_READBACK_UNCONFIRMED'};
        }catch{return {status:attempted?'unknown':'failed',code:attempted?'SHIP_RESULT_UNCONFIRMED':'SHIP_PRECHECK_FAILED',diagnostic:{stage,submission_started:attempted}};}
      }
      if(command.type==='goods_card')return sendPurchaseCard(command,cfg.client,()=>request('/internal/agent/authorize',{id:command.id}));
      if(command.type==='image'){
        sendStage='human_pause';
        const deferred=await deferForHuman(command,auth.human_pause_seconds,cfg.client,request);if(deferred)return deferred;
      }
      let image;
      if(command.type==='image'){sendStage='image_prepare';image=await media.take(command)||await uploadMedia(command);}
      else if(command.type!=='text')return {status:'failed',code:'AGENT_COMMAND_NOT_ALLOWED'};
      // Authorize again after upload, so takeover and demand changes can stop the send.
      sendStage='send_authorize';const final=await request('/internal/agent/authorize',{id:command.id});
      if(final.allowed!==true)return authorizationRejection(final,'send_authorize');
      sendStage='human_pause';const deferred=await deferForHuman(command,final.human_pause_seconds,cfg.client,request);if(deferred)return deferred;
      sendStage='send_submit';sendSubmitted=true;
      const sent=await sendReplyMessage({shop_id:i.shop_id,buyer_id:i.buyer_id,chat_id:i.chat_id,text:command.text,image},cfg.client);
      sendStage='send_result';const id=trustedMessageId(sent);return id?{status:'succeeded',message_id:id}:{status:'unknown',code:'SEND_RESULT_UNCONFIRMED',diagnostic:sendDiagnostic(null,{stage:sendStage,submitted:sendSubmitted,started:sendStarted})};
    }catch(error){
      if(['text','image'].includes(command.type))return {status:sendSubmitted?'unknown':'failed',code:sendSubmitted?'SEND_SUBMIT_UNCONFIRMED':'SEND_NOT_SUBMITTED',diagnostic:sendDiagnostic(error,{stage:sendStage,submitted:sendSubmitted,started:sendStarted})};
      return command.type==='reprice'?{status:repriceAttempted?'unknown':'failed',code:repriceAttempted?'REPRICE_RESULT_UNCONFIRMED':'REPRICE_PRECHECK_FAILED',diagnostic:safeDiagnostic(error,{stage:repriceStage})}:{status:'unknown',code:'SDK_OPERATION_OR_READBACK_UNKNOWN',diagnostic:safeDiagnostic(error)};
    }
  }
  return {
    async ownsLegacyCommand(command){
      if(enabled()&&['SHIP_ORDER','DELIVER_TICKET','TICKET_DELIVERY_NOTICE','CLOSE_FAILED_ORDER'].includes(command.type)&&xianyuShopAllowed({platform:'xianyu',tenant_id:command.tenant_id,shop_id:command.shop_id})&&/^\d{1,64}$/.test(command.order_id||'')){
        const owner=await request('/internal/agent/order-owner',{tenant_id:command.tenant_id,shop_id:command.shop_id,order_id:command.order_id});
        if(typeof owner.owned!=='boolean')throw Error('ORDER_OWNER_UNCONFIRMED');
        return owner.owned===true;
      }
      if(!enabled()||!['SEND_MESSAGE','CHANGE_ORDER_PRICE'].includes(command.type)||!xianyuShopAllowed({platform:'xianyu',tenant_id:command.tenant_id,shop_id:command.shop_id}))return false;
      const policy=await request('/internal/agent/xianyu-policy',{tenant_id:command.tenant_id,shop_id:command.shop_id});
      if(policy.tenant_id!==trial.tenant_id||policy.shop_id!==command.shop_id||!Array.isArray(policy.buyers))throw Error('AGENT_RECEPTION_POLICY_INVALID');
      return policy.buyers.includes('*')||policy.buyers.includes(command.buyer_id);
    },
    async forward(event,{canForward,agentOnly=false,ingress}={}){
      if(!enabled())return null;
      if(agentOnly&&canForward?.()!==true)return {status:202,data:{accepted:true,held:true}};
      try{manualSync.enqueue(event);}catch{console.error('manual order event observation deferred');}
      if(event?.event==='order.paid'&&env.YUMAIDUO_TENANT_ID===trial.tenant_id&&String(event.tenantId)===trial.tenant_id&&xianyuShopAllowed({platform:'xianyu',tenant_id:trial.tenant_id,shop_id:String(event.payload?.accountUnb)})){
        if(typeof event.id!=='string'||!event.id||event.id.length>200||typeof event.payload.orderId!=='string'||!/^\d{1,64}$/.test(event.payload.orderId))return null;
        const owner=await request('/internal/agent/order-owner',{tenant_id:trial.tenant_id,shop_id:String(event.payload.accountUnb),order_id:event.payload.orderId});
        if(typeof owner.owned!=='boolean')throw Error('ORDER_OWNER_UNCONFIRMED');
        if(typeof canForward==='function'&&!canForward())return {status:202,data:{accepted:true,held:true}};
        if(!owner.owned)return null;
        payments().put({event_id:event.id,tenant_id:trial.tenant_id,shop_id:String(event.payload.accountUnb),order_id:event.payload.orderId});
        wake();
        return {status:202,data:{accepted:true,owner:'customer_runtime'}};
      }
      if((['order.shipped','order.finished','order.closed'].includes(event?.event)||event?.event?.startsWith('order.refund.'))&&env.YUMAIDUO_TENANT_ID===trial.tenant_id&&String(event.tenantId)===trial.tenant_id&&xianyuShopAllowed({platform:'xianyu',tenant_id:trial.tenant_id,shop_id:String(event.payload?.accountUnb)})){
        wake();let data;
        try{data=await request('/internal/agent/order-events',{event_id:event.id,event_type:event.event,tenant_id:trial.tenant_id,shop_id:String(event.payload.accountUnb),order_id:event.payload.orderId,...(event.event.startsWith('order.refund.')?{refund_order_id:event.payload.refundOrderId}:{})});}finally{wake();}
        if(typeof data.owned!=='boolean')throw Error('ORDER_OWNER_UNCONFIRMED');
        return data.owned?{status:202,data}:null;
      }
      const input=normalizeTrialEvent(event,env.YUMAIDUO_TENANT_ID,{allBuyers:true});if(!input)return null;
      if(agentOnly){if(canForward?.()!==true)return {status:202,data:{accepted:true,held:true}};input.ingress=ingress;}
      wake();let data;try{data=await request('/internal/agent/events',input);}finally{wake();}
      if(data.ignored===true&&data.owned===false)return agentOnly?{status:202,data:{accepted:true,held:true}}:null; // Outside the configured new owner: preserve the old route.
      return {status:202,data};
    },
    // A deferred payment observation can spend 20s awaiting a read-only reply.
    // Keep its durable retry lane separate from image/message/ship execution.
    async pollPayments(){if(paymentPolling||!enabled()||!cfg.client)return;paymentPolling=true;try{
      let payment;try{payment=payments().next();if(payment){const result=await request('/internal/agent/payment-events',payment);if(result.accepted===true){payments().accepted(payment.event_id);wake();}else payments().defer(payment.event_id);}}catch{if(payment)payments().defer(payment.event_id);console.error('payment notice observation deferred; durable event retained');}
    }finally{paymentPolling=false;}},
    async poll(){if(polling||!enabled()||!cfg.client)return;polling=true;try{
      const clock=Date.now();if(lastPollClock!==undefined&&clock<lastPollClock)wake();lastPollClock=clock;
      if(clock<nextPollAt)return;
      const revision=wakeRevision,result=await request('/internal/agent/claim',{}),{command}=result;
      if(command){wake();if(receipts().reserve(command)){let receipt;try{receipt=await execute(command);}catch{receipt={status:'unknown',code:'COMMAND_EXECUTION_UNCONFIRMED'};}receipts().finish(command.id,receipt);}}
      else if(revision===wakeRevision)nextPollAt=Date.now()+(result.poll_after_ms===5000?5000:500);
    }finally{if(preparation){await preparation;preparation=null;}polling=false;}},
    async pollReceipts(){if(receiptPolling||!enabled()||!cfg.client)return;receiptPolling=true;try{const row=receipts().next();if(row){const ack=await request('/internal/agent/receipt',row);if(['succeeded','failed','unknown'].includes(ack.status)){receipts().accepted(row.id);wake();}}}finally{receiptPolling=false;}},
    pollManualOrders:()=>manualSync.poll(),request,execute,
  };
}
