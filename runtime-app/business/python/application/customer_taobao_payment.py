"""Independent frozen-card and official TOP payment verification for Taobao LP.

Reads only persisted, authenticated observations. No platform or supplier writes.
The original paid snapshot authorizes ownership; a fresh snapshot authorizes create.
"""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re
import sqlite3
import time


def _need(condition: object) -> None:
    if not condition:
        raise ValueError('TB_PAYMENT_EVIDENCE_INVALID')


def _ms(value: str) -> float:
    _need(isinstance(value, str))
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    _need(parsed.tzinfo is not None)
    return parsed.timestamp() * 1000


def _local_ms(value: str) -> float:
    _need(isinstance(value, str) and re.fullmatch(r'\d{4}-\d\d-\d\d \d\d:\d\d:\d\d', value))
    return datetime.strptime(value, '%Y-%m-%d %H:%M:%S').replace(
        tzinfo=timezone(timedelta(hours=8))).timestamp() * 1000


def _hash(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':')).encode()).hexdigest()


def _numeric(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r'[1-9]\d{0,29}', value) is not None


def _money(value: object) -> int:
    _need(isinstance(value, str) and re.fullmatch(r'\d{1,8}\.\d{2}', value))
    amount = int(value.replace('.', ''))
    _need(0 < amount <= 1_000_000_000)
    return amount


def _reference(value: object) -> str | None:
    match = re.fullmatch(r'(?:报价:)?([A-Za-z0-9_-]{1,24})', value.strip()) if isinstance(value, str) else None
    return match[1] if match else None


def _parse(identity: dict, native: dict, top: dict, observed_at: str, *, readonly: bool = False,
           allow_missing_quote: bool = False) -> dict:
    """Join the numeric native buyer to opaque TOP UID by exact seller and tid."""
    _need(isinstance(native, dict) and isinstance(top, dict))
    scope, notice, trade = native.get('native_scope') or {}, native.get('notice') or {}, top.get('trade') or {}
    _need(isinstance(scope, dict) and isinstance(notice, dict) and isinstance(trade, dict))
    observed = _ms(observed_at)
    _need(native.get('source') == 'mtop.taobao.qianniu.cs.trade.query'
          and native.get('read_state') == 'FOUND' and native.get('query_uid_basis') == 'NATIVE_TRADE_NOTICE'
          and native.get('native_account_scope_verified') is True
          and native.get('payment_verified') is False and native.get('fulfillment_allowed') is False
          and native.get('identity') == {key: identity[key] for key in ('platform', 'tenant_id', 'shop_id')})
    _need(identity.get('platform') == 'taobao' and _numeric(identity.get('buyer_id'))
          and _numeric(scope.get('seller_id')) and scope.get('buyer_id') == identity['buyer_id']
          and isinstance(scope.get('seller_nick'), str) and bool(scope['seller_nick']) and '*' not in scope['seller_nick']
          and isinstance(scope.get('conversation_id'), str) and bool(scope['conversation_id'])
          and identity.get('chat_id') in ('buyer:' + identity['buyer_id'], scope['conversation_id']))
    _need(notice.get('topic') == 'trade' and notice.get('security_buyer_uid') == identity['buyer_id']
          and _numeric(notice.get('order_id')) and isinstance(notice.get('notice_id'), str)
          and re.fullmatch(r'[A-Za-z0-9_.:-]{1,200}', notice['notice_id'])
          and notice.get('accountOriId', scope['seller_id']) == scope['seller_id'])
    occurred, started = _ms(native['occurred_at']), _ms(native['watch_started_at'])
    modified = str(notice.get('modified', ''))
    modified_at = int(modified) * (1000 if len(modified) == 10 else 1) if re.fullmatch(r'\d{10}(?:\d{3})?', modified) else _ms(modified)
    _need(started <= occurred <= observed + 2000 and occurred == modified_at
          and native.get('requested') == {'order_id': notice['order_id'], 'seller_nick': scope['seller_nick'], 'buyer_id': identity['buyer_id']}
          and (native.get('observed') or {}).get('bizOrderId') == notice['order_id'])
    reader = top.get('scope') or {}
    _need(top.get('source') == 'taobao.trade.fullinfo.get'
          and (reader == scope or readonly and reader.get('seller_id') == scope['seller_id'] and reader.get('seller_nick') == scope['seller_nick'])
          and _ms(top['observed_at']) == observed)
    uid = trade.get('buyer_open_uid')
    _need(trade.get('tid') == notice['order_id'] and trade.get('seller_nick') == scope['seller_nick']
          and isinstance(uid, str) and 0 < len(uid) <= 200 and not re.search(r'[\s\x00-\x1f\x7f*]', uid))
    items = (trade.get('orders') or {}).get('order')
    _need(isinstance(items, list) and len(items) == 1 and isinstance(items[0], dict))
    item = items[0]
    _need(_numeric(item.get('oid')) and _numeric(item.get('num_iid'))
          and isinstance(item.get('sku_id'), str) and re.fullmatch(r'(?:0|[1-9]\d{0,29})', item['sku_id'])
          and type(item.get('num')) is int and 1 <= item['num'] <= 999999)
    amount = _money(trade.get('payment'))
    _need(_money(item.get('payment')) == amount)
    refs = list(filter(None, (_reference((native.get('observed') or {}).get(key)) for key in ('buyerMessage', 'sellerMemo'))))
    if not allow_missing_quote:
        _need(bool(refs) and len(set(refs)) == 1)
    quote_id = refs[0] if refs and len(set(refs)) == 1 else None
    if not allow_missing_quote:
        _need(all(value == quote_id for value in filter(None, (_reference(trade.get(key)) for key in ('buyer_message', 'seller_memo')))))
    created = _local_ms(trade.get('created'))
    paid_at = _local_ms(trade.get('pay_time')) if trade.get('pay_time') else None
    _need(created <= observed + 2000 and (paid_at is None or created <= paid_at <= observed + 2000))
    after_sale = item.get('refund_status') != 'NO_REFUND' or (native.get('observed') or {}).get('afterSaleText') not in (None, '')
    return {'order_id': notice['order_id'], 'quote_id': quote_id, 'created_at': created,
            'paid_at': paid_at, 'observed_at': observed, 'amount_cents': amount,
            'status': trade.get('status'), 'after_sale_pending': after_sale,
            'product': {'goods_id': item['num_iid'], 'sku_id': item['sku_id'], 'purchase_quantity': item['num']},
            'expected_trade_identity': {'source': 'qn-order-notice-top-v1', 'notice_id': notice['notice_id'],
                'native_buyer_id': identity['buyer_id'], 'native_seller_id': scope['seller_id'],
                'buyer_open_uid': uid, 'seller_nick': trade['seller_nick'], 'order_id': notice['order_id']}}


def payment_body(db: sqlite3.Connection, row: dict, identity: dict) -> tuple[dict, dict, dict]:
    """Independently reconstruct original paid proof without freshness re-enrollment."""
    evidence = db.execute('SELECT * FROM taobao_paid_orders WHERE id=? AND scope=?',
                          (row['operation_id'], row['scope'])).fetchone()
    _need(evidence is not None)
    evidence = dict(evidence)
    body = json.loads(evidence['body'])
    terms = db.execute('SELECT body,card_id FROM taobao_order_terms WHERE scope=? AND order_id=?',
                       (row['scope'], row['platform_order_id'])).fetchone()
    _need(terms is not None)
    frozen = json.loads(terms['body'])
    _need(frozen.get('identity') == identity and frozen.get('order_id') == row['platform_order_id']
          and body.get('identity') == identity and body.get('order_id') == row['platform_order_id']
          and all(body.get(key) == value for key, value in frozen.items()))
    facts = _parse(identity, body.get('paid_native_read'), body.get('paid_top_snapshot'), body['paid_observed_at'], readonly=True)
    expected_id = 'tb-paid:' + _hash([identity, row['platform_order_id']])
    _need(evidence['id'] == expected_id and body.get('payment_evidence_id') == expected_id
          and evidence['order_id'] == row['platform_order_id'] == body.get('order_id') == facts['order_id']
          and body.get('identity') == identity and body.get('payment_source') == 'taobao-top-v1'
          and body.get('provider') == 'liangpiao' and body.get('enrolled') is True)
    card = db.execute("SELECT * FROM commands WHERE id=? AND scope=? AND type='goods_card' AND status='succeeded'",
                      (body.get('card_id'), row['scope'])).fetchone()
    _need(card is not None)
    card = dict(card)
    sent, ack = json.loads(card['body']), json.loads(card['receipt'] or '{}')
    event = db.execute('SELECT body FROM events WHERE id=? AND scope=?', (card['event_id'], row['scope'])).fetchone()
    _need(event is not None and json.loads(event[0]).get('identity') == identity)
    offer, payload = body.get('frozen_offer') or {}, sent.get('payload') or {}
    option = next((item for item in offer.get('options', []) if item.get('label') == body.get('option')), {})
    product = offer.get('purchase_product') or {}
    _need(terms is not None and terms['card_id'] == card['id'])
    archive = db.execute('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?',
                         (row['scope'], offer.get('offer_id'))).fetchone()
    amount, unit = body.get('target_amount_cents'), sent.get('quantity_unit_fen')
    epoch, ack_at = _ms(body['epoch']), _ms(ack['observed_at'])
    matches = db.execute("SELECT id FROM commands WHERE scope=? AND type='goods_card' AND status='succeeded' AND json_extract(body,'$.quote_id')=? LIMIT 2",
                         (row['scope'], facts['quote_id'])).fetchall()
    trade_identity = body.get('expected_trade_identity') or {}
    stable_trade = (isinstance(trade_identity, dict) and set(trade_identity) == set(facts['expected_trade_identity'])
                    and isinstance(trade_identity.get('notice_id'), str)
                    and re.fullmatch(r'[A-Za-z0-9_.:-]{1,200}', trade_identity['notice_id'])
                    and all(trade_identity[key] == value for key, value in facts['expected_trade_identity'].items() if key != 'notice_id'))
    _need(len(matches) == 1 and matches[0][0] == card['id'] and archive is not None and json.loads(archive[0]) == offer
          and offer.get('status') == 'delivered' and offer.get('provider') == 'liangpiao'
          and sent.get('identity') == identity and body.get('card_ack') == ack
          and ack.get('status') == 'succeeded' and isinstance(ack.get('message_id'), str) and bool(ack['message_id'])
          and body.get('card_event_id') == card['event_id'] and sent.get('offer_id') == offer.get('offer_id')
          and sent.get('option') == body.get('option') and sent.get('requirement_version') == offer.get('requirement_version')
          and sent.get('ticket_count') == option.get('quantity') and body.get('seat_ids') == option.get('seat_ids')
          and type(amount) is int and amount > 0 and sent.get('total_fen') == option.get('total_price_cents') == amount
          and not sent.get('channel_settlement') and not option.get('channel_settlement') and 'buyer_total_fen' not in sent
          and sent.get('quote_id') == payload.get('quote_id') == payload.get('card_note') == body.get('quote_id') == facts['quote_id']
          and facts['product'] == body.get('expected_product') == {key: payload.get(key) for key in ('goods_id', 'sku_id', 'purchase_quantity')}
          and product.get('goods_id') == payload.get('goods_id') and product.get('sku_id') == payload.get('sku_id')
          and type(unit) is int and unit > 0 and unit == product.get('quantity_unit_fen', product.get('quantity_unit_yuan', 0) * 100)
          and unit * facts['product']['purchase_quantity'] == amount
          and stable_trade
          and facts['status'] == 'WAIT_SELLER_SEND_GOODS' and not facts['after_sale_pending']
          and facts['amount_cents'] == body.get('actual_paid_cents') == amount
          and facts['paid_at'] == _ms(body['paid_at'])
          and epoch <= card['created'] <= ack_at + 2000 and epoch <= ack_at <= facts['created_at'] + 2000
          and epoch <= facts['created_at'] <= facts['paid_at'] <= facts['observed_at'] + 2000
          and facts['created_at'] <= facts['paid_at'])
    link = db.execute('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?',
                      (row['scope'], row['platform_order_id'])).fetchone()
    _need(link is not None and link[0] == evidence['id'])
    return body, facts, evidence


def fresh_payment(db: sqlite3.Connection, row: dict, contract: dict) -> None:
    """Require current official unshipped payment, unchanged epoch and buyer terms."""
    body, frozen, _ = payment_body(db, row, contract['identity'])
    observed = db.execute('SELECT facts FROM taobao_order_observations WHERE scope=? AND order_id=?',
                          (row['scope'], row['platform_order_id'])).fetchone()
    _need(observed is not None)
    value = json.loads(observed[0])
    latest = _parse(contract['identity'], value.get('native_read'), value.get('top_readonly_snapshot'), value['observed_at'], readonly=True)
    from .customer_agent_settings import read_config
    snapshot = read_config(contract['identity'])
    _need(snapshot.get('taobao_trade_epoch') == body['epoch'] and snapshot.get('trade_capabilities', {}).get('automatic_purchase') is True)
    _need(value.get('identity') == contract['identity'] and value.get('order_id') == row['platform_order_id']
          and all(latest[key] == frozen[key] for key in ('order_id', 'quote_id', 'created_at', 'paid_at', 'product'))
          and all(latest['expected_trade_identity'][key] == expected for key, expected in frozen['expected_trade_identity'].items() if key != 'notice_id')
          and latest['status'] == 'WAIT_SELLER_SEND_GOODS' and not latest['after_sale_pending']
          and latest['amount_cents'] == body['target_amount_cents'] == contract['total_sell_cents']
          and 0 <= time.time() * 1000 - latest['observed_at'] < 30000)
