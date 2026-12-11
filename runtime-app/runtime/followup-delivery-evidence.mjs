// Read existing genuine image receipts only; never refresh or create a delivery.
import {scopeKey} from './store.mjs';
import {sameOrderIdentity} from './order-context.mjs';
import {ticketCandidates,ticketEvidence} from './ticket-evidence.mjs';
const identifier=value=>typeof value==='string'&&value.length>0&&value.length<=500&&!/[\x00-\x1f]/.test(value);
export function followupDeliveryEvidence(store,identity,orderId,now=Date.now()){
 if(!['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>identifier(identity?.[k]))||!identifier(orderId))return [];
 const scope=scopeKey(identity),result=[],seen=new Set();
 try{
  for(const candidate of ticketCandidates(store,scope,orderId)){
   const proof=ticketEvidence(store,scope,candidate.selector,{requireDelivery:true});
   if(!proof?.delivered||proof.platform_order_id!==orderId||!sameOrderIdentity(proof.identity,identity)||!proof.source_command_id||seen.has(proof.source_command_id))continue;
   const command=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type='image' AND status='succeeded'").get(proof.source_command_id,scope);
   if(!command)continue;
   const body=JSON.parse(command.body),receipt=JSON.parse(command.receipt||'{}'),confirmed=Date.parse(receipt.observed_at);
   if(receipt.status!=='succeeded'||!identifier(receipt.message_id)||!Number.isFinite(confirmed)||confirmed>now+2000||confirmed<command.created-5000
    ||!sameOrderIdentity(body.identity,identity)||body.order_id!==orderId||body.png!==proof.image_data||body.expected_amount_cents!==proof.amount_cents)continue;
   seen.add(command.id);result.push({source:'verified_ticket_image_receipt',status:'CONFIRMED',identity:{...identity},order_id:orderId,command_id:command.id,message_id:receipt.message_id,confirmed_at:receipt.observed_at});
  }
 }catch{return [];}
 return result;
}
