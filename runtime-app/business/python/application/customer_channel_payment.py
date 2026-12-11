"""Independent native verification of Runtime PDD payment evidence.

Only the official order projection and the exact acknowledged Runtime card
may authorize procurement. A card receipt never stands in for payment.
"""
from datetime import datetime
import json
import time
from .customer_channel_order_facts import parse_order


def _ms(value):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        raise ValueError('PDD_PAYMENT_TIME_INVALID')
    return parsed.timestamp()*1000


def _facts(db, raw, body, identity):
    fallback = body.get('association_strategy') == 'EXACT_CARD_TERMS'
    facts = parse_order(raw, allow_missing_quote=fallback)
    if not fallback:
        return facts
    if facts['quote_id'] is not None:
        raise ValueError('PDD_ASSOCIATION_STRATEGY_INVALID')
    matches = []
    rows = db.execute("SELECT * FROM commands WHERE type='goods_card' AND status='succeeded' AND json_extract(body,'$.identity.platform')='pinduoduo' AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.identity.buyer_id')=?", (identity['tenant_id'], identity['shop_id'], identity['buyer_id'])).fetchall()
    for row in rows:
        card, ack = json.loads(row['body']), json.loads(row['receipt'] or '{}')
        p = card.get('payload') or {}
        archived = db.execute('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?', (row['scope'], card.get('offer_id'))).fetchone()
        offer = json.loads(archived[0]) if archived else {}
        if (p.get('goods_id') == facts['goods_id'] and p.get('sku_id') == facts['sku_id']
                and p.get('purchase_quantity') == facts['purchase_quantity']
                and card.get('buyer_total_fen', card.get('total_fen')) == facts['order_amount_fen']
                and ack.get('status') == 'succeeded' and isinstance(ack.get('message_id'), str) and ack['message_id']
                and row['created'] <= _ms(ack.get('observed_at', '')) <= facts['placed_at']*1000 <= _ms(offer.get('expires_at', ''))):
            matches.append((row['id'], card.get('quote_id')))
    if len(matches) != 1 or matches[0] != (body.get('card_id'), body.get('quote_id')):
        raise ValueError('PDD_ORDER_ASSOCIATION_AMBIGUOUS')
    return {**facts, 'quote_id': matches[0][1]}


def payment_body(db, row, identity):
    evidence = db.execute('SELECT * FROM channel_payment_evidence WHERE id=? AND scope=?',
                          (row['operation_id'], row['scope'])).fetchone()
    if evidence is None:
        raise ValueError('PDD_PAYMENT_EVIDENCE_REQUIRED')
    evidence = dict(evidence)
    body = json.loads(evidence['body'])
    raw = body.get('paid_order')
    facts = _facts(db, raw, body, identity)
    card = db.execute("SELECT * FROM commands WHERE id=? AND scope=? AND type='goods_card' AND status='succeeded'",
                      (evidence['card_id'], row['scope'])).fetchone()
    if card is None:
        raise ValueError('PDD_CARD_RECEIPT_REQUIRED')
    card = dict(card)
    sent, receipt = json.loads(card['body']), json.loads(card['receipt'] or '{}')
    event = db.execute('SELECT body FROM events WHERE id=? AND scope=?',
                       (card['event_id'], row['scope'])).fetchone()
    message = json.loads(event[0])['message'] if event else {}
    offer, payload = body.get('frozen_offer') or {}, sent.get('payload') or {}
    product = offer.get('purchase_product') or {}
    option = next((o for o in offer.get('options', []) if o.get('label')==body.get('option')), {})
    amount = body.get('target_amount_cents')
    unit = sent.get('quantity_unit_fen')
    plan = option.get('channel_settlement')
    gross = sent.get('total_fen')
    if plan:
        from .customer_channel_settlement import verify_settlement
        verify_settlement(plan, identity)
        if (sent.get('channel_settlement') != plan or option.get('quote', {}).get('channel_settlement') != plan
                or sent.get('buyer_total_fen') != amount or plan['buyer_total_fen'] != amount
                or plan['card_total_fen'] != gross or plan['quantity_unit_fen'] != unit
                or plan['purchase_quantity'] != payload.get('purchase_quantity')):
            raise ValueError('PDD_SETTLEMENT_TERMS_MISMATCH')
    elif sent.get('channel_settlement') or 'buyer_total_fen' in sent:
        raise ValueError('PDD_SETTLEMENT_TERMS_MISMATCH')
    epoch, ack = _ms(body['epoch']), _ms(receipt['observed_at'])
    if (identity.get('platform')!='pinduoduo' or evidence['order_key']!=row['order_key']
            or evidence['id']!='pdd-paid:'+row['order_key']
            or evidence['order_id']!=row['platform_order_id'] or body.get('order_id')!=facts['platform_order_id']
            or body.get('identity')!=identity or sent.get('identity')!=identity
            or body.get('card_id')!=card['id'] or body.get('card_payload')!=payload
            or body.get('card_receipt')!=receipt or receipt.get('status')!='succeeded' or not receipt.get('message_id')
            or not body.get('reply_consumer_id') or message.get('reply_consumer_id')!=body['reply_consumer_id']
            or facts['shop_id']!=identity['shop_id'] or facts['buyer_id']!=identity['buyer_id']
            or facts['quote_id']!=sent.get('quote_id') or sent.get('quote_id')!=payload.get('quote_id')
            or payload.get('card_note')!=facts['quote_id'] or body.get('quote_id')!=facts['quote_id']
            or sent.get('offer_id')!=offer.get('offer_id') or sent.get('option')!=body.get('option')
            or sent.get('requirement_version')!=offer.get('requirement_version')
            or sent.get('buyer_total_fen', gross)!=amount or option.get('total_price_cents')!=amount
            or sent.get('ticket_count')!=option.get('quantity')
            or facts['goods_id']!=payload.get('goods_id') or facts['sku_id']!=payload.get('sku_id')
            or product.get('goods_id')!=payload.get('goods_id') or product.get('sku_id')!=payload.get('sku_id')
            or type(unit) is not int or unit<=0 or type(payload.get('purchase_quantity')) is not int
            or product.get('quantity_unit_fen', product.get('quantity_unit_yuan',0)*100)!=unit
            or unit*payload['purchase_quantity']!=gross or body.get('quantity_unit_fen')!=unit
            or facts['purchase_quantity']!=payload['purchase_quantity']
            or body.get('payment_match_mode')!=product.get('payment_match_mode')
            or body.get('payment_match_mode') not in ('按购买数量核对','按实付金额核对')
            or facts['payment_state']!='PAID' or facts['after_sale_state']!='NONE'
            or type(facts['actual_paid_fen']) is not int or facts['actual_paid_fen']<=0
            or ((plan or body['payment_match_mode']=='按实付金额核对') and facts['actual_paid_fen']!=amount)
            or not epoch<=card['created']<=ack<=facts['placed_at']*1000<=facts['paid_at']*1000<=_ms(body['paid_observed_at'])
            ):
        raise ValueError('PDD_PAYMENT_EVIDENCE_MISMATCH')
    link=db.execute('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?',
                    (row['scope'],row['platform_order_id'])).fetchone()
    if not link or link[0]!=evidence['id']:
        raise ValueError('PDD_PAYMENT_LINK_REQUIRED')
    return body, facts, evidence


def fresh_payment(db, row, contract):
    body, facts, evidence = payment_body(db,row,contract['identity'])
    latest=_facts(db, json.loads(evidence['raw']), body, contract['identity'])
    selected = next((o for o in body['frozen_offer']['options'] if o.get('label') == body.get('option')), {})
    from .customer_agent_settings import read_config
    snapshot=read_config(contract['identity'])
    hold=db.execute('SELECT until_ms FROM channel_manual_holds WHERE scope=?',(row['scope'],)).fetchone()
    if (snapshot.get('channel_fulfillment_epoch')!=body['epoch']
            or any(latest.get(k)!=facts.get(k) for k in ('platform_order_id','shop_id','buyer_id','quote_id','goods_id','sku_id','purchase_quantity','placed_at','paid_at'))
            or latest['payment_state']!='PAID' or latest['after_sale_state']!='NONE'
            or latest['actual_paid_fen']<=0
            or ((selected.get('channel_settlement') or body['payment_match_mode']=='按实付金额核对') and latest['actual_paid_fen']!=body['target_amount_cents'])
            or (hold and (hold[0]>time.time()*1000 or _ms(evidence['observed_at'])<hold[0]))
            or latest['shipping_state']!='UNSHIPPED'
            or not 0<=time.time()*1000-_ms(evidence['observed_at'])<30000):
        raise ValueError('PDD_FRESH_UNSHIPPED_PAYMENT_REQUIRED')
