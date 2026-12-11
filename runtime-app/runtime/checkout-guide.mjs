import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {purchaseCard} from './operator-policy.mjs';
import {offerPurchaseProduct} from './inbound-product.mjs';
import {scopeKey} from './store.mjs';

const bytes=readFileSync(new URL('./checkout-guide.png',import.meta.url));
const png=bytes.toString('base64');
export const checkoutGuideHash=createHash('sha256').update(bytes).digest('hex');
export const checkoutGuideCaption='下图仅为拍下操作示意，图中的15元不是本次报价；票价以本次报价及订单改价结果为准，先不要付款。';
export const checkoutQuestion=text=>/(?:怎么|如何|咋|怎样).{0,8}(?:拍|买|下单)|(?:购买|下单|拍下)(?:流程|步骤|方法)|不会(?:拍|买|下单)|(?:发|给|哪个|哪一个|哪个下单|拍哪个).{0,4}(?:链接|卡片)|直接拍|(?:下单|付款|购买)链接/u.test(text||'');

// This picture shows Xianyu checkout. Never add it to quantity-based PDD cards.
export function checkoutGuideEligible(identity,state,message,text){
 if(identity?.platform!=='xianyu'||message?.origin||!message?.id||!state?.task_id)return false;
 if(/已拍|拍下了|已经拍|付[了过]|已(?:经)?付|付款[了过]|支付[了过]|发货|出票|退款|售后|取消|关闭/u.test(message.text||''))return false;
 // 只要本轮回复在引导“先拍下、先别付款、改好价再付”，就带上拍下操作示意图；
 // 不再要求买家先问“怎么拍/怎么买”——那是消息措辞差异，不是业务差异。
 if(!/(?:拍下|拍单|下单|立即购买|确认购买)/u.test(text||''))return false;
 if(!/(?:先别|先不要|不要|暂时不要).{0,3}付款/u.test(text||''))return false;
 if(!/(?:改好价|改价|修改价格|调价)/u.test(text||''))return false;
 if(state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||state.delivery_order_context)return false;
 if((state.operations||[]).some(o=>['pending','running','unknown','succeeded'].includes(o.status)))return false;
 return true;
}

// Answer an explicit checkout question without mistaking another seat's old card
// for the current selection. This function never creates or retries a card.
export function pddCheckoutReply(store,identity,state,message,reply,config){
 if(identity.platform!=='pinduoduo'||message.origin||!checkoutQuestion(message.text)||message.order_id||
  /已拍|拍下了|已经拍|已(?:经)?付|付款[了过]|发货|出票|退款|售后|取消|关闭/u.test(message.text||'')||
  state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.after_sale_context||
  (state.operations||[]).some(o=>['pending','running','unknown','succeeded'].includes(o.status)))return reply;
 const offer=(state.offers||[]).findLast(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.status==='delivered'&&Date.parse(o.expires_at)>Date.now());
 if(!offer){
  const prior=(state.offers||[]).findLast(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&o.status==='delivered'&&Number.isFinite(Date.parse(o.expires_at))&&Date.parse(o.expires_at)<=Date.now()&&o.options?.length===1);
  if(prior)return '刚才的报价已过有效期，需要重新核价后再提供本次下单卡片，请先不要付款。';
 }
 const option=offer?.options?.find(o=>state.confirmation?.offer_id===offer.offer_id&&o.label===state.confirmation.option)||(offer?.options?.length===1?offer.options[0]:null);
 const card=option&&purchaseCard(identity,offer,option,offerPurchaseProduct(offer,config.channel_purchase));
 if(!card||card.blocked)return reply;
 const rows=store.db.prepare("SELECT body,receipt FROM commands WHERE scope=? AND type='goods_card' AND status='succeeded'").all(scopeKey(identity));
 const delivered=rows.some(row=>{const b=JSON.parse(row.body),ack=JSON.parse(row.receipt||'{}');return b.offer_id===offer.offer_id&&b.option===option.label&&b.quote_id===card.quote_id&&b.product_version===card.product_version&&JSON.stringify(b.payload)===JSON.stringify(card.payload)&&ack.status==='succeeded'&&typeof ack.message_id==='string'&&ack.message_id.length>0;});
 return delivered?'请点击本次选座对应的商品卡，再点“发起拼单”，核对金额与本次报价一致后再付款；金额不一致先不要付款。':
  '本次选座对应的下单入口尚未成功送达，请先不要使用之前的卡片下单或付款，需要店家处理当前下单入口。';
}

export function checkoutGuidePart(identity,state,message,text,delivery){
 if(!checkoutGuideEligible(identity,state,message,text))return null;
 return {type:'image',body:{...delivery,png,checkout_guide:{sha256:checkoutGuideHash,source_message_id:message.id,instruction_text:text}}};
}

export function authorizeCheckoutGuide(command,state,message){
 const guide=command.checkout_guide;
 return command.task_id===state?.task_id&&guide?.sha256===checkoutGuideHash&&guide.source_message_id===message?.id&&command.png===png
  &&checkoutGuideEligible(command.identity,state,message,guide.instruction_text);
}
