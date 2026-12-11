import {newInquiryApproved,observedOrder} from './order-context.mjs';

const officialHistory = {pinduoduo:'pdd_official_partial',taobao:'taobao_official_partial'};
const quantityWords = {一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
const ticketCount = value => /^\d+$/.test(value) ? Number(value) : quantityWords[value];
const isSeller = row => row?.direction==='outbound'&&row.sender==='human_or_other'&&row.type==='text';
const textOf = value => String(value||'').normalize('NFKC').trim();
const seatPattern = /(?:第)?(\d{1,3})排\s*(\d{1,3})(?:号|座)?/g;
const seatLabels = text => [...text.matchAll(seatPattern)].map(m=>`${Number(m[1])}排${Number(m[2])}座`);
const orderFollowup = /退款|售后|已付款|付款了|已支付|出票了吗|发货|取票码|确认收货|退票|取消订单/;
const newRequest = /(?:另(?:外|一)|再买|还想买|换(?:影院|场|座|排|一)|改(?:场|座|排|明天|后天)|不要这|换成|次日|明天|后天|周[一二三四五六日]|\d{1,2}月\d{1,2}日|\d{1,2}[:：.]\d{2})/;

function readSellerPrice(text){
  const price = /^(?:这场|这个位置|这个座位|给您)?\s*(?:(\d{1,2}|[一二两三四五六七八九十])\s*张\s*(?:一共|共计|共|总价|合计|是)?\s*)?(\d{1,4}(?:\.\d{1,2})?)\s*(?:元|块)?\s*(一张|每张|\/张)?\s*(?:就行|可以|可以出)?[。！!\s]*$/.exec(text);
  if(!price)return null;
  const cents=Math.round(Number(price[2])*100);
  if(cents<100||cents>200000)return null;
  return {cents,quantity:price[1]?ticketCount(price[1]):null,unit:!!price[3]};
}

function changesQuoteScope(text, request, seats){
  if(newRequest.test(text))return true;
  if(/(?:影院|影城|万达|IMAX|CINITY|杜比厅)/i.test(text)&&!text.includes(request.cinema_name.trim()))return true;
  if(seatLabels(text).some(seat=>!seats.includes(seat)))return true;
  const specifiedCount=/(\d{1,2}|[一二两三四五六七八九十])\s*张/.exec(text);
  return !!specifiedCount&&ticketCount(specifiedCount[1])!==request.quantity;
}

// A merchant's chat price has authority over the reply only.
export function manualPriorityQuote(state,identity,message={},now=Date.now()){
  const history=state.conversation_observation,request=state.request;
  if(!['xianyu','pinduoduo','taobao'].includes(identity.platform)||!history||history.status!=='verified'||history.task_id!==state.task_id||
    (identity.platform==='xianyu'?!!history.source:history.source!==officialHistory[identity.platform])||
    newInquiryApproved(state)||message.order_id||message.image||message.image_url||orderFollowup.test(textOf(message.text)))return null;
  const order=observedOrder(state);
  if(order&&([2,3,4,5,6].includes(order.status)||order.after_sale_pending))return null;
  const captured=Date.parse(history.captured_at);
  if(!Number.isFinite(captured)||captured>now+2000||now-captured>900000||!request?.cinema_name||!request.movie||!request.date||!request.time||
    !Number.isSafeInteger(request.quantity)||request.quantity<1||request.quantity>20)return null;
  const seats=(request.selected_seats||[]).flatMap(seat=>seatLabels(textOf(seat)));
  if(seats.length!==request.quantity||new Set(seats).size!==seats.length)return null;
  const rows=history.messages||[];
  let candidate=null;
  for(const [index,row] of rows.entries()){
    if(!isSeller(row)||!row.message_id||row.message_id.startsWith('local-'))continue;
    const at=Date.parse(row.sent_at);
    if(!Number.isFinite(at)||now-at>900000||at>now+2000)continue;
    const text=textOf(row.text);
    let parsed=readSellerPrice(text),priceId=row.message_id;
    if(!parsed&&/^(?:一张|每张|\/张)$/.test(text)){
      const previous=rows[index-1],previousAt=Date.parse(previous?.sent_at);
      if(isSeller(previous)&&at>=previousAt&&at-previousAt<=10000&&/^\d{1,4}(?:\.\d{1,2})?(?:元|块)?$/.test(textOf(previous.text))){
        parsed=readSellerPrice(textOf(previous.text)+text);
        priceId=previous.message_id;
      }
    }
    if(parsed)candidate={parsed,at,index,priceId};
  }
  if(!candidate)return null;
  const {parsed,at,index,priceId}=candidate;
  if(Number.isSafeInteger(state.inquiry_context?.source_received_at)&&at<state.inquiry_context.source_received_at)return null;
  const priorBuyer=rows.slice(0,index).findLast(row=>row.direction==='inbound'&&row.sender==='buyer'&&
    at-Date.parse(row.sent_at)>=0&&at-Date.parse(row.sent_at)<=120000&&
    (row.type==='image'||seatLabels(textOf(row.text)).some(seat=>seats.includes(seat))||/价|多少钱/.test(textOf(row.text))));
  if(!priorBuyer||(!parsed.unit&&(parsed.quantity===null?request.quantity!==1:parsed.quantity!==request.quantity)))return null;
  if(rows.slice(index+1).some(row=>row.direction==='inbound'&&(row.type==='image'||changesQuoteScope(textOf(row.text),request,seats)))||
    changesQuoteScope(textOf(message.text),request,seats))return null;
  return {message_id:priceId,total_cents:parsed.cents*(parsed.unit?request.quantity:1),quantity:request.quantity,seats,transactions_authorized:false};
}

export function isQuoteOrCheckoutReply(text, inbound=false){
  const value=textOf(text);
  if(inbound&&/^(?:好(?:的)?|可以(?:的)?|是(?:的)?|确定|确认|要|买|行|嗯+|OK|[?？]+)[。！!\s]*$/i.test(value))return true;
  return /报价|价格|多少钱|多少[块元]|[0-9]+(?:\.[0-9]{1,2})?\s*(?:块|元)|便宜|优惠|链接|商品卡|下单|拍下|改价|付款/.test(value);
}

export function manualPriorityReply(quote){
  return `按店家刚才的报价，${quote.quantity}张共${(quote.total_cents/100).toFixed(2)}元。下单请以店家发来的订单为准。`;
}
// Read-only conversation facts. A seller's price is never a procurement contract.
export function humanSaleContext(state,now=Date.now()){
 const h=state.conversation_observation;
 if(h?.status!=='verified'||h.task_id!==state.task_id)return null;
 const rows=h.messages||[],human=m=>m?.direction==='outbound'&&m.sender==='human_or_other'&&m.type==='text';
 const quotes=rows.flatMap((m,i)=>{
  if(!human(m))return [];
  if(/^\s*\d+(?:\.\d{1,2})?\s*(?:元)?\s*(?:一张|每张|\/张)\s*$/.test(m.text||''))return [m];
  const prev=rows[i-1],elapsed=Date.parse(m.sent_at)-Date.parse(prev?.sent_at);
  if(human(prev)&&/^\s*\d+(?:\.\d{1,2})?\s*(?:元)?\s*$/.test(prev.text||'')&&/^\s*(?:一张|每张|\/张)\s*$/.test(m.text||'')&&elapsed>=0&&elapsed<=10000)
   return [{...m,text:prev.text+'每张',price_message_id:prev.message_id}];
  return [];
 });
 const quote=quotes.at(-1);
 if(!quote)return null;
 const at=Date.parse(quote.sent_at),age=now-at,quantity=state.request?.quantity;
 if(!Number.isFinite(age)||age<0||age>900000||!Number.isInteger(quantity)||quantity<1||quantity>20||rows.some(m=>m.direction==='inbound'&&m.type==='image'&&Date.parse(m.sent_at)>at))return null;
 const unit=Math.round(Number(quote.text.match(/\d+(?:\.\d{1,2})?/)[0])*100);
 if(!Number.isSafeInteger(unit)||unit<=0)return null;
 return {source:'verified_human_chat',message_id:quote.message_id,...(quote.price_message_id?{price_message_id:quote.price_message_id}:{}),unit_cents:unit,quantity,total_cents:unit*quantity,transactions_authorized:false};
}
export function humanSaleReply(reply,state,message){
 const context=humanSaleContext(state);
 if(!context||typeof reply!=='string'||message.image_url||message.image)return reply;
 // Preserve ordinary replies and every existing actual delivery/after-sale path.
 const order=observedOrder(state);
 if(order&&([3,4,5,6].includes(order.status)||order.after_sale_pending))return reply;
 if(!/查不到|没查到|无法报价|发.{0,8}截图|订单信息还在核实/.test(reply))return reply;
 const age=Date.now()-Date.parse(order?.observed_at);
 if(order?.paid===true&&order.status===2&&order.amount_cents===context.total_cents&&Number.isFinite(age)&&age>=-2000&&age<30000)return `已核实付款${(context.total_cents/100).toFixed(2)}元。`;
 if(!order&&/^(?:OK|ok|好的?|可以|嗯呢?|我要|要|买|两|二|\d|张|票|[，。！!\s])+$/i.test(message.text||''))return `好的，${context.quantity}张共${(context.total_cents/100).toFixed(2)}元。`;
 return reply;
}

export function humanOccupancyContext(state,now=Date.now()){
 const h=state.conversation_observation;
 if(h?.status!=='verified'||h.task_id!==state.task_id)return null;
 const row=h.messages?.findLast(m=>m.sender==='human_or_other'&&m.type==='text'&&/(?:我|这边|店家).{0,5}(?:已(?:经)?锁|锁了|锁好)|已经锁座|座位锁好了/.test(m.text||'')&&!/没|未|不|别/.test(m.text||''));
 const age=now-Date.parse(row?.sent_at);
 if(!row||!Number.isFinite(age)||age<0||age>600000||state.inquiry_context?.task_id===state.task_id&&Date.parse(row.sent_at)<state.inquiry_context.source_received_at)return null;
 return {message_id:row.message_id,text:row.text,transactions_authorized:false};
}
export function humanOccupancyReply(reply,state){
 if(!humanOccupancyContext(state)||!/已售|售出|别人买|被买走/.test(reply||''))return reply;
 return '这些座位目前显示被占用，店家已说明在处理锁座，具体出票进度以店家核实结果为准。';
}
