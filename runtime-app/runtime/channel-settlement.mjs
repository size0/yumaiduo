import {scopeKey} from './store.mjs';

const VERSION='pdd-discount-nearest-v1';
const FLOOR_VERSION='pdd-discount-nearest-floor-v2';
const positive=v=>Number.isSafeInteger(v)&&v>0&&v<=1_000_000_000;
const requireValue=(v)=>{if(!v)throw Error('CHANNEL_SETTLEMENT_INVALID');};
const halfUp=(n,d)=>(n*2n+d)/(2n*d);
function computePlan(base,unit,{discount_bps=9900,rounding='nearest',cost_floor_fen=0}={},legacy=false){
  requireValue(positive(base)&&positive(unit)&&unit<=100_000_000&&discount_bps===9900&&rounding==='nearest'&&Number.isSafeInteger(cost_floor_fen)&&cost_floor_fen>=0);
  requireValue(legacy||cost_floor_fen<=base);
  requireValue(BigInt(unit)*BigInt(discount_bps)%10000n===0n);
  let quantity=halfUp(BigInt(base)*10000n,BigInt(unit)*BigInt(discount_bps));
  requireValue(quantity>=1n&&quantity<=999999n);
  let version=VERSION;
  if(!legacy&&quantity*BigInt(unit)*BigInt(discount_bps)/10000n<BigInt(cost_floor_fen)){
    quantity+=1n;version=FLOOR_VERSION;
  }
  requireValue(quantity<=999999n);
  const gross=quantity*BigInt(unit),net=halfUp(gross*BigInt(discount_bps),10000n);
  requireValue(gross<=1000000000n&&net>0n&&net<=1000000000n&&net>=BigInt(cost_floor_fen));
  return {version,base_target_total_fen:base,buyer_total_fen:Number(net),card_total_fen:Number(gross),
    discount_total_fen:Number(gross-net),quantity_unit_fen:unit,purchase_quantity:Number(quantity),
    discount_bps,rounding,adjustment_fen:Number(net)-base,cost_floor_fen};
}
export function settlementPlan(base,unit,options={}){
  return computePlan(base,unit,options);
}
export function verifySettlement(plan){
  if(!plan||![VERSION,FLOOR_VERSION].includes(plan.version))throw Error('CHANNEL_SETTLEMENT_INVALID');
  const expected=computePlan(plan.base_target_total_fen,plan.quantity_unit_fen,plan,plan.version===VERSION);
  requireValue(Object.keys(expected).length===Object.keys(plan).length&&Object.entries(expected).every(([k,v])=>plan[k]===v));
  return plan;
}
function sourceContract(store,identity,quote){
  if(!quote.supplier_contract_reference)return null;
  const saved=store.getReference(scopeKey(identity),quote.supplier_contract_reference);
  const {kind,...contract}=saved;
  requireValue(kind==='liangpiao_supplier_contract'&&Object.keys(contract.identity||{}).length===Object.keys(identity).length&&Object.keys(identity).every(k=>contract.identity[k]===identity[k]));
  return contract;
}
function costFloor(quote,contract){
  const data=contract||quote;
  if(data.allow_rounding_below_cost===true)return 0;
  const floor=contract?contract.pricing_cost_cents:quote.channel_cost_floor_fen;
  requireValue(positive(floor));
  return floor;
}
function adjustQuote(store,identity,quote,plan){
  verifySettlement(plan);
  if(quote.channel_settlement){
    requireValue(JSON.stringify(quote.channel_settlement)===JSON.stringify(plan)&&quote.total_price_cents===plan.buyer_total_fen);
    return quote;
  }
  requireValue(quote.status==='quoted'&&quote.total_price_cents===plan.base_target_total_fen);
  const contract=sourceContract(store,identity,quote);
  requireValue(plan.buyer_total_fen>=costFloor(quote,contract));
  const value=structuredClone(quote),seats=value.selected_seats;
  requireValue(Array.isArray(seats)&&seats.length>0&&value.quantity===seats.length);
  if(seats.every(s=>s.unit_price_cents===undefined)){
    let remainder=plan.base_target_total_fen%seats.length;
    seats.forEach(seat=>{seat.unit_price_cents=Math.floor(plan.base_target_total_fen/seats.length)+(remainder-->0?1:0);});
  }
  requireValue(seats.every(s=>positive(s.unit_price_cents)));
  requireValue(seats.reduce((n,s)=>n+s.unit_price_cents,0)===plan.base_target_total_fen);
  const base=BigInt(plan.base_target_total_fen),net=BigInt(plan.buyer_total_fen);
  const units=seats.map(s=>Number(BigInt(s.unit_price_cents)*net/base));
  let remaining=plan.buyer_total_fen-units.reduce((a,b)=>a+b,0);
  requireValue(remaining>=0&&remaining<seats.length);
  seats.forEach((seat,index)=>{seat.unit_price_cents=units[index]+(remaining-->0?1:0);requireValue(positive(seat.unit_price_cents));});
  value.total_price_cents=plan.buyer_total_fen;
  value.unit_price_cents=new Set(seats.map(s=>s.unit_price_cents)).size===1?seats[0].unit_price_cents:null;
  value.channel_settlement=structuredClone(plan);
  if(contract){
    requireValue(contract.total_sell_cents===plan.base_target_total_fen);
    value.supplier_contract_reference=store.reference(scopeKey(identity),'liangpiao_supplier_contract',{
      ...contract,total_sell_cents:plan.buyer_total_fen,channel_settlement:structuredClone(plan),
      channel_pricing_base_reference:quote.supplier_contract_reference,
    });
  }
  return value;
}
export function finalizeChannelOffer(store,identity,offer,config){
  const policy=config.channel_pricing;
  if(policy?.enabled!==true){
    if(offer.options.some(o=>o.quote?.channel_settlement||o.channel_settlement))throw Error('CHANNEL_SETTLEMENT_CONFIGURATION_CHANGED');
    return offer;
  }
  requireValue(offer.status==='draft'&&!offer.delivered_at);
  requireValue(identity.platform==='pinduoduo'&&identity.tenant_id==='107'&&identity.shop_id==='383244981'&&policy.discount_bps===9900&&policy.rounding==='nearest');
  const unit=offer.purchase_product?.quantity_unit_fen??offer.purchase_product?.quantity_unit_yuan*100;
  requireValue(offer.purchase_product?.auto_send_card===true&&!offer.purchase_product.blocked);
  for(const option of offer.options){
    if(option.quote?.channel_settlement){
      const plan=verifySettlement(option.quote.channel_settlement);
      requireValue(plan.quantity_unit_fen===unit&&plan.discount_bps===policy.discount_bps&&plan.rounding===policy.rounding&&option.total_price_cents===plan.buyer_total_fen);
      option.channel_settlement=structuredClone(plan);
      continue;
    }
    const plan=settlementPlan(option.total_price_cents,unit,{...policy,cost_floor_fen:costFloor(option.quote,sourceContract(store,identity,option.quote))});
    option.quote=adjustQuote(store,identity,option.quote,plan);
    option.total_price_cents=plan.buyer_total_fen;option.unit_price_cents=option.quote.unit_price_cents;
    option.channel_settlement=structuredClone(plan);
  }
  return offer;
}
export function clearChannelSettlementForConcession(store,identity,quote){
  if(!quote.channel_settlement)return quote;
  verifySettlement(quote.channel_settlement);
  const value=structuredClone(quote),contract=sourceContract(store,identity,quote);
  delete value.channel_settlement;
  if(contract){
    requireValue(JSON.stringify(contract.channel_settlement)===JSON.stringify(quote.channel_settlement));
    delete contract.channel_settlement;delete contract.channel_pricing_base_reference;
    value.supplier_contract_reference=store.reference(scopeKey(identity),'liangpiao_supplier_contract',contract);
  }
  return value;
}
export function reapplyChannelSettlement(store,identity,fresh,offer,option){
  const plan=option.channel_settlement;
  if(!plan)return fresh;
  requireValue(identity.platform==='pinduoduo'&&identity.tenant_id==='107'&&identity.shop_id==='383244981');
  return adjustQuote(store,identity,fresh,plan);
}
