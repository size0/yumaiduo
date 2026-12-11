// Business-purpose classification for outbound content while the shop's own
// price ("manual terms", established only by an operator-authored chat message)
// is still authoritative.
//
// INVARIANT (do not weaken): under manual terms an outbound reply may be sent
// only if it adds, changes or promises NO transaction condition. There are
// exactly two axes:
//   A. price: it asserts or changes a price / discount / fee;
//   B. delivery: it commits a delivery condition (issue deadline, price
//      difference, refund promise, compensation).
// Both axes empty => allowed. Payment verification and ticket-issuance facts
// ("已核实您支付的80元", "正在出票") report facts the order already proves and
// carry neither axis. A price statement is allowed only as a structurally
// verified echo of the operator's own quote.
//
// The classifier is about the *business claim a sentence makes*, never about
// banned keywords: "不需要补差价" has no number yet must be held, while
// "已核实您支付的80元" has a number yet must be sent.
import {manualPriorityQuote,humanSaleContext} from './human-sale-context.mjs';

// The manual price keeps its own lifetime. It must never be derived from the
// reception/takeover window (human takeover and manual price expiry are two
// independent facts), so this constant is the only TTL used for manual terms.
export const MANUAL_TERMS_TTL_MS=20*60*1000;

// Platform order/reprice notices arrive as non-text system lines. They prove
// what the platform did, not that a human priced this buyer's inquiry.
export const PLATFORM_SYSTEM_LINE=/^(?:我已修改价格|我已发货|你已发货|我已付款|我已拍下|点击发货|订单已发货|买家已(?:付款|拍下|收货)|卖家已(?:发货|修改价格|同意退款|拒绝退款))/u;

const normalize=value=>String(value||'').normalize('NFKC');
export function isPlatformSystemLine(value){return PLATFORM_SYSTEM_LINE.test(normalize(value).trim());}

// Which message may act as proof of an operator price. An explicit provenance
// field is authoritative; a legacy history without provenance may only prove
// operator authorship through a text bubble that is not a platform system line.
export function operatorMessageSource(message){
  if(!message||message.direction!=='outbound')return null;
  const source=message.source;
  if(typeof source==='string'&&source){
    if(source==='operator')return 'operator';
    if(source==='agent')return 'agent';
    if(source==='buyer')return 'buyer';
    if(/system|platform|auto|notice|agent/u.test(source))return 'platform_system';
    return source;
  }
  const text=normalize(message.text).trim();
  if(message.sender!=='human_or_other'||!text||isPlatformSystemLine(text))return null;
  return message.type==='text'?'operator':'unknown';
}
export function operatorEvidence(message){return operatorMessageSource(message)==='operator';}

// A payment/refund verification amount is a fact about money that already moved,
// not a price being asserted. Masking it keeps "已核实您支付的80元" out of axis A.
const PAYMENT_FACT=/((?:已?核实|已收到|确认收到|收到|已付|已付款|付款|支付|实付|到账|转账|收款|退款|退还|返还|退回)[^。！？!?\n]{0,16}?)(\d+(?:\.\d{1,2})?)\s*(?:元|块)/gu;
const STRUCTURE=/(?:取票码|票码|二维码|订单号|订单编号|验证码|手机号|联系电话|尾号|编号|座位号?)\s*[:：]?\s*[\dA-Za-z][\dA-Za-z\s-]{2,}|(?:20\d{2}[-/年.]\d{1,2}[-/月.]\d{1,2}|\d{1,2}月\d{1,2}[日号]?|\d{1,2}[:：]\d{2}|\d{1,2}排\s*\d{1,3}(?:号|座)?)/gu;
const PRICE_WORDS=/(?:价格|价钱|售价|票价|报价|原价|改价|降价|涨价|便宜|优惠|折扣|打折|抹零|少收|返现|白送|差价|补差|运费|手续费|包装费|服务费|金额|单价|总价)/u;
// Axis B: a *condition* is a specific deadline, a guarantee, a refund promise, a
// compensation or a price-difference payment. Vague progress adverbs (正在/尽快/
// 马上/稍后) describe issuance progress and stay allowed.
const DELIVERY_CONDITION=[
  /补\s*差价|价\s*差|补\s*款/u,
  /(?:保证|一定|绝对|包您|包你|包出票|包出|必出|无票退款|不成功退款|不成功就退|赔付|赔偿|全额退|随时退|秒退|包退)/u,
  /(?:今天|今晚|明天|后天|今早|明早|周[一二三四五六日天]|当天|\d{1,2}\s*点(?:前|之前|以前)?|\d{1,2}\s*(?:分钟|小时)内|半小时内|一小时内).{0,14}(?:出票|出票成功|取票码|票图|取票|发货|发您|发给你)/u,
  /(?:出票|发货|退款|退票).{0,14}(?:今天|今晚|明天|后天|当天|\d{1,2}\s*点(?:前|之前)?|\d{1,2}\s*(?:分钟|小时)内|半小时内|一小时内)/u,
  /(?:退款|退票|退货).{0,10}(?:可以退|能退|随时|全额|马上|立即|保证)/u,
];
const cents=value=>Math.round(Number(value)*100);
const seatPattern=/(?:第)?(\d{1,3})排\s*(\d{1,3})(?:号|座)?/gu;
const replySeats=text=>[...normalize(text).matchAll(seatPattern)].map(m=>`${Number(m[1])}排${Number(m[2])}座`);
const replyQuantity=text=>{
  const value=normalize(text);
  const digits=[...value.matchAll(/(\d{1,2})\s*张/gu)]
    .filter(match=>!/[元块每\/]\s*$/u.test(value.slice(0,match.index)))
    .map(match=>Number(match[1]));
  if(digits.length)return digits.at(-1);
  const words={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
  const head=/^([一二两三四五六七八九十])\s*张/u.exec(value.trim());
  return head?words[head[1]]:null;
};

// Every number that a customer would read as "the price" or "the amount".
export function priceClaims(value){
  const raw=normalize(value).trim();
  if(!raw)return [];
  const masked=raw.replace(PAYMENT_FACT,(_,lead)=>lead+' [PAYMENT_FACT] ').replace(STRUCTURE,' ');
  const claims=[],taken=[];
  const overlaps=(index,length)=>taken.some(span=>index<span[1]&&index+length>span[0]);
  const push=(amount,kind,index,length)=>{
    const value=cents(amount);
    if(!Number.isSafeInteger(value)||value<100||value>200000)return;
    if(overlaps(index,length))return;
    taken.push([index,index+length]);
    claims.push({amount_cents:value,kind,index});
  };
  for(const match of masked.matchAll(/(\d+(?:\.\d{1,2})?)\s*(?:元|块)/gu)){
    const after=masked.slice(match.index+match[0].length,match.index+match[0].length+4);
    const before=masked.slice(Math.max(0,match.index-18),match.index);
    const kind=/^\s*(?:一张|每张|\/张)/.test(after)?'unit':/(?:总价|一共|总共|共|合计|总计|总金额|售价|报价|单价)/.test(before)?'total':'amount';
    push(match[1],kind,match.index,match[0].length);
  }
  for(const match of masked.matchAll(/(?:^|[^\d.])(\d{2,5})\s*(?:一张|每张|\/张)/gu)){
    push(match[1],'unit',match.index,match[0].length);
  }
  for(const match of masked.matchAll(/(?:一共|总共|合计|总计|总价|共)\s*[:：]?\s*(\d{2,5})(?!\d|\s*(?:张|人|个|分钟|小时|排|座|点|日|月))/gu)){
    push(match[1],'total',match.index,match[0].length);
  }
  for(const match of masked.matchAll(/(?:单价|每张)\s*[:：]?\s*(\d+(?:\.\d{1,2})?)/gu)){
    push(match[1],'unit',match.index,match[0].length);
  }
  return claims;
}

export function manualTermsTextAnalysis(value){
  const raw=normalize(value).trim();
  const masked=raw.replace(PAYMENT_FACT,(_,lead)=>lead+' [PAYMENT_FACT] ').replace(STRUCTURE,' ');
  const claims=priceClaims(raw);
  return {
    text:raw,
    claims,
    price_intent:PRICE_WORDS.test(masked),
    delivery_condition:DELIVERY_CONDITION.some(pattern=>pattern.test(raw)),
    purpose:replyPurpose(raw),
  };
}

function replyPurpose(text){
  if(/(?:付款|支付|已付|收到您|收到你|核实到账|实付)/u.test(text))return 'payment_status';
  if(/(?:出票|取票码|票码|票图|发货|已出票)/u.test(text))return 'issuance_progress';
  if(/(?:取票|怎么取|入场|二维码|验票)/u.test(text))return 'pickup_instruction';
  if(/(?:退款|退票|改签|售后|发票|取消订单|售后)/u.test(text))return 'after_sale';
  return 'consultation';
}

// Reuse the existing quote objects (they already parse the operator's chat price
// against the current request) instead of inventing a parallel quote structure.
function quoteArithmetic(quote){
  if(!quote)return null;
  const quantity=Number.isInteger(quote.quantity)&&quote.quantity>0?quote.quantity:null;
  const unit=Number.isSafeInteger(quote.unit_cents)&&quote.unit_cents>0?quote.unit_cents:quantity&&Number.isSafeInteger(quote.total_cents)?Math.round(quote.total_cents/quantity):null;
  const total=Number.isSafeInteger(quote.total_cents)&&quote.total_cents>0?quote.total_cents:unit&&quantity?unit*quantity:null;
  return {...quote,quantity,unit_cents:unit,total_cents:total};
}
function messageAmounts(text){
  const amounts=[],units=[],totals=[];
  const masked=normalize(text).replace(STRUCTURE,' ');
  for(const match of masked.matchAll(/(\d+(?:\.\d{1,2})?)\s*(?:元|块)?/gu)){
    const value=cents(match[1]);
    if(!Number.isSafeInteger(value)||value<100||value>200000)continue;
    const after=masked.slice(match.index+match[0].length,match.index+match[0].length+4);
    if(/^\s*(?:一张|每张|\/张)/.test(after))units.push(value);else amounts.push(value);
  }
  return {amounts,units,totals};
}
function quoteFromOperatorMessages(state,proof){
  const messages=state?.conversation_observation?.messages||[];
  const index=messages.findIndex(message=>message.message_id===proof?.message_id);
  if(index<0)return null;
  const row=messages[index],text=normalize(row.text).trim();
  const next=messages[index+1],previous=messages[index-1];
  let unit_cents=null,total_cents=null,explicit_amounts=[];
  const parsed=messageAmounts(text);
  explicit_amounts=[...parsed.amounts];
  if(parsed.units.length)unit_cents=parsed.units.at(-1);
  if(/(?:总价|一共|总共|共|合计|总计)\s*[:：]?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|块)?/u.test(normalize(text))){
    const match=/(?:总价|一共|总共|共|合计|总计)\s*[:：]?\s*(\d+(?:\.\d{1,2})?)/u.exec(normalize(text));
    if(match)total_cents=cents(match[1]);
  }
  // The operator may split "53" and "一张" into two bubbles; both are operator
  // messages, so the pair is still a unit price.
  if(unit_cents===null&&/^\d+(?:\.\d{1,2})?\s*元?\s*$/u.test(text)&&next&&operatorEvidence(next)&&/^\s*(?:一张|每张|\/张)\s*$/u.test(normalize(next.text))){
    unit_cents=cents(text.replace(/[^\d.]/gu,''));
  }
  if(unit_cents===null&&previous&&operatorEvidence(previous)&&/^\s*(?:一张|每张|\/张)\s*$/u.test(text)){
    const prior=normalize(previous.text).trim();
    if(/^\d+(?:\.\d{1,2})?\s*元?\s*$/u.test(prior))unit_cents=cents(prior.replace(/[^\d.]/gu,''));
  }
  const quantity=Number.isInteger(state?.request?.quantity)&&state.request.quantity>0?state.request.quantity:null;
  if(unit_cents===null&&!total_cents&&explicit_amounts.length===1&&quantity===1)unit_cents=explicit_amounts[0];
  const total=total_cents??(unit_cents&&quantity?unit_cents*quantity:null);
  if(unit_cents===null&&total===null)return null;
  return {
    source:'operator_message',message_id:row.message_id,
    unit_cents,total_cents:total,quantity,
    explicit_amounts:[...new Set([...explicit_amounts,...(total_cents?[total_cents]:[])])],
    seats:(state?.request?.selected_seats||[]).map(seat=>{const seatMatch=seatPattern.exec(normalize(seat));seatPattern.lastIndex=0;return seatMatch?`${Number(seatMatch[1])}排${Number(seatMatch[2])}座`:normalize(seat);}),
  };
}
export function quoteFactsForEcho(state,identity,proof,now=Date.now()){
  if(!state||!identity)return null;
  const priority=quoteArithmetic(manualPriorityQuote(state,identity,state.current_message||{},now));
  if(priority?.message_id)return {...priority,source:'manualPriorityQuote'};
  const sale=quoteArithmetic(humanSaleContext(state,now));
  if(sale?.message_id)return {...sale,source:'humanSaleContext'};
  return quoteFromOperatorMessages(state,proof);
}
function showMatches(state,text){
  const request=state?.request||{};
  const raw=normalize(text);
  const dates=[...raw.matchAll(/(\d{1,2})月(\d{1,2})[日号]/gu)].map(match=>`${Number(match[1])}月${Number(match[2])}日`);
  const requestDate=String(request.date||'');
  if(dates.length&&/^\d{4}-\d{2}-\d{2}$/.test(requestDate)){
    const expected=`${Number(requestDate.slice(5,7))}月${Number(requestDate.slice(8,10))}日`;
    if(!dates.every(date=>date===expected))return false;
  }
  const times=[...raw.matchAll(/(\d{1,2})[:：](\d{2})/gu)].map(match=>`${Number(match[1])}:${match[2]}`);
  const requestTime=String(request.time||'');
  if(times.length&&/^\d{1,2}:\d{2}$/.test(requestTime)){
    const expected=`${Number(requestTime.split(':')[0])}:${requestTime.split(':')[1]}`;
    if(!times.every(time=>time===expected))return false;
  }
  const movies=[...raw.matchAll(/《([^》]{1,60})》/gu)].map(match=>match[1]);
  if(movies.length&&request.movie&&!movies.every(movie=>request.movie.includes(movie)||movie.includes(request.movie)))return false;
  return true;
}

// Structural echo of the operator's own quote: same task/requirement, same
// quote message, unexpired, and every asserted amount/quantity/seat/show
// consistent with the operator quote. Returns ok=false for anything new.
export function manualQuoteEcho({state,identity,text,proof,command,now=Date.now()}){
  if(!proof||proof.transactions_authorized!==false)return {ok:false,code:'NO_OPERATOR_TERMS'};
  if(!state||!identity)return {ok:false,code:'NO_CONTEXT'};
  const scope=JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id,identity.buyer_id,identity.chat_id]);
  if(proof.scope!==scope)return {ok:false,code:'SCOPE_CHANGED'};
  if(proof.task_id!==state.task_id)return {ok:false,code:'TASK_CHANGED'};
  if(!Number.isFinite(proof.at)||proof.at>now+2000||now-proof.at>MANUAL_TERMS_TTL_MS)return {ok:false,code:'QUOTE_EXPIRED'};
  if(command){
    if(command.task_id&&command.task_id!==state.task_id)return {ok:false,code:'TASK_CHANGED'};
    if(command.requirement_version&&command.requirement_version!==state.requirement_version)return {ok:false,code:'REQUIREMENT_CHANGED'};
    if(command.manual_quote_message_id&&command.manual_quote_message_id!==proof.message_id)return {ok:false,code:'QUOTE_MESSAGE_MISMATCH'};
  }
  const analysis=manualTermsTextAnalysis(text);
  if(analysis.delivery_condition)return {ok:false,code:'DELIVERY_CONDITION_CHANGED',analysis};
  if(!analysis.claims.length)return {ok:false,code:'NO_PRICE_CLAIM',analysis};
  const quote=quoteFactsForEcho(state,identity,proof,now);
  if(!quote)return {ok:false,code:'QUOTE_SOURCE_UNVERIFIED',analysis};
  const units=new Set([quote.unit_cents].filter(value=>Number.isSafeInteger(value)&&value>0));
  const totals=new Set([quote.total_cents,quote.unit_cents&&quote.quantity?quote.unit_cents*quote.quantity:null].filter(value=>Number.isSafeInteger(value)&&value>0));
  const explicit=new Set([...(quote.explicit_amounts||[]),...[...units],...[...totals]]);
  for(const claim of analysis.claims){
    const allowed=claim.kind==='unit'?units.has(claim.amount_cents)||explicit.has(claim.amount_cents)
      :claim.kind==='total'?totals.has(claim.amount_cents)||explicit.has(claim.amount_cents)
      :units.has(claim.amount_cents)||totals.has(claim.amount_cents)||explicit.has(claim.amount_cents);
    if(!allowed)return {ok:false,code:'PRICE_MISMATCH',claim,quote,analysis};
  }
  const quantity=replyQuantity(text);
  if(quantity!==null&&quote.quantity!==null&&quantity!==quote.quantity)return {ok:false,code:'QUANTITY_MISMATCH',quote,analysis};
  const seats=replySeats(text),knownSeats=quote.seats||[];
  if(seats.length&&knownSeats.length&&!seats.every(seat=>knownSeats.includes(seat)))return {ok:false,code:'SEAT_MISMATCH',quote,analysis};
  if(!showMatches(state,text))return {ok:false,code:'SHOW_MISMATCH',quote,analysis};
  return {ok:true,code:'MANUAL_QUOTE_ECHO',quote,analysis};
}

// The event-level decision. `hold=true` finishes the event as manual_terms; a
// payment status / issuance progress reply has both axes empty and is released.
export function manualTermsReplyGate({state,identity,text,proof,offer,price_reference,retained_offer_id,now=Date.now()}){
  if(offer||price_reference||retained_offer_id)return {hold:true,code:'AUTONOMOUS_QUOTE',purpose:'autonomous_quote',axes:{price:true,delivery:false},echo:null};
  const analysis=manualTermsTextAnalysis(text);
  const axes={price:analysis.price_intent||analysis.claims.length>0,delivery:analysis.delivery_condition};
  if(!axes.price&&!axes.delivery)return {hold:false,code:'NO_TRANSACTION_CONDITION',purpose:analysis.purpose,axes,echo:null,analysis};
  const echo=manualQuoteEcho({state,identity,text,proof,now});
  if(echo.ok)return {hold:false,code:'MANUAL_QUOTE_ECHO',purpose:'manual_quote_echo',axes,echo,analysis};
  return {hold:true,code:echo.code||'MANUAL_TERMS_PRIORITY',purpose:analysis.purpose,axes,echo,analysis};
}
