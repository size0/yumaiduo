import {checkIdentity,scopeKey} from './store.mjs';
import {pddFacts} from './channel-paid-orders.mjs';
import {pddObservation} from './manual-orders.mjs';
import {receptionAllowed} from './operator-policy.mjs';

const consumerValid=value=>typeof value==='string'&&value.length>0&&value.length<=200&&!/(?:[\s\x00-\x1f\x7f])/u.test(value);
const identifier=value=>typeof value==='string'&&value.length>0&&value.length<=200&&!/(?:[\s\x00-\x1f\x7f])/u.test(value);

// A rule-matched, unquoted virtual-goods order has no ticket evidence and no
// quote-bound payment row. This entry accepts ONE fresh official order
// observation from the shop's authenticated channel, verifies it through the
// existing manual-order observation predicate, and then delegates command
// creation and later authorization/state transitions to order-resolution.
//
// Two deliberate switches keep production unchanged until an operator enables
// the feature: the environment flag and the shop order_ship.auto_ship setting.
// AGENT_VIRTUAL_GOODS_SHIP_SINCE additionally excludes every order paid before
// the declared activation instant, so the existing test orders can never be
// auto-shipped by a later enablement.
export function createVirtualShipment({store,manualOrders,resolution,business,env,now=()=>Date.now()}){
  async function shipResolution(body){
    const binding=body?.binding;
    if(!binding||binding.platform!=='pinduoduo'||binding.policy!=='QUOTE_ONLY'||
      !identifier(binding.tenant_id)||!identifier(binding.shop_id)||!identifier(binding.binding_id)||
      !consumerValid(body.reply_consumer_id)||!identifier(body.rule?.id)||
      typeof body.content!=='string'||body.content.length>2000||
      typeof body.observed_at!=='string'||!Number.isFinite(Date.parse(body.observed_at))){
      throw Error('VIRTUAL_GOODS_SHIP_REQUEST_INVALID');
    }
    if(body.quantity!==undefined&&body.quantity!==null&&(!Number.isSafeInteger(body.quantity)||body.quantity<1||body.quantity>999999)){
      throw Error('VIRTUAL_GOODS_SHIP_REQUEST_INVALID');
    }
    if(env.AGENT_VIRTUAL_GOODS_SHIP_ENABLED!=='true')throw Error('VIRTUAL_GOODS_SHIP_DISABLED');
    const sinceRaw=String(env.AGENT_VIRTUAL_GOODS_SHIP_SINCE??'').trim();
    const since=Number.isFinite(Number(sinceRaw))&&Number(sinceRaw)>0?Number(sinceRaw):Date.parse(sinceRaw);
    if(!Number.isFinite(since)||since<=0)throw Error('VIRTUAL_GOODS_SHIP_ACTIVATION_REQUIRED');

    const order=body.order;
    const factsOrder=pddFacts({...(order||{}),note:order?.note??''},{allowMissingQuote:true});
    if(factsOrder.shop_id!==binding.shop_id)throw Error('VIRTUAL_GOODS_SHIP_ORDER_SCOPE_MISMATCH');
    const identity={platform:'pinduoduo',tenant_id:binding.tenant_id,shop_id:binding.shop_id,
      buyer_id:factsOrder.buyer_id,chat_id:'buyer:'+factsOrder.buyer_id};
    const scope=checkIdentity(identity);

    // The unified observation predicate is the same one used for manual paid
    // orders. It requires a fresh observed_at, a verified paid/awaiting-shipment
    // order, no after-sale, and no split/deposit payment.
    const facts=pddObservation(identity,order,body.observed_at,now());
    if(facts.order_id!==factsOrder.order_id||facts.status!==2||facts.paid!==true||facts.unpaid===true||
      facts.after_sale_pending===true||!Number.isSafeInteger(facts.amount_cents)||facts.amount_cents<=0){
      throw Error('VIRTUAL_GOODS_SHIP_ORDER_NOT_SHIPPABLE');
    }
    if(body.quantity!==undefined&&body.quantity!==null&&body.quantity!==factsOrder.purchase_quantity){
      throw Error('VIRTUAL_GOODS_SHIP_ORDER_CHANGED');
    }
    // The activation instant is compared with the platform payment time, not
    // with a client clock. Orders paid before enablement are never shipped.
    if(!Number.isFinite(factsOrder.paidAt)||factsOrder.paidAt<since)throw Error('VIRTUAL_GOODS_SHIP_BEFORE_ACTIVATION');

    const cfg=await business(identity,'config',{});
    const features=cfg?.features||cfg||{};
    if((features.order_ship?.auto_ship)!==true)throw Error('VIRTUAL_GOODS_SHIP_DISABLED');
    if(store.session(scope)?.human||!receptionAllowed(identity,{...cfg,...features}))throw Error('VIRTUAL_GOODS_SHIP_RECEPTION_DISABLED');

    // Persist the verified official observation before any command exists. The
    // observation is read-only evidence; it carries no transaction authority.
    manualOrders.observe(facts);

    return resolution.startVirtualShipment({
      identity,facts,
      rule:{id:body.rule.id,...(typeof body.rule.keyword==='string'?{keyword:body.rule.keyword.slice(0,200)}:{})},
      content:body.content,quantity:factsOrder.purchase_quantity,
      reply_consumer_id:body.reply_consumer_id,
    });
  }
  return shipResolution;
}
