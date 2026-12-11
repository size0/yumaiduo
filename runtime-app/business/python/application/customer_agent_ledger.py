"""Display-only Runtime ledger; never instantiate legacy quote/order stores."""
from contextlib import closing
from datetime import datetime, timezone, timedelta
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3

from . import shop_scope, store as store_module


TRIAL = dict(platform='xianyu', tenant_id='107', shop_id='2313315754', buyer_id='2464035965')
KIND = 'CUSTOMER_AGENT_READONLY'
CHINA = timezone(timedelta(hours=8))


def _identity(identity):
    from .agent_channel_identity import channel_identity_allowed
    if channel_identity_allowed(identity):
        current = shop_scope.current_identity()
        if any(current.get(k) != identity[k] for k in ('platform', 'tenant_id', 'shop_id')):
            raise ValueError('RUNTIME_LEDGER_SCOPE_REJECTED')
        return {k: identity[k] for k in (*TRIAL, 'chat_id')}
    from .xianyu_reception import supported_identity
    if not supported_identity(identity):
        raise ValueError('RUNTIME_LEDGER_SCOPE_REJECTED')
    current = shop_scope.current_identity()
    if any(current.get(k) != identity[k] for k in ('platform', 'tenant_id', 'shop_id')):
        raise ValueError('RUNTIME_LEDGER_SCOPE_REJECTED')
    chat = identity.get('chat_id')
    if not isinstance(chat, str) or not re.fullmatch(r'\d{1,64}', chat):
        raise ValueError('RUNTIME_LEDGER_CHAT_REQUIRED')
    return {k: identity[k] for k in (*TRIAL, 'chat_id')}


def _path():
    return Path(store_module.DATA) / 'customer-agent-ledger.sqlite3'


def _wire(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _text(value, limit=500):
    return value[:limit] if isinstance(value, str) else ''


def _cents(value):
    return value if type(value) is int and 0 <= value <= 9007199254740991 else None


def _time(value):
    try:
        stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return stamp.isoformat() if stamp.tzinfo else ''
    except (AttributeError, ValueError, TypeError):
        return ''


def _show(offer):
    show = offer.get('show') or {}
    starts = show.get('start_time_ms')
    try:
        when = datetime.fromtimestamp(starts / 1000, CHINA).strftime('%Y-%m-%d %H:%M') \
            if type(starts) in (int, float) and math.isfinite(starts) else ''
    except (ValueError, OverflowError, OSError):
        when = ''
    return dict(cinema=_text(show.get('cinema_name')), movie=_text(show.get('film_name')),
                show=' '.join(filter(None, [when, _text(show.get('hall_name'))])))


def _quote_id(offer, option):
    identifier, label = offer.get('offer_id'), option.get('label')
    if not isinstance(identifier, str) or not identifier or len(identifier) > 200 \
            or not isinstance(label, str) or not label or len(label) > 40:
        raise ValueError('RUNTIME_LEDGER_OFFER_INVALID')
    digest = hashlib.sha256(_wire([identifier, label]).encode()).hexdigest()
    return 'runtime:quote:' + digest


def _quote_row(who, offer, option):
    _item_scope(who, offer)
    _item_scope(who, option)
    provider = {'wanda': 'WANDA', 'liangpiao': 'LIANGPIAO'}.get(offer.get('provider'))
    names, quantity, total = option.get('names'), option.get('quantity'), _cents(option.get('total_price_cents'))
    seat_ids = option.get('seat_ids')
    if not provider or not isinstance(names, list) or not names or len(names) > 20 \
            or any(not isinstance(n, str) or not n or len(n) > 240 for n in names) \
            or len(set(names)) != len(names) or type(quantity) is not int or quantity != len(names) \
            or total is None or total <= 0 or not isinstance(seat_ids, list) \
            or len(seat_ids) != quantity or any(type(s) not in (str, int) or not str(s) for s in seat_ids) \
            or len({str(s) for s in seat_ids}) != quantity:
        raise ValueError('RUNTIME_LEDGER_QUOTE_INVALID')
    now = datetime.now(timezone.utc).isoformat()
    status = _text(offer.get('status'))
    pricing = option.get('quote') or {}
    pricing_rule = _text(pricing.get('pricing_rule_id'))
    pricing_warning = ('未命中报价规则，按预估成本报价，请核对售价'
                       if provider == 'LIANGPIAO' and '无命中规则' in pricing_rule else '')
    unit = total // quantity if total % quantity == 0 else None
    if provider == 'WANDA':
        starts = (offer.get('show') or {}).get('start_time_ms')
        try:
            expiry = datetime.fromtimestamp(starts / 1000, timezone.utc).isoformat()
        except (TypeError, ValueError, OverflowError, OSError):
            expiry = ''
    else:
        expiries = [_time(value) for value in (offer.get('expires_at'),
                    (option.get('quote') or {}).get('expires_at'))]
        expiry = min((value for value in expiries if value),
                     key=lambda value: datetime.fromisoformat(value), default='')
    return {**who, **_show(offer), 'quote_id': _quote_id(offer, option),
            'record_kind': KIND, 'read_only': True, 'source_offer_id': offer['offer_id'],
            'source_option': option['label'], 'status': 'RUNTIME',
            'status_label': '新客服报价 · ' + {'delivered': '已送达', 'queued': '待发送',
                'draft': '未发送'}.get(status, '只读记录'), 'provider': provider,
            'request_type': 'RUNTIME_READONLY', 'seats': names, 'seat_ids': seat_ids,
            'ticket_count': quantity,
            'unit_sell_yuan': unit / 100 if unit is not None else '按总价结算',
            'total_sell_yuan': total / 100, 'total_sell_cents': total,
            'unit_cost_yuan': '—', 'total_cost_yuan': '—',
            'margin_total_yuan': None, 'is_loss': False, 'pricing_rule_id': pricing_rule or 'RUNTIME_READONLY',
            'pricing_warning': pricing_warning,
            'pricing_rule_revision': _text(pricing.get('pricing_rule_revision')),
            'created_at': _time(offer.get('created_at')) or now,
            # 报价的实际送达时间由运行时写入; 之前没有输出，前端只能靠标签猜。
            'delivered_at': _time(offer.get('delivered_at')),
            'expires_at': expiry, 'usable': False, 'usable_for_order': False,
            'buyer_name': ''}


def _order_row(who, item, quote):
    number, facts = item.get('order_id'), item.get('facts') or {}
    _fact_scope(who, facts)
    pattern = r'\d{6}-\d{15}' if who['platform']=='pinduoduo' else r'\d{1,64}'
    if not isinstance(number, str) or not re.fullmatch(pattern, number) \
            or facts.get('order_id') != number:
        raise ValueError('RUNTIME_LEDGER_ORDER_INVALID')
    amount = _cents(facts.get('amount_cents'))
    if amount is None or type(facts.get('status')) is not int or facts['status'] not in range(1, 7):
        raise ValueError('RUNTIME_LEDGER_ORDER_FACTS_INVALID')
    expected = quote['total_sell_cents']
    paid = facts.get('buyer_verified') is True and facts.get('paid') is True \
        and facts.get('unpaid') is not True and facts['status'] in (2, 3, 4) \
        and bool(_time(facts.get('paid_at')))
    matched = (facts.get('payment_policy_verified') is True and facts.get('verified_quote_amount_cents')==expected and facts.get('payment_evidence_id')==item.get('payment_evidence_id')) if who['platform']=='pinduoduo' else amount == expected
    payment = 'CONFIRMED' if paid and matched else 'UNPAID' \
        if facts.get('unpaid') is True and facts['status'] == 1 and not facts.get('paid_at') else 'UNKNOWN'
    operation = item.get('operation') or {}
    receipt = operation.get('receipt') or {}
    if isinstance(receipt, str):
        try: receipt = json.loads(receipt)
        except ValueError: receipt = {}
    if not isinstance(receipt, dict): receipt = {}
    reprice = {'succeeded': 'SUCCEEDED', 'pending': 'PENDING', 'running': 'SENDING',
               'unknown': 'UNKNOWN', 'failed': 'FAILED', 'cancelled': 'SUPPRESSED'}.get(operation.get('status'), '')
    if operation.get('kind') == 'payment_contract':
        reprice = ''
    if reprice == 'SUCCEEDED' and (receipt.get('amount_cents') != expected
            or receipt.get('order_id', number) != number):
        reprice = 'UNKNOWN'
    return {**who, **{k: quote[k] for k in ('provider', 'cinema', 'movie', 'show', 'seats', 'ticket_count')},
            'order_id': 'runtime:order:' + hashlib.sha256(_wire([who, number]).encode()).hexdigest(),
            'record_kind': KIND, 'read_only': True, 'source_order_id': number,
            'terms_frozen': payment == 'CONFIRMED',
            'platform_order_id': number, 'provider_order_id': '', 'supplier_order_id': None,
            'quote_id': quote['quote_id'], 'quote_bound': True,
            'state': 'RUNTIME_PAID' if payment == 'CONFIRMED' else 'RUNTIME_UNPAID'
                     if payment == 'UNPAID' else 'RUNTIME_UNKNOWN',
            'state_label': ('已付款 · 新客服只读' if payment == 'CONFIRMED' else '待付款 · 新客服只读'
                            if payment == 'UNPAID' else '付款事实待核对 · 新客服只读'),
            'bucket': 'awaiting_ticket' if payment == 'CONFIRMED' else 'unpaid'
                      if payment == 'UNPAID' else 'attention',
            'payment_state': payment, 'payment_label': {'CONFIRMED': '平台付款已核实',
                'UNPAID': '平台待付款', 'UNKNOWN': '金额或状态待核对'}[payment]
                + ' · 平台状态 ' + str(facts['status']),
            'platform_status': facts['status'], 'observed_amount_yuan': amount / 100,
            'payment_match_mode': facts.get('payment_match_mode'),
            'payment_evidence_id': item.get('payment_evidence_id') if who['platform']=='pinduoduo' else None,
            'observed_amount_cents': amount,
            'paid_at': _time(facts.get('paid_at')),
            'amount_yuan': expected / 100, 'paid_yuan': amount / 100 if paid else 0,
            'platform_paid_yuan': amount / 100 if paid else None,
            'platform_shipped_observed': facts['status'] in (3, 4), 'shipped': False,
            'fulfillment_hold': True, 'can_deliver': False,
            'can_deliver_reason': '新客服展示投影，未进入原订单执行系统',
            'can_confirm_manual_price': False, 'manual_settlement': {}, 'seat_recheck': '',
            'ticket_codes': [], 'wanda_ticket_image': None, 'ticket_delivery_status': 'NOT_QUEUED',
            'platform_shipping_status': 'NOT_QUEUED', 'platform_refund_request': None,
            'margin_yuan': None, 'reprice_status': reprice, 'reprice_failure_reason': '',
            'reprice_target_yuan': expected / 100, 'buyer_name': '', 'delivered_at': '',
            'failure_code': '', 'idempotency_key': '',
            # 下单时间必须用订单自己的创建时间；之前取的是报价时间，
            # 没有绑定报价时会退化成快照生成时间，列表里看起来像刚下单。
            'created_at': _time(facts.get('created_at')) or quote.get('created_at'),
            'updated_at': _time(facts.get('observed_at')) or datetime.now(timezone.utc).isoformat(),
            'needs_attention': payment == 'UNKNOWN', 'fulfillment_source': 'customer_agent_runtime'}


def _manual_pending_supplier_row(who, item):
    """Display an explicitly linked manual purchase, without fulfillment authority."""
    from .customer_channel_order_facts import parse_order
    b = item['manual_supplier_binding']
    raw, supplier = b.get('platform_order') or {}, b.get('supplier') or {}
    f = parse_order(raw, allow_missing_quote=True)
    amount = b.get('actual_paid_cents')
    if (b.get('identity') != who or who['platform'] != 'pinduoduo'
            or b.get('source') != 'MANUAL_EXISTING_SUPPLIER'
            or b.get('fulfillment_authorized') is not False
            or f['platform_order_id'] != item.get('order_id')
            or f['buyer_id'] != who['buyer_id'] or f['shop_id'] != who['shop_id']
            or raw.get('orderStatus') != 1 or raw.get('payStatus') != 2
            or raw.get('groupStatus') not in (0, 1) or raw.get('shippingStatus') not in (0, 1)
            or f['after_sale_state'] != 'NONE' or raw.get('stepPayOrders') is not None
            or raw.get('tradeType') not in (None, 0, 3) or f['paid_at'] <= 0
            or type(amount) is not int or amount <= 0 or amount != raw.get('orderAmount')
            or supplier.get('status') not in ('TICKETING', 'TICKETED', 'SETTLED')
            or not supplier.get('order_no') or supplier['order_no'] != b.get('supplier_order_id')
            or supplier.get('raw', {}).get('orderNo') != supplier['order_no']
            or not supplier.get('out_order_no')
            or supplier.get('raw', {}).get('outOrderNo') != supplier['out_order_no']):
        raise ValueError('MANUAL_PENDING_BINDING_INVALID')
    if supplier.get('raw', {}).get('seatChanged') is True and not supplier.get('actual_seats'):
        raise ValueError('MANUAL_SUPPLIER_ACTUAL_SEATS_REQUIRED')
    seats = supplier.get('actual_seats') or [s.get('seatNo') for s in supplier.get('seats', [])]
    if (not isinstance(seats, list) or not seats or len(set(seats)) != len(seats)
            or supplier.get('seat_count') != len(seats)
            or any(not isinstance(s, str) or not s for s in seats)):
        raise ValueError('MANUAL_SUPPLIER_SEATS_INVALID')
    starts = _time(supplier.get('start_time'))
    if not starts:
        raise ValueError('MANUAL_SUPPLIER_SHOW_REQUIRED')
    shown = _show({'show': {'start_time_ms': datetime.fromisoformat(starts).timestamp() * 1000,
                            'hall_name': supplier.get('hall_name', '')}})['show']
    quote = dict(provider='LIANGPIAO', cinema=supplier.get('cinema_name', ''),
                 movie=supplier.get('movie_name', ''), show=shown,
                 seats=seats, ticket_count=len(seats), total_sell_cents=amount, quote_id='',
                 created_at=_time(b.get('linked_at')) or _time(b.get('platform_observed_at')))
    order = _order_row(who, item, quote)
    grouped = raw['groupStatus'] == 1
    latest = item.get('facts') or {}
    shipped = latest.get('status') in (3, 4) and latest.get('paid') is True
    issued = supplier['status'] in ('TICKETED', 'SETTLED')
    order.update(quote_bound=False, manual_supplier_bound=True, terms_frozen=True,
                 state='MANUAL_SUPPLIER_LINKED',
                 state_label=('人工已出票' if issued else '人工采购出票中') + ' · ' + ('平台已发货' if shipped else '平台未发货'),
                 payment_state='CONFIRMED' if grouped else 'PENDING_GROUP',
                 payment_label='平台实付已核实' if grouped else '平台已收款 · 待成团',
                 platform_paid_yuan=amount / 100, bucket='attention', needs_attention=True,
                 supplier_order_id=supplier['order_no'], provider_order_id=supplier['order_no'],
                 procurement_status='MANUAL_EXISTING', shipped=shipped,
                 platform_shipping_status='SUCCEEDED' if shipped else 'NOT_QUEUED',
                 ticket_delivery_status='NOT_QUEUED', actual_seats=seats,
                 manual_settlement={'amount_fen': amount, 'kind': 'MANUAL_EXISTING_SUPPLIER', 'fulfillment_hold': True},
                 can_deliver=False, fulfillment_hold=True,
                 can_deliver_reason='现有人工采购已关联，不生成采购或发送任务')
    actual = supplier.get('settle_amount_fen')
    estimate = supplier.get('estimated_settle_fen')
    if type(estimate) is not int:
        estimate = supplier.get('freeze_amount_fen')
    order['supplier_cost_cents'] = actual if type(actual) is int and actual >= 0 else estimate if type(estimate) is int and estimate >= 0 else None
    order['supplier_cost_state'] = 'ACTUAL' if type(actual) is int and actual >= 0 else 'ESTIMATED' if type(estimate) is int and estimate >= 0 else 'UNKNOWN'
    if (latest.get('after_sale_pending') or latest.get('status') in (5, 6)
            or latest.get('unpaid') is True or latest.get('buyer_verified') is not True
            or not _time(latest.get('paid_at'))
            or (grouped and (latest.get('paid') is not True or latest.get('status') not in (2, 3, 4)))
            or latest.get('amount_cents') != amount):
        order.update(payment_state='UNKNOWN', payment_label='最新平台状态待核对',
                     state='MANUAL_SUPPLIER_REVIEW', after_sale_pending=True,
                     state_label='人工采购已关联 · 最新平台状态待核对', shipped=False,
                     platform_shipping_status='NOT_QUEUED', platform_paid_yuan=None)
    return order


def _manual_supplier_row(who, item):
    """Historical operator settlement is not an executable Agent/card quote."""
    from .customer_channel_order_facts import parse_order
    binding = item.get('manual_supplier_binding') or {}
    if binding.get('association_mode') == 'READ_ONLY_MANUAL':
        return _manual_pending_supplier_row(who, item)
    raw = binding.get('platform_order')
    facts = parse_order(raw, allow_missing_quote=True)
    supplier = binding.get('supplier') or {}
    amount = binding.get('actual_paid_cents')
    receipt = binding.get('delivery_receipt') or {}
    delivered = binding.get('delivery_state') == 'CONFIRMED'
    identity = {key: binding.get('identity', {}).get(key) for key in (*TRIAL, 'chat_id')}
    if (identity != who or who['platform'] != 'pinduoduo'
            or binding.get('source') != 'MANUAL_EXISTING_SUPPLIER'
            or binding.get('fulfillment_authorized') is not False
            or facts['platform_order_id'] != item.get('order_id')
            or facts['buyer_id'] != who['buyer_id'] or facts['shop_id'] != who['shop_id']
            or facts['payment_state'] != 'PAID' or facts['after_sale_state'] != 'NONE'
            or facts['shipping_state'] != 'SHIPPED' or type(amount) is not int or amount <= 0
            or amount != facts['actual_paid_fen']
            or supplier.get('order_no') != binding.get('supplier_order_id')
            or supplier.get('status') not in ('TICKETED', 'SETTLED')
            or supplier.get('raw', {}).get('orderNo') != supplier.get('order_no')
            or supplier.get('raw', {}).get('outOrderNo') != supplier.get('out_order_no')):
        raise ValueError('MANUAL_SUPPLIER_BINDING_INVALID')
    seats = supplier.get('actual_seats') or [s.get('seatNo') for s in supplier.get('seats', [])]
    if (not isinstance(seats, list) or not seats or len(set(seats)) != len(seats)
            or supplier.get('seat_count') != len(seats)
            or any(not isinstance(s, str) or not s for s in seats)):
        raise ValueError('MANUAL_SUPPLIER_SEATS_INVALID')
    if delivered and (not isinstance(binding.get('message_id'), str) or not binding['message_id']
            or receipt.get('status') != 'confirmed' or receipt.get('messageId') != binding['message_id']
            or receipt.get('target_identity') != who or receipt.get('image_sha256') != binding.get('image_sha256')):
        raise ValueError('MANUAL_SUPPLIER_IMAGE_ACK_INVALID')
    if delivered:
        url = binding.get('pdd_image_url')
        wire = receipt.get('outbound') or {}
        if not isinstance(url, str) or wire.get('sha256') != hashlib.sha256(url.encode()).hexdigest() or wire.get('length') != len(url):
            raise ValueError('MANUAL_SUPPLIER_IMAGE_WIRE_INVALID')
    quote = dict(provider='LIANGPIAO', cinema=supplier.get('cinema_name', ''), movie=supplier.get('movie_name', ''),
                 show=supplier.get('start_time', ''), seats=seats, ticket_count=len(seats), total_sell_cents=amount, quote_id='',
                 created_at=_time(binding.get('linked_at')) or _time(binding.get('platform_observed_at')))
    order = _order_row(who, item, quote)
    state = binding.get('delivery_state')
    order.update(quote_bound=False, manual_supplier_bound=True, terms_frozen=True,
                 state='MANUAL_SUPPLIER_LINKED', state_label='人工采购已关联 · 平台已发货 · ' + ('取票图已送达' if delivered else '取票图待核对' if state in ('UNKNOWN', 'SENDING') else '取票图待发送'),
                 payment_state='CONFIRMED', payment_label='平台实付已核实 · 人工采购关联',
                 bucket='delivered' if delivered else 'attention', needs_attention=not delivered,
                 supplier_order_id=supplier['order_no'], provider_order_id=supplier['order_no'],
                 procurement_status='MANUAL_EXISTING', shipped=True, platform_shipping_status='SUCCEEDED',
                 ticket_delivery_status='SENT' if delivered else 'UNKNOWN' if state == 'UNKNOWN' else 'NOT_QUEUED',
                 ticket_message_id=binding.get('message_id') or '', actual_seats=seats,
                 manual_settlement={'amount_fen': amount, 'kind': 'MANUAL_EXISTING_SUPPLIER', 'fulfillment_hold': True},
                 can_deliver=False, fulfillment_hold=True, can_deliver_reason='人工采购历史关联，不生成采购或发货任务')
    actual, estimated = supplier.get('settle_amount_fen'), supplier.get('estimated_settle_fen')
    order['supplier_cost_cents'] = actual if type(actual) is int and actual >= 0 else estimated if type(estimated) is int and estimated >= 0 else None
    order['supplier_cost_state'] = 'ACTUAL' if type(actual) is int and actual >= 0 else 'ESTIMATED' if type(estimated) is int and estimated >= 0 else 'UNKNOWN'
    latest = item.get('facts') or {}
    if (latest.get('after_sale_pending') or latest.get('status') not in (2, 3, 4)
            or latest.get('paid') is not True or latest.get('amount_cents') != amount):
        order.update(payment_state='UNKNOWN', payment_label='平台状态已变化 · 请核对原单',
                     state='MANUAL_SUPPLIER_REVIEW', state_label='人工采购历史关联 · 最新退款或付款状态待核对',
                     bucket='attention', needs_attention=True, after_sale_pending=True)
    order['shipped'] = latest.get('status') in (3, 4)
    order['platform_shipping_status'] = 'SUCCEEDED' if order['shipped'] else 'NOT_QUEUED'
    return order


def _historical_receipt_row(who, item):
    """An audited, completed sale; never synthesize an executable quote."""
    body, facts = item['historical_receipt'], item.get('facts') or {}
    proof = body.get('proof') or {}
    seats, amount = body.get('seats'), _cents(body.get('actual_paid_cents'))
    if (body.get('kind') != 'operator_historical_receipt'
            or body.get('identity') != who or body.get('order_id') != item.get('order_id')
            or body.get('fulfillment_authorized') is not False
            or any(item.get(k) for k in ('operation','offer','option','attribution',
                   'payment_evidence_id','resolution','interception','issuance','procurement'))
            or facts.get('status') not in (3, 4)
            or facts.get('after_sale_pending') or facts.get('buyer_verified') is not True
            or facts.get('paid') is not True or facts.get('unpaid') is True
            or not _time(facts.get('paid_at')) or amount is None or amount <= 0
            or facts.get('amount_cents') != amount
            or body.get('provider') not in ('wanda', 'liangpiao')
            or not isinstance(seats, list) or not 1 <= len(seats) <= 20
            or any(not isinstance(s, str) or not s for s in seats)
            or len(set(seats)) != len(seats) or type(body.get('quantity')) is not int
            or body['quantity'] != len(seats) or proof.get('operator_verified') is not True
            or not proof.get('order_message_id') or not proof.get('ticket_message_id')
            or not re.fullmatch(r'\d{1,64}', str(proof.get('source_chat_id', '')))
            or any(not re.fullmatch(r'[a-f0-9]{64}', str(proof.get(k, '')))
                   for k in ('history_sha256', 'image_sha256'))):
        raise ValueError('HISTORICAL_RECEIPT_INVALID')
    show = _show(body)
    if not all(show.get(k) for k in ('cinema', 'movie', 'show')):
        raise ValueError('HISTORICAL_RECEIPT_SHOW_REQUIRED')
    quote = dict(provider='WANDA' if body['provider']=='wanda' else 'LIANGPIAO',
                 **show, seats=seats, ticket_count=len(seats), total_sell_cents=amount,
                 quote_id='', created_at=_time(facts.get('paid_at')))
    order = _order_row(who, item, quote)
    supplier = body.get('supplier') or {}
    number = _text(supplier.get('order_id'), 200)
    order.update(quote_bound=False, historical_receipt_bound=True, terms_frozen=False,
                 state='HISTORICAL_RECEIPT', payment_state='CONFIRMED',
                 payment_label='平台实付已核实 · 历史出票关联',
                 state_label='已发货 · 人工票图已核实' + ('' if number else ' · 出票单号待核实'),
                 bucket='delivered' if number else 'attention', needs_attention=not bool(number),
                 supplier_order_id=number or None, provider_order_id=number,
                 shipped=True, platform_shipping_status='SUCCEEDED',
                 ticket_delivery_status='SENT', ticket_message_id=proof['ticket_message_id'],
                 actual_seats=seats, reprice_status='', reprice_target_yuan=None,
                 historical_quote=body.get('original_quote'),
                 can_deliver=False, fulfillment_hold=True,
                 can_deliver_reason='历史只读关联，不生成改价、采购、发图或发货任务')
    deduction = _cents(supplier.get('card_pay_price'))
    if (body['provider']=='wanda' and number and deduction is not None
            and supplier.get('status')=='paid' and supplier.get('payment_method')=='stored_card'
            and supplier.get('card_payment_count')==1 and supplier.get('points_used')==0
            and supplier.get('cached_ticket_matched') is True
            and re.fullmatch(r'[a-f0-9]{64}', str(supplier.get('record_sha256', '')))):
        order['historical_deduction_cents'] = deduction
    return order


def _completed_projection(order, who, item, blocked=False):
    facts = item.get('facts') or {}
    if (facts.get('status') not in (3, 4) or facts.get('paid') is not True
            or facts.get('buyer_verified') is not True or facts.get('unpaid') is True
            or not _time(facts.get('paid_at'))):
        return
    order.update(shipped=True, platform_shipping_status='SUCCEEDED')
    order['completion_observation_only'] = True
    if not facts.get('after_sale_pending') and not blocked:
        delivered = order.get('ticket_delivery_status') == 'SENT' and bool(order.get('ticket_message_id'))
        order.update(state='RUNTIME_COMPLETED', bucket='delivered',
                     state_label=('交易完成' if facts['status'] == 4 else '平台已发货')
                     + (' · 取票信息已送达' if delivered else ' · 取票发送回执未关联'),
                     can_deliver=False)
    completion = item.get('platform_completion') or {}
    if (not facts.get('after_sale_pending') and completion.get('identity') == who
            and completion.get('order_id') == item.get('order_id')
            and completion.get('platform_status') == facts['status']
            and completion.get('amount_cents') == facts['amount_cents']
            and completion.get('source') == 'verified_platform_completed_order'
            and completion.get('transactions_authorized') is False
            and completion.get('price_change_proven') is False):
        order['reprice_readback_state'] = 'PLATFORM_COMPLETED'
        order['reprice_readback_observed_at'] = _time(completion.get('observed_at'))
        order['reprice_readback_label'] = '当前平台金额与发货状态已核实；不证明原改价请求成功'
        if completion.get('reprice_readbacks') and order.get('reprice_status') in ('', 'UNKNOWN'):
            order['reprice_status'] = 'UNKNOWN'
            order['reprice_failure_reason'] = '原改价请求回执未知；当前平台实付与已发货事实已单独核对'


def _project(who, snapshot):
    offers, orders = snapshot.get('offers'), snapshot.get('orders')
    if not isinstance(offers, list) or not isinstance(orders, list) or len(offers) > 500 or len(orders) > 500:
        raise ValueError('RUNTIME_LEDGER_SNAPSHOT_INVALID')
    quotes, projected = {}, {}
    for offer in offers:
        if not isinstance(offer, dict) or not isinstance(offer.get('options'), list):
            raise ValueError('RUNTIME_LEDGER_OFFER_INVALID')
        for option in offer['options']:
            if not isinstance(option, dict): raise ValueError('RUNTIME_LEDGER_OPTION_INVALID')
            if option.get('total_price_cents') is None: continue
            row = _quote_row(who, offer, option)
            quotes[row['quote_id']] = row
    for item in orders:
        if not isinstance(item, dict): raise ValueError('RUNTIME_LEDGER_ORDER_INVALID')
        _item_scope(who, item)
        _fact_scope(who, item.get('facts'))
        if item.get('historical_receipt') is not None:
            order = _historical_receipt_row(who, item)
            if order['order_id'] in projected:
                raise ValueError('RUNTIME_LEDGER_DUPLICATE_ORDER')
            projected[order['order_id']] = order
            continue
        if item.get('manual_supplier_binding') is not None:
            order = _manual_supplier_row(who, item)
            if order['order_id'] in projected:
                raise ValueError('RUNTIME_LEDGER_DUPLICATE_ORDER')
            projected[order['order_id']] = order
            continue
        offer, option = item.get('offer'), item.get('option')
        if offer is None or option is None:
            # A real platform order remains visible even without an executable
            # frozen quote. Never infer seats/supplier from an equal amount.
            facts = item.get('facts') or {}
            amount = _cents(facts.get('amount_cents'))
            if amount is None:
                raise ValueError('RUNTIME_LEDGER_ORDER_FACTS_INVALID')
            unknown_quote = dict(provider='UNKNOWN', cinema='', movie='', show='',
                                 seats=[], ticket_count=0, total_sell_cents=amount,
                                 quote_id='', created_at=_time(facts.get('paid_at'))
                                 or _time(facts.get('observed_at')))
            order = _order_row(who, item, unknown_quote)
            order.update(quote_bound=False, terms_frozen=False, needs_attention=True,
                         bucket='attention', reprice_status='', reprice_target_yuan=None,
                         after_sale_pending=facts.get('after_sale_pending') is True,
                         state_label='平台订单已同步 · 购票信息待核对',
                         can_deliver_reason='缺少已核实的报价及出票绑定，请核对原订单')
            if facts['status'] in (5, 6):
                order.update(state='RUNTIME_TERMINAL',payment_state='REFUNDED' if facts['status']==5 else 'CLOSED',
                             payment_label='平台已退款' if facts['status']==5 else '交易已关闭',
                             state_label='平台已退款' if facts['status']==5 else '交易已关闭',
                             bucket='closed',needs_attention=False,can_deliver=False,reprice_status='')
            if facts['status'] in (3, 4):
                order.update(shipped=True, platform_shipping_status='SUCCEEDED',
                             state_label='平台已发货 · 取票信息待核对')
            unresolved = bool(item.get('interception') or (item.get('resolution') or {}).get('phase'))
            _completed_projection(order, who, item, blocked=unresolved)
            if unresolved:
                order.update(state_label='拦截或售后状态待核实 · 自动履约已暂停',
                             bucket='attention', needs_attention=True, after_sale_pending=True)
            if facts.get('after_sale_pending') is True:
                order.update(state_label='售后待核实 · 自动履约已暂停', bucket='attention', needs_attention=True)
            if order['order_id'] in projected:
                raise ValueError('RUNTIME_LEDGER_DUPLICATE_ORDER')
            projected[order['order_id']] = order
            continue
        if not isinstance(offer, dict) or not isinstance(option, dict):
            raise ValueError('RUNTIME_LEDGER_FROZEN_OFFER_REQUIRED')
        if not any(isinstance(candidate, dict) and all(candidate.get(field) == option.get(field)
                   for field in ('label', 'names', 'seat_ids', 'quantity', 'total_price_cents'))
                   for candidate in offer.get('options', [])):
            raise ValueError('RUNTIME_LEDGER_FROZEN_OPTION_MISMATCH')
        row = _quote_row(who, offer, option)
        quotes[row['quote_id']] = row
        order = _order_row(who, item, row)
        issuance = item.get('issuance') or {}
        if isinstance(issuance,dict) and issuance.get('supplier_order_id'):
            order['supplier_order_id'] = _text(issuance.get('supplier_order_id'),200)
            order['ticket_delivery_status'] = _text(issuance.get('delivery_status'))
            order['ticket_qr_received'] = issuance.get('qr_received') is True
            order['ticket_message_id'] = _text(issuance.get('message_id'),200)
            order['platform_shipping_status'] = _text(issuance.get('shipping_status')) or 'NOT_QUEUED'
            if order['ticket_delivery_status']=='SENT' and order['ticket_message_id']:
                order['bucket'] = 'delivered'
                order['state_label'] = '取票图已发送 · 等待平台发货核实'
                if order['platform_shipped_observed']:
                    order['shipped'] = True
                    order['platform_shipping_status'] = 'SUCCEEDED'
                    order['state_label'] = '已发货 · 取票图已送达'
                elif order['platform_shipping_status'] == 'UNKNOWN':
                    order['state_label'] = '取票图已送达 · 发货结果待核对'
                    order['needs_attention'] = True
        procurement = item.get('procurement') or {}
        pickup_message_id = _text(procurement.get('delivery_message_id'), 200)
        pickup_delivered = (procurement.get('delivery_mode') == 'pickup'
                            and bool(pickup_message_id))
        if procurement:
            state = procurement.get('state')
            labels = {'QUEUED': '已付款 · 等待自动采购', 'SUBMITTING': '采购已提交 · 等待回执',
                      'TICKETING': '采购成功 · 出票中', 'TICKETED': '已出票 · 等待取票图送达',
                      'UNKNOWN': '采购结果未知 · 请核对', 'FAILED': '采购未完成 · 请处理',
                      'PAUSED': '自动采购已暂停', 'DELIVERY_REVIEW': '取票图发送待核对',
                      'DELIVERED': '取票图已送达 · 等待平台发货核实'}
            if state in labels:
                order['procurement_status'] = state
                order['supplier_order_id'] = _text(procurement.get('supplier_order_id'), 200)
                order['state_label'] = labels[state]
                order['needs_attention'] = state in ('UNKNOWN', 'FAILED', 'PAUSED') or (state == 'DELIVERY_REVIEW' and not pickup_delivered)
                if order['needs_attention']: order['bucket'] = 'attention'
                order['ticket_codes'] = [_text(v, 500) for v in procurement.get('ticket_codes', [])][:16]
                order['actual_seats'] = [_text(v, 100) for v in procurement.get('actual_seats', [])][:4]
                order['seat_changed'] = procurement.get('seat_changed') is True
                if state == 'DELIVERED' and procurement.get('message_id'):
                    order.update(bucket='delivered', ticket_delivery_status='SENT', ticket_message_id=_text(procurement['message_id'], 200))
                    order['platform_shipping_status'] = _text(procurement.get('shipping_status')) or 'NOT_QUEUED'
                    if order['platform_shipped_observed']:
                        order.update(shipped=True, platform_shipping_status='SUCCEEDED', state_label='已发货 · 取票图已送达')
                    elif order['platform_shipping_status'] == 'UNKNOWN':
                        order.update(needs_attention=True, state_label='取票图已送达 · 发货结果待核对')
                if pickup_delivered:
                    order.update(bucket='delivered', ticket_delivery_status='SENT',
                                 ticket_message_id=pickup_message_id,
                                 platform_shipping_status=_text(procurement.get('shipping_status')) or 'NOT_QUEUED',
                                 state_label='取票链接已送达 · 等待平台发货核实')
                    if order['platform_shipped_observed']:
                        order.update(shipped=True, platform_shipping_status='SUCCEEDED')
                    elif order['platform_shipping_status'] == 'UNKNOWN':
                        order.update(needs_attention=True, state_label='取票链接已送达 · 发货结果待核对')
        if procurement and order['provider'] == 'LIANGPIAO':
            cost = _cents(procurement.get('supplier_cost_cents'))
            basis = procurement.get('supplier_cost_state')
            if cost is not None and basis in ('ACTUAL', 'ESTIMATED') and order.get('supplier_order_id'):
                order['supplier_cost_cents'] = cost
                order['supplier_cost_state'] = basis
            order['receipt_summary'] = []
            for key, title in [('progress', '进度链接'), ('ready', '出票通知')]:
                receipt = procurement.get(key) or {}
                status = receipt.get('status')
                sent = status == 'succeeded' and bool(receipt.get('message_id'))
                label = '已发送' if sent else {'pending': '待发送', 'running': '发送中', 'unknown': '结果待核对', 'failed': '发送失败', 'cancelled': '已取消'}.get(status, '未发送')
                order['receipt_summary'].append(title + '：' + label)
            if procurement.get('supplier_status') in ('TICKETED', 'SETTLED'):
                if order['ticket_delivery_status'] != 'SENT':
                    order['state_label'] = '已出票'
                if order['bucket'] not in ('attention', 'delivered'):
                    order['bucket'] = 'awaiting_ticket'
                if procurement.get('ready', {}).get('status') == 'succeeded' and procurement.get('ready', {}).get('message_id'):
                    order['state_label'] = '已出票 · 取票链接通知已送达'
                if order['platform_shipped_observed']:
                    order.update(shipped=True, platform_shipping_status='SUCCEEDED', state_label=order['state_label'] + ' · 平台已发货', bucket='delivered')
                order['needs_attention'] = order['needs_attention'] or (procurement.get('state') == 'DELIVERY_REVIEW' and not pickup_delivered)
                if order['needs_attention']:
                    order['bucket'] = 'attention'
            order['receipt_summary'].append('票图：' + ('已发送' if procurement.get('message_id') else '待核对' if procurement.get('state') == 'DELIVERY_REVIEW' else '未发送'))
            order['receipt_summary'].append('平台发货：' + ('已核实' if order['platform_shipped_observed'] else '待核实'))
        attributed = (item.get('attribution') or {}).get('existing_supplier')
        if (attributed and (item.get('attribution') or {}).get('fulfillment_authorized') is False
                and (item.get('facts') or {}).get('status') in (3,4)
                and (item.get('facts') or {}).get('paid') is True
                and not (item.get('facts') or {}).get('after_sale_pending')):
            order.update(supplier_order_id=attributed['order_no'],provider_order_id=attributed['order_no'],
                         procurement_status='MANUAL_EXISTING',state_label='人工采购已关联 · 平台已发货',
                         shipped=True,platform_shipping_status='SUCCEEDED',
                         bucket='delivered',needs_attention=False,can_deliver=False)
            order['supplier_cost_cents'] = attributed.get('supplier_cost_cents')
            order['supplier_cost_state'] = attributed.get('supplier_cost_state','UNKNOWN')
        order['after_sale_pending'] = (item.get('facts') or {}).get('after_sale_pending') is True
        if order['after_sale_pending']:
            order.update(state_label='售后待核实 · 自动履约已暂停', bucket='attention', needs_attention=True)
        interception = item.get('interception') or {}
        labels = {'QUEUED': '拦截待执行', 'SUBMITTING': '拦截结果核对中', 'VERIFYING': '拦截结果核对中',
                  'UNKNOWN': '拦截结果待核实', 'CANCELLED': '出票订单已取消 · 平台退款待店家处理',
                  'STOPPED': '已停止提交出票 · 平台退款待店家处理', 'REVIEW': '拦截需人工核实'}
        if interception.get('state') in labels:
            order.update(intercept_status=interception['state'], state_label=labels[interception['state']],
                         after_sale_pending=True, bucket='attention', needs_attention=True)
        resolution = item.get('resolution') or {}
        resolution_labels = {'WAITING': '退款条件与时段待核对', 'REFUND_PENDING': '同意退款待核实',
                             'REFUND_UNKNOWN': '退款结果未知 · 待核实', 'REFUSE_PENDING': '拒绝退款待核实',
                             'REFUSE_UNKNOWN': '拒绝退款结果未知 · 待核实', 'REFUSED': '已拒绝退款 · 待交付',
                             'DELIVERING': '已拒绝退款 · 票图交付中', 'SHIPPING': '强制发货结果核对中',
                             'REVIEW': '退款与发货需店家核实', 'SUPERSEDED': '配置或订单变化 · 待店家核实'}
        phase = resolution.get('phase')
        refund = resolution.get('refund') or {}
        refund_bound = (refund.get('orderId') == item.get('order_id') and refund.get('accountUnb') == who['shop_id']
                        and refund.get('buyerId') == who['buyer_id'] and refund.get('tenantId') == who['tenant_id']
                        and refund.get('buyerVerified') is True and refund.get('refundOrderId') == resolution.get('refund_order_id'))
        if phase == 'REFUNDED' and refund_bound and refund.get('refundStatus') == 5:
            fee = refund.get('refundFee')
            if isinstance(fee, str) and fee.isdigit() and int(fee) == (item.get('facts') or {}).get('amount_cents'):
                resolution_labels[phase] = '平台已确认全额退款'
                order['platform_refund_confirmed'] = True
        if phase == 'SHIPPED' and refund_bound and refund.get('refundStatus') == 6:
            shipped = resolution.get('order') or {}
            if shipped.get('identity') == who and shipped.get('order_id') == item.get('order_id') and shipped.get('status') in (3, 4):
                resolution_labels[phase] = '已拒绝退款 · 平台已确认发货'
        if phase in resolution_labels:
            order.update(resolution_status=phase, state_label=resolution_labels[phase], after_sale_pending=True,
                         bucket='attention', needs_attention=phase not in ('REFUNDED', 'SHIPPED'))
        # Completion changes the display only, never the frozen trade contract.
        _completed_projection(order, who, item, blocked=bool(interception or phase))
        if order['order_id'] in projected: raise ValueError('RUNTIME_LEDGER_DUPLICATE_ORDER')
        projected[order['order_id']] = order
    return {'quotes': list(quotes.values()), 'orders': list(projected.values())}


def _item_scope(who, item):
    if 'identity' in item and item['identity'] != who \
            or any(key in item and item[key] != value for key, value in who.items()):
        raise ValueError('RUNTIME_LEDGER_ITEM_SCOPE_REJECTED')


def _fact_scope(who, facts):
    if not isinstance(facts, dict) or facts.get('identity') != who \
            or facts.get('buyer_verified') is not True:
        raise ValueError('RUNTIME_LEDGER_ORDER_SCOPE_REJECTED')


def _preserve_history(prior, rows):
    for kind, key in (('quotes', 'quote_id'), ('orders', 'order_id')):
        combined = {r[key]: r for r in prior[kind]}
        for row in rows[kind]:
            old = combined.get(row[key])
            if kind == 'orders' and old and old.get('quote_bound') and row.get('manual_supplier_bound'):
                # A verified manual purchase is full display enrichment, not a
                # partial platform mirror. Retain the original frozen quote.
                same = (*TRIAL, 'chat_id', 'platform_order_id', 'provider', 'cinema',
                        'movie', 'show', 'seats', 'ticket_count', 'amount_yuan')
                if any(old.get(field) != row.get(field) for field in same):
                    raise ValueError('RUNTIME_LEDGER_FROZEN_TERMS_CONFLICT')
                if any(old.get(field) for field in ('after_sale_pending', 'intercept_status', 'resolution_status')) \
                        or row.get('after_sale_pending'):
                    raise ValueError('RUNTIME_LEDGER_MANUAL_HOLD_REVIEW_REQUIRED')
                row['quote_bound'], row['quote_id'] = True, old['quote_id']
                if old.get('ticket_delivery_status') == 'SENT':
                    for field in ('ticket_delivery_status', 'ticket_codes', 'wanda_ticket_image',
                                  'delivered_at', 'ticket_delivery_receipt', 'ticket_message_id'):
                        if field in old:
                            row[field] = old[field]
                if old.get('reprice_status') == 'UNKNOWN':
                    for field in ('reprice_status', 'reprice_failure_reason', 'reprice_readback_state',
                                  'reprice_readback_observed_at', 'reprice_readback_label'):
                        if field in old:
                            row[field] = old[field]
            if kind == 'orders' and old and old.get('quote_bound') and not row.get('quote_bound'):
                # Retain only the proven contract, while refreshing real platform
                # facts. A partial snapshot must not hide a refund or shipment.
                who = {k: old[k] for k in (*TRIAL, 'chat_id')}
                facts = dict(identity=who, buyer_verified=True, order_id=row['platform_order_id'],
                             status=row['platform_status'], amount_cents=row['observed_amount_cents'],
                             paid=(row.get('completion_observation_only') is True if row['platform_status'] in (3,4)
                                   else row['platform_status']==2 and row.get('platform_paid_yuan') is not None and bool(row['paid_at'])),
                             unpaid=row['platform_status'] == 1 and not row['paid_at'],
                             paid_at=row['paid_at'], observed_at=row['updated_at'])
                quote = {k: old[k] for k in ('provider','cinema','movie','show','seats','ticket_count','quote_id','created_at')}
                quote['total_sell_cents'] = round(old['amount_yuan'] * 100)
                fresh = _order_row(who, dict(order_id=facts['order_id'], facts=facts), quote)
                fields = ('platform_status','observed_amount_yuan','observed_amount_cents','paid_at',
                          'paid_yuan','platform_paid_yuan','payment_state','payment_label',
                          'platform_shipped_observed','updated_at','state','state_label','bucket','needs_attention')
                kept = {**old, **{k:fresh[k] for k in fields}}
                kept.pop('completion_observation_only', None)
                if fresh['platform_shipped_observed']:
                    kept.update(shipped=True,platform_shipping_status='SUCCEEDED')
                # Partial platform facts cannot clear unresolved procurement,
                # interception or refund holds. A full bound snapshot can.
                kept['after_sale_pending'] = old.get('after_sale_pending') is True or row.get('after_sale_pending') is True
                if old.get('needs_attention') or old.get('intercept_status') or old.get('resolution_status'):
                    kept.update(needs_attention=True,bucket='attention',state_label=old['state_label'])
                elif old.get('ticket_delivery_status') == 'SENT' and fresh['payment_state'] == 'CONFIRMED':
                    kept.update(bucket='delivered',state_label='已发货 · 取票图已送达'
                                if fresh['platform_shipped_observed'] else old['state_label'])
                if kept['after_sale_pending']:
                    kept.update(needs_attention=True,bucket='attention')
                    if not old.get('after_sale_pending'):
                        kept['state_label'] = '平台售后处理中 · 请核对原订单'
                elif not old.get('intercept_status') and not old.get('resolution_status'):
                    # Preserve the historical quote only. It must not roll back
                    # a newly verified platform completion to awaiting issuance.
                    if row.get('completion_observation_only') is True:
                        _completed_projection(kept, who, dict(order_id=facts['order_id'],facts=facts))
                    for field in ('reprice_readback_state','reprice_readback_observed_at','reprice_readback_label','reprice_failure_reason'):
                        kept.pop(field, None)
                        if field in row:kept[field]=row[field]
                    if row.get('reprice_status') == 'UNKNOWN':kept['reprice_status']='UNKNOWN'
                    if facts['status'] in (5,6):
                        for field in ('state','state_label','payment_state','payment_label','bucket','needs_attention'):
                            kept[field]=row[field]
                combined[row[key]] = kept
                continue
            frozen = kind == 'quotes' or old and old.get('terms_frozen')
            terms = ('provider', 'cinema', 'movie', 'show', 'seats', 'ticket_count')
            if kind == 'quotes': terms += ('seat_ids',)
            terms += ('total_sell_cents',) if kind == 'quotes' else ('quote_id', 'amount_yuan')
            # Display enrichment is allowed only for a previously empty cinema
            # label. All financial, seat, provider and show terms stay frozen.
            if old and frozen and any(old.get(field) != row.get(field)
                    and not (kind == 'quotes' and field == 'cinema'
                             and old.get(field) == '' and isinstance(row.get(field), str) and row['cinema'])
                    for field in terms):
                raise ValueError('RUNTIME_LEDGER_FROZEN_TERMS_CONFLICT')
            if old and kind == 'orders' and old.get('terms_frozen'):
                row['terms_frozen'] = True
            combined[row[key]] = row
        rows[kind] = list(combined.values())


def publish(identity, snapshot):
    """Monotonic, idempotent display publication; no legacy store or event entrypoint."""
    who = _identity(identity)
    version = snapshot.get('version') if isinstance(snapshot, dict) else None
    if type(version) is not int or not 1 <= version <= 9007199254740991:
        raise ValueError('RUNTIME_LEDGER_VERSION_REQUIRED')
    if snapshot.get('identity') != who:
        raise ValueError('RUNTIME_LEDGER_SNAPSHOT_SCOPE_REJECTED')
    wire = _wire(snapshot)
    if len(wire.encode()) > 4 * 1024 * 1024: raise ValueError('RUNTIME_LEDGER_TOO_LARGE')
    rows = _project(who, snapshot)
    digest = hashlib.sha256(wire.encode()).hexdigest()
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(str(path), timeout=5)) as db:
        os.chmod(path, 0o600)
        db.execute('PRAGMA busy_timeout=5000')
        db.execute('CREATE TABLE IF NOT EXISTS snapshots(scope TEXT PRIMARY KEY,identity TEXT NOT NULL,version INTEGER NOT NULL,digest TEXT NOT NULL,payload TEXT NOT NULL)')
        db.execute('BEGIN IMMEDIATE')
        try:
            scope = _wire(who)
            old = db.execute('SELECT version,digest,payload FROM snapshots WHERE scope=?', (scope,)).fetchone()
            if old and (version < old[0] or version == old[0] and digest != old[1]):
                raise ValueError('RUNTIME_LEDGER_VERSION_CONFLICT')
            if old and version == old[0]:
                db.rollback()
                return {'synced': True, 'ok': True, 'duplicate': True, 'version': version}
            if old:
                prior = json.loads(old[2])
                _preserve_history(prior, rows)
            db.execute('INSERT INTO snapshots VALUES(?,?,?,?,?) ON CONFLICT(scope) DO UPDATE SET version=excluded.version,digest=excluded.digest,payload=excluded.payload',
                       (scope, _wire(who), version, digest, _wire(rows)))
            db.commit()
        except Exception:
            db.rollback()
            raise
    return {'synced': True, 'ok': True, 'duplicate': False, 'version': version}


def read_rows(*, authorized_shops, filters=None):
    """Fail closed on unscoped reads; opening a list never creates any database."""
    result = {'quotes': [], 'orders': []}
    if authorized_shops is None or not _path().is_file(): return result
    try:
        with closing(sqlite3.connect(_path().resolve().as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            records = db.execute('SELECT identity,payload FROM snapshots').fetchall()
        for identity, payload in records:
            who = json.loads(identity)
            from .agent_channel_identity import channel_identity_allowed
            from .xianyu_reception import supported_identity
            if not supported_identity(who) and not channel_identity_allowed(who): continue
            if tuple(who.get(k) for k in ('platform', 'tenant_id', 'shop_id')) not in authorized_shops: continue
            if any((filters or {}).get(k) and str(filters[k]) != who[k] for k in ('platform', 'tenant_id', 'shop_id')): continue
            saved = json.loads(payload)
            for kind in result: result[kind].extend(saved[kind])
        for kind in result: result[kind].sort(key=lambda row: row.get('created_at', ''), reverse=True)
    except (sqlite3.Error, ValueError, KeyError, TypeError):
        return {'quotes': [], 'orders': []}
    return result


def merge_payload(payload, *, authorized_shops, filters=None, limit=200):
    """Merge only presentation rows after legacy enrichment, never delivery actions."""
    extra = read_rows(authorized_shops=authorized_shops, filters=filters)
    _buyer_names(extra, wait=True)
    for kind in ('quotes', 'orders'):
        existing = payload[kind]
        key = 'quote_id' if kind == 'quotes' else 'order_id'
        ids = {row[key] for row in existing}
        additions = [row for row in extra[kind] if row[key] not in ids]
        merged = sorted(existing + additions, key=lambda row: row.get('created_at', ''), reverse=True)
        payload[kind] = merged if filters is not None else merged[:limit]
        payload['counts'][kind] += len(additions)
        if kind == 'orders':
            for row in additions:
                bucket = row['bucket']
                payload['buckets'][bucket] = payload['buckets'].get(bucket, 0) + 1
            payload['buckets']['all'] = payload['counts']['orders']


def _buyer_names(rows, *, wait):
    items=rows['quotes']+rows['orders']
    if not items: return
    from .record_view import buyer_profiles
    profiles=buyer_profiles(items)
    for row in items:
        profile=profiles.get((row['tenant_id'],row['shop_id'],row['buyer_id']), {})
        row['buyer_name']=profile.get('buyer_name') or row.get('buyer_name','')
        row['buyer_avatar_url']=profile.get('avatar_url') or row.get('buyer_avatar_url','')
        row['buyer_profile_status']=profile.get('status', 'unavailable')
        row['buyer_profile_observed_at']=profile.get('observed_at')


def _ticket_system_details(tenant_id, wanda_order_id):
    """按万达订单号向出票系统查购票信息（影片/影院/场次/座位）。

    只读调用，失败就返回空，绝不编造；调用方有单号时用它补全展示信息。
    """
    import hashlib, hmac, os, secrets, time as _time_module, urllib.request
    key, secret = os.environ.get('TICKET_APP_KEY'), os.environ.get('TICKET_APP_SECRET')
    if not key or not secret or not wanda_order_id:
        return {}
    base = os.environ.get('TICKET_GATEWAY_BASE') or 'http://127.0.0.1:8000'
    payload = json.dumps({'tenant_id': str(tenant_id), 'wanda_order_ids': [str(wanda_order_id)]},
                         ensure_ascii=False, separators=(',', ':'))
    stamp = str(int(_time_module.time()))
    nonce = secrets.token_hex(16)
    signature = hmac.new(secret.encode(), (key + stamp + nonce + payload).encode(), hashlib.sha256).hexdigest()
    request = urllib.request.Request(
        base + '/api/integration/orders/cost/lookup', data=payload.encode('utf-8'),
        headers={'Content-Type': 'application/json', 'X-App-Key': key, 'X-Timestamp': stamp,
                 'X-Nonce': nonce, 'X-Sign': signature}, method='POST')
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            data = json.loads(response.read().decode('utf-8', 'replace'))
    except Exception:
        return {}
    item = next((row for row in (data.get('costs') or [])
                 if isinstance(row, dict) and str(row.get('wanda_order_id')) == str(wanda_order_id)), None)
    if not isinstance(item, dict):
        return {}
    seats = [str(seat) for seat in (item.get('seats') or []) if isinstance(seat, str) and seat]
    movie, cinema = item.get('movie'), item.get('cinema')
    show = ' '.join(part for part in (str(item.get('show') or '').strip(), str(item.get('hall') or '').strip()) if part)
    details = {}
    if isinstance(movie, str) and movie:
        details['movie'] = movie
    if isinstance(cinema, str) and cinema:
        details['cinema'] = cinema
    if show:
        details['show'] = show
    if seats:
        details['seats'] = seats
        details['ticket_count'] = len(seats)
    # 出票系统同时给了实际成本（储值卡折扣后的金额），绑定后应直接落成本。
    cost = item.get('cost_cents')
    if type(cost) is int and 0 <= cost <= 1000000000:
        details['cost_cents'] = cost
    paid = item.get('paid_cents')
    if type(paid) is int and 0 <= paid <= 1000000000:
        details['paid_cents'] = paid
    return details


def _binding_schema(db):
    db.execute('CREATE TABLE IF NOT EXISTS manual_order_bindings(order_id TEXT PRIMARY KEY,scope TEXT NOT NULL,quote_id TEXT,document TEXT,note TEXT,bound_at TEXT NOT NULL)')
    columns = {row[1] for row in db.execute('PRAGMA table_info(manual_order_bindings)')}
    if 'wanda_order_id' not in columns:
        db.execute('ALTER TABLE manual_order_bindings ADD COLUMN wanda_order_id TEXT')
    if 'offline_paid_cents' not in columns:
        db.execute('ALTER TABLE manual_order_bindings ADD COLUMN offline_paid_cents INTEGER')



def bind_manual_quote(identity, args):
    """人工把订单关联到一条报价，或在没有报价时补录购票信息。

    只写运营侧账本，不触碰 Agent 接待状态和交易授权。
    """
    who = _identity(identity)
    rows = read_rows(authorized_shops={(who['platform'], who['tenant_id'], who['shop_id'])}, filters=who)
    order_id = str(args.get('order_id') or '').strip()
    order = next((r for r in rows['orders'] if r['order_id'] == order_id), None)
    if order is None:
        raise ValueError('BIND_ORDER_NOT_FOUND')
    order_who = _order_who(order) or who
    quote_id = str(args.get('quote_id') or '').strip()
    purchase = args.get('purchase') if isinstance(args.get('purchase'), dict) else None
    wanda_order_id = str(args.get('wanda_order_id') or '').strip()
    lp_order_no = str(args.get('lp_order_no') or '').strip()
    offline_paid = args.get('offline_paid_cents')
    if offline_paid is not None and (type(offline_paid) is not int or not 0 < offline_paid <= 1000000000):
        raise ValueError('BIND_OFFLINE_PAID_INVALID')
    if wanda_order_id and not (wanda_order_id.isdigit() and len(wanda_order_id) <= 40):
        raise ValueError('BIND_WANDA_ORDER_INVALID')
    document = None
    cost_hint = None
    if quote_id:
        quote = next((r for r in rows['quotes'] if r['quote_id'] == quote_id), None)
        if quote is None:
            raise ValueError('BIND_QUOTE_NOT_FOUND')
        if round(float(quote.get('total_sell_yuan') or 0) * 100) != round(float(order.get('amount_yuan') or 0) * 100):
            raise ValueError('BIND_AMOUNT_MISMATCH')
    elif purchase:
        document = _wire({k: purchase.get(k) for k in ('movie', 'cinema', 'show', 'seats', 'ticket_count')})
    elif offline_paid:
        pass  # 只登记线下收款，不动购票信息
    elif wanda_order_id:
        # 出票系统已开放影片/影院/场次/座位；有单号就自动补全，查不到则留待核对。
        details = _ticket_system_details(who['tenant_id'], wanda_order_id)
        if details:
            cost_hint = details.pop('cost_cents', None)
            details.pop('paid_cents', None)
            document = _wire(details)
    elif lp_order_no:
        # 良票单没有万达单号：按良票订单号读出结算成本（实际/预估），落到成本记录。
        from .customer_agent_fulfillment import read_existing
        try:
            lp_detail = read_existing(lp_order_no)
        except Exception:
            raise ValueError('BIND_LP_READ_FAILED') from None
        cost_hint = lp_detail.get('supplier_cost_cents')
        if type(cost_hint) is not int:
            raise ValueError('BIND_LP_COST_UNAVAILABLE')
        if lp_detail.get('seats'):
            document = _wire({'seats': lp_detail['seats'], 'show': lp_detail.get('start_time') or '',
                              'ticket_count': lp_detail.get('seat_count') or len(lp_detail['seats'])})
    elif args.get('clear_wanda') is not True:
        raise ValueError('BIND_TARGET_REQUIRED')
    with closing(sqlite3.connect(_path())) as db:
        _binding_schema(db)
        if args.get('clear_wanda') is True:
            db.execute('UPDATE manual_order_bindings SET wanda_order_id=NULL WHERE order_id=?', (order_id,))
            db.commit()
            return {'ok': True, 'order_id': order_id, 'wanda_order_id': None, 'cleared': True}
        db.execute('INSERT INTO manual_order_bindings(order_id,scope,quote_id,document,note,bound_at,wanda_order_id,offline_paid_cents) VALUES(?,?,?,?,?,?,?,?) '
                   'ON CONFLICT(order_id) DO UPDATE SET '
                   'quote_id=COALESCE(excluded.quote_id,manual_order_bindings.quote_id),'
                   'document=COALESCE(excluded.document,manual_order_bindings.document),'
                   'note=COALESCE(excluded.note,manual_order_bindings.note),'
                   'wanda_order_id=COALESCE(excluded.wanda_order_id,manual_order_bindings.wanda_order_id),'
                   'offline_paid_cents=COALESCE(excluded.offline_paid_cents,manual_order_bindings.offline_paid_cents),'
                   'bound_at=excluded.bound_at',
                   (order_id, _wire(order_who), quote_id or None, document, str(args.get('note') or '')[:300],
                    datetime.now(timezone.utc).isoformat(), wanda_order_id or None, offline_paid))
        db.commit()
    if wanda_order_id:
        # 只有换成不同的出票单号时才清掉手填成本；同一个单号重复绑定不动人工录入。
        previous = None
        try:
            with closing(sqlite3.connect(_path(), timeout=5)) as db:
                row = db.execute('SELECT wanda_order_id FROM manual_order_bindings WHERE order_id=?', (order_id,)).fetchone()
                previous = row[0] if row else None
        except Exception:
            previous = None
        if previous == wanda_order_id:
            _fill_cost_from_ticket_system(order_id, order_who, cost_hint)
            return {'ok': True, 'order_id': order_id, 'quote_id': quote_id or None, 'manual': bool(document), 'wanda_order_id': wanda_order_id, 'cost_preserved': True}
        with closing(sqlite3.connect(_path(), timeout=5)) as db, db:
            _cost_schema(db)
            db.execute('DELETE FROM operating_costs WHERE order_id=?', (order_id,))
            db.execute('INSERT INTO operating_cost_audit(order_id,scope,change,at) VALUES(?,?,?,?)',
                       (order_id, _wire(order_who), _wire({'reset': 'wanda_rebind'}), datetime.now(timezone.utc).isoformat()))
            hint = cost_hint
            if type(hint) is not int:
                hint = (_ticket_system_details(who['tenant_id'], wanda_order_id) or {}).get('cost_cents')
            if type(hint) is int and 0 <= hint <= 1000000000:
                at = datetime.now(timezone.utc).isoformat()
                db.execute('INSERT INTO operating_costs(order_id,scope,mode,manual_cents,updated_at) VALUES(?,?,?,?,?) '
                           'ON CONFLICT(order_id) DO UPDATE SET mode=excluded.mode,manual_cents=excluded.manual_cents,updated_at=excluded.updated_at',
                           (order_id, _wire(order_who), 'manual', hint, at))
                db.execute('INSERT INTO operating_cost_audit(order_id,scope,change,at) VALUES(?,?,?,?)',
                           (order_id, _wire(order_who), _wire({'auto_from_wanda': wanda_order_id, 'cost_cents': hint}), at))
    if lp_order_no and type(cost_hint) is int:
        with closing(sqlite3.connect(_path(), timeout=5)) as db, db:
            _cost_schema(db)
            at = datetime.now(timezone.utc).isoformat()
            db.execute('INSERT INTO operating_costs(order_id,scope,mode,manual_cents,updated_at) VALUES(?,?,?,?,?) '
                       'ON CONFLICT(order_id) DO UPDATE SET mode=excluded.mode,manual_cents=excluded.manual_cents,updated_at=excluded.updated_at',
                       (order_id, _wire(order_who), 'manual', cost_hint, at))
            db.execute('INSERT INTO operating_cost_audit(order_id,scope,change,at) VALUES(?,?,?,?)',
                       (order_id, _wire(order_who),
                        _wire({'auto_from_liangpiao': lp_order_no, 'cost_cents': cost_hint}), at))
    return {'ok': True, 'order_id': order_id, 'quote_id': quote_id or None, 'manual': bool(document), 'wanda_order_id': wanda_order_id or None}


def _fill_cost_from_ticket_system(order_id, who, hint=None):
    """出票系统已有实际成本时，把它补成这笔单的成本（已有手填值则不动）。"""
    try:
        if type(hint) is not int:
            with closing(sqlite3.connect(_path(), timeout=5)) as db:
                row = db.execute('SELECT wanda_order_id FROM manual_order_bindings WHERE order_id=?', (order_id,)).fetchone()
            wanda_id = row[0] if row else None
            if not wanda_id:
                return
            hint = (_ticket_system_details(who['tenant_id'], str(wanda_id)) or {}).get('cost_cents')
        if type(hint) is not int or not 0 <= hint <= 1000000000:
            return
        with closing(sqlite3.connect(_path(), timeout=5)) as db, db:
            _cost_schema(db)
            saved = db.execute('SELECT mode,manual_cents FROM operating_costs WHERE order_id=?', (order_id,)).fetchone()
            if saved and saved[0] == 'manual' and saved[1] is not None:
                return
            at = datetime.now(timezone.utc).isoformat()
            db.execute('INSERT INTO operating_costs(order_id,scope,mode,manual_cents,updated_at) VALUES(?,?,?,?,?) '
                       'ON CONFLICT(order_id) DO UPDATE SET mode=excluded.mode,manual_cents=excluded.manual_cents,updated_at=excluded.updated_at',
                       (order_id, _wire(who), 'manual', hint, at))
            db.execute('INSERT INTO operating_cost_audit(order_id,scope,change,at) VALUES(?,?,?,?)',
                       (order_id, _wire(who), _wire({'auto_from_ticket_system': hint}), at))
    except Exception:
        return


def _order_who(row):
    """绑定/成本按订单自身身份存 scope；控制台身份是店铺级，buyer/chat 与订单不同。"""
    who = {k: row.get(k) for k in (*TRIAL, 'chat_id')}
    return who if all(who.get(k) for k in ('platform', 'tenant_id', 'shop_id', 'buyer_id', 'chat_id')) else None


def _attach_bindings(rows):
    """把人工绑定/补录叠加到记录上（只读叠加，不改动快照）。"""
    if not _path().is_file():
        return
    try:
        with closing(sqlite3.connect(_path().resolve().as_uri() + '?mode=ro', uri=True)) as db:
            exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='manual_order_bindings'").fetchone()
            if not exists:
                return
            saved = {r[0]: r[1:] for r in db.execute('SELECT order_id,quote_id,document,note,bound_at,wanda_order_id,offline_paid_cents FROM manual_order_bindings')}
    except Exception:
        return
    if not saved:
        return
    quotes = {q.get('quote_id'): q for q in rows.get('quotes') or []}
    for row in rows.get('orders') or []:
        item = saved.get(row.get('order_id'))
        if not item:
            continue
        quote_id, document, note, bound_at, wanda_order_id, offline_paid = item
        # 只绑了出票系统单号时，报价仍未绑定，不能把订单标成“已绑定”。
        if quote_id:
            row['quote_bound'] = True
        row['manual_binding'] = True
        row['binding_note'] = note or ''
        row['binding_at'] = bound_at
        if wanda_order_id:
            row['wanda_order_id'] = wanda_order_id
        if isinstance(offline_paid, int) and offline_paid > 0:
            row['offline_paid_cents'] = offline_paid
        if quote_id:
            row['quote_id'] = quote_id
            quote = quotes.get(quote_id)
            if quote:
                for field in ('provider', 'cinema', 'movie', 'show', 'seats', 'ticket_count'):
                    if quote.get(field) not in (None, '', []):
                        row[field] = quote.get(field)
            else:
                row['quote_missing'] = True
        elif document:
            try:
                data = json.loads(document)
            except Exception:
                data = {}
            for field in ('movie', 'cinema', 'show'):
                if data.get(field):
                    row[field] = data[field]
            seats = data.get('seats')
            if isinstance(seats, str):
                seats = [s.strip() for s in seats.replace('，', ',').replace('、', ',').split(',') if s.strip()]
            if isinstance(seats, list) and seats:
                row['seats'] = seats
            if data.get('ticket_count'):
                try:
                    row['ticket_count'] = int(data['ticket_count'])
                except Exception:
                    pass
            row['manual_purchase'] = True


def _agent_db_path():
    """订单事实库（运行时 agent.sqlite），只读打开，不在账本里另存一份。

    账本库在 business-data/，运行时库在 data/，两者是兄弟目录；
    也允许用 CUSTOMER_AGENT_DATA_DIR 显式指定。
    """
    import os
    explicit = os.environ.get('CUSTOMER_AGENT_DATA_DIR')
    candidates = []
    if explicit:
        candidates.append(Path(explicit) / 'agent.sqlite')
    candidates.append(_path().resolve().parent.parent / 'data' / 'agent.sqlite')
    candidates.append(Path('/home/ubuntu/customer-agent-runtime/data/agent.sqlite'))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return candidates[0]


def _attach_order_times(rows):
    """读层修正订单时间：只认真实下单时间。

    历史快照里的 created_at 可能是报价时间或快照生成时间，不能当真。
    这里用 order_facts 的 facts.created_at 覆盖；查不到就留空并打标记，
    由前端显示“待核实”，绝不回退到报价/快照时间。
    """
    orders = rows.get('orders') or []
    if not orders:
        return
    times, scopes = {}, {}
    path = _agent_db_path()
    if path.is_file():
        try:
            with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
                for scope, order_id, body in db.execute('SELECT scope, order_id, body FROM order_facts'):
                    try:
                        facts = json.loads(body)
                    except Exception:
                        continue
                    times[str(order_id)] = _time(facts.get('created_at')) if isinstance(facts, dict) else ''
                    scopes[str(order_id)] = scope
        except Exception:
            times, scopes = {}, {}
    for row in orders:
        number = str(row.get('platform_order_id') or row.get('source_order_id') or '')
        stamp = times.get(number) or ''
        if stamp:
            row['created_at'] = stamp
            row['created_at_verified'] = True
        else:
            # 不外推：核不到就明确标成待核实。
            row['created_at'] = ''
            row['created_at_verified'] = False


def records_for(identity):
    who=_identity(identity)
    rows=read_rows(authorized_shops={(who['platform'],who['tenant_id'],who['shop_id'])},filters=who)
    for kind in rows: rows[kind]=[r for r in rows[kind] if r['buyer_id']==who['buyer_id'] and r['chat_id']==who['chat_id']]
    _buyer_names(rows, wait=True)
    _attach_bindings(rows)
    _attach_order_times(rows)
    _attach_costs(rows)
    return {**rows,'updated_at':datetime.now(timezone.utc).isoformat(),'scope':who}


def records_for_shop(identity, args=None):
    """Console-only read; args.view='orders'/'quotes' 只组装对应部分。"""
    view = str((args or {}).get('view') or '')
    who = _identity(identity)
    rows = read_rows(authorized_shops={(who['platform'], who['tenant_id'], who['shop_id'])}, filters=who)
    if view == 'orders':
        rows['quotes'] = []
    elif view == 'quotes':
        rows['orders'] = []
    _buyer_names(rows, wait=True)
    _attach_bindings(rows)
    _attach_order_times(rows)
    _attach_costs(rows)
    return {**rows, 'updated_at': datetime.now(timezone.utc).isoformat(), 'scope': who}


def set_shop_cost(identity, args):
    who = _identity(identity)
    rows = read_rows(authorized_shops={(who['platform'], who['tenant_id'], who['shop_id'])}, filters=who)
    row = next((r for r in rows['orders'] if r['order_id'] == args.get('order_id')), None)
    if row is None:
        raise ValueError('COST_ORDER_NOT_FOUND')
    return set_cost({k: row[k] for k in (*TRIAL, 'chat_id')}, args)


def _cost_schema(db):
    db.execute('CREATE TABLE IF NOT EXISTS operating_costs(order_id TEXT PRIMARY KEY,scope TEXT NOT NULL,mode TEXT NOT NULL DEFAULT \'auto\',manual_cents INTEGER,deduction_cents INTEGER,source_order_id TEXT,updated_at TEXT NOT NULL)')
    db.execute('CREATE TABLE IF NOT EXISTS operating_cost_audit(id INTEGER PRIMARY KEY,order_id TEXT NOT NULL,scope TEXT NOT NULL,change TEXT NOT NULL,at TEXT NOT NULL)')


def _attach_costs(rows):
    costs = {}
    if _path().is_file():
        with closing(sqlite3.connect(_path().resolve().as_uri() + '?mode=ro', uri=True)) as db:
            exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operating_costs'").fetchone()
            if exists:
                costs = {r[0]: r[1:] for r in db.execute('SELECT order_id,scope,mode,manual_cents,deduction_cents,source_order_id,updated_at FROM operating_costs')}
    for row in rows['orders']:
        saved = costs.get(row['order_id'])
        who = {k: row[k] for k in (*TRIAL, 'chat_id')}
        if saved and saved[0] != _wire(who): saved = None
        mode, manual, deduction, source, updated = saved[1:] if saved else ('auto', None, None, None, None)
        if deduction is None and row.get('historical_receipt_bound') is True:
            deduction = _cents(row.get('historical_deduction_cents'))
            if deduction is not None:
                source = row.get('supplier_order_id')
        # Integer HALF_UP to the cent, applied to the whole actual deduction.
        cost = manual if mode == 'manual' else (deduction * 785 + 500) // 1000 if deduction is not None else None
        supplier_cost = row.get('supplier_cost_cents') if row.get('provider') == 'LIANGPIAO' else None
        supplier_basis = row.get('supplier_cost_state')
        if row.get('provider') == 'LIANGPIAO' and mode != 'manual':
            cost = supplier_cost if supplier_basis in ('ACTUAL', 'ESTIMATED') else None
            deduction = supplier_cost if supplier_basis == 'ACTUAL' else None
            source = row.get('supplier_order_id')
        sale = round(row['amount_yuan'] * 100)
        # 线下收款（如买家微信/转账付给店家）：平台看不到，以人工确认金额为准。
        offline_paid = row.get('offline_paid_cents')
        if isinstance(offline_paid, int) and offline_paid > 0:
            sale = offline_paid
        quantity_paid = row.get('platform')=='pinduoduo' and bool(row.get('payment_evidence_id')) and row.get('payment_match_mode')=='按购买数量核对' and row.get('platform_paid_yuan') is not None
        if quantity_paid:
            sale=round(row['platform_paid_yuan']*100)
        # 利润只取决于「实付金额是否可信 + 成本是否已知」，与报价是否绑定无关。
        # 报价绑定只用于确认影片/场次/座位/张数，不参与利润计算。
        offline_ok = isinstance(offline_paid, int) and offline_paid > 0
        platform_ok = (row.get('payment_state') == 'CONFIRMED'
                       and (quantity_paid or row.get('platform_paid_yuan') == row['amount_yuan']))
        # 线下收款：人工确认过就到账，不再要求平台金额一致。
        # 线下收款是人工确认过的钱：即使平台订单已关闭/退款，也照样算利润。
        # 平台已发货/交易完成 + 实付金额与订单金额一致 = 平台已经确认收款；
        # 拼多多很多单 payment_state 仍是 UNKNOWN，但发货状态足以证明已付款。
        shipped_paid = (row.get('platform_status') in (3, 4)
                        and row.get('platform_paid_yuan') is not None
                        and round(float(row.get('platform_paid_yuan') or 0) * 100) == round(float(row.get('amount_yuan') or 0) * 100))
        paid_trusted = bool(offline_ok
                            or ((platform_ok or shipped_paid) and not row.get('platform_refund_request')
                                and not row.get('after_sale_pending')))
        quote_verified = (row.get('quote_bound') is True or row.get('manual_supplier_bound') is True
                          or row.get('historical_receipt_bound') is True)
        # 闲鱼按平台成交额收 1.6%：线下收款（买家微信/转账、订单已关闭）没有平台交易，不计手续费。
        # 未付款的订单没有产生平台交易，不计手续费。
        platform_paid = (not (isinstance(offline_paid, int) and offline_paid > 0)) and bool(sale)
        fee = (sale * 16 + 999) // 1000 if row.get('platform') == 'xianyu' and platform_paid and paid_trusted else 0
        profit = sale-cost-fee if cost is not None and paid_trusted else None
        row['cost'] = dict(mode=mode, cost_cents=cost, deduction_cents=deduction,
                           fee_cents=fee,
                           profit_cents=profit,
                           profit_estimated=profit is not None and row.get('provider') == 'LIANGPIAO' and mode != 'manual' and supplier_basis == 'ESTIMATED',
                           source_order_id=source, updated_at=updated, factor='1' if row.get('provider') == 'LIANGPIAO' else '0.785',
                           estimated=row.get('provider') == 'LIANGPIAO' and mode != 'manual' and supplier_basis == 'ESTIMATED')
        row['quote_verified'] = quote_verified
        row['margin_yuan'] = profit/100 if profit is not None else None


def _owned_order(identity, order_id):
    who = _identity(identity)
    rows = read_rows(authorized_shops={(who['platform'],who['tenant_id'],who['shop_id'])}, filters=who)
    row = next((r for r in rows['orders'] if r['order_id']==order_id
                and all(r.get(k)==v for k,v in who.items())), None)
    if not row: raise ValueError('COST_ORDER_NOT_FOUND')
    return who, row


def set_cost(identity, args):
    if not isinstance(args, dict) or set(args) - {'order_id','mode','cost_cents'}:
        raise ValueError('COST_FIELDS_INVALID')
    who, row = _owned_order(identity, args.get('order_id'))
    who = _order_who(row) or who
    mode, amount = args.get('mode'), args.get('cost_cents')
    if mode not in ('auto','manual') or mode=='manual' and (type(amount) is not int or not 0<=amount<=1000000000) \
            or mode=='auto' and 'cost_cents' in args:
        raise ValueError('COST_AMOUNT_INVALID')
    at = datetime.now(timezone.utc).isoformat()
    with closing(sqlite3.connect(_path(), timeout=5)) as db, db:
        _cost_schema(db)
        db.execute('INSERT INTO operating_costs(order_id,scope,mode,manual_cents,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET mode=excluded.mode,manual_cents=excluded.manual_cents,updated_at=excluded.updated_at',
                   (row['order_id'],_wire(who),mode,amount if mode=='manual' else None,at))
        db.execute('INSERT INTO operating_cost_audit(order_id,scope,change,at) VALUES(?,?,?,?)',
                   (row['order_id'],_wire(who),_wire(args),at))
    return {'ok':True}


def set_deduction(identity, args):
    """Server-only issuance receipt enrichment, never exposed to the browser."""
    who, row = _owned_order(identity,args.get('order_id'))
    who = _order_who(row) or who
    amount, source = args.get('deduction_cents'), args.get('source_order_id')
    if type(amount) is not int or not 0<=amount<=1000000000 or not isinstance(source,str) or not 1<=len(source)<=200:
        raise ValueError('DEDUCTION_INVALID')
    at = datetime.now(timezone.utc).isoformat()
    with closing(sqlite3.connect(_path(), timeout=5)) as db, db:
        _cost_schema(db)
        old = db.execute('SELECT source_order_id,deduction_cents FROM operating_costs WHERE order_id=?',(row['order_id'],)).fetchone()
        if old and old[0] and old[0]!=source: raise ValueError('DEDUCTION_SOURCE_CONFLICT')
        if old and old==(source,amount): return {'ok':True,'duplicate':True}
        db.execute('INSERT INTO operating_costs(order_id,scope,deduction_cents,source_order_id,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET deduction_cents=excluded.deduction_cents,source_order_id=excluded.source_order_id,updated_at=excluded.updated_at',
                   (row['order_id'],_wire(who),amount,source,at))
        db.execute('INSERT INTO operating_cost_audit(order_id,scope,change,at) VALUES(?,?,?,?)',
                   (row['order_id'],_wire(who),_wire(args),at))
    return {'ok':True}
