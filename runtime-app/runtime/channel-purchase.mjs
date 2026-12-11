import {onQuoteCard,cardQuoteAcknowledged} from './pdd-on-quote-card.mjs';
﻿import {humanSaleContext} from './human-sale-context.mjs';
import {purchaseCard} from './operator-policy.mjs';
import {offerPurchaseProduct} from './inbound-product.mjs';
import {activeConversationOrderId,currentBoundOrder,freshOrder,newInquiryApproved,observedOrder,verifiedOrder} from './order-context.mjs';
import {manualPriceNotice} from './order-card-confirmation.mjs';
import {offerExpired} from './offer-validity.mjs';
import {taobaoPurchaseReply} from './taobao-purchase.mjs';
import {PDD_PAYMENT_FOUND_TEXT,PDD_TICKET_SENT_TEXT} from './pdd-delivery-notice.mjs';
import {pddCurrentQuote} from './pdd-quote-followup.mjs';
export {TAOBAO_PURCHASE_POLICY} from './taobao-purchase.mjs';

export const PDD_PURCHASE_POLICY='拼多多不支持本服务订单改价。使用本店已核实的商品卡按计件数量一次下单，例如票价24元、计价单元1元时购买24件，不是24张电影票。不能让买家先付1元再改价、补款或重复付款；没有实际发卡回执不能说已发送。商品卡与官方订单核对后才确认付款，聊天说已付不是凭据；只有真实采购任务存在才报告采购进度。没有关联订单时说明正在核实，不承诺已经安排出票。计件数量、卡面金额和折扣计算只用于内部执行与核验，主动报价只说座位、电影票张数和最终总价，不向买家展开件数、单价换算、99折、补差价等计算说明。';

const unverifiedRepriceFailure=/改价(?:没成功|未成功|失败)|订单.{0,10}(?:没|未)同步到/;
const repriceFollowup=/改价结果.{0,8}(?:核实|核对)|订单价格还未核实|(?:马上|再|继续|核实好后).{0,12}(?:改价|给您改价)|店家已在平台操作改价|平台订单当前应付|改价.{0,12}(?:可以付款|先别付款|不要付款)/;
const repriceFallback='我先核对这笔订单和当前应付金额，请以订单页和店家核对的金额为准。';
export function guardXianyuRepriceReply(identity,state,message,reply,now=Date.now()){
  if(identity.platform!=='xianyu'||typeof reply!=='string')return reply;
  const unverifiable=unverifiedRepriceFailure.test(reply);
  if(!unverifiable&&!repriceFollowup.test(reply))return reply;
  if(message.image||message.image_url||newInquiryApproved(state))return unverifiable?repriceFallback:reply;
  const orderId=activeConversationOrderId(state,identity,message);
  if(!orderId)return unverifiable?repriceFallback:reply;
  const facts=[...(state.related_orders||[]),state.bound_order]
    .filter(row=>row?.order_id===orderId&&verifiedOrder(identity,row))
    .sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
  if(facts?.status===5||facts?.after_sale_pending)return '这笔订单有售后记录，请以平台售后详情为准。';
  if(facts?.status===6)return '这笔订单已关闭，请查看订单页。';
  if(facts&&freshOrder(facts,now)){
    if([3,4].includes(facts.status))return '这笔订单已发货，无需再次付款。';
    if(facts.status===2&&facts.paid===true)return '平台已记录这笔订单的付款，无需再次付款。';
  }
  if(message.kind==='order_paid'||/(我已付款|已经付[款了]|已付完|付款了|支付了)/u.test(message.text||''))
    return '付款状态还在核实，请不要重复付款，核对清楚后再处理。';
  const history=state.conversation_observation;
  if(history?.order_id&&history.order_id!==orderId)return unverifiable?repriceFallback:reply;
  const eligibleOffers=(state.offers||[]).filter(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&
    o.status==='delivered'&&!offerExpired(o,now)&&!o.reference_only&&(!o.bound_order_id||o.bound_order_id===orderId)&&
    o.options?.length===1&&Number.isSafeInteger(o.options[0].total_price_cents)&&
    o.options[0].total_price_cents>0&&Number.isFinite(Date.parse(o.delivered_at)));
  const since=now-30*60*1000;
  const submitted=history?.messages?.findLast(m=>m.direction==='inbound'&&m.type==='other'&&m.order_id===orderId&&m.text==='我已拍下，待付款');
  const after=new Date(Math.max(since,Date.parse(submitted?.sent_at)||0)).toISOString();
  const notice=manualPriceNotice(state,orderId,after);
  if(!notice||Date.parse(notice.sent_at)>now+2000)return unverifiable?repriceFallback:reply;
  const prices=new Set(eligibleOffers.map(o=>o.options[0].total_price_cents));
  if(facts&&freshOrder(facts,now)&&facts.status===1&&facts.unpaid===true&&!facts.paid&&!facts.paid_at&&
    Date.parse(facts.observed_at)>=Date.parse(notice.sent_at)&&prices.size===1&&prices.has(facts.amount_cents)){
    return `平台订单当前应付${(facts.amount_cents/100).toFixed(2)}元，订单页金额核对一致后可以付款。`;
  }
  return '店家已在平台操作改价，订单金额还在核对。请核对订单页，金额与店家确认一致后再付款。';
}

function xianyuPaymentGuard(identity,state,message,reply){
  const orderId=activeConversationOrderId(state,identity,message);
  if(!orderId)return null;
  const candidates=[...(state.related_orders||[]),state.bound_order].filter(o=>o?.order_id===orderId&&o.buyer_verified===true&&['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>o.identity?.[k]===identity[k]));
  const facts=candidates.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
  const instructions=String(reply||'').replace(/(?:不要|不用|无需|先别|请勿|暂不)(?:再|先|重复|\s)*(?:付款|支付)/g,'');
  const payInstruction=/(?:请|可以|去|再|先|完成).{0,12}(?:付款|支付)|按.{0,20}(?:付款|支付)|(?:付款后|付完款|支付后).{0,30}(?:改价|修改价格)/.test(instructions);
  const paymentClaim=payInstruction||/(?:已|已经|正在|马上|尽快|安排).{0,8}(?:收款|付款|支付|出票|采购)|(?:改好|已改|改价成功)|再拍|重新拍|订单号|订单编号|把订单.{0,6}(?:发我|给我)/.test(instructions);

  if(!paymentClaim)return null;
  if(facts&&([5,6].includes(facts.status)||facts.after_sale_pending))return '这笔订单已进入售后或关闭状态，请不要继续付款。';
  const offerRows=(state.offers||[]).filter(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.status==='delivered');
  // A seat-map quote carries one option per letter. The buyer's confirmed
  // letter selects the amount; only a single-option quote is self-evident.
  const confirmed=state.confirmation;
  const resolveOffer=o=>{
   const option=(confirmed?.offer_id===o.offer_id?o.options?.find(p=>p.label===confirmed.option):null)
    ||(o.options?.length===1?o.options[0]:null);
   return option&&Number.isSafeInteger(option.total_price_cents)&&option.total_price_cents>0?{offer:o,option}:null;
  };
  const selection=offerRows.map(resolveOffer).findLast(Boolean)||null;
  const offer=selection?.offer;
  const age=Date.now()-Date.parse(facts?.observed_at),fresh=Number.isFinite(age)&&age>=-2000&&age<=30000;
  if(!facts||!fresh)return '订单和改价状态还在核实，请不要重复下单或付款。';
  if(fresh&&facts.paid&&[3,4].includes(facts.status))return payInstruction?'这笔订单已发货，不需要再次付款。':null;
  const manual=humanSaleContext(state);
  if(fresh&&facts.paid&&facts.status===2&&manual?.total_cents===facts.amount_cents)return `已查到付款${(facts.amount_cents/100).toFixed(2)}元，按店家最新约定核实出票进度。`;
  if(!selection)return fresh&&facts.paid?'已查到这笔订单的付款记录，具体出票信息还需核对。':'订单价格还未核实，请先不要付款。';
    // 金额核对基于买家最新且已核实的需求：座位为原报价座位子集时，复用该报价的有效单价。
    const requestedQty=Number.isSafeInteger(state.request?.quantity)&&state.request.quantity>0?state.request.quantity:null;
    const verifiedUnit=selection.option.quote?.unit_price_cents;
    const quotedSeats=selection.option.names||[];
    const buyerSeats=state.request?.selected_seats||[];
    const seatsSubset=buyerSeats.length>0&&buyerSeats.length===requestedQty&&buyerSeats.every(n=>quotedSeats.includes(n));
    const amount=(requestedQty&&requestedQty!==selection.option.quantity&&seatsSubset&&Number.isSafeInteger(verifiedUnit)&&verifiedUnit>0)?verifiedUnit*requestedQty:selection.option.total_price_cents;
  if(fresh&&facts.paid&&[2,3,4].includes(facts.status)&&facts.amount_cents!==amount)return '已查到付款记录，但实付金额与报价不一致，需要先核对，请不要重复付款。';
  const reportedPaid=message.kind==='order_paid'||/(我已付款|已经付[款了]|已付完|付款了|支付了)/.test(message.text||'');
  if(reportedPaid&&!(fresh&&facts?.paid&&[2,3,4].includes(facts.status)&&facts.amount_cents===amount))return '付款状态还在核实，请不要重复付款，核对清楚后再处理。';
  if(/订单号|订单编号|把订单.{0,6}(?:发我|给我)|订单发我|订单给我/.test(reply||''))return '订单信息由我这边核对，请不要重复下单或付款。';
  if(facts.paid&&[2,3,4].includes(facts.status)&&facts.amount_cents===amount&&payInstruction)return `已核实这笔订单付款${(facts.amount_cents/100).toFixed(2)}元，出票进度还需核对。`;
  if(fresh&&facts.status===1&&facts.unpaid&&facts.amount_cents===amount)return null;
  const operation=(state.operations||[]).find(o=>o.operation_id==='reprice-'+offer.offer_id+'-'+orderId);
  if(operation?.status==='unknown')return '改价结果还没核实，请先不要付款，确认价格后再付。';
  if(['pending','running'].includes(operation?.status))return '改价正在处理中，请先不要付款。';
  if(fresh&&facts.status===1&&facts.unpaid&&facts.amount_cents!==amount)return !operation?'当前订单应付金额与报价不一致，尚未发起改价，请先不要付款。':'当前订单应付金额与报价不一致，需要核实，请先不要付款。';
  return null;
}

// Fail closed for transaction claims even if the model ignores its policy.
export function channelPurchaseReply(identity,state,message,reply,config){
  const terminal=observedOrder(state)||currentBoundOrder(state);
  if(!newInquiryApproved(state)&&[5,6].includes(terminal?.status)&&terminal.buyer_verified===true
    &&['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>terminal.identity?.[k]===identity[k])
    &&/(请.{0,12}(?:付款|支付)|可以付款|改价结果还没核实|确认价格后再付|安排出票|正在出票|还在出票|马上出票|重新拍|订单号|帮您改价)/.test(reply||''))return terminal.status===5?'这笔订单已退款，不再继续付款或下单。':'这笔订单已关闭，不再继续付款或下单。';
  if(identity.platform==='xianyu'){
    const guarded=xianyuPaymentGuard(identity,state,message,reply);if(guarded)return guarded;
    if(currentBoundOrder(state)||message.order_id||!newInquiryApproved(state)&&(state.related_orders||[]).some(o=>o.paid&&o.buyer_verified))return reply;
    const offer=(state.offers||[]).findLast(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.status==='delivered'&&Date.parse(o.expires_at)>Date.now()&&o.options?.length===1&&Number.isSafeInteger(o.options[0].total_price_cents)&&o.options[0].total_price_cents>0);
    const checkout=/(?:怎么|如何)(?:买|购买|拍|下单|付款)|购买流程/.test(message.text||'');
    const wrongInstruction=/(?:订单号|订单编号|把订单.{0,6}(?:发我|给我)|订单发我|订单给我)|(?:付款后|付完款|支付后).{0,30}(?:改价|修改价格)/.test(reply||'');
    if(offer&&(checkout||wrongInstruction)){
      if(/(已拍|拍下了|已经拍|我已付款|已经付|已付完|付款了|支付了)/.test(message.text||''))return '我先核对平台订单，请不要重复下单或付款。';
      return '请先拍下，暂时不要付款，我这边改价后您再付款。';
    }
    return reply;
  }
  if(identity.platform==='taobao'){
    return taobaoPurchaseReply(identity,state,message,reply,config);
  }
  if(identity.platform!=='pinduoduo')return reply;
  // Conversation text cannot certify a platform refund execution. Supplier
  // cancellation and a buyer asking for a refund are separate facts.
  if(/(?:我|我们|这边|客服).{0,8}已(?:经)?.{0,10}(?:同意|批准|登记|办理).{0,10}退款|退款.{0,8}(?:我|我们|这边).{0,8}已(?:经)?.{0,10}(?:同意|登记|办理)|(?:^|[，。！？；\n])\s*已(?:经)?(?:为您|帮您)?(?:同意|登记|办理)退款/.test(reply||''))return '退款进度需要核对平台处理记录，请以订单页的实际退款状态为准。';
  const transaction=/(改价|补款|先付|再付|拍下|拍单|付款|支付|商品链接|商品卡|拼单|已.{0,8}(安排|提交|下单|放单|出票)|正在.{0,8}(出票|处理))/;
  const negative=/^\s*(?:(?:请|您|你|先|暂时|目前|现在|也|暂|还|就)\s*)*(?:不要|不用|无需|无须|不必|先别|暂不|请勿)\s*(?:再|先|重复)?\s*(?:付款|支付|拍下|拍单|下单|补款|改价)(?:商品|订单)?(?:了|哦|哈|呀|即可|就行)?\s*$/;
  const transactionParts=String(reply).split(/[，。！？；\n]/).filter(part=>transaction.test(part)&&!negative.test(part));
  if(!transactionParts.length)return reply;
  // Pending verification is not an assertion that procurement was submitted.
  // Preserve this useful response instead of replacing it with another image request.
  const verificationOnly=transactionParts.every(part=>/正在(?:核实|核对|查询|确认)|还在(?:核实|核对|查询|确认)/.test(part)&&!/(?:请|先|去|再|可以).{0,8}(?:付款|支付|拍下|拍单|补款)|(?:已|已经).{0,8}(?:安排|提交|下单|放单|出票)/.test(part));
  const offers=(state.offers||[]).filter(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&Date.parse(o.expires_at)>Date.now());
  const offer=offers.findLast(o=>o.offer_id===state.confirmation?.offer_id)||offers.at(-1);
  const option=offer?.options?.find(o=>o.label===state.confirmation?.option)||(offer?.options?.length===1?offer.options[0]:null);
  const card=option?purchaseCard(identity,offer,option,offerPurchaseProduct(offer,config.channel_purchase)):null;
  const currentQuote=pddCurrentQuote(identity,state,message);
  if(currentQuote){
    if(currentQuote.status!=='delivered'&&!cardQuoteAcknowledged(currentQuote))return '本次选座的报价还未确认送达，请先不要付款。';
    const selection=currentQuote.options[0];
    return `本次选座${selection.quantity}张共${(selection.total_price_cents/100).toFixed(2)}元。`;
  }
  const orderId=activeConversationOrderId(state,identity,message);
  const orders=newInquiryApproved(state)&&state.inquiry_context.awaiting_order?[]:(state.related_orders||[]).filter(o=>!orderId||o.order_id===orderId);
  if(orders.some(o=>o.paid&&o.buyer_verified&&o.order_id===state.ticket_delivery_observation?.order_id&&
    state.ticket_delivery_observation.source==='verified_ticket_image_receipt'))return PDD_TICKET_SENT_TEXT;
  if(orders.some(o=>o.paid&&o.buyer_verified))return PDD_PAYMENT_FOUND_TEXT;
  if(/(已付|付完|付款了|支付了|我(?:已经|已)?付(?:过)?[款钱])/.test(message.text||''))return '我先核对平台订单，请不要重复付款。';
  // A buyer's question is answered by the model. Only an asserted transaction
  // state ("已改价，可以付款") is rewritten, so "是在小程序下单吗" no longer
  // comes back as a canned price line.
  const buyerAsking=/(?:[?？]|(?:吗|呢|嘛)\s*$|是不是|能不能|可不可以|怎么|在哪|哪个|多少钱|有没有)/.test(String(message.text||'').trim());
  const replyAsserts=/(?:已|已经).{0,10}(?:改价|下单|出票|安排|提交|放单)|(?:可以|请).{0,8}(?:付款|支付)/.test(String(reply||''));
  if(buyerAsking&&!replyAsserts)return reply;
  if(verificationOnly)return reply;
  // Missing demand/quotation is not evidence that the shop product is invalid.
  // Verified payment/order context above always takes precedence.
  if(!offer){
    if(message.image)return '这次报价尚未完成，需要核查，请先不要付款。';
    if(state.task_image||state.request?.cinema_name||state.request?.movie||(state.offers||[]).length)return '购票和订单处理结果还在核实，请先不要重复下单或付款，具体进度需店家核对。';
    return '请发一下选座截图，或告诉我影院、影片和场次，我帮您查价。';
  }
  if(!card||card.blocked)return '当前下单商品或规格尚未核实，请先不要付款，需要店家处理。';
  return `本次电影票共${((card.buyer_total_fen??card.total_fen)/100).toFixed(2)}元。`;
}

export const pddQuoteShop=identity=>identity?.platform==='pinduoduo'&&identity.shop_id==='383244981';

export function cardCheckoutTerms(card){
 return `电影票${card.ticket_count}张，预计实付${((card.buyer_total_fen??card.total_fen)/100).toFixed(2)}元，商品卡数量选${card.payload.purchase_quantity}件。`;
}

export function cardRetryDelay(receipt,attempt){
 if(receipt?.status!=='failed'||receipt.message_id||!/^not-submitted-[a-f0-9]{64}$/u.test(receipt.evidence_ref||''))return 0;
 return [5000,15000][attempt]||0;
}

export function cardCommandKey(quoteId,attempt=0){
 return 'card-'+quoteId+(attempt?':retry:'+attempt:'');
}

// A card confirmed on a later buyer message still belongs to the offer's
// original presentation event: that event owns the quote text/seat-image
// parents and is the event the desktop channel already knows. Reusing it keeps
// the normal card/terms enqueue, predecessor gate and receipt flow unchanged.
export function purchaseCardPlacement({store,scope,event,offer,card,state}){
 const eventId=offer?.source_message_id?scope+':'+offer.source_message_id:event.id;
 const source=eventId===event.id?{created:event.created}:store.db.prepare('SELECT created FROM events WHERE id=? AND scope=?').get(eventId,scope)||null;
 const delivered=Date.parse(offer?.delivered_at||(onQuoteCard(card)?offer?.created_at:'')||'');
 const total=card?.buyer_total_fen??card?.total_fen;
 const paidOrder=Number.isSafeInteger(total)
  ?(state?.related_orders||[]).find(o=>{
    if(o?.paid!==true||!Number.isSafeInteger(o.amount_cents)||o.amount_cents!==total)return false;
    const paidAt=Date.parse(o.paid_at);
    const paidTime=Number.isFinite(paidAt)?paidAt:Date.parse(o.observed_at);
    return Number.isFinite(paidTime)&&paidTime>=delivered;
   })||null
  :null;
 return {eventId,source,paidOrder};
}

export function sameQuoteCardFollowup(source,next){
 if(typeof source?.reply_consumer_id!=='string'||!source.reply_consumer_id||source.reply_consumer_id!==next?.reply_consumer_id||
   next.kind||next.origin||next.order_id||next.image||next.image_url||next.purchase_context||next.product_context)return false;
 return quoteOnlyFollowup(next)||/^(?:可以吗|能买吗|能拍吗|有票吗|还有票吗|多少钱|怎么拍|怎么买|怎么下单)[？?。！!\s]*$/u.test(String(next.text||'').trim());
}

export function quoteOnlyFollowup(message){
 if(!message||message.kind||message.origin||message.order_id||message.image||message.image_url||message.purchase_context||message.product_context||
  message.direction&&!['inbound','incoming'].includes(message.direction)||message.sender&&message.sender!=='buyer')return false;
 const text=String(message.text||'').normalize('NFKC').trim();
 return /^(?:那(?:就)?\s*)?(?:麻烦(?:您|你)?\s*(?:帮我)?\s*(?:看看|看一下|查一下|确认一下|确认下)?|帮我(?:看看|看一下|查一下|确认一下|确认下)?|看看|看一下|查一下|确认一下|确认下)[?？。！!～~\s]*$/u.test(text);
}

export function verifiedCardRetry(store,row,card){
 const attempt=card.checkout_retry_attempt;
 if(!pddQuoteShop(card.identity)||card.checkout_chain_version!==1||![1,2].includes(attempt)||
  row.id!==cardCommandKey(card.quote_id,attempt))return false;
 const first=store.db.prepare("SELECT body FROM commands WHERE id=? AND scope=? AND event_id=? AND type='goods_card'")
  .get(cardCommandKey(card.quote_id),row.scope,row.event_id);
 const original=first&&JSON.parse(first.body);
 if(!original||original.checkout_chain_version!==1||JSON.stringify(original.payload)!==JSON.stringify(card.payload)||
  original.product_version!==card.product_version||original.offer_id!==card.offer_id)return false;
 for(let i=0;i<attempt;i++){
  const prior=store.db.prepare("SELECT status,receipt FROM commands WHERE id=? AND scope=? AND event_id=? AND type='goods_card'")
   .get(cardCommandKey(card.quote_id,i),row.scope,row.event_id);
  if(prior?.status!=='failed'||!cardRetryDelay(JSON.parse(prior.receipt||'{}'),i))return false;
 }
 return true;
}

export function shortPddOrder(facts,card){
 const payload=card?.payload;
 if(!facts?.paid||!payload||facts.quote_id!==card.quote_id||facts.goods_id!==payload.goods_id||facts.sku_id!==payload.sku_id||
  !Number.isSafeInteger(facts.purchase_quantity)||facts.purchase_quantity<1||
  !Number.isSafeInteger(payload.purchase_quantity)||facts.purchase_quantity*2>payload.purchase_quantity)return null;
 return {actual_quantity:facts.purchase_quantity,expected_quantity:payload.purchase_quantity};
}

