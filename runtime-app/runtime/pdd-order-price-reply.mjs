import {partialConversation} from './conversation-observation.mjs';
import {newInquiryApproved,verifiedOrder} from './order-context.mjs';

const orderNumber=/^订单(?:编号|号)\s*[:：]\s*(\d{6}-\d{15})$/;
const orderIdPattern=/^\d{6}-\d{15}$/;
const latestReferenceMs=30*60*1000;
const newPurchase=/(?:另外|再买|还想买|重新买|另一个|换[个家部场]|下一场|新[的]?场次|(?:周|星期)[一二三四五六日天]|(?:今天|明天|后天).{0,12}(?:场|点|\d)|\d{1,2}[:：]\d{2}|\d{1,2}月\d{1,2}(?:日|号))/;
const priceQuestion=/(?:多少钱|多少[元块]|(?:怎么|为什么|为啥|咋)(?:又|变|改|多|少|贵|便宜)|不是.{0,16}(?:\d|这个价)|价格.{0,8}(?:不对|变了|多少)|变价|差价)/;
const selectedSeat=/^\d{1,3}(?:\s*[-–—－]\s*\d{1,3}|\s*排\s*\d{1,3}(?:\s*(?:号|座))?)[。！？!?.\s]*$/;
const pendingReply='这笔订单的金额需要按平台记录核对，请先不要重复付款。';

export function pddOrderPriceReference(identity,state,message,now=Date.now()){
  if(identity.platform!=='pinduoduo'||message.image||message.image_url||newInquiryApproved(state))return null;
  const text=String(message.text||'').trim().normalize('NFKC');
  if(newPurchase.test(text)||!priceQuestion.test(text)&&!selectedSeat.test(text))return null;
  if(orderIdPattern.test(message.order_id||''))return {orderId:message.order_id};

  let history;
  try{history=partialConversation(message.conversation,identity,now);}catch{return null;}
  const recent=(history?.rows||[]).filter(row=>row.direction==='inbound'&&
    !row.messageId.startsWith('local-')&&row.sentAtMs<=now&&row.sentAtMs>=now-latestReferenceMs);
  const references=recent.filter(row=>row.messageType===1).flatMap(row=>{
    const match=orderNumber.exec(row.content.trim());
    return match?[{orderId:match[1],at:row.sentAtMs}]:[];
  });
  if(!references.length)return null;
  const lastReference=Math.max(...references.map(row=>row.at));
  if(recent.some(row=>row.sentAtMs>lastReference&&(row.messageType===2||newPurchase.test(row.content))))return null;
  const ids=[...new Set(references.map(row=>row.orderId))];
  return {orderId:ids.length===1?ids[0]:null};
}

export function pddOrderPriceReply(facts,identity,orderId,now=Date.now()){
  if(!orderId||facts?.order_id!==orderId||!verifiedOrder(identity,facts))return pendingReply;
  const observed=Date.parse(facts.observed_at);
  if(observed>now+2000||now-observed>latestReferenceMs)return pendingReply;
  if(facts.status===5||facts.after_sale_pending)return '这笔订单涉及售后，金额和退款进度请以平台订单详情为准。';
  if(facts.status===6)return '这笔订单已关闭，请以平台订单详情为准。';
  const paidAt=Date.parse(facts.paid_at);
  if(facts.paid!==true||facts.unpaid||![2,3,4].includes(facts.status)||facts.amount_cents<=0||
    !Number.isFinite(paidAt)||paidAt<1||paidAt>observed+2000)return pendingReply;
  const prefix=facts.status===4?'这笔订单已签收，':facts.status===3?'这笔订单已发货，':'';
  return `${prefix}平台订单实收${(facts.amount_cents/100).toFixed(2)}元。刚才的座位参考价不会更改这笔订单的实付金额。`;
}
