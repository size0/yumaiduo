import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
import {pddFacts,channelPaymentMatches,channelManualHeld} from './channel-paid-orders.mjs';
import {cardCommandKey,verifiedCardRetry} from './channel-purchase.mjs';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const need=v=>{if(!v)throw Error('PDD_WANDA_PAYMENT_PROOF_INVALID');};
// Independent payment-card contract. No synthetic reprice receipt is created.
export function pddWandaProof(store,identity,orderId){
 const scope=scopeKey(identity);need(identity.platform==='pinduoduo'&&!channelManualHeld(store,scope));
 const row=store.db.prepare('SELECT * FROM channel_payment_evidence WHERE scope=? AND order_id=?').get(scope,orderId);need(row);
 const body=JSON.parse(row.body),raw=pddFacts(JSON.parse(row.raw)),original=pddFacts(body.paid_order),offer=body.frozen_offer;
 const card=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type='goods_card' AND status='succeeded'").get(row.card_id,scope);need(card);
 const sent=JSON.parse(card.body),receipt=JSON.parse(card.receipt||'{}'),option=offer?.options?.find(o=>o.label===body.option);
 const factRow=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,orderId);need(factRow);const facts=JSON.parse(factRow.body);
 const source=store.db.prepare('SELECT body FROM events WHERE scope=? AND id=?').get(scope,card.event_id),paidEvent=store.db.prepare('SELECT body FROM events WHERE scope=? AND id=?').get(scope,scope+':channel-paid:'+row.id);
 const sourceMessage=source&&JSON.parse(source.body).message,paidMessage=paidEvent&&JSON.parse(paidEvent.body).message;
 const key=createHash('sha256').update(JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id,orderId])).digest('hex');
 need(row.id==='pdd-paid:'+key&&row.order_key===key&&body.identity&&scopeKey(body.identity)===scope&&same(body.identity,identity)&&same(sent.identity,identity));
 need(offer?.provider==='wanda'&&option&&offer.offer_id===sent.offer_id&&option.label===sent.option&&offer.requirement_version===sent.requirement_version&&body.card_id===row.card_id&&(row.card_id===cardCommandKey(body.quote_id)||verifiedCardRetry(store,card,sent)));
 need(receipt.status==='succeeded'&&typeof receipt.message_id==='string'&&receipt.message_id&&same(receipt,body.card_receipt)&&same(sent.payload,body.card_payload));
 need(sent.quote_id===body.quote_id&&sent.payload?.quote_id===body.quote_id&&sent.payload.card_note===body.quote_id&&body.target_amount_cents===option.total_price_cents&&facts.payment_evidence_id===row.id&&channelPaymentMatches(facts,option.total_price_cents));
 need(sourceMessage?.reply_consumer_id===body.reply_consumer_id&&paidMessage?.reply_consumer_id===body.reply_consumer_id&&typeof body.reply_consumer_id==='string'&&body.reply_consumer_id);
 need(raw.paid&&!raw.after_sale_pending&&!raw.cancelled&&!raw.refunded&&raw.order_id===orderId&&raw.shop_id===identity.shop_id&&raw.buyer_id===identity.buyer_id&&raw.quote_id===body.quote_id&&raw.amount_cents===facts.amount_cents);
 need(original.paid&&original.order_id===orderId&&original.shop_id===identity.shop_id&&original.buyer_id===identity.buyer_id&&original.quote_id===body.quote_id);
 need(raw.goods_id===sent.payload.goods_id&&raw.sku_id===sent.payload.sku_id&&raw.purchase_quantity===sent.payload.purchase_quantity&&raw.paidAt===original.paidAt&&raw.placed===original.placed);
 need(offer.purchase_product?.goods_id===sent.payload.goods_id&&offer.purchase_product.sku_id===sent.payload.sku_id&&sent.payload.purchase_quantity*sent.quantity_unit_fen===sent.total_fen&&(sent.buyer_total_fen??sent.total_fen)===option.total_price_cents);
 const epoch=Date.parse(body.epoch),ack=Date.parse(receipt.observed_at);
 need(Number.isFinite(epoch)&&epoch<=card.created&&card.created<=ack&&ack<=original.placed&&original.placed<=original.paidAt&&original.paidAt<=Date.parse(body.paid_observed_at)&&original.placed<=Date.parse(offer.expires_at)+5*60000);
 need((body.payment_match_mode==='按购买数量核对'||body.payment_match_mode==='按实付金额核对')&&Number.isSafeInteger(facts.amount_cents)&&facts.amount_cents>0);
 if(body.payment_match_mode==='按实付金额核对'||sent.channel_settlement)need(facts.amount_cents===body.target_amount_cents);
 const link=store.db.prepare('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?').get(scope,orderId);need(link?.operation_id===row.id);
 return {payment_evidence_id:row.id,source_card_id:row.card_id,purchase_quote_id:body.quote_id,reply_consumer_id:body.reply_consumer_id,epoch:body.epoch,actual_paid_cents:facts.amount_cents,offer,option,facts};
}
